---
name: review-robustness
description: Review how a change behaves when things go wrong, over time, and under production load, covering failures of every network call, query, job, timer, and poll; the lifecycle of every stored record through expiry, rotation, reauthorization, and deletion; limits on everything stored, including data from remote servers; and what the change costs the shared production system. Used by the flow workflow.
---

# Robustness review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `ROB`.

The other reviews mostly read the change on its happy path. You ask what happens when a dependency
fails, when time passes, when input is larger or stranger than expected, and when the change runs at
production scale. Each finding names the situation (the server hangs for 30s, the token expires while
the sheet is open, the provider drops the client) and what the user or system then sees.

## 1. Failures

List every place the change waits on something it does not control: outbound HTTP calls, database
queries and transactions, locks, Redis, queue jobs, timers, intervals, and frontend polls and
mutations. For each one, work out what happens when it:

- **cannot connect** (DNS failure, refused, TLS error, private address refused by SSRF protection)
- **hangs** (no response until the timeout)
- **is slow but succeeds** (a legitimately slow provider)
- **is rate limited or briefly down** (429, 502, 503, a deploy, a network blip)
- **answers with an error** (4xx with a provider-specific error, malformed body)

Then check:

- **Timeouts add up.** Sequential calls with their own timeouts must fit inside whatever waits on
  them: the gateway or load balancer (60s), the proxy or client timeout, the lock wait. A wait must
  be longer than the operation it waits for.
- **Errors are not swallowed.** A failed call is not silently treated as "no data" and allowed to
  fall through to a guess or a misleading next step.
- **Temporary and permanent failures are told apart.** Temporary ones are retried or tolerated (a
  poll survives one failed request); permanent ones stop, and change state so the user sees what to
  do.
- **Messages are actionable.** The error names the dependency that actually failed (the host the
  request went to, not the one the user typed if they differ), says what to do, and never says "try
  again" when retrying cannot help.
- **Failures are logged** with enough detail for support to find the cause, without secrets
  (the repository's URL or log redaction helper, from its instruction files or the project notes in
  your prompt).
- **Concurrency:** two callers at once (two tabs, two proxies, a poll and a refresh) neither corrupt
  state nor make one of them fail for no reason.

## 2. State over time

List every record the change stores or changes (rows, Redis keys, cached tokens, frontend state that
outlives one request). Walk each through its life:

create, first use, normal use, expiry, refresh or rotation, reauthorization or re-entry of
credentials, pointing at a different server or account, a dependency removing it on their side,
partial failure in the middle of an update, and deletion.

At each step check:

- the stored state stays correct, and nothing from the old state leaks into the new (scopes, clients,
  or settings carried over to a different server)
- the user can see the true state (a badge that still says Authorized after the authorization
  expired is a finding) and can get out of every state (a value that can be added but never removed,
  or a secret that can never be replaced)
- values that only grow (lists of scopes, retries, history) have a reason to and a ceiling

## 3. Limits

Everything the change stores, caches, logs, or sends on needs a bound:

- request input (the security review checks schema bounds; you check the bound is the same at every
  layer: route schema, service, database column, frontend schema, and input field)
- **data from remote servers** (metadata documents, lists of scopes or endpoints, error bodies,
  tokens): a hostile or buggy server can send thousands of items or megabytes of text. Check each
  value is capped by count and length before it is stored or reused.
- real-world sizes: identifiers and tokens issued by real providers can be much longer than expected
  (JWT client IDs of 850+ characters). A limit lower than real values breaks real users.

## 4. Production impact

Picture the change running in production: every tenant, real data volumes, real call rates, many pods
sharing one database, Redis, and set of providers. Ask what the change costs that system, not only
whether it works.

For each piece of work the change adds or changes, work out how often it runs there (who calls it,
whether something polls it, whether it runs per row, per tenant, or per request) and what one run
consumes or blocks: the database, memory, the event loop, connections, queues, a provider's quota, or
anything else shared. Flag work whose cost grows with data or traffic, that holds a shared resource
longer than it needs to, or that one tenant can use up for everyone.

Judge from the code, not only from load: when the code shows the work fights the system it runs on
(a query that ignores how its table is partitioned or indexed, synchronous work that blocks the event
loop), that is a finding even at low traffic. Load sets the severity: a cost on a hot path that
degrades something every tenant shares is high, even when each request succeeds. "There is an index"
or "it has a timeout" is not an answer; say how often the work runs and what one run costs.

## Call ledger

The checks in section 1 only get done for every call when you write them down. Put a `## Call ledger`
section before `## Findings`, with one line per place from section 1, in manifest order:

- `payments/examplepay-client.ts:224` `fetchJson(rateTableUrl)`, outbound HTTP. Timeout 10s; called in a
  loop of up to 8 inside `loadRates()`, which the checkout route awaits: worst case 80s, past the 60s
  gateway. Can't connect: returns `null`, treated as "no rates". 429: same. Error names: nothing.
  **Findings: ROB-1, ROB-2.**
- `useCheckoutStatus.ts:76` payment status poll every 2s. Can't connect or 429: `fail()` closes the
  payment dialog. **Finding: ROB-3.**
- `payments/examplepay-webhooks.ts:261` webhook registration request. Timeout 7s. Errors name the store's
  domain, but the request went to ExamplePay's API host. Private address refused: says "try again in a
  moment". **Findings: ROB-4, ROB-5.**
- `payments/payment-dal.ts:142` `findStatusById()`, the query behind the status route the 2s poll calls.
  Database failures propagate to the poll. Load: every 2s per open checkout; the new `COUNT(*)` over
  `payment_events` filters on `lower(reference)`, which no index covers, so each poll reads the whole
  table. **Finding: ROB-6.**

Each line gives the timeout and the total for the chain it sits in, what happens when it can't
connect, hangs, and gets a 429 or 5xx, which host or dependency its error names, and a `Load:` part:
how often it runs in production and what one run costs (section 4). A line with no problem ends with
**OK**.

## Reporting

Severity follows the shared rules. A failure users will hit in normal operation (a common provider, a
routine deploy, a 10-minute expiry) is high or medium; one that needs a hostile server or a rare race
is medium or low.
