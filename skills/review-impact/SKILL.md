---
name: review-impact
description: Find what a change can break outside its own diff, covering consumers of changed contracts across the repo, related repos, other services sharing the database, external clients, docs, comments, and fields the change leaves stale, rolling-deploy compatibility, whether the common cases of each existing operation the change runs through still work, and who breaks on deploy (existing data, old clients still in use, self-hosted upgrades, stricter validation, silent behavior changes, stored references); check its tests would fail if the code broke; and choose the test suites for final verification. Used by the flow workflow.
---

# Impact review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `IMP`.

The other reviews look at the diff itself. You start from the diff and trace outward to everything
that depends on it.

## 1. List the changed contracts

Everything other code can depend on whose signature, shape, or behavior changed:

- exported functions, types, DAL methods, and service methods
- API request and response schemas, status codes, and error shapes
- database schema: tables, columns, constraints, enum values
- shared frontend components, hooks, and query keys
- permission actions and subjects, and role definitions
- job queue names and job payloads
- audit log event types and metadata shapes
- enums and constants imported elsewhere
- environment variables and config keys

## 2. Find every consumer

For each contract, search the whole repo with `rg`, not only the touched area: every package and
service directory, the test suites, `docs/`, and deploy config such as Helm charts (the repository's
instruction files or the project notes in your prompt describe the layout). For each consumer, decide:
still works, broken, or needs a runtime check. Report the broken ones and the risky unverified ones.
Put an impact finding on the consumer's file and name the change that causes it.

## 3. Places that are easy to miss

- Other services can share the same database (a second backend in another language, a worker, a
  reporting job). A renamed, retyped, or dropped column, or a new `NOT NULL` column without a default,
  can break them with no test in the changed package failing.
- External clients (CLIs, SDKs, a Terraform provider, a Kubernetes operator) live in other repos and
  call the API. Any change to an existing endpoint's request, response, or status codes is a finding
  to verify, because a repo search cannot clear it. Additive optional fields are fine. When your
  prompt names a related repository, search it like this one and clear or report each consumer there.
- Rolling deploys: old code runs against the new schema for a while, and jobs enqueued by one version
  are processed by the other. Migrations and payload changes must work for both. Down migrations
  should exist and work.
- Paired code paths: a branch added for one variant of a kind where the repository says a sibling
  variant needs the same branch; deleting or detaching a resource without cleaning up records that
  refer to it with no foreign key (alerts, subscriptions, cached copies) through the helper the
  repository provides. The repository's instruction files and the project notes in your prompt name
  these pairs.
- Docs pages that describe changed behavior.

## 4. Existing operations the change runs through

Sections 1 and 2 start from contracts, so they miss a change that keeps every signature and shape
but breaks what an existing operation does. This section starts from the operations. Put a
`## Existing flows ledger` section before `## Findings`, with one line per operation that worked
before this change and whose code path it edits: a route, a job or queue consumer, a CLI command, a
webhook handler, a UI action. An operation counts when the change edits its handler or anything it
calls, even when its request and response stay the same. Leave out operations the change adds.

For each operation:

1. Name the two or three most common cases that worked on the base branch: the setups and inputs
   real users run today, not the case the change was written for. When the change adds a variant of
   something, the variants that already existed are the common cases.
2. Walk each case through the code as it now is. Read every function the changed code calls for that
   case, new or unchanged, and work out what it does with the values this case really passes: the
   stored data it loads, the defaults it falls back to, the values that are empty or missing for this
   case. A fallback at the call site, a function's name, or its signature says what the author
   expected, not what the function does.
3. End the line with **OK**, **Breaks: IMP-n**, or **Runtime check**.

Each line names the case it walked and what the code does with it at the point that decides the
outcome, with the place. "Export invoices: OK" is not a line. These are:

- Export invoices, account with no tax ID: `formatTaxId` (`billing/format.ts:40`) now receives `null`
  and throws, so the export returns a 500. **Breaks: IMP-2.**
