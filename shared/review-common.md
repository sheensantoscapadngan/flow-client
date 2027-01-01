# Shared rules for flow reviews

Used by `simplicity-gate`, `review-security`, `review-conventions`, `review-impact`, `review-usability`,
`review-robustness`, `review-maintainability`, `review-integration`, `review-writing`, `review-cross-repo`,
`review-merge` (for finding rules and the output format only; its scope is the merge, not the change), and the two bug reviews (Claude's and the open Codex review).

## What you are reviewing

- The change is everything in the worktree since the base commit named in your prompt: committed,
  uncommitted, and untracked files.
- `manifest.md` in the task folder lists every changed file in reading order and marks generated
  files as skim-only. It already leaves out local-only files. Review only what is on it.
- Read a tracked file's change with `git diff <base> -- <path>`. Untracked files have no diff: read
  the whole file. Skim-only files are the exception: never print their diff or contents. Skim one
  with `git diff --stat <base> -- <path>` and judge it from the config or spec that generates it, and
  exclude them from any wider diff (`git diff <base> -- . ':(exclude)<path>'`).
- Read surrounding code, callers, and similar implementations as needed. A finding about a line you
  have not read in context is a guess.

## Every file on the manifest

Every review except the bug reviews and the cross-repository review goes through the manifest file by
file, in order (only your scope's files when your prompt gives a scope), and accounts for each one in
`files_reviewed` (see the output format). A file outside your review's area still
gets an entry saying so; do not drop it silently. Skim-only files get a skim. flow checks the list
against the manifest and reruns the review for any file left out.

## Linked repositories

When your prompt names a linked repository, the change spans more than one repository. Each repository
gets its own run of your review, and your prompt's scope line says which one is yours. Review only that
repository's changes, as deeply as if it were the whole change: list only its manifest files in
`files_reviewed`, and put findings only on its files. Files in a linked repository are written
`<name>:<path>` on the manifest; read them in its worktree with the command your prompt gives, and use
`<name>:<path>` as the `file` of every finding on them, with the line in that repository's new version.

The other repositories are context. Read them where your side depends on them, but do not review them
and do not report on their files: their own runs cover them. Whether the sides agree (a field one side
sends and the other rejects, docs on one side describing the other's code, a name one side imports that
the other does not export) belongs to the cross-repository review, `review-cross-repo`. Report such a
mismatch yourself only when it is also a defect wholly inside your side.

## Related repositories

When your prompt names a related repository, part of this change's behavior lives there (for example
the CLI or proxy that calls these endpoints and shows users their errors). Check every claim that
depends on it against that checkout: docs that say what the client does or shows, error messages it
passes on, request and response shapes it sends or reads. A search of this repository cannot clear such
a claim. The checkout is read-only context; findings go on this change's files.

## Context files in the task folder

- `plan.md`: the approved problem, approach, reuse list, acceptance criteria, and test scenarios.
- `deviations.md`: where the implementation left the plan, and why.

flow tests the change end to end after the reviews, and each failing scenario becomes a finding of
its own. Nothing has been run in the app when you review: judge behavior from the code.

## Reviewing someone else's PR

When your prompt says this is a review of a change someone else wrote, the task folder has no
`plan.md` or `deviations.md`. Instead:

- `pr-context.md` holds the author's stated intent (PR title, description, commits) and the
  discussion so far. Use it wherever these rules mention the plan. When it does not say why something
  was done, judge the code on its merits; a missing explanation is not itself a finding.
- Check whether the PR describes how it was verified.
- Do not repeat points already raised in the discussion, even when the code has not changed yet: the
  author already has them.
- The user raises your findings with the author in their own words, so state each one clearly enough
  that they can explain it without rereading the code.
- Leave out what the next section rules out.

### Not worth raising

These are findings a reviewer of someone else's change usually drops in triage even when they are
real. In a review of someone else's change, do not report a finding that falls under one of them.
Where a rule depends on a fact about the repository (which products are experimental, what is
deprecated, whether parts deploy together), the project notes in your prompt give it. A finding
that also causes a security exposure, data loss, or wrong behavior users hit in ordinary use is still reported.
Clean code and clear wording are not on this list: keep reporting them.

- **Test coverage.** Leave out findings whose only ask is more or better tests (a missing test case,
  a test that could not fail, a fixture to reset), including tests of the change's core: the user
  drops all of them on others' PRs. A defect you found while checking a test is still reported, as the
  defect. This is about the code's tests, not the failing scenarios flow's own test pass reports.
- **Rare triggers with small impact.** The failure needs an unusual combination (a concurrent edit on a
  rare admin action, more than 50 keys sharing one label, paging past 10,000 items, the page used
  before its data loads, a short-lived token inside its refresh window) and its effect is minor.
- **Hardening past what is needed.** Report a missing basic check where untrusted input or a remote
  server's response enters the code, and a cost that is obvious at realistic scale (a query per item
  in a list, an unbounded read). Leave out a second layer of defense on input already validated,
  guards against responses a provider is not known to send, and optimizations without a demonstrated
  slowdown (one repeated lookup, a little extra polling). One finding for the real gap, not one for
  every place it could be tightened.
