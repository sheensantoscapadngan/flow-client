#!/usr/bin/python3
"""What each model call used (lib/flowusage.py) and the Testing role (lib/flowrunners.py): python3 tests/usage_test.py

Pure, except the CLI checks, which run bin/flow on a temporary work folder. The samples are written from each tool's
documented output (Claude Code's stream-json result, Codex's `exec --json` events and its plain words, Gemini CLI's
stream-json result), with invented numbers."""
import json
import os
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "lib"))
import flowrunners as fr  # noqa: E402
import flowusage as fu  # noqa: E402

failures = []
DEFAULTS = json.load(open(os.path.join(ROOT, "config.defaults.json")))


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def lines(*events):
    return [json.dumps(e) + "\n" for e in events]


CLAUDE_RUN = lines(
    {"type": "system", "subtype": "init", "session_id": "s-1", "model": "claude-opus-5-5", "tools": []},
    {"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": "Checked /orders/42."}],
                                      "usage": {"input_tokens": 5, "output_tokens": 2}}},
    {"type": "result", "subtype": "success", "is_error": False, "duration_ms": 61000, "num_turns": 4,
     "result": "All four checks pass.", "session_id": "s-1", "total_cost_usd": 0.5125,
     "usage": {"input_tokens": 1200, "output_tokens": 3400, "cache_read_input_tokens": 90000,
               "cache_creation_input_tokens": 4000},
     "modelUsage": {"claude-opus-5-5": {"inputTokens": 1200, "outputTokens": 3400, "cacheReadInputTokens": 90000,
                                        "cacheCreationInputTokens": 4000, "costUSD": 0.5, "contextWindow": 200000},
                    "claude-haiku-5-5": {"inputTokens": 300, "outputTokens": 40, "cacheReadInputTokens": 0,
                                         "cacheCreationInputTokens": 0, "costUSD": 0.0125}}})
CODEX_RUN = lines(
    {"type": "thread.started", "thread_id": "th-7"},
    {"type": "turn.started"},
    {"type": "item.completed", "item": {"id": "i0", "type": "agent_message", "text": "Done."}},
    {"type": "turn.completed", "usage": {"input_tokens": 52000, "cached_input_tokens": 40000, "output_tokens": 1800}})
CODEX_WORDS = ["OpenAI Codex v0.0.0\n", "--------\n", "codex\n", "The review is written.\n", "tokens used\n", "12,345\n"]
GEMINI_RUN = lines(
    {"type": "init", "timestamp": "2026-12-20T10:00:00Z", "session_id": "g-1", "model": "gemini-2.5-pro"},
    {"type": "message", "role": "assistant", "content": "Looks fine.", "delta": True},
    {"type": "result", "status": "success",
     "stats": {"total_tokens": 9100, "input_tokens": 8000, "output_tokens": 1100, "cached": 3000, "duration_ms": 900,
               "tool_calls": 2}})


def meter(tool, feed, **kw):
    m = fu.Meter(tool, **kw)
    for line in feed:
        m.line(line)
    return m


def parsers_test():
    print("== each tool's output")
    m = meter("claude", CLAUDE_RUN)
    check(m.used() == {"input": 1500, "output": 3440, "cache_read": 90000, "cache_write": 4000, "tokens": 98940,
                       "cost": 0.5125} and m.model == "claude-opus-5-5",
          "Claude: every model the run used (its modelUsage), the cost it reported, and the model it started on")
    only_usage = [l for l in CLAUDE_RUN[:2]] + lines(dict(json.loads(CLAUDE_RUN[2]), modelUsage={"x": {"contextWindow": 1}}))
    check(meter("claude", only_usage).used() == {"input": 1200, "output": 3400, "cache_read": 90000,
                                                 "cache_write": 4000, "tokens": 98600, "cost": 0.5125},
          "Claude without counts per model: its result's usage")
    c = meter("codex", CODEX_RUN)
    check(c.used() == {"input": 12000, "cache_read": 40000, "output": 1800, "tokens": 53800} and c.session == "th-7",
          "Codex --json: its input less what was cached, the cached part, its output, no cost, and its thread")
    check(meter("codex", CODEX_WORDS).used() == {"tokens": 12345}
          and meter("codex", ["[2026-12-20T10:00:00] tokens used: 9876\n"]).used() == {"tokens": 9876},
          "Codex without --json: the one count it prints last, on its own line or after a colon")
    g = meter("gemini", GEMINI_RUN)
    check(g.used() == {"input": 5000, "cache_read": 3000, "output": 1100, "tokens": 9100} and g.model == "gemini-2.5-pro",
          "Gemini: its input less what was cached, the cached part, its output")
    check(meter("gemini", lines({"type": "result", "status": "success", "stats": {"total_tokens": 700}})).used()
          == {"tokens": 700}, "Gemini with only a total: the total")
    extra = lines(dict(json.loads(CLAUDE_RUN[2]), surprise={"nested": [1, 2]}, usage=dict(
        json.loads(CLAUDE_RUN[2])["usage"], server_tool_use={"web_search_requests": 3})))
    check(meter("claude", extra).used()["tokens"] == 98940, "fields Flow doesn't know are left alone")


