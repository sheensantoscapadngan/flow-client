#!/usr/bin/python3
"""Flow follows the tool for its models (lib/flowmodels.py, design.md section 33): python3 tests/models_test.py

What a tool offers is asked of the tool and kept; a tool that can't be asked falls back to its adapter's list; a typed
model is checked with the tool; the exact model a run reports is kept per role; a refused model has something to switch
to. The tools here are tests/fake_agent.py's stand-ins; nothing outside a temp folder is read or written."""
import json
import os
import re
import shutil
import sys
import tempfile
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TMP = tempfile.mkdtemp(prefix="flow-models-")
sys.path.insert(0, os.path.join(ROOT, "lib"))
import flowmodels as fm  # noqa: E402
import flowrunners as fr  # noqa: E402

failures = []
DEFAULTS = json.load(open(os.path.join(ROOT, "config.defaults.json")))
STATUS = {t: {"installed": True, "signed_in": True} for t in fr.TOOLS}
# What the stand-ins say when asked: Claude with moving names and what each stands for, Codex with a retiring model.
CLAUDE = [{"value": "default", "resolvedModel": "claude-opus-7-1", "displayName": "Default (recommended)"},
          {"value": "opus", "resolvedModel": "claude-opus-7-1", "displayName": "Opus 7.1"},
          {"value": "sonnet", "resolvedModel": "claude-sonnet-7", "displayName": "Sonnet 7"},
          {"value": "claude-opus-7", "resolvedModel": "claude-opus-7", "displayName": "Opus 7"}]
CODEX = [{"slug": "gpt-9-fast", "display_name": "GPT-9 Fast", "visibility": "list", "priority": 2},
         {"slug": "gpt-9", "display_name": "GPT-9", "visibility": "list", "priority": 1},
         {"slug": "gpt-8", "display_name": "GPT-8", "visibility": "hide", "priority": 3, "upgrade": {"model": "gpt-9"}},
         {"slug": "gpt-9-lab", "display_name": "GPT-9 Lab", "visibility": "hide", "priority": 4}]
# Antigravity lists a model once for each effort it takes.
ANTIGRAVITY = [["gemini-9-neon-high", "Gemini 9 Neon (High)"], ["gemini-9-neon-low", "Gemini 9 Neon (Low)"],
               ["gemini-9-carbon-medium", "Gemini 9 Carbon (Medium)"]]


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def stand_ins(**env):
    """Points the adapters at the stand-in tools, with what they offer and refuse."""
    bin_dir = os.path.join(TMP, "bin")
    os.makedirs(bin_dir, exist_ok=True)
    for name in fr.TOOLS:
        kind = {"antigravity": "agy"}.get(name, name)
        path = os.path.join(bin_dir, kind)
        open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (os.path.join(HERE, "fake_agent.py"), kind))
        os.chmod(path, 0o755)
        os.environ["FLOW_%s_BIN" % name.upper()] = path
    os.environ["FAKE_COUNTER_DIR"] = TMP
    for key in ("FAKE_MODELS", "FAKE_MODEL_REJECT", "FAKE_AUTH"):
        os.environ.pop(key, None)
    os.environ.update({k: v if isinstance(v, str) else json.dumps(v) for k, v in env.items()})


def state(name):
    path = os.path.join(TMP, name)
    os.makedirs(path)
    return path


def ids(offer, hidden=False):
    return [m["id"] for m in offer["models"] if hidden or not m["hidden"]]


def no_versions_test():
    print("== Flow names families, never versions")
    moving = {t: {m["id"] for m in fr.runner(t).fallback_models if m["moving"]} for t in fr.TOOLS}
    second = [(t, m) for t in fr.TOOLS for m in fr.runner(t).second_models]
    check(second and all(m in moving[t] for t, m in second),
          "the second look's models on one tool are that tool's own moving names (%s)" % second)
    legacy = [v.get("model") for v in DEFAULTS["claude_models"].values()]
    check(all(m in moving["claude"] for m in legacy), "the stages' default models are Claude's moving names (%s)" % legacy)
    source = open(os.path.join(ROOT, "lib", "flowrunners.py")).read()
    check(not re.search(r"claude-[a-z]+-\d", source),
          "the runners name no exact Claude version: a newer one needs no Flow release")
    check(all(not m["moving"] for m in fr.runner("codex").fallback_models) and fr.runner("codex").fallback_models,
          "Codex, which has no moving names, keeps a named fallback list used only when it can't be asked")


