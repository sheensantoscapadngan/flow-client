#!/usr/bin/python3
"""Tests what a test saw said again in plain words (lib/flowplain.py, skills/plain-words, `flow record --plain`):
python3 tests/plain_test.py

The unit part runs lib/flowplain.py on bare folders and the record on a hand-made task folder: which tests need plain
words, the pass's input, parsing an answer, keeping it per scenario as reported, and the record taking it as what the
test saw. The cli part runs `flow test` on a real card with tests/fake_agent.py, whose report says what one test saw
in shorthand: the background pass says it plainly once, and a rerun asks nothing.
"""
import glob
import json
import os
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowplain as fp  # noqa: E402
import flowrecord as fr  # noqa: E402

check = rt.check
TERSE = "2 fetches over six runner ticks, next run now+1h; all pass"
PLAIN = "The sync fetched new orders twice in six runs and set its next run for an hour later."


def unit_test():
    print("== plain words: which tests need them, the input, the answer, and what is kept")
    terse = {"id": "T1", "name": "the sync checks hourly", "did": "ran the sync six times", "actual": TERSE,
             "result": "pass", "checks": [{"what": "an overdue order is retried within min(10s, interval)",
                                           "result": "pass"}]}
    plain = {"id": "T2", "name": "an empty list", "actual": "the page shows 0", "result": "pass"}
    own = dict(terse, id="T3", seen="The sync ran six times.")
    by_check = {"id": "T4", "name": "retries", "actual": "the order was tried again", "result": "pass",
                "checks": [{"what": "retried within min(10s, interval)", "result": "pass"}]}
    check(fp.needs_words(terse) and fp.needs_words(by_check) and not fp.needs_words(plain)
          and not fp.needs_words(own) and not fp.needs_words({"id": "T5", "actual": "No output", "seen": "x"}),
          "a test needs plain words when it wrote no `seen` and what it saw, or a check, is shorthand")
    check(fp.needs_words({"id": "T6", "actual": "No output"}), "a bare No output needs plain words too")
    check(fp.key(terse) == fp.key(dict(terse)) and fp.key(terse) != fp.key(dict(terse, actual="2 runs"))
          and fp.key(terse) == fp.key(dict(terse, screenshots=["test-shots/T1-1.png"])),
          "an answer is kept per the test as it was reported, nothing else")
    given = fp.plain_input([terse], "Hourly order sync")
    check(given["change"] == "Hourly order sync" and given["scenarios"][0]["actual"] == TERSE
          and given["scenarios"][0]["checks"] == [{"what": "an overdue order is retried within min(10s, interval)",
                                                   "result": "pass"}],
          "the pass gets each test as written and what the change is about")
    found = fp.parse({"seen": [{"id": "T1", "seen": PLAIN}, {"id": "T9", "seen": PLAIN},
                               {"id": "T1", "seen": "again"}]}, given)
    check(found == {"T1": PLAIN}, "an answer about a test it was not given, or a second one, is left out")
    check(fp.parse({"seen": [{"id": "T1", "seen": "next run now+1h"}]}, given) == {}
          and fp.parse({"seen": [{"id": "T1", "seen": ""}]}, given) == {},
          "an answer that is still shorthand, or empty, is left out")
    try:
        fp.parse({"nope": []}, given)
        check(False, "an answer with no list is an error")
    except fp.PlainError:
        check(True, "an answer with no list is an error")
    d = Path(rt.TMP) / "plain-unit"
    d.mkdir(parents=True)
    check(fp.todo(d, [terse, plain, own, by_check]) == [terse, by_check], "only the tests that need words are asked")
    fp.keep(d, {fp.key(terse): PLAIN}, {fp.key(terse), fp.key(by_check)})
    check(fp.seen_for(d, terse) == PLAIN and fp.todo(d, [terse, by_check]) == [by_check],
          "a kept answer is never asked for again")
    fp.keep(d, {}, {fp.key(by_check)})
    check(fp.seen_for(d, terse) is None, "a test rerun or gone loses its answer")


def record_test():
    print("== plain words: the record shows them as what the test saw")
    d, status = rt.sample_task("plain-record")
    path = os.path.join(d, "test-report.md")
    data = fr.last_block(path)
    t1 = next(s for s in data["scenarios"] if s["id"] == "T1")
    t1["actual"] = TERSE
    rt.md(path, "Tests", data)
    ev = {e["id"]: e for e in fr.build(d, status, diff_hash="abc", head="h1")["evidence"]}
    check(ev["test:T1"]["saw_plain"] is None and ev["test:T1"]["observed"] == TERSE,
          "before a pass, the test reads as it wrote it")
    fp.keep(d, {fp.key(t1): PLAIN}, {fp.key(t1)})
    ev = {e["id"]: e for e in fr.build(d, status, diff_hash="abc", head="h1")["evidence"]}
    check(ev["test:T1"]["saw_plain"] == PLAIN and ev["test:T1"]["observed"] == TERSE,
          "after it, the plain words lead and the test's own stay beside them (%r)" % ev["test:T1"]["saw_plain"])


