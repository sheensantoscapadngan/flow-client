#!/usr/bin/python3
"""Tests lib/flowwriting.py (the writing check) and skills/writing-rules.md: python3 tests/writing_test.py

What the check flags in prose, Markdown and plain text, what it leaves alone, and that every skill whose output a
person reads points at the rules. Texts written by hand; no agents.
"""
import json
import os
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowwriting as fw  # noqa: E402

failures = []
# Every skill whose output a person reads, which must point at the writing rules.
READ_BY_PEOPLE = ("plan-task", "confirm-findings", "triage-findings", "draft-record", "glance-pr", "address-comments",
                  "raise-pr", "walk-review", "discuss-change", "link-behaviours", "draft-build",
                  "same-meaning", "explain-failure", "walkthrough-doc", "implement-plan", "draft-scenario", "plain-words",
                  "summarise-chat", "second-look", "same-finding")
# Every skill that writes a line the app shows a reviewer on its own (a behaviour, its before and after, a test's name,
# check or what it saw, a link's why), which must name the rules' "Lines that stand alone" (issue 46).
STANDS_ALONE = ("walkthrough-doc", "implement-plan", "plan-task", "draft-record", "draft-scenario", "link-behaviours",
                "plain-words", "confirm-findings", "explain-failure", "second-look")
# Every skill that talks with the person, which must name the rules' "Ids stay in Flow's files": no A23, Q3 or SEC-1
# in a reply (issue 51).
TALKS_WITH_PEOPLE = ("plan-task", "discuss-change", "triage-findings", "walk-review", "address-comments",
                     "flow-repair", "ui-review", "stack-init")


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def kinds(flags):
    return sorted(f["kind"] for f in flags)


def rules_test():
    print("== the rules file: its word list and glossary are what the check reads")
    vague = dict(fw.vague_words())
    gloss = fw.glossary()
    check({"various", "properly", "leverage", "ensure", "robust"} <= set(vague) and vague["leverage"] == "use",
          "the vague words come from the rules, each with what to write instead (%r)" % sorted(vague))
    check(gloss.get("card") == ["task"] and "behavior" in gloss.get("behaviour", [])
          and {"card", "behaviour", "decision", "evidence", "finding", "proven", "slot"} <= set(gloss),
          "the glossary gives each of Flow's terms and the other words it replaces (%r)" % sorted(gloss))
    text = fw.rules_text()
    check("%d words" % fw.STEP_WORDS in text and "%d words" % fw.DESCRIPTION_WORDS in text,
          "the rules state the same sentence limits the check counts")


def length_test():
    print("== long sentences: 20 words for a step, 25 for a description")
    desc25 = " ".join(["word"] * 24) + " end."
    desc26 = " ".join(["word"] * 25) + " end."
    step20 = "1. " + " ".join(["Click"] * 19) + " now."
    step21 = "1. " + " ".join(["Click"] * 20) + " now."
    check(fw.lint_markdown(desc25) == [] and kinds(fw.lint_markdown(desc26)) == ["long"],
          "a description of 25 words passes and one of 26 is flagged")
    check(fw.lint_markdown(step20) == [] and kinds(fw.lint_markdown(step21)) == ["long"],
          "a numbered step of 20 words passes and one of 21 is flagged")
    two = "The export runs in the background. The admin gets a link that works for 24 hours."
    check(fw.lint_markdown(two) == [], "two short sentences are two sentences, not one long one")
    flags = fw.lint_markdown(desc26)
    check("26 words" in flags[0]["note"] and flags[0]["text"].startswith("word"), "the flag says how long it is")


def passive_test():
    print("== passive voice, by a heuristic that leaves states alone")
    check(kinds(fw.lint_plain("The header is dropped on cross-origin redirects.")) == ["passive"],
          "'is dropped' is passive")
    check(kinds(fw.lint_plain("The v2 side was checked in the preview.")) == ["passive"]
          and kinds(fw.lint_plain("The file gets deleted after a day.")) == ["passive"],
          "'was checked' and 'gets deleted' are passive")
    check(fw.lint_plain("The organization name is required.") == []
          and fw.lint_plain("The shared rules are unchanged.") == []
          and fw.lint_plain("The behaviour is proven.") == [] and fw.lint_plain("The red button is big.") == [],
          "a state ('is required', 'is unchanged', 'is proven') and a short -ed word are not passive")


