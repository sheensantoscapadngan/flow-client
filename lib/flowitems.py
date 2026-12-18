"""The walkthrough's items, for the desktop app's Behaviour view: find one by its key, find where in the change's diff
it is about, and read a file of the task's worktrees at a commit.

Keys name an item the way the app does:
- `raise:RP1`: a point under Worth raising, by the key its JSON block gives it (the walkthrough-doc skill keeps it
  across versions, so an answer, a thread or a comment draft stays on its point); `raise:N`, the Nth point (from 1),
  on a page from before those keys, and still found by place on any page;
- `disputed:<part>:N`: the Nth "Disputed" note in a part (`overview`, a reading section such as `rules`, a chapter
  ID such as `G2`, or `testing`);
- `<part>:<id>`: an item of a part's JSON block, by its stable id (`rules:R2`, `surface:S1`, `flows:J1`, `feel:FW1`,
  `risk:RK2`, a risk to decide, which is also the subject its answer is recorded under).
An item can also be named by a quote from the page (`{"quote": ..., "part": ...}`).

Stdlib only; flow (bin/flow) and its service (lib/flowapi.py) both use it.
"""
import json
import re
import subprocess
from pathlib import Path

DISPUTED = "**Disputed:**"
# A code reference as the walkthrough writes it: `path:line`, `path:line-line`, or a linked repository's
# `name:path:line`.
REF = re.compile(r"`([\w.@/\[\]$-]+(?::[\w.@/\[\]$-]+)?):(\d+)(?:-(\d+))?`")
ITEM_ID = re.compile(r"^[A-Z]{1,3}\d+$")
# The parts whose JSON block holds items, and the lists in each block.
DATA_LISTS = {"surface": ("inventory", "screens", "contracts", "existing_users", "outputs"),
              "flows": ("journeys", "decisions"), "rules": ("rules", "states"), "feel": ("waits", "states", "copy"),
              "underneath": ("schema", "migrations", "backfills", "json_keys", "routes", "also"),
              "risk": ("decide",)}
FILE_MAX = 1000000
REV = re.compile(r"^(?!-)[A-Za-z0-9._/^~@{}-]{1,100}$")


class ItemError(Exception):
    def __init__(self, message, code=404):
        Exception.__init__(self, message)
        self.code = code


def load(task_dir):
    """The walkthrough's data (walkthrough.json in the task folder), or None before one is written."""
    path = Path(task_dir) / "walkthrough.json"
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def part_text(data, part):
    """A part's Markdown as the page shows it: the overview, a reading section, a chapter, or the manual tests."""
    if part == "overview":
        return data.get("overview") or ""
    if part == "testing":
        return data.get("testing") or ""
    for group in ("sections", "chapters"):
        for c in data.get(group) or []:
            if isinstance(c, dict) and c.get("id") == part:
                return c.get("md") or ""
    return None


def part_title(data, part):
    if part in ("overview", "testing"):
        return {"overview": "Overview", "testing": "Test it yourself"}[part]
    for group in ("sections", "chapters"):
        for c in data.get(group) or []:
            if isinstance(c, dict) and c.get("id") == part:
                return c.get("title") or part
    return part


def units(text):
    """The part's paragraphs, list items (with their nested lines), and fenced blocks, in order."""
    out, cur, fence = [], [], False
    for line in (text or "").splitlines():
        if line.startswith("```"):
            fence = not fence
            cur.append(line)
            if not fence:
                out.append("\n".join(cur))
                cur = []
            continue
        if fence:
            cur.append(line)
            continue
        if not line.strip():
            if cur:
                out.append("\n".join(cur))
                cur = []
            continue
        if re.match(r"^[-*] ", line) and cur:
            out.append("\n".join(cur))
            cur = []
        cur.append(line)
    if cur:
        out.append("\n".join(cur))
    return [u for u in out if u.strip()]


def raise_points(text):
    """Worth raising's points: each top-level list item, with what follows it until the next one."""
    points = []
    for u in units(text):
        if re.match(r"^[-*] ", u):
            points.append(u)
        elif points and not u.startswith("#"):
            points[-1] += "\n\n" + u
    return points


