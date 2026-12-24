# Writing rules: before and after (2026-12-13)

Flow now writes for people by one set of rules, [`skills/writing-rules.md`](../../skills/writing-rules.md). The
rules come from ASD-STE100 Simplified Technical English. Flow uses STE's writing rules, but not its aerospace
dictionary, which is too narrow for software. The rules cover:

- one fact per sentence;
- at most 20 words for a step and 25 for a description;
- the active voice;
- one word for one thing, from a short glossary;
- no vague words;
- no code or engine ids in text that the app shows as plain text.

[`lib/flowwriting.py`](../../lib/flowwriting.py) counts what the rules can count:

| Flag | What it catches |
|---|---|
| `long` | a sentence over its limit |
| `passive` | the passive voice, by a heuristic that leaves states such as "is required" alone |
| `vague` | a word from the rules' list |
| `leak` | an engine id, or backticks in plain text |
| `two-names` | a glossary term used together with one of its other words |
| `label` | a behaviour that is not a sentence: a short label and a colon in front ("Invite dialog v2, member: ..."), or a quoted message alone (2026-12-17) |

The check runs on walkthrough parts, plans, findings and PR drafts. It gives the writer one revision pass with what
it flags:

- **Walkthrough parts:** the flags ride along with the check against the code, so wording costs no extra pass unless
  the check found nothing.
- **Plans:** a pass before the plan review. A criterion flagged `label` is reworded in its Markdown line and its JSON
  `text` alike; the rest of the JSON block stays as it was.
- **Findings:** a pass after their confirmation.
- **PR drafts:** a pass after finish.

What is still flagged after that pass goes into the card's `writing.json` as a note. The check never stops the work.

Each text below is real. "Before" is what Flow wrote. "After" is the same facts, written by the rules. The counts
come from `python3 lib/flowwriting.py`.

| Text | Before | After |
|---|---|---|
| Proof card, walkthrough overview | 3 long, 3 passive | nothing flagged |
| Proof card, its 6 behaviours | 1 long, 2 passive, 2 leak | nothing flagged |
| httpx review, SIM-1 | 1 long | nothing flagged |
| httpx review, CON-2 | 1 long | nothing flagged |
| httpx review, BUG-1 | 3 long, 1 leak | nothing flagged |
| Proof card, why A1 is not proven (`why_not`) | 1 long, 1 passive | nothing flagged |
| **All** | **10 long, 6 passive, 3 leak (19)** | **0** |

The check is a heuristic, so it misses things a reader still feels:

- an -ing noun at the start of a behaviour ("Submitting the organization step…");
- a stack of nouns;
- "requires maintaining two copies".

The rules ask the writer for those too. The rewrite fixes them here, though no count shows it.

## The proof card's walkthrough overview

Source: `app/fixtures/behaviour/proof/walkthrough.json`, `overview`. Its "Where this is in the code" fold is the same
in both versions and is left out here.

**Before:** 3 long, 3 passive.

> ### At a glance
>
> **Stakes:** Low. A client-side message change on one setup step, easy to revert and touching no stored data.
>
> **Client surface:** 1 changed message, on 2 screens (the organization step of the admin sign-up, current and v2); no endpoint or field.
>
> **Platform risk:** None. The shared name rules and every other form that uses them are untouched.
>
> **Database:** None.
>
> ### What this change does
>
> - **Problem:** on a fresh instance, leaving the organization name empty on the admin sign-up's "Create your organization" step says "Name must be at least 1 character". That reads like a length rule, not a missing field, and the account step already says "First name is required" and "Email is required".
> - **Fix:** both admin sign-up pages (the current one and the v2 rebuild) now check first that the name is not empty, say "Organization name is required" if it is, and otherwise hand the name to the unchanged shared name rules.
> - **Blank names:** a name of only spaces counts as empty, as on the account step.
> - **Unchanged:** length and allowed-character messages, the server, and other forms that use the shared rules (Add Organization still says "Name must be at least 1 character").
> - **Caveat:** the v2 page cannot be reached live yet, because signed-out v2 routes send everyone to the current page until v2 launches. The v2 side was checked in the dev preview only, so a real v2 submission was not exercised.
>
> ### What each input gets
>
> | Organization name entered | Before | Now |
> |---|---|---|
> | Empty | Name must be at least 1 character | Organization name is required |
> | Only spaces | Name must be at least 1 character | Organization name is required |
> | 65 characters | Name must be 64 or fewer characters | unchanged |
> | `Acme!` | Name can only contain alphanumeric characters, dashes, underscores, and spaces | unchanged |
> | `  Acme ` | accepted, sent as `Acme` | unchanged |

What the check flagged:

