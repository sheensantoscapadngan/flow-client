#!/usr/bin/python3
"""Which tool runs each of Flow's steps, and the contract every tool's adapter keeps (lib/flowrunners.py):
python3 tests/runners_test.py

Pure: nothing runs a real tool, and nothing outside a temp folder is read or written. RunnerContract is what a new
adapter (another CLI) must pass; NextRunner at the bottom is the skeleton to start one from. tests/run.py
agents_test runs Flow's stages on the Codex and Gemini stand-ins end to end."""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TMP = tempfile.mkdtemp(prefix="flow-runners-")
os.environ["GEMINI_CLI_HOME"] = os.path.join(TMP, "person")
os.environ["FLOW_CONFIG_DIR"] = os.path.join(TMP, "flow-config")
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowrunners as fr  # noqa: E402

failures = []
DEFAULTS = json.load(open(os.path.join(os.path.dirname(HERE), "config.defaults.json")))


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


# The tools installed on the machine the tests imagine: Claude Code and Codex, unless a test says otherwise. Every
# resolve here names them, so what this machine has installed never changes an answer.
BOTH = ("claude", "codex")


def pick(settings, label, second=False, here=BOTH, **kw):
    c = fr.resolve(dict(DEFAULTS, **settings), label, second=second, here=here, **kw)
    return (c.runner, c["model"], c["effort"]) if c else None


ALL = ("claude", "codex", "gemini")
FOUR = ("claude", "codex", "antigravity", "gemini")
CHECKS = ("plan-review", "gate", "review-bugs", "review-security", "review-impact", "review-robustness",
          "review-conventions", "review-maintainability", "review-usability", "review-integration", "review-writing",
          "review-cross-repo", "review-lane-rate-limits", "confirm-findings", "merge-check", "doc-check-G1",
          "followup-check", "triage-brief-2")


def roles_test():
    print("== the table: three groups, their steps, every label in one step")
    groups = {}
    for r in fr.ROLES:
        groups.setdefault(r.get("group") or r["id"], []).append(r["id"])
    check(groups == {"default": ["default", "build", "testing", "chat", "setup"],
                     "code_review": ["code_review", "plan_review", "review_lanes", "walkthrough_check", "second_look"],
                     "writeups": ["writeups", "walkthrough", "drafts", "small_checks"]}
          and [fr.role(g)["label"] for g in groups] == ["Does the work", "Checks the work", "Small jobs"],
          "three groups in the Models section's order, each followed by its steps")
    expect = {"plan": "build", "plan-turn": "build", "implement": "build", "autofix": "build", "finish": "build",
              "test": "testing", "replay-setup": "testing", "before-pass": "testing", "before-1@api": "testing",
              "discuss-turn": "chat", "thread-x": "chat", "main-chat": "chat",
              "stack-init": "setup", "repair": "setup", "thread-step-3-test": "setup",
              "plan-review": "plan_review", "gate": "review_lanes", "review-bugs@sdk": "review_lanes",
              "review-lane-rate-limits": "review_lanes", "review-writing": "review_lanes",
              "confirm-findings-retry": "review_lanes", "merge-check@abc": "review_lanes",
              "followup-check": "review_lanes", "triage-brief-3": "review_lanes", "doc-check-raise": "walkthrough_check",
              "review-bugs-codex": "second_look", "review-bugs-codex@sdk": "second_look",
              "doc-anchor": "walkthrough", "doc-testing": "walkthrough", "followup-assess": "walkthrough",
              "comment-drafts": "drafts", "writing-pr": "small_checks", "check-decision-draft": "small_checks",
              "check-decision-scenario-show": "small_checks", "check-decision": "small_checks", "glance-pr": "small_checks",
              "walk-chapter-2": "default"}
    got = {k: fr.role_of(k) for k in expect}
    check(got == expect, "each step's label is in its step, the longest prefix winning (%s)"
          % {k: v for k, v in got.items() if expect[k] != v})
    check(all(r["stages"] or r.get("pick") for r in fr.ROLES) and all(fr.role(r["group"]) for r in fr.ROLES if r.get("group")),
          "every row has a label that stands for it, and every step a group")


def nothing_set_test():
    print("== resolve: nothing set, with Claude Code and Codex set up")
    s = {"codex_model": "gpt-old", "codex_effort": "medium", "codex_fix_effort": "high"}
    check(pick({}, "implement") == ("claude", None, None), "the work on Claude, on the person's default model")
    check(pick({}, "test") == ("claude", None, "medium"), "testing on the same, at medium effort")
    check(pick({}, "doc-anchor") == ("claude", "sonnet", "xhigh") and pick({}, "comment-drafts") == ("claude", "sonnet", "xhigh")
          and pick({}, "glance-pr") == ("claude", "sonnet", "low"), "the small jobs on Sonnet")
    check(all(pick({}, x)[0] == "codex" for x in CHECKS),
          "every check on the tool that didn't build: the plan review, every lane, the check of findings, the merge "
          "check, the walkthrough's checks (%s)" % [x for x in CHECKS if pick({}, x)[0] != "codex"])
    check(pick(s, "review-security") == ("codex", "gpt-old", "medium"), "on Codex they keep codex_model and codex_effort")
    check(pick(s, "review-security", fix_review=True) == ("codex", "gpt-old", "high"),
          "a review of fixes keeps codex_fix_effort")
    check(pick({}, "review-bugs-codex") == ("claude", None, None)
          and pick({}, "review-lane-rate-limits", second=True) == ("claude", None, None),
          "the second look runs on the other one, Claude Code: Bugs' second look, and a lane of one's own set to run there")
    check(pick({}, "plan-turn", legacy_models=False) == ("claude", None, None), "the app's conversations take no claude_models")


def groups_test():
    print("== resolve: a choice reaches its own group, and nothing else")
    work = {"agents": {"default": {"runner": "claude", "model": "claude-opus-6-2", "effort": "high"}}}
    check(all(pick(work, x) == ("claude", "claude-opus-6-2", "high") for x in ("plan", "implement", "chat", "repair", "walk-x")),
          "the work set: planning, building, chats, setup and repairs")
    check(pick(work, "test") == ("claude", "claude-opus-6-2", "medium"), "testing on the same model, at medium effort")
    check(all(pick(work, x)[0] == "codex" and pick(work, x)[1] is None for x in CHECKS), "the checks stay on Codex")
    check(pick(work, "doc-anchor") == ("claude", "sonnet", "xhigh") and pick(work, "writing-pr") == ("claude", "sonnet", "low"),
          "the small jobs stay on Sonnet: the work's model doesn't reach them")
    checks = {"agents": {"code_review": {"runner": "claude", "model": "fable"}}}
    check(all(pick(checks, x)[:2] == ("claude", "fable") for x in CHECKS), "the checks set: every one of them, the plan review too")
    check(pick(checks, "implement") == ("claude", None, None) and pick(checks, "doc-anchor")[1] == "sonnet",
          "and neither the work nor the small jobs")
    small = {"agents": {"writeups": {"runner": "claude", "model": "haiku"}}}
    check(all(pick(small, x)[1] == "haiku" for x in ("doc-anchor", "comment-drafts", "check-decision", "glance-pr"))
          and pick(small, "doc-anchor")[2] == "xhigh" and pick(small, "review-bugs")[0] == "codex",
          "the small jobs set: all of them, at the effort Flow uses for each")
    low = {"agents": {"default": {"runner": "claude", "effort": "low"}}}
    check(pick(low, "test")[2] == "low", "testing never runs at more effort than the work is set to")
    codex = {"agents": {"default": {"runner": "codex", "model": "gpt-x"}}}
    check(pick(codex, "implement")[:2] == ("codex", "gpt-x") and pick(codex, "review-impact")[0] == "claude"
          and pick(codex, "plan-review") == ("claude", "fable", None) and pick(codex, "doc-anchor")[0] == "codex",
          "the work on Codex: Claude Code checks it (Fable for the plan), and the small jobs run on Codex")


def steps_test():
    print("== resolve: a single step set on its own")
    a = {"agents": {"default": {"runner": "claude", "model": "opus"}, "code_review": {"runner": "codex"},
                    "plan_review": {"runner": "claude", "model": "fable"}}}
    check(pick(a, "plan-review") == ("claude", "fable", None) and pick(a, "review-impact")[0] == "codex"
          and pick(a, "doc-check")[0] == "codex", "the plan review on Fable, every other check still on Codex")
    b = {"agents": dict(a["agents"], build={"runner": "codex", "model": "gpt-x"}, testing={"runner": "claude", "effort": "high"})}
    check(pick(b, "implement") == ("codex", "gpt-x", None) and pick(b, "chat") == ("claude", "opus", None)
          and pick(b, "test") == ("claude", None, "high"), "a step runs what it is set to, its effort too")
    lanes = {"agents": {"code_review": {"runner": "codex"}, "review_lanes": {"runner": "gemini"}}}
    check(pick(lanes, "review-security", here=ALL)[0] == "gemini" and pick(lanes, "confirm-findings", here=ALL)[0] == "gemini"
          and pick(lanes, "plan-review", here=ALL)[0] == "codex", "the lanes on their own: the plan review stays with the group")
    c = dict(a, agents=dict(a["agents"], stages={"review-writing": {"runner": "claude", "model": "claude-haiku-5-5"}}))
    check(pick(c, "review-writing") == ("claude", "claude-haiku-5-5", None) and pick(c, "review-impact")[0] == "codex",
          "a stage override wins over its step and its group")
    check(pick({"agents": {"build": {"runner": "nope"}}}, "implement")[0] == "claude", "a setting Flow doesn't know is unset")
    fb = fr.fallback({"agent_tools": ["codex", "claude"]}, "plan", ("terminal",))
    check(fb.runner == "claude", "a step that needs a terminal session falls back to Claude")


