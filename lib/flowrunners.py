"""Which AI tool runs each of Flow's steps, and how Flow runs it (design.md section 33).

Groups and steps. Which model a step needs follows from the kind of work it is, and there are three (ROLES):

- "Does the work" (`default`): plans, builds, fixes, tests and chats. The best builder the person has.
- "Checks the work" (`code_review`): reviews the plan, the code and what Flow writes up. A strong model that isn't
  the one doing the work, so it catches what the first one missed.
- "Small jobs" (`writeups`): write-ups, summaries, wording. A light model: they run often, and what matters in them is
  checked by the second group.

A person picks a tool and a model per group, and an effort, and may set a single step on its own, in machine.json's
"agents":

    "agents": {"default": {"runner": "claude", "model": "opus", "effort": "high"},
               "code_review": {"effort": "high"},
               "writeups": {"runner": "claude", "model": "sonnet"},
               "plan_review": {"runner": "claude", "model": "fable", "effort": "high"},
               "second_look": {"runner": "off"},
               "stages": {"review-writing": {"runner": "claude"}}}

ROLES below is the one table: the engine resolves every step's label through it and the app's Models section shows its
rows (`flow models --json`), so renaming or moving a step is one edit here. "stages" maps a label prefix to a runner
for power users and wins over everything. The groups keep the ids their settings had when each was a role of its own,
so a machine set up before has its choices where it left them.

The tools. "agent_tools" names the tools a person uses (["claude", "codex"]); left out, they are the tools set up on
this machine (`set_up_here`): installed, never asked whether they are signed in. A sign-in is a state that comes and
goes, asked of the tool with a subprocess; a lapsed one must not quietly move work to another tool or drop the second
look: the step runs on its tool and fails on the sign-in, and the sign-in-again path (lib/flowsignin.py, the app's
SignInAgain) asks. Nothing installed: Claude Code, Flow's primary tool, whose first run then says it isn't installed.

What runs a step, one rule (resolve): what the step is set to, else what its group is set to, else Flow's pick. A
choice reaches its own group and nothing else, whatever it is: the work on the strongest model leaves the small jobs on
a light one. What was chosen is what runs: a choice with no model is the tool's own default. Flow's picks:

- The work: the primary tool, on its own default model. Testing runs at medium effort at most: it mostly drives the
  browser and records what it sees.
- Checks: a tool set up here other than the one that builds (Codex, else Antigravity, else Gemini CLI, else Claude
  Code), else that same tool. On Claude, the model `claude_models` in the settings names for the step (the plan review's
  is Fable), else the work's own when the work is on that tool.
- Small jobs: the tool the work is on, on the model `claude_models` names for the step (Sonnet).
- The second look ("Bugs, second look", and a lane of one's own set to run there, `second`): another model than the
  one that checks. Another tool set up here (Claude Code, Codex, Antigravity, Gemini CLI), since one provider's models
  share their blind spots; with one tool, another of its models (`second_models`: a tool without any has none to offer). Set to
  what already checks, it isn't another look, so Flow's pick runs; "off", or nothing else to run it: resolve says None,
  and the review skips that lane, saying why.

The effort is a choice of its own, by the same rule (effort_for): what the step is set to, else what its group is set
to, else Flow's for the step (`claude_models`; Codex's `codex_effort`, and `codex_fix_effort` for a review of fixes),
else the tool's own. So a setting may name only an effort ({"effort": "high"}): it never changes which model runs, and a
step moved to another model keeps its group's effort. One the tool doesn't take counts as not set. Testing runs at
medium at the most unless it is set on its own. `codex_model` and `gemini_model` fill in a model left out on those tools.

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
  "user"|"result", ...}); `state` is a dict the adapter keeps across one run's lines. A tool that says when it
  summarises a long session by itself is reported as Claude Code reports it, and the chat then says so (design.md
  section 45, "The tool summarises"): {"type": "system", "subtype": "status", "status": "compacting"} when it starts,
  {"type": "system", "subtype": "status", "status": None, "compact_result": "success"|"failed"} when it ends, and
  {"type": "system", "subtype": "compact_boundary"} once the earlier messages were replaced. Flow never summarises a
  session itself and has no token limit for any tool: each continues its own session on every message.
- session(text) -> its own id for the session a run started, from what it printed (None when it has none)
- refused(text) -> whether the tool's provider refused the content (another tool may take it)
- signin patterns live in lib/flowsignin.py AUTH_FAILURES under the same name

tests/runners_test.py holds the contract every adapter must pass (RunnerContract), with a skeleton for the next one.
"""
import contextlib
import glob
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

import flowsignin
from flowsignin import GEMINI_ALONE

TOOLS = ("claude", "codex", "antigravity", "gemini")

# The groups, each followed by its steps, in the order the Models section shows them. `stages`: the label prefixes a step
# covers (the longest prefix across every step wins, so "plan-review" is Plan review though "plan" is Planning and
# building); a label none covers is the work's. `pick`: the label whose model stands for a group's own row. `effort`:
# the most a step runs at unless its own effort is set. `needs`: capabilities its steps may need. `second`: the second
# look, which runs on another model than its group's, and can be off.
ROLES = [
    {"id": "default", "label": "Does the work", "hint": "Plans, builds, fixes, tests, and chats with you.",
     "stages": [], "pick": "chat"},
    {"id": "build", "group": "default", "label": "Planning and building",
     "hint": "Plans with you, writes the code, fixes what reviews find.",
     "stages": ["plan", "implement", "autofix", "finish"], "needs": ["terminal", "browser"]},
    {"id": "testing", "group": "default", "label": "Testing",
     "hint": "Runs your app and checks each behavior.",
     "stages": ["test", "before-", "replay-setup"], "effort": "medium", "needs": ["terminal", "browser"]},
    {"id": "chat", "group": "default", "label": "Chats", "hint": "Chats, Ask and Change.",
     "stages": ["chat", "main-chat", "discuss", "thread"]},
    {"id": "setup", "group": "default", "label": "Setup and repairs",
     "hint": "Gets your app running, sets up blocked tests, Fix it with Flow.",
     "stages": ["stack-init", "repair", "thread-step-"]},
    {"id": "code_review", "label": "Checks the work", "hint": "Reviews the plan, the code, and what Flow writes up.",
     "stages": [], "pick": "review-"},
    {"id": "plan_review", "group": "code_review", "label": "Plan review", "hint": "Checks each plan before anything is built.",
     "stages": ["plan-review"]},
    {"id": "review_lanes", "group": "code_review", "label": "Code review",
     "hint": "Every review lane, and whether what they find is real.",
     "stages": ["gate", "review-", "confirm-findings", "merge-check", "followup-check", "triage-brief"]},
    {"id": "walkthrough_check", "group": "code_review", "label": "Write-up check",
     "hint": "Checks the walkthrough against the code.", "stages": ["doc-check"]},
    {"id": "second_look", "group": "code_review", "label": "Second look at bugs",
     "hint": "One more look, by another model than the one that checks.",
     "stages": ["review-bugs-codex"], "second": True},
    {"id": "writeups", "label": "Small jobs", "hint": "Write-ups, summaries and wording.", "stages": [], "pick": "doc-"},
    {"id": "walkthrough", "group": "writeups", "label": "Walkthrough", "hint": "Explains the change, for you to read.",
     "stages": ["doc-", "followup-"]},
    {"id": "drafts", "group": "writeups", "label": "Comment drafts", "hint": "Review comments, for you to edit and post.",
     "stages": ["comment-"]},
    {"id": "small_checks", "group": "writeups", "label": "Wording and small checks",
     "hint": "Pull request text, previews, captions, and the like.",
     "stages": ["check-decision", "glance-pr", "writing-"]},
]
ROLE_IDS = [r["id"] for r in ROLES]
# The order a tool is preferred in as the primary one (and as the second look), and as the reviewer of what another
# tool built.
PRIMARY_ORDER = ["claude", "codex", "antigravity", "gemini"]
SECOND_ORDER = ["codex", "antigravity", "gemini", "claude"]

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


