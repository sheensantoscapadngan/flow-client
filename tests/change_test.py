#!/usr/bin/python3
"""Tests a change worked out in the conversation about something on a card (app/docs/design.md section 49,
lib/flowchange.py): python3 tests/change_test.py

The unit part runs the tool (lib/flowdecidemcp.py propose_change) and the store on a hand-made folder; the cli part runs
flow with tests/fake_agent.py and a throwaway HOME (as tests/record_test.py does): a passage's thread proposes, the
person says yes, and it goes into the plan before the build, and is a decision Flow makes after it.
"""
import json
import os
import re
import subprocess
import sys
import threading
import traceback

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowchange as fc  # noqa: E402
import flowdecidemcp as dm  # noqa: E402
import flowdraft as fd  # noqa: E402

check = rt.check

JSON_CHANGE = {"summary": "The export's answer has the total of the orders in it", "form": "code", "language": "json",
               "before": '{\n  "file": "orders.csv"\n}', "after": '{\n  "file": "orders.csv",\n  "total": 42\n}',
               "also_changes": ["The export page shows the total"], "stays_the_same": ["The file itself"],
               "breaks": "", "expect": "The answer has `total`"}


def tool_test():
    print("== change: the tool a conversation hands a change to Flow with")
    spec = {"noun": "change", "items": [{"key": "ask:abc123", "title": "", "options": []}], "asking": {}}
    check([t["name"] for t in dm.tools(spec)] == ["propose_change"]
          and [t["name"] for t in dm.tools(dict(spec, noun="question"))] == ["record_decision"],
          "a conversation about anything on the card has propose_change, a decision's its own")

    def refused(**args):
        try:
            dm.call(spec, "propose_change", dict(JSON_CHANGE, **args))
            return ""
        except dm.Refused as e:
            return str(e)
    entry, said = dm.call(spec, "propose_change", JSON_CHANGE, now=lambda: 5)
    c = entry["change"]
    check(entry["key"] == "ask:abc123" and c["form"] == "code" and c["language"] == "json"
          and c["also"] == ["The export page shows the total"] and c["stays"] == ["The file itself"]
          and c["after"].endswith('"total": 42\n}') and "never that it is made" in said,
          "the change is kept as given, its lines and all, and the agent is told it makes nothing")
    fenced = dm.call(spec, "propose_change", dict(JSON_CHANGE, before="```json\n{}\n```"))[0]["change"]
    check(fenced["before"] == "{}", "a code fence around it is not part of it")
    check("the same" in refused(after=JSON_CHANGE["before"]) and "what will be true" in refused(summary=" ")
          and "only the part that changes" in refused(after="x" * (dm.SHAPE_MAX + 1)) and refused(before="") == "",
          "nothing changed, nothing said, or too long to read is refused in words that say what would do")
    for bad in ("record_decision", "nope"):
        try:
            dm.call(spec, bad, {})
            check(False, "%s is no tool of this conversation" % bad)
        except dm.Refused:
            check(True, "%s is no tool of this conversation" % bad)
    check(fd.build_kinds({}, "thread:ask:abc123", True) == ["decision", "evidence"]
          and "plan_change" in fd.build_kinds({}, "thread:rules:R1", True),
          "the draft pass never offers a change where the conversation works them out itself")