def raise_items(data):
    """Worth raising's points with their keys, in page order: [(key, id, text, block row or None)]. A point's key is
    `raise:<id>` when the part's JSON block gives one id per point (`points`, the walkthrough-doc skill), each unique;
    otherwise (a page from before those keys, or a block that does not line up with the points) `raise:N` by place."""
    points = raise_points(part_text(data, "raise") or "")
    section = next((s for s in data.get("sections") or [] if isinstance(s, dict) and s.get("id") == "raise"), None)
    block = (section or {}).get("data") if isinstance((section or {}).get("data"), dict) else {}
    rows = [r for r in block.get("points") or [] if isinstance(r, dict)] if isinstance(block.get("points"), list) else []
    ids = [str(r.get("id") or "") for r in rows]
    durable = bool(points) and len(ids) == len(points) and len(set(ids)) == len(ids) and all(ITEM_ID.match(i) for i in ids)
    return [("raise:%s" % ids[i], ids[i], text, rows[i]) if durable else ("raise:%d" % (i + 1), str(i + 1), text, None)
            for i, text in enumerate(points)]


def disputed_notes(text):
    """Each Disputed note in a part, with the claim it disputes: the nearest unit before it that is not itself a
    Disputed note, so notes back to back on one claim all name that claim."""
    out, claim = [], ""
    for u in units(text):
        if u.lstrip("> ").startswith(DISPUTED):
            out.append((u, claim))
        else:
            claim = u
    return out


def refs_in(value):
    """Every `path:line` reference in a text or a JSON value, in order: (repo, path, line); repo is "" for the main
    repository."""
    text = value if isinstance(value, str) else json.dumps(value)
    found = []
    for m in REF.finditer(text.replace("\\/", "/")):
        name, line = m.group(1), int(m.group(2))
        repo, path = name.split(":", 1) if ":" in name else ("", name)
        found.append((repo, path, line))
    # A JSON value holds references without backticks ("refs": ["api/x.ts:42"]).
    if not isinstance(value, str):
        for s in strings(value):
            m = re.fullmatch(r"(?:([\w.-]+):)?([\w.@/\[\]$-]+\.[\w]+):(\d+)(?:-\d+)?", s.strip())
            if m:
                found.append((m.group(1) or "", m.group(2), int(m.group(3))))
    return list(dict.fromkeys(found))


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from strings(v)


def code_list(text):
    """The part's "Where this is in the code" list: (claim, ref) per item."""
    m = re.search(r"<summary>Where this is in the code</summary>(.*?)</details>", text or "", re.S)
    out = []
    for line in (m.group(1) if m else "").splitlines():
        refs = refs_in(line)
        if line.strip().startswith(("-", "*")) and refs:
            out.append((re.sub(r"`[^`]*`", "", line).strip(" -*:"), refs[0]))
    return out


def words(text):
    return {w for w in re.findall(r"[a-z]{4,}", (text or "").lower())}


def by_quote(data, quote, part=None):
    """The unit of the page holding the quote, and its part; the quote is matched ignoring spacing and Markdown."""
    flat = lambda s: re.sub(r"[\s*_`>#|]+", " ", s or "").strip().lower()
    want = flat(quote)
    if not want:
        raise ItemError("the quote is empty", 400)
    parts = [part] if part else page_parts(data)
    for p in parts:
        for u in units(part_text(data, p) or ""):
            if want in flat(u):
                return p, u
    raise ItemError("the quote is not on the walkthrough page")


