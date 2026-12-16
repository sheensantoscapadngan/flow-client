#!/usr/bin/python3
"""Tests why a review did not finish, in plain words (lib/flowfailure.py): python3 tests/failure_test.py

The table of known causes against the tools' own last words, the first useful line when the cause is not known, and
Flow's generic errors ("wrote no report") giving way to what the tool printed. The engine side (the review_failed stop,
`flow status`, Try again running only the reviews that failed) is tests/run.py review_failed_test.
"""
import os
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowfailure as ff  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


NO_REPORT = "review-security wrote no report; see /home/tester/work/acme-42/logs/review-security-20261217-101500.log"
ROOT = "Error: --dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons"


def causes_test():
    print("== the known causes")
    cases = [
        (ROOT, "codex", "root", "Claude won't run as root"),
        ("Not logged in · Please run /login", "claude", "signin", "Claude's sign-in has ended"),
        ("ERROR: Your access token could not be refreshed because your refresh token was revoked.", "codex", "signin",
         "Codex's sign-in has ended"),
        ("Claude AI usage limit reached|1765990800", "claude", "limit", "Claude has reached its usage limit"),
        ("ERROR: You've hit your usage limit. Try again in 3 hours.", "codex", "limit", "Codex has reached its usage limit"),
        ('API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: acme-model-9 not found"}}',
         "claude", "model", "can't use the model Flow asked for"),
        ('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "claude",
         "overloaded", "too busy"),
        ("API Error: Request timed out.", "claude", "timeout", "timed out"),
        ("ERROR: stream disconnected before completion: error sending request for url", "codex", "timeout", "timed out"),
    ]
    for text, tool, code, words in cases:
        got = ff.explain(NO_REPORT, "some progress\n" + text + "\n", tool)
        check(got["cause"] == code and words in (got["says"] or ""),
              "%s is recognised as %s (%r)" % (text[:50], code, got))
    got = ff.explain(NO_REPORT, ROOT, "claude")
    check(got["line"] == ROOT[len("Error: "):], "the line is the tool's own, without its Error: prefix (%r)" % got)
    check(ff.says("root", "codex").startswith("Claude"), "the root refusal is always Claude's, whichever tool ran")


def unknown_test():
    print("== a cause Flow does not know")
    got = ff.explain(NO_REPORT, "reading calc.js\nTypeError: cannot read properties of undefined\n    at main.js:3\n", "codex")
    check(got["cause"] is None and got["says"] is None and got["line"] == "TypeError: cannot read properties of undefined",
          "the last line that reads as an error, not the stack line after it (%r)" % got)
    got = ff.explain(NO_REPORT, "working\nall done here\ntokens used\n12,345\n", "codex")
    check(got["line"] == "all done here", "token counts and bare numbers are never the line (%r)" % got)
    got = ff.explain(NO_REPORT, "", "claude")
    check(got["line"] is None and got["cause"] is None, "Flow's generic words alone are not a reason (%r)" % got)
    got = ff.explain("review-security still did not review 1 file: calc.js; see /x/y.log", "", "codex")
    check(got["line"] == "review-security still did not review 1 file: calc.js",
          "Flow's own words that say something stay, without the log's path (%r)" % got)
    session = "\n".join(["exec npm test", "Error: the test timed out after 5000 ms"] + ["looked at line %d" % i for i in range(12)]
                        + ["I found nothing more."])
    got = ff.explain(NO_REPORT, session, "codex")
    check(got["cause"] is None, "what a review ran earlier in its session is not why it stopped (%r)" % got)
    check(ff.log_of(NO_REPORT) == "/home/tester/work/acme-42/logs/review-security-20261217-101500.log" and ff.log_of("x") is None,
          "the log Flow's error points at")


def log_test():
    print("== reading the run's log")
    d = tempfile.mkdtemp(prefix="flow-failure-")
    log = os.path.join(d, "review-security-20261217-101500.log")
    with open(log, "w") as f:
        f.write("$ claude -p <prompt>\n\n--- prompt ---\nusage limit reached in the prompt text\n--- output ---\n" + ROOT + "\n")
    got = ff.explain_log(NO_REPORT, log, "claude")
    check(got["cause"] == "root", "only what the tool printed counts, never the prompt (%r)" % got)
    got = ff.explain_log(NO_REPORT, os.path.join(d, "gone.log"), "claude")
    check(got["cause"] is None and got["line"] is None, "a log that is gone reads as nothing (%r)" % got)


if __name__ == "__main__":
    causes_test()
    unknown_test()
    log_test()
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    sys.exit(1 if failures else 0)
