#!/usr/bin/python3
"""Tests the four questions in flow's output: python3 tests/behaviour_test.py

Every change is judged on how it behaves, looks, feels, and what its rules are. This checks that the walkthrough's
Rules and Feel parts are written and checked, that the Contract, Rules and Feel parts' JSON blocks reach
walkthrough.json (and never the page's text), that Feel waits for the test pass's timings and states, that findings
carry the question they threaten and their failure scenario, and that walkthroughs and reports from before all this
still read. Stand-in agents (tests/fake_agent.py) and a throwaway HOME, as in tests/run.py.
"""
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
FLOW = os.path.join(os.path.dirname(HERE), "bin", "flow")
TMP = tempfile.mkdtemp(prefix="flow-behaviour-tests-")
BIN = os.path.join(TMP, "bin")
HOME = os.path.join(TMP, "home")
os.makedirs(BIN)
os.makedirs(os.path.join(HOME, ".config", "flow"))
open(os.path.join(HOME, ".gitconfig"), "w").write("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
for var in ("FLOW_CONFIG_DIR", "GIT_DIR", "GIT_WORK_TREE"):
    os.environ.pop(var, None)
os.environ.update(HOME=HOME, XDG_CONFIG_HOME=os.path.join(HOME, ".config"), XDG_CACHE_HOME=os.path.join(HOME, ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1", FLOW_LINEAR_API="http://127.0.0.1:9/graphql")
shutil.copy(os.path.join(HERE, "fixtures", "config.json"), os.path.join(HOME, ".config", "flow", "config.json"))
# The test repository is a folder named "repo", so this stack profile is its: a worktree with docker-compose.dev.yml
# runs in a slot, and the end-to-end pass runs there. `flow stack` itself is a stand-in.
PROFILE = os.path.join(HOME, ".config", "flow", "repos", "repo")
os.makedirs(os.path.join(PROFILE, "stack"))
open(os.path.join(PROFILE, "repo.json"), "w").write("{}\n")
json.dump({"web_port_base": 8100, "database": {}, "checkout_markers": ["docker-compose.dev.yml"],
           "login_file": "test-login", "restart_on_checkout": ["backend"]},
          open(os.path.join(PROFILE, "stack", "stack.json"), "w"))
for name in ("claude", "codex", "gh", "flow-stack", "curl", "pbcopy", "chrome"):
    path = os.path.join(BIN, name)
    open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (os.path.join(HERE, "fake_agent.py"), name))
    os.chmod(path, 0o755)
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class Env:
    def __init__(self, name):
        self.repo, self.work, self.count = (os.path.join(TMP, name, d) for d in ("repo", "work", "count"))
        for d in (self.repo, self.count):
            os.makedirs(d)
        self.env = dict(os.environ, FLOW_CLAUDE_BIN=BIN + "/claude", FLOW_CODEX_BIN=BIN + "/codex", FLOW_WORK_DIR=self.work,
                        FLOW_STACK_BIN=BIN + "/flow-stack", FAKE_COUNTER_DIR=self.count,
                        FLOW_SETUP="0", PATH=BIN + ":" + os.environ["PATH"])
        self.bin = FLOW

    def git(self, *a):
        return subprocess.run(["git"] + list(a), cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()

    def commit(self, msg):
        self.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", msg)

    def flow(self, *a, env=None, expect=0):
        r = subprocess.run([self.bin] + list(a), cwd=self.repo, env=dict(self.env, **(env or {})), capture_output=True,
                           text=True)
        if expect is not None and r.returncode != expect:
            print("  unexpected exit %d from flow %s:\n%s" % (r.returncode, " ".join(a), r.stdout + r.stderr))
        return r.stdout + r.stderr

    def n(self, name):
        p = os.path.join(self.count, name)
        return int(open(p).read()) if os.path.exists(p) else 0


def load_flow():
    loader = importlib.machinery.SourceFileLoader("flow_under_test", FLOW)
    spec = importlib.util.spec_from_loader("flow_under_test", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def review_with_test_pass(name):
    e = Env(name)
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    return e


def walkthrough_test():
    print("== the walkthrough answers the four questions: Rules and Feel, and the parts' JSON blocks")
    e = review_with_test_pass("walkthrough")
    task = e.work + "/review-feature"
    out = e.flow("review", "--no-triage")
    record = json.load(open(task + "/walkthrough.json")) if os.path.exists(task + "/walkthrough.json") else {}
    sections = {c["id"]: c for c in record.get("sections", [])}
    check(list(sections) == ["surface", "flows", "rules", "underneath", "feel", "risk", "raise"]
          and sections["rules"]["title"] == "Rules" and sections["feel"]["title"] == "Feel",
          "the walkthrough has a Rules and a Feel part beside the Contract, Under the hood, Risks and Worth raising")
    check(all("```json" not in sections[k]["md"] for k in sections)
          and sections["rules"]["md"] == "### About rules\n\nThe rules section.\n"
          and sections["feel"]["md"] == "### About feel\n\nThe feel section.\n"
          and "```json" in sections["rules"]["raw"],
          "the JSON block a part ends with never reaches the page's text, and the part's own text keeps it")
    rules, feel, surface = (sections[k].get("data") or {} for k in ("rules", "feel", "surface"))
    check(rules.get("rules", [{}])[0].get("before") == "NaN" and rules["rules"][0]["evidence"]["scenarios"] == ["T2"],
          "Rules' block is the part's data: each rule with kind, statement, before, after, and evidence")
    check(feel.get("states", [{}])[0].get("scenario") == "T2" and "waits" not in feel
          and surface.get("contracts", [{}])[0].get("before", {}).get("response") == "NaN"
          and surface["inventory"][0]["surface"] == "Average page",
          "Feel's and the Contract's blocks are data too: states and words, the inventory, contracts before and after")
    check("shots" not in (surface.get("screens") or [{}])[0] and "![" not in sections["surface"]["md"]
          and e.n("doc-gone") == 0,
          "no agent places screenshots in the parts: the Behaviour page shows each test's own")
    flows = sections["flows"].get("data") or {}
    check(flows.get("journeys", [{}])[0].get("id") == "J1" and flows["decisions"][0]["about"] == ["J1"]
          and all(sections[k]["data"] is None for k in ("risk", "raise")),
          "Under the hood's block names each journey and design choice, and parts without a block have no data")
    check([x["id"] for x in surface["inventory"] + surface["screens"] + surface["contracts"]] == ["I1", "S1", "C1"]
          and rules["rules"][0]["id"] == "R1" and [x["id"] for x in feel["states"] + feel["copy"]]
          == ["FS1", "FC1"] and rules["rules"][0]["criteria"] == ["A1"],
          "every item in the blocks has its stable id, and names the plan criteria it delivers")
    check(sections["rules"]["check"] and sections["feel"]["check"]
          and {"rules", "feel"} <= set(open(e.count + "/doc-check-keys").read().split()),
          "Codex checks Rules and Feel against the code, like every other part")
    prompt = open(e.count + "/doc-feel-prompt").read() if os.path.exists(e.count + "/doc-feel-prompt") else ""
    check(e.n("doc-feel") == 1 and task + "/test-record.json" in prompt and task + "/test-videos" in prompt
          and e.n("doc-rules") == 1,
          "Feel is written once, after the test pass, from its report and videos")
    tests = {s["id"]: s for s in record.get("tests", [])}
    check(tests.get("T1", {}).get("steps") == [{"name": "open the average page", "ms": 820},
                                                {"name": "show the average", "ms": 2410}]
          and tests["T1"]["states_seen"] == ["loading", "success"] and tests["T2"]["steps"][0]["ms"] is None,
          "each test scenario's step timings and the states it met reach the walkthrough's data")
    check(not os.path.exists(task + "/walkthrough.html"), "Flow writes no page of its own: the app shows the walkthrough")
    e.flow("doc")
    check(e.n("doc-feel") == 1 and e.n("doc-rules") == 1, "a rerun on the same code and test pass keeps every part")
    tests_before = e.n("test")
    e.flow("test", env={"FAKE_T2": "fail"}, expect=None)
    e.flow("doc")
    check(e.n("test") == tests_before + 1 and e.n("doc-feel") == 2 and e.n("doc-rules") == 1,
          "a test pass with a different outcome on the same code writes Feel again, and only Feel")
    check("An earlier walkthrough of this change" in open(e.count + "/doc-feel-prompt").read()
          and task + "/walkthrough.json" in open(e.count + "/doc-feel-prompt").read()
          and "An earlier walkthrough" not in prompt,
          "a part written again is pointed at the earlier walkthrough, so its items keep their ids")

    b = Env("no-test")
    b.env["FAKE_PR_BRANCH"] = "feature"
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("a\n")
    b.git("add", ".")
    b.commit("init")
    b.git("checkout", "-qb", "feature")
    open(b.repo + "/calc.js", "w").write("A\n")
    b.commit("change")
    b.flow("review", "--no-triage", "--no-test")
    record = json.load(open(b.work + "/review-feature/walkthrough.json"))
    sections = {c["id"]: c for c in record["sections"]}
    check(b.n("doc-feel") == 0 and sections["feel"]["md"] == "" and sections["feel"]["data"] is None
          and sections["rules"]["md"],
          "without a test pass there is no Feel part, and Rules is written all the same")


def walkthrough_skill_test():
    print("== a change to the walkthrough skill rewrites the parts it is about on the next `flow doc`, and only those")
    # A copy of flow whose walkthrough skill the test can edit: flow finds its skills beside its own bin folder.
    root, src = Path(TMP) / "install", Path(FLOW).resolve().parent.parent
    shutil.copytree(src / "bin", root / "bin")
    (root / "skills").mkdir()
    for d in (src / "skills").iterdir():
        if d.name == "walkthrough-doc":
            shutil.copytree(d, root / "skills" / d.name)
        else:
            os.symlink(d, root / "skills" / d.name)
    for name in ("lib", "shared", "hooks", "browser", "scripts", "examples", "config.defaults.json",
                 "config.example.json", "REFERENCE.md", "STACK.md"):
        if (src / name).exists():
            os.symlink(src / name, root / name)
    skill = root / "skills" / "walkthrough-doc" / "SKILL.md"

    def edit(section, line):
        text = skill.read_text()
        at = text.index("\n## %s\n" % section) + len("\n## %s\n" % section)
        skill.write_text(text[:at] + "\n" + line + "\n" + text[at:])

    e = review_with_test_pass("skill-change")
    e.bin = str(root / "bin" / "flow")
    e.flow("review", "--no-triage")
    parts = ("outline", "surface", "flows", "rules", "feel", "chapter")
    first = {k: e.n("doc-" + k) for k in parts}
    check(all(n == 1 for n in first.values()), "the review writes every part once: %s" % first)
    e.flow("doc")
    check({k: e.n("doc-" + k) for k in parts} == first, "a rerun with the skill unchanged keeps every part")
    edit("Rules", "Name the rule's subject first.")
    e.flow("doc")
    after = {k: e.n("doc-" + k) for k in parts}
    check(after == dict(first, rules=2), "a change to the skill's Rules section rewrites Rules, and only Rules: %s" % after)
    # The existing-users guidance, deep in the section: still the Contract part's own instructions.
    text = skill.read_text()
    row = "after checking each of those."
    assert text.count(row) == 1
    skill.write_text(text.replace(row, row + " Name who meets each row."))
    e.flow("doc")
    after = {k: e.n("doc-" + k) for k in parts}
    check(after == dict(first, rules=2, surface=2),
          "a change to the Client surface section, existing-users rows included, rewrites the Contract part only: %s" % after)
    underneath = e.n("doc-underneath")
    edit("What changed underneath", "Name every index.")
    e.flow("doc")
    check({k: e.n("doc-" + k) for k in parts} == after and e.n("doc-underneath") == underneath + 1,
          "a change to the What changed underneath section rewrites that part only")
    edit("Feel", "Say which states a person notices.")
    e.flow("doc")
    check({k: e.n("doc-" + k) for k in parts} == dict(after, feel=2),
          "a change to the Feel section rewrites Feel on the same test pass")
    edit("How to write it", "Write for someone who has not read the code.")
    e.flow("doc")
    now = {k: e.n("doc-" + k) for k in parts}
    check(now == {"outline": 1, "surface": 3, "flows": 2, "rules": 3, "feel": 3, "chapter": 2} and e.n("doc-gone") == 0,
          "a change to the sections every part follows rewrites every part, and keeps the outline: %s" % now)
    edit("Check", "Check every number.")
    e.flow("doc")
    check({k: e.n("doc-" + k) for k in parts} == now, "a change to a section no part is written from rewrites nothing")


def underneath_test():
    print("== What changed underneath: the database and API routes from the diff, or an explicit none")
    e = review_with_test_pass("underneath")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage")
    sections = {c["id"]: c for c in json.load(open(task + "/walkthrough.json"))["sections"]}
    none = sections["underneath"]
    check(none["title"] == "What changed underneath" and none["md"] == "### About underneath\n\nThe underneath section.\n"
          and none["data"]["summary"] == "Nothing underneath changes"
          and all(none["data"][k] == [] for k in ("schema", "migrations", "backfills", "json_keys", "routes", "also")),
          "a change with nothing underneath still has the part, with every list empty, so the app can say so")
    check("underneath" in open(e.count + "/doc-check-keys").read().split(),
          "Codex checks What changed underneath against the code, like every other part")

    f = review_with_test_pass("underneath-full")
    f.env["FAKE_UNDERNEATH"] = "1"
    task = f.work + "/review-feature"
    f.flow("review", "--no-triage")
    walk = json.load(open(task + "/walkthrough.json"))
    data = {c["id"]: c for c in walk["sections"]}["underneath"]["data"]
    check([x["id"] for k in ("schema", "migrations", "backfills", "routes", "also") for x in data[k]]
          == ["D1", "M1", "B1", "P1", "X1"] and data["schema"][0]["after"] == "numeric not null default 0"
          and data["migrations"][0]["reversible"] is True and data["routes"][0]["contract"] == "C1"
          and "```json" not in {c["id"]: c for c in walk["sections"]}["underneath"]["md"],
          "the part's block is parsed: each schema change before and after, each migration and whether it reverses, "
          "each route with its contract, each with its id")
    items = {i["key"]: i for i in walk.get("items") or []}
    check(items.get("underneath:M1", {}).get("title") == "0042_empty_average.sql"
          and items.get("underneath:P1", {}).get("title") == "/api/average"
          and items.get("underneath:B1", {}).get("title") == "sets empty_value on every average",
          "every row underneath is an item the app can ask about: %s" % sorted(items))

    # The record: each row is a facet of the criteria it delivers; a route takes its contract's criteria.
    sys.path.insert(0, str(Path(FLOW).resolve().parent.parent / "lib"))
    import flowrecord
    for c in walk["sections"]:
        if c["id"] == "surface":
            c["data"]["contracts"][0]["criteria"] = ["A1"]
    status = {"plan": {"criteria": [{"id": "A1", "text": "The average of an empty list is 0.", "question": "rules"}]}}
    out = {b["id"]: b for b in flowrecord.build_behaviours(task, status, walk)}
    check(out["D1"]["shows"] == ["A1"] and out["M1"]["shows"] == ["A1"] and out["P1"]["shows"] == ["A1"]
          and out["D1"]["kind"] == "schema" and out["M1"]["statement"] == "Migration 0042_empty_average.sql, reversible"
          and out["P1"]["statement"] == "Changed route GET /api/average"
          and {"D1", "M1", "P1"} <= set(out["A1"]["facets"]),
          "each schema change, migration and route is a facet of the criterion it delivers: %s" % out["A1"]["facets"])
    check("B1" not in out and "X1" not in out,
          "a row underneath that delivers no criterion is shown in its section, never counted as a behaviour")


def findings_test():
    print("== findings name the question they threaten, and their failure scenario")
    e = review_with_test_pass("findings")
    fold = {"SEC-1": {"question": "rules", "failure_scenario": "A member reads another project's numbers."},
            "CON-1": {"question": "nonsense"}}
    e.flow("review", "--no-triage", "--no-doc", env={"FAKE_T2": "fail", "FAKE_CONFIRM_FOLD": json.dumps(fold)})
    snap = json.loads(e.flow("status", "--json"))
    found = {f["id"]: f for group in ("open", "folded", "stale") for f in (snap.get("findings") or {}).get(group) or []}
    check(found.get("SEC-1", {}).get("question") == "rules"
          and found["SEC-1"]["failure_scenario"] == "A member reads another project's numbers.",
          "a confirmed finding carries the question and the failure scenario the confirmation verified")
    check("question" not in found.get("CON-1", {"question": 1}) and "failure_scenario" not in found["CON-1"],
          "a question outside the four is dropped, and an older finding without them reads as before")
    test = [f for f in found.values() if f.get("review") == "test"]
    check(test and test[0]["question"] == "behaves" and "returned NaN" in test[0]["failure_scenario"],
          "a failing end-to-end scenario threatens how the system behaves, and says what was seen")


def plan_test():
    print("== the plan is grouped by the four questions, with criteria ids the test pass proves")
    e = Env("plan")
    e.env.update(FAKE_AUTOFIX="none", FAKE_PLAN_QUESTIONS="1")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", "calc.js")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-1")
    e.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes"})
    plan = json.loads(e.flow("status", "--json"))["plan"]
    check(plan["criteria"] == [{"id": "A1", "text": "The average of an empty list is 0.", "question": "rules"},
                               {"id": "A2", "text": "Other averages are unchanged.", "question": "behaves"}]
          and plan["acceptance_criteria"] == ["The average of an empty list is 0.", "Other averages are unchanged."],
          "each acceptance criterion has its id and question, and the plain list reads as before")
    check(plan["questions"]["rules"] == {"intended": "The average of no numbers is 0, not NaN.", "criteria": ["A1"],
                                         "scenarios": ["T2"]}
          and plan["questions"]["looks"]["criteria"] == [] and plan["questions"]["behaves"]["scenarios"] == ["T1"]
          and [s.get("proves") for s in plan["scenarios"]] == [["A2"], ["A1"]],
          "the plan states its intended answer to each question, with the criteria and scenarios under it")
    e.flow("approve")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.flow("run", expect=None)
    snap = json.loads(e.flow("status", "--json"))
    scenarios = {s["id"]: s for s in (snap.get("test") or {}).get("scenarios") or []}
    record = json.load(open(e.work + "/TEST-1/walkthrough.json")) if os.path.exists(e.work + "/TEST-1/walkthrough.json") else {}
    tests = {s["id"]: s for s in record.get("tests") or []}
    check(scenarios.get("T2", {}).get("proves") == ["A1"] and scenarios["T2"]["question"] == "rules"
          and scenarios["T1"]["steps"][1]["ms"] == 2410 and tests.get("T2", {}).get("proves") == ["A1"],
          "each test scenario proves the plan's criteria, taken from the plan when the report leaves them out")


def free_port():
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def api_call(base, token, path, method="GET", body=None):
    import urllib.error
    import urllib.request
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + token}
    req = urllib.request.Request(base + path, method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else (b"" if method == "POST" else None))
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            raw = r.read().decode()
            code = r.status
    except urllib.error.HTTPError as e:
        raw, code = e.read().decode(), e.code
    try:
        return code, json.loads(raw or "null")
    except ValueError:
        return code, [json.loads(line) for line in raw.splitlines() if line.strip().startswith("{")]


def before_shots_test():
    print("== a screen's words changed: the test pass's before shots on the base commit reach the walkthrough")
    e = review_with_test_pass("before-shots")
    e.env["FAKE_BEFORE_SHOTS"] = "1"
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage")
    prompt = open(e.count + "/test-last-prompt").read() if os.path.exists(e.count + "/test-last-prompt") else ""
    base = e.git("merge-base", "HEAD", "main")
    check(base and "Before shots" not in prompt and "worktree add --detach" not in prompt,
          "the test pass never starts the base commit's app beside the change's: one app of a card at a time")
    record = json.load(open(task + "/walkthrough.json")) if os.path.exists(task + "/walkthrough.json") else {}
    tests = {s["id"]: s for s in record.get("tests", [])}
    check(tests.get("T1", {}).get("before_screenshots") == ["test-shots/T1-1-before-default.png"]
          and "before_screenshots" not in tests.get("T2", {}),
          "a scenario's before shots reach the walkthrough's data, only the ones that exist")


def items_listing_test():
    print("== walkthrough.json names every item by its key, so the app never numbers them itself")
    e = review_with_test_pass("items-listing")
    e.env["FAKE_DOC_ITEMS"] = "1"
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    record = json.load(open(task + "/walkthrough.json")) if os.path.exists(task + "/walkthrough.json") else {}
    items = record.get("items") or []
    flowitems = load_flow().items()
    keys = [i["key"] for i in items]
    check(keys[:4] == ["raise:1", "raise:2", "disputed:G1:1", "disputed:G1:2"] and "rules:R1" in keys
          and items == flowitems.listing(record),
          "Worth raising's points, each Disputed note, and the JSON blocks' items are listed with their keys")
    check(all(flowitems.resolve(record, i["key"])["title"] == i["title"] for i in items)
          and items[0]["title"] == "Breaks existing clients:" and "Nothing else here" in items[1]["quote"],
          "each key names the same item the comment and thread routes find")
    # The app's contract test (app/tests/unit/items-contract.test.ts) maps this walkthrough as the view does.
    if os.environ.get("FLOW_APP_WALKTHROUGH_OUT") and record:
        shutil.copy(task + "/walkthrough.json", os.environ["FLOW_APP_WALKTHROUGH_OUT"])


def tested_since_test():
    print("== a test pass after the walkthrough was built leaves it stale, so what it says about testing can't pass as current")
    e = review_with_test_pass("tested-since")
    e.flow("review", "--no-triage", "--no-test")
    fresh = lambda: (json.loads(e.flow("status", "--json")).get("walkthrough") or {}).get("fresh")
    check(fresh() is True, "a walkthrough built for the code as it is is current")
    time.sleep(1.1)
    wrote = lambda: {k: e.n(k) for k in ("doc-feel", "doc-rules")}  # noqa: E731
    before = wrote()
    e.flow("test")
    check(fresh() is True and wrote() == {"doc-feel": before["doc-feel"] + 1, "doc-rules": before["doc-rules"]},
          "a test pass run by itself writes again what the walkthrough says from test results, and only that, so it "
          "is current (%r)" % wrote())
    # A pass whose results never reached the walkthrough (another command was writing it): out of date until it is
    # built again.
    task = e.work + "/review-feature"
    record = json.load(open(task + "/test-record.json"))
    for x in record["scenarios"][:1]:
        x["result"] = "fail" if x.get("result") == "pass" else "pass"
    json.dump(record, open(task + "/test-record.json", "w"))
    state = json.load(open(task + "/state.json"))
    state["stages"]["test"]["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() + 60))
    json.dump(state, open(task + "/state.json", "w"))
    check(fresh() is False, "a test pass whose results the walkthrough does not have leaves it stale, with the code unchanged")
    status = json.loads(e.flow("status", "--json"))
    checks = [x for x in (status.get("record") or {}).get("evidence") or [] if x.get("kind") == "codex"]
    check(status["walkthrough"]["code_fresh"] is True and checks and all(x["fresh"] for x in checks),
          "but what checked the code stays current: Codex's checks of the page are not out of date (%s)"
          % [(x["id"], x["fresh"]) for x in checks])
    e.flow("doc")
    check(fresh() is True, "building the walkthrough again, with the new test report, makes it current")


def commits_since_test():
    print("== status counts the commits made since the walkthrough was built, so the page can say how far behind it is")
    e = review_with_test_pass("commits-since")
    e.flow("review", "--no-triage", "--no-test")
    view = lambda: json.loads(e.flow("status", "--json")).get("walkthrough") or {}
    record = json.load(open(e.work + "/review-feature/walkthrough.json"))
    check(list(record.get("heads", {}).values()) == [e.git("rev-parse", "HEAD")],
          "walkthrough.json records the commit the walkthrough was built at")
    check(view().get("commits_since") == 0 and view().get("repos_commits_since") is None,
          "a walkthrough built for the latest commit is no commits behind, and a card in one repository has no per-repository count")
    for n in (1, 2):
        open(e.repo + "/calc.js", "a").write("%d\n" % n)
        e.commit("more %d" % n)
    check(view().get("commits_since") == 2 and view().get("fresh") is False, "two commits later it is two behind")
    del record["heads"]
    open(e.work + "/review-feature/walkthrough.json", "w").write(json.dumps(record))
    check(view().get("commits_since") is None, "a walkthrough built before it recorded its commits has no count")
    flow = load_flow()
    check(flow.commits_since(e.repo, "0" * 40) is None and flow.commits_since(e.repo, e.git("rev-parse", "HEAD~2")) == 2,
          "a commit that is gone gives no count rather than a wrong one")
    # A card across two repositories: each one's count, and their sum.
    other = Env("commits-since-api")
    other.git("init", "-q", "-b", "main")
    open(other.repo + "/api.js", "w").write("a\n")
    other.git("add", ".")
    other.commit("init")
    folder = os.path.join(TMP, "commits-since-card")
    os.makedirs(folder)

    class Card:
        dir, kind = Path(folder), "build"
        state = {"worktree": e.repo, "linked": [{"name": "api", "worktree": other.repo}], "stages": {}}
        p = lambda self, name: Path(folder) / name
        diff_hash = lambda self: "d"
    card = Card()
    heads = flow.walkthrough_heads(card)
    open(folder + "/walkthrough.json", "w").write(json.dumps({"diff": "d", "heads": heads}))
    open(other.repo + "/api.js", "a").write("b\n")
    other.commit("more")
    view = flow.walkthrough_view(card)
    check(list(heads) == [flow.card_worktrees(card)[0][0], "api"] and view["commits_since"] == 1
          and view["repos_commits_since"] == {flow.card_worktrees(card)[0][0]: 0, "api": 1},
          "on a card across repositories, each repository's commits since are counted, and summed")


def items_api_test():
    print("== the Behaviour view's actions: rewrite the walkthrough, comment on an item, talk it through, read code")
    e = review_with_test_pass("items-api")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    record = json.load(open(task + "/walkthrough.json"))
    raise_md = "- **Breaks existing clients:** the empty average changed. Ask: intended? `calc.js:2`\n"
    for c in record["sections"]:
        if c["id"] == "raise":
            c["md"] = raise_md
        if c["id"] == "rules":
            c["md"] += "\nThe average of nothing is 0.\n\n> **Disputed:** Codex says it is NaN. Claude: it is 0.\n"
    record.pop("items", None)
    json.dump(record, open(task + "/walkthrough.json", "w"))
    machine = os.path.join(HOME, ".config", "flow", "machine.json")
    port = free_port()
    json.dump({"home_port": port}, open(machine, "w"))
    try:
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        base, token = "http://127.0.0.1:%d" % port, started["token"]
        api = lambda path, method="GET", body=None: api_call(base, token, path, method, body)
        t = "/api/tasks/review-feature"

        code, out = api(t + "/walkthrough")
        check(code == 200 and [i["key"] for i in out["data"]["items"] if i["kind"] != "item"] == ["raise:1", "disputed:rules:1"],
              "a walkthrough written before its items had keys gets them from the walkthrough route")
        code, out = api(t + "/file?path=calc.js")
        check(code == 200 and out["text"] == "a\nB\n" and out["rev"] == "HEAD" and len(out["commit"]) == 40,
              "the file route reads a file of the task's worktree at its HEAD")
        code, out = api(t + "/file?path=calc.js&rev=HEAD~1")
        bad = [api(t + "/file?path=" + p)[0] for p in ("../state.json", "/etc/hosts", "nosuch.js")]
        check(code == 200 and out["text"] == "a\nb\n" and bad == [400, 400, 404]
              and api(t + "/file?path=calc.js&rev=--all")[0] == 400,
              "any commit, and only files inside the worktree, at a real commit")

        code, out = api(t + "/comment-drafts", "POST", {"about": "rules:R1", "text": "Is 0 right for no numbers?"})
        notes = open(task + "/discuss-notes.md").read()
        check(code == 201 and out["anchor"] == {"file": "calc.js", "line": 1, "exact": True, "how": "reference"}
              and out["point"]["decision"] == "comment" and out["point"]["about"] == "rules:R1"
              and out["draft"]["body"] == "Is 0 right for no numbers?" and out["draft"]["ids"] == [out["point"]["id"]]
              and e.n("doc-anchor") == 0 and '"about": "rules:R1"' in notes,
              "a comment on a rule is anchored by the rule's own reference, kept as a discussion point, and drafted")
        snap = json.loads(e.flow("status", "--json"))
        drafts = snap["comments"]["drafts"]
        check([(d["file"], d["line"], d["body"]) for d in drafts] == [("calc.js", 1, "Is 0 right for no numbers?")],
              "the draft is in the review's comment drafts, where the Comments tab and flow comments read them")
        code, out = api(t + "/comment-drafts", "POST", {"about": {"quote": "The flows section."}})
        check(code == 201 and out["anchor"] == {"file": "calc.js", "line": 2, "exact": True, "how": "agent"}
              and out["draft"] is None and e.n("doc-anchor") == 1
              and "The flows section." in open(e.count + "/doc-anchor-prompt").read()
              and out["point"]["id"] in json.loads(e.flow("status", "--json"))["comments"]["to_draft"],
              "a passage without a reference is anchored by an agent, and without text it waits to be drafted")
        json.dump({"file": None, "line": None}, open(e.count + "/anchor.json", "w"))
        code, out = api(t + "/comment-drafts", "POST", {"about": {"quote": "The risk section."}})
        os.remove(e.count + "/anchor.json")
        check(code == 201 and out["anchor"] == {"file": None, "line": None, "exact": False, "how": "none"}
              and out["point"].get("file") is None,
              "a passage nothing in the diff is about becomes a comment on the PR as a whole")
        code1, out1 = api(t + "/comment-drafts", "POST", {"about": "raise:7"})
        code2, out2 = api(t + "/comment-drafts", "POST", {})
        check(code1 == 404 and "no point 7" in out1["error"] and code2 == 400, "an item that is not there is refused")

        # The browser pane's "Comment on this screen": a screenshot, the page's path, and the user's words.
        import urllib.request
        png = b"\x89PNG\r\n\x1a\n" + b"\0" * 64
        req = urllib.request.Request(base + t + "/attachments", data=png, method="POST", headers={
            "Authorization": "Bearer " + token, "X-Filename": "screen.png", "Content-Type": "image/png"})
        shot = json.loads(urllib.request.urlopen(req, timeout=30).read())
        code, out = api(t + "/comment-drafts", "POST", {"screenshot": shot["id"], "path": "/settings/members",
                                                        "text": "The members list jumps when it loads."})
        drafts_md = open(task + "/review-comments.md").read()
        check(code == 201 and out["anchor"]["how"] == "agent" and out["anchor"]["file"] == "calc.js"
              and out["point"]["page"] == "/settings/members" and out["point"]["screenshot"]["id"] == shot["id"]
              and out["draft"]["screenshot"]["id"] == shot["id"] and out["draft"]["page"] == "/settings/members"
              and "/settings/members" in open(e.count + "/doc-anchor-prompt").read()
              and "![Screenshot of /settings/members](%s)" % out["draft"]["screenshot"]["file"] in drafts_md,
              "a comment on a screen of the app is anchored like a passage, and its draft keeps the screenshot")
        bad = [api(t + "/comment-drafts", "POST", b)[0] for b in (
            {"screenshot": shot["id"], "path": "/x"}, {"screenshot": "nosuch.png", "text": "x"}, {"path": 7, "text": "x"})]
        check(bad == [400, 404, 400], "a screen comment needs its text, a real screenshot, and a page path")

        # A finding of the reviewer's own with a picture of what they saw: kept with it, and removable until posted.
        code, out = api(t + "/comment-drafts", "POST", {"own": True, "text": "The total stays grey after saving.",
                                                        "pictures": [shot["id"]]})
        point = out.get("point") or {}
        check(code == 201 and [x["id"] for x in point.get("pictures") or []] == [shot["id"]] and point.get("source") == "own",
              "a finding of your own takes pictures by their attachment ids (%s %r)" % (code, out))
        bad = [api(t + "/comment-drafts", "POST", b)[0] for b in (
            {"own": True, "text": "x", "pictures": "nope"}, {"own": True, "text": "x", "pictures": ["nosuch.png"]},
            {"about": "raise:1", "pictures": [shot["id"]]})]
        check(bad == [400, 400, 400], "pictures are a list of real pictures, on a finding of your own (%r)" % bad)
        gone = "/comment-drafts/%s/pictures/%s" % (point.get("id"), shot["id"])
        code, out = api(t + gone, "DELETE")
        left = [p_ for p_ in json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/discuss-notes.md").read(), re.S)[-1])["points"]
                if p_["id"] == point.get("id")]
        check(code == 200 and out == {"dropped": shot["id"], "point": point.get("id")} and left and "pictures" not in left[0],
              "DELETE takes a picture off the finding (%s %r)" % (code, out))
        check(api(t + gone, "DELETE")[0] == 404 and api(t + "/comment-drafts/D99/pictures/x.png", "DELETE")[0] == 404
              and api(t + "/comment-drafts/..%2F/pictures/x", "DELETE")[0] == 404,
              "a picture that is not there is not found")

        code, lines = api(t + "/threads/raise:1/turn", "POST", {"message": "Is this worth it?"})
        prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[-1])["prompt"]
        result = [x for x in lines if isinstance(x, dict) and x.get("event") == "result"]
        check(code == 200 and "Walkthrough thread" in prompt and "Breaks existing clients" in prompt and "calc.js:2" in prompt
              and "offers to keep it on the card's record" in prompt and "\"Decision:\"" not in prompt
              and result and result[-1]["item"]["key"] == "raise:1",
              "a raised point has its own thread, which knows the point, and what it settles is said plainly for Flow "
              "to offer to keep, never as a line of a set form")
        code, out = api(t + "/threads/raise:1")
        check(code == 200 and out["thread"]["key"] == "raise:1" and out["thread"]["turns"] == 1,
              "the point's thread is kept under its key")
        code, lines = api(t + "/threads/disputed:rules:1/turn", "POST", {"message": "Who is right?"})
        prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[-1])["prompt"]
        check(code == 200 and "Codex says it is NaN" in prompt and "The average of nothing is 0." in prompt,
              "a disputed claim has its own thread, with the claim and the dispute")

        # Ask about this on a decision or a piece of evidence: its own thread, under the record's uid.
        from urllib.parse import quote
        rec = json.loads(e.flow("status", "--json"))["record"]
        ent = (rec.get("evidence") or []) + (rec.get("decisions") or [])
        uid = "review-feature/" + ent[0]["id"]
        code, lines = api(t + "/threads/%s/turn" % quote(uid, safe=""), "POST", {"message": "What exactly does this show?"})
        prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[-1])["prompt"]
        result = [x for x in lines if isinstance(x, dict) and x.get("event") == "result"]
        check(code == 200 and "Record thread" in prompt and ent[0]["id"] in prompt and "someone else's PR" in prompt
              and "Nothing goes to GitHub" in prompt and "explain it simply, or say they don't get it" in prompt
              and result and result[-1]["entity"]["id"] == ent[0]["id"],
              "a decision or piece of evidence has its own thread under its uid, which knows it and posts nothing")
        threads = json.loads(e.flow("status", "--json"))["threads"]
        check(threads.get(uid) == 1 and threads.get("raise:1") == 1 and threads.get("disputed:rules:1") == 1,
              "the status counts each thread's turns, for the replies on its row (%r)" % threads)
        code, lines = api(t + "/threads/%s/turn" % quote("review-feature/nosuch:9", safe=""), "POST", {"message": "?"})
        check("no decision or evidence nosuch:9" in json.dumps(lines), "an id the record does not hold has no thread: flow says so")

        # A passage highlighted anywhere on the card: its own thread, `ask:<hash>`, whose first message quotes it.
        first = "About this passage (Evidence):\n\n> 5 of 10 proven\n\nWhat does proven mean here?"
        code, lines = api(t + "/threads/ask%3Ak3x9q2mz/turn", "POST", {"message": first})
        prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[-1])["prompt"]
        result = [x for x in lines if isinstance(x, dict) and x.get("event") == "result"]
        check(code == 200 and "Passage thread" in prompt and "> 5 of 10 proven" in prompt and "someone else's PR" in prompt
              and result and result[-1].get("passage") is True,
              "a highlighted passage has its own thread, which reads the quote and posts nothing")
        st = json.loads(e.flow("status", "--json"))
        check(st["threads"].get("ask:k3x9q2mz") == 1 and st["passages"] == {"ask:k3x9q2mz": first},
              "the status lists the passage threads with their first message, for the markers (%r)" % st.get("passages"))
        code, lines = api(t + "/threads/ask%3Ak3x9q2mz/turn", "POST", {"message": "And the out of date ones?"})
        check(json.loads(e.flow("status", "--json"))["passages"] == {"ask:k3x9q2mz": first},
              "a later turn keeps the passage the thread opened on")

        open(e.repo + "/calc.js", "a").write("c\n")
        e.commit("more")
        check(json.loads(e.flow("status", "--json"))["walkthrough"]["fresh"] is False, "a new commit leaves the page behind")
        code, out = api(t + "/doc", "POST", {})
        for _ in range(300):
            time.sleep(0.2)
            snap = json.loads(e.flow("status", "--json"))
            if not snap.get("running") and (snap.get("walkthrough") or {}).get("fresh"):
                break
        check(code == 202 and out["started"] == "doc" and snap["walkthrough"]["fresh"] is True,
              "Update rewrites the walkthrough for the code as it is now, as a background action")
    finally:
        e.flow("home", "stop")
        os.remove(machine)