def garbage_test():
    print("== nothing countable records nothing, and nothing raises")
    junk = ["", "\n", "not json\n", "{broken\n", "[1, 2]\n", "null\n", b"\xff\xfe\n", json.dumps({"type": "result"}) + "\n",
            json.dumps({"type": "result", "usage": "many", "modelUsage": [1], "total_cost_usd": "free"}) + "\n",
            json.dumps({"type": "result", "usage": {"input_tokens": True, "output_tokens": -4}}) + "\n",
            json.dumps({"type": "turn.completed", "usage": None}) + "\n", "tokens used\n", "lots\n"]
    for tool in fr.TOOLS:
        m = meter(tool, junk)
        check(m.used() is None, "%s: a run that printed nothing countable used nothing" % tool)
    d = tempfile.mkdtemp(prefix="flow-usage-")
    check(fu.record(meter("claude", junk), "test", "testing", card_dir=d, machine_dir=d) is None
          and not os.path.exists(os.path.join(d, fu.FILE)), "nothing is written for it")
    boom = fu.Meter("claude", on_end=lambda m: 1 / 0)
    boom.end()
    check(boom.ended, "a recording that fails never reaches the run")
    with open(os.path.join(d, fu.FILE), "w") as f:
        f.write("garbage\n" + json.dumps({"role": "testing", "tokens": "x"}) + "\n" +
                json.dumps({"role": "testing", "tokens": 10, "at": "2026-12-20T10:00:00Z"}) + "\n")
    check([e["tokens"] for e in fu.read(os.path.join(d, fu.FILE))] == [10], "a usage file's broken lines are skipped")


def kept_session_test():
    print("== a live session's turn is its own share of what the process used")
    first = json.loads(CLAUDE_RUN[2])
    second = dict(first, total_cost_usd=0.8125, modelUsage={"claude-opus-5-5": {
        "inputTokens": 1700, "outputTokens": 4400, "cacheReadInputTokens": 150000, "cacheCreationInputTokens": 4000,
        "costUSD": 0.8}, "claude-haiku-5-5": first["modelUsage"]["claude-haiku-5-5"]})
    before = {k: first[k] for k in ("modelUsage", "usage", "total_cost_usd")}
    m = meter("claude", lines(second), before=before)
    check(m.used() == {"input": 500, "output": 1000, "cache_read": 60000, "cache_write": 0, "tokens": 61500,
                       "cost": 0.3}, "the second turn counts only what came after the first")
    fresh = meter("claude", CLAUDE_RUN, before=dict(before, modelUsage={"claude-opus-5-5": {
        "inputTokens": 9e6, "outputTokens": 0}}))
    check(fresh.used()["tokens"] == 98940, "a process that started counting again is taken as it says")