def ask_test():
    print("== what a tool offers is asked of the tool, kept, and falls back when it can't be asked")
    sd = state("ask")
    stand_ins()
    check(fm.offer(sd, "claude")["source"] == "fallback" and ids(fm.offer(sd, "claude")) == ["opus", "sonnet", "haiku", "fable"],
          "never asked: Claude's moving names, from the fallback")
    check(fm.stale(sd, "claude") and fm.refresh(sd) == dict.fromkeys(fr.TOOLS)
          and fm.offer(sd, "codex")["source"] == "fallback" and not fm.stale(sd, "claude"),
          "tools that can't say keep the fallback, and are not asked again on every look")
    stand_ins(FAKE_MODELS={"claude": CLAUDE, "codex": CODEX, "antigravity": ANTIGRAVITY})
    asked = fm.refresh(sd)
    claude, codex = fm.offer(sd, "claude"), fm.offer(sd, "codex")
    check(asked == {"claude": 3, "codex": 4, "antigravity": 2, "gemini": None} and claude["source"] == "tool"
          and ids(claude) == ["opus", "sonnet", "claude-opus-7"]
          and claude["models"][0] == {"id": "opus", "name": "Opus 7.1", "resolves": "claude-opus-7-1", "moving": True,
                                      "next": None, "hidden": False},
          "Claude Code's answer: each moving name with the exact model it stands for today, its default left out")
    check(ids(codex) == ["gpt-9", "gpt-9-fast"] and ids(codex, hidden=True)[2:] == ["gpt-8", "gpt-9-lab"]
          and codex["models"][2]["next"] == "gpt-9",
          "Codex's catalog in its own order, the models it hides kept hidden, a retiring one with what replaces it")
    check([(m["id"], m["name"]) for m in fm.offer(sd, "antigravity")["models"]]
          == [("gemini-9-neon", "Gemini 9 Neon"), ("gemini-9-carbon", "Gemini 9 Carbon")],
          "Antigravity's list, each model once: its effort is picked on its own")
    check(fm.offer(sd, "gemini")["source"] == "fallback" and ids(fm.offer(sd, "gemini")) == ["auto", "pro", "flash", "flash-lite"],
          "Gemini CLI, which has no way to list, keeps its moving names")
    stand_ins()
    fm.refresh(sd, now=time.time() + fm.OFFER_TTL_S + 60)
    check(ids(fm.offer(sd, "claude")) == ["opus", "sonnet", "claude-opus-7"],
          "a later ask that gets no answer keeps what the tool said before")
    check(fm.stale(sd, "claude", now=time.time() + 3 * fm.OFFER_TTL_S) and not fm.stale(sd, "claude", now=time.time() + fm.OFFER_TTL_S),
          "an answer is asked for again once it is old")


def family_test():
    print("== families: what a role moves to")
    sd = state("family")
    stand_ins(FAKE_MODELS={"claude": CLAUDE, "codex": CODEX})
    fm.refresh(sd)
    claude, codex = fm.offer(sd, "claude")["models"], fm.offer(sd, "codex")["models"]
    check(fm.current(claude, "claude-opus-7")["id"] == "opus" and fm.current(claude, "claude-opus-6-2")["id"] == "opus",
          "an exact Opus moves to the tool's moving name for Opus")
    check(fm.current(claude, "claude-opus-7-1") is None and fm.current(claude, "opus") is None
          and fm.current(claude, "claude-haiku-6") is None,
          "nothing to move to: already the family's current model, a moving name, or a family the tool doesn't name")
    check(fm.current(codex, "gpt-8")["id"] == "gpt-9" and fm.current(codex, "gpt-9") is None,
          "Codex: the model its catalog says replaces a retiring one")
    fallback = fr.runner("gemini").fallback_models
    check(fm.current(fallback, "gemini-9-flash-lite")["id"] == "flash-lite"
          and fm.current(fallback, "gemini-9-flash-lite", certain=True) is None,
          "a tool that doesn't say what a moving name stands for: the name to switch to, but no claim of something newer")
    check(fm.switch(sd, "claude", "claude-opus-6-2", "high") == {
        "spec": {"runner": "claude", "model": "opus", "effort": "high"}, "words": "Opus 7.1"}
          and fm.switch(sd, "codex", "gpt-7") == {"spec": {"runner": "codex", "model": None, "effort": None},
                                                  "words": "Codex's own default"},
          "a refused model switches to its family's current model, else to the tool's own default")
    check(fm.refused_words("claude", "default", "claude-opus-6-2")
          == "Claude Code no longer accepts claude-opus-6-2, the model set for \u201cDoes the work\u201d",
          "the refusal in plain words names the tool, the model and what it is set for, as Settings does")


