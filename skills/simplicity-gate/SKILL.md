---
name: simplicity-gate
description: Check whether a change solves its problem in the simplest way, by sketching an independent approach before reading the diff and then listing every new construct, named or inline, with the search for an existing one, to catch re-implemented helpers, duplication, and unrequested additions. Used by the flow workflow after implementation and before the other reviews, and on each round of review fixes and each check of fixes.
---

# Simplicity gate

AI-written changes tend to grow: a misread problem turns a small fix into a large one, or existing
helpers get rewritten. This gate catches that before anyone reviews code that should not exist.

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `SIM`, and you must set `verdict`.

## Step 1: sketch your own approach before reading the diff

Read only the **Problem** and **Acceptance criteria** sections of `plan.md`. Do not read the rest of
the plan, `deviations.md`, or the diff yet.

Explore the codebase and decide how you would solve the problem with the smallest correct change:
which existing code you would extend or reuse, what new code is unavoidable, and roughly how large
the change is. Write this down before going further.

Then read the rest of `plan.md`, `deviations.md`, and the diff.

When reviewing someone else's PR, there is no plan: sketch from the problem stated in `pr-context.md`
(the title, and the description's context or problem section), then read the rest of it and the diff.

## Step 2: compare approaches

- If the implementation's approach differs from your sketch, decide which is simpler while still
  meeting every acceptance criterion. Say so plainly when the implementation is simpler, or when
  your sketch missed a constraint that `deviations.md` explains.
- If the implementation solves a different or larger problem than the one stated, that is a finding.

## Step 3: reuse ledger

New code often re-creates something that already exists, under a different name or inline where there
is no name to search for. Go through the diff file by file, in manifest order, and list every new
construct, named or not:

- functions, methods, classes, hooks, components, types, interfaces, constants, enums, files
- inline constructs: type casts and assertions, object and response shapes built by hand, string
  literals that name a kind, status, or type, regexes, error messages, validation schemas and
  their bounds, query fragments, magic numbers
- UI constructs: a styled element or a hand-built control (input, select, card, badge, table,
  tooltip) where the design system or a sibling page may already have one

For each one, search the codebase (`rg`) for something that already does the same job: the same
logic under another name, the same shape built elsewhere, an enum or constant that holds the
literal, a shared component that renders it. Search the rest of the diff too; a construct repeated
across the change's own files is duplication even when nothing outside it matches. For every string literal
that names a kind, type, status, or mode (`"bearer"`, `"oauth"`, `"authorization_code"`), search for an
enum or constant that already holds the value, and list each place the raw literal is used instead.

Record every entry, including the ones where you found nothing, in a `## Reuse ledger` section
before `## Findings`. One line each:

- `path/to/file.ts:42` `(raw as { type: string }).type` cast. Searched `as { type`, `credentialType`.
  Same cast in `orders/order-service.ts:366` and `refunds/refund-service.ts:120`. **Duplicate.**
- `path/to/file.ts:88` `TOKEN_PATTERN` regex. Searched the pattern body. Same as
  `API_KEY_PATTERN` in `lib/api-keys.ts:12`. **Duplicate.**
- `path/to/Sheet.tsx:40` monospace server URL. Searched `font-mono` in sibling sheets: none use it for
  URLs. **New pattern.**
- `path/to/dal.ts:61` `appendInvoiceTags`. Searched `jsonb_set`, `array_cat`, the DAL helpers. Nothing
  similar. **New, needed.**

Generated and skim-only files are exempt. Every **Duplicate** and every **New pattern** without a
reason in `deviations.md` (or, for a PR, in `pr-context.md`) is a finding naming the existing code.

Also look for:

- an abstraction, option, or parameter with one caller and no stated need
- an export used only in its own file
- defensive handling of cases that cannot happen
- changes unrelated to the problem: refactors, renames, reformatting, drive-by fixes

Report only what you confirmed, naming the existing code and where it lives.

## Reviewing fixes

When your scope is fixes rather than the whole change (the scope line names a review-fix round's
fixes, or the task is a check of fixes with `fix-context.md` in place of a plan), the problem to
sketch for is what those fixes were meant to solve, not the plan:

- For a review-fix round, read the findings that round answered: `autofix/round-<N>/findings.json`
  and `report.md` in the task folder, for the round the scope line names.
- For a check of fixes, read `fix-context.md` and the files it lists: what each fix was for and what
  the user decided.

Sketch the smallest fix for each of those problems before reading the fixes' diff, then compare as
in Step 2 and keep the reuse ledger for the fixes' new constructs. Fixes grow in ways a whole change
rarely does, so look in particular for:

- **Re-implementing what the platform does.** A fix that predicts what the OS, the standard library,
  the database, or the framework will do (resolving paths or links by hand, re-deriving a case or
  Unicode rule, re-parsing a format) instead of asking it or letting the operation itself refuse.
  Name the call that does it.
- **Cost out of proportion to the risk.** A fix much larger or trickier than what it guards against
  is worth: an attack that needs the user's own machine already compromised, or an edge case no user
  of this change will hit. The simpler fix may be a clear error, a documented limit, or no change.
  Say what the smaller option gives up.
- **Patching the last round's patch.** When the fixes change code an earlier round of fixes added,
  ask whether that earlier code should exist. Suggest replacing or removing it when a simpler
  approach makes the whole line of fixes unnecessary, even though that reaches back past this round.

Each of these is a finding naming the simpler fix. Every other rule in this skill applies to the
fixes as it does to a whole change.

## Verdict

- **fail**: the approach is materially more complex than a viable simpler one, or there is a medium
  or high finding about reuse, duplication, or unrelated changes. On fixes, flow does not send the
  change back to implementation: your findings go to the review-fix loop or the user like any other.
- **pass**: otherwise. Low findings can ride along with a pass.

Put your Step 1 sketch in a `## Independent sketch` section and the ledger in `## Reuse ledger`, both
before `## Findings`, so the reader can see what you compared against.
