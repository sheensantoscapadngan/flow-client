---
name: check-decision
description: Check one decision a person just recorded against the change's other current decisions, the plan's intended behaviour, and the decisions already made on the repository's other changes, and say which ones it contradicts; for a change made after the build, also whether it changes what the change is for, whether the code already does it, and whether it is about how it's built. Unattended, cheap, and read-only. Used by flow when a decision is recorded (`flow record --add-decision`, the app's Record a decision) or made with `flow decide`.
---

# Check a decision for conflicts

Flow keeps a living record of what people decided about how the system behaves. When someone
records a new decision, you check whether it contradicts a decision that still stands, so the
person hears about it now rather than when the code disagrees with itself.

**No ids.** In a `why`, which the person reads, never name a finding, test scenario, behaviour or decision by its id (`T2`, `BUG-1`, `A3`, `plan:Q2`, `rec:1`) or by any other internal name (a stage, `plan.md`, a `flow` command): name it by its plain title (the writing rules' "Ids stay in Flow's files"). Ids go only in the fields that ask for one (`id`).

You get one JSON file (its path is in your prompt):

- `decision`: the new decision: `question`, `options`, `chosen`, `why`, `about` (behaviour ids),
  `from` (the conversation it came from, with the person's words), `supersedes` (a decision it
  replaces on purpose, when it names one), and `after_build` when the person made it after the change
  was built (see "A change after the build").
- `code`: only for a decision with `after_build`: the change's `worktree` (the code as it is now) and its
  `changed_files`, where to start reading.
- `card_decisions`: the change's other current decisions, each with an `id`.
- `card_conflicts`: the change's conflicts that still stand, each as `decision` and `with` (two ids)
  and the `why` flow gave when it found it. The new decision may be the person's answer to one.
- `card_questions`: the plan's questions still open on this change, each with an `id`, the `question`
  and its `options`. The new decision may close one (see "Questions it closes").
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
  change of mind; when a decision in `card_decisions` settled that behaviour, list it in `replaces`),
  unless another current decision still depends on the old behaviour;
- a choice between implementation details that changes no behaviour;
- a note about the work or about Flow itself ("try the import first"): it says nothing about how the
  product behaves, so nothing can contradict it;
- a decision that describes a fault: code that is simply wrong, put as a choice ("compare dates before
  the end date" where orders on the last day go missing). That is a defect, not a decision anyone
  made: never report a conflict with it.

Against the plan's behaviours, a conflict is a decision that makes an intended behaviour impossible
while that behaviour stands. Report it with the id of the decision in `card_decisions` that settled that
behaviour; when no decision settled it, leave it out (flow does not flag a behaviour with no
decision behind it).

## Answered again

The new decision is newer than everything in `card_decisions`. When it answers the same question as
one of them again, it takes that one's place: the person decided it again, so newest wins. List
that decision in `replaces`, not in `conflicts`. The answer may be the same or the opposite. The
words of the question may differ: "Risk: an empty export reads as an error" and "Should an empty
export show an error?" ask the same thing. Look at `card_conflicts` first. When the new decision
settles the question a standing conflict is about, list the side it answers again. The conflict
then ends.

Only this change's own decisions go in `replaces`, by an `id` from `card_decisions`. A decision
that only touches the same behaviour, or adds a detail to another, does not replace it. When in
doubt, leave it out.

## Questions it closes

A choice can settle a question that is still open: it answers it ("exported files are deleted after
30 days" answers "How long are exported files kept?"), or it makes it moot ("the export is a download,
never an email" leaves nothing to decide in "Which address gets the export email?"). List each such
question of `card_questions` in `closes`, with the answer the choice gives it in a few plain words: an
option's own words when the choice picks one, else what follows for it ("Not needed: the export is
never emailed"). A question the choice only touches, or one it leaves something to decide in, stays
open: leave it out. When in doubt, leave it out: the person answers it themselves.

## A change after the build

Only when the decision has `after_build`: the change is built, and the person decided something about
what it does or how it's built, from any way of recording it (a new decision, one that replaces an
earlier one, a proposal from a chat). Flow makes the code follow it as a fix and brings the plan in
line. Say three more things about it.

**A change of direction.** Making it here is right for an adjustment ("leave out archived orders",
"refuse a blank name", "use a background job instead of polling"). It is wrong when the decision
changes what the change is for: its goal, or most of its acceptance criteria ("export invoices
instead of orders", "make it a scheduled email instead of a download"). Then it is a new change, not
a fix to this one. Read the plan's goal and criteria to judge it. Say so in `direction`, in one plain
sentence that names what the change was for and what the decision makes it ("This change exports
orders; this makes it export invoices instead."). Leave `direction` out for an adjustment, and when
in doubt: most changes after a build are adjustments.

**Already done.** Read the code (`code.worktree`, starting from `code.changed_files`) and say whether
it already does what the decision says: the person may have changed a decision back to match the code,
or a chat may already have made the change. Only when you found the code that does it, say so in
`already`, in one plain sentence about what the code does, naming no file or function ("Archived
orders are already left out of the export."). Leave it out when the code does something else, when
you did not find it, and when in doubt: Flow then makes it, and making it again costs less than a
change that never happens.

**What it is about.** `kind`: `build` when the decision is about how it's built and leaves what anyone
sees or can do as it is ("use a background job instead of polling", "move this into the orders
service", "share the date helper"); `behaviour` when it changes what someone sees or can do. When it
does both, `behaviour`.

Judge conflicts only from what the file gives and the plan; read code only for "Already done" and
"What it is about", and only for a decision with `after_build`. Do not run commands, and do not edit
anything. When in doubt, it is not a conflict: a false alarm costs the person more than a missed
one.

## Output

End your final message with one JSON block and nothing after it:

```json
{"verdict": "conflict", "conflicts": [{"id": "org-invites/plan:Q2", "why": "‘Org invites’ decided invites never expire; this change makes them expire after 7 days."}], "replaces": [{"id": "rec:2", "why": "Both decide whether an empty export shows an error."}], "closes": [{"id": "plan:Q3", "answer": "Not needed: the export is never emailed"}]}
```

- `verdict`: `clear` or `conflict`.
- `direction`: only for a decision with `after_build` that changes what the change is for (see "A
  change after the build"): one sentence. Leave it out otherwise.
- `already`: only for a decision with `after_build` that the code already follows: one sentence. Leave
  it out otherwise.
- `kind`: only for a decision with `after_build`: `behaviour` or `build`.
- `replaces`: one entry per decision of this change the new one answers again (see "Answered
  again"), using its `id` from `card_decisions`; `why` names the question they both answer, in one
  plain sentence. Empty when there is none.
- `closes`: one entry per open question the new decision answers or makes moot (see "Questions it
  closes"), using its `id` from `card_questions`, with `answer`: the answer the choice gives it, in a
  few plain words. Empty when there is none.
- `conflicts`: one entry per contradicted decision, using an `id` exactly as the file gives it;
  `why` says in one sentence what cannot both be true, in plain words, naming the behaviour and not
  the code. Empty when the verdict is `clear`. The person reads it as it is: call the work a change
  and name an earlier one by its title, never "card".