def vague_test():
    print("== vague words")
    flags = fw.lint_plain("This ensures the export works properly and leverages the queue.")
    check(kinds(flags) == ["vague", "vague", "vague"] and any("properly" in f["note"] for f in flags),
          "'ensures', 'properly' and 'leverages' are flagged, each with what to write instead (%r)" % flags)
    check(fw.lint_plain("We measured the ensemble.") == [], "a word that only starts like one is not")
    check(kinds(fw.lint_plain("Use the queue in order to retry.")) == ["vague"], "a phrase on the list is flagged")


def leak_test():
    print("== engine ids and code in prose")
    check(kinds(fw.lint_markdown("Test T3 shows that A1 holds.")) == ["leak"], "behaviour and test ids are flagged")
    check(kinds(fw.lint_markdown("It settles walkthrough:DC5 and test:T1.")) == ["leak"]
          and kinds(fw.lint_markdown("Q1: yes, trim it.")) == ["leak"], "record ids and a 'Q1:' prefix are flagged")
    check(fw.lint_markdown("Files go to S3 and R2.") == [] and fw.lint_markdown("It runs in v2 and on IPv6.") == [],
          "real names that look like ids are not")
    check(fw.lint_markdown("Chapter one explains `calc.js:1` and `A1`.") == [],
          "a code span in Markdown is code, not prose")
    check(kinds(fw.lint_plain("`GenericResourceNameSchema` is unchanged.")) == ["leak"],
          "in plain text, backticks show as backticks, so they are flagged")
    md = "Prose.\n\n```json\n%s\n```\n" % json.dumps({"rules": [{"id": "R1", "statement": "`Foo` holds."}]})
    check(kinds(fw.lint_markdown(md)) == ["leak"], "a JSON block's plain-text fields are checked as plain text")
    check(fw.lint_markdown("```js\n" + " ".join(["const x = 1;"] * 30) + "\n```\n") == [],
          "a code block is not prose")


def own_ids_test():
    print("== a plan's own ids: its prose may name what its JSON block defines")
    data = {"acceptance_criteria": [{"id": "A1", "text": "An admin invites a member."}, {"id": "A2", "text": "x"}],
            "open_decisions": [{"id": "Q1", "question": "Expire invites?", "answer": "after a week"}],
            "test_scenarios": [{"id": "T1", "name": "invite", "proves": ["A1"]}],
            "plan_review_responses": [{"id": "PLAN-1", "outcome": "changed"}], "other": [{"id": "BUG-2"}]}
    own = fw.defined_ids(data)
    check(own == {"A1", "A2", "Q1", "T1", "PLAN-1"},
          "the ids are its criteria's, decisions', scenarios' and plan review answers', nothing else's (%r)" % sorted(own))
    check(fw.defined_ids(None) == set() and fw.defined_ids({"acceptance_criteria": [{"id": 3}, "A1", {}]}) == set(),
          "a block that is not a plan defines nothing")
    prose = "T1 shows that A1 holds.\n\nQ1: invites expire after a week.\n\nA2 answers PLAN-1.\n"
    check(fw.lint_markdown(prose, own=own) == [] and kinds(fw.lint_markdown(prose)).count("leak") == 3,
          "the plan's own ids are not leaks there, though they are anywhere else")
    flags = fw.lint_markdown("T1 also settles test:T1, BUG-2 and A7.\n", own=own)
    check(kinds(flags) == ["leak"] and "test:T1" in flags[0]["note"] and "BUG-2" in flags[0]["note"]
          and "A7" in flags[0]["note"] and "engine id T1," not in flags[0]["note"],
          "a record id, a finding's id and an id the plan does not define are still leaks (%r)" % flags)
    md = "Prose.\n\n```json\n%s\n```\n" % json.dumps({"rules": [{"id": "A1", "statement": "A1 holds."}]})
    check(kinds(fw.lint_markdown(md, own={"A1"})) == ["leak"],
          "a JSON block's plain-text fields, which the app shows alone, still flag the id")


