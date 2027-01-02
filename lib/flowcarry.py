"""Answered once: whether an item is the same one the person already answered (design.md, "Answered once").

Flow asks the person about many kinds of item (a review's finding, a walkthrough's risk or point worth raising, a
decision, a plan review's finding), and a later pass words, numbers or places the same item anew. Whatever the kind,
one model says whether an item now is one the person answered before, and what follows:

- (a) **key**: the item's own durable key is the earlier one's (a risk's `risk:RK1`, a decision's subject). It is the
  same item, and the answer carries while the words still share KEY_FLOOR (a key reused for another risk asks again).
- (b) **carried**: the same kind at the same anchor (a finding's review, file and nearby lines), words alike enough
  for how close the anchor is (STRONG), and what the answer rested on unchanged (the code at a finding's line; for an
  item whose wording is what was answered, the same words). The answer carries over silently: "Decided before".
- (c) **earlier**: a close match where what it rested on changed, or the words differ more (OFFER or more). The item
  stays open with the earlier answer beside it, kept in one click: "You answered this before as: <answer>". For a
  walkthrough choice, a tier-c pair goes to the meaning check first (`choice_standing`): only a change in meaning
  asks again.

Each earlier answer goes to one item at most, the best pair first (one that carries before one only offered, then a
key, then the same words, then the most alike, then the nearest), and never across kinds. Earlier answers nothing matches are the orphans, listed, never dropped.
`fold` uses the same test within one list: an item that carries from another (tier a or b) is its repeat.

Deterministic and from local files only, never a model, so a status read can run it.

The registry: each kind declares how to read its items, in a line or two (`register`):
- text(item): what it says (a string, or several aligned readings such as [title and problem, title]; the score is
  the best of the pairs);
- key(item): its durable key, or None (default: item["key"]);
- anchor(earlier, item, ctx): where it is: None when the two cannot be the same item (another file, another review),
  else (closeness, distance), closeness one of near, far, loose or kind (default: ("kind", 0), any two of the kind);
- rests_on(earlier, item, ctx): whether what the earlier answer rested on is unchanged: True, False, or None when not
  known (default True: what was answered is the item's own words, which `text` already compares);
- weak: whether a weak match is offered (tier c); decisions never are;
- min_chars: the fewest characters for "the same words" to count;
- answers(item, sources, **kw): for a kind answered by another kind's record (a plan review's finding answered by a
  decision), the source that answers it.
Then `pair(kind, earlier, item, ctx)`, `match(kind, items, earlier, ctx)` and `fold(kind, items, ctx)` work for it.
"""
import functools
import re

# ------------------------------------------------------------------------------------------------ thresholds
# One set, the same for every kind. Similarity is the share of meaning words two wordings have in common (Dice, 0 to
# 1), and 1 only for the same words in the same order. Tier (b) is the conservative one: carrying an answer over
# wrongly is worse than asking again, so a silent carry needs the anchor, the words and what the answer rested on.

# A durable key's match carries while the two wordings still share this much (walkthrough risks, 2026-12-18): below
# it, the key was more likely reused for another item, and the person confirms.
KEY_FLOOR = 0.2
# The least similarity for an earlier answer to be offered for one click (tier c), whatever the anchor.
OFFER = 0.35
# Tier (b)'s bar by how close the anchor is. Near: the same spot (a finding within NEAR lines). Far: further along,
# within WINDOW lines, once code moved. Loose: one side names no line (the whole file). These are the findings'
# bars of 2026-12-18 (0.3, 0.45 and 0.55 of words shared, as a share of all words), said as Dice.
SIMILAR_NEAR = 0.46
SIMILAR_FAR = 0.62
SIMILAR_LOOSE = 0.71
# Kind: nothing but the kind in common (a risk with no key, a point worth raising, a decision's question). The words
# are then what was answered, so only the same words carry it; anything else is offered at most.
STRONG = {"near": SIMILAR_NEAR, "far": SIMILAR_FAR, "loose": SIMILAR_LOOSE, "kind": None, "cross": None}
# Cross: another source at the same spot (a finding a different review raised within NEAR lines of the decided one).
# It may be offered (tier c) and is never carried silently, whatever the words: another review saying it is not the
# same review saying it again.
OFFER_ONLY = ("cross",)
CLOSENESS = ("key", "near", "far", "loose", "kind", "cross")

# Findings: lines kept either side of a decided finding's line (the code the decision saw), how far apart (in lines)
# a later finding may point and still be about the place decided once the code moved, and what counts as the same
# spot.
CONTEXT = 3
WINDOW = 40
NEAR = 6
# Longest line kept of the code a decision saw.
LINE_CHARS = 300

CARRIED, EARLIER = "carried", "earlier"

# ------------------------------------------------------------------------------------------------ words
# Words that carry no meaning for "is it the same thing". Negations are kept: "exported" and "not exported" differ.
STOP = frozenset((
    "a an and any are as at be been but by can could do does for from had has have if in into is it its may might "
    "of on or so than that the then them there they this to too was were what when which who will with would you "
    "your their these those also about after before while where other still even just like each every more some "
    "same only out now all one how why our we us here very much such being because instead code change changes "
    "problem fix").split())


@functools.lru_cache(maxsize=4096)
def same_words(text):
    """A wording as compared for "the same words": case, apostrophes, spaces and punctuation aside."""
    s = re.sub(r"['\u2019]", "", str(text or "").lower())
    return " ".join(re.findall(r"[a-z0-9]+", s))


def stem(w):
    """A word's stem, so "orders", "ordered" and "order" are one word: a plural, then -ing, -ed or -er (twice at most)."""
    if len(w) > 4 and w.endswith("ies"):
        s = w[:-3] + "y"
    elif len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        s = w[:-1]
    else:
        s = w
    cut = False
    for _ in range(2):
        suffix = next((x for x in ("ing", "ed", "er") if s.endswith(x) and len(s) - len(x) >= 3), None)
        if not suffix:
            break
        s, cut = s[:-len(suffix)], True
    return s[:-1] if cut and re.search(r"([b-df-hj-np-tv-z])\1$", s) else s


@functools.lru_cache(maxsize=4096)
def words(text):
    """The words that carry a wording's meaning, stemmed, each once, in order."""
    return tuple(dict.fromkeys(stem(w) for w in same_words(text).split() if w not in STOP))


def similarity(a, b):
    """How alike two wordings are, 0 to 1: the share of meaning words they have in common (Dice)."""
    x, y = set(words(a)), set(words(b))
    if not x or not y:
        return 0.0
    return 2.0 * len(x & y) / (len(x) + len(y))


def readings(text):
    t = text if isinstance(text, (list, tuple)) else [text]
    return [str(x or "") for x in t]


def tier(closeness, score, same, unchanged, weak=True):
    """The tier a pair stands at, or None: CARRIED (a or b), EARLIER (c)."""
    held = unchanged is True
    if closeness == "key":
        return CARRIED if held and (same or score >= KEY_FLOOR) else EARLIER
    if closeness in OFFER_ONLY:
        return EARLIER if weak and (same or score >= OFFER) else None
    bar = STRONG[closeness]
    strong = same or (bar is not None and score >= bar)
    if strong and held:
        return CARRIED
    if weak and (strong or score >= OFFER):
        return EARLIER
    return None


# ------------------------------------------------------------------------------------------------ the registry

class Kind(object):
    def __init__(self, name, text, key=None, anchor=None, rests_on=None, weak=True, min_chars=1, answers=None):
        self.name, self.text, self.weak, self.min_chars, self.answers = name, text, weak, min_chars, answers
        self.key = key or (lambda x: x.get("key"))
        self.anchor = anchor or (lambda e, x, ctx: ("kind", 0))
        self.rests_on = rests_on or (lambda e, x, ctx: True)


KINDS = {}


def register(name, text, **spec):
    """Declares a kind of item (see the module's docstring), so pair, match and fold work for it."""
    KINDS[name] = Kind(name, text, **spec)
    return KINDS[name]


def kind_of(kind):
    return kind if isinstance(kind, Kind) else KINDS[kind]


