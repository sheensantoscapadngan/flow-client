"""The evidence page of a change's Behaviour tab (`record.page`, app/docs/shapes-page.md): rows only for what was seen
running, each fact once, the words captions to the pictures.

The page tells what the change does, never what the last pass ran: its rows come from the card's record of proof
(lib/flowproof.py), which holds every test with its last result, so a pass that reran some tests changes only the
proof under the rows it has results for. A row leaves the story only when the change no longer does it (`gone`, one
closed line at the foot), and one whose code changed since it was last seen says so (`fresh`, `commit`).

lib/flowrecord.py build() calls build() last, with what it already read. It is pure over the task folder's files: the
card's record of its tests, the walkthrough, the person's observations, the scenario registry (lib/flowscenarios.py), the changed
parts, and the answers the caption and fold passes kept (lib/flowplain.py). No model and no network: a slot the page
has no words for falls back to the test's own, and `asks` collects it for the next caption pass (`flow record
--plain`).

Nothing raw reaches the person: every word the page shows is chosen from words written for a person (the tester's
captions, the walkthrough's statements, the caption pass's answers), and a candidate that is a path, an id or an
internal key is passed over for the next (`said`). A changed part has a name only once the caption pass gave it one;
until then the parts no test went through are one line that counts them, their places in the pane as code references.

What the page holds, and where everything else is:
- Seen working: a cell per scenario of the change, from its passing cases.
- Doesn't work: one row per problem a test or the person saw failing, with the findings it folds (those linked to its
  tests, and those within a few lines of its cause); those findings are `claimed_findings`, which the Findings and
  Decisions tabs leave out. One behaviour is one row: the passing checks of a test that failed, and a cell whose every
  item a failure is about, are in that failure's row after its failures, never Seen working as well.
- Never seen running: the change's items and parts no test went through, and the tests that waited on the person or
  could not run. A finding only read in the code is never here: it stays on Findings or Decisions.
- One line for the checks on existing behaviour.
- The change, at the top: the walkthrough's few shifts (Was and Now), each linked to the rows that show it.

Stdlib only.
"""
import hashlib
import json
import re
from pathlib import Path

import flowbefore
import flowcast
import flowplain
import flowproof
import flowrecord as fr
import flowscenarios
import flowwriting

V = 1
# A step that takes this long is worth a reviewer's attention (the person's threshold, 2026-12-19).
SLOW_MS = 3000
# Two causes this close in one file are one place.
PLACE_LINES = 15
RESULT = {"pass": "works", "fail": "broken", "needs-you": "waits", "untestable": "couldnt"}
# A case whose every word is no person's (a path, an id) is said by its result alone.
SAID_NOTHING = {"works": "It held as the test checked", "broken": "It did not hold as the test checked",
                "waits": "It waits on your step", "skipped": "You skipped it", "couldnt": "The test couldn't run it"}
# The walkthrough items that can be never seen running; Feel rows and what changed underneath are detail only.
UNSEEN_KINDS = ("criterion", "scenario", "journeys", "screens", "rules", "contracts", "existing_users", "outputs")
UNSEEN_ORDER = ("waits_on_you", "couldnt_run", "skipped", "not_tested", "read_in_code", "code_not_run")
# Items whose before and after are code, a request or a command (app/.../page/ItemPane.tsx CODE_KINDS).
CODE_KINDS = ("contracts", "routes", "outputs", "schema")
CHECKED = ("confirmed", "observed")
REF = re.compile(r"^(?P<file>[^:]+):(?P<line>\d+)")
# What is never a person's word, besides the engine's ids and internal names (lib/flowwriting.py says_plainly): a file
# or a path on a machine, the page's own keys (scenario:T2, part:<file>::<function>), and a part's key.
PATH = re.compile(r"(?<![\w.@/-])(?:~?/)?(?:[\w.-]+/)*[\w-]+\.(?:jsx?|tsx?|mjs|cjs|py|rb|go|rs|java|kt|swift|php|vue"
                  r"|svelte|css|scss|html|jsonl?|ya?ml|toml|md|sql|sh|png|jpe?g|gif|webm|mp4)\b"
                  r"|(?:^|\s)(?:~|/Users|/home|/private|/tmp|/var)/\S")
PAGE_KEY = re.compile(r"(?<![\w-])(?:scenario|problem|item|copy|parts?|you|obs|test|codex|contract|read|ask):[\w/@.:-]"
                      r"|\w::\w")
_ID = r"(?:%s)" % flowwriting.ENGINE_ID.pattern
ID_BRACKET = re.compile(r"\s*[(\[]\s*(?:see\s+)?%s(?:\s*(?:,|and|to|&|-|–)\s*%s)*\s*[)\]]" % (_ID, _ID))
# A line of Never seen running whose item's own words are no person's, by what it is.
KIND_WORDS = {"criterion": "Something the plan says the change does", "scenario": "A test the plan names",
              "journeys": "A way through the change", "screens": "A screen the change shows",
              "rules": "A rule the change keeps", "contracts": "A way other code calls the change",
              "existing_users": "A change for people already using it", "outputs": "Something the change writes out"}


def clean(text):
    return " ".join(str(text or "").split())


def raw(text):
    """Whether words are no person's: a path or file, an id, an internal name or a key (the person's rule: nothing raw
    reaches them)."""
    return bool(PATH.search(text) or PAGE_KEY.search(text) or not flowwriting.says_plainly(text))


def said(*texts):
    """The first of `texts` a person can read as it is, cleaned; None when none is. A bracket that only points at ids
    ("(T1)", "(T2, T3)") is a pointer for Flow, not words, and goes first (as the app's displayText drops it)."""
    for t in texts:
        t = re.sub(r"\s+([.,;:!?])", r"\1", ID_BRACKET.sub("", clean(t))).strip()
        if t and not raw(t):
            return t
    return None


def report_hash(task_dir):
    """What the card's tests are, as a hash of its record of them; None before any result."""
    record = flowproof.read(task_dir)
    if not record:
        return None
    return hashlib.sha256(json.dumps(record, sort_keys=True).encode()).hexdigest()[:16]


def checked(f):
    """A finding known to be real: confirmed against the code, or a failing test (nothing raw reaches the page)."""
    return f.get("verified") in CHECKED or f.get("confirmation_verdict") in ("valid", "observed") or (
        f.get("review") == "test" and bool(f.get("scenario")))


def changed_parts(task_dir):
    """The changed parts the last test pass was aimed at (lib/flowscenarios.py parts_of): [{key, file, function,
    lines: [[first, last], ...]}], or None before any pass was aimed at them."""
    found = flowscenarios.parts_of(task_dir)
    if found is None:
        return None
    return [{"key": p["key"], "file": p.get("file") if isinstance(p.get("file"), str) else None,
             "function": p.get("function") if isinstance(p.get("function"), str) else None,
             "lines": [r for r in p.get("lines") or [] if isinstance(r, list) and len(r) == 2
                       and all(isinstance(n, int) for n in r)]}
            for p in found["parts"]]


def same_place(a, b):
    """Whether two causes ({file, line}) are one place: the same file, within PLACE_LINES of each other. Closeness is
    how far apart they are, never what changed around them: a changed hunk can be any length (a new file is one hunk
    from its first line to its last), so two causes in one hunk may be about nothing in common."""
    if not a or not b or not a.get("file") or a.get("file") != b.get("file"):
        return False
    la, lb = a.get("line"), b.get("line")
    return isinstance(la, int) and isinstance(lb, int) and abs(la - lb) <= PLACE_LINES


