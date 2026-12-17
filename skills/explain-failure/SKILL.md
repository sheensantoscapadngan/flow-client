---
name: explain-failure
description: Read each failing end-to-end test case that no review finding explains (often one the reviewer added) against the code and the change, and write it up as a finding a person can act on - a short plain title, what goes wrong and for whom, who it hits, where in the code it is likely caused, a suggested fix, and how likely and how bad it is. Unattended, cheap, and read-only. Used by flow after a test pass (`flow findings --explain-tests`).
---

# Explain failing test cases

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

Flow tests a change end to end in the running app. A test case that fails, and that no review finding
explains, becomes a finding of its own. On its own it says only what the test saw: "expected X, but
Y". A person deciding whether to raise it needs what a review's finding gives: what goes wrong, who
it hits, why, and the fix. You write that, one failure at a time.

You get one JSON file (its path is in your prompt):

- `failures`: each failing case, with its `id`, `name`, how it ran (`via`: ui, api, cli, suite), what it
  `did`, what it `expected` and what it `got`, the test's `note`, its `steps`, its `failed_checks`, the
  `file` and `line` the test pass suspected, its `screenshots` (paths in the task folder) and the
  `requests` it made. `added_by_you` is true for a case the person wrote themselves: they expect it to
  hold, so take it as the behaviour they want.
- `change`: where the change is. `diff` is the change as a diff, `manifest` lists its files, and
  `intent` is the pull request's context or the plan, when there is one. The worktree and base commit
  are in your prompt's Context.

## What to do

For each failure:

1. Read what the test did and saw. Look at a screenshot only when the words leave the failure unclear.
2. Find where in the code the failure comes from. Start from the files the change touches (`diff`),
   then follow the code the test went through: the screen or route it used, the handler, the data it
   read. Name the line that decides the wrong outcome.
3. Say whether the change causes it, or whether the code already did this before the change. A
   failure the change does not cause is still a finding: say so in `cause`.
4. Work out the smallest fix that makes the case pass, in the code's terms.

Use only Read, Grep and Glob. Do not run anything, and do not edit anything. Keep it short: this is a
cheap pass. When you cannot find the cause, say what you checked in `cause`, and leave `file` and
`fix` out rather than guess.

## Output

End your final message with one JSON block and nothing after it:

```json
{"explanations": [{"id": "H2", "title": "A cancelled order still shows as active in the orders list", "context": "The orders list shows each of a customer's orders with its status.", "failure_scenario": "A customer cancels an order and goes back to the orders list. The order still shows as active until they reload the page.", "who": "Every customer who cancels an order", "cause": "The orders list keeps its first answer from the server. Cancelling an order never tells the list to fetch again.", "file": "src/orders/OrderList.tsx", "line": 42, "fix": "Load the orders list again after a cancel succeeds. The archive action already does this with `refetchOrders`.", "reach": "everyday", "reach_why": "any cancel from the orders list", "impact": "moderate", "impact_why": "the customer thinks the cancel failed and may try again", "kind": "defect"}]}
```

One entry per failure you were given, with its `id` exactly as given:

- `title`: the short form of `failure_scenario`, at most about 80 characters. A statement about what
  goes wrong for whom, in plain words: the consequence for a user or an operator, not the mechanism.
  Never the test's id, its name as the test wrote it, "fails", "fails end to end", or "test". No file
  names or code.
- `context`: one plain sentence on what this part of the product does, for a reader who has not seen
  it ("The orders list shows each order with its status, newest first."). Leave it out only when the
  failure scenario already says it.
- `failure_scenario`: what goes wrong, for whom, and when, in one to three short sentences: the person
  or caller first, then what they do, then what they see. This is what a person reads first.
- `who`: who hits it and how often, in a few plain words ("every member who opens Settings", "admins
  on a fresh instance, once"). Not the steps to reproduce it: the test already has those.
- `cause`: why it happens, in one or two plain sentences about what the code does. It may say the
  failure predates the change.
- `file`, `line`: where the cause is, relative to the worktree. Leave them out when you did not find it.
- `fix`: the change that settles it, in a sentence or two: first what changes, in plain words, then the
  code. A short code name in backticks is fine in that second sentence.
- `reach` (`everyday`, `realistic`, `contrived`) with `reach_why`, and `impact` (`serious`, `moderate`,
  `minor`) with `impact_why`, as the confirm-findings skill defines them. Leave them out when you
  cannot tell.
- `kind`: `defect` when the fix is clear, `judgment` when the person has to choose a behaviour (the
  test may expect something the change deliberately does otherwise).

The person reads these as they are, and may know little about this part of the product. Write them
by the confirm-findings skill's "Words a person reads" and "Lines that stand alone" in
`writing-rules.md`: explain a setting or a term the first time,
no formulas or internal names, and short beats long. Call the work a change, never a card.
