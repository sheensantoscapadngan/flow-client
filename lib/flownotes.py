"""Notes files both the person and an agent write, merged instead of locked (design.md section 43).

A notes file (discuss-notes.md, address-notes.md, replies.md, triage-notes.md) is Markdown prose that ends in one JSON
block whose lists hold the items: discussion points, thread decisions, replies. No agent owns such a file for its
turn: the turn edits its own staged copy (stage), and when the turn ends Flow merges the staged copy into the file as
it is then (finish), under the file's short lock (milliseconds). The person's decisions go straight to the file
meanwhile and are never held up.

The merge is three-way, item by item (an item's key is its `finding`, else its `key`, else its `thread`, else its
`id`), with `base` the file as it was when the turn started:
  changed only by the turn             the turn's version
  changed only by the person or Flow   theirs (kept)
  changed by both                      the person's version, with the turn's kept on it as `turn_said`
  new on both sides with the same id   the turn's item gets the next free D<n>
  prose                                the turn's text, then any section the other side added
Other values of the JSON block are the turn's, unless only the other side changed them.

On a review of someone else's PR a turn starts with the commits its items' places are of (`commits`), and what it adds
is kept with its own (stamped): Flow records it, never the agent, so a point goes up as a comment on the code it was
made about.

A chat's turn on the person's own change records what they decide through a tool (lib/flowdecidemcp.py), never by
writing it (`settles`): of a point that names a finding, its copy says how the fix went (its status, its summary) and
nothing of the decision (undecided).

Standard library only."""
import contextlib
import copy
import fcntl
import json
import os
import re
import tempfile
import threading
from pathlib import Path

LISTS = ("points", "decisions", "replies")
BLOCK = re.compile(r"^```json[^\n]*\n", re.M)
STAGED = ".pending"


def split(text):
    """(prose, JSON object) of a notes file's text: the prose before its last JSON block, and that block ({} when
    there is none or it does not parse)."""
    text = text or ""
    starts = [m for m in BLOCK.finditer(text)]
    if not starts:
        return text.rstrip(), {}
    m = starts[-1]
    rest = text[m.end():]
    end = rest.find("\n```")
    raw = rest[:end] if end >= 0 else rest
    try:
        obj = json.loads(raw)
    except ValueError:
        return text.rstrip(), {}
    return text[:m.start()].rstrip(), obj if isinstance(obj, dict) else {}


def join(prose, obj):
    return (prose.rstrip() + "\n\n" if prose.strip() else "") + "```json\n%s\n```\n" % json.dumps(obj)


def item_key(item):
    if not isinstance(item, dict):
        return None
    for field in ("finding", "key", "thread", "id"):
        if item.get(field):
            return "%s:%s" % (field, item[field])
    return None


def _by_key(items):
    out = {}
    for i in items or []:
        k = item_key(i)
        if k is not None:
            out[k] = i
    return out


def _strip(item):
    """An item as compared: without what only the merge adds."""
    return {k: v for k, v in item.items() if k != "turn_said"} if isinstance(item, dict) else item


def merge(base, theirs, ours):
    """The three-way merge of one list of items (see the module's table). `theirs` is the turn's, `ours` the file's
    as it is now (the person's and Flow's own writes since the turn started)."""
    b, t, o = _by_key(base), _by_key(theirs), _by_key(ours)
    order = [item_key(i) for i in theirs or [] if item_key(i)] + \
        [item_key(i) for i in ours or [] if item_key(i) and item_key(i) not in t]
    out, from_turn = [], set()
    for k in order:
        bi, ti, oi = b.get(k), t.get(k), o.get(k)
        if _strip(ti) == _strip(bi):
            kept = oi
        elif _strip(oi) == _strip(bi):
            kept = ti
            from_turn.add(k)
        elif oi is None:
            # The person or Flow removed it since: theirs stands.
            kept = None
        elif ti is None:
            kept = oi
        else:
            kept = dict(oi)
            if _strip(ti) != _strip(oi):
                kept["turn_said"] = _strip(ti)
        if kept is not None:
            out.append(kept)
    return _renumber(out, from_turn, b)


def _renumber(items, from_turn, base):
    """New items on both sides with the same D<n> id: the turn's one takes the next free number."""
    used = {}
    for i in items:
        if isinstance(i.get("id"), str) and re.match(r"^D\d+$", i["id"]):
            used.setdefault(i["id"], []).append(i)
    numbers = [int(x[1:]) for x in used]
    top = max(numbers or [0])
    out = []
    for i in items:
        same = used.get(i.get("id")) or []
        k = item_key(i)
        if len(same) > 1 and k in from_turn and k not in base:
            top += 1
            i = dict(i, id="D%d" % top)
            same.remove(next(x for x in same if item_key(x) == k))
        out.append(i)
    return out


