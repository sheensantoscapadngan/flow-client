"""Behaviours, decisions and evidence: the living record of a card (design.md section 19).

Code is what agents produce; behaviours, decisions and evidence are what people produce, and flow keeps them as
linked entities. `build()` makes the three from what flow already writes (the status snapshot `flow status --json`
computes, plus the task folder's plan, walkthrough, test report and transcripts), with links by stable id. Ids are
the task's own (D2's scheme, app/docs/shapes-behaviour.md); `uid` is `<task>/<id>`, unique across a repository's
store.

- behaviour: `{id, uid, question: behaves|looks|feels|rules, statement, before, after, anchor, source, origin:
  intended|built|threatened, status: intended|built|proven|threatened|dropped, decisions: [ids], evidence: [ids],
  criteria: [ids], shows: [ids], facets: [ids], context: bool (a Feel or existing-users row, or a rule the change keeps,
  around the change: neither a facet nor a behaviour),
  situation: text (a case for existing users only: who it is about; its statement says what changes for them, the
  walkthrough row's own `statement`, else `existing_title`),
  why_not: text or null (why it is not proven, in the user's words), why_not_refs: [evidence ids],
  lineage: [{uid, relation: continues|changes|replaces, why, at}]}`.
  A row Flow names from a label and words (a screen and what it shows, where words show and the words, a key and what
  it holds) keeps the label as `where` and reads as a sentence on its own (`WHERE`); older records say both in the
  statement, as "<label>: <sentence>".
  `anchor` is the contract path, screen or thing a built behaviour is about; `lineage` links it to the earlier cards'
  behaviours it follows. A built behaviour may also carry `code` (the `path:line` references where the code says it,
  from the walkthrough item's `ref`, `refs` or `evidence.refs`) and `screen` (the Client surface screen it shows on:
  a screen's own id, or a Feel row's `on`), so a row only read in the code can show that code, and a screenshot of
  its screen, and Flow can show several rows on one screen working in one test. One behaviour per fact: a walkthrough item that shows a criterion is its facet (`shows`
  on the item, `facets` on the criterion) and counts only through it. Ids are the plan's criteria (A1; a scenario T1 only when it proves no criterion), the
  walkthrough's (J1, S1, C1, U1, O1, R1, ST1, FW1, FS1, FC1) and finding keys.
- decision: `{id, uid, question, settles, options, chosen, recommended, why, who, at, source, ref, from, about,
  supersedes, superseded_by, conflicts, conflict_details, sources, also, status: open|current|superseded}`. A
  walkthrough decision that restates a plan decision is folded into it (`sources`, `also`).
- evidence: `{id, uid, kind: test|codex|contract|ci|observation, proves: [behaviour ids], result: holds|fails|unsure,
  observed, media, at, fresh}`.

What people record themselves (a decision from any conversation, an observation with a screenshot) lives in the task
folder's record.json. When a card finishes, `save_card()` copies its record to the repository's store in flow's
private folder (repos/<name>/record/), which outlives the task folder; `search()` reads it. Linking a card's
behaviours to the earlier cards' (`lineage_todo()`, then a cheap agent pass) gives each its lineage; the store's
index.json has every behaviour by uid, and `behaviour_history()` turns a lineage into a timeline.

Stdlib only; every read tolerates a missing or older file, so old task folders give what they have.
"""
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import flowcast
import flowscenarios

QUESTIONS = ("behaves", "looks", "feels", "rules")
RESULTS = ("holds", "fails", "unsure")
RECORD_FILE = "record.json"
STORE = "record"
CARDS = "cards"
MEDIA = "media"
THUMB_SIZE = 480
QUOTE_MAX = 600
CONVERSATIONS = "conversations"

# The walkthrough's built behaviours: (section, list in its JSON block, question, statement, before, after); before
# and after each name the item's field, or make it from the item (a changed contract: request and response, then and now).
BUILT = [
    ("flows", "journeys", "behaves", lambda i: i.get("statement") or i.get("title"), "before", "after"),
    ("surface", "existing_users", "behaves", lambda i: i.get("statement") or existing_title(i.get("situation"),
                                                                                           i.get("after")),
     "before", "after"),
    ("surface", "screens", "looks", lambda i: i.get("what") or i.get("screen"), None, None),
    ("surface", "outputs", "looks", lambda i: " ".join(x for x in (i.get("kind"), i.get("name")) if x), None, "sample"),
    ("surface", "contracts", "rules",
     lambda i: " ".join(str(x) for x in (i.get("method"), i.get("path")) if x) or i.get("kind"),
     lambda i: contract_text(i["before"]) if isinstance(i.get("before"), dict) else None,
     lambda i: contract_text(i) if isinstance(i.get("before"), dict) else i.get("response")),
    ("rules", "rules", "rules", lambda i: i.get("statement"), "before", "after"),
    ("feel", "states", "feels", lambda i: "%s on %s%s" % (i.get("state"), i.get("where"), feel_outcome(i)), None,
     "shows"),
    ("feel", "copy", "feels", lambda i: shows_words(i.get("text")) or i.get("where"), None, "text"),
    ("underneath", "schema", "rules", lambda i: " ".join(str(x) for x in (
        (i.get("change") or "").capitalize(), i.get("object"), i.get("name")) if x), "before", "after"),
    ("underneath", "migrations", "rules", lambda i: "Migration %s, %s" % (i.get("name"), {
        True: "reversible", False: "not reversible"}.get(i.get("reversible"), "no way back")), None, "down"),
    ("underneath", "backfills", "rules", lambda i: "Backfill: %s" % i.get("what"), None, "rows"),
    ("underneath", "json_keys", "rules", lambda i: i.get("what") or json_key(i), None, None),
    ("underneath", "routes", "rules", lambda i: "%s route %s" % ((i.get("change") or "").capitalize(), " ".join(
        str(x) for x in (i.get("method"), i.get("path")) if x)), None, "what"),
    ("underneath", "also", "rules", lambda i: i.get("what") or i.get("name"), None, None),
]


def contract_text(c):
    """A contract as it is called and answers: its request, then its response (a changed contract's before has both)."""
    return "\n\n".join(str(c[k]).strip() for k in ("request", "response") if c.get(k)) or None


def side(item, how):
    """A row's before or after: the item's field of that name, or what the function makes of the item."""
    return how(item) if callable(how) else item.get(how) if how else None


# The label a row's sentence is under (the screen, where its words show, the key or thing it is about), kept apart
# from the sentence as the row's `where`, so the sentence reads on its own and the app shows the label as a tag. Rows
# recorded before this say both as "<label>: <sentence>" in their statement; the app splits those when it shows them.
WHERE = {("surface", "screens"): lambda i: i.get("screen"), ("feel", "copy"): lambda i: i.get("where"),
         ("underneath", "json_keys"): lambda i: json_key(i), ("underneath", "also"): lambda i: i.get("name")}


# A timing past this is how often something runs in the background, or how long it waits between runs, never a step
# a person sits through: "Between checks: 3600.0 s" is not something anyone waits for (lib/flowpage.py slow_steps).
BACKGROUND_MS = 15 * 60 * 1000


def unattended(item):
    """Whether a Feel row is about something no person sees: the walkthrough marks it `background` (a job's schedule,
    a worker between runs). Such a row is not a behaviour: what changed about the job is a rule of it, and the
    walkthrough's Rules say that in plain words."""
    return item.get("background") is True


# How a Feel row's scenario went when it did not pass, as bin/flow's `feel_outcomes` marks it in the walkthrough.
FEEL_RESULT = {"fail": "failed in testing", "needs-you": "waiting on your step", "untestable": "skipped in testing"}


def feel_outcome(i):
    """What a Feel row says after its own words when its scenario did not pass or was staged by hand, so it never
    reads as a step that worked: " (failed in testing; set up to stand in for a server clock running behind)". Empty
    for a row of a passing test under real conditions, which reads as it always has."""
    said = [FEEL_RESULT.get(str(i.get("result")), "not passed: %s" % i.get("result")) if i.get("result") else None,
            "set up to stand in for %s" % i["stands_in"] if isinstance(i.get("stands_in"), str)
            and i["stands_in"].strip() else None]
    said = [s for s in said if s]
    return " (%s)" % "; ".join(said) if said else ""


def shows_words(text):
    """A row about words on a screen, as a sentence of its own: Shows "No invites yet"."""
    text = " ".join(str(text or "").split())
    return 'Shows "%s"' % text if text else None


def json_key(i):
    return " in ".join(str(i[k]) for k in ("key", "column") if i.get(k)) or None


def existing_title(situation, after):
    """The title of a case for existing users the walkthrough wrote before such rows had one of their own
    (`statement`): who meets it and what they get now, "A member who invited people before: sees Invite disabled", so
    the row says what changes even while it is collapsed, never only who it is about. The app shows a short who as the
    row's tag (rowlabel.ts). The app's record.ts existingTitle does the same for records kept before."""
    who = " ".join(str(situation or "").split()).rstrip(" .:;,")
    now = " ".join(str(after or "").split())
    if not who or not now:
        return who or now or None
    return "%s: %s" % (who, now)


def label_of(where, statement):
    """A row's `where`: its label, when it has one that the sentence does not already say."""
    where = " ".join(str(where or "").split())
    return where if where and where != " ".join(str(statement or "").split()) else None


def said(b):
    """What a row says, its label included: the words its facets and links are matched by. A case for existing users
    is matched by who it is about, as it always was: its title also says what they get, which every case shares."""
    return " ".join(x for x in (b.get("where"), b.get("situation") or b.get("statement")) if x)
# What changed underneath (the database, the API routes, config, jobs, services, dependencies): each item is a facet of
# the criteria it delivers, never a behaviour of its own, so one that names none is not in the record.
UNDERNEATH = ("schema", "migrations", "backfills", "json_keys", "routes", "also")
# Who made each kind of decision.
WHO = {"plan": "user", "plan_review": "reviewer", "deviation": "claude", "review_fix_loop": "claude",
       "discuss": "user", "triage": "user", "followup": "reviewer", "walkthrough": "claude", "recorded": "user"}
OPTIONS = {"plan_review": ["changed", "kept"], "review_fix_loop": ["applied", "deferred", "out_of_scope", "rejected"],
           "discuss": ["change", "drop", "note"], "triage": ["comment", "drop", "ask"],
           "followup": ["addressed", "partly", "pushed-back", "open", "reopened"]}