def compatibility_test():
    print("== parts, findings and reports from before the four questions still read")
    flow = load_flow()
    old = "One line.\n\n### Inventory\n\n| a | b |\n|---|---|\n\n### API and other contracts\n\n```json\n{\"email\": \"a\"}\n```\n"
    check(flow.part_data("surface", old) == (old, None),
          "a Contract part from before ends with a contract's own JSON example, which stays on the page")
    block = {"part": "rules", "rules": []}
    text = "No rule changes.\n\n```json\n%s\n```\n" % json.dumps(block)
    check(flow.part_data("rules", text) == ("No rule changes.\n", block), "a part's own block is taken off and read")
    surface = {"part": "surface", "summary": "1 changed screen", "change": [{"id": "SH1", "was": "a", "now": "b",
                                                                             "proves": ["S1"]}], "screens": []}
    check(flow.part_data("surface", json.dumps(surface) + "\n") == ("", surface)
          and flow.part_data("surface", "  " + json.dumps(surface))[1] == surface
          and flow.part_data("flows", json.dumps(surface))[1] is None
          and flow.part_data("surface", json.dumps({"part": "rules", "rules": []}))[1] is None,
          "a part written as its JSON alone, with no fence, is read as its block (0.5.3: most parts are JSON only)")
    check(flow.part_data("flows", "```json\n{\"rules\": []}\n```\n")[1] is None
          and flow.part_data("rules", "x\n```json\n{not json\n```\n")[1] is None,
          "only Contract, Rules and Feel carry a block, and a broken block leaves the part as written")
    gone = {"part": "rules", "summary": "1 changed", "rules": [], "permissions": {"roles": ["Admin"], "rows": []},
            "states": [{"id": "ST1", "thing": "invite", "diagram": None, "moves": []}]}
    check(flow.section_data("rules", json.loads(json.dumps(gone))) == gone
          and flow.section_data("surface", {"screens": [{"id": "S1"}, "junk"]}) == {"screens": [{"id": "S1"}, "junk"]},
          "a block from an older walkthrough, with fields Flow no longer asks for, is passed on as written")
    check(flow.behaviour_fields({"question": "looks", "failure_scenario": " The page is blank. "}, {})
          == {"question": "looks", "failure_scenario": "The page is blank."}
          and flow.behaviour_fields({"question": "looks"}, {"question": "feels", "failure_scenario": "Slow."})
          == {"question": "feels", "failure_scenario": "Slow."}
          and flow.behaviour_fields({}, {}) == {"question": None, "failure_scenario": None},
          "the confirmation's question and scenario win over the review's, and older findings have neither")
    plain = "## Acceptance criteria\n- **A3:** Kept by its id.\n- Old style.\n\n## Test scenarios\n" \
            "- **T1: x.** How: do it. Expected: it works. Proves: A3.\n"
    check(flow.plan_criteria_items({}, plain) == [{"id": "A3", "text": "Kept by its id.", "question": None},
                                                  {"id": "A2", "text": "Old style.", "question": None}]
          and flow.plan_criteria_items({"acceptance_criteria": ["a", "b"]}, "")[1] == {"id": "A2", "text": "b", "question": None}
          and flow.plan_scenarios({"test_scenarios": [{"id": "T1", "name": "x"}]}, plain)
          == [{"id": "T1", "name": "x", "how": "do it.", "expected": "it works.", "proves": ["A3"]}]
          and flow.plan_questions({"acceptance_criteria": ["a"]}, [{"id": "T1"}]) is None,
          "older plans read: criteria without ids are numbered by place, and a plan not grouped by question has none")
    check([k for k, _ in flow.DOC_SECTIONS] == ["surface", "flows", "rules", "underneath", "feel", "risk", "raise"]
          and [flow.doc_budget(k) for k in ("surface", "rules", "underneath", "feel")] == [None] * 4
          and flow.doc_budget("flows") == 500 and flow.doc_budget("risk") == 250 and flow.doc_budget("G1") == 250,
          "the parts that are a JSON block alone have no word budget; the ones with prose keep theirs")


