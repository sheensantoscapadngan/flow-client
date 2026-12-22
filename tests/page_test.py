#!/usr/bin/env python3
"""The evidence page's guards (lib/flowpage.py, app/docs/shapes-page.md), on the invented shop-orders review
(tests/fixtures/page/shop-orders): each a check on what the page shows, never on a model.

    python3 tests/page_test.py                       the checks
    python3 tests/page_test.py --write-app-fixture   writes app/fixtures/record/shop-orders-page.json too
"""
import json
import os
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowpage  # noqa: E402
import flowplain  # noqa: E402
import flowrecord as fr  # noqa: E402
import flowattention as fa  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "page" / "shop-orders"
APP_FIXTURE = ROOT / "app" / "fixtures" / "record" / "shop-orders-page.json"
TMP = tempfile.mkdtemp(prefix="flow-page-tests-")
# The fixture's change: about 200 changed lines, for the reading-cost tripwire (D12).
DIFF_LINES = 204
PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xa7V\xbd\xfa\x00\x00\x00\x00IEND\xaeB`\x82")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def task(name):
    """A copy of the fixture as a task folder, with a placeholder for every picture it names."""
    d = Path(TMP) / name
    shutil.copytree(str(FIXTURE), str(d))
    media = json.loads((d / "media.json").read_text())
    for p in media["images"] + media["posters"]:
        (d / p).parent.mkdir(parents=True, exist_ok=True)
        (d / p).write_bytes(PNG)
    for p in media["videos"]:
        (d / p).parent.mkdir(parents=True, exist_ok=True)
        (d / p).write_bytes(b"mp4")
    return d, json.loads((d / "status.json").read_text())


def build(d, status, asks=None):
    rec = fr.build(d, status, diff_hash="abc", head="h1", asks=asks)
    return rec, rec["page"]


def rows(page):
    return page["working"] + page["broken"]


def words(page):
    """Every word the fully opened page shows (every group open, no pane): the change (else the headline), the strip,
    the frames' captions in the change in action, each cell's title, each broken row's title, what was seen and what was expected,
    each never-seen line, and the unchanged line."""
    sh = (page.get("change") or {}).get("shifts") or []
    out = ["The change " + " ".join("Was: %s Now: %s" % (s["was"] or "", s["now"]) for s in sh) if sh
           else (page.get("headline") or {}).get("text") or "", "seen working don't work never seen running checks"]
    out += [f.get("caption") or "" for f in (page.get("action") or {}).get("frames") or []]
    out += [r["title"] for r in page["working"]]
    out += ["%s Saw: %s Expected: %s" % (r["title"], r["seen"], r["expected"] or "") for r in page["broken"]]
    out += [u["title"] for u in page["unseen"]["items"]]
    out += ["Nothing else changed: %d checks on existing behaviour" % page["unchanged"]["count"]]
    return len(re.findall(r"\S+", " ".join(out)))


def frames_shown(page):
    """The pictures the fully opened page draws: the change in action's, one per cell, one per broken row."""
    return len((page.get("action") or {}).get("frames") or []) + len(page["working"]) + len(page["broken"])


# What no word on the page may look like (the person's rule: nothing raw reaches them): a file or a path, a test's or a
# case's id, a finding's key, the page's own keys, or a changed part's key. Kept apart from lib/flowpage.py `raw`, so
# the guard does not only repeat what the builder checks.
LOOKS_RAW = re.compile(r"[\w-]+\.(?:jsx?|tsx?|py|rb|go|java|json|md|png|jpg|webm|mp4)\b"
                       r"|(?:^|[\s(])(?:\.{0,2}/)?\w[\w.-]*/[\w./-]*\w\.\w+"
                       r"|\b[TXH]\d+(?:/c\d+)?\b|\b(?:BUG|TEST|SEC|ROB|IMP|UX)-\d+\b|\b[A-Z]{2,6}-\d+@\w+"
                       r"|\b(?:scenario|problem|item|copy|parts?|you|obs|test|codex):\S|::")
CODE_KINDS = ("contracts", "routes", "outputs", "schema")


def person_texts(page):
    """Every string of the page a person reads, with where it is: the headline; each row's title, what was seen and
    what was expected; each frame's caption; each never-seen line; each observation's words, step and input; each part's
    name; and each item's detail (a contract's before and after are code, shown as code, and are left out)."""
    out = [("headline", (page.get("headline") or {}).get("text"))]
    for sh in (page.get("change") or {}).get("shifts") or []:
        out += [("change", sh["was"]), ("change", sh["now"])]
    for r in rows(page):
        out += [(r["key"], r["title"]), (r["key"], r["seen"]), (r["key"], r["expected"])]
        out += [(r["key"], f.get("caption")) for f in r["frames"]]
    out += [("action", f.get("caption")) for f in (page.get("action") or {}).get("frames") or []]
    out += [(u["key"], u["title"]) for u in page["unseen"]["items"]]
    for k, o in page["observations"].items():
        out += [(k, o["what"]), (k, o["caption"]), (k, o["expected"]), (k, o["input"]),
                (k, (o.get("step") or {}).get("name"))] + [(k, f.get("caption")) for f in o["frames"]]
    out += [("part", p["name"]) for p in (page.get("parts") or {}).get("items") or []]
    for k, d in page["detail"].items():
        out += [(k, d["title"]), (k, d["why"])] + ([] if d["kind"] in CODE_KINDS else [(k, d["before"]),
                                                                                         (k, d["after"])])
    return [(where, t) for where, t in out if isinstance(t, str) and t]


def nothing_raw(page, when):
    bad = [(where, t) for where, t in person_texts(page) if LOOKS_RAW.search(t)]
    check(not bad, "%s, no word the page shows is a path, an id or a key (%r)" % (when, bad[:6]))


def guards_test():
    print("== the page: rows only for what was seen running, each fact once")
    d, status = task("guards")
    rec, page = build(d, status)
    time.sleep(1.1)
    check(build(d, status)[1] == page,
          "the same card builds the same page a second later: it says what it was built from, never when")
    obs = page["observations"]
    by_key = {r["key"]: r for r in rows(page)}
    # 1. Rows come from observations, never from the model or the walkthrough.
    check(len(page["working"]) + len(page["broken"]) <= len(obs)
          and all(r["obs"] and all(o in obs for o in r["obs"]) for r in rows(page)),
          "every row is made of observations, and there are no more rows than observations (%d rows, %d observations)"
          % (len(rows(page)), len(obs)))
    check(all(r["frames"] for r in rows(page)), "every row has a picture or an exchange to look at (%r)"
          % [r["key"] for r in rows(page) if not r["frames"]])
    # 2. Nothing broken, no finding and no fault on Seen working.
    faults = {b["id"] for b in rec["behaviours"] if b.get("fault")}
    check(all(obs[o]["result"] == "works" for r in page["working"] for o in r["obs"])
          and not any(r["findings"] for r in page["working"])
          and not any(set(r["items"]) & faults for r in page["working"]),
          "no working row holds a failure, a finding or a walkthrough item that states a fault")
    # 3. One problem, one row: two failing cases with one cause and the review finding at that place.
    problem = by_key.get("problem:BUG-1@a1b2c3")
    failing = [o for o in (problem or {}).get("obs", []) if obs[o]["result"] == "broken"]
    check(problem is not None and sorted(failing) == ["T4/c2", "T6/c2"]
          and "BUG-1@a1b2c3" in problem["findings"] and len(page["broken"]) == 1,
          "the two failures with one cause and the finding at that place are one row (%r)"
          % [(r["key"], r["obs"], r["findings"]) for r in page["broken"]])
    check(problem is not None and {f["obs"] for f in problem["frames"]} == set(problem["obs"])
          and problem["frames"][0]["obs"] == "T4/c2"
          and problem["title"] == "The last full page of results offers Older, which opens an empty page"
          and problem["seen"] and problem["expected"] == "Older is hidden on the last full page",
          "it keeps every member's picture, the failure's first, takes the finding's title, and says what was seen and "
          "expected")
    # One behaviour is one row: the checks the failing tests passed are in the failure's row, after the failures,
    # never a Seen working cell of their own that says the behaviour works.
    check(problem is not None and problem["obs"] == ["T4/c2", "T6/c2", "T4/c1", "T6/c1"]
          and not {"scenario:T4", "scenario:T6"} & set(by_key),
          "a test that failed one check has its passing checks in the failure's row, failures first, and no cell of "
          "its own on Seen working (%r)" % [(r["key"], r["obs"]) for r in rows(page)])
    broke = {obs[o]["scenario"] for r in page["broken"] for o in r["obs"]}
    check(not any({obs[o]["scenario"] for o in r["obs"]} & broke for r in page["working"] if r["key"].startswith(
        ("scenario:", "item:"))),
          "no Seen working cell holds a check of a test that failed (%r)"
          % [r["key"] for r in page["working"] if {obs[o]["scenario"] for o in r["obs"]} & broke])
    check(not ({i for r in page["working"] for i in r["items"]} & {i for r in page["broken"] for i in r["items"]}),
          "what a failure is about is in its broken row only, not also in a passing case's cell")
    check(page["headline"] == {"text": "Search your orders, ten at a time", "from": "pr"},
          "until the caption pass answers, the headline is the card's title (%r)" % page["headline"])
    check(problem is not None and "R1" in problem["items"],
          "the rule the walkthrough says is a fault, at the same place, is in that row (%r)"
          % (problem or {}).get("items"))
    # The amendment: a failure on code the change did not touch is not a row, and its finding stays where it is.
    check(obs["X1/c3"]["result"] == "broken" and not obs["X1/c3"]["related"]
          and not any("X1/c3" in r["obs"] for r in rows(page))
          and not any(k.startswith("TEST-3@") for k in page["claimed_findings"])
          and "X1/c3" not in page["unchanged"]["items"],
          "a failure on untouched existing behaviour is no row, and its finding is not claimed")
    # One place per finding: the claimed ones are exactly those in rows; the code-only one is nowhere on the page.
    in_rows = {k for r in rows(page) for k in r["findings"]}
    open_keys = {f["key"] for f in status["findings"]["open"]}
    tabs = open_keys - set(page["claimed_findings"])
    check(set(page["claimed_findings"]) == in_rows and not (in_rows & tabs)
          and set(page["claimed_findings"]) == {"BUG-1@a1b2c3", "TEST-1@0d1e2f", "TEST-2@3a4b5c"},
          "the findings folded into rows are claimed, and no key is both on the page and on Findings (%r)"
          % page["claimed_findings"])
    check("SEC-1@9f8e7d" in tabs
          and "SEC-1@9f8e7d" not in json.dumps(page),
          "a finding only read in the code stays on Findings and is nowhere on the page")
    # A fault only read in the code is a finding, never on this page: not never seen running, not anywhere.
    check(not any(u.get("fault") for u in page["unseen"]["items"])
          and not any(set(u["items"]) & faults for u in page["unseen"]["items"]),
          "no never-seen-running line is a fault")
    on_page = {i for r in rows(page) for i in r["items"]} | {i for o in obs.values() for i in o["items"]} | set(
        page["detail"]) | {i for u in page["unseen"]["items"] for i in u["items"]}
    check("R9" in faults and "R9" not in on_page and "item:R9" not in {u["key"] for u in page["unseen"]["items"]},
          "a fault no failure showed appears nowhere on the page")
    # 4. Waits under three seconds, wording and states make no row; the slow step and the changed words do.
    slow = [o for o in obs.values() if o.get("slow")]
    check(len(slow) == 1 and slow[0]["caption"] == "Run the search took 3.4 s"
          and any(slow[0]["id"] in r["obs"] for r in page["working"]),
          "a step of 3 s or more is seen working in its scenario's cell (%r)" % [o["caption"] for o in slow])
    words_row = by_key.get("copy:FC6")
    check(words_row is not None and words_row["title"] == 'Orders page title now reads "Your orders" (was '
                                                          '"Order history")' and words_row["frames"],
          "words people already knew, rewritten, are a cell with the screen they are on")
    feel = {b["id"] for b in rec["behaviours"] if b.get("section") == "feel"}
    check(not any(k.split(":", 1)[1] in feel for k in by_key if k.startswith("item:"))
          and not any(u["items"] and set(u["items"]) <= feel for u in page["unseen"]["items"])
          and not any(o["id"].startswith("copy:FC") and o["id"] != "copy:FC6" for o in obs.values()),
          "quick waits, new words and screen states are neither rows nor never-seen lines")
    # 5. The renumbered pass: no frame under an item linked to the scenario's earlier meaning, on the page or in the
    # record the old view reads (the walkthrough's links are checked as they are read).
    t3 = [o for o in obs.values() if o["scenario"] == "T3"]
    t4 = [o for o in obs.values() if o["scenario"] == "T4"]
    check(all("R1" not in o["items"] for o in t3) and all("R2" not in o["items"] for o in t4),
          "the paging rule never carries the markup test's picture, nor the markup rule the paging test's")
    ev_of = {x["id"]: x["evidence"] for x in rec["behaviours"]}
    proves = {e["id"]: e["proves"] for e in rec["evidence"]}
    check("test:T3" not in ev_of["R1"] and "test:T4" not in ev_of["R2"] and "R1" not in proves["test:T3"]
          and "R2" not in proves["test:T4"],
          "in the record too, the paging rule is not proved by the markup test, nor the markup rule by the paging test "
          "(%r, %r)" % (ev_of["R1"], ev_of["R2"]))
    unseen = {u["key"]: u for u in page["unseen"]["items"]}
    check("item:R2" in unseen and unseen["item:R2"]["why"] == "read_in_code",
          "a rule whose only link was to the earlier test is never seen running, read in the code, until relinked")
    # 6. Code-only evidence never makes working, nor proven in the record.
    b = {x["id"]: x for x in rec["behaviours"]}
    ev = {e["id"]: e for e in rec["evidence"]}
    code_only = [x for x in rec["behaviours"] if x["evidence"] and all(
        ev[e]["kind"] in ("codex", "contract", "read") for e in x["evidence"])]
    check(code_only and all(x["status"] != "proven" for x in code_only)
          and not any(set(r["items"]) & {x["id"] for x in code_only} and all(
              set(obs[o]["items"]) & {x["id"] for x in code_only} == set() for o in r["obs"]) for r in page["working"]),
          "a row only read in the code is never proven in the record and never seen working on the page (%r)"
          % [x["id"] for x in code_only])
    check(b["R1"]["status"] != "proven" and "fault" in (b["R1"]["why_not"] or ""),
          "the fault rule is never proven in the record either (%r)" % b["R1"]["why_not"])
    # 8. Counts are the groups' lengths; what is never seen running.
    c = page["counts"]
    check(c == {"working": len(page["working"]), "broken": len(page["broken"]), "unseen": page["unseen"]["count"],
                "unchanged": page["unchanged"]["count"]} and page["unseen"]["count"] == len(page["unseen"]["items"]),
          "the strip's counts are the groups' lengths (%r)" % c)
    check(all("fault" not in u and "finding" not in u for u in page["unseen"]["items"])
          and unseen.get("scenario:H1", {}).get("scenario") == "H1"
          and all(u["scenario"] is None for k, u in unseen.items() if not k.startswith("scenario:")),
          "a never-seen line never carries a fault or a finding; a test's line names its scenario, for its pane's step")
    check(unseen.get("scenario:H1", {}).get("why") == "waits_on_you" and unseen["scenario:H1"]["action"] == "step"
          and "item:R7" in unseen and "item:R8" in unseen
          and {k for k in unseen if k.startswith("part")} == {"parts:unnamed"}
          and unseen["parts:unnamed"]["title"] == "A changed part"
          and unseen["parts:unnamed"]["parts"] == ["src/orders/OrdersPage.jsx::EmptyResults"]
          and unseen["parts:unnamed"]["refs"] == ["src/orders/OrdersPage.jsx:91"],
          "never seen running: the person's step, the untested rules, and the changed part no test aimed at, said "
          "without a name until the caption pass names it, its place in the code for the pane (%r)" % sorted(unseen))
    check(page["parts"]["total"] == 7 and page["parts"]["seen"] == 6 and page["parts"]["how"] == "aimed",
          "the tests went through 6 of 7 changed parts, as they aimed them (%r)" % {
              k: page["parts"][k] for k in ("total", "seen", "how")})
    check(page["unchanged"] == {"count": 5, "works": 5, "broken": 0,
                                "items": ["X1/c1", "X1/c2", "X2/c1", "X2/c2", "X2/c3"]},
          "nothing else changed: five checks on existing behaviour, all working (%r)" % page["unchanged"])
    # The change in action, the person's own observation, the headline.
    check(page["action"] and page["action"]["from"] == "main" and page["action"]["row"] == "scenario:T1"
          and [f["obs"] for f in page["action"]["frames"]] == ["T1/c1", "T1/c2"]
          and page["action"]["video"] == "test-videos/T1.webm",
          "the change in action is the main scenario's key frames in step order, with its recording (%r)"
          % page["action"])
    check(by_key.get("you:obs:1") and by_key["you:obs:1"]["frames"][0]["src"] == "attachments/phone-search.png",
          "what the person saw is a cell with their screenshot")
    check(all(i in page["detail"] for r in rows(page) for i in r["items"]),
          "every item a row names has its detail for the pane, so a click needs no fetch")
    c2 = page["detail"].get("C2") or {}
    check("C2" in by_key["scenario:T2"]["items"] and c2.get("kind") == "contracts"
          and c2["before"].startswith("usage: shop orders search <words>") and "--page" not in c2["before"]
          and c2["after"].startswith("usage: shop orders search <words>")
          and "--page <n>  # only when there are more than ten results" in c2["after"],
          "a changed contract's detail is how it was called and answered, then and now (%r)" % c2)
    # 9. Reading cost (D12 proxy): the opened page costs at most half of reading the diff.
    diff_s = DIFF_LINES * 1.5
    page_s = words(page) / 200.0 * 60 + 3 * frames_shown(page)
    check(page_s <= diff_s / 2, "the page reads in %.0f s, at most half the diff's %.0f s (%d words, %d pictures)"
          % (page_s, diff_s, words(page), frames_shown(page)))
    nothing_raw(page, "before the caption pass")
    return page


def shifts(page):
    return (page.get("change") or {}).get("shifts") or []


def action_one_test():
    print("== the change in action is one test's: its own frames with its own recording, never another test's video")
    d, status = task("action-one")
    # No main scenario, and the only recording is T6's, which shares the failing row with T4 (listed first there).
    (d / "test-videos" / "T1.webm").unlink()
    (d / "test-videos" / "T6.webm").write_bytes(b"mp4")
    (d / "test-report.md").write_text((d / "test-report.md").read_text().replace('"main": true,', ""))
    for sc in status["test"]["scenarios"]:
        sc["video"] = "test-videos/T6.webm" if sc["id"] == "T6" else None
    page = build(d, status)[1]
    a = page["action"] or {}
    check(a.get("from") == "first" and a.get("video") == "test-videos/T6.webm" and a.get("frames")
          and {f["obs"].split("/")[0] for f in a["frames"]} == {"T6"}
          and a.get("row") == "problem:BUG-1@a1b2c3" and page["observations"]["T4/c2"]["frames"],
          "the first test with a recording is the strip's: its frames and its video, though T4 leads its row with "
          "frames of its own (%r)" % {k: (v if k != "frames" else [f["obs"] for f in v]) for k, v in a.items()})


def stamp_test():
    print("== each check carries when its own result was seen, which finish's verify pass moves too")
    d, status = task("stamp")

    def ats(page, sid):
        return {o["id"]: o["at"] for o in page["observations"].values() if o.get("scenario") == sid}
    was = build(d, status)[1]
    # Finish's verify pass reran T1 and wrote its screenshots again (bin/flow results_landed): its result's own time
    # moves; the test step's end does not.
    for sc in status["test"]["scenarios"]:
        if sc["id"] == "T1":
            sc["ran_at"] = "2026-12-10T12:30:00"
    now = build(d, status)[1]
    check(ats(now, "T1") and set(ats(now, "T1").values()) == {"2026-12-10T12:30:00"}
          and ats(now, "T2") == ats(was, "T2") and set(ats(was, "T1").values()) == {"2026-12-10T11:00:00"},
          "a rerun outside the test step gives its checks a new time, which the app puts in their media's addresses; "
          "the others keep theirs (%r)" % ats(now, "T1"))


def change_test():
    print("== the change: the core shifts once, at the top; the rows stay evidence, each marked with what it shows")
    d, status = task("change")
    rec, page = build(d, status)
    sh = shifts(page)
    check(sh and all(s["now"] for s in sh), "the walkthrough's shifts lead the page (%r)" % [s["id"] for s in sh])
    keys = {r["key"] for r in rows(page)}
    # The links are code, the walkthrough's own: a shift shows on a row exactly when the row's items hold an item it
    # proves, or a facet of one (as every row links to what it shows).
    facets = {b["id"]: set(b.get("facets") or []) for b in rec["behaviours"]}
    given = {s["id"]: s for s in fr.section_block(next(x for x in json.loads((d / "walkthrough.json").read_text())
                                                        ["sections"] if x["id"] == "surface"))["change"]}
    want = {s["id"]: {i for p in given[s["id"]]["proves"] if p in facets for i in {p} | facets[p]} for s in sh}
    check(all(s["rows"] == [r["key"] for r in rows(page) if set(r["items"]) & want[s["id"]]] for s in sh),
          "a shift's rows are the rows whose items hold what it proves, in the page's order (%r)"
          % {s["id"]: s["rows"] for s in sh})
    check(all(set(s["rows"]) <= keys for s in sh)
          and all(r["shifts"] == [s["id"] for s in sh if r["key"] in s["rows"]] for r in rows(page)),
          "each row is marked with exactly the shifts that list it, and a shift names only rows on the page")
    check(any(r["shifts"] for r in page["broken"]),
          "a shift a failure shows is marked on its Doesn't work row too: the evidence says what it says")
    # The rows stay evidence: no per-row before and after, and no group for what changed.
    check(not any(k in r for r in rows(page) for k in ("before", "after", "was", "now"))
          and set(page) & {"changed", "shifted"} == set(),
          "no row carries a before or an after of its own, and there is no 'changed' group")
    # "Was" says where it comes from: read in the code, unless a recording on the base branch showed it.
    check(all(s["was_from"] == "code" for s in sh) and flowpage.text(page).count("(from the code)") == sum(
        1 for s in sh if s["was"]), "every Was read in the code says so (%r)" % [s["was_from"] for s in sh])
    check(page["headline"], "the headline is still built, for a page with no shifts")
    time.sleep(1.1)
    check(build(d, status)[1] == page, "the same card builds the same change a second later")
    # A walkthrough with no shifts (written before them, or its Client surface part failed): the headline leads.
    walk = json.loads((d / "walkthrough.json").read_text())
    surface = next(x for x in walk["sections"] if x["id"] == "surface")
    kept = surface["data"].pop("change")
    (d / "walkthrough.json").write_text(json.dumps(walk))
    _, page = build(d, status)
    check(page["change"] is None and page["headline"] and not any(r["shifts"] for r in rows(page))
          and flowpage.text(page).splitlines()[0] == page["headline"]["text"],
          "with no shifts the page has no change and leads with its headline, and no row is marked")
    # A shift no test showed says so; words no person can read, and ids the walkthrough does not have, are left out.
    surface["data"]["change"] = kept + [
        {"id": "SH9", "was": "Nobody could print an order.", "now": "A shopper prints an order from its page.",
         "proves": ["R7", "NOPE1"]},
        {"id": "SH8", "was": "src/orders/print.js:12 threw", "now": "T7 passes", "proves": ["S1"]}]
    (d / "walkthrough.json").write_text(json.dumps(walk))
    _, page = build(d, status)
    by = {s["id"]: s for s in shifts(page)}
    check(by.get("SH9", {}).get("rows") == [] and "A shopper prints an order from its page. (not seen running yet)"
          in flowpage.text(page),
          "a shift whose items no test went through has no rows, and says it was not seen running yet")
    check("SH8" not in by, "a shift whose Now is no person's words is left out, never shown raw")
    nothing_raw(page, "with shifts in raw words")


def before_pair_test():
    print("== a Before pass's pair: only with the run of the pass it was paired with, and the Was only of what it is about")
    import flowbefore  # noqa: E402
    d, status = task("before-pair")
    _, page = build(d, status)
    walk = json.loads((d / "walkthrough.json").read_text())
    given = fr.section_block(next(x for x in walk["sections"] if x["id"] == "surface"))["change"]
    # A shift with a row whose scenario shows more than one behaviour, and the scenario's first case.
    pick = None
    for sh in shifts(page):
        for key in sh["rows"]:
            row = next(r for r in rows(page) if r["key"] == key)
            o = page["observations"][row["obs"][0]]
            if o["source"] == "test" and len(o["items"]) > 1:
                pick = (sh, o)
                break
        if pick:
            break
    check(pick is not None, "the fixture has a shift shown by a scenario that shows several behaviours")
    if not pick:
        return
    sh, o = pick
    mine = [p for p in next(g for g in given if g.get("id") == sh["id"])["proves"]]
    other = [i for i in o["items"] if i not in mine]
    (d / "before-shots").mkdir(exist_ok=True)
    (d / "before-shots" / "B1-1-total.png").write_bytes(PNG)
    text = (d / "test-report.md").read_text()
    head, body = text.split("```json\n", 1)
    block, tail = body.split("\n```", 1)
    data = json.loads(block)

    def link(run):
        for sc in data["scenarios"]:
            if sc["id"] == o["scenario"]:
                target = next((c for c in sc.get("checks") or [] if c.get("id") == o["case"]), sc)
                target["before"] = "B1"
                target.pop("before_pass", None)
                if run:
                    target["before_pass"] = run
        (d / "test-report.md").write_text(head + "```json\n" + json.dumps(data, indent=1) + "\n```" + tail)

    def before(run, about):
        (d / flowbefore.REPORT).write_text("# Before\n\n```json\n%s\n```\n" % json.dumps(
            {"report": "before", "base": "b" * 40, "pass": run, "befores": [
                {"id": "B1", "name": "the total", "what": "the total", "seen": "The total showed no tax", "via": "ui",
                 "shot": "before-shots/B1-1-total.png", "about": about}]}))

    def was_from():
        _, page = build(d, status)
        got = next(s for s in shifts(page) if s["id"] == sh["id"])
        frame = (page["observations"][o["id"]]["frames"] or [{}])[0]
        return got["was_from"], (frame.get("base") or {}).get("before")

    link("run-1")
    before("run-1", mine[:1])
    check(was_from() == ("seen", "B1"), "a Before about one of the shift's behaviours makes its Was seen (%r)"
          % (was_from(),))
    if other:
        before("run-1", other[:1])
        check(was_from() == ("code", "B1"), "a Before about another behaviour the scenario shows pairs with the check, "
                                            "but is not this shift's Was (%r)" % (was_from(),))
    before("run-1", [])
    check(was_from()[0] == "code", "nor is one that names nothing, from a scenario that shows several behaviours")
    before("run-2", mine[:1])
    check(was_from() == ("code", None), "a later run of the pass, whose B1 is another check, is no pair (%r)"
          % (was_from(),))
    link("run-2")
    check(was_from() == ("seen", "B1"), "once the test pass is paired with that run, it pairs again")
    link(None)
    check(was_from() == ("code", None), "a link never stamped with a run is no pair with a run's report")


