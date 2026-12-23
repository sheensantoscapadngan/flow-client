# Flow in a terminal

Everything the Flow app does, as commands: for people who prefer a terminal, for servers, and for scripts. The app
runs on this same tool. If you are new to Flow, start with the [README](../README.md) and the app.

- [Set it up](#set-it-up)
- [Build a change](#build-a-change)
- [Review a pull request](#review-a-pull-request)
- [Look at the screens a change touches](#look-at-the-screens-a-change-touches)
- [Answer the comments on your own pull request](#answer-the-comments-on-your-own-pull-request)
- [Run your app](#run-your-app)
- [See where you are](#see-where-you-are)
- [Rerun and recover](#rerun-and-recover)
- [What the agents may not do](#what-the-agents-may-not-do)

What happens inside a review, a test pass or a round of fixes is in [How Flow reviews and tests a
change](how-reviews-work.md). `flow --help` and `flow <command> --help` list every command and option, and
[REFERENCE.md](../REFERENCE.md) every setting.

The interactive commands run on Claude Code. Which AI tool runs each part of the unattended work is yours to choose,
in the app's Settings or with `flow models`: where these pages say Claude does that work, it is the tool you chose.

Two words these pages use: a **card** is one change or one review, as on the app's boards; a **slot** is one running
copy of your software, with its own data ([Run your app](#run-your-app)).

## Set it up

You need git, Python 3.8 or newer, the [GitHub CLI](https://cli.github.com/) and the AI tools you use, each signed in:
[Claude Code](https://docs.anthropic.com/en/docs/claude-code) (the terminal's interactive commands, such as `flow
plan` and `flow walk`, run on it), the [Codex CLI](https://github.com/openai/codex) or the Gemini CLI. With two or
more, every change also gets a second look at its bugs on another tool than its main reviewer's ([the
design](../app/docs/design.md) section 33). A Mac's own `/usr/bin/python3` (from the Command Line Tools) is new
enough. `flow` refuses an older Python in one line saying which one it found, and `flow doctor` names the Python that
runs it. The app runs flow with the first Python 3.8 or newer it finds (`python3`, then `/usr/bin/python3`, then
`python3.14` down to `python3.8`), so an older `python3` a version manager puts first on PATH does not stop it.
Containers run `flow stack` and the shared browser: [OrbStack](https://orbstack.dev) or Docker Desktop on a Mac,
whichever answers `docker`, and Docker Engine on Linux. rsync is needed for `flow sync`, and Node.js 20+ and ffmpeg
for the test pass's browser and videos (plus the Playwright MCP's own ffmpeg, which the setup script installs).

```sh
git clone https://github.com/sheensantoscapadngan/flow-client.git ~/flow-client
~/flow-client/scripts/setup-machine.sh   # installs what is missing (macOS with Homebrew, or Debian, Ubuntu, Fedora, RHEL, Amazon Linux); --dry-run shows it
~/flow-client/install.sh                 # links `flow` into ~/bin and the skills into ~/.claude/skills and ~/.codex/skills
flow doctor                              # checks tools, sign-ins, settings, stacks, the browser, and exposed ports
```

`flow machine setup` runs the same script later. Every other machine you set up from this one with `flow machine add`;
see [Other machines](machines.md).

flow works with no settings at all. Everything about your repositories and your machine lives in a private folder,
`~/.config/flow/`, that never belongs in a repository:

```
~/.config/flow/
  config.json            shared settings (models, review settings)
  machine.json           this machine only: worktree folders, browser mode, ports
  repos/<name>/
    repo.json            settings for one repository, matched by its GitHub remote
    notes.md             rules agents follow on top of the skills, for that repository
    stack/               how to run its app (STACK.md)
```

Settings layer from general to specific: `config.defaults.json` here, then `config.json`, `machine.json`, and the
repository's `repo.json`. [REFERENCE.md](../REFERENCE.md) lists every setting;
[config.example.json](../config.example.json) is a starting point.

## Build a change

You approve the plan, try the change and say what you would change, then run `flow finish`. The rest runs unattended:
flow tells you when the change is ready for you to try, or earlier only if something needs a decision of yours, and
`flow finish` ends with the pull request open.

```
YOU   flow plan ...        interactive: plan.md with approaches, what to reuse, test scenarios
                           -> the plan review checks it against the code; you revise it with
                              Claude until it passes
      flow approve         starts `flow run`
AUTO  flow run             implements (quick checks only) -> simplicity gate (up to 2 automatic
                           retries, then let through) -> the other reviews, in parallel
                           -> each finding checked against the code -> fixes what holds
                           -> gate + reviews again -> one end-to-end test pass
                           -> ready to try: flow says so, with deviations and open findings
YOU   try it in the running app
      flow discuss         interactive: your thoughts made concrete, recorded, and changed
AUTO  flow finish          retests and runs final verification (never edits code), drafts the PR,
                           then flow commits, pushes, and opens it
```

The run stops early, saying what to decide, only when implementation is blocked (the plan cannot be built as
approved), when a high-severity finding or a failing end-to-end scenario is still open after the review-fix loop, or
when the test pass needs a step only you can do (signing in to a slot). Medium and low findings the loop left open
never stop it: they are listed in its last message and in `findings.md`. `flow finish` stops before committing when
final verification fails on this change. It commits everything uncommitted (outside `exclude`) as one commit titled
from the PR draft, and opens a ready PR without asking; on a branch that already has an open PR it only pushes.
`"autopilot": false` in the settings goes back to separate steps (`flow approve` only approves, and you commit and run
`flow pr` yourself); `flow approve --no-run` skips the run once.

### Plan it: `flow plan`

`flow plan` takes a ticket (`flow plan PROJ-123`), a description (`flow plan "add retries to webhook delivery"`), or
nothing, in which case Claude asks what to build. Passing a description later adds it to the same planning
conversation.

A ticket from a connected tracker is read by flow itself: `flow connections connect linear` takes a personal API key
(checked with Linear, then kept in `connections/linear.json` in the private folder, readable only by you), and from
then on `flow plan ENG-123` or a Linear URL writes the ticket to `ticket.md` in the task folder and starts the
planning session from it. `flow ticket <key or URL>` shows a ticket. Without a connection, or when the tracker cannot
be reached, Claude fetches the ticket with its own tools or asks you for it.

### The plan review

When a planning session ends with every decision settled, another agent reviews `plan.md` against the code before
anything is built (skill `review-plan`, read-only): what the approach would break, callers and existing data it
misses, edge cases with no planned behaviour, reuse that does not do what the plan says, and acceptance criteria or
inputs with no test scenario. It writes `plan-review.md` (earlier rounds in `plan-review/round-N.md`) with a verdict:
`approve` when no high or medium finding is open, `revise` otherwise.

On `revise`, flow reopens the planning session with the findings. Claude checks each against the code, goes through
them with you, updates the plan, and records each under `## Plan review responses` (changed, or kept with the reason).
When you exit, the plan review reads the revised plan in a fresh session, marking each earlier finding `resolved`,
`withdrawn` (it accepts the reason), or still `open`, and checking the revision itself. This repeats until it
approves; exiting without changing `plan.md` stops the loop.

You can also answer each finding on its own: `flow plan-answer PLAN-2 change [--text "how"]`, or `flow plan-answer
PLAN-2 keep --text "why"` (the desktop app's Plan review rows on Decisions do the same). The answers are kept beside
`plan.md` until every high and medium finding has one; then `flow revise-plan` (which the app starts by itself) has
the planning conversation revise the plan for the ones to change in one pass, records every answer under `## Plan
review responses`, and has it reviewed again. A finding you kept with a reason counts as answered: when what the
review still raises is only findings you kept, `flow approve` approves without `--skip-plan-review`.

`flow approve` refuses until the plan review has approved the current `plan.md` (or what it still raises is only
findings you kept with a reason), and reviews it first if you edited the plan by hand. `flow approve
--skip-plan-review` approves anyway; `"plan_review": false` in the settings turns the step off. The model is set by
the `plan-review` entry in `claude_models`.

### Talk it through: `flow discuss`

`flow discuss [your thoughts]` opens a Claude session (skill `discuss-change`) with the walkthrough, the findings, and
the test report as context. Say what you think; Claude restates each thought as a concrete point with its `path:line`,
checks it against the code, and once you agree records it in `discuss-notes.md` and acts on it: on your own branch it
makes the change (narrow unit tests and lint on what it touched); on someone else's PR it keeps the point as a
`comment` or `ask`, which `flow comments` drafts and posts with triage's. `flow discuss` resumes the same
conversation; `--new` starts a fresh one and keeps the notes. When the session ends, flow reviews the changes it made
(see [Checking the fixes of a session](how-reviews-work.md#checking-the-fixes-of-a-session)); then `flow test` and
`flow finish`.

On someone else's PR, Claude edits the code only when you ask it to. Before the first edit it says once that the
branch is the author's and may be moving, and checks that the worktree is at the PR's current head; when it is not, it
says so and asks before editing. The edit is made as on your own branch and recorded as a `change` point, and the
fixes check reviews it when the session ends. The session's summary lists those edits apart from the comment and ask
points: they stay uncommitted, and you commit and push them yourself after telling the author. `flow comments` never
posts a `change` point. While the worktree holds exactly those edits, the PR's reviews, triage, and walk stay current
(they are of the author's code), `flow comments` posts with them in place, anchored to the PR's own code, and `flow
test` runs the app with them. `flow review` refuses until you commit, push, or set them aside, since it would read
them as the author's, and `flow followup` does not move the worktree to the author's new commits until then.

`flow finish` never edits code: it retests, verifies, and drafts the PR, and it fails if its agent changed anything.
Every fix goes through a session flow reviews, so the fixes a walk decides are made in `flow discuss`, which lists
them first (keys `walk:<ID>`). `flow finish` and `flow pr` refuse while a walk fix is not made, a `flow discuss` or
`flow address` session is still open, or a check of its edits has not finished, and `flow pr` refuses when no review
has read the code as it is now.

Open findings: nothing else puts findings in front of you once the review-fix loop has spent its rounds (the
walkthrough leaves them out), so `flow run` prints them, and on your own branch `flow discuss` shows every open
finding before your own thoughts and records your decision on each as a point with its `finding` key. Open means
confirmed (or not yet confirmed) and settled neither by the loop nor by a decision. That includes findings from
reviews of older code: a review goes stale when the code changes, and its findings move to "Not rechecked" in
`findings.md` instead of disappearing, keeping any "not valid" verdict from when they were confirmed (on a review of
someone else's PR the confirmed ones stay in the list instead, and one line says which are about code that changed
since). It also includes the findings of a `flow review` of your own branch (keys `review:...`). `flow finish` and
`flow pr` refuse while a high-severity one (including a failing end-to-end scenario) has no decision
(`--accept-findings` overrides); medium and low ones are left open and listed. Keys are the ID plus a hash of the
review, file, and title, because rounds reuse IDs.

A plain `flow discuss` on a branch with its own task always uses that task, even when a `flow review` of the branch is
newer.

### Decide without a session: `flow decide`

`flow decide <key> fix|drop|note|defer [--reason "..."]` records your decision on one open finding without a session,
as a point in `discuss-notes.md` (keys as `flow status --json` lists them). A later decision on the same finding
replaces the earlier one. `drop`, `note`, and `defer` settle the finding at once; `fix` is recorded as a pending
change and keeps the finding open, so `flow finish` still waits, until the next `flow discuss` makes it and the fixes
check reviews it. On `fix`, `--reason` says how you want it fixed; the discussion follows that line, and what you
settled in the finding's thread, over the review's suggested fix. `--batch FILE` (or `-` for standard input) takes a
JSON list of `{key, decision, note}`; `--json` prints what was recorded, with `fixes_due` once every high-severity
finding is decided and one is a fix. While a discussion turn or the check of fixes is running, the decision is saved
(`queued`) and written when that work ends.

### Search what was decided before: `flow record`

`flow record [--repo OWNER/NAME] [--json] [QUERY...]` searches the living record of a repository: the behaviours of
every card (what the plan intended, what was built, what a finding threatens), the decisions people made with their
whys and the words they came from, and the evidence for each, finished cards included. Questions work ("why does an
empty list average to 0?"). A card's record is kept in `repos/<name>/record/` in the private folder when it finishes,
when its PR opens or is pushed, when its review is done, and again when its PR merges, so it outlives the task folder.
When it is kept, each behaviour the card built is linked to the earlier cards' behaviours it continues, changes or
replaces ("invites expire after 7 days" changes "invites never expire"), so the record shows a behaviour's history
across cards; `flow record --link [--again]` in a task does it now. A decision recorded from the app, made with `flow
decide`, or answered in the plan is checked against the card's other decisions, its plan, and the repository's record,
decisions on the same behaviour's history first, by a cheap Claude pass (the `check-decision` entry in
`claude_models`), in the background for `flow decide` and the plan's answers; a conflict waits on you until a later
decision supersedes one side, which may be another card's decision.

### Bring main in: `flow update-base`

`flow update-base` brings the change's branch up to date with its base branch, in each of its repositories. It fetches
the base and merges it (a rebase only when the repository's settings say `"update_base": "rebase"`, or with
`--rebase`). Flow's own uncommitted work on the change is committed first; edits Flow never saw, a card that is busy,
or a repository whose base Flow can't tell are refused in one line, and nothing changes.

A clean merge is checked with `review-merge` (as `flow merge-check` would) and pushed to the pull request when there
is one. When the merge stops on conflicts, an agent (`implement-plan`, mode `resolve-conflicts`) is told what the
change is for (its plan, behaviours and decisions) and what main did to each conflicted file, and resolves them
judging each file by what both sides intend. A file main deleted that the change edited is deleted too when the
change's behaviour lives elsewhere, moved when main moved it, and kept otherwise; every file the agent deleted, and
anything it is unsure of, is listed first for you with its reason. The resolved merge is then checked, and it waits:
each file has a sentence for what the change did, what main did and what was kept, with its diff. `flow update-base
--push` sends it to the pull request; `--undo` resets the branch to where it was before the update.

An update that stops (the resolution left conflict markers, deleted a file both sides still have, or deleted one
without a reason; the agent failed; you stopped it) puts the branch back as it was and keeps what it had resolved as a
commit on no branch (`refs/flow/update/<branch>`). `flow update-base --accept` puts a kept resolution that is all
there on the branch, where it is checked and waits for your push like any other; `--undo` discards it. A merge or
rebase of the base branch you began by hand is carried on from where it stands: what you resolved stays, the agent
resolves only what is still unmerged, and an update that stops leaves your merge open. `flow update-base --check
[--json]` says how far behind each repository is and whether merging would conflict, without touching the worktree
(`git merge-tree --write-tree`, including uncommitted work).

A merge you make yourself is checked too: see [After a merge from main](how-reviews-work.md#after-a-merge-from-main).

## Review a pull request

```
AUTO  flow review [PR URL | branch]   check out the PR (nothing: review this worktree's branch), fetch
                                      its description and discussion, run the reviews, check their
                                      findings against the code, test the change end to end, then
                                      print the findings that hold
YOU   flow triage                     offered right after: discuss each finding with Claude, then
                                      comment, drop, or ask the author
YOU   flow ui                         when the change touches the UI: Claude screenshots each changed
                                      screen and state, and you judge each shot. Skipped otherwise;
                                      `flow ui --force` captures anyway
YOU   flow comments                   Claude drafts a comment for each finding you raised in triage; you
                                      read them and confirm, and flow posts them on the PR as one review
                                      from you
AUTO  flow followup                   after the author pushes: reviews what is new and judges each comment
                                      you posted against it
OPT   flow walk                       walk the change with Claude to understand it and review it yourself
```

A review only reads from GitHub until you run `flow comments`, which posts the comments you confirmed. Its files live
in `~/work/review-<branch>/`, separate from build tasks. `flow walk`, `status`, and `logs` use whichever of the two
you touched last. Switching to another PR's branch refuses while the worktree has uncommitted changes. Without a PR,
the commit messages stand in for the description.

Options of `flow review`:

- `--blind` hides the PR's discussion from the reviews, so a review of an already-reviewed PR measures what flow finds
  on its own. The next run without it shows the discussion again and reruns them.
- `--only writing,security` runs just the named reviews, even when they are current; it works on `flow run` too, after
  implementation. Names: `gate`, `bugs`, `bugs-codex` (the second look), `security`, `conventions`, `impact`,
  `usability`, `robustness`, `maintainability`, `integration`, `writing`, `cross-repo`. Earlier results from other
  stages stay in the findings, and a later run without `--only` runs whatever is stale.
- `--light` runs only the bug review (small PRs) and skips the end-to-end pass. `--no-test` skips the pass on a full
  review; `--test` runs it even with `--light` or `--only`.
- `--no-triage` skips the offer of triage at the end, and `--yes` the question at the start.
- `--run-code` lets flow run the code of an author from outside the repository. Until then it only reads it.
- Rerunning `flow review` after new commits moves to the PR's latest commit (or follows a force-push) and reruns
  stages whose inputs changed, including a review whose skill or `shared/review-common.md` changed since its report.
  Their scope is still the full PR unless you pass `--since`.

### Decide on the findings: `flow triage`

Triage groups findings by what they ask of you. The confirmation pass labels each one (its **Kind** in `findings.md`,
counted on the summary line):

1. **Judgment calls** (tradeoffs, product choices, "…: intended?") come first, one at a time, each checked against the
   code and prepared ahead in the background.
2. **Clear defects** (wrong, with an obvious fix) come as one numbered batch that is raised unless you name numbers to
   drop or discuss.
3. **Cleanup** (reuse, types, structure, test fixtures) comes as a pick list.
4. **Uncertain** findings (the confirmation could not settle them) come as a pick list marked unverified.

The confirmation pass also rates each finding's **Likelihood** (everyday use, realistic but uncommon, or contrived:
two failures at once, exact timing, a setup no real user has) and its **Impact** (serious, moderate, or minor), each
with a one-line reason. The clear defects batch is grouped by likelihood, serious first within each group, and triage
suggests dropping the contrived ones unless their fix is a line or two. `flow discuss` lists your own branch's open
findings the same way.

Picked items get the usual check and decision; the rest are dropped with a reason saying which list they came from. A
finding with no label counts as a judgment call, so a bad label costs attention and never hides one.

Triage saves after every finding, so `flow triage` resumes where you stopped. After new commits and a re-review, it
starts a new round that reuses your decisions on findings that did not change. `flow review --no-triage` skips the
offer.

### Post your comments: `flow comments`

`flow comments` turns triage's `comment` and `ask` decisions into review comments. Claude drafts each one from your
note and the finding, for an author reading it cold: the situation that triggers it, what they'd expect and what
happens instead, and one ask, one issue per comment in your voice and the PR's own vocabulary (`review-comments.md`;
edit a `body` there and rerun to post your wording, or run `flow comments --redraft` to replace the drafts with new
ones). flow shows them with their `file:line`. Before anything is posted you can change them right there: type a
change in plain words ("3: shorter, drop the second sentence", or "less formal" for all of them) and Claude revises
just those drafts under the same rules and shows them again, or `e 3` opens draft 3 in your editor. Every change is
saved to the drafts file, so a rerun keeps it. Nothing is posted until you answer `y` (or numbers to hold some back);
an empty answer or `q` stops. They go up as one "Comment" review, each inline on its line. A line outside the PR's
diff hunks can't take an inline comment, so it goes in the review's summary with a link to the line. flow refuses
while the PR has commits you did not triage, and remembers what it posted, so a rerun posts only what is left. UI
feedback from `flow ui` is still yours to post.

What you settled about a finding in a conversation counts too: Claude reads each drafted finding's own thread (the
app's Ask on a finding) and the card chat's turns about it, and what you agreed there (the real point, how serious it
is, the fix, a question instead of a claim) wins over the finding's first wording, written as your own comment. A
draft Flow wrote is drafted again once you say more in its finding's thread; a draft you edited is kept as you wrote
it.

Without a prompt, for scripts and the desktop app: `flow comments --draft-only` writes the drafts and stops; `flow
comments --yes` posts every draft as it stands, and `--only-draft IDS` (the decision ids a draft covers,
comma-separated; repeatable) only that one, at once; `flow comments --set N --body-file FILE` replaces draft N's text
with the file's (standard input without `--body-file`). Triage decisions can be recorded the same way: `flow decide
<key> comment|drop|ask [--note "..."]` writes one to `triage-notes.md` as a triage session would (the note is the
point to raise; for `drop`, the reason), and `--batch FILE` takes a JSON list of `{key, decision, note}`. `--said
"..."` adds your own note to the decision ("keep it as a question", "the author already said it's intended"): the
draft follows it, and a later round that restates a dropped finding shows the drop with its note. Once every finding
has a decision, triage is complete and `flow comments` drafts from it.

### Walk the change: `flow walk`

The walk tells the change as a story: it groups related changes across files into chapters, in the order the change
builds up (data, logic, API, UI, docs), and links each chapter to the ones around it. Every file is still covered. Per
file it explains the change, asks for your read, then shows the agents' findings. It does not wait for the reviews:
start it in a second terminal as soon as the PR is checked out. Its plan of chapters is saved in `walk-outline/` per
version of the code, so a resumed walk keeps the same chapters.

The walk and triage prepare their steps ahead of you: while you are on one chapter or finding, an agent writes the
next three in the background (`walk_lookahead` in the settings), so `next` shows the step right away. For triage that
is the check of each high or medium finding against the code, with its verdict; low findings wait for the pick list.
They live in `walk-briefs/` and `triage-briefs/` in the task folder, per version of the code, so a code change starts
them over.

### After the author pushes: `flow followup`

After you post comments on someone else's PR and the author pushes changes, run `flow followup`. Run it again after
every push; it tracks the rounds itself, so you never pass a commit, and a run with nothing new says so and does
nothing. `--force` runs the latest round again from where it started (the walkthrough you had stays readable until the
new one replaces it).

Each round pulls the PR, reviews only the author's own new work, judges every comment you posted (addressed, partly
addressed, not addressed, pushed back or reopened), brings the walkthrough up to date and tests the new code. How each
of those works is in [After the author pushes](how-reviews-work.md#after-the-author-pushes).

### One change across several repositories

When a change spans repositories (an API change and its client in a CLI or an SDK), review it as one: link the other
repository's worktree to the task, and every review, the walkthrough, triage, and `flow comments` cover both.

```sh
flow review --with ~/path/to/cli-worktree
```

`--with` takes another repository's worktree and is repeatable. flow also links one on its own: when the PR
description links a companion PR in another repository and a worktree on that PR's branch exists under
`worktree_roots` (machine.json, plus each `related_repos` entry's `local`), it is linked and flow says so. Once
linked, the task remembers it; later commands need nothing extra.

The other repository's files join the manifest as `<name>:<path>` (the name is the repository's), each against its own
base. Every review reads both worktrees and checks the contracts between them (a field one side sends and the other
rejects, a renamed route the other side still calls). `flow comments` posts one review per PR, each comment on the PR
of the repository its file is in.  A linked worktree is reviewed as it stands locally; flow does not pull it during a
review. Linking a repository the change does not touch (only so its app can run) leaves the reviews current.

**The setup question.** In a terminal, `flow review` first shows what it knows (the PR, anything linked) and asks one
open question: another repository's worktree that is part of this change, a focus, skipping the test pass. Answer in
plain words ("also the python SDK one") and Claude links what you mean or asks one question back; press Enter with
nothing typed to start. `--yes` skips it, and it never appears outside a terminal (or with `FLOW_SETUP=0`).

**Links stay until you change them.** `flow link` lists them, `flow link PATH` adds one (or keeps one that moved to a
new branch), and `flow unlink NAME` drops it; the next review then covers the other repositories without it. Every
command first checks each linked worktree still exists and is on the branch it was linked on: one that was deleted or
switched to other work stops the command, and in a terminal you choose to relink or unlink it. Running flow inside a
linked worktree uses the task it is linked into, and says so (`flow review TARGET` with an explicit target is the
exception).

**Follow-ups track each PR on its own.** Each `flow followup` round pulls every linked PR (fast-forward only, and
never a worktree with local changes), takes that repository's own new commits since its last round (merges from its
base branch left out, as for the main PR), and reviews and judges them with the main PR's. A round runs when either PR
moved. A linked PR that was merged or closed is no longer pulled, and `flow comments` posts nothing to it.

**Planning and building across repositories.** `flow plan` asks the same setup question before the planning session
(which repository the change also needs), and the plan covers both sides: the files in each, named `<name>:<path>` for
the linked one, the contract between them, and test scenarios that run them together. When the planning session finds
it needs another repository, it asks you for its worktree and flow links it when the plan is saved. `flow run` then
implements both sides, each in its own worktree, and runs each repository's own checks there; it never commits or
switches branches in either. The snapshots flow takes before changing code cover every linked worktree, so a restart
restores both, and the check that reviews fixes after `flow discuss` or `flow address` covers what they changed in
either. The gate, the reviews, and the walkthrough cover both, and `flow finish` drafts a PR for each repository it
edited. After you commit in each, `flow pr` opens them together, each body naming the other as its companion.

### Review only what changed since a commit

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

`--force` archives the previous reports, confirmation results, prepared steps, and triage/walk progress under
`history/` in that scope's task folder, then reruns the selected reviews and confirmation. Your previous notes remain
in the archive; triage and walk start fresh so reused finding IDs do not inherit unrelated decisions. Other branches,
comparison scopes, build tasks, and UI feedback keep their results. With `--only`, only the named review stages rerun.
The end-to-end pass reruns too, unless it is skipped. Normal reruns still reuse unchanged results.

The comparison starts at that exact commit, excluding the commit itself, and ends at the current worktree, including
staged, unstaged, and untracked changes. Local-only exclusions still apply. The commit must be available locally and
be an ancestor of the checked-out branch's HEAD. Flow resolves it to a full commit ID; a short ID or tag that resolves
to the same commit resumes the same scope. Use a commit ID to keep the boundary fixed when the branch moves.

`flow walk --since COMMIT` can start on the current branch without running reviews first. It fetches the PR context
when available and walks only the scoped changes. `flow triage --since COMMIT` needs completed reviews for that scope;
run `flow review --since COMMIT` first. Earlier code and the PR's discussion remain available as context. A scoped
review still reports problems its reviewers notice in lines the PR changed before COMMIT, titled "(earlier in this
PR)"; only code from before the PR is off limits.

A scoped review never looks again at the PR's earlier code on its own, so it ends with a note when the branch's
full-PR review is missing, ran only some reviews, or is out of date (the code or a review skill changed since). `flow
replies` shows the same note. Run `flow review` without `--since` before you ask for a re-review.

Each comparison commit has its own reports, walk notes, and triage decisions in
`~/work/review-<branch>-since-<full-commit-id>/`. Repeat `--since` on subsequent commands to select that scope.
Commands without it keep their usual full-change behaviour and saved progress. The flag also works with `flow status`,
`flow findings`, `flow logs`, `flow next`, and `flow ui`. It can be combined with review options such as `--only
security,bugs`, `--light`, and `--no-test`.

## Look at the screens a change touches

`flow ui` works on a review (after `flow review`) and on your own build (after `flow run`). It opens an interactive
Claude session with a browser against this worktree's slot:

1. **Setup.** Claude gets the app ready on its own: waits for the backend, rebuilds the slot with `--build` when the
   branch's dependencies differ, signs in with the stack's test login, follows the stack's agent notes for app
   specifics, and seeds data through the API or the slot's database. Third-party calls run for real; only what the
   slot cannot reach (hardware behind a gateway) is stubbed in the page with `skills/ui-review/xhr-stub.js`. All of it
   is listed in the Setup section of `screens.md`.
2. **Capture.** One screenshot per changed screen and state, saved to `screens/` in the task folder and captioned in
   `screens.md`. Each shot is tagged **new**, **changed** (with what it looked like on the base), or **should look the
   same**.
3. **Judge.** One shot at a time: Claude gives the absolute path (it never opens the file), the tag, and what changed.
   You say what looks off, or "fine". Your words go into `ui-feedback.md`, with the screenshot's path, only for shots
   you had something to say about.

`ui-feedback.md` is yours: paste it into the PR, or point an agent at it to address the points. flow never posts it.
Progress is saved after every shot, so `flow ui` resumes where you stopped. After new commits, the next `flow ui`
moves the old shots to `screens.roundN/` and captures again.

## Answer the comments on your own pull request

```
YOU   flow address    Claude, interactive: unresolved threads in batches of 5 (`address_batch_size`)
AUTO  fixes check     reviews what the fixes changed once, applies what holds;
                      asks you only about what it can't settle
YOU   commit, push    review `git diff` first
YOU   flow replies    read every drafted reply with its thread link; confirm once and flow posts them

YOU   flow address --findings    same session for your own `flow review` findings: fix or skip, no replies
```

`flow address` works on this worktree's branch PR. It fetches every review thread with `gh api graphql` and keeps the
ones that are unresolved and where someone else has the last word. Resolving a thread or replying to it takes it off
the list. A new comment on a thread you already decided brings it back as updated. Screenshots in comments are
downloaded to `images/` with your `gh` token, so you never have to capture them yourself. Everything goes into
`comments.md`.

In the session, Claude goes through a batch one thread at a time. For each thread you see the reviewer's comment
quoted word for word, the code it's about, and the proposed change described by what would be different, not as a
diff. You decide each one as **fix**, **reply** (an answer, no code change) or **skip**. You can discuss each one
before deciding. Once the whole batch is decided, Claude makes its fixes, then verifies the batch before going on:
every part of every comment is handled, the unit and E2E tests covering the changed code pass (narrowed with `SPEC=`),
and user-visible changes are checked in the slot. Type check and lint are slow, so they run only once at least 10
fixes (`address_lint_every`) have piled up since their last run, and always in the final pass. It then drafts a reply
in your voice for each fix and reply, and moves to the next batch. After the last batch, a final pass reruns those
checks together, narrowed to the changed code. While you discuss one batch, headless Claude prepares the next two in
`address-briefs/`.

Every session that changed code ends with [a check of its fixes](how-reviews-work.md#checking-the-fixes-of-a-session).

`flow address` never posts to GitHub and never commits. Progress (`address-notes.md`) and drafts (`replies.md`) are
saved after every decision, so `flow address` resumes where you stopped.

`flow replies` lists every reply not posted yet, each with its thread link. It first checks the threads on GitHub and
leaves out any draft whose thread was resolved, answered by hand, or got a newer comment since `flow address`. It
refuses to post while a fix those replies describe is uncommitted or the branch has unpushed commits, so reviewers
never read "Done" before the change is on GitHub. Answer `y` to post them all as your replies on their threads, or
give the numbers to hold back. Threads stay unresolved for the reviewer. Each post is recorded as it goes, so a
failure partway stops there and the next run continues without posting anything twice. `flow replies --clipboard` is
the old way: each reply on your clipboard, one at a time, for when you want to edit before posting. State lives in
`~/work/address-<branch>/`.

`flow address --findings` runs the same session on the findings of this branch's latest `flow review` instead of PR
comments, for when you reviewed your own branch and want to fix what it found. Each finding is **fix** or **skip**,
there are no replies, and no PR is needed. flow keeps its own copy of the confirmed findings (`review-findings.md`),
because your fixes make the review stale. A newer `flow review` replaces the list and archives the earlier progress
(`findings-notes.md`). Add `--since COMMIT` to use a scoped review. Its fixes get the same check as `flow address`.

### Suggestions, prepared ahead

`flow address --prepare` reads each new comment and checks it against the code, then suggests: what the comment asks,
whether the reviewer is right and why (citing the code), and a choice (fix, reply or skip) with the change described
and a reply drafted. It never decides a comment, changes the code or posts anything. The app runs it by itself when
new comments arrive on your PR, and shows the suggestions on the change's Decisions tab. `flow address --undo KEY`
takes back a fix that was made and not posted yet.

## Run your app

The test pass, `flow ui` and `flow address` check changes in the running app. `flow stack` runs the worktree you are
in as a full app in one of a few fixed slots with fixed URLs (`slot1.localhost:8201`, ...). A slot owns its data:
starting it copies a baseline database into the slot, keeps the rows you choose (login sessions, so you stay signed
in), and applies seed files; file changes reload live and never reset anything. Every port listens on 127.0.0.1 only,
and `flow stack` refuses a stack that would listen beyond the machine.

```sh
flow stack init          # Claude reads the repository and writes its stack profile, then proves it
flow stack up            # start this worktree in a slot (resets its data); --keep-data, --build, --https
flow stack url           # the browser URL (--api for scripts)
flow stack env set K=V   # per-slot environment on top of the env file
flow stack env set K --given T2   # a test pass: the key the person gave for T2, never shown to the agent
flow stack reset | down | ls | logs | restart | baseline
```

[STACK.md](../STACK.md) documents the profile: services, the baseline, kept rows, overlays (files mounted over the
code in a container, prepared from the worktree's copy without changing it), seeds, and HTTPS through ngrok.

## See where you are

`flow` with no arguments shows the steps above and where the current task is. `flow next` runs the next step (or tells
you what is waiting on you). `flow status` shows every stage; `flow logs [stage]` shows agent output. `flow test` runs
the end-to-end pass now.

Each task folder also keeps `events.jsonl`, one JSON object per line, for tools that follow a task without reading the
terminal: every stage change, every stop that needs you (with a code such as `open_decisions` or `high_findings`),
"ready for you", the PR, and each command's start and exit.

## Rerun and recover

- Every stage records a fingerprint of its inputs (the plan, and the diff against the merge base including untracked
  files). Finished stages with unchanged inputs are skipped, so rerunning any command is safe.
- Edit code yourself at any point: the next `flow run` re-runs the gate and reviews. Edit `plan.md` and approval is
  cleared; `flow approve` has the edited plan reviewed, and after re-approving, implementation updates to the revised
  plan.
- Interrupted (Ctrl+C, crash, sleep)? Rerun the same command. An interrupted implementation resumes from the working
  tree; an interrupted walk continues from `walkthrough-notes.md`. A stop you chose (Ctrl+C in a terminal, Stop or
  Cancel in the app) leaves the card at its ordinary next step, with one line saying you stopped it; an end nobody
  chose (a crash, Flow quitting, sleep) stays a stop with Try again. Either way the rerun carries on where it can and
  says so ("Carrying on: 6 of 7 reviews were done"), or says it starts from the beginning.
- `flow run --from implement|gate|reviews` forces a rerun from that stage, and starts the review-fix loop over.
- `flow run --restart` restores the working tree saved before the first implementation (a git ref under `refs/flow/`,
  never your branch) and implements from scratch.
- When the simplicity gate still fails after `max_gate_retries` retries, `flow run` lets it through and its findings
  go to the review-fix loop like any review's. `flow run --accept-gate` lets a current failure through without the
  retries.

## What the agents may not do

- Claude stages run with `--dangerously-skip-permissions` plus `hooks/guard.py`, which blocks commits, pushes, branch
  switches, GitHub writes, Docker changes outside this task's slot, `flow stack baseline`/`purge`/`--slot`/`--https`,
  and deletes or edits outside the worktree, its linked worktrees and the task folder. Blocks are logged to
  `logs/guard.log` and counted in `flow status`. It loads only in sessions flow starts.
- Codex stages run with no approval prompts inside the workspace-write sandbox, with user execpolicy rules ignored for
  the unattended reviews.
- Agents never commit. flow itself does, when you run `flow finish` (one commit, then the pull request) or `flow
  update-base` (the merge). `flow pr` pushes what is committed, after you confirm.
