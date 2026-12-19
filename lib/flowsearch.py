"""Search inside every card (app/docs/design.md section 44): GET /api/search?q=<words>, what the app's ⌘K lists under
"In cards".

A card's words are read from what its folder already holds, never by running an agent, git or `flow status`: the
record of the status `flow home` already built for the card (or the one kept when its worktree was cleaned up), else
the record built from the folder's own files (plan.md, walkthrough.json, record.json); the findings and tests that
status lists; the walkthrough's chapters; and every chat's transcript (the plan's, the card's chats, a review's own,
and a card's Earlier discussion: what the person typed in its old Main chat). What it reads of a card is kept until a
file it reads changes (by mtime and size) or the status is built again, so a query after the first reads nothing.

The matching rule is the app's (app/src/shared/search.ts): the query's words as typed, in order, any case, any run of
spaces. Each hit names the card, where on it (its tab, and the row, chapter or chat), a label, and a short snippet
around the match; at most `limit` hits, cards newest first, each card's in its tabs' order.

Stdlib only; every read tolerates a missing or older file.
"""
import json
import os
import re
import threading
from pathlib import Path

LIMIT = 50
LIMIT_MAX = 200
RADIUS = 48
QUERY_MAX = 200
CONVERSATIONS = "conversations"
# The messages Flow sends a change's discussion itself (app/src/shared/chats.ts FLOWS_OWN): a turn starting with one
# is Flow's own work, not something the person typed, so it is not part of the Earlier discussion.
FLOWS_OWN = [re.compile(p) for p in (r"^Make the fixes I decided now\b", r"^Make these fixes for the review comments on my PR\b",
                                     r"^Take back out the fix you made\b", r"^Make the code follow this decision:")]
PLAN_CHAT, EARLIER_CHAT, REVIEW_CHAT = "plan", "earlier", "review"
# A decision's states the app shows as a status (app/src/shared/record.ts FOLLOWED); any other is no status.
FOLLOWED = ("followed", "not_followed", "stale", "unchecked", "unseen")


def normal(query):
    """The query as matched: words in order, single spaces, lower-cased."""
    return re.sub(r"\s+", " ", (query or "").strip()).lower()


def read_text(md):
    """Markdown as it reads, on one line (app/src/shared/search.ts readText)."""
    if not isinstance(md, str) or not md:
        return ""
    t = re.sub(r"```[^\n]*\n?", " ", md)
    t = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", t)
    t = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", t)
    t = re.sub(r"`([^`\n]*)`", r"\1", t)
    t = re.sub(r"(\*\*|__)(.+?)\1", r"\2", t)
    t = re.sub(r"(^|[\s(])[*_](?=\S)([^*_\n]+?)[*_](?=[\s.,;:!?)]|$)", r"\1\2", t)
    t = re.sub(r"^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)", "", t, flags=re.M)
    t = re.sub(r"</?[a-zA-Z][^>]*>", "", t)
    return re.sub(r"\s+", " ", t).strip()


def snippet(text, at, length, radius=RADIUS):
    """{before, match, after}: up to `radius` characters each side of the match, cut at a word, … where it goes on."""
    start = max(0, at - radius)
    if start > 0:
        space = text.find(" ", start)
        start = space + 1 if 0 <= space < at else start
    end = min(len(text), at + length + radius)
    if end < len(text):
        space = text.rfind(" ", 0, end + 1)
        end = space if space > at + length else end
    return {"before": ("…" if start > 0 else "") + text[start:at], "match": text[at:at + length],
            "after": text[at + length:end] + ("…" if end < len(text) else "")}


def doc(place, label, parts):
    """One findable piece: its place on the card, a label, and its words on one line, each part once; None without
    words."""
    text = " · ".join(dict.fromkeys(t for t in (read_text(p) for p in parts) if t))
    if not text:
        return None
    return {"place": place, "label": read_text(label) or text[:60], "text": text, "low": text.lower()}


def strs(v):
    return [x for x in v if isinstance(x, str)] if isinstance(v, list) else []


def about_code(d):
    """A decision the app shows on How it's built (app/src/shared/built.ts aboutCode): about the code, or about
    nothing anyone could see."""
    if d.get("kind") == "process":
        return False
    followed = d.get("followed")
    return d.get("kind") == "build" or (isinstance(followed, dict) and followed.get("state") not in FOLLOWED)