def effort_test():
    print("== resolve: the effort is a choice of its own, and never changes the model")
    high = lambda gid, **more: {"agents": dict({gid: {"effort": "high"}}, **more)}  # noqa: E731
    models = lambda s, here: {x: pick(s, x, here=here)[:2] for x in every if pick(s, x, here=here)}  # noqa: E731
    every = ("plan", "implement", "test", "chat", "repair", "doc-anchor", "comment-drafts", "glance-pr", "review-bugs-codex") + CHECKS
    for here in (BOTH, ("claude",), ("codex",)):
        same = [g for g in ("default", "code_review", "writeups") if models(high(g), here) != models({}, here)]
        check(not same, "an effort for a group moves no step to another model, with %s set up (%s)" % (" and ".join(here), same))
    work, checks, small = high("default"), high("code_review"), high("writeups")
    check(all(pick(work, x)[2] == "high" for x in ("plan", "implement", "chat", "repair")) and pick(work, "test")[2] == "medium"
          and pick(work, "review-impact")[2] is None and pick(work, "doc-anchor")[2] == "xhigh",
          "the work's effort: planning, building, chats and setup; testing stays at medium, and no other group moves")
    check(all(pick(checks, x)[2] == "high" for x in CHECKS + ("review-bugs-codex",)) and pick(checks, "implement")[2] is None
          and pick(checks, "review-lane-x", second=True) == ("claude", None, "high"),
          "the checks' effort: every one of them, the second look on its own model too")
    check(pick(checks, "plan-review", here=("claude",)) == ("claude", "fable", "high"),
          "with Claude Code alone the plan review stays on Fable, at that effort")
    check(all(pick(small, x) == ("claude", "sonnet", "high") for x in ("doc-anchor", "comment-drafts", "glance-pr", "check-decision")),
          "the small jobs' effort: all of them, instead of the one Flow uses for each")
    s = dict(high("code_review"), codex_effort="low", codex_fix_effort="medium")
    check(pick(s, "review-security", fix_review=True) == ("codex", None, "high") and pick(s, "review-security")[2] == "high",
          "an effort chosen here wins over Codex's own settings, for a review of fixes too")
    both = {"agents": {"default": {"runner": "claude", "model": "opus", "effort": "high"}, "build": {"runner": "claude", "model": "fable"},
                       "testing": {"effort": "xhigh"}, "chat": {"effort": "low"}}}
    check(pick(both, "implement") == ("claude", "fable", "high"), "a step with only a model of its own keeps its group's effort")
    check(pick(both, "test") == ("claude", "opus", "xhigh") and pick(both, "chat") == ("claude", "opus", "low"),
          "a step with only an effort of its own keeps its group's model; testing runs at what it is set to")
    check(pick(both, "review-impact", here=("claude",)) == ("claude", "opus", "high"), "with one tool, the checks take the work's model and effort")
    check(pick(work, "review-impact", here=("claude",)) == ("claude", None, "high"), "and its effort where only that is set")
    most = {"agents": {"default": {"effort": "max"}, "build": {"runner": "codex"}, "chat": {"runner": "gemini"}}}
    check(pick(most, "plan")[2] is None and pick(most, "repair")[2] == "max" and pick(most, "chat", here=ALL)[2] is None,
          "an effort a step's own tool doesn't take counts as not set")
    look = {"agents": {"second_look": {"effort": "low"}, "code_review": {"effort": "high"}}}
    check(pick(look, "review-bugs-codex") == ("claude", None, "low"), "the second look's own effort, on the model it runs on anyway")
    fb = fr.fallback({"agent_tools": ["codex", "claude"], "agents": {"default": {"runner": "codex", "effort": "high"}}}, "plan", ("terminal",))
    check((fb.runner, fb["effort"]) == ("claude", "high"), "a step that falls back to another tool keeps its effort")


def at_test():
    print("== resolve: whose setting a step's model is (what to change when its tool refuses it)")
    at = lambda settings, label, **kw: fr.resolve(dict(DEFAULTS, **settings), label, here=kw.pop("here", BOTH), **kw)["at"]  # noqa: E731
    work = {"agents": {"default": {"runner": "claude", "model": "claude-opus-6-2"}, "testing": {"runner": "claude", "model": "opus"}}}
    check(at(work, "implement") == "default" and at(work, "test") == "testing", "its group's, or its own when it is set on its own")
    check(at(work, "review-bugs", here=("claude",)) == "default" and at(work, "review-bugs-codex") == "default",
          "a check that takes the work's model: the work's")
    check(at(work, "plan-review", here=("claude",)) == "plan_review" and at(work, "doc-anchor") == "walkthrough",
          "Flow's pick for one step: that step's")
    check(at({"codex_model": "gpt-old"}, "review-bugs") == "code_review", "a tool's own setting: the group's, so every step moves")


def tools_test():
    print("== the tools: what is set up here, unless the person said")
    check(fr.used_tools({}, ["codex"]) == ["codex"] and fr.used_tools({}, ["gemini", "claude"]) == ["claude", "gemini"],
          "agent_tools unset: the tools installed here, in Flow's order")
    check(fr.used_tools({"agent_tools": ["codex", "claude"]}, ["claude"]) == ["codex", "claude"],
          "agent_tools set: honoured as said, installed or not")
    check(fr.used_tools({}, []) == ["claude"] and pick({}, "review-security", here=()) == ("claude", None, None)
          and pick({}, "review-bugs-codex", here=()) is None,
          "nothing installed: Claude Code, whose first run says it isn't installed; and no second look")
    old = os.environ.get("FLOW_CODEX_BIN")
    try:
        fake = os.path.join(TMP, "codex")
        open(fake, "w").write("#!/bin/sh\n")
        os.chmod(fake, 0o755)
        os.environ["FLOW_CODEX_BIN"] = fake
        found = "codex" in fr.set_up_here()
        os.environ["FLOW_CODEX_BIN"] = os.path.join(TMP, "no-such-codex")
        gone = "codex" not in fr.set_up_here()
    finally:
        os.environ.pop("FLOW_CODEX_BIN", None) if old is None else os.environ.__setitem__("FLOW_CODEX_BIN", old)
    check(found and gone, "set up is installed: the tool's binary is there (a PATH lookup, never a sign-in check)")
    check(fr.signin_tools({}, ALL) == ["claude", "codex"] and fr.signin_tools({}, ("claude", "gemini")) == ["claude", "gemini"]
          and fr.signin_tools({"agent_tools": ["gemini"]}, ("claude",)) == ["gemini"],
          "setup asks to sign in to the tools a step runs on (not a third one nothing reaches), or to the ones said")
    # What setup says each tool does follows the same rule as every step, per configuration, never a fixed mix.
    plays = lambda s: {t: set(r) for t, r in fr.roles_by_tool(s, s.get("agent_tools")).items()}  # noqa: E731
    both = {"agent_tools": ["claude", "codex"]}
    every = set(fr.ROLE_IDS)
    checks = {"code_review", "plan_review", "review_lanes", "walkthrough_check"}
    check(plays(both) == {"claude": every - checks, "codex": checks},
          "Claude Code and Codex: Codex checks the work, Claude Code does it and takes the second look")
    check(plays({"agent_tools": ["claude"]}) == {"claude": every} and plays({"agent_tools": ["codex"]}) == {"codex": every - {"second_look"}},
          "one tool runs everything; the second look too where it has another model to look with")
    check(plays(dict(both, agents={"code_review": {"runner": "claude"}}))["codex"] == {"second_look"},
          "the checks set to Claude Code: Codex takes only the second look")
    check(plays({"agent_tools": list(ALL)})["gemini"] == set(), "a third tool nothing reaches runs nothing")
    check("second_look" not in set().union(*plays(dict(both, agents={"second_look": {"runner": "off"}})).values()),
          "the second look off: no tool runs it")


def one_tool_test():
    print("== one tool: everything on it")
    every = ("implement", "plan", "test", "doc-anchor", "chat", "glance-pr") + CHECKS
    claude = [x for x in every if pick({}, x, here=("claude",))[0] != "claude"]
    check(not claude, "only Claude Code set up: no step runs on Codex (%s)" % claude)
    codex = [x for x in every if pick({}, x, here=("codex",))[0] != "codex"]
    check(not codex, "only Codex set up: every step runs on Codex (%s)" % codex)
    check(pick({}, "plan-review", here=("claude",)) == ("claude", "fable", None), "with Claude Code alone, Fable reviews the plan")
    work = {"agents": {"default": {"runner": "claude", "model": "opus", "effort": "high"}}}
    check(pick(work, "review-impact", here=("claude",)) == ("claude", "opus", "high")
          and pick(work, "plan-review", here=("claude",)) == ("claude", "fable", None),
          "the lanes take the work's model, and the plan review keeps Fable whatever the work runs on")