def pair(kind, earlier, item, ctx=None):
    """Whether `item` is the item `earlier` was: None, or {tier, by: key|words|match, closeness, score, distance,
    strong, unchanged, why: changed|reworded (tier c only)}."""
    k, ctx = kind_of(kind), ctx or {}
    ke, ki = k.key(earlier), k.key(item)
    if ke and ki and ke == ki:
        closeness, distance = "key", 0
    else:
        where = k.anchor(earlier, item, ctx)
        if where is None:
            return None
        closeness, distance = where
    a, b = readings(k.text(earlier)), readings(k.text(item))
    score = max([similarity(x, y) for x, y in zip(a, b)] or [0.0])
    first = same_words(a[0]) if a else ""
    same = bool(first) and len(first) >= k.min_chars and first == same_words(b[0] if b else "")
    if same:
        score = 1.0
    unchanged = k.rests_on(earlier, item, ctx)
    t = tier(closeness, score, same, unchanged, k.weak)
    if not t:
        return None
    bar = STRONG.get(closeness)
    strong = closeness not in OFFER_ONLY and (
        same or (score >= KEY_FLOOR if closeness == "key" else bar is not None and score >= bar))
    # Tier c says why: what it rested on changed (or is not known to stand), or it reads too differently.
    return {"tier": t, "by": "key" if closeness == "key" else "words" if same else "match", "closeness": closeness,
            "score": round(score, 4), "distance": distance, "unchanged": unchanged, "strong": strong,
            "why": None if t == CARRIED else "changed" if strong else "reworded"}


def match(kind, items, earlier, ctx=None, allow=None):
    """Each of `items` that is one of the `earlier` answered items: {"of": {item index: dict(pair, earlier=index)},
    "orphans": [earlier indexes nothing matched]}. Each earlier item goes to one item at most and each item takes one,
    the best pair first: one that carries before one only offered (a rewording at the same review before the same
    words from another review), then a key, then the same words, then the most alike, then the nearest. `allow(i, j,
    pair)`, when given, may rule a pair out (one the meaning check found to be two different items), so the next best
    pair stands instead."""
    pairs = []
    for i, it in enumerate(items):
        for j, e in enumerate(earlier):
            p = pair(kind, e, it, ctx)
            if p and (allow is None or allow(i, j, p)):
                # A strong pair whose footing is not known (a decision that kept no code) may still carry once the
                # caller knows it (match_findings' `untouched`): it ranks before a pair that is only ever offered.
                pairs.append(((0 if p["tier"] == CARRIED else 1 if p["strong"] else 2,
                               0 if p["by"] == "key" else 1 if p["by"] == "words" else 2, -p["score"], p["distance"],
                               i, j), i, j, p))
    pairs.sort(key=lambda x: x[0])
    of, used = {}, set()
    for _, i, j, p in pairs:
        if i in of or j in used:
            continue
        used.add(j)
        of[i] = dict(p, earlier=j)
    return {"of": of, "orphans": [j for j in range(len(earlier)) if j not in used]}


def fold(kind, items, ctx=None):
    """`items` folded with their repeats, the same thing in other words: groups of indexes in list order, each led by
    its first item. An item joins the first group whose lead it carries from (tier a or b); never a chain of them."""
    groups = []
    for i, it in enumerate(items):
        g = next((g for g in groups if (pair(kind, items[g[0]], it, ctx) or {}).get("tier") == CARRIED), None)
        if g is not None:
            g.append(i)
        else:
            groups.append([i])
    return groups


def answer_of(kind, item, sources, **kw):
    """What answers `item` among another kind's `sources` (the kind's `answers`), or None."""
    k = kind_of(kind)
    return k.answers(item, sources, **kw) if k.answers else None


def cited(text, keys):
    """The keys `text` names, in the order given: an item that names another's durable key is about it (tier a)."""
    return [k for k in keys if k and re.search(r"(?<![\w:])%s(?![\w:])" % re.escape(str(k)), text or "")]


# ------------------------------------------------------------------------------------------------ findings
# A finding's key is its review's ID and a hash of its review, file and title (bin/flow finding_key), so a review that
# runs again and words the same problem differently gives it a new key. A decision keeps what the finding was (`mark`),
# and a later finding is the decided one at the same review and file, lines close together (allowing for code that
# moved), words alike; the decision carries while the code it saw still stands where the finding points.

KEY = re.compile(r"^([A-Z]+)-\d+@[0-9a-f]{4,40}$")
# A merge check's finding (bin/flow merge_key): its review's letters and a hash of its file and title, the same in
# every merge that raises it; an earlier Flow's had the ID and the merge in it (merge:MRG-1@a1b2c3).
MERGE_KEY = re.compile(r"^merge:([A-Z]+)(?:-\d+)?@[0-9a-f]{4,40}$")


def plain_key(key):
    """Whether `key` names a review's finding on the change (BUG-1@a1b2c3) or a merge check's (merge:MRG@a1b2c3), not a
    walk's or one of another branch's review."""
    return bool(KEY.match(str(key or "")) or MERGE_KEY.match(str(key or "")))


def prefix(fid):
    """The review's letters of a finding ID or key: BUG-1@a1b2c3 is BUG, merge:MRG@a1b2c3 is MRG."""
    m = re.match(r"^(?:merge:)?([A-Z]+)(?:-\d+|@|$)", str(fid or ""))
    return m.group(1) if m else None


def review_of(m):
    """The review an item is from, a merge check's without the merge it checked (review-merge@a1b2c3 is review-merge):
    the same finding raised by two merges is from one review."""
    r = m.get("review")
    return re.sub(r"^(review-merge)@\w+$", r"\1", r) if isinstance(r, str) else r


def code_at(lines, line):
    """The code a decision on a finding at `line` saw: that line and CONTEXT either side, trimmed, as
    {line, start, text}. None without a line or a file."""
    if lines is None or not isinstance(line, int) or line < 1 or line > len(lines):
        return None
    start = max(1, line - CONTEXT)
    text = [l.strip()[:LINE_CHARS] for l in lines[start - 1:line + CONTEXT]]
    return {"line": line, "start": start, "text": text} if any(text) else None


def mark(f, lines):
    """What a decision keeps of the finding it was made on, to know the finding again under another key: its review,
    ID, file and line, the review's title and the problem, the title the person read, and the code at its line."""
    problem = f.get("problem") or f.get("failure_scenario") or ""
    line = f.get("line") if isinstance(f.get("line"), int) else None
    out = {"review": f.get("review"), "id": f.get("id"), "file": f.get("file") or None, "line": line,
           "title": f.get("review_title") or f.get("title") or "", "shown": f.get("title") or "",
           "problem": problem[:400], "code": code_at(lines, line)}
    return {k: v for k, v in out.items() if v not in (None, "")}


def where_now(lines, code):
    """Where the decided line is now: each line number at which the code the decision saw stands unchanged."""
    if not code or lines is None:
        return []
    block = code.get("text") or []
    if not block or not any(block):
        return []
    trimmed = [l.strip()[:LINE_CHARS] for l in lines]
    offset = code["line"] - code["start"]
    n = len(block)
    return [i + 1 + offset for i in range(len(trimmed) - n + 1) if trimmed[i:i + n] == block]


def _lines(ctx, m):
    read = ctx.get("read")
    return read(m.get("file")) if read and m.get("file") else None


def finding_anchor(e, f, ctx):
    """The same review (else the same review letters) and file, and lines within WINDOW, counting where the decided
    code moved to: near within NEAR lines, far up to WINDOW, loose when one side names no line. Another review (another
    source) at the same file within NEAR lines is `cross`: offered at most, never carried (OFFER_ONLY)."""
    if e.get("review") and f.get("review"):
        same_review = review_of(e) == review_of(f)
    else:
        same_review = prefix(e.get("id")) == prefix(f.get("id"))
    if (e.get("file") or None) != (f.get("file") or None):
        return None
    line = f.get("line") if isinstance(f.get("line"), int) else None
    then = e.get("line") if isinstance(e.get("line"), int) else None
    if line and then:
        moved = where_now(_lines(ctx, f), e.get("code"))
        distance = min([abs(line - then)] + [abs(line - m) for m in moved])
        if not same_review:
            return ("cross", distance) if distance <= NEAR and e.get("file") else None
        return None if distance > WINDOW else ("near" if distance <= NEAR else "far", distance)
    if not same_review:
        return None
    return ("far", 0) if not line and not then else ("loose", WINDOW)


def finding_code_unchanged(e, f, ctx):
    """Whether the code the decision saw still stands where `f` points: None when the decision kept none."""
    if not e.get("code"):
        return None
    moved = where_now(_lines(ctx, f), e["code"])
    line = f.get("line") if isinstance(f.get("line"), int) else None
    return any(abs(m - line) <= WINDOW for m in moved) if line else bool(moved)


