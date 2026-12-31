#!/usr/bin/python3
"""A machine works on so many changes at a time, and the rest wait their turn (design.md section 55):
python3 tests/line_test.py

The real engine with the stand-in agents (tests/fake_agent.py) and a throwaway HOME, as tests/norefuse_test.py runs
it, on a machine set to work on one change at a time: a review holds the turn; a plan approved for the card's owner
then ends at once with the build asked for, and its status says it waits in line; a build started in a terminal
waits in place, saying its place once, with no step and no clock; the machine's capacity lists the line; and when the
review is done the build starts by itself and the ask is gone."""
import json
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import norefuse_test as nf  # noqa: E402
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowres  # noqa: E402

check = rt.check
ASKED = ".build-asked.json"


def at_a_time(n):
    path = os.path.join(rt.CONFIG, "machine.json")
    data = json.load(open(path))
    data["changes_at_a_time"] = n
    json.dump(data, open(path, "w"))


def line_test():
    print("== the line: one change at a time on this machine, the next one waits its turn and starts by itself")
    at_a_time(1)
    scope = flowres.turn_scope(os.path.join(rt.HOME, ".cache", "flow"))
    a = nf.review_env("line-review")
    review_folder = os.path.join(a.work, "review-feature")
    until = os.path.join(a.count, "review-test-may-end")
    review = nf.start(a, ["review", "https://github.com/acme/app/pull/7", "--yes", "--no-triage"],
                      env={"FAKE_SLOW": "test", "FAKE_SLOW_UNTIL": until}, log=os.path.join(a.count, "review.log"))
    b = rt.Env("line-build")
    folder = os.path.join(b.work, "TEST-41")
    run = None
    try:
        testing = nf.wait_until(lambda: nf.entry_doing(review_folder, "running.review.test"), what="the review's test pass")
        check(testing and flowres.line(scope)["working"] == ["review-feature"],
              "a review holds one of the machine's turns for its whole run (%s)" % flowres.line(scope))
        if not testing:
            return
        rt.new_card(b, "TEST-41")

        # Approve plan, as the card's owner starts it for the person's click (FLOW_INTENT): the plan is approved, the
        # build is asked for, and the command ends instead of waiting in place.
        r = b.run("approve", env={"FLOW_INTENT": "c-approve"})
        s = b.json("status", "--json")
        stages = {x["name"]: x["status"] for x in s.get("stages") or []}
        check(r.returncode == 0 and "waits its turn" in r.stdout and "1 change at a time" in r.stdout,
              "approving a plan while the machine is full ends at once, saying the build waits its turn (%r)"
              % r.stdout.strip()[-160:])
        check(stages.get("approve") == "done" and stages.get("implement") != "done"
              and os.path.exists(os.path.join(folder, ASKED)),
              "the plan is approved, nothing is built yet, and the build is asked for")
        check(isinstance((s.get("line") or {}).get("asked"), int) and s["next"]["action"] == "run"
              and s["next"]["state"] == "running",
              "the card's status says the build waits in line, and asks nothing of the person (%r, %r)"
              % (s.get("line"), s["next"].get("state")))

        # In a terminal there is no owner to hand the wait to: the build waits in place, and says so once.
        log = os.path.join(b.count, "run.log")
        run = nf.start(b, ["run"], log=log)

        def waiting():
            mine = [x for x in nf.entries(folder) if x.get("pid") == run.pid]
            return mine and mine[0].get("waits")
        nf.wait_until(waiting, what="the build's waiting entry")
        waits = waiting() or {}
        check(waits.get("res") == "turn" and waits.get("n") == 1 and waits.get("of") == 1 and run.poll() is None,
              "a build started in a terminal waits for a turn: first in line, one at a time (%r)" % waits)
        said = open(log).read()
        check(said.count("Waiting its turn on this machine, number 1 in line (it works on 1 change at a time)") == 1
              and "Ctrl+C" in said, "it says once where it stands and how to cancel (%r)" % said.strip()[-200:])

        def progress():
            path = os.path.join(folder, "events.jsonl")
            rows = [json.loads(line) for line in open(path)] if os.path.exists(path) else []
            return [x for x in rows if x["type"] == "progress" and x["command"] == "run"]
        held = progress()
        check(all(x["state"] == "waiting" and not x["step"] and not x["started"] for x in held),
              "while it waits it has no step and no clock (%r)" % [(x["state"], x["step"]) for x in held])
        cap = b.json("capacity", "--json", "--no-doctor")
        check(cap.get("line") == {"limit": 1, "working": ["review-feature"], "waiting": ["TEST-41"]},
              "the machine's capacity lists the line: one at a time, the review at work, the build waiting (%r)"
              % cap.get("line"))
        s = b.json("status", "--json")
        check(s["next"]["state"] == "running" and not [x for x in s.get("needs_you") or []],
              "the waiting card needs nothing from its person")

        # The review is done: its turn is free, and the build starts by itself.
        open(until, "w").write("go")
        review.wait(timeout=300)
        run.wait(timeout=600)
        check(run.returncode == 0, "once the review is done, the build has its turn and runs to its end")
        ran = [x for x in progress()[len(held):] if x["step"]]
        check(ran and ran[0]["step"] == 1 and ran[0]["started"], "its first step and its clock start only then")
        s = b.json("status", "--json")
        check(not os.path.exists(os.path.join(folder, ASKED)) and not s.get("line"),
              "and the ask is gone, so it is never built a second time from it")
        check(flowres.line(scope) == {"limit": None, "working": [], "waiting": []},
              "the line is empty at the end (%s)" % flowres.line(scope))
    finally:
        if run is not None:
            nf.stop(run)
        open(until, "w").write("go")
        nf.stop(review)


