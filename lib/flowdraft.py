"""Drafting the record from a conversation (skills/draft-record): what one of a card's conversations settled - a
decision, a finding on a PR under review, evidence that a behaviour holds - proposed for the person to confirm in one
click. On the person's own change it also proposes what a turn holds that is worth putting on the pull request (a
comment, or a line for its description), after the plan is approved, a message that would change the plan
(design.md section 25), and an ask to bring the branch up to date with its base branch (section 36), so the chat can
offer them; nothing goes anywhere without the person's click. This module
reads the conversation and builds the pass's input, and checks what the pass proposes against it:
a quote the person did not say, a behaviour or decision the card does not have, is dropped or cleared, so a proposal
never puts words in the person's mouth. bin/flow runs the pass (`flow record --draft`, POST
/api/tasks/<task>/record/draft); accepting a proposal goes through the record's own routes."""
import hashlib
import json
import re
from pathlib import Path

import flowrecord

KINDS = ("decision", "finding", "evidence", "pull_request", "plan_change", "update_base")
# Where a pull_request proposal goes: a comment on the PR, or a line for its description.
PR_WHERE = ("comment", "description")
QUESTIONS = ("behaves", "looks", "feels", "rules")
SEVERITIES = ("high", "medium", "low")
# The newest turns the pass reads, and how much of each of Claude's replies.
TURNS = 12
REPLY = 1500
MOST = 3
# The newest of the card's answers the pass is told (draft_input `answered`).
ANSWERED_TOLD = 60


class DraftError(Exception):
    pass


def _lines(path):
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


def transcript_name(task_dir, state, session):
    """The transcript a session of the app names, as the conversations folder keeps it: plan, discuss and stack-init
    by their stage's session (`discuss-<session id>`), `thread:<key>` by its thread's (`thread-<session id>`),
    `chat:<id>` by the card's chat's (`chat-<session id>`, lib/flowchats.py). None when the conversation has not
    started."""
    if not isinstance(session, str) or not session:
        raise DraftError("session names the conversation: plan, discuss, thread:<key> or chat:<id>")
    m = re.match(r"^chat:(.+)$", session)
    if m:
        import flowchats
        try:
            sid = flowchats.card_get(task_dir, m.group(1)).get("session_id")
        except flowchats.ChatError as e:
            raise DraftError(str(e))
        return "chat-%s" % sid if sid else None
    m = re.match(r"^thread:(.+)$", session)
    if m:
        path = _thread_path(task_dir, m.group(1))
        try:
            sid = (json.loads(path.read_text()) or {}).get("session_id")
        except (OSError, ValueError, AttributeError):
            sid = None
        return "thread-%s" % sid if sid else None
    if session not in ("plan", "discuss", "stack-init"):
        raise DraftError("no %s conversation" % session)
    sid = (((state or {}).get("stages") or {}).get(session) or {}).get("session_id")
    return "%s-%s" % (session, sid) if sid else None


def turns(task_dir, name):
    """[{turn, person, claude}] of a transcript, oldest first: a turn starts where flow started one (its turn_start,
    with the person's words), and Claude's reply is the text of its messages after it."""
    out = []
    if not name or not re.fullmatch(r"[A-Za-z0-9._-]+", name):
        return out
    for line in _lines(Path(task_dir) / "conversations" / ("%s.jsonl" % name)):
        if line.get("type") == "flow" and line.get("event") == "turn_start":
            out.append({"turn": len(out) + 1, "person": str(line.get("text") or "").strip(), "claude": ""})
        elif line.get("type") == "assistant" and out:
            content = (line.get("message") or {}).get("content") or []
            text = "".join(b.get("text") or "" for b in content if isinstance(b, dict) and b.get("type") == "text")
            if text.strip():
                out[-1]["claude"] = (out[-1]["claude"] + "\n" + text.strip()).strip()
    for t in out:
        if len(t["claude"]) > REPLY:
            t["claude"] = t["claude"][:REPLY] + "..."
    return out


# What a chat's own tools did in a turn (bin/flow chat_said, chat_offers), as its transcript says it, and what the pass
# then no longer proposes from it: the person has it under the reply already.
HANDLED = {"recorded": ("decision",), "change_proposed": ("decision", "plan_change")}


