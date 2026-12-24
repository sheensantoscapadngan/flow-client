#!/usr/bin/python3
"""A browser test played again in Flow's browser (lib/flowplay.py, lib/flowplay.js): python3 tests/play_test.py

The pure parts first: fresh values and where they go, the addresses moved, the setup requests sent to a stand-in API,
the state kept per test, who uses the browser. Then the player itself, against a real headless Chrome and a stand-in
page of an invented app (a sign-in and a teams page), driven through the pinned Playwright MCP's own Playwright: a full
replay with a fresh team name, a step that can't be done once the button's words changed, and a player stopped
mid-replay, which leaves the page as it was. That part is skipped, saying so, on a machine without Chrome or without
the MCP in npx's cache. tests/run.py replay_play_test runs `flow replay` end to end with a stand-in player."""
import json
import os
import random
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "lib"))
import flowplay as fp  # noqa: E402
import flowreplay as fr  # noqa: E402

TMP = tempfile.mkdtemp(prefix="flow-play-")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def fresh_test():
    print("== fresh values, made new for each replay and put everywhere the recorded ones were")
    rng = random.Random(7)
    new = fp.fresh_value("flow-test-acme-7k2", rng)
    check(new.startswith("flow-test-acme-") and len(new) == len("flow-test-acme-7k2") and new != "flow-test-acme-7k2",
          "a made-up suffix is made new at the same length (%s)" % new)
    new = fp.fresh_value("tester-41@example.com", rng)
    check(new.endswith("@example.com") and new.startswith("tester-") and new != "tester-41@example.com"
          and new[7:9].isdigit(), "an email keeps its domain; a number stays a number (%s)" % new)
    check(fp.fresh_value("Acme team", rng).startswith("Acme team ") and fp.fresh_value("acme-team", rng).startswith(
        "acme-team-") and len(fp.fresh_value("acme-team", rng)) == len("acme-team-x7p2"),
          "a value without a made-up part gets one added, in its own style")
    got = fp.substitute({"a": ["acme-7k2 and acme", {"acme": "acme"}], "n": 3}, {"acme": "X", "acme-7k2": "Y"})
    check(got == {"a": ["Y and X", {"acme": "X"}], "n": 3}, "the longest first, in every string, never a key (%s)" % got)
    rec = {"start": "http://localhost:8101/teams", "app": "http://localhost:8101", "api": "http://localhost:8101",
           "lead_in": [{"do": "goto", "url": "http://localhost:8101/login"}],
           "steps": [{"name": "s", "actions": [{"do": "fill", "target": [{"by": "label", "text": "Name"}],
                                                "text": "flow-test-acme-7k2"}]}],
           "setup": [{"method": "POST", "url": "http://localhost:8101/api/teams", "body": {"name": "flow-test-acme-7k2"}}],
           "fresh": [{"label": "Team name", "value": "flow-test-acme-7k2"}]}
    played, made = fp.prepare(rec, app="http://slot2.localhost:8202/", api="http://localhost:9302",
                              rng=random.Random(1))
    new = made["Team name"]
    check(played["start"] == "http://slot2.localhost:8202/teams"
          and played["lead_in"][0]["url"] == "http://slot2.localhost:8202/login"
          and played["setup"][0]["url"] == "http://localhost:9302/api/teams"
          and played["setup"][0]["body"]["name"] == new == played["steps"][0]["actions"][0]["text"]
          and rec["steps"][0]["actions"][0]["text"] == "flow-test-acme-7k2",
          "the browser's addresses move to the app's, the setup's to the API's, the value everywhere; the recording "
          "itself stays as it was")


class Api:
    """A stand-in API: /api/sessions answers a cookie and a token; /api/teams needs both and answers the new team's
    id as a number; /api/broken answers 500; /api/text answers text, not JSON."""

    def __init__(self):
        seen = self.seen = []

        class H(BaseHTTPRequestHandler):
            def answer(self, code, body, cookie=None, kind="application/json"):
                raw = (json.dumps(body) if kind == "application/json" else body).encode()
                self.send_response(code)
                self.send_header("Content-Type", kind)
                if cookie:
                    self.send_header("Set-Cookie", cookie)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"null")
                seen.append({"path": self.path, "body": body, "cookie": self.headers.get("Cookie"),
                             "auth": self.headers.get("Authorization"), "type": self.headers.get("Content-Type")})
                if self.path == "/api/sessions":
                    return self.answer(200, {"data": {"token": "tok-9"}}, cookie="sid=s1; Path=/")
                if self.path == "/api/teams" and self.headers.get("Cookie") == "sid=s1" \
                        and self.headers.get("Authorization") == "Bearer tok-9":
                    return self.answer(201, {"data": {"id": 42}})
                if self.path == "/api/text":
                    return self.answer(200, "ok", kind="text/plain")
                self.answer(500 if self.path == "/api/broken" else 403, {})

            def log_message(self, *a):
                pass
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


def setup_test():
    print("== a recording's setup sent again")
    api = Api()
    try:
        reqs = [{"method": "POST", "url": "/api/sessions", "body": {"email": "{{login_email}}",
                                                                     "password": "{{login_password}}"},
                 "save": {"token": "data.token"}},
                {"method": "POST", "url": "/api/teams", "headers": {"Authorization": "Bearer {{token}}"},
                 "body": {"name": "flow-test-acme-9x1"}, "save": {"team_id": "data.id"}, "what": "the team"},
                {"method": "POST", "url": api.url + "/api/teams", "headers": {"Authorization": "Bearer {{token}}"},
                 "body": {"parent": "{{team_id}}", "label": "team {{team_id}}"}}]
        check(fr.clean_setup(reqs) == reqs, "the stand-in setup holds the documented shape")
        saved = fp.run_setup(reqs, api.url, {"email": "tester@example.com", "password": "acme-dev-pass"})
        check(saved["token"] == "tok-9" and saved["team_id"] == 42
              and api.seen[0]["body"] == {"email": "tester@example.com", "password": "acme-dev-pass"}
              and api.seen[1]["cookie"] == "sid=s1" and api.seen[1]["type"] == "application/json"
              and api.seen[2]["body"] == {"parent": 42, "label": "team 42"},
              "each request in order: the login filled in, what one saves used by the next (a number as a number), "
              "cookies shared, a path on the API's address (%s)" % api.seen)

        def fails(reqs, login=None):
            try:
                fp.run_setup(reqs, api.url, login)
            except fp.SetupFailed as e:
                return e.reason
            return None
        check(fails([{"method": "POST", "url": "/api/broken", "what": "the invoice"}])
              == "“the invoice” of its setup didn't work: the app answered 500",
              "a request the app refuses: which one, and what the app answered")
        check(fails([{"method": "POST", "url": "/api/text", "save": {"x": "data.id"}}])
              == "request 1 of 1 of its setup didn't answer as it did when the test ran",
              "an answer without what it saves: it didn't answer as it did")
        check(fails([{"method": "POST", "url": "/api/sessions", "body": {"p": "{{login_password}}"}}])
              == "its setup needs the stack's login, and the stack has no login file", "no login file to fill in")
        check(fails([{"method": "GET", "url": "http://127.0.0.1:9/x"}])
              == "request 1 of 1 of its setup didn't work: the app didn't answer", "an app that doesn't answer")
    finally:
        api.server.shutdown()


