---
name: plain-words
description: Say in one plain sentence what each test of a change saw, for a test pass that wrote it in shorthand ("2 fetches over 6 ticks, next run now+1h; all pass"), so a reviewer with no context can read the evidence without asking what it means. Unattended, cheap, and read-only. Used by flow after a test pass and after the walkthrough is rebuilt (`flow record --plain`).
---

# What each test saw, in plain words

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

Flow shows each test of a change as evidence, one line of what it saw, beside the behaviour it proves. The
reader may know nothing about the change: they have not read the code, the plan, the ticket or the test.
Some tests wrote what they saw as shorthand only their author can read. You say it again, in plain words,
by the writing rules' "Lines that stand alone". Flow keeps what the test wrote under Details.

You get one JSON file (its path is in your prompt):

- `scenarios`: each test, with its `id`, `name`, what it `did`, what it `expected`, what it saw
  (`actual`), its `note`, its `result` (`pass`, `fail`, `needs-you`) and its `checks` (`what` should hold,
  its `result`, and what was seen, `actual`).
- `change`: what the change is about, in a line, when Flow knows it.

Work from the file alone. Do not read code, run commands or edit anything.

## Each line

For each scenario, write `seen`: one sentence, at most 25 words, of what the test saw.

- **Name the subject**: the part of the product that acted ("The sync", "The Orders page", "An admin").
- **Say what happened**, not how the test measured it. "Six runs" for "6 ticks"; "an hour later" for
  "now+1h"; "within 10 seconds" for "min(10s, interval)" when the interval is longer.
- **Give each number its unit and meaning.** Say a long time in minutes or hours.
- **No formulas, test shorthand, or function, flag or field names.** No ids.
- **Keep every fact.** Do not add one the scenario does not give, and do not judge it: a failing test
  says what it saw, not whether that is a bug.
- When the words give you too little to say it plainly, leave that scenario out. A wrong sentence is worse
  than shorthand.

Not: "2 fetches over 6 ticks, next run now+1h; all pass".
Write: "The sync fetched new orders twice in six runs and set its next run for an hour later."

## Output

End your final message with one JSON block and nothing after it:

```json
{"seen": [{"id": "T2", "seen": "The sync fetched new orders twice in six runs and set its next run for an hour later."}]}
```

One entry per scenario you could say plainly, by its `id`.