def store_test():
    print("== change: what the card keeps of them")
    d = os.path.join(rt.TMP, "change-store")
    os.makedirs(d)
    p = dm.change_call(JSON_CHANGE)
    a = fc.propose(d, "ask:one111", p, turn=1, conversation="thread-s1")
    b = fc.propose(d, "ask:one111", dict(p, summary="With the total and the currency"), turn=2)
    other = fc.propose(d, "ask:two222", p, turn=1)
    shown = fc.shown(d)
    check([c["id"] for c in shown["ask:one111"]] == [b["id"]] and shown["ask:one111"][0]["state"] == "open"
          and [c["id"] for c in shown["ask:two222"]] == [other["id"]]
          and not any(k in json.dumps(shown) for k in ("before", "orders.csv")),
          "a newer one in the same conversation replaces the last, and the status holds a line for each, never the item")
    check(fc.whole(d, b["id"])["after"] == p["after"] and fc.whole(d, "../../etc") == {} and fc.find(d, "x/../y") is None,
          "the whole of it is a file of its own, by an id that cannot leave the folder")

    # Two clicks at once: one of them counts.
    got = []
    ts = [threading.Thread(target=lambda: got.append(fc.settle(d, b["id"], "plan", was=("open",))[1])) for _ in range(8)]
    [t.start() for t in ts], [t.join() for t in ts]
    check(got.count(True) == 1, "clicked twice at once, it is taken once (%s)" % got)
    check(fc.for_plan(d)[0]["id"] == b["id"], "it waits for the plan's conversation")
    fc.plan_changed(d)
    check(fc.find(d, b["id"])["state"] == "plan", "a plan that changed before it was told of it does not say it yet")
    fc.plan_told(d, [b["id"]])
    fc.plan_changed(d)
    check(fc.find(d, b["id"])["state"] == "planned" and not fc.for_plan(d), "told, and the plan changed: the plan says it")
    w = fc.propose(d, "ask:three33", p, turn=1)
    fc.settle(d, w["id"], "waits", was=("open",))
    check([c["id"] for c in fc.waiting(d)] == [w["id"]] and [c["id"] for c in fc.for_plan(d)] == [w["id"]],
          "one that waits for the first build goes into the plan instead when that is opened to change first")
    fc.settle(d, w["id"], "dismissed")
    fc.settle(d, other["id"], "dismissed", was=("open",))
    said = fc.answers(d)
    check(sorted(x["how"] for x in said) == ["accepted", "dismissed", "dismissed"] and a["id"] not in [x["id"] for x in said],
          "what was answered is known to the record's draft; one a newer replaced was never answered")

    # However many were talked through, a status read stays one small file.
    for n in range(fc.KEEP_SETTLED + 40):
        x = fc.propose(d, "ask:many%03d" % n, dict(p, after=p["after"] + "\n" + "x" * 6000), turn=1)
        fc.settle(d, x["id"], "dismissed")
    left = [n for n in os.listdir(os.path.join(d, fc.FOLDER))]
    check(len(fc.load(d)) <= fc.KEEP_SETTLED + 1 and len(left) <= fc.KEEP_SETTLED + 2
          and os.path.getsize(os.path.join(d, fc.FILE)) < 60000,
          "old settled ones go with their files, so the card never grows with them (%d files, %d bytes)"
          % (len(left), os.path.getsize(os.path.join(d, fc.FILE))))
    md = fc.as_markdown(p, "API routes\n\nPOST /orders/export")
    check("## As it is\n\n```json" in md and '"total": 42' in md and "- The file itself" in md and "POST /orders/export" in md,
          "the agent that makes it reads exactly what the person was shown")


FIRST = "About this passage (Behaviours):\n\n> An empty list is 0.\n\n"
EMPTY = {"summary": "An empty list is an error", "form": "text", "before": "An empty list is 0.",
         "after": "An empty list is an error.", "also_changes": ["The test for an empty list"]}


def planned_card(name, branch):
    """A card with its plan written and not approved yet, and how the app talks to it: talk (a turn about something on
    the card, whose agent proposes `change`), answer (Make this change, Not now, Cancel), shown (its rows)."""
    e = rt.Env(name)
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", branch)
    e.run("plan", "--turn", "--message", "export orders", env={"FAKE_PLAN_ANSWER": "yes"})
    e.run("plan", "--done")

    def talk(key, words, change=None):
        r = e.run("thread", key, "--turn", "--message", words,
                  env={"FAKE_THREAD_PROPOSE": json.dumps(change)} if change else {})
        return [x for x in (json.loads(y) for y in r.stdout.splitlines() if y.startswith("{")) if x.get("type") == "flow"]

    def answer(cid, how, **body):
        return e.json("record", "--add-decision", e.body({"thread_change": dict({"id": cid, "answer": how}, **body)}),
                      "--json")

    def shown(key):
        return e.json("status", "--json")["changes"].get(key) or []
    return e, os.path.join(e.work, branch), talk, answer, shown


