# Flow

Flow takes a code change from a ticket or an idea to a merged pull request with AI agents doing the
line-by-line work, and helps you review other people's pull requests the same way. You judge each change
by how it behaves, with evidence, rather than by reading its diff.

Flow has two parts, both in this repository:

- **The desktop app** (`app/`), for macOS. A Build board takes each change through Planning, Building,
  Discussion and In review; a Review board lists the pull requests waiting on you. Each change has its
  behaviours, the decisions made along the way, and the evidence that each behaviour holds (tests, videos,
  screenshots), with a browser pane to try the running change yourself.
- **The engine** (`bin/flow`, `lib/`, `skills/`, `shared/`), a Python 3 command-line tool with no
  dependencies beyond the standard library. It runs each stage on the AI tools you use (Claude Code, Codex, Gemini
  CLI), keeps each change's state in a task folder, and serves the app. It also works on its own in a terminal.

## What Flow does

- **Plans.** Turns a ticket (Linear, or a plain description) into a plan with approaches, test scenarios
  and open decisions. A separate review checks the plan against the code before anything is built.
- **Builds and checks.** Implements the approved plan, runs a simplicity gate and parallel reviews
  (correctness, security, robustness, impact, usability, writing and more), confirms each finding against
  the code, and fixes what holds.
- **Tests end to end.** Starts a private, throwaway copy of your app with its databases and mocks
  (`flow stack`), tests each scenario in a real browser, and records videos and screenshots.
- **Explains.** Writes a walkthrough of what the change does for people, how it is built, and what it
  touches, with diagrams.
- **Reviews.** Pull requests assigned to you appear on their own. Flow reviews them, tests them, and drafts
  your comments; nothing is posted until you confirm. Later rounds show what changed since your last one.
- **Answers your reviewers.** Drafts a fix or a reply for each unresolved comment on your own pull request.
- **Runs where there is room.** Work can run on this Mac or on any linked Linux server over SSH, set up from
  the app with the same checklist.
- **Has a terminal when you need one.** Real terminals inside the app, several at once: in a change's folder
  (on its machine, over SSH) from its pane, or anywhere with Ctrl+`. They keep running while you look elsewhere.

Flow never commits, pushes or writes to GitHub or Linear without your confirmation.

## Getting started

### The app

It runs on macOS (Apple silicon or Intel) and on Linux (x64 or arm64: Debian, Ubuntu and their derivatives,
Fedora, RHEL and its rebuilds). Build it on the system it is for, with Node.js 22 or newer.

```sh
cd app
npm install
npm run package                  # macOS: release/mac-arm64/Flow.app (Apple silicon), release/mac/Flow.app (Intel)
open release/mac-arm64/Flow.app
npm run package:linux            # Linux: release/Flow-<version>-<arch>.AppImage, and a .deb and an .rpm
./release/Flow-*-x86_64.AppImage
```

The app carries its own copy of the engine. On first launch, **Set up this Mac** (**Set up this computer** on Linux)
installs what is missing (the command line tools or the system's own packages, Node, the GitHub CLI, the AI tools
you choose, a container runtime) and walks you through each sign-in inside the app. See [app/README.md](app/README.md) for development builds, signing and tests.

### The command line

The engine runs on macOS and Linux. See [Setup](#setup) below, then start a change with `flow plan`.

### Documentation

| Document | What it covers |
|---|---|
| [app/README.md](app/README.md) | building, testing and packaging the desktop app |
| [app/docs/design.md](app/docs/design.md) | the product and interface design, section by section |
| [app/docs/engine.md](app/docs/engine.md) | how the engine works, from the app's point of view |
| [REFERENCE.md](REFERENCE.md) | every setting |
| [STACK.md](STACK.md) | stack profiles: how Flow runs your app for testing |

## The command-line workflow

A workflow for taking a change from a ticket or an idea to a PR with Claude Code and the other AI tools you use,
and for reviewing other people's PRs. Building, you approve the plan, test the change and say what you'd
change, then run `flow finish`. Everything else runs unattended: flow tells you when the change is
ready for you to test, or earlier only if something needs a decision of yours, and `flow finish`
ends with the PR open.

```
YOU   flow plan ...        Claude, interactive: plan.md with approaches, reuse list, test scenarios
                           -> Fable reviews the plan against the code; you and Claude revise
                           it until Fable approves
      flow approve         starts `flow run`
AUTO  flow run             Claude implements (quick checks only) -> simplicity gate
                           (up to 2 automatic retries, then let through) -> 10 reviews in
                           parallel -> confirmation -> Claude fixes what holds -> gate +
                           reviews again -> one end-to-end test pass in a slot (test-report.html)
                           -> ready to test: flow says so, with deviations and open findings
YOU   test it in the app
      flow discuss         Claude, interactive: your thoughts made concrete, recorded, and changed
AUTO  flow finish          Claude retests and runs final verification (never edits code), drafts
                           the PR, then flow commits, pushes, and opens it
```

The run stops early, saying what to decide, only when implementation is blocked
(the plan cannot be built as approved), when a high-severity finding or a failing end-to-end
scenario is still open after the review-fix loop, or when the test pass needs a step only you can do
(signing in to a slot). Medium and low findings the loop left open never stop it: they are listed in
its last message and in `findings.md`. `flow finish` stops before committing when final verification
fails on this change. It commits everything uncommitted (outside `exclude`) as one commit titled from
the PR draft, and opens a ready PR without asking; on a branch that already has an open PR it only
pushes. `"autopilot": false` in the settings goes back to separate steps (`flow approve` only
approves, and you commit and run `flow pr` yourself); `flow approve --no-run` skips the run once.

### The plan review

When a planning session ends with every decision settled, Fable reviews `plan.md` against the code
before anything is built (skill `review-plan`, read-only): what the approach would break, callers
and existing data it misses, edge cases with no planned behavior, reuse that does not do what the
plan says, and acceptance criteria or inputs with no test scenario. It writes `plan-review.md`
(earlier rounds in `plan-review/round-N.md`) with a verdict: `approve` when no high or medium
finding is open, `revise` otherwise.

On `revise`, flow reopens the planning session with the findings. Claude checks each against the
code, goes through them with you, updates the plan, and records each under `## Plan review
responses` (changed, or kept with the reason). When you exit, Fable reviews the revised plan in a
fresh session, marking each earlier finding `resolved`, `withdrawn` (it accepts the reason), or still
`open`, and checking the revision itself. This repeats until Fable approves; exiting without
changing `plan.md` stops the loop.

You can also answer each finding on its own: `flow plan-answer PLAN-2 change [--text "how"]`, or
`flow plan-answer PLAN-2 keep --text "why"` (the desktop app's Plan review rows on Decisions do the
same). The answers are kept beside `plan.md` until every high and medium finding has one; then
`flow revise-plan` (which the app starts by itself) has the planning conversation revise the plan
for the ones to change in one pass, records every answer under `## Plan review responses`, and has
Fable review it again. A finding you kept with a reason counts as answered: when what Fable still
raises is only findings you kept, `flow approve` approves without `--skip-plan-review`.

`flow approve` refuses until Fable has approved the current `plan.md` (or what it still raises is
only findings you kept with a reason), and reviews it first if you edited the plan by hand. `flow
approve --skip-plan-review` approves anyway; `"plan_review": false`
in the settings turns the step off. The model is set by the `plan-review` entry in `claude_models`.

### The walkthrough

On your own builds `flow run` writes it only with `--doc` (or `"run_doc": true`), since you already
know the change from its plan; `flow doc` writes it on demand. `flow review` and `flow followup`
always write it.

The walkthrough is what the Flow app shows on a card's Behaviour, How it's built and Decisions tabs,
so you can approve the change, and comment on it, without reading the code line by line or testing it
yourself. Flow writes it as `walkthrough.json` in the task folder; it has no page of its own, and
`flow doc` prints the card's Behaviour page as text. Its parts:

- **Client surface**: what someone who knew the product would notice is different (each shift as a
  Was and a Now, which the Behaviour page leads with), every client-facing change with why and who
  is affected, each API, CLI, or Terraform contract as its real shape beside the closest existing
  one, what changes for existing users, and sample payloads.
- **How it works**: diagrams that read top to bottom as one story, each titled as the question it
  answers, every database change in a Data subsection, and the design choices (choice, instead of,
  why, precedent or "new pattern") so a wrong pattern stands out.
- **Rules**: what the system enforces, each rule before and after with its evidence.
- **What changed underneath**: the database, API routes, config, jobs and dependencies, from the diff.
- **Feel**: the states the test pass met and the words the change shows (written after the test pass).
- **Platform risk** and **Worth raising**: the risks and points the Decisions tab asks you about.
- **Chapters**: one card per area of the change, opened only to check a point.

Client surface, Rules, What changed underneath and Feel are structured data alone, since the app draws
them from it; the other parts keep their prose, each within a word budget.

