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


def by_person(d):
    return d.get("source") in ANSWERED and d.get("who") in PERSON


def code_files(d):
    return {re.sub(r":\d+(?:-\d+)?$", "", r) for r in d.get("code") or []}


def pair_input(a, b, known):
    """What the same-decisions pass reads of a pair: each side's question, answer, why, what it is about and where its
    code is."""
    def side(d):
        return {"id": d["id"], "question": d.get("question") or "", "chosen": d.get("chosen") or "",
                "why": d.get("why") or "", "about": [known[x]["statement"] for x in d.get("about") or []
                                                      if x in known and known[x].get("statement")],
                "code": list(d.get("code") or [])}
    return {"id": "%s|%s" % (a["id"], b["id"]), "a": side(a), "b": side(b)}


def answered_again(decisions, by_id):
    """The person answered a question again: a recorded decision on the question an earlier one asked, in the same
    words (lib/flowcarry.py's decision kind: tier b on the question, design.md "Answered once"; a risk answered
    again), or one its conflict check found answers that one again (`replaces`, skills/check-decision). Each earlier
    one is superseded by it, so a conflict the earlier one stood in no longer stands (settled_conflicts). Never a
    later decision, nor one already superseded."""
    asked = {}
    for d in decisions:
        q = flowcarry.same_words(d.get("question"))
        earlier = [by_id[r] for r in d.get("replaces") or [] if r in by_id]
        e = asked.get(q)
        # Every change made after the build is asked on one shared question ("What should it do differently?"), each
        # its own fix (bin/flow sync_change_fixes): one replaces another only by its subject, `supersedes` or
        # `replaces`, or when it says the same (chosen in the same words), never by the shared question alone.
        shared = e is not None and (e.get("after_build") or d.get("after_build")) \
            and flowcarry.same_words(e.get("chosen")) != flowcarry.same_words(d.get("chosen"))
        if d["source"] == "recorded" and e is not None and not shared \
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
    the lead's `also` and leave the list, the person's older answers are superseded by the lead. A pair the pass says
    disagrees, and a walkthrough row that names a decision it goes against, is a conflict on the newer one. Returns
    the list without the folded members. Runs on the decisions with their newest-wins links set."""
    cands =[d for d in decisions if d.get("role") == "choice" and d.get("chosen") and not d.get("superseded_by")
             and not d.get("_fault")]
    parent = {d["id"]: d["id"] for d in cands}

    def find(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    def union(a, b):
        parent[find(a["id"])] = find(b["id"])

    def disagree(a, b, why):
        newer, older = (a, b) if (str(a.get("at") or ""), decisions.index(a)) >= (str(b.get("at") or ""),
                                                                              decisions.index(b)) else (b, a)
        if older["id"] in newer["conflicts"] or newer["id"] in older["conflicts"]:
            return
        newer["conflicts"].append(older["id"])
        newer["conflict_details"].append({"id": older["id"], "card": None, "card_title": None,
                                          "question": older.get("question"), "chosen": older.get("chosen"),
                                          "at": older.get("at"), "why": fr.clip(why or "", 400)})
    # 1. Links: a walkthrough row says which of the person's decisions it restates, or goes against.
    named = {d.get("subject"): d for d in cands}
    named.update({d["id"]: d for d in cands})
    for d in cands:
        other = named.get(d.get("_settles"))
        if other is not None and other is not d:
            union(d, other)
        other = named.get(d.get("_against"))
        if other is not None and other is not d:
            disagree(d, other, "The walkthrough says the code goes the other way.")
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
        if id(w) in found and find(w["id"]) != find(found[id(w)]["id"]):
            union(w, found[id(w)])
    # 3. The pass: pairs from two sources the links and words leave apart, about the same behaviour or code.
    for i, a in enumerate(cands):
        for b in cands[i + 1:]:
            if find(a["id"]) == find(b["id"]) or a.get("source") == b.get("source") or not (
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
            lead["why"] = lead.get("why") or m.get("why") or ""
            gone.add(m["id"])
    out = [d for d in decisions if d["id"] not in gone]
    # Last, the person answering again: what is left of a question they asked again is superseded by the newer answer
    # (one Flow restated in the same words is folded above, so a different answer on Flow's question replaces it).
    answered_again(out, {d["id"]: d for d in out})
    return out


def choice_input(c, f):
    """What the same-decisions pass reads of a walkthrough choice and a finding it may restate."""
    return {"id": "%s|%s" % (c["id"], f["key"]), "kind": "choice_finding",
            "a": {"id": c["id"], "title": c.get("title") or "", "detail": c.get("detail") or ""},
            "b": {"id": f["key"], "title": f.get("title") or "", "problem": f.get("problem") or ""}}


def place_choices(cards, findings=(), verdicts=None, asks=None):
    """Where each walkthrough choice that restates something else goes, by card id, by the same rule as fold_same:
    {"finding": key} for a risk or a point worth raising linked to a finding (it names the finding's key, or code at
    its place: lib/flowcarry.py choice_finding), or one the same-decisions pass said is that finding; {"choice": id}
    for a point that restates a risk in alike words (lib/flowcarry.py `choice` kind), the risk leading. Words alone
    never place a choice under a finding: a finding at the same file, or alike in words, is asked of the pass
    (`asks["same_decisions"]`), and until it answers the choice stays a card of its own."""
    findings = [f for f in findings or () if isinstance(f, dict) and f.get("key")]
    out = {}
    for c in cards:
        f = flowcarry.choice_finding(c, findings) if findings else None
        if f is not None:
            out[c["id"]] = {"finding": f["key"]}
            continue
        ref, same = flowcarry.choice_ref(c), []
        for f in findings:
            alike = max(flowcarry.similarity(c.get("title"), f.get("title")),
                        flowcarry.similarity(c.get("title"), f.get("problem")))
            if not ((ref and flowcarry.same_path(ref[0], f.get("file"))) or alike >= flowcarry.OFFER):
                continue
            given = choice_input(c, f)
            v = (verdicts or {}).get(input_key(given))
            if v is None:
                if asks is not None and {"given": given} not in asks.setdefault("same_decisions", []):
                    asks["same_decisions"].append({"given": given})
            elif v.get("same") == "decision":
                same.append(f)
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


def parse_same(obj, asks):
    """{input key: {same, why}} from the same-decisions pass's answer, for the pairs it was asked (`asks`, the
    `same_decisions` slot's [{given}]): only an id it was given counts, once, and only `same` as one of SAME; anything
    else is no answer, so the pair is asked again."""
    if not isinstance(obj, dict):
        raise ValueError("the answer is not a JSON object")
    given = {a["given"]["id"]: a["given"] for a in asks or [] if isinstance(a, dict) and isinstance(a.get("given"), dict)}
    out = {}
    for p in obj.get("pairs") if isinstance(obj.get("pairs"), list) else []:
        if not isinstance(p, dict) or p.get("id") not in given or p.get("same") not in SAME:
            continue
        key = input_key(given[p["id"]])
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

def places(task_dir, status, page):
    """Where the card's known faults are: each confirmed finding's place ({file, line, key}) and each Doesn't work
    row's causes ({file, line, row}), with the changed parts that make two places one (lib/flowpage.py same_place)."""
    import flowpage
    found = [{"file": f.get("file"), "line": f.get("line"), "key": f["key"]}
             for f in ((status or {}).get("findings") or {}).get("open") or []
             if isinstance(f, dict) and f.get("key") and f.get("file") and flowpage.checked(f)]
    rows = [dict(c, row=r["key"]) for r in (page or {}).get("broken") or [] for c in r.get("cause") or []]
    return found, rows, flowpage.changed_parts(task_dir)