def second_look_test():
    print("== the second look: another model than the one that checks")
    look = "review-bugs-codex"
    mine = {"agents": {"code_review": {"runner": "codex", "model": "gpt-x", "effort": "high"}}}
    check(all(pick(mine, x) == ("codex", "gpt-x", "high") for x in CHECKS) and pick(mine, look) == ("claude", None, "high"),
          "the checks on Codex, with their model and effort: the second look on Claude Code, at the same effort")
    on_claude = {"agents": {"code_review": {"runner": "claude", "model": "opus"}}}
    check(pick(on_claude, look)[0] == "codex", "the checks on Claude Code: the second look on Codex")
    lanes = {"agents": {"code_review": {"runner": "codex"}, "review_lanes": {"runner": "claude"}}}
    check(pick(lanes, look)[0] == "codex", "the lanes on their own tool: it looks from the other one")
    own = {"agents": dict(mine["agents"], second_look={"runner": "claude", "model": "opus", "effort": "max"})}
    check(pick(own, look) == ("claude", "opus", "max") and pick(own, "review-x", second=True)[0] == "claude",
          "as set: its own model and effort")
    check(pick({"agents": {"build": {"runner": "codex"}}}, look)[0] == "codex",
          "building on Codex, Claude Code checks, so the second look is Codex's")
    check(pick({}, look, here=ALL)[0] == "claude" and pick(mine, look, here=("codex", "gemini")) == ("gemini", None, None),
          "with three tools, Claude Code looks again; without it, Gemini CLI does")
    # One tool: another of its models, when it has one to name.
    one = {"code_review": {"runner": "claude", "model": "fable"}}
    check(pick({}, look, here=("claude",)) == ("claude", "fable", None)
          and pick({"agents": one}, look, here=("claude",)) == ("claude", "opus", None)
          and pick({"agents": {"default": {"runner": "claude", "model": "claude-fable-5-2"}}}, look, here=("claude",))[1] == "opus",
          "Claude Code alone: Fable looks again, or Opus where Fable already checks")
    check(pick({"agents": dict(one, second_look={"runner": "claude", "model": "sonnet"})}, look) == ("claude", "sonnet", None),
          "set to another model of the tool that checks: that is another look, so it runs")
    check(pick({"agents": dict(one, second_look={"runner": "claude", "model": "fable"})}, look)[0] == "codex",
          "set to what already checks: it is not, so Flow's pick runs")
    check(pick({}, look, here=("codex",)) is None and pick({}, "review-lane-x", second=True, here=("codex",)) is None,
          "Codex alone names no other model: nothing to run it (None)")
    check(pick({"agents": {"second_look": {"runner": "gemini"}}}, look)[0] == "claude"
          and pick({"agent_tools": ["claude", "codex"]}, look, here=("codex",)) is None,
          "never on a tool that isn't installed here, set or not")
    off = {"agents": {"second_look": {"runner": "off"}}}
    check(pick(off, look) is None and pick(off, "review-lane-x", second=True) == pick(off, "review-lane-x") == ("codex", None, None),
          "off: no extra look at bugs; a lane of one's own set to run there runs on the one that checks")


def explicit_tools_test():
    print("== agent_tools set: the person's word wins over what is installed")
    only = {"agent_tools": ["claude"]}
    check(all(pick(only, x)[0] == "claude" for x in CHECKS + ("review-bugs-codex",)),
          "agent_tools [claude] with Codex installed too: every check on Claude Code, the second look too")
    check(pick({"agent_tools": ["codex"]}, "implement")[0] == "codex" and pick({"agent_tools": ["codex"]}, "doc-anchor")[0] == "codex",
          "agent_tools [codex] with Claude Code installed too: everything on Codex")
    pair = {"agent_tools": ["claude", "gemini"]}
    check(pick(pair, "review-security", here=ALL)[0] == "gemini" and pick(pair, "implement", here=ALL)[0] == "claude"
          and pick(pair, "review-bugs-codex", here=ALL)[0] == "claude", "Claude and Gemini: Claude builds, Gemini checks, Claude looks again")


def view_test():
    print("== view: the Models section")
    status = {"claude": {"installed": True, "signed_in": True}, "codex": {"installed": True, "signed_in": True},
              "gemini": {"installed": False, "signed_in": False}}
    gone = {"installed": False, "signed_in": False}
    rows_of = lambda settings, st=status: {r["id"]: r for r in fr.view(dict(DEFAULTS, **settings), st)["roles"]}  # noqa: E731
    says = lambda x: (x["runner"], x["model"], x["effort"]) if x else None  # noqa: E731
    rows = rows_of({})
    check(list(rows) == fr.ROLE_IDS and rows["plan_review"]["group"] == "code_review" and rows["code_review"]["group"] is None,
          "every group and step, each step naming its group")
    check(says(rows["default"]["effective"]) == ("claude", None, None) and says(rows["code_review"]["effective"]) == ("codex", None, None)
          and rows["writeups"]["effective"]["model"] == "sonnet" and rows["second_look"]["effective"]["runner"] == "claude"
          and not any(r["set"] for r in rows.values()) and rows["second_look"]["second"] and rows["second_look"]["off"] is False,
          "each says what runs, set or not")
    fable = {"agents": {"code_review": {"runner": "codex", "model": "gpt-x"}, "plan_review": {"runner": "claude", "model": "fable"}}}
    rows = rows_of(fable)
    check(says(rows["plan_review"]["effective"]) == ("claude", "fable", None) and says(rows["plan_review"]["pick"]) == ("codex", "gpt-x", None)
          and says(rows["code_review"]["effective"]) == ("codex", "gpt-x", None) and says(rows["code_review"]["pick"]) == ("codex", None, None),
          "a step set on its own also says what it would run on with its group; a group, what Flow would pick")
    check(says(rows_of({"agents": {"review_lanes": {"runner": "claude", "model": "opus"}}})["code_review"]["effective"]) == ("codex", None, None),
          "a group's row is the group's, never one of its steps' own setting")
    only = rows_of({"agents": {"code_review": {"effort": "high"}}})
    check(only["code_review"]["set"] == {"runner": None, "model": None, "effort": "high"} and only["plan_review"]["set"] is None
          and says(only["code_review"]["effective"]) == ("codex", None, "high") and says(only["code_review"]["pick"]) == ("codex", None, None)
          and says(only["plan_review"]["pick"]) == ("codex", None, "high"),
          "an effort set on its own is said as set, with no tool or model; its steps follow it")
    off = rows_of({"agents": {"second_look": {"runner": "off"}}})["second_look"]
    check(off["off"] and off["effective"] is None and off["set"] is None and off["pick"]["runner"] == "claude",
          "the second look off says so, and what would run it")
    alone = fr.view(dict(DEFAULTS, agent_tools=["codex"]), dict(status, claude=gone))
    r = {x["id"]: x for x in alone["roles"]}
    check(r["second_look"]["effective"] is None and not r["second_look"]["off"] and alone["used"] == ["codex"],
          "with Codex alone the second look has nothing to run on, which isn't off")
    unset = fr.view(dict(DEFAULTS), dict(status, codex=gone))
    check(unset["used"] == ["claude"] and {x["id"]: x for x in unset["roles"]}["code_review"]["effective"]["runner"] == "claude",
          "agent_tools unset: the section's tools are the installed ones, from the same status it shows")
    lapsed = rows_of({}, dict(status, codex={"installed": True, "signed_in": False}))
    check(lapsed["code_review"]["effective"]["runner"] == "codex" and lapsed["second_look"]["effective"]["runner"] == "claude",
          "a lapsed sign-in moves nothing: Codex still checks, and its run asks to sign in again")
    check(any("Terminal" in w for w in rows["build"]["warnings"]["codex"]) and rows["default"]["warnings"]["codex"]
          and not rows["build"]["warnings"]["claude"] and not rows["code_review"]["warnings"]["codex"] and not rows["second_look"]["warnings"]["codex"],
          "the work on Codex warns that terminal sessions stay on Claude, and on its sandbox; a check doesn't")


def patch_test():
    print("== a change from the Models section")
    refused = []
    for patch in ({"build": {"runner": "gemini", "effort": "high"}}, {"nope": None}, {"build": {"runner": "off"}}, {"build": {}},
                  {"build": {"effort": "extreme"}}, {"build": {"runner": "nope", "effort": "high"}}):
        try:
            fr.apply_patch({}, patch)
        except ValueError:
            refused.append(patch)
    check(len(refused) == 6, "an effort the tool, or no tool, takes, an unknown id or tool, off for anything but the second look: refused")
    check(fr.apply_patch({}, {"code_review": {"runner": None, "model": None, "effort": "high"}}) == {"code_review": {"effort": "high"}},
          "an effort alone is kept as only that")
    check(fr.apply_patch({"build": {"runner": "codex"}}, {"build": None}) == {}
          and fr.apply_patch({}, {"plan_review": {"runner": "claude", "model": "fable"}}) == {"plan_review": {"runner": "claude", "model": "fable"}},
          "a step is set, and null puts it back to its group")
    check(fr.apply_patch({}, {"second_look": {"runner": "off"}}) == {"second_look": {"runner": "off"}}
          and fr.apply_patch({"second_look": {"runner": "off"}}, {"second_look": None}) == {}, "the second look goes off and on")


def existing_machine_test():
    print("== an existing machine: what was chosen before the groups is where it was")
    old = {"agents": {"default": {"runner": "claude", "model": "opus", "effort": "high"}, "build": {"runner": "claude"},
                      "testing": {"runner": "claude", "model": "opus", "effort": "medium"},
                      "plan_review": {"runner": "claude", "model": "fable"}, "code_review": {"runner": "codex", "effort": "high"},
                      "second_look": {"runner": "claude", "model": "opus"}, "writeups": {"runner": "claude", "model": "sonnet"}}}
    want = {"chat": ("claude", "opus", "high"), "implement": ("claude", None, "high"), "test": ("claude", "opus", "medium"),
            "plan-review": ("claude", "fable", "high"), "review-impact": ("codex", None, "high"), "doc-check": ("codex", None, "high"),
            "review-bugs-codex": ("claude", "opus", "high"), "doc-anchor": ("claude", "sonnet", "xhigh")}
    got = {k: pick(old, k) for k in want}
    check(got == want, "all seven roles set: every step runs on what it ran on, one with no effort of its own at its group's (%s)" % {k: v for k, v in got.items() if want[k] != v})