def part_refs(parts):
    """Where each changed part starts in the code, as references the pane opens ("path:line")."""
    return ["%s:%d" % (p["file"], p["lines"][0][0]) if p["lines"] else p["file"] for p in parts if p.get("file")]


def place_of(refs):
    for r in refs or ():
        m = REF.match(str(r))
        if m:
            return {"file": m.group("file"), "line": int(m.group("line"))}
    return None


def media_ok(folder, reg, sid, path):
    """Whether a picture or recording named after scenario `sid` is of the scenario the id means now: the file is there
    and was made once that meaning began (lib/flowscenarios.py media_holds)."""
    try:
        made = (folder / path).stat().st_mtime
    except OSError:
        return False
    entry = (reg.get("items") or {}).get(sid)
    return entry is None or flowscenarios.media_holds(entry, made)


def poster_of(folder, reg, sid, video):
    """The recording's first frame (test-videos/T1.jpg beside T1.mp4), task-relative, when it is this scenario's."""
    poster = str(Path(video).with_suffix(".jpg")) if isinstance(video, str) else None
    return poster if poster and media_ok(folder, reg, sid, poster) else None


def frame_of(exchange):
    """The frame an exchange is: a terminal recording (`cast`: its file, exit code, how long it ran, whether Flow cut
    it, and the base branch's recording of the same command beside it) when the test recorded it with `flow rec`, else
    the request and its answer as the tester wrote them down (`exchange`)."""
    cast = exchange.get("cast")
    if isinstance(cast, dict) and cast.get("src"):
        return {"kind": "cast", "src": cast["src"], "exit": cast.get("exit"), "duration": cast.get("duration"),
                "cut": cast.get("cut"), "command": exchange.get("request") or "", "base": cast.get("base")}
    return {"kind": "exchange", "exchange": exchange}


def seen_on(obs):
    """{commit} for a row: the commit its out-of-date observations were seen on (bin/flow seen_on), when they agree."""
    commits = {o.get("commit") for o in obs if not o.get("fresh") or o.get("older")}
    return {"commit": commits.pop()} if len(commits) == 1 and None not in commits else {}


def with_twin(frame, twin, stale, steps=None, before=None):
    """A frame with its base twin: the same check seen before the change (`base`: a frame of its own kind, a
    screenshot, a saved request or a recording, with what was seen there), whether it is out of date (`stale`: seen
    on a base the change has since moved on from), whether the test repeated its browser steps (`steps`: "same",
    "changed" or None), and the Before pass's check it is (`before`, None for a recording on the base branch)."""
    return dict(frame, base=dict(twin, stale=bool(stale), steps=steps, before=before))


def case_frames(found, shots, exchanges, poster):
    """What a scenario captured, given to its cases ({case id: [frame]}), and the frames that are the test's own, no
    check's ([frame]); nothing it captured is left out. A scenario with no checks is one case that saw all of it: each
    screenshot, then each request and command, in the order made, else its video's poster. Otherwise a check has the
    screenshot and the exchange it names. The frames no check names go one a check, in order, to the checks that name
    none, only when there are exactly as many of a kind (screenshots first) as such checks: one taken a check. Every
    other frame is the test's own, in order. A check left with none has the video's poster when the test captured
    nothing else."""
    if [c["id"] for c in found] == ["c0"]:
        every = [{"kind": "shot", "src": src} for src in shots] + [frame_of(x) for x in exchanges]
        return {"c0": every or ([{"kind": "poster", "src": poster}] if poster else [])}, []
    by = {c["id"]: ([{"kind": "shot", "src": c["shot"]}] if c["shot"] else []) + (
        [frame_of(exchanges[c["exchange"]])] if c["exchange"] is not None else []) for c in found}
    named_shots = {c["shot"] for c in found if c["shot"]}
    named_ex = {c["exchange"] for c in found if c["exchange"] is not None}
    left = [("shot", {"kind": "shot", "src": src}) for src in shots if src not in named_shots] + [
        ("exchange", frame_of(x)) for i, x in enumerate(exchanges) if i not in named_ex]
    bare = [c["id"] for c in found if not by[c["id"]]]
    for kind in ("shot", "exchange"):
        pool = [f for k, f in left if k == kind]
        if bare and len(pool) == len(bare):
            for cid, f in zip(bare, pool):
                by[cid] = [f]
            left = [(k, f) for k, f in left if k != kind]
            bare = []
    if poster and not shots and not exchanges:
        for cid in bare:
            by[cid] = [{"kind": "poster", "src": poster}]
    return by, [f for _, f in left]


def pending(task_dir):
    """Whether the caption pass has words to write: a case that needs a caption, or a changed part with no name, and
    no answer kept for it. Cheap (the report, the parts and the kept answers), for deciding to start the pass."""
    cache = flowplain.captions(task_dir)
    casts = flowcast.reader(task_dir)
    for sc in fr.test_scenarios(task_dir):
        if fr.project_check(sc):
            continue
        for case in flowscenarios.cases(sc, casts=casts):
            c = dict(case, result=case.get("result") or sc.get("result"))
            if flowplain.needs_caption(c, sc) and flowplain.slot_key(
                    "captions", flowplain.case_input(sc, c)) not in cache.get("captions", {}):
                return True
    # The parts are named once the pass they were aimed for has reported, in the same caption pass as its cases.
    aimed = flowscenarios.parts_of(task_dir)
    try:
        reported = max(p.stat().st_mtime for p in (Path(task_dir) / flowproof.RECORD, Path(task_dir) / "test-report.md")
                       if p.exists())
    except (OSError, ValueError):
        return False
    if not aimed or (flowscenarios.when(aimed.get("at")) or 0) > reported:
        return False
    return any(flowplain.slot_key("parts", flowplain.part_input(p)) not in cache.get("parts", {})
               for p in changed_parts(task_dir) or [])