# A review's finding on the change, and a merge check's (merge:MRG@…, its review review-merge whichever merge raised it).
register("finding",
         # The review's title and problem, the review's title, and the title the person read.
         text=lambda m: ["%s %s" % (m.get("title") or "", m.get("problem") or ""), m.get("title") or "",
                         m.get("shown") or m.get("title") or ""],
         # A finding's key changes with its words: it is no durable key.
         key=lambda m: None, anchor=finding_anchor, rests_on=finding_code_unchanged)


def match_findings(findings, earlier, read, untouched=None):
    """{key of a finding: {"earlier": the earlier entry, "tier", "why", "unchanged": bool or None, "similar"}} for
    each of `findings` ({key, review, id, file, line, title, ...}) that is one of the `earlier` decided findings
    ({key, mark, ...}). `read(file)` gives a file's lines now, or None; `untouched(finding, entry)` says, for a
    decision that kept no code, whether the file is untouched since it was made."""
    now = [mark(f, None) for f in findings]
    m = match("finding", now, [e.get("mark") or {} for e in earlier], {"read": read})
    out = {}
    for i, p in m["of"].items():
        f, e = findings[i], earlier[p["earlier"]]
        unchanged = p["unchanged"]
        if unchanged is None and not f.get("file") and not (e.get("mark") or {}).get("file"):
            # About no file (the change as a whole, a failing test): no code it rested on to change, so its words are
            # what was decided, and they are compared already.
            unchanged = True
        elif unchanged is None and untouched is not None:
            unchanged = bool(untouched(f, e))
        t = CARRIED if p["strong"] and unchanged is True else EARLIER
        out[f["key"]] = {"earlier": e, "unchanged": unchanged, "similar": p["score"], "tier": t,
                         "why": None if t == CARRIED else "changed" if unchanged is False or p["strong"] else "reworded"}
    return out


# ------------------------------------------------------------------------------------------------ walkthrough choices
# A risk to decide ({id, title, key: risk:RK1, since}) and a point worth raising ({id, title}), and the record's
# answers to them ({id, kind, title, chosen, subject, at}).

CHOICE_REF = re.compile(r"^(?:[\w.-]+:)?([^:\s`]+):(\d+)")
# How alike a choice's title and a finding's title (or its problem) must be for the choice to go under the finding
# before the same-decisions pass answers, when it names neither the finding's key nor code near it: the loose bar (no
# anchor in common but the change), for the best finding only, and only one finding scoring that best
# (lib/flowattention.py place_choices).
CHOICE_SIMILAR = SIMILAR_LOOSE
# How far from a finding's line a choice's code reference may point and still be about it.
CHOICE_LINES = 3


def choice_ref(c):
    """(file, line) of the code a walkthrough choice names (`path:line`, `repo:path:line`), or None."""
    m = CHOICE_REF.match(str(c.get("ref") or "").strip("` "))
    return (m.group(1), int(m.group(2))) if m else None


def same_path(a, b):
    """Whether two paths name one file, one of them maybe given from deeper in the tree."""
    a, b = str(a or ""), str(b or "")
    return bool(a and b) and (a == b or a.endswith("/" + b) or b.endswith("/" + a))


def choice_finding(c, findings, **kw):
    """The finding a walkthrough choice (a risk to decide, a point worth raising) is linked to, among `findings` ({key,
    title, problem, file, line}), or None: the finding whose key the choice names, else the one at the code it names
    (the same line, else the nearest within CHOICE_LINES of the same file): the links only. Two that read alike are
    placed by lib/flowattention.py place_choices, at once by their words and then by the same-decisions pass."""
    said = " ".join(str(c.get(k) or "") for k in ("title", "detail", "body"))
    named = cited(said, [f.get("key") for f in findings])
    if named:
        return next(f for f in findings if f.get("key") == named[0])
    ref = choice_ref(c)
    if ref:
        near = sorted([f for f in findings if same_path(f.get("file"), ref[0]) and isinstance(f.get("line"), int)
                       and abs(f["line"] - ref[1]) <= CHOICE_LINES], key=lambda f: abs(f["line"] - ref[1]))
        if near:
            return near[0]
    return None


# A risk's key is risk:RK1 and a point worth raising's raise:RP1 (the walkthrough-doc skill keeps them); an answer
# names the one it answered in its subject. A point from a page before its keys has none, and is known by its words.
# Either one that restates a finding is about that finding (`answers`: choice_finding).
register("risk", text=lambda x: x.get("title"), key=lambda x: x.get("key") or x.get("subject"), answers=choice_finding)
register("raise", text=lambda x: x.get("title"), key=lambda x: x.get("key") or x.get("subject"),
         answers=choice_finding)


def choice_anchor(e, x, ctx):
    """A risk and a point worth raising side by side: near when both name code within CHOICE_LINES lines of one file,
    else far, so the words must be alike well past an offer for one to fold under the other."""
    a, b = choice_ref(e), choice_ref(x)
    if a and b and same_path(a[0], b[0]) and abs(a[1] - b[1]) <= CHOICE_LINES:
        return ("near", abs(a[1] - b[1]))
    return ("far", 0)


# The walkthrough's risks and points worth raising as one list, to fold a point that restates a risk under it.
register("choice", text=lambda x: [x.get("title") or "", "%s %s" % (x.get("title") or "", x.get("detail") or "")],
         key=lambda x: None, anchor=choice_anchor)


def problem_anchor(e, x, ctx):
    """A fault the walkthrough states beside another one, a risk or a point: near when any code the two name is within
    CHOICE_LINES lines in one file, else only the kind is in common, so only the same words are the same problem."""
    near = [w for a in e.get("refs") or [] for b in x.get("refs") or []
            for w in [choice_anchor({"ref": a}, {"ref": b}, ctx)] if w[0] == "near"]
    return min(near, key=lambda w: w[1]) if near else ("kind", 0)


# Two problems the person is asked about on their own, at least one a fault (lib/flowattention.py fold_problems). Two
# faults of one screen read much alike and are still two ("archived orders", "cancelled orders"), so words fold them only
# at one place, or when they are the same, and never when a number or a negation differs; the same-decisions pass tells
# the rest.
register("problem", text=KINDS["choice"].text, key=lambda x: None, anchor=problem_anchor,
         rests_on=lambda e, x, ctx: not says_other(e.get("title"), x.get("title")))


CHOICE_ANSWER = re.compile(r"^(Risk|Raise): ")


def choice_answers(decisions):
    """The record's answers to the walkthrough's choices ("Risk: …", "Raise: …"), oldest first; one answered again
    counts once, the newer answer standing. An answer another item's row gave for a choice it also covers (`covers`,
    lib/flowattention.py fold_problems) is one of them. Only a newer answer to the choice takes its answer away: one
    that a decision on no choice replaced, or that lost a conflict (`lost_to`), still answers it (`replaced`), so it is
    not asked again. `then` is what the choice said beyond its title when it was answered (a risk's detail, kept as the
    decision's quote), when known."""
    by_id = {d.get("id"): d for d in decisions}
    newer = {d["supersedes"]: d for d in decisions if d.get("supersedes")}
    out = []
    for d in decisions:
        if d.get("chosen") is None:
            continue
        q = str(d.get("question") or d.get("title") or "")
        m = CHOICE_ANSWER.match(q)
        subject = d.get("subject") if d.get("subject") not in (None, "", d.get("id")) else None
        quote = (d.get("from") or {}).get("quote") if isinstance(d.get("from"), dict) else None
        given = [(m.group(1).lower(), q[m.end():], subject, quote)] if m else []
        given += [(str(c.get("id")).split(":")[0], str(c.get("title") or ""), c["id"], None)
                  for c in d.get("covers") or [] if str(c.get("id") or "").startswith(("risk:", "raise:"))]
        by = by_id.get(d.get("superseded_by")) or newer.get(d.get("id"))
        if (by is None and d.get("superseded_by")) or (
                by is not None and not d.get("lost_to") and CHOICE_ANSWER.match(str(by.get("question") or ""))):
            continue
        for kind, title, key, then in given:
            a = {"id": d.get("id"), "kind": kind, "title": title, "chosen": d.get("chosen"), "subject": key,
                 "at": d.get("at"), "then": then if isinstance(then, str) and then else None}
            if by is not None:
                a["replaced"] = True
            out = [x for x in out if not (x["kind"] == kind and ((key and x["subject"] == key)
                                                                 or same_words(x["title"]) == same_words(title)))]
            out.append(a)
    return out