STOPWORDS = set("a an and are as at be by can could did do does for from had has have how i if in is it its of on or "
                "so that the their them then there they this to was we were what when where which who why will with "
                "would you".split())


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def read_json(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def last_block(path):
    """The final ```json block of a Markdown file flow or an agent wrote, or {}."""
    try:
        text = Path(path).read_text()
    except OSError:
        return {}
    blocks = re.findall(r"^```json[^\n]*\n(.*?)\n```", text, re.S | re.M)
    try:
        data = json.loads(blocks[-1]) if blocks else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def write_json(path, data):
    """Writes atomically, so a reader never sees half a file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix="." + path.name, suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=1)
        f.write("\n")
    os.replace(tmp, str(path))


def ids(values):
    return [str(v) for v in values if isinstance(v, (str, int)) and str(v).strip()] if isinstance(values, list) else []


def plan_options(q, recommended):
    """A plan question's answers to choose between: its `options` (the plan-task skill writes two to four, the
    recommended one among them word for word), each once, with the recommendation first among them when the plan left
    it out. A plan written before `options` has only its recommendation."""
    options = list(dict.fromkeys(o.strip() for o in ids((q or {}).get("options"))))
    if recommended and recommended not in options:
        options.insert(0, recommended)
    return options


# The most characters of a line that gives an open decision its context (the skills ask for under 160).
CONTEXT_MAX = 240


def decision_context(q, options):
    """What lets the person answer an open question from its card alone (the plan-task skill's `when` and `outcomes`):
    `when`, when it starts to matter and to whom, and `outcomes`, [{option, then}], what each of `options` means, in
    their order, only those the plan words. Each only when the plan gives it: a plan written before them has neither."""
    q = q if isinstance(q, dict) else {}
    when = clip(q.get("when"), CONTEXT_MAX) if isinstance(q.get("when"), str) and q["when"].strip() else None
    said = {str(o.get("option") or "").strip(): o.get("then") for o in q.get("outcomes") or [] if isinstance(o, dict)} \
        if isinstance(q.get("outcomes"), list) else {}
    outcomes = [{"option": o, "then": clip(said[o], CONTEXT_MAX)} for o in options
                if isinstance(said.get(o), str) and said[o].strip()]
    return dict({"when": when} if when else {}, **({"outcomes": outcomes} if outcomes else {}))


# A reference to a line of code: `path:line` or `path:start-end`, the path with a folder or an extension in it.
# The path is read once however long it is: that it has a folder or an extension is looked for ahead, not by trying
# each `/` and `.` in it as the one that counts.
CODE_REF = re.compile(r"^(?:[\w.-]+:)?(?=[^:]*[/.])[\w.@\[\]$/-]+:\d+(?:-\d+)?$")


def code_refs(item):
    """Where the code says a walkthrough item: its `ref`, `refs` and `evidence.refs` that are `path:line`, in order."""
    found = [item.get("ref")] + list(item.get("refs") or []) + list(
        (item.get("evidence") if isinstance(item.get("evidence"), dict) else {}).get("refs") or [])
    return list(dict.fromkeys(r.strip().strip("`") for r in found if isinstance(r, str)
                              and CODE_REF.match(r.strip().strip("`"))))[:5]


def clip(text, n=QUOTE_MAX):
    text = " ".join(str(text or "").split())
    return text if len(text) <= n else text[:n - 1].rstrip() + "…"


# ---------------------------------------------------------------------------------------------- what people record

def own(task_dir):
    """The decisions and observations people recorded on this card, and the conflict checks of decisions made
    elsewhere (`flow decide`, plan answers): {decisions, evidence, checks: {decision id: {check, conflicts,
    conflict_details, key}}, stale: {evidence id: {basis, at}}, conflicts_kept: [the conflicts the person settled
    without a new decision: {pair, keys, how: both|wins, winner?, at}] (settle_conflict), accepted: [the choices made
    without the person that they kept as they are: {id, key, at}] (keep_choice), taken_back: [answers to the plan's
    questions taken back before the plan had them, kept as they were with `taken_back` (when)] (take_back)}."""
    data = read_json(Path(task_dir) / RECORD_FILE)
    data = data if isinstance(data, dict) else {}
    checks = data.get("checks") if isinstance(data.get("checks"), dict) else {}
    stale = data.get("stale") if isinstance(data.get("stale"), dict) else {}
    return {"decisions": [d for d in data.get("decisions") or [] if isinstance(d, dict)],
            "evidence": [e for e in data.get("evidence") or [] if isinstance(e, dict)],
            "checks": {k: v for k, v in checks.items() if isinstance(v, dict)},
            "stale": {k: v for k, v in stale.items() if isinstance(v, dict)},
            "conflicts_kept": [c for c in data.get("conflicts_kept") or [] if isinstance(c, dict)
                               and isinstance(c.get("pair"), list) and len(c["pair"]) == 2],
            "accepted": [a for a in data.get("accepted") or [] if isinstance(a, dict) and isinstance(a.get("id"), str)
                         and isinstance(a.get("key"), str)],
            "taken_back": [d for d in data.get("taken_back") or [] if isinstance(d, dict)]}


def _next_id(items, prefix):
    """The next `prefix:N` id after those in `items`; an id is never given twice."""
    numbers = [int(m.group(1)) for m in (re.match(re.escape(prefix) + r":(\d+)$", str(i.get("id") or ""))
                                         for i in items) if m]
    return "%s:%d" % (prefix, max(numbers or [0]) + 1)


def _with_lock(task_dir, change):
    import fcntl
    task_dir = Path(task_dir)
    with open(str(task_dir / ".record.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = own(task_dir)
        out = change(data)
        write_json(task_dir / RECORD_FILE, data)
    return out


class RecordError(Exception):
    pass


def _text(body, key, required=False, limit=4000):
    value = body.get(key)
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise RecordError("%s is required" % key)
        return None
    if not isinstance(value, str):
        raise RecordError("%s must be text" % key)
    return value.strip()[:limit]


def quote_turn(task_dir, conversation, turn):
    """What the user said in turn `turn` (1-based) of a conversation's transcript, or None."""
    if not isinstance(conversation, str) or not re.fullmatch(r"[A-Za-z0-9._-]+", conversation):
        return None
    path = Path(task_dir) / CONVERSATIONS / ("%s.jsonl" % conversation)
    turns = [line for line in transcript(path) if line.get("event") == "turn_start"]
    if not isinstance(turn, int) or not 1 <= turn <= len(turns):
        return None
    return turns[turn - 1].get("text")


def normal_from(task_dir, value):
    """A decision's `from`: {conversation, kind, turn, quote}, where conversation names a transcript in the task's
    conversations folder (`discuss-<session>`); the quote is the user's words of that turn when not given."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise RecordError("from is {conversation, turn, quote}")
    conv = value.get("conversation")
    if conv is not None and (not isinstance(conv, str) or not re.fullmatch(r"[A-Za-z0-9._-]+", conv)):
        raise RecordError("from.conversation names a conversation, such as discuss-<session>")
    turn = value.get("turn")
    if turn is not None and (not isinstance(turn, int) or isinstance(turn, bool) or turn < 1):
        raise RecordError("from.turn is a turn number from 1")
    quote = value.get("quote")
    if quote is not None and not isinstance(quote, str):
        raise RecordError("from.quote must be text")
    quote = quote or (quote_turn(task_dir, conv, turn) if conv and turn else None)
    out = {"conversation": conv, "kind": conv.split("-", 1)[0] if conv else None, "turn": turn,
           "quote": clip(quote) if quote else None}
    return out if any(out.values()) else None


def add_decision(task_dir, body, diff_hash=None):
    """Records a decision a person made in any conversation: {question, options?, chosen, why, about?, from?,
    supersedes?, settles?, who?, kind?, expect?, subject?}. `expect` is what you would see if it is followed ([{what,
    via}]), `kind` behaviour, build or process, `subject` the walkthrough risk it answers (`risk:RK2`). Returns it as
    stored (id rec:N), before its conflict check."""
    if not isinstance(body, dict):
        raise RecordError("the body is a JSON object")
    question, chosen = _text(body, "question", True), _text(body, "chosen", True)
    why = _text(body, "why") or ""
    options = body.get("options")
    if options is not None and (not isinstance(options, list) or not all(isinstance(o, str) for o in options)):
        raise RecordError("options is a list of text")
    about = body.get("about")
    if about is not None and (not isinstance(about, list) or not all(isinstance(a, str) for a in about)):
        raise RecordError("about is a list of behavior ids")
    settles = body.get("settles")
    if settles is not None and settles not in QUESTIONS:
        raise RecordError("settles is one of %s" % ", ".join(QUESTIONS))
    who = body.get("who") or "user"
    if who not in ("user", "reviewer", "claude", "claude-recommended"):
        raise RecordError("who is user, reviewer, claude or claude-recommended")
    supersedes = _text(body, "supersedes", limit=200)
    origin = normal_from(task_dir, body.get("from"))
    kind = body.get("kind")
    if kind is not None and kind not in ("behaviour", "build", "process"):
        raise RecordError("kind is behaviour, build or process")
    expect = body.get("expect")
    if expect is not None and (not isinstance(expect, list) or len(expect_list(expect)) != len(expect)):
        raise RecordError("expect is a list of {what, via}: what you would see if this is followed")
    # What it answers, kept however the question's words change: a walkthrough risk's key (`risk:RK2`), or a plan
    # question's (`plan:Q1`). A later answer under the same subject supersedes this one (build_decisions).
    subject = body.get("subject")
    if subject is not None and (not isinstance(subject, str) or not (ANSWER_SUBJECT.match(subject)
                                                                     or PLAN_SUBJECT.match(subject))):
        raise RecordError("subject is a walkthrough risk's, point's or fault's key, such as risk:RK2, raise:RP1 or "
                          "fault:DC2, or a plan question's, such as plan:Q1")
    # The other items its row said it also covers (lib/flowattention.py fold_problems), each {id, title}: this answer is
    # theirs too, however they are worded or placed later. Only on an answer given under an item's key.
    covers = body.get("covers")
    if covers is not None and (not isinstance(covers, list) or not all(
            isinstance(c, dict) and isinstance(c.get("id"), str) for c in covers)):
        raise RecordError("covers is a list of {id, title}: the other items this answer settles")
    if covers and not (subject and ANSWER_SUBJECT.match(subject)):
        raise RecordError("covers is only for an answer to a risk, a point or a fault (subject)")
    covers = list({c["id"]: {"id": c["id"], "title": clip(str(c.get("title") or ""), 300)} for c in covers or []
                   if ANSWER_SUBJECT.match(c["id"]) and c["id"] != subject}.values())
    # A change in what the change does, made after it was built (design.md section 25): the person asked for it (Change
    # what it does) or edited the plan by hand and chose Make the code match. Flow makes the code follow it as a fix.
    after_build = body.get("after_build")
    if after_build is not None and after_build not in AFTER_BUILD:
        raise RecordError("after_build is one of %s" % ", ".join(AFTER_BUILD))
    # The file that holds exactly what the person was shown and said yes to (lib/flowchange.py write_for_agent), for the
    # agent that makes the change: only on a change after the build, and only a file of the card's own.
    agreed = body.get("agreed")
    if agreed is not None and (not after_build or not isinstance(agreed, str)
                               or not re.match(r"^changes/ch-[0-9a-f]{10}\.md$", agreed)):
        raise RecordError("agreed names a change proposed on the card")
    # The decision whose choice settled this question (an open plan question it closed, check_decision `closes`).
    settled_by = _text(body, "settled_by", limit=200)
    if settled_by and not (subject and PLAN_SUBJECT.match(subject)):
        raise RecordError("settled_by is only for a plan question's answer (subject plan:Q1)")

    def change(data):
        d = {"id": _next_id(data["decisions"] + data["taken_back"], "rec"), "question": question, "options": [o.strip() for o in options or [] if o.strip()],
             "chosen": chosen, "why": why, "about": about or [], "from": origin, "who": who, "at": now(),
             "supersedes": supersedes, "settles": settles, "diff": diff_hash, "conflicts": [], "conflict_details": [],
             "check": None}
        if kind:
            d["kind"] = kind
        if subject:
            d["subject"] = subject
        if covers:
            d["covers"] = covers
        if after_build:
            d["after_build"] = after_build
        if agreed:
            d["agreed"] = agreed
        if settled_by:
            d["settled_by"] = settled_by
        if expect is not None:
            d["expect"] = [{"what": x["what"], "via": x["via"]} for x in expect_list(expect)]
        data["decisions"].append(d)
        return d
    return _with_lock(task_dir, change)


def plan_answers(task_dir, plan=None):
    """The person's own answers to the plan's open questions on the record (PLAN_SUBJECT), by question id: the newest
    under each question's key, while plan.md still asks it. Each is theirs and stands from the moment they gave it;
    plan.md's answer is the plan's copy, which the plan's conversation writes in after. `in_plan`: plan.md says the
    same (case and spacing aside); until then `plan_says` is what it says instead (None: nothing yet). {Q1: {decision,
    in_plan, plan_says}}. `plan`: plan.md's JSON block, when the caller has read it."""
    plan = plan_data(task_dir) if plan is None else plan
    said = {str(q.get("id")): q.get("answer") for q in (plan or {}).get("open_decisions") or [] if isinstance(q, dict)}
    newest = {}
    for d in own(task_dir)["decisions"]:
        m = PLAN_SUBJECT.match(str(d.get("subject") or ""))
        if m and d.get("chosen") and m.group(1) in said:
            newest[m.group(1)] = d
    out = {}
    for qid, d in newest.items():
        says = said[qid] if said[qid] not in (None, "") else None
        here = says is not None and same_words(says) == same_words(d["chosen"])
        out[qid] = {"decision": d, "in_plan": here, "plan_says": None if here else says}
    return out


def take_back(task_dir, subject):
    """Takes back the person's newest answer to a plan question (`plan:Q1`) the plan has not taken in yet: Cancel on an
    answer still waiting to go to the plan's conversation. It leaves the decisions for `taken_back`, kept as it was, and
    the answer before it, if any, stands again. Refused once plan.md says it (a new answer changes it then). Returns the
    answer taken back."""
    m = PLAN_SUBJECT.match(str(subject or ""))
    if not m:
        raise RecordError("take_back names a plan question's key, such as plan:Q1")
    held = plan_answers(task_dir).get(m.group(1))

    def change(data):
        mine = [d for d in data["decisions"] if d.get("subject") == subject and d.get("chosen")]
        if not mine:
            raise RecordError("there is no answer to that question to take back")
        if held and held["in_plan"] and held["decision"].get("id") == mine[-1].get("id"):
            raise RecordError("the plan already has this answer; choose another one to change it")
        data["decisions"].remove(mine[-1])
        data["taken_back"].append(dict(mine[-1], taken_back=now()))
        return mine[-1]
    return _with_lock(task_dir, change)


def mark_check(task_dir, decision_id, **fields):
    """Adds fields to a recorded decision's conflict check (`direction`, `here`), keeping the rest of it. Returns the
    decision, or None when the card has no decision by that id or it was not checked yet."""
    def change(data):
        for d in data["decisions"]:
            if d.get("id") == decision_id and isinstance(d.get("check"), dict):
                d["check"] = dict(d["check"], **fields)
                return d
        return None
    return _with_lock(task_dir, change)


def decision_key(d):
    """A decision's fingerprint: a check of a decision made elsewhere holds while what it says is unchanged."""
    return hashlib.sha1(json.dumps([d.get("question"), d.get("chosen"), d.get("why")]).encode()).hexdigest()[:12]


def set_check(task_dir, decision_id, check, conflicts=(), details=(), key=None, replaces=(), kind=None):
    """Keeps the conflict check's outcome: check {at, verdict: clear|conflict|failed, error?, direction?, already?},
    and `replaces`, the card's earlier decisions it found this one answers again (build_decisions supersedes them). On
    a recorded decision it is kept on the decision, with `kind` when the check filed it (behaviour or build: a change
    after the build about how it's built goes with How it's built's decisions); for a decision made elsewhere, in
    `checks` under its id with its `key`."""
    def change(data):
        outcome = {"check": check, "conflicts": list(conflicts), "conflict_details": list(details),
                   "replaces": list(replaces)}
        for d in data["decisions"]:
            if d.get("id") == decision_id:
                d.update(outcome)
                if kind in ("behaviour", "build"):
                    d["kind"] = kind
                return d
        data["checks"][decision_id] = dict(outcome, key=key)
        return data["checks"][decision_id]
    return _with_lock(task_dir, change)


def add_evidence(task_dir, body, diff_hash=None, since=None):
    """Records a person's own observation: {proves: [behaviour ids], decisions?: [decision ids, or id/E2 for one
    expectation], observed, result?, screenshot?}, where screenshot is a file inside the task folder (an attachment).
    `since`: the tree of the code it was seen on, so it goes out of date only when the app's code changes since
    (build_evidence), as a test's result does. Returns it as stored (id obs:N)."""
    if not isinstance(body, dict):
        raise RecordError("the body is a JSON object")
    proves = body.get("proves")
    if isinstance(proves, str):
        proves = [proves]
    decisions = body.get("decisions")
    if decisions is not None and (not isinstance(decisions, list) or not all(isinstance(x, str) and x
                                                                             for x in decisions)):
        raise RecordError("decisions names the decisions whose expectation this observation shows")
    if proves in (None, []) and decisions:
        proves = []
    elif not isinstance(proves, list) or not proves or not all(isinstance(p, str) and p for p in proves):
        raise RecordError("proves names the behavior ids this observation is about")
    observed = _text(body, "observed", True)
    result = body.get("result") or "holds"
    if result not in RESULTS:
        raise RecordError("result is one of %s" % ", ".join(RESULTS))
    shots = []
    shot = body.get("screenshot")
    if shot:
        if not isinstance(shot, str):
            raise RecordError("screenshot is a file in the task folder")
        path = Path(shot) if os.path.isabs(shot) else Path(task_dir) / shot
        try:
            rel = path.resolve().relative_to(Path(task_dir).resolve())
        except ValueError:
            raise RecordError("the screenshot must be in the task folder (attach it first)")
        if not path.is_file():
            raise RecordError("no screenshot at %s" % shot)
        shots.append(str(rel))

    def change(data):
        e = {"id": _next_id(data["evidence"], "obs"), "kind": "observation", "proves": proves, "result": result, "observed": observed,
             "media": {"screenshots": shots, "video": None}, "at": now(), "diff": diff_hash, "who": "user"}
        if since:
            e["since"] = since
        if decisions:
            e["decisions"] = decisions
        data["evidence"].append(e)
        return e
    return _with_lock(task_dir, change)


def add_reading(task_dir, proves, path, quote, diff_hash=None, root=None):
    """Records Flow's own reading of a file for rows whose proof is its text (a docs page, a message in the code, a log
    line), found there by a show run (lib/flowshowplan.py): {kind: read, proves, file, quote}. It is current on the
    code it read, and after, while the file in `root` (the worktree it was read in) still says those words. A later
    reading of the same file for the same rows takes its place. Returns it as stored (id read:N)."""
    proves = [p for p in proves if isinstance(p, str) and p]
    if not proves or not path or not quote:
        raise RecordError("a reading names its rows, its file and the words it found")

    def change(data):
        e = next((x for x in data["evidence"] if x.get("kind") == "read" and x.get("file") == path
                  and sorted(x.get("proves") or []) == sorted(proves)), None)
        if e is None:
            e = {"id": _next_id(data["evidence"], "read")}
            data["evidence"].append(e)
        e.update({"kind": "read", "proves": proves, "result": "holds", "name": "Read in %s" % path,
                  "observed": "%s says “%s”" % (path, clip(quote, 300)), "file": path, "quote": quote,
                  "media": {"screenshots": [], "video": None}, "at": now(), "diff": diff_hash, "who": "flow"})
        if root:
            e["root"] = str(root)
        return e
    return _with_lock(task_dir, change)


# ---------------------------------------------------------------------------------------------- reading sources

def transcript(path):
    out = []
    try:
        with open(str(path)) as f:
            for raw in f:
                try:
                    line = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(line, dict):
                    out.append(line)
    except OSError:
        pass
    return out


def user_turns(task_dir, kind, session=None):
    """[(conversation, turn number, at, text)] for every user turn in a kind of conversation, oldest first."""
    folder = Path(task_dir) / CONVERSATIONS
    found = []
    pattern = "%s-%s.jsonl" % (kind, session) if session else "%s-*.jsonl" % kind
    for path in sorted(folder.glob(pattern)) if folder.is_dir() else []:
        n = 0
        for line in transcript(path):
            if line.get("event") != "turn_start":
                continue
            n += 1
            if isinstance(line.get("text"), str) and line["text"].strip():
                found.append((path.stem, n, line.get("at") or "", line["text"]))
    return sorted(found, key=lambda x: x[2])


def turn_from(turns, at=None, match=()):
    """The `from` of a decision: the last user turn at or before `at` whose words name one of `match` (any turn
    when `match` is empty)."""
    words = [m.lower() for m in match if m]
    for conv, n, when, text in reversed(turns):
        if at and when and when > at:
            continue
        if words and not any(w in text.lower() for w in words):
            continue
        return {"conversation": conv, "kind": conv.split("-", 1)[0], "turn": n, "quote": clip(text)}
    return None


def own_answer(origin, qid):
    """A plan turn that answers several questions ("Q1: yes ... Q2: inline ...") quoted for one: just its part."""
    if not origin or not origin.get("quote"):
        return origin
    parts = re.split(r"(?:^|(?<=[\s.;,]))(?=Q\d+\s*[:\-\u2013\u2014)])", origin["quote"])
    mine = [p.strip() for p in parts if re.match(r"%s\s*[:\-\u2013\u2014)]" % re.escape(qid), p.strip())]
    return dict(origin, quote=mine[0]) if mine and len([p for p in parts if re.match(r"Q\d+", p.strip())]) > 1 \
        else origin


def plan_data(task_dir):
    return last_block(Path(task_dir) / "plan.md")


def scenario_lines(task_dir):
    """{scenario id: {proves: [criteria ids], expected: text or None}} from the plan's Markdown lines
    (`- **T1: name.** How: ... Expected: it shows 3. Proves: A1, A2`), for plans whose JSON leaves them out."""
    try:
        text = (Path(task_dir) / "plan.md").read_text()
    except OSError:
        return {}
    out = {}
    # A line's own indent, never the empty lines before it: those would be read again from each of them.
    for m in re.finditer(r"^[ \t]*[-*][ \t]*\*\*(T\d+)\b(.*)$", text, re.M):
        proves = re.search(r"\bProves:\s*([A-Z]\d+(?:\s*,\s*[A-Z]\d+)*)", m.group(2))
        expected = re.search(r"\bExpected:(.*)$", m.group(2))
        out.setdefault(m.group(1), {"proves": re.findall(r"[A-Z]\d+", proves.group(1)) if proves else [],
                                    "expected": (re.split(r"\bProves:", expected.group(1), 1)[0].strip() or None)
                                    if expected else None})
    return out


def card_registry(task_dir):
    """What each scenario id of the card means (lib/flowscenarios.py registry), the plan's own scenarios owned outright
    (`fixed`) even in a registry seeded in memory for a card from before it: the plan gives them their ids, so they
    never mean another test."""
    reg = flowscenarios.registry(task_dir)
    planned = {str(s["id"]) for s in plan_data(task_dir).get("test_scenarios") or [] if isinstance(s, dict)
               and s.get("id")}
    items = {k: dict(e, fixed=True) if k in planned else e for k, e in (reg.get("items") or {}).items()}
    return dict(reg, items=items)


def walkthrough_data(task_dir):
    """The card's walkthrough.json, each part's links to test scenarios checked as they are read: a link made before
    its scenario's id took the meaning it has now is taken out (lib/flowscenarios.py checked_block, against when the
    part was written), so nothing built from the walkthrough joins a test it was not written about. The file is
    assembled once per walkthrough build and a later test pass can renumber, so the check is here, on every read."""
    data = read_json(Path(task_dir) / "walkthrough.json")
    if not isinstance(data, dict):
        return {}
    reg = card_registry(task_dir)
    if not reg.get("items"):
        return data
    report = test_scenarios(task_dir)
    sections = []
    for s in data.get("sections") or []:
        block = section_block(s) if isinstance(s, dict) else None
        if block is not None:
            s = dict(s, data=flowscenarios.checked_block(json.loads(json.dumps(block)), reg, s.get("written"), report))
        sections.append(s)
    return dict(data, sections=sections)


def section_block(section):
    """A walkthrough section's JSON block (lib/flowitems.py part_block)."""
    import flowitems
    return flowitems.part_block(section)


def flow_headings(section):
    """Journeys from Under the hood's numbered `### N. title` subsections, for a walkthrough without its block."""
    text = section.get("raw") or section.get("md") or ""
    return [{"id": "J%s" % m.group(1), "title": m.group(2).strip()}
            for m in re.finditer(r"^###\s+(\d+)\.\s+(.+?)\s*$", text, re.M)]


def test_scenarios(task_dir):
    """Every test of the card with its last result: the card's record of proof (lib/flowproof.py), never one pass's
    report."""
    import flowproof
    return flowproof.scenarios(task_dir)


# ---------------------------------------------------------------------------------------------- matching facts

# Words that say nothing about which fact a sentence is about.
MATCH_STOP = {"no", "not", "now", "still", "same", "new", "old", "also", "just", "every", "each", "any", "all"}
# The walkthrough's kinds that show a criterion rather than state a fact of their own.
FACETS = ("screens", "states", "waits", "copy", "existing_users", "outputs") + UNDERNEATH
# Of those, the ones that only present a criterion, so they never stand alone.
PRESENTED = ("screens", "states", "waits", "copy")
PATH = re.compile(r"(?<![\w/])/[\w.-]+(?:/[\w.-]+)*")
SHORT_WORDS = 6
SHORT_VERB = re.compile(r"(?:still|is|are|gets?|shows?|creates?|keeps?|returns?|stays?|sends?|signs?|says?|reads?|"
                        r"opens?|saves?|makes?|adds?|lists?|fails?|works?)$", re.I)


def stem(word):
    """A word without its ending (`trimmed`, `trims` and `trim` are `trim`)."""
    if len(word) <= 4:
        return word
    out = re.sub(r"(ing|ed|es|s|e)$", "", word)
    return out[:-1] if len(out) > 3 and out[-1] == out[-2] and out[-1] not in "aeiouls" else out


def fact_stems(text, pairs=False):
    """The word stems of a sentence (with `pairs`, also each pair of neighbouring ones: "only space"), without code,
    paths and words that name no fact."""
    # Word by word, so a long text with no path in it is read once (`\S*/\S*` looks for the slash again from every
    # character of it).
    text = " ".join(w for w in re.sub(r"`[^`]*`", " ", text or "").split() if "/" not in w)
    stems = [stem(w) for w in terms(text) if w not in MATCH_STOP]
    return set(stems) | ({"%s %s" % pair for pair in zip(stems, stems[1:])} if pairs else set())


def rare_matches(text, candidates, corpus, floor=1.0, ratio=0.8):
    """The candidates (ids in `corpus`, {id: sentence}) that `text` is about: each scored by the word stems it shares
    with the text, weighted by how rare each is in the corpus, so words every candidate has count for nothing. The
    best, and any close to it; none when even the best shares nothing rare. Close ones are told apart by the pairs
    of words they share ("only spaces" against "and spaces")."""
    def best_of(among, pairs):
        stems = {i: fact_stems(t, pairs) for i, t in corpus.items()}
        n = max(len(stems), 2)
        df = {}
        for found in stems.values():
            for w in found:
                df[w] = df.get(w, 0) + 1
        mine = fact_stems(text, pairs)
        scores = {c: sum(math.log(float(n) / df[w]) for w in mine & stems.get(c, set())) for c in among}
        best = max(scores.values()) if scores else 0
        return [c for c in among if scores[c] >= best * ratio] if best >= floor else []
    found = best_of(candidates, False)
    return (best_of(found, True) or found) if len(found) > 1 else found


UNCHANGED_WORDS = re.compile(r"^(?:unchanged|same|no change|nothing changes|still the same)\b|\bas before\b", re.I)


def says_unchanged(before, after):
    """Whether a before and after say nothing changes: the same words, or an after of "Unchanged", "Same ...", "... as
    before" (the app's record.ts saysUnchanged)."""
    words = lambda t: re.sub(r"[^a-z0-9]+", " ", str(t or "").lower()).strip()
    after = str(after or "").strip()
    return bool(after) and (words(before) == words(after) or bool(UNCHANGED_WORDS.search(re.sub(r'^["\u201c]', "", after))))


def attach_facets(behaviours, proven_by):
    """One behaviour per fact: a walkthrough item that shows a criterion (a screen, state, wait, copy line, existing
    user's situation or output, or any item that names its criteria) is attached to it, as `shows: [criterion ids]`
    on the item and `facets: [ids]` on the criterion, instead of standing as a behaviour of its own. The criteria an
    item names come first, then those its scenarios prove, then those whose rare words it shares. What shows no
    criterion stands alone, except a Feel row (a state, wait or copy line) or an existing-users row whose walkthrough
    says it shows none (`criteria: []`) and whose scenario proves none: that is `context`, around the change rather
    than part of it (an inherited redirect, a loading state, a form the change leaves alone), neither a facet nor a
    behaviour. A row whose `criteria` name a walkthrough rule (R6) shows that rule: its facet where the rule stands
    alone, else a facet of the criteria the rule shows. Rows from walkthroughs before `criteria` still go by their
    words."""
    parents = {b["id"]: b for b in behaviours if b["origin"] == "intended"}
    corpus = {i: b["statement"] for i, b in parents.items()}
    via = {}
    for a, scenarios in proven_by.items():
        for sc in scenarios:
            via.setdefault(sc, []).append(a)
    built = {b["id"]: b for b in behaviours if b["origin"] == "built"}
    for b in behaviours:
        b["shows"], b["facets"], b["context"] = [], [], False
        if b["origin"] == "intended" and b.get("kind") == "copy":
            b["shows"] = [c for c in b.get("criteria") or [] if c in parents]
        if b["origin"] != "built" or not parents:
            continue
        shows = [c for c in b.get("criteria") or [] if c in parents]
        names_rule = any(c in built and c != b["id"] for c in b.get("criteria") or [])
        if not shows and not names_rule and b.get("kind") in FACETS:
            for sc in b.get("_scenarios") or []:
                shows += [a for a in via.get(sc) or ([sc] if sc in parents else []) if a in parents and a not in shows]
            b["context"] = not shows and b.get("_criteria_given") is True and not b.get("criteria") and (
                b.get("_section") == "feel" or b.get("kind") == "existing_users")
            shows = shows or ([] if b["context"] else rare_matches(said(b), list(parents), corpus))
        b["shows"] = list(dict.fromkeys(shows))
    # A row that names only a walkthrough rule shows it: under the rule where the rule stands alone, else under the
    # criteria the rule shows (one level of facets).
    for b in behaviours:
        if b["shows"] or b["origin"] != "built" or not parents:
            continue
        named = [built[c] for c in b.get("criteria") or [] if c in built and c != b["id"]]
        b["shows"] = list(dict.fromkeys(a for r in named for a in (r["shows"] or [r["id"]])))
    # A screen, state, wait or copy line is never a behaviour of its own: one that matched nothing goes under the
    # criterion of a screen at the same path, else the criterion it shares the most with, else the first.
    screens = [b for b in behaviours if b["shows"] and b.get("kind") == "screens"]
    for b in behaviours:
        if b["shows"] or b["context"] or b["origin"] != "built" or b.get("kind") not in PRESENTED or not parents:
            continue
        paths = set(PATH.findall(said(b)))
        at = next((x for x in screens if paths & set(PATH.findall("%s %s" % (said(x), x.get("anchor") or "")))),
                  None)
        b["shows"] = at["shows"][:1] if at else (rare_matches(said(b), list(parents), corpus, floor=0.01)
                                                 or list(parents))[:1]
    by_id = {b["id"]: b for b in behaviours}
    for b in behaviours:
        for a in b["shows"]:
            by_id[a]["facets"].append(b["id"])
    # A rule the change keeps, or a case for existing users that says nothing changes, that shows no criterion and that
    # nothing shows: around the change, as a Feel row is (the app lists it under "things around it, unchanged").
    for b in behaviours:
        if b["origin"] == "built" and not b["shows"] and not b["facets"] and not b["context"] and (
                (b.get("kind") == "rules" and b.get("change") == "kept")
                or (b.get("kind") == "existing_users" and says_unchanged(b.get("before"), b.get("after")))):
            b["context"] = True


def short_names(behaviours, scenario_names):
    """Each criterion's `short`: a name of a few words, distinct on the card, for chips ("Empty name"). The plan's, else
    what its scenarios are called up to the first comma, when they agree ("Empty name, v1" and "Empty name, v2").
    None where neither gives one, or where two criteria would read the same (the app then tells them apart)."""
    def head(name):
        words = re.split(r",\s|\s\(|:\s|\.\s", (name or "").strip(), 1)[0].strip().rstrip(".").split()
        # A long name is cut before its verb: "Valid name creates the instance owner…" is "Valid name".
        verb = next((i for i in range(2, 5) if i < len(words) and SHORT_VERB.match(words[i])), None)
        words = words[:verb] if len(words) > SHORT_WORDS and verb else words
        text = " ".join(words)
        return text if 0 < len(words) <= SHORT_WORDS and not re.fullmatch(r"[A-Z]+\d+", text) else None
    names = {}
    for b in behaviours:
        b["short"] = None
        if b["origin"] != "intended" or b.get("kind") != "criterion":
            continue
        given = (b.get("_short") or "").strip().rstrip(".")
        heads = {head(scenario_names.get(sc)) for sc in b.get("_scenarios") or []}
        derived = heads.pop() if len(heads) == 1 else None
        name = given or derived
        if name:
            names.setdefault(name.lower(), []).append(b)
            b["short"] = name[0].upper() + name[1:]
    for same in names.values():
        if len(same) > 1:
            for b in same:
                b["short"] = None


# Words that say a question is about the code, not what people see: where code lives and how it is put together.
CODE_WORDS = re.compile(r"`|\b(?:schemas?|inline|modules?|helpers?|refactor\w*|functions?|class(?:es)?|imports?|"
                        r"exports?|hooks?|components?|utils?|files?|folders?|librar(?:y|ies)|pipe|chain\w*|"
                        r"\w+/\w+/)\b", re.I)
# Words that say a question is about the work itself (which change a run builds, how a run goes), not the product.
PROCESS_WORDS = re.compile(r"\b(?:proof run|test run|demo run|milestone \d+|this card|the card|which (?:real )?"
                           r"(?:change|ticket|card|task|repo(?:sitory)?)\b.*\b(?:build|run|pick|use|take))", re.I)
# What a decision's expectation is seen through, and the evidence that counts as seen running.
VIA = ("test", "screen", "timing", "mock", "output")
SEEN = ("test", "observation")


# The app's choices on what the walkthrough leaves the person (app/src/shared/behaviour.ts changeChoices): whether to
# raise a point or accept a risk, recorded as "Raise: <point>" or "Risk: <risk>" with these two answers.
CHANGE_CHOICES = {"Raise": ({"Raise it", "Drop it"}, {"Comment on it", "Drop it"}),
                  # A fault the Behaviour page does not show (subject fault:<id>; lib/flowattention.py): on a build
                  # Raise it makes it a fix, on a review Comment on it drafts a comment.
                  "Fault": ({"Raise it", "Drop it"}, {"Comment on it", "Drop it"}),
                  "Risk": ({"Fix it first", "Accept it"}, {"Raise it", "Accept it"}, {"Comment on it", "Drop it"})}
# The subject a risk's answer is recorded under: the risk's key in the walkthrough's Risks part, which a later pass
# keeps for the same risk however it rewords or moves it (skills/walkthrough-doc, Platform risk), and a point worth
# raising's key in its block (`raise:RP1`), kept the same way; and a fault the Behaviour page does not show
# (`fault:DC2`, the walkthrough row or behaviour that states it; lib/flowattention.py faults).
ANSWER_SUBJECT = re.compile(r"^(?:(?:risk|raise):[A-Z]{1,3}\d{1,4}|fault:[A-Z]{1,3}\d{1,4})$")
# The subject an answer to one of the plan's open questions is recorded under when the person gives it on the card (an
# option on Decisions, their own words, the question's thread): the question's key, `plan:Q1`. It is their decision
# from that moment, a choice like any other; the plan takes it in after, and until plan.md says it the question says so
# (plan_answers `in_plan`, bin/flow questions_answered `taking_in`).
PLAN_SUBJECT = re.compile(r"^plan:(Q\d{1,4})$")
# How a decision made after the build came (add_decision's `after_build`): the person decided something about what it
# does or how it's built, from any path (Change what's built, Record a decision, Change the decision, a proposal from a
# chat accepted: bin/flow sets it on every decision about the product once the change is built), or edited plan.md by
# hand and chose Make the code match.
AFTER_BUILD = ("asked", "plan_edit")
# The question Change what's built records under (bin/flow CHANGE_QUESTION), first, and the ones it used before, still
# read as changes after the build on records that have them.
CHANGE_QUESTIONS = ("What should be different?", "What should it do differently?")


# The subject of a decision that stands on its own: its own id, not the key of something the person was asked.
OWN_SUBJECT = re.compile(r"^(?:rec|walkthrough|deviation|discuss):")


def item_of(d):
    """The item a decision answers, by the key it was asked under (its `subject`: a risk, a point, a fault, a plan
    question, a finding), or None for a decision of its own (one recorded on no item, a choice of Flow's)."""
    subject = str(d.get("subject") or "")
    return None if not subject or OWN_SUBJECT.match(subject) else subject


def items_answered(d):
    """Every item a decision answers: its own (item_of), and those its row said it also covers (`covers`)."""
    item = item_of(d)
    return ([item] if item else []) + [c["id"] for c in d.get("covers") or [] if isinstance(c, dict) and c.get("id")]


def same_item(newer, earlier):
    """Whether the newer decision may take the earlier one's place as an answer to the same question asked again, when
    its check or its words say so. An answer to one item never takes away the answer to another, however alike the two
    are: each was asked, and answered, on its own (two items that are one problem are folded instead,
    lib/flowattention.py fold_problems). A decision on no item is known by its question alone."""
    a, b = item_of(newer), item_of(earlier)
    return a is None or b is None or b in items_answered(newer)


def answers_now(decisions):
    """The answer each item has, {item key: decision}, the newest winning (`decisions`: oldest first). An item once
    answered stays answered: only a newer answer to that item takes the place of its answer, so one that a decision on
    no item replaced, or that lost a conflict (`superseded_by`), still answers it here."""
    return {k: d for d in decisions if d.get("chosen") is not None for k in items_answered(d)}


def replaced_ids(decisions):
    """The ids the recorded decisions replace: what each names in `supersedes`, and what its check found it answers
    again (`replaces`), by the same rule as the record (same_item)."""
    by_id = {d.get("id"): d for d in decisions}
    out = {d["supersedes"] for d in decisions if d.get("supersedes")}
    for d in decisions:
        for r in d.get("replaces") or []:
            rid = r.get("id") if isinstance(r, dict) else r
            if rid and same_item(d, by_id.get(rid) or {"subject": rid}):
                out.add(rid)
    return out


def is_change_question(question):
    """Whether a decision's question is Change what's built's shared one (now or as an older Flow asked it)."""
    q = " ".join(str(question or "").split()).lower()
    return any(q == x.lower() for x in CHANGE_QUESTIONS)


def is_change_choice(d):
    """Whether a recorded decision is one of the app's raise or risk choices: about the work (what to do about a
    point), not something anyone could see in the running app."""
    prefix = (d.get("question") or "").split(": ", 1)[0]
    return set(d.get("options") or []) in CHANGE_CHOICES.get(prefix, ())


def decision_kind(d, plan_questions):
    """`behaviour` (it settles what someone sees or can do), `build` (how it is built: where code lives, how
    checks are put together, what scope the code takes) or `process` (about the work, not the product: which change a
    run builds). The plan's or the person's word, when given; the walkthrough's design choices are build; a plan or
    recorded question about the work is process, one about code build; the rest behaviour."""
    subject = str(d.get("subject") or "")
    # A plan question's answer, from the plan or given on the card: the question's own kind, as the plan gives it.
    asked = plan_questions.get(subject.split(":", 1)[-1]) or {} \
        if d.get("source") == "plan" or PLAN_SUBJECT.match(subject) else {}
    given = asked.get("kind") or (None if d.get("source") == "plan" else d.get("kind"))
    if given in ("behaviour", "build", "process"):
        return given
    if d.get("source") == "walkthrough":
        return "build"
    if d.get("source") == "recorded" and is_change_choice(d):
        return "process"
    if d.get("source") in ("plan", "recorded") and PROCESS_WORDS.search(d.get("question") or ""):
        return "process"
    if d.get("source") in ("plan", "recorded") and CODE_WORDS.search(d.get("question") or ""):
        return "build"
    return "behaviour"


def choice_question(choice, instead):
    """A design choice as the question it settled: "Trim first, or leave blanks to the shared rules?"."""
    if not instead:
        return "%s?" % choice.rstrip(".?")
    other = instead[0].lower() + instead[1:] if len(instead) > 1 and instead[1].islower() else instead
    return "%s, or %s?" % (choice.rstrip(".?"), other.rstrip(".?"))


def decides(text, about, known):
    """The behaviours a walkthrough decision decides: its items stand for the criteria they show, and when that is
    more than one, only those the decision's words are about (else the items as given)."""
    rows = list(dict.fromkeys(r for a in about for r in (known[a].get("shows") or [a])))
    if len(rows) <= 1:
        return rows
    facts = [b for b in known.values() if b["origin"] == "intended"] or \
        [b for b in known.values() if not b.get("shows") and not b.get("context") and b["origin"] != "threatened"]
    return rare_matches(text, rows, {b["id"]: b["statement"] for b in facts}) or about


# ---------------------------------------------------------------------------------------------- building

def stage_status(status, name):
    return next((s.get("status") for s in status.get("stages") or [] if s.get("name") == name), None)


SHOT_OF = re.compile(r"(?:.*/)?([TX]\d+)-")


def shot_links(item):
    """[(scenario id, path)] for each of a walkthrough item's screenshots named after the test that took it."""
    out = []
    for sh in item.get("shots") or []:
        path = str((sh or {}).get("shot") or "") if isinstance(sh, dict) else ""
        m = SHOT_OF.match(path)
        if m:
            out.append((m.group(1), path))
    return out


def shot_holds(task_dir, registry, sid, path):
    """Whether a screenshot named after scenario `sid` is of the scenario the id means now (lib/flowscenarios.py
    media_holds, by the file's own time); an id the registry does not know has had no other meaning."""
    entry = ((registry or {}).get("items") or {}).get(sid)
    if entry is None:
        return True
    try:
        made = (Path(task_dir) / path).stat().st_mtime
    except OSError:
        made = None
    return flowscenarios.media_holds(entry, made)


def build_behaviours(task_dir, status, walk):
    """The card's behaviours, in reading order: the plan's intended ones, the walkthrough's built ones, and the
    findings that threaten one. Each keeps internal links (`_scenarios`, `_section`) for the evidence."""
    out, seen = [], set()

    def add(b):
        if b["id"] in seen or not b.get("statement"):
            return
        seen.add(b["id"])
        out.append(b)

    plan = status.get("plan") or {}
    pdata = plan_data(task_dir) if plan.get("valid") else {}
    md = scenario_lines(task_dir)
    scenarios = [s for s in pdata.get("test_scenarios") or [] if isinstance(s, dict) and s.get("id")] or \
        [s for s in plan.get("scenarios") or [] if isinstance(s, dict) and s.get("id")]
    proven_by = {}
    for s in scenarios:
        for a in ids(s.get("proves")) or md.get(str(s["id"]), {}).get("proves") or []:
            proven_by.setdefault(a, []).append(str(s["id"]))
    given = pdata.get("acceptance_criteria")
    criteria = given if isinstance(given, list) and given else plan.get("criteria") or \
        plan.get("acceptance_criteria") or []
    for n, c in enumerate(criteria, 1):
        c = c if isinstance(c, dict) else {"text": str(c)}
        cid = str(c.get("id") or "A%d" % n)
        add({"id": cid, "question": c.get("question") if c.get("question") in QUESTIONS else "behaves",
             "statement": (c.get("text") or "").strip(), "before": None, "after": None, "source": "plan",
             "origin": "intended", "kind": "criterion", "_scenarios": proven_by.get(cid, []), "_section": None,
             "_short": c.get("short") if isinstance(c.get("short"), str) else None})
        # A limit's messages are the rule's copy: each a facet of it, not a behaviour of its own.
        for k, m in enumerate([m for m in c.get("copy") or [] if isinstance(m, dict) and m.get("text")], 1):
            # Its sentence says what shows; when it shows is its label (`where`), not words in front of it.
            words = clip(shows_words(m["text"]), 400)
            add(dict({"id": "%s.C%d" % (cid, k), "question": "feels", "statement": words, "before": m.get("before"),
                      "after": m["text"], "source": "plan", "origin": "intended", "kind": "copy", "criteria": [cid],
                      "_scenarios": [], "_section": None},
                     **({"where": label_of(m.get("when"), words)} if label_of(m.get("when"), words) else {})))
    # A scenario is evidence for the criteria it proves. One that proves none (a plan from before criteria had ids)
    # is the intended behaviour itself, so its proof still counts.
    for s in scenarios:
        sid = str(s["id"])
        if any(sid in proven_by.get(a, []) and a in seen for a in proven_by):
            continue
        add({"id": sid, "question": s.get("question") if s.get("question") in QUESTIONS else "behaves",
             "statement": (s.get("name") or "").strip(), "before": None,
             "after": s.get("expected") or md.get(sid, {}).get("expected"),
             "how": s.get("how"), "source": "plan", "origin": "intended", "kind": "scenario",
             "_scenarios": [sid], "_section": None})

    sections = {s.get("id"): s for s in walk.get("sections") or [] if isinstance(s, dict)}
    registry = card_registry(task_dir)
    contracts = {str(c["id"]): ids(c.get("criteria")) for c in (section_block(sections.get("surface") or {}) or {})
                 .get("contracts") or [] if isinstance(c, dict) and c.get("id")}
    for key, field, question, statement, before, after in BUILT:
        section = sections.get(key)
        if not section:
            continue
        block = section_block(section) or {}
        items = block.get(field)
        if key == "flows" and field == "journeys" and not isinstance(items, list):
            items = flow_headings(section)
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict) or not item.get("id") or (key == "feel" and unattended(item)):
                continue
            evidence = item.get("evidence") if isinstance(item.get("evidence"), dict) else {}
            # The tests that showed it: any row may name them (`scenarios`), a rule under its evidence, a state or wait
            # its one `scenario`.
            linked = ids(evidence.get("scenarios")) + ids(item.get("scenarios")) + (
                [str(item["scenario"])] if item.get("scenario") else [])
            # A screen's screenshots from the test pass are named after the scenario that took them (T1-2-saved.png):
            # one taken before the id took the meaning it has now is of an earlier scenario (media_holds).
            linked += [sid for sid, path in shot_links(item) if shot_holds(task_dir, registry, sid, path)]
            if field in UNDERNEATH:
                # A route is about the criteria of the contract that shows its shapes, when it names none itself.
                item = dict(item, criteria=ids(item.get("criteria")) or contracts.get(str(item.get("contract")), []))
                if not item["criteria"] and not linked:
                    continue
            code = code_refs(item)
            screen = str(item["id"]) if field == "screens" else str(item["on"]) if isinstance(item.get("on"), str) \
                and item["on"].strip() else None
            text = clip(statement(item) or "", 400)
            where = label_of(WHERE[(key, field)](item), text) if (key, field) in WHERE else None
            # A case for existing users keeps who it is about apart from its title, for the app's Affects line (who,
            # then what they got before and get now). It is always there on such a row, even empty: a row recorded
            # without it is from before, whose statement is only who (the app's record.ts toBehaviour).
            who = " ".join(str(item.get("situation") or "").split()) if field == "existing_users" else ""
            add(dict({"id": str(item["id"]), "question": question, "statement": text,
                      "before": side(item, before), "after": side(item, after),
                      "change": item.get("change"), "source": "walkthrough", "section": key, "origin": "built",
                      "anchor": next((str(item[k]) for k in ("path", "screen", "thing", "where") if item.get(k)), None),
                      "kind": field, "criteria": ids(item.get("criteria")), "_scenarios": linked, "_section": key,
                      "_criteria_given": isinstance(item.get("criteria"), list)},
                     **({"code": code} if code else {}), **({"screen": screen} if screen else {}),
                     # Its words state a defect (skills/walkthrough-doc): nothing that passes can show it working.
                     **({"fault": True} if item.get("fault") is True else {}),
                     **({"where": where} if where else {}),
                     **({"situation": who} if field == "existing_users" else {})))
    attach_facets(out, proven_by)
    short_names(out, {str(sc["id"]): sc.get("name") for sc in scenarios})

    findings = status.get("findings") or {}
    for f in findings.get("open") or []:
        key = f.get("key")
        if not key:
            continue
        add({"id": key, "question": f.get("question") if f.get("question") in QUESTIONS else "behaves",
             "statement": clip(f.get("failure_scenario") or f.get("consequence") or f.get("title") or key, 400),
             "before": None, "after": None, "source": "finding", "origin": "threatened", "kind": "finding",
             "severity": f.get("severity"), "title": f.get("title"), "shows": [], "facets": [], "context": False,
             "_scenarios": [], "_section": None})
    return out


