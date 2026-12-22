"""Which AI tool runs each of Flow's steps, and how Flow runs it (design.md section 33).

Roles. A person picks a tool (and optionally a model and effort) per role, in machine.json's "agents":

    "agents": {"default": {"runner": "claude", "model": "opus", "effort": "high"},
               "build": {"runner": "codex"},
               "testing": {"runner": "claude", "model": "opus", "effort": "medium"},
               "plan_review": {"runner": "claude", "model": "fable"},
               "code_review": {"runner": "codex", "model": "...", "effort": "high"},
               "second_look": {"runner": "claude", "model": "opus"},
               "writeups": {"runner": "claude", "model": "sonnet"},
               "stages": {"review-writing": {"runner": "claude"}}}

ROLES below is the one table of roles: the engine resolves every step's label through it and the app's Models page
shows its rows (`flow models --json`), so renaming or merging a role is one edit here. "stages" maps a label prefix to
a runner for power users and wins over everything. What a role leaves out of model and effort comes from the settings
Flow had before roles (`claude_models`, `codex_model`, `codex_effort`, `codex_fix_effort`, `gemini_model`).

The tools. "agent_tools" names the tools a person uses (["claude", "codex"]); left out, they are the tools set up on
this machine (`set_up_here`): installed, never asked whether they are signed in. A sign-in is a state that comes and
goes, asked of the tool with a subprocess; a lapsed one must not quietly move work to another tool or drop the second
look: the step runs on its tool and fails on the sign-in, and the sign-in-again path (lib/flowsignin.py, the app's
SignInAgain) asks. Nothing installed: Claude Code, Flow's primary tool, whose first run then says it isn't installed.

Which tool runs a step, one rule (resolve):
- A role that is set runs its steps there; a role left out is the same as Default (Testing, split from Building and
  Write-ups, follows what those are set to while it is unset).
- Code review is the main reviewer: every review lane (Bugs, Simplicity, Security, Impact, ... and lanes of one's
  own), the check of findings, the merge check, the walkthrough's checks and the triage briefs run on it. Left out, it
  is what Use recommended picks: a tool set up here other than the one Building runs on (Codex, else Gemini CLI, else
  Claude Code), else that same tool; with Default's model when Default is that tool.
- The Second look is the one exception: "Bugs, second look", and a lane of one's own set to run there (`second`),
  run on another tool than Code review's. Another model means another tool: an unset model is the tool's own moving
  default, so two models of one tool can't be told apart (Code review on "Claude Code decides" and a second look on
  "opus" may be the same model), and one provider's models share their blind spots. It runs on what it is set to when
  that tool is set up here and isn't Code review's; else on the first tool set up here that isn't Code review's
  (Claude Code, Codex, Gemini CLI); else nowhere: resolve says None, and the review skips that lane, saying it needs a
  second AI tool.

Runners. Each tool is an adapter (Runner below) that builds the command for one run, turns what the tool prints
into Flow's events (Claude Code's stream-json shape, which the app and the terminal already read), names the
session it started, and says when the tool refused the content. A new tool (say another CLI) is a subclass with:

- name, title, env (the variable that overrides its binary) and binary
- caps: which of CAPS it has. A step that needs a capability the chosen tool lacks runs on a tool that has it, with a
  `fallback` event noting it; Flow never refuses the step.
- efforts: the effort levels its CLI takes ([] when it has none)
- models, which Flow never lists itself (lib/flowmodels.py): ask_models(timeout) -> what the tool offers, asked of
  the tool ([entry], or None when it has no way to say); fallback_models: the entries used only when it can't be
  asked; probe_command(model) -> the smallest real run that shows whether it accepts a model
- command(run) -> Command: the argv, stdin and environment for one run (see Run for what a run asks for)
- events(line, state) -> [event]: one line of its output as Claude-shaped events ({"type": "system"|"assistant"|
  "user"|"result", ...}); `state` is a dict the adapter keeps across one run's lines
- session(text) -> its own id for the session a run started, from what it printed (None when it has none)
- refused(text) -> whether the tool's provider refused the content (another tool may take it)
- signin patterns live in lib/flowsignin.py AUTH_FAILURES under the same name

tests/runners_test.py holds the contract every adapter must pass (RunnerContract), with a skeleton for the next one.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

TOOLS = ("claude", "codex", "gemini")

# The roles, in the order the Models page shows them. `stages`: the label prefixes a role covers (the longest prefix
# across every role wins, so "plan-review" is Plan review though "plan" is Building). `recommend`: what "Use
# recommended" picks, per tool: the tool's own moving name for a family ("opus": the newest Opus the day the tool has
# it, never an exact version, which would need a Flow release to move), or None for the tool's own default; "second"
# picks another tool than the one Building uses, "other" another tool than Code review's. `needs`: capabilities its
# steps may need. `follows`: for a role split from others, the role each of its stage prefixes runs as while it is
# unset. `second`: the Second look's row, which runs only where another tool than Code review's is set up.
ROLES = [
    {"id": "default", "label": "Default", "hint": "Chat and anything not listed below.",
     "stages": [], "tip": "Your everyday model.",
     "recommend": {"tool": "primary", "claude": {"model": None}}},
    {"id": "build", "label": "Building", "hint": "Planning with you, building, review fixes, the final check.",
     "stages": ["plan", "implement", "autofix", "finish"],
     "tip": "The strongest model you have: it writes the code.",
     "recommend": {"tool": "primary", "claude": {"model": "opus", "effort": "high"}},
     "needs": ["terminal", "browser"]},
    # Testing was split from Building (the test pass) and Write-ups (setting up a replay) in 0.5.3. `follows`: while
    # Testing is unset, each of its steps runs on what the role it came from is set to (tool, model and effort), so a
    # machine where someone chose Building or Write-ups runs exactly what it ran before the split; the medium effort
    # recommended here applies only once the person presses Use recommended (or sets Testing). The Before pass, new,
    # runs as the test pass does. It needs what the test pass needs: the browser, and a session in Terminal for the
    # interactive pass (`test_interactive`); finish's retest stays Building's, which keeps both for it.
    {"id": "testing", "label": "Testing", "hint": "The test pass, the Before pass on the old app, and setting up replays.",
     "stages": ["test", "before-", "replay-setup"],
     "tip": "It mostly drives the browser and records what it sees, so medium effort is enough and costs less; "
            "put it back to high if its verdicts look wrong.",
     "recommend": {"tool": "primary", "claude": {"model": "opus", "effort": "medium"}},
     "needs": ["terminal", "browser"], "follows": {"test": "build", "before-": "build", "replay-setup": "writeups"}},
    {"id": "plan_review", "label": "Plan review", "hint": "Checks each plan before anything is built.",
     "stages": ["plan-review"],
     "tip": "The strongest model you have: plan review catches design mistakes before anything is built.",
     "recommend": {"tool": "primary", "claude": {"model": "fable"}}},
    {"id": "code_review", "label": "Code review",
     "hint": "The main reviewer: every review lane of a change, and the check of what they find.",
     "stages": ["gate", "review-", "confirm-findings", "merge-check", "doc-check", "followup-check", "triage-brief"],
     "tip": "A second tool catches different mistakes than the one that built it.",
     "recommend": {"tool": "second", "claude": {"model": "opus"}}},
    {"id": "second_look", "label": "Second look",
     "hint": "Bugs, second look, and lanes of your own set to run here: another model than Code review's.",
     "stages": ["review-bugs-codex"],
     "tip": "Another tool's model catches what the main reviewer misses.",
     "recommend": {"tool": "other", "claude": {"model": "opus"}}, "second": True},
    {"id": "writeups", "label": "Write-ups", "hint": "The walkthrough, drafted comments and records, wording passes.",
     "stages": ["doc-", "followup-", "writing-", "comment-drafts", "comment-revise", "check-decision-draft",
                "check-decision-scenario"],
     "tip": "A lighter model is fine here: write-ups run often.",
     "recommend": {"tool": "primary", "claude": {"model": "sonnet"}}},
]
ROLE_IDS = [r["id"] for r in ROLES]
# The order a tool is preferred in as the primary one (and as the second look), and as the reviewer of what another
# tool built.
PRIMARY_ORDER = ["claude", "codex", "gemini"]
SECOND_ORDER = ["codex", "gemini", "claude"]

# What a tool can do for a step. terminal: an interactive session in a terminal that Flow names up front and resumes
# later; chrome: Claude in Chrome (the extension); browser: an MCP browser (the Playwright MCP); guard: Flow's own
# command checks (hooks/guard.py), not only a sandbox; fork: continue a copy of a session.
CAPS = ("resume", "fork", "stream", "guard", "sandbox", "browser", "chrome", "images", "terminal", "web", "read_only")
CAP_WORDS = {
    "terminal": "hold a session in Terminal that Flow can come back to",
    "browser": "drive a browser",
    "images": "read pasted images",
    "resume": "continue a conversation",
}


def role_of(label):
    """The role a step's label belongs to (a linked repository's `@name` dropped): the longest prefix in ROLES."""
    name = (label or "").split("@", 1)[0]
    best, size = "default", -1
    for r in ROLES:
        for p in r["stages"]:
            if (name == p or name.startswith(p)) and len(p) > size:
                best, size = r["id"], len(p)
    return best


def role(rid):
    return next(r for r in ROLES if r["id"] == rid)


def set_up_here():
    """The AI tools set up on this machine: installed (on PATH, or where FLOW_<TOOL>_BIN points). A PATH lookup, no
    subprocess, so every step can ask; never the sign-in (the module docstring says why)."""
    return [t for t in TOOLS if runner(t).installed()]


def used_tools(settings, here=None):
    """The tools the person uses, in their order: "agent_tools" when they said, else the ones set up here (`here`: the
    installed tools, when the caller already knows them), else Claude Code."""
    tools = settings.get("agent_tools")
    if isinstance(tools, list):
        tools = [t for t in tools if t in TOOLS]
        if tools:
            return tools
    here = set_up_here() if here is None else here
    return [t for t in TOOLS if t in here] or [PRIMARY_ORDER[0]]


def primary_tool(tools):
    return next((t for t in PRIMARY_ORDER if t in tools), "claude")


def signin_tools(settings, here=None):
    """The tools whose sign-in setup asks for (lib/flowops.py check_tools): the ones the person said they use, else
    the ones a step runs on here. With "agent_tools" unset every installed tool is used, but one no role reaches (Gemini
    CLI installed beside Claude Code and Codex) runs nothing, so its sign-in is offered, never required."""
    here = set_up_here() if here is None else here
    if isinstance(settings.get("agent_tools"), list) and any(t in TOOLS for t in settings["agent_tools"]):
        return used_tools(settings, here)
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}
    labels = [r["stages"][0] if r["stages"] else "chat" for r in ROLES] + list(agents.get("stages") or {})
    runs = {c.runner for c in (resolve(settings, label, here=here) for label in labels) if c}
    return [t for t in TOOLS if t in runs]


def roles_by_tool(settings, here=None):
    """{tool: [role ids]}: what each tool the person uses runs once it is set up, by the rule above (resolve, as the
    Models page's view). Setup says each tool's part from it (doctor's agents.chosen `roles`, app/src/shared/models.ts
    toolPart), so its words follow the person's settings and never assume a mix of tools they didn't choose."""
    tools = used_tools(settings, here)
    out = {t: [] for t in tools}
    for r in ROLES:
        run = resolve(settings, r["stages"][0] if r["stages"] else "chat", here=tools)
        if run and run.runner in out:
            out[run.runner].append(r["id"])
    return out


def reviewer_tool(tools, built_on):
    """The tool that reviews what `built_on` built: another of `tools` when there is one (Codex, else Gemini CLI,
    else Claude Code), else that one."""
    return next((t for t in SECOND_ORDER if t in tools and t != built_on),
                built_on if built_on in tools else primary_tool(tools))


def spec_of(value):
    """A role's setting as {runner, model, effort}, or None when it is unset or not one Flow knows."""
    if not isinstance(value, dict) or value.get("runner") not in TOOLS:
        return None
    return {"runner": value["runner"], "model": value.get("model") or None, "effort": value.get("effort") or None}


def longest(mapping, label):
    name = (label or "").split("@", 1)[0]
    if not isinstance(mapping, dict):
        return None
    key = name if name in mapping else max((k for k in mapping if name.startswith(k)), key=len, default=None)
    return mapping.get(key) if key is not None else None


class Choice(dict):
    """Which tool runs a step, with what model and effort, and why (`source`: stage, role, follows, default, flow)."""

    @property
    def runner(self):
        return self["runner"]


def role_spec(agents, rid, label, tools, here):
    """(spec, source) for a role's steps by the rule in the module docstring, before the settings from before roles
    fill in what it leaves out; None for the Second look with no other tool than Code review's set up here. `label`
    picks what an unset role that follows others runs as; `tools`: the tools used, `here`: the ones installed."""
    own = spec_of(agents.get(rid)) if rid != "default" else None
    default = spec_of(agents.get("default"))
    if rid == "second_look":
        main = role_spec(agents, "code_review", label, tools, here)[0]["runner"]
        others = [t for t in PRIMARY_ORDER if t in tools and t in here and t != main]
        if own and own["runner"] in others:
            return own, "role"
        if not others:
            return None
        name = others[0]
    elif own:
        return own, "role"
    else:
        follows = longest(role(rid).get("follows"), label)
        followed = spec_of(agents.get(follows)) if follows else None
        if followed:
            # A role split from another runs as that one did while it is unset (Testing as Building, see ROLES).
            return followed, "follows"
        if rid != "code_review":
            return (default, "default") if default else ({"runner": primary_tool(tools), "model": None, "effort": None},
                                                         "flow")
        name = reviewer_tool(tools, role_spec(agents, "build", "implement", tools, here)[0]["runner"])
    if default and default["runner"] == name:
        return default, "default"
    return {"runner": name, "model": None, "effort": None}, "flow"


def resolve(settings, label, second=False, fix_review=False, legacy_models=True, here=None):
    """The tool, model and effort for one step (the rule in the module docstring), or None for a step on the Second
    look where no other tool than Code review's is set up. `second`: the step runs on the Second look though its label
    is Code review's (a lane of one's own set to run there). `legacy_models`: whether `claude_models` applies to this
    step (the app's conversations never read it). `here`: the tools installed, when the caller already knows them."""
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}
    here = set_up_here() if here is None else here
    rid = "second_look" if second else role_of(label)
    stage = spec_of(longest(agents.get("stages"), label))
    picked = (stage, "stage") if stage else role_spec(agents, rid, label, used_tools(settings, here), here)
    if picked is None:
        return None
    spec, source = picked
    model, effort = spec["model"], spec["effort"]
    # What a role leaves out comes from the settings Flow had before roles: claude_models per stage, codex_model.
    if spec["runner"] == "claude":
        legacy = (longest(settings.get("claude_models") or {}, label) or {}) if legacy_models else {}
        model, effort = model or legacy.get("model"), effort or legacy.get("effort")
    elif spec["runner"] == "codex":
        model = model or settings.get("codex_model")
        effort = (fix_review and settings.get("codex_fix_effort")) or effort or settings.get("codex_effort")
    elif spec["runner"] == "gemini":
        model = model or settings.get("gemini_model")
    return Choice(runner=spec["runner"], model=model or None, effort=effort or None, role=rid, source=source)


