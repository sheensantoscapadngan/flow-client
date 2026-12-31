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


def noun(code):
    """A running code's words as a thing that can be stopped ("the review", "the review's test pass"): its own when they
    are one, else its command's ("running.review.context", getting the review ready, is "the review")."""
    while code.count(".") > 1 and not words(code).startswith(("the ", "a ", "Flow's ")):
        code = code.rsplit(".", 1)[0]
    said = words(code)
    return said if said.startswith(("the ", "a ", "Flow's ")) else words("running.other")


def stopping(codes, posting=False):
    """What ending a card's work says while it goes on ("Stopping the review's test pass"). `posting`: only what is going
    up to GitHub is left, which finishes."""
    if posting:
        return "Finishing what is being posted to GitHub"
    nouns = list(dict.fromkeys(noun(c) for c in codes))
    return "Stopping " + (" and ".join(nouns) if 0 < len(nouns) < 3 else "everything Flow runs on it")


def would_not_stop(codes):
    """Why nothing was removed: something of the card's outlived every way of stopping it."""
    nouns = list(dict.fromkeys(noun(c) for c in codes))
    return "Flow couldn't stop %s, so nothing was removed. Try again in a moment." % (
        " and ".join(nouns) if 0 < len(nouns) < 3 else "everything it runs on it")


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
                                   eta=eta_words(fields.get("eta_s")), place=place_words(fields.get("n"), fields.get("of")),
                                   **{k: v for k, v in fields.items() if k not in ("what", "eta_s")})


def place_words(n, of):
    """A place in the machine's line, for the terminal: ", number 2 in line (it works on 3 changes at a time)", or
    nothing when it is not known."""
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        return ""
    known = isinstance(of, int) and not isinstance(of, bool) and of >= 1
    return ", number %d in line%s" % (n, " (it works on %d change%s at a time)" % (of, "" if of == 1 else "s")
                                      if known else "")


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
