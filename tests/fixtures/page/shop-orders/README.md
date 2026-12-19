# shop-orders: the page fixture (all invented)

An invented review of acme's shop: "search your orders, ten at a time", a change of about 200 lines.
Two test passes numbered differently (pass1.md, then test-report.md: T3 and T4 swapped meaning, as scenarios.json
says), a walkthrough whose rules were written after the first pass and whose Feel after the second, one person's
observation (record.json), the changed parts the pass aimed at (changed-parts.json), and the status snapshot the
record is built from (status.json). The pictures are named in media.json; tests/page_test.py writes a placeholder
for each, so no image is kept here.

What it holds, for tests/page_test.py (the guard checks of the evidence page):
- 6 change scenarios and 2 on existing behaviour, 2-3 cases each, and one waiting on the person (H1).
- Two failing cases with one cause (T4 c2 and T6 c2, both in searchOrders' hunk) and a review finding at that place
  (BUG-1), with a rule the walkthrough marks as a fault (R1) at the same place, and a fault no test showed (R9),
  which stays off the page.
- A failure on untouched code (X1 c3, Print) that is not about the change.
- One code-only security finding (SEC-1).
- 9 rules, 4 Feel waits (three of 0 ms, one of 3400 ms), 6 copy rows (FC6 rewrites known text), 12 states.
- A full walkthrough, as bin/flow's DocBuilder writes it, for the demo card's How it's built tab: the overview,
  story, testing steps and four chapters by area, and every part (surface, flows with their diagrams and six
  choices, rules, underneath, feel, risk, raise). Its items added beside the ones above (J2, S2, S3, C2) are all
  linked to tests that ran, so none adds a never-seen line; C2 is the `shop orders search` command, with its usage
  before and after (`--page <n>`), linked to T2.

- captions-answer.json: what a caption pass answered for the headline and the changed parts' names. The page the
  app reads is built after it, as a card shows its page once the pass ran.

Regenerate app/fixtures/record/shop-orders-page.json with `python3 tests/page_test.py --write-app-fixture`.
