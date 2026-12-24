#!/usr/bin/python3
"""Tests what a chat on the person's own change hands Flow through its tools (app/docs/design.md section 53):
python3 tests/chat_tools_test.py [unit|cli|kept]

The unit part calls the tools (lib/flowdecidemcp.py, noun "chat") as an agent would; the cli part runs chat turns with
the stand-in agent, which calls the tools Flow gave it (tests/fake_agent.py FAKE_CHAT_CALLS), and reads the card after; the kept part has an
edit asked for while Flow works on the code made by the running service."""
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.request

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowdecidemcp as dm  # noqa: E402
import flowintent  # noqa: E402

check = rt.check
CHANGE = {"summary": "Archived orders are left out of the export", "before": "Every order is exported",
          "after": "Archived orders are left out"}
FINDINGS = {"*": [], "review-bugs": [
    {"id": "BUG-1", "severity": "high", "title": "Anyone can read another shop's export", "file": "calc.js", "line": 1,
     "failure_scenario": "Open /orders/42 signed in to another shop", "fix": "Check the shop"},
    {"id": "BUG-2", "severity": "high", "title": "The export link never ends", "file": "calc.js", "line": 1,
     "failure_scenario": "Open an old link", "fix": "End it after a day"}]}


def refused(spec, name, args):
    try:
        dm.call(spec, name, args)
    except dm.Refused as e:
        return str(e)
    return None


def unit_test():
    print("== a chat's tools: a decision on anything the card holds by its title, a change, a step, an edit for later")
    spec = {"noun": "chat", "key": "discuss", "steps": {"push": "this change has no pull request yet, so offer open_pr"},
            "items": [
                {"key": "plan:Q1", "title": "How long are exports kept?", "options": ["30 days", "90 days"], "open": True},
                {"key": "review-security/SEC-1", "title": "Anyone can read another shop's export", "fixed": True,
                 "options": ["Fix it", "Drop", "Later"], "open": True, "then": {"Fix it": " Flow makes it."}},
                {"key": "rec:2", "title": "How are exports sent?", "also": ["By email"], "options": []}]}

    def names(**more):
        return [x["name"] for x in dm.tools(dict(spec, **more))]
    check(names() == ["record_decision", "propose_change", "offer_step"] and names(held=True)[-1] == "edit_later"
          and names(plan=True) == ["offer_step"], "an edit is kept for later only while Flow works on the code; the plan's "
                                                  "chat only offers its approval")
    entry, said = dm.call(spec, "record_decision", {"about": "how long are exports kept", "choice": "30 DAYS", "why": "enough"},
                          now=lambda: 5)
    check(entry == {"key": "plan:Q1", "choice": "30 days", "why": "enough", "at": 5} and "Recorded on" in said,
          "a question is found by its title, and an option taken in its own words")
    entry, said = dm.call(spec, "record_decision", {"about": "another shop's export", "choice": "fix it", "why": ""})
    check(entry["key"] == "review-security/SEC-1" and entry["choice"] == "Fix it" and said.endswith("Flow makes it."),
          "a finding by part of its title, its button's words, and what follows")
    check(dm.call(spec, "record_decision", {"about": "By email", "choice": "A link", "why": ""})[0]["key"] == "rec:2",
          "a decision made before is found by its answer too")
    check("word for word one of" in (refused(spec, "record_decision", {"about": "review-security/SEC-1", "choice": "Maybe"}) or "")
          and "nothing on this change is called" in (refused(spec, "record_decision", {"about": "Dark mode", "choice": "x"}) or ""),
          "a finding takes only its buttons' words, and an unknown title is refused with the ones there are")
    check("offer open_pr" in (refused(spec, "offer_step", {"step": "push"}) or "")
          and refused(spec, "offer_step", {"step": "rm"}) and dm.call(spec, "offer_step", {"step": "open_pr"})[0]["step"] == "open_pr",
          "a step that doesn't apply is refused, saying which one does")
    check(refused(spec, "edit_later", {"edit": "x"}) and refused(dict(spec, held=True), "edit_later", {"edit": " "})
          and dm.call(dict(spec, held=True), "edit_later", {"edit": "Use a tab"})[0]["edit"] == "Use a tab"
          and refused(dict(spec, plan=True), "offer_step", {"step": "push"}), "each tool only where it belongs")

    print("== the request an edit waits in: one per chat, needing the chat and the code")
    k = flowintent.KINDS["chat.edit"]
    check(k.wants({"chat": "discuss"}) == {"conversation:discuss": "turn", "code": "write"}
          and k.wants({"chat": "c2"}) == {"conversation:chat-c2": "turn", "code": "write"}, "it waits for the code to be free")
    first = flowintent.make("chat.edit", {"chat": "c2", "edits": ["a"]})
    flowintent.merge_into([first], flowintent.make("chat.edit", {"chat": "c2", "edits": ["b", "a"]}))
    apart = flowintent.merge_into([first], flowintent.make("chat.edit", {"chat": "discuss", "edits": ["c"]}))
    check(first["args"]["edits"] == ["a", "b"] and apart is None, "a second one joins it, one from another chat doesn't")
    for bad in ({}, {"edits": []}, {"edits": [" "]}, {"edits": "x"}):
        try:
            k.check(dict(bad, chat="c2"))
            check(False, "edits %r are refused" % bad)
        except ValueError:
            pass