def users_test():
    print("== one user of Flow's browser at a time")
    folder = os.path.join(TMP, "browser")
    sleeper = subprocess.Popen(["sleep", "60"])
    gone = subprocess.Popen(["true"])
    gone.wait()
    try:
        mine = fp.claim(folder, "test", task="acme-1", pid=sleeper.pid)
        fp.claim(folder, "chat", task="acme-1", pid=gone.pid)
        check([u["kind"] for u in fp.users(folder)] == ["test"] and fp.busy(folder) == fp.BUSY["test"]
              and len(os.listdir(os.path.join(folder, "users"))) == 1,
              "a live test pass makes it busy; the claim of a process that has gone is removed")
        fp.release(mine)
        check(fp.busy(folder) is None, "released: free")
        fp.set_current(folder, {"state": "playing", "task": "acme-1", "scenario": "T1", "pid": gone.pid})
        check(fp.current(folder) is None and fp.held(folder) is None, "a replay whose process has gone holds nothing")
        fp.set_current(folder, {"state": "playing", "task": "acme-1", "scenario": "T1", "pid": sleeper.pid})
        check(fp.held(folder)["state"] == "playing" and fp.still_playing(folder, sleeper.pid),
              "a replay playing holds the browser")
        fp.set_current(folder, {"state": "yours", "task": "acme-1", "scenario": "T1", "endpoint": "http://x",
                                "tab": "TAB-1", "since": 1000.0})
        check(fp.held(folder, now=1000.0 + 60, is_open=lambda e, t: True)["state"] == "yours",
              "taken over: held while its tab is open")
        check(fp.held(folder, now=1000.0 + 60, is_open=lambda e, t: False) is None and fp.current(folder) is None,
              "its tab closed: the person's turn ended")
        fp.set_current(folder, {"state": "yours", "task": "acme-1", "scenario": "T1", "since": 1000.0})
        check(fp.held(folder, now=1000.0 + fp.HOLD_MAX_S + 1, is_open=lambda e, t: True) is None,
              "never closed: it ends by itself after HOLD_MAX_S")
    finally:
        sleeper.kill()
        sleeper.wait()


def state_test():
    print("== each test's last replay, kept for the person")
    task = os.path.join(TMP, "task")
    gone = subprocess.Popen(["true"])
    gone.wait()
    fp.save_state(task, "T3", {"recording": "2026-12-18T10:00:00", "started": "2026-12-18T11:00:00", "state": "broke",
                               "step": 4, "of": 9, "name": "Save the invoice", "reason": "no Save button on the page",
                               "message": "Couldn't do step 4, Save the invoice: no Save button on the page"})
    fp.save_state(task, "T4", {"recording": "r", "started": "s", "state": "playing", "step": 2, "of": 3,
                               "pid": gone.pid})
    with open(os.path.join(task, fp.FOLDER, "T5.json"), "w") as f:
        f.write('{"replay": 1, "id": "T5", "state": "lost"}')
    states = fp.load_states(task)
    check(sorted(states) == ["T3", "T4"] and states["T3"]["state"] == "broke" and states["T3"]["step"] == 4,
          "a broken replay is kept with its step and reason; a malformed state is no state")
    check(states["T4"]["state"] == "stopped" and states["T4"]["message"] == "Replay stopped at step 2 of 3.",
          "one left playing by a process that has gone reads as stopped where it was")
    check(fp.ended_message("broke", name="Save the invoice", step=4, of=9, reason="no Save button on the page")
          == "Couldn't do step 4, Save the invoice: no Save button on the page"
          and fp.ended_message("setup", reason="the app isn't running") == "Couldn't set up this test: the app isn't "
          "running" and fp.ended_message("taken_over", step=3, of=9) == "You took over at step 3 of 9.",
          "how it ended, in one plain sentence")
    lines = ['{"ev": "step", "n": 1, "of": 2, "name": "x"}', '{"ev": "broke", "phase": "elsewhere", "reason": "r"}',
             '{"ev": "tab"}', 'not json', '{"ev": "done"}']
    check([bool(fp.player_line(l)) for l in lines] == [True, False, False, False, True],
          "only the player's own events are read")