def stamp(at):
    return str(at or "")[:19]


def meaning_ask(answer, card):
    """What the meaning check (skills/same-meaning, kind `choice`) is asked about a choice paired in other words with an
    earlier answer: the choice as it read then and the answer given, against the choice as it reads now, under the
    pair's key (lib/flowmeaning.py pair_key): {key, kind, was, now}."""
    import flowmeaning
    was = {"words": str(answer.get("title") or ""), "answer": str(answer.get("chosen") or "")}
    if answer.get("then"):
        was["why"] = str(answer["then"])
    now = {"words": str(card.get("title") or "")}
    if card.get("detail"):
        now["why"] = str(card["detail"])
    return {"key": flowmeaning.pair_key(was, now), "kind": "choice", "was": was, "now": now}


def choice_standing(cards, decisions, meaning=None):
    """Each walkthrough choice against the answers the record holds: {"cards": {id: {"carried": answer, "by":
    key|words|meaning} | {"earlier": answer, "change"?: phrase, "meaning"?: ask, "isNew"?} | {"isNew": True} | {}},
    "orphans": [answers nothing matches]}. New: the page first asked it after the person first answered its choices, and
    no answer is about it. The status adds `under` to a card that restates a finding or a risk (lib/flowattention.py
    place_choices, bin/flow fold_choices).

    A pair that does not carry by key or words (tier c: other words, or a key reused for other words) goes to the
    meaning check, whose verdicts are `meaning` ({key: verdict}, lib/flowmeaning.py cache): the same meaning carries
    the answer silently (by "meaning"); a changed one is asked again with what changed (`change`); a different item is
    no pair at all, so the next best pair stands, or the card is new or open and the answer an orphan. A pair with no
    verdict yet carries `meaning`, what to ask ({key, kind, was, now}); one whose check failed lately is asked again."""
    import flowmeaning
    answers = choice_answers(decisions)
    kept = meaning or {}
    out, used = {}, set()
    times = [stamp(d.get("at")) for d in decisions if CHOICE_ANSWER.match(str(d.get("question") or ""))
             and d.get("chosen") is not None and d.get("at")]
    first = min(times) if times else None
    fresh = lambda c: bool(first and c.get("since") and stamp(c["since"]) > first)  # noqa: E731

    def verdict(card, answer):
        ask = meaning_ask(answer, card)
        v = kept.get(ask["key"])
        return ask, (v if flowmeaning.usable(v) else None)

    for kind in ("risk", "raise"):
        mine = [c for c in cards if c.get("kind") == kind]
        theirs = [a for a in answers if a["kind"] == kind]
        m = match(kind, mine, theirs,
                  allow=lambda i, j, p: p["tier"] == CARRIED or not (verdict(mine[i], theirs[j])[1] or {}).get("other"))
        for i, p in m["of"].items():
            a = theirs[p["earlier"]]
            used.add(a["id"])
            if p["tier"] == CARRIED:
                out[mine[i]["id"]] = {"carried": a, "by": p["by"]}
                continue
            ask, v = verdict(mine[i], a)
            if v is None:
                # `isNew`: what it is if the check finds it another item.
                out[mine[i]["id"]] = dict({"earlier": a, "meaning": ask}, **({"isNew": True} if fresh(mine[i]) else {}))
            elif v.get("same"):
                out[mine[i]["id"]] = {"carried": a, "by": "meaning"}
            elif v.get("change"):
                out[mine[i]["id"]] = {"earlier": a, "change": v["change"]}
            else:
                out[mine[i]["id"]] = {"earlier": a}
    for c in cards:
        if c["id"] not in out:
            out[c["id"]] = {"isNew": True} if fresh(c) else {}
    return {"cards": out, "orphans": [a for a in answers if a["id"] not in used and not a.get("replaced")]}


def meaning_asks(standing):
    """The meaning checks a choice_standing waits on: [{key, kind, was, now}], each once."""
    cards = (standing or {}).get("cards") or {}
    return list({s["meaning"]["key"]: s["meaning"] for s in cards.values()
                 if isinstance(s, dict) and isinstance(s.get("meaning"), dict)}.values())


# ------------------------------------------------------------------------------------------------ decisions
# A decision is the same one asked again when its subject is the earlier one's (the record's newest-wins, tier a) or
# its question has the same words (tier b, at least 8 characters). A question in other words is a new decision: only
# the conflict check's `replaces` (skills/check-decision) says it answers an earlier one again, so there is no tier c.

register("decision", text=lambda d: d.get("question") or "",
         key=lambda d: d.get("subject") if d.get("subject") not in (None, "", d.get("id")) else None,
         weak=False, min_chars=8)


# ------------------------------------------------------------------------------------------------ plan review findings
# A plan review's finding is answered by a decision on the change's record when it names that decision's id (tier a,
# by key), or when it names the plan's criteria (its anchor) and each has a decision about it made since the plan was
# approved (what the plan rested on changed by a decision). bin/flow plan_review_syncs checks a reviewer's own
# `answered_by` citation first: that is validating a citation, not matching.

def plan_finding_answer(f, decisions, since=""):
    """(the decision that answers plan review finding `f`, "cited" | "criteria"), or None."""
    text = " ".join(str(f.get(k) or "") for k in ("title", "problem", "consequence", "suggestion"))
    named = cited(text, [d.get("id") for d in decisions])
    if named:
        return next(d for d in decisions if d.get("id") == named[-1]), "cited"
    criteria = [str(c) for c in f.get("criteria") or [] if c] if isinstance(f.get("criteria"), list) else []
    made = [next((d for d in reversed(decisions) if c in map(str, d.get("about") or [])
                  and str(d.get("at") or "") >= (since or "")), None) for c in criteria]
    if criteria and all(made):
        return made[-1], "criteria"
    return None


def plan_criteria(f):
    """The plan's criteria a plan review finding (or an open plan question) names: ["A1", "A2"]."""
    given = f.get("criteria") if isinstance(f.get("criteria"), list) else f.get("about") \
        if isinstance(f.get("about"), list) else []
    return [str(c) for c in given if c]


def plan_anchor(e, f, ctx):
    """Where a plan review finding is in the plan: the criteria it names. Overlapping criteria are the same spot (near);
    neither naming any, only the kind is in common; one naming none, loose; criteria apart, never the same finding."""
    a, b = set(plan_criteria(e)), set(plan_criteria(f))
    if a and b:
        return ("near", 0) if a & b else None
    return ("kind", 0) if not a and not b else ("loose", 0)


def plan_text_unchanged(e, f, ctx):
    """Whether the plan text an earlier answer rested on still reads the same: the criteria the earlier finding named,
    in the plan the review of its round read (ctx `plan_at(round)`, {criterion id: text}, None when that round's plan
    was not kept) against the plan now (ctx `plan_now`). None when that is not known; True for a finding that names no
    criteria (its own words are what was answered), and within one round (ctx `fold`)."""
    if ctx.get("fold"):
        return True
    named = plan_criteria(e)
    if not named:
        return True
    then = ctx["plan_at"](e.get("round")) if ctx.get("plan_at") else None
    now = ctx.get("plan_now")
    if then is None or now is None:
        return None
    return all(same_words(then.get(c)) == same_words(now.get(c)) for c in named)


register("plan_finding", text=lambda f: " ".join(str(f.get(k) or "") for k in ("title", "problem")),
         key=lambda f: f.get("id"), anchor=plan_anchor, rests_on=plan_text_unchanged, answers=plan_finding_answer)

# An open question of the plan (plan.md open_decisions with no answer: {id: Q1, question, about?}) and a plan review
# finding that asks the same thing: the finding goes under the question, whose answer settles both. The anchor is the
# criteria either names; the words are the finding's title against the question. A finding is never a question's
# answer; it goes under the question only when it asks the same (the `question_finding` kind below, tier b: the
# question stays open and asked, the finding shown with it), never on words merely alike (tier c), since it then leaves
# the findings to answer.
# What a question is `about` (the criteria its answer decides) never places it: several questions of one plan shape the
# same behaviour, each its own, so sharing one is no sign that two ask the same.
def question_anchor(e, x, ctx):
    """An open question against what was answered: `loose` for a decision of its own about the plan's criteria (ctx
    `decided`, question_answer), else only the kind in common (the same words, or an offer)."""
    return ("loose" if ctx.get("decided") else "kind", 0)