def resolve(data, about):
    """The item `about` names, as {key, kind, part, part_title, id, title, text, item, refs}. `about` is a key string
    (see the module docstring), {"part", "id"}, or {"quote", "part"?}. Raises ItemError when it names nothing."""
    if data is None:
        raise ItemError("there is no walkthrough for this task yet")
    if isinstance(about, dict) and about.get("quote"):
        part, unit = by_quote(data, about["quote"], about.get("part"))
        refs = refs_in(unit)
        if not refs:
            # The part's code list names claims; the one sharing most words with the quoted passage is its place.
            listed = sorted(code_list(part_text(data, part)), key=lambda c: -len(words(c[0]) & words(unit)))
            refs = [listed[0][1]] if listed and words(listed[0][0]) & words(unit) else []
        return {"key": None, "kind": "quote", "part": part, "part_title": part_title(data, part), "id": None,
                "title": about["quote"][:120], "text": unit, "item": None, "refs": refs}
    if isinstance(about, dict) and about.get("part") and about.get("id"):
        about = "%s:%s" % (about["part"], about["id"])
    if not isinstance(about, str) or not about.strip():
        raise ItemError("name the item: a key such as raise:2 or rules:R1, {part, id}, or {quote}", 400)
    key = about.strip()
    bits = key.split(":")
    if bits[0] == "raise" and len(bits) == 2 and ITEM_ID.match(bits[1]):
        found = next((x for x in raise_items(data) if x[0] == key), None)
        if not found:
            raise ItemError("Worth raising has no point %s" % bits[1])
        return {"key": key, "kind": "raise", "part": "raise", "part_title": part_title(data, "raise"), "id": found[1],
                "title": point_title(found[2]), "text": found[2], "item": found[3], "refs": refs_in(found[2])}
    if bits[0] == "raise" and len(bits) == 2 and bits[1].isdigit():
        points = raise_points(part_text(data, "raise") or "")
        n = int(bits[1])
        if not 1 <= n <= len(points):
            raise ItemError("Worth raising has %d point%s; there is no point %d" % (len(points), "" if len(points) == 1 else "s", n))
        text = points[n - 1]
        return {"key": key, "kind": "raise", "part": "raise", "part_title": part_title(data, "raise"), "id": str(n),
                "title": point_title(text), "text": text, "item": None, "refs": refs_in(text)}
    if bits[0] == "disputed" and len(bits) == 3 and bits[2].isdigit():
        text = part_text(data, bits[1])
        if text is None:
            raise ItemError("the walkthrough has no part %s" % bits[1])
        notes = disputed_notes(text)
        n = int(bits[2])
        if not 1 <= n <= len(notes):
            raise ItemError("%s has %d disputed claim%s; there is no claim %d"
                            % (part_title(data, bits[1]), len(notes), "" if len(notes) == 1 else "s", n))
        note, claim = notes[n - 1]
        return {"key": key, "kind": "disputed", "part": bits[1], "part_title": part_title(data, bits[1]), "id": str(n),
                "title": re.sub(r"\s+", " ", claim)[:120], "text": claim + "\n\n" + note, "item": None,
                "refs": refs_in(note) + [r for r in refs_in(claim) if r not in refs_in(note)]}
    if len(bits) == 2 and bits[0] in DATA_LISTS and ITEM_ID.match(bits[1]):
        section = next((c for c in data.get("sections") or [] if isinstance(c, dict) and c.get("id") == bits[0]), None)
        block = (section or {}).get("data") or {}
        for name in DATA_LISTS[bits[0]]:
            for item in block.get(name) or []:
                if isinstance(item, dict) and item.get("id") == bits[1]:
                    return {"key": key, "kind": "item", "part": bits[0], "part_title": part_title(data, bits[0]),
                            "id": bits[1], "title": item_title(item), "text": json.dumps(item, indent=1), "item": item,
                            "refs": refs_in(item)}
        raise ItemError("%s has no item %s" % (part_title(data, bits[0]), bits[1]))
    raise ItemError("%s is not a walkthrough item key (raise:N, disputed:<part>:N, or <part>:<id>)" % key, 400)


def point_title(text):
    title = re.search(r"\*\*(.+?)\*\*", text)
    return title.group(1) if title else text[:120]


def item_title(item):
    return str(next((item.get(k) for k in ("statement", "title", "screen", "surface", "step", "choice", "situation",
                                           "risk", "name", "where", "path", "key", "what") if item.get(k)),
                    item.get("id")))


def page_parts(data):
    """The page's Markdown parts in order: the overview, the reading sections, the chapters, and the manual tests."""
    return ["overview"] + [c.get("id") for c in data.get("sections") or [] if isinstance(c, dict)] + \
        [c.get("id") for c in data.get("chapters") or [] if isinstance(c, dict)] + ["testing"]


def listing(data):
    """Every item of the page with its key, as the app reads them from walkthrough.json's `items`, so the app never
    numbers them itself: [{key, kind, part, id, title, quote}]. `quote` is the item's text on the page (Worth
    raising's point, or the Disputed note, with `claim` the passage it disputes); a JSON block's item has none."""
    out = []
    for key, ident, text, _ in raise_items(data):
        out.append({"key": key, "kind": "raise", "part": "raise", "id": ident, "title": point_title(text),
                    "quote": text})
    for part in page_parts(data):
        for n, (note, claim) in enumerate(disputed_notes(part_text(data, part) or ""), 1):
            out.append({"key": "disputed:%s:%d" % (part, n), "kind": "disputed", "part": part, "id": str(n),
                        "title": re.sub(r"\s+", " ", claim)[:120], "quote": note, "claim": claim})
    for section in data.get("sections") or []:
        part = section.get("id") if isinstance(section, dict) else None
        for name in DATA_LISTS.get(part, ()):
            for item in ((section.get("data") or {}).get(name) or []) if isinstance(section.get("data"), dict) else []:
                if isinstance(item, dict) and ITEM_ID.match(str(item.get("id") or "")):
                    out.append({"key": "%s:%s" % (part, item["id"]), "kind": "item", "part": part, "id": item["id"],
                                "title": item_title(item), "quote": None})
    # resolve() finds the first of a key, so a repeated id lists only that one.
    seen = set()
    return [i for i in out if not (i["key"] in seen or seen.add(i["key"]))]