- **Passive:** "The shared name rules and every other form that uses them are untouched."
- **Long (40 words):** "Fix: both admin sign-up pages (the current one and the v2 rebuild) now check first that the name is not
  empty, say … if it is, and otherwise hand the name to the unchanged shared name rules."
- **Passive:** "the v2 page cannot be reached live yet".
- **Passive:** "The v2 side was checked in the dev preview only, so a real v2 submission was not exercised."
- **Long:** the Problem and Unchanged items, at 26 words each.

**After:** nothing flagged.

> ### At a glance
>
> **Stakes:** Low. The change is one message on one setup step. It is easy to revert, and it changes no stored data.
>
> **Client surface:** One message changes, on 2 screens: the organization step of the admin sign-up, in v1 and in v2. No endpoint or field changes.
>
> **Platform risk:** None. The change leaves the shared name rules alone. Every other form that uses them works as before.
>
> **Database:** None.
>
> ### What this change does
>
> - **Problem:** On a fresh instance, the admin sign-up has a "Create your organization" step. Leave the name empty, and the step says "Name must be at least 1 character". That reads like a length rule, not a missing field. The account step already says "First name is required" and "Email is required".
> - **Fix:** The current sign-up page and the v2 page both check the name first. If the name is empty, they say "Organization name is required". If it is not, they pass the name to the shared name rules, which do not change.
> - **Blank names:** The pages count a name of only spaces as empty, like the account step does.
> - **Unchanged:** The length and character messages stay the same. So do the server and the other forms that use the shared rules. **Add Organization** still says "Name must be at least 1 character".
> - **Caveat:** Nobody can open the v2 page live yet. Until v2 launches, signed-out v2 routes send everyone to the current page. Flow checked the v2 page in the dev preview only. No test sent a real v2 sign-up.
>
> ### What each input gets
>
> | Organization name entered | Before | Now |
> |---|---|---|
> | Empty | Name must be at least 1 character | Organization name is required |
> | Only spaces | Name must be at least 1 character | Organization name is required |
> | 65 characters | Name must be 64 or fewer characters | unchanged |
> | `Acme!` | Name can only contain alphanumeric characters, dashes, underscores, and spaces | unchanged |
> | `  Acme ` | accepted, sent as `Acme` | unchanged |

## The proof card's behaviours

Source: `app/fixtures/record/proof.json`, the six criteria. The app shows each as plain text, so a backtick shows as a
backtick.

**Before:** 1 long, 2 passive, 2 leak. **After:** nothing flagged.