class Builder:
    def __init__(self, task_dir, status, walk, behaviours, evidence, decisions, asks):
        self.folder = Path(task_dir)
        self.status = status or {}
        self.walk = walk or {}
        self.behaviours = {b["id"]: b for b in behaviours}
        self.order = [b["id"] for b in behaviours]
        self.evidence = {e["id"]: e for e in evidence}
        self.decisions = decisions
        self.asks = asks
        self.cache = flowplain.captions(task_dir)
        self.report = fr.test_scenarios(task_dir)
        self.views = {str(s.get("id")): s for s in (self.status.get("test") or {}).get("scenarios") or []
                      if isinstance(s, dict)}
        self.parts = changed_parts(task_dir)
        self.findings = [f for f in (self.status.get("findings") or {}).get("open") or []
                         if isinstance(f, dict) and f.get("key") and checked(f)]
        # The Before pass's checks, seen on the old app (lib/flowbefore.py), and the commits the change starts from
        # now: evidence seen on another base is out of date, said so, never taken as current.
        self.befores = flowbefore.read(task_dir)
        before = self.status.get("before") if isinstance(self.status.get("before"), dict) else {}
        self.bases = [b for b in before.get("bases") or [] if isinstance(b, str)] or None
        self.obs = {}
        # What tests the change no longer does saw ({scenario id: {why, name, obs}}, bin/flow test_view `gone`): their
        # observations, kept off every group of the page and listed under its one closed line.
        self.gone = {}
        # The before each observation's check is paired with (flowbefore.linked), by observation id.
        self.paired = {}

    def twin(self, frame, case, sid, any_file):
        """The frame of a case with what the same check showed before the change, when there is one: the Before
        pass's check this case names (`before`), else the base branch's recording of the same command (lib/flowcast.py,
        `flow rec --base`). An unpaired or unreadable before, or one of another run of the Before pass than the case
        was paired with, leaves the frame as it is."""
        if not frame:
            return frame
        bid = case.get("before")
        b = flowbefore.linked(self.befores, bid, case.get("before_pass"))
        twin = flowbefore.evidence(self.folder, b, any_file) if b else None
        if twin:
            return with_twin(frame, twin, flowbefore.stale(self.befores["base"], self.bases),
                             flowbefore.steps(self.folder, bid, sid), bid)
        if frame.get("kind") == "cast" and isinstance(frame.get("base"), dict):
            got = dict(frame["base"])
            commit = got.pop("commit", None)
            return with_twin(frame, dict(got, kind="cast", caption=""), flowbefore.stale(commit, self.bases))
        return dict(frame, base=None) if "base" in frame else frame

    # ------------------------------------------------------------------------------------------- slots and links

    def ask(self, slot, given):
        """The kept answer for a slot, else None; a slot never asked is added to `asks` for the next caption pass,
        once."""
        text = flowplain.answer(self.cache, slot, given)
        if text is None and self.asks is not None and flowplain.slot_key(slot, given) not in self.cache.get(slot, {}) \
                and {"given": given} not in self.asks.get(slot, []):
            self.asks.setdefault(slot, []).append({"given": given})
        return text

    def items_of(self):
        """{scenario id: [behaviour ids]} the scenario shows, as the record's evidence links it: the walkthrough's links
        were checked against the scenario registry as they were read (lib/flowrecord.py walkthrough_data), so none is
        to an earlier meaning of the id."""
        return {str(e.get("scenario")): [p for p in e.get("proves") or [] if p in self.behaviours]
                for e in self.evidence.values() if e.get("kind") == "test"}

    # ------------------------------------------------------------------------------------------- observations

    def observations(self):
        items_of = self.items_of()
        reg = flowscenarios.registry(self.folder)
        facts = {str(sc["id"]): flowscenarios.scenario_facts(sc) for sc in self.report}
        aimed = any("parts" in f for f in facts.values())
        any_file = flowcast.reader(self.folder)
        for sc in self.report:
            if fr.project_check(sc):
                continue
            sid = str(sc["id"])
            view = self.views.get(sid, {})
            ev = self.evidence.get("test:%s" % sid) or {}
            fact = facts[sid]
            kind = fact.get("kind", "change")
            parts = fact.get("parts", [])
            how = "aimed" if parts else None
            skipped = flowscenarios.person_skipped(sc)
            # Part of it held and the rest waits on the person: what held is no proof of the whole (cell).
            waits = {"waits": sid, "stand_in": flowscenarios.stand_in(sc)} if flowscenarios.your_step(sc) else {}
            video = view.get("video") if isinstance(view.get("video"), str) else None
            poster = poster_of(self.folder, reg, sid, video)
            shots = [p for p in sc.get("screenshots") or [] if isinstance(p, str)
                     and media_ok(self.folder, reg, sid, p)] if isinstance(sc.get("screenshots"), list) else []
            # A recording counts as a screenshot does: only when made once the scenario's id meant what it means now.
            casts = flowcast.reader(self.folder, lambda p, sid=sid: media_ok(self.folder, reg, sid, p))
            found = flowscenarios.cases(dict(sc, screenshots=shots), poster, casts)
            exchanges = flowscenarios.exchanges(sc, casts)
            given_frames, extra = case_frames(found, shots, exchanges, poster)
            steps = [s for s in sc.get("steps") or [] if isinstance(s, dict)]
            for case in found:
                raw = case.get("result") or sc.get("result")
                result = "skipped" if skipped else RESULT.get(raw, "couldnt")
                oid = "%s/%s" % (sid, case["id"])
                given = flowplain.case_input(sc, dict(case, result=raw))
                # A scenario with no checks of its own is one case, said by what it saw, else its plain words
                # (lib/flowplain.py), before the shorthand it noted.
                own = said(sc.get("seen"), fr.plain_words(ev.get("saw_plain"))) if case["id"] == "c0" \
                    else case["seen"]
                caption = said(own, self.ask("captions", given)
                               if flowplain.needs_caption(dict(case, result=raw), sc) else None,
                               case["what"] if result == "works" else None, case["actual"], sc.get("note"),
                               # What should have held is never what a failure was seen doing.
                               case["what"] if result != "broken" else None) or SAID_NOTHING[result]
                what = said(case["what"]) or caption
                # The Before pass's check a case repeats is its first frame's twin; each recorded command has its own
                # run on the base branch.
                shown = [self.twin(f, case if n == 0 else dict(case, before=None), sid, any_file)
                         for n, f in enumerate(given_frames[case["id"]])]
                twinned = next((f for f in shown if f.get("base")), None)
                self.paired[oid] = flowbefore.linked(self.befores, case.get("before"), case.get("before_pass"))
                frames = [dict(f, caption=caption, obs=oid) for f in shown]
                if case is found[-1] and extra:
                    # What the test captured that no check names is its own: on its last check, said in its words.
                    words = said(sc.get("seen"), fr.plain_words(ev.get("saw_plain")), sc.get("name")) or caption
                    frames += [dict(self.twin(f, dict(case, before=None), sid, any_file), caption=words, obs=oid)
                               for f in extra]
                step = steps[case["step"]] if case["step"] is not None else None
                self.obs[oid] = {
                    "id": oid, "scenario": sid, "case": case["id"], "source": "test", "kind": kind, "result": result,
                    "what": what, "caption": caption, "expected": said(case["what"]) if result == "broken" else None,
                    "frames": frames, "video": video,
                    # What the same check showed before the change, when it was seen there: the Before pass's check it
                    # repeats, or the base branch's recording of its command (app/docs/shapes-page.md).
                    "before": {k: twinned["base"][k] for k in ("before", "stale", "steps")} if twinned else None,
                    "step": {"name": said(step.get("name")) or "A step", "ms": step.get("ms")} if step else None,
                    "input": said(case["input"]), "items": items_of.get(sid, []), "parts": parts, "parts_how": how,
                    "finding": None, "related": True,
                    # Where the test pass suspected the cause, for a failure (explain-failure's reading wins, below).
                    "cause": {"file": sc["file"], "line": sc.get("line") if isinstance(sc.get("line"), int) else None}
                    if isinstance(sc.get("file"), str) and sc["file"] else None,
                    "on_base": fact.get("on_base"), "main": fact.get("main") is True,
                    "at": ev.get("at") or view.get("ran_at"), "fresh": bool(ev.get("fresh", True)),
                    **({"older": True} if ev.get("older") else {}), **(waits if result == "works" else {}),
                    **({"commit": ev["commit"]} if ev.get("commit") else {}),
                    **({"kept": ev["kept"]} if ev.get("kept") else {}),
                    **({"accepted": ev["accepted"]} if ev.get("accepted") else {})}
            self.slow_steps(sc, sid, kind, steps, items_of.get(sid, []), parts, how, ev, shots)
            if isinstance(ev.get("gone"), dict):
                # The change no longer does what this test showed: what it saw leaves the story, whole.
                mine = [k for k, o in self.obs.items() if o["scenario"] == sid]
                self.gone[sid] = {"why": said(ev["gone"].get("why")) or flowproof.GONE_FROM_DIFF,
                                  "name": said(sc.get("name")), "obs": [self.obs.pop(k) for k in mine]}
        # A failure is about the change unless the base branch fails it too, or it is on existing behaviour, went
        # through no changed part and is no regression (it did not pass on the base branch): the person's rule,
        # 2026-12-19. A pass that named no parts says nothing about them, so then only the base branch decides.
        for o in self.obs.values():
            if o["result"] == "broken" and o["kind"] == "existing" and (
                    o["on_base"] == "fail" or (aimed and not o["parts"] and o["on_base"] != "pass")):
                o["related"] = False
        self.observed_by_you()
        self.changed_words()

    def slow_steps(self, sc, sid, kind, steps, items, parts, how, ev, shots):
        n = 0
        for i, s in enumerate(steps):
            ms = s.get("ms")
            if not isinstance(ms, (int, float)) or isinstance(ms, bool) or ms < SLOW_MS or ms >= fr.BACKGROUND_MS:
                continue
            n += 1
            oid = "%s/slow%d" % (sid, n)
            name = said(s.get("name")) or "A step"
            caption = "%s took %.1f s" % (name, ms / 1000.0)
            shot = next((c.get("shot") for c in sc.get("checks") or [] if isinstance(c, dict) and c.get("step") == i
                         and c.get("shot") in shots), None)
            self.obs[oid] = {"id": oid, "scenario": sid, "case": None, "source": "test", "kind": kind,
                             "result": "works", "what": caption, "caption": caption, "expected": None,
                             "frames": [{"kind": "shot", "src": shot, "caption": caption, "obs": oid}] if shot else [],
                             "video": None, "before": None, "step": {"name": name, "ms": ms}, "input": None,
                             "items": items, "parts": parts, "parts_how": how, "finding": None, "related": True,
                             "slow": True, "at": ev.get("at"), "fresh": bool(ev.get("fresh", True))}

    def changed_words(self):
        """A Feel copy row that rewrites words people already knew (`before`), shown by a scenario that ran."""
        feel = next((fr.section_block(s) for s in self.walk.get("sections") or [] if isinstance(s, dict)
                     and s.get("id") == "feel"), None) or {}
        for c in feel.get("copy") or []:
            if not isinstance(c, dict) or not c.get("id") or not clean(c.get("before")) or not clean(c.get("text")):
                continue
            if clean(c["before"]) == clean(c["text"]) or not said(c["before"]) or not said(c["text"]):
                continue
            b = self.behaviours.get(str(c["id"])) or {}
            by = [s for s in b.get("_scenarios") or [] if any(o["scenario"] == s and o["result"] == "works"
                                                               for o in self.obs.values())]
            if not by:
                continue
            sid = by[0]
            oid = "copy:%s" % c["id"]
            caption = '%s now reads "%s" (was "%s")' % (said(c.get("where")) or "It", clean(c["text"]),
                                                        clean(c["before"]))
            # The scenario's first screenshot, seen when its check was (`at`: the app's address of it carries that).
            first, at = next(((f, o["at"]) for o in self.obs.values() if o["scenario"] == sid for f in o["frames"]
                              if f["kind"] == "shot"), (None, None))
            self.obs[oid] = {"id": oid, "scenario": sid, "case": None, "source": "test", "kind": "change",
                             "result": "works", "what": caption, "caption": caption, "expected": None,
                             "frames": [dict(first, caption=caption, obs=oid)] if first else [], "video": None,
                             "before": None, "step": None, "input": None, "items": [str(c["id"])], "parts": [],
                             "parts_how": None, "finding": None, "related": True, "words": True, "at": at,
                             "fresh": True}

    def observed_by_you(self):
        for e in self.evidence.values():
            if e.get("kind") != "observation":
                continue
            oid = str(e["id"])
            result = {"holds": "works", "fails": "broken"}.get(e.get("result"), "couldnt")
            caption = said(e.get("observed")) or "What you saw"
            shots = [p for p in (e.get("media") or {}).get("screenshots") or [] if isinstance(p, str)
                     and (self.folder / p).is_file()]
            self.obs[oid] = {"id": oid, "scenario": None, "case": None, "source": "you", "kind": "change",
                             "result": result, "what": caption, "caption": caption,
                             "expected": None, "frames": [{"kind": "shot", "src": p, "caption": caption, "obs": oid}
                                                          for p in shots],
                             "video": None, "before": None, "step": None, "input": None,
                             "items": [p for p in e.get("proves") or [] if p in self.behaviours], "parts": [],
                             "parts_how": None, "finding": None, "related": True, "at": e.get("at"),
                             "fresh": bool(e.get("fresh"))}

    # ------------------------------------------------------------------------------------------- doesn't work

    def broken_rows(self):
        """Every failure about the change, one row per problem: the links that already say one problem, then the
        place of the cause, then the fold pass's kept groups. A finding joins only when a failure is folded with it."""
        bad = [o for o in self.obs.values() if o["result"] == "broken" and o["related"]]
        parent = {}

        def find(k):
            parent.setdefault(k, k)
            while parent[k] != k:
                parent[k] = parent[parent[k]]
                k = parent[k]
            return k

        def union(a, b):
            parent[find(a)] = find(b)
        by_scenario = {}
        for o in bad:
            find("o:" + o["id"])
            if o["scenario"]:
                by_scenario.setdefault(o["scenario"], []).append(o)
        findings = {f["key"]: f for f in self.findings}
        unrelated = {o["scenario"] for o in self.obs.values() if o["result"] == "broken" and not o["related"]}
        # 1. Links: a failing test's finding is its scenario's failure; a finding lists the failing tests it shows.
        for f in findings.values():
            sids = [str(f["scenario"])] if f.get("scenario") else []
            sids += [str(s.get("id")) for s in f.get("scenarios") or [] if isinstance(s, dict) and s.get("id")]
            sids += [str(s) for s in f.get("scenario_ids") or []]
            sids += [str(a.get("scenario")) for a in f.get("also") or [] if isinstance(a, dict) and a.get("scenario")]
            for sid in sids:
                for o in by_scenario.get(sid, []):
                    union("f:" + f["key"], "o:" + o["id"])
                    if f.get("scenario") == sid:
                        o["finding"] = o["finding"] or f["key"]
        # 2. The place of the cause: where explain-failure found it (the failing test's finding, read against the
        # code), else where the test pass suspected it; and each finding's file and line. A finding no link names
        # joins a failure only this close to its cause (same_place), wherever the change put both.
        cause = {}
        for o in bad:
            own = o.get("cause")
            via = findings.get(o["finding"]) if o["finding"] else None
            cause["o:" + o["id"]] = {"file": via["file"], "line": via.get("line")} \
                if via and via.get("file") and isinstance(via.get("line"), int) else own
        for f in findings.values():
            if f.get("file") and isinstance(f.get("line"), int) and not (f.get("scenario") in unrelated):
                cause["f:" + f["key"]] = {"file": f["file"], "line": f["line"]}
        keys = list(cause)
        for i, a in enumerate(keys):
            for b in keys[i + 1:]:
                if (a.startswith("o:") or b.startswith("o:")) and same_place(cause[a], cause[b]):
                    union(a, b)
        # 3. The fold pass's groups, for failures the links and places leave apart (asked for in the caption pass).
        members = [k for k in parent if k.startswith("o:")]
        roots = {}
        for k in members:
            roots.setdefault(find(k), []).append(k)
        if len(roots) > 1:
            heads = [ks[0] for ks in roots.values()]
            given = flowplain.group_input([{"key": h, "caption": self.obs[h[2:]]["caption"],
                                            "what": self.obs[h[2:]]["what"], "cause": "%s:%s" % (
                                                cause[h]["file"], cause[h]["line"]) if cause.get(h) else None}
                                           for h in heads if self.shares(h, heads)])
            if len(given["members"]) > 1:
                groups = flowplain.answer(self.cache, "groups", given)
                if groups is None and self.asks is not None and \
                        flowplain.slot_key("groups", given) not in self.cache.get("groups", {}):
                    self.asks.setdefault("groups", []).append({"given": given})
                for g in groups or []:
                    for k in g[1:]:
                        if k in parent and g[0] in parent:
                            union(k, g[0])
        groups = {}
        for k in parent:
            groups.setdefault(find(k), []).append(k)
        rows = []
        for ks in groups.values():
            obs = [self.obs[k[2:]] for k in ks if k.startswith("o:")]
            if not obs:
                continue  # a finding no failure shows stays on Findings or Decisions
            fs = [findings[k[2:]] for k in ks if k.startswith("f:")]
            rows.append(self.problem_row(obs, fs))
        return rows

    def shares(self, head, heads):
        """Whether a failure shares a scenario, an item or a file with another one left apart: only those go to the
        fold pass."""
        o = self.obs[head[2:]]
        for h in heads:
            if h == head:
                continue
            p = self.obs[h[2:]]
            if (o["scenario"] and o["scenario"] == p["scenario"]) or set(o["items"]) & set(p["items"]) or (
                    (o.get("cause") or {}).get("file") and (o.get("cause") or {}).get("file")
                    == (p.get("cause") or {}).get("file")):
                return True
        return False

    def problem_row(self, obs, fs):
        order = {sid: i for i, sid in enumerate(str(s["id"]) for s in self.report)}
        obs.sort(key=lambda o: (order.get(o["scenario"], len(order)), o["id"]))
        review = [f for f in fs if f.get("review") != "test"]
        tests = [f for f in fs if f.get("review") == "test"]
        lead_finding = (review or [f for f in tests if f.get("explained")] or [None])[0]
        lead = obs[0]
        key = "problem:%s" % (review[0]["key"] if review else lead["id"])
        title = said(lead_finding.get("title")) if lead_finding else None
        if not title and len(obs) > 1:
            title = self.ask("problems", flowplain.problem_input(key, obs))
        items = list(dict.fromkeys(i for o in obs for i in o["items"]))
        return {"key": key, "group": "broken", "title": title or lead["caption"], "seen": lead["caption"],
                "expected": lead["expected"], "obs": [o["id"] for o in obs],
                "frames": [f for o in obs for f in o["frames"]], "items": items,
                "findings": [f["key"] for f in review + tests], "decisions": [],
                "fresh": all(o["fresh"] for o in obs), **({"older": True} if any(o.get("older") for o in obs) else {}),
                **seen_on(obs),
                "parts": list(dict.fromkeys(p for o in obs for p in o["parts"])),
                "_cause": [o.get("cause") for o in obs if o.get("cause")] + [
                    {"file": f.get("file"), "line": f.get("line")} for f in fs if f.get("file")]}

    def fold_faults(self, broken):
        """A walkthrough item marked `fault` (its words state a defect) joins the broken row whose failures its
        scenarios showed, or whose cause is at its place: a failure seen running shows it. One that joins none was only
        read in the code, so it is not on this page at all (the walkthrough's points to raise carry it to Findings or
        Decisions). Returns those left off."""
        alone = []
        for bid in self.order:
            b = self.behaviours[bid]
            if not b.get("fault"):
                continue
            place = place_of(b.get("code"))
            row = next((r for r in broken if bid in r["items"]), None) or next(
                (r for r in broken if place and any(same_place(place, c) for c in r["_cause"])), None)
            if row:
                if bid not in row["items"]:
                    row["items"].append(bid)
            else:
                alone.append(bid)
        return alone

    # ------------------------------------------------------------------------------------------- seen working

    def working_rows(self, faults):
        ran = [o for o in self.obs.values() if o["result"] == "works" and o["source"] == "test"]
        change = [o for o in ran if o["kind"] == "change"]
        if not change:
            change = [o for o in ran if o["kind"] == "existing" and o["parts"]]
        by_scenario = {}
        for o in change:
            if o.get("words"):
                continue
            by_scenario.setdefault(o["scenario"], []).append(o)
        cells = []
        for sid, obs in by_scenario.items():
            sc = next((s for s in self.report if str(s["id"]) == sid), {})
            # A scenario whose every case failed keeps only its slow step here, as a cell of its own.
            real = [o for o in obs if not o.get("slow")] or obs
            every = all(o["result"] == "works" for o in self.obs.values() if o["scenario"] == sid and o["case"])
            title = said(sc.get("seen"), fr.plain_words((self.evidence.get("test:%s" % sid) or {}).get("saw_plain")),
                         sc.get("name")) if every and len(real) > 1 else None
            title = title or real[0]["caption"]
            cells.append(self.cell("scenario:%s" % sid, title, obs, faults))
        # Two scenarios that each show exactly one and the same item are one cell.
        merged, by_item = [], {}
        for c in cells:
            if len(c["items"]) == 1:
                by_item.setdefault(c["items"][0], []).append(c)
        gone = set()
        for item, cs in by_item.items():
            if len(cs) < 2:
                continue
            obs = [self.obs[o] for c in cs for o in c["obs"]]
            b = self.behaviours.get(item) or {}
            merged.append(self.cell("item:%s" % item, said(b.get("statement")) or cs[0]["title"], obs, faults))
            gone |= {c["key"] for c in cs}
        cells = [c for c in cells if c["key"] not in gone] + merged
        for o in self.obs.values():
            if o.get("words"):
                cells.append(self.cell("copy:%s" % o["id"].split(":", 1)[1], o["caption"], [o], faults))
        # The person's own observations that held, each its own cell.
        for o in self.obs.values():
            if o["source"] == "you" and o["result"] == "works":
                cells.append(self.cell("you:%s" % o["id"], o["caption"], [o], faults))
        return cells

    def cell(self, key, title, obs, faults):
        lead = next((o for o in obs if not o.get("slow")), obs[0])
        # A test it rests on passed only in part (with a stand-in, when it names one): the row says so.
        part = next((o for o in obs if o.get("stand_in")), None) or next((o for o in obs if o.get("waits")), None)
        return {"key": key, "group": "working", "title": title, "seen": lead["caption"], "expected": None,
                "obs": [o["id"] for o in obs], "frames": [f for o in obs for f in o["frames"]],
                "items": [i for i in dict.fromkeys(i for o in obs for i in o["items"]) if i not in faults],
                "findings": [], "decisions": [], "fresh": all(o["fresh"] for o in obs),
                **({"older": True} if any(o.get("older") for o in obs) else {}),
                **({"waits": part["waits"], "stand_in": part["stand_in"]} if part else {}),
                **seen_on(obs),
                "parts": list(dict.fromkeys(p for o in obs for p in o["parts"]))}

    def joins(self, cell, broken):
        """The broken row a test's passing cell is the same behaviour as, else None: the row holding a check its own
        test failed, else the row about every item it shows. Such a cell said "Seen working" of a behaviour that
        doesn't work, and its passing checks were apart from the failing one. The person's own observations and
        changed words stay cells of their own."""
        if not cell["key"].startswith(("scenario:", "item:")):
            return None
        sids = {self.obs[o]["scenario"] for o in cell["obs"]}
        items = set(cell["items"])
        return next((r for r in broken if sids & {self.obs[o]["scenario"] for o in r["obs"]}), None) or next(
            (r for r in broken if items and items <= set(r["items"])), None)

    def absorb(self, row, cell):
        """A broken row with a passing cell's checks after its failures, each part of the same test in the report's
        order: the row stays where its findings are decided, and now holds every check of what it is about."""
        order = {str(s["id"]): i for i, s in enumerate(self.report)}
        obs = [self.obs[o] for o in dict.fromkeys(row["obs"] + cell["obs"])]
        obs.sort(key=lambda o: (o["result"] != "broken", order.get(o["scenario"], len(order)), o["id"]))
        row.pop("commit", None)
        row.update(obs=[o["id"] for o in obs], frames=[f for o in obs for f in o["frames"]],
                   items=list(dict.fromkeys(row["items"] + cell["items"])),
                   parts=list(dict.fromkeys(row["parts"] + cell["parts"])), fresh=all(o["fresh"] for o in obs),
                   **({"older": True} if any(o.get("older") for o in obs) else {}), **seen_on(obs))

    # ------------------------------------------------------------------------------------------- the rest

    def unseen(self, shown):
        """The change's own items and parts no test went through, and the tests that waited or could not run. Never a
        fault (an item stating a defect): that is a finding, read in the code, unless a failure showed it. Never
        something the change did that only a test which has left the change showed: that is under the closed line."""
        out = []
        left = {i for g in self.gone.values() for o in g["obs"] for i in o["items"]}
        for bid in self.order:
            b = self.behaviours[bid]
            if b.get("fault") or b.get("kind") not in UNSEEN_KINDS or b.get("origin") not in ("intended", "built") \
                    or b.get("shows") or b.get("context"):
                continue
            if b.get("origin") == "built" and bid in left:
                continue
            if bid in shown or any(f in shown for f in b.get("facets") or []):
                continue
            out.append({"key": "item:%s" % bid, "title": said(b.get("statement")) or KIND_WORDS[b["kind"]],
                        "why": "read_in_code" if bid in self.read else "not_tested", "scenario": None,
                        "items": [bid], "refs": list(b.get("code") or []), "parts": [], "action": "show"})
        waits = {}
        for o in self.obs.values():
            if o["source"] == "test" and o["result"] in ("waits", "couldnt", "skipped") and o["scenario"] not in waits:
                waits[o["scenario"]] = o
        for sid, o in waits.items():
            sc = next((s for s in self.report if str(s["id"]) == sid), {})
            why = {"waits": "waits_on_you", "couldnt": "couldnt_run", "skipped": "skipped"}[o["result"]]
            out.append({"key": "scenario:%s" % sid, "title": said(sc.get("name")) or o["what"], "why": why,
                        "scenario": sid, "items": o["items"], "refs": [], "parts": [],
                        **({"stand_in": flowscenarios.stand_in(sc)} if flowscenarios.stand_in(sc) else {}),
                        "action": {"waits_on_you": "step", "couldnt_run": "retest"}.get(why)})
        if self.parts is not None:
            reached = {p for o in self.obs.values() for p in o["parts"] if o["result"] in ("works", "broken")}
            missed = [p for p in self.parts if p["key"] not in reached]
            named = [p for p in missed if self.part_name(p)]
            for p in named:
                out.append({"key": "part:%s" % p["key"], "title": self.part_name(p), "why": "code_not_run",
                            "scenario": None, "items": [], "refs": part_refs([p]), "parts": [p["key"]],
                            "action": None})
            # A part has no name until the caption pass gives it one: its file and function are no person's words. The
            # ones still unnamed are one line that counts them; the pane has each one's place in the code.
            unnamed = [p for p in missed if not self.part_name(p)]
            if unnamed:
                n = len(unnamed)
                title = ("Another changed part" if named else "A changed part") if n == 1 else \
                    "%d %schanged parts" % (n, "other " if named else "")
                out.append({"key": "parts:unnamed", "title": title, "why": "code_not_run",
                    "scenario": None, "items": [], "refs": part_refs(unnamed), "parts": [p["key"] for p in unnamed],
                    "action": None})
        out.sort(key=lambda u: UNSEEN_ORDER.index(u["why"]))
        return out

    def part_name(self, p):
        """The caption pass's plain name for a changed part, else None: a part is never named by its file."""
        return said(self.ask("parts", flowplain.part_input(p)))

    def gone_rows(self):
        """What the change no longer does: one line per test that left it, with why, and what it last saw (its proof
        stays in the record)."""
        out = []
        for sid, g in self.gone.items():
            obs = [o for o in g["obs"] if not o.get("slow")] or g["obs"]
            if not obs:
                continue
            out.append({"key": "scenario:%s" % sid, "title": g["name"] or obs[0]["caption"], "why": g["why"],
                        "obs": [o["id"] for o in g["obs"]], "frames": [f for o in g["obs"] for f in o["frames"]],
                        **seen_on(g["obs"])})
        return out

    def action(self, rows):
        """The change in action: one test, the main scenario, else the first change scenario with a video, else the
        first with a frame, and the row it shows in; that test's key frames in step order and its own recording, so
        the strip never shows one test's frames with another's video (or one pass's with another's)."""
        test_rows = [r for r in rows if any(self.obs[o]["source"] == "test" for o in r["obs"])]

        def first(has):
            # The first test, in the rows' order, with an observation that `has` what is asked, and its row.
            return next(((r, self.obs[o]["scenario"]) for r in test_rows for o in r["obs"]
                         if self.obs[o]["source"] == "test" and self.obs[o]["scenario"] and has(self.obs[o])),
                        (None, None))

        main = next((str(s["id"]) for s in self.report if flowscenarios.scenario_facts(s).get("main")), None)
        pick, sid = first(lambda o: o["scenario"] == main) if main else (None, None)
        how = "main" if pick else "first"
        if not pick:
            pick, sid = first(lambda o: o["video"])
        if not pick:
            pick, sid = first(lambda o: o["frames"])
        if not pick:
            return None
        mine = [o for o in self.obs.values() if o["scenario"] == sid and o["source"] == "test"]
        own = [o for o in mine if o["frames"]]
        steps = [s for s in next((s for s in self.report if str(s["id"]) == sid), {}).get("steps") or []
                 if isinstance(s, dict)]
        names = [said(s.get("name")) or "A step" for s in steps]
        own.sort(key=lambda o: names.index(o["step"]["name"]) if o["step"] and o["step"]["name"] in names
                 else len(names))
        frames, seen = [], set()
        for o in own:
            for f in o["frames"]:
                mark = f.get("src") or json.dumps(f.get("exchange"), sort_keys=True)
                if mark not in seen:
                    seen.add(mark)
                    frames.append(f)
        video = next((o["video"] for o in mine if o["video"]), None)
        return {"row": pick["key"], "frames": frames, "video": video, "from": how}

    def headline(self, action_rows):
        """One sentence on what the change does and for whom: the caption pass's, from the card's title and the main
        scenario's captions; until it answers, the card's title (a PR's, or the plan's ticket), never a branch name."""
        task = self.status.get("task") or {}
        title = said(task.get("title")) or ""
        if title and title in (clean(task.get("branch")), clean(task.get("name"))):
            title = ""
        main = [self.obs[o]["caption"] for r in action_rows for o in r["obs"]]
        if title or main:
            text = said(self.ask("headline", flowplain.headline_input(title, main)))
            if text:
                return {"text": text, "from": "caption"}
        if title:
            return {"text": title, "from": "pr" if (task.get("kind") or self.status.get("kind")) == "review"
                    else "plan"}
        return None

    def pair_about(self, o):
        """The behaviours an observation's Before is evidence of. A Before pass's check (lib/flowbefore.py) was chosen
        for some of them: those its before names (`about`, the plan's criteria), else the observation's own only when
        its scenario shows just one, never every behaviour the scenario shows (a Before of one is not the Was of
        another). The base branch's recording of the scenario's own command (lib/flowcast.py) is the Was of what the
        scenario shows."""
        items = set(o.get("items") or [])
        if not (o.get("before") or {}).get("before"):
            return items
        about = {str(a) for a in (self.paired.get(o.get("id")) or {}).get("about") or []}
        return about if about else items if len(items) == 1 else set()

    def change(self, rows):
        """The change: the few shifts someone who knew the product before would notice, each a Was and a Now, as the
        walkthrough's Client surface part names them (`change`, skills/walkthrough-doc), with the rows that show it.
        The model wrote the words; the links are code: a shift `proves` walkthrough items and plan criteria, and a row
        shows it when the row's items (the behaviours its observations' scenarios show, as every row links them) hold
        one of them or one of their facets. Marks each row with the shifts it shows (`shifts`). None when the
        walkthrough names no shift (an older walkthrough, or a part that was not written): the page then leads with
        its headline."""
        surface = next((fr.section_block(s) for s in self.walk.get("sections") or [] if isinstance(s, dict)
                        and s.get("id") == "surface"), None) or {}
        given = surface.get("change") if isinstance(surface.get("change"), list) else []
        shifts, ids = [], set()
        for n, s in enumerate((s for s in given if isinstance(s, dict)), 1):
            now = said(s.get("now"))
            if not now:
                continue  # a shift is what is different now; one with no words a person can read says nothing
            sid = clean(s.get("id")) or "SH%d" % n
            if sid in ids:
                continue
            ids.add(sid)
            proves = [p for p in dict.fromkeys(str(p) for p in s.get("proves") or [] if isinstance(p, (str, int)))
                      if p in self.behaviours]
            shown = set(proves) | {f for p in proves for f in self.behaviours[p].get("facets") or []}
            mine = [r for r in rows if shown & set(r["items"])]
            # Where the Was comes from: read in the base branch's code, unless a row that shows the shift has a frame
            # with its Before (a screenshot, a request or a recording of the same check on the old app, lib/flowbefore.py,
            # or a command recorded on the base branch, lib/flowcast.py) that is not out of date and is about this
            # shift (pair_about): then the Was was seen running, and that pair is the shift's own evidence.
            seen = next((f for r in mine for o in r.get("obs") or [] if (self.obs.get(o) or {}).get("before")
                         and self.pair_about(self.obs[o]) & shown
                         for f in self.obs[o]["frames"] if f.get("base") and not f["base"].get("stale")), None)
            shifts.append({"id": sid, "was": said(s.get("was")), "now": now,
                           "was_from": "seen" if seen else "code", "seen": seen,
                           "rows": [r["key"] for r in mine], "_shown": shown})
        for r in rows:
            r["shifts"] = [s["id"] for s in shifts if s["_shown"] & set(r["items"])]
        for s in shifts:
            del s["_shown"]
        return {"shifts": shifts} if shifts else None

    def detail(self, ids):
        about = {}
        for d in self.decisions:
            if d.get("status") in ("current", "open"):
                for a in d.get("about") or []:
                    about.setdefault(a, []).append(d["id"])
        out = {}
        for bid in ids:
            b = self.behaviours.get(bid)
            if not b:
                continue
            # Before and after of a contract, a route or an output are the request and the command as written: code,
            # shown as code. Every other word is a person's, or left out.
            code = b.get("kind") in CODE_KINDS
            out[bid] = {"kind": b.get("kind"), "title": said(b.get("statement")) or KIND_WORDS.get(b.get("kind"), ""),
                        "before": b.get("before") if code else said(b.get("before")),
                        "after": b.get("after") if code else said(b.get("after")), "why": said(b.get("why")),
                        "refs": list(b.get("code") or []), "decisions": about.get(bid, [])}
        return out

    def build(self):
        self.observations()
        broken = self.broken_rows()
        off = set(self.fold_faults(broken))
        fault_items = {bid for bid in self.order if self.behaviours[bid].get("fault")}
        working = self.working_rows(fault_items)
        in_cells = {o for r in working for o in r["obs"]}
        existing = [o for o in self.obs.values() if o["kind"] == "existing" and o["source"] == "test"
                    and o["id"] not in in_cells and o["result"] in ("works", "broken") and o["related"]
                    and not o.get("slow")]
        shown = {i for o in self.obs.values() if o["result"] in ("works", "broken") for i in o["items"]}
        self.read = {p for e in self.evidence.values() if e.get("kind") in ("codex", "contract", "read")
                     for p in e.get("proves") or []}
        unseen = self.unseen(shown)
        # A fault no failure showed is nowhere on the page, not even as what an observation's scenario went through.
        for o in self.obs.values():
            o["items"] = [i for i in o["items"] if i not in off]
        decided = {}
        for d in self.decisions:
            if d.get("status") in ("current", "open"):
                for a in (d.get("about") or []) + ([d["subject"]] if d.get("subject") else []):
                    decided.setdefault(a, []).append(d["id"])
        # One behaviour is one row: a passing cell of a test that also failed, or one whose every item a failure is
        # about, joins that failure's row (joins, absorb, below). Every other cell keeps what is its own: a fact is in
        # one place, so what a failure is about is in its broken row, not also in a passing case's cell.
        joined = [(c, self.joins(c, broken)) for c in working]
        # What held of a test that waits on the person is no proof of the behaviour (its real check, or its rest, never
        # ran): a cell with nothing else is that test's line among the never seen, with what held so far.
        part = {o for c, into in joined if not into and all(self.obs[o].get("waits") for o in c["obs"]) for o in c["obs"]}
        working = [c for c, into in joined if not into and not set(c["obs"]) <= part]
        for u in unseen:
            held = [o for o in self.obs if o in part and self.obs[o]["scenario"] == u["scenario"]]
            if held:
                u["obs"] = held
        in_broken = {i for r in broken for i in r["items"]}
        for r in working:
            r["items"] = [i for i in r["items"] if i not in in_broken]
        for r in working + broken:
            r["decisions"] = list(dict.fromkeys(d for k in r["items"] + r["findings"] for d in decided.get(k, [])))
        order = {str(s["id"]): i for i, s in enumerate(self.report)}
        broken.sort(key=lambda r: (order.get(self.obs[r["obs"][0]]["scenario"], len(order)), r["obs"][0]))
        # A decision the running app goes against is on the first row whose failures show it, and only there
        # (app/docs/shapes-decisions.md, row.against): its failing evidence is that row's observations.
        placed = set()
        for r in broken:
            seen = {("test:%s" % self.obs[o]["scenario"]) if self.obs[o]["source"] == "test" else o for o in r["obs"]}
            r["against"] = [d["id"] for d in self.decisions if d["id"] not in placed and fr.reliably_not_followed(d)
                            and set(d["followed"].get("refs") or []) and set(d["followed"]["refs"]) <= seen]
            placed.update(r["against"])
            r["decisions"] = list(dict.fromkeys(r["decisions"] + r["against"]))
        for r in broken:
            # Where its failures and findings are, for telling a fault phrased as a choice (lib/flowattention.py).
            r["cause"] = [dict(c) for c in {(c.get("file"), c.get("line")): c for c in r.pop("_cause")
                                            if c.get("file")}.values()]
        # Its passing checks join a broken row once what the row goes against and where its cause is are settled: those
        # are its failures' alone.
        for c, into in joined:
            if into:
                self.absorb(into, c)
        action = self.action(broken + working)
        action_rows = [r for r in broken + working if action and r["key"] == action["row"]]
        reached = {p for o in self.obs.values() for p in o["parts"] if o["result"] in ("works", "broken")}
        # What the tests claim they went through ("aimed"); measured coverage ("ran") is not in 0.5.0.
        parts = {"how": "aimed", "total": len(self.parts), "seen": sum(1 for p in self.parts if p["key"] in reached),
                 "items": [dict(p, name=self.part_name(p), by=[o["id"] for o in self.obs.values()
                                                              if p["key"] in o["parts"]]) for p in self.parts]} \
            if self.parts is not None else None
        claimed = list(dict.fromkeys(k for r in broken for k in r["findings"]))
        ids = list(dict.fromkeys([i for r in working + broken for i in r["items"]] +
                                 [i for u in unseen for i in u["items"]]))
        gone = self.gone_rows()
        observations = {k: {f: v for f, v in o.items() if f not in ("cause", "on_base", "main")}
                        for k, o in list(self.obs.items()) + [(o["id"], o) for g in self.gone.values() for o in g["obs"]]}
        return {"v": V, "headline": self.headline(action_rows), "change": self.change(working + broken),
                "counts": {"working": len(working), "broken": len(broken), "unseen": len(unseen),
                           "unchanged": len(existing)},
                "action": action, "working": working, "broken": broken,
                "unseen": {"count": len(unseen), "items": unseen},
                # What the change no longer does: off the story and out of every count, one closed line at the foot.
                "gone": {"count": len(gone), "items": gone},
                "unchanged": {"count": len(existing), "works": sum(1 for o in existing if o["result"] == "works"),
                              "broken": sum(1 for o in existing if o["result"] == "broken"),
                              "items": [o["id"] for o in existing]},
                "parts": parts, "observations": observations, "detail": self.detail(ids),
                "claimed_findings": claimed, "sections": [],
                # What it was built from, never when: the page is a pure function of its inputs, so the same card
                # builds the same page (a status read in flow home equals the command's, and nothing is pushed as a
                # change when nothing changed).
                "from": {"report": report_hash(self.folder), "walkthrough": self.walk.get("generated")}}