def fallback(settings, label, needs):
    """The tool a step runs on when the chosen one lacks what it needs: the primary tool if it can, else Claude."""
    tools = used_tools(settings)
    for name in [primary_tool(tools)] + [t for t in PRIMARY_ORDER if t in tools] + ["claude"]:
        if all(runner(name).can(n) for n in needs):
            legacy = longest(settings.get("claude_models") or {}, label) or {} if name == "claude" else {}
            return Choice(runner=name, model=legacy.get("model"), effort=legacy.get("effort"), role=role_of(label),
                          source="fallback")
    return None


# ------------------------------------------------------------------------------------------------ one run

class Run:
    """What one run asks for.

    prompt: the instructions. cwd: where it runs. model, effort: None for the tool's own. mode: "log" (it writes
    its own files; its output is a log), "result" (its final message is saved to out_file), "live" (its output is
    shown in the terminal as it happens), "turn" (one turn of a conversation in the app, streamed as events) or
    "kept" (Claude only: a turn whose process `flow home` keeps running for the next one, the message on stdin).
    session: a new session's id that Flow picked (Claude takes it; others name their own). resume: the tool's own id
    of a session to continue; fork: continue a copy of it. read_only: it may read, never edit. web: it may search
    the web. mcp: MCP servers it gets ({name: {command, args}}), chrome: Claude in Chrome. images: image paths sent
    with the prompt. writable: folders beside cwd it may write in. extra: Claude flags a step passes through as is.
    guard: Claude's settings file with Flow's guard hook. scratch: a folder for files the adapter writes.
    allow: for a step that only reads someone else's code, the tools Claude may use, checked by Claude's permission
    rules (`--permission-mode dontAsk`) in place of skipping them; None skips them as before. add_dirs: folders
    besides cwd that Claude's read-only commands may look in. untrusted: cwd holds someone else's code, so Codex
    loads no configuration from it (see Codex.command)."""

    def __init__(self, prompt, cwd, model=None, effort=None, mode="log", out_file=None, session=None, resume=None,
                 fork=False, read_only=False, web=False, mcp=None, chrome=False, images=(), writable=(), extra=(),
                 guard=None, scratch=None, network=True, legacy=None, allow=None, add_dirs=(), untrusted=False):
        self.prompt, self.cwd, self.model, self.effort, self.mode = prompt, cwd, model, effort, mode
        self.out_file, self.session, self.resume, self.fork = out_file, session, resume, fork
        self.read_only, self.web, self.mcp, self.chrome = read_only, web, mcp or {}, chrome
        self.images, self.writable, self.extra, self.guard = list(images), list(writable), list(extra), guard
        self.scratch, self.network = scratch, network
        self.allow, self.add_dirs, self.untrusted = allow, list(add_dirs), untrusted
        # A step's exact flags from before runners, kept so the commands Flow runs for Claude do not change.
        self.legacy = legacy or {}


