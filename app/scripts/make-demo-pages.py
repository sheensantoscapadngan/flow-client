#!/usr/bin/env python3
"""Each demo card's evidence page (`record.page`, app/docs/shapes-page.md), built by the real engine (lib/flowrecord.py
build, which ends in lib/flowpage.py) from the card's own fixture data, so the demo shows what the engine makes. Run it
on purpose after the engine or a card's data changes, never at runtime:

    python3 scripts/make-demo-pages.py [card ...]

Naming cards builds only theirs.

- "Search your orders" (review-shop-orders, FLOW_APP_DEMO_SHOP=1) is the engine's own page fixture,
  tests/fixtures/page/shop-orders: its test pass, findings, walkthrough and record are copied to
  fixtures/behaviour/review-shop-orders/ and fixtures/record/review-shop-orders.json. Its page is the one
  `python3 tests/page_test.py --write-app-fixture` writes (fixtures/record/shop-orders-page.json), which the app's tests
  read too. Its screenshots come from scripts/make-behaviour-shots.mjs, under the names its test report gives them.
- Every other demo card that has test evidence: fixtures/record/pages/<card>.json. Each page is about the card's own
  change, whatever stage snapshot it shows: a card whose status is a shared snapshot (the average change's) has its
  own test report (fixtures/behaviour/<card>/test-report.md, laid over the snapshot's tests by id), and what else its
  page is built from in fixtures/behaviour/<card>/page-inputs.json: `walkthrough`, sections laid over the card's
  walkthrough by id (its Client surface part's shifts, the items its tests show), and `plan`, laid over the
  snapshot's plan. Those are read here only; the app's other tabs show the card as before.
- "Export orders as JSON from the command line" (shop-cli-export, FLOW_APP_DEMO_CLI=1): its tests are real terminal
  recordings, made by `flow rec` in scripts/make-demo-casts.py, which writes its fixtures/behaviour/ folder.
- Befores (0.5.3): a card's before-report.md (fixtures/behaviour/<card>/) is what its Before pass saw on the old app,
  and a test's check that names one shows the two side by side. "Rewrite the onboarding emails" pairs a screen (its
  before-shots/ from scripts/make-behaviour-shots.mjs); "Retry failed card payments" pairs an API answer, both of its
  exchanges made here by lib/flowhttp.py, as `flow http` makes them, against a stand-in of the shop's API before and
  after the change (`exchanges()`).

The app reads them in src/main/fixtures.ts (demoPage).
"""
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
ROOT = APP.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowattention as fa  # noqa: E402
import flowbefore  # noqa: E402
import flowhttp  # noqa: E402
import flowitems  # noqa: E402
import flowrecord as fr  # noqa: E402

FIXTURES = APP / "fixtures"
SHOP = ROOT / "tests" / "fixtures" / "page" / "shop-orders"
SHOP_CARD = "review-shop-orders"


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")


# ------------------------------------------------------------------------------------------------ Search your orders

# What the app's status carries of each scenario (bin/flow test_view), from the report and the pass's view of it.
VIEW_FIELDS = ("id", "name", "via", "did", "expected", "actual", "seen", "why", "result", "note", "file", "line",
               "steps", "states_seen", "checks", "exchanges")
PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xa7V\xbd\xfa\x00\x00\x00\x00IEND\xaeB`\x82")


def triage_of(findings):
    """A review's triage before anything is decided: every open finding, grouped by kind, then by how likely."""
    groups = {}
    for f in findings:
        g = groups.setdefault(f.get("kind") or "defect", {})
        g.setdefault(f.get("likelihood") or "realistic", []).append(f["key"])
    order = ("everyday", "realistic", "rare")
    return {"groups": [{"name": kind, "keys": [k for lk in order for k in by.get(lk, [])],
                        "by_likelihood": [{"likelihood": lk, "keys": by[lk]} for lk in order if lk in by]}
                       for kind, by in groups.items()],
            "decisions": [], "undecided": [f["key"] for f in findings], "started": False, "notes": True,
            "complete": False}


def place_choices(d, rec, findings):
    """The walkthrough's risks and points worth raising that restate a finding go under it, as flow status places them
    (bin/flow fold_choices, lib/flowattention.py place_choices): the record's card says where, and the finding lists
    the choices it answers."""
    cards = rec["choices"]["cards"]
    listed = {c["id"]: c for c in fr.walk_choices(fr.walkthrough_data(d)) or [] if c["id"] in cards}
    on = {}
    for cid, where in fa.place_choices(list(listed.values()), findings, fa.kept(d, fa.SAME_FILE)).items():
        cards[cid] = dict(cards[cid], under=where)
        if where.get("finding"):
            on.setdefault(where["finding"], []).append({"id": cid, "kind": listed[cid]["kind"],
                                                        "title": listed[cid]["title"]})
    for f in findings:
        if on.get(f["key"]):
            f["choices"] = on[f["key"]]


def shop_orders():
    """"Search your orders" from the engine's page fixture: its test pass, findings and walkthrough as the card's own
    status and files, and the record the engine builds from them (its page comes from tests/page_test.py)."""
    own = FIXTURES / "behaviour" / SHOP_CARD
    with tempfile.TemporaryDirectory(prefix="flow-demo-pages-") as tmp:
        d = Path(tmp) / SHOP_CARD
        shutil.copytree(str(SHOP), str(d))
        media = json.loads((d / "media.json").read_text())
        for p in media["images"] + media["posters"] + media["videos"]:
            (d / p).parent.mkdir(parents=True, exist_ok=True)
            (d / p).write_bytes(PNG)
        status = json.loads((d / "status.json").read_text())
        rec = fr.build(d, status, diff_hash="abc", head="h1")
        report = fr.test_scenarios(d)
        place_choices(d, rec, status["findings"]["open"])
    rec.pop("page", None)
    write_json(FIXTURES / "record" / ("%s.json" % SHOP_CARD), rec)
    views = {v["id"]: v for v in status["test"]["scenarios"]}
    scenarios = []
    for sc in report:
        view = views.get(sc["id"], {})
        item = {k: sc[k] for k in VIEW_FIELDS if k in sc}
        item.update({"screenshots": view.get("screenshots") or [], "video": view.get("video"),
                     "question": "behaves", "proves": [], "steps": sc.get("steps") or [],
                     "states_seen": sc.get("states_seen") or [], "ran_at": view.get("ran_at"),
                     "fresh": view.get("fresh", True)})
        if view.get("your_step"):
            item["your_step"] = True
        scenarios.append(item)
    findings = status["findings"]["open"]
    # The tests waiting on the person's step hold the card in a stop, as flow status lists them (bin/flow
    # test_needs_you): its Your step, in the pane of each test's line of Never seen running.
    waiting = [s for s in scenarios if s.get("result") == "needs-you"]
    stops = [{"code": "test_needs_you", "title": "Test scenarios need a step only you can do",
              "detail": ", ".join(s["id"] for s in waiting), "scenarios": [s["id"] for s in waiting], "action": "test",
              "items": [{"key": s["id"], "label": s.get("name") or "A test that needs your step"} for s in waiting]}] \
        if waiting else []
    write_json(own / "status.json", {
        "test": {"status": "done", "skipped": None, "failed": [s["id"] for s in report if s.get("result") == "fail"],
                 "report": None, "scenarios": scenarios},
        "findings": {"open": findings, "folded": [], "stale": [], "error": None},
        "triage": triage_of(findings), "needs_you": stops})
    walk = json.loads((SHOP / "walkthrough.json").read_text())
    write_json(own / "walkthrough.json", dict(walk, items=flowitems.listing(walk)))
    shutil.copyfile(str(SHOP / "test-report.md"), str(own / "test-report.md"))
    print("wrote %s's status, walkthrough, test report and record" % SHOP_CARD)


# ------------------------------------------------------------------------------------------------ the other demo cards

def page_inputs(card):
    """What a card's page is built from beyond the files the demo serves for it (fixtures/behaviour/<card>/
    page-inputs.json): {walkthrough: {sections}, plan}, each optional; {} for a card with none."""
    path = FIXTURES / "behaviour" / card / "page-inputs.json"
    return json.loads(path.read_text()) if path.exists() else {}


# When the demo's test pass and its walkthrough were made: fixed, so the pages come out the same on every run.
TESTED, WRITTEN = "2026-12-18T09:00:00", "2026-12-18T10:00:00"


def laid_over(walk, over):
    """The card's walkthrough with `over`'s sections laid over it by id: a section's JSON block (`data`) takes the
    overlay's keys, and a section the walkthrough lacks is added. Each is written after the test pass (WRITTEN), as a
    real card's walkthrough is, so its links to the pass's scenarios hold (lib/flowscenarios.py link_holds)."""
    sections = [dict(x) for x in walk.get("sections") or [] if isinstance(x, dict)]
    by_id = {x.get("id"): x for x in sections}
    for o in over.get("sections") or []:
        have = by_id.get(o["id"])
        if have is None:
            sections.append(dict({"written": WRITTEN}, **o))
            continue
        have.setdefault("written", WRITTEN)
        have["data"] = dict(fr.section_block(have) or {"part": o["id"]}, **o.get("data") or {})
    return dict(walk, sections=sections)


def other_cards(only=()):
    """Every other demo card that has something seen running gets the page the engine builds from its own fixture data:
    a task folder assembled as src/main/fixtures.ts serves the card (its own files in fixtures/behaviour/<card>/ over
    the shared task folder's) and its status as the app shows it (the stage snapshot with the card's own status.json
    laid over), through flowrecord.build. Written to fixtures/record/pages/<card>.json."""
    out = FIXTURES / "record" / "pages"
    for card, kind, stage, title, number in DEMO_CARDS:
        if only and card not in only:
            continue
        status = demo_status(card, kind, stage, title, number)
        inputs = page_inputs(card)
        if inputs.get("plan"):
            status["plan"] = dict(status.get("plan") or {}, **inputs["plan"])
        with tempfile.TemporaryDirectory(prefix="flow-demo-pages-") as tmp:
            d = Path(tmp) / card
            # The code's fingerprint now: the walkthrough's, else one made up, which the card's fresh observations share.
            code = (status.get("walkthrough") or {}).get("diff") or "demo"
            demo_task(card, kind, status, d, code, inputs.get("walkthrough"))
            page = fr.build(d, status, diff_hash=code, head="demo")["page"]
        if not page:
            raise SystemExit("%s: the engine built no page" % card)
        missing = [p for p in page_media(page) if not served(card, kind, p)]
        if missing:
            raise SystemExit("%s: the page names files the demo does not serve: %s" % (card, ", ".join(missing)))
        write_json(out / ("%s.json" % card), page)
        c = page["counts"]
        print("%s: %d seen working, %d don't work, %d never seen running, %d unchanged"
              % (card, c["working"], c["broken"], c["unseen"], c["unchanged"]))


# The demo cards whose Behaviour shows something seen running, as src/main/fixtures.ts holds them (DEMO, REVIEW_DEMO and
# the opt-in cards): (card, build or review, the stage snapshot it shows, its title, a review's PR number). Left out,
# with nothing seen running yet: invoices-empty-state (planning), webhook-retries (plan ready), login-rate-limit
# (building), review-search-filters (its review still running), orders-csv-early (FLOW_APP_DEMO_PR_NOW: its PR opened
# before any test ran).
DEMO_CARDS = [
    ("average-empty-lists", "build", "5-needs-you", "Make average handle empty lists", None),
    ("members-csv", "build", "6-ready-to-test", "Export members as CSV", None),
    ("members-remove", "build", "6-ready-to-test", "Let admins remove a member", None),  # FLOW_APP_DEMO_REMOVE=built
    ("report-timezones", "build", "7-finished", "Show reports in the viewer’s timezone", None),
    ("orders-csv", "build", "6-ready-to-test", "Export orders as CSV", None),  # FLOW_APP_DEMO_CHANGE=1
    ("proof", "build", "7-finished", "Say “Organization name is required” at sign-up", None),  # FLOW_APP_DEMO_PROOF=1
    ("review-onboarding-copy", "review", "2-ready-to-read", "Rewrite the onboarding emails", 18),
    ("review-fix-average", "review", "3-triage", "Fix average", 7),
    ("review-billing-retries", "review", "5-comments", "Retry failed card payments", 15),
    ("review-csv-import", "review", "6-waiting", "Import members from CSV", 9),
    ("review-dark-mode", "review", "7-author-pushed", "Dark mode for the dashboard", 21),
    ("review-search-notes", "review", "3-triage", "Search your notes", 1),  # FLOW_APP_DEMO_SEARCH=1
    # FLOW_APP_DEMO_CLI=1: a change to the shop's command line, its tests real recordings (scripts/make-demo-casts.py).
    ("shop-cli-export", "build", "6-ready-to-test", "Export orders as JSON from the command line", None),
]
# What only the app's status says of a scenario (bin/flow test_view), never the report.
VIEW_ONLY = ("fresh", "older", "kept", "accepted", "replay_broke", "your_step")


def shared_task(kind):
    return FIXTURES / ("review/task" if kind == "review" else "task")


def demo_status(card, kind, stage, title, number):
    """The card's status as src/main/fixtures.ts makes it: the stage snapshot named as the card (buildStatus,
    reviewStatus), with the card's own status.json over it (overlay(): its plan and run merged in; no test pass laid
    over a stage before the build)."""
    snap = json.loads((FIXTURES / ("review/status" if kind == "review" else "status") / ("%s.json" % stage)).read_text())
    task = dict(snap.get("task") or {}, name=card, title=title)
    task.update({"ticket": "PR #%d" % number} if kind == "review" else {"branch": card, "request": title})
    snap["task"] = task
    if kind == "review" and snap.get("pr"):
        snap["pr"] = dict(snap["pr"], number=number, title=title)
    path = FIXTURES / "behaviour" / card / "status.json"
    over = json.loads(path.read_text()) if path.exists() else {}
    out = dict(snap, **over)
    for key in ("plan", "run"):
        if over.get(key) and snap.get(key):
            out[key] = dict(snap[key], **over[key])
    if over.get("test") and (snap.get("test") or {}).get("status", "pending") == "pending":
        out["test"] = snap.get("test")
    return out


def demo_task(card, kind, status, d, code, over=None):
    """The card's task folder as the demo serves it (src/main/fixtures.ts file()): the shared folder's pictures and
    recordings with the card's own over them, its walkthrough, the person's observations (fixtures/record/<card>.json),
    and its test report. The report's scenarios are the ones the status shows (what flow status read from the report),
    each with what the card's own report says of it laid over: its cases, their captions and pictures. The shared
    report is the card's only while the card shows the shared snapshot's test pass."""
    own = FIXTURES / "behaviour" / card
    d.mkdir(parents=True)
    for folder in ("test-shots", "test-videos", "test-casts", "before-shots", "test-http", flowbefore.HTTP):
        for root in (shared_task(kind), own):
            if (root / folder).is_dir():
                shutil.copytree(str(root / folder), str(d / folder), dirs_exist_ok=True, copy_function=shutil.copy)
    if (own / flowbefore.REPORT).exists():
        shutil.copyfile(str(own / flowbefore.REPORT), str(d / flowbefore.REPORT))
    walk = json.loads((own / "walkthrough.json").read_text()) if (own / "walkthrough.json").exists() else None
    if over:
        walk = laid_over(walk or {}, over)
    if walk is not None:
        write_json(d / "walkthrough.json", walk)
    rec = FIXTURES / "record" / ("%s.json" % card)
    # Each as record.json keeps it: one the stored record calls fresh was made on the code as it is now.
    seen = [dict(e, diff=code if e.get("fresh") else "older") for e in json.loads(rec.read_text()).get("evidence") or []
            if e.get("kind") == "observation"] if rec.exists() else []
    if seen:
        write_json(d / fr.RECORD_FILE, {"evidence": seen})
    own_test = (own / "status.json").exists() and "test" in json.loads((own / "status.json").read_text())
    block = fr.last_block(own / "test-report.md") if (own / "test-report.md").exists() else \
        {} if own_test else fr.last_block(shared_task(kind) / "test-report.md")
    told = {str(s.get("id")): s for s in block.get("scenarios") or [] if isinstance(s, dict)}
    views = [s for s in (status.get("test") or {}).get("scenarios") or [] if isinstance(s, dict)]
    scenarios = [dict({k: v for k, v in s.items() if k not in VIEW_ONLY}, **told.get(str(s.get("id")), {}))
                 for s in views]
    scenarios += [s for sid, s in told.items() if sid not in {str(v.get("id")) for v in views}]
    (d / "test-report.md").write_text("# Tests\n\n## Findings\n\n```json\n%s\n```\n"
                                      % json.dumps(dict(block, scenarios=scenarios), ensure_ascii=False))
    if over:
        # The report's time is when its scenarios took their ids (lib/flowscenarios.py registry): before the walkthrough.
        at = time.mktime(time.strptime(TESTED, "%Y-%m-%dT%H:%M:%S"))
        os.utime(d / "test-report.md", (at, at))


def page_media(page):
    """Every file the page names (frames, a terminal recording's base branch twin, and videos), task-relative."""
    found = []

    def of(frames):
        return [f["src"] for f in frames or [] if f.get("src")] + [
            f["base"]["src"] for f in frames or [] if isinstance(f.get("base"), dict) and f["base"].get("src")]
    for o in (page.get("observations") or {}).values():
        found += of(o.get("frames")) + ([o["video"]] if o.get("video") else [])
    act = page.get("action") or {}
    found += of(act.get("frames")) + ([act["video"]] if act.get("video") else [])
    return list(dict.fromkeys(found))


def served(card, kind, path):
    """Whether the demo serves this task-relative file for the card: its own folder first, then the shared one."""
    return any((root / path).is_file() for root in (FIXTURES / "behaviour" / card, shared_task(kind)))


# ------------------------------------------------------------------------------------------------ API befores

BILLING = "review-billing-retries"
# The shop's invoice after a declined card, before the change (left unpaid) and after it (tried again on 23 Dec).
INVOICE = {"before": {"id": "inv-1203", "shop": "shop.example.com", "status": "unpaid", "retry_at": None},
           "after": {"id": "inv-1203", "shop": "shop.example.com", "status": "retrying", "retry_at": "2026-12-23",
                     "tries_left": 2}}


def exchanges():
    """The billing card's two API exchanges, made by lib/flowhttp.py as `flow http` makes them, against a stand-in of
    the shop's API: B1 on the app before the change, T3 on the change. What varies from run to run (the stand-in's
    port, how long it took, its date) is fixed, so the fixture is the same on every run."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import threading
    side = {"now": "before"}

    class Shop(BaseHTTPRequestHandler):
        server_version, sys_version = "acme", ""

        def date_time_string(self, timestamp=None):
            return "Fri, 18 Dec 2026 09:00:00 GMT"

        def log_message(self, *a):
            pass

        def do_GET(self):
            body = json.dumps(INVOICE[side["now"]]).encode()
            self.send_response(200 if self.headers.get("Authorization") == "Bearer flow-demo-token" else 401)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Shop)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    card = FIXTURES / "behaviour" / BILLING
    try:
        # The Before pass keeps its exchanges apart from the test pass's (lib/flowhttp.py folder_for).
        for name, now, folder in (("B1-invoice", "before", card / flowbefore.HTTP),
                                  ("T3-invoice", "after", card / flowhttp.FOLDER)):
            side["now"] = now
            ticks = iter([0.0, 0.14])
            got = flowhttp.send("GET", "http://127.0.0.1:%d/api/invoices/inv-1203" % server.server_address[1],
                                [("Authorization", "Bearer flow-demo-token")], clock=lambda: next(ticks))
            got["url"] = "http://localhost:8101/api/invoices/inv-1203"
            flowhttp.save(folder / ("%s%s" % (name, flowhttp.SUFFIX)), flowhttp.hidden(got, ["flow-demo-token"]))
    finally:
        server.shutdown()
    print("%s: wrote its API exchanges, before and after" % BILLING)


def main(only=()):
    if not only or SHOP_CARD in only:
        shop_orders()
    if not only or BILLING in only:
        exchanges()
    other_cards(only)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