def label_test():
    print("== a behaviour is a sentence about who does what, not a label or a quoted message")
    bad = ["Invite dialog v2, member: Until roles load, an admin could see the ask-an-admin line",
           "Same screens, admin: The Invite link, no ask-an-admin line",
           "Export page v3, member, no exports: The banner and the list both say to ask an admin",
           "Invite dialog: No invites yet. Ask your organization admin to send one.",
           "\"No invites yet. Ask your organization admin to send one.\""]
    for text in bad:
        check(kinds(fw.lint_behaviours([text])) == ["label"], "flagged: %r" % text)
    flags = fw.lint_behaviours(bad[:1])
    check("“Invite dialog v2, member:”" in flags[0]["note"] and "who does what" in flags[0]["note"],
          "the note names the label and says what to write instead (%r)" % flags[0]["note"])
    good = ["A member who tries to send an invite sees a line telling them to ask an admin",
            "An admin sends an invite from the Members page",
            "A member with no invites sees \"No invites yet\" and a line asking them to ask an admin",
            "A name of 65 characters or more is refused with a message naming the limit",
            "The export link at https://example.com/exports/42 works for 24 hours"]
    for text in good:
        check(fw.lint_behaviours([text]) == [], "not flagged: %r" % text)
    check(fw.lint_markdown("Prose: a colon in a paragraph is fine.") == [],
          "a colon in prose is not a label: only behaviours are checked for one")
    md = "Prose.\n\n```json\n%s\n```\n" % json.dumps({
        "rules": [{"id": "R1", "statement": bad[1], "before": "Members page: unchanged"}],
        "existing_users": [{"id": "U1", "situation": bad[2], "statement": good[0]}],
        "journeys": [{"id": "J1", "title": "Inviting: before and after", "statement": good[0]}]})
    check(kinds(fw.lint_markdown(md)) == ["label", "label"],
          "a walkthrough part's rule statements and existing-users situations are checked; titles, befores and "
          "afters are not (%r)" % fw.lint_markdown(md))
    plan = {"acceptance_criteria": [{"id": "A1", "text": bad[3], "short": "Empty list"}, {"id": "A2", "text": good[1]}]}
    check(kinds(fw.lint_json(plan)) == ["label"] and list(fw.behaviour_texts(plan)) == [bad[3], good[1]],
          "a plan criterion's text is a behaviour too")


def title_test():
    print("== a title says who, what changes for them and what they notice, not only who it is about")
    only_who = ["Someone who picks their own sync interval, such as 6 hours",
                "Someone who leaves the sync interval out of the settings", "Users with a long sync interval",
                "A script calling the orders API with an old token", "An existing user who exports invoices"]
    for text in only_who:
        check(fw.names_only_who(text), "names only who: %r" % text)
    says = ["If you set a long sync interval like 6 hours, the app now also syncs when an order is due, not hours later",
            "A member who tries to invite someone is stopped; only admins can.",
            "Someone opening an invite more than 7 days after it was sent can no longer accept it.",
            "A member who invited people before sees Invite disabled", "An admin sends an invite from the Members page",
            "A certificate waiting on a slow CA steps aside and is checked again later."]
    for text in says:
        check(not fw.names_only_who(text), "says what happens: %r" % text)
    part = {"part": "surface", "existing_users": [
        {"id": "U1", "situation": "Someone who leaves the sync interval out", "statement": only_who[1],
         "before": "The app synced every 10 seconds", "after": "The app syncs once an hour", "criteria": []},
        {"id": "U2", "situation": "Someone who sets a long sync interval", "before": "learned of a due order late",
         "after": "learns of it when it is due", "criteria": []},
        {"id": "U3", "situation": "Someone with an order overdue", "statement": "If you have an overdue order",
         "before": "The job runner could queue the next sync after the order was due",
         "after": "The job runner enqueues a sync within 10 seconds", "criteria": []},
        {"id": "U4", "situation": "Someone who sets a long sync interval, such as 6 hours", "statement": says[0],
         "before": "With a long interval like 6 hours, the app could learn an order was due hours late",
         "after": "The app also syncs when one is due, and within 10 seconds when one is overdue", "criteria": []}],
        "journeys": [{"id": "J1", "statement": only_who[2]}]}
    flags = fw.lint_titles(part)
    texts = [(f["kind"], f["text"]) for f in flags]
    check(("label", only_who[1]) in texts and ("label", only_who[2]) in texts,
          "a statement naming only who is flagged, on a case for existing users and on any other row (%r)" % texts)
    check(("label", "Someone who sets a long sync interval") in texts and "no title" in flags[[t for _, t in texts]
          .index("Someone who sets a long sync interval")]["note"],
          "a case for existing users with no title of its own is flagged by who it is about")
    check(("label", "If you have an overdue order") in texts, "a title that does not say what changes is flagged")
    check(("context", "The job runner could queue the next sync after the order was due") in texts
          and ("context", "The job runner enqueues a sync within 10 seconds") in texts,
          "a before or after about what the code schedules is flagged")
    check(not any(says[0] in t or "6 hours, the app could" in t for _, t in texts) and len(flags) == 6,
          "the row written by the rules has nothing flagged (%r)" % texts)
    md = "Prose.\n\n```json\n%s\n```\n" % json.dumps(part)
    check(sum(1 for f in fw.lint_markdown(md) if "title" in f["note"] or "what the code does" in f["note"]) == 6,
          "a walkthrough part's JSON block is checked for them, so the part's one revision pass rewrites them")
    check(kinds(fw.lint_plain("Someone who sets the sync interval to 6h")) == ["context"],
          "a situation is plain text too: a time written as code writes it is flagged")
    rules = fw.rules_text()
    check("## Titles that say what changes" in rules and "Someone who" in rules,
          "the rules say a title says what changes, with the persona title it flags")


