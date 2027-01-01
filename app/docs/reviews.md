# How Flow reviews and tests a change

What happens between "build this" and "ready to try": which reviews run, how a finding is checked before you see it,
how fixes are made and reviewed, and how the change is tested. For people who work on Flow: what someone who uses it
needs is in [How Flow works](../../docs/how-it-works.md).

- [The reviews](#the-reviews)
- [Checking the findings](#checking-the-findings)
- [Fixing what they find](#fixing-what-they-find)
- [Checking the fixes of a session](#checking-the-fixes-of-a-session)
- [Testing the change](#testing-the-change)
- [The walkthrough](#the-walkthrough)
- [After the author pushes](#after-the-author-pushes)
- [After a merge from main](#after-a-merge-from-main)

## The reviews

A change is reviewed by several separate reviews, each looking for one kind of problem. You choose which run, for
every repository or for one, in the app's Settings or with `flow lanes`:

| Choice | What runs | For |
|---|---|---|
| Thorough | every review below | changes that carry more risk |
| Standard, the default | bugs, the second look at bugs, simplicity, security, impact, robustness, and across repositories | most changes: what breaks, and what it can break elsewhere |
| Quick | bugs | small changes |

You can also add reviews of your own: a name, and what to look for in plain words.

They run on the main reviewer (`flow models` sets which AI tool that is), except the second look, which always runs on
another. The short code is what a finding's ID starts with:

- **Simplicity gate (`SIM`):** sketches its own approach before reading the diff, then lists every new construct,
  named or inline (casts, object shapes, literals, regexes, hand-built controls), with the search for an existing one,
  in a reuse ledger.
- **Bugs (`BUG`):** Claude's `/code-review` when the main reviewer is Claude Code; an open bug review on any other
  tool.
- **Bugs, second look (`CDX`):** a second bug review on another model than the main reviewer's (the second look),
  with no checklist: whatever would break or surprise a user that the focused reviews would miss. A different model
  finds a different set. With one AI tool it runs on another of its models; where that tool
  names no other (Codex, Antigravity, Gemini CLI), it is skipped, and the review says so.
- **Security (`SEC`):** authorization, tenant scoping, input validation, secrets, SSRF, and a field exposure ledger:
  which roles can read each new response field, and whether they should.
- **Conventions (`CON`):** the documented rules, and precedent at two levels: the existing feature the change is most
  like (API, audit events, permissions, UI layout and components, copy, tests) and the nearest similar unit for each
  file. Names the frontend components that should be modeled on an existing one, and keeps a name ledger comparing
  every new column, field, and enum value with the existing name for the same idea.
- **Impact (`IMP`):** consumers of changed contracts, other services sharing the database, external clients, rolling
  deploys, a deploy ledger of who breaks the moment it ships (existing data, old clients still in use, self-hosted
  upgrades, stricter validation, silent behavior changes, stored references), a drift ledger of what the change
  leaves stale (docs, claims in comments, response fields nothing reads, siblings changed on one side only), whether
  the tests would fail if the code broke, and the final verification suites.
- **Usability (`UX`):** what users touch (API, Terraform, CLI, UI, docs, errors): clear, consistent, round-trippable,
  limits that agree. The wording itself is the writing review's.
- **Robustness (`ROB`):** each network call, query, job, timer, and poll when it fails, hangs, or is rate limited;
  each stored record through expiry, rotation, reauthorization, and deletion; limits on everything stored, including
  data from remote servers; what the change costs production under real load.
- **Maintainability (`QUA`):** the code-quality gate. The bar is code that reads straightforwardly: a reader
  understands each change on the first pass, without explanation; anything that needs a second read is a finding.
  Behind it: will the code the change adds make the next change in this area easier or harder? It looks at
  responsibility and placement (one job per unit, one provider's specifics kept out of shared code), interfaces and
  signatures (flag arguments, long parameter lists, leaking internals), types and data modeling (`any`, invalid
  states, stringly typed values), the level of abstraction (missing or premature), complexity and readability,
  coupling and side effects, error-handling design, testability, frontend component design, and leftovers. Every fix
  must fit the change, such as extracting a function or narrowing a type; a larger refactor is at most one
  low-severity follow-up note, never a request to rework the code around the change. Every finding names its concrete
  cost, and findings are never high.
- **Integration (`INT`):** runs on every change and first decides whether the change touches an outside system (a
  call, an SDK or driver, or docs telling readers to run or configure an outside tool), stopping with no findings when
  it does not. Lines that match `integration_triggers` and `integration_doc_triggers` (a command in a shell code
  block, minus `doc_command_skip`) reach it as a hint, never as the decision. With web search, it checks the code
  against the specs, a reference implementation, and how real providers behave, and each docs step against what that
  tool does when followed as written.
- **Writing (`WRT`):** only when the change has text users read (docs pages, API, schema, and Terraform descriptions,
  CLI help, UI copy, errors, emails; `user_text_paths` and `user_text_lines` in the settings); otherwise recorded as
  skipped. It reads each page cold, as a newcomer would, judging it by what kind of text it is (product docs,
  Terraform docs, API reference, CLI help, operator docs, UI copy, errors, emails) and comparing it with sibling pages
  of the same kind. Then it checks the claims against the code and flags jargon, facts the reader won't act on, and
  text that reads as machine-written, with a rewrite for each. It applies the repo's style guide when there is one and
  works without it.
- **Across repositories (`XR`):** where the repositories of a change meet: what one side sends or promises against
  what the other accepts. Only when the change spans several; every other review then runs once for each repository.

The gate and the reviews of one area each go through every file in `manifest.md` and account for each one in their
report (`files_reviewed`). If one leaves a file out, flow runs that review again for just the missing files; if it
still leaves one out, the stage fails and names the file. The bug review is an open review of the whole diff (Claude
Code's `/code-review` when Code review runs on Claude Code) and is not checked this way, and neither are its second
look and lanes of your own. A review that writes no report, or one flow cannot read (no JSON block at the end), runs
once more before its stage fails; the other reviews are unaffected.

`related_repos` in a repository's settings names other repos part of a change lives in (a CLI that calls the API,
say). When a changed path matches an entry's `when` patterns, every prompt gets a read-only checkout of it: a local
worktree (`local` glob) on the branch of a companion PR linked from the PR description or plan, else that PR's head or
the default branch in `~/.cache/flow/repos/`. Reviews check docs, errors, and contracts that depend on it against that
code.

## Checking the findings

Before showing a findings list or issue count, flow runs a separate Claude confirmation pass. It checks the reported
triggers against callers, validation, shared helpers, and the review scope. Disproven candidates stay in the internal
`finding-confirmations/` reports and do not appear in `findings.md`, triage, or the review walk. Unverified candidates
remain visible as `unsure`, counted separately from confirmed defects. The same code, reports, and PR context reuse
the cached result; changed inputs require confirmation again. A failed or incomplete confirmation does not fall back
to showing raw candidates.

The same pass folds repeats, so you read each problem once. Candidates with one root cause, which one change or one
decision settles, are repeats even when different reviews word them differently or anchor them at different lines or
files; ones that only share a file or a theme stay apart. flow lists the candidates that sit close together or share
most of their words in the prompt, as a hint, and the pass decides. Each repeat points at its group's lead (`same_as`
in the confirmation report) and goes under it, a chain or loop of pointers included: the finding you see names the
other reviews that found it and where ("Also found by"), takes the highest severity in the group, and keeps any
decision already made on one of its repeats. A candidate a comment in the PR discussion already makes
(`already_raised`) is set aside. On someone else's PR, a `valid` candidate in one of a few narrow categories (nobody
realistically hits it, deployment window only, unrealistic attacker, retryable transient failure, hypothetical caller,
pure efficiency; see confirm-findings) is set aside as `not_worth_raising`, with its reason. None of these needs a
decision, so triage, the walk, `flow discuss`, and the review-fix loop skip them.

Findings about fixes (a later round of `flow run`'s loop, or a fixes check) meet a reversed bar. One is raised only
when the confirmation shows that the fix misses its own finding, breaks something that worked, or harms an ordinary
path (`raise_on_fix`). Everything else (one more rare case, better tests, wording, polish of code a fix just wrote) is
listed for you and never fixed: a fixes check prints that list when it ends. The first review of the whole change is
unaffected and raises everything. The summary line counts them, and `findings.md` lists them under "Folded" with the
reason, so you can check the folding. A `same_as` pointing at a finding that is itself folded or disproved is ignored,
so a bad pointer only ever shows a repeat, never hides a finding.

## Fixing what they find

`flow run` does not hand you the raw review output. After the reviews, it runs the same confirmation pass as `flow
review`, then Claude (`implement-plan`, mode `review-fix`) decides every confirmed or uncertain finding:

- **applied:** the problem is real and the fix belongs in the change. The default, at any severity.
- **deferred:** the fix needs you: it goes against an answered plan decision, changes the scope, or settles product
  behavior, an API shape, or what users see that the plan left open.
- **rejected:** the claim does not hold, with evidence.

Along with the findings and the review reports, it gets the shared review rules and the skill of each review that
raised a finding, and makes each fix the way that review would accept it: a docs fix follows the style rules the
writing review applies. It reruns the narrow unit tests for what it touched, and the next round reviews only those
fixes.

After the implement agent and after each fix round, flow formats the changed files with each package's pinned
formatter (`formatters` in the repository's settings: an npm formatter per package folder, version read from that
package's `package-lock.json`), so a formatting slip never costs a round. The pinned copy is installed once under
`~/.cache/flow/tools/`, because worktrees have no `node_modules`. If it cannot run, flow says so and continues. Agent
reviews never run out of things to say on a fresh look, so the loop narrows each round instead:

- **Round 1** runs the gate and every review on the whole change.
- **Later rounds** run only the simplicity gate and `delta_reviews` in the settings (both bug reviews, security,
  impact, robustness), on just the last round's fixes (`git diff` between snapshots taken before and after it). A
  change across repositories is snapshotted in each one, so each repository's reviews get only its own fixes, and a
  repository the round did not touch is not reviewed again. Their prompt, and the confirmation pass, rule out problems
  in code the fixes did not change, except docs, descriptions, examples, and comments a fix left stale. When a fix
  touches text users read, `review-writing` reviews the fixes too. The other reports carry over: the loop decided
  their findings already. The gate is there because every other review asks what else can break in a fix, and only the
  gate asks whether a simpler fix would do. On fixes, it sketches the smallest fix for the findings the round
  answered, and flags a fix that re-implements what the OS or a library already does, costs far more than the risk it
  guards against, or patches an earlier round's patch. A gate failure on fixes doesn't send the change back to
  implementation; its findings go to the loop like any other.
- **A bar for fixes.** A fresh review of fixes always finds one more case, so findings about fixes are held to the bar
  `flow review` uses on someone else's PR. The confirmation pass sets aside what nobody realistically hits, an
  unrealistic attacker, or one more case of hardening past what the finding asked, and lists it under Folded in
  `findings.md` with the reason, without another round of fixes. A fix that does not solve its own finding, or breaks
  something that worked before it, is always raised. The first review of the whole change lists everything.
- **The rework alarm** watches for fixes that keep needing fixes. When the reviews of a round's fixes find problems in
  lines that round wrote, `rework_alarm_rounds` (2) rounds running, the loop stops patching. It prints the findings,
  and `flow run` ends with them in front of you, so you decide whether to keep patching that code or rethink it, with
  the gate's report for a simpler way.
- **A ledger** in `state.json` records every finding the loop saw and what happened to it (applied, deferred,
  rejected, or screened out by confirmation). A later review cannot raise one again, or a close rephrasing of a
  deferred or rejected one.
- **The loop ends** when a round has nothing confirmed to fix, or after `review_fix_rounds` rounds (default 2; 0 turns
  the loop off). The pass after the last round is still a review of the fixes; what it raises shows as "Not judged",
  never as a decision.

`flow run` then leads with "Needs your decision": only the findings the loop deferred, each with what you have to
decide. Below that is one line per round (raised, screened out, applied, deferred, rejected), so you can see whether
the loop converges; `flow status` shows the raised counts too. Each round's findings and report are in
`autofix/round-N/` in the task folder, and the walk tells you which change answers which finding. The rounds count per
approved plan. Code you edit yourself gets a full fresh review on the next `flow run`, and a fix round only if rounds
are left; `flow run --from reviews` starts the loop and its ledger over.

## Checking the fixes of a session

Every command that edits code after a review ends by reviewing its own edits: `flow address`, `flow address
--findings`, and `flow discuss`, on your own branch or on someone else's PR when you asked Claude to edit it. On
someone else's PR, what the PR already had before your edits is its author's: the check prints it as a follow-up and
never fixes it. Before the session, flow snapshots the worktree (`refs/flow/<task>/before-fixes`). Once every decision
is made and applied, the reviews (`fix_check_reviews`, all of them by default; writing still runs only when its
triggers match) read only what the session changed, against that snapshot, with the rest of the branch as context.
They look in particular for fixes that stop halfway: applied on create but not edit, in the UI but not the API, at one
caller but not the others. They search the whole branch for those other paths, even ones the session left unchanged,
but only in behavior the branch added or altered: a path that behaves as it does on the base branch is never raised.
The confirmation pass and the review-fix loop follow, exactly as in `flow run`. What predates the change is judged
against the branch's base, not the snapshot before the session, so a problem the branch introduced earlier goes to you
instead of being set aside; what is already on the base branch is printed as a follow-up, never put in front of you as
a decision. The gate runs on the fixes too, as it does on each round of `flow run`'s loop. The loop fixes at most
`fix_check_review_passes` (2) times per check, and whatever it changed is reviewed again, as is every session you
have. The rework alarm follows the whole chain, from the loop's rounds to your sessions and on across runs while the
check stays pending: when the reviews find problems in code the previous fixes had just written, two rounds running,
the loop stops patching, and your session opens with one question before the findings: keep patching that code, or
rethink it. As in `flow run`, the reviews after a loop round look at only that round's edits, so each round has less
to look at and the check converges. The review-fix loop also rejects a new restriction when the same caller can
already do the thing another way, since it would only make two paths disagree.

You see nothing to decide unless something is left: findings the loop deferred because they need your call, and what
the last review raised. In that session, Claude applies the clear, small fixes without asking and brings you only the
findings that need your judgment. They open in a short session of the same kind as `flow address --findings`. That
session's own changes are reviewed too, but after `fix_check_sessions` (1) sessions that review only reports: the
check prints what it found, fixes nothing more, and ends, so a check never chains session after session. Run `flow
discuss` to act on anything in that report. Every edit is still reviewed. A check stays pending only when you stop a
session before deciding everything, and the same command picks it up next time. A full `flow run` review of the code
as it is now also settles it. If you merge or rebase onto the base branch while a check is pending, in this worktree
or a linked one, the check applies the base branch's changes to its snapshot first, so it still reviews only the
fixes. A file that conflicts there is shown with all of the branch's edits to it. Each check lives in
`~/work/fixes-<branch>-<snapshot>/`.

## Testing the change

Claude tests the change in the running app once, after the code has settled, instead of after every step: at the end
of `flow run` (after the review-fix loop) and at the end of `flow review` (after the reviews). Implementing and fixing
use only narrow unit tests. The pass runs in this worktree's slot (`flow stack`) as it is, so you can keep testing in
it by hand at the same time: flow never resets it, and the guard stops agents from running `flow stack reset` or
`down`. Claude creates its own data (named `flow-test-...`) and leaves yours alone. With no slot running, flow starts
one (keeping the data when the slot last held this worktree) and leaves it running. Claude's work streams into the
terminal as it happens, its messages and every tool call, and the same text goes to the log. The pass sets up what
each scenario needs, and covers:

- what the change is for: the plan's scenarios, or the PR's verification steps; when the PR has none, Claude works
  them out from the diff and the stated intent;
- negative cases for each changed endpoint or permission;
- existing behavior the changed code touches, so nothing broke, plus the existing unit and E2E specs for the changed
  code (narrowed with `SPEC=`);
- a related client (a CLI, an SDK) run from its checkout against the slot, when the change depends on it;
- the UI, driven through the Playwright MCP the way a user would, signed in with the stack's test login, with a
  screenshot of each UI scenario's end state and a video of the whole scenario. On a Mac with Claude in Chrome the
  pass runs its own headless browser, so your Chrome is left alone; with the shared browser (`cdp-container`,
  `cdp-local`) it works in its own tab there, where you can watch. The browser must start; without it, UI scenarios
  are reported as untestable, never passed through the API instead. Either way the slot stays up afterwards, so you
  can try the change in your own browser.

Third-party services and infrastructure the slot lacks get a local fake before anything is called untestable: a mock
OAuth provider and MCP server, MinIO for object storage, a webhook receiver. Claude makes the slot accept the fake
with `flow stack env set` (per-slot backend variables such as `NODE_EXTRA_CA_CERTS`) and the slot's files folder,
never by editing the code or the main `.env`. That recreates the backend and interrupts your manual testing, so Claude
does it only when a scenario needs it and says so in the report. Reports say which scenarios ran against a fake. When
the pass needs you, for a step only you can do (approving on a real provider account, a hardware key) or a blocker you
could fix quickly (Chrome not connected, a failed sign-in), the pass runs every other scenario, marks that one
`needs-you`, and flow tells you. `flow run`, `flow review`, and `flow followup` never wait for you there: run `flow
test` when you are ready, and it hands you the session for just those steps (`flow test --again` reruns everything
instead). `"test_interactive": true` runs the whole pass as an interactive Claude session in your terminal instead,
which asks right away and which you exit with /exit.

The pass never resets the slot's data, and it keeps `test-progress.md` in the task folder: what it set up and each
scenario's result. If it stops partway, the next `flow test` continues from there, reusing that setup and the
screenshots it took. After a finished pass or a code change, it runs every scenario again but still reuses the setup.

The pass ends with `test-report.html` in the task folder, a page to skim in a minute: per scenario, what was done,
what was expected, what happened, its screenshots (saved in `test-shots/`), and its video (`test-videos/`), with
failures and scenarios waiting on you first. `test-record.json` keeps every scenario's last result, and
`test-report.md` what the last pass wrote. Each video opens straight on the app, shows the
page's address throughout (with where a redirect came from), shows the cursor on every click, and keeps only a
moment of each pause where Claude was reading or thinking, so a ten-minute scenario plays in a few minutes. flow cuts
the pauses with ffmpeg; without it the videos play as recorded.

Each browser test is also recorded as steps (`test-replays/`), and `flow replay <ID>` plays one again in Flow's
browser, live: its setup with fresh names, its sign-in, then its steps about a second apart, so you can watch it and
take over where it is (`flow replay --stop --take-over`). A replay is not a test: it changes no result. When a step
can't be done any more it stops there and says which and why, leaving the page as it is. A run that made no video,
screenshots or steps of a test leaves the ones an earlier run made (`test-earlier/`), marked with the day they are from.

Each failing scenario becomes a `TEST-N` finding next to the reviews' findings, for the walk, triage, or `flow address
--findings`. If no slot is free, flow says so and skips the pass. `flow test` runs it on demand, on any branch, with
or without a plan or a PR: only the pass (no review runs again, and findings and decisions stay as they are), then the
walkthrough's part written from test results. `flow status --json` says what a card owes (`owes`), so a skipped pass
is offered by itself. `flow finish` still retests what changed since the pass, and `flow review --no-test` skips the
pass.

## The walkthrough

The walkthrough is what the app shows on a change's Behavior, How it's built and Decisions tabs, so you can approve
the change, and comment on it, without reading the code line by line or testing it yourself. Flow writes it as
`walkthrough.json` in the task folder; it has no page of its own, and `flow doc` prints the card's Behavior page as
text. Its parts:

- **Client surface**: what someone who knew the product would notice is different (each shift as a Was and a Now,
  which the Behavior page leads with), every client-facing change with why and who is affected, each API, CLI, or
  Terraform contract as its real shape beside the closest existing one, what changes for existing users, and sample
  payloads.
- **How it works**: diagrams that read top to bottom as one story, each titled as the question it answers, every
  database change in a Data subsection, and the design choices (choice, instead of, why, precedent or "new pattern")
  so a wrong pattern stands out.
- **Rules**: what the system enforces, each rule before and after with its evidence.
- **What changed underneath**: the database, API routes, config, jobs and dependencies, from the diff.
- **Feel**: the states the test pass met and the words the change shows (written after the test pass).
- **Platform risk** and **Worth raising**: the risks and points the Decisions tab asks you about.
- **Chapters**: one card per area of the change, opened only to check a point.

Client surface, Rules, What changed underneath and Feel are structured data alone, since the app draws them from it;
the other parts keep their prose, each within a word budget.

The main reviewer (the Code review role's tool) checks every part against the code (and the outside service's docs,
with web search), in a session of its own. For each section it first writes its own list from the diff before reading
the writer's, so the part's framing cannot narrow what it looks for. The writer revises what it flags, checking each
issue itself first. A claim neither can confirm is dropped or marked "not confirmed in the code"; when the writer is
sure the check is wrong, the part keeps a **Disputed** note with both sides, which the app shows on the rows it is
about. `doc_verify: false` in the settings turns the check off. On a PR, `path:line` references link to the PR's code
on GitHub.

Claude writes the parts (skill `walkthrough-doc`) in the background while `flow review` runs the reviews, or while
`flow run` runs the test pass, so it adds little wait. `--no-doc` skips it. `flow doc` writes it on demand, rewriting
only what is missing for the current code; `--force` rewrites every part. The chapter outline is the one the walk uses
(`walk-outline/`), so the two tell the same story.

On your own builds `flow run` writes it only with `--doc` (or `"run_doc": true`), since you already know the change
from its plan. `flow review` and `flow followup` always write it.

## After the author pushes

A follow-up round (`flow followup`; the app starts one by itself once a push has settled, without the test pass) does
four things:

1. **Pulls** the PR's latest commit and takes the author's own changes since the last round. A merge from the base
   branch is left out: flow replays that same merge onto the commit you last reviewed and compares against it, so only
   what the author wrote (and how they resolved conflicts) is in scope. A replay that conflicts still counts: each
   conflicted file is compared against its conflicted version, so the round sees how the author resolved it and
   nothing else the merge brought in. Git older than 2.38 replays it in a throwaway worktree, since it lacks `git
   merge-tree --write-tree`, and compares conflicted files against the base branch's copy instead.
2. **Reviews** those changes in the background, each finding confirmed against the code as soon as its review is in.
   The bug reviews and the impact review always run; each other review runs when the new commits touch what it reads
   (commits that touch only docs get no simplicity, conventions, maintainability, security or robustness review;
   commits that touch only tests get no security, robustness or usability review), and the round names each one it
   left out with why. When the round ends, the card's reviews count as current for the PR's new head, so `flow review`
   afterwards has nothing to redo. They land in their own scope; raise them with `flow triage --since <id>` and `flow
   comments --since <id>` (the command prints the id). If a review fails, the findings of the others are still
   confirmed and kept, and the round's page names the one that did not finish; `--force` runs the round again.
3. **Judges every comment you posted**, in any round, against the new code and the author's replies: addressed, partly
   addressed, not addressed, pushed back (with their reason), or reopened. The comments come from what `flow comments`
   recorded when it posted, as posted. The main reviewer (what checks the work) checks every verdict against the code,
   alongside the walkthrough edits below.
4. **Brings the walkthrough up to date.** Each chapter the round touched (its files changed, or one of your points
   names it) gets a short list of edits with reasons, applied by flow so nothing else is reworded; chapters the round
   did not touch carry over unchanged. The sections are updated the same way every round, since they cover the whole
   change (a section the walkthrough lacks is written in full). Files no chapter covers get a new chapter. The check
   then goes over what the round changed: every edited passage, and any claim elsewhere in a touched chapter about
   code the round changed. If the check corrects a verdict, the chapters tied to that point are updated again.

Each round also gets `followup/round-N.html`: what needs you first, then what was addressed, then the round's new
review findings and its other changes, with points settled earlier folded away. Your points live in
`followup/ledger.json`, and each round's inputs, with the parts as they were before it, in `followup/round-N/`.

A round you start yourself also tests the author's new code end to end, the way `flow test` does, once the round's
review is done, so the round's page and the walkthrough show the test pass on the code as it is now. Failing scenarios
are counted in the round's summary and become findings for `flow triage`. A pass that is already current is reused,
one that cannot run (no free slot) leaves a note, and `flow followup --no-test` skips it. On a PR whose author flow
does not trust, the round says so as it starts; `flow review --run-code` at any point before the round gets to its
pass has that same round run it. After the round, `flow review --run-code` records your approval and runs just the
pass: the reviews already done are kept.

## After a merge from main

Merging the base branch into your branch can break it without touching a line the reviews read: a conflict resolved
the wrong way, a fix of yours dropped in a resolution, docs or comments on your branch that the incoming changes made
false, a caller main added that still expects your helper's old behavior, or a helper main just added that your
branch now duplicates. `flow merge-check` looks for exactly that, and nothing else. It is not another review of the
whole change: your change already had its reviews, and main's changes had theirs.

For each merge from the base branch since the task started, flow works out what the merge touched and writes it to
`merge-check/<merge>/scope.md`: the hunks that match neither side (`git diff-tree --cc`, your conflict resolutions and
any edits made while the merge was open), the files where your branch's own diff reads differently against the new
base than it did before (including a change of yours that disappeared), the files both sides changed, and the commits
that came in. One agent (skill `review-merge`) checks each item, and where the two sides meet, against both parents,
and reports only what the merge caused. Its findings (`MRG-n`) go to `merge-check/<merge>/report.md`.

It runs by itself. The first flow command in a task installs a `post-merge` and a `post-commit` git hook in the
repository, which start `flow merge-check` in the background after a merge (a clean one, or one you finished with `git
commit` after resolving conflicts) and tell you on the card when it is done. A repository whose hooks belong to
another tool (`core.hooksPath`, or a hook flow did not write) is left alone; `flow status` says whether the hook is
on, and `"merge_check_hook": false` turns it off. Without the hook, `flow` and `flow next` make it the next step,
`flow finish` runs it first, and `flow pr` refuses until every merge is checked (`--skip-merge-check` on either goes
on without it).

Its findings are checked against the code before you see them, and what that check disproves is dropped. They wait for
a decision like any other: `flow discuss` shows them first, keyed `merge:MRG@...` (the same finding from a later merge
keeps its key, and your decision), and `flow finish` and `flow pr` wait until each confirmed high one is decided. One
the check could not confirm is shown as not checked and holds nothing up. `flow merge-check --again` checks every
merge again, and `flow merge-check <commit>` checks one. A rebase onto the base branch is not a merge and is not
checked.