def change_seen_test():
    print("== a Was is seen when a row that shows its shift ran a command also recorded on the base branch")
    import flowcast  # noqa: E402
    d, status = task("seen")
    _, page = build(d, status)
    sh = next(s for s in shifts(page) if s["rows"])
    row = next(r for r in rows(page) if r["key"] == sh["rows"][0])
    sid = page["observations"][row["obs"][0]]["scenario"]
    # The row's test ran a command through `flow rec`, on the change and on the base branch (lib/flowcast.py).
    (d / "test-casts").mkdir(exist_ok=True)
    for name, said in (("%s-run.cast" % sid, "Exported 3 orders"), ("%s-run.base.cast" % sid, "unknown format")):
        flowcast.record(["echo", said], str(d), d / "test-casts" / name, live=None, stdin=None)
    text = (d / "test-report.md").read_text()
    head, body = text.split("```json\n", 1)
    block, tail = body.split("\n```", 1)
    report = json.loads(block)
    for sc in report["scenarios"]:
        if sc["id"] == sid:
            sc["exchanges"] = [{"kind": "cli", "request": "shop orders export", "cast": "test-casts/%s-run.cast" % sid}]
            for c in sc.get("checks") or []:
                c.pop("shot", None)
                c["exchange"] = 0
    (d / "test-report.md").write_text(head + "```json\n" + json.dumps(report, indent=1) + "\n```" + tail)
    _, page = build(d, status)
    by = {s["id"]: s for s in shifts(page)}
    seen = by[sh["id"]]
    check(seen["was_from"] == "seen" and (seen.get("seen") or {}).get("kind") == "cast"
          and (seen["seen"].get("base") or {}).get("src") == "test-casts/%s-run.base.cast" % sid,
          "the shift's Was is seen, and its evidence is the recording with its base branch's beside it (%r)"
          % {k: seen.get(k) for k in ("was_from", "seen")})
    check(all(s["was_from"] == "code" and s.get("seen") is None for s in by.values()
              if not ({sid} & {page["observations"][o]["scenario"] for r in rows(page) if r["key"] in s["rows"]
                               for o in r["obs"]})),
          "a shift none of whose rows recorded its command on the base branch is still read in the code")
    check("(from the code)" not in [ln for ln in flowpage.text(page).splitlines() if seen["was"] and seen["was"] in ln][0]
          if seen["was"] else True, "the text form no longer says a seen Was came from the code")