The main reviewer (the Code review role's tool) checks every part against the code (and the outside service's docs,
with web search), in a session of its own. For each section it first writes its own list from the diff before
reading the writer's, so the part's framing cannot narrow what it looks for. The writer revises what it flags,
checking each issue itself first. A claim neither can confirm is dropped or marked "not confirmed in the code"; when
the writer is sure the check is wrong, the part keeps a **Disputed** note with both sides, which the app shows on the rows it is
about. `doc_verify: false` in the settings turns the check off. On a PR, `path:line` references link
to the PR's code on GitHub.

Claude writes the parts (skill `walkthrough-doc`) in the background while `flow review` runs the
reviews, or while `flow run` runs the test pass, so it adds little wait. `--no-doc` skips it. `flow
doc` writes it on demand, rewriting only what is missing for the current code; `--force` rewrites
every part. The chapter outline is the one the walk uses (`walk-outline/`), so the two tell the same
story.

### Following up after the author pushes: `flow followup`

After you post comments on someone else's PR and the author pushes changes, run `flow followup`. Run
it again after every push; it tracks the rounds itself, so you never pass a commit, and a run with
nothing new says so and does nothing. `--force` runs the latest round again from where it started
(the walkthrough you had stays readable until the new one replaces it).

Each round:

1. **Pulls** the PR's latest commit and takes the author's own changes since the last round. A merge
   from the base branch is left out: flow replays that same merge onto the commit you last reviewed and
   compares against it, so only what the author wrote (and how they resolved conflicts) is in scope. A
   replay that conflicts still counts: each conflicted file is compared against its conflicted version,
   so the round sees how the author resolved it and nothing else the merge brought in. Git older than
   2.38 replays it in a throwaway worktree, since it lacks `git merge-tree --write-tree`, and compares
   conflicted files against the base branch's copy instead.
2. **Reviews** those changes in the background, each finding confirmed against the code as soon as
   its review is in. The bug reviews and the impact review always run; each other review runs when the
   new commits touch what it reads (commits that touch only docs get no simplicity, conventions,
   maintainability, security or robustness review; commits that touch only tests get no security,
   robustness or usability review), and the round names each one it left out with why. When the round
   ends, the card's reviews count as current for the PR's new head, so `flow review` afterwards has
   nothing to redo. They land in their own scope; raise them with
   `flow triage --since <id>` and `flow comments --since <id>` (the command prints the id). If a review
   fails, the findings of the others are still confirmed and kept, and the round's page names the one
   that did not finish; `--force` runs the round again.
3. **Judges every comment you posted**, in any round, against the new code and the author's replies:
   addressed, partly addressed, not addressed, pushed back (with their reason), or reopened. The
   comments come from what `flow comments` recorded when it posted, as posted. The main reviewer (Code review's
   tool) checks every verdict against the code, alongside the walkthrough edits below.
4. **Brings the walkthrough up to date.** Each chapter the round touched (its files changed, or one
   of your points names it) gets a short list of edits with reasons, applied by flow so nothing else
   is reworded; chapters the round did not touch carry over unchanged. The sections are updated the
   same way every round, since they cover the whole change (a section the walkthrough lacks is
   written in full).
   Files no chapter covers get a new chapter. The check then goes over what the round changed: every edited passage,
   and any claim elsewhere in a touched chapter about code the round changed. If the check corrects a verdict, the
   chapters tied to that point are updated again.

Each round also gets `followup/round-N.html`: what needs you first, then what was addressed, then the
round's new review findings and its other changes, with points settled earlier folded away. Your
points live in `followup/ledger.json`, and each round's inputs, with the parts as they were before
it, in `followup/round-N/`.

Each round also tests the author's new code end to end, the way `flow test` does, once the round's review is
done, so the round's page and the walkthrough show the test pass on the code as it is now. Failing scenarios are
counted in the round's summary and become findings for `flow triage`. A pass that is already current is reused,
one that cannot run (no free slot) leaves a note, and `flow followup --no-test` skips it. On a PR whose
author flow does not trust, the round says so as it starts; `flow review --run-code` at any point before
the round gets to its pass has that same round run it. After the round, `flow review --run-code` records
your approval and runs just the pass: the reviews already done are kept.

### Talking it through: `flow discuss`

`flow discuss [your thoughts]` opens a Claude session (skill `discuss-change`) with the walkthrough, the
findings, and the test report as context. Say what you think; Claude restates each thought as a
concrete point with its `path:line`, checks it against the code, and once you agree records it in
`discuss-notes.md` and acts on it: on your own branch it makes the change (narrow unit tests and lint
on what it touched); on someone else's PR it keeps the point as a `comment` or `ask`, which
`flow comments` drafts and posts with triage's. `flow discuss` resumes the same conversation; `--new`
starts a fresh one and keeps the notes. When the session ends, flow reviews the changes it made (see
"The fixes check"); then `flow test` and `flow finish`.