# The repository's own checks, by what a scenario ran: lint, format, a type check, a build, or its own test suite.
PROJECT_CHECK = re.compile(r"lint(?:er|ing)?\b|\bruff\b|\bflake8\b|\bclippy\b|\bgo vet\b|\bformat(?:ting|ter|[ -]check)\b|\bprettier\b|"
                           r"\bblack\b|fmt\b|\btype[ -]?check|\btsc\b|\bmypy\b|\bpyright\b|\bcompile|"
                           r"\bmake (?:check|test|lint)\b|"
                           r"\bproject'?s (?:own )?(?:tests|test suite|checks)|\b(?:npm|pnpm|yarn) (?:run )?test\b|"
                           r"\bpytest\b|\bgo test\b|\bcargo test\b|\bmix test\b|\bmvn test\b|\bgradlew? test\b|"
                           r"\brspec\b|\brake test\b|\bunit tests?\b|\btest suite\b", re.I)


def project_check(sc):
    """Whether a test pass's scenario is one of the repository's own checks (lint, format, types, a build, its test
    suite) rather than a scenario of the change: run as a suite or a command, and named or run as one."""
    if sc.get("via") not in ("suite", "command"):
        return False
    return bool(PROJECT_CHECK.search(" ".join(str(sc.get(k) or "") for k in ("name", "did"))))