def record_test():
    print("== recording: the card's file and the machine's")
    card, work = tempfile.mkdtemp(prefix="flow-card-"), tempfile.mkdtemp(prefix="flow-work-")
    clock = iter([1000.0, 1312.5]).__next__
    m = fu.Meter("claude", clock=clock)
    for line in CLAUDE_RUN:
        m.line(line)
    e = fu.record(m, "test@sdk", "testing", model="opus", effort="medium", card_dir=card, machine_dir=work,
                  card="acme-orders")
    on_card = fu.read(os.path.join(card, fu.FILE))
    on_machine = fu.read(os.path.join(work, fu.FILE))
    check(e and on_card == on_machine == [e] and e["card"] == "acme-orders" and e["label"] == "test"
          and e["role"] == "testing" and e["model"] == "claude-opus-5-5" and e["effort"] == "medium"
          and e["seconds"] == 312.5 and e["cost"] == 0.5125 and e["at"].endswith("Z"),
          "one line in each: the card, the stage without its repository, role, tool, model, effort, counts, cost, time")
    check(set(e) <= {"at", "card", "label", "role", "tool", "model", "effort", "input", "output", "cache_read",
                     "cache_write", "tokens", "cost", "seconds", "session"},
          "only counts and names: no prompt, no answer, no path")
    chat = fu.record(meter("claude", CLAUDE_RUN), "chat-turn", "default", machine_dir=work)
    check(chat and chat["card"] is None and len(fu.read(os.path.join(work, fu.FILE))) == 2
          and len(fu.read(os.path.join(card, fu.FILE))) == 1, "a chat without a card goes to the machine's file only")
    # Codex counts a resumed thread whole: each run records only its own share.
    t1 = fu.record(meter("codex", CODEX_RUN), "discuss-turn", "default", card_dir=card, machine_dir=work)
    again = CODEX_RUN[:3] + lines({"type": "turn.completed", "usage": {"input_tokens": 80000,
                                                                       "cached_input_tokens": 60000,
                                                                       "output_tokens": 2600}})
    t2 = fu.record(meter("codex", again), "discuss-turn", "default", card_dir=card, machine_dir=work)
    check(t1["tokens"] == 53800 and t2 == dict(t2, input=8000, cache_read=20000, output=800, tokens=28800),
          "a resumed Codex thread records what came after its earlier runs")


def trim_test():
    print("== the machine's file stays bounded")
    work = tempfile.mkdtemp(prefix="flow-work-")
    now = 1_800_000_000
    with open(os.path.join(work, fu.FILE), "w") as f:
        for days in (90, 60, 40, 3):
            f.write(json.dumps({"at": fu.stamp(now - days * 86400), "role": "build", "tokens": days, "pad": "x" * 200}) + "\n")
    was = fu.MAX_BYTES
    fu.MAX_BYTES = 500
    try:
        fu.record(meter("claude", CLAUDE_RUN), "test", "testing", machine_dir=work, now=now)
    finally:
        fu.MAX_BYTES = was
    kept = fu.read(os.path.join(work, fu.FILE))
    check([e["tokens"] for e in kept] == [3, 98940], "past its size, it keeps only the last %d days" % fu.KEEP_DAYS)


def sums_test():
    print("== sums by role and by stage, and their words")
    es = [{"role": "testing", "label": "test", "tokens": 900000, "cost": 2.0, "seconds": 60},
          {"role": "testing", "label": "replay-setup", "tokens": 300000, "cost": 1.4, "seconds": 30},
          {"role": "code_review", "label": "review-security", "tokens": 50000, "seconds": 10},
          {"role": "code_review", "label": "review-bugs", "tokens": 20000, "cost": 0.1, "seconds": 5}]
    roles, stages = fu.by_role(es), fu.by_stage(es)
    check(roles["testing"] == {"tokens": 1200000, "cost": 3.4, "unpriced": False, "runs": 2, "seconds": 90.0}
          and roles["code_review"]["unpriced"] and roles["code_review"]["cost"] == 0.1
          and stages["replay-setup"]["tokens"] == 300000 and fu.total(es)["tokens"] == 1270000,
          "each role and stage sums its runs; a cost is marked short where some runs gave none")
    check(fu.words(roles["testing"]) == "1.2M tokens, about $3.40"
          and fu.words(roles["code_review"]) == "70K tokens, at least $0.10"
          and fu.words({"tokens": 820, "cost": None}) == "820 tokens"
          and fu.words({"tokens": 4500, "cost": 0.001}) == "4.5K tokens, under $0.01",
          "said plainly and rounded: 1.2M tokens, about $3.40")
    d = tempfile.mkdtemp(prefix="flow-card-")
    with open(os.path.join(d, fu.FILE), "w") as f:
        f.writelines(json.dumps(dict(e, at="2026-12-20T10:00:00Z")) + "\n" for e in es + [
            {"role": "someday", "label": "x", "tokens": 5}, {"role": "default", "label": "chat-turn", "tokens": 7}])
    v = fu.card_view(d)
    check([r["id"] for r in v["roles"]] == ["default", "testing", "code_review"]
          and v["roles"][0]["label"] == "Chats and other work" and v["roles"][0]["tokens"] == 12
          and v["roles"][1]["label"] == "Testing" and v["total"]["tokens"] == 1270012,
          "the card's view: its kinds of work in the Models page's order, a role this Flow doesn't know as the rest")


