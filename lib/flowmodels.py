"""What each AI tool offers, what it accepted, and what each step last ran on (design.md section 33, "Flow follows
the tool").

Flow keeps no list of models of its own to choose from. Each tool is asked (its adapter's `ask_models`,
lib/flowrunners.py): Claude Code answers with the models the signed-in account can use and what each moving name
("opus", "sonnet") stands for today; Codex with its catalog and what each retiring model is replaced by. The answer is
kept in this machine's state folder (models.json) and asked again in the background once it is OFFER_TTL_S old, so the
Models section never waits for a tool. A tool that can't be asked (Gemini CLI has no way to list; a CLI too old to
answer; one not signed in) falls back to its adapter's `fallback_models`, plus every model Flow has seen it accept.

A model is one entry: {"id": what `--model` takes, "name": the tool's own words for it or None, "resolves": the exact
model a moving name stands for today (None when the tool doesn't say), "moving": whether the id follows the newest of
its family, "next": the model the tool says replaces it (None when it says none), "hidden": the tool knows it but
doesn't offer it}.

Also here: `Reported`, which reads from a run's events which exact model answered and whether the tool refused the
model asked for; `probe`, the one small real run that says whether the tool accepts a typed id; and `current`, the
model a step or group moves to when its own is refused or the tool has a newer one in the same family. Stdlib only; nothing
here reads another app's files or calls anything but the tool's own CLI.
"""
import fcntl
import json
import os
import subprocess
import tempfile
import time

import flowfailure
import flowrunners

FILE = "models.json"
# How old a tool's answer may be before the Models section asks again, behind what it shows.
OFFER_TTL_S = 6 * 3600
ASK_TIMEOUT_S = 30
PROBE_TIMEOUT_S = 90
# How many models Flow remembers a tool accepting (typed ids and what runs reported), newest first.
ACCEPTED_MAX = 12

ACCEPTED, UNKNOWN, UNAVAILABLE, UNCHECKED = "accepted", "unknown", "unavailable", "unchecked"


entry = flowrunners.model_entry


# ------------------------------------------------------------------------------------------------ the state file

def load(state_dir):
    try:
        with open(os.path.join(str(state_dir), FILE)) as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    return data if isinstance(data, dict) else {}


