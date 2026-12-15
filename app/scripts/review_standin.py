#!/usr/bin/python3
"""The stand-in agent for the review fixtures: tests/fake_agent.py, but its reviewers word their findings like a real
review of the fixture's change, so the app's screenshots read like one. Everything else (what flow runs, what it
writes, how triage, comments and follow-up work) is the engine and the test suite's fake, unchanged.

Used only by make-review-fixtures.py, as FLOW_CLAUDE_BIN and FLOW_CODEX_BIN.
"""
import os
import sys

FAKE = os.environ["FLOW_APP_FAKE_AGENT"]

# id -> (title, problem, fix, line). Lines 2 and 25 are the ones the fixture's PR changes.
WORDS = {
    "BUG-1": ("average() returns NaN for an empty list",
              "average divides the sum by xs.length, which is 0 for an empty list, so the dashboard shows NaN.",
              "Return 0 (or null, and show a dash) before dividing when the list is empty.", 2),
    "CDX-1": ("Rounding moved from half up to half even",
              "The new toFixed path rounds 2.5 to 2; reports that customers reconcile against used to show 3.",
              "Keep Math.round for display, or confirm with finance that half even is intended.", 2),
    "SEC-1": ("Report title puts the user's name into HTML unescaped",
              "A name like <img onerror=...> runs script on the shared report page.",
              "Escape the name with the existing escapeHtml helper.", 25),
    "CON-1": ("New helper is snake_case in a camelCase file",
              "sum_values breaks the file's naming; the linter's rule is off for this folder, so nothing flags it.",
              "Rename to sumValues.", 25),
    "IMP-1": ("Two callers still pass the old precision argument",
              "reports/monthly.js and export.js call average(xs, 2); the argument is now ignored, so they get 4 decimals.",
              "Update both callers or keep accepting the argument.", 2),
    "UX-1": ("The empty-state text may not be translated",
             "\"No data yet\" is a literal; other strings on this page go through t(), but this page might be English-only.",
             "Wrap it in t() if the page is translated.", 25),
    "ROB-1": ("A very long list can lose precision in the running sum",
              "Summing millions of large floats accumulates rounding error; reports are capped at 10,000 rows today.",
              "Use a compensated sum if the cap is ever lifted.", 2),
    "QUA-1": ("Rounding logic is now duplicated in two functions",
              "average and median each format with toFixed(2) the same way.",
              "Move the formatting into one helper.", 25),
}


def write(path, title, data):
    for f in data.get("findings", []):
        if f.get("id") in WORDS:
            f["title"], f["problem"], f["fix"], f["line"] = WORDS[f["id"]][0], WORDS[f["id"]][1], WORDS[f["id"]][2], WORDS[f["id"]][3]
    blocks = "".join("### %s: %s\n- **Where:** `%s:%s`\n- **Severity:** %s\n- **Problem:** %s\n- **Fix:** %s\n\n"
                     % (f["id"], f["title"], f["file"], f["line"], f["severity"], f.get("problem") or "problem for %s." % f["id"],
                        f.get("fix") or "fix for %s." % f["id"]) for f in data.get("findings", []))
    open(path, "w").write("# %s\n\n## Findings\n\n%s```json\n%s\n```\n" % (title, blocks, __import__("json").dumps(data)))


# What triage notes and drafts say, per finding: the fake writes one placeholder for all of them.
NOTES = {
    "BUG-1": ("Raise it: the dashboard is the first page new accounts see.", "Every new account hits it."),
    "CDX-1": ("Ask whether half even is on purpose.", "Could be deliberate; finance asked for bankers' rounding once."),
    "IMP-1": ("Raise: the nightly export changes silently.", "Clear and cheap to fix."),
    "SEC-1": ("Already escaped by the template engine one layer up.", "The report view auto-escapes; checked."),
    "ROB-1": ("Not reachable with the 10,000 row cap.", "Contrived for today's limits."),
    "CON-1": ("Style only; not worth a comment.", "The linter will catch it once the rule is on."),
    "UX-1": ("This page is English-only.", "Unverified, and the page is not translated."),
    "QUA-1": ("Leave it; two copies is fine.", "Small duplication, both in one file."),
}
DRAFTS = {
    "BUG-1": "An empty list makes `average` divide by zero, so new accounts see **NaN** on the dashboard. "
             "Could we return 0 (or null and render a dash) when `xs` is empty?",
    "CDX-1": "This switches rounding from half up to half even (2.5 becomes 2). Is that intended? "
             "Customers reconcile monthly reports against these numbers.",
    "IMP-1": "`reports/monthly.js` and `export.js` still call `average(xs, 2)`. The precision argument is ignored now, "
             "so those exports gain two decimals. Update the callers, or keep accepting the argument?",
}


def note(d):
    n = NOTES.get(d.get("id"))
    if n:
        d["note"], d["reason"] = n
    return d


source = open(FAKE).read()
for old, new in (("def write(path, title, data):", "def _fake_write(path, title, data):"),
                 ('"body": "Draft for %s." % d["id"]}', '"body": DRAFTS.get(d["id"], "Draft for %s." % d["id"])}'),
                 ('"note": "real problem", "reason": "false positive", "verdict": "valid"} for n, i in enumerate(ids)]',
                  '"note": "real problem", "reason": "false positive", "verdict": "valid"} for n, i in enumerate(ids)]\n'
                  '        decisions = [note(d) for d in decisions]')):
    if old not in source:
        sys.exit("review_standin: tests/fake_agent.py changed; update the replacement for: %s" % old)
    source = source.replace(old, new, 1)
sys.argv[0] = FAKE
code = compile(source, FAKE, "exec")
exec(code, {"__name__": "__main__", "__file__": FAKE, "write": write, "DRAFTS": DRAFTS, "note": note})