def week_test():
    print("== the Models page: each role over the last 7 days")
    work = tempfile.mkdtemp(prefix="flow-work-")
    now = 1_800_000_000
    with open(os.path.join(work, fu.FILE), "w") as f:
        for days, role, n in ((1, "testing", 1000), (6, "testing", 500), (8, "testing", 9999), (2, "build", 70)):
            f.write(json.dumps({"at": fu.stamp(now - days * 86400), "role": role, "tokens": n}) + "\n")
    w = fu.week(work, now=now)
    check(w["testing"]["tokens"] == 1500 and w["build"]["tokens"] == 70, "only the last 7 days count")
    status = {"claude": {"installed": True, "signed_in": True}, "codex": {"installed": True, "signed_in": True}}
    rows = {r["id"]: r for r in fr.view(dict(DEFAULTS), status, week=w)["roles"]}
    check(rows["testing"]["week"]["tokens"] == 1500 and rows["plan_review"]["week"] is None,
          "each row carries its week; a role with nothing has none")


def testing_role_test():
    print("== the Testing role")
    check([r["id"] for r in fr.ROLES] == ["default", "build", "testing", "plan_review", "code_review", "writeups"],
          "six roles, Testing right after Building")
    expect = {"test": "testing", "test@sdk": "testing", "before-pass": "testing", "before-1@api": "testing",
              "replay-setup": "testing", "implement": "build", "finish": "build", "autofix": "build",
              "plan": "build", "doc-testing": "writeups", "check-decision-scenario-show": "writeups",
              "thread-step-3-test": "default"}
    got = {k: fr.role_of(k) for k in expect}
    check(got == expect, "the test pass, the Before pass and replay setup are Testing's (%s)"
          % {k: v for k, v in got.items() if expect[k] != v})
    check("test" not in fr.role("build")["stages"] and "replay-setup" not in fr.role("writeups")["stages"],
          "Building no longer has the test pass, nor Write-ups the replay setup")
    t = fr.role("testing")
    check(t["recommend"]["claude"] == {"model": "claude-opus-5-5", "effort": "medium"} and "medium" in t["tip"]
          and t["needs"] == fr.role("build")["needs"] == ["terminal", "browser"],
          "recommended: Opus at medium effort, with why; it needs what the test pass needs (the browser, and Terminal "
          "for an interactive pass)")