| Id | Before | After |
|---|---|---|
| A1 | Submitting the organization step with a valid name still creates the admin account and organization and signs the admin in, in v1 and v2. | With a valid organization name, the organization step creates the admin account and the organization. The app then signs the admin in, in v1 and v2. |
| A2 | Submitting the organization step with the name empty shows "Organization name is required" under the field, in v1 (\`/admin/signup\`) and v2 (\`/v2/admin/signup\`), and no request is sent. | With the name empty, the organization step shows "Organization name is required" under the field. It sends no request. Both sign-up pages do this, in v1 and v2. |
| A3 | A name of only spaces is treated as empty and shows "Organization name is required". | The organization step counts a name of only spaces as empty. It shows "Organization name is required". |
| A4 | A name longer than 64 characters still shows "Name must be 64 or fewer characters". | A name longer than 64 characters still shows "Name must be 64 or fewer characters". |
| A5 | A name with a disallowed character still shows "Name can only contain alphanumeric characters, dashes, underscores, and spaces". | A name with a disallowed character still shows "Name can only contain alphanumeric characters, dashes, underscores, and spaces". |
| A6 | \`GenericResourceNameSchema\` is unchanged, so other forms (for example Create Organization) keep their current messages. | Other forms that use the shared name rules, such as Create Organization, keep their current messages. |

The ids are for this table only. The behaviours themselves never show them.

## Three findings from the httpx review

Source: the archived review of encode/httpx#3923, `findings.md`, findings SIM-1, CON-2 and BUG-1. These are the fields
triage shows.

Titles are not reworded. A finding's key is made from its title, and decisions on the finding are kept by that key.
The writing pass changes only:

- the problem;
- why it matters;
- the fix;
- the likelihood and impact lines.

The check still reads titles, and a flagged title becomes a note.

### SIM-1

**Before:** 1 long.

> ### SIM-1 (low): Two new tests repeat existing redirect scenarios
> - **Likelihood:** everyday use: any later edit to these redirect test scenarios
> - **Impact:** minor: two copies of the same test setup to maintain
> - **Problem:** The new tests at lines 292 and 301 reproduce the client setup, starting URLs, GET requests, and destination assertions of the existing tests at lines 266 and 319. Only the input header and header expectations differ.
> - **Why it matters:** A future change to either redirect scenario requires maintaining two copies. The separate upgrade tests also make it harder to see that the same redirect preserves ordinary authorization while stripping proxy authorization.
> - **Ordinary trigger:** A maintainer updates the cross-domain redirect fixture or the same-host HTTP-to-HTTPS scenario.
> - **Fix:** Add `Proxy-Authorization` alongside `Authorization` in the two existing tests and assert its absence in each response. Remove the two additional test functions.

**After:** nothing flagged.

> ### SIM-1 (low): Two new tests repeat existing redirect scenarios
> - **Likelihood:** everyday use: any later edit to these redirect tests
> - **Impact:** minor: the same test setup exists twice
> - **Problem:** The new tests at lines 292 and 301 copy the existing tests at lines 266 and 319. They use the same client, starting URLs, GET requests and URL checks. Only the header they send and check differs.
> - **Why it matters:** A later change to either redirect means two copies to edit. Separate tests also hide the point of the change: the same redirect keeps `Authorization` and drops `Proxy-Authorization`.
> - **Ordinary trigger:** A maintainer changes the cross-domain redirect, or the HTTP-to-HTTPS upgrade on one host.
> - **Fix:** Add `Proxy-Authorization` beside `Authorization` in the two existing tests. Check that each response does not have it. Delete the two new test functions.

### CON-2

**Before:** 1 long.

> ### CON-2 (low): The HTTPS upgrade test is named as a cross-domain redirect
> - **Likelihood:** everyday use: anyone reading the redirect test names
> - **Impact:** minor: a misleading test name
> - **Problem:** The test starts at `http://example.org` and redirects to `https://example.org`. The existing test at `tests/client/test_redirects.py:319` calls that exact transition a same-domain HTTPS redirect. The cross-domain precedent at line 275 starts at `example.com`.
> - **Why it matters:** A maintainer reading the test names can mistake the HTTPS upgrade regression case for a redirect between different hosts and overlook the deliberate difference between the two credential headers.
> - **Ordinary trigger:** A maintainer searches for same-domain HTTPS redirect behavior or compares the authorization tests by name.
> - **Fix:** Rename the test to `test_same_domain_https_redirect_with_proxy_auth_header`.

**After:** nothing flagged.

> ### CON-2 (low): The HTTPS upgrade test is named as a cross-domain redirect
> - **Likelihood:** everyday use: anyone who reads the redirect test names
> - **Impact:** minor: a test name that misleads
> - **Problem:** The test starts at `http://example.org` and redirects to `https://example.org`. The existing test at `tests/client/test_redirects.py:319` calls this a same-domain HTTPS redirect. The cross-domain test at line 275 starts at `example.com`.
> - **Why it matters:** The name says that the redirect goes to another host. A maintainer can then miss that this test covers the HTTPS upgrade. They can also miss that the two credential headers differ on purpose.
> - **Ordinary trigger:** A maintainer looks for the same-domain HTTPS redirect tests, or compares the authorization tests by name.
> - **Fix:** Rename the test to `test_same_domain_https_redirect_with_proxy_auth_header`.

### BUG-1

**Before:** 3 long, 1 leak ("see BUG-2").

> ### BUG-1 (medium): Cross-origin redirects through the same forward proxy now lose a hand-set Proxy-Authorization header and get a 407: intended?
> - **Likelihood:** realistic but uncommon: a client that sets Proxy-Authorization by hand for an authenticating plain-HTTP forward proxy and follows a redirect between two http:// hosts
> - **Impact:** moderate: the redirected request gets 407 Proxy Authentication Required; it works again if the credentials move into the proxy URL or httpx.Proxy(auth=...)
> - **Problem:** `_redirect_headers` now drops `Proxy-Authorization` on every redirect that is not same-origin, even when the old and new URLs go through the same proxy. `_build_redirect_request` builds the next request only from these headers and does not merge the client's default headers back in, so a header set on the client with `headers={"Proxy-Authorization": ...}` cannot come back for the next hop. Credentials given in the proxy URL (`proxy="http://user:pass@proxy:3128"`) are not affected, because the transport adds those itself and they never appear in the request headers.
> - **Why it matters:** Today, `httpx.Client(proxy="http://proxy:3128", headers={"Proxy-Authorization": "Basic ..."})` follows `http://a.example/` → 302 → `http://b.example/` through the proxy with the credentials. After this change, the second request reaches the same proxy without them and the proxy answers 407 Proxy Authentication Required. The same happens on an `http://` to `https://` upgrade of the same host, because a scheme change also counts as cross-origin.
> - **Ordinary trigger:** Anyone behind an authenticating corporate forward proxy who sets the header on the client by hand (common when the credentials come from a token or an SSO helper rather than a static user:pass) and calls any site that redirects to another host, such as a login or CDN redirect.
> - **Fix:** Either accept it as the intended trade-off and say so in the PR description and CHANGELOG, pointing affected users to credentials in the proxy URL; or keep the header only when the old and new URLs resolve to the same transport (`self._transport_for_url(request.url) is self._transport_for_url(url)`) and that transport is a plain-HTTP forward proxy, since for a CONNECT tunnel the hand-set header goes to the origin server, not the proxy (see BUG-2).

**After:** nothing flagged.

> ### BUG-1 (medium): Cross-origin redirects through the same forward proxy now lose a hand-set Proxy-Authorization header and get a 407: intended?
> - **Likelihood:** realistic but uncommon: a client sets Proxy-Authorization by hand for a plain-HTTP forward proxy that asks for credentials. The client then follows a redirect between two http:// hosts.
> - **Impact:** moderate: the redirected request gets 407 Proxy Authentication Required. It works again if the credentials move into the proxy URL or into httpx.Proxy(auth=...).
> - **Problem:** `_redirect_headers` now drops `Proxy-Authorization` on every redirect to another origin. It does this even when both URLs go through the same proxy. `_build_redirect_request` builds the next request from these headers only. It does not add the client's default headers back. So a header that the client sets with `headers={"Proxy-Authorization": ...}` is gone on the next hop. Credentials in the proxy URL (`proxy="http://user:pass@proxy:3128"`) still work. The transport adds those itself, outside the request headers.
> - **Why it matters:** Today, `httpx.Client(proxy="http://proxy:3128", headers={"Proxy-Authorization": "Basic ..."})` sends the credentials on each hop of `http://a.example/` → 302 → `http://b.example/`. After this change, the second request reaches the same proxy without them. The proxy answers 407 Proxy Authentication Required. An `http://` to `https://` upgrade on the same host does the same, because a change of scheme also counts as another origin.
> - **Ordinary trigger:** Someone works behind a corporate forward proxy that asks for credentials. They set the header on the client by hand, as people do when a token or an SSO helper supplies the credentials. They then call a site that redirects to another host, such as a login or CDN redirect.
> - **Fix:** Choose one of two fixes. Accept the trade-off: say so in the PR description and the CHANGELOG, and point affected users to credentials in the proxy URL. Or keep the header when both URLs use the same transport (`self._transport_for_url(request.url) is self._transport_for_url(url)`) and that transport is a plain-HTTP forward proxy. Through a CONNECT tunnel, the hand-set header goes to the origin server, not the proxy. The finding about the HTTPS tunnel covers that case.

## Why a behaviour is not proven

`lib/flowrecord.py`'s `why_not` is the one line under a behaviour that is not proven. It used to join every reason
into one sentence with semicolons, and it used the passive voice. Each reason is now its own sentence.

**Before:** 1 long (37 words), 1 passive.

> The test “Valid name creates the instance owner and organization” holds (and 4 more); the test “v2 valid
> submission creates the instance” couldn’t be tested: live route redirects to /admin/signup; preview submit returns
> before the API call

**After:** nothing flagged.

> The test “Valid name creates the instance owner and organization” holds, and 4 more hold. Flow couldn’t run the
> test “v2 valid submission creates the instance”: live route redirects to /admin/signup; preview submit returns
> before the API call.

The other reasons change the same way:

| Before | After |
|---|---|
| "… is out of date since the code changed" | "… is out of date: the code changed after it ran." |
| "… wasn’t confirmed" | "… doesn’t confirm it." |
| "no test or check shows it yet" | "No test or check shows it yet." |

## Words are the app's: a wait, not a refusal (0.4.3)

The engine says why something waits, what runs and why a request failed as a reason code (`lib/flowreasons.json`);
the app writes the sentence (`src/shared/reasons.ts`). A request that has to wait is never refused: it says what it
waits for, roughly how long, and how to take it back.

**Before:** a refusal, the engine's own words, nothing to do but try later.

> flow test is already running for this card. Try again once it ends.

**After:** saved, in the app's words, with Cancel beside it.

> Testing it again · Saved: starts when the review’s test pass finishes (about 6 min).

| Before | After |
|---|---|
| "Saved. Flow applies it when its current work ends." | The decision shows decided at once; nothing is said. |
| "another chat on this change is working; try again when it finishes" | "Done discussing: goes when Flow’s reply ends" |
| "Flow is busy with this change, and setting up now could disturb it." | "Saved: sets it up when the test pass ends." |
| "refused (409)" | "Flow couldn’t do that. Try again." with Try again |
