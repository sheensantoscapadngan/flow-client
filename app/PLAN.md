# Flow app: product direction and scope

The product direction for the Flow desktop app, its scope by milestone, and the decisions behind it. The current
design, screen by screen, is in [docs/design.md](docs/design.md).

## The thesis

Flow is a **behavior development environment**: people work on what their software does, and agents take care of the
code. A person decides how something should behave, steers it as it takes shape, and sees the software doing it. Their
decisions stay with the repository, so each change builds on the ones before it, and they keep understanding software
that keeps growing. The code is there whenever they want to read it.

It is for **production software**, and any other code where a change in behavior that nobody intended matters: an app
with users, an API others call, a command-line tool or a library people depend on. There, seeing that a change does what
was meant and leaves the rest as it was is worth the time it takes.

More and more of engineering is verification, so what Flow puts first is behavior with its evidence, for a person's own
changes and for the pull requests they review.

The bet on infrastructure: this happens on **machines the customer owns**. Real environments, real data, real logins and
the customer's secrets live there, and that is where behavior can be seen for real.

## Flow and the platform

- **The platform, later,** is like GitHub: the system of record for a product's behaviors, who owns each, what is
  intended, and sign-off on every PR. A team product.
- **Flow** is like VS Code: the client where work happens, for behaviors. People say what they intend, decide, and see it
  working.
- **Flow comes first.** The platform is built on top once people believe in Flow, because team sign-off on
  behaviors only matters after people trust behavior-level review.
- Worth doing early: every Flow task saves its decisions, behaviors and evidence in a structured form,
  so a team adopting the platform later starts with months of verified behaviors.

## The product: a desktop app

A smooth, native-feeling desktop app. **No terminal**: everything a person does happens in the app, with the AI
tools running underneath. It is not a chat app: each change and each review is a page with one obvious next step,
and conversations appear where they are needed. It is a new, standalone app, because a behavior-first surface
inside a diff-first tool would keep pulling back toward diffs. **Building and reviewing are equal halves** and ship
together.

## Decisions made

