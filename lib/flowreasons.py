"""Reason codes: why work waits, what runs, why a request is not needed any more, why it failed, or why a test can't
be replayed (cant_replay.*), as one code and its fields ({code, fields}). The app writes the sentence for each code
(app/src/shared/reasons.ts reads the same file); the terminal prints terminal(), short English for the CLI only. The
list is lib/flowreasons.json; a code not in it is a bug (tests/reasons_test.py).

A reason never carries a pid, a path, a port or an internal id in its fields: only plain values (a running entry's
own code in `what`, seconds in `eta_s`, counts)."""
import json
from pathlib import Path

REASONS = json.loads((Path(__file__).resolve().parent / "flowreasons.json").read_text())


class Refusal(Exception):
    """A request Flow cannot do, as a reason code: never because something unrelated runs."""

    def __init__(self, code, **fields):
        if code not in REASONS:
            raise ValueError("unknown reason code %r" % code)
        self.code = code
        self.fields = fields
        Exception.__init__(self, terminal(code, fields))


# The commands the old named locks were taken for, and the running code each one shows as.
COMMAND_CODES = {"next": "running.other", "update-base": "running.update_base", "merge-check": "running.merge_check",
                 "revise-plan": "running.revise_plan", "stack-init": "running.stack_init",
                 "address-prepare": "running.address_prepare", "fix": "running.repair", "repo-chat": "running.chat",
                 "replies": "running.post", "replies-push": "running.post", "pr-now": "running.pr",
                 "draft-comments": "running.comments", "post-comments": "running.post", "reopen-plan": "running.plan",
                 "keep-plan": "running.plan", "run-code": "running.review"}


def running_code(command):
    """The running code for a command name ("review", "update-base"), running.other when it has none."""
    command = str(command or "")
    code = COMMAND_CODES.get(command) or "running." + command.replace("-", "_")
    return code if code in REASONS else "running.other"


def words(code):
    """A code's own words, for the terminal's lines: a running code's noun ("the review's test pass"), a cant_replay
    code's reason ("it answers a dialog the page opened")."""
    return (REASONS.get(code) or REASONS["running.other"]).get("words") or REASONS["running.other"]["words"]


def eta_words(eta_s):
    if not isinstance(eta_s, (int, float)) or eta_s <= 0:
        return ""
    minutes = int(round(eta_s / 60.0))
    return " (under a minute)" if minutes < 1 else " (about %d min)" % minutes


def terminal(code, fields=None):
    """The reason in short English, for the terminal."""
    fields = dict(fields or {})
    spec = REASONS.get(code)
    if spec is None:
        return REASONS["failed.engine"]["terminal"]
    if "terminal" not in spec:
        return spec.get("words") or code
    what = fields.get("what")
    what_code = what.get("code") if isinstance(what, dict) else what
    return spec["terminal"].format(what=words(what_code) if what_code else words("running.other"),
                                   eta=eta_words(fields.get("eta_s")), **{k: v for k, v in fields.items()
                                                                         if k not in ("what", "eta_s")})


def wait_code(res):
    """The waiting code for the resource a request waits on (code, app, conversation:<id> ...), or a dependency."""
    kind = str(res or "").split(":", 1)[0].replace("-", "_")
    return "wait." + kind if "wait." + kind in REASONS else "wait.entry"


def public(code, fields=None):
    """{code, fields} as the API sends it."""
    return {"code": code, "fields": dict(fields or {})}


def is_known(code):
    return code in REASONS


def all_codes():
    return sorted(REASONS)
