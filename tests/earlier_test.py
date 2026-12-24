#!/usr/bin/env python3
"""What an earlier run of a test left stays until a later run made its own (lib/flowearlier.py; bin/flow keep_earlier,
replays_settled; design.md section 19, "Nothing is deleted until something replaces it"): a video, pictures and steps a
retest didn't make are kept on the test's shelf, dated, apart from the last run's; each leaves it once a run made that
kind; none survives its test becoming another one; and a replay of an earlier run's steps marks nothing. All data is
invented.

    python3 tests/earlier_test.py
"""
import importlib.machinery
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TMP = Path(tempfile.mkdtemp(prefix="flow-earlier-tests-"))
os.environ.update(HOME=str(TMP / "home"), FLOW_CONFIG_DIR=str(TMP / "config"))
sys.path.insert(0, str(ROOT / "lib"))
import flowdone  # noqa: E402
import flowearlier as fe  # noqa: E402
import flowplay as fp  # noqa: E402
import flowreplay as fr  # noqa: E402

failures = []
FIRST, SECOND, THIRD, FOURTH = ("2026-12-%dT09:00:00" % d for d in (15, 16, 17, 18))


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def load_flow():
    (TMP / "config").mkdir(exist_ok=True)
    loader = importlib.machinery.SourceFileLoader("flow_under_test", str(ROOT / "bin" / "flow"))
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("flow_under_test", loader))
    loader.exec_module(mod)
    return mod


flow = load_flow()


def steps_of(sid, recorded, name="open the order"):
    return {"replay": 1, "id": sid, "name": "Open an order", "recorded": recorded, "replayable": True,
            "start": "http://localhost:8101/orders", "lead_in": [],
            "steps": [{"name": name, "actions": [{"do": "goto", "url": "http://localhost:8101/orders/42"}]}]}


class Card:
    """A card whose passes land as bin/flow accept_pending lands them, without a pass."""

    def __init__(self, name):
        self.dir = TMP / name
        self.dir.mkdir()
        self.record = {"scenarios": []}
        self.state = {"stages": {"test": {}}}
        self.pending = self.dir / ".pending"
        self.p = lambda n: self.dir / n
        self.stage = lambda n: self.state["stages"].setdefault(n, {})

    def put(self, path, text):
        (self.dir / path).parent.mkdir(parents=True, exist_ok=True)
        (self.dir / path).write_text(text)

    def run(self, at, results, video=(), shots=(), steps=(), why=None, whole=True):
        """One pass at `at`: `results` are {id: extra fields}; `video`, `shots` and `steps` the ids it made each of."""
        found = []
        for sid, extra in results.items():
            sc = dict({"id": sid, "name": "Open an order", "via": "ui", "result": "pass", "screenshots": []}, **extra)
            if sid in video:
                self.put(".pending/test-videos/%s.webm" % sid, "video " + at)
            if sid in shots:
                self.put(".pending/test-shots/%s-1.png" % sid, "picture " + at)
                sc["screenshots"] = ["test-shots/%s-1.png" % sid]
            found.append(sc)
        last, ids = self.record, list(results)
        kept = [s for s in last["scenarios"] if s["id"] not in results] if not whole else []
        self.record = {"scenarios": kept + found}
        flow.keep_earlier(self, last, self.record, ids)
        flow.land_test_media(self, self.record, ids)
        self.put("test-record.json", json.dumps(dict(self.record, v=1)))
        fr.write_all(self.p(fr.FOLDER), {i: steps_of(i, at) for i in steps}, ids, everything=whole)
        flow.replays_settled(self, self.record, ids, why)
        ran = self.stage("test").setdefault("scenario_ran", {})
        ran.update({i: at for i in ids})

    def shown(self, sid, reg=None):
        now = next(s for s in self.record["scenarios"] if s["id"] == sid)
        return fe.shown(self.dir, sid, reg, video=bool(flow.scenario_video(self, sid)), shots=bool(now["screenshots"]))

    def read(self, path):
        return (self.dir / path).read_text() if (self.dir / path).is_file() else None