def record_docs(record):
    """The record's rows: the Behaviour page's items when the record has the page, else the behaviours with their
    before and now and the proof under them (Behaviour); and the decisions with their answers and why (Decisions, or
    How it's built for one about the code)."""
    page = record.get("page") if isinstance(record.get("page"), dict) else None
    out = page_docs(page) if page else []
    for b in [] if page else record.get("behaviours") or []:
        if not isinstance(b, dict) or b.get("origin") == "threatened" or b.get("status") == "dropped":
            continue
        why = b.get("why_not")
        out.append(doc({"tab": "behaviour", "entity": b.get("id")}, b.get("short") or b.get("statement"),
                       [b.get("where"), b.get("statement"), b.get("situation"), b.get("before"), b.get("after"),
                        why if isinstance(why, str) else (why or {}).get("text") if isinstance(why, dict) else None]))
    for e in [] if page else record.get("evidence") or []:
        if isinstance(e, dict) and e.get("proves"):
            out.append(doc({"tab": "behaviour", "entity": e.get("id")}, e.get("title") or e.get("name"),
                           [e.get("title") or e.get("name"), e.get("seen"), e.get("observed"), e.get("expected"),
                            e.get("why")]))
    for d in record.get("decisions") or []:
        if not isinstance(d, dict) or d.get("superseded_by") or d.get("status") == "superseded":
            continue
        tab = "built" if d.get("chosen") is not None and about_code(d) else "decisions"
        outcomes = [o.get("then") for o in d.get("outcomes") or [] if isinstance(o, dict)]
        followed = d.get("followed") if isinstance(d.get("followed"), dict) else {}
        out.append(doc({"tab": tab, "entity": d.get("id")}, d.get("question") or d.get("title"),
                       [d.get("question") or d.get("title"), d.get("chosen"), d.get("why")] + strs(d.get("options"))
                       + [d.get("recommended"), d.get("when")] + outcomes
                       + [(d.get("from") or {}).get("quote") if isinstance(d.get("from"), dict) else None,
                          d.get("precedent") if isinstance(d.get("precedent"), str) else None,
                          followed.get("why"), followed.get("instead")]))
    return out


def page_docs(page):
    """The Behaviour page's words (`record.page`, 0.5.0; app/src/shared/search.ts pageDocs): its headline, then each item
    in the page's order with what its pane shows of it (what was seen and expected, each check, and what the change says
    of its items). Each goes to its item, opened in the pane (`page:<key>`)."""
    obs = page.get("observations") if isinstance(page.get("observations"), dict) else {}
    detail = page.get("detail") if isinstance(page.get("detail"), dict) else {}

    def checks(ids):
        out = []
        for i in ids:
            o = obs.get(i) if isinstance(obs.get(i), dict) else {}
            step = o.get("step") if isinstance(o.get("step"), dict) else {}
            out += [o.get("caption"), o.get("what") if o.get("what") != o.get("caption") else None, o.get("input"),
                    step.get("name")]
        return out

    def said(ids):
        out = []
        for i in ids:
            d = detail.get(i) if isinstance(detail.get(i), dict) else {}
            out += [d.get("title"), d.get("before"), d.get("after"), d.get("why")]
        return out

    headline = page.get("headline") if isinstance(page.get("headline"), dict) else {}
    out = [doc({"tab": "behaviour"}, "What the change does", [headline.get("text")])]
    for r in (page.get("working") or []) + (page.get("broken") or []):
        if isinstance(r, dict) and r.get("key"):
            out.append(doc({"tab": "behaviour", "entity": "page:%s" % r["key"]}, r.get("title"),
                           [r.get("title"), r.get("seen") if r.get("group") == "broken" else None, r.get("expected")]
                           + checks(strs(r.get("obs"))) + said(strs(r.get("items")))))
    unseen = page.get("unseen") if isinstance(page.get("unseen"), dict) else {}
    for u in unseen.get("items") or []:
        if isinstance(u, dict) and u.get("key"):
            out.append(doc({"tab": "behaviour", "entity": "page:%s" % u["key"]}, u.get("title"),
                           [u.get("title")] + said(strs(u.get("items")))))
    unchanged = page.get("unchanged") if isinstance(page.get("unchanged"), dict) else {}
    for i in strs(unchanged.get("items")):
        o = obs.get(i) if isinstance(obs.get(i), dict) else {}
        out.append(doc({"tab": "behaviour", "entity": "page:obs:%s" % i}, o.get("caption"), checks([i])))
    return out