class Command:
    """How to start a run: argv, text for its stdin (or None), environment to add, and whether its stdout is the
    final message (`stdout_result`: Flow saves stdout as the result) or a stream of events (`events`).

    `watch`: how Flow follows an unattended run (log or result mode) as it happens, for its activity file
    (lib/flowactivity.py): "text" (Claude: stdout is stream-json, and Flow writes what `--output-format text` would
    have printed where stdout went, with text_output), "events" (stdout is the tool's own events, kept in the log as
    they are and read through events()), "stderr" (Codex without --json: its own words on stderr, read through
    flowactivity.codex_text) or None."""

    def __init__(self, argv, stdin=None, env=None, stdout_result=False, events=False, watch=None):
        self.argv, self.stdin, self.env = argv, stdin, env or {}
        self.stdout_result, self.events, self.watch = stdout_result, events, watch


def model_entry(mid, name=None, resolves=None, moving=False, next=None, hidden=False):
    """One model a tool offers (lib/flowmodels.py says what each field means)."""
    return {"id": mid, "name": name, "resolves": resolves, "moving": bool(moving), "next": next, "hidden": bool(hidden)}


class Runner:
    name = title = env = binary = None
    caps = frozenset()
    efforts = []
    # Used only when the tool can't be asked what it offers (ask_models gave nothing): see lib/flowmodels.py.
    fallback_models = []

    def bin(self):
        return os.environ.get(self.env, self.binary)

    def can(self, cap):
        return cap in self.caps

    def installed(self):
        return bool(shutil.which(self.bin()))

    def command(self, run):
        raise NotImplementedError

    def events(self, line, state):
        """Claude-shaped events for one line of output; anything not JSON is passed on as plain output."""
        try:
            ev = json.loads(line)
        except ValueError:
            return [{"type": "flow_output", "text": line.rstrip("\n")}] if line.strip() else []
        return [ev] if isinstance(ev, dict) else []

    def session(self, text):
        return None

    def refused(self, text):
        return False

    def ask_models(self, timeout):
        """What the tool offers, asked of the tool itself: [model entry] (lib/flowmodels.py), or None when it has no
        way to say or didn't answer."""
        return None

    def probe_command(self, model):
        """The smallest real run that shows whether the tool accepts `model`: one word asked, one word answered."""
        raise NotImplementedError

    def describe(self):
        return {"id": self.name, "title": self.title, "caps": sorted(self.caps), "efforts": self.efforts}


