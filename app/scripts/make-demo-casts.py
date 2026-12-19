#!/usr/bin/env python3
"""The demo card "Export orders as JSON from the command line" (shop-cli-export, FLOW_APP_DEMO_CLI=1): a change to an
invented `shop` command line, tested by really running it. Run it on purpose, never at runtime:

    python3 scripts/make-demo-casts.py

It makes a throwaway git repository holding the `shop` CLI as it was (main) and as the change leaves it (a branch), a
card for the branch, and runs each command the card's test pass checks through the real `flow rec` (bin/flow), the
before on the base branch through `flow rec --base`, as the test agent would. Nothing is written by hand: the
recordings (test-casts/*.cast) and the exchanges in the card's status come from those runs. Then it writes the card's
fixtures to fixtures/behaviour/shop-cli-export/ (status.json, test-report.md, test-casts/), and
scripts/make-demo-pages.py builds its page.

Everything in it is invented: the acme shop, its orders ABC-101 to ABC-103, tester@example.com.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
ROOT = APP.parent
FLOW = ROOT / "bin" / "flow"
sys.path.insert(0, str(ROOT / "lib"))
import flowcast  # noqa: E402
import flowscenarios  # noqa: E402

CARD = "shop-cli-export"
TITLE = "Export orders as JSON from the command line"
OUT = APP / "fixtures" / "behaviour" / CARD

# The shop's command line before the change: CSV only, and an unknown format is refused.
SHOP_BEFORE = r'''#!/usr/bin/env python3
"""shop: the acme shop's command line."""
import sys
import time

ORDERS = [("ABC-101", "tester@example.com", "42.00"), ("ABC-102", "ada@example.com", "18.50"),
          ("ABC-103", "lin@example.com", "7.25")]


def read_orders():
    for n in range(1, len(ORDERS) + 1):
        sys.stderr.write("\r\x1b[2mReading orders %d/%d\x1b[0m" % (n, len(ORDERS)))
        sys.stderr.flush()
        time.sleep(0.25)
    sys.stderr.write("\r\x1b[K")
    return ORDERS


def main(argv):
    if argv[:2] != ["orders", "export"]:
        print("usage: shop orders export [--format csv]", file=sys.stderr)
        return 2
    fmt = argv[argv.index("--format") + 1] if "--format" in argv[:-1] else "csv"
    if fmt != "csv":
        print("shop: unknown format '%s' (use csv)" % fmt, file=sys.stderr)
        return 2
    orders = read_orders()
    print("order,email,total")
    for o in orders:
        print(",".join(o))
    print("\x1b[32mExported %d orders\x1b[0m" % len(orders), file=sys.stderr)
    return 0


