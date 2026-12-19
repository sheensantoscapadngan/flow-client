"""The evidence page of a change's Behaviour tab (`record.page`, app/docs/shapes-page.md): rows only for what was seen
running, each fact once, the words captions to the pictures.

lib/flowrecord.py build() calls build() last, with what it already read. It is pure over the task folder's files: the
test report, the walkthrough, the person's observations, the scenario registry (lib/flowscenarios.py), the changed
parts, and the answers the caption and fold passes kept (lib/flowplain.py). No model and no network: a slot the page
has no words for falls back to the test's own, and `asks` collects it for the next caption pass (`flow record
--plain`).

What the page holds, and where everything else is:
- Seen working: a cell per scenario of the change, from its passing cases.
- Doesn't work: one row per problem a test or the person saw failing, with the findings it folds; those findings are
  `claimed_findings`, which the Findings and Decisions tabs leave out.
- Never seen running: the change's items and parts no test went through, and the tests that waited on the person or
  could not run. A finding only read in the code is never here: it stays on Findings or Decisions.
- One line for the checks on existing behaviour.

Stdlib only.
"""
import hashlib
import json
import re
import time
from pathlib import Path

import flowplain
import flowrecord as fr
import flowscenarios

V = 1
# A step that takes this long is worth a reviewer's attention (the person's threshold, 2026-12-19).
SLOW_MS = 3000
# Two causes this close in one file, outside any changed part's lines, are one place.
PLACE_LINES = 15
PARTS_FILE = "changed-parts.json"
RESULT = {"pass": "works", "fail": "broken", "needs-you": "waits", "untestable": "couldnt"}
# The walkthrough items that can be never seen running; Feel rows and what changed underneath are detail only.
UNSEEN_KINDS = ("criterion", "scenario", "journeys", "screens", "rules", "contracts", "existing_users", "outputs")
UNSEEN_ORDER = ("waits_on_you", "couldnt_run", "skipped", "not_tested", "read_in_code", "code_not_run")
CHECKED = ("confirmed", "observed")
REF = re.compile(r"^(?P<file>[^:]+):(?P<line>\d+)")


def clean(text):
    return " ".join(str(text or "").split())


def report_hash(task_dir):
    try:
        return hashlib.sha256((Path(task_dir) / "test-report.md").read_bytes()).hexdigest()[:16]
    except OSError:
        return None


def checked(f):
    """A finding known to be real: confirmed against the code, or a failing test (nothing raw reaches the page)."""
    return f.get("verified") in CHECKED or f.get("confirmation_verdict") in ("valid", "observed") or (
        f.get("review") == "test" and bool(f.get("scenario")))


def changed_parts(task_dir):
    """The change's parts: [{key, file, function, lines}], from lib/flowscenarios.py when it has them, else the task
    folder's changed-parts.json; None when neither says."""
    found = None
    get = getattr(flowscenarios, "changed_parts", None)
    if callable(get):
        try:
            found = get(task_dir)
        except Exception:  # noqa: BLE001 - the parts only add a line; the page stands without them
            found = None
    if found is None:
        data = fr.read_json(Path(task_dir) / PARTS_FILE)
        found = data.get("parts") if isinstance(data, dict) else None
    if not isinstance(found, list):
        return None
    return [{"key": str(p["key"]), "file": p.get("file"), "function": p.get("function"),
             "lines": p.get("lines") if isinstance(p.get("lines"), str) else None}
            for p in found if isinstance(p, dict) and p.get("key")]


def line_range(text):
    m = re.match(r"^(\d+)(?:-(\d+))?$", str(text or ""))
    return (int(m.group(1)), int(m.group(2) or m.group(1))) if m else None


