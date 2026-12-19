#!/usr/bin/python3
"""Tests the living record (design.md section 19): python3 tests/record_test.py [unit|cli|api]

Behaviours, decisions and evidence are built from what flow writes, linked by id, with each behaviour's status
derived from its links; people record decisions (checked for conflicts by a cheap agent pass) and observations; a
card's record is kept in the repository's store in flow's private folder and searched with `flow record`. The unit
part runs lib/flowrecord.py on a hand-made task folder; the cli and api parts run flow itself with stand-in agents
(tests/fake_agent.py, and a stand-in for the conflict check) and a throwaway HOME, as tests/run.py does.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FLOW = os.path.join(ROOT, "bin", "flow")
sys.path.insert(0, os.path.join(ROOT, "lib"))
import flowrecord as fr  # noqa: E402

TMP = tempfile.mkdtemp(prefix="flow-record-tests-")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def md(path, title, data):
    with open(path, "w") as f:
        f.write("# %s\n\ntext\n\n```json\n%s\n```\n" % (title, json.dumps(data)))


PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xa7V\xbd\xfa\x00\x00\x00\x00IEND\xaeB`\x82")


def sample_task(name, walkthrough=True, plan_json=True):
    """A build task folder as flow leaves it after a run with the walkthrough and a test pass, and its status."""
    d = os.path.join(TMP, name)
    os.makedirs(os.path.join(d, "test-shots"))
    os.makedirs(os.path.join(d, "test-videos"))
    os.makedirs(os.path.join(d, "conversations"))
    open(os.path.join(d, "test-shots", "T1-1-end.png"), "wb").write(PNG)
    open(os.path.join(d, "test-videos", "T1.webm"), "w").write("webm")
    plan = {"plan": "plan", "intended": {"behaves": "An empty list averages to 0"},
            "acceptance_criteria": [{"id": "A1", "text": "The average of numbers is shown", "question": "behaves"},
                                    {"id": "A2", "text": "An empty list averages to 0", "question": "rules"}],
            "open_decisions": [{"id": "Q1", "question": "Round?", "recommended": "round half up",
                                "answer": "round half up", "options": ["round half up", "truncate"]},
                               {"id": "Q2", "question": "Show a hint?", "recommended": "no", "answer": None,
                                "options": ["no", "yes"], "when": "The first time a shopper sees an empty list.",
                                "outcomes": [{"option": "yes", "then": "Shoppers see a line saying the list is empty."},
                                             {"option": "maybe", "then": "Not an option."}]}],
            "test_scenarios": [{"id": "T1", "name": "average", "question": "behaves", "proves": ["A1"]},
                               {"id": "T2", "name": "empty", "question": "rules", "proves": ["A2"]}]}
    if plan_json:
        md(os.path.join(d, "plan.md"), "Plan: averages", plan)
    else:
        open(os.path.join(d, "plan.md"), "w").write(
            "# Plan: averages\n\n## Test scenarios\n- **T1: average.** How: open it. Expected: the average. Proves: A1.\n"
            "\n```json\n%s\n```\n" % json.dumps({"plan": "plan", "test_scenarios": [{"id": "T1", "name": "average"}]}))
    md(os.path.join(d, "test-report.md"), "Tests", {"report": "test-report", "scenarios": [
        {"id": "T1", "name": "average", "result": "pass", "actual": "the average", "expected": "the average",
         "screenshots": ["test-shots/T1-1-end.png"], "proves": ["A1"],
         "steps": [{"name": "open the page", "ms": 820}, {"name": "show the average", "ms": 2410}],
         "states_seen": ["loading", "success"]},
        {"id": "T2", "name": "empty", "result": "fail", "note": "returned NaN", "proves": ["A2"]}]})
    with open(os.path.join(d, "conversations", "discuss-s1.jsonl"), "w") as f:
        f.write(json.dumps({"type": "flow", "event": "turn_start", "at": "2026-12-12T10:00:00",
                            "text": "Rounding should be half up, people expect that"}) + "\n")
        f.write(json.dumps({"type": "flow", "event": "turn_start", "at": "2026-12-12T10:05:00",
                            "text": "Drop BUG-1, the list is never that long"}) + "\n")
    if walkthrough:
        sections = [
            {"id": "flows", "title": "Under the hood", "md": "", "raw": "",
             "check": {"claims": 4, "flagged": 1, "unconfirmed": 0, "disputed": 0},
             "data": {"part": "flows", "journeys": [{"id": "J1", "title": "Averaging", "statement":
                                                     "Averaging an empty list returns 0 without dividing.",
                                                     "before": "NaN", "after": "0", "criteria": ["A2"]}],
                      "decisions": [{"id": "DC1", "choice": "Guard in average()", "instead_of": "Guard in callers",
                                     "why": "one place", "about": ["J1"]}]}},
            {"id": "surface", "title": "Contract", "md": "", "raw": "", "check": None, "data": {
                "part": "surface", "screens": [{"id": "S1", "screen": "Average page", "what": "shows 0",
                                                "criteria": ["A2"]},
                                               {"id": "S2", "screen": "Average page", "what": "shows the average",
                                                "shots": [{"shot": "test-shots/T1-1-end.png", "caption": "",
                                                           "state": "default"}]}],
                "contracts": [{"id": "C1", "kind": "cli", "method": None, "path": "calc average", "response": "0",
                               "sibling": {"name": "calc sum", "differences": ["prints 0 where sum prints nothing"]}}]}},
            {"id": "rules", "title": "Rules", "md": "", "raw": "",
             "check": {"claims": 2, "flagged": 0, "unconfirmed": 1, "disputed": 0},
             "data": {"part": "rules", "rules": [{"id": "R1", "statement": "The average of no numbers is 0.",
                                                  "before": "NaN", "after": "0",
                                                  "evidence": {"scenarios": ["T2"]}, "criteria": ["A2"]}]}},
            {"id": "feel", "title": "Feel", "md": "", "raw": "", "check": None,
             "data": {"part": "feel", "waits": [{"id": "FW1", "step": "show the average", "ms": 2410,
                                                 "shows": "a spinner", "scenario": "T1"}]}}]
        json.dump({"generated": "2026-12-12 10:30", "diff": "abc", "sections": sections},
                  open(os.path.join(d, "walkthrough.json"), "w"))
    status = {
        "task": {"name": name}, "stages": [{"name": "implement", "status": "done"},
                                           {"name": "test", "status": "done", "finished": "2026-12-12T10:20:00"}],
        "walkthrough": {"fresh": True, "generated": "2026-12-12 10:30"} if walkthrough else None,
        "plan": {"valid": True, "open_decisions": [{"id": "Q1", "question": "Round?", "recommended": "round half up",
                                                    "answer": "round half up"},
                                                   {"id": "Q2", "question": "Show a hint?", "recommended": "no",
                                                    "answer": None}],
                 "acceptance_criteria": [], "scenarios": []},
        "findings": {"open": [{"key": "BUG-1@aa", "title": "off by one", "question": "behaves", "severity": "high",
                               "failure_scenario": "A long list averages one too low"},
                              {"key": "SEC-1@bb", "title": "leaks", "question": "rules", "severity": "high"}]},
        "test": {"status": "done", "scenarios": [{"id": "T1", "video": "test-videos/T1.webm",
                                                  "screenshots": ["test-shots/T1-1-end.png"]}]},
        "discuss": {"points": [{"id": "D1", "finding": "SEC-1@bb", "decision": "drop",
                                "decided": "2026-12-12T10:06:00"}]},
        "decisions": [{"subject": "plan:Q1", "source": "plan", "question": "Round?", "answer": "round half up",
                       "reason": "", "at": "2026-12-12T09:00:00"},
                      {"subject": "SEC-1@bb", "source": "discuss", "question": "leaks", "answer": "note",
                       "reason": "first take", "at": "2026-12-12T10:01:00"},
                      {"subject": "SEC-1@bb", "source": "discuss", "question": "leaks", "answer": "drop",
                       "reason": "not reachable", "at": "2026-12-12T10:06:00"}],
        "pr": {"url": "https://github.com/o/r/pull/7", "head_sha": "h1", "details": {"head_sha": "h1", "checks": {
            "items": [{"name": "lint", "workflow": "CI", "state": "passing", "conclusion": "success"},
                      {"name": "unit", "workflow": "CI", "state": "failing", "conclusion": "failure"}]}}}}
    return d, status


def by_id(items):
    return {i["id"]: i for i in items}


def unit_test():
    d, status = sample_task("unit")
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    b, dec, ev = by_id(rec["behaviours"]), by_id(rec["decisions"]), by_id(rec["evidence"])
    check(set(["A1", "A2", "J1", "S1", "S2", "C1", "R1", "FW1", "BUG-1@aa", "SEC-1@bb"]) == set(b),
          "behaviours come from the plan's criteria, the walkthrough's parts and the findings")
    check(b["A1"]["uid"] == "unit/A1" and by_id(rec["evidence"])["test:T1"]["uid"] == "unit/test:T1",
          "every entity has a task-scoped uid for the repository's store")
    check(b["S2"]["status"] == "proven" and "test:T1" in b["S2"]["evidence"],
          "a screen is proven by the scenario whose screenshots show it")
    check(b["A1"]["question"] == "behaves" and b["A2"]["question"] == "rules" and b["S1"]["question"] == "looks"
          and b["FW1"]["question"] == "feels", "each behaviour has the question it answers")
    check(b["A1"]["status"] == "proven" and "test:T1" in b["A1"]["evidence"],
          "a criterion is proven by the passing scenario that proves it")
    check(b["A2"]["status"] == "threatened" and b["R1"]["status"] == "threatened",
          "a failing scenario threatens the criterion and the rule it is evidence for")
    check(b["J1"]["status"] == "built" and "codex:flows" in b["J1"]["evidence"]
          and b["J1"]["why_not"] == "Only read in the code, never seen running.",
          "a journey Codex checked without doubts is only built: only what was seen running proves (%r)"
          % b["J1"]["why_not"])
    check(b["S1"]["status"] == "built" and b["S1"]["evidence"] == [], "a screen nothing proves is only built")
    check(b["C1"]["status"] == "built" and "contract:C1" in b["C1"]["evidence"],
          "a contract beside its sibling has that comparison as evidence, which never proves it")
    check(b["BUG-1@aa"]["status"] == "threatened" and b["BUG-1@aa"]["statement"] == "A long list averages one too low",
          "an open finding is a threatened behaviour, stated as what goes wrong")
    check(b["SEC-1@bb"]["status"] == "dropped", "a finding the current decision drops is dropped")
    check(b["A2"]["delivered_by"] == ["J1", "S1", "R1"], "a criterion lists the built items that deliver it")
    t1 = ev["test:T1"]
    check(t1["media"]["video"] == "test-videos/T1.webm" and t1["media"]["screenshots"] == ["test-shots/T1-1-end.png"]
          and t1["steps"][1]["ms"] == 2410 and t1["states_seen"] == ["loading", "success"] and t1["fresh"],
          "test evidence has its media, steps with timings, the states met, and is fresh")
    check(set(t1["proves"]) == {"A1", "S2", "FW1"},
          "test evidence proves its criteria, the screens it shot and Feel's waits (%r)" % t1["proves"])
    check(ev["codex:rules"]["result"] == "unsure" and ev["codex:flows"]["result"] == "holds",
          "a part with claims not confirmed in the code is unsure; a clean check holds")
    check(not any(k.startswith("ci:") for k in ev) and not any(e["kind"] == "ci" for e in rec["evidence"]),
          "GitHub's checks are not evidence: they prove no behaviour, and the pull request sheet shows them")
    check(dec["plan:Q1"]["who"] == "claude-recommended" and dec["plan:Q1"]["options"] == ["round half up", "truncate"],
          "a plan decision answered as recommended says so, with its options")
    check(dec["plan:Q2"]["status"] == "open" and dec["plan:Q2"]["recommended"] == "no"
          and rec["decisions"][0]["id"] == "plan:Q2", "unanswered plan questions are open decisions, first")
    check(dec["plan:Q2"]["when"] == "The first time a shopper sees an empty list."
          and dec["plan:Q2"]["outcomes"] == [{"option": "yes", "then": "Shoppers see a line saying the list is empty."}]
          and dec["plan:Q1"].get("when") is None,
          "an open question says when it matters and what each of its answers means, only for its options (%r)"
          % {k: dec["plan:Q2"].get(k) for k in ("when", "outcomes")})
    check(dec["SEC-1@bb"]["status"] == "superseded" and dec["SEC-1@bb"]["superseded_by"] == "SEC-1@bb#2"
          and dec["SEC-1@bb#2"]["supersedes"] == "SEC-1@bb" and dec["SEC-1@bb#2"]["status"] == "current",
          "a later decision on the same subject supersedes the earlier one")
    check(dec["SEC-1@bb#2"]["about"] == ["SEC-1@bb"] and "SEC-1@bb#2" in b["SEC-1@bb"]["decisions"],
          "a decision on a finding is about that behaviour, and the behaviour lists it")
    frm = dec["SEC-1@bb#2"]["from"] or {}
    check(frm.get("conversation") == "discuss-s1" and frm.get("turn") == 2 and "Drop BUG-1" in frm.get("quote", ""),
          "a discuss decision keeps the turn it came from and the user's words")
    check(dec["walkthrough:DC1"]["about"] == ["A2"] and dec["walkthrough:DC1"]["options"] == [
        "Guard in average()", "Guard in callers"] and dec["walkthrough:DC1"]["question"] ==
        "Guard in average(), or guard in callers?", "the walkthrough's design choices are decisions about the "
        "criteria their journeys show")
    s = rec["summary"]
    check(s["open"] == 1 and s["decisions"] == 3 and s["behaviours"] == 3 and s["proven"] == 1 and s["threatened"] == 2,
          "summary counts current and open decisions, and the standalone behaviours proven (%r)" % s)
    check(b["J1"]["shows"] == ["A2"] and b["S2"]["shows"] == ["A1"] and b["FW1"]["shows"] == ["A1"]
          and b["C1"]["shows"] == [] and set(b["A2"]["facets"]) == {"J1", "S1", "R1"},
          "walkthrough items are facets of the criteria they show; a contract that names none stands alone")

    # Recorded decisions and observations, with the record's links.
    d1 = fr.add_decision(d, {"question": "Should an empty list error?", "chosen": "No, it averages to 0",
                             "why": "callers never check", "about": ["A2"],
                             "from": {"conversation": "discuss-s1", "turn": 1}}, diff_hash="abc")
    check(d1["id"] == "rec:1" and d1["from"]["quote"].startswith("Rounding should"),
          "a recorded decision gets an id and the quote of the turn it names")
    d2 = fr.add_decision(d, {"question": "Error after all?", "chosen": "Yes", "supersedes": "rec:1"})
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    dec = by_id(rec["decisions"])
    check(dec["rec:1"]["status"] == "superseded" and dec["rec:2"]["supersedes"] == "rec:1",
          "a recorded decision can supersede one by id")
    fr.set_check(d, "rec:2", {"at": "now", "verdict": "conflict"}, ["plan:Q1", "other/plan:Q9"],
                 [{"id": "other/plan:Q9", "card": "other", "card_title": "Org invites", "chosen": "never error",
                   "at": "2026-12-03T10:00:00", "why": "opposite"}])
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    stop = fr.conflict_stop(rec)
    # Counted per conflict, not per decision (design.md "Answered once"): two different ones on one decision are two.
    check(rec["summary"]["conflicts"] == 2 and stop and stop["code"] == "decision_conflict" and len(stop["items"]) == 2,
          "a decision's conflicts make one needs-you stop, each conflict counted once")
    check(any("never error" in i["label"] and "decided 2026-12-03" in i["label"] and "Org invites" in i["label"]
              for i in stop["items"]), "the stop names the other decision, when, and its card")
    fr.add_decision(d, {"question": "Error after all?", "chosen": "No", "supersedes": "rec:2"})
    check(fr.conflict_stop(fr.build(d, status, "abc", "h1")) is None, "superseding the decision clears its conflicts")
    for bad, why in (({"chosen": "x"}, "question"), ({"question": "q", "chosen": "x", "about": "A1"}, "about"),
                     ({"question": "q", "chosen": "x", "from": {"turn": 0}}, "turn")):
        try:
            fr.add_decision(d, bad)
            check(False, "a decision without a valid %s is refused" % why)
        except fr.RecordError:
            check(True, "a decision without a valid %s is refused" % why)

    o = fr.add_evidence(d, {"proves": ["S1"], "observed": "Tried it in the pane; shows 0",
                            "screenshot": os.path.join(d, "test-shots", "T1-1-end.png")}, diff_hash="abc")
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    check(o["id"] == "obs:1" and by_id(rec["behaviours"])["S1"]["status"] == "proven"
          and by_id(rec["evidence"])["obs:1"]["media"]["screenshots"] == ["test-shots/T1-1-end.png"],
          "a person's observation with a screenshot proves a behaviour")
    rec = fr.build(d, status, diff_hash="changed", head="h2")
    e = by_id(rec["evidence"])
    check(not e["obs:1"]["fresh"] and by_id(rec["behaviours"])["S1"]["status"] == "built",
          "evidence taken before the code moved is stale and proves nothing")
    try:
        fr.add_evidence(d, {"proves": ["S1"], "observed": "x", "screenshot": "/etc/hosts"})
        check(False, "a screenshot outside the task folder is refused")
    except fr.RecordError:
        check(True, "a screenshot outside the task folder is refused")

    # Old folders: no walkthrough, a plan without criteria in its JSON, no test report, no transcripts.
    old, ostatus = sample_task("old", walkthrough=False, plan_json=False)
    for f in ("test-report.md",):
        os.remove(os.path.join(old, f))
    shutil.rmtree(os.path.join(old, "conversations"))
    ostatus.update({"test": {"status": "pending", "scenarios": []}, "pr": {}, "stages": []})
    rec = fr.build(old, ostatus)
    b = by_id(rec["behaviours"])
    check(b["T1"]["kind"] == "scenario" and b["T1"]["status"] == "intended" and not rec["evidence"],
          "an old plan's scenario is the intended behaviour when no criterion has an id; nothing proven yet")
    check(b["T1"]["after"] == "the average.",
          "a scenario the plan's JSON gives only a name for reads its outcome from the plan's Expected: line")
    check(fr.build(os.path.join(TMP, "missing"), {})["summary"]["behaviours"] == 0, "an empty folder gives an empty record")

    # The store and search.
    store = os.path.join(TMP, "store")
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    shutil.copy(os.path.join(d, "test-shots", "T1-1-end.png"), os.path.join(d, "test-videos", "T1.jpg"))
    card = fr.save_card(store, d, {"card": "unit", "kind": "build", "repo": "o/r", "title": "Averages",
                                   "pr": {"url": "https://github.com/o/r/pull/7"}, "record": rec})
    thumb = card["thumbnails"].get("test-shots/T1-1-end.png")
    check(thumb and os.path.isfile(os.path.join(store, thumb)), "the store keeps a thumbnail of each screenshot")
    check("test-videos/T1.webm" in card["thumbnails"], "the store keeps the videos too")
    poster = card["thumbnails"].get("test-videos/T1.jpg")
    check(poster and os.path.isfile(os.path.join(store, poster)), "the store keeps each video's poster frame")
    shutil.rmtree(d)
    again = fr.save_card(store, d, {"card": "unit", "kind": "build", "record": rec})
    check(again["thumbnails"] == card["thumbnails"], "saving again once the task folder is gone keeps its media")
    check(str(fr.media_file([store], "unit", "test-shots/T1-1-end.png")).endswith(thumb)
          and str(fr.media_file([store], "unit", "test-videos/T1.jpg")).endswith(poster)
          and fr.media_file([store], "unit", "../cards/unit.json") is None
          and fr.media_file([store], "../x", "test-shots/T1-1-end.png") is None,
          "media are served only from the card's own kept files")
    check(fr.card_summary(fr.load_cards([store])[0])["media"] == ["test-shots/T1-1-end.png", "test-videos/T1.jpg",
                                                                   "test-videos/T1.webm"],
          "a card lists the media the store keeps")
    cards = fr.load_cards([store])
    hits = fr.search(cards, "why does an empty list average to 0?")
    check(cards and hits and hits[0]["card"] == "unit" and any(h["kind"] == "decision" for h in hits),
          "the record outlives the task folder and a question finds it")
    hits = fr.search(cards, "callers never check")
    check(hits and hits[0]["id"] == "rec:1", "search matches a decision's why")
    hits = fr.search(cards, "people expect")
    check(hits and hits[0]["id"] == "rec:1", "search matches the quote a decision came from")
    check(fr.search(cards, "kubernetes helm chart") == [], "unrelated words find nothing")


def lineage_card(name, first, behaviours, decisions=()):
    """A stored card with built behaviours (id, question, kind, statement, anchor) and decisions (id, about, chosen)."""
    shaped = {}
    for d in decisions:
        for a in d["about"]:
            shaped.setdefault(a, []).append(d["id"])
    rec = {"behaviours": [{"id": i, "uid": "%s/%s" % (name, i), "question": q, "kind": k, "statement": st,
                           "anchor": an, "before": None, "after": None, "origin": "built", "status": "built",
                           "decisions": shaped.get(i, []), "evidence": []} for i, q, k, st, an in behaviours],
           "decisions": [dict(d, uid="%s/%s" % (name, d["id"]), question="Do invites expire?", status="current",
                              at=first) for d in decisions],
           "evidence": [], "summary": {"behaviours": len(behaviours)}}
    return {"card": name, "kind": "build", "title": name.replace("-", " "), "first_saved": first, "saved": first,
            "record": rec}


def lineage_unit_test():
    print("== record: behaviours linked across cards")
    d, status = sample_task("anchors")
    b = by_id(fr.build(d, status)["behaviours"])
    check(b["C1"]["anchor"] == "calc average" and b["S1"]["anchor"] == "Average page" and b["R1"].get("anchor") is None,
          "a built contract or screen keeps what it is about, for matching across cards")
    check(b["S1"]["statement"] == "shows 0" and b["S1"]["where"] == "Average page" and "where" not in b["C1"],
          "a screen's row reads as what it shows, with the screen as its label, apart from the sentence")
    a = lineage_card("org-invites", "2026-12-01T10:00:00", [
        ("R1", "rules", "rules", "Invites never expire", None),
        ("C1", "rules", "contracts", "POST /api/invites", "POST /api/invites")],
        [{"id": "rec:1", "about": ["R1"], "chosen": "never", "why": "admins hate re-sending"}])
    b_card = lineage_card("invite-expiry", "2026-12-05T10:00:00", [
        ("R1", "rules", "rules", "Invites expire after 7 days", None),
        ("C1", "rules", "contracts", "POST /api/invites returns expires_at", "POST /api/invites"),
        ("S1", "looks", "screens", "Members page: export a CSV", "Members page")])
    given, kept, keys = fr.lineage_todo([a], b_card)
    cands = {x["id"]: [c["uid"] for c in x["candidates"]] for x in (given or {}).get("behaviours", [])}
    check(cands == {"R1": ["org-invites/R1"], "C1": ["org-invites/C1"]} and kept == {"S1": []},
          "candidates are narrowed by shared words and question, or the same contract path (%r)" % cands)
    links = fr.parse_links({"links": [
        {"behaviour": "R1", "earlier": "org-invites/R1", "relation": "changes", "why": "never became 7 days"},
        {"behaviour": "C1", "earlier": "org-invites/C1", "relation": "continues", "why": "same endpoint, one more field"},
        {"behaviour": "S1", "earlier": "org-invites/R1", "relation": "replaces", "why": "not a candidate"},
        {"behaviour": "R1", "earlier": "org-invites/C1", "relation": "unrelated"}]}, given)
    check(links["R1"][0]["uid"] == "org-invites/R1" and links["R1"][0]["relation"] == "changes"
          and len(links["R1"]) == 1 and links["C1"][0]["relation"] == "continues" and "S1" not in links,
          "the link pass's verdict keeps only the pairs it was given, without unrelated ones")
    try:
        fr.parse_links({"verdict": "?"}, given)
        check(False, "a verdict without links is refused")
    except fr.RecordError:
        check(True, "a verdict without links is refused")

    store = os.path.join(TMP, "lineage-store")
    empty = os.path.join(TMP, "lineage-tasks")
    os.makedirs(empty)
    fr.save_card(store, empty, dict(a, lineage={}, linked={}))
    lineage = dict(kept, **links)
    stored = fr.save_card(store, empty, dict(b_card, lineage=lineage, linked=keys))
    r1 = by_id(stored["record"]["behaviours"])["R1"]
    check(r1["lineage"][0]["uid"] == "org-invites/R1" and by_id(stored["record"]["behaviours"])["S1"]["lineage"] == [],
          "the store keeps each behaviour's lineage on the behaviour")
    again, kept2, _ = fr.lineage_todo(fr.load_cards([store]), b_card, stored)
    check(again is None and kept2["R1"] == lineage["R1"], "an unchanged card keeps its links without another pass")
    moved = json.loads(json.dumps(b_card))
    moved["record"]["behaviours"][0]["statement"] = "Invites expire after 14 days"
    again, kept2, _ = fr.lineage_todo(fr.load_cards([store]), moved, stored)
    check(again and [x["id"] for x in again["behaviours"]] == ["R1"] and kept2["C1"] == lineage["C1"],
          "a behaviour that changed is linked again; the others keep their links")
    fr.save_card(store, empty, json.loads(json.dumps(b_card)))
    kept_card = next(c for c in fr.load_cards([store]) if c["card"] == "invite-expiry")
    check(by_id(kept_card["record"]["behaviours"])["R1"]["lineage"] == lineage["R1"],
          "a save without linking keeps the links the card had")

    c = lineage_card("invite-resend", "2026-12-09T10:00:00", [
        ("R2", "rules", "rules", "Resending an invite restarts its 7 days", None)],
        [{"id": "rec:1", "about": ["R2"], "chosen": "restart the clock", "why": "",
          "supersedes": "invite-expiry/rec:9"}])
    given, kept, keys = fr.lineage_todo(fr.load_cards([store]), c)
    check(given and "invite-expiry/R1" in [x["uid"] for x in given["behaviours"][0]["candidates"]],
          "a later card's behaviour finds the behaviour it builds on")
    fr.save_card(store, empty, dict(c, lineage={"R2": [{"uid": "invite-expiry/R1", "relation": "continues",
                                                        "why": "builds on the 7 days", "at": "x"}]}, linked=keys))
    index = json.load(open(os.path.join(store, "index.json")))["behaviours"]
    check(index.get("invite-expiry/R1", {}).get("lineage", [{}])[0].get("uid") == "org-invites/R1",
          "the store's index has every behaviour with its lineage")
    h = fr.behaviour_history(fr.load_index([store]), "invite-expiry/R1")
    line = [(t["uid"], t["relation"]) for t in h["timeline"]]
    check(line == [("org-invites/R1", None), ("invite-expiry/R1", "changes"), ("invite-resend/R2", "continues")],
          "a behaviour's history is its lineage, oldest first, each with how it relates to the one before (%r)" % line)
    check(h["behaviour"]["later"][0]["uid"] == "invite-resend/R2" and h["timeline"][0]["decisions"][0]["chosen"]
          == "never", "the history has later behaviours and each step's decisions")
    check([t["uid"] for t in fr.behaviour_history(fr.load_index([store]), "org-invites/R1")["timeline"]][-1]
          == "invite-resend/R2" and fr.behaviour_history(fr.load_index([store]), "nope/R1") is None,
          "an early behaviour's history runs to the latest; an unknown uid has none")
    live = dict(b_card, live=True, record=json.loads(json.dumps(b_card["record"])))
    live["record"]["behaviours"][0]["statement"] = "Invites expire after 30 days"
    live["record"]["behaviours"][0]["lineage"] = lineage["R1"]
    h = fr.behaviour_history(fr.load_index([store], [live]), "invite-expiry/R1")
    check(h["timeline"][1]["statement"] == "Invites expire after 30 days" and h["timeline"][1]["live"],
          "a card in progress shows as it is now")
    hits = fr.search(fr.load_cards([store]), "invites expire 7 days")
    hit = next((x for x in hits if x["kind"] == "behaviour" and x["card"] == "invite-expiry"), {})
    check(hit.get("lineage", [{}])[0].get("uid") == "org-invites/R1" and hit.get("later", [{}])[0].get("uid")
          == "invite-resend/R2", "a behaviour's search hit carries its lineage and what came after")

    # The conflict check is given the decisions on the same lineage first.
    mine = json.loads(json.dumps(b_card["record"]))
    fr.apply_lineage(mine, lineage)
    decision = {"id": "rec:1", "question": "Do invites expire?", "chosen": "after 7 days", "about": ["R1"]}
    mine["decisions"] = [dict(decision, status="current")]
    by_b = by_id(mine["behaviours"])
    by_b["R1"]["decisions"] = ["rec:1"]
    given = fr.check_input(mine, decision, None, fr.load_cards([store]), "invite-expiry")
    lin = given["lineage_decisions"]
    check([x["id"] for x in lin] == ["org-invites/rec:1", "invite-resend/rec:1"] and lin[0]["behaviour"] ==
          "org-invites/R1" and lin[0]["relation"] == "changes" and lin[0]["chosen"] == "never"
          and "org-invites/rec:1" not in [x["id"] for x in given["repo_decisions"]],
          "the check gets the decisions about the behaviour's earlier and later versions (%r)" % [x["id"] for x in lin])
    found, details = fr.parse_verdict({"verdict": "conflict", "conflicts": [
        {"id": "org-invites/rec:1", "why": "never against 7 days"}]}, given)
    check(found == ["org-invites/rec:1"] and details[0]["card"] == "org-invites",
          "a conflict with a decision on the lineage is kept")
    t, tstatus = sample_task("cross")
    one = fr.add_decision(t, {"question": "Do invites expire?", "chosen": "after 7 days",
                              "supersedes": "org-invites/rec:1"})
    fr.set_check(t, one["id"], {"verdict": "conflict"}, ["org-invites/rec:1"], [{"id": "org-invites/rec:1"}])
    rec = fr.build(t, tstatus)
    check(by_id(rec["decisions"])[one["id"]]["supersedes"] == "org-invites/rec:1" and fr.conflict_stop(rec) is None,
          "a decision that supersedes the other card's decision on purpose is not a standing conflict")
    two = fr.add_decision(t, {"question": "Resend?", "chosen": "no"})
    fr.set_check(t, two["id"], {"verdict": "conflict"}, ["org-invites/rec:1", "invite-resend/rec:1"],
                 [{"id": "org-invites/rec:1"}, {"id": "invite-resend/rec:1"}])
    check(fr.live_conflicts(fr.build(t, tstatus)["decisions"]) == {two["id"]: ["invite-resend/rec:1"]},
          "the card's other decisions no longer conflict with the one it superseded, but still with the rest")


def recent_unit_test():
    print("== record: what changed lately, conflicts first")
    d, status = sample_task("stale")
    fr.add_evidence(d, {"proves": ["S1"], "observed": "shows 0"}, diff_hash="abc")
    ev = by_id(fr.build(d, status, diff_hash="abc", head="h1")["evidence"])
    check(ev["obs:1"]["fresh"] and ev["obs:1"]["stale_at"] is None, "fresh evidence has no stale_at")
    first = by_id(fr.build(d, status, diff_hash="moved", head="h2")["evidence"])["obs:1"]["stale_at"]
    time.sleep(1.1)
    again = by_id(fr.build(d, status, diff_hash="moved", head="h2")["evidence"])["obs:1"]["stale_at"]
    check(first and again == first, "evidence that went out of date keeps when flow first saw it so (%r)" % first)

    a = lineage_card("org-invites", "2026-12-01T10:00:00", [("R1", "rules", "rules", "Invites never expire", None)],
                     [{"id": "rec:1", "about": ["R1"], "chosen": "never", "why": "admins hate re-sending"}])
    b = lineage_card("invite-expiry", "2026-12-05T10:00:00",
                     [("R1", "rules", "rules", "Invites expire after 7 days", None)],
                     [{"id": "rec:1", "about": ["R1"], "chosen": "after 7 days", "why": "security asked"}])
    b["record"]["decisions"][0].update(conflicts=["org-invites/rec:1"], conflict_details=[
        {"id": "org-invites/rec:1", "card": "org-invites", "chosen": "never", "why": "never against 7 days"}])
    b["record"]["behaviours"][0]["lineage"] = [{"uid": "org-invites/R1", "relation": "changes",
                                                "why": "never became 7 days", "at": "2026-12-05T11:00:00"}]
    c = lineage_card("invite-resend", "2026-12-09T10:00:00",
                     [("R2", "rules", "rules", "Resending an invite restarts its 7 days", None)],
                     [{"id": "rec:1", "about": ["R2"], "chosen": "restart the clock", "why": "",
                       "supersedes": "invite-expiry/rec:1"}])
    c["record"]["evidence"] = [{"id": "test:T1", "proves": ["R2"], "fresh": False, "result": "holds",
                                "at": "2026-12-09T12:00:00", "stale_at": "2026-12-10T09:00:00"}]
    cards = [a, b, c]
    items, more = fr.recent(cards, fr.index_cards(cards))
    got = [(i["kind"], i["uid"]) for i in items]
    check(got == [("conflict", "invite-expiry/rec:1"), ("stale", "invite-resend/test:T1"),
                  ("decision", "invite-resend/rec:1"), ("change", "invite-expiry/R1"),
                  ("decision", "org-invites/rec:1")] and not more,
          "conflicts come first whatever their date, then everything newest first (%r)" % got)
    conflict, stale, decision, change = items[0], items[1], items[2], items[3]
    check(conflict["other"]["uid"] == "org-invites/rec:1" and conflict["other"]["chosen"] == "never"
          and conflict["settles"] == ["invite-expiry/R1"] and conflict["question"] == "rules",
          "a conflict names the other decision and the behaviour it settles")
    check(change["other"]["statement"] == "Invites never expire" and change["other"]["relation"] == "changes"
          and change["settles"] == ["invite-expiry/R1", "org-invites/R1"] and change["at"] == "2026-12-05T11:00:00",
          "a change is a behaviour a later card changed, with the earlier one")
    check(stale["stale_at"] == "2026-12-10T09:00:00" and stale["at"] == stale["stale_at"]
          and stale["settles"] == ["invite-resend/R2"], "out-of-date evidence is dated when it went out of date")
    check(decision["other"]["chosen"] == "after 7 days", "a decision that superseded another names it")
    items, _ = fr.recent(cards, fr.index_cards(cards), since="2026-12-06")
    check([i["kind"] for i in items] == ["conflict", "stale", "decision"], "since leaves out older items, not conflicts")
    items, more = fr.recent(cards, fr.index_cards(cards), limit=2)
    check(len(items) == 2 and more, "limit cuts the list and says there is more")


def proof_task(name="proof"):
    """A task folder shaped like the proof card: an empty organization name on
    the admin sign-up says "Organization name is required". Six criteria; the walkthrough lists 37 behaviours."""
    d = os.path.join(TMP, name)
    os.makedirs(d)
    crit = [("A1", "behaves", "Submitting the organization step with a valid name still creates the admin account "
                              "and organization and signs the admin in, in v1 and v2."),
            ("A2", "feels", "Submitting the organization step with the name empty shows \"Organization name is "
                            "required\" under the field, in v1 (`/admin/signup`) and v2 (`/v2/admin/signup`), and no "
                            "request is sent."),
            ("A3", "feels", "A name of only spaces is treated as empty and shows \"Organization name is required\"."),
            ("A4", "feels", "A name longer than 64 characters still shows \"Name must be 64 or fewer characters\"."),
            ("A5", "feels", "A name with a disallowed character still shows \"Name can only contain alphanumeric "
                            "characters, dashes, underscores, and spaces\"."),
            ("A6", "rules", "`GenericResourceNameSchema` is unchanged, so other forms (for example Create "
                            "Organization) keep their current messages.")]
    questions = [{"id": "Q1", "question": "Should a name of only spaces also say \"Organization name is required\"?",
                  "recommended": "yes; the value is trimmed first, as the account step does for first name and email.",
                  "answer": "yes, a name of only spaces is treated as empty and says \"Organization name is required\"."},
                 {"id": "Q2", "question": "Define the schema inline in each of the two pages, or add a shared "
                                          "`OrganizationNameSchema` to `lib/schemas`?",
                  "recommended": "inline in each page; it is two lines, and a shared export invites the other org-name "
                                 "forms to adopt it, which is out of scope.",
                  "answer": "inline in each of the two pages."}]
    # The run's own scenarios: (id, criterion, name, expected, what it saw, screenshots), as its test report has them.
    req = "\"Organization name is required\""
    scen = [("T1", "A1", "Valid name creates the instance owner and organization.",
             "admin and Acme org created, admin signed in",
             "v1: POST /api/v1/admin/signup 200 with organizationName \"Acme\", org Acme (acme-7f2k) created, "
             "admin user, landed on /admin/setup; v2 preview: name accepted, no error",
             ["T1-1-v1-valid-name.png", "T1-2-v1-signed-in-setup.png"]),
            ("T2", "A2", "Empty name, v1.", "%s under the field, no request" % req,
             "%s under the red-outlined field; no request after the click" % req, ["T2-1-empty-error.png"]),
            ("T3", "A2", "Empty name, v2.", "%s under the field, no request" % req,
             "%s under the field; no /api/ request; old wording absent" % req, ["T3-1-v2-empty-error.png"]),
            ("T4", "A3", "Blank name.", req, "both show %s; no request" % req,
             ["T4-1-v1-blank-error.png", "T4-2-v2-blank-error.png"]),
            ("T5", "A4", "Too-long name.", "\"Name must be 64 or fewer characters\"",
             "both show \"Name must be 64 or fewer characters\"; no request",
             ["T5-1-v1-too-long.png", "T5-2-v2-too-long.png"]),
            ("T6", "A5", "Disallowed character.", "allowed-characters message",
             "both show \"Name can only contain alphanumeric characters, dashes, underscores, and spaces\"; no request",
             ["T6-1-v1-bad-char.png", "T6-2-v2-bad-char.png"]),
            ("T7", "A6", "Other forms keep the shared messages.", "no diff; dialog message unchanged from main",
             "no diff; dialog shows \"Name must be at least 1 character\" (shared schema message)",
             ["T7-1-add-org-empty.png"])]
    os.makedirs(os.path.join(d, "test-shots"))
    os.makedirs(os.path.join(d, "test-videos"))
    for t, _, _, _, _, shots in scen:
        for f in shots:
            open(os.path.join(d, "test-shots", f), "wb").write(b"\x89PNG")
        open(os.path.join(d, "test-videos", "%s.mp4" % t), "wb").write(b"mp4")
    md(os.path.join(d, "plan.md"), "Plan: organization name required", {
        "plan": "plan", "acceptance_criteria": [{"id": i, "question": q, "text": t} for i, q, t in crit],
        "open_decisions": questions,
        "test_scenarios": [{"id": t, "name": n, "expected": e, "question": "feels", "proves": [a]}
                           for t, a, n, e, _, _ in scen]})
    md(os.path.join(d, "test-report.md"), "Tests", {"report": "test-report", "scenarios": [
        {"id": t, "name": n, "expected": e, "actual": seen, "result": "pass", "proves": [a],
         "screenshots": ["test-shots/%s" % f for f in shots]} for t, a, n, e, seen, shots in scen]})

    def state(i, st, where, sc, cr):
        return {"id": i, "state": st, "where": where, "scenario": sc, "criteria": cr}
    sections = [
        {"id": "surface", "title": "Surface", "md": "", "raw": "", "check": None, "data": {"part": "surface", "screens": [
            {"id": "S1", "screen": "Create your organization, /admin/signup", "what": "An empty or blank name shows "
             "\"Organization name is required\"", "criteria": ["A1", "A2", "A3", "A4", "A5"],
             "shots": [{"shot": "test-shots/T2-1-empty-error.png"}]},
            {"id": "S2", "screen": "Create your organization, /v2/admin/signup", "what": "Same error states as v1",
             "criteria": ["A2", "A3", "A4", "A5"], "shots": [{"shot": "test-shots/T3-1-v2-empty-error.png"}]}],
            "existing_users": [
                {"id": "U1", "situation": "Empty name submitted on the organization step",
                 "before": "\"Name must be at least 1 character\"", "after": "\"Organization name is required\""},
                {"id": "U2", "situation": "Name of only spaces", "before": "\"Name must be at least 1 character\"",
                 "after": "\"Organization name is required\""},
                {"id": "U3", "situation": "Name over 64 characters, or with a disallowed character",
                 "before": "The shared messages", "after": "Same messages"},
                {"id": "U4", "situation": "A valid name", "before": "Sent to the server trimmed",
                 "after": "Sent trimmed, as before"},
                {"id": "U5", "situation": "Other forms that use the shared name rules",
                 "before": "Their current messages", "after": "Unchanged, the shared schema is not edited"}]}},
        {"id": "flows", "title": "Flows", "md": "", "raw": "", "check": None, "data": {"part": "flows", "journeys": [
            {"id": "J1", "statement": "An empty organization name is stopped by a required check before the shared "
             "name rules run, and nothing is sent.", "criteria": ["A1", "A2", "A6"]},
            {"id": "J2", "statement": "Empty and blank names get the new required message, and every other name gets "
             "the same message or result as before.", "criteria": ["A3", "A4", "A5"]}],
            "decisions": [
                {"id": "DC1", "choice": "Pipe the required check into the shared name rules",
                 "instead_of": "Chaining a not-empty check onto the shared rules",
                 "why": "The shared rules raise their own length message first and the form shows the first issue",
                 "about": ["J1", "J2"]},
                {"id": "DC2", "choice": "Define the schema inline in each page",
                 "instead_of": "A new shared organization-name schema",
                 "why": "It is two lines, and a shared export invites other forms to adopt it, which is out of scope",
                 "about": ["J1"]},
                {"id": "DC3", "choice": "Trim before the required check",
                 "instead_of": "Leaving blanks to the shared rules", "why": "A name of spaces is a missing field",
                 "about": ["J2"]},
                {"id": "DC4", "choice": "Reuse the shared rules for the rest",
                 "instead_of": "Copying the 64-character and character rules into each page",
                 "why": "Those rules and messages stay in one place and other forms are untouched", "about": ["J1", "J2"]},
                {"id": "DC5", "choice": "Change v1 and v2 together", "instead_of": "v1 only",
                 "why": "The v2 sign-up route is fully ported and both apps run side by side", "about": ["J1"]}]}},
        {"id": "rules", "title": "Rules", "md": "", "raw": "", "check": None, "data": {"part": "rules", "rules": [
            {"id": "R1", "statement": "An empty or spaces-only organization name is refused with \"Organization name "
             "is required\", in v1 and v2.", "criteria": ["A2", "A3"], "evidence": {"scenarios": ["T2", "T3", "T4"]}},
            {"id": "R2", "statement": "A name over 64 characters is refused with \"Name must be 64 or fewer "
             "characters\".", "criteria": ["A4"], "evidence": {"scenarios": ["T5"]}},
            {"id": "R3", "statement": "A name with a disallowed character is refused with the same message.",
             "criteria": ["A5"], "evidence": {"scenarios": ["T6"]}},
            {"id": "R4", "statement": "The shared name rules are untouched, so every other form keeps its messages.",
             "criteria": ["A6"], "evidence": {"scenarios": ["T7"]}},
            {"id": "R5", "statement": "The v1 and v2 admin sign-up pages carry the same check and the same message.",
             "criteria": ["A2"], "evidence": {"scenarios": ["T2", "T3"]}},
            {"id": "R6", "statement": "POST /api/v1/admin/signup still treats organizationName as optional, and an "
             "empty string gets the server's own \"Name must be at least 1 character\".", "criteria": []}]}},
        {"id": "feel", "title": "Feel", "md": "", "raw": "", "check": None, "data": {"part": "feel", "waits": [
            {"id": "FW1", "step": "Submit an empty name (v1)", "scenario": "T2", "criteria": ["A2"]},
            {"id": "FW2", "step": "Create the organization (v1)", "scenario": "T1", "criteria": ["A1"]}],
            "states": [state("FS8", "empty", "v1, before submit", "T2", []),
                       state("FS9", "empty", "v2, before submit", "T3", []),
                       state("FS1", "error", "Empty name, v1", "T2", ["A2"]),
                       state("FS10", "error", "Empty name, v2", "T3", ["A2"]),
                       state("FS2", "error", "Spaces-only name, v1 and v2", "T4", ["A3"]),
                       state("FS5", "loading", "Create organization, v1", "T1", []),
                       state("FS13", "success", "After Create organization, v1", "T1", ["A1"]),
                       state("FS3", "error", "65-character name, v1 and v2", "T5", ["A4"]),
                       state("FS4", "error", "\"Acme!\", v1 and v2", "T6", ["A5"]),
                       state("FS11", "error", "Admin console Add Organization dialog, empty name", "T7", ["A6"]),
                       state("FS12", "loading", "Create organization, v2", None, []),
                       state("FS6", "error", "Alert above the field", None, []),
                       state("FS7", "no permission", "/admin/signup and /v2/admin/signup on a set-up instance", None,
                             [])],
            "copy": [{"id": "FC1", "where": "Organization name, empty or spaces only (v1 and v2)",
                      "text": "Organization name is required"}]}}]
    json.dump({"generated": "2026-12-11 18:00", "diff": "abc", "sections": sections},
              open(os.path.join(d, "walkthrough.json"), "w"))
    status = {"task": {"name": "proof"}, "stages": [{"name": "implement", "status": "done"},
                                                    {"name": "test", "status": "done"}],
              "walkthrough": {"fresh": True}, "plan": {"valid": True, "open_decisions": questions},
              "findings": {"open": []}, "test": {"status": "done", "scenarios": [
                  {"id": t, "video": "test-videos/%s.mp4" % t, "screenshots": ["test-shots/%s" % f for f in shots],
                   "fresh": True} for t, _, _, _, _, shots in scen]},
              "decisions": [{"subject": "plan:%s" % q["id"], "source": "plan", "question": q["question"],
                             "answer": q["answer"], "reason": "", "at": "2026-12-11T17:00:00"} for q in questions]}
    return d, status


def proven_rule_unit_test():
    print("== record: proven means every piece of evidence holds and is current, as the app counts it")
    d, status = proof_task("proof-rule")
    # The real run's extra check X1, A1's v2 half, could not run: the live v2 route redirects to /admin/signup and
    # the preview's submit returns before the API call. So A1 is not proven, though T1 proved its v1 half.
    path = os.path.join(d, "test-report.md")
    report = fr.last_block(fr.Path(path))
    report["scenarios"].append({"id": "X1", "name": "v2 valid submission creates the instance", "result": "untestable",
                                "expected": "v2 submit creates the admin and org", "proves": ["A1"],
                                "actual": "live route redirects to /admin/signup; preview submit returns before the "
                                          "API call"})
    md(path, "Tests", report)
    status["test"]["scenarios"].append({"id": "X1", "screenshots": [], "fresh": True})
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    b, ev, s = by_id(rec["behaviours"]), by_id(rec["evidence"]), rec["summary"]
    check(ev["test:X1"]["result"] == "unsure" and ev["test:X1"]["fresh"] and "test:X1" in b["A1"]["evidence"]
          and b["A1"]["status"] == "built" and b["A2"]["status"] == "proven",
          "a current check not confirmed leaves its behaviour not proven, though everything else about it holds")
    check(s["behaviours"] == 7 and s["proven"] == 5 and s["stale"] == 0,
          "the summary counts only behaviours every piece of whose evidence holds (%r)" % s)
    import re
    no_ids = re.compile(r"\b(?:[ATXRUSJ]|FS|FW|FC|DC)\d+\b|\b(?:test|codex|ci|obs):")
    why = b["A1"]["why_not"] or ""
    check("holds" in why and "The test \u201cv2 valid submission creates the instance\u201d waits on you to try it." in why
          and "redirects" not in why and not no_ids.search(why)
          and "test:X1" in b["A1"]["why_not_refs"] and "test:T1" in b["A1"]["why_not_refs"],
          "a behaviour not proven says why in the user's words: a test Flow couldn't run is the person's to try (%r)" % why)
    check(re.match(r"^The test \u201c[^\u201d]+\u201d holds(, and \d+ more holds?)?\. The test \u201c", why)
          and why.endswith("."),
          "each reason is its own sentence, in the active voice, by the writing rules (%r)" % why)
    check(b["A2"]["why_not"] is None and b["A2"]["why_not_refs"] == [], "a proven behaviour has no why_not")
    check(b["R6"]["why_not"] and not no_ids.search(b["R6"]["why_not"]),
          "every behaviour not proven says why (%r)" % b["R6"]["why_not"])
    next(x for x in status["test"]["scenarios"] if x["id"] == "T5")["fresh"] = False
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    b, s = by_id(rec["behaviours"]), rec["summary"]
    check(b["A4"]["status"] == "built" and s["proven"] == 4 and s["stale"] == 1,
          "a piece the code has since outrun makes its behaviour out of date, not proven (%r)" % s)
    check("The test \u201cToo-long name\u201d ran on older code." in (b["A4"]["why_not"] or "")
          and "test:T5" in b["A4"]["why_not_refs"], "and says which is out of date (%r)" % b["A4"]["why_not"])


def settled_unit_test():
    print("== record: what the conflict check says a newer decision answers again, and how the stop names a deviation")
    given = {"card_decisions": [{"id": "rec:1"}, {"id": "deviation:1"}], "repo_decisions": [{"id": "shop/rec:4"}]}
    check(fr.parse_replaces({"replaces": [{"id": "rec:1"}, {"id": "shop/rec:4"}, {"id": "rec:9"}, "rec:1"]}, given)
          == ["rec:1"], "only this card's decisions it was given are replaced, each once")
    check(fr.parse_replaces({"verdict": "clear"}, given) == [] and fr.parse_replaces(None, given) == [],
          "a verdict that names none replaces nothing")
    decisions = [{"id": "deviation:1", "source": "deviation", "question": "Kept empty exports as files",
                  "chosen": "deviated", "status": "current", "conflicts": []},
                 {"id": "rec:1", "source": "recorded", "question": "Risk: an empty export reads as an error",
                  "chosen": "Fix it first", "status": "current", "conflicts": ["deviation:1"]}]
    stop = fr.conflict_stop({"decisions": decisions})
    check(stop and "Fix it first conflicts with 'Kept empty exports as files'" in stop["items"][0]["label"],
          "the stop names a deviation by what it did, not its answer (%r)" % (stop or {}).get("detail"))
    for d in decisions:
        d.update(supersedes=None, superseded_by=None, at=None)
    newer = {"id": "rec:2", "source": "recorded", "question": "Should an empty export show an error?",
             "chosen": "No", "conflicts": [], "replaces": ["rec:1"], "supersedes": None, "superseded_by": None,
             "at": None}
    out = decisions + [newer]
    by = {d["id"]: d for d in out}
    import flowattention
    flowattention.answered_again(out, by)
    for d in out:
        d["status"] = "superseded" if d["superseded_by"] else "current"
    fr.settled_conflicts(out, by)
    check(by["rec:1"]["superseded_by"] == "rec:2" and newer["supersedes"] == "rec:1"
          and newer.get("settled") == [{"decision": "rec:1", "with": "deviation:1"}]
          and fr.live_conflicts(out) == {}, "the newer answer replaces the earlier one and settles its conflict")


def older_code_unit_test():
    print("== record: a row's out-of-date proof is one line, however many pieces ran on older code")
    tests = [{"id": "test:T%d" % i, "kind": "test", "name": "Export %d" % (i % 6), "result": "holds", "fresh": False}
             for i in range(1, 10)]
    why, refs = fr.why_not({"id": "A1", "origin": "built"}, "built", tests)
    check(why == "6 tests ran on older code." and len(refs) == 9,
          "nine stale runs of six tests read as one line that counts the tests once each (%r)" % why)
    mixed = tests[:2] + [{"id": "codex:rules", "kind": "codex", "name": "Rules", "result": "holds", "fresh": False}]
    why, _ = fr.why_not({"id": "A1", "origin": "built"}, "built", mixed)
    check(why == "3 checks ran on older code.", "tests and a code check together are checks (%r)" % why)
    held = [{"id": "test:T9", "kind": "test", "name": "Export 9", "result": "holds", "fresh": True}]
    why, _ = fr.why_not({"id": "A1", "origin": "built"}, "built", held + tests[:1])
    check(why == "The test \u201cExport 9\u201d holds. The test \u201cExport 1\u201d ran on older code.",
          "what holds comes first, then the one piece on older code by name (%r)" % why)
    seen = [{"id": "obs:1", "kind": "observation", "result": "holds", "fresh": False}]
    why, _ = fr.why_not({"id": "A1", "origin": "built"}, "built", seen)
    check(why == "What you saw was on older code.", "what the person saw reads as theirs (%r)" % why)
    fails = [{"id": "test:T%d" % i, "kind": "test", "name": "Export", "result": "fails", "observed": "No file",
              "fresh": True} for i in (1, 2)]
    why, _ = fr.why_not({"id": "A1", "origin": "built"}, "threatened", fails)
    check(why == "The test \u201cExport\u201d fails: No file.", "two runs failing the same way say it once (%r)" % why)


def seen_only_unit_test():
    print("== record: only what was seen running proves; a code check, a contract or a reading never does")
    state = fr.evidence_state
    t1 = {"id": "test:T1", "kind": "test", "name": "Export members", "result": "holds", "fresh": True}
    obs = {"id": "obs:1", "kind": "observation", "result": "holds", "fresh": True}
    code = {"id": "codex:rules", "kind": "codex", "name": "Rules", "result": "holds", "fresh": True}
    contract = {"id": "contract:C1", "kind": "contract", "result": "holds", "fresh": True}
    reading = {"id": "read:1", "kind": "read", "result": "holds", "fresh": True, "file": "src/orders.js"}
    for pieces in ([code], [contract], [reading], [code, contract, reading], [dict(code, fresh=False)]):
        check(state(pieces) == "unproven", "read in the code only is never proven (%r)" % [e["id"] for e in pieces])
        check(fr.behaviour_status({"id": "R1", "origin": "built"}, pieces, set(), True) == "built",
              "such a row is only built")
    check(state([t1]) == "proven" and state([obs]) == "proven", "a passing test or the person's observation proves")
    check(state([t1, code, contract]) == "proven", "a code check beside a passing test neither adds nor takes away")
    check(state([t1, dict(code, fresh=False)]) == "proven",
          "a code check the code has outrun does not make a row seen running out of date")
    check(state([t1, dict(code, result="unsure")]) == "unproven", "a code check's doubt still leaves it not proven")
    check(state([dict(t1, fresh=False), code]) == "stale", "a test on older code with a code check: out of date")
    why, refs = fr.why_not({"id": "R1", "origin": "built"}, "built", [code, contract])
    check(why == "Only read in the code, never seen running." and refs == ["codex:rules", "contract:C1"],
          "a row only read in the code says so, never that the code check holds (%r)" % why)
    why, _ = fr.why_not({"id": "R1", "origin": "built"}, "built", [code, dict(code, id="codex:rules:doubt",
                                                                             result="unsure", observed="Not found")])
    check(why == "Only read in the code, never seen running. The code check of \u201cRules\u201d doesn\u2019t "
          "confirm it: Not found.", "and a doubt the code check raised follows (%r)" % why)


def replay_broke_unit_test():
    print("== record: a test whose replay broke counts as out of date until the person acts: above fresh, said over "
          "stale, below a failure")
    broke = {"step": 2, "of": 5, "name": "Click Export CSV", "reason": "no Export CSV button on the page",
             "message": "Couldn't do step 2, Click Export CSV: no Export CSV button on the page",
             "at": "2026-12-18T11:00:20"}
    t1 = {"id": "test:T1", "kind": "test", "name": "Export members", "result": "holds", "fresh": True}
    code = {"id": "codex:rules", "kind": "codex", "name": "Rules", "result": "holds", "fresh": True}
    state = fr.evidence_state
    check(state([t1]) == "proven", "fresh, and no replay broke: proven")
    check(state([dict(t1, replay_broke=broke)]) == "stale",
          "fresh, and its replay broke: out of date, so not proven (a broken replay beats fresh)")
    check(state([dict(t1, replay_broke=broke), code]) == "stale",
          "a behaviour that other proof holds too is still out of date, as a stale test makes it today")
    check(state([dict(t1, replay_broke=broke, fresh=False)]) == "stale",
          "out of date on both counts: still out of date (broke sits with stale)")
    check(state([dict(t1, replay_broke=broke, result="fails")]) == "fails",
          "a current failure beats a broken replay: the call-out never hides it")
    check(fr.behaviour_status({"id": "A1", "origin": "built"}, [dict(t1, replay_broke=broke)], set(), True) == "built",
          "the behaviour is not proven while it stands")
    why, refs = fr.why_not({"id": "A1", "origin": "built"}, "built", [dict(t1, replay_broke=broke)])
    check(why == "The replay of the test \u201cExport members\u201d broke at step 2: no Export CSV button on the page."
          and refs == ["test:T1"], "why it isn't proven: the replay, the step and why, in plain words (%r)" % why)
    why, _ = fr.why_not({"id": "A1", "origin": "built"}, "built", [dict(t1, replay_broke=broke, fresh=False), code])
    check(why == "The code check of \u201cRules\u201d holds. The replay of the test \u201cExport members\u201d broke at "
          "step 2: no Export CSV button on the page.",
          "on older code too, it is said as the broken replay, never also as older code (%r)" % why)


def code_refs_unit_test():
    print("== record: a row only read in the code carries where the code says it, and the screen it is on")
    d, status = proof_task("proof-code")
    walk_path = os.path.join(d, "walkthrough.json")
    walk = json.load(open(walk_path))
    feel = next(s for s in walk["sections"] if s["id"] == "feel")["data"]
    feel["copy"][0].update(ref="apps/studio/pages/admin/signup.tsx:41", on="S1")
    feel["copy"].append({"id": "FC2", "where": "Organization name, too long", "text": "Name must be 64 or fewer",
                         "ref": "not a reference", "refs": ["`apps/studio/lib/schemas.ts:12-14`"]})
    rules = next(s for s in walk["sections"] if s["id"] == "rules")["data"]["rules"]
    rules[0]["evidence"]["refs"] = ["apps/studio/pages/admin/signup.tsx:38", "/api/v1/admin/signup"]
    json.dump(walk, open(walk_path, "w"))
    b = by_id(fr.build(d, status, diff_hash="abc", head="h1")["behaviours"])
    check(b["FC1"].get("code") == ["apps/studio/pages/admin/signup.tsx:41"] and b["FC1"].get("screen") == "S1",
          "a copy row's ref and the screen it is on (%r, %r)" % (b["FC1"].get("code"), b["FC1"].get("screen")))
    check(b["FC1"]["statement"] == 'Shows "Organization name is required"'
          and b["FC1"]["where"] == "Organization name, empty or spaces only (v1 and v2)"
          and b["FC1"]["after"] == "Organization name is required",
          "a copy row reads as what shows, with where it shows as its label (%r)" % b["FC1"]["statement"])
    check(b["FC2"].get("code") == ["apps/studio/lib/schemas.ts:12-14"] and "screen" not in b["FC2"],
          "only path:line references count, in backticks or not; no screen when the row names none")
    check(b["R1"].get("code") == ["apps/studio/pages/admin/signup.tsx:38"], "a rule's evidence refs, routes left out")
    check(b["S1"].get("screen") == "S1" and "code" not in b["S2"], "a screen is on itself; no code key when none")


def dispute_unit_test():
    print("== record: a disputed claim counts only against the rows it is about")
    d, status = proof_task("proof-dispute")
    walk_path = os.path.join(d, "walkthrough.json")
    walk = json.load(open(walk_path))
    feel = next(s for s in walk["sections"] if s["id"] == "feel")

    def build(check):
        feel["check"] = check
        json.dump(walk, open(walk_path, "w"))
        rec = fr.build(d, status, diff_hash="abc", head="h1")
        return by_id(rec["behaviours"]), by_id(rec["evidence"]), rec["summary"]
    _, _, clean = build({"claims": 46, "flagged": 2, "unconfirmed": 0, "disputed": 0, "doubts": []})
    note = ("Codex says the 65-character error should name the limit in the field. Claude: the message is the shared "
            "schema's, unchanged.")
    b, ev, s = build({"claims": 46, "flagged": 2, "unconfirmed": 0, "disputed": 1,
                      "doubts": [{"kind": "disputed", "items": ["FS3"], "text": note}]})
    check(ev["codex:feel"]["result"] == "holds" and "FS3" not in ev["codex:feel"]["proves"]
          and "FS2" in ev["codex:feel"]["proves"] and ev["codex:feel:doubt"]["result"] == "unsure"
          and ev["codex:feel:doubt"]["proves"] == ["FS3"],
          "the part's check holds for every row it checked, and is unsure only for the disputed one (%r)"
          % {k: (v["result"], v["proves"]) for k, v in ev.items() if k.startswith("codex:feel")})
    check(b["A4"]["status"] == "built" and all(b[a]["status"] == "proven" for a in ("A2", "A3", "A5"))
          and b["FS2"]["status"] == "proven" and b["FS3"]["status"] != "proven",
          "the disputed row's criterion is not proven; the other Feel rows and their criteria stay proven")
    check(s["proven"] == clean["proven"] - 1, "one disputed row costs one behaviour, not the whole part (%r, was %r)"
          % (s["proven"], clean["proven"]))
    check(note.rstrip(".") in (b["A4"]["why_not"] or "") and "codex:feel:doubt" in b["A4"]["why_not_refs"],
          "and says why in the dispute's own words (%r)" % b["A4"]["why_not"])
    # A check from before doubts named their rows, or a doubt the check could not place: the whole part, as before.
    for c in ({"claims": 46, "flagged": 2, "unconfirmed": 0, "disputed": 1},
              {"claims": 46, "flagged": 2, "unconfirmed": 1, "disputed": 1,
               "doubts": [{"kind": "disputed", "items": ["FS3"], "text": note},
                          {"kind": "unconfirmed", "items": [], "text": "Something else"}]}):
        b, ev, _ = build(c)
        check(ev["codex:feel"]["result"] == "unsure" and "FS2" in ev["codex:feel"]["proves"]
              and "codex:feel:doubt" not in ev and b["A3"]["status"] != "proven",
              "a doubt not tied to rows leaves the whole part unsure, as before (%r)" % sorted(c))


def followed_unit_test():
    print("== record: whether each decision is followed, from what was seen running")
    d, status = proof_task("proof-follow")
    plan_path, report_path = os.path.join(d, "plan.md"), os.path.join(d, "test-report.md")
    plan, report = fr.last_block(fr.Path(plan_path)), fr.last_block(fr.Path(report_path))
    plan["open_decisions"][0]["expect"] = [{"what": "A name of only spaces says \"Organization name is required\"",
                                            "via": "test"}]
    plan["open_decisions"][1]["expect"] = []
    md(plan_path, "Plan: organization name required", plan)
    t4 = next(s for s in report["scenarios"] if s["id"] == "T4")
    t4["decisions"] = ["plan:Q1/E1"]
    md(report_path, "Tests", report)
    walk_path = os.path.join(d, "walkthrough.json")
    walk = json.load(open(walk_path))
    next(s for s in walk["sections"] if s["id"] == "rules")["check"] = {"claims": 6, "flagged": 0, "unconfirmed": 0,
                                                                        "disputed": 0}
    json.dump(walk, open(walk_path, "w"))
    fr.add_decision(d, {"question": "How long a name may be", "chosen": "64 characters, as before", "about": ["A4"]})
    fr.add_decision(d, {"question": "Which real change should the milestone 1 proof run build in Acme?",
                        "chosen": "The organization name required message"})
    fr.add_decision(d, {"question": "What the server does with an empty name", "chosen": "Leave it to the server",
                        "about": ["R6"]})
    fr.add_decision(d, {"question": "Export in a background job", "chosen": "A background job", "kind": "build",
                        "expect": [{"what": "The page answers at once, and the file arrives by email", "via": "mock"}]})
    # Raise this? on a point worth raising, as the app recorded it before it gave a kind.
    fr.add_decision(d, {"question": "Raise: The old wording survives next to the new one", "chosen": "Raise it",
                        "options": ["Raise it", "Drop it"], "from": {"conversation": "discuss"}})

    def build():
        rec = fr.build(d, status, diff_hash="abc", head="h1")
        return by_id(rec["decisions"]), rec["summary"], rec
    ds, s, rec = build()
    q1, q2 = ds["plan:Q1"], ds["plan:Q2"]
    check(q1["expect"] == [{"id": "E1", "what": "A name of only spaces says \"Organization name is required\"",
                            "via": "test", "state": "followed", "refs": ["test:T4"]}]
          and q1["followed"]["state"] == "followed" and q1["followed"]["refs"] == ["test:T4"]
          and "Blank name" in q1["followed"]["why"] and q1["followed"]["checked_at"] is None,
          "a decision whose expectation a test that ran shows holding is followed, and says where it was seen (%r)"
          % q1["followed"])
    check(q2["kind"] == "build" and q2["expect"] == [] and q2["followed"]["state"] is None
          and "how the code is built" in q2["followed"]["why"],
          "a decision nobody could see has no state, and says so (%r)" % q2["followed"])
    check(ds["rec:1"]["expect"][0].get("from") == "A4" and ds["rec:1"]["followed"]["state"] == "followed",
          "an older decision with no expectations is judged by the behaviours it is about (%r)" % ds["rec:1"]["expect"])
    check(ds["rec:2"]["kind"] == "process" and ds["rec:2"]["settles"] is None and ds["rec:2"]["followed"] is None
          and ds["rec:2"]["expect"] == [], "a decision about the work, not the product, is process, with no state")
    check(ds["rec:3"]["followed"]["state"] == "unchecked"
          and ds["rec:3"]["followed"]["why"] == "Only checked in the code, not seen running."
          and ds["rec:3"]["followed"]["refs"] == ["codex:rules"],
          "a decision only a code check backs is unchecked, never followed (%r)" % ds["rec:3"]["followed"])
    check(ds["rec:4"]["followed"]["state"] == "unchecked" and ds["rec:4"]["expect"][0]["via"] == "mock"
          and ds["rec:4"]["followed"]["why"] == "Nothing has shown it yet.",
          "a stated expectation nothing has shown yet is unchecked (%r)" % ds["rec:4"]["followed"])
    check(ds["rec:5"]["kind"] == "process" and ds["rec:5"]["followed"] is None and ds["rec:5"]["settles"] is None,
          "whether to raise a point is about the work: no 'Nothing says yet what you would see' (%r)"
          % ds["rec:5"]["followed"])
    check(not fr.is_change_choice({"question": "Raise: the limit", "options": ["Yes", "No"]})
          and fr.is_change_choice({"question": "Risk: A slow export", "options": ["Accept it", "Fix it first"]}),
          "only the app's own raise and risk answers count as such a choice")
    counted = {k: sum(1 for x in ds.values() if (x.get("followed") or {}).get("state") == k)
               for k in ("not_followed", "unchecked", "stale", "followed")}
    check(s["decisions_followed"] == counted and counted["unchecked"] == 2 and counted["not_followed"] == 0
          and fr.followed_stop(rec) is None, "the summary counts each state (%r)" % s["decisions_followed"])
    # The expectation fails: not followed, with what the app did instead, and a needs-you stop.
    t4.update(result="fail", actual="a name of only spaces was accepted and the organization created")
    md(report_path, "Tests", report)
    ds, s, rec = build()
    f = ds["plan:Q1"]["followed"]
    stop = fr.followed_stop(rec)
    check(f["state"] == "not_followed" and f["instead"] == "a name of only spaces was accepted and the organization "
          "created" and "fails: a name of only spaces was accepted" in f["why"] and f["refs"] == ["test:T4"],
          "a decision whose expectation fails is not followed, with what the app does instead (%r)" % f)
    # The walkthrough's choices about the journeys T4 shows (DC1, DC5) are not followed either.
    check(stop and stop["code"] == "decision_not_followed" and stop["decisions"][0] == "plan:Q1"
          and stop["items"][0]["instead"] == f["instead"] and "rec:1" not in stop["decisions"],
          "and it is a needs-you stop, for the decisions the failing test shows only (%r)" % stop["decisions"])
    # The code changes after the pass: stale until the test runs again.
    t4.update(result="pass", actual="both show it; no request")
    md(report_path, "Tests", report)
    next(x for x in status["test"]["scenarios"] if x["id"] == "T4")["fresh"] = False
    ds, s, _ = build()
    check(ds["plan:Q1"]["followed"]["state"] == "stale" and "code changed since" in ds["plan:Q1"]["followed"]["why"]
          and s["decisions_followed"]["stale"] >= 1,
          "after the code changes it is stale (%r)" % ds["plan:Q1"]["followed"])
    # What you saw counts as seen, linked to the decision.
    next(x for x in status["test"]["scenarios"] if x["id"] == "T4")["fresh"] = True
    fr.add_evidence(d, {"decisions": ["proof-follow/rec:4/E1"], "observed": "the page answered at once; the email "
                                                                               "came 3 s later"})
    ds, _, _ = build()
    check(ds["rec:4"]["followed"]["state"] == "stale",
          "an observation of older code shows it only until the code changed (%r)" % ds["rec:4"]["followed"])
    # Recorded on this code, the observation is current.
    data = json.load(open(os.path.join(d, "record.json")))
    data["evidence"][-1]["diff"] = "abc"
    json.dump(data, open(os.path.join(d, "record.json"), "w"))
    ds, _, _ = build()
    check(ds["rec:4"]["followed"]["state"] == "followed" and "what you saw" in ds["rec:4"]["followed"]["why"],
          "what you saw, linked to the decision's expectation, shows it followed (%r)" % ds["rec:4"]["followed"])
    origin = {"conversation": "plan", "kind": "plan", "turn": 2,
              "quote": "Q1: yes, a blank name says \"Organization name is required\". Q2: inline in each of the two "
                       "pages, as you recommend. Record both in the plan."}
    check(fr.own_answer(origin, "Q2")["quote"] == "Q2: inline in each of the two pages, as you recommend. Record "
          "both in the plan." and fr.own_answer(origin, "Q1")["quote"] == "Q1: yes, a blank name says \"Organization "
          "name is required\".", "a plan turn that answers several questions is quoted for each only in its part")


def doc_doubts_test():
    print("== record: the doc check records which rows each disputed or unconfirmed claim is about")
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("flow_under_test", FLOW)
    flow = importlib.util.module_from_spec(importlib.util.spec_from_loader("flow_under_test", loader))
    loader.exec_module(flow)
    folder = flow.Path(TMP) / "doc-doubts"
    (folder / "check").mkdir(parents=True)
    feel = {"part": "feel", "waits": [{"id": "FW3", "step": "Submit an empty name (v2)", "scenario": "T3"}],
            "states": [{"id": "FS9", "state": "empty", "where": "v2, before submit", "scenario": "T3"},
                       {"id": "FS10", "state": "error", "where": "Empty name, v2", "scenario": "T3"},
                       {"id": "FS3", "state": "error", "where": "65-character name, v1 and v2", "scenario": "T5"}]}
    rules = {"part": "rules", "rules": [
        {"id": "R2", "statement": "An export holds at most 50,000 members."},
        {"id": "R5", "statement": "Deactivated members are left out by default."},
        {"id": "R6", "statement": "One export at a time per organisation."}]}
    parts = {
        "feel": "## States\n\n| state | where | test |\n|---|---|---|\n| empty | v2, before submit | T3 |\n\n"
                "The report tags T3 with a loading state, but its recording shows none.\n\n"
                "> **Disputed:** Codex says the T3 loading state should be a row. Claude: there is no request to wait "
                "on.\n\n```json\n%s\n```\n" % json.dumps(feel),
        "rules": "## Rules\n\n- An export holds at most 50,000 members (not confirmed in the code).\n"
                 "- Deactivated members are left out by default.\n\n"
                 "> **Disputed:** Codex says deactivated members are included. Claude: the query filters them.\n\n"
                 "- R6 holds across workers.\n\n> **Disputed:** Codex says R6 is per user. Claude: it is per org.\n\n"
                 "> **Disputed:** Codex says it can run twice. Claude: the lock is taken first.\n\n"
                 "The page loads in one go.\n\n"
                 "> **Disputed:** Codex says the page is slow. Claude: it is not.\n\n```json\n%s\n```\n" % json.dumps(rules)}
    for key, text in parts.items():
        (folder / flow.brief_name(key)).write_text(text)
        (folder / "check" / (key + ".md")).write_text(
            '```json\n{"check": "doc", "part": "%s", "claims_checked": 9, "issues": []}\n```\n' % key)
        (folder / "check" / (key + ".done")).write_text(flow.file_hash(folder / flow.brief_name(key)))
    c = flow.doc_check_status(folder, "feel")
    check(c["disputed"] == 1 and [(x["kind"], x["items"]) for x in c["doubts"]] == [("disputed", ["FW3", "FS9", "FS10"])]
          and c["doubts"][0]["text"].startswith("Codex says the T3 loading state"),
          "a dispute that names a test is about that test's rows (%r)" % c["doubts"])
    c = flow.doc_check_status(folder, "rules")
    check(c["unconfirmed"] == 1 and c["disputed"] == 4 and [(x["kind"], x["items"]) for x in c["doubts"]] == [
        ("unconfirmed", ["R2"]), ("disputed", ["R5"]), ("disputed", ["R6"]), ("disputed", ["R6"]), ("disputed", [])],
          "an unconfirmed claim is about the row whose words it holds, a dispute about the list item before it (or "
          "before the notes it follows) or the id it names, and one that tells nothing names no row (%r)"
          % [(x["kind"], x["items"]) for x in c["doubts"]])
    # The test pass is told what each decision says you would see, with the ids to link it by.
    task = flow.Path(TMP) / "expect-lines"
    task.mkdir()
    md(str(task / "plan.md"), "Plan", {"plan": "plan", "open_decisions": [
        {"id": "Q1", "question": "Blank names?", "answer": "yes", "kind": "behaviour",
         "expect": [{"what": "A name of only spaces says it is required", "via": "test"}]},
        {"id": "Q2", "question": "Which change should the proof run build?", "answer": "this", "kind": "process"},
        {"id": "Q3", "question": "Unanswered", "answer": None, "expect": ["Something"]}]})
    fr.add_decision(str(task), {"question": "Export how?", "chosen": "A background job", "kind": "build",
                                "expect": [{"what": "The page answers at once", "via": "timing"}]})
    lines = flow.decision_expect_lines(type("T", (), {"dir": task, "kind": "build"})())
    check(len(lines) == 3 and "decisions" in lines[0]
          and lines[1] == "  - plan:Q1/E1 (test): A name of only spaces says it is required"
          and lines[2] == "  - rec:1/E1 (timing): The page answers at once",
          "the test pass is told each answered decision's expectations, by id (%r)" % lines)


def decided_unit_test():
    print("== record: what related cards decided before, for a plan")
    import flowrecord as fr

    def card(name, title, decisions=(), behaviours=()):
        return {"card": name, "title": title, "record": {"decisions": list(decisions), "behaviours": list(behaviours)}}

    def dec(i, question, chosen, why="", at="2026-11-02T10:00:00", **kw):
        return dict({"id": i, "question": question, "chosen": chosen, "why": why, "at": at, "status": "current"}, **kw)

    about = "Show the average of an empty list"
    cards = [
        card("TEST-20", "Averages of empty lists",
             [dec("rec:1", "What is the average of an empty list?", "0", "callers show it"),
              dec("rec:2", "Round the average of an empty list?", "no", status="superseded"),
              dec("plan:Q1", "Show a hint on an empty list average?", None)],
             [{"id": "A1", "statement": "The average of an empty list is 0.", "status": "proven", "shows": [],
               "at": "2026-11-01T09:00:00"},
              {"id": "U1", "statement": "The average page with an empty list", "status": "built", "shows": ["A1"]}]),
        card("TEST-21", "Rate limit the export", [dec("rec:1", "Average of an empty list?", "NaN")]),
        card("TEST-22", "Empty list averages, again",
             [dec("rec:1", "What does an empty list average to now?", "NaN", "the API must say so",
                  supersedes="TEST-20/rec:1", at="2026-11-20T10:00:00")]),
        card("TEST-40", "Show the average of an empty list", [dec("rec:1", "Average of an empty list?", "1")]),
    ]
    got = fr.decided_before(cards, about, "TEST-40")
    uids = [x["uid"] for x in got]
    check(uids and "TEST-22/rec:1" in uids and "TEST-20/A1" in uids,
          "a related card's decision and behaviour on the same thing are decided before (%r)" % uids)
    check(not any(u.startswith(("TEST-21/", "TEST-40/")) for u in uids),
          "an unrelated card's and the card's own decisions are left out")
    check("TEST-20/rec:1" not in uids and "TEST-20/rec:2" not in uids and "TEST-20/plan:Q1" not in uids
          and "TEST-20/U1" not in uids,
          "decisions a later card replaced, superseded or open ones, and a criterion's facets are left out")
    line = next(x["line"] for x in got if x["uid"] == "TEST-22/rec:1")
    check(line == "Decided on TEST-22 (2026-11-20): What does an empty list average to now? → NaN because the API "
                  "must say so [TEST-22/rec:1]", "each is one line with its card, date, answer, why and uid (%r)" % line)
    many = [card("TEST-%d" % n, "Averages of empty lists",
                 [dec("rec:1", "What is the average of an empty list?", str(n))]) for n in range(50, 58)]
    check(len(fr.decided_before(many, about, "TEST-40")) == 5, "at most five")
    check(fr.decided_before(cards, "Averages", "TEST-40") == [] and fr.related_card(about, "averages of EMPTY lists")
          and not fr.related_card(about, "Empty the export queue"),
          "a one-word title finds nothing; related titles share two words")

    d, status = sample_task("supersedes")
    text = open(os.path.join(d, "plan.md")).read()
    text = text.replace('"answer": "round half up", "options"', '"answer": "round half up", "supersedes": '
                                                                '"TEST-20/rec:2", "options"', 1)
    open(os.path.join(d, "plan.md"), "w").write(text)
    q1 = by_id(fr.build(d, status)["decisions"]).get("plan:Q1", {})
    check(q1.get("supersedes") == "TEST-20/rec:2" and q1.get("status") == "current",
          "a plan question that changes another card's decision on purpose supersedes it")


def facts_unit_test():
    print("== record: one behaviour per fact, on a card shaped like the proof run")
    d, status = proof_task()
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    b = by_id(rec["behaviours"])
    standalone = sorted(i for i, x in b.items() if not x["shows"] and not x["context"])
    check(standalone == ["A1", "A2", "A3", "A4", "A5", "A6", "R6"] and len(b) == 37,
          "37 walkthrough and plan items make 7 behaviours: the six criteria and the rule that shows none (%r)"
          % standalone)
    s = rec["summary"]
    check(s["behaviours"] == 7 and s["proven"] == 6, "the header counts facts, 6 proven of 7 (%r)" % s)
    shows = {i: b[i]["shows"] for i in ("U1", "U2", "U3", "U4", "U5", "S1", "J2", "R2", "FW1", "FS8", "FS12", "FC1",
                                        "FS7")}
    check(shows == {"U1": ["A2"], "U2": ["A3"], "U3": ["A4", "A5"], "U4": ["A1"], "U5": ["A6"],
                    "S1": ["A1", "A2", "A3", "A4", "A5"], "J2": ["A3", "A4", "A5"], "R2": ["A4"], "FW1": ["A2"],
                    "FS8": ["A2"], "FS12": [], "FC1": ["A2"], "FS7": []},
          "an item shows the criteria it names, those its scenario proves, or those whose rare words it shares (%r)"
          % shows)

    # Feel rows the walkthrough says show no criterion, and no scenario ties to one, are around the change.
    context = sorted(i for i, x in b.items() if x["context"])
    facets = {f for x in b.values() for f in x["facets"]}
    check(context == ["FS12", "FS6", "FS7"] and not facets & set(context)
          and all(b[i]["shows"] == [] for i in context),
          "a Feel row with criteria: [] and no scenario is context, neither a facet nor a behaviour (%r)" % context)
    check(b["FS8"]["shows"] == ["A2"] and not b["FS8"]["context"],
          "a Feel row with criteria: [] whose scenario proves a criterion still shows it")
    check(not set(context) & {x["id"] for x in fr.linkable(rec)}, "context rows are not linked across cards")
    walk = json.load(open(os.path.join(d, "walkthrough.json")))
    for st in walk["sections"][3]["data"]["states"]:
        if st["id"] in ("FS6", "FS7", "FS12"):
            del st["criteria"]
    old = os.path.join(TMP, "proof-old-walk")
    shutil.copytree(d, old)
    json.dump(walk, open(os.path.join(old, "walkthrough.json"), "w"))
    rec_old = fr.build(old, status, diff_hash="abc", head="h1")
    bo = by_id(rec_old["behaviours"])
    check(not any(x["context"] for x in bo.values()) and bo["FS7"]["shows"] and bo["FS12"]["shows"]
          and rec_old["summary"]["behaviours"] == s["behaviours"] and rec_old["summary"]["proven"] == s["proven"],
          "rows from a walkthrough before criteria still go under a criterion by their words; the counts are alike")

    # An existing-users row files by the criteria it names, not its words: reworded from the side of whoever meets
    # it, U5 stays under A6; one that names none is around the change, counted nowhere.
    walk = json.load(open(os.path.join(d, "walkthrough.json")))
    rows = {u["id"]: u for u in walk["sections"][0]["data"]["existing_users"]}
    rows["U5"].update(situation="Someone using Admin console Add Organization", before="gets its own messages",
                      after="gets the same messages", criteria=["A6"])
    rows["U4"].update(criteria=[])
    walk["sections"][0]["data"]["existing_users"].append(
        {"id": "U6", "situation": "Someone calling the sign-up API from a script with no organization name",
         "before": "gets \"Name must be at least 1 character\"", "after": "still gets it", "criteria": ["R6"]})
    for st in walk["sections"][3]["data"]["states"]:
        if st["id"] == "FS6":
            st["criteria"] = ["R6"]
    named = os.path.join(TMP, "proof-named-users")
    shutil.copytree(d, named)
    json.dump(walk, open(os.path.join(named, "walkthrough.json"), "w"))
    rec_named = fr.build(named, status, diff_hash="abc", head="h1")
    bn = by_id(rec_named["behaviours"])
    check(bn["U5"]["shows"] == ["A6"] and "U5" in bn["A6"]["facets"] and not bn["U5"]["context"],
          "a reworded existing-users row naming criteria: [\"A6\"] stays a facet of A6 (%r)" % bn["U5"]["shows"])
    check(bn["U4"]["context"] and bn["U4"]["shows"] == [] and "U4" not in bn["A1"]["facets"]
          and rec_named["summary"]["behaviours"] == s["behaviours"],
          "an existing-users row naming no criterion is context, and the count is unchanged")
    check(bn["U6"]["shows"] == ["R6"] and bn["FS6"]["shows"] == ["R6"] and not bn["U6"]["context"]
          and not bn["FS6"]["context"] and {"U6", "FS6"} <= set(bn["R6"]["facets"]) and not bn["R6"]["shows"]
          and rec_named["summary"]["behaviours"] == s["behaviours"],
          "an existing-users or Feel row naming the rule it shows (R6) is that rule's facet, and the count is unchanged")

    # A rule the change keeps, or a case for existing users that says nothing changes, that shows no criterion and that
    # nothing shows is around the change too: not a behaviour, so not counted (the app's "things around it, unchanged").
    walk = json.load(open(os.path.join(d, "walkthrough.json")))
    rules = next(x for x in walk["sections"] if x["id"] == "rules")["data"]["rules"]
    for r in rules:
        r["change"] = "kept" if r["id"] in ("R2", "R6") else "changed"
    walk["sections"][0]["data"]["existing_users"].append(
        {"id": "U7", "situation": "Scripts calling POST /api/v1/admin/signup", "before": "Server checks the name",
         "after": "Unchanged, the server is not edited"})
    walk["sections"][0]["data"]["existing_users"].append(
        {"id": "U8", "situation": "Someone signing up from the mobile app", "before": "no sign-up there",
         "after": "a sign-up form with the same checks"})
    kept = os.path.join(TMP, "proof-kept")
    shutil.copytree(d, kept)
    json.dump(walk, open(os.path.join(kept, "walkthrough.json"), "w"))
    rec_kept = fr.build(kept, status, diff_hash="abc", head="h1")
    bk = by_id(rec_kept["behaviours"])
    check(bk["R6"]["context"] and bk["U7"]["context"] and not bk["U8"]["context"]
          and rec_kept["summary"]["behaviours"] == 6 + (0 if bk["U8"]["shows"] else 1),
          "a kept rule and an unchanged existing-users row standing alone are context; one that changes stays a "
          "behaviour (%r)" % [(i, bk[i]["context"]) for i in ("R6", "U7", "U8")])
    check(bk["R2"]["shows"] == ["A4"] and not bk["R2"]["context"] and "R2" in bk["A4"]["facets"],
          "a kept rule that shows a criterion stays its facet")
    check(not fr.says_unchanged("Told \"Name must be at least 1 character\"", "Told \"Organization name is required\"")
          and fr.says_unchanged("Refused with the same message.", "refused with the same message")
          and fr.says_unchanged("x", "Same messages") and fr.says_unchanged("x", "Sent trimmed, as before"),
          "unchanged is the same words, or an after of Unchanged, Same or as before")

    # A case for existing users is titled by what changes for that person, not only who they are: the row's own
    # `statement`, else, from a walkthrough before rows had one, who it is about and what they get now.
    walk = json.load(open(os.path.join(d, "walkthrough.json")))
    walk["sections"][0]["data"]["existing_users"] += [
        {"id": "U9", "situation": "Someone who sets a long sync interval, such as 6 hours",
         "statement": "If you set a long sync interval like 6 hours, the app now also syncs when an order is due, "
                      "not hours later",
         "before": "learned of a due order up to 6 hours late", "after": "learns of it when it is due",
         "criteria": []},
        {"id": "U10", "situation": "Someone who leaves the sync interval out", "before": "synced every 10 seconds",
         "after": "syncs once an hour, so a cancelled order shows up to an hour later", "criteria": []},
        {"id": "U11", "situation": "Someone with an order already overdue.", "before": "waited for the next sync",
         "after": "The app syncs within 10 seconds", "criteria": []}]
    titled = os.path.join(TMP, "proof-titled")
    shutil.copytree(d, titled)
    json.dump(walk, open(os.path.join(titled, "walkthrough.json"), "w"))
    bt = by_id(fr.build(titled, status, diff_hash="abc", head="h1")["behaviours"])
    check(bt["U9"]["statement"].startswith("If you set a long sync interval like 6 hours, the app now also syncs")
          and bt["U9"]["situation"] == "Someone who sets a long sync interval, such as 6 hours"
          and bt["U9"]["after"] == "learns of it when it is due",
          "a row's own title is its statement, and who it is about stays apart for the Affects line")
    check(bt["U10"]["statement"] == "Someone who leaves the sync interval out: syncs once an hour, so a cancelled "
                                    "order shows up to an hour later"
          and bt["U11"]["statement"] == "Someone with an order already overdue: The app syncs within 10 seconds"
          and bt["U10"]["situation"] == "Someone who leaves the sync interval out",
          "a row with no title of its own says who and what they get now, so collapsed it still says what changes "
          "(%r)" % [bt[i]["statement"] for i in ("U10", "U11")])
    check(b["U1"]["statement"] == "Empty name submitted on the organization step: \"Organization name is required\""
          and b["U1"]["situation"] == "Empty name submitted on the organization step" and b["U1"]["shows"] == ["A2"],
          "an older walkthrough's row keeps going under the criterion its who matches (%r)" % b["U1"]["statement"])
    check(fr.existing_title("A member", "") == "A member" and fr.existing_title("", "sees it") == "sees it"
          and fr.existing_title(None, None) is None, "a row with only one side says that side")
    check(set(b["A3"]["facets"]) >= {"U2", "J2", "R1", "FS2", "S1"} and b["U2"]["uid"] == "proof/U2"
          and "test:T4" in b["A3"]["evidence"], "a criterion lists its facets, which keep their ids and uids")
    dec = by_id(rec["decisions"])
    check("walkthrough:DC2" not in dec and "walkthrough:DC3" not in dec
          and dec["plan:Q2"]["sources"] == ["plan", "walkthrough"]
          and [a["id"] for a in dec["plan:Q2"]["also"]] == ["walkthrough:DC2"]
          and [a["id"] for a in dec["plan:Q1"]["also"]] == ["walkthrough:DC3"],
          "a walkthrough decision that restates a plan decision is folded into it, keeping both sources")
    check(len(rec["decisions"]) == 5 and dec["walkthrough:DC5"]["sources"] == ["walkthrough"],
          "Decisions lists each choice once")
    check(dec["walkthrough:DC1"]["about"] == ["A2", "A3"] and dec["walkthrough:DC4"]["about"] == ["A4", "A5"]
          and dec["plan:Q1"]["about"] == ["A3"],
          "a decision is about the behaviours it decides, not every row under its journeys")
    rows = [i for i in standalone if "walkthrough:DC1" in b[i]["decisions"]]
    check(rows == ["A2", "A3"], "so its chip shows on those rows only (%r)" % rows)
    check(dec["walkthrough:DC1"]["question"] == "Pipe the required check into the shared name rules, or chaining "
          "a not-empty check onto the shared rules?" and dec["walkthrough:DC5"]["question"] ==
          "Change v1 and v2 together, or v1 only?", "a walkthrough decision's question is the choice it made")

    # The real card's walkthrough words its reasons so that the pipe choice and the trim choice share as many rare
    # words with the blank-name question: a tie folds neither, so the question never shows the pipe's reason.
    walk = json.load(open(os.path.join(d, "walkthrough.json")))
    for c in next(x for x in walk["sections"] if x["id"] == "flows")["data"]["decisions"]:
        if c["id"] == "DC1":
            c["why"] = ("The shared rules report their own length message first and the form shows the first issue, "
                        "so a chained message never shows")
        if c["id"] == "DC3":
            c["why"] = "Without it, three spaces would pass the required check and then get the old length message"
    tied = os.path.join(TMP, "proof-tied-why")
    shutil.copytree(d, tied)
    json.dump(walk, open(os.path.join(tied, "walkthrough.json"), "w"))
    dt = by_id(fr.build(tied, status, diff_hash="abc", head="h1")["decisions"])
    check(not dt["plan:Q1"]["also"] and dt["plan:Q1"]["why"] == "" and "walkthrough:DC1" in dt
          and "walkthrough:DC3" in dt and dt["walkthrough:DC3"]["why"].startswith("Without it, three spaces"),
          "a plan decision two walkthrough choices match equally well folds neither, and keeps its own reason "
          "(none), never the pipe choice's (%r)" % dt["plan:Q1"]["why"])
    check([a["id"] for a in dt["plan:Q2"]["also"]] == ["walkthrough:DC2"],
          "a clear match still folds (%r)" % dt["plan:Q2"]["also"])

    print("== record: a real card's tests, names and decisions can be told apart")
    tests = [e for e in rec["evidence"] if e["kind"] == "test"]
    check([e["name"] for e in tests] == ["Valid name creates the instance owner and organization", "Empty name, v1",
                                         "Empty name, v2", "Blank name", "Too-long name", "Disallowed character",
                                         "Other forms keep the shared messages"],
          "each test is named as its report names it, not by its id (%r)" % [e["name"] for e in tests])
    check(all(e["observed"] and e["media"]["screenshots"] and e["media"]["video"] for e in tests)
          and len({(e["name"], e["observed"]) for e in tests}) == len(tests),
          "and says what it saw, with its screenshots and video, no two alike")
    shorts = {i: b[i]["short"] for i in ("A1", "A2", "A3", "A4", "A5", "A6", "R6", "S1")}
    check(shorts == {"A1": "Valid name", "A2": "Empty name", "A3": "Blank name", "A4": "Too-long name",
                     "A5": "Disallowed character", "A6": "Other forms keep the shared messages", "R6": None,
                     "S1": None}, "each criterion has a short name from its scenarios, distinct on the card (%r)"
          % shorts)
    kinds = {i: (dec[i]["kind"], dec[i]["settles"]) for i in dec}
    check(kinds == {"plan:Q1": ("behaviour", "feels"), "plan:Q2": ("build", None), "walkthrough:DC1": ("build", None),
                    "walkthrough:DC4": ("build", None), "walkthrough:DC5": ("build", None)},
          "the one choice about behaviour settles a question; the code choices are how it's built (%r)" % kinds)

    print("== record: the plan's short names, kinds and a limit's messages as its copy")
    text = open(os.path.join(d, "plan.md")).read()
    text = text.replace('"id": "A4", "question": "feels"', '"id": "A4", "question": "rules", "short": "Name length", '
                        '"copy": [{"when": "Over 64 characters", "text": "Name must be 64 or fewer characters"}, '
                        '{"text": "Name can only contain alphanumeric characters"}]', 1)
    text = text.replace('"id": "Q2", "question"', '"id": "Q2", "kind": "behaviour", "question"', 1)
    open(os.path.join(d, "plan.md"), "w").write(text)
    again = fr.build(d, status, diff_hash="abc", head="h1")
    b2, dec2 = by_id(again["behaviours"]), by_id(again["decisions"])
    check(b2["A4"]["short"] == "Name length" and dec2["plan:Q2"]["kind"] == "behaviour",
          "the plan's own short name and kind win")
    check(b2["A4.C1"]["shows"] == ["A4"] and b2["A4.C1"]["kind"] == "copy" and b2["A4.C1"]["statement"] ==
          'Shows "Name must be 64 or fewer characters"' and "A4.C2" in b2["A4"]["facets"]
          and again["summary"]["behaviours"] == 7, "a limit's messages are copy facets of its rule, not behaviours")
    check(b2["A4.C1"]["where"] == "Over 64 characters" and "where" not in b2["A4.C2"]
          and b2["A4.C2"]["statement"] == 'Shows "Name can only contain alphanumeric characters"',
          "a message's sentence says what shows; when it shows is its label, kept apart (none when the plan gives none)")


# ---------------------------------------------------------------------------------------------- flow itself

HOME = os.path.join(TMP, "home")
BIN = os.path.join(TMP, "bin")
CONFIG = os.path.join(HOME, ".config", "flow")
STORE = os.path.join(CONFIG, "repos", "repo", "record")
# The record passes' stand-in. The conflict check answers with the conflict FAKE_CONFLICT names (an id it was given,
# "repo" for the newest decision of another card, or "lineage" for the first on the behaviour's lineage), else clear.
# The link pass links each behaviour to its candidates with the same id (else its closest) as FAKE_LINK says (continues, changes or replaces), else
# to none. Every other Claude call goes to tests/fake_agent.py.
CHECK_STANDIN = r"""
import json, os, re, sys
prompt = sys.argv[-1]
if "link-behaviours/SKILL.md" in prompt:
    count = os.path.join(os.environ["FAKE_COUNTER_DIR"], "link-behaviours")
    n = int(open(count).read()) + 1 if os.path.exists(count) else 1
    open(count, "w").write(str(n))
    open(count + "-args", "w").write(" ".join(sys.argv[1:-1]))
    given = json.load(open(re.search(r"The behaviours and their candidates: (\S+?)\. ", prompt).group(1)))
    open(count + "-given.json", "w").write(json.dumps(given))
    rel = os.environ.get("FAKE_LINK")
    links = [{"behaviour": b["id"], "earlier": c["uid"], "relation": rel, "why": "the same, " + rel}
             for b in given["behaviours"] for c in ([c for c in b["candidates"] if c["uid"].endswith("/" + b["id"])]
                                                    or b["candidates"][:1])] if rel else []
    print("Linked.\n\n```json\n%%s\n```" %% json.dumps({"links": links}))
    sys.exit(0)
