"""Decisions by what needs attention (`record.attention`, app/docs/shapes-decisions.md): every decision is stored, but
only what needs the person is listed.

Each decision gets a `role` from the fields the record holds (`roles`, called at the end of lib/flowrecord.py
build_decisions): a call on a finding lives with its finding, a fault phrased as a choice is the fault it restates, an
answer to a walkthrough risk or point is answered in place, and a note about the work or about Flow is a note. Only
the rest are choices.

Stdlib only, no model and no network: the one judgement the model gives (the second-look pass) is read from the
answers kept in the task folder.
"""
import re

import flowcarry
import flowrecord as fr

V = 1
ROLES = ("finding", "fault", "answer", "note", "choice")
# Calls on a finding (comment on it, fix it now or later, how the author answered, the plan's answer to a plan review's
# finding): each is shown with its finding, never as a decision.
FINDING_SOURCES = fr.REVIEW_CALLS + ("plan_review",)
# Who the person is, among those who make decisions.
PERSON = ("user", "claude-recommended", "reviewer")
# A remark about Flow itself recorded before notes existed: it names Flow, and says nothing about the product.
NAMES_FLOW = re.compile(r"\bFlow\b")


# ---------------------------------------------------------------------------------------------- roles

def finding_keys(status):
    """Every finding key the card knows: the listed findings, their rounds', the fix loop's ledger, and those still to
    triage."""
    status = status or {}
    keys = set()
    for f in ((status.get("findings") or {}).get("open") or []) + (
            (status.get("followup") or {}).get("findings") or []) + (
            ((status.get("run") or {}).get("loop") or {}).get("ledger") or []):
        if isinstance(f, dict) and f.get("key"):
            keys.add(str(f["key"]))
    keys |= {str(k) for k in (status.get("triage") or {}).get("undecided") or [] if isinstance(k, str)}
    return keys


def is_finding_key(subject, keys):
    return bool(subject) and (subject in keys or flowcarry.plain_key(subject))


def role_of(d, keys):
    """What a decision is (app/docs/shapes-decisions.md, Roles), all but `fault`, which needs the evidence page
    (faults()). The first that matches wins."""
    source, subject = d.get("source"), str(d.get("subject") or "")
    if source in FINDING_SOURCES or is_finding_key(subject, keys):
        return "finding"
    if source == "recorded" and (fr.RISK_SUBJECT.match(subject) or fr.is_change_choice(d)):
        return "answer"
    if d.get("kind") == "process" or (source == "discuss" and d.get("chosen") == "note"):
        return "note"
    # Recorded before notes existed: a remark about Flow with nothing about the product to see.
    if source == "recorded" and not d.get("_given_kind") and not d.get("about") and d.get("expect_given") is None \
            and NAMES_FLOW.search(str(d.get("question") or "")):
        return "note"
    return "choice"


def roles(decisions, status):
    """Sets each decision's `role`, and `chosen_by: "author"` on a review's walkthrough choices (the PR author's, as
    Flow read the code). A note is about the work, never something to see running: it takes `kind: process`."""
    keys = finding_keys(status)
    review = (status or {}).get("kind") == "review" or ((status or {}).get("task") or {}).get("kind") == "review"
    for d in decisions:
        d["role"] = role_of(d, keys)
        if d["role"] == "note":
            d["kind"] = "process"
            d["settles"] = None
        if review and d.get("source") == "walkthrough":
            d["chosen_by"] = "author"
        d.pop("_given_kind", None)
    return decisions


def weightless(d):
    """A note or a fault: kept, never weighed against other decisions (the conflict check, decided before, the feed).
    A decision stored before roles counts as a note when it is about the work."""
    role = d.get("role")
    return role in ("note", "fault") if role else d.get("kind") == "process"