class Claude(Runner):
    """Claude Code (`claude -p`): sessions named up front, stream-json, Flow's guard hook, Claude in Chrome."""
    name, title, env, binary = "claude", "Claude Code", "FLOW_CLAUDE_BIN", "claude"
    caps = frozenset(CAPS) - {"sandbox"}
    efforts = ["low", "medium", "high", "xhigh", "max"]
    # Claude Code's own moving names (`claude --help`, --model: "an alias for the latest model"): they never go stale.
    fallback_models = [model_entry(m, moving=True) for m in ("opus", "sonnet", "haiku", "fable")]

    def model_args(self, run):
        return (["--model", run.model] if run.model else []) + (["--effort", run.effort] if run.effort else [])

    def ask_models(self, timeout):
        """The models the signed-in account can use, from Claude Code's answer to the Agent SDK's `initialize`
        request (what its supportedModels() reads): each with what `--model` takes (`value`), its name, and the exact
        model a moving name stands for today (`resolvedModel`, Claude Code 2.1.197 and later). No model is called.
        --safe-mode leaves the person's hooks and plugins out of it."""
        ask = json.dumps({"type": "control_request", "request_id": "flow-models", "request": {"subtype": "initialize"}})
        r = subprocess.run([self.bin(), "-p", "--safe-mode", "--no-session-persistence", "--input-format",
                            "stream-json", "--output-format", "stream-json", "--verbose"], input=ask + "\n",
                           capture_output=True, text=True, timeout=timeout, cwd=tempfile.gettempdir())
        for line in r.stdout.splitlines():
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            answer = ev.get("response") if isinstance(ev, dict) and ev.get("type") == "control_response" else None
            listed = ((answer or {}).get("response") or {}).get("models")
            if isinstance(listed, list):
                # "default" is the model field left empty, which Flow already has.
                # A Claude Code from before `resolvedModel` still has its moving names: the fallback's.
                names = {m["id"] for m in self.fallback_models}
                return [model_entry(m["value"], name=m.get("displayName"), resolves=m.get("resolvedModel"),
                                    moving=m["value"] in names or m.get("resolvedModel") not in (None, m["value"]))
                        for m in listed if isinstance(m, dict) and isinstance(m.get("value"), str)
                        and m["value"] != "default"] or None
        return None

    def probe_command(self, model):
        # No tools and a one-line system prompt: a few tokens. A model the account can't use is refused, never
        # quietly swapped for another (CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK).
        return Command([self.bin(), "-p", "--model", model, "--safe-mode", "--no-session-persistence", "--tools", "",
                        "--system-prompt", "Reply with the word ok.", "--output-format", "stream-json", "--verbose",
                        "ok"], env={"CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK": "1"})

    def command(self, run):
        if run.allow is not None:
            # dontAsk: a tool or command the rules do not allow is refused, never asked about. Claude's own read-only
            # commands (git log, grep, ls...) run in cwd and add_dirs without a rule.
            guard = ["--permission-mode", "dontAsk", "--allowedTools", ",".join(run.allow)] + sum(
                (["--add-dir", str(d)] for d in run.add_dirs), [])
        else:
            guard = ["--dangerously-skip-permissions"]
        guard += ["--settings", run.guard] if run.guard else []
        browser = (["--chrome"] if run.chrome else []) + list(run.legacy.get("browser") or [])
        if run.mode == "kept":
            # One turn of a conversation `flow home` keeps running (lib/flowsessions.py): the same flags as a turn, the
            # message on stdin as stream-json, and the process left up for the next one. A fork continues a copy of
            # `resume` under the new id `session`.
            start = ["--session-id", run.session] if not run.resume else ["--resume", run.resume] + (
                ["--fork-session", "--session-id", run.session] if run.fork and run.session else [])
            argv = [self.bin(), "-p"] + self.model_args(run) + start + run.extra + guard + [
                "--output-format", "stream-json", "--verbose", "--include-partial-messages",
                "--input-format", "stream-json", "--replay-user-messages"]
            message = run.legacy.get("blocks") or (
                json.dumps({"type": "user", "message": {"role": "user", "content": run.prompt}}) + "\n")
            return Command(argv, stdin=message, events=True)
        if run.mode == "turn":
            start = ["--session-id", run.session] if not run.resume else ["--resume", run.resume]
            blocks = run.legacy.get("blocks")
            argv = [self.bin(), "-p"] + self.model_args(run) + start + run.extra + guard + [
                "--output-format", "stream-json", "--verbose", "--include-partial-messages"] + (
                ["--input-format", "stream-json"] if blocks else [run.prompt])
            return Command(argv, stdin=blocks, events=True)
        # Every unattended run streams (stream-json), so Flow knows what it does as it happens; for log and result
        # runs Flow writes what `--output-format text` printed from the stream (text_output), as before.
        fmt = ["--output-format", "stream-json", "--verbose"]
        if run.mode == "result":
            start = ["--resume", run.resume, "--fork-session"] if run.resume and run.fork else \
                ["--resume", run.resume] if run.resume else ["--session-id", run.session]
            argv = [self.bin(), "-p"] + self.model_args(run) + start + run.extra + guard + fmt + [run.prompt]
            return Command(argv, stdout_result=True, watch="text")
        start = ["--resume", run.resume] if run.resume else ["--session-id", run.session]
        argv = [self.bin(), "-p"] + self.model_args(run) + browser + start + run.extra + guard + fmt + [run.prompt]
        return Command(argv, events=run.mode == "live", watch=None if run.mode == "live" else "text")

    def session(self, text):
        m = re.search(r'"session_id":\s*"([^"]+)"', text or "")
        return m.group(1) if m else None