def handled(task_dir, name):
    """The kinds the newest turn of a transcript settled through the chat's tools, so they are never offered twice."""
    out = set()
    if not name or not re.fullmatch(r"[A-Za-z0-9._-]+", name):
        return out
    for line in _lines(Path(task_dir) / "conversations" / ("%s.jsonl" % name)):
        if line.get("type") != "flow":
            continue
        if line.get("event") == "turn_start":
            out = set()
        elif line.get("event") == "step_offered" and line.get("step") == "update_base":
            out.add("update_base")
        out.update(HANDLED.get(line.get("event"), ()))
    return out


def _clean(text, limit=400):
    return " ".join(str(text or "").split())[:limit]


def build_kinds(state, session, approved=False):
    """What the pass may propose on the person's own change: decisions and evidence always; from any of the card's
    chats (the plan's, the discussion, a chat of its own), what could go on the pull request and bringing its branch up
    to date with its base branch; and, from any conversation on it once the plan is approved and not already open to
    change (a chat or a thread too: 0.4.3, so "This changes what's built" is offered wherever it is said), a plan
    change. Not from a conversation about something the card shows (`thread:ask:...`): its own agent works the change out
    and Flow offers it under the reply (bin/flow change_proposed)."""
    kinds = ["decision", "evidence"]
    chat = session in ("plan", "discuss") or str(session).startswith("chat:")
    if chat:
        kinds += ["pull_request", "update_base"]
    thread = str(session).startswith("thread:") and not str(session).startswith("thread:ask:")
    if (chat or thread) and session != "plan" and approved \
            and not ((state or {}).get("replan") or {}).get("open"):
        kinds.append("plan_change")
    return kinds


def draft_input(task_dir, state, record, session, hint=None, proposal=None, said=None, item=None, plan=None,
                findings=(), approved=False, pr=None, built=False, answered=()):
    """The pass's input file: the card, the conversation's newest turns, what the person typed or asked to change,
    and the card's behaviours, current decisions and (on a review card) findings. `approved`: the card's plan is
    approved; `pr`: its pull request's URL when one is open; `built`: the change is built, so a plan change is a
    change in what it does, made as a decision (design.md section 25); `answered`: what the person already answered
    on the card (bin/flow card_answers), so the pass proposes none of it again, and nothing they said Not now to."""
    kind = (state or {}).get("kind") or "build"
    name = transcript_name(task_dir, state, session)
    said_turns = turns(task_dir, name)
    for value, what in ((hint, "hint"), (said, "said")):
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise DraftError("%s is text" % what)
    if proposal is not None and not isinstance(proposal, dict):
        raise DraftError("proposal is the proposal to change")
    if item is not None and (not isinstance(item, dict) or not str(item.get("observed") or "").strip()):
        raise DraftError("item is {observed, source}")
    rec = record or {}
    given = {
        "card": dict({"kind": kind, "title": (state or {}).get("title") or (state or {}).get("ticket") or ""},
                     **({"built": True} if built and kind != "review" else {})),
        # Not what the chat's tools did in the newest turn; what the person typed or asked to change is theirs to record.
        "kinds": ["decision", "finding", "evidence"] if kind == "review" else [
            k for k in build_kinds(state, session, approved)
            if said or hint or k not in handled(task_dir, name)],
        "pr": pr if kind != "review" else None,
        "conversation": name, "turns": said_turns[-TURNS:],
        "said": said.strip() if said else None,
        "hint": hint.strip() if hint else None,
        "proposal": proposal if hint else None,
        "item": {"observed": _clean(item.get("observed"), 2000), "source": _clean(item.get("source"), 200) or None}
        if item else None,
        "behaviours": [dict({"id": b.get("id"), "question": b.get("question"), "statement": _clean(b.get("statement"))},
                            **({"where": _clean(b["where"])} if b.get("where") else {}))
                       for b in rec.get("behaviours") or [] if b.get("id")],
        "decisions": [{"id": d.get("id"), "question": _clean(d.get("question")), "chosen": _clean(d.get("chosen")),
                       "why": _clean(d.get("why"))} for d in rec.get("decisions") or []
                      if d.get("id") and d.get("status", "current") == "current" and d.get("chosen")],
        "findings": [{"key": f.get("key"), "title": _clean(f.get("title"))} for f in findings or []] if kind == "review"
        else [],
        "plan": str(plan) if plan else None,
        # One line each: what was asked and what the person said, or that they said Not now to a proposal.
        "answered": [{"kind": a.get("draft") or a.get("kind"), "about": _clean(a.get("question"), 200),
                      "answer": "not now" if a.get("how") == "dismissed" else _clean(a.get("answer"), 200)}
                     for a in answered or [] if a.get("how") != "pending"][-ANSWERED_TOLD:],
    }
    return given