def probe_test():
    print("== a typed model is checked with the tool")
    sd = state("probe")
    stand_ins(FAKE_MODELS={"claude": CLAUDE, "codex": CODEX}, FAKE_MODEL_REJECT="claude-typo-1,gpt-9-lab,gpt-typo")
    fm.refresh(sd)
    got = fm.probe(sd, "claude", "opus")
    check(got["outcome"] == "accepted" and got["runs_as"] == "claude-opus-7-1"
          and got["says"] == "Claude Code accepted opus: today it runs as claude-opus-7-1.",
          "a model the tool lists is accepted at once, with the exact model a moving name runs as")
    got = fm.probe(sd, "claude", "claude-opus-6-2")
    check(got["outcome"] == "accepted" and got["says"] == "Claude Code accepted claude-opus-6-2."
          and "claude-opus-6-2" in ids(fm.offer(sd, "claude")),
          "a model it doesn't list is asked for in one small run; accepted, it is offered from then on")
    got = fm.probe(sd, "claude", "claude-typo-1")
    check(got["outcome"] == "unknown" and got["says"].startswith("Claude Code doesn't offer a model named claude-typo-1")
          and "claude-typo-1" not in ids(fm.offer(sd, "claude")), "a model the tool refuses and doesn't list: not offered")
    check(fm.probe(sd, "codex", "gpt-typo")["outcome"] == "unknown", "Codex's refusal, in its own words, reads the same")
    got = fm.probe(sd, "codex", "gpt-9-lab")
    check(got["outcome"] == "unavailable" and got["says"] == "Codex knows gpt-9-lab, but it isn't available on your plan.",
          "a model the tool knows yet refuses is not on the plan")
    stand_ins(FAKE_AUTH="claude-ended")
    got = fm.probe(sd, "claude", "claude-opus-6-3")
    check(got["outcome"] == "unchecked" and got["says"].startswith("Flow couldn't check claude-opus-6-3 with Claude Code: ")
          and "sign-in has ended" in got["says"],
          "a check that never reached an answer says why, and is no verdict on the model")
    os.environ["FLOW_GEMINI_BIN"] = os.path.join(TMP, "no-such-gemini")
    check(fm.probe(sd, "gemini", "gemini-9")["outcome"] == "unchecked", "a tool that isn't installed can't be asked")
    stand_ins(FAKE_MODEL_REJECT="gemini-typo")
    check(fm.probe(state("probe-gemini"), "gemini", "pro")["outcome"] == "accepted"
          and fm.probe(sd, "gemini", "gemini-typo")["outcome"] == "unknown",
          "a tool that can't list is asked with a run, even for its moving names")
    stand_ins(FAKE_MODELS={"antigravity": ANTIGRAVITY}, FAKE_MODEL_REJECT="gemini-typo")
    fm.refresh(sd)
    check(fm.probe(sd, "antigravity", "gemini-9-neon")["outcome"] == "accepted"
          and fm.probe(sd, "antigravity", "gemini-typo")["outcome"] == "unknown", "Antigravity's model, and a name it doesn't know")


def reported_test():
    print("== the model a run reports, and a refusal, from its events")
    r = fm.Reported("claude")
    for ev in ({"type": "system", "subtype": "init", "model": "claude-opus-7-1"},
               {"type": "assistant", "message": {"model": "claude-haiku-7"}, "parent_tool_use_id": "toolu_1"},
               {"type": "assistant", "message": {"model": "claude-opus-7-1"}},
               {"type": "result", "subtype": "success", "is_error": False}):
        r.event(ev)
    check((r.model, r.rejected, r.ok) == ("claude-opus-7-1", False, True),
          "Claude Code: the exact model from its init event and its own replies, never a helper's")
    r = fm.Reported("claude")
    for ev in ({"type": "system", "subtype": "init", "model": "claude-typo-1"},
               {"type": "assistant", "error": "model_not_found", "message": {"model": "<synthetic>"}},
               {"type": "result", "subtype": "success", "is_error": True, "result": "There's an issue with the selected model"}):
        r.event(ev)
    check(r.rejected and r.ok is False, "Claude Code's model_not_found is a refused model")
    codex, r, st = fr.runner("codex"), fm.Reported("codex"), {}
    for line in ('{"type":"thread.started","thread_id":"t1"}',
                 '{"type":"turn.failed","error":{"message":"The \'gpt-typo\' model is not supported when using Codex with a ChatGPT account."}}'):
        for ev in codex.events(line, st):
            r.event(ev)
    check(r.rejected and r.model is None, "Codex names no model in its events; its refusal is read from its error line")
    r = fm.Reported("codex")
    r.event({"type": "result", "subtype": "error", "is_error": True, "result": "stream disconnected before completion"})
    r.event("not an event")
    check(not r.rejected and r.ok is False, "another failure is not a refused model")