def draft_test():
    print("== the draft of the record leaves out what the chat's tools did in the newest turn")
    import flowdraft as fd
    d = os.path.join(rt.TMP, "draft-handled")
    os.makedirs(os.path.join(d, "conversations"))
    state = {"kind": "build", "stages": {"discuss": {"session_id": "s1"}}}

    def kinds(*events, **kw):
        with open(os.path.join(d, "conversations", "discuss-s1.jsonl"), "w") as f:
            for x in events:
                f.write(json.dumps(dict({"type": "flow"}, **x)) + "\n")
        return fd.draft_input(d, state, {}, "discuss", approved=True, **kw)["kinds"]
    start, every = {"event": "turn_start", "text": "hi"}, ["decision", "evidence", "pull_request", "update_base", "plan_change"]
    check(kinds(start) == every, "a turn that only talked may have settled anything")
    check(kinds(start, {"event": "recorded"}) == every[1:]
          and kinds(start, {"event": "change_proposed"}) == every[1:4]
          and kinds(start, {"event": "step_offered", "step": "update_base"}) == ["decision", "evidence", "pull_request", "plan_change"],
          "a decision recorded, a change proposed or an update offered is not offered a second time")
    check(kinds(start, {"event": "recorded"}, start) == every and kinds(start, {"event": "recorded"}, said="Keep it") == every,
          "only the newest turn counts, and never against what the person typed")


def flow_lines(r):
    return [x for x in (json.loads(y) for y in r.stdout.splitlines() if y.startswith("{")) if x.get("type") == "flow"]


def named(lines, event):
    return [x for x in lines if x.get("event") == event]


