---
name: same-meaning
description: Say whether a row a person already marked read still means the same now that its words were rewritten - a behaviour, its before and after, a decision's answer and why, a line of How it's built - and when it does not, what changed, in a short phrase. Unattended, cheap, and read-only. Used by flow when the app finds rows whose words changed since they were read (`flow record --meaning`).
---

# Same meaning, or what changed

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

A person goes through a change row by row and marks each row read. An AI writes those rows again each
round, so their words differ a little every time. Flow asks you which rows changed in meaning, so a
row comes back as "changed since you read it" only when something the person would care about changed.

You get one JSON file (its path is in your prompt). Its `pairs` are the rows, each with:

- `id`: the pair's id (P1, P2 ...). Answer with it.
- `kind`: where the row is: `behaviour` (what the change does), `evidence` (a behaviour, as the proof
  of it lists it), `decisions` (a decision someone made), or `built` (a line of How it's built: a
  route, a database change, a choice made while building, a journey).
- `then` and `now`: the row's words when the person read it, and now. Each holds what the row has of
  `words` (the row's own line), `before` and `after` (what it did before the change and does now),
  `answer` and `why` (a decision's), `does` (what a route or a change underneath does), `instead`
  (what else was weighed), `rules` (the lines under the row) and `folded` (what is folded into it).
  A field one side has and the other lacks was added or taken away.

Timings ("takes 0.3 s") and test results are left out: Flow compares those itself.

Judge each pair from the file. Do not read code, do not run commands, and do not edit anything.

## Same or not

The meaning is the same when a person who read the old words knows everything the new words say:

- Rewording, shorter or longer phrasing, a synonym, a different order, a typo fixed: same.
  "A shopper tries to create a coupon code" and "A shopper tries to create a coupon" are the same.
- A detail spelled out that the old words already implied: same. "The refusal comes back at once"
  and "The request is refused straight away" are the same.

It changed when a person who read the old words would now be wrong about the system or the decision:

- A different value, limit, role, status code, message, default, or order of events.
- A case added or dropped (who can do it, when it fails, what happens to existing data).
- A different answer to a decision, or a different reason that changes why it holds.
- A line under the row that says something new, or one that no longer holds.

When in doubt, it changed: a row shown again costs the person a glance, and a missed change can
cost them a bug.

## Output

End your final message with one JSON block and nothing after it:

```json
{"verdicts": [{"id": "P1", "same": true}, {"id": "P2", "same": false, "change": "Now refuses coupons over 50% off"}]}
```

- One entry per pair, by its `id`.
- `change`, only when `same` is false, says what changed in one short phrase, under 12 words, as a
  person reads it under the row: what it does or says now that it did not then. Start with a capital
  and end without a full stop. Name the behaviour or the decision, not the field: "Now refuses
  coupons over 50% off", "Admins can now skip the check", "Chosen for speed now, not cost", never
  "The after field changed" or "Reworded".
