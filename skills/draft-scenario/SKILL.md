---
name: draft-scenario
description: Turn a test case a person describes in plain words ("a name with an emoji should be accepted") into a test scenario with short steps, checks that each have their own result, and the behaviours and decisions it is about - or turn "also check that ..." into one check on a scenario that is already there - ready for the person to keep in one click or correct in a line. Unattended, cheap, and read-only. Used by `flow test --add`, from the app's Add a test.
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