def running_plain(task):
    """Whether a background `flow record --plain` (bin/flow plain_later) has not finished: its log is made before it
    starts, and its last line says how many tests it put into plain words."""
    logs = glob.glob(os.path.join(task, "logs", "record-plain-*.log"))
    return any("into plain words" not in open(f).read() for f in logs)


def cli_test():
    print("== cli: a test pass's shorthand is said plainly in the background, once")
    e = rt.Env("plain-cli")
    rt.new_card(e, "ACME-9")
    e.run("approve")
    task = os.path.join(e.work, "ACME-9")
    fields = json.dumps({"actual": TERSE})
    # The build's own test pass names the changed parts in a pass of its own (lib/flowpage.py pending): count from
    # here.
    rt.wait_for(lambda: not running_plain(task), 60)
    n0 = e.n("plain-words")
    e.run("test", env={"FAKE_T2_FIELDS": fields, "FAKE_PLAIN": "1"})
    kept = os.path.join(task, fp.FILE)
    ok = rt.wait_for(lambda: os.path.exists(kept) and e.n("plain-words") > n0, 60)
    check(ok and e.n("plain-words") == n0 + 1, "the test's shorthand went to one pass after the test pass")
    given = json.load(open(e.count + "/plain-words-given.json")) if ok else {"scenarios": []}
    check([s["id"] for s in given["scenarios"]] == ["T2"], "only the test that wrote shorthand was asked about")
    words = list(fp.kept(task).values())
    check(len(words) == 1 and words[0]["seen"].startswith("The sync fetched"), "its plain words are kept")
    out = e.run("record", "--plain", env={"FAKE_PLAIN": "1"}).stdout
    check("Put 0 tests' words into plain words" in out and e.n("plain-words") == n0 + 1,
          "running it again asks nothing: the words are kept")


def captions_cli_test():
    print("== cli: the evidence page's captions come from the same pass, only for what it asked, once")
    e = rt.Env("captions-cli")
    rt.new_card(e, "ACME-10")
    e.run("approve")
    task = os.path.join(e.work, "ACME-10")
    fields = json.dumps({"result": "fail", "actual": "no retry", "checks": [
        {"id": "c1", "what": "the sync tries an overdue order again", "result": "fail", "actual": "0 retries / 6 ticks"}]})
    answer = {"captions": [{"id": "T2/c1", "caption": "The sync never tried the overdue order again in six runs"},
                           {"id": "T7/c1", "caption": "Not asked"}],
              "rows": [{"title": "A row the pass made up"}], "headline": "Overdue orders are retried by the sync"}
    rt.wait_for(lambda: not running_plain(task), 60)
    kept = os.path.join(task, fp.CAPTIONS)
    # A page never captioned: the build's own pass may already have answered the headline for the same scenarios.
    if os.path.exists(kept):
        os.remove(kept)
    n0 = e.n("plain-words")
    e.run("test", env={"FAKE_T2_FIELDS": fields, "FAKE_CAPTIONS": json.dumps(answer)})
    ok = rt.wait_for(lambda: os.path.exists(kept) and e.n("plain-words") > n0 and not running_plain(task), 60)
    given = json.load(open(e.count + "/plain-words-given.json")) if ok else {}
    check(ok and e.n("plain-words") == n0 + 1 and [c["id"] for c in given.get("cases") or []] == ["T2/c1"]
          and given.get("headline"),
          "after the test pass, one pass is asked for the failing check's caption and the headline (%r)"
          % [c["id"] for c in given.get("cases") or []])
    page = json.loads(e.run("record", "--page", "--json").stdout)
    check(page["observations"]["T2/c1"]["caption"] == "The sync never tried the overdue order again in six runs"
          and page["headline"] == {"text": "Overdue orders are retried by the sync", "from": "caption"}
          and "Not asked" not in json.dumps(page) and "made up" not in json.dumps(page),
          "the page shows the captions it asked for, and nothing else from the answer")
    status = json.loads(e.run("status", "--json").stdout)
    claimed = status["record"]["page"]["claimed_findings"]
    items = [i for i in status["open"]["items"] if i["kind"] == "finding"]
    check(len(claimed) == 1 and [i["key"] for i in items] == claimed and items[0]["tab"] == "evidence"
          and status["open"]["counts"]["tabs"]["decisions"] == 0 and "pr" in items[0]["blocks"],
          "the failing test's finding is the broken row's: counted on Behaviour, not Decisions, and still holds the "
          "PR (%r)" % [(i["key"], i["tab"], i["blocks"]) for i in items])
    text = e.run("record", "--page").stdout
    check("Doesn't work:" in text and "The sync never tried the overdue order again in six runs" in text
          and "T2" not in text, "`flow record --page` says the page in plain lines, without ids:\n%s" % text)
    e.run("record", "--plain", env={"FAKE_CAPTIONS": json.dumps(answer)})
    check(e.n("plain-words") == n0 + 1, "running it again asks nothing: the captions are kept")


def main():
    try:
        unit_test()
        record_test()
        if "unit" not in sys.argv[1:]:
            rt.setup_home()
            cli_test()
            captions_cli_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not rt.failures else "%d FAILED" % len(rt.failures)))
    return 1 if rt.failures else 0


if __name__ == "__main__":
    sys.exit(main())