def first_build_test():
    e, _, talk, answer, shown = planned_card("change-first", "TEST-91")
    talk("ask:dddd4444", FIRST + "Change this: name the list's size", EMPTY)
    waits = shown("ask:dddd4444")[0]["id"]
    go = os.path.join(e.count, "implement-go")
    run = subprocess.Popen([rt.FLOW, "approve"], cwd=e.repo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           env=dict(e.env, FAKE_SLOW="implement", FAKE_SLOW_UNTIL=go))

    def building():
        return any(x["name"] == "implement" and x["status"] == "running" for x in e.json("status", "--json")["stages"])
    check(rt.wait_for(building), "first build: it is being written")
    out = answer(waits, "make", about=["A1"])
    check(out["change"]["state"] == "waits" and "plan" not in out and "fix" not in out
          and shown("ask:dddd4444")[0]["state"] == "waits", "first build: said yes to meanwhile, it waits for that build (%s)" % out)
    check(answer(waits, "undo")["change"]["state"] == "open" and answer(waits, "make", about=["A1"])["change"]["state"] == "waits",
          "first build: it can be taken back until it is made")
    open(go, "w").close()
    run.wait()
    row = shown("ask:dddd4444")[0]
    made = [d for d in e.json("status", "--json")["record"]["decisions"] if d["id"] == row.get("decision")]
    check(row["state"] == "decision" and len(made) == 1 and made[0]["after_build"] == "asked" and made[0]["about"] == ["A1"],
          "first build: once it is written, the change is a decision Flow makes, with nothing to press (%s)" % row)