- Export invoices, account with a tax ID: the new currency column reads `invoice.currency`, set on
  every row since the 2023 migration. **OK.**

Use **Runtime check** only when reading the code cannot settle the case, such as behavior that
depends on an outside service or on data you cannot see, and say why. Those lines go into the
`regression` list (section 10). A break in a common case is **high**: users hit it doing what they
did the day before.

The deploy ledger (section 5) is organized by who is affected; this one by operation. When one break
shows up in both, report it once and cite the same IMP ID in both lines.

## 5. Who breaks on deploy

Sections 1 to 4 start from the code. This one starts from the people and systems already using the
product the moment the change ships. Put a `## Deploy ledger` section before `## Findings` with one
line for each kind below: what happens to them on deploy, with the place you checked, ending in
**OK**, **Breaks: IMP-n**, or **Not affected**.

- **Existing data:** rows, Redis keys, and stored JSON written before this change. Do they lack a new
  field, hold a value the new code no longer accepts, or need a backfill? Does code that reads them
  handle the old shape (a filter that hides records missing a new field is a break)?
- **Old clients still in use:** CLI, SDK, agent, and other client versions released before
  this change keep running for months, not minutes. What does each one get from the new server, and
  what does the new server get from it? Is there a version check with a clear message where needed?
- **Old servers during the deploy:** the previous API version reading rows the new one writes, and
  processing jobs it enqueues, until the rollout finishes. Also rollback: can the previous version run
  against data the new one has written?
- **Self-hosted upgrades:** renamed, removed, or newly required environment variables and config keys,
  changed defaults, Helm values, Docker image changes, and an upgrade that skips several versions at
  once. Does an instance that changes nothing but the image tag keep working?
- **Stricter rules:** input that was accepted before and is now rejected (a tighter Zod bound, a new
  required field, a narrowed enum). Existing Terraform configs, scripts, and saved records that hold
  such values break on the next apply or save.
- **Silent behavior changes:** a different default, permission check, ordering, rate limit, or side
  effect with no change to the API's shape. Who relied on the old behavior?
- **Stored references:** custom roles holding permission actions or subjects, saved filters,
  webhook and SIEM consumers of audit events, alert and notification settings, and anything else that
  stores a name or value this change renames or removes.
- **What the bug left behind** (only when the change fixes a bug): the bug ran in production until
  now, so data it produced is still out there in a wrong state, and "no schema change" does not clear
  it. Name each wrong state the old behavior could have created: rows, issued tokens or keys,
  cached values, files, and anything built on top of them since (a setting stored one way while what
  was issued from it behaves another way, and what users created under it). Then follow each one through the
  new code: what happens when it reads, renews, updates, or validates that record, and what happens to
  what was built on it? One line per state. A fix that silently changes or breaks those records with no
  migration, warning, or note is a finding.

A break with no migration path, version check, or upgrade note is high when users hit it without
doing anything (an upgrade, a client they already run), and medium when it needs a less common setup.

"It matches the PR's stated intent" is never the reason a line ends in **OK**. When "Stricter rules",
"Silent behavior changes", or "What the bug left behind" finds that something working today will
reject, break, or behave differently, end the line in **Breaks: IMP-n** and report it as a behavior
change to confirm (see the shared rules), even when the new behavior is the correct one.

## 6. What the change leaves stale

Sections 1 to 5 find what breaks. This one finds what stays in place but stops being true. A line can
be wrong without being changed: the change elsewhere made it wrong, so reviews that read only the
changed lines never look at it. Put a `## Drift ledger` section before `## Findings`, with one line per
behavior, field, message, label, or default the change (the whole PR, including its related repository)
removes or alters: the places that still describe or depend on the old version, ending in **OK**,
**Stale: IMP-n**, or **Nothing refers to it**. Look for:

- **Docs and help text** that describe the old behavior, quote a removed message or response body, or
  name a UI label or button that changed. Search `docs/` for the old wording, not only for the
  identifier.
