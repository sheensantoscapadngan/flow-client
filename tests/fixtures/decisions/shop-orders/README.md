# shop-orders: the decisions fixture (all invented)

The same card as `tests/fixtures/page/shop-orders` (acme's shop: "search your orders, ten at a time"), extended with
the decisions a review and a build of it would hold, for `tests/attention_test.py` (app/docs/shapes-decisions.md).
Each variant is an overlay on the page fixture's task folder: `status.json` is merged into its status (top-level keys
replaced), `record.json` replaces its record, `flows-decisions.json` replaces the walkthrough's Decisions rows,
`plan.md` is added, and `report-decisions.json` names the plan expectations a test of the last pass shows
(`{scenario: [decision refs]}`). The `*-answer.json` files are what the second-look and same-decisions passes
answered, so no model runs in the tests.

## review (someone else's PR)

- 5 findings not triaged yet, 3 of them claimed by the one Doesn't work row (BUG-1, TEST-1, TEST-2), and one triaged
  (UX-1, dropped).
- 6 walkthrough rows:
  - 3 faults phrased as choices: DC1 names code at BUG-1's place, DC2 is marked `fault: true` and nothing else
    covers it, DC3 is only about the fault item R9 (which the point worth raising RP3 covers);
  - 2 real choices: DC4 changes what a shopper sees, DC5 is costly to undo and contested;
  - DC6, which nobody would argue with.
- rec:1, the answer to the point worth raising RP1, which restates the claimed BUG-1.
- rec:2, a remark about Flow recorded before notes existed (a note).

## build (the person's own change)

- plan:Q1, answered with the recommendation, restated by the walkthrough's DC1 (`settles: plan:Q1`) and by rec:1,
  a chat decision in other words (the pair the same-decisions pass folds).
- plan:Q2, with a stated expectation the failing test T4 names: the running app breaks it, so it goes against the
  Doesn't work row.
- plan:Q3, the person's own answer, whose expectation no test names yet (not seen yet).
- deviation:1, which changes what someone searching sees.
- DC2, DC3, DC4: implementation choices.
- The fix loop's deferral of SEC-1 (high) and of UX-2 (low).
- rec:2, a remark about Flow (`kind: process`).

app/fixtures/record/shop-orders-decisions.json holds both records as the app reads them (`{build, review}`, each
`{kind, record, open}`). Regenerate it with `python3 tests/attention_test.py --write-app-fixture`.