def group_of(rid):
    """The group a step is in; a group is its own."""
    return role(rid).get("group") or rid


def runs_on(settings, r, here):
    """What a row of ROLES runs on (resolve): a step by its first label, a group by the label that stands for it, apart
    from what its steps are set to on their own."""
    if r["stages"]:
        return resolve(settings, r["stages"][0], here=here)
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}
    steps = {x["id"] for x in ROLES if x.get("group") == r["id"]}
    return resolve(dict(settings, agents={k: v for k, v in agents.items() if k not in steps and k != "stages"}), r["pick"], here=here)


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
    labels = [label for r in ROLES for label in r["stages"][:1]] + list(agents.get("stages") or {})
    runs = {c.runner for c in (resolve(settings, label, here=here) for label in labels) if c}
    return [t for t in TOOLS if t in runs]


def roles_by_tool(settings, here=None):
    """{tool: [ids]}: the groups and steps each tool the person uses runs once it is set up, by the rule above (resolve,
    as the Models section's view). Setup says each tool's part from it (doctor's agents.chosen `roles`,
    app/src/shared/models.ts toolPart), so its words follow the person's settings and never assume a mix of tools they
    didn't choose."""
    tools = used_tools(settings, here)
    out = {t: [] for t in tools}
    for r in ROLES:
        run = runs_on(settings, r, tools)
        if run and run.runner in out:
            out[run.runner].append(r["id"])
    return out


def reviewer_tool(tools, built_on):
    """The tool that reviews what `built_on` built: another of `tools` when there is one (Codex, else Antigravity,
    else Gemini CLI, else Claude Code), else that one."""
    return next((t for t in SECOND_ORDER if t in tools and t != built_on),
                built_on if built_on in tools else primary_tool(tools))


def spec_of(value):
    """The tool and model a role is set to, as {runner, model, effort}, or None when it names none Flow knows."""
    if not isinstance(value, dict) or value.get("runner") not in TOOLS:
        return None
    return {"runner": value["runner"], "model": value.get("model") or None, "effort": value.get("effort") or None}


def setting_of(value):
    """A role's whole setting as {runner, model, effort}: a tool and model, an effort, or both (`runner` None where only
    an effort is set); None when it is unset."""
    if spec_of(value):
        return spec_of(value)
    if isinstance(value, dict) and value.get("effort") and not value.get("runner"):
        return {"runner": None, "model": None, "effort": value["effort"]}
    return None


def effort_for(settings, rid, tool, flows=None):
    """The effort a step runs at on `tool` (the rule in the module docstring): its own, else its group's, else `flows`,
    Flow's for the step (None: the tool's own); the last two at the step's most (ROLES `effort`)."""
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}

    def said(x):
        effort = (setting_of(agents.get(x)) or {}).get("effort")
        return effort if effort in runner(tool).efforts else None

    if rid != group_of(rid) and said(rid):
        return said(rid)
    effort, most = said(group_of(rid)) or flows, role(rid).get("effort")
    return lower(effort, most, tool) if most else effort


def longest(mapping, label):
    name = (label or "").split("@", 1)[0]
    if not isinstance(mapping, dict):
        return None
    key = name if name in mapping else max((k for k in mapping if name.startswith(k)), key=len, default=None)
    return mapping.get(key) if key is not None else None


def second_off(agents):
    """Whether the person turned the second look off."""
    value = agents.get("second_look")
    return isinstance(value, dict) and value.get("runner") == "off"


class Choice(dict):
    """Which tool runs a step, with what model and effort, and why (`source`: stage, role: the step is set, group: its
    group is, flow: Flow's pick). `at`: the step or group whose setting decides the model, the one to change when its
    tool refuses it."""

    @property
    def runner(self):
        return self["runner"]


def work_on(agents, tools, tool):
    """What the work is set to (setting_of), for a check that runs on the same `tool`; None where it is on another."""
    work = setting_of(agents.get("default"))
    return work if work and (work["runner"] or primary_tool(tools)) == tool else None


def group_spec(agents, gid, tools):
    """(spec, source) for a group by the rule in the module docstring. Flow's pick names only the tool; `base` on it is
    the work's own spec, when the model may come from there (resolve)."""
    own = spec_of(agents.get(gid))
    if own:
        return own, "group"
    work = spec_of(agents.get("default"))
    if gid == "code_review":
        name = reviewer_tool(tools, (spec_of(agents.get("build")) or work or {"runner": primary_tool(tools)})["runner"])
        return dict(on(name), base=work_on(agents, tools, name)), "flow"
    return on(work["runner"] if work else primary_tool(tools)), "flow"


def on(tool, model=None):
    return {"runner": tool, "model": model, "effort": None}


def second_spec(agents, tools, here):
    """(spec, source) for the second look: another model than the one that checks the code, or None when it is off or
    there is none here."""
    if second_off(agents):
        return None
    own, checks = spec_of(agents.get("second_look")), spec_of(agents.get("review_lanes")) or group_spec(agents, "code_review", tools)[0]
    model = checks["model"] or (checks.get("base") or {}).get("model")
    usable = [t for t in PRIMARY_ORDER if t in tools and t in here]
    if own and own["runner"] in usable and (own["runner"] != checks["runner"] or own["model"] not in (None, model)):
        return own, "role"
    other = next((t for t in usable if t != checks["runner"]), None)
    if other:
        return dict(on(other), base=work_on(agents, tools, other)), "flow"
    if checks["runner"] not in usable:
        return None
    another = next((m for m in runner(checks["runner"]).second_models if m not in (model or "")), None)
    return (on(checks["runner"], another), "flow") if another else None


def lower(effort, most, tool):
    """`effort`, but `most` at the most; the tool's own is not known to be less, so it is `most` too."""
    efforts = runner(tool).efforts
    if most not in efforts:
        return effort
    return effort if effort in efforts and efforts.index(effort) < efforts.index(most) else most