class RunnerContract:
    """What every adapter keeps. `sample`: lines its CLI prints for one run that says "done", started session
    "S1", ran one command, then ended; `refusal`: a line it prints when its provider refuses the content."""

    def __init__(self, runner, sample, refusal=None):
        self.r, self.sample, self.refusal = runner, sample, refusal

    def run(self):
        r = self.r
        name = r.name
        check(r.name in fr.RUNNERS and r.title and r.env.startswith("FLOW_") and set(r.caps) <= set(fr.CAPS),
              "%s: named, titled, its binary overridable, its capabilities from CAPS" % name)
        out = os.path.join(TMP, "%s-out.md" % name)
        for mode in ("log", "result", "live", "turn"):
            run = fr.Run("do it", TMP, model="m1", mode=mode, out_file=out, session="flow-sid",
                         writable=[TMP + "/task"], scratch=TMP, mcp={"browser": {"command": "npx", "args": ["x"]}}
                         if r.can("browser") else None)
            cmd = r.command(run)
            check(isinstance(cmd.argv, list) and cmd.argv and all(isinstance(a, str) for a in cmd.argv)
                  and ("m1" in cmd.argv or "m1" in " ".join(cmd.argv)) and isinstance(cmd.env, dict),
                  "%s %s: an argv of strings, with the model" % (name, mode))
            prompt_in = "do it" in cmd.argv or (cmd.stdin or "").startswith("do it")
            check(prompt_in, "%s %s: the prompt goes in, on argv or stdin" % (name, mode))
            if mode in ("live", "turn"):
                check(cmd.events, "%s %s: its output is events Flow can follow" % (name, mode))
        if r.can("resume"):
            cmd = r.command(fr.Run("again", TMP, mode="turn", resume="S1"))
            check("S1" in cmd.argv, "%s: resuming names the session" % name)
        state, evs = {}, []
        for line in self.sample:
            evs += r.events(line, state)
        kinds = [e["type"] for e in evs]
        check(kinds[0] == "system" and evs[0]["session_id"] == "S1" and kinds[-1] == "result"
              and evs[-1]["subtype"] == "success" and evs[-1]["result"] == "done"
              and any(e["type"] == "assistant" and any(c.get("type") == "tool_use" for c in e["message"]["content"])
                      for e in evs)
              and any(e["type"] == "user" for e in evs),
              "%s: its output becomes Flow's events: the session, a tool call and its result, the answer" % name)
        check(r.session("\n".join(self.sample)) == "S1", "%s: the session id is found in what it printed" % name)
        check(fr.final_text(name, self.sample) == "done", "%s: the final message is found in what it printed" % name)
        if self.refusal:
            check(r.refused(self.refusal) and not r.refused("all fine"), "%s: a refusal is told from anything else" % name)


CLAUDE_SAMPLE = [json.dumps(x) for x in (
    {"type": "system", "subtype": "init", "session_id": "S1"},
    {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "ls"}}]}},
    {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "a"}]}},
    {"type": "assistant", "message": {"content": [{"type": "text", "text": "done"}]}},
    {"type": "result", "subtype": "success", "session_id": "S1", "result": "done"})]
CODEX_SAMPLE = [json.dumps(x) for x in (
    {"type": "thread.started", "thread_id": "S1"}, {"type": "turn.started"},
    {"type": "item.started", "item": {"id": "c1", "type": "command_execution", "command": "ls", "status": "in_progress"}},
    {"type": "item.completed", "item": {"id": "c1", "type": "command_execution", "command": "ls",
                                        "aggregated_output": "a\n", "exit_code": 0, "status": "completed"}},
    {"type": "item.completed", "item": {"id": "m1", "type": "agent_message", "text": "done"}},
    {"type": "turn.completed", "usage": {"input_tokens": 1}})]
GEMINI_SAMPLE = [json.dumps(x) for x in (
    {"type": "init", "session_id": "S1", "model": "gemini-x"},
    {"type": "tool_use", "tool_name": "run_shell_command", "tool_id": "c1", "parameters": {"command": "ls"}},
    {"type": "tool_result", "tool_id": "c1", "status": "success", "output": "a"},
    {"type": "message", "role": "assistant", "content": "do", "delta": True},
    {"type": "message", "role": "assistant", "content": "ne", "delta": True},
    {"type": "result", "status": "success", "stats": {"duration_ms": 5}})]


def agy_step(n, state, **kw):
    return {"event": "step_update", "step_update": dict({"conversation_id": "S1", "step_index": n, "state": state}, **kw)}


# As its 1.6.4 prints them. A helper's own steps carry the helper's conversation.
AGY_SAMPLE = [json.dumps(x) for x in (
    {"event": "init", "conversation_id": "S1", "init": {"cwd": "/w", "tools": ["run_command"], "permission_mode": "request-review"}},
    agy_step(0, "DONE", step_type="user_input"),
    agy_step(1, "DONE", step_type="agent_response", text_delta="Looking first.\n"),
    agy_step(2, "ACTIVE", step_type="tool", tool_name="run_command", tool_info={
        "name": "run_command", "parameters": {"CommandLine": "ls"}}),
    {"event": "step_update", "step_update": {"conversation_id": "H1", "step_index": 1, "state": "DONE",
                                             "step_type": "agent_response", "text_delta": "a helper's words"}},
    agy_step(2, "DONE", step_type="tool", tool_name="run_command", tool_info={
        "name": "run_command", "parameters": {"CommandLine": "ls"},
        "output": "Command exited with code 0.\n\nCommand output:\na\n"}),
    agy_step(3, "ACTIVE", step_type="agent_response", text_delta="do"),
    agy_step(3, "DONE", step_type="agent_response", text_delta="ne"),
    {"event": "result", "result": {"conversation_id": "S1", "status": "SUCCESS", "response": "Looking first.\ndone",
                                   "duration_seconds": 0.5}})]


def adapters_test():
    print("== adapters: Claude Code, Codex, Antigravity and Gemini CLI keep the contract")
    RunnerContract(fr.runner("claude"), CLAUDE_SAMPLE).run()
    RunnerContract(fr.runner("codex"), CODEX_SAMPLE, "ERROR: This content was flagged for possible cybersecurity risk").run()
    RunnerContract(fr.runner("antigravity"), AGY_SAMPLE, "Response was blocked due to SAFETY").run()
    RunnerContract(fr.runner("gemini"), GEMINI_SAMPLE, "Response was blocked due to SAFETY").run()
    claude = fr.runner("claude")
    cmd = claude.command(fr.Run("p", TMP, model="opus", effort="high", mode="result", session="s", guard="/g.json",
                                extra=["--disallowedTools", "Edit"]))
    check(cmd.argv[1:] == ["-p", "--model", "opus", "--effort", "high", "--session-id", "s", "--disallowedTools", "Edit",
                           "--dangerously-skip-permissions", "--settings", "/g.json", "--output-format", "stream-json",
                           "--verbose", "p"]
          and cmd.stdout_result and cmd.watch == "text",
          "Claude's command is the one Flow always ran, streaming: Flow saves its final message from the stream")
    for mode in ("log", "result"):
        cmd = claude.command(fr.Run("p", TMP, mode=mode, session="s"))
        check(cmd.argv[-4:] == ["--output-format", "stream-json", "--verbose", "p"] and cmd.watch == "text"
              and not cmd.events, "Claude in %s mode streams, and Flow writes what text mode printed" % mode)
    check(claude.command(fr.Run("p", TMP, mode="live", session="s")).watch is None
          and claude.command(fr.Run("p", TMP, mode="turn", session="s")).watch is None,
          "a live run and a chat turn are followed as they always were")
    live = claude.command(fr.Run("p", TMP, mode="live", session="s"))
    check(live.argv[-1] == "p" and "--input-format" not in live.argv and live.stdin is None,
          "a live run still takes its prompt on argv: the kept turns' stdin form is theirs alone")
    kept = claude.command(fr.Run("p", TMP, mode="kept", resume="old", session="new", fork=True))
    check(kept.argv[-7:] == ["--output-format", "stream-json", "--verbose", "--include-partial-messages",
                             "--input-format", "stream-json", "--replay-user-messages"]
          and kept.argv[kept.argv.index("--resume"):kept.argv.index("--resume") + 5]
          == ["--resume", "old", "--fork-session", "--session-id", "new"]
          and json.loads(kept.stdin)["message"]["content"] == "p",
          "a kept turn: the message on stdin as stream-json, a fork continuing a copy under the new id")
    codex_cmds = {m: fr.runner("codex").command(fr.Run("p", TMP, mode=m, out_file="/o.md", session=None if m == "result" else "x"))
                  for m in ("log", "result", "live")}
    check(codex_cmds["log"].watch == "events" and codex_cmds["result"].watch == "stderr"
          and codex_cmds["live"].watch is None and "--json" not in codex_cmds["result"].argv,
          "Codex: a --json run is followed through its events, a review (no --json) through what it says on stderr")
    check([fr.runner("gemini").command(fr.Run("p", TMP, mode=m, out_file="/o.md", scratch=TMP)).watch
           for m in ("log", "result", "live", "turn")] == ["events", "events", None, None],
          "Gemini's stream is followed in log and result modes")
    codex = fr.runner("codex")
    cmd = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md", web=True, effort="high"))
    check(cmd.argv[1:] == ["--search", "exec", "-c", 'model_reasoning_effort="high"', "-C", TMP, "-s", "workspace-write",
                           "--ignore-rules", "-o", "/o.md", "-"] and cmd.stdin == "p",
          "a Codex review is the command Flow always ran")
    cmd = codex.command(fr.Run("p", TMP, mode="log", read_only=True, mcp={"browser": {"command": "npx", "args": ["a b"]}}))
    check('sandbox_mode="read-only"' in cmd.argv and 'mcp_servers.browser.args=["a b"]' in cmd.argv
          and not any("writable_roots" in a for a in cmd.argv), "read-only Codex gets no writable folders; MCP servers by -c")
    check('mcp_servers.browser.default_tools_approval_mode="approve"' in cmd.argv,
          "Codex runs the tools Flow gives it without asking: nobody could answer, and it would cancel the call")
    cmd = claude.command(fr.Run("p", TMP, mode="result", session="s", guard="/g.json", allow=["Read", "Edit(//t/o.md)"],
                                add_dirs=["/w", "/t"]))
    check(cmd.argv[1:] == ["-p", "--session-id", "s", "--permission-mode", "dontAsk", "--allowedTools",
                           "Read,Edit(//t/o.md)", "--add-dir", "/w", "--add-dir", "/t", "--settings", "/g.json",
                           "--output-format", "stream-json", "--verbose", "p"],
          "a step given its tools runs under Claude's permission rules (dontAsk), never skipping them (%r)" % cmd.argv)
    home = os.path.join(TMP, "codex-home")
    os.makedirs(home, exist_ok=True)
    open(os.path.join(home, "config.toml"), "w").write(
        'model = "gpt-own"\nmodel_reasoning_effort = "medium" # mine\n[projects."/r"]\nmodel = "not-this"\n')
    os.environ["CODEX_HOME"] = home
    try:
        cmd = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md", untrusted=True))
        plain = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md"))
        chat = codex.command(fr.Run("p", TMP, mode="turn", resume="r1", untrusted=True))
        own = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md", model="m", effort="low", untrusted=True))
    finally:
        del os.environ["CODEX_HOME"]
    check("--ignore-user-config" in cmd.argv and "--ignore-user-config" in chat.argv
          and "--ignore-user-config" not in plain.argv,
          "Codex in someone else's code loads no config.toml, where its trust in the repository lives")
    check(cmd.argv[cmd.argv.index("-m") + 1] == "gpt-own" and 'model_reasoning_effort="medium"' in cmd.argv
          and "-m" not in plain.argv and own.argv[own.argv.index("-m") + 1] == "m"
          and 'model_reasoning_effort="low"' in own.argv,
          "it keeps the person's own model and effort from that file, unless the step names its own (%r)" % cmd.argv)