def _sections(prose):
    return [s for s in re.split(r"\n(?=## )", prose or "") if s.strip()]


def merge_text(base, theirs, ours):
    """The three-way merge of a whole notes file's text."""
    bp, bo = split(base)
    tp, to = split(theirs)
    op, oo = split(ours)
    if op == bp:
        prose = tp
    else:
        seen = {s.strip() for s in _sections(bp) + _sections(tp)}
        added = [s for s in _sections(op) if s.strip() not in seen]
        prose = tp.rstrip() + ("\n\n" + "\n\n".join(s.strip() for s in added) if added else "")
    obj = {}
    for k in list(to) + [k for k in oo if k not in to]:
        if k in LISTS and (isinstance(to.get(k), list) or isinstance(oo.get(k), list)):
            obj[k] = merge(bo.get(k) or [], to.get(k) or [], oo.get(k) or [])
        elif k in to and to.get(k) == bo.get(k) and k in oo:
            obj[k] = oo[k]
        elif k in to:
            obj[k] = to[k]
        elif oo.get(k) != bo.get(k):
            obj[k] = oo[k]
    for k in bo:
        if k in LISTS and k not in obj and (k in oo or k in to):
            obj[k] = merge(bo.get(k) or [], to.get(k) or [], oo.get(k) or [])
    if not obj and not to and not oo:
        return prose.rstrip() + "\n"
    return join(prose, obj)


# --------------------------------------------------------------------------------------------- files

def lock_path(path):
    """The short lock a notes file is written under: the card's notes lock (`.notes.lock`)."""
    return Path(path).parent / ".notes.lock"


_HELD = {}
_GUARD = threading.Lock()


@contextlib.contextmanager
def locked(path):
    """The card's notes lock, held for a short write. Re-entrant within a process (a write that calls another write
    of the same card's notes takes it once); other threads of the process wait like other processes."""
    p = str(lock_path(path))
    with _GUARD:
        held = _HELD.setdefault(p, [threading.RLock(), 0, None])
    with held[0]:
        if held[1] == 0:
            Path(p).parent.mkdir(parents=True, exist_ok=True)
            held[2] = open(p, "w")
            fcntl.flock(held[2], fcntl.LOCK_EX)
        held[1] += 1
        try:
            yield
        finally:
            held[1] -= 1
            if held[1] == 0:
                held[2].close()
                held[2] = None


def write(path, text):
    """Writes a file at once and whole (a temp file renamed over it): a reader never sees half of it."""
    path = Path(path)
    fd, tmp = tempfile.mkstemp(prefix=".%s." % path.name, suffix=".tmp", dir=str(path.parent))
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.replace(tmp, str(path))


def staged_path(path, turn_id):
    path = Path(path)
    return path.parent / STAGED / ("%s.%s%s" % (path.stem, turn_id, path.suffix))


def base_path(path, turn_id):
    path = Path(path)
    return path.parent / STAGED / ("%s.%s.base%s" % (path.stem, turn_id, path.suffix))


def commits_path(path, turn_id):
    path = Path(path)
    return path.parent / STAGED / ("%s.%s.commits.json" % (path.stem, turn_id))


def settles_path(path, turn_id):
    path = Path(path)
    return path.parent / STAGED / ("%s.%s.settles.json" % (path.stem, turn_id))


# What a turn may say of a finding's point once it is decided: how its fix went. The rest is the decision's own.
PROGRESS = ("status", "summary", "file", "line", "files")


def undecided(theirs, base, ours, settles=()):
    """(theirs, base, the findings left out): a turn's text with no decision of its own on a finding. Decisions on
    findings reach the file through Flow (a button, the chat's tool), before the turn's copy is merged: a point that
    names one stands as the file has it now, and takes from the turn only how its fix went (PROGRESS), when the turn
    speaks of the same decision; one the file has no decision for is left out, so the finding stays open. `settles`: the
    findings decided elsewhere that this turn records as made (the walk's fixes). Each point it stands by goes into the
    base too, as the turn's own words there are the only change to it."""
    tp, to = split(theirs)
    bp, bo = split(base)
    now = {i["finding"]: i for i in split(ours)[1].get("points") or [] if isinstance(i, dict) and i.get("finding")}
    was = {i["finding"]: i for i in bo.get("points") or [] if isinstance(i, dict) and i.get("finding")}
    points, known, out, seen = [], [i for i in bo.get("points") or [] if not (isinstance(i, dict) and i.get("finding"))], [], set()
    for i in to.get("points") or []:
        key = i.get("finding") if isinstance(i, dict) else None
        if not key or key in settles:
            points.append(i)
            continue
        seen.add(key)
        stands = now.get(key)
        if stands is None:
            if key not in was:
                out.append(key)
            continue
        known.append(stands)
        went = {f: i[f] for f in PROGRESS if i.get(f) not in (None, "") and i[f] != was.get(key, {}).get(f)}
        points.append(dict(stands, **went) if i.get("decision") == stands.get("decision") == "change" else stands)
    for key, stands in now.items():
        # One the turn took out of its copy: only Flow takes a decision back.
        if key not in seen and key not in settles:
            known.append(stands)
            points.append(stands)
    known += [i for k, i in was.items() if k in settles]
    if not points and not known and "points" not in to:
        return theirs, base, out
    return join(tp, dict(to, points=points)), join(bp, dict(bo, points=known)), out