On someone else's PR, Claude edits the code only when you ask it to. Before the first edit it says
once that the branch is the author's and may be moving, and checks that the worktree is at the PR's
current head; when it is not, it says so and asks before editing. The edit is made as on your own
branch and recorded as a `change` point, and the fixes check reviews it when the session ends. The
session's summary lists those edits apart from the comment and ask points: they stay uncommitted, and
you commit and push them yourself after telling the author. `flow comments` never posts a `change`
point. While the worktree holds exactly those edits, the PR's reviews, triage, and walk stay current
(they are of the author's code), `flow comments` posts with them in place, anchored to the PR's own
code, and `flow test` runs the app with them. `flow review` refuses until you commit, push, or set
them aside, since it would read them as the author's, and `flow followup` does not move the worktree
to the author's new commits until then.

`flow finish` never edits code: it retests, verifies, and drafts the PR, and it fails if its agent
changed anything. Every fix goes through a session flow reviews, so the fixes a walk decides are made
in `flow discuss`, which lists them first (keys `walk:<ID>`). `flow finish` and `flow pr` refuse while
a walk fix is not made, a `flow discuss` or `flow address` session is still open, or a check of its
edits has not finished, and `flow pr` refuses when no review has read the code as it is now.

Open findings: nothing else puts findings in front of you once the review-fix loop has spent its
rounds (the walkthrough leaves them out), so `flow run` prints them, and on your own branch
`flow discuss` shows every open finding before your own thoughts and records your decision on each
as a point with its `finding` key. Open means confirmed (or not yet confirmed) and settled neither by
the loop nor by a decision. That includes findings from reviews of older code: a review goes stale
when the code changes, and its findings move to "Not rechecked" in `findings.md` instead of
disappearing, keeping any "not valid" verdict from when they were confirmed (on a review of someone
else's PR the confirmed ones stay in the list instead, and one line says which are about code that
changed since). It also includes the
findings of a `flow review` of your own branch (keys `review:...`). `flow finish` and `flow pr` refuse
while a high-severity one (including a failing end-to-end scenario) has no decision
(`--accept-findings` overrides); medium and low ones are left open and listed. Keys are the ID
plus a hash of the review, file, and title, because rounds reuse IDs.

A plain `flow discuss` on a branch with its own task always uses that task, even when a
`flow review` of the branch is newer.

`flow decide <key> fix|drop|note|defer [--reason "..."]` records your decision on one open finding
without a session, as a point in `discuss-notes.md` (keys as `flow status --json` lists them). A later
decision on the same finding replaces the earlier one. `drop`, `note`, and `defer` settle the finding
at once; `fix` is recorded as a pending change and keeps the finding open, so `flow finish` still waits,
until the next `flow discuss` makes it and the fixes check reviews it. On `fix`, `--reason` says how you want
it fixed; the discussion follows that line, and what you settled in the finding's thread, over the review's
suggested fix. `--batch FILE` (or `-` for
standard input) takes a JSON list of `{key, decision, note}`; `--json` prints what was recorded, with
`fixes_due` once every high-severity finding is decided and one is a fix. While a discussion turn or the
check of fixes is running, the decision is saved (`queued`) and written when that work ends.

`flow record [--repo OWNER/NAME] [--json] [QUERY...]` searches the living record of a repository: the
behaviours of every card (what the plan intended, what was built, what a finding threatens), the decisions
people made with their whys and the words they came from, and the evidence for each, finished cards
included. Questions work ("why does an empty list average to 0?"). A card's record is kept in
`repos/<name>/record/` in the private folder when it finishes, when its PR opens or is pushed, when its
review is done, and again when its PR merges, so it outlives the task folder. When it is kept, each
behaviour the card built is linked to the earlier cards' behaviours it continues, changes or replaces
("invites expire after 7 days" changes "invites never expire"), so the record shows a behaviour's history
across cards; `flow record --link [--again]` in a task does it now. A decision recorded from the app,
made with `flow decide`, or answered in the plan is checked against the card's other decisions, its plan,
and the repository's record, decisions on the same behaviour's history first, by a cheap Claude pass (the
`check-decision` entry in `claude_models`), in the background for `flow decide` and the plan's answers; a
conflict waits on you until a later decision supersedes one side, which may be another card's decision.

`flow plan` takes a ticket (`flow plan PROJ-123`), a description (`flow plan "add retries to webhook
delivery"`), or nothing, in which case Claude asks what to build. Passing a description later adds it
to the same planning conversation.

A ticket from a connected tracker is read by flow itself: `flow connections connect linear` takes a
personal API key (checked with Linear, then kept in `connections/linear.json` in the private folder,
readable only by you), and from then on `flow plan ENG-123` or a Linear URL writes the ticket to
`ticket.md` in the task folder and starts the planning session from it. `flow ticket <key or URL>` shows
a ticket. Without a connection, or when the tracker cannot be reached, Claude fetches the ticket with its
own tools or asks you for it.

### After a merge from main: `flow merge-check`

Merging the base branch into your branch can break it without touching a line the reviews read: a
conflict resolved the wrong way, a fix of yours dropped in a resolution, docs or comments on your
branch that the incoming changes made false, a caller main added that still expects your helper's old
behavior, or a helper main just added that your branch now duplicates. `flow merge-check` looks for
exactly that, and nothing else. It is not another review of the whole change: your change already had
its reviews, and main's changes had theirs.

For each merge from the base branch since the task started, flow works out what the merge touched and
writes it to `merge-check/<merge>/scope.md`: the hunks that match neither side (`git diff-tree --cc`,
your conflict resolutions and any edits made while the merge was open), the files where your branch's
own diff reads differently against the new base than it did before (including a change of yours that
disappeared), the files both sides changed, and the commits that came in. One agent (skill
`review-merge`, Opus by default through the `merge-check` entry in `claude_models`) checks each item,
and where the two sides meet, against both parents, and reports only what the merge caused. Its
findings (`MRG-n`) go to `merge-check/<merge>/report.md`.

It runs by itself. The first flow command in a task installs a `post-merge` and a `post-commit` git
hook in the repository, which start `flow merge-check` in the background after a merge (a clean one,
or one you finished with `git commit` after resolving conflicts) and tell you on the card when it is done. A
repository whose hooks belong to another tool (`core.hooksPath`, or a hook flow did not write) is left
alone; `flow status` says whether the hook is on, and `"merge_check_hook": false` turns it off. Without
the hook, `flow` and `flow next` make it the next step, `flow finish` runs it first, and `flow pr`
refuses until every merge is checked (`--skip-merge-check` on either goes on without it).

Its findings are checked against the code before you see them, and what that check disproves is dropped.
They wait for a decision like any other: `flow discuss` shows them first, keyed `merge:MRG@...` (the same
finding from a later merge keeps its key, and your decision), and `flow finish` and `flow pr` wait until each
confirmed high one is decided. One the check could not confirm is shown as not checked and holds nothing up. `flow merge-check --again` checks every merge
again, and `flow merge-check <commit>` checks one. A rebase onto the base branch is not a merge and is
not checked.

### Bringing main in: `flow update-base`

`flow update-base` brings the change's branch up to date with its base branch, in each of its
repositories. It fetches the base and merges it (a rebase only when the repository's settings say
`"update_base": "rebase"`, or with `--rebase`). Flow's own uncommitted work on the change is committed
first; edits Flow never saw, a card that is busy, or a repository whose base Flow can't tell are refused
in one line, and nothing changes.

A clean merge is checked with `review-merge` (as `flow merge-check` would) and pushed to the pull request
when there is one. When the merge stops on conflicts, an agent (`implement-plan`, mode `resolve-conflicts`)
is told what the change is for (its plan, behaviours and decisions) and what main did to each conflicted
file, and resolves them judging each file by what both sides intend. A file main deleted that the change
edited is deleted too when the change's behaviour lives elsewhere, moved when main moved it, and kept
otherwise; every file the agent deleted, and anything it is unsure of, is listed first for you with its
reason. The resolved merge is then checked, and it waits: each file has a sentence for what the change did,
what main did and what was kept, with its diff. `flow update-base --push` sends it to the pull request;
`--undo` resets the branch to where it was before the update.

An update that stops (the resolution left conflict markers, deleted a file both sides still have, or deleted
one without a reason; the agent failed; you stopped it) puts the branch back as it was and keeps what it had
resolved as a commit on no branch (`refs/flow/update/<branch>`). `flow update-base --accept` puts a kept
resolution that is all there on the branch, where it is checked and waits for your push like any other;
`--undo` discards it. A merge or rebase of the base branch you began by hand is carried on from where it
stands: what you resolved stays, the agent resolves only what is still unmerged, and an update that stops
leaves your merge open. `flow update-base --check [--json]` says how far behind each repository is and whether merging
would conflict, without touching the worktree (`git merge-tree --write-tree`, including uncommitted work).

### The review-fix loop

`flow run` does not hand you the raw review output. After the reviews, it runs the same
confirmation pass as `flow review`, then Claude (`implement-plan`, mode `review-fix`) decides
every confirmed or uncertain finding:

- **applied:** the problem is real and the fix belongs in the change. The default, at any severity.
- **deferred:** the fix needs you: it goes against an answered plan decision, changes the scope, or
  settles product behavior, an API shape, or what users see that the plan left open.
- **rejected:** the claim does not hold, with evidence.

Along with the findings and the review reports, it gets the shared review rules and the skill of
each review that raised a finding, and makes each fix the way that review would accept it: a docs fix
follows the style rules the writing review applies. It reruns the narrow unit tests for what it
touched, and the next round reviews only those fixes.

After the implement agent and after each fix round, flow formats the changed files with each package's
pinned formatter (`formatters` in the repository's settings: an npm formatter per package folder, version
read from that package's `package-lock.json`), so a formatting slip never costs a round. The pinned copy is
installed once under `~/.cache/flow/tools/`, because worktrees have no `node_modules`. If it cannot run,
flow says so and continues.
Agent reviews never run out of things to say on a fresh look, so the loop narrows each round instead:

- **Round 1** runs the gate and every review on the whole change.
- **Later rounds** run only the simplicity gate and `delta_reviews` in the settings (both bug reviews,
  security, impact, robustness), on just the last round's fixes (`git diff` between snapshots taken before and after
  it). A change across repositories is snapshotted in each one, so each repository's reviews get only
  its own fixes, and a repository the round did not touch is not reviewed again. Their prompt,
  and the confirmation pass, rule out problems in code the fixes did not change, except docs,
  descriptions, examples, and comments a fix left stale. When a fix touches text users read,
  `review-writing` reviews the fixes too. The other reports carry over: the loop decided their
  findings already. The gate is there because every other review asks what else can break in a
  fix, and only the gate asks whether a simpler fix would do. On fixes, it sketches the smallest fix
  for the findings the round answered, and flags a fix that re-implements what the OS or a library
  already does, costs far more than the risk it guards against, or patches an earlier round's patch.
  A gate failure on fixes doesn't send the change back to implementation; its findings go to the
  loop like any other.
- **A bar for fixes.** A fresh review of fixes always finds one more case, so findings about fixes
  are held to the bar `flow review` uses on someone else's PR. The confirmation pass sets aside what
  nobody realistically hits, an unrealistic attacker, or one more case of hardening past what the
  finding asked, and lists it under Folded in `findings.md` with the reason, without another round
  of fixes. A fix that does not solve its own finding, or breaks something that worked before it,
  is always raised. The first review of the whole change lists everything.
- **The rework alarm** watches for fixes that keep needing fixes. When the reviews of a round's
  fixes find problems in lines that round wrote, `rework_alarm_rounds` (2) rounds running, the loop
  stops patching. It prints the findings, and `flow run` ends with them in front of you, so you
  decide whether to keep patching that code or rethink it, with the gate's report for a simpler way.
- **A ledger** in `state.json` records every finding the loop saw and what happened to it (applied,
  deferred, rejected, or screened out by confirmation). A later review cannot raise one again, or a
  close rephrasing of a deferred or rejected one.
- **The loop ends** when a round has nothing confirmed to fix, or after `review_fix_rounds` rounds
  (default 2; 0 turns the loop off). The pass after the last round is still a review of the fixes;
  what it raises shows as "Not judged", never as a decision.

`flow run` then leads with "Needs your decision": only the findings the loop deferred, each with what
you have to decide. Below that is one line per round (raised, screened out, applied, deferred,
rejected), so you can see whether the loop converges; `flow status` shows the raised counts too.
Each round's findings and report are in `autofix/round-N/` in the task folder, and the walk tells
you which change answers which finding. The rounds count per approved plan. Code you edit yourself
gets a full fresh review on the next `flow run`, and a fix round only if rounds are left;
`flow run --from reviews` starts the loop and its ledger over.

### Testing end to end, once

Claude tests the change in the running app once, after the code has settled, instead of after every
step: at the end of `flow run` (after the review-fix loop) and at the end of `flow review` (after the
reviews). Implementing and fixing use only narrow unit tests. The pass runs in this worktree's
slot (`flow stack`) as it is, so you can keep testing in it by hand at the same time: flow never resets
it, and the guard stops agents from running `flow stack reset` or `down`. Claude creates its own data
(named `flow-test-...`) and leaves yours alone. With no slot running, flow starts one (keeping the
data when the slot last held this worktree) and leaves it running. Claude's work streams into the
terminal as it happens, its messages and every tool call, and the same text goes to the log. The
pass sets up what each scenario needs, and covers:

- what the change is for: the plan's scenarios, or the PR's verification steps; when the PR has none,
  Claude works them out from the diff and the stated intent;
- negative cases for each changed endpoint or permission;
- existing behavior the changed code touches, so nothing broke, plus the existing unit and E2E specs
  for the changed code (narrowed with `SPEC=`);
- a related client (a CLI, an SDK) run from its checkout against the slot, when the change depends on it;
- the UI, driven through the Playwright MCP the way a user would, signed in with the stack's test
  login, with a screenshot of each UI scenario's end state and a video of the whole scenario. On a Mac
  with Claude in Chrome the pass runs its own headless browser, so your Chrome is left alone; with the
  shared browser (`cdp-container`, `cdp-local`) it works in its own tab there, where you can watch. The
  browser must start; without it, UI scenarios are reported as untestable, never passed through the API
  instead. Either way the slot stays up afterwards, so you can try the change in your own browser.

Third-party services and infrastructure the slot lacks get a local fake before anything is called
untestable: a mock OAuth provider and MCP server, MinIO for object storage, a webhook receiver.
Claude makes the slot accept the fake with `flow stack env set` (per-slot backend variables such as
`NODE_EXTRA_CA_CERTS`) and the slot's files folder, never by editing the code or the main `.env`.
That recreates the backend and interrupts your manual testing, so Claude does it only when a scenario
needs it and says so in the report. Reports say which scenarios ran against a fake. When the pass needs
you, for a step only you can do (approving on a real provider account, a hardware key) or a blocker you
could fix quickly (Chrome not connected, a failed sign-in), the pass runs every other scenario, marks
that one `needs-you`, and flow tells you. `flow run`, `flow review`, and `flow followup` never wait
for you there: run `flow test` when you are ready, and it hands you the session for just those steps
(`flow test --again` reruns everything instead). `"test_interactive": true` runs the whole pass as an
interactive Claude session in your terminal instead, which asks right away and which you exit with
/exit.

The pass never resets the slot's data, and it keeps `test-progress.md` in the task folder: what it set
up and each scenario's result. If it stops partway, the next `flow test` continues from there,
reusing that setup and the screenshots it took. After a finished pass or a code change, it runs every
scenario again but still reuses the setup.

The pass ends with `test-report.html` in the task folder, a page to skim in a minute: per scenario,
what was done, what was expected, what happened, its screenshots (saved in `test-shots/`), and its
video (`test-videos/`), with failures and scenarios waiting on you first. `test-record.json` keeps every
scenario's last result, and `test-report.md` what the last pass wrote. Each video opens on a title card naming the scenario and its input, shows the page's
address throughout (with where a redirect came from), shows the cursor on every click, and keeps only a moment of each pause where Claude was reading or thinking, so a ten-minute scenario
plays in a few minutes. flow cuts the pauses with ffmpeg; without it the videos play as recorded.

Each browser test is also recorded as steps (`test-replays/`), and `flow replay <ID>` plays one again in Flow's
browser, live: its setup with fresh names, its sign-in, then its steps about a second apart, so you can watch it and
take over where it is (`flow replay --stop --take-over`). A replay is not a test: it changes no result. When a step
can't be done any more it stops there and says which and why, leaving the page as it is.

Each failing scenario becomes a `TEST-N` finding next to the reviews' findings, for the walk, triage,
or `flow address --findings`. If no slot is free, flow says so and skips the pass. `flow test` runs it
on demand, on any branch, with or without a plan or a PR: only the pass (no review runs again, and
findings and decisions stay as they are), then the walkthrough's part written from test results.
`flow status --json` says what a card owes (`owes`), so a skipped pass is offered by itself. `flow finish` still retests what changed since
the pass, and `flow review --no-test` skips the pass.

The gate and the reviews of one area each go through every file in `manifest.md` and account for each one in
their report (`files_reviewed`). If one leaves a file out, flow runs that review again for just the
missing files; if it still leaves one out, the stage fails and names the file. The bug review is
an open review of the whole diff (Claude Code's `/code-review` when Code review runs on Claude Code) and is not
checked this way, and neither are its second look and lanes of your own.
A review that writes no report, or one flow cannot read (no JSON block at the end), runs once more before its stage
fails; the other reviews are unaffected.

## Reviewing a PR

```
AUTO  flow review [PR URL | branch]   check out the PR (nothing: review this worktree's branch), fetch
                                      its description and discussion, run the gate + 7 reviews, then
                                      confirm candidates against the code, test the change end to end
                                      in the slot, then print the retained findings
YOU   flow triage                     offered right after confirmation: discuss each retained finding
                                      with Claude, then comment, drop, or ask the author
YOU   flow ui                         when the change touches the UI (`ui_patterns` in the settings, default
                                      UI file types): Claude screenshots each changed screen and state, you judge
                                      each shot, and your words go to ui-feedback.md. Skipped otherwise;
                                      `flow ui --force` captures anyway
YOU   flow comments                   Claude drafts a comment for each finding you raised in triage; you read
                                      them and confirm, and flow posts them on the PR as one review from you
OPT   flow walk                       walk the change with Claude to understand it and review it yourself
```

Triage groups findings by what they ask of you. The confirmation pass labels each one (its **Kind** in
`findings.md`, counted on the summary line):

1. **Judgment calls** (tradeoffs, product choices, "…: intended?") come first, one at a time, each
   checked against the code and prepared ahead in the background.
2. **Clear defects** (wrong, with an obvious fix) come as one numbered batch that is raised unless you
   name numbers to drop or discuss.
3. **Cleanup** (reuse, types, structure, test fixtures) comes as a pick list.
4. **Uncertain** findings (the confirmation could not settle them) come as a pick list marked
   unverified.

The confirmation pass also rates each finding's **Likelihood** (everyday use, realistic but uncommon,
or contrived: two failures at once, exact timing, a setup no real user has) and its **Impact**
(serious, moderate, or minor), each with a one-line reason. The clear defects batch is grouped by
likelihood, serious first within each group, and triage suggests dropping the contrived ones unless
their fix is a line or two. `flow discuss` lists your own branch's open findings the same way.

Picked items get the usual check and decision; the rest are dropped with a reason saying which list
they came from. A finding with no label counts as a judgment call, so a bad label costs attention and
never hides one.

Triage saves after every finding, so `flow triage` resumes where you stopped. After new commits and a
re-review, it starts a new round that reuses your decisions on findings that did not change. `flow
review --no-triage` skips the offer.

`flow comments` turns triage's `comment` and `ask` decisions into review comments. Claude drafts
each one from your note and the finding, for an author reading it cold: the situation that
triggers it, what they'd expect and what happens instead, and one ask, one issue per comment in your
voice and the PR's own vocabulary (`review-comments.md`; edit a `body` there
and rerun to post your wording, or run `flow comments --redraft` to replace the drafts with new
flow shows them with their `file:line`. Before anything is posted you can change them right there:
type a change in plain words ("3: shorter, drop the second sentence", or "less formal" for all of
them) and Claude revises just those drafts under the same rules and shows them again, or `e 3` opens
draft 3 in your editor. Every change is saved to the drafts file, so a rerun keeps it. Nothing is
posted until you answer `y` (or numbers to hold some back); an empty answer or `q` stops. They go up as one "Comment" review, each inline on its line.
A line outside the PR's diff hunks can't take an inline comment, so it goes in the review's summary
with a link to the line. flow refuses while the PR has commits you did not triage, and remembers
what it posted, so a rerun posts only what is left. UI feedback from `flow ui` is still yours to
post.

What you settled about a finding in a conversation counts too: Claude reads each drafted finding's
own thread (the app's Ask on a finding) and the card chat's turns about it, and what you agreed there
(the real point, how serious it is, the fix, a question instead of a claim) wins over the finding's
first wording, written as your own comment. A draft Flow wrote is drafted again once you say more in
its finding's thread; a draft you edited is kept as you wrote it.

Without a prompt, for scripts and the desktop app: `flow comments --draft-only` writes the drafts and
stops; `flow comments --yes` posts every draft as it stands, and `--only-draft IDS` (the decision ids a draft
covers, comma-separated; repeatable) only that one, at once; `flow comments --set N --body-file FILE`
replaces draft N's text with the file's (standard input without `--body-file`). Triage decisions can be
recorded the same way: `flow decide <key> comment|drop|ask [--note "..."]` writes one to
`triage-notes.md` as a triage session would (the note is the point to raise; for `drop`, the reason),
and `--batch FILE` takes a JSON list of `{key, decision, note}`. `--said "..."` adds your own note to
the decision ("keep it as a question", "the author already said it's intended"): the draft follows it,
and a later round that restates a dropped finding shows the drop with its note. Once every finding has
a decision, triage is complete and `flow comments` drafts from it.

Before showing a findings list or issue count, flow runs a separate Claude confirmation pass. It
checks the reported triggers against callers, validation, shared helpers, and the review scope.
Disproven candidates stay in the internal `finding-confirmations/` reports and do not appear in
`findings.md`, triage, or the review walk. Unverified candidates remain visible as `unsure`, counted
separately from confirmed defects. The same code, reports, and PR context reuse the cached result;
changed inputs require confirmation again. A failed or incomplete confirmation does not fall back
to showing raw candidates.

The same pass folds repeats, so you read each problem once. Candidates with one root cause, which one
change or one decision settles, are repeats even when different reviews word them differently or
anchor them at different lines or files; ones that only share a file or a theme stay apart. flow lists
the candidates that sit close together or share most of their words in the prompt, as a hint, and the
pass decides. Each repeat points at its group's lead (`same_as` in the confirmation report) and goes
under it, a chain or loop of pointers included: the finding you see names the other reviews that
found it and where ("Also found by"), takes the highest severity in the group, and keeps any decision
already made on one of its repeats. A
candidate a comment in the PR discussion already makes (`already_raised`) is set aside. On someone
else's PR, a `valid` candidate in one of a few narrow categories (nobody realistically hits it,
deployment window only, unrealistic attacker, retryable transient failure, hypothetical caller, pure
efficiency; see confirm-findings) is set aside as `not_worth_raising`, with its reason. None of these
needs a decision, so triage, the walk, `flow discuss`, and the review-fix loop skip them.

Findings about fixes (a later round of `flow run`'s loop, or a fixes check) meet a reversed bar. One
is raised only when the confirmation shows that the fix misses its own finding, breaks something that
worked, or harms an ordinary path (`raise_on_fix`). Everything else (one more rare case, better
tests, wording, polish of code a fix just wrote) is listed for you and never fixed: a fixes check
prints that list when it ends. The first review of the whole change is unaffected and raises
everything. The
summary line counts them, and `findings.md` lists them under "Folded" with the reason, so you can
check the folding. A `same_as` pointing at a finding that is itself folded or disproved is ignored,
so a bad pointer only ever shows a repeat, never hides a finding.

### One change across several repositories

When a change spans repositories (an API change and its client in a CLI or an SDK),
review it as one: link the other repository's worktree to the task, and every review, the
walkthrough, triage, and `flow comments` cover both.

```sh
flow review --with ~/path/to/cli-worktree
```

`--with` takes another repository's worktree and is repeatable. flow also links one on its own: when
the PR description links a companion PR in another repository and a worktree on that PR's branch
exists under `worktree_roots` (machine.json, plus each `related_repos` entry's `local`), it is linked
and flow says so. Once linked, the task remembers it; later commands need nothing extra.

The other repository's files join the manifest as `<name>:<path>` (the name is the repository's), each
against its own base. Every review reads both worktrees and checks the contracts between them (a field
one side sends and the other rejects, a renamed route the other side still calls). `flow comments`
posts one review per PR, each comment on the PR of the repository its file is in.  A linked worktree
is reviewed as it stands locally; flow does not pull it during a review. Linking a repository the
change does not touch (only so its app can run) leaves the reviews current.

**The setup question.** In a terminal, `flow review` first shows what it knows (the PR, anything
linked) and asks one open question: another repository's worktree that is part of this change, a
focus, skipping the test pass. Answer in plain words ("also the python SDK one") and Claude links what
you mean or asks one question back; press Enter with nothing typed to start. `--yes` skips it, and it
never appears outside a terminal (or with `FLOW_SETUP=0`).

**Links stay until you change them.** `flow link` lists them, `flow link PATH` adds one (or keeps one
that moved to a new branch), and `flow unlink NAME` drops it; the next review then covers the other
repositories without it. Every command first checks each linked worktree still exists and is on the
branch it was linked on: one that was deleted or switched to other work stops the command, and in a
terminal you choose to relink or unlink it. Running flow inside a linked worktree uses the task it is
linked into, and says so (`flow review TARGET` with an explicit target is the exception).

**Follow-ups track each PR on its own.** Each `flow followup` round pulls every linked PR (fast-forward
only, and never a worktree with local changes), takes that repository's own new commits since its
last round (merges from its base branch left out, as for the main PR), and reviews and judges them
with the main PR's. A round runs when either PR moved. A linked PR that was merged or closed is no
longer pulled, and `flow comments` posts nothing to it.

**Planning and building across repositories.** `flow plan` asks the same setup question before the
planning session (which repository the change also needs), and the plan covers both sides: the files
in each, named `<name>:<path>` for the linked one, the contract between them, and test scenarios that
run them together. When the planning session finds it needs another repository, it asks you for its
worktree and flow links it when the plan is saved. `flow run` then implements both sides, each in its
own worktree, and runs each repository's own checks there; it never commits or switches branches in
either. The snapshots flow takes before changing code cover every linked worktree, so a restart
restores both, and the check that reviews fixes after `flow discuss` or `flow address` covers what they
changed in either. The gate, the reviews, and the walkthrough cover both, and `flow finish` drafts a PR
for each repository it edited. After you commit in each, `flow pr` opens them together, each body
naming the other as its companion.

### Reviewing changes since a commit

Use `--since COMMIT` to review only what changed after a commit you already reviewed:

```sh
flow review 123 --since afa39c1
flow walk --since afa39c1
flow triage --since afa39c1
```

To start this scope's review again even when the code has not changed:

```sh
flow review --since afa39c1 --force
```

`--force` archives the previous reports, confirmation results, prepared steps, and triage/walk
progress under `history/` in that scope's task folder, then reruns the selected reviews and
confirmation. Your previous notes remain in the archive; triage and walk start fresh so reused
finding IDs do not inherit unrelated decisions. Other branches, comparison scopes, build tasks,
and UI feedback keep their results. With `--only`, only the named review stages rerun. The
end-to-end pass reruns too, unless it is skipped. Normal reruns still reuse unchanged results.

The comparison starts at that exact commit, excluding the commit itself, and ends at the current
worktree, including staged, unstaged, and untracked changes. Local-only exclusions still apply. The
commit must be available locally and be an ancestor of the checked-out branch's HEAD. Flow resolves
it to a full commit ID; a short ID or tag that resolves to the same commit resumes the same scope.
Use a commit ID to keep the boundary fixed when the branch moves.

`flow walk --since COMMIT` can start on the current branch without running reviews first. It fetches
the PR context when available and walks only the scoped changes. `flow triage --since COMMIT` needs
completed reviews for that scope; run `flow review --since COMMIT` first. Earlier code and the PR's
discussion remain available as context. A scoped review still reports problems its reviewers notice in
lines the PR changed before COMMIT, titled "(earlier in this PR)"; only code from before the PR is off
limits.

A scoped review never looks again at the PR's earlier code on its own, so it ends with a note when the
branch's full-PR review is missing, ran only some reviews, or is out of date (the code or a review
skill changed since). `flow replies` shows the same note. Run `flow review` without `--since` before
you ask for a re-review.

Each comparison commit has its own reports, walk notes, and triage decisions in
`~/work/review-<branch>-since-<full-commit-id>/`. Repeat `--since` on subsequent commands to select
that scope. Commands without it keep their usual full-change behavior and saved progress. The flag
also works with `flow status`, `flow findings`, `flow logs`, `flow next`, and `flow ui`. It can be
combined with review options such as `--only security,bugs`, `--light`, and `--no-test`.

The reviews (each on the main reviewer, the Code review role's tool, unless noted; `flow models`):

- **Simplicity gate (`SIM`):** sketches its own approach before reading the diff, then lists every new
  construct, named or inline (casts, object shapes, literals, regexes, hand-built controls), with the
  search for an existing one, in a reuse ledger.
- **Bugs (`BUG`):** Claude's `/code-review` when the main reviewer is Claude Code; an open bug review on any other
  tool.
- **Open review (`CDX`):** Bugs, second look: a second bug review on another tool than the main reviewer's (the Second
  look role), with no checklist: whatever would break or surprise a user that the focused reviews would miss. A
  different model finds a different set. With only one AI tool set up it is skipped, and the review says so.
- **Security (`SEC`):** authorization, tenant scoping, input validation, secrets, SSRF, and a field
  exposure ledger: which roles can read each new response field, and whether they should.
- **Conventions (`CON`):** the documented rules, and precedent at two levels: the existing feature the
  change is most like (API, audit events, permissions, UI layout and components, copy, tests) and the
  nearest similar unit for each file. Names the frontend components that should be modeled on an
  existing one, and keeps a name ledger comparing every new column, field, and enum value with the
  existing name for the same idea.
- **Impact (`IMP`):** consumers of changed contracts, other services sharing the database, external clients, rolling
  deploys, a deploy ledger of who breaks the moment it ships (existing data, old clients still in use,
  self-hosted upgrades, stricter validation, silent behavior changes, stored references), a drift
  ledger of what the change leaves stale (docs, claims in comments, response fields nothing reads,
  siblings changed on one side only), whether the tests would fail if the code broke, and the final
  verification suites.
- **Usability (`UX`):** what users touch (API, Terraform, CLI, UI, docs, errors): clear, consistent,
  round-trippable, limits that agree. The wording itself is the writing review's.
- **Robustness (`ROB`):** each network call, query, job, timer, and poll when it fails, hangs, or is
  rate limited; each stored record through expiry, rotation, reauthorization, and deletion; limits on
  everything stored, including data from remote servers; what the change costs production under real
  load.
- **Maintainability (`QUA`):** the code-quality gate. The bar is code that reads straightforwardly: a
  reader understands each change on the first pass, without explanation; anything that needs a second
  read is a finding. Behind it: will the code the change adds make the next change in this area easier
  or harder? It looks at responsibility and placement (one job per unit,
  one provider's specifics kept out of shared code), interfaces and signatures (flag arguments, long
  parameter lists, leaking internals), types and data modeling (`any`, invalid states, stringly typed
  values), the level of abstraction (missing or premature), complexity and readability, coupling and
  side effects, error-handling design, testability, frontend component design, and leftovers. Every
  fix must fit the change, such as extracting a function or narrowing a type; a larger refactor is at
  most one low-severity follow-up note, never a request to rework the code around the change. Every
  finding names its concrete cost, and findings are never high.
- **Integration (`INT`):** runs on every change and first decides whether the change touches an
  outside system (a call, an SDK or driver, or docs telling readers to run or configure an outside
  tool), stopping with no findings when it does not. Lines that match `integration_triggers` and
  `integration_doc_triggers` (a command in a shell code block, minus `doc_command_skip`) reach it as a
  hint, never as the decision. With web search, it checks the code against the specs, a reference
  implementation, and how real providers behave, and each docs step against what that tool does when
  followed as written.
- **Writing (`WRT`, Claude):** only when the change has text users read (docs
  pages, API, schema, and Terraform descriptions, CLI help, UI copy, errors, emails; `user_text_paths`
  and `user_text_lines` in the settings); otherwise recorded as skipped. It reads each page cold, as a
  newcomer would, judging it by what kind of text it is (product docs, Terraform docs, API reference,
  CLI help, operator docs, UI copy, errors, emails) and comparing it with sibling pages of the same
  kind. Then it checks the claims against the code and flags jargon, facts the reader won't act
  on, and text that reads as machine-written, with a rewrite for each. It applies the repo's style
  guide when there is one and works without it.

flow only reads from GitHub, except for `flow comments`, which posts your confirmed comments.

- `--blind` hides the PR's discussion from the reviews, so a review of an already-reviewed PR measures
  what flow finds on its own. The next run without it shows the discussion again and reruns them.
- `--only writing,security` runs just the named stages, even when they are current; it works on `flow run`
  too, after implementation. Names: `gate`, `bugs`, `security`, `conventions`, `impact`, `usability`,
  `robustness`, `integration`, `docs`. Earlier results from other stages stay in the findings, and a
  later run without `--only` runs whatever is stale.
- `--light` runs only the bug review (small PRs) and skips the end-to-end pass. `--no-test` skips the
  pass on a full review; `--test` runs it even with `--light` or `--only`.
- Findings that two reviews raise on the same line collapse into one, with a note of who else raised it.
- The walk tells the change as a story: it groups related changes across files into chapters, in the
  order the change builds up (data, logic, API, UI, docs), and links each chapter to the ones around it.
  Every file is still covered. Its plan of chapters is saved in `walk-outline/` per version of the code,
  so a resumed walk keeps the same chapters.
- The walk and triage prepare their steps ahead of you: while you are on one chapter or finding, an agent
  (Claude, for both) writes the next three in the background (`walk_lookahead` in the settings): the walk's chapters, from
  its outline, and triage's check of each high or medium finding against the code with its verdict (low findings
  wait for the pick list). So `next` shows the
  step right away instead of reading the code from scratch. They live in `walk-briefs/` and
  `triage-briefs/` in the task folder, per version of the code, so a code change starts them over.
  `flow review` and `flow walk` stay independent: nothing the walk prepares comes from the review run.