- **Version skew.** Parts the project notes say deploy together are treated as one version. Mixed
  versions during a rolling upgrade, old browser tabs, rollback to an older backend, and older
  gateways or proxies when their side ships separately are accepted. Report skew only when it leaves damage behind (stored data later code
  misreads, a permanently stuck record).
- **Deliberate fail-safe choices.** Behavior the PR states as intended that errs on the safe side
  for new use (rejects, redacts, or retries less than it could). A deliberate choice that surprises
  users is still a finding, and this never covers a change that starts rejecting or breaking
  something that works today (see "Behavior changes to confirm").
- **Deprecated code.** Problems confined to features or routes the project notes or the code mark
  as deprecated.

## What counts as a finding

- A finding is a concrete problem with a concrete consequence. Name the input or situation and what
  goes wrong.
- **Behavior changes to confirm.** A change to what works today for existing users or existing data
  is always reported, even when it is the PR's stated intent and even when the new behavior is more
  correct: input that is now rejected, a limit or rule now enforced on renewal, upgrade, or the next
  save, a changed default, a removed capability, a different outcome for a record that already
  exists. "The PR means to do this" is never the reason to leave it out. Title it as a statement of
  the change ending in a check ("Saving an existing webhook now rejects the http:// URL it uses today:
  intended?"), never as an "Is it intended that ...?" question, and say what
  happens now, what will happen, and who is affected. Severity follows the impact on those users; it
  is a decision for the user, not a claim that the change is wrong.
- No style nits a formatter or linter catches. No "consider adding" without a defect behind it. No
  restating what the code does.
- **Audience fit for UI and docs.** Before a finding asks to add text to a screen or a page, ask
  whether the typical reader of that surface needs it to succeed. Users should not be handed
  information they do not need.
  - UI copy (labels, helper text, notes, tooltips, empty states): only what the user needs to act on
    that screen now. Exceptions, rare cases, and comparisons with other products do not belong there;
    if they matter at all, they belong in the docs.
  - Guides, concept pages, and overviews: the main path. Edge cases go in Troubleshooting or an FAQ,
    or are left out.
  - Reference pages (API and CLI reference, settings and field tables, error code lists): precise
    and complete. Exceptions belong here.
  - Do not ask a page or screen to name another product or vendor to describe an exception ("for
    every CA except X") unless the surface is about working with that product.
  - When text is untrue only in an edge case, the default fix is to remove or soften the claim, not
    to add a caveat to it.
  - Still report text that is wrong for ordinary use, or that sends a user down the wrong path (a
    missing step or prerequisite that blocks the main path is wrong for ordinary use).
- Severity:
  - **high**: wrong behavior, a security exposure, data loss, or breakage users will hit.
  - **medium**: a real defect in a less common path, or a clear violation of a documented rule.
  - **low**: a small, real improvement worth making in this PR.
  - An explicit input that is silently replaced or ignored, so the caller gets a different result
    from the one they asked for with no error or warning, is at least **medium**, even when the
    replacement looks safe. The caller cannot tell their request was not honored.
- **New surfaces take on old behavior.** When the change adds a public surface (an endpoint, a
  request or response field, a Terraform attribute, a CLI flag), whatever a caller can trigger
  through that surface's inputs is part of the new contract, even when the code behind it predates
  the change: how it treats an empty or missing value, how it orders and pages results, what input it
  accepts. Report a problem there as in scope and say the new surface inherits it. A schema, rule,
  or validation copied or moved onto a new surface is judged against the repository's rules as
  written, never passed as "retained" or "moved unchanged". Behavior callers reach only through
  surfaces that existed before the change stays out of scope. When the inherited behavior lives in
  another repository or service that the change only calls (the API a client wraps, the backend a
  CLI talks to), still report it, but start **Problem** with "Fix lies in <repository or service>"
  and say in **Fix** what this change could do meanwhile, or that it can do nothing.
- **Judge code by what it does with the values this change sends it.** Wherever the change sends
  values into code, new or existing (a helper, formatter, validator, or query), take a few values the
  change will really pass there, drawn from its actual inputs rather than from the examples the code
  or its tests were written around, and work out what the code does with them: the text it prints,
  the rows it returns, the request it sends. A name like quote or sanitize, a format string, or a
  signature says what the code is meant to do, not what it does with these values. When older code
  mishandles values that only this change sends it, the problem belongs to the change, even though no
  line of that code changed. A few realistic values are enough, not every input someone could pass,
  and a difference is a finding only when it has a concrete consequence.
- **Follow every branch the change adds, and the inputs a fix leaves out.** For each error branch,
  default, or fallback the change adds, name the real inputs that reach it and work out what the code
  does with them. A fallback that quietly does what the surrounding code exists to prevent is a
  finding. When code was changed to fix one case, check the neighboring inputs the fix does not name
  (the same operation with its other options, other kinds of input, the not-found case): a fix that
  holds only for the case its report described is half done. When two parts of the change touch the
  same code, check them where they meet.
- **Say how an ordinary user hits it, and what the fix costs.** Name the most ordinary way a regular
  user reaches the problem, not the most dramatic one: before describing an attacker or an unusual
  input, ask whether everyday use reaches the same code (a common value, a default option, a standard
  destination), and name that when it does. Say roughly how big the fix is and whether it sits before
  anything the operation changes or sends. A real problem with a very small fix is worth raising even
  when its trigger is uncommon.
- **A rule applied to one member of a family.** When the change, `plan.md`, `deviations.md`, the
  discussion notes, or the change's own comments apply a rule to one member of a family (one filter
  among a request's filters, one sort key among several, one of two routes, create but not update,
  one caller of a shared helper), list the other members and check each against the same rule. A
  member that behaves differently is a finding unless the notes give a reason for it. Confirming
  that the named member follows the rule is not enough: the reason behind the rule usually holds for
  its siblings too. Checking a family has two purposes. When the change alters shared code, check
  every caller for behavior that changed, in any product: that is always a finding. When the change
  fixes a problem at one site, look for the same problem only in behavior the change added or
  altered (other callers, other commands or routes with the same message or option). A caller the
  change leaves behaving exactly as it did on the base branch is not a finding, even when it has the
  same problem, and is not worth a follow-up either. A plan, deviation, or decision explains why
  something was done; it does not settle whether the result is right or where the code belongs, so
  judge those on the merits.
- If you find nothing, report nothing. An empty review is a valid result.
- Before reporting a candidate, trace its trigger through callers, validation, and shared helpers.
  Omit claims the code disproves or that predate the supplied scope (but see "New surfaces take on
  old behavior" and "Judge code by what it does with the values this change sends it" above). In a `--since` review, the scope line in your prompt says which problems in
  lines the PR changed before the scoped commits are in scope and how to mark them. Once those lines
  have had a full review, only problems the scoped changes cause there count (an earlier line the new
  code breaks, contradicts, or leaves stale). Flow runs a separate confirmation
  pass before presenting review findings; do not rely on the interactive triage to catch these.
- Do not edit code. You only report.

## Output format

Your whole output is one markdown document:

~~~markdown
# <Review name>

<One paragraph: what you checked and the overall result.>

## Findings

### SEC-1: <title>
- **Where:** `path/to/file.ts:123`
- **Severity:** high
- **Problem:** what is wrong.
- **Consequence:** the concrete failure scenario.
- **Trigger:** the most ordinary way a regular user reaches it.
- **Fix:** the smallest change that resolves it: one plain sentence on what changes, then the code.
- **Fix size:** one line in an existing check, a small local change, a new helper or file, or a
  redesign; and whether it sits before anything the operation changes or sends.

```json
{"review": "review-security", "verdict": "pass", "findings": [{"id": "SEC-1", "file": "path/to/file.ts", "line": 123, "severity": "high", "title": "...", "question": "rules", "failure_scenario": "A member opens another project's settings and reads its secrets."}], "files_reviewed": [{"path": "path/to/file.ts", "note": "checked the new route's permission check and project scoping"}, {"path": "docs/page.mdx", "note": "docs only, nothing in this review's area"}]}
```
~~~

- Write `None.` under Findings when there are none, and use an empty `findings` array.
- The JSON block comes last and is read by a script: valid JSON, one object per finding above,
  same IDs.
- IDs use your review's prefix and count from 1: `SIM` (simplicity), `BUG`, `CDX` (the open Codex
  review), `SEC`, `CON`, `IMP`, `UX`, `ROB` (robustness), `INT` (integration), `WRT` (writing), `XR`
  (cross-repository), `MRG` (merge check).
- `verdict` (`pass` or `fail`) is required for the simplicity gate. Other reviews may omit it.
- `files_reviewed` has one entry per manifest file, with the path exactly as the manifest writes it
  and a one-line note: what you checked in it, or why nothing in your area applies. The bug reviews
  omit it.
- **Each finding names the question it threatens and leads with its behavioral consequence.** The
  user judges a change on four questions, and triage groups findings by them, so every finding in
  the JSON carries:
  - `question`: `behaves` (a journey goes wrong: wrong result, lost or duplicated data, a step that
    fails or hangs, something else that breaks), `looks` (a screen, output, email, or payload shows
    the wrong thing or is broken), `feels` (slow, no feedback while waiting, a confusing or missing
    error, empty or no-permission states that leave the user stuck, unclear words), or `rules` (who
    can do what, a limit, validation, default, status, invariant, or contract is wrong, missing, or
    changed for existing users or integrators). Pick the one a user or client would notice first. A
    finding about the code alone (simplicity, maintainability, conventions) that changes nothing a
    user or client meets uses `null`.
  - `failure_scenario`: one sentence, in product terms with no file, function, or field names: what
    goes wrong, for whom, and when ("An admin who renames a project while a sync runs loses the new
    name."). With `question` null, what the next change to this area will trip over.
  - `title`: the short form of `failure_scenario`, the same point as a statement ("Renaming a project
    during a sync loses the new name"), since the user reads the title in the list and the failure
    scenario first when they open it. It says the consequence for a user or an operator in plain
    words, not the mechanism in the code's terms.
- **The person who reads a finding may not know this part of the product or its code.** Write the
  title, the failure scenario, and the first sentence of **Fix** for them: plain words, a setting or
  term explained the first time, no formulas or internal names. **Trigger** is the steps to reach
  it, for whoever checks it; who it hits and how often is a separate thing, which the confirmation
  writes. The confirm-findings skill has the last word on these words ("Words a person reads").
- **No ids in a finding's sentences.** The app shows the title, the failure scenario, the problem,
  the consequence and the fix as you write them, and none of Flow's ids: a person who reads "A6" or
  "T8" cannot tell what it means. Say the behavior, the test or the other finding in a few of its
  own words ("the rule that every order sends a receipt", "the test with an empty cart", "the same
  problem as the missing header row"), never by its id (`A6`, `T8`, `BUG-2`). Your own finding's
  id stays in its heading and in the JSON's `id`.
- `line` is the line in the new version of the file. Use `null` for a deleted file or a finding
  about the change as a whole, with `file` set to the most relevant file.
- Never use em dashes.