if "check-decision/SKILL.md" not in prompt:
    os.execv(sys.executable, [sys.executable, %r, "claude"] + sys.argv[1:])
count = os.path.join(os.environ["FAKE_COUNTER_DIR"], "check-decision")
n = int(open(count).read()) + 1 if os.path.exists(count) else 1
open(count, "w").write(str(n))
open(count + "-args", "w").write(" ".join(sys.argv[1:-1]))
given = json.load(open(re.search(r"What to compare it with: (\S+?)\. ", prompt).group(1)))
open(count + "-given.json", "w").write(json.dumps(given))
want = os.environ.get("FAKE_CONFLICT")
if want == "repo" and given["repo_decisions"]:
    want = given["repo_decisions"][0]["id"]
if want == "lineage":
    want = given["lineage_decisions"][0]["id"] if given["lineage_decisions"] else None
conflicts = [{"id": want, "why": "they cannot both hold"}] if want else []
# FAKE_REPLACES "conflict": the new decision answers again the first side of the card's first standing conflict.
again = os.environ.get("FAKE_REPLACES")
if again == "conflict":
    again = given["card_conflicts"][0]["decision"] if given.get("card_conflicts") else None
replaces = [{"id": again, "why": "it answers the same question again"}] if again else []
print("Checked.\n\n```json\n%%s\n```" %% json.dumps({"verdict": "conflict" if conflicts else "clear",
                                                  "conflicts": conflicts, "replaces": replaces}))