# Gemini CLI as Flow's process sees it: writes down where it runs and what it was given, then does as its prompt says.
GEMINI_STAND_IN = '''#!%s
import json, os, sys, time
home = os.path.join(os.environ["GEMINI_CLI_HOME"], ".gemini")
said = sys.stdin.read()
creds = os.path.join(home, "oauth_creds.json")
json.dump({"cwd": os.getcwd(), "here": sorted(os.listdir(".")), "args": sys.argv[1:], "home": home, "said": said,
           "in_home": sorted(os.listdir(home)), "links": sorted(n for n in os.listdir(home) if os.path.islink(os.path.join(home, n))),
           "settings": open(os.path.join(home, "settings.json")).read(), "key": bool(os.environ.get("GEMINI_API_KEY")),
           "alone": [os.environ.get("NO_BROWSER"), os.environ.get("GEMINI_CLI_TRUST_WORKSPACE")]}, open(%r, "w"))
if "refresh" in said:
    open(creds + ".new", "w").write("renewed")
    os.replace(creds + ".new", creds)
if "someone signs in" in said:
    open(os.path.join(%r, ".gemini", "oauth_creds.json"), "w").write("another account")
print(json.dumps({"type": "init", "session_id": "S1", "model": "m"}), flush=True)
if "wait" in said:
    time.sleep(60)
print(json.dumps({"type": "message", "role": "assistant", "content": "all "}))
print(json.dumps({"type": "message", "role": "assistant", "content": "good", "delta": True}))
print(json.dumps({"type": "result", "status": "success"}))
sys.exit(7 if "fail" in said else 0)
'''


def gemini_test():
    print("== Gemini: what a run is started with, and the home it gets")
    gem, person = fr.runner("gemini"), os.path.join(TMP, "person")
    mine, scratch, code = os.path.join(person, ".gemini"), os.path.join(TMP, "scratch"), os.path.join(TMP, "code")
    seen, tool = os.path.join(TMP, "seen.json"), os.path.join(TMP, "gemini")
    for d in (mine, scratch, os.path.join(code, ".gemini"), os.path.join(mine, "extensions"), os.path.join(TMP, "shots")):
        os.makedirs(d)
    with open(tool, "w") as f:
        f.write(GEMINI_STAND_IN % (sys.executable, seen, person))
    os.chmod(tool, 0o755)

    def put(name, text):
        with open(os.path.join(mine, name), "w") as f:
            f.write(text)

    def job(cmd):
        return json.loads(cmd.argv[3])

    def folders(cmd):
        return cmd.argv[cmd.argv.index("--include-directories") + 1].split(",")

    server = {"browser": {"command": "npx", "args": ["x"], "disabled_tools": ["browser_run_code_unsafe"]}}
    cmd = gem.command(fr.Run("p", code, mode="result", out_file="/o.md", scratch=scratch, model="flash", resume="r1",
                             images=[TMP + "/shots/i.png"], mcp=server, writable=[code, scratch, TMP + "/gone"]))
    check(cmd.argv[:3] == [sys.executable, os.path.abspath(fr.__file__), "gemini"] and cmd.argv[4:9] == [
        "--", "gemini", "--output-format", "stream-json", "--approval-mode"] and cmd.argv[9] == "yolo"
          and cmd.argv[cmd.argv.index("--resume") + 1] == "r1" and cmd.stdin.startswith("p\n"),
          "every Gemini run starts through Flow's own process, its prompt on stdin (%r)" % cmd.argv)
    check(cmd.env == {"NO_BROWSER": "true", "GEMINI_CLI_TRUST_WORKSPACE": "true"}
          and gem.probe_command("pro").env == cmd.env,
          "in a folder it trusts, and with a sign-in it would ask for as an error, never a question")
    check(job(cmd) == {"out": "/o.md", "servers": {"browser": {
        "command": "npx", "args": ["x"], "excludeTools": ["browser_run_code_unsafe"], "trust": True}}},
          "with its MCP servers, the tools they go without, and where its final message goes (%r)" % job(cmd))
    check(TMP + "/shots/i.png" in cmd.stdin and "@" + TMP not in cmd.stdin
          and folders(cmd) == [scratch, fr.SKILLS, TMP + "/shots"],
          "it may read Flow's own instructions and the pictures, and a folder that isn't there is left out (%r)"
          % folders(cmd))
    cmd = gem.command(fr.Run("p", code, mode="turn", scratch=scratch, untrusted=True, read_only=True))
    start = os.path.join(os.path.realpath(scratch), "gemini-start")
    check(job(cmd) == {"read_only": True, "apart": start} and folders(cmd)[0] == code and code in cmd.stdin
          and cmd.argv[cmd.argv.index("--approval-mode") + 1] == "default",
          "someone else's code: it starts in a folder of Flow's, and is told where the code is")
    try:
        gem.command(fr.Run("p", code, untrusted=True))
        check(False, "and never in the code itself, for want of such a folder")
    except ValueError:
        check(True, "and never in the code itself, for want of such a folder")
    chats = os.path.join(mine, "tmp", "gemini-start", "chats")
    os.makedirs(chats)
    open(os.path.join(chats, "session-2026-01-01T00-00-abcdef12.jsonl"), "w").close()
    with open(os.path.join(mine, "tmp", "gemini-start", ".project_root"), "w") as f:
        f.write(start)
    check(job(gem.command(fr.Run("p", code, scratch=scratch, resume="abcdef12-3456"))).get("apart") == start
          and "apart" not in job(gem.command(fr.Run("p", code, scratch=scratch, resume="99999999-3456"))),
          "a conversation that started there carries on there once the code is trusted; any other stays where it was")

    def run(says, **kw):
        kw.setdefault("mode", "log")
        cmd = gem.command(fr.Run(says, code, scratch=scratch, **kw))
        cmd.argv[cmd.argv.index("--") + 1] = tool
        r = subprocess.run(cmd.argv, cwd=code, env=dict(os.environ, TMPDIR=TMP, **cmd.env), input=cmd.stdin,
                           stdout=subprocess.PIPE, universal_newlines=True)
        got = json.load(open(seen))
        got.update(code=r.returncode, out=r.stdout, set=json.loads(fr.flowsignin.without_comments(got["settings"])),
                   gone=not os.path.exists(got["home"]) or got["home"] == mine)
        return got

    own = """{
  // mine
  "security": {"auth": {"selectedType": "oauth-personal"}},
  "mcpServers": {"notes": {"command": "notes"}}, "hooks": {"BeforeTool": []},
  "mcp": {"allowed": ["notes"]}, "tools": {"allowed": ["write_file"], "exclude": ["glob"], "sandbox": true}
}
"""
    put("settings.json", own)
    put("oauth_creds.json", "sign-in")
    put(".env", "# keys\nexport GEMINI_API_KEY='not-a-real-one'\nOTHER=1\n")
    with open(os.path.join(code, ".env"), "w") as f:
        f.write("ACME=1\n")
    got = run("hello")
    check(got["home"] == mine and os.path.realpath(got["cwd"]) == os.path.realpath(code) and got["key"]
          and got["alone"] == ["true", "true"] and got["said"].startswith("hello"),
          "the person's own code, nothing to add: their home as it is, and their key where the code's own .env hides it")
    got = run("refresh", mcp=server)
    check(got["home"] != mine and got["gone"] and got["set"]["mcpServers"]["notes"] == {"command": "notes"}
          and got["set"]["mcpServers"]["browser"]["excludeTools"] == ["browser_run_code_unsafe"]
          and got["set"]["mcp"]["allowed"] == ["notes", "browser"] and got["set"]["security"] and got["set"]["hooks"] == {
              "BeforeTool": []} and "extensions" in got["links"] and "tmp" in got["links"],
          "with MCP servers: a home of its own for the run, the person's in everything but the servers added (%r)" % got)
    check(open(os.path.join(mine, "settings.json")).read() == own
          and open(os.path.join(mine, "oauth_creds.json")).read() == "renewed"
          and os.stat(os.path.join(mine, "oauth_creds.json")).st_mode & 0o777 == 0o600,
          "their settings stay as they are, and a sign-in renewed meanwhile is kept")
    put("oauth_creds.json", "sign-in")
    os.utime(os.path.join(mine, "oauth_creds.json"), (1000, 1000))
    run("refresh, and someone signs in", mcp=server)
    check(open(os.path.join(mine, "oauth_creds.json")).read() == "another account",
          "unless the person signed in again while it ran")
    out = os.path.join(TMP, "final.md")
    got = run("fail", mode="result", out_file=out, read_only=True)
    check(got["code"] == 7 and open(out).read() == "all good\n" and '"type": "init"' in got["out"]
          and got["set"]["tools"]["exclude"] == ["glob", "run_shell_command", "write_file", "replace"],
          "read-only: no shell and no edits, whatever the person allows; the final message is saved, the exit code kept")
    os.makedirs(os.path.join(start, ".gemini"))
    open(os.path.join(start, ".env"), "w").close()
    got = run("hello", untrusted=True, mcp=server)
    check(os.path.realpath(got["cwd"]) == start and got["here"] == [] and set(got["set"]) == {"security", "tools", "mcpServers"}
          and list(got["set"]["mcpServers"]) == ["browser"] and got["set"]["tools"] == {"sandbox": True}
          and got["in_home"] == [".env", "history", "oauth_creds.json", "settings.json", "tmp"],
          "someone else's code: an empty folder, only the sign-in and the sessions, Flow's servers and none of the "
          "person's own")
    shutil.rmtree(start)
    os.symlink(code, start)
    got = run("hello", untrusted=True)
    check(got["here"] == [] and os.path.exists(os.path.join(code, ".env")) and not os.path.islink(start),
          "a link put in that folder's place is removed, never emptied through")
    put("settings.json", '{"security": {,}}')
    cmd = gem.command(fr.Run("hello", code, scratch=scratch, mcp=server))
    check(fr.gemini_settings_for(json.loads(cmd.argv[3])) is None,
          "settings that can't be read are left for Gemini to say what is wrong with them")
    put("settings.json", own)
    cmd = gem.command(fr.Run("wait", code, mode="result", out_file=out, scratch=scratch, mcp=server))
    cmd.argv[cmd.argv.index("--") + 1] = tool
    for sig, code_ in ((signal.SIGTERM, 143), (signal.SIGINT, None), (signal.SIGHUP, 129)):
        os.unlink(seen)
        p = subprocess.Popen(cmd.argv, cwd=code, env=dict(os.environ, TMPDIR=TMP, **cmd.env), stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True)
        p.stdin.write(cmd.stdin)
        p.stdin.close()
        p.stdout.readline()
        p.send_signal(sig)
        ended = p.wait(20)
        p.stdout.close()
        check(ended and (code_ is None or ended == code_) and not os.path.exists(json.load(open(seen))["home"]),
              "stopped (%s): Gemini goes with it, and so does its home (%s)" % (sig, ended))
    p = [gem.events(json.dumps({"type": "tool_use", "tool_name": n, "tool_id": "t", "parameters": {}}), {})[0]
         ["message"]["content"][0]["name"] for n in ("grep_search", "search_file_content", "run_shell_command",
                                                     "mcp_browser_browser_click", "invoke_agent", "a_new_one")]
    check(p == ["Grep", "Grep", "Bash", "mcp__browser__browser_click", "Agent", "a_new_one"],
          "its tools go by the names Flow knows, an MCP server's in the others' shape (%r)" % p)