def status_docs(status, tests=True):
    """What the status lists besides the record: the findings to decide (Decisions) and the tests (Behaviour; not when
    Behaviour is the page, which has no list of tests)."""
    out = []
    findings = status.get("findings") if isinstance(status.get("findings"), dict) else {}
    for f in (findings.get("open") or []) + (findings.get("carried") or []):
        if isinstance(f, dict) and f.get("key"):
            out.append(doc({"tab": "decisions", "entity": f["key"]}, f.get("title"),
                           [f.get(k) for k in ("title", "context", "failure_scenario", "problem", "consequence", "who",
                                               "trigger", "fix", "deferred_reason")]))
    test = status.get("test") if isinstance(status.get("test"), dict) else {}
    for t in test.get("scenarios") or [] if tests else []:
        if isinstance(t, dict) and t.get("id"):
            out.append(doc({"tab": "behaviour", "entity": "test:%s" % t["id"]}, t.get("name") or "A test",
                           [t.get(k) for k in ("name", "did", "expected", "seen", "why", "note")]))
    return out


def chapter_docs(walk):
    """The walkthrough's chapters (How it's built, "Details by area")."""
    return [doc({"tab": "built", "chapter": c["id"]}, c.get("title") or c["id"], [c.get("md")])
            for c in walk.get("chapters") or [] if isinstance(c, dict) and isinstance(c.get("id"), str)]


def read_lines(path):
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


def turns(lines):
    """[{you, flow}] as the app's chat shows a transcript (app/src/shared/chat.ts toChat): a turn starts with what the
    person said (`turn_start`'s text, or a `user_message`), and its answer is the text after its last tool call."""
    out = []
    for line in lines:
        kind = line.get("type")
        if kind == "user_message" or (kind == "flow" and line.get("event") == "turn_start"):
            text = line.get("text") if isinstance(line.get("text"), str) else ""
            last = out[-1] if out else None
            # flow records the person's words again as the turn starts: one turn.
            if last is not None and last["you"] == text and not last["steps"] and text:
                continue
            if text or kind == "user_message" or not last or last["steps"]:
                out.append({"you": text, "steps": []})
        elif kind == "assistant":
            if not out:
                out.append({"you": "", "steps": []})
            for b in (line.get("message") or {}).get("content") or []:
                if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str):
                    out[-1]["steps"].append(b["text"])
                elif isinstance(b, dict) and b.get("type") == "tool_use":
                    out[-1]["steps"].append(None)
    result = []
    for t in out:
        steps = t["steps"]
        last_tool = max([i for i, s in enumerate(steps) if s is None], default=-1)
        answer = "\n\n".join(s.strip() for s in steps[last_tool + 1:] if s and s.strip())
        result.append({"you": t["you"].strip(), "flow": answer})
    return result


def flows_own(text):
    return not text or any(p.match(text.strip()) for p in FLOWS_OWN)


def chat_title(text, n=60):
    words = re.sub(r"\s+", " ", text or "").strip()
    return words if len(words) <= n else words[:n].rsplit(" ", 1)[0] + "…"


def chats(task_dir, state, kind):
    """Every chat on the card, as its Chat tab lists them: [(id, title, [{you, flow}])]."""
    folder = Path(task_dir) / CONVERSATIONS
    stages = state.get("stages") if isinstance(state.get("stages"), dict) else {}
    sid = lambda k: (stages.get(k) or {}).get("session_id") if isinstance(stages.get(k), dict) else None
    out = []
    if kind == "review":
        if sid("discuss"):
            said = turns(read_lines(folder / ("discuss-%s.jsonl" % sid("discuss"))))
            if said:
                out.append((REVIEW_CHAT, chat_title(said[0]["you"]) or "New chat", said))
    else:
        if sid("plan"):
            out.append((PLAN_CHAT, "Plan", turns(read_lines(folder / ("plan-%s.jsonl" % sid("plan"))))))
        if sid("discuss"):
            mine = [t for t in turns(read_lines(folder / ("discuss-%s.jsonl" % sid("discuss")))) if not flows_own(t["you"])]
            if mine:
                out.append((EARLIER_CHAT, "Earlier discussion", mine))
    try:
        listed = json.loads((Path(task_dir) / "chats.json").read_text()).get("chats") or []
    except (OSError, ValueError, AttributeError):
        listed = []
    for c in listed:
        if isinstance(c, dict) and isinstance(c.get("id"), str) and c.get("session_id"):
            out.append((c["id"], c.get("title") or "New chat",
                        turns(read_lines(folder / ("chat-%s.jsonl" % c["session_id"])))))
    return out