def context_test():
    print("== a line stands alone: no formulas, test shorthand, or a bare Nothing")
    bad = ["The sync takes 3600.0 s between runs", "2 fetches over six runner ticks, next run now+1h",
           "The sync tries an overdue order again within min(10s, interval)", "The sync waits 10s",
           "The job waited 900000 ms"]
    for text in bad:
        check(kinds(fw.lint_plain(text)) == ["context"], "flagged: %r (%r)" % (text, fw.lint_plain(text)))
    check(kinds(fw.lint_plain(["No output", "Nothing", "none."])) == ["context"] * 3,
          "a plain-text line that is only Nothing or No output is flagged")
    good = ["The sync checks for new orders once an hour, not every 5 minutes", "Sending the invite takes 2.4 s",
            "The request took 2400 ms", "The sync tries an order that missed its check again within 10 seconds",
            "It works on iOS and macOS, and on an iPhone", "Prices from the 1990s still show",
            "The link at https://example.com/orders_42 opens for tester@example.com",
            "The page shows nothing while the list loads", "The backfill sets empty_value on every average"]
    for text in good:
        check(fw.lint_plain(text) == [], "not flagged: %r (%r)" % (text, fw.lint_plain(text)))
    check(fw.lint_markdown("The sync reads `retry_after` and calls `min(10, interval)`.") == [],
          "a name or a formula in a code span is code, not prose")
    check(fw.lint_markdown("| Step | Took |\n|---|---|\n| Load the list | None |\n") == [],
          "a table cell of None in a walkthrough's Markdown is not a line of its own")
    rules = fw.rules_text()
    check("## Lines that stand alone" in rules and "now+1h" in rules and "No output" in rules,
          "the rules say what the check counts, with the shorthand it flags")


def two_names_test():
    print("== one thing, two names")
    flags = fw.lint_markdown("Open the card. The task shows its plan.")
    check(kinds(flags) == ["two-names"] and "card" in flags[0]["note"] and "task" in flags[0]["note"],
          "'card' and 'task' in one text are flagged, saying which word to use")
    check(fw.lint_markdown("Open the card. The cards show their plans.") == [], "the term alone, in any number, is not")
    check(kinds(fw.lint_markdown("The behaviour holds. Another behavior fails.")) == ["two-names"],
          "two spellings of one term are two names")
    check(fw.lint_markdown("Open the card. Run `task build`.") == [], "the other word inside code does not count")


def output_test():
    print("== counts, the summary line, and the writer's feedback")
    flags = fw.lint_markdown("The header is dropped. This ensures it. " + " ".join(["word"] * 30) + ".")
    c = fw.counts(flags)
    check(c == {"long": 1, "passive": 1, "vague": 1, "leak": 0, "two-names": 0, "label": 0, "context": 0},
          "counts by kind (%r)" % c)
    check(fw.summary(flags) == "1 long, 1 passive, 1 vague" and fw.summary([]) == "nothing flagged",
          "a one-line summary")
    many = flags * 20
    text = fw.feedback(many, limit=5)
    check(text.count("\n- ") == 5 and "and 55 more" in text, "the writer's list stays short")


def clean_text_test():
    print("== text written by the rules passes")
    text = ("### What this change does\n\n"
            "- **Problem:** On a fresh instance, the admin sign-up has a \"Create your organization\" step. Leave the "
            "name empty, and the step says \"Name must be at least 1 character\".\n"
            "- **Fix:** The current sign-up page and the v2 page both check the name first.\n\n"
            "| Name | Before | Now |\n|---|---|---|\n| Empty | Name must be at least 1 character | Organization name is "
            "required |\n")
    check(fw.lint_markdown(text) == [], "a rewritten overview has nothing to flag (%r)" % fw.lint_markdown(text))