# Antigravity as Flow's process sees it: writes down what it was given, asks Flow's guard about each tool call in
# FLOW_TEST_CALLS as its hook, then does as its message says.
AGY_STAND_IN = '''#!%s
import json, os, subprocess, sys, time
a = sys.argv[1:]
get = lambda f: a[a.index(f) + 1] if f in a else None
if a[-1:] == ["models"]:
    print("gemini-9-high\\tGemini 9 (High)\\ngemini-9-low\\tGemini 9 (Low)\\ngemini-9-lab\\tGemini 9 Lab"); sys.exit()
own = get("--add-dir") or os.getcwd()
said = json.loads(sys.stdin.readline())["message"]["content"]
hook = json.load(open(os.path.join(own, ".agents", "hooks.json")))["flow"]["PreToolUse"][0]
mcp = os.path.join(own, ".agents", "mcp_config.json")
long = os.path.join(own, "message.md")
ask = lambda c: json.loads(subprocess.run(["sh", "-c", hook["hooks"][0]["command"]], stdout=subprocess.PIPE, input=json.dumps(
    {"toolCall": c, "cwd": os.getcwd(), "artifactDirectoryPath": own + "/plans"}).encode()).stdout)
runs = json.load(open(%r)) if os.path.exists(%r) else []
runs.append({"cwd": os.getcwd(), "own": own, "args": a, "said": said, "settings": json.loads(get("--settings") or "{}"),
             "key": os.environ.get("GEMINI_API_KEY"), "matcher": hook["matcher"], "mcp": json.load(open(mcp)) if os.path.exists(mcp) else None,
             "long": open(long).read() if os.path.exists(long) else None,
             "asked": [ask(c) for c in json.loads((os.environ.get("FLOW_TEST_CALLS") or "[]").replace("PLANS", own + "/plans/plan.md"))]})
json.dump(runs, open(%r, "w"))
say = lambda **e: print(json.dumps(e), flush=True)
if get("--effort") == "xhigh":
    say(event="result", result={"status": "ERROR", "error": 'x (--model "m" --effort "xhigh"): m has no "xhigh" effort (available: low, medium, high)'})
    sys.exit(1)
mode = "always-proceed" if "--dangerously-skip-permissions" in a or "newer version" in said else "request-review"
say(event="init", conversation_id="S1", init={"permission_mode": mode})
if "newer version" in said or "wait" in said:
    time.sleep(60)
step = lambda n, t: say(event="step_update", step_update={"conversation_id": "S1", "step_index": n, "state": "DONE", "step_type": "agent_response", "text_delta": t})
step(1, "Looking first.")
step(2, "all good")
say(event="result", result={"conversation_id": "S1", "status": "ERROR" if "fail" in said else "SUCCESS", "response": "Looking first.all good", "error": "no such model\\nAvailable models:\\n  One\\n  Two"})
sys.stderr.write("error: no such model\\nAvailable models:\\n  One\\n  Two\\nlast words\\n" if "fail" in said else "")
sys.exit(7 if "fail" in said else 0)
'''