- The walk does not wait for the reviews: start `flow walk` in a second terminal as soon as the PR is
  checked out. Per file it explains the change, asks for your read, then shows the agents' findings.
- Switching to another PR's branch refuses while the worktree has uncommitted changes.
- Rerunning `flow review` after new commits moves to the PR's latest commit (or follows a force-push)
  and reruns stages whose inputs changed, including a review whose skill or `shared/review-common.md`
  changed since its report. Their scope is still the full PR unless you pass `--since`.
- `related_repos` in a repository's settings names other repos part of a change lives in (a CLI that
  calls the API, say). When a changed path matches an entry's `when` patterns, every prompt gets a read-only
  checkout of it: a local worktree (`local` glob) on the branch of a companion PR linked from the PR
  description or plan, else that PR's head or the default branch in `~/.cache/flow/repos/`. Reviews
  check docs, errors, and contracts that depend on it against that code.
- Without a PR, the commit messages stand in for the description.
- Review tasks live in `~/work/review-<branch>/`, separate from build tasks. `flow walk`, `status`,
  and `logs` use whichever of the two you touched last.

## Reviewing the UI

`flow ui` works on a review (after `flow review`) and on your own build (after `flow run`). It opens
an interactive Claude session with a browser against this worktree's slot:

1. **Setup.** Claude gets the app ready on its own: waits for the backend, rebuilds the slot with
   `--build` when the branch's dependencies differ, signs in with the stack's test login, follows the
   stack's agent notes for app specifics, and seeds data through the API or the slot's database.
   Third-party calls run for real; only what the slot cannot reach (hardware behind a gateway) is stubbed in the page with
   `skills/ui-review/xhr-stub.js`. All of it is listed in the Setup section of `screens.md`.
