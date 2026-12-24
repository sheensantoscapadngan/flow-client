"""Why an agent's run ended without its result, in plain words (app/docs/design.md section 24, "A review that did not
finish").

A review that fails records Flow's own error ("review-security wrote no report; see <log>"), which tells a person
nothing they can act on. `explain` reads that error and the end of the run's log (what the tool printed on stderr) and
returns the first useful line of why, and, when the line is one of the causes Flow knows (CAUSES), a plain explanation
of it with what to do. Flow's own error is used as it is when it says something; when it is generic (an exit code, no
report), the last meaningful line the tool printed takes its place.

CAUSES is the one table of known causes: the CLI (`flow status`, `flow review`'s output) and the app's Next panel both
show what it says. Nothing here starts anything or calls a model: it reads one log's tail. Stdlib only.
"""
import re

import flowsignin

# Each known cause: its code, the patterns that recognise it in what the tool printed, and what to tell the person.
# `{tool}` is the tool that ran (Claude, Codex, Antigravity, Gemini). Only the tools' own words: a pattern must not match what an
# agent's report could say about the code it reviews, so each one is a message a CLI prints when it stops.
CAUSES = [
    # Claude Code's own refusal (its flag, so always Claude's). A newer Flow sets IS_SANDBOX=1 for it on a root Linux
    # machine (lib/flowrunners.py root_env), so a machine that still says this runs an older Flow.
    {"code": "root", "tool": "claude", "patterns": [
        r"--dangerously-skip-permissions cannot be used with root/sudo privileges",
    ], "says": "{tool} won't run as root, and Flow runs as root on that machine. Update Flow there: newer versions "
               "let {tool} run on a server as root."},
    # A sign-in that ended: the CLIs' own messages, kept with the sign-in checks (lib/flowsignin.py AUTH_FAILURES).
    {"code": "signin", "patterns": None,
     "says": "{tool}'s sign-in has ended on that machine. Sign in to {tool} there again, then try again."},
    {"code": "limit", "patterns": [
        r"usage limit reached", r"(?:hit|reached) your (?:usage )?limit", r"\b(?:5-hour|weekly|session) limit reached",
        r"usage_limit_reached", r"rate_limit_error", r"\b429\b.{0,40}(?:rate limit|too many requests)",
        r"credit balance is too low", r"insufficient_quota", r"\bRESOURCE_EXHAUSTED\b",
    ], "says": "{tool} has reached its usage limit. Try again once it resets."},
    {"code": "model", "patterns": [
        r"model\b.{0,80}\b(?:not found|does not exist|is not available|isn't available|not supported|is not supported)",
        r"(?:invalid|unknown|unsupported) model\b", r"model_not_found", r"\bmodel \S+ is not recognized", r"\bmodels/\S+ is not found",
    ], "says": "{tool} can't use the model Flow asked for. Choose another one in Settings, under Models, then try "
               "again."},
    {"code": "overloaded", "patterns": [r"overloaded_error", r"\b529\b.{0,40}overloaded", r"^\W*overloaded\W*$"],
     "says": "{tool}'s service was too busy to answer. Try again in a few minutes."},
    {"code": "timeout", "patterns": [
        r"request timed out", r"\btimed out\b", r"\bETIMEDOUT\b", r"deadline exceeded",
        r"stream disconnected before completion",
    ], "says": "{tool} timed out waiting for its service. Try again; if it keeps happening, check that machine's "
               "network."},
]
# Causes that running the step again at once cannot fix: Flow fails it on the first run instead of trying once more.
LASTING = ("root", "signin", "limit", "model")
_COMPILED = [(c, [re.compile(p, re.I | re.M) for p in c["patterns"]] if c["patterns"] else None) for c in CAUSES]

TOOLS = {"claude": "Claude", "codex": "Codex", "antigravity": "Antigravity", "gemini": "Gemini"}
# Flow's own words for a run that ended without its report: they say nothing about why.
GENERIC = re.compile(r"wrote no report|exited with code|did not write|\bexit(?:ed)? (?:status |code )?\d+\b|"
                     r"stopped early|^\s*$", re.I)