def feel_outcomes_test():
    """Feel's rows carry how their scenario went: a failing, needs-you or staged test never reads as a state that
    worked, and a passing one reads exactly as written."""
    flow = load_flow()
    tests = [
        {"id": "T1", "name": "refund a paid order", "result": "pass", "seen": "The order shows Refunded."},
        {"id": "T2", "name": "re-check an old order", "result": "fail", "seen": "The refund was issued a second time.",
         "actual": "two refunds on /orders/42",
         "note": "The order's date was set 8 days ahead by hand to stand in for a server clock running behind the "
                 "database. Checks failed."},
        {"id": "T3", "name": "refund over the limit", "result": "needs-you", "note": "Sign in as the shop's owner."},
        {"id": "T4", "name": "refund with the mailer off", "result": "pass",
         "note": "The mail trigger was turned off by hand, standing in for the mail provider being down; the "
                 "fake mailer (a stand-in for the provider) took no mail."},
        {"id": "T5", "name": "refund through the fake bank", "result": "pass",
         "note": "A stand-in for the bank answered every request."}]
    passing = {"id": "FS1", "state": "after", "where": "Order page", "shows": "Refunded", "scenario": "T1",
               "criteria": ["A1"]}
    data = {"part": "feel", "states": [
        dict(passing),
        {"id": "FS2", "state": "error", "where": "Order page", "shows": "Refund already issued", "scenario": "T2"},
        {"id": "FS3", "state": "loading", "where": "Refund over the limit", "shows": "", "scenario": "T3"},
        {"id": "FS4", "state": "after", "where": "Order page, no mail", "shows": "the order page", "scenario": "T4"},
        {"id": "FS5", "state": "loading", "where": "Refund through the bank", "shows": "a spinner", "scenario": "T5",
         "stands_in": "a bank that answers slowly"},
        {"id": "FS6", "state": "empty", "where": "Orders", "shows": "the list", "scenario": None}],
        # An older walkthrough's waits, which Flow no longer asks for: passed on as written, never marked.
        "waits": [{"id": "FW1", "step": "Re-check the order", "ms": 40, "shows": "A plain API answer", "scenario": "T2"}]}
    out = flow.section_data("feel", data, tests)
    states = {w["id"]: w for w in out["states"]}
    check(states["FS1"] == passing, "a row of a passing test under real conditions stays exactly as written")
    check(states["FS2"]["result"] == "fail" and states["FS2"]["shows"] == "Refund already issued"
          and states["FS2"]["stands_in"] == "a server clock running behind the database",
          "a state met in a failing, staged test says it failed, keeps its words, and names the condition it stands in for")
    check(states["FS3"]["result"] == "needs-you" and states["FS3"]["shows"] == "" and "stands_in" not in states["FS3"],
          "a state whose test waits on the person says so, and shows nothing it did not see")
    check("result" not in states["FS4"] and states["FS4"]["stands_in"] == "the mail provider being down",
          "a passing test staged by hand keeps its result, with the condition its setup stood in for")
    check(states["FS6"] == {"id": "FS6", "state": "empty", "where": "Orders", "shows": "the list", "scenario": None}
          and states["FS5"]["stands_in"] == "a bank that answers slowly",
          "the writer's own trigger wins, and a row tied to no test is left as written")
    check(out["waits"] == [{"id": "FW1", "step": "Re-check the order", "ms": 40, "shows": "A plain API answer",
                            "scenario": "T2"}],
          "an older walkthrough's waits are left as written: nothing reads them")
    check(flow.section_data("feel", {"part": "feel", "states": [dict(passing)]}) == {"part": "feel", "states": [passing]}
          and flow.section_data("feel", {"part": "feel", "states": "junk"}, tests) == {"part": "feel", "states": "junk"},
          "without a test pass, or with a malformed block, Feel is left as written")
    # Feel was written at 09:30 against a pass that numbered the re-check T2; a full pass at 10:00 gave T2 to another
    # test. The row loses its test rather than showing that one's result.
    registry = {"items": {"T1": {"id": "T1", "name": "refund a paid order", "since": "2026-12-19T09:00:00", "epoch": 1},
                          "T2": {"id": "T2", "name": "re-check an old order", "since": "2026-12-19T10:00:00",
                                 "epoch": 2}}}
    renumbered = {"part": "feel", "states": [dict(passing), {"id": "FS2", "state": "error", "where": "Order page",
                                                             "shows": "Refund already issued", "scenario": "T2"}]}
    out = flow.section_data("feel", renumbered, tests, links=(registry, "2026-12-19T09:30:00", tests))
    check(out["states"][0] == passing and out["states"][1]["scenario"] is None and "result" not in out["states"][1],
          "a row linked to a test whose id took another meaning since Feel was written loses the link, and that "
          "test's result")
    check(flow.stands_in_for("Set by hand to stand in for an expired card (a fake). Then refunded.") == "an expired card"
          and flow.stands_in_for("Flow used a stand-in for the bank.") is None and flow.stands_in_for(None) is None,
          "the condition is read from the note's own words")


try:
    selected = set(sys.argv[1:])
    for suite in (compatibility_test, feel_outcomes_test, walkthrough_test, walkthrough_skill_test, underneath_test, findings_test, plan_test, before_shots_test, items_listing_test,
                  tested_since_test, commits_since_test, items_api_test):
        if not selected or suite.__name__ in selected:
            suite()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