sys.exit(main(sys.argv[1:]))
'''

# After the change: --format json too, each order with its total as a number, and the error names both formats.
SHOP_AFTER = SHOP_BEFORE.replace('''import sys
import time''', '''import json
import sys
import time''').replace('''usage: shop orders export [--format csv]''', '''usage: shop orders export [--format csv|json]''').replace(
    '''    if fmt != "csv":
        print("shop: unknown format '%s' (use csv)" % fmt, file=sys.stderr)
        return 2
    orders = read_orders()
    print("order,email,total")''', '''    if fmt not in ("csv", "json"):
        print("shop: unknown format '%s' (use csv or json)" % fmt, file=sys.stderr)
        return 2
    orders = read_orders()
    if fmt == "json":
        print(json.dumps([{"order": o, "email": e, "total": float(t)} for o, e, t in orders], indent=2))
        print("\\x1b[32mExported %d orders as JSON\\x1b[0m" % len(orders), file=sys.stderr)
        return 0
    print("order,email,total")''')

# What the card's test pass ran: (scenario, recording name, command, a before on the base branch too).
RUNS = [("T1", "T1-json", ["./bin/shop", "orders", "export", "--format", "json"], True),
        ("T2", "T2-csv", ["./bin/shop", "orders", "export"], False),
        ("T3", "T3-unknown", ["./bin/shop", "orders", "export", "--format", "xml"], True)]

SCENARIOS = [
    {"id": "T1", "name": "Orders export as JSON from the command line", "via": "cli", "kind": "change", "main": True,
     "did": "Ran shop orders export --format json in the repository, and on the base branch before it",
     "expected": "Every order is printed as JSON with its total, and the command ends without an error",
     "actual": "3 orders as a JSON list; exit 0. On the base branch: unknown format 'json', exit 2",
     "seen": "The export printed the three orders as JSON, each with its total; before the change it refused the format",
     "result": "pass", "question": "behaves", "proves": ["A1"],
     "checks": [{"id": "c1", "what": "Every order is printed as JSON with its total", "result": "pass",
                 "seen": "The export printed the three orders as JSON, each with its total as a number",
                 "exchange": 0, "step": 0}]},
    {"id": "T2", "name": "The CSV export is as it was", "via": "cli", "kind": "existing",
     "did": "Ran shop orders export with no format",
     "expected": "The same CSV as before: a header and one line per order",
     "actual": "order,email,total and 3 lines; exit 0", "result": "pass", "question": "behaves", "proves": ["A2"],
     "checks": [{"id": "c1", "what": "The export without a format is still CSV", "result": "pass",
                 "seen": "Without a format the export printed the same CSV, a header and one line per order",
                 "exchange": 0, "step": 0}]},
    {"id": "T3", "name": "An unknown format names the ones there are", "via": "cli", "kind": "change",
     "did": "Ran shop orders export --format xml, and on the base branch before it",
     "expected": "It is refused with a message naming csv and json, and exit code 2",
     "actual": "unknown format 'xml' (use csv or json); exit 2. On the base branch: (use csv)",
     "result": "pass", "question": "feels", "proves": ["A3"],
     "checks": [{"id": "c1", "what": "An unknown format is refused, naming csv and json", "result": "pass",
                 "seen": "Asking for xml was refused with a message that names csv and json; before it named csv only",
                 "exchange": 0, "step": 0}]},
]

PLAN = {
    "title": TITLE,
    "scenarios": [{k: s[k] for k in ("id", "name", "expected", "question", "proves")} for s in SCENARIOS],
    "open_decisions": [{"id": "Q1", "question": "Totals as numbers or as text in the JSON?", "recommended": "Numbers",
                        "answer": "Numbers", "settles": "rules"}],
    "questions": {
        "behaves": {"intended": "shop orders export can print the orders as JSON, for scripts that read them.",
                    "criteria": ["A1", "A2"], "scenarios": ["T1", "T2"]},
        "looks": {"intended": "The same command, one more value for --format.", "criteria": [], "scenarios": []},
        "feels": {"intended": "An unknown format says which ones there are.", "criteria": ["A3"], "scenarios": ["T3"]},
        "rules": {"intended": "Totals are numbers in JSON; CSV is unchanged.", "criteria": [], "scenarios": []}},
    "acceptance_criteria": ["shop orders export --format json prints every order as JSON with its total (T1).",
                            "Without --format the export is the same CSV as before (T2).",
                            "An unknown format is refused with a message naming csv and json (T3)."],
    "criteria": [{"id": "A1", "text": "shop orders export --format json prints every order as JSON with its total (T1).",
                  "question": "behaves"},
                 {"id": "A2", "text": "Without --format the export is the same CSV as before (T2).",
                  "question": "behaves"},
                 {"id": "A3", "text": "An unknown format is refused with a message naming csv and json (T3).",
                  "question": "feels"}]}


def git(*a, cwd):
    return subprocess.run(["git", "-c", "user.email=tester@example.com", "-c", "user.name=tester"] + list(a),
                          cwd=str(cwd), capture_output=True, text=True, check=True).stdout.strip()


def main():
    with tempfile.TemporaryDirectory(prefix="flow-demo-casts-") as tmp:
        tmp = Path(tmp)
        repo, card, home = tmp / "shop", tmp / "work" / CARD, tmp / "home"
        (repo / "bin").mkdir(parents=True)
        card.mkdir(parents=True)
        home.mkdir()
        shop = repo / "bin" / "shop"
        shop.write_text(SHOP_BEFORE)
        shop.chmod(0o755)
        git("init", "-q", "-b", "main", cwd=repo)
        git("add", ".", cwd=repo)
        git("commit", "-qm", "The shop's command line", cwd=repo)
        git("checkout", "-qb", CARD, cwd=repo)
        shop.write_text(SHOP_AFTER)
        git("commit", "-qam", "Export orders as JSON", cwd=repo)
        (card / "state.json").write_text(json.dumps({"worktree": str(repo), "branch": CARD, "kind": "build"}))
        env = dict(os.environ, HOME=str(home), FLOW_TASK_DIR=str(card), XDG_CONFIG_HOME=str(home / ".config"),
                   FLOW_CONFIG_DIR=str(home / ".config" / "flow"))
        for _, name, command, before in RUNS:
            for base in ([True] if before else []) + [False]:
                r = subprocess.run([str(FLOW), "rec"] + (["--base"] if base else []) + ["--as", name, "--"] + command,
                                   cwd=str(repo), env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
                print("%s%s: exit %d" % (name, " (base)" if base else "", r.returncode))
                if "kept test-casts/" not in r.stderr:
                    raise SystemExit("flow rec did not keep %s: %s" % (name, r.stderr))
        casts = card / flowcast.CASTS
        shutil.rmtree(str(OUT / flowcast.CASTS), ignore_errors=True)
        (OUT / flowcast.CASTS).mkdir(parents=True)
        for f in sorted(casts.glob("*" + flowcast.SUFFIX)):
            shutil.copyfile(str(f), str(OUT / flowcast.CASTS / f.name))
        read = flowcast.reader(OUT)
        scenarios = []
        for sc in SCENARIOS:
            name = next(n for sid, n, _, _ in RUNS if sid == sc["id"])
            sc = dict(sc, exchanges=[{"kind": "cli", "cast": "%s/%s%s" % (flowcast.CASTS, name, flowcast.SUFFIX)}])
            x = read(sc["exchanges"][0]["cast"])
            sc["steps"] = [{"name": "Run the export", "ms": round(x["cast"]["duration"] * 1000, -1)}]
            sc["states_seen"] = ["success"] if x["status"] == 0 else ["error"]
            scenarios.append(sc)
    report = {"report": "test-report", "scenarios": scenarios}
    (OUT / "test-report.md").write_text("# Tests\n\n## Findings\n\n```json\n%s\n```\n"
                                        % json.dumps(report, indent=1, ensure_ascii=False))
    views = [dict({k: v for k, v in sc.items() if k not in ("exchanges", "kind", "main")}, screenshots=[], video=None,
                  exchanges=flowscenarios.exchanges(sc, read), ran_at="2026-12-20T10:%02d:00" % (10 + i))
             for i, sc in enumerate(scenarios)]
    status = {"plan": PLAN, "run": {"deviations": []}, "decisions": [],
              "test": {"status": "done", "skipped": None, "failed": [], "report": "test-report.html", "scenarios": views}}
    (OUT / "status.json").write_text(json.dumps(status, indent=1, ensure_ascii=False) + "\n")
    print("wrote %s: status.json, test-report.md and %d recordings"
          % (OUT.relative_to(APP), len(list((OUT / flowcast.CASTS).iterdir()))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