def change_links_test():
    print("== a shift that proves a criterion shows on the rows of its facets")
    d = Path(TMP) / "links"
    d.mkdir()
    behaviours = [{"id": "A1", "facets": ["S1"], "statement": "Admins export members"},
                  {"id": "S1", "facets": [], "statement": "An Export button"},
                  {"id": "U1", "facets": [], "statement": "Members see it disabled"}]
    walk = {"sections": [{"id": "surface", "data": {"part": "surface", "change": [
        {"id": "SH1", "was": "Admins copied members out by hand.", "now": "They download a CSV.", "proves": ["A1"]},
        {"id": "SH2", "was": "Members saw no button.", "now": "Members see it disabled, with why.",
         "proves": ["U1", "GONE"]}]}}]}
    b = flowpage.Builder(d, {}, walk, behaviours, [], [], None)
    rs = [{"key": "r1", "items": ["S1"]}, {"key": "r2", "items": ["U1", "A1"]}, {"key": "r3", "items": ["X"]}]
    out = b.change(rs)
    check([s["rows"] for s in out["shifts"]] == [["r1", "r2"], ["r2"]]
          and [r["shifts"] for r in rs] == [["SH1"], ["SH1", "SH2"], []],
          "through the criterion's facets, never by words: %r" % [(s["id"], s["rows"]) for s in out["shifts"]])