""" % os.path.join(HERE, "fake_agent.py")


def setup_home():
    os.makedirs(BIN)
    os.makedirs(os.path.join(CONFIG, "repos", "repo", "stack"))
    open(os.path.join(HOME, ".gitconfig"), "w").write(
        "[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
    for var in ("FLOW_CONFIG_DIR", "GIT_DIR", "GIT_WORK_TREE"):
        os.environ.pop(var, None)
    os.environ.update(HOME=HOME, XDG_CONFIG_HOME=os.path.join(HOME, ".config"),
                      XDG_CACHE_HOME=os.path.join(HOME, ".cache"), GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1",
                      FLOW_LINEAR_API="http://127.0.0.1:9/graphql")
    shutil.copy(os.path.join(HERE, "fixtures", "config.json"), os.path.join(CONFIG, "config.json"))
    # The test repository is a folder named "repo": its settings, stack profile, and record store live here.
    open(os.path.join(CONFIG, "repos", "repo", "repo.json"), "w").write("{}\n")
    json.dump({"web_port_base": 8100, "database": {}, "checkout_markers": ["docker-compose.dev.yml"],
               "login_file": "test-login", "restart_on_checkout": ["backend"]},
              open(os.path.join(CONFIG, "repos", "repo", "stack", "stack.json"), "w"))
    for name in ("codex", "gh", "flow-stack", "curl", "pbcopy", "chrome"):
        path = os.path.join(BIN, name)
        open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (os.path.join(HERE, "fake_agent.py"),
                                                                               name))
        os.chmod(path, 0o755)
    open(os.path.join(TMP, "check_standin.py"), "w").write(CHECK_STANDIN)
    path = os.path.join(BIN, "claude")
    open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s "$@"\n' % os.path.join(TMP, "check_standin.py"))
    os.chmod(path, 0o755)
    json.dump({"autopilot": True, "run_doc": True}, open(os.path.join(CONFIG, "machine.json"), "w"))


class Env:
    def __init__(self, name):
        self.repo, self.work, self.count = (os.path.join(TMP, name, d) for d in ("repo", "work", "count"))
        for d in (self.repo, self.count):
            os.makedirs(d)
        self.env = dict(os.environ, FLOW_CLAUDE_BIN=BIN + "/claude", FLOW_CODEX_BIN=BIN + "/codex",
                        FLOW_WORK_DIR=self.work, FLOW_STACK_BIN=BIN + "/flow-stack", FAKE_COUNTER_DIR=self.count,
                        FLOW_SETUP="0", FAKE_AUTOFIX="none", PATH=BIN + ":" + os.environ["PATH"])

    def git(self, *a):
        return subprocess.run(["git"] + list(a), cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()

    def run(self, *a, env=None, expect=0, cwd=None):
        r = subprocess.run([FLOW] + list(a), cwd=cwd or self.repo, env=dict(self.env, **(env or {})),
                           capture_output=True, text=True)
        if expect is not None and r.returncode != expect:
            print("  unexpected exit %d from flow %s:\n%s" % (r.returncode, " ".join(a), r.stdout + r.stderr))
        return r

    def json(self, *a, **kw):
        out = self.run(*a, **kw).stdout.strip()
        try:
            return json.loads(out.splitlines()[-1] if not out.startswith("{\n") else out)
        except (ValueError, IndexError):
            print("  not JSON from flow %s: %s" % (" ".join(a), out[-500:]))
            return {}

    def body(self, data):
        path = os.path.join(self.count, "body-%d.json" % time.time_ns())
        json.dump(data, open(path, "w"))
        return path

    def n(self, name):
        p = os.path.join(self.count, name)
        return int(open(p).read()) if os.path.exists(p) else 0


def wait_for(test, secs=90):
    deadline = time.time() + secs
    while time.time() < deadline:
        try:
            if test():
                return True
        except (OSError, ValueError, KeyError, IndexError, StopIteration):
            pass
        time.sleep(0.5)
    return False


def new_card(e, branch, origin=False):
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")  # runs in a slot, so the test pass runs
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    if origin:
        bare = os.path.join(os.path.dirname(e.repo), "origin.git")
        subprocess.run(["git", "init", "-q", "--bare", bare], check=True)
        e.git("remote", "add", "origin", bare)
    e.git("checkout", "-qb", branch)
    e.run("plan", branch, env={"FAKE_PLAN_ANSWER": "yes"})


def cli_test():
    print("== record: a build card's record in its status, decisions checked for conflicts, kept when it finishes")
    e = Env("cli")
    new_card(e, "TEST-30", origin=True)
    task = os.path.join(e.work, "TEST-30")
    e.run("approve")
    s = e.json("status", "--json")
    rec = s.get("record") or {}
    b, ev = by_id(rec.get("behaviours") or []), by_id(rec.get("evidence") or [])
    check(rec.get("summary") and rec.get("repo") is None and {"A1", "A2", "R1", "FW1"} <= set(b)
          and not {"T1", "T2"} & set(b), "status has the record: the plan's criteria (its scenarios prove them, so "
          "they are evidence, not behaviours) and the walkthrough's rules and waits (%r)" % sorted(b))
    check(b.get("R1", {}).get("status") == "proven" and "test:T2" in b["R1"]["evidence"]
          and ev.get("test:T1", {}).get("fresh") and ev["test:T1"]["steps"],
          "the test pass proves the rule it is evidence for, with its steps, fresh on this code")
    check(by_id(rec["decisions"]).get("plan:Q1", {}).get("chosen") == "yes", "the plan's answered question is a decision")
    q1 = by_id(rec["decisions"]).get("plan:Q1", {})
    check(b.get("A1", {}).get("short") == "Empty list average" and b.get("A2", {}).get("short") == "Other averages"
          and b.get("A1.C1", {}).get("shows") == ["A1"] and b["A1.C1"]["kind"] == "copy"
          and b["A1.C1"]["after"] == "Average: 0" and "A1.C1" in b["A1"]["facets"] and q1.get("kind") == "behaviour",
          "the plan's short names, a rule's copy and a decision's kind reach the card's record")
    check(q1.get("followed", {}).get("state") in ("followed", "unchecked", "stale", "not_followed")
          and q1.get("expect") is not None and set(rec["summary"].get("decisions_followed") or {}) ==
          {"followed", "not_followed", "unchecked", "stale"},
          "status says whether each decision is followed, from its expectations (%r)" % q1.get("followed"))
    check(wait_for(lambda: json.load(open(task + "/record.json"))["checks"]["plan:Q1"]["check"]["verdict"] == "clear")
          and by_id(e.json("status", "--json")["record"]["decisions"])["plan:Q1"]["check"]["verdict"] == "clear",
          "approving the plan checks its answers for conflicts in the background")

    d = e.json("record", "--add-decision", e.body({
        "question": "Round averages?", "options": ["half up", "truncate"], "chosen": "truncate",
        "why": "the ledger truncates", "about": ["T1"], "from": {"conversation": "discuss-x", "turn": 2,
                                                                 "quote": "truncate, like the ledger"}}),
        "--json", env={"FAKE_CONFLICT": "plan:Q1"})
    check(d.get("id") == "rec:1" and d.get("conflicts") == ["plan:Q1"] and d["check"]["verdict"] == "conflict"
          and d["from"]["quote"] == "truncate, like the ledger", "a recorded decision keeps its quote and its conflicts")
    check(e.n("check-decision") == 2 and "--model sonnet" in open(e.count + "/check-decision-args").read(),
          "the conflict check is one pass on the cheap model the settings name for it")
    args = open(e.count + "/check-decision-args").read()
    check("--tools Read,Grep,Glob --strict-mcp-config" in args,
          "it gets only the tools that read files and no MCP server (%s)" % args)
    given = json.load(open(e.count + "/check-decision-given.json"))
    check(given["decision"]["chosen"] == "truncate" and "plan:Q1" in [x["id"] for x in given["card_decisions"]]
          and given["plan"].endswith("plan.md"), "the check is given the card's decisions and the plan")
    s = e.json("status", "--json")
    stop = next((x for x in s.get("needs_you") or [] if x["code"] == "decision_conflict"), None)
    check(stop and stop["items"][0]["key"] == "rec:1" and s["phase"] == "needs_you"
          and s["record"]["summary"]["conflicts"] == 1, "a conflict is a needs-you stop")
    events = [json.loads(l) for l in open(task + "/events.jsonl")]
    check(any(x.get("type") == "needs_you" and x.get("code") == "decision_conflict" for x in events)
          and any(x.get("type") == "decision" and x.get("subject") == "rec:1" for x in events),
          "recording and the conflict reach the event log")
    d2 = e.json("record", "--add-decision", e.body({"question": "Round averages?", "chosen": "half up",
                                                    "why": "agreed with finance", "supersedes": "rec:1",
                                                    "about": ["A1"]}), "--json")
    s = e.json("status", "--json")
    check(d2.get("check", {}).get("verdict") == "clear" and not any(
        x["code"] == "decision_conflict" for x in s.get("needs_you") or []),
        "a decision that supersedes the conflicting one clears the stop")
    shot = os.path.join(TMP, "seen.png")
    open(shot, "wb").write(PNG)
    o = e.json("record", "--add-evidence", e.body({"proves": ["T1"], "observed": "Averages show in the pane",
                                                   "screenshot": shot}), "--json")
    kept = (o.get("media") or {}).get("screenshots") or []
    check(o.get("id") == "obs:1" and kept and kept[0].startswith("attachments/") and os.path.isfile(
        os.path.join(task, kept[0])), "an observation's screenshot from elsewhere is kept with the card")
    out = e.run("record", "--add-decision", e.body({"chosen": "x"}), "--json", expect=1)
    check("question is required" in out.stderr, "a decision without its question is refused")

    r = e.run("finish")
    card = os.path.join(STORE, "cards", "TEST-30.json")
    stored = json.load(open(card)) if os.path.exists(card) else {}
    check(stored.get("pr", {}).get("url", "").endswith("/pull/42") and stored.get("record", {}).get("summary")
          and stored.get("kind") == "build", "finishing keeps the card's record with its PR in the repository's store")
    check(any(os.path.isfile(os.path.join(STORE, t)) for t in stored.get("thumbnails", {}).values()),
          "the store keeps the screenshots' thumbnails")
    shutil.rmtree(task)
    hits = e.json("record", "--json", "why", "round", "averages")
    top = (hits.get("hits") or [{}])[0]
    check(top.get("card") == "TEST-30" and top.get("entity", {}).get("chosen") == "half up"
          and top.get("uid") is None and top["entity"].get("uid") == "TEST-30/rec:2",
          "the record outlives the task folder, and a question lands on the current decision")
    plain = e.run("record", "finance").stdout
    check("half up" in plain and "agreed with finance" in plain and "pull/42" in plain,
          "flow record prints the decision, its why, and its card's PR")
    check(e.json("record", "--json", "--repo", "other", "finance").get("hits") == [] and e.json(
        "record", "--json", "--repo", "repo", "finance", cwd=TMP).get("hits"), "--repo chooses the repository's store")

    print("== record: a decision that contradicts another card's")
    e2 = Env("cli2")
    new_card(e2, "TEST-31")
    d = e2.json("record", "--add-decision", e2.body({"question": "Round averages?", "chosen": "truncate"}), "--json",
                env={"FAKE_CONFLICT": "repo"})
    check(d.get("conflicts") == ["TEST-30/rec:2"] and d["conflict_details"][0]["card"] == "TEST-30",
          "the check compares with the repository's other cards")
    s = e2.json("status", "--json")
    stop = next((x for x in s.get("needs_you") or [] if x["code"] == "decision_conflict"), {})
    check("half up" in stop.get("label", "") and "card 'TEST-30'" in stop.get("label", ""),
          "the stop names the other card's decision (%r)" % stop.get("label"))
    return e2


def settled_test():
    print("== record: a newer decision that answers a conflict again settles it")
    e = Env("settled")
    new_card(e, "TEST-36")
    e.run("approve")
    # A risk answered one way goes against the plan's answer; a later decision, asked in other words, settles it the
    # other way. Its conflict check says it answers the risk again, so the risk's answer is replaced and the stop goes.
    risk = e.json("record", "--add-decision", e.body({"question": "Risk: an empty export reads as an error",
                                                      "options": ["Fix it first", "Accept it"], "chosen": "Fix it first",
                                                      "kind": "process"}), "--json", env={"FAKE_CONFLICT": "plan:Q1"})
    s = e.json("status", "--json")
    check(any(x["code"] == "decision_conflict" for x in s.get("needs_you") or []), "the risk's answer conflicts")
    later = e.json("record", "--add-decision", e.body({"question": "Should an empty export show an error?",
                                                       "chosen": "No, it shows an empty file", "about": ["A1"]}),
                   "--json", env={"FAKE_REPLACES": "conflict"})
    given = json.load(open(e.count + "/check-decision-given.json"))
    check(given.get("card_conflicts") == [{"decision": risk["id"], "with": "plan:Q1", "why": "they cannot both hold"}],
          "the check of a newer decision is given the card's standing conflicts (%r)" % given.get("card_conflicts"))
    s = e.json("status", "--json")
    dec = by_id(s["record"]["decisions"])
    check(later.get("replaces") == [risk["id"]] and dec[risk["id"]]["status"] == "superseded"
          and dec[risk["id"]]["superseded_by"] == later["id"] and dec[later["id"]].get("settled") == [
              {"decision": risk["id"], "with": "plan:Q1"}]
          and not any(x["code"] == "decision_conflict" for x in s.get("needs_you") or []),
          "a newer decision its check finds answers the conflict again replaces that answer, settles the conflict, "
          "and says so (%r)" % dec[later["id"]].get("settled"))
    again = e.json("record", "--add-decision", e.body({"question": "Should an empty export show an error?",
                                                       "chosen": "Yes, a short note"}), "--json")
    dec = by_id(e.json("status", "--json")["record"]["decisions"])
    check(dec[later["id"]]["superseded_by"] == again["id"] and dec[again["id"]]["supersedes"] == later["id"],
          "a decision recorded on the same question in the same words takes the earlier one's place, whatever its "
          "check says")


def lineage_test():
    print("== record: a card's behaviours linked to the earlier cards' they change, and decisions on that lineage")
    e = Env("lineage")
    new_card(e, "TEST-33")
    e.run("approve")
    out = e.json("record", "--link", "--json", env={"FAKE_LINK": "changes"})
    r1 = (out.get("lineage") or {}).get("A1") or [{}]
    check(out.get("saved") and [x.get("uid") for x in r1] == ["TEST-31/A1", "TEST-30/A1"]
          and r1[0].get("relation") == "changes" and r1[0].get("why"), "flow record --link links a fact to the finished card's same fact (%r)" % r1)
    given = json.load(open(e.count + "/link-behaviours-given.json"))
    uids = [c["uid"] for b in given["behaviours"] for c in b["candidates"]]
    check(e.n("link-behaviours") == 1 and uids and all(u.split("/")[0] in ("TEST-30", "TEST-31") for u in uids),
          "one link pass, given only the earlier cards' behaviours as candidates")
    check("--model sonnet" in open(e.count + "/link-behaviours-args").read(),
          "the link pass runs on the conflict check's cheap model setting")
    check("--tools Read,Grep,Glob --strict-mcp-config" in open(e.count + "/link-behaviours-args").read(),
          "and gets only the tools that read files and no MCP server")
    e.json("record", "--link", "--json", env={"FAKE_LINK": "changes"})
    check(e.n("link-behaviours") == 1, "linking again with nothing changed needs no pass")
    plain = e.run("record", "--link", "--again", env={"FAKE_LINK": "changes"}).stdout
    check(e.n("link-behaviours") == 2 and "A1 changes TEST-30/A1" in plain, "--again judges every behaviour anew")
    s = e.json("status", "--json")
    check("TEST-30/A1" in [x["uid"] for x in by_id(s["record"]["behaviours"])["A1"]["lineage"]],
          "the card's status shows each behaviour's lineage")
    hits = e.json("record", "--json", "average", "empty", "list").get("hits") or []
    early = next((h for h in hits if h["kind"] == "behaviour" and h["card"] == "TEST-30" and h["id"] == "A1"), {})
    late = next((h for h in hits if h["kind"] == "behaviour" and h["card"] == "TEST-33" and h["id"] == "A1"), {})
    check([x["uid"] for x in early.get("later") or []] == ["TEST-33/A1"]
          and [x["uid"] for x in late.get("lineage") or []] == ["TEST-31/A1", "TEST-30/A1"],
          "a behaviour's search hit carries its lineage and what came after it")

    d = e.json("record", "--add-decision", e.body({"question": "What is the average of nothing?", "chosen": "NaN",
                                                   "why": "callers must notice", "about": ["A1"]}), "--json",
               env={"FAKE_CONFLICT": "lineage"})
    given = json.load(open(e.count + "/check-decision-given.json"))
    lin = given.get("lineage_decisions") or [{}]
    check([x.get("id") for x in lin] == ["TEST-30/walkthrough:DC1", "TEST-30/rec:2"]
          and all(x.get("behaviour") == "TEST-30/A1" and x.get("relation") == "changes" for x in lin),
          "the conflict check gets the decisions on the rule's earlier version")
    check(d.get("conflicts") == ["TEST-30/walkthrough:DC1"] and e.n("link-behaviours") == 2,
          "a decision that contradicts the earlier card's on the same lineage is a conflict")
    s = e.json("status", "--json")
    check(any(x["code"] == "decision_conflict" for x in s.get("needs_you") or []), "the conflict is a needs-you stop")
    e.json("record", "--add-decision", e.body({"question": "What is the average of nothing?", "chosen": "NaN",
                                               "why": "agreed: callers must notice", "about": ["A1"],
                                               "supersedes": "TEST-30/walkthrough:DC1"}), "--json")
    s = e.json("status", "--json")
    check(not any(x["code"] == "decision_conflict" for x in s.get("needs_you") or []),
          "superseding the earlier card's decision on purpose settles it")

    # The service's PR lookup sees the PR merged: the card's record is kept again, with the merge commit.
    import flowapi
    import flowgithub
    api = flowapi.Api([FLOW], e.work, "token", "test")
    api.env.update(e.env)
    merged = {"url": "https://github.com/o/r/pull/9", "number": 9, "title": "Averages", "state": "merged",
              "draft": False, "head_sha": "h" * 40, "merge_commit": "m" * 40}
    real = flowgithub.pr_details
    flowgithub.pr_details = lambda wt, target: merged
    try:
        api.pr_lookup("TEST-33", force=True)
        card = os.path.join(STORE, "cards", "TEST-33.json")
        deadline = time.time() + 90
        while time.time() < deadline and json.load(open(card)).get("merge_commit") != "m" * 40:
            time.sleep(0.5)
        check(json.load(open(card)).get("merge_commit") == "m" * 40,
              "once the PR lookup sees the PR merged, the card's record is kept again with its merge commit")
        api.pr_lookup("TEST-33", force=True)
        # Merged on GitHub, the card is done: `flow done` keeps its record (design.md section 23), once.
        logs = [f for f in os.listdir(os.path.join(e.work, "TEST-33", "logs")) if f.startswith("app-record-")] + \
            [f for f in os.listdir(os.path.join(e.work, ".app-logs")) if f.startswith("done-TEST-33-")]
        check(len(logs) == 1, "a merge is kept once, not on every lookup (%r)" % logs)
    finally:
        flowgithub.pr_details = real

    print("== record: what changed lately, from the command line")
    open(e.repo + "/calc.js", "a").write("// moved on\n")
    e.run("record", "--save")
    out = e.json("record", "--recent", "--json")
    items = out.get("items") or []
    kinds = [(i["kind"], i["uid"]) for i in items]
    check(kinds and kinds[0] == ("conflict", "TEST-31/rec:1") and items[0]["other"]["uid"] == "TEST-30/rec:2",
          "flow record --recent puts the standing conflict first (%r)" % kinds[:3])
    change = next((i for i in items if i["kind"] == "change" and i["uid"] == "TEST-33/A1"
                   and i["other"]["uid"] == "TEST-30/A1"), {})
    check(change.get("uid") == "TEST-33/A1"
          and change["other"]["relation"] == "changes", "a behaviour a later card changed is in the feed")
    decided = next((i for i in items if i["uid"] == "TEST-33/rec:2"), {})
    check(decided.get("kind") == "decision" and decided["other"]["chosen"] == "Return 0",
          "a decision that superseded another card's names it")
    stale = [i for i in items if i["kind"] == "stale" and i["card"] == "TEST-33"]
    check(stale and all(i["stale_at"] and i["at"] == i["stale_at"] for i in stale),
          "evidence that went out of date when the code moved is in the feed with when")
    ats = [i["at"] or "" for i in items[1:]]
    check(ats == sorted(ats, reverse=True) and {"TEST-30", "TEST-31", "TEST-33"} <= {c["card"] for c in out["cards"]},
          "the rest is newest first, with the cards it names")
    short = e.json("record", "--recent", "--limit", "2", "--json")
    check(len(short["items"]) == 2 and short["more"], "--limit cuts the feed and says there is more")
    plain = e.run("record", "--recent").stdout
    check("Conflict: 'truncate' conflicts with 'half up'" in plain and "Changed: " in plain
          and "Out of date: " in plain, "flow record --recent prints the feed")
    return e


def prove_test():
    print("== record: Prove it reruns one scenario on the current code and keeps the others' results")
    e = Env("prove")
    new_card(e, "TEST-32")
    task = os.path.join(e.work, "TEST-32")
    e.run("approve")
    runs = e.n("test")
    open(e.repo + "/calc.js", "a").write("// moved on\n")
    s = e.json("status", "--json")
    ev = by_id(s["record"]["evidence"])
    check(not ev["test:T1"]["fresh"] and not ev["test:T2"]["fresh"], "once the code moves, every scenario is stale")
    out = e.run("test", "--only", "T2", env={"FAKE_T2": "fail"})
    report = open(os.path.join(task, "test-report.md")).read()
    data = json.loads(report.rsplit("```json\n", 1)[1].split("\n```")[0])
    results = {sc["id"]: sc["result"] for sc in data["scenarios"]}
    check(out.returncode == 0 and e.n("test") == runs + 1 and open(e.count + "/test-only").read() == "T2",
          "flow test --only T2 runs one pass that is told to rerun only T2")
    check(results == {"T1": "pass", "T2": "fail"} and "## Rerun of T2" in report,
          "the rerun's result replaces T2's and keeps T1's, and the report says what was rerun")
    s = e.json("status", "--json")
    ev = by_id(s["record"]["evidence"])
    scen = {sc["id"]: sc for sc in s["test"]["scenarios"]}
    check(ev["test:T2"]["fresh"] and ev["test:T2"]["result"] == "fails" and not ev["test:T1"]["fresh"]
          and scen["T2"]["fresh"] and not scen["T1"]["fresh"] and s["test"]["status"] == "stale",
          "the rerun scenario is fresh and the others keep their own freshness")
    out = e.run("test", "--only", "T1")
    s = e.json("status", "--json")
    check(s["test"]["status"] == "done" and all(sc["fresh"] for sc in s["test"]["scenarios"]),
          "once every scenario has rerun on this code, the pass is current again")
    out = e.run("test", "--only", "T9", expect=1)
    check("--only takes the ids" in out.stderr and "T1, T2" in out.stderr, "an unknown scenario id is refused")

    print("== record: a decision made with flow decide is checked for conflicts in the background")
    key = next((f["key"] for f in (s.get("findings") or {}).get("open") or []), None)
    started = time.time()
    out = e.run("decide", key or "none", "drop", "--reason", "it never happens", env={"FAKE_CONFLICT": "plan:Q1"})
    check(out.returncode == 0 and time.time() - started < 30, "flow decide returns without waiting for the check")

    def stop():
        found = e.json("status", "--json")
        return next(x for x in found.get("needs_you") or [] if x["code"] == "decision_conflict")
    check(key and wait_for(lambda: stop()["items"][0]["key"] == key and stop()["items"][0]["with"] == "plan:Q1"),
          "a conflict found for a flow decide decision is the same needs-you stop (%r)" % key)
    if failures and failures[-1].startswith("a conflict found for a flow decide"):
        logs = os.path.join(task, "logs")
        for f in sorted(os.listdir(logs)):
            if f.startswith("record-check"):
                print("  %s: %s" % (f, open(os.path.join(logs, f)).read()[-800:]))
        print("  record.json: %s" % open(os.path.join(task, "record.json")).read()[-1500:])
    n = e.n("check-decision")
    e.run("record", "--check", key or "none")
    check(e.n("check-decision") == n, "a decision already checked as it stands is not checked again")

    sys.path.insert(0, os.path.join(ROOT, "lib"))
    import flowapi
    api = flowapi.Api([FLOW], e.work, "token", "test")
    started = []
    api.start = lambda name, action, extra=(): started.append((action, list(extra))) or {"started": True}
    code, _ = api.route("POST", "/api/tasks/TEST-32/actions/test", {}, {"only": ["T2", "X1"]})
    check(code == 202 and started[-1] == ("test", ["--only", "T2,X1"]),
          "the service's test action takes only: [ids] as flow test --only")
    try:
        api.route("POST", "/api/tasks/TEST-32/actions/test", {}, {"only": ["T2; rm"]})
        check(False, "the service refuses an only that is not scenario ids")
    except flowapi.ApiError as err:
        check(err.code == 400, "the service refuses an only that is not scenario ids")


def api_test(e):
    print("== record: the API")
    import urllib.request
    import urllib.error
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    machine = os.path.join(CONFIG, "machine.json")
    json.dump(dict(json.load(open(machine)), home_port=port), open(machine, "w"))
    started = json.loads(e.run("home", "start", "--json").stdout.strip().splitlines()[-1])
    base, token = "http://127.0.0.1:%d" % port, started.get("token")

    def call(path, method="GET", body=None):
        req = urllib.request.Request(base + path, method=method, headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + token},
            data=json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.status, json.loads(r.read().decode() or "null")
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode() or "null")
    try:
        code, snap = call("/api/tasks/TEST-31")
        check(code == 200 and snap["record"]["summary"]["conflicts"] == 1, "a task's status carries its record")
        code, d = call("/api/decisions", "POST", {"task": "TEST-31", "question": "Show a hint?", "chosen": "no",
                                                  "why": "quiet screens", "supersedes": "rec:1"})
        check(code == 200 and d.get("id") == "rec:2" and d["check"]["verdict"] == "clear",
              "POST /api/decisions records a decision and checks it")
        code, err = call("/api/decisions", "POST", {"task": "TEST-31", "chosen": "x"})
        check(code == 400 and "question" in err.get("error", ""), "a decision without its question is a 400")
        task = os.path.join(e.work, "TEST-31")
        os.makedirs(os.path.join(task, "attachments"))
        open(os.path.join(task, "attachments", "20261212-100000-abcd-pane.png"), "wb").write(PNG)
        code, o = call("/api/evidence", "POST", {"task": "TEST-31", "proves": ["T1"], "observed": "it works",
                                                 "screenshot": "20261212-100000-abcd-pane.png"})
        check(code == 200 and o.get("media", {}).get("screenshots") == ["attachments/20261212-100000-abcd-pane.png"],
              "POST /api/evidence records an observation with an attached screenshot")
        code, _ = call("/api/evidence", "POST", {"task": "TEST-31", "proves": ["T1"], "observed": "x",
                                                 "screenshot": "/etc/hosts"})
        check(code == 400, "a screenshot outside the task folder is a 400")
        code, found_all = call("/api/record")
        code, found = call("/api/record?q=quiet+screens")
        check(code == 200 and found["hits"] and found["hits"][0]["card"] == "TEST-31"
              and any(c["card"] == "TEST-30" and not c["live"] for c in found["cards"])
              and any(c["card"] == "TEST-31" and c["live"] for c in found["cards"]),
              "GET /api/record searches the store and the cards in progress")
        code, found = call("/api/record?repo=repo&q=finance")
        check(code == 200 and found["hits"] and found["hits"][0]["card"] == "TEST-30",
              "GET /api/record finds a finished card's decision by its why")
        code, found = call("/api/record?repo=elsewhere&q=finance")
        check(code == 200 and found["hits"] == [], "GET /api/record keeps to the repository asked for")
        media = next((c["media"] for c in found_all["cards"] if c["card"] == "TEST-30"), [])
        shot = next((m for m in media if m.endswith(".png")), None)
        req = urllib.request.Request(base + "/api/record/media?card=TEST-30&path=" + (shot or ""),
                                     headers={"Authorization": "Bearer " + token})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                got = r.status, r.headers.get("Content-Type"), r.read()[:8]
        except urllib.error.HTTPError as err:
            got = err.code, None, b""
        check(shot and got == (200, "image/png", PNG[:8]),
              "GET /api/record/media serves a finished card's screenshot from the store (%r)" % (got[:2],))
        code, _ = call("/api/record/media?card=TEST-30&path=../cards/TEST-30.json")
        check(code == 404, "the media route serves only the store's media")
        code, h = call("/api/record/behaviour?uid=TEST-33/A1")
        line = [(x["uid"], x["relation"]) for x in h.get("timeline") or []] if code == 200 else []
        check(line == [("TEST-30/A1", None), ("TEST-31/A1", None), ("TEST-33/A1", "changes")]
              and h["behaviour"]["uid"] == "TEST-33/A1",
              "GET /api/record/behaviour gives a behaviour's timeline across cards (%r)" % line)
        first = (h.get("timeline") or [{}])[0]
        check(first.get("pr", {}).get("url", "").endswith("/pull/42") and any(
            x["id"] == "walkthrough:DC1" and x["superseded_by"] == "TEST-33/rec:2" for x in first.get("decisions") or []),
            "each step has its card's PR and decisions, and a decision a later card superseded says so")
        code, h = call("/api/record/behaviour?repo=repo&uid=TEST-30/A1")
        check(code == 200 and [x["uid"] for x in h["behaviour"]["later"]] == ["TEST-33/A1"],
              "an earlier behaviour lists what came after it")
        check(call("/api/record/behaviour?uid=TEST-30/NOPE")[0] == 404 and call("/api/record/behaviour?uid=x")[0] == 400,
              "an unknown behaviour is a 404 and a malformed uid a 400")
        code, feed = call("/api/record/recent")
        kinds = [(i["kind"], i["uid"]) for i in feed.get("items") or []] if code == 200 else []
        check(("decision", "TEST-31/rec:2") in kinds and ("change", "TEST-33/A1") in kinds
              and any(k == "stale" for k, _ in kinds) and isinstance(feed.get("more"), bool),
              "GET /api/record/recent gives decisions, changes and stale evidence (%r)" % kinds[:4])
        check(any(c["card"] == "TEST-31" and c["live"] for c in feed["cards"]),
              "the feed includes the cards in progress")
        code, feed = call("/api/record/recent?since=2999-01-01")
        check(code == 200 and feed["items"] == [] and feed["more"] is False, "since leaves out everything older")
        check(call("/api/record/recent?limit=0")[0] == 400 and call("/api/record/recent?since=soon")[0] == 400,
              "a bad limit or since is a 400")
        code, kept = call("/api/decisions/keep", "POST", {"task": "TEST-31", "id": "rec:2"})
        check(code == 200 and kept.get("id") == "rec:2" and kept.get("key") and kept.get("at"),
              "POST /api/decisions/keep keeps a choice as it is, with what it said then (%r)" % (kept,))
        code, err = call("/api/decisions/keep", "POST", {"task": "TEST-31", "id": "rec:2", "key": "0" * 12})
        check(code == 400 and "changed" in err.get("error", ""), "a choice that changed since it was shown is a 400")
        check(call("/api/decisions/keep", "POST", {"task": "TEST-31"})[0] == 400
              and call("/api/decisions/keep", "POST", {"task": "TEST-31", "id": "rec:99"})[0] == 400,
              "a keep without a decision, or of one the card does not have, is a 400")
        code, linked = call("/api/record/link", "POST", {"task": "TEST-31"})
        check(code == 200 and linked.get("saved") and isinstance(linked.get("lineage"), dict),
              "POST /api/record/link links a card's behaviours on demand")
    finally:
        e.run("home", "stop")


def decided_test():
    print("== record: flow plan is told what related cards decided before")
    import flowrecord as fr

    def keep(name, title, question, chosen, why=""):
        fr.save_card(STORE, os.path.join(TMP, "gone", name), {"card": name, "title": title, "record": {
            "decisions": [{"id": "rec:1", "question": question, "chosen": chosen, "why": why,
                           "at": "2026-11-02T10:00:00", "status": "current"}], "behaviours": []}})

    try:
        keep("TEST-20", "Averages of empty lists", "What is the average of an empty list?", "0", "callers show it")
        keep("TEST-21", "Rate limit the export", "Average of an empty list?", "NaN")
        e = Env("decided")
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("orig\n")
        e.git("add", ".")
        e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
        e.git("checkout", "-qb", "averages")
        e.run("plan", "Show the average of an empty list", env={"FAKE_PLAN_ANSWER": "yes"})
        prompt = open(e.count + "/plan-prompt").read()
        check("- Decided on TEST-20 (2026-11-02): What is the average of an empty list? → 0 because callers show it "
              "[TEST-20/rec:1]" in prompt and "cite it instead of asking again" in prompt and "supersedes" in prompt,
              "the plan's first prompt carries what a related card decided before")
        check("TEST-21" not in prompt and "TEST-30" not in prompt, "unrelated cards are left out")
        e.run("plan")
        prompt = open(e.count + "/plan-prompt").read()
        check(prompt.startswith("RESUME") and "Decided on" not in prompt,
              "resuming the plan does not repeat what the session was told")
        keep("TEST-23", "Empty list averages in the API", "Does the API answer an empty list's average?", "yes, 0")
        e.run("plan")
        prompt = open(e.count + "/plan-prompt").read()
        check("[TEST-23/rec:1]" in prompt and "TEST-20/rec:1" not in prompt,
              "resuming tells the session only what was decided since")
    finally:
        for name in ("TEST-20", "TEST-21", "TEST-23"):
            path = os.path.join(STORE, "cards", name + ".json")
            if os.path.exists(path):
                os.remove(path)
        fr.write_index(STORE)


def review_tests_unit_test():
    print("== record: a review's test pass, its scenarios on the behaviours they show, the project's checks apart")
    d = os.path.join(TMP, "review-search")
    os.makedirs(d)
    rules = [{"id": "R1", "statement": "Someone not signed in who opens the search page gets the sign-in page. A "
                                       "signed-in person searches only their own notes."},
             {"id": "R6", "statement": "The app escapes text a person typed before it goes in a page. The results "
                                       "heading is the one exception."},
             {"id": "R8", "statement": "A missing, zero or negative page number means page 1."}]
    json.dump({"generated": "2026-12-14 07:17", "diff": "abc", "sections": [
        {"id": "rules", "title": "Rules", "md": "", "raw": "", "check": {"claims": 3, "flagged": 0, "unconfirmed": 0,
                                                                          "disputed": 0},
         "data": {"part": "rules", "rules": rules}}]}, open(os.path.join(d, "walkthrough.json"), "w"))
    # A pass with no app: the change's scenarios ran as a suite, beside the project's own tests.
    md(os.path.join(d, "test-report.md"), "Tests", {"report": "test-report", "scenarios": [
        {"id": "T4", "name": "the search term is escaped in the heading", "via": "suite",
         "did": "flow-search.e2e.js T4: GET /notes/search?q=<img>", "expected": "the term is shown as text",
         "actual": "<h1>Results for \"<img src=x>\"</h1> is sent raw", "result": "fail",
         "seen": "The heading ran the typed markup instead of showing it", "why": "  "},
        {"id": "X6", "name": "search sees only your own notes", "via": "suite", "did": "db.searchNotes for two accounts",
         "expected": "each account sees only its own notes", "result": "pass", "seen": "Each saw only their own",
         "why": "a passing test has no why"},
        {"id": "X8", "name": "the export button downloads a file", "via": "suite", "did": "GET /export",
         "result": "pass"},
        {"id": "X9", "name": "the project's tests", "via": "suite", "did": "npm ci && npm test", "result": "pass"},
        {"id": "X10", "name": "eslint on the changed files", "via": "command", "did": "npx eslint src",
         "result": "fail"}]})
    status = {"task": {"name": "review-search"}, "stages": [{"name": "test", "status": "done"}],
              "walkthrough": {"fresh": True, "code_fresh": True}, "test": {"status": "done", "scenarios": []}}
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    ev = by_id(rec["evidence"])
    check(ev["test:T4"]["proves"] == ["R6"] and ev["test:X6"]["proves"] == ["R1"],
          "a scenario nothing links to goes on the behaviour its words are about (%r, %r)"
          % (ev["test:T4"]["proves"], ev["test:X6"]["proves"]))
    check(ev["test:X8"]["proves"] == [], "one whose words fit no behaviour stays on none (%r)" % ev["test:X8"]["proves"])
    check([i for i in ("test:T4", "test:X6", "test:X8", "test:X9", "test:X10") if ev[i]["project_check"]]
          == ["test:X9", "test:X10"] and ev["test:X9"]["proves"] == [] and ev["test:X10"]["proves"] == [],
          "only the project's own tests and lint are its checks, tied to no behaviour")
    check(ev["test:T4"]["saw_plain"] == "The heading ran the typed markup instead of showing it"
          and ev["test:T4"]["expected"] == "the term is shown as text" and ev["test:T4"]["why"] is None
          and ev["test:X6"]["saw_plain"] == "Each saw only their own" and ev["test:X6"]["why"] is None
          and ev["test:X8"]["saw_plain"] is None,
          "a test keeps what it saw in plain words, and why only for a failure that says (%r)"
          % {k: (ev[k]["saw_plain"], ev[k]["why"]) for k in ("test:T4", "test:X6", "test:X8")})
    b = by_id(rec["behaviours"])
    check(b["R6"]["status"] != "proven" and "test:T4" in b["R6"]["evidence"],
          "the failing scenario marks its behaviour (%r)" % b["R6"]["status"])


def feel_outcome_unit_test():
    """A Feel row from a test that did not pass, or was staged by hand, says so in its own words; one from a passing
    test under real conditions reads as it always has."""
    d, status = sample_task("feel-outcome")
    path = os.path.join(d, "walkthrough.json")
    walk = json.load(open(path))
    feel = next(s for s in walk["sections"] if s["id"] == "feel")
    feel["data"]["waits"] += [
        {"id": "FW2", "step": "Re-check the average", "ms": 40, "shows": "the list shows NaN", "scenario": "T2",
         "result": "fail", "stands_in": "a server clock running behind the database"},
        {"id": "FW3", "step": "Average a long list", "ms": None, "shows": "", "scenario": "T3", "result": "needs-you"},
        {"id": "FW4", "step": "Average with the cache off", "ms": 300, "shows": "the average", "scenario": "T1",
         "stands_in": "the cache being down"}]
    feel["data"]["states"] = [{"id": "FS1", "state": "error", "where": "Average page", "shows": "Not a number",
                               "scenario": "T2", "result": "fail",
                               "stands_in": "a server clock running behind the database"}]
    json.dump(walk, open(path, "w"))
    b = by_id(fr.build(d, status, diff_hash="abc", head="h1")["behaviours"])
    check(b["FW1"]["statement"] == "show the average: 2.4 s" and b["FW1"]["after"] == "a spinner",
          "a wait from a passing test reads as it always has")
    check(b["FW2"]["statement"] == "Re-check the average: 0.0 s (failed in testing; set up to stand in for a server "
          "clock running behind the database)" and b["FW2"]["after"] == "the list shows NaN",
          "a wait from a failing, staged test says it failed and what its setup stood in for (%r)" % b["FW2"]["statement"])
    check(b["FW3"]["statement"] == "Average a long list: not timed (waiting on your step)"
          and b["FW4"]["statement"] == "Average with the cache off: 0.3 s (set up to stand in for the cache being down)",
          "a wait that waits on the person says so, and a passing staged one names its condition")
    check(b["FS1"]["statement"] == "error on Average page (failed in testing; set up to stand in for a server clock "
          "running behind the database)", "a state met in a staged test names the condition it stands in for")


def background_unit_test():
    """A timing no person waits for (how often a job runs, how long a worker waits between runs) is never a behaviour:
    not "Between runs takes 3600.0 s", whether the walkthrough marks it or only its length gives it away."""
    d, status = sample_task("feel-background")
    path = os.path.join(d, "walkthrough.json")
    walk = json.load(open(path))
    feel = next(s for s in walk["sections"] if s["id"] == "feel")
    feel["data"]["waits"] += [
        {"id": "FW2", "step": "Between sync runs", "ms": 3600000, "shows": "nothing between runs", "scenario": "T1"},
        {"id": "FW3", "step": "Wait for the nightly sync", "ms": 1200, "shows": "", "scenario": "T1",
         "background": True},
        {"id": "FW4", "step": "Export the orders", "ms": 14 * 60 * 1000, "shows": "a progress bar", "scenario": "T1"}]
    feel["data"]["states"] = [{"id": "FS1", "state": "other", "where": "Between sync runs", "shows": "No output",
                               "scenario": "T1", "background": True},
                              {"id": "FS2", "state": "empty", "where": "Orders page", "shows": "No orders yet",
                               "scenario": "T1"}]
    json.dump(walk, open(path, "w"))
    b = by_id(fr.build(d, status, diff_hash="abc", head="h1")["behaviours"])
    check("FW2" not in b and "FW3" not in b and "FS1" not in b,
          "an hour between runs, and a row the walkthrough marks as background, are not behaviours (%r)" % sorted(b))
    check(b["FW1"]["statement"] == "show the average: 2.4 s" and "FW4" in b and "FS2" in b,
          "a step a person waits for, even a long one, and a state they see, stay as they were")
    check(fr.unattended({"ms": fr.BACKGROUND_MS}, "waits") and not fr.unattended({"ms": fr.BACKGROUND_MS}, "states")
          and not fr.unattended({"ms": None}, "waits") and not fr.unattended({"ms": True}, "waits"),
          "only a wait's own length, or the walkthrough's word, makes a row background")


def plan_options_unit_test():
    """A plan question's options reach its open decision; the recommendation is always one of them, once."""
    d, status = sample_task("options")
    path = os.path.join(d, "plan.md")
    text = open(path).read()
    plan = json.loads(text[text.rindex("```json") + 7:text.rindex("```")])
    plan["open_decisions"][1]["options"] = ["yes, under the field", "no", " no ", "", 3]
    md(path, "Plan: averages", plan)
    dec = by_id(fr.build(d, status, diff_hash="abc", head="h1")["decisions"])
    check(dec["plan:Q2"]["status"] == "open" and dec["plan:Q2"]["options"] == ["yes, under the field", "no", "3"],
          "an open plan question carries its options, each once (%r)" % dec["plan:Q2"]["options"])
    plan["open_decisions"][1]["options"] = ["yes, under the field", "only on error"]
    md(path, "Plan: averages", plan)
    dec = by_id(fr.build(d, status, diff_hash="abc", head="h1")["decisions"])
    check(dec["plan:Q2"]["options"] == ["no", "yes, under the field", "only on error"],
          "a recommendation the options leave out is added first (%r)" % dec["plan:Q2"]["options"])
    del plan["open_decisions"][1]["options"]
    md(path, "Plan: averages", plan)
    dec = by_id(fr.build(d, status, diff_hash="abc", head="h1")["decisions"])
    check(dec["plan:Q2"]["options"] == ["no"], "a plan without options offers only its recommendation")
    check(fr.plan_options({"options": "no"}, None) == [] and fr.plan_options(None, "yes") == ["yes"],
          "options that are not a list are ignored")


def main():
    which = set(sys.argv[1:]) or {"unit", "cli", "api"}
    try:
        if "unit" in which:
            unit_test()
            feel_outcome_unit_test()
            background_unit_test()
            lineage_unit_test()
            recent_unit_test()
            facts_unit_test()
            decided_unit_test()
            proven_rule_unit_test()
            older_code_unit_test()
            replay_broke_unit_test()
            seen_only_unit_test()
            settled_unit_test()
            code_refs_unit_test()
            dispute_unit_test()
            followed_unit_test()
            review_tests_unit_test()
            plan_options_unit_test()
        if which & {"cli", "api"}:
            setup_home()
            doc_doubts_test()
            e = cli_test()
            lineage_test()
            decided_test()
            if "cli" in which:
                prove_test()
                settled_test()
            if "api" in which:
                api_test(e)
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