def is_item_key(key):
    bits = (key or "").split(":")
    return (bits[0] == "raise" and len(bits) == 2) or (bits[0] == "disputed" and len(bits) == 3) or \
        (len(bits) == 2 and bits[0] in DATA_LISTS and bool(ITEM_ID.match(bits[1])))


def commentable_lines(patch):
    """The new-file lines GitHub accepts an inline comment on: added and context lines inside the diff's hunks."""
    lines, new = set(), None
    for row in (patch or "").splitlines():
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", row)
        if m:
            new = int(m.group(1))
        elif new is not None and row[:1] in ("+", " ", ""):
            lines.add(new)
            new += 1
    return lines


def anchor(refs, patches):
    """The first reference that lands in the diff, as (path, line, exact): `patches` maps each changed file (as the
    manifest writes it, `name:path` in a linked repository) to its patch. A line outside the file's hunks moves to the
    nearest line GitHub accepts a comment on (exact False). None when no reference is on a changed file."""
    for repo, path, line in refs:
        name = "%s:%s" % (repo, path) if repo else path
        if name not in patches:
            match = [p for p in patches if p.endswith("/" + path) and (not repo or p.startswith(repo + ":"))]
            if len(match) != 1:
                continue
            name = match[0]
        ok = commentable_lines(patches[name])
        if not ok:
            continue
        if line in ok:
            return name, line, True
        return name, min(ok, key=lambda n: (abs(n - line), n)), False
    return None


def worktrees(task_dir):
    """{repo name: worktree} for a task: "" is its own worktree, then each linked repository's."""
    state = json.loads((Path(task_dir) / "state.json").read_text())
    out = {"": state.get("worktree")}
    for link in state.get("linked") or []:
        if isinstance(link, dict) and link.get("name") and link.get("worktree"):
            out[link["name"]] = link["worktree"]
    return {k: v for k, v in out.items() if v}


def file_at(task_dir, path, repo="", rev="HEAD"):
    """A file of one of the task's worktrees at a commit (default the worktree's HEAD), so the app can show code the
    diff leaves out: {repo, path, rev, commit, size, binary, truncated, text}. Only paths inside the worktree."""
    trees = worktrees(task_dir)
    repo = repo or ""
    if repo not in trees:
        raise ItemError("this task has no repository %s" % repo if repo else "this task has no worktree")
    if not isinstance(path, str) or not path.strip():
        raise ItemError("name the file with path", 400)
    rev = rev or "HEAD"
    if not REV.match(rev) or ".." in rev:
        raise ItemError("rev must be a commit, branch, or tag name", 400)
    root = Path(trees[repo])
    clean = path.strip()
    while clean.startswith("./"):
        clean = clean[2:]
    # Read from git at the commit, never from disk, so a path is inside the repository by construction once it is
    # relative and climbs nowhere.
    if not clean or clean.startswith("/") or "\\" in clean or any(b in ("", ".", "..") for b in clean.split("/")):
        raise ItemError("the path must be a file inside the task's worktree", 400)
    rel = clean
    git = lambda *a: subprocess.run(["git"] + list(a), cwd=str(root), capture_output=True)
    commit = git("rev-parse", "--verify", "--quiet", rev + "^{commit}")
    if commit.returncode != 0:
        raise ItemError("there is no commit %s in %s" % (rev, repo or "the task's worktree"))
    sha = commit.stdout.decode().strip()
    kind = git("cat-file", "-t", "%s:%s" % (sha, rel))
    if kind.returncode != 0 or kind.stdout.decode().strip() != "blob":
        raise ItemError("%s is not a file at %s" % (rel, rev))
    blob = git("show", "%s:%s" % (sha, rel)).stdout
    binary = b"\0" in blob[:8000]
    return {"repo": repo, "path": rel, "rev": rev, "commit": sha, "size": len(blob), "binary": binary,
            "truncated": len(blob) > FILE_MAX,
            "text": None if binary else blob[:FILE_MAX].decode("utf-8", errors="replace")}