def resolve(settings, label, second=False, fix_review=False, legacy_models=True, here=None):
    """The tool, model and effort for one step (the rule in the module docstring), or None for a step on the second
    look where it is off or no other model than the checker's is set up. `second`: the step runs on the second look
    though its label is Code review's (a lane of one's own set to run there; with the second look off, the checker runs
    it: only the extra look at bugs goes). `legacy_models`: whether `claude_models`
    applies to this step (the app's conversations never read it). `here`: the tools installed, when the caller already
    knows them."""
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}
    here = set_up_here() if here is None else here
    tools = used_tools(settings, here)
    rid = role_of(label)
    if second and not second_off(agents):
        rid = "second_look"
    stage, own = spec_of(longest(agents.get("stages"), label)), spec_of(agents.get(rid))
    if stage:
        picked = stage, "stage"
    elif rid == "second_look":
        picked = second_spec(agents, tools, here)
    elif own and rid != group_of(rid):
        picked = own, "role"
    else:
        picked = group_spec(agents, group_of(rid), tools)
    if picked is None:
        return None
    spec, source = picked
    model, base = spec["model"], spec.get("base") or {}
    at = {"stage": rid, "role": rid}.get(source, group_of(rid))
    # `flows`: Flow's effort for the step, where neither it nor its group is set to one.
    flows = None
    if spec["runner"] == "claude":
        pick = (longest(settings.get("claude_models") or {}, label) or {}) if legacy_models else {}
        flows = pick.get("effort") if pick else base.get("effort")
        if source == "flow":
            at = rid if model or pick.get("model") else "default" if base.get("model") else at
            model = model or pick.get("model") or base.get("model")
        elif source == "stage":
            model = model or pick.get("model")
    elif spec["runner"] == "codex":
        at = "default" if base.get("model") else at
        model = model or base.get("model") or settings.get("codex_model")
        flows = (fix_review and settings.get("codex_fix_effort")) or base.get("effort") or settings.get("codex_effort")
    elif spec["runner"] == "antigravity":
        at = "default" if base.get("model") else at
        model, flows = model or base.get("model"), base.get("effort")
    elif spec["runner"] == "gemini":
        at = "default" if base.get("model") else at
        model = model or base.get("model") or settings.get("gemini_model")
    effort = (spec["effort"] or flows) if source == "stage" else effort_for(settings, rid, spec["runner"], flows)
    return Choice(runner=spec["runner"], model=model or None, effort=effort or None, role=rid, source=source, at=at)


def fallback(settings, label, needs):
    """The tool a step runs on when the chosen one lacks what it needs: the primary tool if it can, else Claude."""
    tools = used_tools(settings)
    for name in [primary_tool(tools)] + [t for t in PRIMARY_ORDER if t in tools] + ["claude"]:
        if all(runner(name).can(n) for n in needs):
            legacy = longest(settings.get("claude_models") or {}, label) or {} if name == "claude" else {}
            return Choice(runner=name, model=legacy.get("model"), role=role_of(label), source="fallback", at=role_of(label),
                          effort=effort_for(settings, role_of(label), name, legacy.get("effort")))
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
    env: the run's environment, whose marks say what the guard would keep from it (card_rules): Codex, which has no guard
    hook, leaves that out of the folders in `writable`.
    guard: Claude's settings file with Flow's guard hook. scratch: a folder for files the adapter writes.
    allow: for a step that only reads someone else's code, the tools Claude may use, checked by Claude's permission
    rules (`--permission-mode dontAsk`) in place of skipping them; None skips them as before. add_dirs: folders
    besides cwd that Claude's read-only commands may look in. untrusted: cwd holds someone else's code, so the other
    tools load no configuration from it (Codex.untrusted_args, Antigravity.job, Gemini.job)."""

    def __init__(self, prompt, cwd, model=None, effort=None, mode="log", out_file=None, session=None, resume=None,
                 fork=False, read_only=False, web=False, mcp=None, chrome=False, images=(), writable=(), extra=(),
                 guard=None, scratch=None, network=True, legacy=None, allow=None, add_dirs=(), untrusted=False, env=None):
        self.prompt, self.cwd, self.model, self.effort, self.mode = prompt, cwd, model, effort, mode
        self.out_file, self.session, self.resume, self.fork = out_file, session, resume, fork
        self.read_only, self.web, self.mcp, self.chrome = read_only, web, mcp or {}, chrome
        self.images, self.writable, self.extra, self.guard = list(images), list(writable), list(extra), guard
        self.scratch, self.network = scratch, network
        self.allow, self.add_dirs, self.untrusted, self.env = allow, list(add_dirs), untrusted, env or {}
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
    # The moving names of models worth a second look at another's work, best first (second_spec).
    second_models = ()
    # Whether a step that only reads the change (a review) runs in the tool's read-only mode, not only on its instructions
    # (bin/flow start_agent).
    locks_reviews = False

    def bin(self):
        return os.environ.get(self.env, self.binary)

    def can(self, cap):
        return cap in self.caps

    def installed(self):
        return bool(shutil.which(self.bin()))

    def leaves_code(self, cwd):
        """Whether this tool can be held off the change's code while Flow works on it and left the rest (FLOW_CODE_HELD).
        One that can't only reads meanwhile (bin/flow run_turn)."""
        return False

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
    second_models = ("fable", "opus")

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


# What the `flow` commands an agent may run keep in a card's folder themselves (flow rec, flow http), which a tool that
# holds its commands to some paths holds them to as well.
KEPT_BY_COMMANDS = ("test-casts", "test-http", "before-http")


def card_rules(env):
    """What Flow's guard keeps from an agent (hooks/guard.py), for a tool that holds its own commands to some paths instead
    of asking it: {path: "read" | "write" | "deny"}, the more specific one counting. None when `env` names no card, or a
    session that sets up Flow's own folder, which writes there."""
    real = lambda k: os.path.realpath(env[k]) if env.get(k) else None  # noqa: E731
    card, cards, private = real("FLOW_TASK_DIR"), real("FLOW_CARDS_DIR"), real("FLOW_PRIVATE_DIR")
    trees = [os.path.realpath(r) for r in [env.get("FLOW_WORKTREE")]
             + (env.get("FLOW_LINKED_WORKTREES") or "").split(os.pathsep) if r]
    if not card or not os.path.isfile(os.path.join(card, "state.json")) \
            or private and any(os.path.commonpath([private, tree]) == private for tree in trees):
        return None
    rules = {p: "read" for p in (cards, private, card) if p}
    held = env.get("FLOW_CODE_HELD") == "1"
    rules.update((tree, "read" if held else "write") for tree in trees)
    if held:
        # What each worktree has staged and is on lives in the repository's .git, in a folder of its own.
        rules.update((d, "read") for d in map(git_own_dir, trees) if d)
    names = sorted(guard_list("CARD_OPEN")) + list(KEPT_BY_COMMANDS) + (["plan.md"] if env.get("FLOW_PLAN_TURN") == "1" else [])
    rules.update((os.path.join(card, n), "write") for n in names)
    rules[os.path.join(card, "given")] = "deny"
    return rules


def writable_for(env, platform=None):
    """The folders a tool with a sandbox of its own may write in on this run, where it takes only a list of them: the
    change's worktrees and, of its card's folder, what a step is told to write. The whole card's folder, records and
    all, only where a list can't do better: a planning turn, whose plan.md stands beside them, and an unattended step on
    Linux, whose sandbox takes no file that is not there yet."""
    rules, platform = card_rules(env), sys.platform if platform is None else platform
    chat = env.get("FLOW_CHAT") == "1"
    if rules is None or env.get("FLOW_PLAN_TURN") == "1" or not (chat or platform == "darwin"):
        return guard_roots(env)
    roots = [p for p, how in rules.items() if how == "write"]
    if platform == "darwin":
        return roots
    card = os.path.realpath(env["FLOW_TASK_DIR"])
    for name in (".pending",) + KEPT_BY_COMMANDS[:2]:
        with contextlib.suppress(OSError):
            os.makedirs(os.path.join(card, name), exist_ok=True)
    return [p for p in roots if os.path.isdir(p)]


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


