#!/usr/bin/python3
"""A test's commands run again in a real terminal (lib/flowcommands.py): python3 tests/commands_test.py

What a recording keeps to run its command again and what it never keeps, why one can't be run again, and the terminal
itself: real programs and the person's own shell in a pseudo-terminal, played to the end, taken over between two commands
and while one runs, stopped, and ending otherwise than when the test ran. tests/run.py replay_terminal_test runs `flow
replay` the same way on a card."""
import json
import os
import shlex
import shutil
import signal
import sys
import tempfile
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "lib"))
sys.path.insert(0, HERE)
import flowcast as fa  # noqa: E402
import flowcommands as fc  # noqa: E402
import flowplay as fp  # noqa: E402
import flowreplay as fr  # noqa: E402
from pty_term import Term  # noqa: E402

TMP = os.path.realpath(tempfile.mkdtemp(prefix="flow-commands-"))
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def plan(name, steps, **more):
    folder = os.path.join(TMP, name)
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "plan.json")
    json.dump(dict({"state": os.path.join(folder, "state.json"), "folder": folder, "steps": steps, "pace": 0.05}, **more),
              open(path, "w"))
    term = Term([sys.executable, os.path.join(ROOT, "lib", "flowcommands.py"), "--plan", path], folder)

    def state():
        try:
            return json.load(open(os.path.join(folder, "state.json")))
        except (OSError, ValueError):
            return {}
    return term, state, folder


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def sh(script, name="a step", **more):
    return dict({"name": name, "argv": ["sh", "-c", script]}, **more)


