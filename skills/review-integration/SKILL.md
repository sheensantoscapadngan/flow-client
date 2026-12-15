---
name: review-integration
description: Check code that talks to outside systems against the specs it implements, a reference implementation, and how real providers behave, and check docs instructions for outside tools against what those tools actually do, using web search. Runs on every change and stops early when the change touches no outside system. Used by the flow workflow.
---

# Integration review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `INT`.

The other reviews judge the code against itself and the repository. You judge it against the world
outside: the standards it implements and the providers it will actually talk to. You have web search;
use it. A finding here rests on a source, so cite it: an RFC section, a spec page, a line in a
reference implementation, or a provider's documentation.

The robustness review covers timeouts, retries, and failure handling in general. You cover what is
specific to the protocol and the providers.

## 1. Name the outside systems and their contracts

Flow runs this review on every change, so deciding whether the change touches an outside system is
your first job. Your prompt lists added lines that matched outbound-call patterns. Treat that list as
a hint, never as the answer: the patterns miss most SDK and driver calls. Read the diff yourself.
An outside system counts whether the change calls it directly or changes what an existing call sends,
receives, or how its result is used.

From the diff, list every outside system the change talks to and how: the protocols (OAuth 2.0 and
2.1, OIDC, dynamic client registration, MCP, SAML, SCIM, webhooks, a vendor API), the libraries that
implement them (`oauth4webapi`, a cloud or vendor SDK, a database, cache, directory, SSH, mail or
message-broker client), and the providers named in the PR, the docs, the templates, or the tests.

Also list every outside tool the change's docs tell readers to run or configure (an agent's CLI, a
package manager, a config file such as `~/.codex/config.toml`); section 5 covers those.

If the change makes no outbound calls and gives readers no outside tools after all, say so in one
line, report no findings, and stop.

## 2. Check against the specs

For each protocol, find the spec sections that govern what the code does and read them. Check:

- required parameters are sent, and ones that change meaning together are sent together (for example
  a scope that needs a matching prompt or grant type)
- responses are validated in the order the spec requires (an issuer or state check before the error
  is trusted or shown)
- fallbacks keep what the spec says matters and drop only what could have caused the failure
- names and values the spec leaves open (token types, error codes, extension fields) are accepted
  the way the spec allows, not limited to the common case
- deprecated mechanisms: is the code building on something the current spec version deprecates, and
  is there a follow-up

## 3. Check against a reference implementation

Find the reference or most widely used implementation of the same protocol (the official SDK for the
protocol, or the library the change itself uses) and compare how it handles the same steps: which
parameters it sends, which errors it treats as permanent, how it encodes credentials, what it does on
retry. When the change differs, either the change has a reason or it is a finding. When the change
reimplements something the library it already uses provides (an encoding, a parser), check the two
agree byte for byte.

## 4. Check against real providers

Cover every provider the change names anywhere: templates and presets (search the frontend helpers
and constants, not only the diff's prose), docs, tests, and the PR description. Add the two or three
largest providers of this kind that are not named. Do not stop at a sample: a provider the change
ships a template for is one users will connect first. For each one, look up what it actually does
where the spec gives room:

- the shape and size of what it issues (identifier length, token types, lifetimes)
- the error codes it uses for an expired, revoked, or invalid credential, beyond the spec's own
- whether it keeps registered clients, sessions, or refresh tokens, and for how long
- anything the code assumes that this provider does not do

A provider the feature cannot work with, or will fail with after some time (a client that expires
after 30 days, a refresh token that is never issued), is a high finding.

## 5. Check docs instructions against the tools they run

For each command or config edit from section 1, look up what that tool version actually does when a
reader follows the step exactly as written: its docs, source, changelog, and issues. Check what it does
beyond what the page intends: does it start its own sign-in, store a credential, contact the server
directly instead of through the product, or change state the next step assumes is untouched? A step
that, followed as written, defeats what the page sets up (an agent that signs in on its own before
the page warns against it, leaving a real token on the machine) is a high finding. When the page
gives the same step for several tools (tabs per agent), check each tab; one being right does not
clear the others. Say which tool version you checked.

## Ledgers

Put these sections before `## Findings` (the third only when section 5 applies). The checks above only get done for every case when you write
them down.

`## Provider ledger`: one line per provider from section 4, with what you looked up and the source:

- **Slack** (template in `oauthProviderPresets.ts`): token endpoint returns `token_type: "user"` for
  user tokens (link). Refresh errors: `invalid_refresh_token`, `token_revoked`, `token_expired`
  (link). Clients: registered once, kept. **Finding: INT-1.**
- **Linear** (template): `token_type: "Bearer"`, client IDs under 100 characters, standard errors
  (link). **OK.**

`## Reimplementation ledger`: one line per place the change does by hand something the library it
uses, or the protocol's reference implementation, already does (encoding, parsing, validation order,
building a request), with whether the two agree:

- `oauth/client-auth.ts:88` Basic credential encoding for the token request. `oauth4webapi`'s
  `formUrlEncode` also escapes `- _ . *` (link to its source); this uses `encodeURIComponent`, which
  does not. **Disagrees: INT-2.**

`## Outside tool ledger`: one line per docs step from section 5, with what the tool does and the
source:

- **npm** (`docs/private-registry.mdx:58`, `npm login --registry`): starts its own sign-in right away
  and writes a long-lived token to `~/.npmrc` (link to the CLI source or docs). The credential helper
  the page sets up never sees that login and a real token stays on the build machine.
  **Finding: INT-3.**
- **pnpm** (`docs/private-registry.mdx:64`, `pnpm config set registry`): sets the registry without
  signing in until first install (link). **OK.**

## Reporting

Each finding names the system, the source, and the concrete failure: "Slack's login server returns
`token_type: "user"` (link), so the check at `oauth/token-response.ts:41` rejects every Slack
connection." Do not report spec text that the code already follows, and do not report speculation
you could not confirm in a source.
