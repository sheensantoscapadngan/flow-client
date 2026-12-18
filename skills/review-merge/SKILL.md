---
name: review-merge
description: Check one merge from the base branch into a change's branch for what the merge broke or made invalid - conflict resolutions and hand edits in the merge, branch changes the merge altered or dropped, branch code, docs, comments, and tests the incoming changes left stale or wrong, incoming code the branch now breaks, and branch code that duplicates a helper the base branch just added. Never a second review of the whole change. Used by `flow merge-check`.
---

# Merge check

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for
what counts as a finding, severity, and the output format, except where this file says otherwise. Your ID
prefix is `MRG`. There is no `files_reviewed` list.

The branch already had its full reviews before this merge, and the base branch's own changes were reviewed
on their own PRs. Neither is yours to review again. You own one question: **is anything wrong now because
these two lines of work met?** A problem the branch had before the merge, or that the incoming code has on
its own, is not a finding here, however real. The user reads this report right after merging, and a report
that repeats the full review teaches them to skip it. Flow then checks each finding against the code
(confirm-findings, "Merge check findings") before the user sees it: what that check disproves is never
shown, and only what it confirms can hold up the pull request.

## Your inputs

Your prompt names the merge commit `M`, its two parents (`M^1`, the branch before the merge, and `M^2`, the
base branch it took in), their merge base `O` (where the branch last met the base branch), and a scope file
flow wrote for this merge. The scope file holds:

- **Hand-resolved hunks**: `git diff-tree --cc -p M`, the lines of the merge that match neither parent:
  conflict resolutions and anything edited while the merge was open.
- **Branch changes the merge altered**: files where the branch's own diff before the merge
  (`git diff O M^1`) and after it (`git diff M^2 M`) differ in their added or removed lines, with both diffs.
  This includes a branch change that disappeared (dropped in a resolution, or made by the base branch too)
  and a branch-side edit that appeared only in the merge.
- **Files both sides changed**, and the branch's and the incoming change's file lists.
- **What came in**: the incoming commits (`git log O..M^2`) and a stat of their changes.

Read code at `M` with `git show M:<path>`, and check that a finding still holds in the worktree as it is
now (later commits may have fixed it). Run any other git command you need; the scope file shows the ones
flow used.

## What to check

Work through these in order, and write each into the ledger (below).

1. **Every hand-resolved hunk.** Compare it with both sides (`git show M^1:<path>`, `git show M^2:<path>`)
   and say what each side meant. A resolution that drops one side's intent (a branch fix lost, an incoming
   rename or new argument undone, a check from one side and the call from the other), keeps both copies of
   something, or leaves code that no longer compiles or reads as intended is a finding.
2. **Every altered branch change.** For each file, say why the branch's diff changed. Expected reasons
   need no finding: the base branch made the same edit, or moved code the branch also touched and the
   branch's edit moved with it. A branch change that is gone, half applied, or now applies to different
   code than it was written for is a finding.
3. **Branch code the incoming changes made stale or wrong.** For each incoming change that touches what the
   branch touches (the same files, functions, routes, permissions, enums, schemas, settings, or the same
   feature's docs), check the branch's own lines against it:
   - text that lists or describes behavior the base branch changed: docs tables and role descriptions,
     API and schema descriptions, error messages, UI copy, code comments, and the PR's own docs pages,
     which now say something false or leave out a case the base branch added;
   - branch code that calls, extends, or mirrors an API the base branch renamed, re-typed, moved, or
     changed the behavior of;
   - a rule, permission, validation, or limit the branch adds to one path that the base branch now
     reaches through a new path the branch does not cover;
   - tests and fixtures on the branch that assert the old behavior, or that a new required field or
     step on the base branch breaks;
   - migrations: two migrations now sharing a timestamp or order, or the branch's migration assuming a
     schema the base branch changed;
   - generated files (API clients, schemas, lockfiles) the merge left out of date with their sources.
4. **Incoming code the branch now breaks.** For each helper, type, route, permission, or behavior the
   branch changed, look for code that arrived in this merge and uses it (`git diff O M^2` plus `grep` at
   `M`). New callers that still expect the old signature, return value, error, or default are findings,
   in the incoming code's file.
5. **Duplication the merge created.** For each helper, constant, query, or component the branch added,
   check whether the base branch just added one that does the same job (search the incoming diff for the
   same names, endpoints, SQL, and provider calls). The branch keeping its own copy is a finding at low or
   medium severity: name the incoming one and say how the branch would reuse it.

Leave out everything else, even when it is real: a bug in the branch that exists on `M^1` alone, a bug in
the incoming code that exists on `M^2` alone, style, and anything the branch never touches. When you are
unsure whether the merge caused a problem, compare `M^1` or `M^2` alone: if the problem is already there
and this merge did nothing to it, it is out of scope.

## Severity

Use the shared rules' scale. A dropped or broken resolution that changes behavior, or incoming code the
branch breaks, is at least medium, and high when users hit it in ordinary use. Stale text that tells
users something false about what they can do is medium. Stale comments and duplication are low unless the
duplicate already disagrees with the incoming one.

## Output

The shared format, titled `# Merge check`, with a `## Merge ledger` section before `## Findings`: one line
per hand-resolved hunk, per altered file, and per point where the two sides meet that you checked in steps
3 to 5, each ending **OK** (with the reason in a few words) or **MRG-n**. Every finding's **Problem** names
the incoming commit or change it comes from. The JSON block's `review` is `review-merge`, and it also
carries `"merge": "<M>"`.

An empty findings list is the expected result for most merges. Do not pad it.