def toml_str(s):
    return json.dumps(str(s))


def toml_list(items):
    return "[%s]" % ", ".join(toml_str(i) for i in items)


def guard_roots(env):
    """The folders Flow's guard lets an agent write in (hooks/guard.py allowed_roots), from the run's environment."""
    roots = [env.get("FLOW_WORKTREE"), env.get("FLOW_TASK_DIR")] + (env.get("FLOW_LINKED_WORKTREES") or "").split(os.pathsep)
    return [r for r in roots if r]


def runs_as_root(platform=None, euid=None):
    """Whether Flow runs as root on Linux (a cloud server's default user). Never on a Mac."""
    platform = sys.platform if platform is None else platform
    if euid is None:
        euid = os.geteuid() if hasattr(os, "geteuid") else -1
    return platform.startswith("linux") and euid == 0


def root_env(platform=None, euid=None):
    """What every agent Flow starts needs in its environment when Flow runs as root on Linux: Claude Code refuses
    --dangerously-skip-permissions as root unless IS_SANDBOX is "1" (exactly; "true" does not count). Codex and
    Gemini have no such check and ignore it. Nothing otherwise. bin/flow adds it to its own environment at start, so
    every child (interactive sessions, background stages, chat turns, unattended skills, lib/*.py's runs) has it."""
    return {"IS_SANDBOX": "1"} if runs_as_root(platform, euid) else {}