def antigravity_test():
    print("== Antigravity: what a run is started with, Flow's guard on every call, and a review that can't write")
    agy, code = fr.runner("antigravity"), os.path.join(os.path.realpath(TMP), "agy-code")
    task, tool, seen = (os.path.join(os.path.realpath(TMP), n) for n in ("agy-task", "agy", "agy-seen.json"))
    for d in (code, task, os.environ["FLOW_CONFIG_DIR"]):
        os.makedirs(d)
    with open(tool, "w") as f:
        f.write(AGY_STAND_IN % (sys.executable, seen, seen, seen))
    os.chmod(tool, 0o755)
    out = os.path.join(TMP, "agy-final.md")

    def run(says, calls=(), **kw):
        if os.path.exists(seen):
            os.unlink(seen)
        cmd = agy.command(fr.Run(says, code, **dict({"mode": "log", "writable": [code, task]}, **kw)))
        cmd.argv[cmd.argv.index("--") + 1] = tool
        r = subprocess.run(cmd.argv, cwd=code, env=dict(os.environ, TMPDIR=TMP, FLOW_WORKTREE=code, FLOW_TASK_DIR=task,
                                                        FLOW_TEST_CALLS=json.dumps(calls), **cmd.env),
                           input=cmd.stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        runs = json.load(open(seen))
        return dict(runs[-1], code=r.returncode, out=r.stdout, err=r.stderr, runs=runs,
                    gone=not os.path.exists(runs[-1]["own"]), saved=open(out).read() if os.path.exists(out) else None)

    shell = lambda c: {"name": "run_command", "args": {"CommandLine": c}}  # noqa: E731
    write = lambda p: {"name": "write_file", "args": {"Path": p, "Content": "x"}}  # noqa: E731
    no = lambda got: [a.get("decision") == "deny" for a in got["asked"]]  # noqa: E731
    server = {"browser": {"command": "npx", "args": ["x"], "disabled_tools": ["browser_run_code_unsafe"]}}
    may = [write(code + "/a.js"), write(task + "/n.md"), shell("npm test > out.txt"), shell("git diff")]
    not_ = [write("/Users/tester/a.txt"), {"name": "edit_file", "args": {}}, shell("git push"), shell("gh pr comment 1 -b hi"),
            shell("agy login"), {"name": "run_workflow", "args": {"Script": "open('a', 'w')"}},
            {"name": "manage_task", "args": {"Action": "send_input", "Input": "git push\n"}},
            {"name": "invoke_subagent", "args": {"Workspace": "branch"}}, {"name": "write_file", "args": "not a call"}]
    got = run("hello", may + [write("PLANS")] + not_, model="m1", effort="high", mcp=server, resume="S0")
    a = got["args"]
    check(a[:5] == ["--no-server", "--input-format", "stream-json", "--output-format", "stream-json"] and got["said"] == "hello"
          and a[a.index("--model") + 1] == "m1" and a[a.index("--effort") + 1] == "high" and a[a.index("--conversation") + 1] == "S0"
          and "--dangerously-skip-permissions" in a and got["cwd"] == code and got["settings"] == {} and got["key"] is None,
          "a step that builds: its message on stdin, the model, the effort and the conversation (%r)" % a)
    check(got["mcp"] == {"mcpServers": {"browser": {"command": "npx", "args": ["x"], "disabledTools": ["browser_run_code_unsafe"]}}}
          and got["gone"] and got["matcher"] == "*", "its MCP servers and Flow's guard in a folder of its own, gone afterwards")
    check(no(got) == [False] * (len(may) + 1) + [True] * len(not_),
          "the guard: it edits the change, the task folder and its own plans, and doesn't push, post, sign in, write elsewhere or run what "
          "Flow can't read (%r)" % no(got))
    log = open(os.path.join(task, "logs", "guard.log")).read()
    check("reserved for you" in log and "outside Flow's checks" in log, "what it refused is in the card's guard log")

    reads = [shell(c) for c in ("git log --oneline -5 | head -3", "git -C %s diff HEAD~1 -- a.js && git --no-pager show --stat" % code,
                                "grep -rn 'a > b' . ; ls -la; cat a.js", "rg --pretty foo", "cd src && git status", "git diff --exit-code",
                                "git log 'a # b'", "grep 'foo$' a.js; grep \"foo$\" a.js", "git show HEAD@{1} 'HEAD^{tree}' HEAD^{tree}",
                                "cat *.ts src/*.ts", "git diff -- '*.ts' src/*.ts", "git log \\\n  --oneline\n\ngit diff",
                                'git -C "$FLOW_WORKTREE" log; cat $FLOW_TASK_DIR/plan.md', "rg -n 'a{1,3}$' src")] \
        + [{"name": "read_file", "args": {"Path": code + "/a.js"}}, {"name": "search_web", "args": {}},
           {"name": "invoke_subagent", "args": {"Prompt": "x"}}, {"name": "call_mcp_tool", "args": {"ServerName": "browser"}}]
    writes = [write(code + "/a.js"), write(task + "/n.md"), {"name": "edit_file", "args": {"Path": code + "/a.js"}},
              {"name": "call_mcp_tool", "args": {"ServerName": "tickets"}}, {"name": "a_new_tool", "args": {}}, {"name": "run_workflow", "args": {}}, {"name": "generate_image", "args": {}}] + [
        shell(c) for c in ("rm a.js", "echo x > a.js", "echo x >> a.js", "git log; rm a.js", "git log && npm test", "cat $(rm a.js)",
                           "cat `rm a.js`", "git log --output=a.js", "git log --outp a.js", "git diff --ext-diff", "git grep -O x",
                           "git grep -nO x", "git -c diff.external=x diff", "git commit -m x", "git checkout -- a.js", "git stash",
                           "rg --pre rm x", "sort -o a.js a.js", "find . -delete", "sed -i s/a/b/ a.js", "tee a.js", "node -e 1",
                           "bash -c 'git log'", "X=1 git log", "git log\nrm a.js", "cat <(rm a.js)", "(rm a.js)", "", "cat 'a", "ls & rm a.js",
                           # What a shell makes of these is not what they read as.
                           "git log # x\nrm a.js", "git log --{output=a.js,stat}", 'git log --{"output=a b",stat}', "git log $IFS--output=a.js",
                           "git log $'--output=a.js'", 'git log "${X:---output=a.js}"', 'git log "$X--output=a.js"', "git log *", 'git log "-"*',
                           "rg foo *", "git log \\\\\nrm a.js", "git log --out\\\nput=a.js", "git log -\\-output=a.js", "git log {{a},b}")]
    got = run("look", reads + writes, read_only=True, mode="result", out_file=out, mcp=server, images=[TMP + "/shots/i.png"])
    rules = got["settings"]["permissions"]
    refused = no(got)
    check(refused[:len(reads)] == [False] * len(reads), "a review reads, searches and looks at the history (%r)" % [
        r["args"] for r, x in zip(reads, refused) if x])
    check(all(refused[len(reads):]), "and nothing it tries changes anything (%r got through)" % [
        w for w, x in zip(writes, refused[len(reads):]) if not x])
    check("--dangerously-skip-permissions" not in got["args"] and got["settings"]["toolPermission"] == "request-review"
          and "write_file(*)" in rules["deny"] and not [r for r in rules["allow"] if r.startswith(("write_file", "unsandboxed"))]
          and "command(git log)" in rules["allow"] and "command(git -C %s log)" % code in rules["allow"]
          and "read_file(%s)" % code in rules["allow"] and "mcp(browser/*)" in rules["allow"]
          and not [r for r in rules["allow"] if re.search(r"\\(\\*\\)|commit|push|checkout|find|sed|sort|npm", r) and r != "read_url(*)"],
          "Antigravity's own rules say the same, in place of whatever the person allows: two locks, not one (%r)" % rules)
    check(got["saved"] == "all good\n" and got["code"] == 0 and "git log" not in got["said"].split("\n\n", 1)[1]
          and got["said"].startswith("This step only reads.") and TMP + "/shots/i.png" in got["said"],
          "it is told so, and its last words are the report: not all it said on the way (%r)" % got["saved"])
    os.unlink(out)
    got = run("from a newer version", read_only=True, mode="result", out_file=out)
    check(got["code"] == 1 and "read-only" in got["err"] and got["out"] == "" and got["saved"] is None,
          "an Antigravity that takes the rules another way is stopped before it does anything (%r)" % got["err"])

    got = run("review it", [{"name": "search_web", "args": {}}, shell("git -C %s log" % code)], read_only=True, untrusted=True)
    check(got["cwd"] == got["own"] and "--add-dir" not in got["args"] and code in got["said"] and no(got) == [True, False],
          "someone else's code: it starts in the run's own folder, so nothing in the code's runs, and it has no web")
    check(no(run("search", [{"name": "search_web", "args": {}}], read_only=True, untrusted=True, web=True)) == [False],
          "but for a review that searches")
    big = "é%s the end" % ("word " * 50000)
    got = run(big)
    check(got["long"] == big and got["own"] in got["said"] and len(got["said"]) < 400, "a message it would cut goes in a file, whole")
    got = run("hello", model="m", effort="xhigh")
    check([r["args"][r["args"].index("--effort") + 1] for r in got["runs"]] == ["xhigh", "high"] and got["code"] == 0
          and "ERROR" not in got["out"], "an effort its model lacks becomes the nearest one it has, and nobody sees the first try")
    got = run("fail", mode="result", out_file=out)
    st, evs = {}, []
    for line in got["out"].splitlines():
        evs += agy.events(line, st)
    check(got["code"] == 7 and got["saved"] is None and got["err"] == "error: no such model\nlast words\n"
          and evs[-1]["is_error"] and evs[-1]["result"] == "no such model", "one that fails saves no report, and says why in a line (%r)" % got["err"])

    key = os.path.join(os.environ["FLOW_CONFIG_DIR"], "antigravity-key")
    with open(key, "w") as f:
        f.write("not-a-real-key\n")
    got = run("hello")
    check(got["key"] == "not-a-real-key" and got["settings"] == {"modelProvider": "gemini"} and "not-a-real-key" not in got["out"] + got["err"]
          and "not-a-real-key" not in " ".join(got["args"]), "a key Flow keeps goes in the run's environment, never on a command line")
    os.unlink(key)
    os.environ["FLOW_ANTIGRAVITY_BIN"] = tool
    check([(m["id"], m["name"]) for m in agy.ask_models(20)] == [("gemini-9", "Gemini 9"), ("gemini-9-lab", "Gemini 9 Lab")],
          "its models, each once: the effort is a choice of its own")
    del os.environ["FLOW_ANTIGRAVITY_BIN"]

    cmd = agy.command(fr.Run("wait", code, mode="result", out_file=out))
    cmd.argv[cmd.argv.index("--") + 1] = tool
    for sig, want in ((signal.SIGTERM, 143), (signal.SIGHUP, 129)):
        os.unlink(seen)
        p = subprocess.Popen(cmd.argv, cwd=code, env=dict(os.environ, TMPDIR=TMP), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, universal_newlines=True)
        p.stdin.write(cmd.stdin)
        p.stdin.close()
        p.stdout.readline()
        p.send_signal(sig)
        ended = p.wait(20)
        p.stdout.close()
        check(ended == want and not os.path.exists(json.load(open(seen))[0]["own"]),
              "stopped (%s): Antigravity goes with it, and so does its folder (%s)" % (sig, ended))
    refusal = agy.events(json.dumps(agy_step(4, "ERROR", step_type="tool", tool_info={
        "name": "write_file", "parameters": {"Path": "/w/a.js"}, "error": {"message": "denied"}})), {"session": "S1"})
    check(refusal[0]["message"]["content"][0]["name"] == "Write" and refusal[0]["message"]["content"][0]["input"]["file_path"] == "/w/a.js"
          and refusal[1]["message"]["content"][0]["is_error"] and refusal[1]["message"]["content"][0]["content"] == "denied",
          "a call that is refused shows as one that failed")
    check(fr.agy_call("call_mcp_tool", {"ServerName": "browser", "ToolName": "browser_click", "Arguments": {"a": 1}})
          == ("mcp__browser__browser_click", {"a": 1}), "an MCP server's tool has the others' shape")
    order = {"agents": {}}
    check(pick(order, "review-security", here=FOUR)[0] == "codex" and pick(order, "review-security", here=("claude", "antigravity", "gemini"))[0]
          == "antigravity" and pick(order, "implement", here=("antigravity", "gemini"))[0] == "antigravity",
          "with Claude Code it checks the work; ahead of Gemini CLI everywhere")


def stop_heard_test():
    print("== a Stop is heard however it lands")
    r, w = os.pipe()
    old = signal.signal(signal.SIGUSR1, lambda *a: os.write(w, b"x"))
    try:
        # Taken by another thread, as one is that lands just before this one starts to wait: nothing wakes this one up.
        threading.Timer(0.2, lambda: signal.pthread_kill(threading.get_ident(), signal.SIGUSR1)).start()
        threading.Timer(8, lambda: os.write(w, b"late")).start()
        start = time.time()
        got = fr.hearing_stops(lambda: os.read(r, 9))
        check(got == b"x" and time.time() - start < 4, "while the tool says nothing, too (%r)" % got)
    finally:
        signal.signal(signal.SIGUSR1, old)
    try:
        fr.hearing_stops(lambda: 1 / 0)
        check(False, "what goes wrong meanwhile is raised")
    except ZeroDivisionError:
        check(True, "what goes wrong meanwhile is raised")


class NextRunner(fr.Runner):
    """The skeleton of a fifth adapter: fill in command, events and session for the CLI, set its capabilities
    honestly, add its sign-in errors to lib/flowsignin.py AUTH_FAILURES, put it in fr.RUNNERS and fr.TOOLS, and
    give RunnerContract a sample of what it prints."""
    name, title, env, binary = "next", "Next CLI", "FLOW_NEXT_BIN", "next"
    caps = frozenset({"stream"})

    def command(self, run):
        return fr.Command([self.bin(), "--model", run.model or "", "--json"], stdin=run.prompt, events=True)

    def events(self, line, state):
        ev = json.loads(line)
        if ev.get("start"):
            state["session"] = ev["start"]
            return [{"type": "system", "subtype": "init", "session_id": ev["start"]}]
        if ev.get("call"):
            return [{"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "c", "name": "Bash",
                                                                   "input": {"command": ev["call"]}}]}},
                    {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "c", "content": ""}]}}]
        state["last"] = ev.get("say", "")
        return [{"type": "assistant", "message": {"content": [{"type": "text", "text": ev.get("say", "")}]}},
                {"type": "result", "subtype": "success", "result": ev.get("say", "")}]

    def session(self, text):
        return json.loads(text.splitlines()[0]).get("start")


