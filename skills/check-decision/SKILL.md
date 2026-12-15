---
name: check-decision
description: Check one decision a person just recorded against the change's other current decisions, the plan's intended behaviour, and the decisions already made on the repository's other changes, and say which ones it contradicts. Unattended, cheap, and read-only. Used by flow when a decision is recorded (`flow record --add-decision`, the app's Record a decision) or made with `flow decide`.
---

# Check a decision for conflicts

Flow keeps a living record of what people decided about how the system behaves. When someone
records a new decision, you check whether it contradicts a decision that still stands, so the
person hears about it now rather than when the code disagrees with itself.

You get one JSON file (its path is in your prompt):

- `decision`: the new decision: `question`, `options`, `chosen`, `why`, `about` (behaviour ids),
  `from` (the conversation it came from, with the person's words), and `supersedes` (a decision it
  replaces on purpose, when it names one).
- `card_decisions`: the change's other current decisions, each with an `id`.
- `behaviours`: the change's behaviours: the plan's intended ones and what was built.
- `plan`: the path of the change's plan.md, when it has one. Read it only if the decision is about
  the plan's intended behaviour and the behaviours above leave it unclear.
- `lineage_decisions`: current decisions other changes made about earlier or later versions of the
  behaviours this decision is about (the record links a behaviour to the one it continues, changes or
  replaces). Each has an `id` of the form `<card>/<decision id>`, the `behaviour` and its
  `behaviour_statement`, and the `relation` between the two versions. These are the likeliest
  conflicts: look at them first.
- `repo_decisions`: current decisions from the repository's other changes, newest first, each with an
  `id` of the form `<card>/<decision id>` and the change's title.

## What counts as a conflict

A conflict is two decisions that cannot both hold for the same behaviour: "invites expire after 7
days" against "invites never expire"; "only admins can export" against "members can export their
own data" when the second includes what the first forbids.

A decision on another version of the same behaviour that this one contradicts is a conflict, even
when this change changes that behaviour on purpose: the person settles it by saying this decision
supersedes that one. A decision whose `supersedes` names it is not a conflict with it.

Not conflicts:
- a decision that refines or narrows another without contradicting it;
- decisions about different things that share words;
- a decision that changes this change's own intended behaviour on purpose and says so in its `why` (that is a
  change of mind; flow shows it as superseding, not as a conflict), unless another current decision
  still depends on the old behaviour;
- a choice between implementation details that changes no behaviour.

Against the plan's behaviours, a conflict is a decision that makes an intended behaviour impossible
while that behaviour stands. Report it with the id of the decision in `card_decisions` that settled that
behaviour; when no decision settled it, leave it out (flow does not flag a behaviour with no
decision behind it).

Judge only from what the file gives and the plan. Do not read code, do not run commands, and do not
edit anything. When in doubt, it is not a conflict: a false alarm costs the person more than a
missed one.

## Output

End your final message with one JSON block and nothing after it:

```json
{"verdict": "conflict", "conflicts": [{"id": "org-invites/plan:Q2", "why": "‘Org invites’ decided invites never expire; this change makes them expire after 7 days."}]}
```

- `verdict`: `clear` or `conflict`.
- `conflicts`: one entry per contradicted decision, using an `id` exactly as the file gives it;
  `why` says in one sentence what cannot both be true, in plain words, naming the behaviour and not
  the code. Empty when the verdict is `clear`. The person reads it as it is: call the work a change
  and name an earlier one by its title, never "card".