def skills_test():
    print("== every skill whose output a person reads points at the rules")
    pointer = re.compile(r"^\*\*Writing:\*\* [^\n]*writing-rules\.md[^\n]*\n\n", re.M)
    for name in READ_BY_PEOPLE:
        text = (ROOT / "skills" / name / "SKILL.md").read_text()
        check(len(pointer.findall(text)) == 1, "%s points at skills/writing-rules.md once" % name)
    for name in STANDS_ALONE:
        text = (ROOT / "skills" / name / "SKILL.md").read_text()
        check("Lines that stand alone" in text, "%s writes each line the app shows by the rules' Lines that stand "
                                                "alone" % name)
    rules = fw.rules_text()
    ids = fw.section(rules, "Ids stay in Flow's files")
    check("Never name an id to a person" in ids and "`A1`" in ids and "`Q3`" in ids and "`T1`" in ids
          and "`PLAN-4`" in ids, "the rules say a reply names no id of Flow's, and which ids they are")
    for name in TALKS_WITH_PEOPLE:
        text = (ROOT / "skills" / name / "SKILL.md").read_text()
        check("Ids stay in Flow's files" in text and not re.search(r"`k/N +ID|`n\. ID|more on SEC-", text),
              "%s names things in words to the user, never by id, by the rules' Ids stay in Flow's files" % name)
    # Every skill that writes text the person reads names things by their plain titles, never by id (2026-12-18:
    # "T2 means nothing to me as a user").
    for name in ("walkthrough-doc", "raise-pr", "triage-findings", "draft-record", "plain-words", "explain-failure",
                 "glance-pr", "address-comments", "check-decision", "second-look", "same-finding"):
        text = (ROOT / "skills" / name / "SKILL.md").read_text()
        check(re.search(r"Ids stay in Flow's files|\*\*No ids\.\*\*|No ids\.|internal names", text) is not None,
              "%s tells its agent to name findings, tests and decisions by their titles, never by id" % name)
    walk = (ROOT / "skills" / "walkthrough-doc" / "SKILL.md").read_text()
    check(re.search(r"\*\*Lines that stand alone:\*\* read every line the app shows", walk) is not None
          and '"background": true' in walk,
          "the walkthrough's Codex check flags a line that leans on context, and Feel leaves a background job out")
    flow = (ROOT / "bin" / "flow").read_text()
    check('skill_text_hash("address-comments")' not in flow and "file_hash(SKILLS / \"confirm-findings\"" not in flow
          and 'for rules in (skill_text_hash("confirm-findings"),) + EARLIER_CONFIRM_RULES' in flow,
          "no skill's text keys a cache any more (an update never redoes work); the confirmations an earlier Flow "
          "keyed by its skill are still looked up, with the pointer left out as it was then")
    check("writing-rules.md" in (ROOT / "app" / "docs" / "design.md").read_text(),
          "the app's copy rules point at the same rules")


def says_plainly_test():
    print("== says_plainly: a line the app can show as it is")
    for text in ("Bugs: Claude has reached its usage limit", "keep patching that code, or rethink it",
                 "The S3 upload failed", "", None):
        check(fw.says_plainly(text), "plain: %r" % (text,))
    for text in ("Q1, Q2", "BUG-1, CDX-2", "T1, T3", "see finish-report.md", "run flow approve first", "rec:1",
                 "UX-4@90c2d1", "review_fix_loop:F2", "raise:RP1", "plan_review", "FLOW_APP_DATA is set"):
        check(not fw.says_plainly(text), "not plain: %r" % text)


def cli_test():
    print("== the command line")
    import subprocess
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "part.md"
        path.write_text("The header is dropped.\n")
        out = subprocess.run([sys.executable, str(ROOT / "lib" / "flowwriting.py"), "--json", str(path)],
                             capture_output=True, text=True)
        data = json.loads(out.stdout)
        check(out.returncode == 0 and data[str(path)]["counts"]["passive"] == 1,
              "`flowwriting.py --json FILE` gives counts and flags per file")


for suite in (rules_test, length_test, passive_test, vague_test, leak_test, own_ids_test, label_test, title_test,
              context_test, two_names_test,
              output_test,
              clean_text_test, skills_test, says_plainly_test, cli_test):
    if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
        suite()
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