2. **Capture.** One screenshot per changed screen and state, saved to `screens/` in the task folder
   and captioned in `screens.md`. Each shot is tagged **new**, **changed** (with what it looked like
   on the base), or **should look the same**.
3. **Judge.** One shot at a time: Claude gives the absolute path (it never opens the file), the tag,
   and what changed. You say what looks off, or "fine". Your words go into `ui-feedback.md`, with the
   screenshot's path, only for shots you had something to say about.

`ui-feedback.md` is yours: paste it into the PR, or point an agent at it to address the points.
flow never posts it. Progress is saved after every shot, so `flow ui` resumes where you stopped.
After new commits, the next `flow ui` moves the old shots to `screens.roundN/` and captures again.

## Addressing review comments on your PR

```
YOU   flow address    Claude, interactive: unresolved threads in batches of 5 (`address_batch_size`)
AUTO  fixes check     reviews what the fixes changed once, applies what holds;
                      asks you only about what it can't settle
YOU   commit, push    review `git diff` first
YOU   flow replies    read every drafted reply with its thread link; confirm once and flow posts them

YOU   flow address --findings    same session for your own `flow review` findings: fix or skip, no replies
```

`flow address` works on this worktree's branch PR. It fetches every review thread with
`gh api graphql` and keeps the ones that are unresolved and where someone else has the last word.
Resolving a thread or replying to it takes it off the list. A new comment on a thread you already
decided brings it back as updated. Screenshots in comments are downloaded to `images/` with
your `gh` token, so you never have to capture them yourself. Everything goes into `comments.md`.