def scenario_behaviour(sc, name, behaviours):
    """The one behaviour a scenario with no links is about, by the rare words its name and expected outcome share
    with it: [id], or [] when none is clearly it (two as close, or fewer than two words in common)."""
    rows = {b["id"]: " ".join(str(x) for x in (b.get("statement"), b.get("after")) if x) for b in behaviours
            if b.get("origin") in ("built", "intended") and not b.get("shows") and not b.get("context")}
    text = ". ".join(str(x) for x in (name or sc.get("name"), sc.get("expected")) if x)
    found = rare_matches(text, list(rows), rows) if rows and text else []
    if len(found) != 1 or len(fact_stems(text) & fact_stems(rows[found[0]])) < 2:
        return []
    return found


# A GitHub review comment's id in a decision's words ("… Answers review comment r1234567890."), as a discussion wrote it
# from the comment's link before it was told to name a comment by who left it and where (bin/flow address_who). The
# id means nothing to the person (the nothing-raw rule): the sentence that only names it goes, and a bare id with it.
# The spaces before either are taken from where they start (`(?<!\s)`), so a long run of them is read once.
COMMENT_ID_SENTENCE = re.compile(
    r"(?<!\s)\s*\b(?:Answers|Addresses|For|Re:?) (?:a |the )?(?:review )?comment r\d{6,}\b\.?", re.I)
COMMENT_ID = re.compile(r"(?<!\s)\s*\(?\b(?:review )?(?:comment )?r\d{6,}\b\)?")


def without_comment_ids(text):
    """`text` without a review comment's GitHub id (COMMENT_ID_SENTENCE); anything else as it was."""
    if not isinstance(text, str) or not re.search(r"\br\d{6,}\b", text):
        return text
    return re.sub(r"(?<!\s)\s+([.,;:])", r"\1", COMMENT_ID.sub("", COMMENT_ID_SENTENCE.sub("", text))).strip()


def plain_decision(d):
    """A decision's words as people read them: no review comment ids, also in a stored record from before."""
    for k in ("question", "chosen", "why"):
        if d.get(k):
            d[k] = without_comment_ids(d[k])
    return d


def plain_words(v):
    """A plain-words field of the test report: its text, or None when it is missing or empty."""
    return v.strip() if isinstance(v, str) and v.strip() else None


def build_evidence(task_dir, status, walk, behaviours, diff_hash, head, rests=None):
    """Everything that says whether a behaviour holds, each with what it proves and whether the code moved on since."""
    out = []
    by_scenario = {}
    for b in behaviours:
        for s in b["_scenarios"]:
            by_scenario.setdefault(s, []).append(b["id"])
    # The tests a show run found already show a row (lib/flowshowplan.py): each is that row's evidence too.
    import flowshowplan
    for sid, rows in flowshowplan.linked(task_dir, behaviours, test_scenarios(task_dir)).items():
        by_scenario[sid] = list(dict.fromkeys(by_scenario.get(sid, []) + rows))
    test = status.get("test") or {}
    test_fresh = test.get("status") == "done"
    shown = {str(s.get("id")): s for s in test.get("scenarios") or [] if isinstance(s, dict)}
    test_at = next((s.get("finished") for s in status.get("stages") or [] if s.get("name") == "test"), None)
    planned = {str(s.get("id")): s for s in plan_data(task_dir).get("test_scenarios") or [] if isinstance(s, dict)}
    # Plain words a later pass wrote for a test that said what it saw only in shorthand (lib/flowplain.py): read from
    # the task folder, never asked for here.
    import flowplain
    plain_kept = flowplain.kept(task_dir)
    casts = flowcast.reader(task_dir)
    for sc in test_scenarios(task_dir) or list(shown.values()):
        sid = str(sc["id"])
        view = shown.get(sid, {})
        # What the test is called: the report's name, else the plan's, never its bare id ("Empty name, v1").
        name = next((n.strip().rstrip(".") for n in (sc.get("name"), (planned.get(sid) or {}).get("name"))
                     if isinstance(n, str) and n.strip() and n.strip() != sid), None)
        result = {"pass": "holds", "fail": "fails"}.get(sc.get("result"), "unsure")
        steps = [{"name": s.get("name"), "ms": s.get("ms")} for s in sc.get("steps") or [] if isinstance(s, dict)]
        known = {b["id"] for b in behaviours}
        proves = [p for p in dict.fromkeys(by_scenario.get(sid, []) + ids(sc.get("proves"))) if p in known]
        check = project_check(sc)
        if not proves and not check:
            # A scenario nothing links to (a review's pass runs before the walkthrough names its rows): the behaviour
            # its words are about, so a failing one marks that behaviour and never hides among the project's checks.
            proves = scenario_behaviour(sc, name, behaviours)
        out.append({"id": "test:%s" % sid, "kind": "test", "scenario": sid, "name": name, "project_check": check,
                    "proves": proves, "result": result, "raw_result": sc.get("result"),
                    # The person's own step (a test Flow couldn't get through is never a dead end), or one they skipped.
                    "your_step": flowscenarios.your_step(sc), "skipped": flowscenarios.person_skipped(sc),
                    "observed": sc.get("actual") or sc.get("note") or "", "expected": sc.get("expected"),
                    # What it saw, and why it failed, in plain words, as the test pass wrote them once: the app leads
                    # a failing test with these, and keeps `observed`'s detail for Details.
                    "saw_plain": plain_words(sc.get("seen")) or (flowplain.seen_for(task_dir, sc, plain_kept)
                                                                 if plain_kept else None),
                    "why": plain_words(sc.get("why")) if result == "fails"
                    else None,
                    "media": {"video": view.get("video"), "screenshots": view.get("screenshots") or [
                        p for p in sc.get("screenshots") or [] if isinstance(p, str)
                        and (Path(task_dir) / p).is_file()]},
                    "steps": steps, "states_seen": [s for s in sc.get("states_seen") or [] if isinstance(s, str)],
                    "apps": [a for a in sc.get("apps") or [] if isinstance(a, str)],
                    # What an API or command-line test sent and got back: its proof to look at, as a screenshot is.
                    "exchanges": flowscenarios.exchanges(sc, casts),
                    "decisions": ids(sc.get("decisions")),
                    # When its result was seen: when the pass that gave it landed it (a test pass, finish's verify
                    # pass, a step finished with the person: bin/flow scenario_ran), never just when the last test
                    # pass ended. The page's addresses of its media carry it (app shared/page.ts), so a rerun that
                    # writes the same file again is read again.
                    "at": view.get("ran_at") or test_at,
                    # Current while what it rests on stands (bin/flow test_rests); `older`: it ran on other code that
                    # does not reach it, which the app counts in its one line over the list.
                    "fresh": view["fresh"] if isinstance(view.get("fresh"), bool) else test_fresh,
                    **({"older": True} if view.get("older") else {}),
                    # The commit it was seen on, once the code is no longer that (bin/flow seen_on).
                    **({"commit": view["commit"]} if isinstance(view.get("commit"), str) else {}),
                    **({"accepted": view["accepted"]} if view.get("accepted") else {}),
                    # A replay of it couldn't do a step, and the person has not acted yet (bin/flow test_view,
                    # lib/flowplay.py callout): its proof counts as out of date meanwhile (evidence_state).
                    **({"replay_broke": view["replay_broke"]} if isinstance(view.get("replay_broke"), dict) else {}),
                    # The change no longer does what it showed (bin/flow test_view, lib/flowproof.py gone): its proof
                    # stays, off the story.
                    **({"gone": view["gone"]} if isinstance(view.get("gone"), dict) else {}),
                    # Kept from an earlier pass by one that reran only what the changes could affect: why, and the
                    # commit it ran on (bin/flow test_view).
                    **({"kept": view["kept"]} if isinstance(view.get("kept"), dict) else {})})

    wt = status.get("walkthrough") or {}
    # The walkthrough's checks and the contracts are about the code: a test pass since the page was built does not age them.
    walk_fresh = bool(wt.get("code_fresh", wt.get("fresh")))
    # Each part rests on the code it names (bin/flow walkthrough_view `parts`): a code check or a contract goes out of
    # date only with its own code. `older`: the page was written on other code that does not reach it.
    parts = wt.get("parts") if isinstance(wt.get("parts"), dict) else {}
    moved = bool(wt.get("diff")) and bool(diff_hash) and wt.get("diff") != diff_hash

    def part_fresh(section):
        held = parts[section] if isinstance(parts.get(section), bool) else walk_fresh
        return {"fresh": held, **({"older": True} if held and moved else {})}
    by_section = {}
    for b in behaviours:
        if b["_section"]:
            by_section.setdefault(b["_section"], []).append(b["id"])
    for section in walk.get("sections") or []:
        if not isinstance(section, dict) or not isinstance(section.get("check"), dict):
            continue
        c = section["check"]
        proves = by_section.get(section.get("id"), [])
        if not proves:
            continue
        doubtful = (c.get("disputed") or 0) + (c.get("unconfirmed") or 0)
        piece = {"kind": "codex", "section": section["id"], "name": section.get("title"), "check": c, "media": None,
                 "at": walk.get("generated") or wt.get("generated"), **part_fresh(section["id"])}
        checked = "%d claims checked against the code, %d corrected, %d disputed, %d not confirmed" % (
            c.get("claims") or 0, c.get("flagged") or 0, c.get("disputed") or 0, c.get("unconfirmed") or 0)
        doubts = c.get("doubts") if isinstance(c.get("doubts"), list) else None
        placed = doubtful and doubts is not None and len(doubts) >= doubtful and all(
            isinstance(d, dict) and ids(d.get("items")) for d in doubts)
        if not placed:
            # No doubt, or one the check does not tie to rows (a check from before it did): the part as one piece.
            out.append(dict(piece, id="codex:%s" % section["id"], proves=proves,
                            result="unsure" if doubtful else "holds", observed=checked))
            continue
        # A disputed or unconfirmed claim weighs only on the rows it is about; the part's other rows hold.
        doubted = {i for d in doubts for i in ids(d.get("items"))}
        holds = [p for p in proves if p not in doubted]
        unsure = [p for p in proves if p in doubted]
        if holds:
            out.append(dict(piece, id="codex:%s" % section["id"], proves=holds, result="holds", observed=checked))
        if unsure:
            # A Disputed note reads "The check says …. The writer: …" (older walkthroughs: "Codex says …. Claude: …");
            # an unconfirmed claim is quoted.
            said = "; ".join(clip(d.get("text") if d.get("kind") == "disputed" and d.get("text") else
                                  "“%s” is not confirmed in the code" % (d.get("text") or "a claim"), 240)
                             for d in doubts if set(ids(d.get("items"))) & set(unsure))
            out.append(dict(piece, id="codex:%s:doubt" % section["id"], proves=unsure, result="unsure",
                            observed=said))
    surface = next((section_block(s) for s in walk.get("sections") or [] if isinstance(s, dict)
                    and s.get("id") == "surface"), None) or {}
    for c in surface.get("contracts") or []:
        if not isinstance(c, dict) or not c.get("id") or not isinstance(c.get("sibling"), dict):
            continue
        sib = c["sibling"]
        diffs = [d for d in sib.get("differences") or [] if isinstance(d, str)]
        out.append({"id": "contract:%s" % c["id"], "kind": "contract", "proves": [str(c["id"])], "result": "holds",
                    "name": sib.get("name"), "observed": "Beside %s: %s" % (
                        sib.get("name") or "its nearest sibling", "; ".join(diffs) or "no differences"),
                    "sibling": sib, "media": None, "at": walk.get("generated") or wt.get("generated"),
                    **part_fresh("surface")})

    # GitHub's checks are not evidence (0.4.3): they prove no behaviour, and the pull request sheet shows them.

    for e in own(task_dir)["evidence"]:
        item = {k: v for k, v in e.items() if k not in ("diff", "root")}
        item["fresh"] = bool(e.get("diff") and diff_hash and e["diff"] == diff_hash)
        if e.get("kind") == "read" and not item["fresh"] and e.get("root"):
            # Flow's reading of a file holds while the file still says those words, whatever else the code changes.
            item["fresh"] = bool(flowshowplan.found_in([e["root"]], e.get("file"), e.get("quote")))
        elif e.get("kind") == "observation" and not item["fresh"] and e.get("since") and rests:
            # What the person saw running rests on the app's code it ran on, as a test's result does (the test kind's
            # rests_on): out of date only when app code changed since, never for a docs or test edit.
            item["fresh"] = carry().holds("test", {"diff": e.get("diff"), "since": e["since"]}, rests) is True
        out.append(item)
    return out