def git_own_dir(cwd):
    """A worktree's own folder in the repository's .git (its index, its HEAD), or the .git of a plain checkout."""
    try:
        r = subprocess.run(["git", "-C", str(cwd), "rev-parse", "--absolute-git-dir"], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return os.path.realpath(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip() else None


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


# From this Codex on, a permission profile says for each path whether its commands may read or write it.
CODEX_PROFILES = (0, 138)


def codex_sets_sandbox(cwd):
    """Whether the person's Codex settings, or the repository's own, choose a sandbox mode: Codex then ignores a permission
    profile (https://learn.chatgpt.com/docs/permissions)."""
    for folder in (os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex"), os.path.join(str(cwd or "."), ".codex")):
        try:
            with open(os.path.join(folder, "config.toml")) as f:
                if re.search(r"(?m)^\s*(?:sandbox_mode\s*=|\[?sandbox_workspace_write\b)", f.read()):
                    return True
        except OSError:
            pass
    return False


class Codex(Runner):
    """OpenAI's Codex CLI (`codex exec`): names its own sessions (`codex exec resume <id>`), streams JSONL with
    --json, and runs in its own sandbox: it writes only in the run's folder and the ones Flow gives it, without Flow's own
    records (roots). Flow's guard hook does not run inside it, so the command checks (no pushing, no
    posting, no sign-ins, no switching the change's branch) are not enforced: that is the gap `guard` marks.

    A chat on the person's own change, and a planning turn, run under a permission profile instead where Codex has them
    (profile_args): the chat may write anywhere but Flow's records and the code Flow is working on."""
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
            # Flow's own servers: nobody is there to approve a call in `codex exec`, which then cancels it.
            out += ["-c", 'mcp_servers.%s.default_tools_approval_mode="approve"' % name]
            if server.get("disabled_tools"):
                # The server's tools Claude goes without (its --disallowedTools): Codex's own per-server list.
                out += ["-c", "mcp_servers.%s.disabled_tools=%s" % (name, toml_list(server["disabled_tools"]))]
        return out

    def version(self):
        """(major, minor), or (0, 0) when it doesn't say."""
        if not hasattr(self, "_version"):
            try:
                said = subprocess.run([self.bin(), "--version"], capture_output=True, text=True, timeout=10,
                                      stdin=subprocess.DEVNULL).stdout
            except (OSError, subprocess.SubprocessError):
                said = ""
            m = re.search(r"(\d+)\.(\d+)", said)
            self._version = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
        return self._version

    def leaves_code(self, cwd):
        # On a Mac only: how it holds these rules on Linux has not been tried.
        return sys.platform == "darwin" and self.version() >= CODEX_PROFILES and not codex_sets_sandbox(cwd)

    def roots(self, run):
        """The folders of `run.writable` as its sandbox gets them: what a step may write of the card's folder, never the
        whole of it (writable_for)."""
        if card_rules(run.env) is None:
            return list(run.writable)
        whole = {os.path.realpath(r) for r in guard_roots(run.env)}
        return writable_for(run.env) + [w for w in run.writable if w and os.path.realpath(str(w)) not in whole]

    def profile_args(self, run):
        """The permission profile of a turn the person is there for, or None where the sandbox's list of folders is used: a
        chat on their own change writes anywhere but what the guard keeps from it, a planning turn only where a step does,
        plan.md among it."""
        chat = run.env.get("FLOW_CHAT") == "1"
        if run.read_only or run.untrusted or not (chat or run.env.get("FLOW_PLAN_TURN") == "1"):
            return None
        rules = card_rules(run.env)
        if rules is None or not self.leaves_code(run.cwd):
            return None
        if chat:
            rules = dict(rules, **{":root": "write"})
        else:
            rules = dict({":root": "read", ":tmpdir": "write", ":slash_tmp": "write"}, **rules)
        rules.update((os.path.realpath(str(w)), "write") for w in run.writable if w and os.path.realpath(str(w)) not in rules
                     and not os.path.realpath(str(w)).startswith(os.path.realpath(run.env["FLOW_TASK_DIR"]) + os.sep))
        table = ", ".join("%s = %s" % (toml_str(p), toml_str(how)) for p, how in sorted(rules.items()))
        return ["-c", 'default_permissions="flow"', "-c", "permissions.flow.filesystem={%s}" % table,
                "-c", "permissions.flow.network.enabled=%s" % ("true" if run.network else "false")]

    def command(self, run):
        top = ["--search"] if run.web else []
        if run.mode == "result" and not run.resume and not run.session and not run.mcp and not run.images:
            # A review: exactly as Flow always ran Codex, its final message saved with -o.
            argv = [self.bin()] + top + ["exec"] + self.model_args(run) + [
                "-C", str(run.cwd), "-s", "read-only" if run.read_only else "workspace-write", "--ignore-rules"] + \
                self.untrusted_args(run) + ["-o", str(run.out_file), "-"]
            return Command(argv, stdin=run.prompt, watch="stderr")
        sandbox, profile = "read-only" if run.read_only else "workspace-write", self.profile_args(run)
        conf = profile or ["-c", 'sandbox_mode="%s"' % sandbox]
        if not run.read_only and not profile:
            roots = [w for w in self.roots(run) if w and str(w) != str(run.cwd)]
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


GUARD = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "hooks", "guard.py")
SKILLS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills")
# Antigravity's tools by the names Flow knows them by, older names too.
AGY_TOOLS = {"run_command": "Bash", "read_file": "Read", "view_file": "Read", "write_file": "Write", "write_to_file": "Write",
             "edit_file": "Edit", "replace_file_content": "Edit", "multi_replace_file_content": "Edit",
             "grep_search": "Grep", "find_by_name": "Glob", "list_dir": "LS", "search_web": "WebSearch",
             "read_url_content": "WebFetch", "update_steps": "TodoWrite", "invoke_subagent": "Agent",
             "manage_task": "BashOutput", "command_status": "BashOutput"}
AGY_EFFORT = re.compile(r"^(.+)-(none|low|medium|high|xhigh|max)$")
# Antigravity cuts a message at 192,000 bytes: a longer one goes in a file it reads.
AGY_MESSAGE_MAX = 180000


class Antigravity(Runner):
    """Google's Antigravity CLI (`agy -p`, here with its message on stdin as stream-json): it names its own conversations
    (--conversation <id>), takes a model and an effort, and runs Flow's guard as a hook of its own (hooks/guard.py
    --antigravity), on its helpers' calls too. It has no sandbox Flow relies on, and cannot fork a conversation (a fork
    continues it).

    A read-only run can change nothing, whatever the person's own settings allow: permission checks stay on, with a rule
    for each command that only reads and none for anything else, edits refused by name, and the guard reading every call
    besides (reading_rules, run_antigravity). Its "plan" mode is no such thing: it edits.

    What a run needs that has no flag (the guard, MCP servers, a long message, the final message in a file) goes in a
    folder of the run's own, which run_antigravity makes, adds and removes."""
    name, title, env, binary = "antigravity", "Antigravity", "FLOW_ANTIGRAVITY_BIN", "agy"
    caps = frozenset({"resume", "stream", "guard", "browser", "images", "web", "read_only"})
    efforts = ["low", "medium", "high", "xhigh", "max"]
    locks_reviews = True
    # What `agy models` offered when this was written; it has no moving names.
    fallback_models = [model_entry("gemini-4-neon", name="Gemini 4 Neon"), model_entry("gemini-4-carbon", name="Gemini 4 Carbon"),
                       model_entry("gemini-4-hydrogen", name="Gemini 4 Hydrogen")]

    def leaves_code(self, cwd):
        return True  # Flow's guard reads every call it makes (run_antigravity)

    def ask_models(self, timeout):
        """`agy models`: a line per model and effort, "gemini-4-neon-high<tab>Gemini 4 Neon (High)", each model once here
        since the effort is a choice of its own. Nothing when it isn't signed in."""
        settings, env = antigravity_sign_in_with()
        r = subprocess.run([self.bin()] + (["--settings", json.dumps(settings)] if settings else []) + ["models"],
                           capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL,
                           env=dict(os.environ, **env), cwd=tempfile.gettempdir())
        found = {}
        for line in r.stdout.splitlines():
            slug, tab, name = line.partition("\t")
            if r.returncode == 0 and tab and re.match(r"^[\w.-]+$", slug):
                m = AGY_EFFORT.match(slug)
                found.setdefault(m.group(1) if m else slug, re.sub(r"\s*\([^()]*\)$", "", name.strip()) if m else name.strip())
        return [model_entry(mid, name=name or None) for mid, name in found.items()] or None

    def probe_command(self, model):
        return self.start({"read_only": True, "apart": True}, self.model_args(model, None), "Reply with the word ok.")

    def model_args(self, model, effort):
        return (["--model", model] if model else []) + (["--effort", effort] if effort else [])

    def job(self, run):
        """What run_antigravity does for this run: `out`, the file its final message goes in; `servers`, its MCP servers;
        `read_only`, with the folders it `reads`; `no_web`; and `apart`, for someone else's code: Antigravity runs the
        hooks and MCP servers of every folder it works in, so it starts in the run's own folder and reads the code by
        its path."""
        job = {}
        if run.mode == "result":
            job["out"] = str(run.out_file)
        if run.mcp:
            job["servers"] = {name: dict({k: v for k, v in server.items() if k != "disabled_tools"},
                                         **({"disabledTools": list(server["disabled_tools"])}
                                            if server.get("disabled_tools") else {}))
                              for name, server in run.mcp.items()}
        if run.untrusted:
            job["apart"] = True
            if not run.web:
                job["no_web"] = True
        if run.read_only:
            job["read_only"] = True
            dirs = [run.cwd] + run.writable + run.add_dirs + [SKILLS] + [os.path.dirname(str(p)) for p in run.images]
            job["reads"] = list(dict.fromkeys(str(d) for d in dirs if d))
        return job

    def command(self, run):
        prompt, job = run.prompt, self.job(run)
        if job.get("read_only"):
            prompt = "This step only reads. Nothing can be changed, and these are the commands you have, one or several " \
                     "with | && or ;, with no redirects and no variables: %s, and git %s.\n\n%s" % (
                         ", ".join(guard_list("READ_COMMANDS")), ", ".join(guard_list("READ_GIT")), prompt)
        if job.get("apart"):
            prompt = "The code is in %s. You start in an empty folder: read it there by its full path, and use git -C with " \
                     "that path.\n\n%s" % (run.cwd, prompt)
            job["code"] = str(run.cwd)
        if run.images:
            prompt += "\n\nPictures that go with this message, to open with read_file first:\n%s" % \
                "\n".join("- %s" % p for p in run.images)
        args = self.model_args(run.model, run.effort) + (["--conversation", run.resume] if run.resume else [])
        return self.start(job, args, prompt, events=run.mode in ("live", "turn"),
                          watch="events" if run.mode in ("log", "result") else None)

    def start(self, job, args, prompt, **kw):
        argv = [self.bin(), "--no-server", "--input-format", "stream-json", "--output-format", "stream-json"] + args
        return Command([sys.executable, os.path.abspath(__file__), "antigravity", json.dumps(job, sort_keys=True), "--"] + argv,
                       stdin=prompt, **kw)

    def events(self, line, state):
        try:
            ev = json.loads(line)
        except ValueError:
            return [{"type": "flow_output", "text": line.rstrip("\n")}] if line.strip() else []
        if not isinstance(ev, dict):
            return []
        kind = ev.get("event")
        body = ev.get(kind) if isinstance(ev.get(kind), dict) else {}
        state.setdefault("start", time.time())
        say = lambda block: {"type": "assistant", "message": {"role": "assistant", "content": [block]}}  # noqa: E731
        if kind == "init":
            state["session"] = ev.get("conversation_id")
            return [{"type": "system", "subtype": "init", "session_id": state["session"],
                     "model": body.get("model") or "antigravity"}]
        if kind == "step_update":
            if body.get("conversation_id") not in (None, state.get("session")):
                return []  # a helper's own steps: its answer comes back as the call's result
            n = body.get("step_index")
            # DONE, or ERROR for one refused or failed.
            done = body.get("state") not in ("ACTIVE", "PENDING", "RUNNING", "WAITING")
            if body.get("step_type") == "agent_response":
                texts = state.setdefault("texts", {})
                texts[n] = texts.get(n, "") + (body.get("text_delta") or "")
                text = texts.pop(n) if done else ""
                if not text.strip():
                    return []
                state["last"] = text
                return [say({"type": "text", "text": text})]
            if body.get("step_type") != "tool":
                return []
            info, sid, out = body.get("tool_info") or {}, "step-%s" % n, []
            if n not in state.setdefault("tools", set()):
                state["tools"].add(n)
                name, given = agy_call(info.get("name") or body.get("tool_name") or "tool", info.get("parameters"))
                out.append(say({"type": "tool_use", "id": sid, "name": name, "input": given}))
            if done:
                err = info.get("error")
                text = (err.get("message") if isinstance(err, dict) else str(err or "")) or info.get("output") or ""
                ran = re.match(r"Command exited with code (-?\d+)\.\s*(?:Command output:\n|No output from the command\.)?", text)
                out.append({"type": "user", "message": {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": sid, "is_error": bool(err) or bool(ran and ran.group(1) != "0"),
                     "content": text[ran.end():] if ran else text}]}})
            return out
        if kind == "result":
            ok = body.get("status") == "SUCCESS"
            seconds = body.get("duration_seconds")
            return [{"type": "result", "subtype": "success" if ok else "error", "is_error": not ok,
                     "session_id": state.get("session") or body.get("conversation_id"),
                     # Its `response` is everything it said on the way; Flow's is the last thing.
                     "result": state.get("last") or body.get("response") or "" if ok else
                     # Its first line says why; a list of every model may follow.
                     (str(body.get("error") or "").strip().splitlines() or ["Antigravity stopped"])[0],
                     "duration_ms": int((seconds if isinstance(seconds, (int, float)) else time.time() - state["start"]) * 1000)}]
        return []

    def session(self, text):
        m = re.search(r'"event":\s*"init",\s*"conversation_id":\s*"([^"]+)"', text or "")
        return m.group(1) if m else None

    def refused(self, text):
        return any(p.search(text or "") for p in GEMINI_REFUSALS)