In the session, Claude goes through a batch one thread at a time. For each thread you see the reviewer's comment quoted word for
word, the code it's about, and the proposed change described by what would be different, not as a
diff. You decide each one as **fix**, **reply** (an
answer, no code change) or **skip**. You can discuss each one before deciding. Once the whole batch is decided, Claude makes its
fixes, then verifies the batch before going on: every part of every comment is handled, the
unit and E2E tests covering the changed code pass (narrowed with `SPEC=`), and user-visible changes
are checked in the slot. Type check and lint are slow, so they run only once at least 10 fixes
(`address_lint_every`) have piled up since their last run, and always in the final pass. It then drafts a reply in your voice
for each fix and reply, and moves to the next batch. After the last batch, a final pass reruns
those checks together, narrowed to the changed code. While you discuss one batch, headless Claude prepares the next two in
`address-briefs/`. Addressing never uses Codex.

### The fixes check

Every command that edits code after a review ends by reviewing its own edits: `flow address`,
`flow address --findings`, and `flow discuss`, on your own branch or on someone else's PR when you
asked Claude to edit it. On someone else's PR, what the PR already had before your edits is its
author's: the check prints it as a follow-up and never fixes it. Before the session, flow
snapshots the worktree (`refs/flow/<task>/before-fixes`). Once every decision is made and applied,
the reviews (`fix_check_reviews`, all of them by default; writing still runs only
when its triggers match) read only what the session changed, against that snapshot, with the
rest of the branch as context. They look in particular for fixes that stop halfway: applied on
create but not edit, in the UI but not the API, at one caller but not the others. They search the
whole branch for those other paths, even ones the session left unchanged, but only in behavior the
branch added or altered: a path that behaves as it does on the base branch is never raised. The
confirmation pass
and the review-fix loop follow, exactly as in `flow run`. What predates the change is judged against
the branch's base, not the snapshot before the session, so a problem the branch introduced earlier
goes to you instead of being set aside; what is already on the base branch is printed as a
follow-up, never put in front of you as a decision. The gate runs on the fixes too, as it
does on each round of `flow run`'s loop. The loop fixes at most
`fix_check_review_passes` (2) times per check, and whatever it changed is reviewed again, as is
every session you have. The rework alarm follows the whole chain, from the loop's rounds to your
sessions and on across runs while the check stays pending: when the reviews find problems in code
the previous fixes had just written, two rounds running, the loop stops patching, and your session
opens with one question before the findings: keep patching that code, or rethink it. As in `flow run`, the reviews after a loop round look at only that round's
edits, so each round has less to look at and the check converges. The review-fix
loop also rejects a new restriction when the same caller can already do the thing another way,
since it would only make two paths disagree.