def build_decisions(task_dir, status, walk, behaviours, asks=None):
    """Every decision on the card, oldest first: the status snapshot's (plan, plan review, deviations, the fix loop,
    discuss, triage, follow-up), the walkthrough's design choices, and the ones people recorded; the plan's and
    triage's unanswered questions come first as open decisions. The same decision from several sources is one
    (lib/flowattention.py fold_same); `asks`, when a dict, gathers the pairs only the same-decisions pass can tell."""
    known = {b["id"]: b for b in behaviours}
    pdata = plan_data(task_dir)
    pq = {str(q.get("id")): q for q in pdata.get("open_decisions") or [] if isinstance(q, dict)}
    plan_turns = user_turns(task_dir, "plan")
    discuss_turns = user_turns(task_dir, "discuss")
    points = {}
    for p in (status.get("discuss") or {}).get("points") or []:
        if isinstance(p, dict):
            points["discuss:%s" % p.get("id")] = p
            if p.get("finding"):
                points[p["finding"]] = p
    out, counts = [], {}

    def thread_turns(key):
        info = read_json(Path(task_dir) / "threads" / ("%s.json" % re.sub(r"[^A-Za-z0-9._-]", "_", key)))
        return user_turns(task_dir, "thread", info.get("session_id")) if isinstance(info, dict) and \
            info.get("session_id") else []

    def about_of(subject, source, named=None):
        if subject in known:
            return [subject]
        if source == "plan":
            q = pq.get(subject.split(":", 1)[-1]) or {}
            return [a for a in ids(q.get("about"))]
        # The criteria a deviation says it touches (the plan's decisions it names are for lib/flowbriefs.py linked_brief).
        return [a for a in ids(named) if a in known] if source == "deviation" else []

    for d in status.get("decisions") or []:
        if not isinstance(d, dict):
            continue
        subject, source = str(d.get("subject") or ""), d.get("source") or ""
        counts[subject] = counts.get(subject, 0) + 1
        did = subject if counts[subject] == 1 else "%s#%d" % (subject, counts[subject])
        options = list(OPTIONS.get(source, []))
        recommended = None
        origin = None
        if source == "plan":
            q = pq.get(subject.split(":", 1)[-1]) or {}
            recommended = q.get("recommended")
            options = plan_options(q, recommended)
            if d.get("answer") and d["answer"] not in options:
                options.append(d["answer"])
            qid = subject.split(":", 1)[-1]
            origin = own_answer(turn_from(plan_turns, None, [qid, d.get("answer") or ""]), qid)
        elif source in ("discuss", "triage"):
            p = points.get(subject) or {}
            at = p.get("decided") or d.get("at")
            turns = thread_turns(p.get("finding") or subject) if (p.get("thread") or source == "triage") else []
            origin = turn_from(turns, at) or (turn_from(discuss_turns, at) if source == "discuss" else None)
        who = WHO.get(source, "user")
        if source == "plan" and recommended and d.get("answer") == recommended:
            who = "claude-recommended"
        out.append({"id": did, "subject": subject, "question": d.get("question") or "", "options": options,
                    "chosen": d.get("answer"), "recommended": recommended, "why": d.get("reason") or "", "who": who,
                    "at": d.get("at"), "source": source, "ref": d.get("ref"), "from": origin,
                    "about": about_of(subject, source, d.get("about")), "pending": bool(d.get("pending")),
                    # What the plan's question, or a deviation, says the running app would show.
                    "expect_given": expect_list((pq.get(subject.split(":", 1)[-1]) or {}).get("expect")
                                                if source == "plan" else d.get("expect")),
                    "explicit_supersedes": (pq.get(subject.split(":", 1)[-1]) or {}).get("supersedes")
                    if source == "plan" else None})

    flows = next((section_block(s) for s in walk.get("sections") or [] if isinstance(s, dict)
                  and s.get("id") == "flows"), None) or {}
    for c in flows.get("decisions") or []:
        if not isinstance(c, dict) or not c.get("id") or not c.get("choice"):
            continue
        about = [a for a in ids(c.get("about")) if a in known]
        out.append({"id": "walkthrough:%s" % c["id"], "subject": "walkthrough:%s" % c["id"],
                    "question": choice_question(c["choice"], c.get("instead_of")),
                    "options": [x for x in (c.get("choice"), c.get("instead_of")) if x], "chosen": c["choice"],
                    "recommended": None, "why": c.get("why") or "", "who": "claude", "at": walk.get("generated"),
                    "source": "walkthrough", "ref": {"file": "walkthrough.json", "anchor": c["id"]}, "from": None,
                    "about": decides("%s %s" % (c["choice"], c.get("instead_of") or ""), about, known),
                    "precedent": c.get("precedent"), "expect_given": expect_list(c.get("expect")),
                    # Where the code makes the choice, and what the row says of itself: a fault, or a restatement of
                    # (`settles`) or a turn from (`against`) one of the person's decisions (lib/flowattention.py).
                    "code": [r for r in ids(c.get("code")) if CODE_REF.match(r)][:5],
                    "_fault": c.get("fault") is True,
                    "_settles": c.get("settles") if isinstance(c.get("settles"), str) else None,
                    "_against": c.get("against") if isinstance(c.get("against"), str) else None})

    for r in own(task_dir)["decisions"]:
        # The person's answer to one of the plan's questions, given on the card (PLAN_SUBJECT): the question's own
        # recommendation, what it is about and what it would show, as the plan's answer to it has them.
        asked = pq.get(PLAN_SUBJECT.match(str(r.get("subject") or "")).group(1)) \
            if PLAN_SUBJECT.match(str(r.get("subject") or "")) else None
        out.append({"id": r.get("id"), "subject": r.get("subject") or r.get("id"), "question": r.get("question"),
                    "options": r.get("options") or [], "chosen": r.get("chosen"),
                    "recommended": asked.get("recommended") if asked else None,
                    "why": r.get("why") or "", "who": r.get("who") or "user", "at": r.get("at"), "source": "recorded",
                    "ref": {"file": RECORD_FILE, "anchor": r.get("id")}, "from": r.get("from"),
                    "about": r.get("about") or (about_of(r["subject"], "plan") if asked else []),
                    "settles": r.get("settles"), "explicit_supersedes": r.get("supersedes"),
                    "conflicts": r.get("conflicts") or [],
                    "conflict_details": r.get("conflict_details") or [], "check": r.get("check"),
                    "replaces": r.get("replaces") or [],
                    "kind": r.get("kind"), "_given_kind": r.get("kind"),
                    "expect_given": expect_list(asked.get("expect") if asked and r.get("expect") is None
                                                else r.get("expect")),
                    **({"settled_by": r["settled_by"]} if r.get("settled_by") else {}),
                    **({"covers": r["covers"]} if r.get("covers") else {}),
                    **({"after_build": r["after_build"]} if r.get("after_build") else {})})

    # Newest wins: a later decision on the same subject, or one that names an earlier one, supersedes it. An answer that
    # covers other items too (`covers`) is replaced once each of them has a newer one.
    by_id = {d["id"]: d for d in out}
    last = {}
    for d in out:
        d.setdefault("conflicts", [])
        d.setdefault("conflict_details", [])
        d.setdefault("sources", [d["source"]])
        d.setdefault("also", [])
        d["supersedes"], d["superseded_by"] = None, None
        explicit = d.pop("explicit_supersedes", None) or ""
        if "/" in explicit and explicit not in by_id:
            d["supersedes"] = explicit  # another card's decision, which this one replaces on purpose
        subjects = list(dict.fromkeys([d["subject"]] + items_answered(d)))
        earlier = [by_id[explicit]] if explicit in by_id else []
        earlier += [last[k] for k in subjects if k in last and all(
            k2 in subjects for k2, e in last.items() if e is last[k])]
        for e in earlier:
            if e is not d and not e["superseded_by"]:
                e["superseded_by"], d["supersedes"] = d["id"], d["supersedes"] or e["id"]
        last.update({k: d for k in subjects})
    checks = own(task_dir)["checks"]
    for d in out:
        c = checks.get(d["id"])
        if d["source"] != "recorded" and c and c.get("key") == decision_key(d):
            d.update(check=c.get("check"), conflicts=list(c.get("conflicts") or []),
                     conflict_details=list(c.get("conflict_details") or []), replaces=list(c.get("replaces") or []))
    for d in out:
        d["kind"] = decision_kind(d, pq)
    # What each one is (a call on a finding, an answer to a risk or point, a note, or a choice), then one entry for
    # each decision, however many sources said it.
    fa = attention()
    out = fa.fold_same(fa.roles(out, status), known, fa.kept(task_dir, fa.SAME_FILE), asks)
    by_id = {d["id"]: d for d in out}
    for d in out:
        d["status"] = "superseded" if d["superseded_by"] else "current"
    settled_conflicts(out, by_id)
    kept_conflicts(out, own(task_dir)["conflicts_kept"])
    for d in out:
        if d["kind"] in ("build", "process"):
            d["settles"] = None
        elif not d.get("settles"):
            d["settles"] = next((known[a]["question"] for a in d["about"] if a in known), None)

    opened = []
    plan = status.get("plan") or {}
    for q in plan.get("open_decisions") or []:
        if isinstance(q, dict) and q.get("answer") is None:
            raw = pq.get(str(q.get("id"))) or {}
            options = plan_options(raw, q.get("recommended"))
            opened.append({"id": "plan:%s" % q.get("id"), "subject": "plan:%s" % q.get("id"),
                           "question": q.get("question") or "", "options": options,
                           "chosen": None,
                           "recommended": q.get("recommended"), "why": "", "who": None, "at": None, "source": "plan",
                           "ref": {"file": "plan.md", "anchor": q.get("id")}, "from": None,
                           "about": [a for a in ids(raw.get("about")) if a in known], "settles": None,
                           "supersedes": None, "superseded_by": None, "conflicts": [], "conflict_details": [],
                           "status": "open", "expect_given": expect_list(raw.get("expect"))})
            # When it matters and what each answer means, so it can be answered from its card.
            opened[-1].update(decision_context(raw, options))
            opened[-1]["kind"] = decision_kind(opened[-1], pq)
    triage = status.get("triage") or {}
    titles = {f.get("key"): f for f in (status.get("findings") or {}).get("open") or [] if isinstance(f, dict)}
    for key in triage.get("undecided") or []:
        f = titles.get(key) or {}
        opened.append({"id": key, "subject": key, "question": f.get("title") or key,
                       "options": list(OPTIONS["triage"]), "chosen": None, "recommended": None, "why": "",
                       "who": None, "at": None, "source": "triage", "ref": {"file": "findings.md", "anchor": f.get("id")},
                       "from": None, "about": [key] if key in known else [], "settles": f.get("question"),
                       "supersedes": None, "superseded_by": None, "conflicts": [], "conflict_details": [],
                       "status": "open", "kind": "behaviour"})
    return attention().roles(opened, status) + out


def attention():
    import flowattention
    return flowattention


def carry():
    import flowcarry
    return flowcarry


def same_words(text):
    """A question as compared for "asked again": case, apostrophes, spaces and punctuation aside."""
    return carry().same_words(text)


def settled_conflicts(decisions, by_id):
    """On each current decision, `settled`: the conflicts that stood until it took an earlier decision's place,
    [{decision: the one it replaced, with: the decision that one went against}], so the newer decision is shown as
    the answer to them. One it goes against itself is not settled."""
    current = {d["id"] for d in decisions if d["status"] == "current"}
    for d in decisions:
        if d["status"] != "current":
            continue
        out = []
        for e in decisions:
            if e["superseded_by"] != d["id"]:
                continue
            against = list(e.get("conflicts") or []) + [x["id"] for x in decisions if e["id"] in (x.get("conflicts") or [])]
            for other in dict.fromkeys(against):
                if other != d["id"] and other not in (d.get("conflicts") or []) and (other in current or "/" in other):
                    out.append({"decision": e["id"], "with": other})
        if out:
            d["settled"] = out


def conflict_item(d, other_id, by_id):
    """A conflict as lib/flowcarry.py's `conflict` kind reads it: its two sides, their words and why."""
    other = by_id.get(other_id) or next((c for c in d.get("conflict_details") or [] if isinstance(c, dict)
                                         and c.get("id") == other_id), {}) or {}
    why = next((c.get("why") for c in d.get("conflict_details") or [] if isinstance(c, dict)
                and c.get("id") == other_id), None) or ""
    sides = sorted([same_words(d.get("chosen")), same_words(other.get("chosen"))])
    return {"decision": d["id"], "with": other_id, "why": why, "sides": " || ".join(sides)}


def kept_conflicts(decisions, kept):
    """Each conflict once, and none the person settled (design.md "Answered once", lib/flowcarry.py `conflict`):
    - a conflict both of this card's decisions name (each check names the other) stays on the newer one only;
    - one the person settled without a new decision ("Keep both", or one side wins: settle_conflict) leaves both
      decisions while both say what they said then (decision_key); the side that lost to a winner is superseded by
      it. Each such decision says so in `kept_conflicts` [{with, how, winner, at}]. Once either side changed, the
      conflict stands again: a new check of the changed decision raises it."""
    fc = carry()
    by_id = {d["id"]: d for d in decisions}
    keys = {d["id"]: decision_key(d) for d in decisions}
    for d in decisions:
        for other in list(d.get("conflicts") or []):
            o = by_id.get(other)
            if o is not None and d["id"] in (o.get("conflicts") or []) and (str(o.get("at") or ""), o["id"]) > \
                    (str(d.get("at") or ""), d["id"]):
                d["conflicts"] = [c for c in d["conflicts"] if c != other]
    for d in decisions:
        for other in list(d.get("conflicts") or []):
            s = fc.conflict_settled(conflict_item(d, other, by_id), kept, keys)
            if s is None:
                continue
            d["conflicts"] = [c for c in d["conflicts"] if c != other]
            note = {"with": other, "how": s.get("how"), "winner": s.get("winner"), "at": s.get("at")}
            d.setdefault("kept_conflicts", []).append(note)
            loser = other if s.get("winner") == d["id"] else d["id"] if s.get("winner") == other else None
            winner = s.get("winner")
            if s.get("how") == "wins" and loser in by_id and winner in by_id and not by_id[loser]["superseded_by"]:
                by_id[loser]["superseded_by"] = winner
                by_id[loser]["status"] = "superseded"
                by_id[loser]["lost_to"] = winner  # still what the person answered on its item (choice_answers)
                by_id[winner]["supersedes"] = by_id[winner].get("supersedes") or loser


def conflict_groups(record_or_decisions):
    """The conflicts standing on a card, folded (lib/flowcarry.py conflict_groups): [[{decision, with, why}, ...]],
    each group one conflict to settle, however many decisions name it."""
    decisions = record_or_decisions.get("decisions") if isinstance(record_or_decisions, dict) else record_or_decisions
    decisions = [d for d in decisions or [] if isinstance(d, dict)]
    by_id = {d["id"]: d for d in decisions if d.get("id")}
    items = [conflict_item(by_id[did], other, by_id) for did, against in live_conflicts(decisions).items()
             for other in against]
    return [[items[i] for i in g] for g in carry().conflict_groups(items)]


def settle_conflict(task_dir, decisions, decision, other, how, winner=None, said=None):
    """The person settled a conflict without a new decision: both stand (`both`), or one side wins (`wins`, `winner`
    one of the two). Kept with what both said then (decision_key), so it is never raised again unless one of them
    changes (kept_conflicts). `decisions`: the card's record decisions now."""
    by_id = {d.get("id"): d for d in decisions if isinstance(d, dict)}
    if decision not in by_id:
        raise RecordError("no decision %s on this card" % decision)
    if how not in ("both", "wins"):
        raise RecordError("a conflict is settled by keeping both, or by one side winning")
    if how == "wins" and winner not in (decision, other):
        raise RecordError("the winner is one of the two decisions")
    if how == "wins" and (other not in by_id or "/" in str(other)):
        raise RecordError("another change's decision is replaced by recording what holds now on this one")
    keys = {i: decision_key(by_id[i]) for i in (decision, other) if i in by_id}

    def change(data):
        pair_ = sorted([decision, other])
        data["conflicts_kept"] = [c for c in data["conflicts_kept"] if sorted(c["pair"]) != pair_]
        entry = {"pair": pair_, "keys": keys, "how": how, "winner": winner if how == "wins" else None, "at": now()}
        if said:
            entry["said"] = clip(said, 300)
        data["conflicts_kept"].append(entry)
        return entry
    return _with_lock(task_dir, change)


def keep_choice(task_dir, decisions, decision, key=None):
    """The person kept a choice made without them as it is (Keep it on a build, Fine as is on a review): an answer, so
    it leaves Worth a second look (lib/flowattention.py). Kept with what it says now (decision_key): a rewritten choice
    is judged and shown again. `decisions`: the card's record decisions now; `key`, when given, is the key the person
    saw, and a choice that changed since is refused. Returns {id, key, at}."""
    d = next((x for x in decisions if isinstance(x, dict) and x.get("id") == decision), None)
    if d is None or d.get("status") != "current":
        raise RecordError("no current decision %s on this card" % decision)
    if d.get("role") not in (None, "choice"):
        raise RecordError("only a choice is kept as it is; %s is decided where it is shown" % decision)
    now_key = decision_key(d)
    if key is not None and key != now_key:
        raise RecordError("this choice changed since you saw it; look at it again")

    def change(data):
        entry = {"id": decision, "key": now_key, "at": now()}
        data["accepted"] = [a for a in data["accepted"] if a["id"] != decision] + [entry]
        return entry
    return _with_lock(task_dir, change)


def live_conflicts(decisions):
    """{decision id: [conflict ids still standing]}: a conflict stands while both decisions are current. One from
    another card counts as current until this one is superseded, or until a current decision of this card supersedes
    it on purpose (`supersedes: <card>/<id>`)."""
    current = {d["id"] for d in decisions if d.get("status") == "current"}
    replaced = {d.get("supersedes") for d in decisions if d.get("status") == "current"
                and "/" in (d.get("supersedes") or "")}
    out = {}
    for d in decisions:
        if d.get("status") != "current" or not d.get("conflicts"):
            continue
        left = [c for c in d["conflicts"] if ("/" in c and c not in replaced) or c in current]
        if left:
            out[d["id"]] = left
    return out


def replay_broke(e):
    """Whether a test that holds has a replay that couldn't do a step, not yet acted on (design.md section 41): its
    proof counts as out of date, the way a test the code outran does, whether or not the code moved too. A test that
    fails says so first: the call-out never hides a failure."""
    return bool(e.get("replay_broke")) and e.get("result") == "holds"


def seen_running(e):
    """Whether a piece of evidence saw the behaviour running (a test, the person's observation), rather than read it
    in the code (a code check, a contract comparison, Flow's reading of a file)."""
    return e.get("kind") in SEEN


def evidence_state(evidence):
    """How well a behaviour's evidence shows it, as the app's evidenceState says: fails (a current piece fails),
    unproven (nothing seen running, or a current piece not confirmed), stale (some piece seen running the code has
    since outrun, or a test whose replay broke, and one held), else proven: something was seen running and every piece
    seen running holds and is current. Only what was seen can show that something works: a code check, a contract
    comparison or a file reading can raise a doubt (unsure), never prove a row, and their age does not matter. So a
    broken replay beats fresh and sits with stale; a current failure beats both."""
    fresh = [e for e in evidence if e.get("fresh") and not replay_broke(e)]
    if any(e.get("result") == "fails" for e in fresh):
        return "fails"
    seen = [e for e in evidence if seen_running(e)]
    if not seen or any(e.get("result") == "unsure" for e in fresh):
        return "unproven"
    if any(not e.get("fresh") or replay_broke(e) for e in seen):
        return "stale" if any(e.get("result") == "holds" for e in seen) else "unproven"
    return "proven"


def behaviour_status(b, evidence, dropped, built):
    """dropped (a current decision dropped it), threatened (a finding, or current evidence that fails), proven
    (evidence_state: seen running, and every piece seen running holds and is current, so a current check not
    confirmed, one the code has outrun, or a row only read in the code leaves it unproven), built (the walkthrough
    describes it, or the plan's work is implemented), else intended."""
    if b["id"] in dropped:
        return "dropped"
    state = evidence_state(evidence)
    if b["origin"] == "threatened" or state == "fails":
        return "threatened"
    if state == "proven" and not b.get("fault"):
        return "proven"
    return "built" if b["origin"] == "built" or built else "intended"


def evidence_words(e):
    """A piece of evidence as the user reads it, with no ids: a test by its name, a code check by its part."""
    name = clip(" ".join(str(e.get("name") or "").split()).rstrip("."), 80)
    kind = e.get("kind")
    if kind == "test":
        return "the test \u201c%s\u201d" % name if name else "a test"
    if kind == "codex":
        return "the code check of \u201c%s\u201d" % name if name else "a code check"
    if kind == "observation":
        return "what you saw"
    if kind == "contract":
        return "the contract check"
    if kind == "read":
        return "Flow’s reading of %s" % e["file"] if e.get("file") else "Flow’s reading of the file"
    return name or "a check"


def older_code(stale):
    """What ran on code since changed, in one line however many pieces it is: the one piece by name ("the test
    “Too-long name” ran on older code"), else how many ("8 checks ran on older code"). `stale` holds them by the
    words they read as, so the same test from two runs counts once."""
    words = list(dict.fromkeys(evidence_words(e) for e in stale))
    if len(words) == 1:
        return "%s %s on older code" % (words[0], "was" if stale[0].get("kind") == "observation" else "ran")
    tests = all(e.get("kind") == "test" for e in stale)
    return "%d %s ran on older code" % (len(words), "tests" if tests else "checks")


def why_not(b, status, evidence):
    """Why a behaviour is not proven, in the user's words and without ids, and the evidence ids it speaks of:
    (text, refs), or (None, []) for a proven or dropped one. What holds comes first (or, when nothing was seen running,
    that it was only read in the code), then what fails, could not be tested (with the test report's reason), or did
    not confirm it, then, in one line, what ran on older code (older_code). Each is its own short sentence, by skills/writing-rules.md: one fact per sentence, in the active
    voice."""
    if status in ("proven", "dropped"):
        return None, []
    # A test whose replay broke is said as that, whether or not the code moved since too (evidence_state).
    broke = [e for e in evidence if replay_broke(e)]
    evidence = [e for e in evidence if not replay_broke(e)]
    fresh = [e for e in evidence if e.get("fresh")]
    holds = [e for e in fresh if e.get("result") == "holds"]
    parts, refs = [], []
    if evidence and not any(seen_running(e) for e in evidence + broke):
        # Read in the code only: what the code check says is not what anyone saw, so it is said as that.
        parts.append("only read in the code, never seen running")
        refs += [e["id"] for e in holds]
    elif holds:
        named = sorted(holds, key=lambda e: e.get("kind") != "test")[:1]
        more = len(holds) - len(named)
        parts.append("%s holds" % evidence_words(named[0]) + (
            ", and %d more hold%s" % (more, "" if more > 1 else "s") if more else ""))
        refs += [e["id"] for e in holds]
    for e in broke:
        c = e["replay_broke"]
        parts.append("the replay of %s broke at step %s%s" % (
            evidence_words(e), c.get("step") or "?",
            ": %s" % clip(" ".join(str(c.get("reason") or "").split()).rstrip("."), 160) if c.get("reason") else ""))
        refs.append(e["id"])

    def reason(e):
        said = clip(" ".join(str(e.get("observed") or "").split()).rstrip("."), 160)
        return ": %s" % said if said else ""
    stale = [e for e in evidence if not e.get("fresh")]
    for e in evidence:
        words = evidence_words(e)
        if not e.get("fresh"):
            continue  # said once, after the rest
        if e.get("result") == "fails":
            parts.append("%s fails%s" % (words, reason(e)))
        elif e.get("result") == "unsure" and e.get("your_step"):
            # Never a dead end: it is the person's to try; why Flow couldn't is for the step's own Details.
            parts.append("%s waits on you to try it" % words)
        elif e.get("result") == "unsure" and e.get("skipped"):
            parts.append("you skipped %s" % words)
        elif e.get("result") == "unsure":
            parts.append("%s doesn\u2019t confirm it%s" % (words, reason(e)))
        else:
            continue
        refs.append(e["id"])
    if stale:
        parts.append(older_code(stale))
        refs += [e["id"] for e in stale]
    if b.get("origin") == "threatened":
        parts.insert(0, "a review finding says this can break")
    elif b.get("fault"):
        parts.insert(0, "the walkthrough says this is a fault in the change")
    if not evidence and not broke and b.get("origin") != "threatened":
        parts.append("no test or check shows it yet")
    # Two runs of one test that fail the same way say it once.
    text = " ".join((p[0].upper() + p[1:]).rstrip(".") + "." for p in dict.fromkeys(parts))
    return text or None, list(dict.fromkeys(refs))