def existing_machine_test():
    print("== an existing machine: Testing unset runs what ran before the split")

    def pick(settings, label):
        c = fr.resolve(dict(DEFAULTS, **settings), label)
        return (c.runner, c["model"], c["effort"], c["source"])
    plain = {"agents": {"build": {"runner": "claude"}}}
    check(pick(plain, "test") == ("claude", None, None, "follows"),
          "Building set to Claude alone: the test pass runs as Building does, no effort added")
    chosen = {"agents": {"build": {"runner": "codex", "model": "gpt-x", "effort": "xhigh"},
                         "writeups": {"runner": "claude", "model": "claude-sonnet-5-5"}}}
    check(pick(chosen, "test") == ("codex", "gpt-x", "xhigh", "follows")
          and pick(chosen, "before-pass") == ("codex", "gpt-x", "xhigh", "follows"),
          "Building with a model and effort: the test pass and the Before pass keep them")
    check(pick(chosen, "replay-setup") == ("claude", "claude-sonnet-5-5", None, "follows"),
          "replay setup keeps Write-ups' choice, where it ran before")
    check(pick({}, "test") == ("claude", None, None, "flow") and pick({"agents": {"default": {
        "runner": "claude", "model": "m"}}}, "test") == ("claude", "m", None, "default"),
          "nothing chosen: the test pass runs as it always did")
    own = {"agents": dict(chosen["agents"], testing={"runner": "claude", "model": "claude-opus-5-5", "effort": "medium"})}
    check(pick(own, "test") == ("claude", "claude-opus-5-5", "medium", "role")
          and pick(own, "replay-setup")[3] == "role", "Testing set: every testing step runs on it")
    status = {"claude": {"installed": True, "signed_in": True}, "codex": {"installed": True, "signed_in": True}}
    row = {r["id"]: r for r in fr.view(dict(DEFAULTS, **plain), status)["roles"]}["testing"]
    check(row["set"] is None and row["effective"]["runner"] == "claude" and row["effective"]["effort"] is None
          and row["recommended"] == {"runner": "claude", "model": "claude-opus-5-5", "effort": "medium"},
          "the Models page shows what runs, and offers medium only as Use recommended")
    check(fr.apply_patch(plain["agents"], {"testing": row["recommended"]}) == {
        "build": {"runner": "claude"}, "testing": {"runner": "claude", "model": "claude-opus-5-5", "effort": "medium"}},
          "Use recommended sets Testing alone")


def cli_test():
    print("== flow usage")
    work, cfg = tempfile.mkdtemp(prefix="flow-work-"), tempfile.mkdtemp(prefix="flow-cfg-")
    card = os.path.join(work, "acme-orders")
    os.makedirs(card)
    json.dump({"created": "2026-12-20"}, open(os.path.join(card, "state.json"), "w"))
    es = [{"role": "testing", "label": "test", "tokens": 1200000, "cost": 3.4, "seconds": 600, "card": "acme-orders"},
          {"role": "build", "label": "implement", "tokens": 400000, "cost": 1.0, "seconds": 300, "card": "acme-orders"}]
    with open(os.path.join(card, fu.FILE), "w") as f:
        f.writelines(json.dumps(dict(e, at=fu.stamp(__import__("time").time()))) + "\n" for e in es)
    with open(os.path.join(work, fu.FILE), "w") as f:
        f.writelines(json.dumps(dict(e, at=fu.stamp(__import__("time").time()))) + "\n" for e in es[:1])
    env = dict(os.environ, FLOW_WORK_DIR=work, FLOW_CONFIG_DIR=cfg)
    run = lambda *a: subprocess.run([os.path.join(ROOT, "bin", "flow"), "usage"] + list(a), cwd=work, env=env,  # noqa: E731
                                    capture_output=True, text=True)
    r = run("acme-orders")
    check(r.returncode == 0 and "Testing" in r.stdout and "1.2M tokens, about $3.40" in r.stdout
          and "implement" in r.stdout and "In all: 1.6M tokens, about $4.40" in r.stdout,
          "a card: by role, by stage, and in all (%s)" % r.stdout.strip().replace("\n", " | "))
    j = json.loads(run("acme-orders", "--json").stdout)
    check(j["roles"]["testing"]["tokens"] == 1200000 and j["stages"]["implement"]["cost"] == 1.0
          and j["total"]["runs"] == 2, "--json gives the sums")
    m = run("--days", "7")
    check(m.returncode == 0 and "This machine, last 7 days" in m.stdout and "1.2M tokens" in m.stdout,
          "outside a card: this machine's last 7 days")
    bad = run("no-such-card")
    check(bad.returncode != 0 and "no task" in (bad.stderr + bad.stdout), "a card that isn't there says so")


if __name__ == "__main__":
    parsers_test()
    garbage_test()
    kept_session_test()
    record_test()
    trim_test()
    sums_test()
    week_test()
    testing_role_test()
    existing_machine_test()
    cli_test()
    print("\n%d failed" % len(failures) if failures else "\nall passed")
    sys.exit(1 if failures else 0)