def cli_test():
    e, task, talk, answer, shown = planned_card("change", "TEST-90")
    first, empty = FIRST, EMPTY

    said = talk("ask:aaaa1111", first + "What if it were an error?")
    prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[-1])["prompt"]
    check("mcp__decide__propose_change" in prompt and "\"What if it returned the total?\" is a question" in prompt
          and not [x for x in said if x["event"] == "change_proposed"] and not shown("ask:aaaa1111"),
          "asked about, the agent has the tool and says when it is for; a question proposes nothing")

    said = talk("ask:aaaa1111", "Change this: make it an error", empty)
    card = [x["change"] for x in said if x["event"] == "change_proposed"]
    check(len(card) == 1 and card[0]["after"] == "An empty list is an error." and card[0]["also"]
          and [c["state"] for c in shown("ask:aaaa1111")] == ["open"] and "adds" not in card[0]
          and "An empty list is 0." in open(os.path.join(task, "plan.md")).read() or card[0]["before"],
          "asked to change it, the change is shown whole under the reply, and nothing is made")
    draft = e.json("record", "--draft", "TEST-90", "--session", "thread:ask:aaaa1111", "--json", cwd=rt.TMP)
    check(draft["proposals"] == [] and e.n("draft-record") == 0,
          "what the reply offers is never offered a second time as a decision, and no pass is run for it")
    talk("ask:aaaa1111", "say which list", dict(empty, summary="An empty list is an error that names the list"))
    now = shown("ask:aaaa1111")
    check(len(now) == 1 and now[0]["id"] != card[0]["id"] and "names the list" in now[0]["summary"],
          "adjusted, the newer one replaces it")

    # Before the build: into the plan, by the plan's own conversation.
    out = answer(now[0]["id"], "make")
    check(out["change"]["state"] == "plan" and out["plan"] == "open" and shown("ask:aaaa1111")[0]["state"] == "plan"
          and not e.json("status", "--json")["discuss"].get("points"),
          "before the build it goes into the plan: no decision, no fix (%s)" % out)
    back = answer(now[0]["id"], "undo")
    check(back["change"]["state"] == "open" and answer(now[0]["id"], "make")["change"]["state"] == "plan",
          "taken back while the plan was not told, and said yes to again")
    e.run("plan", "--turn", "--message", "Change the plan: %s" % now[0]["summary"], env={"FAKE_TURN_FAIL": "1"}, expect=1)
    check(shown("ask:aaaa1111")[0]["state"] == "plan" and not shown("ask:aaaa1111")[0].get("told"),
          "a turn that failed heard nothing: it is told again")
    e.run("plan", "--turn", "--message", "Change the plan: %s" % now[0]["summary"],
          env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_CHANGE": "An empty list is an error that names it."})
    told = json.loads(open(e.count + "/plan-turn-prompts").read().splitlines()[-1])["prompt"] \
        if os.path.exists(e.count + "/plan-turn-prompts") else ""
    at = re.search(r"(/\S+/changes/ch-[0-9a-f]{10}\.md)", told)
    check(at and "An empty list is an error" in open(at.group(1)).read() and "do not ask about it again" in told,
          "the plan's conversation reads exactly what was agreed (%s)" % told[-300:])
    check(shown("ask:aaaa1111")[0]["state"] == "planned", "once the plan changed, the row says the plan has it")

    e.run("plan", "--done")
    e.run("approve")
    built = e.json("status", "--json")
    check(any(x["name"] == "implement" and x["status"] == "done" for x in built["stages"]), "the change is built")

    # After the build: a decision, told what was agreed, and a fix.
    talk("ask:bbbb2222", first + "Change this: give the total back too", JSON_CHANGE)
    cid = shown("ask:bbbb2222")[0]["id"]
    out = answer(cid, "make", about=["A1"])
    points = [p for p in e.json("status", "--json")["discuss"]["points"] if p.get("change_of")]
    row = shown("ask:bbbb2222")[0]
    check(out["fix"] == "pending" and out["after_build"] == "asked" and out["change"]["decision"] == out["id"]
          and row["state"] == "decision" and row["decision"] == out["id"] and out["about"] == ["A1"]
          and out["from"]["conversation"].startswith("thread-") and "give the total back" in out["from"]["quote"]
          and [x["what"] for x in out["expect"]] == ["The answer has `total`"],
          "after the build it is a decision like any change, with its source and what the tests will look for (%s)" % out)
    note = points[-1]["note"]
    path = re.search(r"(/\S+/changes/ch-[0-9a-f]{10}\.md)", note)
    check(path and '"total": 42' in open(path.group(1)).read() and len(note) < 1500,
          "its fix names the file with exactly what was agreed, and the card's status stays small")
    again = answer(cid, "make")
    check(again["change"]["decision"] == out["id"]
          and len([x for x in e.json("status", "--json")["record"]["decisions"] if x["chosen"] == JSON_CHANGE["summary"]]) == 1,
          "a second click makes no second decision")
    talk("ask:bbbb2222", "Change this: and the currency", dict(JSON_CHANGE, summary="With the currency too"))
    both = shown("ask:bbbb2222")
    check([c["state"] for c in both] == ["decision", "open"], "one being made and the next one waiting both show")
    check(answer(both[1]["id"], "dismiss")["change"]["state"] == "dismissed"
          and [c["state"] for c in shown("ask:bbbb2222")] == ["decision"], "Not now puts it away, and only it")
    gone = e.run("record", "--add-decision", e.body({"thread_change": {"id": "ch-0000000000", "answer": "make"}}), expect=1)
    path = e.run("record", "--add-decision", e.body({"question": "x", "chosen": "y", "after_build": "asked",
                                                     "agreed": "../../etc/passwd"}), expect=1)
    check(gone.returncode == 1 and path.returncode == 1, "a change that is not there, or a file that is not one, is refused")

    # Finished: what it does is changed by a new change.
    json.dump({"finished": "2026-01-01T00:00:00", "why": "marked"}, open(os.path.join(task, "done.json"), "w"))
    talk("ask:cccc3333", first + "Change this: round it up", empty)
    prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[-1])["prompt"]
    check("propose_change" not in prompt and not shown("ask:cccc3333"), "a finished change offers none")


def said_whole(card):
    """Runs one card's checks in a thread: one that stops on an error fails the suite."""
    try:
        card()
    except Exception:  # noqa: BLE001
        check(False, "%s ran to its end:\n%s" % (card.__name__, traceback.format_exc()))


def main():
    try:
        tool_test()
        store_test()
        rt.setup_home()
        print("== change: worked out in the conversation, into the plan before the build, a decision after it")
        cards = [threading.Thread(target=said_whole, args=(f,)) for f in (cli_test, first_build_test)]
        [x.start() for x in cards], [x.join() for x in cards]
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