def captions_test():
    print("== captions: only the slots asked, by id; the rest of an answer changes nothing")
    d, status = task("captions")
    report = fr.last_block(d / "test-report.md")
    t4 = next(s for s in report["scenarios"] if s["id"] == "T4")
    del t4["checks"][1]["seen"]
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    asks = {}
    _, page = build(d, status, asks)
    asked = {a["given"]["id"] for a in asks.get("captions") or []}
    check(asked == {"T4/c2"} and page["observations"]["T4/c2"]["caption"] == "Older visible; page 3 empty",
          "a failing case with no words of its own is asked about, and meanwhile reads as the test noted it (%r)"
          % sorted(asked))
    check({a["given"]["key"] for a in asks.get("parts") or []} == {p["key"] for p in page["parts"]["items"]}
          and asks.get("headline"), "the parts' names and the headline are asked too")
    answer = {"captions": [{"id": "T4/c2", "caption": "Older stayed on page 2 and opened an empty page 3",
                            "before": "x", "row": "a new row"},
                           {"id": "T9/c1", "caption": "A case nobody asked about"}],
              "rows": [{"title": "A row the model made up"}], "headline": "Shoppers can search their orders",
              "parts": [{"key": "src/orders/Heading.jsx::ResultsHeading", "name": "The results heading"},
                        {"key": "src/nowhere.js::x", "name": "Not asked"}]}
    found = flowplain.parse_captions(answer, asks)
    flowplain.keep_captions(d, found, {s: [flowplain.slot_key(s, a["given"]) for a in v] for s, v in asks.items()})
    for slot, name in (("second_look", fa.LOOK_FILE), ("same_decisions", fa.SAME_FILE)):
        fa.keep(d, name, {}, [fa.input_key(a["given"]) for a in asks.get(slot) or []])
    asks2 = {}
    rec, page2 = build(d, status, asks2)
    check(page2["observations"]["T4/c2"]["caption"] == "Older stayed on page 2 and opened an empty page 3"
          and page2["headline"] == {"text": "Shoppers can search their orders", "from": "caption"},
          "the answers asked for fill their slots")
    check(len(rows(page2)) == len(rows(page)) and "A row the model made up" not in json.dumps(page2)
          and "A case nobody asked about" not in json.dumps(page2) and "Not asked" not in json.dumps(page2)
          and page2["observations"]["T4/c2"].get("before") is None,
          "an unknown id, an extra field or a row in the answer changes nothing")
    named = {p["key"]: p["name"] for p in page2["parts"]["items"]}
    check(named["src/orders/Heading.jsx::ResultsHeading"] == "The results heading"
          and named["src/orders/search.js::escapeLike"] is None,
          "a part is named by the pass when it answered, else it has no name: never its file or function")
    check(not asks2, "nothing is asked twice for the same input, answered or not (%r)" % sorted(asks2))