def git_common_dir(cwd):
    """The repository's own .git folder: a worktree's commits are written there, outside the worktree."""
    try:
        r = subprocess.run(["git", "-C", str(cwd), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                           capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


CODEX_REFUSAL = "flagged for possible cybersecurity risk"


def codex_user_defaults():
    """The top-level `model` and `model_reasoning_effort` of the person's Codex config.toml ($CODEX_HOME, else
    ~/.codex), read without a TOML parser: the lines before its first [table] of the form key = "value"."""
    path = os.path.join(os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex"), "config.toml")
    out = {}
    try:
        with open(path) as f:
            for line in f:
                if line.lstrip().startswith("["):
                    break
                m = re.match(r'^\s*(model|model_reasoning_effort)\s*=\s*"([^"\\]*)"\s*(#.*)?$', line)
                if m:
                    out[m.group(1)] = m.group(2)
    except OSError:
        pass
    return out


class Codex(Runner):
    """OpenAI's Codex CLI (`codex exec`): names its own sessions (`codex exec resume <id>`), streams JSONL with
    --json, and runs in its own sandbox: it writes only in the run's folder and the ones Flow's guard allows. Flow's
    guard hook does not run inside it, so the command checks (no pushing, no posting, no sign-ins) are not enforced:
    that is the gap `guard` marks."""
    name, title, env, binary = "codex", "Codex", "FLOW_CODEX_BIN", "codex"
    caps = frozenset({"resume", "fork", "stream", "sandbox", "browser", "images", "web", "read_only"})
    efforts = ["low", "medium", "high", "xhigh"]
    # Codex has no moving names: a model left out is its own recommended one, which moves with Codex. These are what
    # `codex debug models` offered when this was written, for a Codex too old to be asked.
    fallback_models = [model_entry(m) for m in ("gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna")]

    def ask_models(self, timeout):
        """Codex's catalog (`codex debug models`, refreshed for the signed-in account): each model's slug and name,
        in Codex's own order; the ones it hides are kept as hidden (a retiring model, with the one Codex says
        replaces it: `upgrade`)."""
        r = subprocess.run([self.bin(), "debug", "models"], capture_output=True, text=True, timeout=timeout,
                           stdin=subprocess.DEVNULL)
        catalog = json.loads(r.stdout) if r.returncode == 0 else None
        listed = catalog.get("models") if isinstance(catalog, dict) else None
        if not isinstance(listed, list):
            return None
        listed = [m for m in listed if isinstance(m, dict) and isinstance(m.get("slug"), str)]
        listed.sort(key=lambda m: m.get("priority") if isinstance(m.get("priority"), (int, float)) else 1e9)
        return [model_entry(m["slug"], name=m.get("display_name"), hidden=m.get("visibility") != "list",
                            next=(m.get("upgrade") or {}).get("model") if isinstance(m.get("upgrade"), dict) else None)
                for m in listed] or None

    def probe_command(self, model):
        return Command([self.bin(), "exec", "--json", "-m", model, "-s", "read-only", "--skip-git-repo-check", "-"],
                       stdin="Reply with the word ok.")

    def model_args(self, run):
        model, effort = run.model, run.effort
        if run.untrusted:
            # The person's config.toml is left out (untrusted_args), so its model and effort come along as flags.
            own = codex_user_defaults()
            model, effort = model or own.get("model"), effort or own.get("model_reasoning_effort")
        return (["-m", model] if model else []) + \
            (["-c", 'model_reasoning_effort="%s"' % effort] if effort else [])

    def untrusted_args(self, run):
        """For a run in someone else's code (a PR under review): Codex loads a repository's .codex/config.toml (MCP
        servers it starts outside its sandbox, hooks, sandbox settings) when the person trusted the repository, and a
        review worktree counts as the repository its main checkout is. A -c override cannot untrust it; leaving out
        the person's config.toml, where that trust is kept, does. Sign-in still comes from CODEX_HOME."""
        return ["--ignore-user-config"] if run.untrusted else []

    def mcp_args(self, run):
        out = []
        for name, server in sorted(run.mcp.items()):
            out += ["-c", "mcp_servers.%s.command=%s" % (name, toml_str(server.get("command", "")))]
            out += ["-c", "mcp_servers.%s.args=%s" % (name, toml_list(server.get("args") or []))]
            if server.get("disabled_tools"):
                # The server's tools Claude goes without (its --disallowedTools): Codex's own per-server list.
                out += ["-c", "mcp_servers.%s.disabled_tools=%s" % (name, toml_list(server["disabled_tools"]))]
        return out

    def command(self, run):
        top = ["--search"] if run.web else []
        if run.mode == "result" and not run.resume and not run.session and not run.mcp and not run.images:
            # A review: exactly as Flow always ran Codex, its final message saved with -o.
            argv = [self.bin()] + top + ["exec"] + self.model_args(run) + [
                "-C", str(run.cwd), "-s", "read-only" if run.read_only else "workspace-write", "--ignore-rules"] + \
                self.untrusted_args(run) + ["-o", str(run.out_file), "-"]
            return Command(argv, stdin=run.prompt, watch="stderr")
        sandbox = "read-only" if run.read_only else "workspace-write"
        conf = ["-c", 'sandbox_mode="%s"' % sandbox]
        if not run.read_only:
            roots = [w for w in run.writable if w and str(w) != str(run.cwd)]
            if roots:
                conf += ["-c", "sandbox_workspace_write.writable_roots=%s" % toml_list(roots)]
            if run.network:
                conf += ["-c", "sandbox_workspace_write.network_access=true"]
        images = sum((["-i", str(p)] for p in run.images), [])
        out = ["-o", str(run.out_file)] if run.mode == "result" and run.out_file else []
        if run.resume:
            verb = ["exec", "fork" if run.fork else "resume"]
            argv = [self.bin()] + top + verb + ["--json"] + self.model_args(run) + conf + self.mcp_args(run) + \
                ["--ignore-rules"] + self.untrusted_args(run) + images + out + [run.resume, "-"]
        else:
            argv = [self.bin()] + top + ["exec", "--json"] + self.model_args(run) + ["-C", str(run.cwd)] + conf + \
                self.mcp_args(run) + ["--ignore-rules"] + self.untrusted_args(run) + images + out + ["-"]
        return Command(argv, stdin=run.prompt, events=run.mode in ("live", "turn"),
                       watch="events" if run.mode in ("log", "result") else None)

    def events(self, line, state):
        try:
            ev = json.loads(line)
        except ValueError:
            return [{"type": "flow_output", "text": line.rstrip("\n")}] if line.strip() else []
        if not isinstance(ev, dict):
            return []
        kind, item = ev.get("type"), ev.get("item") if isinstance(ev.get("item"), dict) else {}
        state.setdefault("start", time.time())
        if kind == "thread.started":
            state["session"] = ev.get("thread_id")
            return [{"type": "system", "subtype": "init", "session_id": ev.get("thread_id"),
                     "model": state.get("model") or "codex"}]
        if kind in ("item.started", "item.completed"):
            return self.item(kind, item, state)
        if kind == "turn.completed":
            return [{"type": "result", "subtype": "success", "session_id": state.get("session"),
                     "result": state.get("last", ""), "duration_ms": int((time.time() - state["start"]) * 1000)}]
        if kind in ("turn.failed", "error"):
            err = ev.get("error") if isinstance(ev.get("error"), dict) else {}
            message = err.get("message") or ev.get("message") or "Codex stopped"
            state["failed"] = message
            return [{"type": "result", "subtype": "error", "is_error": True, "session_id": state.get("session"),
                     "result": message, "duration_ms": int((time.time() - state["start"]) * 1000)}]
        return []

    def item(self, kind, item, state):
        t, iid = item.get("type"), str(item.get("id") or "")
        say = lambda blocks: [{"type": "assistant", "message": {"role": "assistant", "content": blocks}}]  # noqa: E731
        result = lambda content, err=False: [{"type": "user", "message": {"role": "user", "content": [  # noqa: E731
            {"type": "tool_result", "tool_use_id": iid, "content": content, "is_error": bool(err)}]}}]
        if t == "agent_message" and kind == "item.completed":
            state["last"] = item.get("text") or ""
            return say([{"type": "text", "text": item.get("text") or ""}])
        if t == "reasoning" and kind == "item.completed":
            return say([{"type": "thinking", "thinking": item.get("text") or ""}])
        if t == "command_execution":
            if kind == "item.started":
                return say([{"type": "tool_use", "id": iid, "name": "Bash", "input": {"command": item.get("command")}}])
            code = item.get("exit_code")
            return result(item.get("aggregated_output") or "", code not in (0, None))
        if t == "file_change" and kind == "item.completed":
            changes = item.get("changes") or []
            out = []
            for i, c in enumerate(changes):
                cid = "%s-%d" % (iid, i)
                out += say([{"type": "tool_use", "id": cid, "name": "Write" if c.get("kind") == "add" else "Edit",
                             "input": {"file_path": c.get("path")}}])
                out += [{"type": "user", "message": {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": cid, "content": c.get("kind") or "update"}]}}]
            return out
        if t == "mcp_tool_call":
            if kind == "item.started":
                return say([{"type": "tool_use", "id": iid, "name": "mcp__%s__%s" % (item.get("server"), item.get("tool")),
                             "input": item.get("arguments") if isinstance(item.get("arguments"), dict) else {}}])
            err = item.get("error")
            return result(json.dumps(item.get("result")) if item.get("result") is not None else (err or {}).get(
                "message", "") if isinstance(err, dict) else str(err or ""), bool(err))
        if t == "web_search" and kind == "item.completed":
            return say([{"type": "tool_use", "id": iid, "name": "WebSearch", "input": {"query": item.get("query")}}]) + \
                result("")
        if t == "error":
            return [{"type": "flow_output", "text": item.get("message") or ""}]
        return []

    def session(self, text):
        m = re.search(r'"type":\s*"thread\.started"[^\n]*?"thread_id":\s*"([^"]+)"', text or "")
        return m.group(1) if m else None

    def refused(self, text):
        return CODEX_REFUSAL in (text or "")


GEMINI_TOOLS = {"run_shell_command": "Bash", "read_file": "Read", "read_many_files": "Read", "write_file": "Write",
                "replace": "Edit", "glob": "Glob", "search_file_content": "Grep", "list_directory": "LS",
                "web_fetch": "WebFetch", "google_web_search": "WebSearch"}
GEMINI_REFUSALS = (re.compile(r"(?:blocked|stopped)[^\n]{0,40}\bSAFETY\b"), re.compile(r"finishReason\W+SAFETY"),
                   re.compile(r"Response was blocked"))


class Gemini(Runner):
    """Google's Gemini CLI (`gemini`, headless when given -p): --output-format stream-json, --resume <session id>
    from its init event, --approval-mode yolo for unattended work (default: read-only, since a headless run leaves
    out every tool that would ask). Flow gives it MCP servers through a system settings file
    (GEMINI_CLI_SYSTEM_SETTINGS_PATH) and images as @path references. It has no sandbox Flow can bound to the
    change's folders without a container, and no hook for Flow's guard: `guard` and `sandbox` are both missing.
    It has no effort setting and cannot fork a session (a fork continues the session itself)."""
    name, title, env, binary = "gemini", "Gemini CLI", "FLOW_GEMINI_BIN", "gemini"
    caps = frozenset({"resume", "stream", "browser", "images", "web", "read_only"})
    efforts = []
    # Gemini CLI has no way to list its models; these are its documented moving names (`-m`: auto, pro, flash,
    # flash-lite).
    fallback_models = [model_entry(m, moving=True) for m in ("auto", "pro", "flash", "flash-lite")]

    def probe_command(self, model):
        return Command([self.bin(), "--output-format", "stream-json", "--approval-mode", "default", "-m", model,
                        "-p", "Reply with the word ok."], stdin="")

    def command(self, run):
        prompt = run.prompt + "".join("\n@%s" % p for p in run.images)
        argv = [self.bin(), "--output-format", "stream-json",
                "--approval-mode", "default" if run.read_only else "yolo"]
        argv += ["-m", run.model] if run.model else []
        dirs = [w for w in run.writable if w and str(w) != str(run.cwd)]
        argv += ["--include-directories", ",".join(str(d) for d in dirs)] if dirs and not run.read_only else []
        argv += ["--resume", run.resume] if run.resume else []
        env = {}
        if run.mcp and run.scratch:
            path = os.path.join(str(run.scratch), "gemini-settings.json")
            # A server's `disabled_tools` (the tools Claude goes without) is Gemini's own `excludeTools`.
            servers = {name: dict({k: v for k, v in server.items() if k != "disabled_tools"},
                                  **({"excludeTools": list(server["disabled_tools"])} if server.get("disabled_tools")
                                     else {}))
                       for name, server in run.mcp.items()}
            with open(path, "w") as f:
                json.dump({"mcpServers": servers}, f, indent=2)
            env["GEMINI_CLI_SYSTEM_SETTINGS_PATH"] = path
        argv += ["-p", "Follow the instructions above."]
        if run.mode == "result":
            # Gemini has no flag that saves the final message: Flow's capture keeps it from the stream.
            argv = [sys.executable, os.path.abspath(__file__), "capture", self.name, str(run.out_file), "--"] + argv
        return Command(argv, stdin=prompt, env=env, events=run.mode in ("live", "turn"),
                       watch="events" if run.mode in ("log", "result") else None)

    def events(self, line, state):
        try:
            ev = json.loads(line)
        except ValueError:
            return [{"type": "flow_output", "text": line.rstrip("\n")}] if line.strip() else []
        if not isinstance(ev, dict):
            return []
        kind = ev.get("type")
        state.setdefault("start", time.time())
        out = []

        def flush():
            text = state.pop("text", "")
            if text.strip():
                state["last"] = text
                out.append({"type": "assistant", "message": {"role": "assistant", "content": [
                    {"type": "text", "text": text}]}})

        if kind == "init":
            state["session"] = ev.get("session_id")
            return [{"type": "system", "subtype": "init", "session_id": ev.get("session_id"),
                     "model": ev.get("model") or "gemini"}]
        if kind == "message" and ev.get("role") == "assistant":
            state["text"] = state.get("text", "") + (ev.get("content") or "") if ev.get("delta") else \
                (ev.get("content") or "")
            return []
        if kind == "tool_use":
            flush()
            name = ev.get("tool_name") or "tool"
            params = ev.get("parameters") if isinstance(ev.get("parameters"), dict) else {}
            shown = dict(params)
            if "absolute_path" in params or "path" in params:
                shown.setdefault("file_path", params.get("absolute_path") or params.get("file_path") or params.get("path"))
            out.append({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "tool_use", "id": ev.get("tool_id") or name, "name": GEMINI_TOOLS.get(name, name), "input": shown}]}})
            return out
        if kind == "tool_result":
            flush()
            err = ev.get("error")
            return out + [{"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": ev.get("tool_id"), "is_error": ev.get("status") != "success",
                 "content": ev.get("output") or ((err or {}).get("message") if isinstance(err, dict) else err) or ""}]}}]
        if kind == "result":
            flush()
            stats = ev.get("stats") if isinstance(ev.get("stats"), dict) else {}
            ok = ev.get("status") == "success"
            err = ev.get("error") if isinstance(ev.get("error"), dict) else {}
            return out + [{"type": "result", "subtype": "success" if ok else "error", "is_error": not ok,
                           "session_id": state.get("session"),
                           "result": state.get("last", "") if ok else err.get("message") or "Gemini stopped",
                           "duration_ms": stats.get("duration_ms") or int((time.time() - state["start"]) * 1000)}]
        if kind == "error":
            return [{"type": "flow_output", "text": ev.get("message") or ""}]
        return []

    def session(self, text):
        m = re.search(r'"type":\s*"init"[^\n]*?"session_id":\s*"([^"]+)"', text or "")
        return m.group(1) if m else None

    def refused(self, text):
        return any(p.search(text or "") for p in GEMINI_REFUSALS)