def stamped(text, base, commits):
    """A turn's text with each item's `commit`: what its file and line are of. One the turn left in its place keeps what
    it had (an agent writing the file whole can drop the field, or make one up); one it added or moved takes its own
    from `commits` ({item id: commit}, "" for any other), or none."""
    prose, obj = split(text)
    before = {k: _by_key(split(base)[1].get(k)) for k in LISTS}
    changed = False
    for name in LISTS:
        if not isinstance(obj.get(name), list):
            continue
        for item in obj[name]:
            if not isinstance(item, dict):
                continue
            was = before[name].get(item_key(item))
            stayed = was is not None and all(was.get(f) == item.get(f) for f in ("file", "line"))
            commit = was.get("commit") if stayed else commits.get(str(item.get("id")), commits.get(""))
            if commit != item.get("commit"):
                changed = True
                item.pop("commit", None)
                if commit:
                    item["commit"] = commit
    return join(prose, obj) if changed else text


def stage(path, turn_id, commits=None, settles=None):
    """A turn's own copy of a notes file, to edit for the whole turn: the file as it is now (none when there is none:
    the turn then writes it new). The file as it was is kept beside it as the merge's base, and so are the `commits` its
    items' places are of (stamped), so a turn whose process died is merged with them too; and so is `settles`, for a turn that may not decide a finding by
    writing it (undecided). Returns the copy's path."""
    path = Path(path)
    staged, base = staged_path(path, turn_id), base_path(path, turn_id)
    staged.parent.mkdir(parents=True, exist_ok=True)
    with locked(path):
        text = path.read_text() if path.exists() else ""
        if commits:
            write(commits_path(path, turn_id), json.dumps(commits))
        if settles is not None:
            write(settles_path(path, turn_id), json.dumps(sorted(settles)))
        write(base, text)
        if path.exists():
            write(staged, text)
    return staged


def finish(path, turn_id, keep=False, left_out=None):
    """Merges a turn's staged copy into the notes file as it is now (merge_text), under the file's lock, and drops
    the copy. Returns the merged text, or None when the turn had no staged copy (or it changed nothing). `left_out`: a
    list that gets the findings whose decision the turn wrote without the tool (undecided)."""
    path = Path(path)
    staged, base, places = staged_path(path, turn_id), base_path(path, turn_id), commits_path(path, turn_id)
    settles = settles_path(path, turn_id)
    if not staged.exists():
        if not keep:
            for p in (base, places, settles):
                try:
                    p.unlink()
                except OSError:
                    pass
        return None
    try:
        theirs = staged.read_text()
        before = base.read_text() if base.exists() else ""
        if places.exists():
            theirs = stamped(theirs, before, json.loads(places.read_text()))
        with locked(path):
            ours = path.read_text() if path.exists() else ""
            if theirs == before:
                return None
            alone = ours == before
            if settles.exists():
                alone = False
                theirs, before, out = undecided(theirs, before, ours, json.loads(settles.read_text()))
                if left_out is not None:
                    left_out.extend(out)
            merged = theirs if alone else merge_text(before, theirs, ours)
            write(path, merged)
        return merged
    finally:
        if not keep:
            for p in (staged, base, places, settles):
                try:
                    p.unlink()
                except OSError:
                    pass


def update(path, fn):
    """Reads a notes file's items, lets `fn(obj)` change its JSON object (in place, or by returning a new one), and
    writes it back under the file's lock: the one way the person's and Flow's own writes reach a notes file."""
    path = Path(path)
    with locked(path):
        prose, obj = split(path.read_text() if path.exists() else "")
        new = fn(copy.deepcopy(obj))
        obj = obj if new is None else new
        write(path, join(prose, obj))
        return obj


def pending_turns(path):
    """The turn ids with a staged copy of this notes file, or only its base, still there (a turn that died before it
    merged, or while it was being staged)."""
    path = Path(path)
    d = path.parent / STAGED
    try:
        names = os.listdir(str(d))
    except OSError:
        return []
    out = []
    for n in names:
        m = re.match(r"^%s\.(.+?)%s$" % (re.escape(path.stem), re.escape(path.suffix)), n)
        turn = m.group(1)[:-len(".base")] if m and m.group(1).endswith(".base") else m.group(1) if m else None
        if turn and turn not in out:
            out.append(turn)
    return sorted(out)