def at_place(refs, spots, parts, near=False):
    """The one of `spots` at the place of one of `refs` ("path:line"), the nearest line first, then in the order given;
    None when none is. With `near`, only one within a few lines of the same file (lib/flowcarry.py CHOICE_LINES, as a
    walkthrough choice names a finding's code); else the page's one place (lib/flowpage.py same_place: the same changed
    part, or within PLACE_LINES)."""
    import flowpage
    hits = []
    for r in refs or ():
        p = flowpage.place_of([r])
        if not p:
            continue
        for i, s in enumerate(spots):
            far = abs(p["line"] - s["line"]) if isinstance(s.get("line"), int) else None
            if (far is not None and far <= flowcarry.CHOICE_LINES and flowcarry.same_path(p["file"], s.get("file"))) \
                    if near else flowpage.same_place(p, s, parts):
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


def faults(task_dir, decisions, behaviours, status, page, walk):
    """Marks each walkthrough or deviation choice that is a fault phrased as a choice (`role: fault`), and lists the
    faults no failure showed (`off_page`), each with what it restates (`fault_of`): a confirmed finding at its place, a
    Doesn't work row, a point worth raising at its place, or nothing, when it reaches the person as an item of its
    own (`fault:<id>`, bin/flow open_from_record). Returns (faults, off_page)."""
    found, rows, parts = places(task_dir, status, page)
    raises = raise_spots(walk)
    by_item = {b["id"]: b for b in behaviours}
    on_page = {i: r["key"] for r in (page or {}).get("broken") or [] for i in r.get("items") or []}

    def home(refs, raised=True, near=False):
        """What is at the place of `refs`: a confirmed finding or a Doesn't work row, or (`raised`) a point worth
        raising; the nearest wins. `near`: only a few lines away (at_place)."""
        hit = at_place(refs, found + rows + (raises if raised else []), parts, near)
        return (hit.get("key") or hit.get("row")) if hit else None
    off = []
    for bid, b in by_item.items():
        if b.get("fault") and bid not in on_page:
            off.append({"key": "fault:%s" % bid, "item": bid, "title": fr.clip(b.get("statement"), 300),
                        "refs": list(b.get("code") or []),
                        "fault_of": home(b.get("code"), near=True) or home(b.get("code"))})
    off_by_item = {o["item"]: o for o in off}
    out = []
    for d in decisions:
        if d.get("status") != "current" or d.get("role") != "choice" or d.get("source") not in FLOWS:
            continue
        about = [a for a in d.get("about") or [] if a in by_item]
        # A choice is a fault when its row says so, when its code is where a known fault is (a few lines from a
        # confirmed finding or a failure's cause: a whole changed function is not one place here, so a real choice
        # beside a fault stays a choice), or when it is only about faults.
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
            off.append({"key": "fault:%s" % item, "item": item, "title": fr.clip(d.get("chosen") or d.get("question"),
                                                                                 300),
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
    fault_list, off_page = faults(task_dir, decisions, behaviours, status, page, walk)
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
    for group in fr.conflict_groups(decisions):
        lead = by_id.get(group[0]["decision"])
        if lead is not None and lead.get("role") not in ("note", "fault"):
            others = [x for x in dict.fromkeys(i for g in group for i in (g["decision"], g["with"])) if x != lead["id"]]
            add(lead, "conflict", **{"with": others})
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
    rest = [d for d in current if d.get("role") in ("choice", "answer") and d["id"] not in listed]
    forced = {o["fault_of"] for o in off_page if str(o.get("fault_of") or "").startswith("raise:")}
    needs = [d["id"] for d in decisions if d.get("status") == "open" and d["id"] not in claimed] + \
        [o["key"] for o in off_page if o["fault_of"] is None] + sorted(forced)
    out = {"v": V, "needs": needs, "look": look,
           "rest": {"count": len(rest), "ids": [d["id"] for d in rest],
                    "unseen": sum(1 for d in rest if (d.get("followed") or {}).get("state") in ("unchecked", "stale"))},
           "notes": [d["id"] for d in current if d.get("role") == "note"],
           "faults": fault_list, "off_page": off_page,
           "from": {"verdicts": input_key(sorted(verdicts)) if verdicts else None,
                    "pairs": input_key(sorted(pairs)) if pairs else None}}
    record["summary"]["attention"] = {"look": len(look), "rest": out["rest"]["count"], "unseen": out["rest"]["unseen"]}
    return out


def strip(decisions):
    """Drops what the build kept only for itself (`_fault`, `_settles`, `_against`)."""
    for d in decisions:
        for k in [k for k in d if k.startswith("_")]:
            del d[k]