# Lines in a tool's output that are never the reason: Flow's own markers, token counts, bare timestamps, rules.
NOISE = re.compile(r"^(?:\$ |--- |Log: |tokens used\b|\[?\d{4}-\d\d-\d\dT[\d:.]+Z?\]?\s*$|[-=_*.\s]+$|[\d,]+\s*$)", re.I)
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
LINE_MAX = 200
TAIL_LINES = flowsignin.TAIL_LINES
# A known cause is looked for only in the last lines a tool printed, where a CLI's last words are: Codex prints its
# whole session on stderr, and what a review read or ran earlier ("the test timed out") is not why it stopped.
CAUSE_LINES = 8


def tool_name(tool):
    return TOOLS.get((tool or "").lower(), "The AI tool" if not tool else str(tool).capitalize())


def _clean(line):
    line = ANSI.sub("", line or "")
    line = re.sub(r"^\s*\[?\d{4}-\d\d-\d\dT[\d:.]+Z?\]?\s*", "", line)  # a leading timestamp
    line = re.sub(r"^(?:ERROR|Error|error)\s*:\s*", "", line.strip())
    line = re.sub(r"^flow:\s*", "", line)
    return " ".join(line.split())


def _short(line):
    return line if len(line) <= LINE_MAX else line[:LINE_MAX - 1].rstrip() + "…"


def last_line(text):
    """The last line of a tool's output worth showing: the last one that reads as an error, else the last one that is
    not noise. "" when there is none."""
    lines = [_clean(l) for l in (text or "").splitlines()][-TAIL_LINES * 2:]
    lines = [l for l in lines if l and not NOISE.match(l)]
    for line in reversed(lines):
        if re.search(r"\b(?:error|failed|cannot|can't|refused|denied|not allowed|invalid|limit)\b", line, re.I):
            return _short(line)
    return _short(lines[-1]) if lines else ""


def cause(text, tool=None):
    """The known cause in `text`, as (code, the line it is on), or (None, None)."""
    lines = [l for l in (text or "").splitlines() if l.strip() and not NOISE.match(_clean(l))][-CAUSE_LINES:]
    tools = [tool] if tool in flowsignin.AUTH_FAILURES else list(flowsignin.AUTH_FAILURES)
    for c, patterns in _COMPILED:
        if patterns is None:
            for name in tools:
                hit = flowsignin.auth_failure(name, text)
                if hit:
                    return c["code"], hit
            continue
        for line in reversed(lines):
            if any(p.search(line) for p in patterns):
                return c["code"], line
    return None, None


def says(code, tool=None):
    """What Flow tells the person about a known cause."""
    c = next((c for c in CAUSES if c["code"] == code), None)
    return c["says"].format(tool=tool_name(c.get("tool") or tool)) if c else None


def explain(error=None, log_text=None, tool=None):
    """Why a run failed: {"line": the first useful line, "cause": a CAUSES code or None, "says": its explanation or
    None}. `error` is Flow's own error for the step; `log_text` the end of what the tool printed."""
    error = (error or "").strip()
    first = _clean(error.splitlines()[0]) if error else ""
    # Flow's own words point at the log ("...; see /path/to/x.log"): the path is the log's, never the reason.
    first = re.sub(r";?\s*see \S+\.log\b\S*", "", first).strip(" ;.")
    generic = not first or bool(GENERIC.search(first))
    code, at = cause("\n".join(x for x in (log_text, error) if x), tool)
    line = _clean(at) if code else ""
    if not line:
        # Flow's own words when they say something; when they are only "it wrote no report", the tool's last line, or
        # nothing (the app then says only that it did not finish, and Show details opens the log).
        line = last_line(log_text) if generic else first
    return {"line": _short(line) or None, "cause": code, "says": says(code, tool) if code else None}


def explain_log(error=None, log=None, tool=None):
    """`explain`, reading the end of the log at `log` (the part after Flow's `--- output ---` line)."""
    return explain(error, flowsignin.tail_text(log) if log else "", tool)


def log_of(error):
    """The log a step's error points at ("...; see /path/to/x.log"), or None."""
    m = re.search(r"\bsee (\S+\.log)\b", error or "")
    return m.group(1) if m else None