def last_turn(given):
    """The newest turn the draft read: the app proposes again only after a newer one."""
    return given["turns"][-1]["turn"] if given["turns"] else 0


def key(given):
    """The input's fingerprint: an unchanged conversation and ask is drafted once."""
    return hashlib.sha1(json.dumps(given, sort_keys=True).encode()).hexdigest()[:16]


def _norm(text):
    return " ".join(re.sub(r"[\"'‘’“”`*_]", "", str(text or "")).lower().split()).strip(" .,;:!?")


def _spoken(given):
    """[(turn or None, the person's words)]: their turns, what they typed into Record a decision, and their hint."""
    out = [(t["turn"], t["person"]) for t in given["turns"] if t.get("person")]
    out += [(None, given[k]) for k in ("said", "hint") if given.get(k)]
    return out


def _quoted(given, quote, turn):
    """(quote, turn) when the person said `quote` (in turn `turn`, else whichever turn they said it in), else None."""
    q = _norm(quote)
    if not q:
        return None
    spoken = _spoken(given)
    for n, words in sorted(spoken, key=lambda x: x[0] != turn):
        if re.search(r"(?<!\w)%s(?!\w)" % re.escape(q), _norm(words)):
            return " ".join(str(quote).split()), n
    return None


def plain_mentions(text, given):
    """`text` with every @mention the person did not type themselves turned into the bare name: a draft never pings
    anyone on their behalf."""
    said = " ".join(words for _, words in _spoken(given)).lower()

    def keep(m):
        return m.group(0) if m.group(0).lower() in said else m.group(1)
    return re.sub(r"(?<![\w/])@([A-Za-z0-9][A-Za-z0-9-]*(?:/[A-Za-z0-9._-]+)?)", keep, text)


def _text(p, field, limit=400, required=False):
    value = p.get(field)
    if not isinstance(value, str) or not value.strip():
        if required:
            raise DraftError("a %s has no %s" % (p.get("kind"), field))
        return ""
    return " ".join(value.split())[:limit]