def session_test():
    print("== the terminal: each command under a prompt, in one session, and then the person's shell")
    term, state, folder = plan("end", [sh("echo one; test -t 0 && test -t 1 && echo a real terminal"), sh("echo two")])
    check(term.until(lambda: state().get("state") == "done"), "plays every command (%s)" % state())
    text = term.text()
    check("$ sh -c 'echo one" in text and text.index("one\n") < text.index("$ sh -c 'echo two'") < text.rindex("two")
          and "a real terminal" in text and state()["step"] == 2 and state()["message"] == "The replay played every step.",
          "each command under its prompt, with this terminal as its own (%r)" % text)
    time.sleep(0.3)
    check(state()["state"] == "done" and alive(term.pid), "it stays open after its end")
    os.kill(state()["pid"], signal.SIGUSR1)
    check(term.until("mine>") and state()["state"] == "taken_over", "taken over after its end: the person's shell (%r)"
          % term.text()[-200:])
    term.type("pwd; kill -0 $$ && echo pid $$\n")
    check(term.until("pid %d" % term.pid) and folder in term.text(),
          "the shell is this very process, in the commands' folder (%r)" % term.text()[-200:])
    check(term.close() and not alive(term.pid), "closing the terminal ends it")

    print("== taken over between two commands")
    term, state, folder = plan("between", [sh("echo one"), sh("echo two > two.txt")], pace=30,
                               env={"SHOP_REGION": "eu"})
    check(term.until("one\n"), "the first command ran")
    time.sleep(0.3)
    os.kill(term.pid, signal.SIGUSR1)
    check(term.until("mine>", 5), "the shell comes at once (%r)" % term.text()[-200:])
    term.type("echo $SHOP_REGION; ls\n")
    term.until("plan.json", 5)
    check("eu\n" in term.text() and not os.path.exists(os.path.join(folder, "two.txt")) and "echo two" not in term.text()
          and state()["message"] == "You took over at step 1 of 2.",
          "no further command starts, and the shell has the commands' environment (%s)" % state())
    term.close()

    print("== taken over while a command runs")
    term, state, folder = plan("during", [
        sh("echo ready; read answer; echo got $answer; sleep 0.2; echo end"), sh("echo two > two.txt")])
    check(term.until("ready"), "the command waits for a key")
    time.sleep(0.2)
    os.kill(term.pid, signal.SIGUSR1)
    check(term.until(lambda: state().get("state") == "taken_over", 5) and "mine>" not in term.text(),
          "it is the person's at once, and the command stays in front")
    term.type("yes please\n")
    check(term.until("mine>") and "got yes please" in term.text() and "end\n" in term.text(),
          "their keys go to the command, and the shell comes when it ends (%r)" % term.text()[-200:])
    check(not os.path.exists(os.path.join(folder, "two.txt")), "the next command never ran")
    term.close()
    term, state, folder = plan("interrupt", [sh("echo ready; sleep 60", exit=0)])
    term.until("ready")
    os.kill(term.pid, signal.SIGUSR1)
    term.until(lambda: state().get("state") == "taken_over", 5)
    term.type("\x03")
    check(term.until("mine>", 5), "Ctrl+C ends the command they took over, not their terminal")
    term.type("echo still $((40 + 2))\n")
    check(term.until("still 42"), "and the shell takes their keys as any shell does")
    term.close()

    print("== stopped, and the terminal closed")
    term, state, folder = plan("stop", [sh("sh -c 'sleep 77' & echo $! > child; wait"), sh("echo two")])
    term.until(lambda: os.path.exists(os.path.join(folder, "child")) and open(os.path.join(folder, "child")).read().strip())
    child = int(open(os.path.join(folder, "child")).read())
    os.kill(term.pid, signal.SIGTERM)
    check(term.until(lambda: state().get("state") == "stopped") and not alive(child)
          and state()["message"] == "Replay stopped at step 1 of 2.", "Stop ends the command and what it started (%s)"
          % state())
    term.close()
    term, state, folder = plan("hangup", [sh("sh -c 'sleep 77' & echo $! > child; wait")])
    term.until(lambda: os.path.exists(os.path.join(folder, "child")) and open(os.path.join(folder, "child")).read().strip())
    child = int(open(os.path.join(folder, "child")).read())
    check(term.close() and not alive(child) and state().get("state") == "stopped",
          "closing the terminal stops it, with nothing left running (%s)" % state())

    print("== a command that ends otherwise than when the test ran")
    term, state, folder = plan("broke", [sh("exit 3", "export the orders", exit=0), sh("echo two")])
    check(term.until(lambda: state().get("state") == "broke") and state()["message"] == "Couldn't do step 1, export the "
          "orders: it failed (exit 3), and it worked when the test ran" and "echo two" not in term.text(),
          "one that worked then and fails now ends the replay there, saying so (%s)" % state().get("message"))
    os.kill(term.pid, signal.SIGUSR1)
    check(term.until("mine>", 5), "and can be taken over where it is")
    term.close()
    term, state, folder = plan("differs", [sh("exit 0", exit=2), sh("exit 4", exit=2), sh("exit 5", exit=5), sh("echo end")])
    check(term.until(lambda: state().get("state") == "done") and "end\n" in term.text() and state()["message"]
          == "The replay played every step. Step 1 ended differently: it works now, and it failed when the test ran. "
          "So did 1 more.", "one that failed then and ends otherwise now is said, and the replay goes on, as the test did "
          "(%s)" % state().get("message"))
    term.close()
    began = time.time()
    term, state, folder = plan("cut", [sh("echo serving; sleep 60", exit=143, seconds=0.6, cut="time"), sh("echo end")])
    check(term.until(lambda: state().get("state") == "done") and "end\n" in term.text() and time.time() - began < 10,
          "one Flow had stopped runs as long as it did then, and the replay goes on")
    term.close()
    term, state, folder = plan("missing", [{"name": "run it", "argv": ["no-such-program-of-acme"]}])
    check(term.until(lambda: state().get("state") == "broke") and "no-such-program-of-acme isn’t on this machine"
          in term.text(), "a program that isn't there is said in the terminal (%r)" % term.text()[-120:])
    term.close()