def build(task_dir, status, walk, behaviours, evidence, decisions, asks=None):
    """The evidence page (app/docs/shapes-page.md). `behaviours` are lib/flowrecord.py build_behaviours' (with their
    `_scenarios` and `_section` links), `evidence` and `decisions` the record's. `asks`, when a dict, gathers each slot
    the page has no words for yet ({slot: [{given}]}), for the caption and fold passes (lib/flowplain.py)."""
    return Builder(task_dir, status, walk, behaviours, evidence, decisions, asks).build()


def stand_in_line(name):
    """What a row says of a test that passed only with a stand-in (app/src/shared/page.ts standInLine)."""
    return "Passed with the %s stand-in; the real check waits for setup" % name


WHY = {"read_in_code": "read in the code", "not_tested": "no test went through it", "waits_on_you": "waits on your step",
       "couldnt_run": "couldn't run", "skipped": "you skipped it", "code_not_run": "changed code no test went through"}


def text(page):
    """The page in plain lines, for `flow record --page`: the change (else the headline), the strip, then each group by
    its titles."""
    if not isinstance(page, dict):
        return "No evidence page yet: the record has none."
    c = page["counts"]
    un = page["unchanged"]
    shifts = (page.get("change") or {}).get("shifts") or []
    lines = [page["headline"]["text"]] if page.get("headline") and not shifts else []
    if shifts:
        lines.append("The change:")
        for s in shifts:
            if s.get("was"):
                lines.append("  Was: %s%s" % (s["was"], " (from the code)" if s.get("was_from") != "seen" else ""))
            lines.append("  Now: %s%s" % (s["now"], "" if s["rows"] else " (not seen running yet)"))
        lines.append("")
    lines.append("%d seen working · %d %s · %d never seen running · %s" % (
        c["working"], c["broken"], "doesn't work" if c["broken"] == 1 else "don't work", c["unseen"], "%d check%s on existing behaviour" % (
            un["count"], "" if un["count"] == 1 else "s") if un["count"] else "no checks on existing behaviour"))
    if page.get("action"):
        lines += ["", "The change in action:"] + ["  %d. %s" % (i, f["caption"]) for i, f in
                                                  enumerate(page["action"]["frames"], 1)]
    if page["working"]:
        lines += ["", "Seen working:"] + ["  - %s%s" % (r["title"], " (last seen working on %s; changed since)" % r["commit"]
                                                         if r.get("commit") and not r.get("fresh", True) else
                                                         " (ran on older code)" if r.get("older") else "")
                                         + (" (%s)" % ("part of it: " + stand_in_line(r["stand_in"]).lower()
                                                       if r.get("stand_in") else "part of it waits on your step")
                                            if r.get("waits") else "")
                                         for r in page["working"]]
    if page["broken"]:
        lines += ["", "Doesn't work:"]
        for r in page["broken"]:
            lines.append("  - %s" % r["title"])
            if r["seen"] and r["seen"] != r["title"]:
                lines.append("      Saw: %s" % r["seen"])
            if r["expected"]:
                lines.append("      Expected: %s" % r["expected"])
    if page["unseen"]["items"]:
        lines += ["", "Never seen running:"] + ["  - %s (%s)" % (u["title"], stand_in_line(u["stand_in"])
                                                                 if u.get("stand_in") else WHY[u["why"]])
                                                for u in page["unseen"]["items"]]
    if un["count"]:
        lines += ["", "Nothing else changed: %d check%s on existing behaviour, %s." % (
            un["count"], "" if un["count"] == 1 else "s",
            "all work" if not un["broken"] else "%d broken" % un["broken"])]
    if (page.get("gone") or {}).get("items"):
        lines += ["", "No longer in this change:"] + ["  - %s (%s)" % (g["title"], g["why"])
                                                      for g in page["gone"]["items"]]
    if page.get("parts"):
        p = page["parts"]
        lines.append("The tests went through %d of %d changed parts%s." % (
            p["seen"], p["total"], " (as the tests aimed them)" if p["how"] == "aimed" else ""))
    return "\n".join(lines)