register("question", text=lambda x: x.get("question") or x.get("title") or "",
         key=lambda x: x.get("id") if re.match(r"^Q\d+$", str(x.get("id") or "")) else None, anchor=question_anchor)


def question_finding_anchor(e, x, ctx):
    """A plan review finding against an open question: `loose` (the words alike well past an offer: SIMILAR_LOOSE),
    never the bare kind, whatever criteria either names."""
    return ("loose", 0)


# A plan review finding that asks what an open question asks (plan_findings_standing `asks`). It leaves the findings to
# answer, so only a carry places it (tier a or b): words alike past the anchor's bar that say no other number or
# negation; anything weaker stays asked on its own.
register("question_finding", text=KINDS["question"].text, key=lambda x: None, anchor=question_finding_anchor,
         rests_on=lambda e, x, ctx: not says_other(KINDS["question"].text(e), KINDS["question"].text(x)))


def plan_findings_standing(findings, earlier, questions=(), plan_at=None, plan_now=None, skip=()):
    """A plan review round's open findings against what the person answered before and what the plan still asks:
    - folded: {finding id: the id of the finding it repeats}, within the round (`fold`, the same test as a carry);
    - asks: {finding id: open question id} for one that asks what an open plan question asks;
    - earlier: {finding id: dict(the earlier answer, tier, why, by)} for each of the rest that is one answered in an
      earlier round (`earlier`: {id, round, title, problem, criteria, outcome, text}, newest first), by its id (a) or
      its words at the criteria it names (b), carried while the plan text it cited reads the same; else (c) offered.
    Findings in `skip` (answered this round) take no earlier answer. Deterministic, from what is given: no file, no
    model."""
    items = [f for f in findings if isinstance(f, dict) and f.get("id")]
    folded = {}
    for g in fold("plan_finding", items, {"fold": True}):
        for i in g[1:]:
            folded[items[i]["id"]] = items[g[0]]["id"]
    rest = [f for f in items if f["id"] not in folded]
    asks = {}
    qs = [q for q in questions if isinstance(q, dict) and q.get("id") and q.get("question")]
    for f in rest if qs else []:
        # Several findings may ask what one question asks: each goes under its closest question. Only one that asks
        # the same (tier b or a): a finding placed under a question leaves the findings to answer, so a merely alike
        # one (tier c) stays asked on its own.
        pairs = [(p["score"], q["id"]) for q in qs for p in [pair("question_finding", q, dict(f, question=None))]
                 if p and p["tier"] == CARRIED]
        if pairs:
            asks[f["id"]] = max(pairs, key=lambda x: x[0])[1]
    rest = [f for f in rest if f["id"] not in asks and f["id"] not in skip]
    out = {}
    if earlier:
        ctx = {"plan_at": plan_at, "plan_now": plan_now}
        for i, p in match("plan_finding", rest, earlier, ctx)["of"].items():
            e = earlier[p["earlier"]]
            out[rest[i]["id"]] = dict(e, tier=p["tier"], why=p["why"], by=p["by"], unchanged=p["unchanged"])
    return {"folded": folded, "asks": asks, "earlier": out}


# ------------------------------------------------------------------------------------------------ your step
# A test the pass could not finish waits on the person (lib/flowscenarios.py your_step), and what blocks it is one
# thing the person can give or do: a login for a service, a test inbox, a code from their phone. Several tests blocked
# by the same thing are one ask (design.md section 19, Your step): the person gives the login once, and every test it
# blocked runs again. The blocker is read from the pass's note as app/src/shared/step.ts blockerOf reads it (kept in
# step with it): its kind, and for a login the service it is for. Its key is that (`login:acme`, `inbox`), so tests
# with the same key fold (tier a); a blocker with no key (another reason) folds only on the same words, and a
# judgement never does: each is the person's own look at one thing.

STEP_FLOW = re.compile(
    r"\bflow stack (?:reset|restart|up)\b|\breset (?:the|its|this|your) (?:slot|stack|data(?:base)?|instance)\b"
    r"|\b(?:without|no|needs?|may not|not allowed to|can't|cannot) (?:a )?(?:slot )?reset\b"
    r"|\bseed(?:ed)? (?:the )?(?:data|database)\b"
    r"|\bcreate (?:an? |the |another )?(?:account|user|organi[sz]ation|org|admin)\b", re.I)
STEP_PERSON = re.compile(
    r"\b(?:phone|sms|text message|authenticator|2fa|two-factor|hardware|security key|yubikey|passkey|device"
    r"|your own|their own|own (?:inbox|account|phone|email|login)|real (?:account|provider|inbox|email)|judge|decide"
    r"|looks right to you)\b", re.I)
STEP_CODE = re.compile(r"\b(?:phone|sms|text message|authenticator|2fa|two-factor|one-time (?:code|password)|otp"
                       r"|verification code)\b", re.I)
STEP_DEVICE = re.compile(r"\b(?:hardware|security key|yubikey|passkey|device)\b", re.I)
STEP_INBOX = re.compile(r"\b(?:inbox|e-?mail(?:s|ed)?|mailbox)\b", re.I)
STEP_LOGIN = re.compile(r"\b(?:sign(?:ed)?[ -]?in|log(?:ged)?[ -]?in|login|account|credentials?|api key|secret key"
                        r"|test key|token|password)\b", re.I)
STEP_JUDGE = re.compile(r"\b(?:judge|decide|looks? right|by eye|visual(?:ly)?|how it (?:looks|feels))\b", re.I)
NOT_A_NAME = re.compile(r"^(?:a|an|the|no|your|their|own|real|test|admin|user|this|that|its|his|her|my|new|another|any"
                        r"|one|only|which|it)$", re.I)
SERVICE_FOR = re.compile(r"\b(?:login|account|key|credentials|sign[- ]in|access)\s+(?:for|to|on)\s+(?:the\s+)?"
                         r"([A-Z][\w.-]*(?:['\u2019]s)?(?:\s+(?:test mode|sandbox|staging))?)")
SERVICE_BEFORE = re.compile(r"\b(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:account|login|sandbox|dashboard)\b", re.I)


def step_service(text):
    """The service a login is for ("Acme's test mode", "staging"), or None: step.ts serviceOf."""
    m = SERVICE_FOR.search(text or "")
    if m and not NOT_A_NAME.match(m.group(1)):
        return m.group(1)
    for m in SERVICE_BEFORE.finditer(text or ""):
        if not NOT_A_NAME.match(m.group(1)):
            return m.group(1)
    return None


def step_blocker(sc):
    """What blocks a scenario waiting on the person, as {kind, service, key}: kind one of signin, details, flow, code,
    device, inbox, login, judge, other (step.ts blockerOf, and triedBlocker for one Flow could not run); `key` what folds it with
    others blocked by the same thing, None when nothing but the same words does."""
    import flowscenarios
    asked = flowscenarios.asks(sc)
    if asked:
        # The pass said what it needs (a sign-in on this computer, a secret, a project): the same ask is one step.
        kind = "signin" if asked.get("sign_in") else "login" if asked.get("secret") else "details"
        return {"kind": kind, "service": asked.get("service"), "key": ":".join(
            [kind, same_words(asked.get("service") or "")] + sorted(d["id"] for d in asked["details"]))}
    note = str(sc.get("note") or sc.get("why") or "")
    buildable = bool(sc.get("buildable"))
    tried = sc.get("result") == "untestable"
    kind, service = "other", None
    if STEP_FLOW.search(note) and not STEP_PERSON.search(note):
        kind = "other" if tried else "flow"
    elif not buildable and STEP_CODE.search(note):
        kind = "code"
    elif not buildable and STEP_DEVICE.search(note):
        kind = "device"
    elif STEP_INBOX.search(note):
        kind = "inbox"
    elif STEP_LOGIN.search(note):
        kind, service = "login", step_service(note)
    elif not buildable and STEP_JUDGE.search(note):
        kind = "judge"
    # The service by its name alone: "Acme's test mode", "the Acme sandbox" and "Acme" are one login to give.
    name = same_words(re.sub(r"['\u2019]s\b", "", service)).split()[0] if service and same_words(service) else None
    key = None if kind in ("other", "judge") else "%s:%s" % (kind, name) if name else kind
    return {"kind": kind, "service": service, "key": key}