def fold_pass_test():
    print("== the fold pass: only failures the links leave apart, and only groups of keys it was given")
    d, status = task("fold")
    status["findings"]["open"] = [f for f in status["findings"]["open"] if not f["id"].startswith("BUG")]
    report = fr.last_block(d / "test-report.md")
    for sc in report["scenarios"]:
        if sc.get("file") == "src/orders/search.js":
            sc["line"] = 30 if sc["id"] == "T4" else 140
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    for f in status["findings"]["open"]:
        if f["id"] in ("TEST-1", "TEST-2"):
            f["line"] = 30 if f["id"] == "TEST-1" else 140
    asks = {}
    _, page = build(d, status, asks)
    check(len(page["broken"]) == 2 and len(asks.get("groups") or []) == 1
          and {m["key"] for m in asks["groups"][0]["given"]["members"]} == {"o:T4/c2", "o:T6/c2"},
          "two failures in one file, far apart, are two rows until the fold pass says (%r)"
          % [r["key"] for r in page["broken"]])
    ask = asks["groups"][0]
    groups = flowplain.parse_groups({"groups": [["o:T4/c2", "o:T6/c2", "o:T9/c9"], ["o:T4/c2", "o:T6/c2"]]}, ask)
    check(groups == [["o:T4/c2", "o:T6/c2"]], "a group with a key it was not given is dropped (%r)" % groups)
    flowplain.keep_captions(d, {"groups": {flowplain.slot_key("groups", ask["given"]): groups}})
    _, page = build(d, status)
    check(len(page["broken"]) == 1 and page["broken"][0]["obs"][:2] == ["T4/c2", "T6/c2"]
          and [f["obs"] for f in page["broken"][0]["frames"]][:2] == ["T4/c2", "T6/c2"],
          "one fix makes both go away: one row, with both pictures (%r)" % [r["key"] for r in page["broken"]])


