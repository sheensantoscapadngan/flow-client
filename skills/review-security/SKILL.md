---
name: review-security
description: Security review of a change, covering authorization, tenant scoping, which roles can read each response field, input validation, secret exposure, the encryption boundary, and SSRF, checked against the test evidence. Used by the flow workflow.
---

# Security review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `SEC`.

Report a finding only when you can say how it is exploited or how it leaks: who does what, and what
they get. "Could be risky" is not a finding.

Before the checklist, learn the repository's own security mechanisms from its instruction files
(`AGENTS.md`, `CLAUDE.md`, `CODE_QUALITY.md`-style guides) and the project notes in your prompt: how
it checks permissions, scopes tenants, validates input, encrypts sensitive columns, filters fields per
role, and blocks SSRF. Each check below means "the way this repository does it".

## Checklist

Go through the manifest in order and check what applies to each file.

**Authorization**

- Every new or changed route, service method, and queue handler that acts on a resource checks
  permission before acting, using the repository's permission check (for example
  `assertCan(actor, "update", order)`), with the right action and subject.
- The check uses the resource's real project or org, loaded from the database, not an ID taken from
  the request.
- Resources whose scope is implied rather than passed (one per org, one per account) resolve that
  scope from the actor's org on the server, the way the project notes or instruction files say.

**Tenant scoping**

- Every query by ID also constrains by org or project, or ownership is checked after loading. Try it:
  an actor in org A passes an ID from org B.
- List endpoints filter by the actor's scope.

**Input validation**

- Every request input that is used (params, query, body, headers) has a schema in the repository's
  validator, with bounds that match the database column (varchar width, enum values).
- No raw SQL with interpolated input; query builder or driver bindings only.

**Secrets and sensitive data**

- Secret values, tokens, private keys, and credentials never appear in logs, error messages,
  responses that do not need them, or audit log metadata.
- New sensitive columns are encrypted the way neighboring ones are (the repository's encryption service), not
  stored in plaintext.

**Who can read each field**

- Every field the change adds to a response, or newly lets another role read, goes to the roles that
  need it and no others. Passing the permission check for the route is not enough: a member allowed to
  read a resource's setup may still not need another user's state on it, such as their login status,
  token expiry, when they authorized, or error text a provider returned about their account.
- Fields only some readers need are dropped for the rest the way the code already drops others (a
  check like `canViewBilling` that strips one field is the precedent for the next).

**Outbound requests**

- Every user-supplied URL or host goes through the existing SSRF protection
  (for example an `assertPublicHost` check before the request), including after redirects.

**Auth flows**

- Changes to tokens, sessions, or identities keep expiry, revocation, and scope checks intact.

## Field exposure ledger

The field check only gets done for every field when you write it down. Put a `## Field exposure
ledger` section before `## Findings`, with one line per response the change adds or changes (route,
read model, or summary object): each new or newly visible field, the roles that can read it, and
whether each of them should. Mark each line **OK**, **Too wide: SEC-n**, or **No new fields**.

- `GET /stores/:id/payouts` payout settings (`api/routes/payouts.ts:142`): `currency`, `schedule`,
  `provider` (owner, staff): setup, both need it. **OK.** `connectedAt`, `tokenExpiresAt`,
  `lastSyncError` (owner, staff): the owner's own connection state; `lastSyncError` can carry
  provider text about their bank account. Staff do not need it. **Too wide: SEC-2.**

## Paths the test pass must cover

flow's end-to-end pass runs after the reviews and tests negative cases: no permission, another org,
invalid input. You have no test evidence, so judge each check from the code. In your summary, list
the security-relevant paths that pass must cover, and for each the response it should get (a 403 or
404 from the permission or scoping check, not a 500 or a validation error that hides a missing
check).