def expect_list(raw):
    """A decision's expectations as given ([{what, via}], or plain sentences), each with its id E1, E2, ...; None when
    none were given, so they are derived from its behaviours instead. An empty list says nothing can be seen."""
    if not isinstance(raw, list):
        return None
    out = []
    for x in raw:
        what, via = (x, None) if isinstance(x, str) else (x.get("what"), x.get("via")) if isinstance(x, dict) else (None,
                                                                                                                None)
        if isinstance(what, str) and what.strip():
            out.append({"id": "E%d" % (len(out) + 1), "what": clip(what, 400), "via": via if via in VIA else "test"})
    return out


def decision_ref(ref, task):
    """(decision id, expectation id or None) from a scenario's or observation's `decisions` entry: "plan:Q1",
    "plan:Q1/E2", or either with the card's uid prefix."""
    ref = str(ref).strip()
    if task and ref.startswith(task + "/"):
        ref = ref[len(task) + 1:]
    head, _, tail = ref.rpartition("/")
    return (head, tail) if head and re.match(r"^E\d+$", tail) else (ref, None)


def seen_state(pieces):
    """One expectation's state from its evidence: only what was seen running (a test, an observation) can show
    it followed. (state, why, refs, checked_at); a code check alone leaves it unchecked."""
    seen = [e for e in pieces if e.get("kind") in SEEN]
    if not seen:
        if pieces:
            return "unchecked", "only checked in the code, not seen running", [e["id"] for e in pieces], None
        return "unchecked", "nothing has shown it yet", [], None
    at = max((str(e.get("at")) for e in seen if e.get("at")), default=None)
    state = evidence_state(seen)
    fresh = [e for e in seen if e.get("fresh")]

    def said(e):
        o = clip(" ".join(str(e.get("observed") or "").split()).rstrip("."), 160)
        return ": %s" % o if o else ""
    if state == "fails":
        bad = [e for e in fresh if e.get("result") == "fails"]
        return ("not_followed", "; ".join("%s fails%s" % (evidence_words(e), said(e)) for e in bad[:2]),
                [e["id"] for e in bad], at)
    holds = [e for e in seen if e.get("result") == "holds"]
    named = sorted(holds, key=lambda e: e.get("kind") != "test")
    seen_in = "seen in %s%s" % (evidence_words(named[0]), " (and %d more)" % (len(named) - 1)
                                if len(named) > 1 else "") if named else ""
    if state == "proven":
        return "followed", seen_in, [e["id"] for e in holds], at
    if state == "stale":
        old = [e for e in seen if not e.get("fresh") or replay_broke(e)]
        since = "its replay broke since" if any(replay_broke(e) for e in old) else "the code changed since"
        return ("stale", "%s, but %s" % (seen_in or "seen before", since), [e["id"] for e in old + holds], at)
    unsure = [e for e in fresh if e.get("result") == "unsure"]
    return ("unchecked", "; ".join("%s couldn’t show it%s" % (evidence_words(e), said(e)) for e in unsure[:2])
            or "nothing has shown it yet", [e["id"] for e in unsure], at)


FOLLOW_ORDER = ("not_followed", "unchecked", "stale", "followed")
# Calls on a review's findings (comment on it, fix it now or later, how the author answered), not on the product:
# nothing running shows them, so they have no `followed`.
REVIEW_CALLS = ("triage", "review_fix_loop", "followup")
# The person's own answers, which may take what to look for from the behaviours they are about (follow_decisions).
DERIVES = ("plan", "recorded", "discuss")


def reliably_not_followed(d):
    """Whether the running app was seen going against a decision, judged by what it was meant to show: its stated
    expectations, or the behaviours the person's own answer is about (`followed.basis`)."""
    f = d.get("followed") or {}
    return d.get("status") == "current" and f.get("state") == "not_followed" and f.get("basis") in ("stated", "derived")


def follow_decisions(decisions, behaviours, evidence, task):
    """Each decision's `expect` (what you would see if it is followed: given by the plan, the walkthrough or the
    person, else derived from the behaviours it is about) and `followed` {state, why, refs, checked_at, instead?}:
    followed when every expectation was seen holding on the current code, not_followed when one was seen failing,
    stale when the code changed since, unchecked when nothing seen running shows one. Null for an open, superseded or
    process decision, and for a call on a finding; state null when nothing can be seen (`expect: []`).

    `followed.basis` says what it is judged by: `stated` (the expectations were given), `derived` (taken from the
    behaviours it is about), or null (nothing). Only the person's own behaviour decisions derive (a plan answer, one
    recorded or discussed), and never from a behaviour that states a fault: a choice Flow or a PR's author made is
    about the journey it shapes, so that journey's tests passing or failing says nothing about the choice. Such a
    choice with no expectation of its own is state null when it is about the code (`build`), else unchecked."""
    by_id = {e["id"]: e for e in evidence}
    rows = {b["id"]: b for b in behaviours}
    linked = {}
    for e in evidence:
        for r in e.get("decisions") or []:
            linked.setdefault(decision_ref(r, task), []).append(e)
    for d in decisions:
        given = d.pop("expect_given", None)
        if d.get("kind") == "process" or d.get("source") in REVIEW_CALLS or d.get("role") in ("finding", "note"):
            d["expect"], d["followed"] = [], None
            continue
        stated = given is not None
        if given is None:
            given = []
            if d.get("kind") == "behaviour" and d.get("source") in DERIVES:
                for a in d.get("about") or []:
                    b = rows.get(a)
                    if b and not b.get("context") and not b.get("fault") and b.get("status") != "dropped" \
                            and b.get("statement"):
                        given.append({"id": "E%d" % (len(given) + 1), "what": b["statement"],
                                      "via": "screen" if b.get("question") == "looks" else "test", "from": a})
        d["expect"] = given
        if d.get("status") != "current":
            d["followed"] = None
            continue
        basis = "stated" if stated else "derived" if given else None
        if not given:
            # Said to be unseeable (`expect: []`), or a choice about the code with nothing said: no state, not a
            # made-up one. Else nobody has said what to look for.
            unseeable = stated or (d.get("kind") == "build" and d.get("source") not in DERIVES)
            d["followed"] = {"state": None, "refs": [], "checked_at": None, "basis": basis,
                             "why": "Nothing you could see shows whether this is followed: it is about how the code "
                                    "is built."} if unseeable else {
                "state": "unchecked", "refs": [], "checked_at": None, "basis": basis,
                "why": "Nothing says yet what you would see if this is followed."}
            continue
        for x in given:
            pieces = linked.get((d["id"], x["id"]), []) + linked.get((d["id"], None), [])
            if x.get("from") in rows:
                pieces += [by_id[i] for i in rows[x["from"]].get("evidence") or [] if i in by_id]
            pieces = list({e["id"]: e for e in pieces}.values())
            x["state"], x["_why"], x["refs"], x["_at"] = seen_state(pieces)
        state = next(s for s in FOLLOW_ORDER if any(x["state"] == s for x in given))
        these = [x for x in given if x["state"] == state]
        if state == "followed" and len(given) > 1:
            # Every expectation was seen: say where, once.
            seen = [by_id[i] for i in dict.fromkeys(i for x in given for i in x["refs"]) if i in by_id]
            named = sorted(seen, key=lambda e: e.get("kind") != "test")
            why = "seen in %s%s" % (evidence_words(named[0]), " (and %d more)" % (len(named) - 1)
                                    if len(named) > 1 else "")
        else:
            many = len(given) > 1
            why = "; ".join(("%s: %s" % (clip(x["what"], 80).rstrip("."), x["_why"])) if many else x["_why"]
                            for x in these)
        f = {"state": state, "why": why[:1].upper() + why[1:] + ("" if why.endswith(".") else "."),
             "refs": list(dict.fromkeys(i for x in these for i in x["refs"])),
             "checked_at": max((x["_at"] for x in given if x["_at"]), default=None), "basis": basis}
        if state == "not_followed":
            f["instead"] = "; ".join(clip(" ".join(str(by_id[i].get("observed") or "").split()), 200)
                                     for i in f["refs"] if by_id.get(i, {}).get("observed")) or None
        d["followed"] = f
        for x in given:
            del x["_why"], x["_at"]


def followed_stop(record):
    """The needs-you stop for current decisions seen not followed on the current code, or None."""
    items = [{"key": d["id"], "label": "%s is not followed" % clip(d.get("chosen") or d.get("question"), 80),
              "instead": (d.get("followed") or {}).get("instead")}
             for d in record.get("decisions") or [] if (d.get("followed") or {}).get("state") == "not_followed"]
    if not items:
        return None
    return {"code": "decision_not_followed", "title": "A decision isn't followed in the running app"
            if len(items) == 1 else "%d decisions aren't followed in the running app" % len(items),
            "detail": "; ".join("%s%s" % (i["label"], ": %s" % i["instead"] if i["instead"] else "") for i in items),
            "action": "decisions", "items": items, "decisions": [i["key"] for i in items]}


# A point worth raising that opens with what is at stake (skills/walkthrough-doc): its title is what follows.
STAKES = ("Could take down the platform", "Reaches outside the feature", "Breaks existing clients",
          "Changes what people rely on")


def plain_md(text):
    """Markdown as plain text, as the app's plain() reads a title: no code marks, emphasis, links or tags."""
    # A link's words and address, and a tag, hold no opening mark of their own kind: text with many marks that never
    # close is then read once, not again from each mark to its end.
    s = re.sub(r"\[([^\[\]]*)\]\([^()]*\)", r"\1", str(text or ""))
    s = re.sub(r"<[^<>]+>", "", s)
    return " ".join(re.sub(r"[`*_]+", "", s).split())


def raise_claim(point):
    """A point worth raising's claim: its bold opening, else its first sentence (the app's parseRaise). A bold opening
    that is only what is at stake ("**Changes what people rely on:** both exports differ.") is said with the sentence
    after it, so the claim, and the title made from it, says what the point is about rather than its category."""
    body = re.sub(r"^\s*[-*]\s+", "", point)
    bold = re.match(r"^\s*\*\*([\s\S]+?)\*\*", body)
    if not bold:
        return re.split(r"(?<=\.)\s", plain_md(body))[0]
    claim = re.sub(r"[:.]$", "", plain_md(bold.group(1)))
    if claim.lower() not in [s.lower() for s in STAKES]:
        return claim
    rest = re.sub(r"`[^`\s]+:\d+(?:-\d+)?`\.?$", "", body[bold.end():].split("\n")[0].rstrip()).rstrip()
    rest = re.sub(r"(?:^|\s)\**Ask:[\s\S]*$", "", rest.lstrip(":.\u2014- \t"))
    lead = re.split(r"(?<=\.)\s", plain_md(rest))[0].rstrip(".").strip()
    return "%s: %s" % (claim, lead) if lead else claim


def raise_stake(point):
    """What a point worth raising says is at stake (one of STAKES, its opening words), or None."""
    claim = raise_claim(point)
    return next((s for s in STAKES if claim.lower().startswith(s.lower())), None)


def raise_title(point):
    """A point worth raising's title, as the app's changeChoices words it: its bold claim without the stake it opens
    with, else its first sentence."""
    claim = raise_claim(point)
    stake = raise_stake(point)
    rest = re.sub(r"^[:\s]+", "", claim[len(stake):]) if stake else ""
    title = plain_md(rest or claim)
    return title[:1].upper() + title[1:]


def walk_choices(walk):
    """The walkthrough's choices as the app's changeChoices makes them ({id, kind, title, key, since}): each risk to
    decide, by the key the listing gives it (lib/flowitems.py risk_items), each point worth raising. None when the
    risks are only a table with no block (a page from before keys): the app matches those itself."""
    import flowitems
    sections = {s.get("id"): s for s in walk.get("sections") or [] if isinstance(s, dict)}
    out = []
    risk = sections.get("risk")
    if risk:
        block = section_block(risk)
        if not isinstance(block.get("decide") if isinstance(block, dict) else None, list) \
                and flowitems.risk_table(risk.get("md") or ""):
            return None
        for r in flowitems.risk_items(walk):
            # A keyed risk in its block's words (the writer's, which a rewrite keeps the key of); one the block does
            # not name in its table row's. `stake`: it needs the person (the app's amber dot, behaviour.ts
            # changeChoices): a risk whose level asks for attention.
            row = r["row"] or r
            out.append({"id": r["key"], "kind": "risk", "title": plain_md(row.get("risk")),
                        "key": r["key"] if r["row"] else None,
                        "since": row.get("since") if isinstance(row.get("since"), str) else None,
                        "detail": plain_md(row.get("what")) or None,
                        "stake": bool(re.search(r"attention|high|medium", str(row.get("level") or ""), re.I))})
    if sections.get("raise"):
        # A point's key is the one its block gives it (raise:RP1, kept across versions), else its place (raise:2),
        # which is no key at all: it is then known by its words.
        for key, _, p, row in flowitems.raise_items(walk):
            refs = flowitems.refs_in(p)
            out.append({"id": key, "kind": "raise", "title": raise_title(p), "key": key if row else None,
                        "stake": raise_stake(p) is not None,
                        "since": row.get("since") if row and isinstance(row.get("since"), str) else None,
                        "detail": plain_md(re.sub(r"^\s*[-*]\s+(\*\*[\s\S]+?\*\*)?", "", p)) or None,
                        "ref": "%s%s:%d" % (refs[0][0] + ":" if refs[0][0] else "", refs[0][1], refs[0][2])
                        if refs else None})
    return out


def choice_standing(walk, decisions, meaning=None):
    """Each of the walkthrough's choices against the answers the record holds (lib/flowcarry.py choice_standing,
    design.md "Answered once"), with the meaning check's verdicts kept on the card (`meaning`, lib/flowmeaning.py
    cache), or None when the engine cannot list the page's choices."""
    cards = walk_choices(walk) if walk else None
    return carry().choice_standing(cards, decisions, meaning) if cards is not None else None


def build(task_dir, status, diff_hash=None, head=None, rests=None, asks=None):
    """The card's record:{behaviours, decisions, evidence, summary: {decisions, open, behaviours, proven, stale,
    threatened, conflicts}, page}. `status` is what `flow status --json` computes for the task; `diff_hash` and `head`
    are the code's fingerprint and HEAD commit now, for freshness; `rests` what lib/flowcarry.py `holds` reads to say
    whether what a piece of evidence rests on changed (bin/flow rests_ctx), for a person's own observation. `page` is
    the evidence page (lib/flowpage.py); `asks`, when a dict, gathers the words it still lacks for the caption pass."""
    task_dir = Path(task_dir)
    status = status or {}
    walk = walkthrough_data(task_dir)
    behaviours = build_behaviours(task_dir, status, walk)
    evidence = build_evidence(task_dir, status, walk, behaviours, diff_hash, head, rests)
    decisions = [plain_decision(d) for d in build_decisions(task_dir, status, walk, behaviours, asks)]
    # What a later plan changed (flow plan --reopen, then approve) is kept, marked out of date (lib/flowreplan.py).
    import flowreplan
    flowreplan.mark_outdated(task_dir, behaviours, decisions, evidence)
    evidence = stale_times(task_dir, evidence)
    built = stage_status(status, "implement") in ("done", "stale") or bool(walk)
    delivered = {c for b in behaviours if b["origin"] == "built" for c in b.get("criteria") or []}
    proves = {}
    for e in evidence:
        for p in e.get("proves") or []:
            proves.setdefault(p, []).append(e)
    shaped = {}
    for d in decisions:
        for a in d.get("about") or []:
            shaped.setdefault(a, []).append(d["id"])
    dropped = {a for d in decisions if d.get("status") == "current" and d.get("chosen") in ("drop", "dropped")
               for a in d.get("about") or []}
    out = []
    for b in behaviours:
        every = list({e["id"]: e for f in [b["id"]] + (b.get("facets") or []) for e in proves.get(f, [])}.values())
        # A test the change no longer does proves nothing of it now (lib/flowproof.py gone): its evidence stays in
        # the record and counts for no behaviour.
        ev = [e for e in every if not e.get("gone")]
        item = {k: v for k, v in b.items() if not k.startswith("_")}
        item.update({"status": behaviour_status(b, ev, dropped, built or b["id"] in delivered or bool(b.get("facets"))),
                     "_state": evidence_state(ev),
                     "decisions": shaped.get(b["id"], []), "evidence": [e["id"] for e in ev],
                     "criteria": b.get("criteria") or []})
        item["why_not"], item["why_not_refs"] = why_not(b, item["status"], ev)
        # Something the change did that only such tests showed has left the change with them (the plan's own
        # criteria never do: one not delivered is a gap). Gone is off the story and out of every count, never erased.
        if b["origin"] == "built" and len(every) > len(ev) and not any(seen_running(e) for e in ev):
            item["gone"] = next(e["gone"].get("why") for e in every if e.get("gone"))
        if b["origin"] == "intended" and b.get("kind") == "criterion":
            item["delivered_by"] = [x["id"] for x in behaviours if b["id"] in (x.get("criteria") or [])
                                    and x["origin"] == "built"]
        out.append(item)
    task = Path(task_dir).name
    follow_decisions(decisions, out, evidence, task)
    for e in out + decisions + evidence:
        e["uid"] = "%s/%s" % (task, e["id"])
    # Each conflict counted once, however many decisions name it (conflict_groups).
    conflicts = conflict_groups(decisions)
    standalone = [b for b in out if not b.get("shows") and not b.get("context")]
    counted = [b for b in standalone if b["origin"] != "threatened" and b["status"] != "dropped" and not b.get("gone")]
    summary = {"decisions": sum(1 for d in decisions if d["status"] == "current"),
               "open": sum(1 for d in decisions if d["status"] == "open"),
               "behaviours": len(counted), "proven": sum(1 for b in counted if b["status"] == "proven"),
               "stale": sum(1 for b in counted if b["_state"] == "stale"),
               "threatened": sum(1 for b in standalone if b["status"] == "threatened"),
               "conflicts": len(conflicts),
               "decisions_followed": {s: sum(1 for d in decisions if (d.get("followed") or {}).get("state") == s)
                                      for s in FOLLOW_ORDER}}
    for b in out:
        del b["_state"]
    record = {"behaviours": out, "decisions": decisions, "evidence": evidence, "summary": summary}
    # Each walkthrough choice's standing against the earlier answers: the app renders it (shared/behaviour.ts
    # matchChoices reads it, and matches itself only for an engine that does not send it).
    import flowmeaning
    choices = choice_standing(walk, decisions, flowmeaning.cache(task_dir / "marks"))
    if choices is not None:
        record["choices"] = choices
    # The evidence page, from what was seen running (app/docs/shapes-page.md). A page that cannot be built leaves the
    # rest of the record standing: the app shows the old view without it.
    import flowpage
    try:
        record["page"] = flowpage.build(task_dir, status, walk, behaviours, evidence, decisions, asks)
    except Exception as e:  # noqa: BLE001 - the page is a view over the record, never a reason to lose it
        import sys
        print("note: the evidence page was not built: %r" % e, file=sys.stderr)
        record["page"] = None
    # Every decision in one place, by what needs the person (app/docs/shapes-decisions.md). Without it the app places
    # them from the same fields.
    fa = attention()
    try:
        record["attention"] = fa.build(task_dir, record, status, walk, behaviours, asks)
    except Exception as e:  # noqa: BLE001 - a view over the record, never a reason to lose it
        import sys
        print("note: the decisions were not placed: %r" % e, file=sys.stderr)
        record["attention"] = None
    fa.strip(decisions)
    return record