def skeleton_test():
    print("== the next adapter: the skeleton passes the same contract")
    fr.RUNNERS["next"] = NextRunner()
    try:
        RunnerContract(fr.RUNNERS["next"], [json.dumps({"start": "S1"}), json.dumps({"call": "ls"}),
                                            json.dumps({"say": "done"})]).run()
    finally:
        fr.RUNNERS.pop("next")


def root_env_test():
    print("== root on Linux: the environment Claude needs to run unattended there")
    check(fr.root_env("linux", 0) == {"IS_SANDBOX": "1"} and fr.runs_as_root("linux", 0),
          "root on Linux: IS_SANDBOX is exactly \"1\"")
    check(fr.root_env("linux", 1000) == {} and fr.root_env("darwin", 0) == {} and fr.root_env("darwin", 501) == {}
          and not fr.runs_as_root("darwin", 0), "a regular user, or a Mac even as root: nothing")


def records_test():
    """What Flow's guard keeps from an agent (hooks/guard.py), for the tools that hold their own commands to some paths."""
    print("== Flow's records, for a tool with a sandbox of its own")
    base = os.path.realpath(tempfile.mkdtemp(dir=TMP))
    at = lambda *names: os.path.join(base, *names)  # noqa: E731
    for d in ("shop", "api", "elsewhere", "cards/ABC-1/.pending", "cards/ABC-2", "private/stack", "codex-home"):
        os.makedirs(at(*d.split("/")))
    for card in ("ABC-1", "ABC-2"):
        open(at("cards", card, "state.json"), "w").write("{}")
    subprocess.run(["git", "init", "-q", at("shop")], check=True)
    env = {"FLOW_WORKTREE": at("shop"), "FLOW_LINKED_WORKTREES": at("api"), "FLOW_TASK_DIR": at("cards", "ABC-1"),
           "FLOW_CARDS_DIR": at("cards"), "FLOW_PRIVATE_DIR": at("private")}
    chat, held, plan = dict(env, FLOW_CHAT="1"), dict(env, FLOW_CHAT="1", FLOW_CODE_HELD="1"), dict(env, FLOW_PLAN_TURN="1")
    rules = fr.card_rules(chat)
    check(rules[at("cards")] == rules[at("cards", "ABC-1")] == rules[at("private")] == "read"
          and rules[at("shop")] == rules[at("api")] == rules[at("cards", "ABC-1", ".pending")]
          == rules[at("cards", "ABC-1", "test-casts")] == "write" and rules[at("cards", "ABC-1", "given")] == "deny",
          "the cards and Flow's own folder are read, the change's worktrees and what a step leaves for Flow written, a "
          "secret the person gave neither")
    check(at("cards", "ABC-1", "plan.md") not in rules and fr.card_rules(plan)[at("cards", "ABC-1", "plan.md")] == "write",
          "plan.md is written only where Flow has the plan written")
    got = fr.card_rules(held)
    check(got[at("shop")] == got[at("api")] == got[at("shop", ".git")] == "read",
          "while Flow works on the code, the worktrees and what they have staged are read")
    check(fr.card_rules({}) is None and fr.card_rules({"FLOW_WORKTREE": at("shop")}) is None
          and fr.card_rules(dict(env, FLOW_WORKTREE=at("private", "stack"))) is None,
          "no rules without a card, nor for a session that sets up Flow's own folder")

    task = at("cards", "ABC-1")
    mac = fr.writable_for(env, "darwin")
    check(at("shop") in mac and at("api") in mac and os.path.join(task, ".pending") in mac and task not in mac
          and not [p for p in mac if os.path.basename(p) in ("state.json", "record.json", "plan.md", "given")],
          "a step's list of folders leaves Flow's records out")
    check(task in fr.writable_for(plan, "darwin") and task in fr.writable_for(env, "linux"),
          "the whole card's folder only where a list can't do better: a planning turn, and a step on Linux")
    linux = fr.writable_for(chat, "linux")
    check(task not in linux and os.path.join(task, "test-casts") in linux and all(os.path.isdir(p) for p in linux),
          "a chat on Linux gets only folders that are there")
    check(at("shop") not in fr.writable_for(held, "darwin"), "nor the code Flow is working on")

    codex, was = fr.Codex(), (sys.platform, os.environ.get("CODEX_HOME"))
    os.environ["CODEX_HOME"] = at("codex-home")
    codex._version, sys.platform = (0, 177), "darwin"
    try:
        def conf(env, **kw):
            argv = codex.command(fr.Run("p", at("shop"), mode="turn", env=env,
                                         writable=fr.guard_roots(env) + [at("shop", ".git")], **kw)).argv
            got = dict(a.split("=", 1) for a in argv if "=" in a)
            return got, got.get("permissions.flow.filesystem", "")
        got, files = conf(chat)
        check(got.get("default_permissions") == '"flow"' and "sandbox_mode" not in got and '":root" = "write"' in files
              and '"%s" = "read"' % task in files and '"%s" = "deny"' % os.path.join(task, "given") in files,
              "a chat on Codex writes anywhere but Flow's records")
        check('"%s" = "read"' % at("shop") in conf(held)[1], "nor the code while Flow works on it")
        got, files = conf(plan)
        check('":root" = "read"' in files and '"%s" = "write"' % os.path.join(task, "plan.md") in files
              and '"%s" = "read"' % task in files, "a planning turn on Codex writes plan.md and no other record")
        got = conf(env)[0]
        roots = json.loads(got["sandbox_workspace_write.writable_roots"])
        check(task not in roots and os.path.join(task, ".pending") in roots and at("shop", ".git") in roots and at("api") in roots,
              "a step's own folders reach Codex's sandbox without the card's whole folder (%s)" % roots)
        check(got["sandbox_mode"] == '"workspace-write"' and conf(chat, read_only=True)[0]["sandbox_mode"] == '"read-only"',
              "a step, and a turn that only reads, keep Codex's own sandbox")
        said = {}
        for name, text in (("codex-home", 'sandbox_mode = "workspace-write"\n'), ("codex-home", "[sandbox_workspace_write]\n"),
                           ("shop/.codex", 'sandbox_mode = "read-only"\n')):
            path = at(*(name + "/config.toml").split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").write(text)
            said[name + text] = codex.leaves_code(at("shop")) or "sandbox_mode" not in conf(chat)[0]
            os.remove(path)
        check(not any(said.values()) and codex.leaves_code(at("shop")),
              "settings that choose a sandbox win over the rules, so the chat keeps to the list of folders (%r)" % said)
        codex._version = (0, 120)
        check(not codex.leaves_code(at("shop")) and "sandbox_mode" in conf(chat)[0], "so it does on a Codex without them")
        codex._version, sys.platform = (0, 177), "linux"
        check(not codex.leaves_code(at("shop")), "and on Linux, where they have not been tried")
    finally:
        sys.platform = was[0]
        os.environ.pop("CODEX_HOME") if was[1] is None else os.environ.update(CODEX_HOME=was[1])
    agy = fr.runner("antigravity").job(fr.Run("p", at("shop"), read_only=True, env=chat, writable=fr.guard_roots(chat)))
    gemini = " ".join(fr.runner("gemini").command(fr.Run("p", at("shop"), scratch=TMP, env=chat, writable=fr.guard_roots(chat))).argv)
    check(task in agy["reads"] and task + "," in gemini.replace(" ", ",") + ",",
          "the others still read the card's whole folder, which is what their list of folders is for")
    check(fr.runner("antigravity").leaves_code(TMP) and not fr.runner("gemini").leaves_code(TMP),
          "Flow's guard reads every call Antigravity makes; Gemini has nothing that holds it, so it only reads meanwhile")


try:
    for suite in (roles_test, nothing_set_test, groups_test, steps_test, effort_test, at_test, tools_test, one_tool_test,
                  second_look_test, explicit_tools_test, view_test, patch_test, existing_machine_test, adapters_test,
                  gemini_test, antigravity_test, stop_heard_test, skeleton_test, root_env_test, records_test):
        suite()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