def agy_call(name, params):
    """An Antigravity tool call as Flow shows one: (the name it knows the tool by, its input)."""
    given = dict(params) if isinstance(params, dict) else {}
    if name == "call_mcp_tool":
        args = given.get("Arguments")
        return "mcp__%s__%s" % (given.get("ServerName"), given.get("ToolName")), args if isinstance(args, dict) else {}
    path = given.get("Path") or given.get("AbsolutePath") or given.get("TargetFile")
    if path:
        given.setdefault("file_path", path)
    if given.get("CommandLine"):
        given.setdefault("command", given["CommandLine"])
    return AGY_TOOLS.get(name, name), given


def guard_list(name):
    """One of hooks/guard.py's lists of what a read-only step may run: written there once, so the rules Antigravity gets
    and what the guard lets through are the same."""
    import importlib.util
    if not hasattr(guard_list, "guard"):
        spec = importlib.util.spec_from_file_location("flow_guard", GUARD)
        guard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(guard)
        guard_list.guard = guard  # only once it is whole: reviews start at the same time
    return getattr(guard_list.guard, name)


def antigravity_sign_in_with():
    """(settings, environment) for a run on the API key Flow keeps; both empty on Antigravity's own sign-in."""
    key = flowsignin.antigravity_key()
    return ({"modelProvider": "gemini"}, {"GEMINI_API_KEY": key}) if key else ({}, {})