def shelf_test():
    print("== a retest that made no video, no pictures or no steps leaves the earlier run's, dated, until one does")
    c = Card("shelf")
    c.run(FIRST, {"T1": {}, "T2": {}}, video=("T1", "T2"), shots=("T1", "T2"), steps=("T1", "T2"))
    check(c.shown("T1") == [] and fe.steps(c.dir, "T1") is None and not (c.dir / fe.FOLDER).exists(),
          "after one run there is nothing earlier")

    c.run(SECOND, {"T1": {}, "T2": {}}, why=fr.WHY_TERMINAL)
    got = c.shown("T1")
    check(len(got) == 1 and got[0]["at"] == FIRST and c.read(got[0]["video"]) == "video " + FIRST
          and [c.read(p) for p in got[0]["screenshots"]] == ["picture " + FIRST],
          "a run that made none leaves the last run's video and pictures, marked with that run's day (%r)" % got)
    check(flow.scenario_video(c, "T1") is None and c.record["scenarios"][0]["screenshots"] == []
          and not any((c.dir / "test-videos").glob("*")) and not any((c.dir / "test-shots").glob("*")),
          "where the last run's evidence is read from there is none of them: they never pass for its proof")
    old = fe.steps(c.dir, "T1")
    check(old and old["earlier"] == FIRST and old["steps"][0]["name"] == "open the order"
          and fr.load(c.p(fr.FOLDER) / "T1.json")["reason"] == fr.WHY_TERMINAL,
          "its steps too, beside why its last run recorded none")

    c.run(THIRD, {"T1": {}, "T2": {}}, shots=("T1",), why=fr.WHY_FINAL)
    got = c.shown("T1")
    check(len(got) == 1 and got[0]["at"] == FIRST and "screenshots" not in got[0] and c.read(got[0]["video"]) == "video " + FIRST
          and len(list(fe.shelf(c.dir, "T1").glob("shot-*"))) == 0,
          "new pictures replace the old ones, and the video none of the two runs since made is still there (%r)" % got)
    check(c.shown("T2")[0]["at"] == FIRST and c.shown("T2")[0].get("screenshots"),
          "run after run without any, the last ones there were stay")

    c.run(FOURTH, {"T1": {}, "T2": {}}, video=("T1",), steps=("T1",))
    got = c.shown("T1")
    check([g["at"] for g in got] == [THIRD] and "video" not in got[0] and c.read(got[0]["screenshots"][0]) == "picture " + THIRD,
          "a new video replaces the old one; the pictures the run before made are now the earlier ones (%r)" % got)
    check(fe.steps(c.dir, "T1") is None and fr.load(c.p(fr.FOLDER) / "T1.json")["replayable"],
          "new steps replace the old ones")
    check({f.name for f in fe.shelf(c.dir, "T1").iterdir()} == {fe.NAMED, "shot-20261217090000-1.png"},
          "and nothing that was replaced stays behind on disk")


def rerun_test():
    print("== a rerun of some tests, a test that became another, and one no longer on the card")
    c = Card("rerun")
    c.run(FIRST, {"T1": {}, "T2": {}}, video=("T1", "T2"), shots=("T1", "T2"), steps=("T1", "T2"))
    c.run(SECOND, {"T2": {"result": "needs-you"}}, whole=False, why=fr.WHY_UNCLEAR)
    check(c.shown("T1") == [] and c.read("test-videos/T1.webm") == "video " + FIRST and fe.read(c.dir, "T1") == {},
          "a test that wasn't run again keeps its own, and has nothing earlier")
    check(c.shown("T2")[0]["at"] == FIRST and not (c.p(fr.FOLDER) / "T2.json").exists(),
          "one that stopped for the person this time keeps the earlier run's, and says nothing of steps it hasn't")

    entry = {"id": "T2", "name": "Cancel an order", "epoch": 2, "since": SECOND, "began": SECOND}
    check(c.shown("T2", {"items": {"T2": entry}}) == [] and fe.steps(c.dir, "T2", {"items": {"T2": entry}}) is None,
          "once its id means another test, what the earlier one left is not shown or played as this one's")
    fe.drop(c.dir, "T2")
    check(not fe.shelf(c.dir, "T2").exists(), "and goes")
    c.run(THIRD, {"T1": {}}, why=None)
    fe.keep_only(c.dir, ["T2"])
    check(not fe.shelf(c.dir, "T1").exists(), "a test the card no longer has takes its shelf with it")


def broken_shelf_test():
    print("== a shelf that is cut short, or not one, is nothing: never fatal, never another card's file")
    c = Card("broken")
    c.run(FIRST, {"T1": {}}, video=("T1",), shots=("T1",), steps=("T1",))
    c.run(SECOND, {"T1": {}})
    (fe.shelf(c.dir, "T1") / "video-20261215090000.webm").unlink()
    check("video" not in c.shown("T1")[0] and c.shown("T1")[0]["screenshots"], "a file that is gone is left out")
    c.put("test-earlier/T1/earlier.json", json.dumps({"earlier": 1, "id": "T1", "video": {"file": "../../secret.mp4", "at": FIRST},
                                                      "steps": {"file": "earlier.json", "at": FIRST}}))
    c.put("secret.mp4", "x")
    check(c.shown("T1") == [] and fe.steps(c.dir, "T1") is None, "a name outside the shelf is no file of it")
    c.put("test-earlier/T1/earlier.json", "{\"earlier\": 1, \"vid")
    check(c.shown("T1") == [] and fe.steps(c.dir, "T1") is None and fe.read(c.dir, "../T1") == {},
          "nor is one cut short, or an id that names a path")
    # A pass whose shelf can't be written still lands.
    real, fe.keep = fe.keep, lambda *a, **k: (_ for _ in ()).throw(OSError("disk full"))
    try:
        c.run(THIRD, {"T1": {}}, video=("T1",))
    finally:
        fe.keep = real
    check(c.read("test-videos/T1.webm") == "video " + THIRD, "a shelf that can't be written never fails the pass")