def kept_test():
    print("== what a recording keeps to run its command again, and never keeps")
    base = {"PATH": "/usr/bin:/bin", "HOME": "/home/tester", "SHOP_REGION": "eu", "API_TOKEN": "from-the-machine"}
    env = dict(base, FLOW_ENV_MARKS=fa.env_marks(base), PATH="/work/venv/bin:/usr/bin:/bin", VIRTUAL_ENV="/work/venv",
               SHOP_MODE="fast", SHOP_SECRET="s3cr3t-value", ORDERS_DB="postgres://shop:pw-of-acme@db/orders",
               CLAUDE_CODE_SESSION="1", TERM="dumb")
    run = fa.kept_run(["shop", "orders"], {"of": "copy", "path": ""}, stdin=None, env=env)
    check(run["env"] == {"SHOP_MODE": "fast", "VIRTUAL_ENV": "/work/venv"} and run["path"][0] == "/work/venv/bin"
          and run["withheld"] == ["ORDERS_DB", "SHOP_SECRET"],
          "what the test itself set, and nothing else of the machine's; a credential only by name (%s)" % run)
    text = json.dumps(run) + env["FLOW_ENV_MARKS"]
    check(not [v for v in ("s3cr3t-value", "pw-of-acme", "from-the-machine", "/home/tester") if v in text],
          "no value of a credential, nor of the machine's own environment, is written anywhere")
    check(fa.kept_run(["curl", "-H", "Authorization: Bearer abcdefghijkl"], {"of": "card", "path": ""}, stdin=None,
                      env={})["argv"] is None, "a command with a credential in it is not kept")
    login = fa.kept_run(["shop", "login", "--password={{login_password}}"], {"of": "card", "path": ""}, stdin=None, env={})
    check(login["argv"][-1] == "--password={{login_password}}" and fa.shown_command(login["argv"])
          == "shop login '--password={{login_password}}'", "one that names the stack's login is, by that name")

    def given(data, how="file"):
        if how == "pipe":
            r, w = os.pipe()
            os.write(w, data)
            os.close(w)
            got = fa.given_input(r)
            os.close(r)
            return got
        with tempfile.TemporaryFile() as f:
            f.write(data)
            f.seek(0)
            got = fa.given_input(f.fileno())
            return got, f.read()
    check(given(b"id,total\n42,10\n") == ("id,total\n42,10\n", b"id,total\n42,10\n") and given(b"")[0] == ""
          and given(b"password=hunter2-of-acme")[0] is False and given(b"\xff\x00")[0] is False
          and given(b"x" * 70000)[0] is False,
          "a small file given as input is kept, and still all there for the command; a credential, a big or binary one isn't")
    check(given(b"42\n", "pipe") is False, "what is piped in is not, and said to be missing")
    r, w = os.pipe()
    open_pipe = fa.given_input(r)
    os.close(w)
    with open(os.devnull) as none:
        check(open_pipe is None and [fa.given_input(r), given(b"", "pipe"), fa.given_input(none.fileno())] == [""] * 3,
              "input that had already ended ends again in a replay, so a command that reads all of it never hangs")
    os.close(r)
    out = os.path.join(TMP, "echo.cast")
    fa.record(["sh", "-c", "echo your password is hunter2-of-acme"], TMP, out, live=None, stdin=None,
              run=login, shown=["sh", "-c", "echo {{login_password}}"], secrets=["hunter2-of-acme"])
    kept = open(out).read()
    check("hunter2-of-acme" not in kept and "{{login_password}}" in kept and json.loads(kept.splitlines()[0])["flow"]["run"]
          == login, "a login filled in as the command starts is hidden wherever the command prints it")


def cast(card, name, argv, exit=0, run=None, **flow):
    header = {"version": 2, "width": 100, "height": 30, "duration": 0.2, "command": fa.shown_command(argv),
              "flow": dict({"exit": exit, "duration": 0.2, "cut": None, "base": None}, **({"run": run} if run else {}), **flow)}
    fa.write(os.path.join(card, "test-casts", name + ".cast"), header, [[0.1, "out\r\n"]])


def card_with(name, scenarios, **record):
    card, tree = os.path.join(TMP, name), os.path.join(TMP, name + "-tree")
    os.makedirs(os.path.join(tree, "bin"))
    os.makedirs(os.path.join(card, fr.FOLDER))
    json.dump({"worktree": tree}, open(os.path.join(card, "state.json"), "w"))
    json.dump(dict({"v": 1, "scenarios": scenarios}, **record), open(os.path.join(card, "test-record.json"), "w"))
    open(os.path.join(tree, "bin", "shop"), "w").write("#!/bin/sh\necho \"$@\"\n")
    os.chmod(os.path.join(tree, "bin", "shop"), 0o755)
    return card, tree


def scenario(sid, *casts, **more):
    return dict({"id": sid, "name": "Test " + sid, "via": "cli", "result": "pass",
                 "exchanges": [{"kind": "cli", "cast": "test-casts/%s.cast" % c} for c in casts]}, **more)