def cli_test():
    print("== a chat on a built change")
    e = rt.Env("chat-tools")
    rt.new_card(e, "TEST-95")
    task = os.path.join(e.work, "TEST-95")
    e.run("approve", env={"FAKE_REVIEW_FINDINGS": json.dumps(FINDINGS), "FAKE_AUTOFIX": "",
                         "FAKE_AUTOFIX_DEFER": "BUG-1,BUG-2"}, expect=None)

    def findings():
        f = e.json("status", "--json")["findings"]
        return {x["key"]: x for x in f["open"]}, {x["key"]: x for x in f.get("decided") or []}

    def points():
        m = re.search(r"```json\n(.*?)\n```", open(os.path.join(task, "discuss-notes.md")).read(), re.S)
        return json.loads(m.group(1))["points"]

    def talk(words, calls=(), chat=None, **env):
        if calls:
            json.dump(calls, open(os.path.join(e.count, "chat-calls.json"), "w"))
        r = e.run(*((["chat", chat] if chat else ["discuss"]) + ["--turn", "--message", words]), env=env)
        return flow_lines(r)

    def said():
        return [json.loads(x) for x in open(os.path.join(e.count, "chat-said"))]
    left = findings()[0]
    one = next((k for k, f in left.items() if "another shop" in f["title"]), None)
    two = next((k for k, f in left.items() if "never ends" in f["title"]), None)
    if not (one and two):
        check(False, "the build left both findings to decide (%s)" % sorted(left))
        return

    lines = talk("Drop the link one, links are private", [["record_decision", {
        "about": "The export link never ends", "choice": "Drop", "why": "Links are private"}]])
    rec = named(lines, "recorded")
    check(rec and rec[0]["finding"] == {"key": two, "decision": "drop", "note": "Links are private"}
          and two in findings()[1] and two not in findings()[0],
          "a finding decided in the chat is recorded through the tool and shown under the reply (%s)" % said()[-1:])

    lines = talk("What do you think of the other?", FAKE_CHAT_POINT=json.dumps(
        {"id": "D9", "decision": "drop", "finding": one, "note": "not worth it"}))
    check(one in findings()[0] and not named(lines, "recorded")
          and any("Nothing is recorded" in x["message"] for x in named(lines, "warning")),
          "a decision the turn only wrote in its notes decides nothing, and the chat says so")

    lines = talk("Fix the first one here", [["record_decision", {"about": one, "choice": "Fix it", "why": "Check the shop"}]],
                 FAKE_CHAT_POINT=json.dumps({"id": "D9", "decision": "change", "status": "applied", "finding": one,
                                             "note": "agreed", "summary": "The shop is checked"}))
    made = [p for p in points() if p.get("finding") == one]
    rec = named(lines, "recorded")
    check(len(made) == 1 and made[0]["status"] == "applied" and made[0]["summary"] == "The shop is checked"
          and rec and rec[0]["fixes_due"] is False,
          "a fix decided and made in the same turn is one point, made, with nothing left to start (%s)" % made)

    lines = talk("Leave archived orders out", [["propose_change", CHANGE]])
    got = named(lines, "change_proposed")
    listed = e.json("status", "--json")["changes"].get("discuss") or []
    check(got and got[0]["change"]["summary"] == CHANGE["summary"] and listed and listed[-1]["state"] == "open",
          "a change is proposed under the chat's reply, and makes nothing by itself")
    out = e.json("record", "--add-decision", e.body({"thread_change": {"id": listed[-1]["id"], "answer": "make"}}), "--json")
    row = [d for d in e.json("status", "--json")["record"]["decisions"] if d.get("chosen") == CHANGE["summary"]]
    check(out.get("change", {}).get("state") == "decision" and len(row) == 1, "Make this change makes it Flow's decision")

    lines = talk("Actually keep them for a year", [["record_decision", {
        "about": CHANGE["summary"], "choice": "Archived orders older than a year are left out", "why": "Audits"}]])
    rec = named(lines, "recorded")
    now = {d["chosen"]: d for d in e.json("status", "--json")["record"]["decisions"]}
    check(rec and rec[0]["chosen"].startswith("Archived orders older") and now[CHANGE["summary"]]["status"] != "current"
          and now[rec[0]["chosen"]]["status"] == "current",
          "a decision made before is changed by its title, the new one replacing it")

    lines = talk("Push it, then open the PR", [["offer_step", {"step": "push"}], ["offer_step", {"step": "open_pr"}]])
    check([x["step"] for x in named(lines, "step_offered")] == ["open_pr"] and "offer open_pr" in said()[-2][1],
          "with no pull request, a push is refused by the tool and opening one is offered as its button")

    prompt_file = os.path.join(e.count, "discuss-turn-prompts")
    told = [json.loads(x)["prompt"] for x in open(prompt_file)]
    check("mcp__decide__record_decision" in told[0] and sum("What this chat may do has changed" in p for p in told) == 0
          and sum("Commit, stash" in p or "commit, stash" in p for p in told) == 1,
          "the chat is told once, in its opening, what it may do")
    state = json.load(open(os.path.join(task, "state.json")))
    state["stages"]["discuss"].pop("open_rule")
    json.dump(state, open(os.path.join(task, "state.json"), "w"))
    talk("hello again")
    talk("and again")
    told = [json.loads(x)["prompt"] for x in open(prompt_file)]
    check(["What this chat may do has changed" in p for p in told[-2:]] == [True, False],
          "one that began before is told once")
    marks = json.load(open(os.path.join(e.count, "discuss-turn-cwd")))
    check((marks["FLOW_CHAT"], marks["FLOW_CODE_HELD"]) == ("1", None), "its turns are marked as a chat for the guard")
    talk("Make the fixes")
    e.run("discuss", "--turn", "--edit", "--message", "Make the fixes I decided now")
    marks = json.load(open(os.path.join(e.count, "discuss-turn-cwd")))
    check(marks["FLOW_CHAT"] is None, "a turn Flow starts to make the decided fixes is not")

    print("== while Flow works on the code")
    c = e.json("chat", "--new", "--json")["id"]
    talk("Hi", chat=c)
    import chats_test as ct
    holder = ct.Holder(task, ".lock-discuss", "discuss")
    lines = talk("Use a tab there", [["edit_later", {"edit": "Use a tab in calc.js"}]], chat=c)
    check(any("couldn't keep that edit" in x["message"] for x in named(lines, "warning")),
          "with no service to keep it, the person is told the edit doesn't wait")
    api = ct.api_for(e)
    took = {}

    def later():
        took["lines"] = list(api.route("POST", "/api/tasks/TEST-95/chats/%s/edits" % c, {}, {"edits": ["Use a tab in calc.js"]})[1])
    was = open(os.path.join(e.repo, "calc.js")).read()
    api.env["FAKE_CHAT_EDIT"] = "1"
    th = threading.Thread(target=later)
    th.start()
    time.sleep(2)
    early = open(os.path.join(e.repo, "calc.js")).read()
    holder.end()
    th.join(180)
    last = ct.prompts(e, "chat")[-1]["prompt"]
    check(early == was and open(os.path.join(e.repo, "calc.js")).read() != was
          and "make what I asked for: Use a tab in calc.js" in last and "edit_later, when" not in last,
          "a kept edit waits for the code, then is made in its chat with the whole of its powers")