def step_anchor(e, x, ctx):
    """Two blocked tests can be one ask only when the same kind of thing blocks them, and never a judgement."""
    if e["blocker"]["kind"] != x["blocker"]["kind"] or x["blocker"]["kind"] == "judge":
        return None
    return ("kind", 0)


register("step",
         # Keyed: the key is what the person gives (the same login); otherwise the note's own reason, word for word.
         text=lambda s: s["blocker"]["key"] or str(s.get("note") or s.get("why") or ""),
         key=lambda s: s["blocker"]["key"], anchor=step_anchor)


def step_groups(scenarios):
    """The scenarios waiting on the person folded by what blocks them: [{key, kind, service, scenarios: [ids]}] in the
    order of each group's first scenario. A scenario no other shares a blocker with is a group of one."""
    items = [dict(sc, blocker=step_blocker(sc)) for sc in scenarios if isinstance(sc, dict) and sc.get("id")]
    out = []
    for g in fold("step", items):
        lead = items[g[0]]["blocker"]
        out.append({"key": lead["key"], "kind": lead["kind"], "service": lead["service"],
                    "scenarios": [str(items[i]["id"]) for i in g]})
    return out


# ------------------------------------------------------------------------------------------------ PR threads
# A reviewer's thread on the person's own PR ({key, file, line, said}) is a finding the person already decided when it
# is at the decided finding's spot (the same file, within NEAR lines, counting where the decided code moved to) and
# says what the finding said. The earlier items are the decisions' marks (`mark`); the decision carries while the code
# it saw still stands where the thread points. Only the place and the words: never the thread's ids.

FENCE = re.compile(r"```.*?(?:```|\Z)", re.S)


def thread_said(body):
    """What a reviewer's comment says, as compared: its words outside code blocks (a suggestion is code, not words)."""
    return " ".join(FENCE.sub(" ", str(body or "")).split())


def thread_text(x):
    """A thread's comment (whole, then its first sentence, aligned with a decided finding's readings), or a decided
    finding's own readings."""
    if "said" in x:
        said = thread_said(x.get("said"))
        first = re.split(r"(?<=[.!?])\s+", said)[0] if said else ""
        return [said, first, first]
    return KINDS["finding"].text(x)


def same_file(a, b):
    """Whether two paths name one file: the same path, or one in a linked repository (`<repo>:path`) and its path."""
    a, b = str(a or ""), str(b or "")
    return bool(a and b) and (a == b or a.endswith(":" + b) or b.endswith(":" + a))


def thread_anchor(e, x, ctx):
    """The same file, both with a line, within NEAR lines of the decided line or of where its code moved to."""
    if not same_file(e.get("file"), x.get("file")):
        return None
    line = x.get("line") if isinstance(x.get("line"), int) else None
    then = e.get("line") if isinstance(e.get("line"), int) else None
    if not line or not then:
        return None
    moved = where_now(_lines(ctx, x), e.get("code"))
    distance = min([abs(line - then)] + [abs(line - m) for m in moved])
    return ("near", distance) if distance <= NEAR else None


register("thread", text=thread_text, key=lambda x: x.get("key") if "said" in x else None, anchor=thread_anchor,
         rests_on=lambda e, x, ctx: finding_code_unchanged(e, x, ctx))


def match_threads(threads, earlier, read):
    """{key of a thread: {"earlier": the earlier entry, "tier", "why", "unchanged", "similar"}} for each of `threads`
    ({key, file, line, said}) that restates one of the `earlier` decided findings ({key, mark, ...}). Tier `carried`:
    the words alike enough for the spot and the code the decision saw still there; `earlier`: offered beside the
    thread, which stays the person's to answer. `read(file)` gives a file's lines now, or None."""
    m = match("thread", threads, [e.get("mark") or {} for e in earlier], {"read": read})
    return {threads[i]["key"]: {"earlier": earlier[p["earlier"]], "tier": p["tier"], "why": p["why"],
                                "unchanged": p["unchanged"], "similar": p["score"]} for i, p in m["of"].items()}


def thread_seen(lines, line):
    """What a proposal for a thread at `line` was drafted on: the code there (code_at), or None without a line."""
    return code_at(lines, line) if isinstance(line, int) else None


def thread_code_stands(lines, code, line=None):
    """Whether the code a proposal was drafted on still stands at the thread's line (or where it was), within WINDOW:
    True, False, or None when that is not known (no code kept, the file unreadable)."""
    if not code or lines is None:
        return None
    moved = where_now(lines, code)
    refs = [r for r in (line, code.get("line")) if isinstance(r, int)]
    return any(abs(m - r) <= WINDOW for m in moved for r in refs) if refs else bool(moved)


# ------------------------------------------------------------------------------------------------ what the card answered
# Every answer the person gave on one card, as one list the kinds below are matched against (bin/flow card_answers
# builds it from local files, never a model): {kind: decision | finding | risk | raise | plan_finding | question |
# draft | conflict, id, question (what was asked or proposed), answer (what they said), about: [ids], at, how:
# decided | accepted | dismissed | pending}. `how` is what the person did: decided it (or it was decided with them),
# recorded a draft (accepted), said Not now to one (dismissed), or it still waits in another conversation (pending).

NUMBER = re.compile(r"\d+")
NEGATION = frozenset("not no never without none nothing cannot cant dont doesnt isnt wont shouldnt mustnt".split())


def says_other(a, b):
    """Whether two wordings that share their words still say different things: other numbers ("kept 30 days", "kept 90
    days"), or one negates what the other says ("sent" and "not sent")."""
    na, nb = set(NUMBER.findall(str(a or ""))), set(NUMBER.findall(str(b or "")))
    if (na or nb) and na != nb:
        return True
    ga, gb = set(same_words(a).split()) & NEGATION, set(same_words(b).split()) & NEGATION
    return bool(ga) != bool(gb)


def answer_text(x):
    """What an answer on the card says, as compared: the question and what was chosen (or the item and its answer)."""
    return " ".join(str(x.get(k) or "") for k in ("question", "answer")).strip()


# ------------------------------------------------------------------------------------------------ drafts
# A proposal drafted from a conversation (skills/draft-record, skills/draft-build): a decision, a finding, evidence,
# something for the pull request, a change in the plan, a build card. It is the same as something the person already
# answered when it is the same kind of thing (a decision and a change in the plan are one family), says no other
# number or negation, and its words are alike: about the same behaviour (near), else anywhere on the card (loose).
# Before a proposal is shown (lib/flowdraft.py standing): one the person said Not now to never comes back, in any
# words (tier b or c); one they recorded or decided comes back only in other words that add something (tier c), with
# "You decided this already: <answer>"; tier b of it is dropped.

DRAFT_FAMILY = {"decision": "decision", "plan_change": "decision", "finding": "finding", "evidence": "evidence",
                "pull_request": "pull_request", "build": "build"}


def _said(question, chosen):
    """What a decision says: its answer when that has words of its own, else the question with it ("Accept it")."""
    return str(chosen or "") if len(words(chosen)) >= 2 else "%s %s" % (question or "", chosen or "")


def draft_text(x):
    """A proposal's words, or an answer's: what it says, in the family's terms."""
    k = x.get("kind")
    if "answer" in x:
        return _said(x.get("question"), x.get("answer"))
    if k == "decision":
        return _said(x.get("question"), x.get("chosen"))
    if k == "plan_change":
        return x.get("summary") or ""
    if k == "finding":
        return x.get("title") or ""
    if k == "evidence":
        return x.get("shows") or ""
    if k == "pull_request":
        return x.get("body") or ""
    if k == "build":
        return "%s %s" % (x.get("title") or "", x.get("notes") or "")
    return ""


def draft_family(x):
    """The family a proposal or an answer is in: a kept or dismissed proposal's own kind's; any other answer the
    person gave is a decision's, but a finding's."""
    if x.get("kind") == "draft":
        return DRAFT_FAMILY.get(x.get("draft"))
    return DRAFT_FAMILY.get(x.get("kind"), "decision")


