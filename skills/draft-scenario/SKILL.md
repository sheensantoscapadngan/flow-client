---
name: draft-scenario
description: Turn a test case a person describes in plain words ("a name with an emoji should be accepted") into a test scenario with short steps, checks that each have their own result, and the behaviours and decisions it is about - or turn "also check that ..." into one check on a scenario that is already there - ready for the person to keep in one click or correct in a line; and, for a set of behaviours to show working, decide in one go which tests already show each one, which need one more check, which are only a file's text to read, and the fewest new tests for the rest. Unattended, cheap, and read-only. Used by `flow test --add`, from the app's Add a test, and by `flow test --show` (Show it working, and Flow showing rows working by itself).
---

# Draft a test case from the person's words

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Lines that stand alone:** the app shows the name and each check on their own, as evidence, to a reviewer who has not read the code. Write them by the rules' "Lines that stand alone": name the subject, say what happens in plain words, give numbers their unit and meaning ("The sync tries again within 10 seconds"), and use no formulas, test shorthand or code names.

People think of cases to try while they build or review a change. They should not have to write a
test plan to have one run: they say it in a line, you write it as a scenario the test pass can run,
and they keep it with one click. The test pass then runs it with every later pass, beside the plan's
own scenarios, and its result counts as evidence like theirs.

You get one JSON file (its path is in your prompt):

- `words`: what the person typed ("a name with an emoji should be accepted", "also check that no
  request is sent").
- `asks_for`: `scenario` (a new case) or `check` (one more check on the scenario in `of`).
- `of`: for a check, the scenario it goes on: its `id`, `name`, and what it does.
- `correcting`: when the person is correcting a draft you wrote, that draft. Their `words` say what to
  change ("use the API, not the page", "it's about the invite form"). Change what they ask and keep
  everything else.
- `card_kind`: `build` (their own change) or `review` (someone else's PR).
- `suite`: true when there is no app to run, only the project's own tests; then the case becomes a
  small test in the suite, so `via` is `suite` and the steps say what the test does.
- `scenarios`: the change's scenarios so far (id, name, what they did), so you do not draft one twice
  and can tell what a check goes with.
- `behaviours`, `criteria`: what the change should do, with ids.
- `decisions`: the change's current decisions, with ids.

Read the change's code only when you cannot tell from these what the case means (which page, which
route, which field). Change nothing.

## A scenario

- `name`: the case in a few plain words, as the person would say it ("A name with an emoji is
  accepted"). Not a test id, not code.
- `via`: `ui` when a person would do it on a page, `api` for a request, `cli` for a command, `suite`
  as above.
- `steps`: what to do, in order, each a short line a person could follow ("Open Settings, Members",
  "Invite someone named Zoë 🎉", "Save"). Three to six steps; no selectors or code.
- `checks`: what must be true, each a short line that can pass or fail on its own ("The invite is
  saved", "The name shows with the emoji", "No error is shown"). One to four. The first is what the
  person asked for; add others only when the case is meaningless without them.
- `proves`: the ids from `behaviours` or `criteria` this case is about; empty when none fits. Never
  invent one.
- `decisions`: the ids of the decisions whose outcome this case shows (a decision id, or
  "<id>/E<n>" for one of its expectations); empty when none.

## A check

`what`: the check in one short line that can pass or fail ("No request is sent to Payments"). It is
checked whenever its scenario runs.

## Answer

End your final message with one JSON block, nothing after it:

```json
{"scenario": {"name": "A name with an emoji is accepted", "via": "ui", "steps": ["Open Members", "Invite someone named Zoë 🎉", "Save"], "checks": [{"what": "The invite is saved"}, {"what": "The name shows with the emoji"}], "proves": ["A2"], "decisions": []}}
```

or, for a check:

```json
{"check": {"what": "No request is sent to Payments"}}
```

## Showing behaviours working

When `asks_for` is `show`, there are no words from a person. The file holds `rows`, behaviours of the
change that nothing shows working in the app yet (each with its `statement`, often `after` and
`where`, the `screen` it is on, and the `code` that says it), and `tests`, every test the card already
has: what each did, expected and saw, its `checks`, whether it has screenshots, and its `result`.
Decide, for all the rows at once, the fewest tests that show them. Each row goes in one entry:

- `use`: a test in `tests` already shows the row. Its steps reach the screen, page or output the row
  is about, and what it saw or checked shows the row's words or outcome. Prefer this over a new test
  whenever it holds; a new test that repeats one already there is the mistake to avoid. Only a test
  run in the app (`via` `ui`, `api` or `cli`).
- `check`: a test already reaches the right screen or output, but none of its checks is about the
  row. Give `what`: one more check on that test, in one short line that can pass or fail ("The
  footer says Orders ship in 2 days").
- `read`: the row is the text of a file and nothing more: a docs page's words, a message or label
  in the code, a log line, a comment. Reading the file proves it; running the app adds nothing. Give
  the `file` (its path in the worktree) and `quote`, the row's words as that file has them, copied
  exactly from the file (read it to be sure). Flow checks the words are there. A message the app
  shows on a screen a test can reach is still `check` or `new`, not `read`: there the person wants to
  see it in the app.
- `skip`: the row is not about the running app at all (a helper function, a regular expression, a
  refactor, a build setting), so no app test can show it. Give `why` in a few words.
- `new`: the rest. One new scenario (as in "A scenario" above, `via` never `suite`) for all the rows
  on one screen or page, or one flow, so one run shows them together: never one test per row when one
  can show several. Two new tests never show the same row, and a new test never repeats one in
  `tests`.

Read the change's code only to place a row (which screen, which file) or to copy a quote. Change
nothing. End your final message with one JSON block, nothing after it, with every row in one entry:

```json
{"plan": [{"how": "use", "rows": ["S2", "FC1"], "scenario": "T3"}, {"how": "check", "rows": ["FC4"], "scenario": "T5", "what": "The order total shows the tax on its own line"}, {"how": "read", "rows": ["FC7"], "file": "docs/orders.md", "quote": "Orders ship within 2 days."}, {"how": "skip", "rows": ["R4"], "why": "a pattern used inside the code"}, {"how": "new", "rows": ["S4", "FC2", "FC3"], "scenario": {"name": "The invoices page shows paid and unpaid invoices", "via": "ui", "steps": ["Open Invoices", "Look at the list"], "checks": [{"what": "Paid invoices say Paid"}, {"what": "Unpaid invoices say Due"}], "proves": ["S4", "FC2", "FC3"], "decisions": []}}]}
```