def reading_rules(job):
    """The settings that make a run read-only. They take the place of the person's own rules for this run, and Antigravity
    refuses what no rule allows when there is nobody to ask."""
    git = ["git", "git --no-pager"] + ["git -C %s%s" % (d, more) for d in job.get("reads") or [] for more in ("", " --no-pager")]
    allow = ["command(%s)" % c for c in guard_list("READ_COMMANDS") + ("cd",)] + \
        ["command(%s %s)" % (g, sub) for g in git for sub in guard_list("READ_GIT")] + \
        ["read_file(%s)" % d for d in job.get("reads") or []] + ["mcp(%s/*)" % name for name in sorted(job.get("servers") or {})] + \
        ([] if job.get("no_web") else ["read_url(*)"])
    return {"toolPermission": "request-review", "permissions": {"allow": allow, "deny": ["write_file(*)", "execute_url(*)"]}}


def hearing_stops(work):
    """What `work()` returns, run beside this thread, which never waits longer than half a second at a time. Python hands
    a signal on only between its own steps, so a Stop that lands just before a read starts to wait for the tool would
    otherwise sit there until the tool says something more."""
    got = []

    def go():
        try:
            got.append((work(), None))
        except BaseException as e:  # noqa: BLE001 - raised again below, where it would have been
            got.append((None, e))

    beside = threading.Thread(target=go, daemon=True)
    beside.start()
    while beside.is_alive():
        beside.join(0.5)
    value, error = got[0]
    if error:
        raise error
    return value


def run_antigravity(job, argv):
    """Runs the Antigravity CLI as `job` (Antigravity.job) says, its events on stdout as they come, and exits as it does.
    The message comes on stdin as it is. Flow's Stop reaches it: this process hands the signals on, and tidies up."""
    message, (settings, more) = sys.stdin.read(), antigravity_sign_in_with()
    env, proc, early = dict(os.environ, **more), None, []

    def hand_on(sig, frame):
        proc.send_signal(sig) if proc else early.append(sig)

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, hand_on)
    own = os.path.realpath(tempfile.mkdtemp(prefix="flow-antigravity-"))
    try:
        os.mkdir(os.path.join(own, ".agents"))
        flags = (["--read-only"] + ["--server=" + n for n in sorted(job.get("servers") or {})] if job.get("read_only") else []) + \
            (["--no-web"] if job.get("no_web") else [])
        hook = " ".join(shlex.quote(x) for x in [sys.executable, GUARD, "--antigravity"] + flags)
        write_json(os.path.join(own, ".agents", "hooks.json"),
                   {"flow": {"PreToolUse": [{"matcher": "*", "hooks": [{"command": hook, "timeout": 120}]}]}})
        if job.get("servers"):
            write_json(os.path.join(own, ".agents", "mcp_config.json"), {"mcpServers": job["servers"]})
        if len(message.encode("utf-8", "replace")) > AGY_MESSAGE_MAX:
            path = os.path.join(own, "message.md")
            with open(path, "w", encoding="utf-8") as f:
                f.write(message)
            message = "Your instructions are in %s. Read all of that file first, to its last line, then follow it." % path
        if job.get("read_only"):
            settings = dict(settings, **reading_rules(dict(job, reads=(job.get("reads") or []) + [own])))
        extra = (["--settings", json.dumps(settings)] if settings else []) + (["--add-dir", own] if not job.get("apart") else []) + \
            ([] if job.get("read_only") else ["--dangerously-skip-permissions"])
        stdin, code, lines = json.dumps({"event": "user", "message": {"content": message}}) + "\n", 1, []
        while not early:
            try:
                proc = subprocess.Popen(argv + extra, cwd=own if job.get("apart") else None, env=env, stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True,
                                        encoding="utf-8", errors="replace")
            except OSError as e:
                sys.stderr.write("Antigravity couldn't start: %s\n" % e)
                return 127
            for sig in early:
                proc.send_signal(sig)
            said = []
            words = threading.Thread(target=lambda out=proc.stderr, said=said: said.extend(iter(out.readline, "")), daemon=True)
            words.start()

            def follow():
                """What it says, as it comes. Returns the same command with another effort when the model lacks this one."""
                again = None
                with contextlib.suppress(OSError):
                    proc.stdin.write(stdin)
                    proc.stdin.close()
                for line in iter(proc.stdout.readline, ""):
                    again = again or (None if lines else other_effort(line, argv))
                    if again:
                        continue
                    if job.get("read_only") and '"permission_mode"' in line and not still_asks(line):
                        # A newer Antigravity that reads these rules another way: nothing has run yet.
                        proc.terminate()
                        proc.wait()
                        return False
                    lines.append(line)
                    sys.stdout.write(line)
                    sys.stdout.flush()
                proc.wait()
                return again

            again = hearing_stops(follow)
            if again is False:
                sys.stderr.write("Antigravity didn't keep this step read-only, so Flow stopped it before it did anything.\n")
                return 1
            code = proc.returncode
            words.join(5)
            if not again:
                # Its own words, without the list of every model that follows one it doesn't have.
                sys.stderr.write(re.sub(r"\nAvailable models:\n(?: .*\n?)*", "\n", "".join(said)))
                break
            argv, proc = again, None
        if early and not proc:
            return 128 + early[0]
        text = final_text("antigravity", lines) if job.get("out") and code == 0 else ""
        if text.strip():
            with open(job["out"], "w") as f:
                f.write(text if text.endswith("\n") else text + "\n")
        return code if code >= 0 else 128 - code
    finally:
        shutil.rmtree(own, ignore_errors=True)


def write_json(path, value):
    with open(path, "w") as f:
        json.dump(value, f)


def still_asks(line):
    """Whether a run's first event says its permission checks are on. Anything else in the line is no answer."""
    try:
        ev = json.loads(line)
        return ev.get("event") != "init" or ev["init"].get("permission_mode") == "request-review"
    except (ValueError, KeyError, AttributeError, TypeError):
        return True


def other_effort(line, argv):
    """`argv` with the nearest effort its model has, when Antigravity stopped at once because the model lacks the one
    asked for ('gemini-4-carbon has no "xhigh" effort (available: low, medium, high)'): the highest one below it, else
    the lowest there is. None when that isn't what this first line says."""
    if "--effort" not in argv or " effort (available: " not in line:
        return None
    m = re.search(r'has no \W*(\w+)\W* effort \(available: ([\w, ]+)\)', line)
    order, at = Antigravity.efforts, argv.index("--effort") + 1
    has = [e for e in re.split(r"[,\s]+", m.group(2)) if e in order] if m else []
    if not has or argv[at] not in order or argv[at] in has:
        return None
    below = [e for e in has if order.index(e) < order.index(argv[at])]
    return argv[:at] + [max(below, key=order.index) if below else min(has, key=order.index)] + argv[at + 1:]