def reasons_test():
    print("== a run that recorded no steps says why, with the run")
    c = Card("reasons")
    c.run(FIRST, {"T1": {}, "T2": {"via": "api"}, "T3": {"via": "api"}}, video=("T3",), why=fr.WHY_UNCLEAR)
    kept = {f.stem: fr.load(f)["reason"] for f in c.p(fr.FOLDER).glob("*.json")}
    check(kept == {"T1": fr.WHY_UNCLEAR, "T3": fr.WHY_UNCLEAR},
          "each browser test it ran, by its kind or its video; never one that only sent requests (%r)" % kept)
    view = fp.view(c.dir, fr, None, "reasons")["tests"]
    check(view["T1"]["reason"]["code"] == fr.WHY_UNCLEAR and view["T2"]["reason"]["code"] == fp.REQUESTS,
          "which is what the card says")
    c.run(SECOND, {"T1": {}}, why=None)
    check(fp.view(c.dir, fr, None, "reasons")["tests"]["T1"]["reason"]["code"] == fp.NOT_KEPT,
          "a pass that used no browser Flow reads has nothing more to say than that none were recorded")
    c.run(THIRD, {"T1": {}}, steps=("T1",), why=fr.WHY_UNCLEAR)
    check(fr.load(c.p(fr.FOLDER) / "T1.json")["replayable"], "steps that were recorded are never written over")


def replay_test():
    print("== the steps of an earlier run can be replayed, as that run's, and mark nothing")
    c = Card("replay")
    c.run(FIRST, {"T1": {}, "T2": {}}, video=("T1", "T2"), steps=("T1", "T2"))
    c.run(SECOND, {"T1": {}}, whole=False, why=fr.WHY_TERMINAL)
    one = fp.view(c.dir, fr, None, "replay")["tests"]["T1"]
    check(one["replayable"] is False and one["reason"]["code"] == fr.WHY_TERMINAL and one["earlier"] ==
          {"at": FIRST, "steps": ["open the order"]}, "the card says its last run has none, and offers that run's (%r)" % one)
    check("earlier" not in fp.view(c.dir, fr, None, "replay")["tests"]["T2"], "a test that can be replayed offers its own")
    check("earlier" not in fp.view(c.dir, fr, None, "replay", offered=False, why_not="cant_replay.no_browser")["tests"]["T1"],
          "a machine with no browser of Flow's offers neither")
    broke = {"recording": FIRST, "started": SECOND, "ended": SECOND, "run": "a1", "state": "broke", "step": 1, "of": 1,
             "name": "open the order", "reason": "no Open order 42 button on the page", "message": "Couldn't do step 1"}
    fp.save_state(c.dir, "T1", dict(broke, earlier=FIRST))
    check(not os.path.exists(fp.callout_path(c.dir, "T1")) and fp.load_state(c.dir, "T1")["earlier"] == FIRST,
          "one of its steps that no longer works is said on the replay and marks nothing: the app may have changed since")
    fp.save_state(c.dir, "T2", broke)
    fp.save_state(c.dir, "T2", dict(broke, state="done", earlier=FIRST))
    check(os.path.exists(fp.callout_path(c.dir, "T2")), "nor does one that plays to its end clear what is marked")


def done_test():
    print("== Done frees an earlier run's recordings with the card's own, and keeps its pictures")
    c = Card("done")
    c.run(FIRST, {"T1": {}}, video=("T1",), shots=("T1",), steps=("T1",))
    c.run(SECOND, {"T1": {}})
    held = lambda: [f.name for f in (c.dir / fe.FOLDER).glob("*/*") if f.name != fe.NAMED]  # noqa: E731
    check(any(n.startswith("video-") for n in held()), "(there is one)")
    done = flowdone.Cleanup.__new__(flowdone.Cleanup)
    done.d, done.rec = c.dir, {}
    done.step_scratch({})
    check(not any(n.startswith("video-") for n in held()) and done.rec["scratch"]["files"] >= 1,
          "its recording goes (%r)" % held())
    check("video" not in c.shown("T1")[0] and c.shown("T1")[0]["screenshots"], "and the card still shows its pictures")


if __name__ == "__main__":
    try:
        for t in (shelf_test, rerun_test, broken_shelf_test, reasons_test, replay_test, done_test):
            t()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)