| Decision | Instead of | Why |
|---|---|---|
| ~~Behavior review, no diffs~~ **Since changed: behavior first, and the code under Changes whenever someone wants to read it** | A diff-first view | What a person decides and checks is behavior; the code stays theirs to read |
| Customer-owned machines | Vendor cloud sandboxes | Real environments, data, logins and secrets live there |
| Flow first, the platform on top | The platform first | Team sign-off needs trust in behavior review first |
| Desktop app; no terminal | CLI plus `flow home` pages | Everything in one smooth place |
| New standalone app | A mode inside an existing diff-first tool | A diff-first tool pulls back toward diffs |
| Build and review ship together | Lead with review | The engine already supports both |
| Code lives inside the flow repo | A separate repo | Owner's choice |
| Electron + React + TypeScript | Tauri | Proven for polished desktop apps; real Chromium for webviews and the live pane |
| Milestone 1 is one full vertical slice | A read-only board first | Proves the whole idea end to end |
| The app lives in `app/` with its own `package.json`; build output gitignored | A separate repo, or Node in the CLI | `flow update` refuses a dirty checkout and `install.sh` must link the same things; the CLI stays stdlib Python |
| Milestone 1 works on any Mac, not one machine | Targeting the build Mac | Owner's choice (2026-12-11): no machine-specific paths; the app finds flow and reads settings through it |
| No remote hosts in milestone 1 | Designing the per-host service for SSH now | Owner's choice (2026-12-11): remote hosts are their own piece of work later |
| ~~Assume flow is installed and `flow doctor` passes; status only~~ **Reversed 2026-12-12: the app sets up the Mac** (design.md section 9) | Telling people to run scripts in a terminal | Setup must be in the app, easy and straightforward. Sign-ins happen in the app (device codes, browser hand-offs); the only system prompts are Apple's own (Command Line Tools, admin password) |
| Engine changes for dependability are in scope | Parsing what flow prints | Owner's choice: structured data over text, even where it means changing the engine |
| `events.jsonl` per task folder, written from `Task.save()`, `notify()` and `main()` | Instrumenting each call site | Covers every stage change with one hook; append-only survives app restarts |
| `flow status --json`: a read-only snapshot computed by flow | The app reading state.json directly | Freshness ("stale") is only computable by flow |
| Decisions as data: plan JSON gains `recommended` and `plan_review_responses`; flow merges all sources into one list, newest wins per subject | Scraping Markdown in the app | Dependable; the start of a format the platform can read later |
| Conversations run turn by turn: `claude -p --resume <id>` with stream-json, through new `flow plan/discuss --turn` and `--done` | A long-lived stream-json process, or the Agent SDK | Survives app restarts, same session as the terminal, CLI stays Python-only; costs a few seconds per turn |
| Finding threads are their own Claude sessions; decision buttons call `flow decide`, which writes discuss-notes.md | Threads writing notes themselves | One writer under a lock; discuss-notes.md is what already settles findings everywhere |
| The service is `flow home serve` plus `/api/` with a bearer token, loopback only, Host checked | A new server process | Grows what exists; token and custom header block other local pages and DNS rebinding |
| Live pane: the service runs its own headless agent browser with a debugging port; flow's test pass is pointed at it by env (`FLOW_BROWSER`, `FLOW_CDP_ENDPOINT`); the app screencasts it over CDP and forwards input to take over | The test pass's isolated headless browser, or the user's Chrome | Watchable, same signed-in profile for take-over, the user's Chrome untouched, CLI unchanged when the env is unset |
| Preview is a webview with a persistent partition per slot | Proxying like `flow connect` | On a local Mac the slot URL is loopback already |
| New cards get a branch and a worktree in `<repo parent>/<repo>-worktrees/<branch>` | A fixed root folder | Visible, beside the repository, no machine-specific root |
| Review cards are in milestone 1 (Build and Review boards side by side) | Review after milestone 1 | Owner's choice (2026-12-11): reviewing PRs is half of how Flow is used |
| Conflict checks in the decisions panel, explorations: after milestone 1 | In milestone 1 | The decision data leaves room for conflicts |
| Work is kept in documents (`app/docs/`), one session per work item | One long session | Owner's choice: each session picks up from the docs |
| A review card's findings are one list, one row per problem, each your comment on the PR or dropped the moment it is clicked; the tab is Findings, the Pull request tab is always first, and "triage" is gone from the words (design.md section 32) | Judgment calls one at a time, pick lists and one Apply | Owner's choice (2026-12-14): "Apply" was hidden and the numbers unexplained; a reviewer also raises findings of their own |
| Nothing is read with AI on an inbox PR until the person asks (Read what it changes) or starts its review (design.md section 6) | Glance the newest PRs ahead and when a preview opens | Owner's choice (2026-12-14): a PR that is not for them should cost no tokens |
| Show it working clicked while the card is busy waits its turn in the card's queue and starts once the card is free; a test run on a review does not move it back to Reviewing (design.md section 19) | Disable the button while anything runs | Requested 2026-12-14: nothing should block the person completely, and the page jumped to Behaviour |
| A read mark keeps what the person saw in words beside its hash, so a changed row says what changed (design.md section 28) | The hash alone ("Changed since you read it" with nothing more) | Requested 2026-12-14: a changed row did not say what had changed |
| Which AI runs what is chosen per role (Default, Building, Plan review, Code review, Write-ups) on each machine, from one role table in `lib/flowrunners.py`; Claude Code, Codex, Antigravity and Gemini CLI are adapters behind one runner interface (design.md section 33) | One model setting per stage, or Claude only | Owner's choice (2026-12-14): people use different tools and models; unset is today's behaviour exactly, a step a tool can't do runs on another with a note, and setup asks which tools a person uses before installing any |
| A review card keeps itself up to date: its stale walkthrough is written again after the settle window, and once the author's push has been quiet that long Flow runs a follow-up round (comments posted) or a fresh review (none), reading GitHub only (design.md section 18) | A Review what changed button the person presses; build cards only | Requested 2026-12-14: open Flow and get to work straight away, with no jobs to trigger by hand; the push's time is its newest commit's date, so an overnight push is reviewed as soon as Flow opens, and one try per push keeps it from looping |