def parse(obj, given):
    """The pass's answer checked against its input: [proposal] with ids p1.., each as the app shows it and the record's
    routes take it. A decision or finding whose quote the person did not say is dropped, as is a proposal of a kind
    this card does not take; behaviours and decisions the card does not have are cleared."""
    if not isinstance(obj, dict) or not isinstance(obj.get("proposals"), list):
        raise DraftError("the draft is {proposals: [...]}")
    behaviours = {b["id"] for b in given["behaviours"]}
    decisions = {d["id"] for d in given["decisions"]}
    out = []
    for p in obj["proposals"]:
        if not isinstance(p, dict) or p.get("kind") not in given["kinds"]:
            continue
        about = p.get("about")
        about = [about] if isinstance(about, str) else about if isinstance(about, list) else []
        about = [a for a in dict.fromkeys(a for a in about if isinstance(a, str)) if a in behaviours]
        try:
            if p["kind"] == "pull_request":
                where = p.get("where") if p.get("where") in PR_WHERE else "comment"
                body = str(p.get("body") or "").strip()
                if not body:
                    continue
                out.append({"kind": "pull_request", "where": where,
                            "body": plain_mentions(body[:2000], given), "why": _text(p, "why", 300)})
                continue
            if p["kind"] == "update_base":
                # Flow's own step, offered in one click: only when the person asked for it in their words.
                said = _quoted(given, p.get("quote"), p.get("turn"))
                if not said or any(x["kind"] == "update_base" for x in out):
                    continue
                out.append({"kind": "update_base", "quote": said[0], "turn": said[1],
                            "from": {"conversation": given["conversation"] if said[1] is not None else None,
                                     "turn": said[1], "quote": said[0]}})
                continue
            if p["kind"] == "plan_change":
                said = _quoted(given, p.get("quote"), p.get("turn"))
                if not said:
                    continue
                out.append({"kind": "plan_change", "summary": _text(p, "summary", 300, True), "quote": said[0],
                            "turn": said[1], "from": {"conversation": given["conversation"] if said[1] is not None
                                                      else None, "turn": said[1], "quote": said[0]}})
                continue
            if p["kind"] == "evidence":
                holds = p.get("holds")
                result = "holds" if holds is True else "fails" if holds is False else "unsure"
                if not about:
                    continue
                item = given.get("item") or {}
                out.append({"kind": "evidence", "about": about, "shows": _text(p, "shows", 600, True),
                            "source": _text(p, "source", 200) or item.get("source") or None,
                            "holds": holds if holds in (True, False) else "unsure", "result": result})
                continue
            said = _quoted(given, p.get("quote"), p.get("turn"))
            if not said:
                continue
            origin = {"conversation": given["conversation"] if said[1] is not None else None, "turn": said[1],
                      "quote": said[0]}
            if p["kind"] == "decision":
                chosen = _text(p, "chosen", 400, True)
                if any(_norm(d["chosen"]) == _norm(chosen) for d in given["decisions"]):
                    continue  # it only repeats a current decision
                alternatives = [_clean(a, 200) for a in p.get("alternatives") or [] if isinstance(a, str) and a.strip()
                                and _norm(a) != _norm(chosen)][:5]
                supersedes = p.get("supersedes") if p.get("supersedes") in decisions else None
                out.append({"kind": "decision", "question": _text(p, "question", 200, True), "chosen": chosen,
                            "why": _text(p, "why", 600), "alternatives": alternatives, "about": about,
                            "settles": p.get("settles") if p.get("settles") in QUESTIONS else None,
                            "supersedes": supersedes, "quote": said[0], "turn": said[1], "from": origin})
                # How it is built or about the work, and what you would see if it is followed (lib/flowrecord.py).
                kind = p.get("decision_kind")
                if kind in ("behaviour", "build", "process"):
                    out[-1]["decision_kind"] = kind
                    if kind == "process":
                        out[-1]["settles"] = None
                expect = flowrecord.expect_list(p.get("expect"))
                if expect is not None and kind != "process":
                    out[-1]["expect"] = [{"what": x["what"], "via": x["via"]} for x in expect]
            else:
                out.append({"kind": "finding", "title": _text(p, "title", 200, True), "detail": _text(p, "detail", 1200),
                            "where": _text(p, "where", 300) or None,
                            "severity": p.get("severity") if p.get("severity") in SEVERITIES else "medium",
                            "quote": said[0], "turn": said[1], "from": origin})
        except DraftError:
            continue
        if len(out) == MOST:
            break
    for n, p in enumerate(out, 1):
        p["id"] = "p%d" % n
    return out


# What was proposed and not answered yet stays with the conversation (record-checks/pending-<session>.json) until the
# person answers it - Record, Add, Reopen the plan, or Not now - so leaving the change, or a restart, never loses it.
# Ids are "<turn>-<id>", unique across drafts of one conversation; an answered one is never proposed again.
PENDING_MOST = 20
ANSWERED_MOST = 200
ANSWERS = ("accepted", "dismissed")


def _pending_path(task_dir, session):
    return Path(task_dir) / "record-checks" / ("pending-%s.json" % re.sub(r"[^A-Za-z0-9._-]+", "-", str(session)))


def read_pending(task_dir, session):
    try:
        data = json.loads(_pending_path(task_dir, session).read_text())
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    return {"proposals": [p for p in data.get("proposals") or [] if isinstance(p, dict) and p.get("id")],
            "answered": [str(a) for a in data.get("answered") or []], "conversation": data.get("conversation")}