def same_place(a, b, parts):
    """Whether two causes ({file, line}) are one place: the same file, and inside one changed part's lines, or within
    PLACE_LINES of each other."""
    if not a or not b or not a.get("file") or a.get("file") != b.get("file"):
        return False
    la, lb = a.get("line"), b.get("line")
    if not isinstance(la, int) or not isinstance(lb, int):
        return False
    for p in parts or ():
        r = line_range(p.get("lines"))
        if p.get("file") == a["file"] and r and r[0] <= la <= r[1] and r[0] <= lb <= r[1]:
            return True
    return abs(la - lb) <= PLACE_LINES


def place_of(refs):
    for r in refs or ():
        m = REF.match(str(r))
        if m:
            return {"file": m.group("file"), "line": int(m.group("line"))}
    return None


def cases(sc, folder):
    """A scenario's cases as the page reads them: its checks with ids (c1, c2, ... by position when the pass gave
    none), each frame reference checked against the scenario's own media; a scenario with no checks is one case, c0,
    from its expected outcome and what it saw. Lane T's flowscenarios.cases is used when the engine has it."""
    own = getattr(flowscenarios, "cases", None)
    if callable(own):
        try:
            found = own(sc)
            if isinstance(found, list) and found:
                return found
        except Exception:  # noqa: BLE001 - fall back to reading the checks here
            pass
    shots = [p for p in sc.get("screenshots") or [] if isinstance(p, str)]
    n_ex = len(flowscenarios.exchanges(sc))
    n_steps = len([s for s in sc.get("steps") or [] if isinstance(s, dict)])
    checks = [c for c in sc.get("checks") or [] if isinstance(c, dict) and clean(c.get("what"))]
    if not checks:
        return [{"id": "c0", "what": clean(sc.get("expected")) or clean(sc.get("name")),
                 "result": sc.get("result"), "seen": clean(sc.get("seen")) or None,
                 "actual": clean(sc.get("actual")) or None, "shot": None, "exchange": None, "step": None,
                 "input": None, "file": sc.get("file"), "line": sc.get("line")}]
    out, used = [], set()
    for n, c in enumerate(checks, 1):
        cid = str(c.get("id")) if re.match(r"^c\d{1,3}$", str(c.get("id") or "")) else "c%d" % n
        cid = cid if cid not in used else "c%d" % n
        used.add(cid)
        shot = c.get("shot") if c.get("shot") in shots else None
        ex = c.get("exchange") if isinstance(c.get("exchange"), int) and 0 <= c["exchange"] < n_ex else None
        step = c.get("step") if isinstance(c.get("step"), int) and 0 <= c["step"] < n_steps else None
        result = c.get("result") if c.get("result") in ("pass", "fail") else (
            None if sc.get("result") in ("pass", "fail") else sc.get("result"))
        out.append({"id": cid, "what": clean(c.get("what")), "result": result, "seen": clean(c.get("seen")) or None,
                    "actual": clean(c.get("actual")) or None, "shot": shot, "exchange": ex, "step": step,
                    "input": clean(c.get("input")) or None, "file": c.get("file") or None,
                    "line": c.get("line") if isinstance(c.get("line"), int) else None})
    return out


def fallback_frames(sc, view, folder, n_cases):
    """The frames a scenario gives cases that name none: its screenshots in order, then its exchanges, then its
    video's poster."""
    shots = [p for p in (view.get("screenshots") or sc.get("screenshots") or []) if isinstance(p, str)
             and (folder / p).is_file()]
    if shots:
        return [{"kind": "shot", "src": shots[min(i, len(shots) - 1)]} for i in range(n_cases)]
    ex = flowscenarios.exchanges(sc)
    if ex:
        return [{"kind": "exchange", "exchange": ex[min(i, len(ex) - 1)]} for i in range(n_cases)]
    video = view.get("video")
    poster = str(Path(video).with_suffix(".jpg")) if isinstance(video, str) else None
    if poster and (folder / poster).is_file():
        return [{"kind": "poster", "src": poster}] * n_cases
    return [None] * n_cases