- **Comments that make claims** about the changed code: "a client can send back what it read", "this
  is always set", "callers retry". Check each claim in the files the change touches against the code
  as it now is; a false one misleads the next reader into a bug.
- **Contracts that lost their readers:** response fields, props, columns, config keys, and enum values
  that the change, or an earlier commit of it, stopped reading. A field nothing reads is still part of
  the public API and is harder to remove after release. When it is the only place some information
  ends up (an error reason), say where it should go instead, such as a log line.
- **Asymmetric siblings:** a change applied to one of a pair and not the other (create typed per kind
  but update still flat; one tab of the docs updated and the next not).

One line per item, for example:

- Webhook reply body on delivery failure (removed in the worker): `docs/webhooks.mdx:42` still shows
  the old JSON and says to re-enable the endpoint in every case. **Stale: IMP-3.**
- `disableReason` in the endpoint response: the frontend stopped reading it; it is the only record of
  why the endpoint was turned off. **Stale: IMP-4.**

## 7. Check the tests can fail

Tests that pass whatever the code does give false confidence. For each new or changed behavior
(a route's validation, a service rule, a DAL query, a lock, a state change, a UI state), name the
test that would fail if that behavior broke: if the line were deleted, the wiring between route and
service dropped, or the condition inverted. Then check:

- **A behavior with no such test** is a finding when it is security-relevant, guards data, or is
  wiring that unit tests of the small functions cannot see (routes, DI, the service calling the DAL).
- **Fakes that cannot fail:** a fake lock that never makes anyone wait, an in-memory copy of SQL
  instead of the real query against a database, a mocked dependency that returns success whatever it
  is given. Name the behavior the fake hides.
- **Kinds of test the precedent has:** if sibling features have E2E tests for their routes, or
  real-database tests for their DAL, and this change adds none, say which are missing.
- **Contracts shared across languages or repos** (a Go struct and a TypeScript type for the same
  JSON, fixtures shared between suites): a test that would catch the two drifting.

Report gaps as findings with the test to add. Keep the list to tests that would have caught a real
mistake; no coverage for its own sake. If the repository, the project notes in your prompt, or the
user's instructions say not to add a kind of test for this area (for example no end-to-end tests for
an experimental feature), still list the gap, and say the decision is the user's.

## 8. Run the cheap tests that cover affected consumers

Where an existing unit test covers an affected consumer and runs directly in your sandbox (for
example a single test file run with the package's own test runner, such as `npx vitest run <file>`),
run it and report the result. Do not
run full suites or anything that needs Docker or the network; list those for final verification.

## 9. Choose the final verification suites

Add a `suites` array to your JSON block: the narrowest commands that cover the change and its
affected consumers, using the commands the repository's instruction files (`CLAUDE.md`, `AGENTS.md`)
or the project notes in your prompt document, narrowed to the affected tests with the filter they
give. Include lint on the touched files and the type check for each touched package. When the change
edits code that other parts of the codebase already relied on, include that code's own tests in full
(its test file, package, or module), not narrowed to the feature: a feature filter leaves out the
tests that guard its other callers.

## 10. List what the test pass must exercise

flow tests the change end to end after the reviews, and its regression checks come from you. Add a
`regression` array to your JSON block: each consumer of a changed contract that you judged still
working or needing a runtime check, and each existing operation you ended in **Runtime check**
(section 4), written as something a tester can do in the running app, the CLI, or the API. Leave out the ones you reported as broken; they are findings already. Keep it to
what the change can reach: nothing about unrelated features.

```json
{"review": "review-impact", "findings": [], "suites": [{"command": "npm test -- invoices", "why": "covers the invoice total calculation"}], "regression": [{"consumer": "web/pages/invoices/InvoiceList.tsx", "contract": "GET /api/invoices", "check": "open the Invoices page as a member and see the existing invoices listed"}]}
```