def offer_test():
    print("== which tests' commands can be replayed, and why the others can't")
    at = lambda of, path="": {"of": of, "path": path}  # noqa: E731
    card, tree = card_with("offers", [
        scenario("T1", "T1-a", "T1-b", steps=[{"name": "export the orders", "ms": 40}],
                 checks=[{"id": "c1", "what": "the file has them", "exchange": 1},
                         {"id": "c2", "what": "it says so", "exchange": 0, "step": 0}]),
        scenario("T2", "T2"), scenario("T3", "T3"), scenario("T4", "T4"), scenario("T5", "T5"), scenario("T6", "gone"),
        scenario("T7", "T7"), scenario("T8", "T8"), scenario("T9", "T9")])
    cast(card, "T1-a", ["bin/shop", "orders", "export"])
    cast(card, "T1-b", ["cat", "orders.csv"], run={"argv": ["cat", "orders.csv"], "in": at("worktree")})
    cast(card, "T2", ["shop", "--token=abcdefghijk"])
    cast(card, "T3", ["cat"], run={"argv": ["cat"], "in": at("worktree"), "input": False})
    cast(card, "T4", ["ls"], run={"argv": ["ls"], "in": at("copy")})
    cast(card, "T5", ["python3", "tools/t5.py"], run={"argv": ["python3", "tools/t5.py"], "in": at("worktree")})
    cast(card, "T7", ["shop"], run={"argv": ["shop"], "in": at("worktree"), "withheld": ["SHOP_SECRET_OF_ACME"]})
    cast(card, "T8", ["bin/shop", "--out", "/nowhere/yet.csv"])
    cast(card, "T9", ["python3", "-c", "print(1)"])
    view = fp.view(card, fr, None, "offers", offered=False, why_not="cant_replay.no_browser", terminal=True)
    t1 = view["tests"]["T1"]
    check(t1["replayable"] and t1["steps"] == ["export the orders", "the file has them"]
          and t1["commands"] == ["bin/shop orders export", "cat orders.csv"] and t1["page"] is False,
          "a test's commands are its steps, each named by its check, with no browser on the machine (%s)" % t1)
    why = {sid: (x.get("reason") or {}).get("code") for sid, x in view["tests"].items()}
    check(why == {"T1": None, "T2": fc.HIDDEN, "T3": fc.INPUT, "T4": fc.FOLDER_GONE, "T5": fc.SCRIPT_GONE,
                  "T6": fc.NO_COMMANDS, "T7": fc.HIDDEN, "T8": None, "T9": None},
          "each that can't be says why: a credential, piped input, its folder, its script, nothing kept (%s)" % why)
    argvs = [["shop"], ["shop", ""], ["shop", "it's", "a \"b\" c", "x\ny", "back\\slash", "--to=é", "$HOME", "'", "''", " "]]
    check([fc._words(shlex.join(a)) for a in argvs] == argvs and fc._words("shop 'cut") is None and fc._words(" ") is None,
          "an older recording's command reads back as the arguments it was, whatever is in them (%r)"
          % [fc._words(shlex.join(a)) for a in argvs])
    older = fp.view(card, fr, None, "offers")["tests"]["T1"]
    check(not older["replayable"] and older["reason"]["code"] == fp.NOT_BROWSER,
          "an app that opens no terminal for it is told it can't, and never starts it unseen (%s)" % older)
    got = [str(fc.folder_of(s, card, tree)) for s in fc.steps(card, scenario("T1", "T1-a", "T1-b"))]
    os.makedirs(os.path.join(card, "suite-env", "src"))
    got += [str(fc.folder_of(s, card, tree)) for s in fc.steps(card, scenario("T1", "T1-a", "T1-b"))]
    check(got == [tree, tree, os.path.join(card, "suite-env/src"), tree],
          "an older recording runs in the card's worktree, or in the copy of a card whose tests ran in one (%s)" % got)