def one_row_test():
    print("== one behaviour, one row: a passing test of what a failure is about is in the failure's row")
    d, status = task("one-row")
    # The sign search's test now shows only the search route, which the paging failure is about too.
    walk = json.loads((d / "walkthrough.json").read_text())
    for sec in walk["sections"]:
        block = fr.section_block(sec) or {}
        for it in (block.get("journeys") or []) + (block.get("contracts") or []):
            if it.get("id") == "J2":
                it["scenarios"] = []
            if it.get("id") == "C1":
                it["scenarios"] = ["T6", "T5"]
        for r in block.get("rules") or []:
            if r.get("id") in ("R3", "R4"):
                r["evidence"]["scenarios"] = []
    (d / "walkthrough.json").write_text(json.dumps(walk))
    _, page = build(d, status)
    obs = page["observations"]
    problem = next((r for r in page["broken"] if "T6/c2" in r["obs"]), None)
    check(obs["T5/c1"]["items"] == ["C1"] and problem is not None
          and problem["obs"] == ["T4/c2", "T6/c2", "T4/c1", "T5/c1", "T5/c2", "T6/c1"]
          and not any(o.startswith("T5/") for r in page["working"] for o in r["obs"]),
          "a test that passed, showing only what a failure is about, is in the failure's row after the failures, not "
          "Seen working (%r)" % [(r["key"], r["obs"]) for r in rows(page)])
    check(problem is not None and problem["group"] == "broken" and "BUG-1@a1b2c3" in problem["findings"]
          and problem["title"] == "The last full page of results offers Older, which opens an empty page"
          and page["counts"]["working"] == len(page["working"]),
          "the row stays the one its finding is decided on, with the finding's title, and the counts follow (%r)"
          % page["counts"])


def on_base_test():
    print("== how a failing existing test went on the base branch decides whether it is the change's")
    d, status = task("on-base")
    report = fr.last_block(d / "test-report.md")
    x1 = next(s for s in report["scenarios"] if s["id"] == "X1")
    x1["on_base"] = "pass"
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    _, page = build(d, status)
    check(page["observations"]["X1/c3"]["related"] and any("X1/c3" in r["obs"] for r in page["broken"])
          and "TEST-3@6d7e8f" in page["claimed_findings"],
          "it passed on the base branch: a regression, so a Doesn't work row that decides its finding, though it went "
          "through no changed part")
    x1["on_base"] = "fail"
    x1["parts"] = ["src/orders/OrdersPage.jsx::OrdersPage"]
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    _, page = build(d, status)
    check(not page["observations"]["X1/c3"]["related"] and not any("X1/c3" in r["obs"] for r in page["broken"]),
          "it fails on the base branch too: not the change's, though its path went through a changed part")