def draft_anchor(e, x, ctx):
    if x.get("kind") == "update_base" or x.get("draft") == "update_base" or e.get("draft") == "update_base":
        return None  # asked for in the person's own words each time: never a repeat of an earlier ask
    if not draft_family(x) or draft_family(e) != draft_family(x) or says_other(draft_text(e), draft_text(x)):
        return None
    if x.get("supersedes") and x["supersedes"] == e.get("id"):
        return None  # it changes that decision on purpose
    a, b = set(e.get("about") or []), set(x.get("about") or [])
    if draft_family(x) == "evidence" and not a & b:
        return None
    return ("near", 0) if a & b else ("loose", 0)


# A proposal adds something when it has more meaning words the earlier answer lacks than one, or than a quarter of its
# own in a longer one ("retained" for "kept" is a rewording; "admins and owners" for "admins" is not).
ADDS_MOST = 1
ADDS_SHARE = 0.25


def adds_nothing(e, x, ctx):
    """What an answer rests on, for a proposal: its own words. True while the proposal adds nothing to them."""
    mine = set(words(draft_text(x)))
    new = mine - set(words(draft_text(e)))
    return len(new) <= max(ADDS_MOST, ADDS_SHARE * len(mine))


register("draft", text=draft_text, key=lambda x: None, anchor=draft_anchor, rests_on=adds_nothing)


def draft_standing(proposals, answers):
    """Each proposal against what the person answered on the card ({kind, id, question, answer, about, how, draft?}):
    [None (show it) | {"drop": why} | {"decided": the answer}], in the proposals' order. Dropped: the same as one they
    said Not now to, or one still waiting in another conversation, in any words that add nothing (why `dismissed`,
    `pending`), or the same as one they decided or recorded (`answered`). Shown with `decided`: alike one they decided,
    adding something. A proposal that repeats one before it in the same list is dropped too (`repeat`)."""
    out = []
    for p in proposals:
        verdict, best = None, None
        for a in answers:
            pr = pair("draft", a, p)
            if not pr:
                continue
            how = a.get("how")
            if pr["unchanged"] is True and how in ("dismissed", "pending"):
                verdict = {"drop": how}
                break
            if pr["tier"] == CARRIED:
                verdict = {"drop": "answered"}
                break
            if how not in ("dismissed", "pending") and (best is None or pr["score"] > best[0]):
                best = (pr["score"], a)
        if verdict is None and best is not None:
            a = best[1]
            verdict = {"decided": {"id": a.get("id"), "answer": a.get("answer") or "",
                                   "question": a.get("question") or "", "kind": a.get("kind")}}
        out.append(verdict)
    for g in fold("draft", list(proposals)):
        for i in g[1:]:
            out[i] = out[i] or {"drop": "repeat"}
    return out


# ------------------------------------------------------------------------------------------------ decision conflicts
# A conflict the conflict check found between two decisions (skills/check-decision): {decision, with, why, sides,
# keys}. Its key is the unordered pair, so the same conflict named from both sides, or by two checks in other words, is
# one (tier a). Two conflicts sharing a side and saying the same thing in the same words (the same contradiction
# reported for several decisions) fold into one; alike words are not enough (another contradiction with that side). A conflict the person settled ("Keep both", or one side wins) is the earlier item; it
# carries while both decisions say what they said then (`keys`, flowrecord decision_key), and is raised again once
# either changed.

def conflict_key(c):
    sides = [str(c.get("decision") or ""), str(c.get("with") or "")]
    return "|".join(sorted(sides)) if all(sides) else None


def conflict_anchor(e, x, ctx):
    """Two conflicts sharing a side are the same one only in the same words (`kind`: no bar but the same words):
    different contradictions with one decision are each their own, never folded on words merely alike."""
    a = {e.get("decision"), e.get("with")} - {None}
    b = {x.get("decision"), x.get("with")} - {None}
    return ("kind", 0) if a & b else None


def conflict_unchanged(e, x, ctx):
    """Within one list (fold), True. Against a settled conflict, whether both its decisions still say what they said
    then (ctx `keys`: {decision id: its key now}; a side from another card counts as unchanged)."""
    if ctx.get("fold"):
        return True
    then, now_ = e.get("keys") or {}, ctx.get("keys") or {}
    if not then:
        return None
    return all(now_.get(i, k) == k for i, k in then.items())


register("conflict",
         # Why it conflicts: what folds two pairs sharing a side (their sides' words always share that side's, so they
         # say nothing). The same pair is its key; what it rests on is both sides' words (`keys`).
         text=lambda c: c.get("why") or "", key=conflict_key, anchor=conflict_anchor,
         rests_on=conflict_unchanged, weak=False)


def conflict_groups(conflicts):
    """Standing conflicts ({decision, with, why, sides}) folded: the same pair from both sides, and the same
    contradiction reported against several decisions sharing a side. Groups of indexes, each led by its first."""
    return fold("conflict", list(conflicts), {"fold": True})


def conflict_settled(conflict, settled, keys):
    """The settlement ({pair: [a, b], keys, how: both|wins, winner?, at}) that still holds for `conflict`, or None:
    the same pair, both decisions unchanged since."""
    for s in settled:
        pair_ = s.get("pair") or []
        if len(pair_) != 2:
            continue
        # The same pair: whatever the check said this time, it is the conflict settled (by its key).
        e = {"decision": pair_[0], "with": pair_[1], "why": conflict.get("why") or "settled", "keys": s.get("keys") or {}}
        conflict = dict(conflict, why=e["why"])
        p = pair("conflict", e, conflict, {"keys": keys})
        if p and p["tier"] == CARRIED and p["by"] == "key":
            return s
    return None


# ------------------------------------------------------------------------------------------------ questions answered
# An open question (a plan question, Q1; a question the chat or the walkthrough asks) is answered on this card when a
# decision the person made says what it asks: the same question in the same words, or a decision of its own about one of
# the plan's criteria in words well alike (tier b: shown answered, with the answer). Alike words with nothing else in common (tier c)
# leave it open, with "You answered this already: <answer>" beside it, kept in one click.

CRITERION = re.compile(r"^[A-Z]{1,3}\d+$")
# Answers about an item of their own (a review's finding, a plan review's finding, a conflict): never a question's.
ANSWERS_NOT_QUESTIONS = ("finding", "plan_finding", "conflict")


def question_answer(q, answers, **kw):
    """(the answer on the card that answers open question `q`, tier), or None. `answers` as card_answers gives them;
    an answer to this very question (its own subject) is not another answer to it."""
    best = None
    own_subject = "plan:%s" % q.get("id") if q.get("id") else None
    item = {"question": q.get("question") or ""}
    for a in answers:
        if a.get("how") in ("dismissed", "pending") or not a.get("answer") or a.get("id") == own_subject \
                or a.get("kind") not in ("decision", "risk", "raise", "plan_finding", "question", "finding"):
            continue
        if says_other(q.get("question"), a.get("question")):
            continue
        # A decision of its own about one of the plan's criteria (A1; a behaviour the walkthrough named is none) may
        # answer it in words well alike. The answer to another of the plan's questions, only in the same words.
        about = [str(x) for x in a.get("about") or []]
        decided = a.get("kind") != "question" and not any(x.startswith("plan:") for x in about) \
            and any(CRITERION.match(x) for x in about)
        p = pair("question", {"question": a.get("question") or ""}, item, {"decided": decided})
        if not p:
            continue
        # What a finding's or a conflict's answer says ("Drop it", "keep both") is about that item, never what the
        # plan's question asks: offered beside the question at most (tier c), never taken as its answer.
        t = EARLIER if a.get("kind") in ANSWERS_NOT_QUESTIONS else p["tier"]
        if best is None or (t == CARRIED, p["score"]) > (best[1] == CARRIED, best[2]):
            best = (a, t, p["score"])
    return (best[0], best[1]) if best else None


KINDS["question"].answers = question_answer


def told_lines(answers, limit=40, width=160):
    """The card's answers in one line each, newest first, for a chat's prompt: what was asked and what the person
    said. Dismissed proposals say so; pending ones are left out (they wait in another conversation)."""
    clip = lambda s: " ".join(str(s or "").split())[:width]
    out = []
    for a in sorted([a for a in answers if a.get("how") != "pending" and (a.get("answer") or a.get("question"))],
                    key=lambda a: str(a.get("at") or ""), reverse=True)[:limit]:
        said = "said Not now to it" if a.get("how") == "dismissed" else clip(a.get("answer"))
        out.append("- %s: %s -> %s" % (a.get("kind"), clip(a.get("question")), said))
    return out


