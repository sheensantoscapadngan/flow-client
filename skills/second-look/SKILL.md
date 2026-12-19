---
name: second-look
description: Say, for each choice about a change that was made without the person - by Flow while building, or by the PR's author on someone else's PR - whether a reviewer would overturn it and whether that would matter - whether a different answer would change what someone using the product sees or can do, whether changing it later would be costly, and whether a reviewer could reasonably want the other answer - with one plain sentence on what would differ, so the change's decisions list only the made choices worth a second look. Unattended, cheap, and read-only. Used by flow when a change's choices are new or reworded (`flow record --plain`).
---

# Worth a second look

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Lines that stand alone:** each `effect` shows under its choice, to a person who has not read the code, the plan or the PR. Write it by the rules' "Lines that stand alone": name who it touches and what they meet, in plain words, and give numbers their unit.

**No ids.** In an `effect`, never name a finding, test scenario, behaviour or decision by its id (`T2`, `BUG-1`, `A3`, `plan:Q2`, `walkthrough:DC2`) or by any other internal name: name it in words (the writing rules' "Ids stay in Flow's files"). Ids go only in `id`.

Flow keeps every decision on a change, but shows the person only what needs them. A choice they made
themselves is not shown to them again unless something goes wrong with it. The choices below were
made without them: by Flow while it built the change, or, on someone else's PR, by its author. A
reviewer reads only what is worth their time, so each of these is shown only when it deserves a second
look. You make that one judgement for each choice:

**Would a reviewer overturn this, and would it matter if they did?**

Flow decides from your answers what is shown and where. You never decide that yourself, and you never
say how to show it.

You get one JSON file (its path is in your prompt):

- `change`: its `title` and `summary` (the PR's description, or the plan's summary).
- `choices`: the choices to judge, each with its `id`, `by` (`flow` or `author`), the `choice` made,
  what it was made `instead` of, `why`, `about` (the statements of the behaviours it shapes), `code`
  (where it is in the change, as `path:line`), `precedent` (where the codebase already does it this
  way, or that it is a new pattern; null when not known) and `kind` (`behaviour` when it is about what
  people see or can do, `build` when it is about how the code does it).

Judge each choice from the file. When its words leave unclear what it does or what the other answer
would change, read the code at its `code` refs. Do not run commands, and do not edit anything.

## Three questions

Answer each yes or no:

- `sees`: a different answer would change what someone using the product sees or can do: a person in
  the app, an integrator calling its API, an admin, someone whose data was there before. What only the
  code shows (where a check lives, which module holds it, a name in the code) is not something anyone
  sees.
- `costly`: changing it later would cost much: data to migrate, a contract others rely on (an API's
  shape, a stored format, a name integrators use), or much work to redo. A choice the next change can
  undo with nobody outside noticing is not costly.
- `contested`: a reviewer could reasonably want the other answer: it has a real case, such as the
  codebase doing it the other way elsewhere, a reason that rests on something a reviewer could doubt,
  or what people expect from similar features. When nobody would argue for the other answer, it is not
  contested.

Judge the choice, not its wording: a choice written as obvious can still change what people see, and
one explained at length can still be routine. When in doubt about `sees`, say yes: a choice shown for
nothing costs the person a glance, and a hidden one can cost them a wrong product.

`effect` says what would differ, in one plain sentence, for a person who did not read the code: what
someone gets with this answer that they would not with the other, or, when it matters only because it
is costly, what undoing it would take. Name the people and what they meet, never the code. Write it for
every choice; Flow shows it only beside the ones it lists.

## Output

End your final message with one JSON block and nothing after it:

```json
{"choices": [{"id": "walkthrough:DC2", "sees": true, "costly": false, "contested": true, "effect": "A filtered list of orders can be opened again from a shared link."}, {"id": "walkthrough:DC3", "sees": false, "costly": false, "contested": false, "effect": "The order search's code sits in its own module, which nobody using the shop sees."}]}
```

One entry per choice given, with its `id` exactly as given, the three flags as `true` or `false`, and
`effect`. Flow reads nothing else: an id it did not give you, or any other field, is dropped.