def view_test():
    print("== what the app is told of each browser test: its steps, or why it can't be replayed as a reason code")
    task = os.path.join(TMP, "view")
    os.makedirs(os.path.join(task, fr.FOLDER))
    os.makedirs(os.path.join(task, "test-videos"))
    t1 = {"replay": 1, "id": "T1", "name": "Create a team", "recorded": "r", "replayable": True, "start": None,
          "lead_in": [], "steps": [{"name": "open the teams page",
                                    "actions": [{"do": "goto", "url": "http://localhost:8101/teams"}]}]}
    x1 = {"replay": 1, "id": "X1", "name": "Answer the dialog", "recorded": "r", "replayable": False,
          "reason": fr.WHY_DIALOG}
    for rec in (t1, x1):
        json.dump(rec, open(os.path.join(task, fr.FOLDER, rec["id"] + ".json"), "w"))
    for sid in ("T1", "X1", "T2"):
        open(os.path.join(task, "test-videos", sid + ".webm"), "w").write("webm")
    json.dump({"v": 1, "scenarios": [{"id": "T2", "name": "Open the orders page"}, {"id": "T3", "name": "The API "
               "answers 404 for an order that isn't there", "via": "api", "result": "pass"},
               {"id": "X1", "name": "Answer the dialog"},
               {"id": "T4", "name": "Export the orders", "via": "ui", "result": "fail"},
               {"id": "T5", "name": "Print an order", "via": "ui", "result": "untestable"}]},
              open(os.path.join(task, "test-record.json"), "w"))
    got = fp.view(task, fr, None, "view")
    check(got["tests"]["T1"] == {"name": "Create a team", "replayable": True, "steps": ["open the teams page"]}
          and got["offered"] and got["why_not"] is None and got["reason"] is None,
          "a test Flow can replay: its steps (%r)" % got["tests"].get("T1"))
    check(got["tests"]["X1"] == {"name": "Answer the dialog", "replayable": False,
                                 "reason": {"code": "cant_replay.dialog", "fields": {}},
                                 "why": "it answers a dialog the page opened"},
          "one whose recording Flow can't replay: its reason's code, and its words for an app from before the codes "
          "(%r)" % got["tests"].get("X1"))
    check(got["tests"]["T2"] == {"name": "Open the orders page", "replayable": False,
                                 "reason": {"code": "cant_replay.not_kept", "fields": {}},
                                 "why": "no steps were recorded for it"},
          "a test with a video and no recording: none were recorded (%r)" % got["tests"].get("T2"))
    check(got["tests"].get("T4", {}).get("reason") == {"code": "cant_replay.not_kept", "fields": {}},
          "a browser test whose last pass kept no recording and no video says so too (%r)" % got["tests"].get("T4"))
    # The guard: a test shows Replay or why not, whatever its kind and however far it got. A new `via`, a result or an
    # exchange Flow has no rule for still gets a reason, so none can arrive without a word.
    kinds = [{"via": via, "result": result, **({"exchanges": x} if x is not None else {})}
             for via in ("ui", "api", "cli", "suite", "something-new", None)
             for result in ("pass", "fail", "untestable", "needs-you", None)
             for x in (None, [], [{"kind": "http", "http": "test-http/a.http"}], [{"kind": "cli", "request": "shop"}],
                       ["nonsense"])]
    every = os.path.join(TMP, "every")
    os.makedirs(every)
    json.dump({"v": 1, "scenarios": [dict(k, id="T%d" % n, name="Test %d" % n) for n, k in enumerate(kinds, 1)]},
              open(os.path.join(every, "test-record.json"), "w"))
    listed = fp.view(every, fr, None, "every")
    silent = [k for n, k in enumerate(kinds, 1) if not (listed["tests"].get("T%d" % n) or {}).get("replayable")
              and not str(((listed["tests"].get("T%d" % n) or {}).get("reason") or {}).get("code")).startswith("cant_replay.")]
    check(listed["every"] is True and not silent and len(listed["tests"]) == len(kinds),
          "every test of a card is listed, with its steps or a reason (%d of %d without: %r)"
          % (len(silent), len(kinds), silent[:3]))
    shown = fp.view(every, fr, None, "every", terminal=True)["tests"]
    told = [k for n, k in enumerate(kinds, 1) if (shown["T%d" % n].get("reason") or {}).get("code") == fp.NOT_BROWSER]
    check(not told, "an app that has a terminal for it is never told one is missing (%r)" % told[:3])
    check([fp.no_recording(task, sid) for sid in ("T2", "T4", "T3", "T5", "T9")]
          == [fp.NOT_KEPT, fp.NOT_KEPT, fp.REQUESTS, fp.NOT_RUN, fp.NOT_RUN],
          "a refused replay gives the same reason the view does, for a test the card has or not")
    got = fp.view(task, fr, None, "view", offered=False, why_not="cant_replay.no_browser")
    check(not got["offered"] and got["reason"] == {"code": "cant_replay.no_browser", "fields": {}}
          and got["why_not"] == "Replay needs Flow's own browser, which this machine's Flow doesn't run.",
          "where this machine's Flow can't replay at all: why, as a code and in words (%r)" % got["reason"])