def conflict_stop(record):
    """The needs-you stop for decisions that conflict with another, or None. One item per conflict: the same pair named
    from both sides, or the same contradiction reported against several decisions, is one (conflict_groups); its item
    lists the other decisions it folds (`also`)."""
    decisions = {d["id"]: d for d in record.get("decisions") or []}
    standing = live_conflicts(list(decisions.values()))
    if not standing:
        return None
    items = []
    for group in conflict_groups(list(decisions.values())):
        lead = group[0]
        did, cid = lead["decision"], lead["with"]
        d = decisions[did]
        details = {c.get("id"): c for c in d.get("conflict_details") or [] if isinstance(c, dict)}
        also = [x for x in dict.fromkeys(i for g in group[1:] for i in (g["decision"], g["with"]))
                if x not in (did, cid)]
        for cid in [cid]:
            c = details.get(cid) or {}
            other = decisions.get(cid) or {}
            # A deviation's answer is only "deviated": it is named by what it did.
            what = other.get("question") if other.get("source") == "deviation" else \
                c.get("chosen") or other.get("chosen") or cid
            when = (c.get("at") or other.get("at") or "")[:10]
            card = c.get("card_title") or c.get("card")
            label = "%s conflicts with '%s'%s" % (
                clip(d.get("chosen"), 80), clip(what, 80),
                " (%s)" % ", ".join(x for x in ("decided %s" % when if when else "", "card '%s'" % card if card
                                                else "") if x) if when or card else "")
            items.append(dict({"key": did, "label": label, "with": cid, "why": c.get("why")},
                              **({"also": also} if also else {})))
    return {"code": "decision_conflict", "title": "A decision conflicts with another",
            "detail": "; ".join(i["label"] for i in items), "action": "decisions", "items": items,
            "decisions": sorted(standing)}


# ---------------------------------------------------------------------------------------------- conflict check

def check_input(record, decision, plan_file=None, repo_cards=(), card=None):
    """What the conflict check reads: the new decision, the card's other current decisions, the plan's intended
    behaviour, the current decisions other cards made about the same behaviours' lineage (`lineage_decisions`), and
    the current decisions of the repository's other cards (newest first). Notes and faults are never in it: a remark
    about the work or a fault phrased as a choice is nothing to contradict (lib/flowattention.py weightless)."""
    light = attention().weightless
    mine = [{k: d.get(k) for k in ("id", "question", "chosen", "why", "about", "at", "source")}
            for d in record.get("decisions") or [] if d.get("status") == "current" and d.get("id") != decision["id"]
            and not light(d)]
    behaviours = [{k: b.get(k) for k in ("id", "question", "statement", "before", "after", "status")}
                  for b in record.get("behaviours") or [] if b.get("origin") != "threatened"]
    others = []
    for c in repo_cards:
        if c.get("card") == card:
            continue
        for d in (c.get("record") or {}).get("decisions") or []:
            if d.get("status") == "current" and d.get("chosen") and not light(d):
                others.append({"id": "%s/%s" % (c.get("card"), d.get("id")), "card": c.get("card"),
                               "card_title": c.get("title"), "question": d.get("question"), "chosen": d.get("chosen"),
                               "why": d.get("why"), "at": d.get("at")})
    others.sort(key=lambda d: d.get("at") or "", reverse=True)
    lineage = lineage_decisions(record, decision, repo_cards, card)
    on_lineage = {d["id"] for d in lineage}
    # The card's conflicts still standing, so the check can say the new decision answers one (`replaces`).
    all_decisions = {d.get("id"): d for d in record.get("decisions") or []}
    standing = []
    for did, against in live_conflicts(list(all_decisions.values())).items():
        why = {c.get("id"): c.get("why") for c in all_decisions[did].get("conflict_details") or [] if isinstance(c, dict)}
        standing += [{"decision": did, "with": other, "why": why.get(other)} for other in against
                     if decision["id"] not in (did, other)]
    # The plan's questions still open, so the check can say the new decision closes one (`closes`): a question the
    # choice answers or makes moot is closed by it, saying so (check_decision records its answer, `settled_by`).
    asked = [{"id": d.get("id"), "question": d.get("question"), "options": d.get("options") or []}
             for d in record.get("decisions") or [] if d.get("status") == "open" and d.get("source") == "plan"
             and d.get("id") not in (decision["id"], decision.get("subject"))]
    return {"decision": {k: decision.get(k) for k in ("id", "question", "options", "chosen", "why", "about", "from",
                                                      "supersedes", "after_build")},
            "card_decisions": mine, "card_conflicts": standing, "card_questions": asked, "behaviours": behaviours,
            "plan": str(plan_file) if plan_file else None,
            "lineage_decisions": lineage, "repo_decisions": [d for d in others if d["id"] not in on_lineage][:300]}


def parse_verdict(data, given):
    """The conflicts a verdict names that are in what the check was given: ([ids], [details])."""
    known = {d["id"]: d for d in given.get("card_decisions") or []}
    known.update({d["id"]: d for d in given.get("repo_decisions") or []})
    known.update({d["id"]: d for d in given.get("lineage_decisions") or []})
    if not isinstance(data, dict):
        raise RecordError("the conflict check gave no verdict")
    found, details = [], []
    for c in data.get("conflicts") or []:
        if not isinstance(c, dict) or c.get("id") not in known or c["id"] in found:
            continue
        d = known[c["id"]]
        found.append(c["id"])
        details.append({"id": c["id"], "card": d.get("card"), "card_title": d.get("card_title"),
                        "question": d.get("question"), "chosen": d.get("chosen"), "at": d.get("at"),
                        "why": clip(c.get("why") or "", 400)})
    return found, details


def parse_replaces(data, given):
    """The card's own decisions a verdict says the new one answers again (`replaces`), as ids it was given: only this
    card's, since another card's decision is replaced on purpose (`supersedes`), never by a guess. [] when none."""
    known = {d["id"] for d in given.get("card_decisions") or []}
    items = data.get("replaces") if isinstance(data, dict) else None
    out = []
    for r in items if isinstance(items, list) else []:
        rid = r.get("id") if isinstance(r, dict) else r
        if isinstance(rid, str) and rid in known and rid not in out:
            out.append(rid)
    return out


def parse_closes(data, given):
    """The plan's open questions a verdict says the new decision closes (`closes`: it answers them, or makes them
    moot), as ids it was given, each with the answer the choice gives it: [{id, answer}]. [] when none."""
    known = {d["id"] for d in given.get("card_questions") or []}
    items = data.get("closes") if isinstance(data, dict) else None
    out = []
    for r in items if isinstance(items, list) else []:
        if not isinstance(r, dict) or r.get("id") not in known or any(x["id"] == r["id"] for x in out):
            continue
        said = re.sub(r"\s+", " ", str(r.get("answer") or "")).strip()[:300]
        if said:
            out.append({"id": r["id"], "answer": said})
    return out


# ---------------------------------------------------------------------------------------------- lineage

# How a behaviour relates to an earlier card's behaviour (skills/link-behaviours): it still holds and this card builds
# on it, it holds differently now, or this one takes its place.
RELATIONS = ("continues", "changes", "replaces")
CANDIDATES_MAX = 5
INDEX = "index.json"


def words(b):
    text = " ".join(x for x in (b.get("where"), b.get("statement"), b.get("before"), b.get("after")) if isinstance(x, str))
    return {stem(w) for w in terms(text)}


def linkable(record):
    """The card's behaviours to link: its standalone facts (criteria and what shows none), never a facet, a finding's
    threat or a dropped behaviour. A record from before facets: what it built, else its intended ones."""
    alive = [b for b in record.get("behaviours") or [] if isinstance(b, dict) and b.get("id")
             and b.get("origin") != "threatened" and b.get("status") != "dropped"]
    if any("shows" in b for b in alive):
        return [b for b in alive if not b.get("shows") and not b.get("context")]
    built = [b for b in alive if b.get("origin") == "built"]
    return built or alive


def closeness(b, c):
    """How likely `c` is an earlier version of `b`, cheaply, or None when it is not a candidate: the same contract
    path or screen, or most of the smaller one's words with the same question or kind."""
    anchor = bool(b.get("anchor") and c.get("anchor") and b["anchor"].strip().lower() == c["anchor"].strip().lower())
    mine, theirs = words(b), words(c)
    shared = len(mine & theirs)
    overlap = shared / float(min(len(mine), len(theirs)) or 1)
    same_question, same_kind = b.get("question") == c.get("question"), b.get("kind") == c.get("kind")
    if not anchor and not (shared >= 2 and overlap >= 0.5 and (same_question or same_kind)):
        return None
    return (anchor, round(overlap, 2), same_question, same_kind)


def brief_behaviour(card, b):
    return {"uid": "%s/%s" % (card.get("card"), b.get("id")), "card": card.get("card"),
            "card_title": card.get("title"), "at": card.get("first_saved") or card.get("saved"),
            **{k: b.get(k) for k in ("question", "kind", "statement", "before", "after", "anchor", "status")},
            **({"where": b["where"]} if b.get("where") else {})}


def lineage_todo(cards, card, previous=None):
    """What linking `card` ({card, title, record}) to the repository's earlier cards needs: (given, kept, keys).

    Each behaviour's candidates are the earlier cards' behaviours closest to it (closeness()). `keys` fingerprints each
    behaviour with its candidates; one whose fingerprint `previous` (the card as stored) already has keeps its links in
    `kept`, so an unchanged card costs no pass. `given` is the link pass's input for the rest, or None."""
    previous = previous or {}
    before = previous.get("first_saved")
    earlier = [c for c in cards if c.get("card") != card.get("card")
               and (not before or (c.get("first_saved") or c.get("saved") or "") < before)]
    pool = [(c, b) for c in earlier for b in linkable(c.get("record") or {})]
    old_links, old_keys = previous.get("lineage") or {}, previous.get("linked") or {}
    todo, kept, keys = [], {}, {}
    for b in linkable(card.get("record") or {}):
        scored = sorted(((closeness(b, cb), c, cb) for c, cb in pool), key=lambda x: (x[0] or ()), reverse=True)
        found = [brief_behaviour(c, cb) for score, c, cb in scored if score][:CANDIDATES_MAX]
        if not found:
            kept[b["id"]] = []
            continue
        # Its label only where it has one, so the key of a row without one stays as it was.
        mine = dict({k: b.get(k) for k in ("id", "question", "kind", "statement", "before", "after", "anchor")},
                    **({"where": b["where"]} if b.get("where") else {}))
        key = hashlib.sha1(json.dumps([mine, [(x["uid"], x["statement"], x["before"], x["after"]) for x in found]],
                                      sort_keys=True, default=str).encode()).hexdigest()[:16]
        keys[b["id"]] = key
        if old_keys.get(b["id"]) == key and isinstance(old_links.get(b["id"]), list):
            kept[b["id"]] = old_links[b["id"]]
        else:
            todo.append(dict(mine, candidates=found))
    given = {"card": card.get("card"), "card_title": card.get("title"), "behaviours": todo} if todo else None
    return given, kept, keys


def parse_links(data, given):
    """The link pass's verdict, {links: [{behaviour, earlier, relation, why}]}, as {behaviour id: [{uid, relation,
    why, at}]} for every behaviour it was given; pairs it was not given and `unrelated` are left out."""
    if not isinstance(data, dict) or not isinstance(data.get("links"), list):
        raise RecordError("the link pass gave no links")
    allowed = {(b["id"], c["uid"]) for b in given["behaviours"] for c in b["candidates"]}
    out = {b["id"]: [] for b in given["behaviours"]}
    for link in data["links"]:
        if not isinstance(link, dict) or link.get("relation") not in RELATIONS:
            continue
        pair = (link.get("behaviour"), link.get("earlier"))
        if pair in allowed and pair[1] not in [x["uid"] for x in out[pair[0]]]:
            out[pair[0]].append({"uid": pair[1], "relation": link["relation"], "why": clip(link.get("why") or "", 300),
                                 "at": now()})
    return out


def apply_lineage(record, lineage):
    """Puts each behaviour's `lineage` ([{uid, relation, why, at}]) on the record's behaviours."""
    for b in record.get("behaviours") or []:
        if isinstance(b, dict):
            b["lineage"] = list((lineage or {}).get(b.get("id")) or [])
    return record


def stored_card(store, name):
    data = read_json(Path(store) / CARDS / ("%s.json" % name)) if re.fullmatch(r"[A-Za-z0-9._@-]+", name or "") \
        else None
    return data if isinstance(data, dict) else None


def index_cards(cards):
    """The repository's behaviours by uid, each with its card, what it says, its lineage, and the decisions and
    evidence about it, so a behaviour's history reads without loading every card."""
    entries = {}
    for c in cards:
        rec = c.get("record") or {}
        decisions = {d.get("id"): d for d in rec.get("decisions") or [] if isinstance(d, dict)}
        evidence = {e.get("id"): e for e in rec.get("evidence") or [] if isinstance(e, dict)}
        for b in rec.get("behaviours") or []:
            if not isinstance(b, dict) or not b.get("id"):
                continue
            entry = brief_behaviour(c, b)
            entry.update({"id": b["id"], "origin": b.get("origin"), "pr": c.get("pr"),
                          "merge_commit": c.get("merge_commit"), "live": bool(c.get("live")),
                          "lineage": [x for x in b.get("lineage") or [] if isinstance(x, dict) and x.get("uid")],
                          "decisions": [{k: decisions[i].get(k) for k in (
                              "id", "uid", "question", "chosen", "why", "why_by", "who", "at", "status", "supersedes",
                              "conflicts", "role", "kind")} for i in b.get("decisions") or [] if i in decisions],
                          "evidence": [{k: evidence[i].get(k) for k in (
                              "id", "uid", "kind", "name", "result", "fresh", "at", "observed", "media")}
                              for i in b.get("evidence") or [] if i in evidence]})
            entries[entry["uid"]] = entry
    return entries


def write_index(store):
    """Rebuilds the store's index.json from its cards."""
    write_json(Path(store) / INDEX, {"updated": now(), "behaviours": index_cards(load_cards([store]))})


def read_index(store):
    """The store's index, rebuilt when a card is newer than it."""
    path = Path(store) / INDEX
    folder = Path(store) / CARDS
    newest = max([p.stat().st_mtime for p in folder.glob("*.json")] or [0]) if folder.is_dir() else 0
    data = read_json(path) if path.is_file() and path.stat().st_mtime >= newest else None
    if not isinstance(data, dict) or not isinstance(data.get("behaviours"), dict):
        write_index(store)
        data = read_json(path) or {}
    return data.get("behaviours") or {}


def load_index(stores, live=()):
    """The behaviours of the given stores, with the cards in progress (`live`, as live_card() gives them) in place of
    their stored copies."""
    entries = {}
    for store in stores:
        entries.update(read_index(store))
    names = {c.get("card") for c in live}
    entries = {u: e for u, e in entries.items() if e.get("card") not in names}
    entries.update(index_cards(live))
    return entries


def successors(entries):
    """{uid: [{uid, relation, why, at}]}: the later behaviours whose lineage names each one."""
    later = {}
    for e in entries.values():
        for link in e.get("lineage") or []:
            later.setdefault(link["uid"], []).append({"uid": e["uid"], "relation": link.get("relation"),
                                                      "why": link.get("why"), "at": link.get("at")})
    return later


def related(entries, uid, later=None):
    """The behaviours on `uid`'s lineage: every earlier one it descends from and every later one descending from it."""
    later = successors(entries) if later is None else later
    seen = [uid]
    for step in (lambda u: [x["uid"] for x in (entries.get(u) or {}).get("lineage") or []],
                 lambda u: [x["uid"] for x in later.get(u) or []]):
        todo = [uid]
        while todo:
            for nxt in step(todo.pop()):
                if nxt in entries and nxt not in seen:
                    seen.append(nxt)
                    todo.append(nxt)
    return seen


def behaviour_history(entries, uid):
    """GET /api/record/behaviour: {behaviour, timeline} for a behaviour uid, or None. `behaviour` is its index entry
    with `later`; the timeline is its lineage, oldest first: [{uid, card, card_title, pr, merge_commit, at, live,
    statement, before, after, status, relation, why, earlier, decisions, evidence}], where `relation` and `why` say how
    the entry relates to `earlier`, the entry before it on the line (None for the first). A decision that a later
    card's decision supersedes says so in `superseded_by`."""
    if uid not in entries:
        return None
    later = successors(entries)
    line = related(entries, uid, later)
    superseded = {}
    for u in line:
        for d in entries[u]["decisions"]:
            if d.get("supersedes") and "/" in d["supersedes"]:
                superseded[d["supersedes"]] = d.get("uid")
    timeline = []
    for u in sorted(line, key=lambda x: (entries[x].get("at") or "~", x)):
        e = entries[u]
        link = next((x for x in e["lineage"] if x["uid"] in line), None)
        decisions = [dict(d, superseded_by=superseded.get(d.get("uid")) or d.get("superseded_by"),
                          status="superseded" if d.get("uid") in superseded else d.get("status"))
                     for d in e["decisions"]]
        timeline.append(dict({k: e.get(k) for k in ("uid", "card", "card_title", "pr", "merge_commit", "at", "live",
                                                     "question", "statement", "before", "after", "status")},
                             relation=link and link.get("relation"), why=link and link.get("why"),
                             earlier=link and link["uid"], decisions=decisions, evidence=e["evidence"]))
    return {"behaviour": dict(entries[uid], later=later.get(uid, [])), "timeline": timeline}


def lineage_decisions(record, decision, repo_cards, card):
    """The current decisions other cards made about behaviours on the lineage of the ones `decision` is about,
    for the conflict check: [{id: <card>/<id>, card, card_title, behaviour, behaviour_statement, relation, question,
    chosen, why, at}]."""
    about = set(decision.get("about") or [])
    if not about or not card:
        return []
    others = [c for c in repo_cards if c.get("card") != card]
    entries = index_cards(others + [{"card": card, "record": record}])
    later = successors(entries)
    out, seen = [], set()
    for b in sorted(about):
        mine = "%s/%s" % (card, b)
        if mine not in entries:
            continue
        for u in related(entries, mine, later)[1:]:
            e = entries[u]
            relation = next((x.get("relation") for x in e["lineage"] + entries[mine]["lineage"]
                             if x["uid"] in (mine, u)), None)
            for d in e["decisions"]:
                key = "%s/%s" % (e["card"], d.get("id"))
                if d.get("status") != "current" or not d.get("chosen") or key in seen or e["card"] == card \
                        or attention().weightless(d):
                    continue
                seen.add(key)
                out.append({"id": key, "card": e["card"], "card_title": e.get("card_title"), "behaviour": u,
                            "behaviour_statement": e.get("statement"), "relation": relation,
                            "question": d.get("question"), "chosen": d.get("chosen"), "why": d.get("why"),
                            "at": d.get("at")})
    return out


# ---------------------------------------------------------------------------------------------- the repository's store

def store_dir(repo_dir):
    return Path(repo_dir) / STORE