def no_wait_test():
    print("== the line: with a turn free, approving builds at once, as before")
    at_a_time(3)
    e = rt.Env("line-free")
    rt.new_card(e, "TEST-42")
    r = e.run("approve", env={"FLOW_INTENT": "c-approve-2"})
    s = e.json("status", "--json")
    stages = {x["name"]: x["status"] for x in s.get("stages") or []}
    check(r.returncode == 0 and "waits its turn" not in r.stdout and stages.get("implement") == "done"
          and not os.path.exists(os.path.join(e.work, "TEST-42", ASKED)) and not s.get("line"),
          "a plan approved while the machine has room is built in the same go (%r)" % stages.get("implement"))


def service_test():
    """What the app reads and changes of the line, through the service's own routes."""
    print("== the service: the machine's number, who works and who waits, and Build next")
    import tempfile
    from pathlib import Path
    import flowapi
    root = Path(tempfile.mkdtemp(prefix="flow-line-api-", dir=rt.TMP))
    work, config = root / "work", root / "config"
    conf = config / "machine.json"
    config.mkdir()
    conf.write_text(json.dumps({"work_dir": str(work), "cache_dir": str(root / "cache")}))

    def card(name, title, kind=None):
        d = work / name
        d.mkdir(parents=True)
        (d / "state.json").write_text(json.dumps(dict({"title": title, "branch": name}, **({"kind": kind} if kind else {}))))
        return d
    a, b, c = card("shop-a", "Coupon codes"), card("review-shop-b", "Faster search", "review"), card("shop-c", "Gift cards")
    settings = lambda: json.loads(conf.read_text())  # noqa: E731
    api = flowapi.Api(["flow"], str(work), "t", "v", config_dir=str(config), settings=settings)
    was = flowres.turn_limit
    flowres.turn_limit = lambda: settings().get("changes_at_a_time") or 3
    claims = []
    try:
        scopes = {"turn": str(api.turn_scope())}

        def ask(folder, what="running.run"):
            claim = flowres.Claim(flowres.card_of(folder), folder, {"conversation:build": "turn", "turn": "x"}, what, scopes=scopes)
            claim.try_take()
            claims.append(claim)
            return claim
        code, view = api.route("GET", "/api/machine/line", {}, None)
        check(code == 200 and view == {"limit": 3, "working": [], "waiting": []},
              "a machine works on 3 changes at a time until its number says otherwise (%s)" % view)
        code, view = api.route("POST", "/api/machine/line", {}, {"limit": 1})
        check(code == 200 and view["limit"] == 1 and settings().get("changes_at_a_time") == 1,
              "POST /api/machine/line keeps the number in this machine's settings (%s)" % view)
        for bad in (0, 13, "2", True, None, 1.5):
            try:
                api.route("POST", "/api/machine/line", {}, {"limit": bad})
                check(False, "%r is not a number of changes" % (bad,))
            except flowapi.ApiError as e:
                check(e.code == 400, "%r is refused" % (bad,))
        check(settings().get("changes_at_a_time") == 1, "and a refused number changes nothing")
        try:
            api.route("POST", "/api/tasks/shop-c/line/first", {}, {})
            check(False, "a card that waits for no turn cannot be put first")
        except flowapi.ApiError as e:
            check(e.code == 409, "a card that waits for no turn is told so, not put first")
        ask(a), ask(b, "running.review"), ask(c)
        view = api.route("GET", "/api/machine/line", {}, None)[1]
        check(view["working"] == [{"name": "shop-a", "title": "Coupon codes", "kind": "build"}]
              and view["waiting"] == [{"name": "review-shop-b", "title": "Faster search", "kind": "review"},
                                      {"name": "shop-c", "title": "Gift cards", "kind": "build"}],
              "the line names who works and who waits, in the order they go (%s)" % view)
        check(api.card_line(b) == {"n": 1, "of": 1} and api.card_line(c) == {"n": 2, "of": 1} and api.card_line(a) is None,
              "each card that waits knows its place; the one at work waits for nothing")
        code, view = api.route("POST", "/api/tasks/shop-c/line/first", {}, {})
        check(code == 200 and [x["name"] for x in view["waiting"]] == ["shop-c", "review-shop-b"]
              and [x["name"] for x in view["working"]] == ["shop-a"],
              "Build next puts a card first among the ones that wait, and stops nothing (%s)" % view)
        for claim in claims:
            claim.try_take()
        check(api.card_line(c) == {"n": 1, "of": 1} and api.card_line(b) == {"n": 2, "of": 1}, "and each says its new place")
        view = api.route("POST", "/api/machine/line", {}, {"limit": 2})[1]
        got = (not claims[2].try_take(), bool(claims[1].try_take()), api.card_line(c), api.card_line(b))
        check(got == (True, True, None, {"n": 1, "of": 2}),
              "a bigger number lets the first in line start, and only that one (%s)" % (got,))
        view = api.route("GET", "/api/machine/line", {}, None)[1]
        check(view["limit"] == 2 and [x["name"] for x in view["working"]] == ["shop-a", "shop-c"]
              and [x["name"] for x in view["waiting"]] == ["review-shop-b"], "the line says so (%s)" % view)
    finally:
        for claim in claims:
            claim.release()
        flowres.turn_limit = was


def main():
    try:
        rt.setup_home()
        os.environ["FLOW_AGENT_CHROME"] = os.path.join(rt.BIN, "chrome")
        service_test()
        line_test()
        no_wait_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