def callout_test():
    print("== a replay that couldn't do a step is called out until the person acts, and only then")
    flowreplay = fr
    task = os.path.join(TMP, "callout")
    rec = {"replay": 1, "id": "T1", "name": "Create a team", "recorded": "2026-12-18T10:00:00", "replayable": True,
           "start": "http://localhost:8101/teams", "lead_in": [],
           "steps": [{"name": "fill in the team", "actions": [{"do": "goto", "url": "http://localhost:8101/teams"}]},
                     {"name": "create the team", "actions": [{"do": "goto", "url": "http://localhost:8101/teams"}]}]}
    os.makedirs(os.path.join(task, flowreplay.FOLDER))
    with open(os.path.join(task, flowreplay.FOLDER, "T1.json"), "w") as f:
        json.dump(rec, f)
    broke = {"recording": "2026-12-18T10:00:00", "started": "2026-12-18T11:00:00", "run": "a1", "state": "broke",
             "ended": "2026-12-18T11:00:20", "step": 2, "of": 2, "name": "create the team",
             "reason": "no Create team button on the page",
             "message": "Couldn't do step 2, create the team: no Create team button on the page"}

    def now(ran=None):
        return fp.callouts(task, flowreplay, {"T1": ran} if ran else {})

    check(now() == {}, "no replay yet: nothing called out")
    fp.save_state(task, "T1", broke)
    got = now().get("T1")
    check(got == {"step": 2, "of": 2, "name": "create the team", "reason": "no Create team button on the page",
                  "message": "Couldn't do step 2, create the team: no Create team button on the page",
                  "at": "2026-12-18T11:00:20", "test": "Create a team"},
          "a step it couldn't do is called out: the test, the step and why (%s)" % got)
    check(json.load(open(fp.callout_path(task, "T1")))["recording"] == "2026-12-18T10:00:00",
          "kept in a file of its own beside the test's last replay, so it outlives the process, a restart and the "
          "session")
    # The person replays it again and stops, or takes over: the last replay changes, the call-out stays.
    for ending in ("playing", "stopped", "taken_over", "setup"):
        fp.save_state(task, "T1", dict(broke, run="b-" + ending, state=ending, ended="2026-12-18T11:05:00",
                                       **({"pid": os.getpid()} if ending == "playing" else {})))
        check("T1" in now() and fp.load_state(task, "T1")["state"] == ending,
              "a later replay (%s) leaves the call-out as it is" % ending)
    check("T1" in now("2026-12-18T11:00:19"), "a test result from before the break doesn't clear it")
    check(now("2026-12-18T11:30:00") == {}, "a test pass that ran the test since the break clears it (Test again)")
    newer = dict(rec, recorded="2026-12-18T12:00:00")
    with open(os.path.join(task, flowreplay.FOLDER, "T1.json"), "w") as f:
        json.dump(newer, f)
    check(now() == {}, "a newer recording replaces the one it broke on: not called out")
    with open(os.path.join(task, flowreplay.FOLDER, "T1.json"), "w") as f:
        json.dump(rec, f)
    check("T1" in now(), "(the recording it broke on, back)")
    os.unlink(os.path.join(task, flowreplay.FOLDER, "T1.json"))
    check(now() == {}, "a test with no recording now has nothing to call out")
    with open(os.path.join(task, flowreplay.FOLDER, "T1.json"), "w") as f:
        json.dump(rec, f)
    fp.save_state(task, "T1", dict(broke, run="c", state="done", step=2, message="The replay played every step."))
    check(now() == {} and not os.path.exists(fp.callout_path(task, "T1")),
          "a later replay that plays every step shows the recording matches again: the call-out goes")
    fp.save_state(task, "T1", broke)
    with open(fp.callout_path(task, "T1"), "w") as f:
        f.write('{"replay": 1, "id": "T1", "step": "two"}')
    check(now() == {}, "a malformed call-out is none, never fatal")
    # Kept with the test's last result as it broke (bin/flow passes it): told apart exactly, never by the clock.
    fp.save_state(task, "T1", broke, ran="2026-12-18T10:00:00")
    check("T1" in now("2026-12-18T10:00:00") and "T1" in now(),
          "the same last result as when it broke: it stands")
    check(now("2026-12-18T11:00:20") == {},
          "a test pass that ran it since clears it, even one ending in the second the replay broke")


# ------------------------------------------------------------------------------------------------ the real player

LOGIN = """<!doctype html><title>Sign in · Acme</title>
<form onsubmit="event.preventDefault(); if (pw.value === 'acme-dev-pass') { localStorage.signedIn = em.value;
  location.href = '/teams.html' } else { msg.textContent = 'Wrong password' }">
<label>Email <input id="em" type="email"></label><label>Password <input id="pw" type="password"></label>
<button>Sign in</button><p id="msg"></p></form>"""
# A sign-in that waits for the app's answer (a second) before it counts, and doesn't move on by itself.
SLOW_LOGIN = """<!doctype html><title>Sign in · Acme</title>
<form onsubmit="event.preventDefault(); fetch('/api/sessions', {method: 'POST'}).then(r => r.ok && r.text())
  .then(ok => { if (ok) localStorage.signedIn = em.value })">
<label>Email <input id="em" type="email"></label><label>Password <input id="pw" type="password"></label>
<button>Sign in</button></form>"""
TEAMS = """<!doctype html><title>Teams · Acme</title>
<p id="who"></p><label>Team name <input id="team"></label>
<label>Plan <select id="plan"><option>Free</option><option>Pro</option></select></label>
<button id="go">%s</button><ul id="teams"></ul>
<script>
  if (!localStorage.signedIn) location.href = '/login.html'
  who.textContent = 'Signed in as ' + localStorage.signedIn
  go.onclick = () => { const li = document.createElement('li'); li.textContent = team.value + ' (' + plan.value + ')'
    teams.append(li); const p = document.createElement('p'); p.textContent = team.value + ' created'
    document.body.append(p) }
</script>"""


# A long list that loads more once its end is in view, and buttons whose names only a whole match tells apart.
ORDERS = """<!doctype html><title>Orders · Acme</title><style>html { scroll-behavior: smooth } li { height: 60px }</style>
<h1>Orders</h1><ul id="list"></ul><p id="end">Loading more</p><p id="said"></p>
<script>
  const more = (from, to) => { for (let n = from; n <= to; n++) { const li = document.createElement('li')
    li.innerHTML = '<button>Open order ' + n + '</button>'; li.firstChild.onclick = () => { said.textContent += ' opened ' + n }
    list.append(li) } }
  more(1, 40)
  addEventListener('scroll', () => { if (list.children.length < 80 && end.getBoundingClientRect().top < innerHeight)
    fetch('/teams.html').then(() => more(41, 80)) })
</script>"""
NAMED = """<!doctype html><title>Names · Acme</title><style>#hidden { display: none }</style>
<button id="a">Save draft</button><button id="b">Save</button><button id="c"> save </button>
<button id="d"><i>+</i> <span id="d2">Add</span></button><button id="hidden">Archive</button>
<a id="e" href="#x">Orders [42]</a><a id="f" href="#y">Say "hi"</a><p id="g">Sign   out now</p><p id="h">Sign out</p>
<input id="i" type="search" aria-label="Search"><input id="j" type="checkbox" aria-label="Paid" checked>
<input id="k" type="checkbox" aria-label="Sent"><h2 id="l">Fees</h2><h3 id="m">Fees</h3>"""
# How a tester may name an element of that page in the role and text engines.
NAMES = ['role=button[name="Save"]', 'role=button[name="save"]', "role=button[name='Save draft']", 'role=button[name="+ Add"]',
         'role=button[name="Add"]', 'role=button[name=/^save/i]', 'role=button', 'role=button[name="Archive"]',
         'role=button[name="Archive"][include-hidden]', 'role=link[name="Orders [42]"]', 'role=link[name="Say \\"hi\\""]',
         'role=searchbox', 'role=searchbox[name="Search"]', 'role=checkbox[checked]', 'role=checkbox[checked=false]',
         'role=heading[level=2]', 'role=heading[name="Fees"][level=3]', 'text=Sign out', 'text=sign out now', 'text=Add',
         'text="Sign out"', "text='Sign out now'", 'text=/^sign out$/i', 'text="Add"', 'text="Save"', 'text=nothing here']


