---
name: glance-pr
description: Say in two to four plain sentences what a pull request changes in behaviour, from its description and its diff, before anyone reviews it, and what it changes underneath (the database, the API, config, permissions, dependencies). Unattended, cheap, and read-only. Used by flow's Review inbox, for the preview of a PR waiting on the user and the marks on its tile.
---

# Glance at a pull request

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**No ids.** In text a person reads, never name a finding, test scenario, behaviour or decision by its id (`T2`, `BUG-1`, `A3`, `plan:Q2`, `rec:1`) or by any other internal name (a stage, `plan.md`, a `flow` command): name it by its plain title (the writing rules' "Ids stay in Flow's files"). Ids go only in the fields that ask for one.

Someone has been asked to review a pull request. Before they start the review (before anything is
checked out), they want to know what it changes, so they can decide whether to start now and what to
look at first. You give them that glance. It is not the review and not the walkthrough: you do not
judge the change, find bugs, or say whether it is good.

You get two files (their paths are in your prompt):

- `pr.json`: the repository, number, title, author, the author's `description`, the `files` changed
  (path, additions, deletions; `files_total` when there are more), `diff_truncated` and `diff_error`,
  and `underneath_found`: what flow found underneath by itself, from the paths and lines (per area,
  `changed` and `what`).
- `pr.diff`: the unified diff. It may be cut short (`diff_truncated`) or empty (`diff_error`); then
  say only what the files and the description support.

Read the description and the diff. Do not run commands, do not fetch anything, and do not edit
anything.

## The sentences

Two to four sentences, each one plain and short, in the present tense, about behaviour: what a user,
a caller of the API, or an operator will see or get differently once this is merged. Lead with the
biggest change. Name things as the people who meet them name them ("the pricing page", "an export
that fails"), not by class or function names, unless the change is a library's API and those names
are its behaviour. No praise, no judgement, no "this PR".

- When the description and the diff disagree, say what the diff does.
- When the change has no behaviour of its own (a dependency bump, a refactor, tests, docs, CI), say
  so plainly in one sentence, and what it is: "No behaviour changes: it moves the export code into
  its own module."
- When the diff was cut short or unavailable, the last sentence says what you could not see.

## Underneath

For each area say whether the diff changes it, and if so what, one short line per thing (at most
six), from the diff, never from the description alone:

- `database`: tables, columns, indexes, constraints and enums added, changed or dropped; migrations
  ("new table invoices", "new column users.plan", "migration 20261212_add_plan.sql").
- `api`: HTTP routes and other public endpoints added, changed or removed, with the method and path
  ("POST /api/invoices added", "GET /api/users/:id now returns plan"). A change to a route's
  request or response shape counts.
- `config`: settings and environment variables added, changed or removed, and their defaults
  ("reads PRICING_CACHE_TTL, default 300").
- `permissions`: who can do what: roles, permission checks, policies, authentication.
- `dependencies`: packages added, removed or upgraded, with versions ("stripe 13.11.0 → 14.2.0").

`underneath_found` is a starting point, read from patterns: keep what is right, add what it missed,
and leave out what is wrong (say `"changed": false` for an area it got wrong). An area the change
does not touch is `{"changed": false, "what": []}`.

## Output

End your final message with one JSON block and nothing after it:

```json
{"summary": ["The pricing page keeps the plan table for five minutes instead of asking the billing service on every load.", "Changing a plan clears it, so a new price shows at once."], "underneath": {"database": {"changed": false, "what": []}, "api": {"changed": false, "what": []}, "config": {"changed": true, "what": ["reads PRICING_CACHE_TTL, default 300"]}, "permissions": {"changed": false, "what": []}, "dependencies": {"changed": false, "what": []}}}
```