def view_test():
    print("== the Models section: what the tools offer, what ran, and a newer model for a chosen one")
    sd = state("view")
    stand_ins(FAKE_MODELS={"claude": CLAUDE, "codex": CODEX})
    old = {"agents": {"build": {"runner": "claude", "model": "claude-opus-7", "effort": "high"},
                      "writeups": {"runner": "claude", "model": "claude-sonnet-7"},
                      "plan_review": {"runner": "claude", "model": "opus"},
                      "code_review": {"runner": "codex", "model": "gpt-8"}}}
    settings = dict(DEFAULTS, **old)
    before = fm.view(settings, STATUS, sd)
    tools = {t["id"]: t for t in before["tools"]}
    check(tools["claude"]["models"] == ["opus", "sonnet", "haiku", "fable"] and tools["claude"]["models_from"] == "fallback"
          and all(r["newer"] is None and r["ran"] is None for r in before["roles"]),
          "before the tools were asked: the fallback's choices, and nothing claimed about newer models")
    fm.refresh(sd)
    v = fm.view(settings, STATUS, sd)
    rows, tools = {r["id"]: r for r in v["roles"]}, {t["id"]: t for t in v["tools"]}
    check(tools["claude"]["models"] == ["opus", "sonnet", "claude-opus-7"] and tools["claude"]["models_from"] == "tool"
          and tools["codex"]["models"] == ["gpt-9", "gpt-9-fast"]
          and [m["name"] for m in tools["codex"]["offers"]] == ["GPT-9", "GPT-9 Fast"],
          "the choices come from the tools, hidden models left out")
    check(rows["build"]["set"] == old["agents"]["build"] and rows["build"]["effective"]["model"] == "claude-opus-7"
          and fr.resolve(settings, "implement")["model"] == "claude-opus-7",
          "a machine whose settings hold an exact model keeps it: nothing changes by itself")
    check(rows["build"]["newer"] == {"model": "opus", "name": "Opus 7.1", "resolves": "claude-opus-7-1"}
          and rows["code_review"]["newer"] == {"model": "gpt-9", "name": "GPT-9", "resolves": None},
          "and is told what the tool has now for that family, with what to move to")
    check(rows["writeups"]["newer"] is None and rows["plan_review"]["newer"] is None and rows["default"]["newer"] is None,
          "nothing is said for a model that is its family's current one, a moving name, or a group left to Flow")
    fm.note_runs(sd, [{"role": "plan_review", "runner": "claude", "asked": "opus", "model": "claude-opus-7-1", "ok": True},
                      {"role": "build", "runner": "claude", "asked": "claude-opus-6", "model": "claude-opus-6", "ok": True},
                      {"role": "walkthrough", "runner": "claude", "asked": "claude-sonnet-7", "model": None, "ok": False}])
    rows = {r["id"]: r for r in fm.view(settings, STATUS, sd)["roles"]}
    check(rows["plan_review"]["ran"]["model"] == "claude-opus-7-1" and rows["plan_review"]["effective"]["model"] == "opus",
          "a step on a moving name says the exact model its last run reported")
    check(rows["build"]["ran"] is None and rows["walkthrough"]["ran"] is None,
          "a run on another model than the step is set to now, or one that reported nothing, is not shown")
    check("claude-opus-6" in fm.offer(sd, "claude")["models"][-1]["id"],
          "a model a run went well on is one Flow has seen the tool accept")


try:
    for suite in (no_versions_test, ask_test, family_test, probe_test, reported_test, view_test):
        suite()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