def merge_test():
    print("== a test with page steps and commands, and one part that can't be replayed")
    page = {"replay": 1, "id": "T1", "name": "Import, then look", "recorded": "r1", "replayable": True, "start":
            "http://localhost:8101/orders", "lead_in": [], "app": "http://localhost:8101",
            "steps": [{"name": "open the orders", "actions": [{"do": "goto", "url": "http://localhost:8101/orders"}]},
                      {"name": "see the new one", "actions": [{"do": "goto", "url": "http://localhost:8101/orders/42"}]}],
            "fresh": [{"label": "Order", "value": "acme-7k2"}]}
    card, tree = card_with("merge", [scenario("T1", "T1", via="ui"), scenario("T2", "T2", via="ui")],
                           values=[{"label": "Customer", "value": "acme-9x1", "fresh": True},
                                   {"label": "Unused", "value": "never-5n5", "fresh": True}])
    cast(card, "T1", ["bin/shop", "import", "acme-7k2", "acme-9x1", "http://localhost:8101/orders"],
         run={"argv": ["bin/shop", "import", "acme-7k2", "acme-9x1", "http://localhost:8101/orders"],
              "in": {"of": "worktree", "path": ""}, "app": "http://localhost:8101"})
    cast(card, "T2", ["shop", "--token=abcdefghijk"])
    ran = os.stat(os.path.join(card, "test-casts", "T1.cast")).st_mtime - 0.2

    class Recordings:
        """lib/flowreplay.py with a recording of this test's own, whatever shape its validation holds today."""
        FOLDER, WHY_NO_STEPS = fr.FOLDER, fr.WHY_NO_STEPS
        clean_setup, clean_needs = staticmethod(fr.clean_setup), staticmethod(fr.clean_needs)
        rec = page

        def load(self, path):
            return dict(self.rec, id=os.path.basename(str(path))[:-5])
    stand = Recordings()
    record = json.load(open(os.path.join(card, "test-record.json")))
    kinds = lambda r: ["command" if "command" in s else s["name"] for s in r["steps"]]  # noqa: E731
    rec = fp.recording(card, "T1", stand, record, tree)
    check(kinds(rec) == ["open the orders", "see the new one", "command"], "without times: the page, then the commands")
    stand.rec = dict(page, times=[ran - 5, ran + 5])
    rec = fp.recording(card, "T1", stand, record, tree)
    check(kinds(rec) == ["open the orders", "command", "see the new one"]
          and [(p["kind"], p["first"]) for p in fp.parts(rec)] == [("page", 1), ("commands", 2), ("page", 3)]
          and [v["value"] for v in rec["fresh"]] == ["acme-7k2", "acme-9x1"],
          "with them: in the order they ran, with the fresh values each uses (%s)" % kinds(rec))
    played, made = fp.prepare(rec, app="http://localhost:9202")
    step = played["steps"][1]
    cmd = fc.ready(step["command"], card, tree, {"PATH": "/bin"}, swap=lambda v: fp.substitute(v, step["swap"]))
    check(cmd["argv"] == ["bin/shop", "import", made["Order"], made["Customer"], "http://localhost:9202/orders"]
          and cmd["folder"] == tree and played["steps"][2]["actions"][0]["url"] == "http://localhost:9202/orders/42"
          and "swap" not in rec["steps"][1],
          "a command gets the same new values and addresses as the page (%s)" % cmd["argv"])
    left = fp.recording(card, "T2", stand, record, tree)
    check(kinds(left) == ["open the orders", "see the new one"] and left["left_out"] == {"part": "commands", "reason":
          fc.HIDDEN}, "commands that can't be run again are left out, and said, and the page still plays")
    left = fp.recording(card, "T1", stand, record, tree, page=False)
    check(kinds(left) == ["command"] and left["left_out"] == {"part": "page", "reason": "cant_replay.no_browser"},
          "and the page where there is no browser")
    stand.rec = dict(page, steps=[], place=[{"by": "css", "selector": "#install"}])
    look = fp.recording(card, "T9", stand, record, tree)
    plan = fp.player_plan(fp.prepare(look)[0], "http://127.0.0.1:1", card, {})
    check([p["kind"] for p in fp.parts(look)] == ["page"] and plan["steps"] == [] and plan["start"] and plan["of"] == 0
          and plan["place"] and fp.ended_message("done", step=0, of=0) == "The replay opened the page this test looked at.",
          "a test that only looked at a page opens it, at its place, with no steps (%s)" % plan)
    login = {"name": "x", "command": "shop {{login_password}}", "run": {"argv": ["shop", "{{login_password}}"], "in":
             {"of": "worktree", "path": ""}, "input": "{{login_email}}\n"}, "exit": 0, "seconds": 1, "cut": None}
    cmd = fc.ready(login, card, tree, {}, login={"email": "tester@example.com", "password": "acme-dev-pass"})
    check(cmd["argv"][1] == "acme-dev-pass" and cmd["input"] == "tester@example.com\n" and "acme-dev-pass" not in cmd["shown"],
          "a login is filled in only in what runs, never in what shows")
    try:
        fc.ready(login, card, tree, {}, login={})
        check(False, "with no login file it says so")
    except fc.NeedsLogin:
        check(True, "with no login file it says so")


def main():
    try:
        for t in (kept_test, offer_test, merge_test, session_test):
            t()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