You see nothing to decide unless something is left: findings the loop deferred because they need
your call, and what the last review raised. In that session, Claude applies the clear, small fixes without
asking and brings you only the findings that need your judgment. They open in a short session of the same
kind as `flow address --findings`. That session's own changes are reviewed too, but after
`fix_check_sessions` (1) sessions that review only reports: the check prints what it found, fixes
nothing more, and ends, so a check never chains session after session. Run `flow discuss` to act on
anything in that report. Every edit is still reviewed. A check stays pending only when you stop a
session before deciding everything, and the same command picks it up next time. A full `flow run` review of the code as it is now also settles it. If you merge or rebase onto
the base branch while a check is pending, in this worktree or a linked one, the check applies the
base branch's changes to its snapshot first, so it still reviews only the fixes. A file that conflicts
there is shown with all of the branch's edits to it. Each check lives in
`~/work/fixes-<branch>-<snapshot>/`.

### Flow reads the comments ahead; you choose

When the desktop app's inbox sees new comments on your PR, Flow starts `flow address --prepare` on the PR's card.
It reads each comment and checks it against the code, then suggests: what the comment asks, whether the reviewer is
right and why (citing the code), and a choice (fix, reply or skip) with the change described and a reply drafted. It
never decides a comment, changes the code or posts anything by itself.

On the card's Decisions tab, the **Review comments** list shows them one at a time, and you choose for each: **Fix
it** (the card's discussion makes the fix and the fixes check reviews it), **Push back** (say in a line why you
disagree; Flow drafts the reply in your words and says when the code goes against you), **Answer**, or **Skip**.
Replies go up per comment, or several at once with one confirm, through **Post**.