def kept_test():
    """An edit asked for while Flow works on the code, kept by the running service and made by itself once it is free."""
    print("== a kept edit, with Flow running")
    import chats_test as ct
    e = rt.Env("chat-kept")
    rt.new_card(e, "TEST-98")
    task = os.path.join(e.work, "TEST-98")
    e.run("approve", expect=None)
    c = e.json("chat", "--new", "--json")["id"]
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    machine = os.path.join(rt.CONFIG, "machine.json")
    before = open(machine).read()
    json.dump(dict(json.loads(before), home_port=port), open(machine, "w"))
    calc = os.path.join(e.repo, "calc.js")
    holder = None
    try:
        token = json.loads(e.run("home", "start", "--json").stdout.strip().splitlines()[-1])["token"]

        def kept(states):
            return [x for x in flowintent.load(task) if x["kind"] == "chat.edit" and x["state"] in states]

        def ask(words, edit):
            json.dump([["edit_later", {"edit": edit}]], open(os.path.join(e.count, "chat-calls.json"), "w"))
            return named(flow_lines(e.run("chat", c, "--turn", "--message", words)), "edits_kept")
        holder = ct.Holder(task, ".lock-discuss", "discuss")
        was = open(calc).read()
        told = ask("Use a tab there", "Use a tab in calc.js")
        check(told and told[0]["edits"] == ["Use a tab in calc.js"] and rt.wait_for(lambda: kept(("saved",)), 20),
              "an edit asked for while Flow works on the code is kept on the card, and the chat says so (%s)" % told)
        got = kept(("saved",))[0]
        req = urllib.request.Request("http://127.0.0.1:%d/api/tasks/TEST-98/intents/%s" % (port, got["id"]), method="DELETE",
                                     headers={"Authorization": "Bearer " + token})
        urllib.request.urlopen(req, timeout=60).close()
        check(rt.wait_for(lambda: not kept(("saved",)), 20), "Cancel drops it")
        turns = len(ct.prompts(e, "chat"))
        ask("Use two spaces there", "Use two spaces in calc.js")
        rt.wait_for(lambda: kept(("saved",)), 20)
        open(os.path.join(e.count, "chat-edit"), "w").close()
        time.sleep(3)
        check(open(calc).read() == was and len(ct.prompts(e, "chat")) == turns + 1, "nothing is made while the code is held")
        holder.end()
        check(rt.wait_for(lambda: open(calc).read() != was, 60), "the edit is made by itself once the code is free")
        last = ct.prompts(e, "chat")[-1]["prompt"]
        check("make what I asked for: Use two spaces in calc.js" in last and "Use a tab" not in last.split("make what I asked for")[-1],
              "in the chat it was asked in, without the one that was cancelled")
        check(rt.wait_for(lambda: not kept(("saved", "running")), 60)
              and open(calc).read().count("chat edit") == 1, "once, and nothing is left waiting")
    finally:
        if holder:
            holder.end()
        e.run("home", "stop", expect=None)
        open(machine, "w").write(before)


if __name__ == "__main__":
    part = sys.argv[1] if len(sys.argv) > 1 else None
    if part in (None, "unit"):
        unit_test()
        draft_test()
    if part in (None, "cli"):
        rt.setup_home()
        cli_test()
    if part in (None, "kept"):
        if part:
            rt.setup_home()
        kept_test()
    print("\n%s" % ("ALL PASSED" if not rt.failures else "%d FAILED:\n  %s" % (len(rt.failures), "\n  ".join(rt.failures))))
    sys.exit(1 if rt.failures else 0)
