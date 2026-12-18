#!/usr/bin/python3
"""Tests read marks by meaning (design.md section 28): lib/flowmeaning.py, POST /api/tasks/<task>/read/meaning and
`flow record --meaning`, with the stand-in agent (tests/fake_agent.py) and a throwaway HOME:
python3 tests/meaning_test.py

The app asks whether rows whose words changed since they were read still mean the same; the engine keeps each verdict
on disk, asks one cheap pass about the rest in the background, and never asks about the same words twice.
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
import flowmeaning as fm  # noqa: E402

TMP = tempfile.mkdtemp(prefix="flow-meaning-")
HOME = os.path.join(TMP, "home")
BIN = os.path.join(TMP, "bin")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def pair(key, was, now, kind="behaviour"):
    return {"key": key, "kind": kind, "was": {"words": was}, "now": {"words": now}}


def lib_test():
    print("== lib/flowmeaning.py: pairs, the cache, and the pass's answer")
    folder = os.path.join(TMP, "lib", "marks")
    refused = []
    for body in (None, {"pairs": "x"}, {"pairs": [{"key": "zz", "was": {}, "now": {}}]},
                 {"pairs": [{"key": "a" * 16, "was": {"words": 3}, "now": {}}]},
                 {"pairs": [{"key": "a" * 16, "was": {"rules": "x"}, "now": {}}]},
                 {"pairs": [pair("%016x" % i, "a", "b") for i in range(fm.MAX_PAIRS + 1)]},
                 {"pairs": [pair("a" * 16, "x" * fm.MAX_PAIR, "y")]}):
        try:
            fm.pairs_of(body)
        except fm.MeaningError:
            refused.append(True)
    check(len(refused) == 7, "an ask that is not a list of pairs, a key that is not hex, words that are not text, too "
          "many pairs or one too long is refused")
    p = fm.pairs_of({"pairs": [dict(pair("a" * 16, "A shopper tries to create a coupon code", "A shopper tries to "
                                         "create a coupon"), kind="odd", now={"words": "x", "extra": 1, "rules": ["r"]})]})
    check(p == [{"key": "a" * 16, "kind": "behaviour", "was": {"words": "A shopper tries to create a coupon code"},
                 "now": {"words": "x", "rules": ["r"]}}],
          "a pair keeps only the words the check reads; a kind it does not know reads as a behaviour")

    one, two = pair("1" * 16, "Orders show newest first", "Newest orders come first"), \
        pair("2" * 16, "Refunds take a day", "Refunds take a week")
    known, pending = fm.ask(folder, fm.pairs_of({"pairs": [one, two]}))
    check(known == {} and pending == ["1" * 16, "2" * 16] and [w["key"] for w in fm.waiting(folder)] == pending,
          "pairs with no verdict wait for a pass, oldest first")
    given = fm.given(fm.waiting(folder))
    check(given == {"pairs": [{"id": "P1", "kind": "behaviour", "then": {"words": "Orders show newest first"},
                               "now": {"words": "Newest orders come first"}},
                              {"id": "P2", "kind": "behaviour", "then": {"words": "Refunds take a day"},
                               "now": {"words": "Refunds take a week"}}]},
          "the pass reads each pair by a short id, its words then and now")
    verdicts = fm.parse({"verdicts": [{"id": "P1", "same": True},
                                      {"id": "P2", "same": False, "change": "refunds   now take a week."},
                                      {"id": "P9", "same": True}]}, fm.waiting(folder))
    check(verdicts["1" * 16]["same"] is True and verdicts["2" * 16]["change"] == "Refunds now take a week"
          and len(verdicts) == 2, "the pass's verdicts are kept by pair key, its phrase tidied; an id it was not "
          "given is left out")
    left = fm.parse({"verdicts": [{"id": "P1", "same": False}]}, fm.waiting(folder))
    check(left["1" * 16].get("failed") and left["2" * 16].get("failed"),
          "a pair it left out, or said changed without saying how, is a failure")
    try:
        fm.parse({"nothing": 1}, fm.waiting(folder))
        bad = False
    except fm.MeaningError:
        bad = True
    check(bad, "an answer with no verdicts is an error")
    fm.keep(folder, verdicts)
    check(fm.waiting(folder) == [] and set(fm.cache(folder)) == {"1" * 16, "2" * 16},
          "kept verdicts leave the waiting list")
    known, pending = fm.ask(folder, fm.pairs_of({"pairs": [one, two]}))
    check(pending == [] and known["1" * 16]["same"] is True and known["2" * 16]["change"] == "Refunds now take a week",
          "the same words are never asked about twice: their verdict is answered")
    three = pair("3" * 16, "Coupons expire", "Coupons never expire")
    fm.keep(folder, fm.failed(fm.pairs_of({"pairs": [three]})))
    known, pending = fm.ask(folder, fm.pairs_of({"pairs": [three]}))
    check(known["3" * 16].get("failed") and pending == [],
          "a recent failure is answered as it is, so the app stops waiting and says what changed word by word")
    check(not fm.usable(fm.cache(folder)["3" * 16], time.time() + fm.RETRY + 1),
          "a failure is asked about again after a while")
    check(not fm.running(folder), "no pass is going before one starts")
    fm.started(folder, os.getpid())
    check(fm.running(folder) and not fm.running(folder, time.time() + fm.STALE_RUN + 1),
          "a pass is going while its process is alive, and taken as gone after a long while")
    fm.finished(folder, os.getpid() + 1)
    check(fm.running(folder), "only the pass that started takes its mark off")
    fm.finished(folder, os.getpid())
    check(not fm.running(folder), "and it does when it ends")

    # A walkthrough choice against its earlier answer (design.md "Answered once"): kind choice, keyed by the engine.
    was, now = {"words": "Big imports slow a shop", "answer": "Accept it"}, {"words": "A big import slows its shop"}
    key = fm.pair_key(was, now)
    check(key == fm.pair_key(dict(reversed(list(was.items()))), now) and len(key) == 32 and fm.KEY.match(key)
          and key != fm.pair_key(now, was), "a choice pair's key is the same for the same words, whatever their order")
    asked = fm.pairs_of({"pairs": [{"key": key, "kind": "choice", "was": was, "now": now}]})
    check(asked[0]["kind"] == "choice" and asked[0]["was"] == was, "the check takes a choice pair as one")
    got = fm.parse({"verdicts": [{"id": "P1", "same": False, "other": True},
                                 {"id": "P2", "same": False, "other": True}]},
                   asked + fm.pairs_of({"pairs": [pair("4" * 16, "Refunds", "Refunds later")]}))
    check(got[key] == {"same": False, "other": True, "at": got[key]["at"]} and got["4" * 16].get("failed"),
          "a choice may be another item altogether, with no phrase; a row read may not")


class Env:
    def __init__(self, name):
        self.repo, self.work, self.count = (os.path.join(TMP, name, d) for d in ("repo", "work", "count"))
        for d in (self.repo, self.count):
            os.makedirs(d)
        self.env = dict(os.environ, FLOW_CLAUDE_BIN=BIN + "/claude", FLOW_CODEX_BIN=BIN + "/codex",
                        FLOW_WORK_DIR=self.work, FLOW_STACK_BIN=BIN + "/flow-stack", FAKE_COUNTER_DIR=self.count,
                        FLOW_SETUP="0", PATH=BIN + ":" + os.environ["PATH"])

    def git(self, *a):
        return subprocess.run(["git"] + list(a), cwd=self.repo, capture_output=True, text=True, check=True).stdout

    def flow(self, *a):
        r = subprocess.run([FLOW] + list(a), cwd=self.repo, env=self.env, capture_output=True, text=True)
        if r.returncode:
            print("  unexpected exit %d from flow %s:\n%s" % (r.returncode, " ".join(a), r.stdout + r.stderr))
        return r

    def n(self, name):
        p = os.path.join(self.count, name)
        return int(open(p).read()) if os.path.exists(p) else 0


def setup():
    os.makedirs(BIN)
    os.makedirs(os.path.join(HOME, ".config", "flow", "repos", "repo", "stack"))
    open(os.path.join(HOME, ".gitconfig"), "w").write("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
    for var in ("FLOW_CONFIG_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_APP_TASK"):
        os.environ.pop(var, None)
    os.environ.update(HOME=HOME, XDG_CONFIG_HOME=os.path.join(HOME, ".config"),
                      XDG_CACHE_HOME=os.path.join(HOME, ".cache"), GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1",
                      FLOW_LINEAR_API="http://127.0.0.1:9/graphql")
    shutil.copy(os.path.join(HERE, "fixtures", "config.json"), os.path.join(HOME, ".config", "flow", "config.json"))
    open(os.path.join(HOME, ".config", "flow", "repos", "repo", "repo.json"), "w").write("{}\n")
    json.dump({"web_port_base": 8100, "database": {}}, open(os.path.join(HOME, ".config", "flow", "repos", "repo",
                                                                        "stack", "stack.json"), "w"))
    for name in ("claude", "codex", "gh", "flow-stack", "curl", "pbcopy", "chrome"):
        path = os.path.join(BIN, name)
        open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (os.path.join(HERE, "fake_agent.py"),
                                                                               name))
        os.chmod(path, 0o755)


def wait_for(cond, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.2)
    return cond()


def api_test():
    print("== POST /api/tasks/<task>/read/meaning: verdicts kept, the rest asked in the background, once")
    e = Env("api")
    e.git("init", "-q", "-b", "main")
    open(os.path.join(e.repo, "shop.js"), "w").write("orig\n")
    e.git("add", ".")
    e.git("commit", "-qm", "init")
    e.git("checkout", "-qb", "ABC-123")
    e.flow("plan", "ABC-123")
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env={k: e.env[k] for k in e.env if k.startswith(("FLOW_", "FAKE_", "PATH"))})
    folder = os.path.join(e.work, "ABC-123", "marks")
    stamp = api.stamp(api.task_dir("ABC-123"))
    same = pair("a1" * 8, "A shopper tries to create a coupon code", "A shopper tries to create a coupon")
    other = pair("b2" * 8, "Refunds take a day", "Refunds take a week", kind="decisions")
    code, out = api.route("POST", "/api/tasks/ABC-123/read/meaning", {}, {"pairs": [same, other]})
    check(code == 200 and out == {"meaning": {}, "pending": ["a1" * 8, "b2" * 8]},
          "pairs with no verdict are answered as waiting")
    check(wait_for(lambda: len(fm.cache(folder)) == 2 and not fm.running(folder)),
          "a pass in the background keeps a verdict for each")
    got = api.route("GET", "/api/tasks/ABC-123/read", {}, None)[1]
    check(got["meaning"]["a1" * 8]["same"] is True and got["meaning"]["b2" * 8]["same"] is False
          and got["meaning"]["b2" * 8]["change"].startswith("Says something new"),
          "the marks carry the verdicts: the same meaning, or what changed in a phrase")
    check(e.n("same-meaning") == 1, "one pass asked about both pairs at once")
    given = json.load(open(os.path.join(e.work, "ABC-123", "record-checks", "meaning.json")))
    check([p["kind"] for p in given["pairs"]] == ["behaviour", "decisions"] and "key" not in given["pairs"][0],
          "the pass reads each pair's words and where it is, not its key")
    log = [f for f in os.listdir(os.path.join(e.work, "ABC-123", "logs")) if f.startswith("app-meaning-")]
    check(len(log) == 1, "the background pass writes its own log")
    code, out = api.route("POST", "/api/tasks/ABC-123/read/meaning", {}, {"pairs": [same, other]})
    check(out["pending"] == [] and set(out["meaning"]) == {"a1" * 8, "b2" * 8} and e.n("same-meaning") == 1,
          "asked again, the same words are answered from what was kept: no second pass")
    check(api.stamp(api.task_dir("ABC-123")) != stamp,
          "verdicts change what the card's status is built from: the walkthrough's choices stand on them")
    check(api.route("GET", "/api/tasks/ABC-123/read", {}, None)[1]["marks"] == {}, "the marks themselves are untouched")

    # A walkthrough choice against the answer given in other words (design.md "Answered once"): the same route.
    was = {"words": "A big import slows the shop's other jobs", "answer": "Accept it"}
    choices = [{"key": fm.pair_key(was, {"words": w}), "kind": "choice", "was": was, "now": {"words": w}}
               for w in ("A big import slows down the shop's other jobs", "Coupons apply twice at checkout")]
    code, out = api.route("POST", "/api/tasks/ABC-123/read/meaning", {}, {"pairs": choices})
    check(code == 200 and sorted(out["pending"]) == sorted(c["key"] for c in choices), "choice pairs are asked as any")
    check(wait_for(lambda: all(c["key"] in fm.cache(folder) for c in choices) and not fm.running(folder)),
          "and judged in the background")
    got = api.route("GET", "/api/tasks/ABC-123/read", {}, None)[1]["meaning"]
    check(got[choices[0]["key"]]["same"] is True and got[choices[1]["key"]].get("other") is True
          and e.n("same-meaning") == 2,
          "a rewording carries; another item is said to be one, with no phrase (%s)" % got)

    e.env["FAKE_MEANING"] = "fail"
    api.env["FAKE_MEANING"] = "fail"
    broken = pair("c3" * 8, "Coupons expire", "Coupons never expire")
    api.route("POST", "/api/tasks/ABC-123/read/meaning", {}, {"pairs": [broken]})
    check(wait_for(lambda: ("c3" * 8) in fm.cache(folder) and not fm.running(folder)),
          "a pass that fails is over too")
    check(fm.cache(folder)["c3" * 8].get("failed") is True,
          "and keeps a failure, so the app says what changed word by word")
    out = api.route("POST", "/api/tasks/ABC-123/read/meaning", {}, {"pairs": [broken]})[1]
    check(out == {"meaning": {"c3" * 8: fm.cache(folder)["c3" * 8]}, "pending": []} and e.n("same-meaning") == 3,
          "a recent failure is not asked about again")
    try:
        api.route("POST", "/api/tasks/ABC-123/read/meaning", {}, {"pairs": [{"key": "nope"}]})
        refused = None
    except flowapi.ApiError as err:
        refused = err.code
    check(refused == 400, "an ask that is not pairs is a 400")

    # The command on its own: nothing waiting, nothing asked.
    r = subprocess.run([FLOW, "record", "--meaning", "--json"], cwd=e.repo, env=dict(e.env, FAKE_MEANING=""),
                       capture_output=True, text=True)
    check(r.returncode == 0 and json.loads(r.stdout.strip().splitlines()[-1]) == {"same": 0, "different": 0, "failed": 0}
          and e.n("same-meaning") == 3, "flow record --meaning with nothing waiting asks nothing")


try:
    lib_test()
    setup()
    api_test()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