def pending(task_dir):
    """Whether the caption pass has words to write: a case that needs a caption, or a changed part with no name, and
    no answer kept for it. Cheap (the report, the parts and the kept answers), for deciding to start the pass."""
    cache = flowplain.captions(task_dir)
    folder = Path(task_dir)
    for sc in fr.test_scenarios(task_dir):
        if fr.project_check(sc):
            continue
        for case in cases(sc, folder):
            c = dict(case, result=case["result"] or sc.get("result"))
            if flowplain.needs_caption(c, sc) and flowplain.slot_key(
                    "captions", flowplain.case_input(sc, c)) not in cache.get("captions", {}):
                return True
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
        self.obs = {}

    # ------------------------------------------------------------------------------------------- slots and links

    def ask(self, slot, given):
        """The kept answer for a slot, else None; a slot never asked is added to `asks` for the next caption pass."""
        text = flowplain.answer(self.cache, slot, given)
        if text is None and self.asks is not None and flowplain.slot_key(slot, given) not in self.cache.get(slot, {}):
            self.asks.setdefault(slot, []).append({"given": given})
        return text

    def items_of(self):
        """{scenario id: [behaviour ids]} the scenario shows: what the record links it to, less the walkthrough's
        links made against an earlier meaning of its id (lib/flowscenarios.py holding)."""
        reg = flowscenarios.registry(self.folder) if hasattr(flowscenarios, "registry") else {}
        holding = getattr(flowscenarios, "holding", None)
        written = {s.get("id"): s.get("written") or self.walk.get("generated")
                   for s in self.walk.get("sections") or [] if isinstance(s, dict)}
        stale = set()
        if callable(holding) and (reg.get("items") or {}):
            for b in self.behaviours.values():
                links = [str(s) for s in b.get("_scenarios") or []]
                if not links or not b.get("_section"):
                    continue
                kept = set(holding(reg, links, written.get(b["_section"]), fr.said(b), self.report))
                stale |= {(b["id"], s) for s in links if s not in kept}
        out = {}
        for e in self.evidence.values():
            if e.get("kind") == "test":
                sid = str(e.get("scenario"))
                out[sid] = [p for p in e.get("proves") or [] if (p, sid) not in stale and p in self.behaviours]
        return out

    # ------------------------------------------------------------------------------------------- observations

    def observations(self):
        items_of = self.items_of()
        names = {}
        aimed = any(isinstance(sc.get("parts"), list) for sc in self.report)
        for sc in self.report:
            if fr.project_check(sc):
                continue
            sid = str(sc["id"])
            view = self.views.get(sid, {})
            ev = self.evidence.get("test:%s" % sid) or {}
            kind = sc.get("kind") if sc.get("kind") in ("change", "existing") else "change"
            parts = [str(p) for p in sc.get("parts") or [] if isinstance(p, str)] if isinstance(sc.get("parts"),
                                                                                                list) else []
            how = sc.get("parts_how") if sc.get("parts_how") in ("ran", "aimed") else ("aimed" if parts else None)
            skipped = flowscenarios.person_skipped(sc)
            found = cases(sc, self.folder)
            backs = fallback_frames(sc, view, self.folder, len(found))
            exchanges = flowscenarios.exchanges(sc)
            steps = [s for s in sc.get("steps") or [] if isinstance(s, dict)]
            video = view.get("video") if isinstance(view.get("video"), str) else None
            names[sid] = clean(sc.get("name"))
            for case, back in zip(found, backs):
                raw = case["result"] or sc.get("result")
                result = "skipped" if skipped else RESULT.get(raw, "couldnt")
                oid = "%s/%s" % (sid, case["id"])
                given = flowplain.case_input(sc, dict(case, result=raw))
                # A scenario with no checks of its own is one case, said by its plain words (lib/flowplain.py).
                caption = case["seen"] or (fr.plain_words(ev.get("saw_plain")) if case["id"] == "c0" else None) \
                    or (self.ask("captions", given)
                                           if flowplain.needs_caption(dict(case, result=raw), sc) else None) \
                    or (case["what"] if result == "works" else None) or case["actual"] \
                    or clean(sc.get("note")) or case["what"]
                if case["shot"] and (self.folder / case["shot"]).is_file():
                    frame = {"kind": "shot", "src": case["shot"]}
                elif case["exchange"] is not None:
                    frame = {"kind": "exchange", "exchange": exchanges[case["exchange"]]}
                else:
                    frame = back
                frames = [dict(frame, caption=caption, obs=oid)] if frame else []
                step = steps[case["step"]] if case["step"] is not None else None
                self.obs[oid] = {
                    "id": oid, "scenario": sid, "case": case["id"], "source": "test", "kind": kind, "result": result,
                    "what": case["what"], "caption": caption, "expected": case["what"] if result == "broken" else None,
                    "frames": frames, "video": video,
                    "step": {"name": clean(step.get("name")), "ms": step.get("ms")} if step else None,
                    "input": case["input"], "items": items_of.get(sid, []), "parts": parts, "parts_how": how,
                    "finding": None, "related": True,
                    "cause": {"file": case["file"], "line": case["line"]} if case["file"] else (
                        {"file": sc.get("file"), "line": sc.get("line")} if sc.get("file") else None),
                    "regression": sc.get("regression") is True, "main": sc.get("main") is True,
                    "at": ev.get("at") or view.get("ran_at"), "fresh": bool(ev.get("fresh", True)),
                    **({"older": True} if ev.get("older") else {}),
                    **({"kept": ev["kept"]} if ev.get("kept") else {}),
                    **({"accepted": ev["accepted"]} if ev.get("accepted") else {})}
            self.slow_steps(sc, sid, kind, steps, items_of.get(sid, []), parts, how, ev, view)
        # A failure is about the change unless it is on existing behaviour, went through no changed part, and passed
        # on the base branch no differently (the person's rule, 2026-12-19). A pass that named no parts says nothing
        # either way, so every failure counts.
        for o in self.obs.values():
            if o["result"] == "broken" and o["kind"] == "existing" and aimed and not o["parts"] \
                    and not o["regression"]:
                o["related"] = False
        self.observed_by_you()
        self.slow_waits(names, items_of)
        self.changed_words()

    def slow_steps(self, sc, sid, kind, steps, items, parts, how, ev, view):
        shots = [p for p in (view.get("screenshots") or sc.get("screenshots") or []) if isinstance(p, str)]
        n = 0
        for i, s in enumerate(steps):
            ms = s.get("ms")
            if not isinstance(ms, (int, float)) or isinstance(ms, bool) or ms < SLOW_MS or ms >= fr.BACKGROUND_MS:
                continue
            n += 1
            oid = "%s/slow%d" % (sid, n)
            caption = "%s took %.1f s" % (clean(s.get("name")) or "A step", ms / 1000.0)
            shot = next((c.get("shot") for c in sc.get("checks") or [] if isinstance(c, dict) and c.get("step") == i
                         and c.get("shot") in shots), None)
            self.obs[oid] = {"id": oid, "scenario": sid, "case": None, "source": "test", "kind": kind,
                             "result": "works", "what": caption, "caption": caption, "expected": None,
                             "frames": [{"kind": "shot", "src": shot, "caption": caption, "obs": oid}]
                             if shot and (self.folder / shot).is_file() else [],
                             "video": None, "step": {"name": clean(s.get("name")), "ms": ms}, "input": None,
                             "items": items, "parts": parts, "parts_how": how, "finding": None, "related": True,
                             "slow": True, "at": ev.get("at"), "fresh": bool(ev.get("fresh", True))}

    def slow_waits(self, names, items_of):
        """A Feel wait the walkthrough marks slow (over a second with nothing moving), when its scenario's own steps
        did not already say so."""
        feel = next((fr.section_block(s) for s in self.walk.get("sections") or [] if isinstance(s, dict)
                     and s.get("id") == "feel"), None) or {}
        for w in feel.get("waits") or []:
            if not isinstance(w, dict) or w.get("slow") is not True or fr.unattended(w, "waits"):
                continue
            sid = str(w.get("scenario") or "")
            if sid not in names or w.get("id") not in self.behaviours:
                continue
            step = clean(w.get("step"))
            if any(o.get("slow") and o["scenario"] == sid and o["step"]["name"].lower() == step.lower()
                   for o in self.obs.values()):
                continue
            ms = w.get("ms") if isinstance(w.get("ms"), (int, float)) else None
            oid = "%s/wait-%s" % (sid, w["id"])
            caption = "%s took %.1f s" % (step, ms / 1000.0) if ms else "%s keeps you waiting" % step
            kind = next((o["kind"] for o in self.obs.values() if o["scenario"] == sid), "change")
            self.obs[oid] = {"id": oid, "scenario": sid, "case": None, "source": "test", "kind": kind,
                             "result": "works", "what": caption, "caption": caption, "expected": None, "frames": [],
                             "video": None, "step": {"name": step, "ms": ms}, "input": None,
                             "items": items_of.get(sid, []), "parts": [], "parts_how": None, "finding": None,
                             "related": True, "slow": True, "at": None, "fresh": True}

    def changed_words(self):
        """A Feel copy row that rewrites words people already knew (`before`), shown by a scenario that ran."""
        feel = next((fr.section_block(s) for s in self.walk.get("sections") or [] if isinstance(s, dict)
                     and s.get("id") == "feel"), None) or {}
        for c in feel.get("copy") or []:
            if not isinstance(c, dict) or not c.get("id") or not clean(c.get("before")) or not clean(c.get("text")):
                continue
            if clean(c["before"]) == clean(c["text"]):
                continue
            b = self.behaviours.get(str(c["id"])) or {}
            by = [s for s in b.get("_scenarios") or [] if any(o["scenario"] == s and o["result"] == "works"
                                                               for o in self.obs.values())]
            if not by:
                continue
            sid = by[0]
            oid = "copy:%s" % c["id"]
            caption = '%s now reads "%s" (was "%s")' % (clean(c.get("where")) or "It", clean(c["text"]),
                                                        clean(c["before"]))
            first = next((f for o in self.obs.values() if o["scenario"] == sid for f in o["frames"]
                          if f["kind"] == "shot"), None)
            self.obs[oid] = {"id": oid, "scenario": sid, "case": None, "source": "test", "kind": "change",
                             "result": "works", "what": caption, "caption": caption, "expected": None,
                             "frames": [dict(first, caption=caption, obs=oid)] if first else [], "video": None,
                             "step": None, "input": None, "items": [str(c["id"])], "parts": [], "parts_how": None,
                             "finding": None, "related": True, "words": True, "at": None, "fresh": True}

    def observed_by_you(self):
        for e in self.evidence.values():
            if e.get("kind") != "observation":
                continue
            oid = str(e["id"])
            result = {"holds": "works", "fails": "broken"}.get(e.get("result"), "couldnt")
            caption = clean(e.get("observed"))
            shots = [p for p in (e.get("media") or {}).get("screenshots") or [] if isinstance(p, str)
                     and (self.folder / p).is_file()]
            self.obs[oid] = {"id": oid, "scenario": None, "case": None, "source": "you", "kind": "change",
                             "result": result, "what": caption, "caption": caption,
                             "expected": None, "frames": [{"kind": "shot", "src": p, "caption": caption, "obs": oid}
                                                          for p in shots],
                             "video": None, "step": None, "input": None,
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
        # 2. The place of the cause: the failing case's own, its test finding's, and each finding's file and line.
        cause = {}
        for o in bad:
            own = o.get("cause")
            via = findings.get(o["finding"]) if o["finding"] else None
            cause["o:" + o["id"]] = own if own and own.get("line") else (
                {"file": via.get("file"), "line": via.get("line")} if via and via.get("file") else own)
        for f in findings.values():
            if f.get("file") and isinstance(f.get("line"), int) and not (f.get("scenario") in unrelated):
                cause["f:" + f["key"]] = {"file": f["file"], "line": f["line"]}
        keys = list(cause)
        for i, a in enumerate(keys):
            for b in keys[i + 1:]:
                if (a.startswith("o:") or b.startswith("o:")) and same_place(cause[a], cause[b], self.parts):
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
        title = clean(lead_finding.get("title")) if lead_finding else None
        if not title and len(obs) > 1:
            title = self.ask("problems", flowplain.problem_input(key, obs))
        items = list(dict.fromkeys(i for o in obs for i in o["items"]))
        return {"key": key, "group": "broken", "title": title or lead["caption"], "seen": lead["caption"],
                "expected": lead["expected"], "obs": [o["id"] for o in obs],
                "frames": [f for o in obs for f in o["frames"]], "items": items,
                "findings": [f["key"] for f in review + tests], "decisions": [],
                "fresh": all(o["fresh"] for o in obs), **({"older": True} if any(o.get("older") for o in obs) else {}),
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
                (r for r in broken if place and any(same_place(place, c, self.parts) for c in r["_cause"])), None)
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
            title = (clean(sc.get("seen")) or fr.plain_words((self.evidence.get("test:%s" % sid) or {})
                                                             .get("saw_plain")) or clean(sc.get("name"))) \
                if every and len(real) > 1 else real[0]["caption"]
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
            merged.append(self.cell("item:%s" % item, clean(b.get("statement")) or cs[0]["title"], obs, faults))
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
        return {"key": key, "group": "working", "title": title, "seen": lead["caption"], "expected": None,
                "obs": [o["id"] for o in obs], "frames": [f for o in obs for f in o["frames"]],
                "items": [i for i in dict.fromkeys(i for o in obs for i in o["items"]) if i not in faults],
                "findings": [], "decisions": [], "fresh": all(o["fresh"] for o in obs),
                **({"older": True} if any(o.get("older") for o in obs) else {}),
                "parts": list(dict.fromkeys(p for o in obs for p in o["parts"]))}

    # ------------------------------------------------------------------------------------------- the rest

    def unseen(self, shown):
        """The change's own items and parts no test went through, and the tests that waited or could not run. Never a
        fault (an item stating a defect): that is a finding, read in the code, unless a failure showed it."""
        out = []
        for bid in self.order:
            b = self.behaviours[bid]
            if b.get("fault") or b.get("kind") not in UNSEEN_KINDS or b.get("origin") not in ("intended", "built") \
                    or b.get("shows") or b.get("context"):
                continue
            if bid in shown or any(f in shown for f in b.get("facets") or []):
                continue
            out.append({"key": "item:%s" % bid, "title": clean(b.get("statement")),
                        "why": "read_in_code" if bid in self.read else "not_tested", "finding": None,
                        "items": [bid], "refs": list(b.get("code") or []), "action": "show"})
        waits = {}
        for o in self.obs.values():
            if o["source"] == "test" and o["result"] in ("waits", "couldnt", "skipped") and o["scenario"] not in waits:
                waits[o["scenario"]] = o
        for sid, o in waits.items():
            sc = next((s for s in self.report if str(s["id"]) == sid), {})
            why = {"waits": "waits_on_you", "couldnt": "couldnt_run", "skipped": "skipped"}[o["result"]]
            out.append({"key": "scenario:%s" % sid, "title": clean(sc.get("name")) or o["what"], "why": why,
                        "finding": None, "items": o["items"], "refs": [],
                        "action": {"waits_on_you": "step", "couldnt_run": "retest"}.get(why)})
        if self.parts is not None:
            reached = {p for o in self.obs.values() for p in o["parts"] if o["result"] in ("works", "broken")}
            for p in self.parts:
                if p["key"] not in reached:
                    out.append({"key": "part:%s" % p["key"], "title": self.part_name(p), "why": "code_not_run",
                                "finding": None, "items": [], "refs": [
                                    "%s:%s" % (p["file"], line_range(p["lines"])[0]) if p.get("file")
                                    and line_range(p.get("lines")) else p.get("file")] if p.get("file") else [],
                                "action": None})
        out.sort(key=lambda u: UNSEEN_ORDER.index(u["why"]))
        return out

    def part_name(self, p):
        return self.ask("parts", flowplain.part_input(p)) or (
            "%s in %s" % (p["function"], p["file"]) if p.get("function") and p.get("file") else p.get("file")
            or p["key"])

    def action(self, rows):
        """The change in action: the main scenario's row, else the first change scenario with a video, else the
        first with a frame; its key frames in step order."""
        test_rows = [r for r in rows if any(self.obs[o]["source"] == "test" for o in r["obs"])]
        main = next((str(s["id"]) for s in self.report if s.get("main") is True), None)
        pick, how = None, "first"
        if main:
            pick = next((r for r in test_rows if any(self.obs[o]["scenario"] == main for o in r["obs"])), None)
            how = "main" if pick else how
        if not pick:
            pick = next((r for r in test_rows if any(self.obs[o]["video"] for o in r["obs"])), None) or next(
                (r for r in test_rows if r["frames"]), None)
        if not pick:
            return None
        sid = main if how == "main" else next(self.obs[o]["scenario"] for o in pick["obs"] if self.obs[o]["scenario"])
        own = [o for o in self.obs.values() if o["scenario"] == sid and o["source"] == "test" and o["frames"]]
        steps = [s for s in next((s for s in self.report if str(s["id"]) == sid), {}).get("steps") or []
                 if isinstance(s, dict)]
        names = [clean(s.get("name")) for s in steps]
        own.sort(key=lambda o: names.index(o["step"]["name"]) if o["step"] and o["step"]["name"] in names
                 else len(names))
        frames, seen = [], set()
        for o in own:
            for f in o["frames"]:
                mark = f.get("src") or json.dumps(f.get("exchange"), sort_keys=True)
                if mark not in seen:
                    seen.add(mark)
                    frames.append(f)
        video = next((self.obs[o]["video"] for o in pick["obs"] if self.obs[o]["video"]), None)
        return {"row": pick["key"], "frames": frames, "video": video, "from": how}

    def headline(self, action_rows):
        """One sentence on what the change does and for whom: the caption pass's, from the card's title and the main
        scenario's captions; until it answers, the card's title (a PR's, or the plan's ticket), never a branch name."""
        task = self.status.get("task") or {}
        title = clean(task.get("title"))
        if title and title in (clean(task.get("branch")), clean(task.get("name"))):
            title = ""
        main = [self.obs[o]["caption"] for r in action_rows for o in r["obs"]]
        if title or main:
            text = self.ask("headline", flowplain.headline_input(title, main))
            if text:
                return {"text": text, "from": "caption"}
        if title:
            return {"text": title, "from": "pr" if (task.get("kind") or self.status.get("kind")) == "review"
                    else "plan"}
        return None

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
            out[bid] = {"kind": b.get("kind"), "title": clean(b.get("statement")), "before": b.get("before"),
                        "after": b.get("after"), "why": b.get("why"), "refs": list(b.get("code") or []),
                        "decisions": about.get(bid, [])}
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
        # A fact is in one place: what a failure is about is in its broken row, not also in a passing case's cell.
        in_broken = {i for r in broken for i in r["items"]}
        for r in working:
            r["items"] = [i for i in r["items"] if i not in in_broken]
        for r in working + broken:
            r["decisions"] = list(dict.fromkeys(d for k in r["items"] + r["findings"] for d in decided.get(k, [])))
        order = {str(s["id"]): i for i, s in enumerate(self.report)}
        broken.sort(key=lambda r: (order.get(self.obs[r["obs"][0]]["scenario"], len(order)), r["obs"][0]))
        for r in broken:
            r.pop("_cause", None)
        action = self.action(broken + working)
        action_rows = [r for r in broken + working if action and r["key"] == action["row"]]
        reached = {p for o in self.obs.values() for p in o["parts"] if o["result"] in ("works", "broken")}
        how = next((o["parts_how"] for o in self.obs.values() if o["parts_how"] == "ran"), None) or "aimed"
        parts = {"how": how, "total": len(self.parts), "seen": sum(1 for p in self.parts if p["key"] in reached),
                 "items": [dict(p, name=self.part_name(p), by=[o["id"] for o in self.obs.values()
                                                              if p["key"] in o["parts"]]) for p in self.parts]} \
            if self.parts is not None else None
        claimed = list(dict.fromkeys(k for r in broken for k in r["findings"]))
        ids = list(dict.fromkeys([i for r in working + broken for i in r["items"]] +
                                 [i for u in unseen for i in u["items"]]))
        observations = {k: {f: v for f, v in o.items() if f not in ("cause", "regression", "main")}
                        for k, o in self.obs.items()}
        return {"v": V, "headline": self.headline(action_rows),
                "counts": {"working": len(working), "broken": len(broken), "unseen": len(unseen),
                           "unchanged": len(existing)},
                "action": action, "working": working, "broken": broken,
                "unseen": {"count": len(unseen), "items": unseen},
                "unchanged": {"count": len(existing), "works": sum(1 for o in existing if o["result"] == "works"),
                              "broken": sum(1 for o in existing if o["result"] == "broken"),
                              "items": [o["id"] for o in existing]},
                "parts": parts, "observations": observations, "detail": self.detail(ids),
                "claimed_findings": claimed, "sections": [],
                "from": {"report": report_hash(self.folder), "walkthrough": self.walk.get("generated"),
                         "built": time.strftime("%Y-%m-%dT%H:%M:%S")}}


def build(task_dir, status, walk, behaviours, evidence, decisions, asks=None):
    """The evidence page (app/docs/shapes-page.md). `behaviours` are lib/flowrecord.py build_behaviours' (with their
    `_scenarios` and `_section` links), `evidence` and `decisions` the record's. `asks`, when a dict, gathers each slot
    the page has no words for yet ({slot: [{given}]}), for the caption and fold passes (lib/flowplain.py)."""
    return Builder(task_dir, status, walk, behaviours, evidence, decisions, asks).build()


WHY = {"read_in_code": "read in the code", "not_tested": "no test went through it", "waits_on_you": "waits on your step",
       "couldnt_run": "couldn't run", "skipped": "you skipped it", "code_not_run": "changed code no test went through"}


def text(page):
    """The page in plain lines, for `flow record --page`: the headline, the strip, then each group by its titles."""
    if not isinstance(page, dict):
        return "No evidence page yet: the record has none."
    c = page["counts"]
    un = page["unchanged"]
    lines = [page["headline"]["text"]] if page.get("headline") else []
    lines.append("%d seen working · %d %s · %d never seen running · %s" % (
        c["working"], c["broken"], "doesn't work" if c["broken"] == 1 else "don't work", c["unseen"], "%d check%s on existing behaviour" % (
            un["count"], "" if un["count"] == 1 else "s") if un["count"] else "no checks on existing behaviour"))
    if page.get("action"):
        lines += ["", "The change in action:"] + ["  %d. %s" % (i, f["caption"]) for i, f in
                                                  enumerate(page["action"]["frames"], 1)]
    if page["working"]:
        lines += ["", "Seen working:"] + ["  - %s%s" % (r["title"], " (ran on older code)" if r.get("older") else "")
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
        lines += ["", "Never seen running:"] + ["  - %s (%s)" % (u["title"], WHY[u["why"]])
                                                for u in page["unseen"]["items"]]
    if un["count"]:
        lines += ["", "Nothing else changed: %d check%s on existing behaviour, %s." % (
            un["count"], "" if un["count"] == 1 else "s",
            "all work" if not un["broken"] else "%d broken" % un["broken"])]
    if page.get("parts"):
        p = page["parts"]
        lines.append("The tests went through %d of %d changed parts%s." % (
            p["seen"], p["total"], " (as the tests aimed them)" if p["how"] == "aimed" else ""))
    return "\n".join(lines)
