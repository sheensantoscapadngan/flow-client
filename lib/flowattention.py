"""Decisions by what needs attention (`record.attention`, app/docs/shapes-decisions.md): every decision is stored, but
only what needs the person is listed.

Each decision gets a `role` from the fields the record holds (`roles`, called at the end of lib/flowrecord.py
build_decisions): a call on a finding lives with its finding, a fault phrased as a choice is the fault it restates, an
answer to a walkthrough risk or point is answered in place, and a note about the work or about Flow is a note. Only
the rest are choices.

Stdlib only, no model and no network: the one judgement the model gives (the second-look pass) is read from the
answers kept in the task folder.
"""
import hashlib
import json
import math
import os
import re
from pathlib import Path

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
    if source == "recorded" and (fr.ANSWER_SUBJECT.match(subject) or fr.is_change_choice(d)):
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


# ---------------------------------------------------------------------------------------------- one decision, one entry

CHECKS = "record-checks"
SAME_FILE = "same-decisions.json"
SAME = ("decision", "disagree", "different")
# The person's answers, and Flow's restatements of what was built.
ANSWERED = ("plan", "recorded", "discuss")
FLOWS = ("walkthrough", "deviation")
MEMBER = ("id", "source", "ref", "question", "options", "chosen", "why", "precedent")


def input_key(given):
    """The key a pass's answer for one input is kept under: the input, hashed, so a reworded input is asked again."""
    return hashlib.sha256(json.dumps(given, sort_keys=True, default=str).encode()).hexdigest()[:16]


def kept(task_dir, name):
    """A pass's kept answers ({input key: answer}), {} for none. An empty answer is an input the pass was asked and
    left out: it has no answer, and it is not asked again until it changes."""
    try:
        data = json.loads((Path(task_dir) / CHECKS / name).read_text())
    except (OSError, ValueError, TypeError):
        return {}
    return {k: v for k, v in data.items() if isinstance(v, dict)} if isinstance(data, dict) else {}


def keep(task_dir, name, found, asked=()):
    """Adds a pass's answers ({input key: answer}) to what is kept, and marks each input it was asked (`asked`: input
    keys) and left out as asked, so the same input is never asked twice, answered or not."""
    data = kept(task_dir, name)
    new = dict({k: {} for k in asked if k not in data}, **(found or {}))
    if new:
        data.update(new)
        fr.write_json(Path(task_dir) / CHECKS / name, data)


# Where a card's decisions come from, in its task folder: when one changed since the passes last looked (`asked`),
# they may have something new to answer (`pending`).
SOURCES = ("plan.md", "deviations.md", "discuss-notes.md", "triage-notes.md", "walkthrough.json", fr.RECORD_FILE,
           "test-report.md", "test-record.json")
ASKED_STAMP = "decisions-asked"


def pending(task_dir):
    """Whether the decisions' passes may have something to answer: a source of the card's decisions changed since
    they last looked. Cheap (file times only), for deciding to start `flow record --plain`."""
    folder = Path(task_dir)
    try:
        since = (folder / CHECKS / ASKED_STAMP).stat().st_mtime
    except OSError:
        since = 0
    for name in SOURCES:
        try:
            if (folder / name).stat().st_mtime > since:
                return True
        except OSError:
            continue
    return False


def asked(task_dir, at):
    """Marks the decisions' passes as having looked at the card's decisions as they were at `at` (a time), so a
    change made while they ran is looked at next time."""
    stamp = Path(task_dir) / CHECKS / ASKED_STAMP
    stamp.parent.mkdir(parents=True, exist_ok=True)
    stamp.touch()
    os.utime(stamp, (at, at))


def by_person(d):
    return d.get("source") in ANSWERED and d.get("who") in PERSON


def code_files(d):
    return {re.sub(r":\d+(?:-\d+)?$", "", r) for r in d.get("code") or []}


def side(id, question, chosen, why="", by="flow", about=(), code=()):
    """One decision as the same-decisions pass reads it (skills/same-finding, Decisions mode)."""
    return {"id": id, "question": question or "", "chosen": chosen or "", "why": why or "", "by": by,
            "about": list(about), "code": list(code)}


def pair_input(a, b, known):
    """What the same-decisions pass reads of a pair of decisions: each side's question, answer, why, who made it,
    what it is about and where its code is. `id` names the pair in Flow; the pass gets `a` and `b`."""
    def of(d):
        return side(d["id"], d.get("question"), d.get("chosen"), d.get("why"),
                    "person" if by_person(d) else "author" if d.get("chosen_by") == "author" else "flow",
                    [known[x]["statement"] for x in d.get("about") or [] if x in known and known[x].get("statement")],
                    d.get("code") or [])
    return {"id": "%s|%s" % (a["id"], b["id"]), "a": of(a), "b": of(b)}