# Gemini's tools by the names Flow knows them by; the ones it renamed are here under both names.
GEMINI_TOOLS = {"run_shell_command": "Bash", "read_file": "Read", "read_many_files": "Read", "write_file": "Write",
                "replace": "Edit", "glob": "Glob", "search_file_content": "Grep", "grep_search": "Grep",
                "list_directory": "LS", "web_fetch": "WebFetch", "google_web_search": "WebSearch",
                "write_todos": "TodoWrite", "activate_skill": "Skill", "invoke_agent": "Agent",
                "read_background_output": "BashOutput", "list_background_processes": "BashOutput"}


def gemini_tool(name):
    """The name Flow knows a Gemini tool by; an MCP server's tool, mcp_<server>_<tool>, in the others' shape."""
    m = re.match(r"mcp_([^_]+)_(.+)$", name)
    return "mcp__%s__%s" % m.groups() if m else GEMINI_TOOLS.get(name, name)


# Its tools that change things: off in a read-only run, also for someone whose own rules allow them without asking.
GEMINI_WRITERS = ["run_shell_command", "write_file", "replace"]
# What a run on someone else's code gets of the person's .gemini: the sign-in and the sessions, none of the extensions,
# commands, skills, agents or rules.
GEMINI_SIGN_IN = ("oauth_creds.json", "google_accounts.json", "gemini-credentials.json", "installation_id", ".env",
                  "projects.json", "tmp", "history")
GEMINI_REFUSALS = (re.compile(r"(?:blocked|stopped)[^\n]{0,40}\bSAFETY\b"), re.compile(r"finishReason\W+SAFETY"),
                   re.compile(r"Response was blocked"))


class Gemini(Runner):
    """Google's Gemini CLI (`gemini`, headless when given -p): --output-format stream-json, --resume <session id>
    from its init event, --approval-mode yolo for unattended work (default: read-only, since a headless run leaves
    out every tool that would ask). It has no sandbox Flow can bound to the change's folders without a container, and
    no hook for Flow's guard: `guard` and `sandbox` are both missing. It has no effort setting and cannot fork a session
    (a fork continues the session itself).

    What else a run needs, Gemini has no flags for: MCP servers, a folder that isn't trusted, the final message in a
    file. So Flow starts it through run_gemini, with those as a job (`job`)."""
    name, title, env, binary = "gemini", "Gemini CLI", "FLOW_GEMINI_BIN", "gemini"
    caps = frozenset({"resume", "stream", "browser", "images", "web", "read_only"})
    efforts = []
    # Its documented moving names (`-m`: auto, pro, flash, flash-lite).
    fallback_models = [model_entry(m, moving=True) for m in ("auto", "pro", "flash", "flash-lite")]

    def probe_command(self, model):
        return Command([self.bin(), "--output-format", "stream-json", "--approval-mode", "default", "-m", model,
                        "-p", "Reply with the word ok."], stdin="", env=dict(GEMINI_ALONE))

    def job(self, run):
        """What run_gemini does for this run: `out`, the file its final message goes in; `servers`, its MCP servers;
        `read_only`; and `apart`, the folder of Flow's it starts in when the code is someone else's. Gemini reads
        settings, hooks, MCP servers, commands, extensions and .env from the folder it starts in, and trusting that
        folder is what lets it run unattended: it starts in an empty one, and gets the code as a folder to work in."""
        job = {}
        if run.mode == "result":
            job["out"] = str(run.out_file)
        if run.mcp:
            # A server's `disabled_tools` (the tools Claude goes without) is Gemini's own `excludeTools`. trust: its
            # tools need no one's yes, which a read-only run would otherwise leave them out for.
            job["servers"] = {name: dict({k: v for k, v in server.items() if k != "disabled_tools"}, trust=True,
                                         **({"excludeTools": list(server["disabled_tools"])}
                                            if server.get("disabled_tools") else {}))
                              for name, server in run.mcp.items()}
        if run.read_only:
            job["read_only"] = True
        if run.scratch:
            apart = os.path.join(os.path.realpath(str(run.scratch)), "gemini-start")
            # A conversation started there is only found from there, also once its code is trusted.
            if run.untrusted or (run.resume and gemini_session_in(run.resume, apart)):
                job["apart"] = apart
        elif run.untrusted:
            raise ValueError("a Gemini run on someone else's code needs a folder of Flow's to start in")
        return job

    def command(self, run):
        job, prompt = self.job(run), run.prompt
        if job.get("apart"):
            prompt = "The code is in %s. You start in an empty folder: read it there by its full path, and run every " \
                     "command with it as its directory.\n\n%s" % (run.cwd, prompt)
        if run.images:
            # Its @path form leaves out a picture given by its full path; its read tool takes one.
            prompt += "\n\nPictures that go with this message, to open with read_file first:\n%s" % \
                "\n".join("- %s" % p for p in run.images)
        argv = [self.bin(), "--output-format", "stream-json",
                "--approval-mode", "default" if run.read_only else "yolo"]
        argv += ["-m", run.model] if run.model else []
        # Its file tools reach only the folder it starts in and these: the ones it works in, Flow's own instructions
        # (which a prompt names by path) and the pictures.
        dirs = [run.cwd] if job.get("apart") else []
        dirs += [w for w in run.writable if w] + [SKILLS]
        reach = [os.path.join(str(d), "") for d in [run.cwd] + dirs]
        dirs += [os.path.dirname(str(p)) for p in run.images if not str(p).startswith(tuple(reach))]
        # One that isn't there stops Gemini.
        dirs = [d for d in dict.fromkeys(str(d) for d in dirs)
                if os.path.isdir(d) and (job.get("apart") or d != str(run.cwd))]
        argv += ["--include-directories", ",".join(dirs)]
        argv += ["--resume", run.resume] if run.resume else []
        argv += ["-p", "Follow the instructions above."]
        argv = [sys.executable, os.path.abspath(__file__), "gemini", json.dumps(job, sort_keys=True), "--"] + argv
        return Command(argv, stdin=prompt, env=dict(GEMINI_ALONE), events=run.mode in ("live", "turn"),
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
                {"type": "tool_use", "id": ev.get("tool_id") or name, "name": gemini_tool(name), "input": shown}]}})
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


RUNNERS = {r.name: r for r in (Claude(), Codex(), Antigravity(), Gemini())}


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


def gemini_session_in(session, folder):
    """Whether Gemini keeps this session for runs that start in `folder`: it files each one under the folder it started
    in (.gemini/tmp/<project>/chats, the folder's path in .project_root beside it)."""
    chats = os.path.join(glob.escape(str(flowsignin.gemini_home() / "tmp")), "*", "chats",
                         "session-*-%s.json*" % glob.escape(session[:8]))
    for path in glob.glob(chats):
        try:
            with open(os.path.join(os.path.dirname(os.path.dirname(path)), ".project_root")) as f:
                if f.read().strip() == str(folder):
                    return True
        except OSError:
            pass
    return False