RUNNERS = {r.name: r for r in (Claude(), Codex(), Gemini())}


def runner(name):
    return RUNNERS[name]


def final_text(name, lines):
    """A run's final message from its event lines (for a tool without a flag that saves it)."""
    r, state, last = runner(name), {}, ""
    for line in lines:
        for ev in r.events(line, state):
            if ev.get("type") == "assistant":
                text = "".join(c.get("text", "") for c in ev["message"]["content"] if c.get("type") == "text")
                last = text or last
    return state.get("last") or last


class TextOutput:
    """What `claude -p --output-format text` prints, rebuilt from the same run's `--output-format stream-json` lines:
    a line that is not an event as it is, and each `result` event's `result` with a newline (an error's too: a
    refused sign-in or a usage limit is its result). A result without one (a startup failure, whose words are on
    stderr) prints nothing. line() returns (what text mode prints for this line, the event or None)."""

    def __init__(self):
        self.printed = []

    def line(self, raw):
        try:
            ev = json.loads(raw)
        except ValueError:
            ev = None
        if not isinstance(ev, dict) or not isinstance(ev.get("type"), str):
            # Not an event (every stream-json line has its type): words the tool printed, as text mode had them.
            ev = None
            text = raw if raw.endswith("\n") or not raw else raw + "\n"
            self.printed.append(text)
            return text, None
        if ev.get("type") == "result" and isinstance(ev.get("result"), str) and ev["result"]:
            text = ev["result"] + "\n"
            self.printed.append(text)
            return text, ev
        return "", ev

    def text(self):
        return "".join(self.printed)