def answered_again(decisions, by_id):
    """The person answered a question again: a recorded decision on the question an earlier one asked, in the same
    words (lib/flowcarry.py's decision kind: tier b on the question, design.md "Answered once"; a risk answered
    again), or one its conflict check found answers that one again (`replaces`, skills/check-decision). Each earlier
    one is superseded by it, so a conflict the earlier one stood in no longer stands (settled_conflicts). Never the
    answer to another item the person was asked about, whatever the check says (lib/flowrecord.py same_item): each
    answer to an item stands until that item is answered again. Never a later decision, nor one already superseded, nor,
    by words alone, a row of Flow's the answer goes against: that row says how the code goes, and the conflict stays
    until the code follows the answer (fold_same)."""
    asked = {}
    for d in decisions:
        q = flowcarry.same_words(d.get("question"))
        earlier = [by_id[r] for r in d.get("replaces") or [] if r in by_id and fr.same_item(d, by_id[r])]
        e = asked.get(q)
        # Every change asked with Change what's built shares one question ("What should be different?", or an older
        # Flow's "What should it do differently?"), each its own fix (bin/flow sync_change_fixes): one replaces another
        # only by its subject, `supersedes` or `replaces`, or when it says the same (chosen in the same words), never by
        # the shared question alone. A decision about the product recorded after the build on a question of its own
        # answers that question again as any other does: the newest wins, and its fix with it.
        shared = e is not None and fr.is_change_question(d.get("question")) \
            and flowcarry.same_words(e.get("chosen")) != flowcarry.same_words(d.get("chosen"))
        against = e is not None and e.get("source") in FLOWS and e["id"] in (d.get("conflicts") or [])
        if d["source"] == "recorded" and e is not None and not shared and not against and fr.same_item(d, e) \
                and (flowcarry.pair("decision", e, d) or {}).get("tier") == flowcarry.CARRIED:
            earlier.append(e)
        for e in earlier:
            if e is d or e["superseded_by"] or d["superseded_by"] == e["id"] \
                    or (e.get("at") and d.get("at") and str(e["at"]) > str(d["at"])):
                continue
            e["superseded_by"] = d["id"]
            d["supersedes"] = d["supersedes"] or e["id"]
        if q:
            asked[q] = d


def restated(answers, flows):
    """Flow's restatements of the person's answers by rare shared words: {id(flow choice): answer}, only where each is
    the other's clear best (when two come close, the pairs of words they share tell them apart; when that does not,
    nothing), so a decision never takes another choice's reason."""
    if not answers or not flows:
        return {}
    n = len(answers) + len(flows)

    def table(pairs):
        text = {id(d): fr.fact_stems(" ".join(str(x) for x in [d.get("question"), d.get("chosen"),
                                                                d.get("recommended"), d.get("why")]
                                              + list(d.get("options") or []) if x), pairs)
                for d in answers + flows}
        df = {}
        for stems in text.values():
            for w in stems:
                df[w] = df.get(w, 0) + 1
        return text, df
    tables = {False: table(False), True: table(True)}

    def score(a, b, pairs=False):
        text, df = tables[pairs]
        return sum(math.log(float(n) / df[w]) for w in text[id(a)] & text[id(b)] if not pairs or " " in w)

    def best(a, among, ratio=0.8):
        top = max(score(a, x) for x in among)
        if top < 1.5:
            return None
        close = [x for x in among if score(a, x) >= top * ratio]
        if len(close) > 1:
            by_pair = {id(x): score(a, x, True) for x in close}
            top = max(by_pair.values())
            close = [x for x in close if top > 0 and by_pair[id(x)] >= top * ratio]
        return close[0] if len(close) == 1 else None
    out = {}
    for w in flows:
        p = best(w, answers)
        if p is not None and best(p, flows) is w:
            out[id(w)] = p
    return out