A card that an earlier Flow worked on alone keeps what it posted. A fix it made and did not post waits for you to
**Keep** it or **Take it out** (`flow address --undo KEY` has the card's discussion take it back out of the code);
anything else it decided is a suggestion again.

`flow address` never posts to GitHub and never commits. Progress (`address-notes.md`) and drafts
(`replies.md`) are saved after every decision, so `flow address` resumes where you stopped.

`flow replies` lists every reply not posted yet, each with its thread link. It first checks the
threads on GitHub and leaves out any draft whose thread was resolved, answered by hand, or got a
newer comment since `flow address`. It refuses to post while
a fix those replies describe is uncommitted or the branch has unpushed commits, so reviewers never
read "Done" before the change is on GitHub. Answer `y` to post them all as your replies on their
threads, or give the numbers to hold back. Threads stay unresolved for the reviewer. Each post is
recorded as it goes, so a failure partway stops there and the next run continues without posting
anything twice. `flow replies --clipboard` is the old way: each reply on your clipboard, one at a
time, for when you want to edit before posting. State lives in `~/work/address-<branch>/`.

`flow address --findings` runs the same session on the findings of this branch's latest
`flow review` instead of PR comments, for when you reviewed your own branch and want to fix what it
found. Each finding is **fix** or **skip**, there are no replies, and no PR is needed. flow keeps its
own copy of the confirmed findings (`review-findings.md`), because your fixes make the review stale.
A newer `flow review` replaces the list and archives the earlier progress (`findings-notes.md`). Add
`--since COMMIT` to use a scoped review. Its fixes get the same check as `flow address`.

## Commands

`flow` with no arguments shows these steps and where the current task is. `flow next` runs the next
step (or tells you what is waiting on you). `flow status`
shows every stage; `flow logs [stage]` shows agent output. `flow test` runs the end-to-end pass now.

Each task folder also keeps `events.jsonl`, one JSON object per line, for tools that follow a task without
reading the terminal: every stage change, every stop that needs you (with a code such as `open_decisions`
or `high_findings`), "ready for you", the PR, and each command's start and exit.

## Reruns and recovery

- Every stage records a fingerprint of its inputs (the plan, and the diff against the merge base
  including untracked files). Finished stages with unchanged inputs are skipped, so rerunning any
  command is safe.
- Edit code yourself at any point: the next `flow run` re-runs the gate and reviews. Edit `plan.md`
  and approval is cleared; `flow approve` has Fable review the edited plan, and after re-approving,
  implementation updates to the revised plan.
- Interrupted (Ctrl+C, crash, sleep)? Rerun the same command. An interrupted implementation resumes
  from the working tree; an interrupted walk continues from `walkthrough-notes.md`.
  A stop you chose (Ctrl+C in a terminal, Stop or Cancel in the app) leaves the card at its ordinary next
  step, with one line saying you stopped it; an end nobody chose (a crash, Flow quitting, sleep) stays a
  stop with Try again. Either way the rerun carries on where it can and says so ("Carrying on: 6 of 10
  reviews were done"), or says it starts from the beginning.
- `flow run --from implement|gate|reviews` forces a rerun from that stage, and starts the review-fix
  loop over.
- `flow run --restart` restores the working tree saved before the first implementation (a git ref
  under `refs/flow/`, never your branch) and implements from scratch.
- When the simplicity gate still fails after `max_gate_retries` retries, `flow run` lets it through
  and its findings go to the review-fix loop like any review's. `flow run --accept-gate` lets a
  current failure through without the retries.

## Safety

- Claude stages run with `--dangerously-skip-permissions` plus `hooks/guard.py`, which blocks
  commits, pushes, branch switches, GitHub writes, Docker changes outside this task's slot,
  `flow stack baseline`/`purge`/`--slot`/`--https`, and deletes or edits outside the worktree, its
  linked worktrees and the task folder. Blocks are logged to `logs/guard.log` and counted in
  `flow status`. It loads only in sessions flow starts.
- Codex stages run with no approval prompts inside the workspace-write sandbox, with user execpolicy
  rules ignored for the unattended reviews.
- Agents never commit. `flow pr` pushes only after you commit and confirm.


## Setup

You need git, Python 3.8 or newer, the [GitHub CLI](https://cli.github.com/) and the AI tools you use, each signed
in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (the terminal's interactive commands, such as
`flow plan` and `flow walk`, run on it), the [Codex CLI](https://github.com/openai/codex) or the Gemini CLI. With two
or more, every change also gets a second look at its bugs on another tool than its main reviewer's
([app/docs/design.md](app/docs/design.md) section 33).
A Mac's own `/usr/bin/python3` (from the Command Line Tools) is new enough. `flow` refuses an older Python in one
line saying which one it found, and `flow doctor` names the Python that runs it. The app runs flow with the first
Python 3.8 or newer it finds (`python3`, then `/usr/bin/python3`, then `python3.14` down to `python3.8`), so an
older `python3` a version manager puts first on PATH does not stop it.
Containers run `flow stack` and the shared browser: [OrbStack](https://orbstack.dev) or Docker Desktop on a
Mac, whichever answers `docker`, and Docker Engine on Linux. rsync is needed for `flow sync`, and Node.js 20+ and ffmpeg for the test pass's browser and videos
(plus the Playwright MCP's own ffmpeg, which the setup script installs).

```sh
git clone https://github.com/sheensantoscapadngan/flow-client.git ~/flow-client
~/flow-client/scripts/setup-machine.sh   # installs what is missing (macOS with Homebrew, or Debian, Ubuntu, Fedora, RHEL, Amazon Linux); --dry-run shows it
~/flow-client/install.sh                 # links `flow` into ~/bin and the skills into ~/.claude/skills and ~/.codex/skills
flow doctor                              # checks tools, sign-ins, settings, stacks, the browser, and exposed ports
```

`flow machine setup` runs the same script later. Every other machine you set up from this one with
`flow machine add`; see [Setting up a new machine](#setting-up-a-new-machine).

flow works with no settings at all. Everything about your repositories and your machine lives in a
private folder, `~/.config/flow/`, that never belongs in a repository:

```
~/.config/flow/
  config.json            shared settings (models, review settings)
  machine.json           this machine only: worktree folders, browser mode, ports
  repos/<name>/
    repo.json            settings for one repository, matched by its GitHub remote
    notes.md             rules agents follow on top of the skills, for that repository
    stack/               how to run its app (STACK.md)
```

Settings layer from general to specific: `config.defaults.json` here, then `config.json`, `machine.json`,
and the repository's `repo.json`. [REFERENCE.md](REFERENCE.md) lists every setting;
[config.example.json](config.example.json) is a starting point.

## Running the app: `flow stack`

The test pass, `flow ui` and `flow address` check changes in the running app. `flow stack` runs the
worktree you are in as a full app in one of a few fixed slots with fixed URLs (`slot1.localhost:8201`,
...). A slot owns its data: starting it copies a baseline database into the slot, keeps the rows you
choose (login sessions, so you stay signed in), and applies seed files; file changes reload live and never
reset anything. Every port listens on 127.0.0.1 only, and `flow stack` refuses a stack that would listen
beyond the machine.

```sh
flow stack init          # Claude reads the repository and writes its stack profile, then proves it
flow stack up            # start this worktree in a slot (resets its data); --keep-data, --build, --https
flow stack url           # the browser URL (--api for scripts)
flow stack env set K=V   # per-slot environment on top of the env file
flow stack env set K --given T2   # a test pass: the key the person gave for T2, never shown to the agent
flow stack reset | down | ls | logs | restart | baseline
```

[STACK.md](STACK.md) documents the profile: services, the baseline, kept rows, overlays (files mounted
over the code in a container, prepared from the worktree's copy without changing it), seeds, and HTTPS
through ngrok.

## A browser on a machine without a screen

On a Mac you sit at, flow uses Claude in Chrome, except for the test pass, which records video and so always
drives the Playwright MCP (in a headless browser of its own there). On a remote Linux machine, `flow browser up` runs a real
Chrome on a virtual screen: you open it in a browser tab through noVNC, and agents drive the same window
through its debugging port, so you can watch a test pass and take over the same signed-in window for your
own check. Set `"browser": "cdp-container"` in `machine.json` (or `"cdp-local"` for a Chrome you started
with `--remote-debugging-port`). Both ports listen on 127.0.0.1 only; reach them with an SSH tunnel, which
`flow doctor --tunnel` prints. Sign in to dev and test accounts only in that browser.

## Working on another machine from your browser: `flow connect`

When flow runs on a server, `flow connect` (on your own machine) opens a Chrome window that runs there. It lands
on the server's home page, which lists its worktrees, each with its slot (a link to the app) and its flow tasks
(walkthrough, test report, videos, test result, and whether a session is running now), plus the shared browser and
the mail inbox. Every address in that window is the server's, the slots' own URLs included, so email links and
sign-in redirects work, while your other Chrome windows keep reaching your own machine's slots.

The window has its own Chrome profile (made on the first run, in `~/.cache/flow/browsers/`), so you sign in to a
slot there once. flow starts an SSH proxy and the server's home page (`flow home`, on its 127.0.0.1 only) when
they are not running: after your laptop sleeps or you close the window, run `flow connect` again. It uses the
machine you sync with; with several, name it: `flow connect <host>`. `flow connect stop` stops the proxy.

`flow pages [task]` copies a task's pages, screenshots and videos into `~/.cache/flow/pages/` instead, for
reading them when the server is off.

## Setting up a new machine

Your main machine (the one with your private folder, usually your laptop) sets up every other one. You
need it running flow already (Setup above), with an SSH key it can log in with.

**1. Create the machine.** Any Debian, Ubuntu, Fedora, RHEL (or Rocky, AlmaLinux, CentOS Stream) or Amazon
Linux 2023 server on x86_64 or arm64, a Mac you can SSH into, or a Linux machine in OrbStack
(`orb create ubuntu flow-box`). For a cloud server such as a DigitalOcean droplet:

- Ubuntu 22.04 LTS, 16 GB of memory if you run the app in slots (8 GB fits one slot and the browser).
- Your SSH key as the only way in; no password logins.
- A cloud firewall that lets in SSH only, ideally only from your own address. flow keeps every port it
  opens on 127.0.0.1, but the firewall is the outer wall.

**2. Give it a name.** Add it to `~/.ssh/config` on your main machine, then check that it answers:

```
Host box
  HostName 203.0.113.10
  User root
  IdentityFile ~/.ssh/id_ed25519
```

```sh
ssh box true
```

**3. Set it up.**

```sh
flow machine add box
```

This one command, safe to rerun at any point:

1. installs what flow needs: OrbStack on a Mac, Docker Engine on Linux, and git, Python, Node.js,
   the GitHub CLI, tmux, rsync, Claude Code and Codex (`--with-ngrok` adds ngrok);
2. asks you to sign in to `gh`, `claude` and `codex` there, each with a link and code you open on your main
   machine, and gives git the name and email your main machine commits with if it has none;
3. clones flow from your repository and turns on `flow autoupdate`, so the machine follows what you push;
4. sends your private folder, each stack's env file (the app's keys, owner-only) and its baseline
   (`--no-data` leaves the last two out);
5. runs `flow doctor` there and prints what is left, with the fix for each.

**4. Connect.** Add the `LocalForward` lines the last step printed to the machine's entry in
`~/.ssh/config`, so its browser and app slots open on your main machine. Then work there in tmux, so a
dropped connection never stops a run:

```sh
ssh box
tmux new -A -s flow
```

**Afterwards:**

- Code: push to flow's repository; every machine pulls it within a few minutes.
- Settings and notes: edit them on your main machine, then `flow sync push` sends them to every machine
  you have set up. Every flow command says when one is behind.
- Fresh app data: `flow stack baseline refresh`, then `flow sync push --data`.

Over SSH, `flow replies` copies through the terminal (OSC 52).

## Keeping a machine healthy

- `flow doctor`: what is missing or misconfigured, with the fix for each. `--json`, `--offline`, `--tunnel`.
- `flow update`: pulls this checkout, relinks skills, and checks the result; waits while a task runs.
  `--rollback` returns to the version before; `--to <commit>` picks one. flow prints one line when it is
  behind.
- `flow autoupdate on [--every MINUTES]`: a systemd timer (Linux) that runs `flow update --auto` every few
  minutes (default 5), so new commits on flow's branch reach the machine without you. It skips while a task
  runs and while a version is pinned with `--rollback` or `--to`, and logs when it updates. `off`
  removes the timer; `status` shows its next run and last log lines.
- `flow sync push|pull <host>`: copies the private folder; shows what changes and asks first, and stops
  when the other side changed a file since the last sync. `machine.json` never syncs; `--no-secrets`
  leaves login and env files out. flow remembers every host you sync with: `flow sync push` with no host
  pushes to all of them, and when your private folder changed since the last sync with one, every flow
  command prints a line naming it.
- `flow fix ["what is wrong"]`: a Claude session that repairs the private folder from `flow doctor`'s
  findings; the folder is backed up first and `flow fix --undo` restores it.

## Layout

| Path | What |
|---|---|
| `app/` | the desktop app (Electron, React, TypeScript); see [app/README.md](app/README.md) |
| `bin/flow` | the driver (Python 3.8 or newer, standard library only) |
| `lib/flowstack.py`, `lib/flowops.py` | `flow stack`; `doctor`, `update`, `sync`, and the fix backups |
| `skills/` | the stage skills (`plan-task`, `implement-plan`, `simplicity-gate`, the `review-*` lenses, `confirm-findings`, `triage-findings`, `walk-review`, `walkthrough-doc`, `discuss-change`, `review-merge`, `address-comments`, `ui-review`, `raise-pr`, `stack-init`, `flow-repair`) |
| `shared/review-common.md` | scope, finding rules, and output format shared by the reviews |
| `shared/*.html` | the follow-up and test report pages |
| `hooks/guard.py` | the guard Claude stages run with |
| `browser/` | the shared Chrome container |
| `config.defaults.json` | generic defaults; your own settings go in `~/.config/flow/` |
| `examples/stack/` | an example stack profile |
| `scripts/check-publish.sh` | a pre-commit check for private words and secrets (`scripts/install-hooks.sh`) |
| `~/work/<branch>/` | per-task state: plan, reports, notes, logs, `state.json` |
| `~/work/review-<branch>/` | per-review state |
| `~/work/address-<branch>/` | addressing your PR's comments |

## Tests

```sh
python3 tests/run.py        # the stages, resume and staleness rules, reviews, UI, address, with stand-in agents
python3 tests/stack_test.py # flow stack, with a stand-in for Docker
python3 tests/ops_test.py   # doctor, update, sync, fix backups
python3 tests/unit_test.py  # browser modes, clipboard, no desktop notifications, the guard settings
```

None of them call real agents, GitHub, or Docker, and each runs with a throwaway home folder.

Flow's code must run on its oldest supported Python, 3.8: nothing newer than it (`str.removeprefix`/`removesuffix`,
`dict | dict`, `list[str]` and `X | None` evaluated at runtime, `match`, `functools.cache`, `zoneinfo`, ...). To check,
run the suites with a Python 3.8 (`uv python install 3.8` gives one) on a copy whose `#!/usr/bin/python3` lines point
at it, since flow and the stand-ins run by their first line.

The app has its own unit and end-to-end tests: see [app/README.md](app/README.md#test-it).

## License

MIT. See [LICENSE](LICENSE).