def capture(name, out_file, argv):
    """Runs a tool, passing what it prints on, and saves its final message to out_file (exit code is the tool's).
    Flow's Stop reaches the tool: this process hands SIGINT and SIGTERM on."""
    import signal
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, universal_newlines=True)
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda s, f: proc.send_signal(s))
    lines = []
    for line in iter(proc.stdout.readline, ""):
        lines.append(line)
        sys.stdout.write(line)
        sys.stdout.flush()
    code = proc.wait()
    text = final_text(name, lines)
    if text:
        with open(out_file, "w") as f:
            f.write(text if text.endswith("\n") else text + "\n")
    return code


# ------------------------------------------------------------------------------------------------ the Models page

def recommended(rid, usable, build_runner=None, review_runner=None):
    """What "Use recommended" fills in for a role from the tools that are set up and signed in here: {runner, model,
    effort}, or None when there is none (for the Second look: none but Code review's)."""
    r = role(rid)
    tools = [t for t in PRIMARY_ORDER if t in usable]
    want = r["recommend"]
    if want.get("tool") == "other":
        tools = [t for t in tools if t != review_runner]
    if not tools:
        return None
    name = reviewer_tool(tools, build_runner or tools[0]) if want.get("tool") == "second" else tools[0]
    pick = want.get(name) or {}
    return {"runner": name, "model": pick.get("model"), "effort": pick.get("effort")}


def warnings(rid, name):
    """Plain lines on what this tool cannot do for this role's steps."""
    r, tool = role(rid), runner(name)
    out = []
    for cap in r.get("needs") or []:
        if not tool.can(cap):
            out.append("%s can't %s yet; those steps run on Claude." % (tool.title, CAP_WORDS.get(cap, cap)))
    if not tool.can("guard") and rid not in ("code_review", "second_look", "plan_review"):
        out.append("Flow's command checks (no pushing, no posting, no sign-ins) apply only to Claude Code; %s"
                   % ("its sandbox keeps its edits inside the change's folders." if tool.can("sandbox")
                      else "it runs without a sandbox on this machine."))
    return out


def view(settings, tools_status):
    """The Models page: every role with what it is set to and what it resolves to (the Second look's `effective` is
    None where it can't run), the tools on this machine, and the tools the person uses. `tools_status`: {name:
    {installed, signed_in}}, the one source of what is set up here (lib/flowops.py agent_tool_status)."""
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}
    here = [t for t in TOOLS if (tools_status.get(t) or {}).get("installed")]
    usable = [t for t in here if (tools_status.get(t) or {}).get("signed_in")]
    rows = []
    build, review = resolve(settings, "implement", here=here), resolve(settings, "review-", here=here)
    for r in ROLES:
        label = r["stages"][0] if r["stages"] else "chat"
        eff = resolve(settings, label, here=here)
        rows.append(dict({
            "id": r["id"], "label": r["label"], "hint": r["hint"], "tip": r["tip"],
            "set": spec_of(agents.get(r["id"])),
            "effective": {"runner": eff.runner, "model": eff["model"], "effort": eff["effort"], "source": eff["source"]}
            if eff else None,
            "recommended": recommended(r["id"], usable, build.runner, review.runner),
            "warnings": {t: warnings(r["id"], t) for t in TOOLS},
        }, **({"second": True} if r.get("second") else {})))
    return {"roles": rows, "tools": [dict(runner(t).describe(), **(tools_status.get(t) or {})) for t in TOOLS],
            "used": used_tools(settings, here), "used_set": isinstance(settings.get("agent_tools"), list),
            "stages": agents.get("stages") or {}}


def apply_patch(agents, patch):
    """`agents` with a patch from the Models page: {role: {runner, model, effort} | null}; null clears a role."""
    out = dict(agents or {})
    for rid, value in (patch or {}).items():
        if rid not in ROLE_IDS:
            raise ValueError("no role %r" % rid)
        if value is None:
            out.pop(rid, None)
            continue
        spec = spec_of(value)
        if not spec:
            raise ValueError("%s needs a runner: one of %s" % (rid, ", ".join(TOOLS)))
        tool = runner(spec["runner"])
        if spec["effort"] and spec["effort"] not in tool.efforts:
            raise ValueError("%s takes no effort %r" % (tool.title, spec["effort"]))
        out[rid] = {k: v for k, v in spec.items() if v}
    return out


if __name__ == "__main__":
    if len(sys.argv) > 4 and sys.argv[1] == "capture" and sys.argv[4] == "--":
        sys.exit(capture(sys.argv[2], sys.argv[3], sys.argv[5:]))
    sys.exit("usage: flowrunners.py capture <runner> <out file> -- <argv>")