def card_media(task_dir, record):
    """Every media file the record references, relative to the task folder, with each video's poster (`<ID>.jpg`
    beside it, bin/flow video_poster) where flow wrote one."""
    found = []
    for e in record.get("evidence") or []:
        media = e.get("media") or {}
        video = media.get("video") if isinstance(media.get("video"), str) else None
        poster = [str(Path(video).with_suffix(".jpg"))] if video else []
        for p in (media.get("screenshots") or []) + ([video] if video else []) + poster:
            if isinstance(p, str) and p not in found and (Path(task_dir) / p).is_file():
                found.append(p)
    # The evidence page's pictures and recordings, so a finished card's page keeps them.
    page = record.get("page") if isinstance(record.get("page"), dict) else {}
    for o in (page.get("observations") or {}).values():
        video = o.get("video") if isinstance(o.get("video"), str) else None
        # A recording's base-branch twin plays beside it (a frame of kind `cast`).
        frames = o.get("frames") or []
        for p in [f.get("src") for f in frames] + [(f.get("base") or {}).get("src") for f in frames
                                                    if isinstance(f.get("base"), dict)] + (
                [video, str(Path(video).with_suffix(".jpg"))] if video else []):
            if isinstance(p, str) and p not in found and not Path(p).is_absolute() and ".." not in Path(p).parts \
                    and (Path(task_dir) / p).is_file():
                found.append(p)
    return found


def thumbnail(src, dst):
    """A small copy of a screenshot: sips scales it down on a Mac; elsewhere, or when that fails, a plain copy."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if shutil.which("sips"):
        r = subprocess.run(["sips", "-Z", str(THUMB_SIZE), str(src), "--out", str(dst)], capture_output=True)
        if r.returncode == 0 and dst.is_file():
            return
    shutil.copyfile(str(src), str(dst))


IMAGES = (".png", ".jpg", ".jpeg", ".gif", ".webp")
VIDEOS = (".mp4", ".webm")
VIDEO_MAX = 50 * 1024 * 1024
# Terminal recordings (lib/flowcast.py): small text files, kept as they are.
CASTS = (flowcast.SUFFIX,)


def save_card(store, task_dir, card):
    """Writes a card's record to the repository's store: card is {card, kind, repo, title, ticket, branch, pr,
    merge_commit, record}. Its media are kept under media/<card>/, screenshots and video posters as thumbnails and
    videos (up to VIDEO_MAX) as they are, so the record still shows them once the task folder is gone; `thumbnails` maps each
    task-folder path to its copy. Returns the stored card."""
    store = Path(store)
    name = card["card"]
    if not re.fullmatch(r"[A-Za-z0-9._@-]+", name or ""):
        raise RecordError("a card's name is letters, digits and ._@-")
    previous = read_json(store / CARDS / ("%s.json" % name)) or {}
    media = {rel: kept for rel, kept in (previous.get("thumbnails") or {}).items() if (store / kept).is_file()}
    for rel in card_media(task_dir, card.get("record") or {}):
        src = Path(task_dir) / rel
        suffix = src.suffix.lower()
        dst = store / MEDIA / name / rel.replace("/", "_")
        try:
            if suffix not in IMAGES + CASTS and (suffix not in VIDEOS or src.stat().st_size > VIDEO_MAX):
                continue
            if not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
                if suffix in IMAGES:
                    thumbnail(src, dst)
                else:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(str(src), str(dst))
            media[rel] = str(dst.relative_to(store))
        except OSError:
            pass
    out = dict(card, saved=now(), first_saved=previous.get("first_saved") or card.get("first_saved") or now(), task_dir=str(task_dir),
               thumbnails=media, merge_commit=card.get("merge_commit") or previous.get("merge_commit"))
    # Linking is its own pass (lineage_todo); a save without it keeps the links the card had.
    for key in ("lineage", "linked"):
        if not isinstance(out.get(key), dict):
            out[key] = previous.get(key) if isinstance(previous.get(key), dict) else {}
    apply_lineage(out.get("record") or {}, out["lineage"])
    write_json(store / CARDS / ("%s.json" % name), out)
    write_index(store)
    return out


def forget_card(store, name):
    """Takes a deleted card out of the repository's store (`flow delete`): its record and its media, then the index.
    True when the store had it."""
    store = Path(store)
    path = store / CARDS / ("%s.json" % name)
    if not re.fullmatch(r"[A-Za-z0-9._@-]+", name or "") or not path.is_file():
        return False
    path.unlink()
    shutil.rmtree(str(store / MEDIA / name), ignore_errors=True)
    write_index(store)
    return True


def media_file(stores, card, path):
    """The store's copy of a card's media file (a task-folder path, as the record's evidence names it), for
    GET /api/record/media; None for anything the store does not keep."""
    if not isinstance(card, str) or not re.fullmatch(r"[A-Za-z0-9._@-]+", card) or not isinstance(path, str):
        return None
    for store in stores:
        kept = ((read_json(Path(store) / CARDS / ("%s.json" % card)) or {}).get("thumbnails") or {}).get(path)
        if not isinstance(kept, str):
            continue
        root = (Path(store) / MEDIA / card).resolve()
        target = (Path(store) / kept).resolve()
        if root in target.parents and target.suffix.lower() in IMAGES + VIDEOS and target.is_file():
            return target
    return None


def load_cards(stores):
    """Every card in the given stores, newest first."""
    out = []
    for store in stores:
        folder = Path(store) / CARDS
        for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
            data = read_json(path)
            if isinstance(data, dict) and isinstance(data.get("record"), dict):
                data["store"] = str(store)
                # A card kept before decisions were worded without review comment ids reads the same as a new one.
                for d in data["record"].get("decisions") or []:
                    if isinstance(d, dict):
                        plain_decision(d)
                out.append(data)
    return sorted(out, key=lambda c: c.get("saved") or "", reverse=True)


def terms(query):
    words = re.findall(r"[a-z0-9][a-z0-9_-]*", (query or "").lower())
    return [w for w in words if w not in STOPWORDS] or words


def term_in(term, text):
    if term in text:
        return True
    stem = re.sub(r"(ies|es|s|ed|ing)$", "", term)
    return len(stem) >= 3 and stem in text


def entity_text(kind, e):
    if kind == "behaviour":
        parts = [e.get("where"), e.get("statement"), e.get("before"), e.get("after"), e.get("title")]
    elif kind == "decision":
        parts = [e.get("question"), e.get("chosen"), e.get("why"), " ".join(e.get("options") or []),
                 (e.get("from") or {}).get("quote")]
    else:
        parts = [e.get("name"), e.get("observed"), e.get("expected")]
    return " ".join(str(p) for p in parts if p).lower()


def search(cards, query, limit=200, need=None):
    """Plain text matching across statements, whys and quotes. Each hit: {kind: behaviour|decision|evidence, id, card,
    title, repo, pr, merge_commit, score, entity}; most of the query's words first, then newest. A hit has at least
    `need` of the query's words (by default three in five)."""
    want = terms(query)
    if need is None:
        need = max(1, int(math.ceil(len(want) * 0.6))) if want else 0
    later = successors(index_cards(cards))
    hits = []
    for c in cards:
        rec = c.get("record") or {}
        for kind, key in (("decision", "decisions"), ("behaviour", "behaviours"), ("evidence", "evidence")):
            for e in rec.get(key) or []:
                if not isinstance(e, dict):
                    continue
                text = entity_text(kind, e)
                score = sum(1 for w in want if term_in(w, text))
                if want and score < need:
                    continue
                hit = {"kind": kind, "id": e.get("id"), "card": c.get("card"), "title": c.get("title"),
                       "repo": c.get("repo"), "pr": c.get("pr"), "merge_commit": c.get("merge_commit"),
                       "score": score, "at": e.get("at") or c.get("saved"), "entity": e}
                if kind == "behaviour":
                    hit.update(lineage=e.get("lineage") or [],
                               later=later.get("%s/%s" % (c.get("card"), e.get("id")), []))
                hits.append(hit)
    hits.sort(key=lambda h: h["at"] or "", reverse=True)
    hits.sort(key=lambda h: (-h["score"], {"decision": 0, "behaviour": 1, "evidence": 2}[h["kind"]]))
    return hits[:limit]


# ------------------------------------------------------------------------------------------ decided before, for a plan

DECIDED_BEFORE_MAX = 5
# The app's contentWords (app/src/shared/record.ts): words that say what a title is about.
CONTENT_STOP = set("why do does did the a an is are what how when who after we it of to in on for".split())
GENERIC = set("add make show fix new use let allow support handle update change with from into that this and not its "
              "their should can be as by at or only any all one so than then there them they our you your has have "
              "get gets more less each every when".split())


def content_words(text):
    """The words of a text that say what it is about, stemmed, once each (as the app's contentWords)."""
    out = []
    for w in re.split(r"[\s/]+", (text or "").lower()):
        w = re.sub(r"[^\w-]", "", w).strip("-")
        if len(w) <= 2 or w in CONTENT_STOP or w in GENERIC:
            continue
        w = re.sub(r"(ies|es|s|ed|ing)$", "", w) if len(w) > 4 else w
        if w not in out:
            out.append(w)
    return out


def related_card(about, title):
    """Whether a card titled `title` is about what `about` is: they share two content words, or all of a shorter
    one's (as the app's decidedBefore asks)."""
    aw, cw = content_words(about), content_words(title)
    return bool(aw) and len([w for w in cw if w in aw]) >= max(1, min(2, len(aw), len(cw)))


def decided_before(cards, about, card, limit=DECIDED_BEFORE_MAX):
    """What related cards decided and built before on what `about` says (the card's title and its ticket's), for the
    plan: other cards' standing decisions and behaviours whose text shares at least two of its words (and two in
    five), from cards whose titles share two content words with it; best first, at most `limit`. Each: {uid, kind,
    card, at, line}, the line "Decided on <card> (<date>): <question> → <chosen> because <why> [uid]" or "Built on
    <card> (<date>): <statement> [uid]"."""
    words = list(dict.fromkeys(terms(about)))
    if len(words) < 2:
        return []
    need = max(2, int(math.ceil(len(words) * 0.4)))
    replaced = {d.get("supersedes") for c in cards for d in (c.get("record") or {}).get("decisions") or []
                if isinstance(d, dict) and d.get("status") == "current" and "/" in (d.get("supersedes") or "")}
    others = [c for c in cards if c.get("card") != card and related_card(about, c.get("title"))]
    out, seen = [], set()
    for h in search(others, " ".join(words), need=need):
        e, uid = h["entity"], "%s/%s" % (h["card"], h["id"])
        when = (h.get("at") or "")[:10] or "undated"
        if h["kind"] == "decision":
            if e.get("status") != "current" or not e.get("chosen") or uid in replaced or attention().weightless(e):
                continue
            why = (" (Flow's reason, the person gave none: %s)" if e.get("why_by") == "flow" else " because %s") % e["why"] \
                if e.get("why") else ""
            text = "Decided on %s (%s): %s → %s%s" % (h["card"], when, e.get("question"), e.get("chosen"), why)
        elif h["kind"] == "behaviour":
            if e.get("status") == "dropped" or e.get("shows") or e.get("context"):
                continue
            text = "Built on %s (%s): %s" % (h["card"], when, e.get("statement"))
        else:
            continue
        if uid in seen:
            continue
        seen.add(uid)
        out.append({"uid": uid, "kind": h["kind"], "card": h["card"], "at": h.get("at"),
                    "line": "%s [%s]" % (" ".join(text.split()), uid)})
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------------------------------------- what changed lately

RECENT_LIMIT = 100
RECENT_MAX = 500


def stale_times(task_dir, evidence):
    """Gives each piece of evidence `stale_at`: when flow first saw it out of date (the code moved past the scenario
    diff it ran on, or past the PR head CI ran on), or None while it is fresh. The time is kept in record.json's
    `stale` with what the evidence ran on, so it stays put until the evidence is taken again."""
    task_dir = Path(task_dir)
    known = own(task_dir)["stale"] if task_dir.is_dir() else {}
    new = {}
    for e in evidence:
        if e.get("fresh") is not False:
            e["stale_at"] = None
            continue
        basis = json.dumps([e.get("at"), e.get("result"), e.get("url")])
        k = known.get(e["id"])
        if isinstance(k, dict) and k.get("basis") == basis:
            e["stale_at"] = k.get("at")
        else:
            e["stale_at"] = new.setdefault(e["id"], {"basis": basis, "at": now()})["at"]
    if new and task_dir.is_dir():
        try:
            _with_lock(task_dir, lambda data: data["stale"].update(new))
        except OSError:
            pass
    return evidence


def recent(cards, entries, since=None, limit=RECENT_LIMIT):
    """What changed in the team's thinking, newest first, with conflicts to settle before everything else whatever
    their date (GET /api/record/recent): (items, more). `cards` are the store's cards and those in progress (live
    ones in place of their stored copies); `entries` is their behaviour index (load_index()). Each item is
    {kind: conflict|decision|change|stale, uid, card, at, question (behaves|looks|feels|rules or null), entity,
    other?, settles: [behaviour uids], stale_at? (stale)}:

    - conflict: a current decision with a standing conflict, once per pair; `other` is the decision it conflicts with.
    - decision: a current decision with an answer; `other` is the decision it superseded, if any.
    - change: a behaviour that changed or replaced an earlier card's (its lineage); `other` is the earlier behaviour,
      with `relation` and `why`.
    - stale: evidence that went out of date; `at` is its `stale_at`.

    `since` (an ISO time) leaves out what is older, except conflicts; `more` says items were left out past `limit`."""
    decisions, questions = {}, {}
    for c in cards:
        rec = c.get("record") or {}
        for d in rec.get("decisions") or []:
            if isinstance(d, dict) and d.get("id"):
                decisions["%s/%s" % (c.get("card"), d["id"])] = (c, d)
        for b in rec.get("behaviours") or []:
            if isinstance(b, dict) and b.get("id"):
                questions["%s/%s" % (c.get("card"), b["id"])] = b.get("question")

    def uid_of(card, i):
        return i if "/" in (i or "") else "%s/%s" % (card, i)

    def brief(u):
        c, d = decisions.get(u) or ({}, {})
        return {"uid": u, "card": c.get("card") or u.split("/")[0], "card_title": c.get("title"),
                **{k: d.get(k) for k in ("question", "chosen", "why", "why_by", "who", "at", "status")}}

    items, pairs = [], set()
    for c in cards:
        rec = c.get("record") or {}
        name = c.get("card")
        behaviours = [b for b in rec.get("behaviours") or [] if isinstance(b, dict)]
        standing = live_conflicts([d for d in rec.get("decisions") or [] if isinstance(d, dict)])
        for d in rec.get("decisions") or []:
            # A note or a fault is no change in the team's thinking (lib/flowattention.py weightless).
            if not isinstance(d, dict) or d.get("status") != "current" or not d.get("chosen") \
                    or attention().weightless(d):
                continue
            uid = uid_of(name, d["id"])
            about = list(dict.fromkeys([uid_of(name, a) for a in d.get("about") or []] +
                                       [uid_of(name, b["id"]) for b in behaviours if d["id"] in (b.get("decisions") or [])]))
            question = d.get("settles") or next((questions.get(a) for a in about if questions.get(a)), None)
            base = {"uid": uid, "card": name, "at": d.get("at"), "question": question, "entity": d, "settles": about}
            against = [uid_of(name, x) for x in standing.get(d["id"]) or []]
            fresh = [x for x in against if tuple(sorted((uid, x))) not in pairs]
            pairs.update(tuple(sorted((uid, x))) for x in against)
            if fresh:
                other = brief(fresh[0])
                detail = next((x for x in d.get("conflict_details") or [] if isinstance(x, dict)
                               and uid_of(name, x.get("id")) == fresh[0]), {})
                other.update({k: v for k, v in detail.items() if k in ("card", "card_title", "question", "chosen",
                                                                       "at", "why") and v and not other.get(k)})
                items.append(dict(base, kind="conflict", other=dict(other, why=detail.get("why") or other.get("why"))))
            elif not against:
                was = d.get("supersedes")
                items.append(dict(base, kind="decision", **({"other": brief(uid_of(name, was))} if was else {})))
        for e in rec.get("evidence") or []:
            if not isinstance(e, dict) or e.get("fresh") is not False:
                continue
            proves = [uid_of(name, p) for p in e.get("proves") or []]
            items.append({"kind": "stale", "uid": uid_of(name, e.get("id")), "card": name,
                          "at": e.get("stale_at") or e.get("at"), "stale_at": e.get("stale_at"),
                          "question": next((questions.get(p) for p in proves if questions.get(p)), None),
                          "entity": e, "settles": proves})
    for e in entries.values():
        for link in e.get("lineage") or []:
            if link.get("relation") not in ("changes", "replaces"):
                continue
            earlier = entries.get(link["uid"]) or {"uid": link["uid"], "card": link["uid"].split("/")[0]}
            items.append({"kind": "change", "uid": e["uid"], "card": e.get("card"), "at": link.get("at") or e.get("at"),
                          "question": e.get("question"), "entity": e,
                          "other": dict({k: earlier.get(k) for k in ("uid", "card", "card_title", "question",
                                                                     "statement", "before", "after", "at")},
                                        relation=link["relation"], why=link.get("why")),
                          "settles": [e["uid"], link["uid"]]})
    if since:
        items = [i for i in items if i["kind"] == "conflict" or (i.get("at") or "") >= since]
    items.sort(key=lambda i: i.get("at") or "", reverse=True)
    items.sort(key=lambda i: i["kind"] != "conflict")
    limit = max(1, min(int(limit or RECENT_LIMIT), RECENT_MAX))
    return items[:limit], len(items) > limit


def card_summary(c):
    return {"card": c.get("card"), "kind": c.get("kind"), "title": c.get("title"), "repo": c.get("repo"),
            "ticket": c.get("ticket"), "branch": c.get("branch"), "pr": c.get("pr"),
            "merge_commit": c.get("merge_commit"), "saved": c.get("saved"), "live": bool(c.get("live")),
            "summary": (c.get("record") or {}).get("summary"), "media": sorted(c.get("thumbnails") or {})}


def repo_matches(slug, repo):
    """Whether a repository given as `owner/name` or `name` (any case) is `slug`."""
    if not repo:
        return True
    if not slug:
        return False
    slug, repo = slug.lower(), repo.lower().strip("/")
    return slug == repo or ("/" not in repo and slug.split("/")[-1] == repo)


def repo_stores(config_dir, repo=None):
    """The record stores in flow's private folder (repos/<name>/record), or only the one of `repo` (`owner/name` or
    `name`): a repo.json names its remote, else the folder's name is the repository's."""
    out = []
    root = Path(config_dir) / "repos"
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        if not d.is_dir():
            continue
        settings = read_json(d / "repo.json") or {}
        remote = settings.get("remote") if isinstance(settings, dict) else None
        if repo and not (repo_matches(remote, repo) if remote else d.name.lower() == repo.lower().split("/")[-1]):
            continue
        if (d / STORE / CARDS).is_dir():
            out.append(d / STORE)
    return out


def live_card(name, status):
    """A card that is still in progress, from its status snapshot, in the shape the store keeps."""
    task = status.get("task") or {}
    pr = status.get("pr") or {}
    rec = status.get("record") or {}
    return {"card": name, "kind": task.get("kind"), "repo": rec.get("repo"), "title": task.get("title"),
            "ticket": task.get("ticket"), "branch": task.get("branch"),
            "pr": {k: pr.get(k) for k in ("url", "number", "title", "state")} if pr.get("url") else None,
            "merge_commit": None, "saved": None, "live": True, "record": rec}