def update(state_dir, change):
    """Changes models.json with `change(data)`, one writer at a time, written whole. Never raises."""
    try:
        os.makedirs(str(state_dir), exist_ok=True)
        path = os.path.join(str(state_dir), FILE)
        with open(path + ".lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            data = load(state_dir)
            change(data)
            tmp = "%s.%d.tmp" % (path, os.getpid())
            with open(tmp, "w") as f:
                json.dump(data, f, indent=1)
            os.replace(tmp, path)
    except OSError:
        pass


# ------------------------------------------------------------------------------------------------ what a tool offers

def offer(state_dir, tool, data=None):
    """What `tool` offers, from what is kept: {"models": [entry], "source": "tool" | "fallback", "at": when asked}.
    The tool's own answer when there is one; else its adapter's fallback list. Either way, the models Flow has seen
    it accept are added. Never asks the tool."""
    data = load(state_dir) if data is None else data
    kept = (data.get("offers") or {}).get(tool) or {}
    models = [m for m in kept.get("models") or [] if isinstance(m, dict) and m.get("id")]
    source = "tool" if models else "fallback"
    if not models:
        models = [dict(m) for m in flowrunners.runner(tool).fallback_models]
    have = known_ids(models)
    for mid in (data.get("accepted") or {}).get(tool) or []:
        if mid not in have:
            models.append(entry(mid))
    return {"models": models, "source": source, "at": kept.get("at")}


def known_ids(models, hidden=True):
    """Every id the entries name: what `--model` takes, and what each moving name stands for."""
    out = set()
    for m in models:
        if hidden or not m.get("hidden"):
            out.update(x for x in (m.get("id"), m.get("resolves")) if x)
    return out


def stale(state_dir, tool, now=None, data=None):
    """Whether it is time to ask `tool` again: never asked, or asked longer ago than OFFER_TTL_S (an ask that got no
    answer counts, so a tool that can't answer is not asked on every look)."""
    data = load(state_dir) if data is None else data
    asked = (data.get("asked") or {}).get(tool)
    return not isinstance(asked, (int, float)) or (now or time.time()) - asked > OFFER_TTL_S


def refresh(state_dir, tools=None, now=None):
    """Asks each installed tool what it offers and keeps the answers. A tool that doesn't answer keeps what it said
    before. Returns {tool: how many models it named, or None}."""
    out = {}
    for tool in tools or flowrunners.TOOLS:
        r = flowrunners.runner(tool)
        models = None
        if r.installed():
            try:
                models = r.ask_models(ASK_TIMEOUT_S)
            except (OSError, ValueError, subprocess.SubprocessError):
                models = None
        stamp = now or time.time()

        def change(data, tool=tool, models=models, stamp=stamp):
            data.setdefault("asked", {})[tool] = stamp
            if models:
                data.setdefault("offers", {})[tool] = {"at": stamp, "models": models}
        update(state_dir, change)
        out[tool] = len(models) if models else None
    return out


def mark_asked(state_dir, tools, now=None):
    """Notes that these tools are being asked now, so one look starts one ask."""
    def change(data):
        for tool in tools:
            data.setdefault("asked", {})[tool] = now or time.time()
    update(state_dir, change)


# ------------------------------------------------------------------------------------------------ families

def family(models, model):
    """The moving name whose family `model` belongs to ("opus" for "claude-opus-5-5"): the longest moving id that
    is a whole part of it, as the tool spells its own names. None for a moving name itself, or when there is none."""
    if not model or any(m["id"] == model and m.get("moving") for m in models):
        return None
    padded = "-%s-" % model
    names = [m for m in models if m.get("moving") and "-%s-" % m["id"] in padded]
    return max(names, key=lambda m: len(m["id"]), default=None)


def current(models, model, certain=False):
    """The model a role on `model` moves to: what the tool says replaces it (`next`), else its family's moving
    name. None when there is neither. `certain`: only when the tool itself says there is another one (a replacement,
    or a moving name that stands for another model today): the Models section's quiet line. Returns its entry."""
    if not model:
        return None
    own = next((m for m in models if m["id"] == model), None)
    if own and own.get("next"):
        return next((m for m in models if m["id"] == own["next"]), None) or entry(own["next"])
    name = family(models, model)
    if name is None or name.get("resolves") == model:
        return None
    return name if name.get("resolves") or not certain else None


def model_words(m):
    """A model as a person reads it: the tool's own name for it, else its id."""
    return (m or {}).get("name") or (m or {}).get("id") or ""


# ------------------------------------------------------------------------------------------------ what a run reports

class Reported:
    """Reads one run's events (Flow's shape, lib/flowrunners.py) for the model that answered and whether the tool
    refused the model asked for. `model`: the exact id the tool reported (Claude Code's init event and each reply's
    own; Gemini's init), None when it reports none (Codex names no model in its events). `rejected`: the tool said it
    can't use that model, in its own structured words where it has them (Claude Code's `model_not_found`), else its
    error line read as lib/flowfailure.py reads one. `ok`: the run's result, once it has one."""

    def __init__(self, tool):
        self.tool, self.model, self.rejected, self.ok, self.line = tool, None, False, None, None

    def event(self, ev):
        try:
            self._event(ev)
        except Exception:  # noqa: BLE001 - an event Flow can't read says nothing, and never stops the run
            pass

    def _event(self, ev):
        if not isinstance(ev, dict):
            return
        kind = ev.get("type")
        if kind == "system" and ev.get("subtype") == "init":
            model = ev.get("model")
            # An adapter whose tool names no model fills in the tool's own name: not a model.
            if isinstance(model, str) and model and model not in flowrunners.TOOLS:
                self.model = model
        elif kind == "assistant":
            if ev.get("error") == "model_not_found":
                self.rejected = True
            model = (ev.get("message") or {}).get("model")
            if isinstance(model, str) and model and model != "<synthetic>" and not ev.get("parent_tool_use_id"):
                self.model = model
        elif kind == "result":
            self.ok = not ev.get("is_error") and ev.get("subtype") in (None, "success")
            if not self.ok:
                text = ev.get("result") if isinstance(ev.get("result"), str) else ""
                self.line = text or self.line
                if ev.get("error") == "model_not_found" or flowfailure.cause(text, self.tool)[0] == "model":
                    self.rejected = True


def note_runs(state_dir, runs):
    """Keeps what these runs said, each {role, runner, asked, model, ok}: the role's last run (which tool, the model
    asked for, the exact one that answered), and, when it went well, that the tool accepts the model asked for."""
    def change(data):
        for r in runs:
            if r.get("role") and (r.get("model") or r.get("ok")):
                data.setdefault("ran", {})[r["role"]] = {"runner": r["runner"], "asked": r.get("asked") or None,
                                                         "model": r.get("model") or None, "at": int(time.time())}
            if r.get("ok") and r.get("asked"):
                remember(data, r["runner"], r["asked"])
    if runs:
        update(state_dir, change)


def remember(data, tool, model):
    seen = [m for m in (data.setdefault("accepted", {}).get(tool) or []) if m != model]
    data["accepted"][tool] = ([model] + seen)[:ACCEPTED_MAX]


# ------------------------------------------------------------------------------------------------ the probe

SAYS = {
    ACCEPTED: "{tool} accepted {model}.",
    UNKNOWN: "{tool} doesn't offer a model named {model} to this account. Check the spelling, or pick one it offers.",
    UNAVAILABLE: "{tool} knows {model}, but it isn't available on your plan.",
    UNCHECKED: "Flow couldn't check {model} with {tool}{why}.",
}


def verdict(tool, model, outcome, why=None, runs_as=None):
    title = flowrunners.runner(tool).title
    says = SAYS[outcome].format(tool=title, model=model, why=": %s" % why.rstrip(".") if why else "")
    if outcome == ACCEPTED and runs_as and runs_as != model:
        says = "%s accepted %s: today it runs as %s." % (title, model, runs_as)
    return {"runner": tool, "model": model, "outcome": outcome, "says": says, "runs_as": runs_as}


def probe(state_dir, tool, model, timeout=PROBE_TIMEOUT_S):
    """Whether `tool` accepts `model`: {runner, model, outcome, says, runs_as}. A model the tool itself lists is
    accepted as it is; anything else is asked for in one small real run (the adapter's `probe_command`), the cheapest
    check a tool allows, since none has a way to ask about one model without running it. `outcome`: accepted;
    unknown (the tool refused it and doesn't list it); unavailable (it lists it, hidden, yet refused it: the plan);
    unchecked (the run didn't get as far as an answer: not installed, not signed in, a limit, no network)."""
    r = flowrunners.runner(tool)
    data = load(state_dir)
    offered = offer(state_dir, tool, data)
    listed = offered["source"] == "tool"
    hit = next((m for m in offered["models"] if model in (m.get("id"), m.get("resolves"))), None)
    if listed and hit and not hit.get("hidden"):
        return verdict(tool, model, ACCEPTED, runs_as=hit.get("resolves") if hit["id"] == model else None)
    if not r.installed():
        return verdict(tool, model, UNCHECKED, "%s isn't installed on this machine" % r.title)
    cmd = r.probe_command(model)
    seen, state, out = Reported(tool), {}, ""
    try:
        with tempfile.TemporaryDirectory(prefix="flow-model-check-") as cwd:
            done = subprocess.run(cmd.argv, input=cmd.stdin, capture_output=True, text=True, timeout=timeout, cwd=cwd,
                                  env=dict(os.environ, **cmd.env), **({} if cmd.stdin is not None
                                                                      else {"stdin": subprocess.DEVNULL}))
    except subprocess.TimeoutExpired:
        return verdict(tool, model, UNCHECKED, "%s didn't answer in time" % r.title)
    except OSError as e:
        return verdict(tool, model, UNCHECKED, str(e))
    for line in done.stdout.splitlines():
        for ev in r.events(line, state):
            seen.event(ev)
    out = "\n".join(x for x in (done.stdout, done.stderr) if x)
    if seen.ok and done.returncode == 0:
        update(state_dir, lambda d: remember(d, tool, model))
        return verdict(tool, model, ACCEPTED, runs_as=seen.model)
    why = flowfailure.explain(None, "\n".join(x for x in (seen.line, done.stderr) if x) or out, tool)
    if seen.rejected or why.get("cause") == "model":
        return verdict(tool, model, UNAVAILABLE if listed and hit else UNKNOWN)
    return verdict(tool, model, UNCHECKED, why.get("says") or why.get("line"))


# ------------------------------------------------------------------------------------------------ a refused model

def refused_words(tool, set_on, model):
    """Why a run stopped when its tool refused the model: plain, naming the model and the step or group whose setting
    it is (`set_on`, a Choice's `at`), as the Models section names it."""
    return "%s no longer accepts %s, the model set for \u201c%s\u201d" % (
        flowrunners.runner(tool).title, model, flowrunners.role(set_on)["label"])


def switch(state_dir, tool, model, effort=None):
    """What a step or group moves to when `tool` refused `model`: {"spec": its new setting, "words": what it is called}.
    `effort`: the one it is set to, which it keeps.
    The model the tool says replaces it, else its family's moving name, else the tool's own default."""
    to = current(offer(state_dir, tool)["models"], model)
    title = flowrunners.runner(tool).title
    return {"spec": {"runner": tool, "model": to["id"] if to else None, "effort": effort or None},
            "words": model_words(to) if to else "%s's own default" % title}


# ------------------------------------------------------------------------------------------------ the Models page

def view(settings, tools_status, state_dir):
    """The Models section (lib/flowrunners.py view) with what the tools offer and what ran: each tool's `offers` (its
    entries; `models` their ids, which an older app reads) and `models_from` ("tool": asked of it; "fallback": it
    couldn't be); each one's `ran` (its last run, while it is still set as it was then) and `newer` (the person
    chose an exact model and the tool now has another for that family: {model, name, resolves}). Reads what is kept;
    never asks a tool."""
    data = load(state_dir)
    out = flowrunners.view(settings, tools_status)
    offers = {t: offer(state_dir, t, data) for t in flowrunners.TOOLS}
    for tool in out["tools"]:
        shown = [m for m in offers[tool["id"]]["models"] if not m.get("hidden")]
        tool.update(models=[m["id"] for m in shown], offers=shown, models_from=offers[tool["id"]]["source"])
    for row in out["roles"]:
        ran, eff, chosen = (data.get("ran") or {}).get(row["id"]), row["effective"], row["set"]
        # The second look where it can't run, or is off, has no `effective`, and nothing it last ran on to show.
        same = bool(eff) and isinstance(ran, dict) and ran.get("runner") == eff["runner"] and \
            (ran.get("asked") or None) == eff["model"]
        row["ran"] = ran if same else None
        to = current(offers[chosen["runner"]]["models"], chosen["model"], certain=True) if chosen and chosen["runner"] else None
        row["newer"] = {"model": to["id"], "name": model_words(to), "resolves": to.get("resolves")} if to else None
    return out