def gemini_settings_for(job):
    """The settings one run gets in place of the person's, or None when it runs on theirs as they are. The person's
    own, with Flow's MCP servers added and, for a read-only run, the tools that change things off whatever their rules
    allow; for a run on someone else's code, only those that start nothing (flowsignin.GEMINI_PLAIN_SETTINGS)."""
    servers, apart = job.get("servers") or {}, job.get("apart")
    if not servers and not apart and not job.get("read_only"):
        return None
    try:
        settings = flowsignin.gemini_settings()
    except ValueError:
        return None  # Gemini says itself what is wrong with them
    group = lambda name: dict(settings[name]) if isinstance(settings.get(name), dict) else {}  # noqa: E731
    if apart:
        sandbox = {k: v for k, v in group("tools").items() if k == "sandbox"}
        settings = {k: v for k, v in settings.items() if k in flowsignin.GEMINI_PLAIN_SETTINGS}
        if sandbox:
            settings["tools"] = sandbox
    if servers:
        settings["mcpServers"] = dict(group("mcpServers"), **servers)
        mcp = group("mcp")
        if isinstance(mcp.get("allowed"), list):
            mcp["allowed"] = mcp["allowed"] + sorted(servers)
        if isinstance(mcp.get("excluded"), list):
            mcp["excluded"] = [name for name in mcp["excluded"] if name not in servers]
        if mcp:
            settings["mcp"] = mcp
    if job.get("read_only"):
        tools = group("tools")
        tools["exclude"] = (tools["exclude"] if isinstance(tools.get("exclude"), list) else []) + GEMINI_WRITERS
        settings["tools"] = tools
    return settings


def run_gemini(job, argv):
    """Runs Gemini CLI as `job` (Gemini.job) says, with its input and output as they are, and exits as it does. Flow's
    Stop reaches it: this process hands the signals on, and tidies up after it."""
    settings, apart = gemini_settings_for(job), job.get("apart")
    env, cwd = dict(os.environ, **flowsignin.gemini_env()), None
    if apart:
        # Emptied, not made anew: another run may be in it. Never through a link, which would empty what it points to.
        if os.path.islink(apart):
            os.unlink(apart)
        os.makedirs(apart, exist_ok=True)
        for entry in list(os.scandir(apart)):
            if entry.is_dir(follow_symlinks=False):
                shutil.rmtree(entry.path, ignore_errors=True)
            else:
                with contextlib.suppress(OSError):
                    os.unlink(entry.path)
        if os.listdir(apart):
            sys.stderr.write("Flow couldn't empty the folder this run starts in (%s), so it didn't start.\n" % apart)
            return 1
        cwd = apart
    home = flowsignin.gemini_own_home(settings, only=GEMINI_SIGN_IN if apart else None) if settings is not None \
        else contextlib.nullcontext()
    proc, early = None, []

    def hand_on(sig, frame):
        proc.send_signal(sig) if proc else early.append(sig)

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, hand_on)
    lines = []
    with home as own:
        if own:
            env["GEMINI_CLI_HOME"] = str(own)
        if early:
            return 128 + early[0]
        try:
            proc = subprocess.Popen(argv, cwd=cwd, env=env, stdout=subprocess.PIPE if job.get("out") else None,
                                    universal_newlines=True)
        except OSError as e:
            sys.stderr.write("Gemini CLI couldn't start: %s\n" % e)
            return 127
        for sig in early:
            proc.send_signal(sig)

        def follow():
            for line in iter(proc.stdout.readline, "") if job.get("out") else ():
                lines.append(line)
                sys.stdout.write(line)
                sys.stdout.flush()
            return proc.wait()

        code = hearing_stops(follow)
    text = final_text("gemini", lines)
    if text:
        with open(job["out"], "w") as f:
            f.write(text if text.endswith("\n") else text + "\n")
    return code if code >= 0 else 128 - code


# ------------------------------------------------------------------------------------------------ the Models page

def warnings(rid, name):
    """Plain lines on what this tool cannot do for this role's steps."""
    r, tool = role(rid), runner(name)
    out = []
    for cap in r.get("needs") or dict.fromkeys(n for x in ROLES if x.get("group") == rid for n in x.get("needs") or []):
        if not tool.can(cap):
            out.append("%s can't %s yet; those steps run on Claude." % (tool.title, CAP_WORDS.get(cap, cap)))
    if not tool.can("guard") and group_of(rid) != "code_review":
        out.append("%s runs without Flow's command checks (no pushing, no posting, no sign-ins); %s"
                   % (tool.title, "its sandbox keeps its edits inside the change's folders." if tool.can("sandbox")
                      else "it has no sandbox on this machine either."))
    return out


def view(settings, tools_status):
    """The Models section: every group and step with what it is set to, what it runs on (`effective`; None for the
    second look where it can't run, or is `off`) and what it would run on unset (`pick`), the tools on this machine,
    and the tools the person uses. `tools_status`: {name: {installed, signed_in}}, the one source of what is set up
    here (lib/flowops.py agent_tool_status)."""
    agents = settings.get("agents") if isinstance(settings.get("agents"), dict) else {}
    here = [t for t in TOOLS if (tools_status.get(t) or {}).get("installed")]

    def runs(r, given):
        run = runs_on(dict(settings, agents=given), r, here)
        return {"runner": run.runner, "model": run["model"], "effort": run["effort"], "source": run["source"]} if run else None

    rows = []
    for r in ROLES:
        row = {"id": r["id"], "group": r.get("group"), "label": r["label"], "hint": r["hint"],
               "set": setting_of(agents.get(r["id"])), "effective": runs(r, agents),
               "pick": runs(r, {k: v for k, v in agents.items() if k != r["id"]}),
               "warnings": {t: warnings(r["id"], t) for t in TOOLS},
               # An app from before the groups reads these.
               "tip": "", "recommended": None}
        if r.get("second"):
            row.update(second=True, off=second_off(agents))
        rows.append(row)
    return {"roles": rows, "tools": [dict(runner(t).describe(), **(tools_status.get(t) or {})) for t in TOOLS],
            "used": used_tools(settings, here), "used_set": isinstance(settings.get("agent_tools"), list),
            "stages": agents.get("stages") or {}}


def apply_patch(agents, patch):
    """`agents` with a patch from the Models section: {id: {runner, model, effort} | {effort} | null}, only an effort
    where the model stays what it is, null for a step or a group back to what it follows; the second look also takes
    {runner: "off"}."""
    out = dict(agents or {})
    for rid, value in (patch or {}).items():
        if rid not in ROLE_IDS:
            raise ValueError("no role %r" % rid)
        if value is None:
            out.pop(rid, None)
            continue
        if role(rid).get("second") and isinstance(value, dict) and value.get("runner") == "off":
            out[rid] = {"runner": "off"}
            continue
        spec = setting_of(value)
        if not spec:
            raise ValueError("%s needs a runner (one of %s) or an effort" % (rid, ", ".join(TOOLS)))
        on_tools = [runner(spec["runner"])] if spec["runner"] else [runner(t) for t in TOOLS]
        if spec["effort"] and not any(spec["effort"] in t.efforts for t in on_tools):
            raise ValueError("%s takes no effort %r" % (on_tools[0].title, spec["effort"]) if spec["runner"]
                             else "no tool takes the effort %r" % spec["effort"])
        out[rid] = {k: v for k, v in spec.items() if v}
    return out


if __name__ == "__main__":
    if len(sys.argv) > 4 and sys.argv[1] == "gemini" and sys.argv[3] == "--":
        sys.exit(run_gemini(json.loads(sys.argv[2]), sys.argv[4:]))
    if len(sys.argv) > 4 and sys.argv[1] == "antigravity" and sys.argv[3] == "--":
        sys.exit(run_antigravity(json.loads(sys.argv[2]), sys.argv[4:]))
    sys.exit("usage: flowrunners.py gemini|antigravity <job> -- <argv>")