## Milestone 1: one full vertical slice

One build card, end to end, entirely in the app, on a Mac:

1. Start a card from a description (or from an exploration).
2. **Plan** in an in-app conversation; see the plan and its open decisions; Fable's plan review loop.
3. **Approve** with a button; the run starts.
4. **Watch the run** as stage progress (implement, gate, reviews, fix rounds, test pass), with "needs you"
   stops shown as decisions.
5. **Ready to test:** the test report with videos; Preview the slot in the app; live browser pane.
6. **Discuss** in an in-app conversation; findings open as threads; decisions land in the decisions panel.
7. **Finish** with a button; see the PR link.

And before either, on any Mac (added 2026-12-12):

0. **Set up this Mac** in the app: find or get flow, install what is missing, sign in to GitHub, Claude and
   Codex, set the git identity, get containers running, until every check is green. No terminal.

And one review card, end to end (added 2026-12-11: building and reviewing are equal halves, and reviewing
PRs is half of how Flow is used):

8. **Start a review** from a pasted PR link or the list of PRs waiting on your review; watch it review (gate,
   reviews, confirmation, test pass).
9. **Triage** with flow's groups: judgment calls one at a time as threads, clear defects as a checked list,
   cleanup and uncertain as pick lists; decisions comment, drop, ask.
10. **Ready to read:** walkthrough, test report with videos, Preview, live pane.
11. **Comments:** the drafts inline and editable, then **Post review**.
12. **Follow-up rounds** after the author pushes: each posted comment's status (addressed, partly, not
    addressed, pushed back, reopened) and the round's new findings.

Engine work this needs first: structured events for these stages, in-app sessions for plan and discuss,
and the local service (`flow home` grown into an API).

## Milestone 2: other machines

Scope (design.md sections 13 and 16):
1. **Engine:**
   - a machine registry, built from `flow sync` hosts, with reachability;
   - `flow machine add` as an API action with streamed progress;
   - `flow capacity --json` on each machine (C1 is done);
   - a placement score.
2. **App:**
   - an SSH connection manager: one multiplexed connection per machine, with each machine's `flow home`
     forwarded and its token read over SSH;
   - one Build board and one Review board across all machines, with a machine label on each card;
   - a Machines page grown from This Mac, with Add machine in the app;
   - "Runs on: Auto" on New card, with a per-card choice;
   - a Queued state for when nothing has room;
   - catching up from `events.jsonl` after the laptop sleeps.
3. **The in-app browser on remote machines:** an `ssh` preview resolver (port forwards plus a PAC proxy per card
   session) and the agent browser's CDP over the same forward, so the pane works exactly as it does locally.
4. **Proof:**
   - tests with a stand-in SSH host (a local sshd, or a fake `ssh` on PATH that runs commands locally);
   - a real run on a machine only when the owner names one, since adding a machine changes it.

Always the owner's step: pushing, opening PRs, writing to Linear or GitHub, and setting up a real remote machine.

## Open questions

- **The other AI tools, live** (design.md section 33): Codex's and Gemini's adapters are checked against stand-ins
  that speak their documented output, and Antigravity's against the real program with a stand-in for Google; the first
  real build or review on each should be watched. Antigravity runs Flow's guard; Codex has its sandbox instead, and
  Gemini has neither. None holds a Terminal session, so interactive planning stays on the Claude Code adapter.
- The structured format for decisions and behaviors that the platform will read later (the decision list in
  `flow status --json` is a first draft of it).