def _write_pending(task_dir, session, data):
    path = _pending_path(task_dir, session)
    path.parent.mkdir(exist_ok=True)
    data["proposals"] = data["proposals"][-PENDING_MOST:]
    data["answered"] = data["answered"][-ANSWERED_MOST:]
    tmp = path.with_name("." + path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    tmp.replace(path)


def _same(a, b):
    """Two proposals that say the same thing (a draft of an unchanged conversation proposes it again)."""
    strip = lambda p: {k: v for k, v in p.items() if k not in ("id", "from_turn")}  # noqa: E731
    return json.dumps(strip(a), sort_keys=True) == json.dumps(strip(b), sort_keys=True)


def keep_pending(task_dir, session, draft, replaces=None, answers=None):
    """Keeps a draft's proposals until they are answered, and answers the draft as the app shows it: each proposal
    under its kept id, answered ones left out. `replaces`: the kept id a one-line change ("make it 30 days")
    redrafted, which the new proposal takes over. `answers`: what the person already answered on the card (bin/flow
    card_answers); each new proposal is checked against them, the proposals they recorded or said Not now to in any
    conversation of the card, and those still waiting in its other conversations (standing), before it is shown.
    None (what the person typed or changed themselves): nothing is checked."""
    data = read_pending(task_dir, session)
    turn = draft.get("from_turn") or 0
    earlier = [] if answers is None else \
        list(answers) + answered_drafts(task_dir) + pending_elsewhere(task_dir, session)
    fresh = [p for n, p in enumerate(draft.get("proposals") or [], 1) if not (replaces and n == 1)]
    verdicts = iter(standing(fresh, earlier))
    shown = []
    for n, p in enumerate(draft.get("proposals") or [], 1):
        if replaces and n == 1:
            pid = replaces
            data["proposals"] = [dict(p, id=pid, from_turn=turn) if x["id"] == pid else x for x in data["proposals"]]
        else:
            pid = "%s-%s" % (turn, p.get("id") or "p%d" % n)
            verdict = next(verdicts)
            if verdict and verdict.get("drop"):
                continue
            if verdict and verdict.get("decided"):
                p = dict(p, decided=verdict["decided"])
        if pid in data["answered"]:
            continue
        old = next((x for x in data["proposals"] if x["id"] == pid or _same(x, p)), None)
        if old is None:
            old = dict(p, id=pid, from_turn=turn)
            data["proposals"].append(old)
        elif old["id"] in data["answered"]:
            continue
        shown.append({k: v for k, v in old.items() if k != "from_turn"})
    if draft.get("conversation"):
        data["conversation"] = draft["conversation"]
    _write_pending(task_dir, session, data)
    return dict(draft, proposals=shown)


def answer_pending(task_dir, session, pid, answer):
    """The person answered a kept proposal: it is not shown again, and what it said is kept with the answer
    (answered_drafts), so the same proposal in other words is not shown again either, in any of the card's
    conversations."""
    if answer not in ANSWERS:
        raise DraftError("an answer is accepted or dismissed")
    data = read_pending(task_dir, session)
    gone = next((p for p in data["proposals"] if p["id"] == pid), None)
    data["proposals"] = [p for p in data["proposals"] if p["id"] != pid]
    if pid not in data["answered"]:
        data["answered"].append(str(pid))
    _write_pending(task_dir, session, data)
    if gone is not None:
        keep_answered(task_dir, as_answer(gone, answer, session))


def pending_view(task_dir, session, answers=()):
    """What waits for an answer in one conversation, oldest first, as a draft answers it: less any the person has
    since decided or recorded in another way (`answers`, standing)."""
    data = read_pending(task_dir, session)
    left = data["proposals"]
    if answers:
        verdicts = standing(left, list(answers))
        left = [dict(p, decided=v["decided"]) if v and v.get("decided") and not p.get("decided") else p
                for p, v in zip(left, verdicts) if not (v and v.get("drop") == "answered")]
    return {"proposals": [{k: v for k, v in p.items() if k != "from_turn"} for p in left],
            "from_turn": max([p.get("from_turn") or 0 for p in data["proposals"]] or [0]),
            "conversation": data.get("conversation"), "pending": True}


# What the person answered of the card's proposals, with what each said (record-checks/drafts-answered.json), across
# its conversations: a proposal recorded (accepted) or put off (dismissed, Not now) is never proposed again in other
# words (lib/flowcarry.py draft_standing, design.md "Answered once").
ANSWERED_FILE = "drafts-answered.json"


def as_answer(p, how, session=None):
    """A proposal as an answer on the card: {kind: draft, draft: its kind, question, answer, about, how, at}."""
    kind = p.get("kind")
    question, answer = {"decision": (p.get("question"), p.get("chosen")), "finding": (p.get("title"), p.get("detail")),
                        "evidence": (p.get("shows"), p.get("result")), "pull_request": (p.get("body"), p.get("where")),
                        "plan_change": (p.get("summary"), p.get("quote")),
                        "update_base": (p.get("quote"), None)}.get(kind, (None, None))
    out = {"kind": "draft", "draft": kind, "id": p.get("id"), "question": _clean(question, 600),
           "answer": _clean(answer, 600) or None, "about": [a for a in p.get("about") or [] if isinstance(a, str)],
           "how": how, "session": session, "at": flowrecord.now()}
    # A decision's answer is what was chosen, and a finding's its title: the words draft_standing compares.
    if kind in ("finding", "evidence", "pull_request", "plan_change"):
        out["answer"], out["question"] = out["question"], _clean(kind.replace("_", " "))
    return out


def answered_drafts(task_dir):
    try:
        data = json.loads((Path(task_dir) / "record-checks" / ANSWERED_FILE).read_text())
    except (OSError, ValueError):
        data = []
    return [a for a in data if isinstance(a, dict) and a.get("how") in ANSWERS] if isinstance(data, list) else []


def keep_answered(task_dir, answer):
    path = Path(task_dir) / "record-checks" / ANSWERED_FILE
    path.parent.mkdir(exist_ok=True)
    data = (answered_drafts(task_dir) + [answer])[-ANSWERED_MOST:]
    tmp = path.with_name("." + path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    tmp.replace(path)


def pending_elsewhere(task_dir, session):
    """The proposals waiting in the card's other conversations, as answers (how: pending)."""
    mine = _pending_path(task_dir, session).name
    out = []
    for path in sorted((Path(task_dir) / "record-checks").glob("pending-*.json")):
        if path.name == mine:
            continue
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        for p in (data or {}).get("proposals") or [] if isinstance(data, dict) else []:
            if isinstance(p, dict):
                out.append(as_answer(p, "pending"))
    return out


def standing(proposals, earlier):
    """lib/flowcarry.py draft_standing over proposals as the pass gives them."""
    import flowcarry
    return flowcarry.draft_standing([dict(p, kind=p.get("kind")) for p in proposals], earlier)


# ------------------------------------------------------------------------------- conversations behind review comments
# `flow comments` drafts the comments a reviewer chose to raise (skills/triage-findings, "Comment drafts"). What the
# person settled about a finding in a conversation - its framing, its severity, the fix they agreed, a question they
# chose to ask instead of an assertion - wins over the finding's first words, so the drafting reads those turns: each
# drafted finding's own thread (the Findings tab's Ask, `thread:<key>`), its newest turns kept, and the card chat's
# turns that name it, with the main chat's last few. Everything here reads local files; nothing starts an agent, so a
# status read may call thread_print.

THREAD_CHARS = 6000  # a finding's thread, per drafted comment: its newest turns that fit
CHAT_CHARS = 6000  # the card chat's turns, for the whole batch
CHAT_PER_FINDING = 3  # of the card chat's turns that name one finding, the newest
CHAT_RECENT = 3  # the main chat's newest turns, whatever they name
TURN_CHARS = 1500  # what the person said in one turn (Claude's reply is cut at REPLY)
TITLE_MIN = 12  # a title this long or longer names its finding when a turn quotes it


def _thread_path(task_dir, key):
    return Path(task_dir) / "threads" / ("%s.json" % re.sub(r"[^A-Za-z0-9._-]", "_", key))


def thread_print(task_dir, key):
    """What a finding's thread holds now, from its small info file only: its session and how many turns finished
    ("" when it has none). A draft written before the thread's latest turn is behind it."""
    try:
        info = json.loads(_thread_path(task_dir, key).read_text()) if key else None
        turns_done = int(info.get("turns") or 0) if isinstance(info, dict) else 0
    except (OSError, ValueError, TypeError, AttributeError):
        return ""
    return "%s:%d" % (str(info.get("session_id") or "")[:8], turns_done) if turns_done else ""


def _cut(text, limit):
    text = str(text or "").strip()
    return text if len(text) <= limit else text[:limit].rstrip() + "..."


def _size(turn):
    return len(turn["person"]) + len(turn["claude"])


def _newest(said, limit):
    """The newest turns whose words fit in `limit` characters (the newest one always), and how many earlier turns
    were left out."""
    kept, used = [], 0
    for turn in reversed(said):
        if kept and used + _size(turn) > limit:
            break
        kept.insert(0, turn)
        used += _size(turn)
    return kept, len(said) - len(kept)


def _said(task_dir, name):
    return [{"turn": t["turn"], "person": _cut(t["person"], TURN_CHARS), "claude": t["claude"]}
            for t in turns(task_dir, name)]


def _names(turn, finding):
    """Whether a turn names a finding: its ID or key, its file (the path, or a file name of five characters or more),
    or its whole title."""
    text = "%s\n%s" % (turn["person"], turn["claude"])
    low = text.lower()
    for fid in finding.get("ids") or []:
        if fid and re.search(r"(?<![A-Za-z0-9-])%s(?![A-Za-z0-9-])" % re.escape(fid), text):
            return True
    path = str(finding.get("file") or "")
    base = path.rsplit("/", 1)[-1]
    title = str(finding.get("title") or "").strip().lower()
    return bool((finding.get("key") and finding["key"] in text) or (path and path in text)
                or (len(base) >= 5 and "." in base and base.lower() in low) or (len(title) >= TITLE_MIN and title in low))


def _card_chats(task_dir, state):
    """The card's conversations, main chat first: [(label, transcript name)]."""
    out = [("main", transcript_name(task_dir, state, "discuss"))]
    try:
        import flowchats
        chats = flowchats.card_load(task_dir)
    except Exception:  # a missing or unreadable chats file leaves only the main chat
        chats = []
    out += [(c["id"], "chat-%s" % c["session_id"]) for c in chats if c.get("session_id")]
    return [(label, name) for label, name in out if name]


def thread_turns(task_dir, state, key, limit=THREAD_CHARS):
    """A finding's own thread (the Findings tab's Ask, `thread:<key>`), both sides: {turns, earlier_turns_left_out},
    its newest turns within `limit` characters, or None when it has none. Reads local files only. Used by the drafting
    of review comments and by the discussion that makes the fixes the person decided (bin/flow fix_conversations)."""
    if not key:
        return None
    try:
        name = transcript_name(task_dir, state, "thread:%s" % key)
    except DraftError:
        return None
    said = _said(task_dir, name)
    if not said:
        return None
    kept, cut = _newest(said, limit)
    return {"turns": kept, "earlier_turns_left_out": cut}


def comment_conversations(task_dir, state, findings):
    """What the drafting of review comments reads of the person's conversations, for the findings being drafted only.
    `findings`: [{ids, key, file, title}], one per drafted decision (`key` names its thread). Returns
    {threads: [{ids, turns, earlier_turns_left_out}], card_chat: {turns: [{chat, turn, about, person, claude}],
    left_out}}, or None when no conversation touches them. Each thread keeps its newest turns within THREAD_CHARS; the
    card chat keeps the turns that name a finding (CHAT_PER_FINDING each, newest) and the main chat's last
    CHAT_RECENT turns, within CHAT_CHARS, preferring the ones that name a finding."""
    threads = []
    for f in findings:
        thread = thread_turns(task_dir, state, f.get("key"))
        if thread:
            threads.append(dict({"ids": list(f.get("ids") or [])}, **thread))
    picked, order = {}, []
    for n, (label, name) in enumerate(_card_chats(task_dir, state)):
        said = _said(task_dir, name)
        for f in findings:
            for t in [t for t in said if _names(t, f)][-CHAT_PER_FINDING:]:
                entry = picked.get((label, t["turn"]))
                if entry is None:
                    entry = picked[(label, t["turn"])] = dict(t, chat=label, about=[], rank=(n, t["turn"]))
                entry["about"] += [i for i in f.get("ids") or [] if i not in entry["about"]]
        if label == "main":
            for t in said[-CHAT_RECENT:]:
                picked.setdefault((label, t["turn"]), dict(t, chat=label, about=[], rank=(n, t["turn"])))
    # Within the budget, the turns that name a finding first, the newest of each kind first.
    kept, used = [], 0
    for entry in sorted(picked.values(), key=lambda e: (not e["about"], -e["turn"])):
        if kept and used + _size(entry) > CHAT_CHARS:
            continue
        kept.append(entry)
        used += _size(entry)
    kept.sort(key=lambda e: e["rank"])
    chat = [{k: e[k] for k in ("chat", "turn", "about", "person", "claude")} for e in kept]
    if not threads and not chat:
        return None
    return {"threads": threads, "card_chat": {"turns": chat, "left_out": len(picked) - len(kept)}}