def chrome():
    for exe in (os.environ.get("FLOW_TEST_CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                shutil.which("google-chrome") or "", shutil.which("chromium") or ""):
        if exe and os.access(exe, os.X_OK):
            return exe
    return None


def player_cmd():
    return ["npx", "-y", "-p", json.load(open(os.path.join(ROOT, "config.defaults.json")))["playwright_mcp"], "node",
            os.path.join(ROOT, "lib", fp.PLAYER)]


def start_player(plan, task):
    path = fp.write_plan(task, plan)
    return subprocess.Popen(player_cmd() + [path], cwd=task, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, start_new_session=True), path


def playwright_core():
    """Where the Playwright the pinned Playwright MCP brings is."""
    finder = ("const path=require('path'),fs=require('fs');for(const d of process.env.PATH.split(':')){const p="
              "path.join(d,'..','@playwright','mcp','package.json');if(path.basename(d)==='.bin'&&fs.existsSync(p)){"
              "console.log(require('module').createRequire(p).resolve('playwright-core'));break}}")
    return subprocess.run(player_cmd()[:-1] + ["-e", finder], capture_output=True, text=True).stdout.strip()


def page_text(endpoint, target):
    """The text of tab `target`, read through the same Playwright (a one-off script, not the player), or why it wasn't
    read (`error`)."""
    script = ("const p=require(process.env.PW);(async()=>{const b=await p.chromium.connectOverCDP(process.argv[1],"
              "{timeout:60000,maxPageAttachTime:3000});"
              "for(const pg of b.contexts()[0].pages()){const s=await b.contexts()[0].newCDPSession(pg);"
              "const {targetInfo:i}=await s.send('Target.getTargetInfo');if(i.targetId===process.argv[2]){"
              "console.log(JSON.stringify({url:pg.url(),text:await pg.innerText('body')}))}}process.exit(0)})()")
    r = subprocess.run(["node", "-e", script, endpoint, target], capture_output=True, text=True,
                       env=dict(os.environ, PW=playwright_core()))
    return json.loads(r.stdout) if r.stdout.strip() else {"error": r.stderr.strip()[-300:] or "no such tab"}


def same_elements(page, names):
    """For each selector of `names`, the ids it finds on `page` as the tester gave it, and those its recorded target finds
    through the player's own `locate`: [[selector, [ids], [ids]]]."""
    pairs = [[n, fr.parse_code("await page.locator(%s).hover();" % json.dumps(n))[0]["target"]] for n in names]
    source = open(os.path.join(ROOT, "lib", fp.PLAYER)).read()
    source = source[source.index("function matcher"):source.index("/** Why an action failed")]
    script = ("%s\nclass Broke extends Error {}\nconst found = l => l.evaluateAll(all => all.map(e => e.id || e.tagName));"
              "const p = require(process.env.PW);(async () => { const b = await p.chromium.launch({ executablePath: process.argv[1] });"
              "const page = await b.newPage(); await page.goto(process.argv[2]); const out = [];"
              "for (const [n, t] of JSON.parse(process.argv[3])) out.push([n, await found(page.locator(n)), await found(locate(page, t))]);"
              "console.log(JSON.stringify(out)); await b.close() })()" % source)
    r = subprocess.run(["node", "-e", script, chrome(), page, json.dumps(pairs)], capture_output=True, text=True, timeout=120,
                       env=dict(os.environ, PW=playwright_core()))
    return json.loads(r.stdout) if r.stdout.strip() else [["", [], [r.stderr[-600:]]]]


class Desk:
    """An invented app whose pages all need an account, and whose sign-in page moves on when someone is signed in, as
    most apps' does: its sign-in kept in a cookie (/desk), in what the page stores (/kept), or with a sign-in site of
    its own (/sso, which asks <host> on /sso/<host>/orders)."""

    @staticmethod
    def answer(h, body=None):
        """Answers request `h` when it is the app's; whether it was. `body`: a form's text, for a POST."""
        from http import cookies
        from urllib.parse import parse_qs, urlsplit
        at, parts = urlsplit(h.path), urlsplit(h.path).path.strip("/").split("/")
        if parts[0] not in ("desk", "kept", "sso", "id"):
            return False
        jar = {k: v.value for k, v in cookies.SimpleCookie(h.headers.get("Cookie") or "").items()}
        form, port = {k: v[0] for k, v in parse_qs(body or "").items()}, h.server.server_address[1]
        query = {k: v[0] for k, v in parse_qs(at.query).items()}

        def send(html=None, to=None, **setting):
            h.send_response(303 if to else 200)
            for k, v in setting.items():
                h.send_header("Set-Cookie", "%s=%s; Path=/%s" % (k, v or "", "" if v else "; Max-Age=0"))
            if to:
                h.send_header("Location", to)
            data = ("<!doctype html><title>Desk</title>" + (html or "")).encode()
            h.send_header("Content-Type", "text/html; charset=utf-8")
            h.send_header("Content-Length", str(len(data)))
            h.end_headers()
            h.wfile.write(data)
            return True
        ask = ('<form method="post"><label>Email <input name="email" type="email"></label><label>Password '
               '<input name="password" type="password"></label><button>Sign in</button></form>')
        orders = ('<p>Signed in as %s</p><p>Page %s</p><a href="?page=2">Older</a><form method="post" action="/desk/out">'
                  '<button>Sign out</button></form><p id="tip"></p><script>tip.textContent = localStorage.tipRead ? '
                  '"No tip" : "Welcome tip"; localStorage.tipRead = 1</script>')
        if parts[0] == "desk":
            if parts[1] == "out":
                return send(to="/desk/sign-in", desk=None)
            if parts[1] == "sign-in":
                if form.get("password") == "acme-dev-pass":
                    return send(to="/desk/orders", desk=form["email"])
                return send(to="/desk/orders") if jar.get("desk") else send(ask)
            return send(orders % (jar["desk"], query.get("page", "1"))) if jar.get("desk") else send(to="/desk/sign-in")
        if parts[0] == "kept":
            if parts[1] == "sign-in":
                return send(ask.replace('method="post"', 'onsubmit="event.preventDefault(); localStorage.kept = email.value; '
                                                         'location.href = \'/kept/orders\'"')
                            + "<script>if (localStorage.kept) location.href = '/kept/orders'</script>")
            return send("<p id='who'></p><a href='?page=2'>Older</a><p id='n'></p><script>if (!localStorage.kept) location.href = "
                        "'/kept/sign-in'; who.textContent = 'Signed in as ' + localStorage.kept; n.textContent = 'Page ' + "
                        "(new URLSearchParams(location.search).get('page') || 1)</script>")
        if parts[0] == "sso":
            if query.get("user"):
                return send(to=at.path, sso=query["user"])
            return send("<p>Signed in as %s</p><p>Page %s</p><a href='?page=2'>Older</a>" % (
                jar["sso"], query.get("page", "1"))) if jar.get("sso") else send(
                to="http://%s:%d/id?back=http://%s%s" % (parts[1], port, h.headers["Host"], at.path))
        if form.get("password") == "acme-dev-pass":
            jar["id"] = form["email"]
        return send(to="%s?user=%s" % (query["back"], jar["id"]), id=jar["id"]) if jar.get("id") else send(ask)


def signed_in_test(run, base, endpoint):
    """Tests that sign in, replayed one after another in one browser: whatever the one before left it signed in as."""
    print("== a replay reaches its sign-in whoever the browser is signed in as")
    role = lambda r, n: [{"by": "role", "role": r, "name": n}]  # noqa: E731
    rec_at = "http://desk.localhost:8101"
    goto = lambda path: {"do": "goto", "url": rec_at + path}  # noqa: E731
    press = lambda name, kind="button": {"do": "click", "target": role(kind, name)}  # noqa: E731
    signs = lambda who: [{"do": "fill", "target": role("textbox", "Email"), "text": who},  # noqa: E731
                         {"do": "fill", "target": role("textbox", "Password"), "secret": "login"}, press("Sign in")]

    def rec(lead, start, *steps):
        out = {"replay": 1, "id": "T1", "name": "Page through the orders", "recorded": "r", "replayable": True,
               "app": rec_at, "start": rec_at + start, "lead_in": lead,
               "steps": [{"name": "step %d" % n, "actions": s} for n, s in enumerate(steps, 1)]}
        assert fr.validate(out)
        return out

    def played(recording):
        evs, _, _, err = run(recording, base, settle_ms=100, action_timeout_ms=4000)
        tab = next((e["target"] for e in evs if e["ev"] == "tab"), None)
        text = page_text(endpoint, tab).get("text", "") if tab else ""
        subprocess.run(["curl", "-sf", "%s/json/close/%s" % (endpoint, tab)], capture_output=True)
        last = {k: v for k, v in (evs[-1] if evs else {"err": err[-300:]}).items()}
        return last, " ".join(text.split())
    ends = lambda got, who: got[0] == {"ev": "done"} and "Signed in as %s@example.com" % who in got[1] \
        and "Page 2" in got[1]  # noqa: E731
    older = [press("Older", "link")]
    opens = rec([goto("/desk/orders")] + signs("tester@example.com"), "/desk/orders", older)
    switches = rec([goto("/desk/orders?page=2"), press("Sign out")] + signs("other@example.com"), "/desk/orders", older)
    inside = rec([goto("/desk/orders"), press("Sign out")], "/desk/sign-in", signs("tester@example.com"), older)
    first = rec([], "/desk/sign-in", signs("tester@example.com"), older)
    before = rec([press("Sign out")] + signs("other@example.com"), "/desk/orders", older)
    wrong = []
    for what, recording, who in (
            ("signed out", opens, "tester"), ("signed in, the same test again", opens, "tester"),
            ("one that signs out first, signed in", switches, "other"), ("and again", switches, "other"),
            ("one that opens a page to sign in, signed in as someone else", opens, "tester"),
            ("one that signs in as part of the test, signed in", inside, "tester"),
            ("one that starts on the sign-in page, signed in", first, "tester"),
            ("a recording from before 0.6.6, which starts with the click", before, "other")):
        got = played(recording)
        if not ends(got, who) or "Welcome tip" in got[1] and what != "signed out":
            wrong.append((what, got))
    check(not wrong, "in a cookie: every test that signs in plays to its end one after another, as its own account, and "
                     "what else the app stored stays (%s)" % wrong[:2])
    # Signed out before a test that signs out first: there is no Sign out to click, and the form is there already.
    subprocess.run(["curl", "-sf", "-X", "PUT", "%s/json/new?%s/desk/out" % (endpoint, base)], capture_output=True)
    time.sleep(0.5)
    got = [played(switches)]
    subprocess.run(["curl", "-sf", "-X", "PUT", "%s/json/new?%s/desk/out" % (endpoint, base)], capture_output=True)
    time.sleep(0.5)
    got.append(played(inside))
    check(ends(got[0], "other") and ends(got[1], "tester"),
          "one that signs out first goes straight to the form when nobody is signed in (%s)" % got)
    kept = rec([goto("/kept/orders")] + signs("tester@example.com"), "/kept/orders", older)
    got = [played(kept), played(dict(kept, lead_in=kept["lead_in"][:1] + signs("other@example.com"))), played(opens)]
    check(ends(got[0], "tester") and ends(got[1], "other") and ends(got[2], "tester"),
          "in what the page stores: the same (%s)" % got)
    # A sign-in site of its own: the stack's, on this machine, is signed out too; any other site never is.
    here, away = (rec([goto("/sso/%s/orders" % host)] + signs("%s@example.com" % who), "/sso/%s/orders" % host, older)
                  for host, who in (("id.localhost", "tester"), ("id.example.com", "tester")))
    got = [played(here), played(dict(here, lead_in=here["lead_in"][:1] + signs("other@example.com")))]
    check(ends(got[0], "tester") and ends(got[1], "other"), "with the stack's own sign-in site: the same (%s)" % got)
    got = [played(dict(here, lead_in=[], start=rec_at + "/desk/orders", steps=[{"name": "s", "actions": older}])),
           played(away), played(dict(away, lead_in=away["lead_in"][:1] + signs("other@example.com")))]
    check(got[2][0] == {"ev": "broke", "phase": "lead_in", "reason": "no Email field on the page"}
          and "Signed in as tester@example.com" in got[2][1],
          "a site that isn't this machine's keeps the person's sign-in, and the replay says what it missed (%s)" % got[1:])


def end(proc):
    """Kills a process this test started, with its group, whether or not it already ended (macOS then refuses it)."""
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    proc.wait()


def player_test():
    print("== the player, in a real headless Chrome, on a stand-in page")
    exe = chrome()
    probe = subprocess.run(player_cmd()[:-1] + ["-e", "1"], capture_output=True, text=True, timeout=300) \
        if exe and shutil.which("npx") else None
    if not exe or not probe or probe.returncode != 0:
        print("SKIP no Chrome or no Playwright MCP here: the player is tested by hand (design.md section 41)")
        return
    site = os.path.join(TMP, "site")
    os.makedirs(os.path.join(site, "v2"))
    open(os.path.join(site, "login.html"), "w").write(LOGIN)
    open(os.path.join(site, "teams.html"), "w").write(TEAMS % "Create team")
    open(os.path.join(site, "v2", "teams.html"), "w").write(TEAMS % "Save team")
    open(os.path.join(site, "slow-login.html"), "w").write(SLOW_LOGIN)
    open(os.path.join(site, "orders.html"), "w").write(ORDERS)
    open(os.path.join(site, "named.html"), "w").write(NAMED)

    held, release = threading.Event(), threading.Event()

    class Quiet(__import__("http.server").server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=site, **k)

        def do_GET(self):  # /hold: no answer until the test lets go, so a page that asks for it is stuck, at no cost
            if self.path == "/hold":
                held.set()
                release.wait(120)
            if not Desk.answer(self):
                super().do_GET()

        def do_POST(self):  # the slow sign-in: answers after a second
            if Desk.answer(self, self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()):
                return
            time.sleep(1)
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *a):
            pass
    web = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    app = "http://127.0.0.1:%d" % web.server_address[1]
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    profile = os.path.join(TMP, "profile")
    browser = subprocess.Popen([exe, "--headless=new", "--remote-debugging-address=127.0.0.1",
                                "--remote-debugging-port=%d" % port, "--user-data-dir=%s" % profile, "--no-first-run",
                                "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic",
                                "--host-resolver-rules=MAP *.example.com 127.0.0.1",
                                "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               start_new_session=True)
    endpoint = "http://127.0.0.1:%d" % port
    task = os.path.join(TMP, "player-task")
    os.makedirs(task)
    try:
        for _ in range(100):
            if fp.tab_open(endpoint, None) and subprocess.run(["curl", "-sf", endpoint + "/json/version"],
                                                              capture_output=True).returncode == 0:
                break
            time.sleep(0.1)
        role = lambda r, n: [{"by": "role", "role": r, "name": n}]  # noqa: E731
        rec = {"replay": 1, "id": "T1", "name": "Create a team", "recorded": "2026-12-18T10:00:00", "replayable": True,
               "app": "http://localhost:8101", "start": "http://localhost:8101/teams.html",
               "lead_in": [{"do": "goto", "url": "http://localhost:8101/login.html"},
                           {"do": "fill", "target": role("textbox", "Email"), "text": "tester@example.com"},
                           {"do": "fill", "target": [{"by": "label", "text": "Password"}], "secret": "login"},
                           {"do": "click", "target": role("button", "Sign in")},
                           {"do": "wait", "target": [{"by": "text", "text": "Signed in as tester@example.com"}],
                            "state": "visible"}],
               "steps": [{"name": "fill in the team", "actions": [
                   {"do": "fill", "target": role("textbox", "Team name"), "text": "flow-test-acme-7k2"},
                   {"do": "select", "target": [{"by": "label", "text": "Plan"}], "values": ["Pro"]}]},
                   {"name": "create the team", "actions": [
                       {"do": "click", "target": role("button", "Create team")},
                       {"do": "wait", "target": [{"by": "text", "text": "flow-test-acme-7k2 created"}],
                        "state": "visible"}]}],
               "fresh": [{"label": "Team name", "value": "flow-test-acme-7k2"}]}
        check(fr.validate(rec), "the stand-in recording holds the documented shape")

        def run(recording, app_now, pace=0, **plan_over):
            played, made = fp.prepare(recording, app=app_now)
            plan = dict(fp.player_plan(played, endpoint, task, {"login": "acme-dev-pass"}, pace=pace), **plan_over)
            proc, path = start_player(plan, task)
            out, err = proc.communicate(timeout=120)
            return [json.loads(l) for l in out.splitlines() if l.startswith("{")], made, path, err

        evs, made, path, err = run(rec, app)
        tab = next((e["target"] for e in evs if e["ev"] == "tab"), None)
        page = page_text(endpoint, tab) if tab else {}
        check([e["ev"] for e in evs] == ["ready", "tab", "lead_in", "started", "step", "step", "done"]
              and [e.get("name") for e in evs if e["ev"] == "step"] == ["fill in the team", "create the team"],
              "a full replay: signed in through the lead-in, its start page, each step, done (%s %s)"
              % ([e["ev"] for e in evs], err[-300:]))
        check(made["Team name"] in page.get("text", "") and "%s (Pro)" % made["Team name"] in page.get("text", "")
              and "flow-test-acme-7k2" not in page.get("text", "") and page.get("url") == app + "/teams.html",
              "its tab stays open on the last page, which shows the team made with the fresh name (%s)"
              % page.get("text", "")[:120].replace("\n", " "))
        # A sign-in whose request takes a second, and a lead-in that opens the next address at once (as recorded
        # through the Playwright MCP, which let the page settle after each action): the player waits for the request
        # the click started, so the sign-in isn't cut off. A fresh origin (localhost): no sign-in left from above.
        slow = dict(rec, lead_in=[{"do": "goto", "url": "http://localhost:8101/slow-login.html"}]
                    + rec["lead_in"][1:4] + [{"do": "goto", "url": "http://localhost:8101/teams.html"}])
        check(fr.validate(slow), "the slow sign-in's recording holds the documented shape")
        evs, made, path, err = run(slow, app.replace("127.0.0.1", "localhost"))
        tab = next((e["target"] for e in evs if e["ev"] == "tab"), None)
        page = page_text(endpoint, tab) if tab else {}
        check(evs and evs[-1]["ev"] == "done" and "Signed in as tester@example.com" in page.get("text", ""),
              "a lead-in moves on only once the sign-in's request has its answer, as when it was recorded (%s)"
              % ([evs[-1] if evs else err[-300:], page],))
        # A list that loads more at its end: the tester scrolled there, read it, then opened what had loaded.
        ran = lambda *code: [a for c in code for a in fr.parse_code(c)]  # noqa: E731
        far = {"replay": 1, "id": "T2", "name": "Open a late order", "recorded": "r", "replayable": True,
               "app": "http://localhost:8101", "start": "http://localhost:8101/orders.html", "lead_in": [],
               "steps": [{"name": "scroll to the end", "actions": [fr.scroll_action(
                             "() => { window.scrollTo(0, document.body.scrollHeight); return document.title }")]},
                         {"name": "open order 72", "actions": ran(
                             "await page.locator('role=button[name=\"Open order 72\"]').click();",
                             "await page.getByText('opened 72').waitFor({ state: 'visible' });")},
                         {"name": "back up", "actions": [{"do": "scroll", "target": [{"by": "css", "selector": "h1"}]},
                                                         {"do": "scroll", "y": 300}, {"do": "scroll", "y": 0}]}]}
        check(fr.validate(far), "a recording that scrolls holds the documented shape")
        evs, _, path, err = run(far, app)
        tab = next((e["target"] for e in evs if e["ev"] == "tab"), None)
        page = page_text(endpoint, tab) if tab else {}
        check(evs and evs[-1]["ev"] == "done" and "opened 72" in page.get("text", ""),
              "a replay scrolls where the test did, so what loads there is there to click (%s %s)" % (evs[-1:], err[-300:]))
        evs, _, path, err = run(dict(far, steps=far["steps"][1:]), app, action_timeout_ms=2000)
        check(evs and evs[-1].get("reason") == "no Open order 72 button on the page", "(it isn't without the scroll: %s)" % evs[-1:])
        found = same_elements(app + "/named.html", NAMES)
        apart = [f for f in found if f[1] != f[2]]
        check(len(found) == len(NAMES) and not apart and sum(bool(f[1]) for f in found) > 20,
              "an element named in the role or text engine is found as the tester's own name finds it, for %d names (%s)"
              % (len(found), apart or found[:3]))
        signed_in_test(run, app.replace("127.0.0.1", "desk.localhost"), endpoint)
        # Another tab of the browser doesn't answer: its page is stuck on a request. The replay needs only its own.
        open(os.path.join(site, "stuck.html"), "w").write(
            "<script>const r = new XMLHttpRequest(); r.open('GET', '/hold', false); r.send()</script>")
        subprocess.run(["curl", "-sf", "-X", "PUT", endpoint + "/json/new?" + app + "/stuck.html"], capture_output=True)
        check(held.wait(60), "(the other tab is stuck)")
        evs, made, path, err = run(rec, app)
        tab = next((e["target"] for e in evs if e["ev"] == "tab"), None)
        check([e["ev"] for e in evs][-1:] == ["done"], "a replay plays beside a tab that doesn't answer (%s %s)"
              % (evs[-1:], err[-300:]))
        evs, _, path, err = run(dict(rec, steps=rec["steps"][:1]), app, tab=tab, start=None, lead_in=[])
        check([e["ev"] for e in evs] == ["ready", "tab", "lead_in", "started", "step", "done"] and evs[1]["target"] == tab,
              "and goes on in the tab an earlier part of it left (%s %s)" % (evs, err[-300:]))
        evs, _, path, err = run(dict(rec, steps=rec["steps"][:1]), app, tab="NO-SUCH-TAB", start=None, lead_in=[])
        check(evs and evs[-1].get("reason") == "the page was closed", "or says at once that it was closed (%s)" % evs)
        release.set()
        # The app changed: the button now says Save team. The replay stops at that step, saying why.
        evs, made, path, err = run(rec, app, action_timeout_ms=2000, start=app + "/v2/teams.html")
        broke = evs[-1] if evs else {}
        check(broke.get("ev") == "broke" and broke.get("phase") == "step" and broke.get("n") == 2
              and broke.get("name") == "create the team" and broke.get("reason") == "no Create team button on the page",
              "a step that can't be done: which step, and why in plain words (%s)" % broke)
        # Stopped mid-replay: killed after it said step 1, the page stays as it was, nothing more happens.
        played, made = fp.prepare(rec, app=app)
        proc, path = start_player(fp.player_plan(played, endpoint, task, {"login": "acme-dev-pass"}, pace=30), task)
        tab, ev = None, {}
        for line in proc.stdout:
            ev = json.loads(line)
            tab = ev.get("target") or tab
            if ev["ev"] == "step":
                break
        end(proc)
        check(ev.get("ev") == "step", "(it got to step 1 before it was stopped: %s)" % ev)
        page = page_text(endpoint, tab) if tab else {}
        check(page.get("url") == app + "/teams.html" and "created" not in page.get("text", ""),
              "stopped after step 1: the tab stays on its page, and step 2 never runs (%s)"
              % (page.get("error") or page.get("text", ""))[:120].replace("\n", " "))
    finally:
        release.set()
        end(browser)
        web.shutdown()


def main():
    try:
        for t in (fresh_test, setup_test, users_test, state_test, view_test, callout_test, player_test):
            t()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