def new_file_test():
    print("== a new file is one changed hunk: a failure in it claims only what is linked to it or close to its cause")
    d, status = task("new-file")
    new = "src/orders/export.js"
    # The change adds the whole file: git gives it one hunk, its first line to its last.
    parts = json.loads((d / "changed-parts.json").read_text())
    parts["parts"].append({"key": new, "file": new, "function": None, "lines": [[1, 300]]})
    (d / "changed-parts.json").write_text(json.dumps(parts))
    # One failing test in it (T4, cause at line 40, its own finding there too) ...
    report = fr.last_block(d / "test-report.md")
    t4 = next(s for s in report["scenarios"] if s["id"] == "T4")
    t4.update(file=new, line=40, parts=[new])
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    by_id = {f["id"]: f for f in status["findings"]["open"]}
    by_id["TEST-1"].update(file=new, line=40)

    # ... and findings the reviews confirmed across the same file: one a few lines from the cause, three far from it.
    def found(fid, line, title):
        return {"id": fid, "key": "%s@e1f2a3" % fid, "review": "bugs", "title": title, "file": new, "line": line,
                "severity": "medium", "verified": "confirmed", "confirmation_verdict": "valid", "kind": "defect"}
    status["findings"]["open"] += [found("NEAR-1", 48, "The export skips the order the failing test stopped on"),
                                   found("FAR-1", 120, "Exported dates leave out the time zone"),
                                   found("FAR-2", 210, "A cancelled order is exported twice"),
                                   found("FAR-3", 290, "The export file name has no shop in it")]
    # A fault the walkthrough states, far down the same file, in words nothing else on the page uses: no failure showed
    # it.
    walk = json.loads((d / "walkthrough.json").read_text())
    rule = next(r for s in walk["sections"] for r in (s.get("data") or {}).get("rules") or [] if r["id"] == "R9")
    rule["evidence"]["refs"] = ["%s:250" % new]
    rule["statement"] = "An export opened twice at once writes its rows into one file"
    (d / "walkthrough.json").write_text(json.dumps(walk))
    rec, page = build(d, status)
    row = next((r for r in page["broken"] if "T4/c2" in r["obs"]), None)
    check(row is not None and sorted(row["findings"]) == ["NEAR-1@e1f2a3", "TEST-1@0d1e2f"],
          "the failure claims its own test's finding and the one a few lines from its cause, nothing else in the file "
          "(%r)" % (row or {}).get("findings"))
    check(not {"FAR-1@e1f2a3", "FAR-2@e1f2a3", "FAR-3@e1f2a3"} & set(page["claimed_findings"]),
          "the findings far from it stay on Findings to decide (%r)" % page["claimed_findings"])
    check(not any("R9" in r["items"] for r in page["broken"]),
          "a fault the walkthrough states far from the failure does not join its row")
    off = {o["item"]: o for o in rec["attention"]["off_page"]}
    check("R9" in off and off["R9"]["fault_of"] is None,
          "nor is it taken for a finding a long way off in the same file: it is its own item to answer (%r)"
          % off.get("R9"))


def older_report_test():
    print("== an older report: one case a scenario, every scenario about the change")
    d, status = task("older")
    report = fr.last_block(d / "test-report.md")
    for sc in report["scenarios"]:
        for k in ("checks", "kind", "main", "parts"):
            sc.pop(k, None)
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    (d / "changed-parts.json").unlink()
    _, page = build(d, status)
    obs = page["observations"]
    check(all(o["case"] in ("c0", None) for o in obs.values()) and page["parts"] is None
          and obs["X1/c0"]["result"] == "broken" and obs["X1/c0"]["related"],
          "each scenario is one case, there are no parts, and with no parts named every failure counts")
    check(obs["T1/c0"]["frames"] and obs["T1/c0"]["frames"][0]["src"] == "test-shots/T1-1-orders.png"
          and obs["T5/c0"]["frames"][0]["kind"] == "exchange",
          "a case with no picture of its own takes its scenario's first screenshot, else its first exchange")
    # A scenario with no checks is one case, and it saw everything it captured: every call, each its own frame, in the
    # order made, and every screenshot.
    calls = [(f["kind"], f["exchange"]["request"].split("\n")[0]) for f in obs["T6/c0"]["frames"]]
    check(calls == [("exchange", "GET /orders/search?q=lamp"), ("exchange", "GET /orders/search?q=lamp&cursor=c2")]
          and [f["src"] for f in obs["T1/c0"]["frames"]] == ["test-shots/T1-1-orders.png", "test-shots/T1-2-results.png"]
          and all(f["obs"] == "T6/c0" for f in obs["T6/c0"]["frames"]),
          "a scenario with no checks shows every call it made, in order, and every screenshot (%r, %r)"
          % (calls, [f.get("src") for f in obs["T1/c0"]["frames"]]))
    check(page["counts"]["broken"] >= 2 and page["counts"]["working"] >= 4, "and the page still stands (%r)"
          % page["counts"])


def frames_kept_test():
    print("== nothing a test captured is left out: a frame a check, in order, only where that holds")
    d, status = task("frames")
    report = fr.last_block(d / "test-report.md")
    by = {s["id"]: s for s in report["scenarios"]}
    call = lambda q: {"kind": "http", "request": "GET /orders/search?q=%s" % q,  # noqa: E731
                      "response": "HTTP/1.1 200 OK\n\n{\"orders\": []}", "status": 200}
    # The sign search: its two checks name their calls, and it made a third that no check names.
    by["T5"]["exchanges"].append(call("%25%25"))
    # The paging API test: its checks name no call, and it made as many calls as it has checks.
    for c in by["T6"]["checks"]:
        c.pop("exchange", None)
    # The list without a search: one check names its screenshot, two name none, and it took no other.
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    _, page = build(d, status)
    obs = page["observations"]
    req = lambda o: [f["exchange"]["request"].split("\n")[0] for f in obs[o]["frames"]]  # noqa: E731
    check(req("T5/c1") == ["GET /orders/search?q=%25"] and req("T5/c2") == ["GET /orders/search?q=_",
                                                                             "GET /orders/search?q=%25%25"]
          and obs["T5/c2"]["frames"][1]["caption"] != obs["T5/c2"]["caption"],
          "a call no check names is the test's own, on its line after the checks', said in the test's words (%r)"
          % req("T5/c2"))
    check(req("T6/c1") == ["GET /orders/search?q=lamp"] and req("T6/c2") == ["GET /orders/search?q=lamp&cursor=c2"],
          "checks that name no call take one each, in order, when there are as many calls as checks (%r, %r)"
          % (req("T6/c1"), req("T6/c2")))
    check([f["src"] for f in obs["X2/c1"]["frames"]] == ["test-shots/X2-1-list.png"]
          and obs["X2/c2"]["frames"] == [] and obs["X2/c3"]["frames"] == [],
          "a screenshot one check names is never given to the others as well (%r)"
          % [(o, [f.get("src") for f in obs[o]["frames"]]) for o in ("X2/c1", "X2/c2", "X2/c3")])
    every = {f["exchange"]["request"].split("\n")[0] for r in rows(page) for f in r["frames"] if f.get("exchange")}
    check({"GET /orders/search?q=%25", "GET /orders/search?q=_", "GET /orders/search?q=%25%25"} <= every,
          "and every call the test made is on the page (%r)" % sorted(every))
    # More calls than checks that name none: no position is guessed; every call is the test's own.
    for c in by["T6"]["checks"]:
        c.pop("exchange", None)
    by["T6"]["exchanges"].append(call("lamp&cursor=c3"))
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    _, page = build(d, status)
    obs = page["observations"]
    check(req("T6/c1") == [] and req("T6/c2") == ["GET /orders/search?q=lamp", "GET /orders/search?q=lamp&cursor=c2",
                                                  "GET /orders/search?q=lamp&cursor=c3"],
          "with more calls than such checks, none is matched by position, and none is left out (%r, %r)"
          % (req("T6/c1"), req("T6/c2")))