# ------------------------------------------------------------------------------------------------ out of date
# Out of date only on a real change, said once (design.md "Answered once", "Out of date"). A result, a piece of proof
# or a place in the code is out of date when what it rested on changed, never because the change as a whole moved on
# (its diff hash). Each kind says what it rests on (`rests_on`, as the kinds above do), and `holds(kind, item, ctx)`
# answers it: True (what it rested on stands), False (it changed), None (not known: the caller treats that as changed,
# as before). `ctx["changed"](rev)` gives the files that differ from a commit or tree now (None when git cannot say),
# and `ctx["diff"]` the change's diff hash now. The app says how many went out of date in one line per list.

def holds(kind, item, ctx=None):
    """Whether what `item` rests on is unchanged: True, False, or None when not known."""
    return kind_of(kind).rests_on(item, item, ctx or {})


@functools.lru_cache(maxsize=1)
def _not_code():
    import flowscenarios
    return flowscenarios.NOT_CODE


def app_code(files):
    """The files among `files` the app runs: docs and the repository's own tests left out (lib/flowscenarios.py
    NOT_CODE, what never makes a retest broad either)."""
    return [f for f in files or [] if not _not_code().search(f)]


def _changed(e, ctx):
    rev = e.get("since")
    return ctx["changed"](rev) if rev and ctx.get("changed") else None


def test_rests_on(e, x, ctx):
    """A test's result rests on the code it ran on ({id, diff, since: the tree it ran on, files: the files of the
    changed parts its path went through}): the same code (its diff hash), or no file it went through changed since;
    one with no record of them rests on the app's code as a whole (lib/flowproof.py reaches). Worked out from the
    code alone: a pass that judged the changes could not reach it does not make it current."""
    if e.get("diff") and e.get("diff") == ctx.get("diff"):
        return True
    changed = _changed(e, ctx)
    if changed is None:
        return None
    import flowproof
    return not flowproof.reaches(e.get("files"), changed)


# A failing test's finding (bin/flow scenario_findings) is titled by its scenario: "T3 Sign in with SSO fails end to
# end". The person's answer to it is a discuss point on that finding's key; a later pass that words the failure anew
# gives the finding another key, and the point still answers the scenario.
TEST_TITLE = re.compile(r"^([THX]\d+)\b")
ACCEPTED = ("drop", "note")


def test_answer(sc, points, keys=None, leads=None):
    """The discuss point that accepted scenario `sc`'s failure (decided drop or note), or None: one on the key its
    failing-test finding has now (`keys`: {scenario id: key}, tier a), else one on the finding the failing test was
    placed under (`leads`: {scenario id: that finding's key}; the test shows its problem, so a Drop or a Note on it
    accepts the failure), else one on a failing-test finding that named the same scenario (its mark's title), the
    words of the name still alike (KEY_FLOOR); the same name exactly when the id has meant another scenario since
    (`renumbered`, from the card's scenario registry)."""
    sid = str(sc.get("id") or "")
    now = (keys or {}).get(sid)
    lead = (leads or {}).get(sid)
    best = None
    for p in points or []:
        if not isinstance(p, dict) or p.get("decision") not in ACCEPTED or not p.get("finding"):
            continue
        if now and p["finding"] == now:
            return p
        if lead and p["finding"] == lead:
            best = p
            continue
        seen = p.get("seen") if isinstance(p.get("seen"), dict) else {}
        if not str(seen.get("id") or p["finding"]).startswith("TEST-"):
            continue
        title = str(seen.get("title") or seen.get("shown") or p.get("summary") or "")
        m = TEST_TITLE.match(title)
        if not m or m.group(1) != sid:
            continue
        name = title[m.end():].replace("fails end to end", "")
        if sc.get("renumbered"):
            # The id has meant another scenario since (lib/flowscenarios.py registry): the point is about this one only
            # when the name it saw is this scenario's, never by the id alone.
            if same_words(name) and same_words(name) == same_words(sc.get("name") or ""):
                best = p
        elif not sc.get("name") or not words(name) or similarity(name, sc.get("name")) >= KEY_FLOOR:
            best = p
    return best


register("test", text=lambda x: x.get("name") or "", key=lambda x: x.get("id"), rests_on=test_rests_on,
         answers=test_answer)


# Files a walkthrough part names (`api/members/export.ts:18`, `db/migrations/20261212_member_exports.sql`).
FILE_NAMED = re.compile(r"(?<![\w/.-])((?:[\w@.-]+/)*[\w@-][\w@.-]*\.[A-Za-z][\w]{0,5})(?::\d+(?:-\d+)?)?(?![\w/])")
NOT_A_FILE = re.compile(r"^(?:e\.g|i\.e|etc|vs|v\d|\d[\d.]*)$|\.(?:com|org|net|io|dev)$", re.I)


def named_files(text):
    """The files a piece of text names, by path (a dot and a short extension; a host name is none), in order."""
    out = []
    for m in FILE_NAMED.finditer(str(text or "")):
        f = m.group(1)
        if ("/" in f or m.group(0) != f) and not NOT_A_FILE.search(f):
            out.append(f)
    return list(dict.fromkeys(out))


def part_rests_on(e, x, ctx):
    """A walkthrough part (a code check of its claims, a contract, a diagram) rests on the files it names
    ({diff, since: the commit it was written on, files}): none of them changed since. A part that names no file rests
    on the app's code as a whole: no app code changed since."""
    if e.get("diff") and e.get("diff") == ctx.get("diff"):
        return True
    changed = _changed(e, ctx)
    if changed is None:
        return None
    named = set(e.get("files") or [])
    if named:
        return not (named & set(changed))
    return not app_code(changed)


register("part", text=lambda p: p.get("text") or "", key=lambda p: p.get("id"), rests_on=part_rests_on)


REF = re.compile(r"^(?:([\w.-]+):(?=[^:]*:\d))?(.+?):(\d+)(?:-\d+)?$")


def code_ref_key(ref, read_now, read_then=None):
    """A code reference (`path:line`) by what stands there, so a reference whose line only moved keeps its key and one
    whose code changed gets another (where_now, as a decided finding's code is found again): `path#<hash>` of the code
    at its line as the reference was written (`read_then(path)`: the file's lines then, or None), found where it is
    now; else of the code at its line now. None when the file cannot be read."""
    m = REF.match(str(ref or "").strip().strip("`"))
    if not m:
        return None
    path, line = m.group(2), int(m.group(3))
    now = read_now(path)
    if now is None:
        return None
    then = read_then(path) if read_then else None
    block = code_at(then, line) if then is not None else None
    if not (block and where_now(now, block)):
        block = code_at(now, line)
    text = "\n".join(block["text"]) if block else ""
    h = 0x811c9dc5
    for ch in text:
        h = ((h ^ ord(ch)) * 0x01000193) & 0xffffffff
    return "%s#%08x" % (path, h) if text else "%s#gone" % path


register("code_ref", text=lambda r: r.get("ref") or "", key=lambda r: r.get("key"),
         rests_on=lambda e, x, ctx: bool(where_now(ctx["read"](e.get("file")), e.get("code")))
         if ctx.get("read") and e.get("code") else None)


# A choice made while building (How it's built) is listed once: a decision the person recorded in a chat that
# restates one the walkthrough wrote is that choice ({question, chosen, about}). Near when both are about the same
# behaviour; otherwise only words alike well past what a weaker anchor needs.
def build_choice_anchor(e, x, ctx):
    shared = set(e.get("about") or []) & set(x.get("about") or [])
    return ("near", 0) if shared else ("loose", 0)


def build_choice_agrees(e, x, ctx):
    """What folding a recorded decision into a walkthrough choice rests on: both chose the same. The question in the
    same words with another answer chosen is the person going against the choice, a conflict, never a restatement: the
    chosen readings must be alike past the anchor's bar and say no other number or negation."""
    a, b = str(e.get("chosen") or ""), str(x.get("chosen") or "")
    if says_other(a, b):
        return False
    bar = STRONG["near" if build_choice_anchor(e, x, ctx)[0] == "near" else "loose"]
    return same_words(a) == same_words(b) != "" or similarity(a, b) >= bar


register("build_choice", text=lambda d: [str(d.get("chosen") or ""), str(d.get("question") or ""),
                                         "%s %s" % (d.get("chosen") or "", d.get("question") or "")],
         key=lambda d: None, anchor=build_choice_anchor, rests_on=build_choice_agrees, weak=False)