def fold_same(decisions, known, verdicts=None, asks=None):
    """One decision, one entry (app/docs/shapes-decisions.md, "The same-decisions pass"): the same decision from
    several sources (a plan answer, the walkthrough's restatement of it, a chat that says it again) is folded into one,
    by links first, then words, then the same-decisions pass's kept answers (`verdicts`, {input key: {same, why}}).
    A pair only the pass can tell apart is added to `asks["same_decisions"]` when it has no answer yet.

    Within a group, the lead is the newest of the person's answers, else the earliest of Flow's; Flow's members go to
    the lead's `also` and leave the list, the person's older answers are superseded by the lead. Two that disagree are
    a conflict on the newer one, and never one decision, whatever else would fold them: a pair the pass says
    disagrees, a walkthrough row that names a decision it goes against, and a row of Flow's whose question the person
    answered in the same words the other way (Flow's row says how the code goes, so the change does not follow the
    person's answer). Returns the list without the folded members. Runs on the decisions with their newest-wins links
    set."""
    cands = [d for d in decisions if d.get("role") == "choice" and d.get("chosen") and not d.get("superseded_by")
             and not d.get("_fault")]
    parent = {d["id"]: d["id"] for d in cands}
    # Each its own, however alike: the person's answers to two different items they were asked about (the plan's
    # questions; lib/flowrecord.py same_item), and two places where the build left the plan (each is one it chose, and
    # every one's answer is the word "deviated").
    apart = {frozenset((a["id"], b["id"])) for i, a in enumerate(cands) for b in cands[i + 1:]
             if a.get("source") == b.get("source") == "deviation"
             or by_person(a) and by_person(b) and not fr.same_item(a, b) and not fr.same_item(b, a)}

    def find(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    def union(a, b):
        ra, rb = find(a["id"]), find(b["id"])
        if ra == rb:
            return
        left, right = [d["id"] for d in cands if find(d["id"]) == ra], [d["id"] for d in cands if find(d["id"]) == rb]
        if not any(frozenset((x, y)) in apart for x in left for y in right):
            parent[ra] = rb

    def disagree(a, b, why):
        apart.add(frozenset((a["id"], b["id"])))
        newer, older = (a, b) if (str(a.get("at") or ""), decisions.index(a)) >= (str(b.get("at") or ""),
                                                                              decisions.index(b)) else (b, a)
        if older["id"] in newer["conflicts"] or newer["id"] in older["conflicts"]:
            return
        newer["conflicts"].append(older["id"])
        newer["conflict_details"].append({"id": older["id"], "card": None, "card_title": None,
                                          "question": older.get("question"), "chosen": older.get("chosen"),
                                          "at": older.get("at"), "why": fr.clip(why or "", 400)})
    # 1. Links: a walkthrough row says which of the person's decisions it restates, or goes against.
    named = {d["subject"]: d for d in cands if d.get("subject")}
    named.update({d["id"]: d for d in cands})
    for d in cands:
        other = named.get(d["_settles"]) if d.get("_settles") else None
        if other is not None and other is not d:
            union(d, other)
        other = named.get(d["_against"]) if d.get("_against") else None
        if other is not None and other is not d:
            disagree(d, other, "The walkthrough says the code goes the other way.")
    # The person answered a question of Flow's in its own words, the other way (lib/flowcarry.py build_choice_agrees):
    # Flow's row says how the code goes, so the two disagree.
    for a in [d for d in cands if by_person(d)]:
        q = flowcarry.same_words(a.get("question"))
        for b in [d for d in cands if d.get("source") in FLOWS]:
            if len(q) >= 8 and q == flowcarry.same_words(b.get("question")) and find(a["id"]) != find(b["id"]) \
                    and not flowcarry.build_choice_agrees(b, a, {}):
                disagree(a, b, "The walkthrough says the code goes the other way." if b["source"] == "walkthrough"
                         else "The build went the other way.")
    # 2. Words: alike words about the same behaviour that chose the same (lib/flowcarry.py build_choice), and Flow's
    # restatement of the person's answer by rare shared words.
    for i, a in enumerate(cands):
        for b in cands[i + 1:]:
            if find(a["id"]) != find(b["id"]) and \
                    (flowcarry.pair("build_choice", a, b) or {}).get("tier") == flowcarry.CARRIED:
                union(a, b)
    answers, flows = [d for d in cands if by_person(d)], [d for d in cands if d.get("source") in FLOWS]
    found = restated(answers, flows)
    for w in flows:
        # Where the build left the plan is never the person's answer said again, whatever words they share.
        if id(w) in found and w["source"] != "deviation" and find(w["id"]) != find(found[id(w)]["id"]):
            union(w, found[id(w)])
    # 3. The pass: pairs from two sources the links and words leave apart, about the same behaviour or code.
    for i, a in enumerate(cands):
        for b in cands[i + 1:]:
            if find(a["id"]) == find(b["id"]) or frozenset((a["id"], b["id"])) in apart \
                    or a.get("source") == b.get("source") or not (
                    set(a.get("about") or []) & set(b.get("about") or []) or code_files(a) & code_files(b)):
                continue
            given = pair_input(a, b, known)
            v = (verdicts or {}).get(input_key(given))
            if v is None:
                if asks is not None and {"given": given} not in asks.setdefault("same_decisions", []):
                    asks["same_decisions"].append({"given": given})
            elif v.get("same") == "decision":
                union(a, b)
            elif v.get("same") == "disagree":
                disagree(a, b, v.get("why"))
    groups = {}
    for d in cands:
        groups.setdefault(find(d["id"]), []).append(d)
    gone = set()
    for members in groups.values():
        if len(members) < 2:
            continue
        people = [d for d in members if by_person(d)]
        lead = max(people, key=lambda d: (str(d.get("at") or ""), decisions.index(d))) if people else \
            min(members, key=decisions.index)
        for m in members:
            if m is lead:
                continue
            if by_person(m):
                if not m["superseded_by"]:
                    m["superseded_by"] = lead["id"]
                    lead["supersedes"] = lead["supersedes"] or m["id"]
                continue
            lead["sources"] = list(dict.fromkeys((lead.get("sources") or [lead["source"]]) + [m["source"]]))
            lead.setdefault("also", []).append(dict({k: m.get(k) for k in MEMBER}, role="same_as",
                                                    same_as=lead["id"]))
            lead["about"] = list(dict.fromkeys((lead.get("about") or []) + (m.get("about") or [])))
            lead["code"] = list(dict.fromkeys((lead.get("code") or []) + (m.get("code") or [])))[:5]
            # Why the build left the plan is no reason for the person's answer.
            if not lead.get("why") and m.get("why") and not (by_person(lead) and m.get("source") == "deviation"):
                lead["why"] = m["why"]
                if by_person(lead):
                    # The person gave no reason: the one shown is Flow's, and never said to be theirs.
                    lead["why_by"] = "flow"
            gone.add(m["id"])
    out = [d for d in decisions if d["id"] not in gone]
    # Last, the person answering again: what is left of a question they asked again is superseded by the newer answer
    # (one Flow restated in the same words is folded above, so a different answer on Flow's question replaces it).
    answered_again(out, {d["id"]: d for d in out})
    return out


def choice_input(c, f):
    """What the same-decisions pass reads of a walkthrough choice and a finding it may restate: both as decisions
    Flow made, the finding's question its title and its answer its problem, so one question settles both ways."""
    ref = flowcarry.choice_ref(c)
    where = ["%s:%s" % ref] if ref else []
    at = ["%s:%s" % (f["file"], f["line"])] if f.get("file") and f.get("line") else [f["file"]] if f.get("file") else []
    return {"id": "%s|%s" % (c["id"], f["key"]),
            "a": side(c["id"], c.get("title"), c.get("detail"), code=where),
            "b": side(f["key"], f.get("title"), f.get("problem"), code=at)}


# What an answer to a risk, a point or a fault does: act on it (fix it, raise it, comment on it), or leave it.
ACTS = ("Fix it first", "Raise it", "Comment on it")


def problem_input(a, b):
    """What the same-decisions pass reads of two problems the person is asked about, at least one a fault, as decisions
    Flow made (choice_input): always in one order, so an answer never makes it a new pair."""
    a, b = sorted((a, b), key=lambda x: x["id"])
    of = lambda x: side(x["id"], x.get("title"), x.get("detail"), code=x.get("refs") or ())  # noqa: E731
    return {"id": "%s|%s" % (a["id"], b["id"]), "a": of(a), "b": of(b)}


def answered_as_one(decisions):
    """The pairs of items one answer's check said another's answers again (`replaces`), as {frozenset of two keys}:
    neither takes the other's place (lib/flowrecord.py same_item), and it is a sign that the two are one problem."""
    by_id = {d["id"]: d for d in decisions}
    pairs = {frozenset((fr.item_of(d), fr.item_of(by_id[r]))) for d in decisions for r in d.get("replaces") or []
             if r in by_id and fr.item_of(d) and fr.item_of(by_id[r])}
    return {p for p in pairs if len(p) == 2}


def fold_problems(off_page, listed, cards, decisions, verdicts=None, asks=None):
    """The faults the page does not show (`off_page`), with the walkthrough's risks and points the person is asked about
    (`listed`, their standing in `cards`), each problem once: place_choices' rule, for a fault beside another item of
    its kind. A fault that restates another, or a risk or a point, goes under it (`fault_of`), and a risk or point that
    restates a fault already answered goes under that fault (`under: {choice: "fault:..."}`), so one answer settles
    both. The lead says what else it covers (`choices`: [{id, kind, title}], as a finding's row does).

    Two are one problem when the same-decisions pass said so (every such pair is asked of it, and its answer stands over
    the rest); until it has answered, when they read alike at one place, or in the same words (lib/flowcarry.py
    `problem`), or when both are answered and one answer's check said it answers the other again. Two the person
    answered differently are never one: each keeps its row and its answer, and neither is asked again.

    The lead is the item the person answered, else one whose row covered it (`covers`), else a risk, a point, a fault,
    in the walkthrough's order. An item joins a lead it restates itself, never one through another."""
    said, one = fr.answers_now(decisions), answered_as_one(decisions)
    items = [dict(c, refs=[c["ref"]] if c.get("ref") else [], answer=cards[c["id"]].get("carried"))
             for c in listed or () if c["id"] in cards and (c.get("stake") or c.get("kind") == "raise")]
    items += [dict(o, id=o["key"], kind="fault", answer=said.get(o["key"])) for o in off_page if o["fault_of"] is None]

    covered = {(d["id"], c["id"]) for d in decisions for c in d.get("covers") or []}

    def rank(x):
        return 2 if not x["answer"] else 1 if (x["answer"]["id"], x["id"]) in covered else 0

    def restates(a, b):
        if "fault" not in (a["kind"], b["kind"]):
            return False  # a point beside a risk: place_choices
        both = bool(a["answer"] and b["answer"])
        if both and (a["answer"]["chosen"] in ACTS) != (b["answer"]["chosen"] in ACTS):
            return False
        given = problem_input(a, b)
        v = (verdicts or {}).get(input_key(given))
        if v is None and asks is not None and {"given": given} not in asks.setdefault("same_decisions", []):
            asks["same_decisions"].append({"given": given})
        if v and v.get("same"):
            return v["same"] == "decision"
        return (both and frozenset((a["id"], b["id"])) in one) or \
            (flowcarry.pair("problem", a, b) or {}).get("tier") == flowcarry.CARRIED

    leads, off = [], {o["key"]: o for o in off_page}
    for x in sorted(items, key=rank):
        lead = next((g for g in leads if restates(g, x)), None)
        if lead is None:
            leads.append(x)
        elif x["kind"] == "fault":
            off[x["id"]]["fault_of"] = lead["id"]
        else:
            cards[x["id"]]["under"] = {"choice": lead["id"]}
    # What each lead covers, a fault placed under a point by its place in the code too.
    known = {x["id"]: x for x in items}
    for x in items + [dict(o, id=o["key"], kind="fault") for o in off_page if o["key"] not in known]:
        of = off[x["id"]]["fault_of"] if x["kind"] == "fault" else (cards[x["id"]].get("under") or {}).get("choice")
        row = off.get(of) or cards.get(of)
        if row is not None:
            row.setdefault("choices", []).append({"id": x["id"], "kind": x["kind"], "title": x["title"]})


def place_choices(cards, findings=(), verdicts=None, asks=None):
    """Where each walkthrough choice that restates something else goes, by card id, by the same rule as fold_same. A
    fault the page does not show (kind `fault`) goes under a finding as a risk does, and beside the other choices is
    fold_problems':
    {"finding": key} for a risk or a point worth raising linked to a finding (it names the finding's key, or code at
    its place: lib/flowcarry.py choice_finding), or one that restates a finding; {"choice": id} for a point that
    restates a risk in alike words (lib/flowcarry.py `choice` kind), the risk leading.

    A choice restates a finding when the same-decisions pass said so, or, until it has answered, when its title is
    alike in words well past an offer to that finding's title or problem, and to no other as much (CHOICE_SIMILAR, the
    words tier): the person is never asked the same point twice while the pass runs. Every pair at one file or alike
    in words is asked of the pass (`asks["same_decisions"]`), and its answer stands over the words: `decision` places
    the choice, anything else takes it back out from under the finding."""
    findings = [f for f in findings or () if isinstance(f, dict) and f.get("key")]
    out = {}
    for c in cards:
        f = flowcarry.choice_finding(c, findings) if findings else None
        if f is not None:
            out[c["id"]] = {"finding": f["key"]}
            continue
        ref, same, unanswered, scored = flowcarry.choice_ref(c), [], [], []
        for f in findings:
            alike = max(flowcarry.similarity(c.get("title"), f.get("title")),
                        flowcarry.similarity(c.get("title"), f.get("problem")))
            scored.append((alike, f))
            if not ((ref and flowcarry.same_path(ref[0], f.get("file"))) or alike >= flowcarry.OFFER):
                continue
            given = choice_input(c, f)
            v = (verdicts or {}).get(input_key(given))
            if v is None:
                unanswered.append(f)
                if asks is not None and {"given": given} not in asks.setdefault("same_decisions", []):
                    asks["same_decisions"].append({"given": given})
            elif v.get("same") == "decision":
                same.append(f)
        # Words, while the pass has not answered for the best match: it alone, and well past an offer.
        scored.sort(key=lambda x: -x[0])
        if not same and scored and any(x is scored[0][1] for x in unanswered) \
                and scored[0][0] >= flowcarry.CHOICE_SIMILAR \
                and (len(scored) < 2 or scored[1][0] < scored[0][0]):
            same.append(scored[0][1])
        if len(same) == 1:
            out[c["id"]] = {"finding": same[0]["key"]}
    rest = [c for c in cards if c["id"] not in out]
    risks = [c for c in rest if c.get("kind") == "risk"]
    for c in [c for c in rest if c.get("kind") == "raise"]:
        lead = next((r for r in risks if (flowcarry.pair("choice", r, c) or {}).get("tier") == flowcarry.CARRIED),
                    None)
        if lead:
            out[c["id"]] = {"choice": lead["id"]}
    return out


def same_file(asks):
    """The file the same-decisions pass reads (skills/same-finding, Decisions mode), for the pairs asked (`asks`, the
    `same_decisions` slot's [{given}]): each decision once, and the pairs by their ids."""
    decisions = {}
    for a in asks:
        for s in (a["given"]["a"], a["given"]["b"]):
            decisions.setdefault(s["id"], s)
    return {"mode": "decisions", "decisions": list(decisions.values()),
            "pairs": [{"a": a["given"]["a"]["id"], "b": a["given"]["b"]["id"]} for a in asks]}


def parse_same(obj, asks):
    """{input key: {same, why}} from the same-decisions pass's answer, for the pairs it was asked (`asks`, the
    `same_decisions` slot's [{given}]): only a pair it was given counts (`a` and `b`, either way round), once, and
    only `same` as one of SAME."""
    if not isinstance(obj, dict):
        raise ValueError("the answer is not a JSON object")
    given = {}
    for a in asks or []:
        g = a.get("given") if isinstance(a, dict) else None
        if isinstance(g, dict):
            given[(g["a"]["id"], g["b"]["id"])] = given[(g["b"]["id"], g["a"]["id"])] = g
    out = {}
    for p in obj.get("pairs") if isinstance(obj.get("pairs"), list) else []:
        if not isinstance(p, dict) or (p.get("a"), p.get("b")) not in given or p.get("same") not in SAME:
            continue
        key = input_key(given[(p["a"], p["b"])])
        if key not in out:
            out[key] = {"same": p["same"], "why": fr.clip(p.get("why") or "", 400)}
    return out


# ---------------------------------------------------------------------------------------------- the model's one judgement

LOOK_FILE = "second-look.json"
# A fix-loop call that set a finding aside.
SET_ASIDE = ("deferred", "rejected", "out_of_scope")
FLAGS = ("sees", "costly", "contested")
EFFECT_MAX = 300


def look_input(d, known):
    """What the second-look pass reads of one choice made without the person (app/docs/shapes-decisions.md)."""
    deviation = d.get("source") == "deviation"
    others = [o for o in d.get("options") or [] if o != d.get("chosen")]
    return {"id": d["id"], "by": "author" if d.get("chosen_by") == "author" else "flow",
            "choice": (d.get("question") if deviation else d.get("chosen")) or "",
            "instead": None if deviation else (others[0] if others else None), "why": d.get("why") or "",
            "about": [known[x]["statement"] for x in d.get("about") or [] if x in known and known[x].get("statement")],
            "code": list(d.get("code") or []), "precedent": d.get("precedent") or None, "kind": d.get("kind")}


def parse_look(obj, asks):
    """{input key: {sees, costly, contested, effect}} from the second-look pass's answer, for the choices it was asked
    (`asks`, the `second_look` slot's [{given}]): only an id it was given counts, once; each flag is yes only when it
    says true; `effect` is kept as plain words, or left out. Anything else in the answer changes nothing."""
    if not isinstance(obj, dict):
        raise ValueError("the answer is not a JSON object")
    given = {a["given"]["id"]: a["given"] for a in asks or [] if isinstance(a, dict) and isinstance(a.get("given"), dict)}
    out = {}
    for c in obj.get("choices") if isinstance(obj.get("choices"), list) else []:
        if not isinstance(c, dict) or c.get("id") not in given:
            continue
        key = input_key(given[c["id"]])
        if key in out:
            continue
        effect = fr.clip(c.get("effect"), EFFECT_MAX) if isinstance(c.get("effect"), str) else ""
        out[key] = dict({f: c.get(f) is True for f in FLAGS}, effect=effect if flowwriting_plain(effect) else "")
    return out


def flowwriting_plain(text):
    if not text:
        return False
    import flowwriting
    return flowwriting.says_plainly(text)


def surfaces(v):
    """The rule, in code: a different answer would change what someone sees, or undoing it is costly and contested."""
    return bool(v.get("sees") or (v.get("costly") and v.get("contested")))


# ---------------------------------------------------------------------------------------------- the three groups

def places(status, page):
    """Where the card's known faults are: each confirmed finding's place ({file, line, key}) and each Doesn't work
    row's causes ({file, line, row})."""
    import flowpage
    found = [{"file": f.get("file"), "line": f.get("line"), "key": f["key"]}
             for f in ((status or {}).get("findings") or {}).get("open") or []
             if isinstance(f, dict) and f.get("key") and f.get("file") and flowpage.checked(f)]
    rows = [dict(c, row=r["key"]) for r in (page or {}).get("broken") or [] for c in r.get("cause") or []]
    return found, rows


def at_place(refs, spots, near=False):
    """The one of `spots` at the place of one of `refs` ("path:line"), the nearest line first, then in the order given;
    None when none is. With `near`, only one within a few lines of the same file (lib/flowcarry.py CHOICE_LINES, as a
    walkthrough choice names a finding's code); else the page's one place (lib/flowpage.py same_place: within
    PLACE_LINES)."""
    import flowpage
    hits = []
    for r in refs or ():
        p = flowpage.place_of([r])
        if not p:
            continue
        for i, s in enumerate(spots):
            far = abs(p["line"] - s["line"]) if isinstance(s.get("line"), int) else None
            if (far is not None and far <= flowcarry.CHOICE_LINES and flowcarry.same_path(p["file"], s.get("file"))) \
                    if near else flowpage.same_place(p, s):
                hits.append((flowpage.PLACE_LINES if far is None else far, i, s))
    return min(hits, key=lambda h: h[:2])[2] if hits else None


def raise_spots(walk):
    """The walkthrough's points worth raising, as places ({file, line, key})."""
    import flowpage
    out = []
    for c in fr.walk_choices(walk) or []:
        p = flowpage.place_of([c.get("ref")]) if c.get("kind") == "raise" and c.get("key") else None
        if p:
            out.append(dict(p, key=c["key"]))
    return out


def faults(decisions, behaviours, status, page, walk):
    """Marks each walkthrough or deviation choice that is a fault phrased as a choice (`role: fault`), and lists the
    faults no failure showed (`off_page`), each with what it restates (`fault_of`): a confirmed finding at its place, a
    Doesn't work row, a point worth raising at its place, or nothing, when it reaches the person as an item of its
    own (`fault:<id>`, bin/flow open_from_record). Returns (faults, off_page)."""
    found, rows = places(status, page)
    raises = raise_spots(walk)
    by_item = {b["id"]: b for b in behaviours}
    on_page = {i: r["key"] for r in (page or {}).get("broken") or [] for i in r.get("items") or []}

    def home(refs, raised=True, near=False):
        """What is at the place of `refs`: a confirmed finding or a Doesn't work row, or (`raised`) a point worth
        raising; the nearest wins. `near`: only a few lines away (at_place)."""
        hit = at_place(refs, found + rows + (raises if raised else []), near)
        return (hit.get("key") or hit.get("row")) if hit else None
    off = []
    for bid, b in by_item.items():
        if b.get("fault") and bid not in on_page:
            # Its statement says what goes wrong, in a user's words: nothing more to add.
            off.append({"key": "fault:%s" % bid, "item": bid, "title": fr.clip(b.get("statement"), 300), "detail": None,
                        "refs": list(b.get("code") or []),
                        "fault_of": home(b.get("code"), near=True) or home(b.get("code"))})
    off_by_item = {o["item"]: o for o in off}
    out = []
    for d in decisions:
        if d.get("status") != "current" or d.get("role") != "choice" or d.get("source") not in FLOWS:
            continue
        about = [a for a in d.get("about") or [] if a in by_item]
        # A choice is a fault when its row says so, when its code is where a known fault is (a few lines from a
        # confirmed finding or a failure's cause, nearer than the page's one place, so a real choice beside a fault
        # stays a choice), or when it is only about faults.
        place = home(d.get("code"), raised=False, near=True)
        only_faults = bool(about) and all(by_item[a].get("fault") for a in about)
        if not (d.get("_fault") or place or only_faults):
            continue
        d["role"] = "fault"
        of = home(d.get("code"), near=True) or next(
            (on_page[a] for a in about if a in on_page and by_item[a].get("fault")), None) or next(
            (off_by_item[a]["fault_of"] or off_by_item[a]["key"] for a in about if a in off_by_item), None) or \
            home(d.get("code"))
        if of is None:
            item = d["id"].split(":", 1)[-1]
            # What goes wrong: the code takes this answer where the other one was the working one.
            instead = next((o for o in d.get("options") or [] if o and o != d.get("chosen")), None)
            off.append({"key": "fault:%s" % item, "item": item, "title": fr.clip(d.get("chosen") or d.get("question"),
                                                                                 300),
                        "detail": fr.clip("The code does this instead of %s." % instead.rstrip("."), 300)
                        if instead else None,
                        "refs": list(d.get("code") or []), "fault_of": None})
            of = off[-1]["key"]
        out.append({"id": d["id"], "fault_of": of})
    return out, off


def severity_of(status):
    """{finding key: severity} from the status's findings and the fix loop's ledger."""
    out = {}
    for f in ((status or {}).get("findings") or {}).get("open") or []:
        if isinstance(f, dict) and f.get("key"):
            out[f["key"]] = f.get("severity")
    for e in (((status or {}).get("run") or {}).get("loop") or {}).get("ledger") or []:
        if isinstance(e, dict) and e.get("key"):
            out.setdefault(e["key"], e.get("severity"))
    return out


def where(d, page):
    """Where a decision applies: the page's rows and never-seen lines about what it is about, and its code."""
    about = set(d.get("about") or [])
    rows = [r["key"] for r in (page or {}).get("working", []) + (page or {}).get("broken", [])
            if about & set(r.get("items") or []) or d["id"] in (r.get("decisions") or [])]
    rows += [u["key"] for u in ((page or {}).get("unseen") or {}).get("items") or [] if about & set(u.get("items") or [])]
    return {"rows": rows, "code": list(d.get("code") or [])}


def build(task_dir, record, status, walk, behaviours, asks=None):
    """`record.attention` (app/docs/shapes-decisions.md): faults placed, Keep it and Fine as is applied, the second-look
    verdicts read, and every current decision in one place. `asks`, when a dict, gathers the choices the second-look
    pass has no verdict for yet (`second_look`)."""
    decisions = record["decisions"]
    page = record.get("page") or {}
    known = {b["id"]: b for b in behaviours}
    fault_list, off_page = faults(decisions, behaviours, status, page, walk)
    accepted = {a["id"]: a for a in fr.own(task_dir)["accepted"]}
    verdicts, pairs = kept(task_dir, LOOK_FILE), kept(task_dir, SAME_FILE)
    for d in decisions:
        a = accepted.get(d["id"])
        if a and d.get("status") == "current" and a["key"] == fr.decision_key(d):
            d["accepted"] = {"at": a.get("at"), "key": a["key"]}
    claimed = set(page.get("claimed_findings") or [])
    against = {i for r in page.get("broken") or [] for i in r.get("against") or []}
    current = [d for d in decisions if d.get("status") == "current"]
    severity = severity_of(status)
    look, listed = [], set()

    def add(d, why, **extra):
        if d["id"] not in listed:
            listed.add(d["id"])
            look.append(dict({"id": d["id"], "why": why, "judged": True, "where": where(d, page)}, **extra))
    # W1: the running app goes against it, and no Doesn't work row shows that already.
    for d in current:
        if d.get("role") == "choice" and fr.reliably_not_followed(d) and d["id"] not in against:
            add(d, "not_followed")
    # W2: a conflict still standing, once, on its lead decision.
    by_id = {d["id"]: d for d in decisions}
    sides = set()
    for group in fr.conflict_groups(decisions):
        lead = by_id.get(group[0]["decision"])
        if lead is not None and lead.get("role") not in ("note", "fault"):
            others = [x for x in dict.fromkeys(i for g in group for i in (g["decision"], g["with"])) if x != lead["id"]]
            if lead["id"] not in listed:
                add(lead, "conflict", **{"with": others})
                sides.update(others)
    # The other side of a conflict is shown in it, so nowhere else (a made choice, or the rest).
    listed |= sides
    # W3: chosen without the person, not kept as it is, and a different answer would matter (the model's one
    # judgement); with no verdict yet, a choice about what people see is shown, marked not judged.
    for d in current:
        if d.get("role") != "choice" or d.get("who") != "claude" or d.get("accepted") or d["id"] in listed:
            continue
        given = look_input(d, known)
        v = verdicts.get(input_key(given))
        if v:
            d["judged"] = {f: bool(v.get(f)) for f in FLAGS}
            d["judged"]["effect"] = v.get("effect") or ""
            if surfaces(v):
                add(d, "unasked", effect=v.get("effect") or "")
            continue
        if v is None and asks is not None and {"given": given} not in asks.setdefault("second_look", []):
            asks["second_look"].append({"given": given})
        if d.get("kind") == "behaviour":
            add(d, "unasked", judged=False)
    # W3': the fix loop set a serious finding aside.
    for d in current:
        if d.get("source") == "review_fix_loop" and d.get("chosen") in SET_ASIDE \
                and severity.get(d.get("subject")) == "high":
            add(d, "set_aside")
    # The rest, less what a Doesn't work row goes against: that decision is on its row, in one place.
    rest = [d for d in current if d.get("role") in ("choice", "answer") and d["id"] not in listed
            and d["id"] not in against]
    # A fault the page does not show needs the person until they answer it: the risk or the point worth raising it is
    # under, else the fault itself (its key is the subject of their answer).
    said = fr.answers_now(decisions)
    choices = (record.get("choices") or {}).get("cards") or {}
    fold_problems(off_page, fr.walk_choices(walk) if choices else (), choices, decisions, pairs, asks)
    asked_as = lambda f: str(f.get("fault_of") or "").startswith(("raise:", "risk:"))  # noqa: E731
    forced = {f["fault_of"] for f in fault_list if asked_as(f)} | {
        o["fault_of"] for o in off_page if asked_as(o) and o["key"] not in said}
    settled = {k for k in forced if (choices[k].get("carried") or choices[k].get("under") if k in choices else k in said)}
    needs = [d["id"] for d in decisions if d.get("status") == "open" and d["id"] not in claimed] + \
        [o["key"] for o in off_page if o["fault_of"] is None and o["key"] not in said] + sorted(forced - settled)
    # One place: what the person must answer is only under what needs them.
    look = [x for x in look if x["id"] not in needs]
    out = {"v": V, "needs": needs, "look": look,
           "rest": {"count": len(rest), "ids": [d["id"] for d in rest],
                    "unseen": sum(1 for d in rest if (d.get("followed") or {}).get("state") in ("unchecked", "stale"))},
           "notes": [d["id"] for d in current if d.get("role") == "note"],
           "faults": fault_list, "off_page": off_page,
           "from": {"verdicts": input_key(sorted(verdicts)) if verdicts else None,
                    "pairs": input_key(sorted(pairs)) if pairs else None}}
    record["summary"]["attention"] = {"look": len(look), "rest": out["rest"]["count"], "unseen": out["rest"]["unseen"]}
    return out


def one_place(record, items):
    """Puts `record.attention` in step with the card's open list (`items`, bin/flow open_from_record): what waits on
    the person's answer on Decisions is `needs`, and only there, so `look` drops each of those (a conflict by the
    decision it is on). The open list knows what the record cannot (a finding the person still has to decide, a
    conflict's stop), so it has the last word."""
    att = (record or {}).get("attention")
    if not isinstance(att, dict):
        return
    waiting = [i for i in items if i.get("needs") and i.get("tab") == "decisions"]
    answer = {i["key"] for i in waiting} | {i.get("decision") for i in waiting if i.get("kind") == "conflict"}
    att["needs"] = [i["key"] for i in waiting]
    att["look"] = [x for x in att["look"] if x["id"] not in answer]
    if isinstance((record.get("summary") or {}).get("attention"), dict):
        record["summary"]["attention"]["look"] = len(att["look"])


def strip(decisions):
    """Drops what the build kept only for itself (`_fault`, `_settles`, `_against`)."""
    for d in decisions:
        for k in [k for k in d if k.startswith("_")]:
            del d[k]


# Why a decision is worth a second look, as `flow record --attention` says it.
WHY = {"not_followed": "the running app does something else", "conflict": "it disagrees with another decision",
       "unasked": "made without you, and a different answer would matter", "set_aside": "a serious finding set aside"}


def text(record, items=()):
    """The card's decisions by what needs the person, in plain lines, for `flow record --attention`: no ids. `items`:
    the card's open list, whose titles name what needs the person."""
    att = (record or {}).get("attention")
    if not isinstance(att, dict):
        return "No decisions view yet: the record has none."
    by_id = {d["id"]: d for d in record.get("decisions") or []}
    off = {o["key"]: o for o in att.get("off_page") or []}
    titled = {i["key"]: i["title"] for i in items if isinstance(i, dict) and i.get("key") and i.get("title")}

    def said(i):
        if i in titled:
            return titled[i]
        d = by_id.get(i)
        if d is not None:
            return "%s: %s" % (d.get("question") or "", d["chosen"]) if d.get("chosen") else d.get("question") or ""
        if i in off:
            return off[i]["title"]
        return "%s: %s" % ("A risk to decide" if i.startswith("risk:") else "A point worth raising",
                           "; ".join(o["title"] for o in off.values() if o.get("fault_of") == i))
    lines = ["Needs you (%d)" % len(att["needs"])] + ["  - %s" % said(i) for i in att["needs"]]
    lines += ["", "Worth a second look (%d)" % len(att["look"])]
    for x in att["look"]:
        lines.append("  - %s" % said(x["id"]))
        lines.append("      Why: %s%s" % (WHY.get(x["why"], x["why"]), "" if x.get("judged", True) else
                                          " (not judged yet: it is about what people see)"))
        if x.get("effect"):
            lines.append("      %s" % x["effect"])
    rest = att["rest"]
    lines += ["", "Decided, nothing wrong (%d%s)" % (rest["count"], ", %d not seen running yet" % rest["unseen"]
                                                    if rest["unseen"] else "")]
    lines += ["  - %s" % said(i) for i in rest["ids"]]
    if att["notes"]:
        lines += ["", "Notes about the work (%d)" % len(att["notes"])] + ["  - %s" % said(i) for i in att["notes"]]
    if att["off_page"]:
        lines += ["", "Faults the Behavior page does not show (%d)" % len(att["off_page"])]
        # Needs you only while it is unanswered (its key, or that of the item it is under, is in `needs`).
        def of(o):
            lead = o["fault_of"]
            if lead in off:
                return "the same problem as \u201c%s\u201d: %s" % (off[lead]["title"], of(off[lead]))
            if lead is None or lead.startswith(("raise:", "risk:")):
                return "needs you" if (lead or o["key"]) in att["needs"] else "answered"
            return "shown on its Doesn't work row" if lead.startswith("problem:") else "shown with its finding"
        lines += ["  - %s (%s)" % (o["title"], of(o)) for o in att["off_page"]]
    return "\n".join(lines)