def card_docs(task_dir, state, status, record, walk):
    """Every findable piece of a card, in its tabs' order, then its chats."""
    kind = state.get("kind") or "build"
    docs = record_docs(record or {}) + status_docs(status or {}, tests=not isinstance((record or {}).get("page"), dict)) \
        + chapter_docs(walk or {})
    order = {"behaviour": 0, "decisions": 1, "built": 2}
    docs = sorted([d for d in docs if d], key=lambda d: order.get(d["place"]["tab"], 3))
    titles = {}
    for cid, title, said in chats(task_dir, state, kind):
        titles[cid] = title
        for i, t in enumerate(said):
            place = {"tab": "conversation", "chat": cid, "turn": i}
            docs += [d for d in (doc(place, "You", [t["you"]]), doc(place, "Flow", [t["flow"]])) if d]
    return docs, titles


def read_json(path):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    return data


def stamp(task_dir):
    """What a card's words are read from, as it is now: each file's mtime and size (the conversations' too)."""
    parts = []
    for name in ("state.json", "record.json", "plan.md", "walkthrough.json", "chats.json"):
        try:
            st = os.stat(str(Path(task_dir) / name))
            parts.append((name, st.st_mtime_ns, st.st_size))
        except OSError:
            pass
    try:
        for e in sorted(os.scandir(str(Path(task_dir) / CONVERSATIONS)), key=lambda e: e.name):
            st = e.stat()
            parts.append((e.name, st.st_mtime_ns, st.st_size))
    except OSError:
        pass
    return tuple(parts)


class Index:
    """Each card's findable pieces, kept until what they were read from changes."""

    def __init__(self):
        self._cards = {}
        self._lock = threading.Lock()

    def card(self, task_dir, status=None, status_stamp=None, built=None):
        """{card, title, kind, modified, docs, chats} for one task folder. `status`: the status flow home already has
        for it (never built here), and `status_stamp` what says it changed; `built`: the record from the folder's own
        files, asked only when there is no status (lib/flowrecord.py build, which runs nothing)."""
        task_dir = Path(task_dir)
        key = (stamp(task_dir), status_stamp)
        with self._lock:
            hit = self._cards.get(task_dir.name)
        if hit and hit[0] == key:
            return hit[1]
        state = read_json(task_dir / "state.json") or {}
        record = (status or {}).get("record") if isinstance((status or {}).get("record"), dict) else None
        if record is None and built is not None:
            try:
                record = built(task_dir)
            except Exception:  # a folder whose files cannot be read still gives its chats
                record = None
        walk = read_json(task_dir / "walkthrough.json")
        docs, titles = card_docs(task_dir, state, status, record, walk if isinstance(walk, dict) else {})
        task = (status or {}).get("task") if isinstance((status or {}).get("task"), dict) else {}
        review_pr = ((status or {}).get("pr") or {}).get("title") if isinstance((status or {}).get("pr"), dict) else None
        kind = state.get("kind") or "build"
        title = (review_pr if kind == "review" and review_pr else None) or task.get("title") or state.get("title") \
            or (state.get("ticket_info") or {}).get("title") or state.get("ticket") or state.get("branch") or task_dir.name
        try:
            modified = os.stat(str(task_dir / "state.json")).st_mtime
        except OSError:
            modified = 0
        entry = {"card": task_dir.name, "title": title, "kind": kind, "modified": modified, "docs": docs,
                 "chats": titles}
        with self._lock:
            self._cards[task_dir.name] = (key, entry)
        return entry

    def forget(self, keep):
        """Drops the cards no longer listed."""
        with self._lock:
            for name in [n for n in self._cards if n not in keep]:
                del self._cards[name]


def search(cards, query, limit=LIMIT):
    """{hits: [{card, title, kind, place, chat, label, snippet}], more}: every card's pieces with the query in them,
    cards newest first, at most `limit`."""
    q = normal(query)
    hits, more = [], False
    if not q:
        return {"hits": hits, "more": more}
    for c in sorted(cards, key=lambda c: -c["modified"]):
        for d in c["docs"]:
            at = d["low"].find(q)
            if at < 0:
                continue
            if len(hits) >= limit:
                more = True
                break
            chat = d["place"].get("chat")
            hits.append({"card": c["card"], "title": c["title"], "kind": c["kind"], "place": d["place"],
                         "chat": c["chats"].get(chat) if chat else None, "label": d["label"],
                         "snippet": snippet(d["text"], at, len(q))})
        if more:
            break
    return {"hits": hits, "more": more}
