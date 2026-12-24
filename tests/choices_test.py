#!/usr/bin/python3
"""Tests when the card shows what the build chose without the person (app/docs/design.md section 50):
python3 tests/choices_test.py

A build sent back by the simplicity check chooses again, so its choices show once that check has let it stand, while the
reviews still run. Runs flow with tests/fake_agent.py and a throwaway HOME (as tests/change_test.py does).
"""
import json
import os
import subprocess
import sys
import threading
import traceback

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import change_test as ct  # noqa: E402

rt = ct.rt
check = rt.check

FIRST = [{"summary": "An empty list shows nothing", "reason": "the page has no place for an error",
          "expect": [{"what": "An empty list shows nothing", "via": "screen"}]}]
SECOND = [{"summary": "An empty list shows 0, not an error", "reason": "the page has no place for an error",
           "expect": [{"what": "An empty list shows 0", "via": "screen"}]},
          {"summary": "Kept the helper in calc.js", "reason": "one caller", "expect": []}]


def card(name, branch):
    """A card with its plan written, and how to start its build held at a step: start(step, env) and stage(name)."""
    e, task, talk, answer, shown = ct.planned_card(name, branch)
    go = os.path.join(e.count, "go")

    def start(held, **env):
        return subprocess.Popen([rt.FLOW, "approve"], cwd=e.repo, stdout=open(os.path.join(e.count, "run.log"), "w"),
                                stderr=subprocess.STDOUT, env=dict(e.env, FAKE_SLOW=held, FAKE_SLOW_UNTIL=go, **env))

    def look():
        s = e.json("status", "--json")
        return {"stages": {x["name"]: x["status"] for x in s["stages"]},
                "chose": [d["summary"] for d in s["run"]["deviations"]],
                "decisions": [d["question"] for d in s["decisions"] if d["source"] == "deviation"],
                "look": [x["id"] for x in ((s.get("record") or {}).get("attention") or {}).get("look") or []]}
    return e, task, start, look, lambda: open(go, "w").close(), answer


def sent_back_test():
    """Held at the simplicity check of a build it sends back once: nothing listed until it lets the build stand."""
    e, task, start, look, go, _ = card("choices-back", "TEST-101")
    run = start("simplicity-gate", FAKE_GATE_FAILS="1", FAKE_DEVIATIONS=json.dumps([FIRST, SECOND]), FAKE_AUTOFIX="none")
    check(rt.wait_for(lambda: look()["stages"].get("gate") == "running", 40), "sent back: the simplicity check runs")
    now = look()
    check(now["stages"]["implement"] == "done" and os.path.exists(os.path.join(task, "deviations.md"))
          and not (now["chose"] or now["decisions"] or now["look"]),
          "sent back: the code is written, and nothing it chose is listed while it can still be sent back (%s)" % now)
    go()
    run.wait()
    now = look()
    check(run.returncode == 0 and open(os.path.join(e.count, "modes")).read().split() == ["implement", "gate-retry"]
          and now["chose"] == now["decisions"] == [d["summary"] for d in SECOND] and "deviation:1" in now["look"],
          "sent back: what the build that stood chose is listed, never the first one's (%s)" % now)


def stands_test():
    """Held at a review: the choices show while the reviews run, each can be changed, and the change is made."""
    e, task, start, look, go, answer = card("choices-stand", "TEST-102")
    run = start("review-security", FAKE_DEVIATIONS=json.dumps(SECOND), FAKE_AUTOFIX="none")
    check(rt.wait_for(lambda: look()["stages"].get("review-security") == "running", 40), "stands: the reviews run")
    now = look()
    check(now["chose"] == [d["summary"] for d in SECOND] and "deviation:1" in now["look"],
          "stands: past the simplicity check, what it chose is listed while the reviews run (%s)" % now)
    out = e.json("record", "--add-decision", e.body({"question": SECOND[0]["summary"], "chosen": "An empty list is an error",
                                                     "supersedes": "deviation:1", "after_build": "asked"}), "--json")
    check(out.get("fix") == "pending" and look()["stages"].get("review-security") == "running",
          "stands: one is changed while the reviews run, and saved at once (%s)" % out)
    now = look()
    check("deviation:1" not in now["look"], "stands: changed, it no longer asks for a second look (%s)" % now)
    go()
    run.wait()
    check(run.returncode == 0, "stands: the build ends as it does without the change")


def no_check_test():
    """No simplicity check on the card: listed as soon as the build is written. And one from before the mark, always."""
    e, task, start, look, go, _ = card("choices-off", "TEST-103")
    state = os.path.join(task, "state.json")
    data = json.load(open(state))
    data["lanes"] = ["review-bugs", "review-security"]
    json.dump(data, open(state, "w"))
    run = start("review-security", FAKE_DEVIATIONS=json.dumps(SECOND), FAKE_AUTOFIX="none")
    check(rt.wait_for(lambda: look()["stages"].get("review-security") == "running", 40), "no check: the reviews run")
    now = look()
    check("gate" not in now["stages"] and "deviation:1" in now["look"], "no check: what it chose is listed (%s)" % now)
    go()
    run.wait()
    data = json.load(open(state))
    kept = dict(data["stages"]["implement"])
    data["stages"]["implement"].pop("settled")
    json.dump(data, open(state, "w"))
    check("deviation:1" in look()["look"], "a card from before this was marked shows them as it always did")
    data["stages"]["implement"] = dict(kept, settled=None)
    json.dump(data, open(state, "w"))
    check(not look()["chose"], "one being built again shows none until it stands")
    data["pr_now"] = {"at": "2026-01-01T00:00:00", "opened": "2026-01-01T00:00:00"}
    json.dump(data, open(state, "w"))
    check(look()["chose"], "a pull request opened early shows them: nothing writes that build again")


def main():
    try:
        rt.setup_home()
        print("== choices: shown once the simplicity check lets the build stand")

        def whole(test):
            try:
                test()
            except Exception:  # noqa: BLE001
                check(False, "%s ran to its end:\n%s" % (test.__name__, traceback.format_exc()))
        cards = [threading.Thread(target=whole, args=(f,)) for f in (sent_back_test, stands_test, no_check_test)]
        [x.start() for x in cards], [x.join() for x in cards]
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not rt.failures else "%d FAILED:\n  %s" % (len(rt.failures), "\n  ".join(rt.failures))))
    return 1 if rt.failures else 0


if __name__ == "__main__":
    sys.exit(main())