def no_report_test():
    print("== before any test: nothing seen, everything never seen running")
    d, status = task("none")
    (d / "test-report.md").unlink()
    (d / "record.json").unlink()
    status["test"] = {"status": "pending", "scenarios": []}
    _, page = build(d, status)
    check(page["counts"]["working"] == 0 and page["counts"]["broken"] == 0 and page["action"] is None
          and page["counts"]["unseen"] >= 8 and page["claimed_findings"] == [],
          "no rows, no change in action, and the items and parts are never seen running (%r)" % page["counts"])


def raw_words_test():
    print("== nothing raw: a slot whose words are a path, an id or a key falls back to words a person can read")
    d, status = task("raw")
    report = fr.last_block(d / "test-report.md")
    by = {s["id"]: s for s in report["scenarios"]}
    # A failing case with no caption of its own whose test noted only where it broke, a passing one whose words name
    # a file, a test named by its ids, and a step named by a file.
    t4 = by["T4"]
    t4["checks"][1].pop("seen", None)
    t4["checks"][1]["actual"] = "src/orders/search.js:88 returned page 3"
    t4["note"] = "see T4/c2 and BUG-1@a1b2c3"
    by["T2"]["checks"][0]["seen"] = "src/orders/search.js answered page 2"
    by["H1"]["name"] = "H1: scenario:H1"
    by["T1"]["steps"][0]["name"] = "open src/orders/OrdersPage.jsx"
    (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps(report))
    # A rule whose words are a file and a line, and a card whose title is its ticket's key.
    walk = json.loads((d / "walkthrough.json").read_text())
    raw_rule = None
    for sec in walk["sections"]:
        block = fr.section_block(sec) or {}
        for r in block.get("rules") or []:
            if r.get("id") == "R7":
                r["rule"] = r["statement"] = "src/orders/search.js:120 keeps T7"
                raw_rule = r
    (d / "walkthrough.json").write_text(json.dumps(walk))
    status["task"] = dict(status.get("task") or {}, title="SHOP-42@ab12cd")
    _, page = build(d, status)
    nothing_raw(page, "with raw words in every slot")
    obs = page["observations"]
    unseen = {u["key"]: u for u in page["unseen"]["items"]}
    check(obs["T4/c2"]["caption"] and "search.js" not in obs["T4/c2"]["caption"]
          and obs["T2/c1"]["caption"] != "src/orders/search.js answered page 2",
          "a case's words that name a file give way to the next words written for a person (%r, %r)"
          % (obs["T4/c2"]["caption"], obs["T2/c1"]["caption"]))
    check(unseen["scenario:H1"]["title"] and "H1" not in unseen["scenario:H1"]["title"],
          "a test named by its ids is said by what it checks (%r)" % unseen["scenario:H1"]["title"])
    check(raw_rule is None or unseen.get("item:R7", {}).get("title") == "A rule the change keeps",
          "a rule whose words are a file is said by what it is (%r)" % unseen.get("item:R7"))
    check(page["headline"] is None or "SHOP-42" not in page["headline"]["text"],
          "a card titled by a key has no headline until the caption pass writes one (%r)" % page["headline"])


def demo_pages_test():
    print("== nothing raw on any page the app's demo and tests show")
    pages = sorted((ROOT / "app" / "fixtures" / "record" / "pages").glob("*.json")) + [APP_FIXTURE]
    for p in pages:
        nothing_raw(json.loads(p.read_text()), p.name)


def app_page_test():
    """The page the app's tests and its demo card read: the fixture once its caption pass ran (captions-answer.json, the
    plain names the pass gave the headline and the changed parts), as a card shows it."""
    print("== after the caption pass: the page the app reads")
    d, status = task("app")
    asks = {}
    build(d, status, asks)
    answer = json.loads((FIXTURE / "captions-answer.json").read_text())
    found = flowplain.parse_captions(answer, asks)
    flowplain.keep_captions(d, found, {s: [flowplain.slot_key(s, a["given"]) for a in v] for s, v in asks.items()})
    _, page = build(d, status)
    check(page["headline"]["from"] == "caption" and all(p["name"] for p in page["parts"]["items"])
          and "part:src/orders/OrdersPage.jsx::EmptyResults" in {u["key"] for u in page["unseen"]["items"]}
          and "parts:unnamed" not in {u["key"] for u in page["unseen"]["items"]},
          "once its caption pass ran, the page names the change and every part, each part no test went through on a "
          "line of its own")
    nothing_raw(page, "after the caption pass")
    return page


def main():
    try:
        guards_test()
        action_one_test()
        stamp_test()
        change_test()
        change_seen_test()
        before_pair_test()
        change_links_test()
        captions_test()
        fold_pass_test()
        one_row_test()
        on_base_test()
        new_file_test()
        older_report_test()
        frames_kept_test()
        no_report_test()
        raw_words_test()
        page = app_page_test()
        demo_pages_test()
        if "--write-app-fixture" in sys.argv[1:]:
            APP_FIXTURE.write_text(json.dumps(page, indent=1, ensure_ascii=False) + "\n")
            print("wrote %s" % APP_FIXTURE.relative_to(ROOT))
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
