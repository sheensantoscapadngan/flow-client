# Milestone 1 design: the engine interface and the app

How the app drives flow. `engine.md` describes what exists; this file describes what we add. Decisions here
are also listed in `../PLAN.md`'s decisions table. Change this file when the design changes, so it stays
true.

What people read, in the app, the docs and what agents write, says "behavior". This file, the code and the stored
keys say "behaviour", the older spelling, since renaming them would break the records people already have.

## Principles

- **flow stays the engine.** All prompts, stage logic, freshness and decisions stay in `bin/flow` and the
  skills. The app never builds a prompt or decides what is stale; it asks flow.
- **Data, not text.** Anything the app shows comes from JSON flow writes or returns, never from parsing
  printed output. Where flow itself parses Markdown today, we move that data into the JSON blocks (keeping a
  fallback for old task folders).
- **The CLI does not change.** Every new behavior is behind a new flag, a new subcommand, or an
  environment variable the app's service sets. Terminal behavior stays the default. No Node on the CLI
  path; `install.sh` links the same things; app build output is gitignored so `flow update` still works.
- **Any Mac.** No paths, ports or tools assumed from one machine. The app finds flow, reads its settings
  through flow, and shows plainly what a machine is missing (from `flow doctor --json`).
- **Local only for now.** The app talks to a service on 127.0.0.1 with a token. No SSH, no remote hosts in
  milestone 1. (The token-on-loopback design happens to be what a later SSH forward would carry, but we
  build nothing for it now.)
- **Intuitive first.** Cards with one obvious next button, conversations where they are needed, decisions
  as decisions with their options. Code behind a click.
- **Behaviour, not diffs (section 17).** The user is a behaviour engineer. Agents do the line-by-line work,
  both writing and reviewing. Every screen helps a person judge how the system behaves, how its parts touch,
  and which decisions were made. File lists, line counts and diffs never lead; they sit behind "View changes" (the
  PR's size is one quiet part of a card's head row that opens it, since 2026-12-18).

## 1. Structured state and events (engine)

### events.jsonl

Every task folder gets `events.jsonl`, append-only, one JSON object per line:

```json
{"seq": 12, "at": "2026-12-11T21:39:19", "type": "stage", "stage": "review-security", "status": "done", "was": "running"}
{"seq": 13, "at": "...", "type": "needs_you", "code": "high_findings", "message": "...", "keys": ["BUG-1@a1b2c3"]}
{"seq": 14, "at": "...", "type": "ready", "message": "..."}
{"seq": 15, "at": "...", "type": "command", "command": "run", "status": "exit", "code": 0}
```

- `stage` events come from `Task.save()`: it diffs each stage's status against what this process last
  loaded, so every stage change anywhere in flow is covered without touching each call site.
- `needs_you`, `ready`, `done`, `notice` come from `notify()`, which takes the task, a kind and a
  machine-readable `code` (plus data such as finding `keys`, `scenarios`, `url`), and from a few stops that
  print without notifying. Codes as built (E1):
  - `needs_you`: `open_decisions` (`decisions`), `plan_revise`, `implement_blocked`, `high_findings`
    (`keys`; from the run's end and from `flow finish`/`flow pr` refusing), `rework_alarm`,
    `fix_check_findings` (`count`), `verify_failed`, `test_needs_you` (`scenarios`; from each test's own latest result,
    after a full pass or one test run again), `merge_check` (`count`).
  - `ready`: `plan_ready`, `ready_to_test`, `ready_to_commit` (autopilot off), `review_done`.
  - `done`: `pr_opened` (`url`), `pr_pushed` (`url`).
  - `notice`: `fix_check_clean`, `fix_check_findings`, `test_handoff`, `merge_check_clean`, `merge_check_failed`.
- `command` start/exit events come from `main()` for commands that change something (`EVENT_COMMANDS`; not
  `status`, `logs`, `findings`), with `code`, and `error` on a `FlowError` (code 1) or Ctrl+C (130).
- Appends take their own lock (`.events.lock`); `seq` counts up from 1 per folder. A write that fails is
  dropped and never fails the command.

### flow status --json

A read-only snapshot computed by flow (never starts an agent), one JSON object:

- `task`: name, folder, kind, title, ticket/request, branch, worktree, created.
- `stages`: ordered list `{name, label, status, fresh, info...}` where `status` already folds in stale, and
  `stopped` for a stage saved as running whose process is gone. What is saved only says a stage started: a process
  killed part-way (the machine restarted, Flow quit) never writes that it ended. So every stage's status goes
  through one rule (bin/flow `run_live`): running only while the process that started it (`runner`, named by
  `Task.save`) still has an entry on the card's registry; for a stage an earlier Flow saved, while any command but a
  chat's turn runs on the card. The plan's revision, the update from the base branch and `test.running` go by the
  same rule. A stage that stopped this way is an interrupted command (`next.stopped`), started again the same way:
  the runner is named as the card names the work (`running_as`: Run their code is `run-code`, though the command is
  `flow review`), so one pass killed part-way starts again as that pass, never as a whole review.
- `next`: `{action, why}` from `next_action()`, with `state` and `stopped` for the Next panel (section 24):
  - `state`: `running` (Flow works; nothing needed), `needs_you`, `ready` (the next step is the person's to start), or
    `stopped`. A request the card's owner holds for the card's work (section 43) is work under way from the moment it
    is asked for, on every kind of card: starting, before its command holds the card, or saved behind other work
    (`task_asked`, from the card's registry, where the owner keeps its place). The status judges by it everywhere it
    judges by what runs (a review that did not finish, what the card owes), and its phase by the work not waiting its
    turn: a request saved behind other work leaves the card where it was until it starts (`starting`). `running`
    still lists only what holds the card. The app reads the click's own request the same way before Flow answers
    (shared/intent.ts `asked`), so a card never says it needs the person while what they asked for starts, on its page,
    its board tile and the sidebar's counts alike (renderer/src/intent.ts `askedCards`, shared/stages.ts `withAsked`:
    the tile says Running, never Needs you, and a review's round leaves Your turn, in the frame of the click).
  - `stopped`: `{command, why, error, action}` when the last command stopped before it finished, else null. `why` is
    `interrupted` (its process ended part-way: its progress says so, or a stage is left `stopped`) or `failed` (it
    ended on an error). `action` starts it again. Never a stop the person chose: that is no stop of the card's.
  - `last`: the card's last attempt that did not finish, when `stopped` does not already say it, else null:
    `{command, why, error, at, ran_s, log, resume, start_over}`. `why` is `you` (the person stopped it), `interrupted`
    or `failed` (with `error`). Who stopped it is a fact, never read from words or timing: where a stop the person
    chose is carried out, it is noted for the process first (`lib/flowprogress.py` `note_stop`, a file beside the
    command's own progress: `lib/flowapi.py` `interrupt` for Stop on the card, the pane or a row and Cancel on a
    running request; `bin/flow` `note_own_stop` for Ctrl+C typed in a terminal), so it holds for a process killed
    before it could say how it ended. A read of that command's progress then carries `chosen: {by, at}` (its `state`
    stays `stopped` or `failed`, which is all an older app reads). A SIGTERM nobody noted (Flow quitting, the
    machine shutting down), a killed process and an interrupt with no terminal are not the person's. `resume` is
    what starting it again keeps (`carry_on`: `{mode: carry_on, done, of, unit}`, or `{mode: again}`), counted by
    the rule the command itself skips work by (`fresh()` for a review's or a build's stages, the stopped pass's
    results on the same code for a test pass, the parts written for this code for the walkthrough, the merges
    checked for a merge check, and for a follow-up round the reviews of its own task that finished, while the pull
    request has no commit the card has not: `round_attempt`); `start_over` is the flag that does all of it again, for the commands that have one
    that destroys nothing (`START_OVER`: `flow review --force` archives the earlier results, `flow test --again`,
    `flow doc --force`, `flow finish --again`, `flow merge-check --again`). A command started after an attempt of
    it that did not finish says which it does from its first progress event (`resumed`, the same shape). Each
    command's latest run only (its own progress file, kept a day), so the attempt is said until the same command
    runs again.
- `phase`: the card's column, derived in flow: `planning | approved | building | needs_you |
  ready_to_test | discussing | finishing | finished`.
- `running`: lock holders (`{command, pid}`), so the app knows a run is live.
- `needs_you`: the current stops as `{code, title, detail, action}` (action is what the app offers:
  `answer_decisions`, `discuss`, `revise_plan`, `test_handoff`, ...).
- `plan`: title, open decisions `{id, question, recommended, options, answer}` (`options`: the answers to choose
  between, empty for a plan written without them), scenarios, the plan review
  `{verdict, last_verdict, round, current, findings[], answers, kept, needed, due, revise, answered, agreed, synced,
  live}`, and responses `{id, outcome: changed|kept|synced, text, round?}` (`round`: the review round the answer is to, which the card
  counts settled findings by, section 24). `answers`: the person's answers on the Plan review rows this round,
  `{<PLAN-n>: {answer: change|keep, text, at}}`; `kept`: open findings an earlier round's Keep the plan answers;
  `needed`: the serious ones with no answer; `due`: every serious one answered and the plan not revised for them yet;
  `revise`: `flow revise-plan` for this round `{round, status: running|done|failed|stopped, error?, review_error?}`;
  `answered`: the review of the current plan stands only on findings the person kept (it can be approved);
  `agreed`: a finding thread's "How to change the plan:" line ("Say how:" before 0.5.10), by id (bin/flow
  `plan_review_answers`); `synced`: open findings the change had already settled `{id, title, severity, source, ref,
  quote, by, applied, error}`, never asked (section
  24); `live`: the review is of the plan as it stands for approving; `folded` `{PLAN-n: the finding it repeats}` and
  `asks` `{PLAN-n: Qn}`, never rows; `earlier` `{PLAN-n: {id, round, answer, outcome, text, title, tier, why,
  unchanged}}`, an earlier round's answer offered; `kept_text` a kept-before finding's reason; `changed` the rounds
  whose answers are asked again because the plan text they rested on changed ("Answered once").
- `run`: deviations, gate verdict and retries, the loop's history and ledger, rework alarm.
- `findings`: `open_findings()` with key, severity, kind, likelihood, impact, title, problem, fix,
  trigger, file, line, source review; plus `blocking` keys.
- `test`: scenarios from the card's test record (`test-record.json`) with `video` (via `scenario_video`) and screenshots, status,
  skipped reason, slot URL.
- `owes`: what the card owes for the code as it is (section 24): `reviews`, `reviews_changed`,
  `test {why, needs, said}` or null, `scopes {all, failing, unseen}`.
  The scopes count the tests of the card's record without the ones the change no longer does; `unseen` is
  `test.changed_since`.
- `discuss`: points from `discuss-notes.md`.
- `decisions`: the merged decision list (below).
- `pr`: url, draft title.

### Decisions as data

`decisions` is built by flow from every source, each item:
`{id, subject, source, question, answer, reason, at, ref: {file, anchor}, status: current|superseded}`.
Sources for a build card: plan open decisions, plan review responses, review-fix ledger (deferred,
rejected, out of scope), deviations, discuss points and thread decisions. `subject` is what a decision is
about (a plan question id, a finding key, a scenario id), so a later decision on the same subject marks
the earlier one superseded: newest wins.

To make the sources dependable:
- `plan-task` writes `recommended` and `options` for each open decision and a `plan_review_responses` list
  (`{"id": "PLAN-1", "outcome": "changed", "text": "..."}`) in plan.md's JSON block. Old plans fall back to
  parsing the Markdown lines.
- Finding detail fields keep their Markdown scrape as fallback but reviews may put `problem`, `fix`,
  `trigger` in the JSON (already allowed by the shape; `report_findings` prefers JSON when present).

Conflict checking (an agent comparing each new decision with the others and the plan) is deferred past
milestone 1; the data shape leaves room for `conflicts`.

## 2. Sessions without a terminal (engine)

Conversations run turn by turn through the claude CLI in print mode with stream-json, not a long-lived
process and not the Agent SDK:

```
flow plan --turn [--message TEXT | --message-file F]     one turn; NDJSON on stdout
flow plan --done                                         what exiting the session does today
flow discuss --turn ... / flow discuss --done
flow thread <finding key> --turn ...                     a conversation about one finding
flow decide <subject> <decision> [--reason TEXT] [--thread ID]   records a decision (discuss-notes.md)
```

- A turn runs `claude -p --session-id <id>` (first turn, with the same prompt `flow plan` builds today) or
  `claude -p --resume <id> <message>`, with `--output-format stream-json --verbose
  --include-partial-messages`, the guard settings, and the stage's model. The session id is the same one
  `state.json` keeps, so a conversation started in the app can be resumed in the terminal and back.
- flow wraps Claude's events: `{"type": "flow", "event": "turn_start" | "turn_end" | "plan_updated" |
  "review_started" | "review_done" | ...}` around Claude's own `assistant`/`user`/`result`/`stream_event`
  lines, and appends everything to `conversations/<kind>-<session>.jsonl` in the task folder, so the app
  can show history after a restart.
- **Why per-turn CLI calls:** survives app restarts with nothing to babysit, resumes exactly as the
  terminal does, keeps the CLI path Python-only, and the conversation is the same Claude session either
  way. Cost: a few seconds of startup per turn, hidden by streaming.
- `--done` for plan runs today's after-session logic once: validate plan.md, then if no open decisions,
  the plan review; on `revise` it starts the next turn itself with the review prompt (what reopening the
  session does in the terminal) and streams it. Returns the resulting `phase`.
- `--done` for discuss runs the fixes check (unattended; progress as events).
- Today's interactive path is refactored to share these helpers so behavior stays identical; the existing
  tests cover it.
- One turn at a time per conversation (a lock per session); a second request gets a clear "busy" error.

### Finding threads

- A thread is its own headless Claude session per finding (`threads/<key>.json` holds its session id and
  status), started with the finding's claim, code location, likelihood and impact, confirmation evidence,
  and the discuss-change skill's rules, asked for a short prepared take first. Suggested questions are
  plain turns.
- **An open thread always has its box (0.5.10).** Opened, a finding's thread shows its box, with the suggested
  questions over it as shortcuts, wherever the row is (Decisions, a Behaviour row's detail, a plan review's row, a
  quoted passage's Ask): the person types to the finding at once. Opened by hand (a click on its row, `a`), the box
  takes the cursor too. Before 0.5.10 a thread with nothing said showed only its suggestions and "Ask something else",
  which opened the box, unless the row was opened by hand; a row that opened by itself (the first one still to
  decide, the next after a decision, every one on a Behaviour row's detail) had no way to type to it. One rule in the
  thread's chat (Chat.tsx: `compact` shows the box and the suggestions over it; `flush` only sets it flush with the
  row's text), so no page can hide it.
- **One list, one border (0.5.10).** A finding's row (`.finding`, panels.tsx FindingRow) draws no box of its own: the
  list it is in draws the one border and a line between rows (panels.tsx `Rows`), on Decisions and on a Behaviour row's
  detail alike, where the findings it shows are one list too (panels.tsx `ClaimedFindings`; a review's
  `FindingChoices` the same). Before, an old rule from when each finding was its own card (styles.css `.finding`:
  border, radius, its own background, 10 px under it) drew a second box inside the list's, offset from it, with a gap
  under each row; the Behaviour detail wrapped each finding in a list of its own on top, so each was a box in a box,
  then the thread's box inside that.
- Decision buttons call `flow decide`: flow writes the point into `discuss-notes.md` (under the file lock,
  keeping the agent-written format), which is what settles a finding everywhere in flow today. Own
  branch: `fix` (recorded as `change`, status `pending`), `drop`, `defer` (`note`). `note` (a follow-up) is still
  recorded by `flow decide KEY note` and still shows on a row decided with it (**Noted, no change**), but the app no
  longer offers it: Drop takes a note (0.5.10, below).
- Pending fixes are made by one discuss turn ("make the decided changes"), and `flow discuss --done` runs
  the fixes check, the same path walk fixes take today. `flow finish` already refuses while a change is
  pending.
- **Three choices, each one line (0.5.10).** A finding on the person's own change has **Fix it**, **Drop** and
  **Later**, and nothing else (panels.tsx `DecideRow`, `CHOICES`). Each opens one line in the row, with the cursor in
  it, and Enter (or the line's own button) records it. Fix it's line is **How to fix it** ("Anything on how to fix it?
  Optional"); Drop's is **Note** ("Why it can stay as it is? Optional"); Later's is **Reason** ("Why it can wait"), the
  only one that must be filled. Enter with Fix it's or Drop's line empty is the plain fix or drop. Before 0.5.10 Fix it
  was one click with **Say how** beside it for the line, and Drop and **Note** were two buttons that both asked why and
  both left the code as it was; people read them as the same choice, and the second button on the fix read as a
  different fix. One Fix it that takes the line, and one Drop that takes the note, say each choice once. A Drop with
  no note is recorded with `flow decide`'s own words ("not worth acting on: …"), which the row never repeats (it says
  only the title again); a decision recorded as `note` before still reads **Noted, no change**, and a line kept from
  one (a draft, a save that failed) opens as Drop's.
- **How to fix it.** Fix it's line, labelled **How to fix it**: Enter, or its **Fix it**, records the fix with the
  line, and an empty line is the plain Fix it. It starts empty even when the finding's thread settled a way, which the
  row shows above it (**How it would be fixed**, below): left empty, the fix follows that way. The line goes as `note`
  on `POST /api/tasks/<t>/decisions` (`flow decide KEY fix --reason`) and is kept on the point as `note` and `said`.
  While the fix waits, the open finding shows it under **How you want it fixed** (status `findings.open[].fix_how`,
  below); once made, the decided row on Decisions says it as its title, with what changed under it. Make the fixes
  (every fix decided) takes no line: each fix keeps its own.
- **Findings in every stage (2026-12-18).** Once a change's build has started (bin/flow `built_once`: its plan is
  approved, open to change, or was approved and the build started on it), its open findings are in the status and on
  its Decisions tab whatever its stage, Planning included: a plan that needs approving again never hides them, and
  each is decided there as anywhere (`flow decide` never asks the stage). The serious ones' stop says so in
  Planning too, and its **Decide** opens Decisions at the first one still to decide (`focus`, the row's
  `data-entity`), below the open questions and the walkthrough's choices.
- **Deciding never blocks (2026-12-18).** Every button on a finding only records the choice (`flow decide`), Fix it
  as much as Drop and Later: the row then says **Fix pending**, and the person goes down the list. The fixes
  start by themselves once every finding that needs the person (the high-severity ones the stop lists,
  `blocking_findings`) is decided and at least one is a fix: `flow decide --json` answers `fixes_due: true` (bin/flow
  `fixes_due`; status `findings.fixes_due` too), and the app then starts Fix it's stream with no key, one pass for all
  of them (`POST …/fix`: the discussion turn that makes every pending fix, the check of its edits, then `flow next`).
  Nothing a fix → the run goes on as before. While some still need a decision, the stop says so ("2 serious findings
  need your decision. Flow makes the fix you chose once they are decided.") with **Make the fixes now** beside
  **Decide**, which starts the same stream early. The button shows once on a screen: on the card's notice when the
  notice offers it, and over the Decisions tab's Reviews section (**Make the fix now** / **Make the N fixes now**)
  only when the notice says something else first (`fixNowOnList`, shared/deciding.ts). The `fixes_pending` stop stays
  out of the way while the serious ones are still to decide.
  The engine's own `flow next` makes no pending fix by itself, so the app's stream is the one path.
  A decision is never refused for Flow being busy, and never held: it is written into discuss-notes.md at once,
  also while a discussion turn or the check of fixes runs (they edit their own copy of the notes and merge it when
  they end, the person's decision winning; section 43). `decisions-queue.json` and `queued` are gone. When the work
  ends with the fixes due, the app starts them (Card.tsx `waitingToFix`: only after a decision this window made, or a
  fix it asked for while the card was busy, and once).
  Fixes saved while Fix it's own stream ran come out of its check's `done` line as `fixes_due`, and the stream makes
  them in one more turn and check before `flow next` (once). A save that fails opens the row again on its field with
  what was typed (shared/deciding.ts `rowDraft`, which also keeps it across a refresh). An engine older than this
  answers without `fixes_due`; there Fix it starts the stream at once, as before.
- **Deciding folds the row (0.5.9).** Deciding a finding had nothing to show for it on an open row: the row stayed
  open as it was, or, decided other than with a fix, it was gone. Now a decision folds its row in the frame of the
  click (the request's overlay, intent.ts, and the fold in the same render), where it is, to its one line, which says
  what was decided: **Fix pending**, **Won’t fix**, **Noted, no change** (a Note from before 0.5.10) or **Left for
  later** on a build, **Your
  comment** or **Dropped** on a review, the answer on a plan review's row. The way to change it stays one click away:
  **Change** beside a build row's line opens its choices again (Cancel leaves it as it was; the newest decision is the
  one that counts), Undo on a review's, Change and Undo on a plan review's. Opened, a build row decided other than
  with a fix shows **Your reason**. For that, the status lists those findings apart: `findings.decided[]`, each as an
  open finding is shown with `decided: {choice: drop|note|defer, reason}` from the newest point on its key (bin/flow
  `decided_views`); a fix waiting stays in `findings.open` with `pending_fix`, and a fix made is listed there too,
  `{choice: fix, made: true}`, for the failure that showed it (section 47); Decisions leaves it to the record. The
  same holds in every place a finding is decided: Decisions, a review's Findings, the plan review's rows, and the
  findings a Behaviour row's detail shows (a build's or a review's). Where the list is gone through one by one, the
  next one still to decide opens and takes the keyboard (only from inside the list, never from a field the person is
  typing in). A row keeps its place while the list is up: Decisions sorts by what needs you as it first shows, and a
  decided row stays where it was until the tab is shown afresh (a review's Findings tab moves it to its part, as
  designed, section 32). Only a decision made in this window moves a row (a request of its own on the row's key); one
  that arrives from elsewhere leaves the rows as the person has them. A save that fails opens the row again (one made
  with Change too, the decision before it back: the row's newest request says which), saying why on the row in
  plain words with **Try again** (the request's `line`, components/IntentLine.tsx), the choice and what was typed
  still there; nothing goes to a toast, and a thread's suggested choice that sent it says it there only while its
  line is the one that sent it, so it is never said twice. One mechanism for all of them:
  shared/fold.ts (the fold, pure, tests/unit/fold.test.ts) through renderer/src/decideFold.ts `useDecideFold`.
- **Decided in conversation (0.5.9).** A finding decided in its own thread is decided as its buttons would decide it.
  The thread's agent has the record_decision tool (lib/flowdecidemcp.py, bin/flow `thread_tool`), whose choices are the
  row's buttons word for word: Fix it, Drop and Later on the person's own change (Say how and Note before 0.5.10),
  Comment on it and Drop it on someone else's PR (asking the author is a comment). It calls it once the person has
  decided ("Drop it, nobody checks out an empty cart", "Yes" to a fix it put to them), never while they weigh it ("Is
  this worth fixing?"), with `why` as the row's line would take it: for Fix it the line on how when they said one, else
  empty; for Drop the note on why, or empty; for Later the reason; the person's note on a review. Flow records the call
  through the path the buttons take (`decide_items`, the same as `flow decide` and the app's route), marked `decided_in:
  thread` on the decision (a later decision on the row drops it), and says it under the reply ("Recorded: Drop ·
  **Change**", Change opening the row on its choices). The app lays that decision on the row as the click's request,
  already answered (renderer/src/threadDecide.ts), so the row folds where it is and the next one opens, exactly as after
  a click, and the fixes start once they are due, as after a click. The folded row says **Decided in conversation**,
  which opens it on that conversation. A finding's thread in a pass (section 45) has the tool too: the group's agent is
  given one for the whole group, named by its title in `about`, and a call records only the finding the person's message
  is about (the others are refused, so the agent never says it recorded one it did not). Nothing reads the agent's words
  for a decision: the old "Decision:" line is gone from every thread. A thread with nothing of its own to record (a
  walkthrough item, a passage, a decision its own row answers) says plainly what the person settled, and Flow offers to
  keep it on the record from the conversation (skills/draft-record), for them to confirm. The reviewers' threads on the
  person's own PR are decided on their rows: their Fix it and Reply carry words the person writes or checks before
  anything is posted.
- **How it will be fixed, before the fixes start.** Each open finding gives `fix_how: {text, from: you|thread}`
  (bin/flow `open_finding_view`, local files only): the person's line on how (Fix it's), or the way the finding's
  thread settled (the thread file's `agreed_fix`, below), the newer of the two. A fix that waits shows it under **How
  you want it fixed**, with "As agreed in the thread below." when it came from the thread, and **Change** edits it in
  place: the line saved is the fix's line on how (`flow decide KEY fix --reason`, `said`). An undecided finding whose
  thread settled a way shows it under **How it would be fixed**, over Fix it, whose line starts empty: left empty, the
  fix follows that way.
- **The fix follows the person, not the review.** The discuss turn that makes the pending fixes (`flow discuss`
  in a terminal too) is told each fix's line, and gets `decided-fixes.json` in the task folder: per fix being made,
  the line (`user_note`), the finding's own thread both sides (its newest turns within 6,000 characters, with
  `earlier_turns_left_out`, lib/flowdraft.py `thread_turns`, which comment drafting shares), and `newer`, which
  of the two the person said last. Only the fixes being made, read from local files when the turn starts; a status
  read gathers nothing. The discuss-change skill's "Fixes decided in the app": the line and what the thread settled
  win over the finding's suggested fix, the newer word wins when they disagree, and a fix that cannot be made as
  asked, or not safely, is said in the reply and left pending, never swapped for the suggested one.
- **The thread names the real buttons, and ends in a line on how (2026-12-18; 0.5.10).** A finding thread's opening on
  the person's own change (`thread_prompt`, `FINDING_BUTTONS` in bin/flow) lists the finding's buttons as the app has
  them, and only those: **Fix it** (follows what the thread settled; takes an optional line on how), **Drop** (takes an
  optional note) and **Later** (asks for a reason). It never sends the person anywhere else to say what they want. Once
  the person and the agent settle on a way to fix it, the reply ends with one line, `How to fix it: <the way, short and
  plain>` (a plan review finding's thread: `How to change the plan: …`; both were `Say how:` before 0.5.10, which is
  still read in an older reply). After the turn Flow reads that line from the reply's own words (the last such line of
  the turn's transcript, `agreed_fix_line`, `SAY_HOW_LINE`; no model call) and keeps it in the thread file as
  `agreed_fix` (one line, at most 300 characters) with `agreed_fix_at`; a reply without the line leaves the last one
  standing, and a new thread starts without one. The turn's `result` event carries `agreed_fix` too, and
  decided-fixes.json gives it to the turn that makes the fix (discuss-change skill, "Fixes decided in the app"). It is
  what the app can show as how the finding will be fixed. On a review the thread names the review's two buttons,
  **Comment on it** (a question for the author is a comment too) and **Drop it**.
- **Suggested in the chat: one click, not copy and click (2026-12-19).** When a reply recommends an answer to an
  open item, it ends with a line the app turns into a button, never a request to click a button and copy a reason:
  `Choose: <button> · <the reason, one plain sentence>` in a thread about one item, `Choose for “<the item's title>”:
  <button> · <reason>` in a chat about the whole change (bin/flow `choose_rule`, `CHOOSE_LINE`; at most two a reply,
  `CHOOSE_MAX`). Every conversation that decides something carries the rule with its item's own buttons: a finding
  thread (Fix it, Drop, Later), a plan review finding's (Change the plan, Keep the plan), a point worth
  raising's (Raise it, Drop it; Comment on it, Drop it on a review), an open decision's thread (its options), a review
  finding's (Comment on it, Drop it), and the build card's discussion and other chats from the app (`app_discuss_lines`,
  `chat_choose_rule`, titled, every kind's buttons); the terminal's discussion does not get it. The engine keeps the
  thread's lines as `suggested` (`choose_lines`, code blocks aside) and the turn's `result` event says them. The app
  reads the lines from the reply itself (shared/choose.ts `chooseLines`, the same pattern), finds the item (a thread's
  own; by title, the single best at TITLE_LIKENESS or more, in a chat) and the button (its exact name, or a unique
  first word: "Drop" is "Drop it"), takes the line out of the reply's text and shows under it the button with the
  reason, and **Change the reason**, an inline field that starts from it (components/SuggestedChoice.tsx). A line no
  item or button fits stays in the reply as written. The click shows **Recorded: Drop · <reason>** at once with
  "Saving…", and records it the way the item's own row does (a finding: `flow decide` with the reason, Fix it with none,
  since the fix follows the thread's line on how; a plan review finding: its answer; a walkthrough choice:
  `recordChoice`; an open decision: Card.tsx `answerOpen`); if saving fails the button comes back with why and "Click
  it to try again." An item answered already shows its answer, not a button. The card publishes one host for all its
  threads (`usePublishChoose`); a review finding's thread gets its own. `docs/ux/choose-buttons-*.png`.

## 3. The service (engine, grows out of flow home)

`flow home serve` keeps its HTML pages and adds a JSON API under `/api/`.

- Binds 127.0.0.1 only (already). Every `/api/` request needs `Authorization: Bearer <token>`; the token
  is random, kept in flow's state folder with mode 0600, created by `flow home start`, and printed by
  `flow home start --json` (`{"port", "token", "version"}`). A custom header means browsers cannot call it
  cross-site (no CORS preflight is answered), and the server also rejects a Host other than
  127.0.0.1/localhost (DNS rebinding).
- Commands run as subprocesses of the service with cwd = the task's worktree, so the service is a thin
  layer over the CLI and never duplicates its logic.

| Endpoint | Does |
|---|---|
| `GET /api/machine` | flow version, settings paths, work_dir, `flow doctor --json --offline` (cached) |
| `GET /api/tasks` | every card with its `phase`, title, running, needs-you count (cached by state.json mtime); a card's helper folders are part of it, never listed (below) |
| `GET /api/tasks/<t>` | `flow status --json` for that task |
| `GET /api/tasks/<t>/events?after=N` | events after N; long-poll (or SSE) for live updates |
| `POST /api/cards` | `{repo, description, branch?}`: create branch + worktree, start the plan conversation |
| `POST /api/tasks/<t>/sessions/<plan\|discuss>/turn` | `{message}`; streams the turn's NDJSON |
| `POST /api/tasks/<t>/sessions/<kind>/done` | runs `--done`, streams |
| `GET /api/tasks/<t>/sessions/<kind>` | the transcript |
| `POST /api/tasks/<t>/threads/<key>/turn`, `.../decide` | finding threads |
| `POST /api/tasks/<t>/actions/<approve\|run\|test\|finish\|stop>` | starts the command detached (log to `logs/`), returns at once; progress arrives as events. `stop` sends SIGINT to the lock holder, which flow already handles |
| `GET /api/tasks/<t>/files/<path>` | task files (pages, shots, videos, Markdown), as `/tasks/` serves today; only what a card's pages read (below) |
| `GET /api/tasks/<t>/walkthrough` | the walkthrough's data (`walkthrough.json`), which the files route does not serve |
| `GET /api/tasks/<t>/diff` | the code, only when asked ("code behind a click") |
| `GET/POST /api/browser` | the agent browser for the live pane (below) |
| `GET/POST /api/machine/storage` | what the clean-up of Docker's storage last did, and `{trim}` to turn trimming the build cache on or off (section 13) |

`home_version()` adds any new lib module to its hash, so `flow home start` replaces an old server after an
update.

**One card per change (0.5.6).** A card can have more task folders than its own: a follow-up round's review
(`review-<branch>-since-<sha>`), its `flow address` task (`address-<branch>`) and each check of fixes
(`fixes-<branch>-<snapshot>`). These are the card's helper folders, never cards. One definition says which folders
belong to which card (lib/flowres.py: `card_of` for a card's resources, `shown_on` and `cards` for what a person
sees), told by a folder's name and its state together (a build card for a branch named `address-x` is a card), and
only for the same branch and repository. Everything that lists cards goes through it (`Api.cards`): the boards and
the sidebar counts (`GET /api/tasks`), search, the record's cards in progress, the inbox's card for a PR, the card of
a worktree, the board's push. Helper folders left without their card (a `flow review --since` with no full review)
are one card for the change: the newest of them, the others its helpers. A request that names a helper folder means
its card (`Api.card_name`, at the route), so nothing is read from or started on a helper folder as if it were a card;
a command the app starts for a round that is itself the card finds it by name (bin/flow `Task`, FLOW_APP_TASK).
Tests: tests/cards_test.py, tests/run.py `round_card_test`, `show_stop_test`.

**What the files route serves (0.5.6).** Only what a card's pages read: `.html`, `.md`, images, videos and terminal
recordings anywhere in the card's folder, and a turn's log straight from `logs/`; never the card's state or data
files, and nothing under `base-checkout/` (lib/flowhome.py `task_file`). The app holds the same rule
(`shared/taskfiles.ts`), and the demo data serves by it (`FixtureSource.file`), so a read that works on the demo
works on a real Flow. Anything else has its own route: the walkthrough is read through
`GET /api/tasks/<t>/walkthrough` (`DataSource.walkthrough`), and a read that fails is said on the card ("Couldn't read
the walkthrough: ..."), in the How it's built tab, which shows whenever the status says a walkthrough is written. An
image attached under a name with no image suffix is kept under its type's, so the route can serve it
(lib/flowattach.py `store`). Tests: tests/unit/taskfiles.test.ts (the app's rule against the engine's, and every demo
file), tests/unit/engine-reads.test.ts (the app's reads through its service client against a real engine,
tests/helpers/real-engine.ts), tests/e2e/how-built-review.spec.mts.

## 4. Preview and the live browser

- **Preview** is an Electron webview on the slot URL with a persistent partition per slot
  (`persist:slot-<stack>-<n>`), so the user signs in once and stays signed in. `slotN.localhost` resolves to
  loopback in Chromium; nothing to proxy on a local Mac.
- **Live pane:** today the test pass on a Mac runs a headless, isolated Playwright browser nobody can
  watch. When the app starts a test, the service launches an agent browser it owns (Google Chrome when
  installed, else Playwright's Chromium) headless with a free `--remote-debugging-port` and its own profile
  under flow's cache, and runs flow with `FLOW_BROWSER=cdp-local FLOW_CDP_ENDPOINT=<that endpoint>` (new
  env overrides; unset, the CLI behaves as today). The test pass then works in its own tab there, video
  included (the cdp path already records).
- The app's main process connects to the same CDP endpoint, screencasts the active page
  (`Page.startScreencast`) into the pane and, on **Take over**, forwards mouse and keyboard
  (`Input.dispatch*`); **Hand back** stops forwarding. Same browser, same profile: still signed in.

## 5. The app

- `app/`: electron-vite, React, TypeScript, its own `package.json`; `node_modules/` and build output
  gitignored. Main process: finds flow (the user's login shell PATH, since apps opened from Finder don't
  inherit it; else asks for the flow checkout), starts the service with `flow home start --json`, keeps the
  token, proxies API calls and streams over IPC (the renderer never sees the token), and runs the CDP
  client for the live pane. Renderer: React, no Node access (context isolation).
- Screens:
  - **Machine** (first run and on demand): doctor items grouped, each failure with its fix. Status only.
  - **Board:** changes in columns Planning, Building, Discussion, In review (section 24). "New change": pick a
    repository (remembered), describe the change, optional branch name.
  - **Card:** a stage strip and one primary button for the phase (Approve, Stop, Discuss, Finish, Open PR);
    panels: Conversation, Plan, Decisions, Evidence (test report scenarios with videos and screenshots),
    Findings (threads), Preview, Live browser, Activity (events as progress), Code (diff, behind a click).
  - Needs-you stops render as a decision card with its options, linked to where it is answered.
- New worktrees go in `<repo parent>/<repo name>-worktrees/<branch>` (visible, beside the repository, no
  machine-specific root), on a new branch named from the description (editable). Recorded in PLAN.md.
- App tests: vitest for pure logic (phase mapping, decision merging, event reduction) and a Playwright
  `_electron` smoke test that drives the built app against the real service and flow with the stand-in
  agents from `tests/fake_agent.py` and a throwaway HOME.
- Packaging: electron-builder to an unsigned `.app` (`npm run package`); `npm run package:signed` signs it with the
  keychain's Developer ID Application certificate under the hardened runtime (only V8's two entitlements), has Apple
  notarize it with the person's own notary login, staples it and zips it per arch, so another Mac opens it like any
  downloaded app (app/README.md).

## 6. Review cards

Added 2026-12-11. Same principles: flow computes, the app shows.

### `flow status --json` for a review task

The common part as for builds, plus:

- `phase`: `reviewing | triage | ready_to_read | comments | waiting_on_author | round` (a new round is
  waiting or running), or `needs_you` for a stop.
- `pr`: `{url, number, title, author, owner, repo, base, head, state}` from `state.review.pr`.
- `findings`: every current finding (confirmed or unsure) with key, id, review, severity, title, problem,
  consequence, trigger, fix, file, line, `kind` (`judgment | defect | cleanup`), `unsure`, likelihood and
  impact with reasons, also-found-by; plus `folded` (duplicates, already raised, not worth raising, with
  reasons) and `stale`.
- `triage`: `groups` in triage's order: `judgment` (one at a time), `defect` (checked list, grouped by
  likelihood, serious first), `cleanup` and `unsure` (pick lists), each a list of finding keys; `decisions`
  from triage-notes.md (`{id, key, decision: comment|drop|ask, note, reason, file, line}`); `complete`.
- `comments`: drafts from review-comments.md (`{n, ids, file, line, body, posted}`; one not posted yet with
  `commit`, the one it goes up on, `behind` when the PR's head moved past it, and `gone` when that commit is no longer
  the PR's: section 31), `posted` keys, whether the PR moved past the reviewed commit.
- `followup`: rounds (`{n, at, commits, needs}`) and `points` from followup/ledger.json (`{id, body, file,
  line, raised, status: open|addressed|partly|pushed-back|reopened, history}`), and whether the author pushed
  since the last round.
- `pages`: test-report.html, followup/round-N.html when present (walkthrough.html until 0.5.3); `test` as for builds.
- `decisions`: triage decisions, discuss points (comment/ask/change), follow-up verdicts, newest wins.

### Actions and sessions

| Action | Engine |
|---|---|
| Start a review | `POST /api/reviews {repo, pr}`: worktree for the PR's branch, then `flow review <pr> --yes` detached |
| PRs waiting on you | `GET /api/reviews/waiting`: `gh pr list --search "review-requested:@me"` per repository the app knows |
| The inbox | `GET /api/reviews/inbox[?fresh=1][&after=<seq>&wait=<s>]`, `GET …/inbox/<owner>/<name>/<n>` (preview), `POST …/<n>/hide`, `POST …/<n>/start {machine?}` (below) |
| Triage decision | `flow decide <key> comment\|drop\|ask --note TEXT` on a review task writes triage-notes.md (under the lock) |
| Batch decisions | `flow decide --batch` with a JSON list (clear defects list, pick lists) |
| Finding thread | `flow thread <key> --turn` as for builds, with the triage-findings skill's rules |
| Edit a draft | `PUT /api/tasks/<t>/comments/<n> {body}` rewrites that draft in review-comments.md |
| Draft comments | `flow comments --draft-only` (new flag: drafts without the confirm-and-post prompt); Flow starts it by itself (below) |
| Post review | `flow comments --yes` (new flag: posts what is drafted, no prompt); one comment: `--only-draft IDS` (section 31) |
| Follow-up | `flow followup` detached; progress as events |

`flow comments` and `flow triage` stay interactive in the terminal; the new flags only skip prompts.

**Flow drafts, the person confirms.** Once triage is applied (every finding decided, those on Behaviour's Doesn't
work rows too; until then the card says that the comments wait for them, section 47), Flow starts drafting by itself
(the card's owner, section 43 "Work Flow starts once it is due", whether or not the card is open):
the Comments tab says "Drafting 3 comments… about 1 min left" over a progress bar (status `drafting`, the progress of
`flow comments --draft-only`, kept in its own `progress-drafting.json`), where the drafts then appear to read, edit, or
hold back. Nothing is posted until the person posts it (each draft's own Post since 0.4.1, section 31). When triage
changes after drafting, status marks the drafts whose decision changed or went (`drafts[].stale`) and Flow drafts
again only those: the drafts file keeps what each decision said when its draft was written (`sources`), so the others
stay as they are, with the person's edits, and a redrafted one keeps its place. The other reviewers' comments on the PR
changing still redrafts all. The top bar's Draft again is for a draft that did not finish (the Comments tab says so,
with Draft again beside it), and posting waits for it.

**Drafting reads as drafting from the decision that starts it (0.5.9).** The card asks for the drafting before it paints
the first frame that shows the drafts due, and from that frame the Next panel says "Drafting your comments." and the
Comments tab "Drafting 3 comments…": the request is drafting while it is on its way (its own entry), while the card's
owner starts the command (the place it keeps, a few seconds under load), while it waits behind another `flow comments`
(saved, its line in the list under the panel), and once the command holds the card, until the drafts are in
(shared/review.ts `drafting`, the one reading for the panel, the tab and Draft again). "Flow didn't finish drafting
your comments." and Draft again come only once nothing drafts and drafts are still due: the last drafting stopped or
failed, or its request did (its own line says why, with Try again). What is due is what the next drafting would
write: a raised point already on the PR (a comment by hand or by another reviewer, kept as `already_posted` in the
drafts file) is not left due, so a drafting that found nothing new leaves nothing to draft; it is due again only if
its decision changes.

**Drafts carry what the person settled in conversation (2026-12-17).** A person often talks a finding through before
or after deciding on it: in its own thread (the finding's Ask, `thread:<key>`) or in the card's chat. Drafting reads
those turns, for the findings it drafts only (lib/flowdraft.py `comment_conversations`, handed to the triage-findings
skill as `review-comments.conversations.json`, removed once the drafts are saved): each finding's thread, both sides in
order, its newest turns within about 6,000 characters (it says how many older turns it left out), and the card chat's
turns that name a drafted finding by its file, ID or title (three per finding, from any of the card's chats) plus the
main chat's last three, within about 6,000 characters for the batch. The skill lets what was settled there (the real
point, how serious it is, the agreed fix, a question instead of a claim) beat the finding's first wording, in the
reviewer's own voice: never "as discussed", never a quote, never Claude or Flow. When a finding's thread gets a new
turn after its draft was written, status marks the draft stale (`stale_reason: "conversation"`) and the card drafts it
again with the rest of what is due. The drafts file keeps what each thread held at drafting (`threads`: its session
and finished turns, read from the thread's small info file, so a status read stays cheap and starts nothing) and what
Flow wrote for each draft (`drafted`, a hash of the body). A draft whose body differs from that (edited in the app, in
the terminal editor, by a revision the person asked for, in the file, or written by the person) is never drafted again
because a conversation went on; a changed decision, or `--redraft`, still redrafts it as before. Each stale draft has a
`stale_key` (what it is stale against), so a draft that goes stale again after a redraft is drafted again by itself,
and one whose redraft failed waits for Draft again. The Comments tab says why: "You said more about it since" on the
draft, and "Only the drafts whose findings you said more about since." while it redrafts. The person's own note on a
decision (Add a note, section 32) counts the same way: it reaches the drafting with the decision (`said`), the draft
follows it, and a changed note makes only that draft due again, unless the person edited it.

**Comments never wait for the test pass (2026-12-16).** Drafting, editing and posting the comments are text only, so
they run beside a test pass or anything else running on the card: `flow comments` holds its own conversation
(`conversation:comments`, section 43), never the code or the app, and a second `flow comments` waits for the first. Each state save merges what the other process wrote, field by field inside `review` too,
so a test pass or a round saving its part keeps what was posted while it ran. While both run, the card's `working` is
the test pass's and the Next panel says "Testing, and drafting your comments"; once the drafts are in, it says
"Testing. 3 drafted comments to look at." with **Read them** and Stop (until 0.4.1: Post review (3)). They never wait
for the review itself or a follow-up round either (until 0.5.11 they did): each comment goes up on the commit its
finding was found on (section 31).

**Whose code Flow runs: trusted authors only.** Flow runs a PR's code (the test pass, its app in a
slot, Try it, setting up how it runs) only when GitHub lists the PR's author as the repository's owner, a member or a
collaborator (`author_association`; every PR on a card across repositories counts). Anyone else's PR, or one whose
author GitHub cannot say, is reviewed by reading the code: its test pass is skipped as `untrusted_author`, the Next
panel says why in one line ("priya isn't a member of this repository, so Flow hasn't run their code"), and the top
of Behaviour has the one button, Run their code (`flow review --run-code`, the `run-code` action). Try it stays in the
top bar, saying "Not allowed yet", and the pane it opens says why and offers the same Run their code (section 26). The
person allows it once for that PR: the test pass runs then, and after each later push of the author's by itself. Until then its reviews only
read (Claude under permission rules, Codex without the config.toml that would trust the PR's own); a trusted PR's keep
every tool they use. `run_code` in the status says which (lib/flowtrust.py). Build cards are unchanged.

*Who counts as a member.* A PR's `author_association` leaves out a member who keeps their membership of the
organisation private, so an author it does not list as one of the repository's own is also looked up in the
organisation itself (`orgs/<org>/members/<login>`, bin/flow `org_member`), which answers for private members when
the person signed in to `gh` is a member too. Someone outside the organisation is only ever told about public
members, so for them a private membership cannot be known and the author stays unconfirmed, with Run their code.
Every command that reads the PR keeps the answer on the card (`note_pr`): a follow-up round judges the author as
GitHub lists them when it starts, never by what the first review saw.

*Run their code does only what was left out.* On a card already reviewed it is not a review (bin/flow
`run_their_code`): the approval is recorded at once, whatever runs on the card (the action holds nothing as it
starts), and then only the end-to-end pass runs, on the code as reviewed, and what is written from its results is
updated (the walkthrough's Feel part and the pass it links). No review, no check of findings and no other part of the
walkthrough runs again. While a review or a follow-up round on the card still has its end-to-end pass ahead of it,
that command runs the pass when it gets there (`queue_pass`, `pass_trust`, `allow_code`), and nothing is queued
behind it. Where a review is owed for another reason, it says so and leaves starting it to the person.

*What a follow-up round owes.* A round reviews the commits since the code the card's reviews were current for
(`review.current`: the commit, and the lanes current for it). When it ends, each of those lanes whose review of the
new commits finished, or was not relevant to them, is current for the round's head (`covered` on the card's stage,
`round_covers`), so a later `flow review` or Run their code has nothing to redo. A lane that was already behind, or
whose review of the round did not finish, stays owed. The round says as it starts when it will not run the author's
code (the same stop, with Run their code), not after its reviews.

### The inbox: every PR waiting on you

Every PR assigned to the person shows up on the Review board by itself, so nobody adds them one by one. No worktree
is made until the person starts work on one.

- **What is in it.** Every open PR on GitHub (not only the repositories the app knows) where your review is asked,
  directly or through a team, or that is assigned to you. Flow home reads it with one GraphQL query through `gh`
  (`lib/flowinbox.py`); nothing is cloned, fetched or checked out, and nothing is written to GitHub. The answer is
  kept and asked again every 3 minutes in the background. Shapes: `docs/shapes-review-inbox.md`.
- **The board.** "Waiting for you" is the Review board's first column. A tile shows the repository and number, the
  title, who opened it and why it is yours ("asked you", "asked Frontend", "assigned to you"), its size, its
  checks, how long it has waited, and "Re-requested" when you reviewed it before the author's last push and were
  asked again. The sidebar's Review count is the reviews whose tiles say Needs you (the Your turn column, less one
  with work under way on it; shared/stages.ts `waitsOnYou`) plus these (`whatNeedsYou`, section 48). A new PR shows without the board
  polling GitHub: the app's request waits on flow home (`?after=<seq>&wait=50`), which answers when one arrives.
- **The preview.** A tile opens a light preview in the card frame, read from GitHub only. Nothing is read with AI
  until the person asks, so no tokens are spent on a PR they may not take on: the
  preview opens on one quiet **Read what it changes** button. Clicked, it becomes **What it
  changes**, marked "From the diff, before the review. Not checked against the code" so it is not taken for the
  walkthrough or for anything checked (section 19, "Verified, on every item"): two to four plain
  sentences on what the PR changes in behaviour, then what it changes underneath (Database, API, Config and env,
  Permissions, Dependencies), each one "None" when untouched. One read before shows at once. Then the description, the areas of code it touches
  (files grouped two folders deep, most changed first) with the files behind "Files (n)", the checks, the reviewers
  and how much has been said. One clear **Start review** (Enter starts it too) and **Not for me**.
- **The glance** behind What it changes is a cheap, read-only Claude run (`skills/glance-pr`, `claude_models`
  `glance-pr`: Sonnet at low effort) on the description and the diff, which flow reads through `gh api` (the diff
  media type, 200 KB at most; never a clone). Flow finds the underneath areas itself from the paths and lines
  (migrations, route definitions, environment variables, permission checks, dependency manifests) and the skill
  corrects and words them. It is kept per head commit and made only when the person asks (`GET .../glance?start=1`;
  without `start` the route gives one already made, or `none`). Nothing is glanced ahead in the background. A tile
  whose PR was read shows **DB** or **API** when it changes the database or the API.
- **Start review** makes the card as New review does (`start_review`), cloning the repository into the clones folder
  first when it is not on this Mac, as New card does; with other machines it runs where placement picks (Runs on:
  Auto). The tile says "Starting review" until the card exists, then the card takes its place and the PR leaves the
  column.
- **Not for me** hides the PR on this Mac only; it comes back when your review is asked again after that.
- **Leaving.** A PR leaves when it is closed or merged, when you are no longer asked or assigned, or when its card
  exists (on any machine).
- **Signed out.** One quiet line in the column, "Sign in to GitHub to see the PRs waiting for you", with `gh auth
  login` to copy. An organization whose single sign-on gh has not passed is named with a link to sign in there (no
  command can do it); its PRs still show with their titles, marked "Needs single sign-on", and the rest shows as
  usual. The column shows these lines even with no review cards yet. Flow never signs in for you.
- **Several machines.** The inbox is per person, so the boards show this Mac's once however many machines they merge.
- **PRs you reviewed before.** A PR you reviewed whose author has since pushed new commits stays in the inbox.
  Once you submit a review GitHub drops your
  review request, so `review-requested:@me` loses the PR. The query also searches `reviewed-by:@me -author:@me` (50
  at most) and decides whose turn each PR is: **yours** when your review is asked, when it is assigned and you have
  never reviewed it, or when the author pushed since your latest review (the commits after the one you reviewed, or,
  after a force-push, those committed since you submitted); else **the author's**. Yours shows in Waiting for you with
  "2 new commits since your review" and why ("you asked for changes", "you approved", "you commented", "you started a
  review" for one never submitted), aged from the push; the author's shows in Waiting on author beside the review
  cards there, and does not count in the sidebar. A push brings back a PR hidden with Not for me,
  and moves `seq` as a new PR does. A review card already follows its own PR (`round`).
- **An organization that hides its PRs (single sign-on).** When gh's token is not allowed into an organization that
  uses SAML single sign-on, GitHub's search answers as usual (200, no `X-GitHub-SSO` header) and only leaves that
  organization's private PRs out, so the board cannot tell they are missing. Flow asks each of your organizations
  directly (`gh api -i orgs/<org>/repos`, whose 403 carries `X-GitHub-SSO: required; url=...`; open ones are asked
  again after 30 minutes, closed ones at every refresh) and shows **one banner over the Review board**: "Acme
  hides its pull requests from Flow until you allow it." with **Authorize**, GitHub's own page for this token, opened
  in the browser. Coming back to Flow asks GitHub again. A PR search still lists keeps its tile note.

### Engine work items

| # | Item | Done when |
|---|---|---|
| R1 | review view in `flow status --json` (phase, pr, findings with kind/groups, triage, comments, followup, pages, decisions) | snapshot matches a stand-in review at each phase; tests |
| R2 | `flow decide` for triage (single and batch), comment draft edits, `comments --draft-only` / `--yes`, review endpoints in the service | a review goes from triage to posted comments without a TTY; tests |
| A6 | Review board and card: start from link or waiting list, triage groups, threads, ready to read, comments editor, Post review, follow-up statuses | on fixtures, then the real service |

## 7. The PR, one click away

Whenever a task has a GitHub PR (opened by `flow finish`/`flow pr`, by hand, or the PR under review), the
app shows it and opens it on a click.

- Engine: `flow status --json` and every `/api/tasks` summary carry `pr: {url, number, title, state:
  open|draft|merged|closed, source: flow|github}`. For a build task without `stages.pr`, the service looks up
  the branch's PR with `gh pr view <branch> --json url,number,title,state,isDraft` (per worktree, so the right
  repository), caches it with a timestamp in the service's cache (not state.json), refreshes it every few
  minutes and on demand, and treats "no PR" as a cached answer too. `flow status --json` itself stays
  offline: it reports `stages.pr` and the cached lookup when one exists.
- Review tasks: `pr` from `state.review.pr`; posted comments carry their GitHub URL (`html_url` from the
  posted review, or the thread URL), follow-up points their thread URL, findings a link to the PR's code at
  `file:line` (the same links the walkthrough builds).
- App: a PR chip (`#123`, state color, external-link mark) on board tiles and in the card header; clicking
  opens it in the default browser through the main process, which only opens `https://github.com/` URLs.
  Posted comments, follow-up points and findings link out the same way.

## 8. As built (bb0cc9f): where the engine differs from sections 1 to 7

Read this before trusting the shapes above. The engine track's report, 2026-12-12.

- **`pr`** is `{url, number, title, state, source, checked, head_sha}` in `flow status --json` and every
  `/api/tasks` summary (summaries used to give a bare URL). Reviews add `author, owner, repo, base, head`.
  The service's GitHub lookup is cached in `<task>/.pr.json` for 5 minutes (including "no PR");
  `flow status --json` reads that cache and never goes online. `POST …/pr/refresh` forces it.
- **`/api/tasks`** lists every task kind and adds `stages: [{name, status}]`, `progress: {done, total}`.
- **Build status** adds `slot: {number, url, running}` (from `flow stack ls`, never starts a slot).
- **Fix decisions are pending changes.** `flow decide <key> fix` keeps the finding open (finish still waits)
  until a discussion turn makes it. New stop `fixes_pending` (action discuss); open findings add `thread`
  and `pending_fix`; decisions can carry `pending: true`. App-run fix checks never open a terminal; leftovers
  go to `state.fix_check_report` and the stream's `done` line. The app's end-session button says **Done**.
- **Review status:** `triage.groups` is `[{name, keys}]` (judgment, defect, cleanup, unsure; defect adds
  `by_likelihood`), plus `started`, `undecided`; triage decisions carry `key`, `verdict`. `comments` is
  `{drafts: [{n, ids, file, line, body, posted, url, link, stale, stale_reason?, stale_key?}], posted: [...],
  posted_keys, to_draft}` (`stale_reason` is `decision | conversation`; both only on a stale draft).
  `followup.rounds` is `[{n, at, from, to, needs}]`; points have `thread_url` (always null for now) and
  `link`; followup has `author_pushed`. `pages` is `[{name, href}]`. `findings` is `{open, folded, stale,
  error}`. Phase `ready_to_read` covers both "triage not started" and "nothing to post". Review stops:
  `review_failed` (with `reviews: [{lane, name, line, cause, says, log}]`, section 24; a build has it too, with
  action `run`), `test_needs_you`. Whether the PR moved past what the review has read is `followup.new_commits`
  alone (section 31).
- **Review decisions:** `flow decide <key> comment|drop|ask` writes `triage-notes.md` under the triage lock
  and marks triage done when every finding is decided. `flow thread <key>` on a review offers Comment, Ask,
  Drop and runs with editing tools disabled.
- **API additions:** `POST /api/reviews {repo, pr}` → 202 with `worktree` (match the task by worktree in
  `/api/tasks`; the name is known only after checkout); `GET /api/reviews/waiting`; `POST …/decisions`
  (single or `{batch}`); `PUT …/comments/<n>`; `POST …/comments/post {drafts}` (one comment, section 31); actions
  `draft-comments`, `post-comments`, `followup`;
  `GET/POST /api/browser`; `GET …/diff`. Streams end in `exit {code, error, log}`; `POST /api/cards` streams
  `card_created` … `card_ready {task}`.
- **CLI additions:** `flow decide` (visible); `flow plan|discuss --turn|--done`, `flow thread`,
  `flow diff --json` (hidden); `flow comments --draft-only|--yes|--set N --body-file F`; env `FLOW_APP_TASK`,
  `FLOW_BROWSER`, `FLOW_CDP_ENDPOINT`. Transcripts: `conversations/<kind>-<session>.jsonl`.
- **Stand-in media:** the fake agent writes real PNG screenshots; `FAKE_REAL_MEDIA=1` adds a 2-second webm.
- **Open:** follow-up points lack their GitHub thread link (the ledger must save the matched thread); PR
  lookup refreshes only on request when the cache is stale (no timer); `flow home stop` leaves the agent
  browser running.

## 9. Setting up a Mac in the app

Everything `setup-machine.sh`, `install.sh`, the sign-ins and `flow doctor` do happens in
the app, easily and plainly. The app opens on a **Set up this Mac** screen whenever flow is missing or a required check is
not green (never on demo data: demo data is a developer flag, `FLOW_APP_DEMO=1`, and the e2e tests), and returns to it from the Machine screen. Each step shows what it is, why flow needs it, and one
button; output streams under a "Details" disclosure, never as the main view. The only prompts not drawn by
the app are Apple's own (the Command Line Tools installer, the admin password dialog).

Another machine sets itself up from the same definition, over SSH (section 13).

**On Linux** the app sets up the computer it runs on as it does another Linux machine, in its own words: **Set up
this computer**. Step 0 is the system's own packages (git, python3, curl and the rest, from apt or dnf:
`setup-machine.sh --only packages`), named and counted ("Installs ffmpeg."), or, on a system Flow cannot set up, one
line saying why. Tools come from `setup-machine.sh`'s Linux steps (no Homebrew); containers are Docker Engine,
installed and started with systemd, and the person joins the docker group, with the socket's access list letting
them in until their next login. sudo asks through the desktop's own password dialog (`resources/askpass-linux.sh`:
zenity, kdialog or an ssh-askpass), so the password goes from the dialog to sudo and never through the app. Without a
terminal sudo keeps no time stamp between commands, so a step that runs several asks more than once. Everywhere the
app says "This Mac" it says "This computer", "Terminal" becomes "a terminal", and ⌘ becomes Ctrl (shared/platform.ts).

### Order (each step can be skipped once green; the app re-runs doctor after each)

| # | Step | How the app does it |
|---|---|---|
| 0 | Command Line Tools (git, python3; on a bare Mac `/usr/bin/python3` is only a stub) | `xcode-select -p`; if missing, `xcode-select --install` (Apple's dialog), poll until present. Runs in the app's main process: flow cannot run yet. |
| 1 | Flow itself | **Bundled in the app.** Flow is never a separate download, and there is no setup step. Flow.app carries the engine (`bin/`, `lib/`, `skills/`, `scripts/`, `shared/`, `hooks/`, `browser/`, `install.sh`, `config.defaults.json`, `config.example.json`) in `Contents/Resources/flow`, at the commit the app was built from. On launch the app copies it to `~/Library/Application Support/Flow/engine/<commit>` when that copy is missing (the bundle is read-only and may move) and runs that copy. The engine there has a `.bundled` marker: `flow update`/autoupdate say "updated with the app", doctor's update checks pass. The terminal `flow` and skills: "Finish installing Flow" links them to that copy, unless `~/bin/flow` already links to a git checkout (a developer Mac, or Flow installed from git before the app), which it leaves alone and says so. On launch the app links them again by itself (`install.sh`) when `~/bin/flow` is missing, leads nowhere, or leads into any other copy of Flow that is not a git checkout (an earlier build's copy after an update, one Set up sent from another Mac), or when a skill of its copy is missing or another copy's; a file on `~/bin/flow` that is not a link is left alone. Doctor run from the app's copy counts the person's own checkout, with its skills linked, as fine (`flowops.own_copy`), so This Mac's page and placement read it the same way. Linked means Flow is connected in that tool, not that every skill of today's version is: ones a copy gained since are Flow's upkeep, so they are no step to do and hold no work back. Where that is the person's checkout, the app links them on launch (`engine.ts` `linkNewSkills`): only names with nothing there, never `~/bin/flow`. Agents Flow starts read each skill from the engine's own folder, so no run waits on a link. flow home is started with the PATH This Mac's doctor checks (`~/bin` first), and keeps its doctor and machines answers only while Flow's links stay the same (`flowapi.install_stamp`), so a relink shows in the Runs on menu at once. |
| 2 | Tools (Homebrew, Node, gh, ffmpeg, tmux, rsync, Codex CLI, Claude Code, Playwright ffmpeg) | `setup-machine.sh --only <step> --json` per missing item (S2). Homebrew needs an admin password: run with `NONINTERACTIVE=1` and `SUDO_ASKPASS` set to a helper the app ships that shows macOS's own password dialog (`osascript … with hidden answer`); the password never reaches the app's renderer or disk. |
| 3 | Link flow | `install.sh` (same links as the CLI path; no change to what it links). |
| 4 | Containers | If Docker Desktop or OrbStack is installed, start it (`open -a …`) and wait for `docker info`. If neither, offer OrbStack (flow's recommendation on a Mac) and install it. Never switch an existing runtime without asking. |
| 5 | GitHub | `gh auth login --web -h github.com -p https`: parse the one-time code from its output, show it large with Copy, open github.com/login/device with `shell.openExternal`, wait for exit. |
| 6 | Codex, Claude | `codex login` (browser hand-off, local callback). Claude Code: verify a non-interactive login exists (`claude auth login` or `claude setup-token`); if it needs a TTY, the app runs it in a pty and shows only the URL and code. To verify in A7. |
| 7 | Git identity | A form (name, email), prefilled from `gh api user` once signed in; writes `git config --global`. |
| 8 | Settings and the rest | Remaining doctor items with a machine fix get a button (S1); the rest show doctor's message and fix text. The private folder: "Start with defaults" (creates it from `config.example.json`) or "Copy from another machine" (later, needs remote hosts). |

Done when `flow doctor --json` has no `fail` and no `warn` in the required areas (tools, install, docker,
GitHub/Claude/Codex sign-ins); warnings elsewhere stay visible on the Machine screen but do not block.

**Which Python runs flow** (2026-12-17). Flow runs on Python 3.8 or newer (bin/flow `MIN_PYTHON`). The app starts flow
as `<python> <engine>/lib/flowboot.py <engine>/bin/flow`, so the script's first line does not choose the Python: the
first `python3` on the login PATH would, and a version manager's older one there ran flow on a Python it does not run
on. lib/flowboot.py runs bin/flow from its compiled code kept in `~/.cache/flow/boot`, so a flow command no longer
spends most of a second compiling bin/flow before it starts; flow starts itself the same way (bin/flow `FLOW_CMD`). The app tries, in order,
the shell's `python3`, `/usr/bin/python3` (on a Mac only with the Command Line Tools there, since before them it is
Apple's installer stub), then `python3.14` down to `python3.8` on PATH, and runs flow with the first one new enough,
kept until Check again (src/main/python.ts). Flow runs everything it starts with that same Python. With none new
enough, nothing runs flow: the app's message says which Python it found and what flow needs, and This Mac's page and
setup show it on the Python row ("Python 3.7.9 is too old. Flow needs Python 3.8 or newer."). bin/flow itself refuses an
older Python in one line naming the one it found (`doctor --json` answers with that as its one failing check, so
another machine's setup, which runs flow there by its first line, shows the same row), and doctor names the Python
in use on the row ("Python 3.9.6 runs Flow.").

### Engine work

- **S1 doctor items as data.** Each item gains a stable `id` (e.g. `tool.codex`, `signin.gh`, `git.identity`,
  `docker.running`, `install.link`, `settings.folder`) and, where a machine fix exists, `action:
  {kind: install|signin|command|form|open, step?, argv?}`. Text output unchanged. `flow doctor --json
  --offline` stays fast (no fetch) for the app's re-checks. Add a `required` flag per item.
- **S2 setup-machine.sh for a program to drive.** `--only <step>` (repeatable) and `--json` (one line per
  step: `{step, state: ok|add|done|failed, message}`), `NONINTERACTIVE=1` respected for Homebrew, sudo via
  `SUDO_ASKPASS` when set. Plain runs print exactly as today; `--dry-run` unchanged. Tests run it with
  `--dry-run --json` and stand-in `brew`/`npm`.
- Both keep the CLI path free of Node and keep `install.sh`'s links as they are.

### App work

- **A7 Set up this Mac.** The screen above, driven from the main process (no service needed: the service is
  flow, which may not exist yet), with a `SetupRunner` that spawns steps, streams lines, and re-runs doctor.
  Askpass helper bundled in the app's resources. Tests: unit tests with a fake doctor JSON per state, and an
  e2e that walks the screen with stand-in commands on PATH (`xcode-select`, `brew`, `gh`, `codex`, `claude`,
  `docker`) from a throwaway HOME. A real Mac is the final proof.

## 10. Look and feel

The app must feel smooth, deliberate and professional: polished and native-feeling, calm, dense and monochrome. Its
design language is the common shadcn/Tailwind one.

- **Stack:** Tailwind CSS v4 and shadcn-style components (Radix primitives, copied into `app/src/renderer`),
  lucide icons, the Geist font bundled with the app (SIL OFL; no network fonts). One set of tokens in CSS
  variables; every screen uses components, not one-off CSS.
- **Tokens (dark):** background `#0a0a0a`, sidebar and cards `#171717`, muted `#262626`, text `#f0f0f0`,
  muted text `#acacac`, borders white at 7% (`#ffffff12`), ring `#737373`, radius 10px.
  **Light:** background `#fff`, text `#0a0a0a`, sidebar `#fafafa`, borders black at 8%. Follow the system
  theme.
- **Colour is for state only.** Primary buttons are monochrome (near-white on dark, near-black on light).
  Colour appears only as small dots and badges: needs you (amber), running (blue), ready (green), failed (red).
  No blue slabs, no coloured card borders, no dashed boxes.
- **Density:** 13px body, 12px secondary, 11px labels; 15–16px page titles; 32px rows; 8/12/16 spacing.
- **Window:** `titleBarStyle: hiddenInset`; traffic lights sit in the sidebar; a 40px draggable top bar holds
  the page title and its actions. No native title strip.
- **Sidebar:** icon + label rows (Build, Review), counts as small muted numbers, **This Mac** at the bottom
  like a settings entry with a status dot when something needs doing. No separate setup page.
- **The sidebar can be hidden** (0.4.3) for more room: the toggle at the end of its top strip, ⌘\ (Ctrl+\ on Linux,
  handed back by the browser pane like Flow's other keys) and ⌘K's Hide the sidebar / Show the sidebar. Hidden, the
  top bar starts with the button that shows it again, past the traffic lights on a Mac; while a card or review needs
  the person (the sidebar's Build and Review counts), that button carries an amber dot, so nothing waiting is hidden
  with it. The choice is kept in the page's storage (`flow.sidebar.hidden`, in the app's user data, as the terminal
  panel's height is), so it holds across restarts. `sidebar.spec.mts`; `docs/ux/sidebar-hidden-*.png`.
- **Columns: any of them can be made wider or narrower**, whatever the window's width: the sidebar, the list of chats
  (section 37), a change's files (section 27), a replay's steps (section 41), the Ask panel pinned to the side
  (section 19), the browser pane (section 16) and a slide-over sheet; and the terminals panel (section 39) taller or
  shorter. All have the one handle (`ui/column.tsx` `SizeHandle`), on the edge that faces what is beside them: a line
  that lights up under the pointer, dragged, moved 32 px by ← and → when in focus (the terminals panel's, along its top,
  by ↑ and ↓), and put back by a double-click ("Drag to resize, double-click to reset"). A click alone changes nothing.
  From the press on, a cover over the window takes the pointer, since a page in the pane, beside the handle or above it,
  would swallow it; and the handle never drags the window (`no-drag`), as the sidebar around it does.
  `shared/columns.ts` has each column's start, its least and its most, and the room it leaves what is beside it: the
  sidebar starts at 220 px (180 to 400), the list of chats at about a quarter of the page (180 to 480, a chat keeps
  440), a change's files at 300 (180 to 640), a replay's steps at 208 (144 to 480), the pinned Ask panel at 40% of the
  card (320 to 640). The width is kept as the person chose it (`flow.column.<id>`, across restarts): a smaller window
  shows the column narrower, and a wider one brings it back. Storage that can't be used breaks none of it: the choice
  then holds for that window (`ui/stored.ts`, which keeps what is hidden too). A slide-over never goes over a sidebar
  dragged wide, and always leaves some of the page beside it. **A new column with a line down its side is a `Column`**:
  `tests/unit/columns.test.ts` fails on one drawn at a fixed width and on a second handle, for a width or a height, and
  `tests/e2e/columns.spec.mts` looks at every page for one with no handle. Shots: `docs/ux/columns-files-*.png` (a
  change's files, dragged wide) and `columns-ask-*.png` (the pinned Ask panel, the page moved over).
- **⌘K is on screen.** The sidebar starts, above Build, with a quiet search field: a search icon, "Search", and the
  shortcut on the right (⌘K, Ctrl+K on Linux). It is a button, not an input: clicking it opens the same palette the
  shortcut does (App.tsx `openPalette`), where the typing happens. With the sidebar hidden it is just its icon in the
  top bar, beside the button that shows the sidebar, its tooltip naming the shortcut. `sidebar.spec.mts`.
- **This Mac is one page.** Before setup is done, its body *is* the setup checklist (steps inline, the current
  one expanded); after, the same page shows the grouped checks, folded when fine. Header: one status line and
  "Check again".
- **Copy:** labels and placeholders say plainly what goes in the field ("Describe the
  change", "Search repositories or paste a GitHub link"). No chatty or clever phrasing ("say it the way you would
  to a colleague"), no jokes, no second-person coaching. A placeholder is a hint, never the only label. Everything
  else Flow writes for people follows the same base, `skills/writing-rules.md` (2026-12-13): short sentences with one
  fact each, the active voice, one word per thing from its glossary, and numbers and names as the screen shows them.
  A behaviour (a row of What it does) is one sentence saying who does what and what happens, never a "Screen v2,
  role:" label in front of a fragment or a message from the screen alone; the writing check flags both (2026-12-17).
  **Every line a reviewer reads stands alone** (issue 46, the rules' "Lines that stand alone"): a behaviour, its
  before and now, a test's name, its checks and what it saw make sense to someone who has read neither the code, the
  plan nor the ticket. They name the subject, say what happens, explain a setting the first time, give numbers their
  unit and meaning, and use no formulas or test shorthand ("now+1h", "6 ticks", "min(10s, interval)"). Every writer
  of such lines points at the rule: walkthrough-doc, implement-plan's test report, plan-task, draft-record,
  draft-scenario, link-behaviours, and the findings' writers. The writing check's `context` kind flags formulas,
  test shorthand, "10s", a long time in seconds ("3600.0 s") and a plain-text line that is only "Nothing" or "No
  output", so the writers' one revision pass fixes them; the walkthrough's check reports such a line as wrong.
  A row's label (the record's `where`, or a short "<label>: " lead-in an older record has) shows as a small muted tag
  before the sentence, in What it does, its facets, the rows around it and a screen's parts (`shared/rowlabel.ts`).
  **A row's title says what changes** (2026-12-17, the rules' "Titles that say what changes"): rows are read
  collapsed, so a title says who, what changes for them and what they notice ("If you set a long sync interval like
  6 hours, the app now also syncs when an order is due, not hours later"), never only who ("Someone who picks their
  own sync interval"). A case for existing users carries its title as its own `statement` in the walkthrough's
  block, apart from its `situation` (who); its before and after explain a setting the first time, say what the
  person notices rather than what the code schedules or calls, and say why an example value shows the difference.
  The record keeps both (`statement`, the title; `situation`, who, shown under Affects). A row from a walkthrough
  before titles, and a record kept before (no `situation`), are titled "<who>: <what they get now>" by
  `lib/flowrecord.py existing_title` and `shared/record.ts existingTitle`, so they too say what changes; a short who
  reads as the row's tag. The writing check flags a `statement` that names only who (`label`), a case for existing
  users with no title or one that says nothing changes, and such a case's before or after about what the code
  schedules or calls (`context`); the flags ride along with the part's one revision pass, and the walkthrough's
  check reports such lines as wrong. A skill change rewrites the parts it is about on the next `flow doc`
  (`doc_skill_sig`, which leaves out the skill's frontmatter: a reworded description rewrites nothing), so a card's
  open walkthrough gets the titles then.
- **Motion:** 120–160ms ease-out on hover, expand and panel changes; skeletons, not "Loading…" text; no layout
  jumps when data arrives.
- **No hover-only controls.** Every icon, row action, copy button and mark is always
  visible. Until hover or focus it is quiet: muted text, or about 55% opacity. Hover and focus make it full
  strength. Never hide a control with `opacity-0`, `invisible` or `hidden` until `:hover`: a person cannot find
  what they cannot see, and the hidden control leaves a blank gap.
- **Nothing persistent covers content (2026-12-13, after the dock chips once pinned at the page's foot hid what was
  under them).** What stays on screen without being asked for sits beside the page, never over it:
  the top bar, the sidebar, a pinned panel that moves the page over, the dock of minimized conversations along the
  window's foot (0.5.8: a row the page makes room for, section 19). An overlay the person opens on purpose (the
  floating Ask panel, a slide-over sheet, the highlight's Ask pill, a menu) may sit over the page when one step
  dismisses it: Esc, a click outside or its close button, with focus back where it was.
- **Done means:** every screen checked in light and dark at 1100px and 1440px, keyboard focus visible, nothing
  overflows, and the e2e visual checks pass.

## 11. Start a card from a ticket: connections

A common way to start work: paste a ticket, get a worktree and a planning session. The app does the
same, and **not only for Linear**: another tracker may come later, and some teams use none. So tickets come from **connections**, Linear is the first one, and a card never needs one (a plain
description stays a first-class way to start).

What already works: `POST /api/cards` makes the branch and worktree (`<repo parent>/<repo>-worktrees/<branch>`).
What doesn't: a pasted ticket becomes a slug branch (`eng-123`, `https-linear-app-...`), the card is titled
with the raw ID, and the ticket text reaches Claude only if Claude happens to have that tracker's tools.

- **L1 (engine): ticket sources behind one interface.** `lib/flowtickets.py` defines a source:
  `name`, `matches(text)` (ID or URL patterns), `fetch(ref)` → a normalised ticket
  `{source, id, key, title, body, url, branch, state, team, assignee, labels}`, `connected()`,
  `connect(credentials)`. Sources register in one list; **Linear** is the first (`lib/flowtickets_linear.py`,
  stdlib urllib, GraphQL). Credentials live in the private folder, one file per source
  (`~/.config/flow/connections/<source>.json`, mode 600), never in the app, logs, URLs or argv.
  CLI: `flow ticket <ref> [--json]` (any source), `flow connections [--json]` (each source: connected,
  account). `flow plan <ref>` and the app's first turn resolve a ref through whichever source matches, write
  `ticket.md` and put it in the planning prompt; no match, no connection or a failed fetch → exactly today's
  behaviour. Doctor: one optional item per source, `connection.<source>`. Service: `GET /api/connections`,
  `POST /api/connections/<source>` (connect: `{key}`), `DELETE` (disconnect),
  `GET /api/tickets?ref=...`, and `POST /api/cards {repo, ticket}` (branch = the source's branch name, else
  `<key lowercased>-<title slug>`; card title = ticket title; `ticket: {source, key, title, url, state}` in
  status). Tests: a stand-in Linear server (`FLOW_LINEAR_API`) and a stand-in second source in the tests
  only, to prove nothing is Linear-specific outside its module.
- **Connecting: paste an API key.** Everything stays on the machine, so a pasted key is enough.
  Connect opens a small field with a link to where the source's key lives; the service validates it (a
  "who am I" call), stores it, and This Mac shows the connected account. No OAuth in milestone 1.
- **A10 (app).** This Mac gets a **Connections** group listing every source the engine reports (Linear today),
  each with Connect (paste a key) / Disconnect and the connected account. New card has one input: paste a ticket from any
  connected source, or write a description; a recognised ticket shows its title, state and team and the branch
  Flow will use. Cards show the ticket key as a chip opening the ticket (only that source's https host). A ticket
  link Flow could not read (its source not connected, or the fetch failed) titles the card from the link's last
  part until the plan has a title: ".../issue/ABC-123/close-the-remaining-gaps" is "Close the remaining gaps
  (ABC-123)", never the whole URL (lib/flowtickets.py `link_title`).
  Nothing in the app names Linear outside the list the engine returns, apart from its icon.

## 12. The chat

Every conversation in the app (plan, discuss, finding threads, review triage threads) is one chat view, and
it should feel like a polished native chat, not a log. Built from **AI Elements** (Vercel, Apache-2.0,
shadcn/Tailwind components copied into `app/src/renderer`, restyled to section 10), with Flow's own adapter.
Flow stays the owner of sessions; the chat only draws them and sends turns. Agent-agnostic by design (one
normalised message model), so a Codex thread can use it later; no Codex chat in milestone 1.

### Engine (E8)

- **Attachments.** `POST /api/tasks/<t>/attachments` (raw bytes, `X-Filename`) stores the file under
  `<task>/attachments/<time>-<name>` and returns `{id, name, kind: image|file, size, path}` (`path`: where it was
  kept on that machine, absolute, since API level 29, for a terminal there; `X-Flow-Any-Kind: 1` keeps a file of any
  kind, for a terminal's paste: section 39, "Pictures and files"). Turn bodies
  (`…/sessions/<kind>/turn`, `…/threads/<key>/turn`) take `attachments: [id]`; CLI `--attach FILE`
  (repeatable). Images (png, jpeg, gif, webp, ≤ 5 MB) go to Claude as **image content blocks** in a
  stream-json user message (`--input-format stream-json`), so Claude sees them directly; other files are
  named by path in the text. The transcript records each message's attachments so the app can show them
  again. Refuse oversized or unknown files with a clear reason.
- **Stop.** `POST …/sessions/<kind>/stop` (and threads) interrupts the running turn; the stream ends with
  `exit {code, stopped: true}`; the session survives and the next turn resumes it. The guard and locks are
  released cleanly.
- **Full events.** The turn stream passes through text deltas, thinking, every `tool_use` with its name and
  input, every `tool_result` (ok/error), and the result's duration and usage, unchanged, so the app can fold
  and describe tool work.

### App (A11)

- **Composer:** grows with its text; Enter sends, Shift+Enter is a new line; paste or drag images and files
  (thumbnails/chips with remove; images downscaled in the app to ≤ 1568 px long edge before upload); messages
  sent while Claude works are **queued** (shown as pending chips, sent in order when the turn ends, each
  removable); **Stop** while a turn runs (Esc too); disabled states that explain themselves in one line.
- **Transcript:** markdown with highlighted code; each turn's tool work folds into one row ("Worked for 12s ·
  read 4 files, ran 2 commands, edited 1 file") that opens to the calls, with edits as small diffs; thinking
  folded; a live status line while working ("Reading calc.js…"); copy on each message; time on hover; your
  attachments shown as thumbnails that open full size. Smart scroll: follows the stream unless you scrolled
  up, then a "Jump to latest" pill; a new turn always brings it to the latest. No layout jumps; streaming stays
  smooth on long transcripts.
- **A failed turn** says "Claude couldn't answer.", with **Try again** on the latest one (it sends the same message
  again) and **Details**, never the exit code and the log's path. Details says why in plain words ("Claude stopped
  before it finished.") and opens the turn's log, with Copy: read from the card's machine through
  `GET /api/tasks/<t>/files/logs/<name>.log` (the app's route only; the public page still serves no logs). Where the
  log cannot be read there (a repair's), it says where the log is. Once a later turn has answered, the failure is no
  longer shown.
- **Flow touches:** "Plan updated" chip opening the plan; finding keys, decision IDs and scenario IDs in the
  text become links to their panels; the end-session action is **Done**.
- **No ids in a reply.** Flow never names its own ids to the person (A4, Q2, T1, PLAN-3, SEC-2): every conversation's
  opening carries one rule, bin/flow `NO_IDS` (the plan from the app and the terminal, the discussion, the card's
  other chats, repository chats, every thread, Repair, stack set-up, triage, the walk, UI review, addressing
  comments), and the skills that talk to the person point at the writing rules' "Ids stay in Flow's files". The same
  rule says when something happened as how long ago, never a clock time from the machine Flow runs on. When a reply
  still names an id the card knows, the chat shows the thing's name there (shared/chatrefs.ts `chatRefs`, shared/chat.ts
  `linkIds`): a behaviour's short name, a question's, a scenario's, a plan review finding's or a finding's first
  words, the whole of it in the tooltip, in the reply's own font with the same dotted underline (`.flow-ref-name`).
  The id stays only in the link (`data-ref`), and a click opens its panel as before. A finding key's `@version` goes
  with it. A thread on the card, which is given no ids, takes the card's record's and opens them in the card's views
  (record/store.ts `usePublished`). The card's discussion points (D1) are named by their finding's title, else their
  summary, and the walkthrough's risks and points worth raising by their titles. Later turns carry only the person's
  words: the rule lives in the opening, and the app, which owns the words shown, is what guarantees no id reaches the
  person. Only a word shaped like an id is ever replaced (shared/chat.ts `isFlowId`: A4, D12, RK2, plan:Q2, raise:1),
  never a bare number or an ordinary word ("Paragraph 1 of answer 2" stays as written). An id the card does not
  know, in a reply, reads as what it is (shared/display.ts `nameIds`): "a decision", "a risk", "a point worth raising",
  "another finding", "a question", "a test", "an earlier point"; a code span, a code block, a link's target and the
  person's own messages stay as written. Copying a reply copies what is shown. The e2e guard (engine-words.spec.mts)
  walks a demo conversation whose reply names ids in a table and a sentence.
- **No internal names anywhere** (2026-12-18: "T2 means nothing to me as a user"). Beyond ids, no surface shows a
  decision's subject (`rec:1`, `review_fix_loop:F2`), a stage or source key (`plan_review`), Flow's own files
  (`plan.md`), a skill, model id (outside Settings' model field, where it is the value the person picks), `flow`
  command or environment variable. Things are named by their titles, never their ids: shared/display.ts `nameOf`
  (a test with no name is "A test"); engine lines the app shows (Flow's chat notes, a stop's error, a refused action's
  toast) go through `engineLine`; a stop's `label` from the engine is its items' titles, or its detail only when that
  says something plainly (lib/flowwriting.py `says_plainly`), else the app shows its title. `ENGINE_PATTERNS` lists
  every kind; tests/e2e/engine-words.spec.mts walks every card on both boards, every tab, with the progress, the Next
  panel and Behaviour's rows open, and fails on any of them in visible text, tooltips or labels.
- **One component** for plan, discuss, finding threads and review threads.
- **Tests:** adapter unit tests over recorded stream-json (text, thinking, tool use and results, errors,
  stop); e2e: paste an image → chip → sent → thumbnail in the transcript and the engine received an image
  block (stand-in agent records it); queue two messages during a turn; Stop mid-turn then continue.

## 13. Other machines, and Flow choosing where work runs (after milestone 1)

Other SSH machines belong in the app, and ideally **Flow decides where each card runs** from load and
capacity, rather than the person picking a host every time.

**What exists.** `flow machine add <host>` sets a machine up over SSH (tools, sign-ins, flow, autoupdate, the
private folder and stack data via `flow sync`). Each machine runs flow on its own: a task's worktree, slot
containers, browser and agent sessions live on the machine where it started. `flow home` is the per-machine
service; its API is already host-agnostic (token, events with an `after` cursor).

**Placement, not migration.** A card is placed once, when it starts (or when a review starts); it stays on that
machine, because its worktree, containers, database baseline and Claude sessions live there. Moving a running
card is out of scope. Claude and Codex run in the cloud, so "load" on a machine means what flow runs locally:
slot containers (3–5 GB each for a full app), test passes with a browser and video, builds and test suites.

**How the app sees machines.** This Mac's app keeps one SSH connection per machine (multiplexed, as flow's
`ssh_shared` does), forwards that machine's `flow home` to a local port, reads its token over SSH, and merges
all machines into one Build board and one Review board; each card shows a small machine label. Preview and the
live pane go through the same forwards. A laptop that sleeps loses nothing: runs keep going on the machine,
and the app catches up from `events.jsonl` with its cursor. Machines are added in the app (what
`flow machine add` does), and listed on a **Machines** page grown from This Mac.

**A lost forward comes back by itself.** ssh can lose a forward and keep the connection, so having placed one once says
nothing about now. Before a forward is handed out (each time the app connects to a machine's Flow, opens a card's app or
shows the agent browser there), and after a wake, the app checks that something still listens on its local port. When
nothing does, it takes the forward off ssh's list, places it again on the same connection, on the same local port if it
can, and carries on: the card is back at its next read, with nothing to do. Callers at the same time share one go. A page
is hundreds of requests, so the pane's proxy uses the forward as it is, and asks for the check, once, when a connection to
it is refused. A forward that takes a connection and then ends it is not lost: the service at its other end is down, which
fails with its plain line and places nothing again. When ssh won't place it and nothing answers for the connection either,
the connection is made again. A forward that had to move is followed by whoever uses it. Each one put back is a
`[connection]` line in the app's log: how long it had been in place and whether ssh still listed it, with no machine named
(`src/main/ssh.ts` `ensure`; tests: `tests/unit/ssh.test.ts`, `tests/e2e/homes.spec.mts`).

**Times from another machine show in the person's own time zone.** The engine writes its times in its own clock's
local time with no zone (`2026-12-17T13:52:18`), which is right on This Mac and hours off from a machine whose clock
is in another zone (a server on UTC, the person on UTC+8: a reply at 9:52 PM showed as 1:52 PM). So the app learns
each machine's zone over the SSH connection, once per connection (`date +%z`, and the zone's name from `TZ`,
`/etc/localtime` or `/etc/timezone` when it names one that agrees, so a time from before a daylight-saving change
gets the offset it had then), and the machine's source (`machineSource`, `src/main/machinetime.ts`) gives every naive
time in its answers, and in every line it streams, that machine's offset (`2026-12-17T13:52:18+00:00`). Only a value
that is exactly a date and time to the second (with an optional fraction) and no zone changes; a time with a zone, a
date alone, free text and This Mac's own answers stay as they are. It works with every engine there, nothing on the
machine changes, and the engine keeps writing (and comparing) its times as before. A machine whose zone can't be
learned shows its times as they come, as before. Progress times (progress.json and progress events: when the step and
the command started, the last output) are written with the machine's offset by the engine itself since 0.3.8
(`2026-12-18T05:00:00+00:00`, lib/flowprogress.py `stamp`), so how long a step has run is right even when the zone
can't be learned or comes too late for an answer, and the layer above leaves them alone; the engine reads both forms
(`seconds`), and an older engine's naive ones still get the offset here. (Before 0.3.7, the app cut every progress
time to its first 19 characters and read it as this Mac's: a step on a UTC server read 8 hours long on a Mac at
UTC+8.) A message the person sends shows at once with this Mac's clock, and
after a reload the transcript's time for it, now in the same zone, agrees. Lists that mix machines (the boards, Done,
the Record) order by the moment, not by the text of the time.

**Choosing a machine ("Auto", the default).**
- Each machine reports `flow capacity --json`: slots in use and total per repo, free memory, load average, how
  busy its processors are (`cpu_percent`, measured over about a second), running heavy stages, disk free, doctor
  status, whether the repo and its stack data are there and fresh.
- The app (or this Mac's flow, which sees every machine) scores the eligible machines: reachable, doctor
  green; then most headroom (free memory after the slot's need, fewest running heavy stages), preferring a
  machine with a warm baseline for that repo, and costing a little (`FOLLOW_COST`) when the repo or its stack
  data has to follow it there. Ties go to the fastest.
- **This Mac last.** A laptop cannot run everything. This Mac is where the person
  works, so it costs `THIS_MAC_COST` (20 of 100 headroom): another machine with about as much room gets the work,
  and This Mac takes it only with clearly more room, or when it is the only machine.
- **Quiet.** Another machine should not feel like another computer. Nobody is asked where a change
  runs. New change, New review and an inbox PR's Start review show only a muted line, "Runs on inference-2",
  and nothing while Flow is looking; it opens a small menu (Auto, then each machine with "Has room", "No room
  now" or why not, in plain words) for the person who wants another. This Mac held back only by Flow's links says
  which `flow` its Terminal runs ("Needs fixing: Terminal runs another flow (~/…/bin/flow)") and has Fix on its line,
  which runs doctor's own fix (`install.sh`) and looks again. New review then starts through the inbox's
  start route (`POST /api/reviews/inbox/<owner>/<name>/<n>/start {machine, related}`), so its PR is cloned
  wherever it runs, and it waits on `GET …/start` until it is handed over, showing any error in the dialog. With
  no other machine it runs here as before. A change's head and
  its board tile name the machine as a small chip once there is another machine (see "Machines: what runs where").
- If nothing has room, the change waits in a "Queued" state and starts when a slot frees up, instead of
  overloading a machine. Its tile and its page have Cancel. A Cancel Flow refuses says why in plain words, never
  the queue's id: "It already started, so it can’t be cancelled from the queue. Stop it or delete it from its card on
  the Build board." (`failed.queue_started`), or "It isn’t in the queue any more" (`failed.queue_gone`). 2026-12-22:
  it showed the engine's "Q1 is starting, not queued".

**Repos, settings and stack data follow the change.** A machine is never ruled out for lacking a repository or
a stack's data. Placement says what would follow (`follow: {clone, data}` on each machine), and before the change
(or a queued one, or an inbox review) is made there, the service runs `flow machine prepare <host> [--data ...]`:
the private folder goes with `flow sync push --yes --keep-theirs` (a file changed there since the last sync is
kept), then the data of each stack that is missing there. The machine's own service clones a repository it has
no checkout of as it makes the change. Only hosts flow syncs with get anything (the app's Set up always syncs;
`flow machine add --no-sync` opts out). Nothing in it stops the change, and nobody is asked to do it: New
change's progress line says "Copying your settings" or "Copying acme's data" while it runs, then the clone's
percent, from the `following` and `clone` lines.

**Trust.**
- A machine's host key is trusted the first time Flow connects (`StrictHostKeyChecking=accept-new`) and checked
  every time after; Forget also forgets its host key, so a machine added again under that name is trusted afresh.
  For a machine reached through remote access (section 53) the key is remembered for the device, not the name
  (`HostKeyAlias=flow-<its device id>`), so a new machine that takes a forgotten one's name is not refused; Forget
  and Remove forget that key too.
- The `cdp-container` browser (the Linux default) assumes a single-user server: its VNC has no password and its
  debugging port is on loopback, so anyone else logged in to that machine could drive it.

**Engine work (later):** `flow capacity --json`; a machine registry (from `flow sync` hosts) with
reachability; the API reached over a forward; `flow machine add` as an API action with streamed progress.
**App work (later):** SSH connection manager, merged boards with machine labels, placement on New card,
Machines page, queued state.

### Every machine sets itself up as This Mac does

Connect any machine and it just works: other servers are an extension of the person's own Mac.

**One setup, any machine.** Add a machine and each machine row's **Set up** open the same checklist as section 9's,
from the same definition (`setupState` in `shared/setup.ts`), with the same Set up, Try again and Details. Its
commands run there over SSH (`src/main/setup-remote.ts`, a `SetupRunner` whose `exec` goes over the shared
connection). On a new machine it is part of Add; on a linked one it checks again and opens at what is left, so it
installs only what is missing. The steps there: the **system packages** (git, Python, curl from the distro; on a
remote Mac, the Command Line Tools from Software Update, with nobody at its screen), **Flow** (this app's own
version, sent by `flow machine update`, with This Mac's settings when the machine has none), Developer tools,
Containers (Docker Engine, then the service started and the docker group joined), GitHub, Codex, Claude, Git
identity (This Mac's, for that machine's commits). Flow's own update checks are not shown there: its version is
the Flow step's to keep.

**Add a machine says what to do** (0.7.2). Its first step is the address and, under it, what someone who has never
added one needs: how to write it (an IP address or the name used with SSH, with the user in front when it isn't the
one here), what the machine needs (SSH on and reachable, a system Flow sets up; no amount of memory, which depends on
the person's own software) and what happens after Connect, in three numbered lines. The words are in `shared/machines.ts` (`ADD_*`), and a unit test
keeps the systems they name to those `setup-machine.sh` takes. From Connect on that steps aside for the clock, and
then for why it didn't work.
- *As wide as what it shows.* 460 px for the address, the password and the key; 560 for the line, as Set up remote
  access; 640 for the checklist alone. Its top never moves: it grows and shrinks at its foot.
- *The wrong user looks like a machine that doesn't know this one.* So a password that didn't work and a machine that
  takes only keys both say how to put another user in the address, when it has none, with **Change address** back to
  it. Checking a key again that still isn't there says so.

**No SSH by hand.** Add asks only for an address, or, once remote access is on, shows one line to paste on the
machine (section 53). A new host key is taken the first time it is seen
(`StrictHostKeyChecking=accept-new`), and never when it changed. A machine that doesn't know this Mac asks for its
password once: Flow signs in with it (a throwaway askpass, never a command line) and adds its own key,
`~/.ssh/flow_ed25519`, to the machine's `authorized_keys`; every ssh call after that, the app's and the engine's
(`identity_options`), offers the person's own keys and then Flow's, so nothing asks again. When that password is
also the one sudo takes there, the steps that install as root don't ask. A machine that takes only keys shows
Flow's public key with Copy, to add where it was made. A machine already running Flow joins the list when Add
reaches it (`flow machines remember`); Forget also removes its host key, so a machine rebuilt under the same name
can be added again.

**Root.** Installs that need root ask for the password once per setup, unless the user is root or sudo needs no
password. It goes to sudo on ssh's stdin and through a throwaway `SUDO_ASKPASS` there; it is never stored or
logged, and is forgotten when the dialog closes.

**Sign-ins there, from the app.** GitHub's device code, Codex's device sign-in (`codex login --device-auth`) and
Claude's page-and-paste show in the step with Copy and the time left; the device page opens on This Mac. The person
signs in; Flow never signs in for anyone. Connections' "Not signed in on mini" has **Sign in**, which opens that
machine's Set up at that sign-in; a tool missing there has **Set up**. On This Mac, an account setup doesn't need
that is signed out gets **Sign in** on its row (QA L10).

**Plain words.** Why a machine can't be reached is one sentence ("Can't reach build-box. Is it on and on this
network?"); what ssh said is under Details. Nothing on the Machines page or in Set up asks the person to run a
command, and Repair points at the app's Sign in and Set up instead of a terminal. The one exception is the line
remote access has the person paste on a server or a machine (section 53), which the app shows with Copy.

**Systems.** `setup-machine.sh` sets up macOS, Debian and Ubuntu (apt), and Fedora, RHEL (and Rocky, AlmaLinux,
CentOS Stream) and Amazon Linux 2023 (dnf; Docker from Docker's repository, or Amazon Linux's own docker with the
compose plugin), on x86_64 and arm64. Anything else stops at once with one line naming what is supported.

Demo data never connects; the e2e tests reach stand-in machines through a stand-in ssh
(`tests/helpers/fake-remote.mts`, `tests/e2e/remote-standins`). Shots: `docs/ux/machines-add-*.png`,
`machines-setup-*.png`.

### Machines: what runs where

Once there are several machines, the person can see which machine runs each build and review, from Build, from
Review and from the list of machines, and so understand the load.

**Machines, always.** The sidebar's last row is **Machines** (a server icon), never "This Mac"; ⌘, and ⌘K go there.
"This Mac" stays the name of the local machine wherever a machine is named. Beside the row, a small dot and count
say how many machines need a look: one not set up, one that can't be reached, or one with something to fix (red when
any has something to fix). This Mac's optional checks never count: "worth a look" stays on its page.

**The list.** The Machines page is one list, This Mac first, then every linked machine. A row is the machine's name
(laptop icon for This Mac, server for the others), its status in a word or two (Ready, Needs setup, Not reachable,
N to fix, N worth a look), its one thing to do when it has one (Set up, or Repair), then what it runs now,
"Building: Rate limit the login endpoint · Reviewing: PR #12", each card a link that opens it (a few of each, then
"and N more"), and its load on one line: "CPU 35% · Memory 9.2 of 32 GB free · 2 running · room for 4 more" ("3
running · Full" once every copy of the app it has room for runs). CPU and memory each have a small bar after the
number, grey, amber once nearly full (CPU at 85% or more, under a tenth of the memory free). The load is only what
the engine reports: `cpu_percent` (`flow capacity`, from `top -l 2 -n 0 -s 1` on a Mac and two `/proc/stat` readings
a second apart on Linux, measured while the report's other probes run), memory `{total, available}`, and the stack
slots in use of the total, which give only the room left; nothing is estimated, and never worked out from the load
average. A machine whose Flow is too old to report the CPU shows the rest. Another machine's numbers come the same way
(`flow machines` runs `flow capacity` there over SSH), and the list is asked again every minute while it shows. The
line never wraps (it is cut short at a narrow window). Add a machine is in the page header,
Check again in its ⋯. With no other machine, one plain line under the list: "Only this Mac so far. Add a machine to
run changes on your servers too." Remote access (section 53) follows the list: one quiet line that offers it until
it is set up, then a small group of its own, and one more quiet line on the row of each machine reached through it.
A copy of the app without remote access shows none of this. The Connections group (each sign-in on every machine)
ends the page once there are others. The logic is `shared/fleet.ts` and the load's words `shared/machines.ts` (`capacityLine`, `loadMeters`,
`slotsLine`; unit-tested in `tests/unit/fleet.test.ts`, `machines.test.ts` and `demo-machines.test.ts`).

**What runs is counted once.** "2 running" is how many of the machine's cards Flow runs something for now. Whether a
card runs has two answers, side by side in `shared/running.ts`, and every place asks the one it means. `runsNow`:
Flow runs something for it on its machine now, behind a machine's row and page, the running mark on a card in its
list, and the Dock's bar. `underWay`: work is under way on the card, as the card says it: it runs now, or work asked
for is starting or saved behind other work (the engine's `next.state` once the card's owner holds the request, the
card's own click before that; section 43). It is behind the card's state on the boards: its tile's Running, a
review's column, the sidebar's mark on Build and Review, and what the sidebar and the tiles count as needing the
person (`shared/stages.ts` `waitsOnYou`: a stop, a run that stopped, a plan ready to build, or a review in Your turn,
while nothing is under way on it; the whole of what needs the person is `whatNeedsYou`, section 48). So the
sidebar's mark counts the tiles that say Running, and a machine counts the cards that hold a place there; a request
not started yet is under way on its card and running on no machine. A card whose machine isn't answering, or whose
status can't be read for a while, shows neither (`withNothingRunning`). `runsNow` comes from what holds the card: a
Flow process there holding it for a run (its `running`), or Flow setting a blocked test up by itself (`settingUp`). These
are the holders the engine finds on that machine (bin/flow `FLOW_THERE`) and that an update of its Flow waits for ("Will
update when 2 cards finish"; the update waits for a chat's reply too, which the chat shows). Progress never decides it:
it says what a run is doing, how far along and how long is left; a command's progress stays after it ends (a tile's
bar shows where it stopped), and a run may write none. (Until 0.5.9 the sidebar went by progress, so a run that wrote
none, as in the demo, had Running on its tile and no mark in the sidebar.) A card waiting for the person is not
running and holds no update off; a finished card Flow still runs something for is listed on its machine until that
ends. Its row, its page and the mark on each card count it from the one `workOn`, so they can't disagree.
It is never the copies of the app in use: a card waiting for the person keeps its copy up, and one started by hand
holds a place too, so those say only how much room is left. (Until 0.5.9 the line counted the copies, and a page with
no cards said "1 running" beside its own "Nothing running here right now.") The demo counts the same way: inference-2
waits for its two running cards, not for its two copies of the app. `tests/unit/running.test.ts` sweeps every card
shape (each kind and step, run or not, set up by Flow or not, asked for by the engine or by a click, a stop or none):
a machine counts `runsNow`, the sidebar's mark `underWay`, and nothing under way waits on the person.

**A machine's page.** A row opens the machine's own page, with Machines as its way back. This Mac's is its checks
(or, until it is set up, the setup checklist, "Set up this Mac", where the app opens on a Mac that isn't), then
"Cards here", the engine line last. Another machine's has Set up or Repair in its header, and Check
again, Set up again and Forget in ⋯ (and Use remote access, once remote access is on and the machine was added by
its address); a status panel with why it can't be reached (Details for what ssh said), what is wrong there, where its
Flow stands with Update now or Try now, and how it stands with remote access when it has to do with it (section 53);
then "Cards here", each card with its stage and a mark while Flow runs it.
A machine that answers but has no Flow is not "Not reachable": its status is Needs setup, and its row says "Flow
isn't on this machine yet." with Put Flow there (`flow machine update`, as Set up's Flow step); one whose Flow fails
says "Flow isn't answering", with what it said under Details. The engine's own text, written for `flow machines` in
a terminal, is never shown. flow home puts Flow on a listed machine without one by itself (below).
The probe finds Flow on `~/bin/flow` or, without that link, in `~/flow` where Set up puts it.

**Every machine on this Mac's Flow.** flow home keeps every other machine on this Mac's Flow by itself, so a person
never updates one by hand. The one place that decides is the engine's `lib/flowmachines.py` `update_plan` (per machine:
whether to update it now, and to what), which `Updates` acts on inside flow home; the app only shows what it says (each
entry's `update` in the registry, docs/shapes-machines.md; its words are `shared/machines.ts` `flowLine`). It looks
whenever the machines are read: as flow home starts (so after the app updates, whose new Flow restarts it), each time
the app asks for the list (every minute while the window shows, every 5 s while an update runs), before a card is
placed, and on its own while a machine is still to be updated. A machine that waits for its cards, wasn't reached or
whose try failed goes on only at a read, so while any does, flow home reads the machines every minute by itself
(`Api.watch_machines`, the same read a queued card's look for room makes, `Updates.pending`), and stops once none is
left: a machine behind and idle is updated within a minute of its last card finishing, with the app closed and no one
on Machines. (Until 0.5.9 only someone looking moved it on, so with the app closed one could stay behind for good.)
Each machine's row and page say where its Flow stands:
- **Up to date**: the same Flow as this Mac's.
- **Updating to 0.5.8…** (first "Checking its version…" for a moment): `flow machine update <host> --auto` runs.
- **Will update when 2 cards finish**: it is behind and cards run there. It is never updated under a card: the next
  look after they finish updates it. Update now is still there, and asks first (Update anyway), as before.
- **Couldn't reach it; will try again**, with Try now: a machine that needs this Flow and didn't answer is tried at the
  next look; one whose update failed otherwise says "Couldn't update it; will try again" and is tried after 10 minutes.
  What went wrong goes to Flow's logs (`.app-logs/machine-update-*.log`, and flow home's own log), never to the page.
- **Newer than this Mac's; left as it is**: another computer put a newer Flow there. It is never taken back, so two
  computers sharing a machine never take turns replacing it: the newer one wins, and the older one leaves it alone.
- **Not the same version as on this Mac**, with Update now: Flow can't tell which is older (their histories diverged),
  or this Mac's Flow is a checkout.

Which is older is never told from the commits being different. Two app copies compare their app versions number by
number (0.5.10 is after 0.5.8); otherwise the update asks the machine's own clone of Flow first (`flow machine update
--auto` reads it with bin/flow `FLOW_THERE`: `git merge-base --is-ancestor` both ways, fetching first when it hasn't
the commit), and leaves it as it is when it is not behind. Only the Flow app's copy keeps machines current by itself
(`keeps_current`): with a checkout, the machines it set up follow their branch (`flow autoupdate`), so nothing is
changed by itself and Update now is the person's (Flow is still put on a machine without it). A Flow that isn't where
Flow put it (`~/flow`) is never fetched into: this Mac's own Linux VM, which runs this Mac's files, is left as it is.
A machine added with `--no-sync` is kept current like any other: its Flow is Flow's code, not the person's settings.
One update of a machine at a time: a second ask (Update now, Try now, another look) follows the one running
(`Updates.run`), and Set up's Flow step or a terminal's `flow machine update` waits for it (a lock per machine). A card started on a machine while its
Flow is updated waits in the queue with "<machine> is updating its Flow to 0.5.8", then starts there on the new Flow;
placement gives that machine no room until it ends ("Updating its Flow"). A review started from the inbox on that
machine waits the same way, never silently. **One line says a start waits for an update, wherever it is said**:
"Waiting for build-box to finish updating Flow." on a tile (the Build board's queued tile, the inbox tile), and with
"It starts there by itself then." where there is room (New change's page, the inbox preview, New review's dialog, in
place of "Starting…"), always with Cancel beside it. The words are shared/waiting.ts `updateWaitLine` and
`updateWaitThen` only; no view words this wait itself (tests/unit/start-waits.test.ts guards it). 2026-12-22: the
queued tile said "starts when build-box finishes updating its Flow" and New review "The review starts there…", each
its own way. `card_start` tells the start which run it waits for (the inbox start's `waits`,
listed as `start_waits` and on GET .../start), and Cancel (`inbox.cancel`, DELETE .../start) takes it back before
anything is made there: the PR waits for you again at once, and a start already handed over is not taken back. New
review's Cancel or Escape takes its start back the same way. **Runs on moves a waiting start**: New review's Runs on
stays as it was, and the inbox preview shows it again while the start waits; changed, the start goes where it now
says (Start review asked again, naming that machine: `inbox_start` keeps the start's `asked` machine, and the wait in
`card_start` ends when it changes, so the start is placed again), at once if that machine has room, else waiting
there with the line naming it. The picker shows the new machine at once. A start already handed over (`going`) is
neither moved nor taken back: Flow says where it is being made ("it is already being made on build-box") and the
picker goes back (Inbox.tsx `useStartMachine`, the one hook both pickers use). New change's Runs on closes with its
form, so its change, once waiting, has Cancel only. 2026-12-22: the start kept the machine of the click, and a
changed Runs on did nothing. A card
being made on a machine holds a new update off until it is made (`card_start`). 2026-12-22: this
used to be the app's own try (`autoFlow`), only for an app copy on a machine with an app copy, which a machine Flow
put there from a pushed commit (a clone) never was, so machines stayed behind.

**On the boards.** Each tile carries a small chip with the machine it runs on (the same icon and name as on
Machines), "This Mac" included, so a glance says where every card is working (2026-12-15: it used to show only once
there was another machine, and a board with only this Mac said nowhere). Once there is another machine, the board
header has a machine filter ("All machines", then This Mac and each machine with how many of the board's cards run
there). The choice is kept per board while the app runs; cards waiting for room show only under All machines. A PR
waiting for you is not a card yet and runs nowhere: no chip. A card's head shows the same chip, and a click on it
opens that machine's page. Docker stopped still shows its banner over the boards (`onlyStopped`).

Demo: `FLOW_APP_DEMO_MACHINES=1` puts the demo's "Rate limit the login endpoint" and PR #12's review on inference-2.
Shots: `docs/ux/machines-page-*.png`, `machines-detail-*.png`, `machines-detail-away-*.png`, `machines-this-mac-*.png`,
`machines-board*.png`.

### A machine's page

The page uses consistent capitalisation and never looks empty.

This Mac and every other machine get the same page (components/MachinePage.tsx), each from its own data:
- **Head.** The machine's icon and name as the page's heading (the top bar is only the breadcrumb), its status beside
  the name ("Ready", "Ready · 1 to look at", "3 to fix before Flow can work here", "Not reachable"), and what it is
  under it, only from what the engine already reports: its own name when the page says "This Mac", cores, memory, and
  on This Mac the Flow the app runs ("tess-mbp · 16 cores · 64 GB memory · Flow 0.4.2").
- **Checks.** One status vocabulary (shared/health.ts), the same on every row: a mark (a check when fine, an amber dot
  to look at, a red dot to fix) and a short sentence-case phrase ("Fine", "Ends Dec 17", "Not running", "Signed out",
  "1 to look at", "2 to fix · 1 to look at"). Healthy rows never count their checks. Flow's links (Flow in Terminal,
  in Claude Code, in Codex) are to fix when not right, though doctor only warns: placement holds This Mac back on
  every required check that is not ok, and the page says what the Runs on menu says; the row names the `flow`
  Terminal finds, and Fix runs doctor's `install.sh`. Each check that needs the person
  is a row of its own, to fix first, with the one thing that fixes it (Sign in again, Fix, Update). Everything else
  is one quiet line, "Everything else is fine · Developer tools, Flow, …", that opens to every area (the ones with
  something to look at first), and each area to its checks; Accounts holds the connections. An optional tool that
  isn't installed asks nothing and is said only in its area. Another machine reports only its failing required checks,
  its ending sign-ins and the few warnings its page shows too (`doctor.warnings`, flowcapacity `REMOTE_WARNINGS`), so
  those become the same rows in This Mac's words (`remoteChecks`), and the line can't open.
- **Flow run as root.** On a Linux machine where Flow runs as root (a cloud server's default user), Claude Code
  refuses `--dangerously-skip-permissions` unless `IS_SANDBOX=1`; `bin/flow` puts that in its own environment at
  start (`flowrunners.root_env`), so every agent it starts has it (sessions in a terminal, background stages, chat
  turns, unattended skills). Never on a Mac, never when not root. Doctor says so as a warning, never required, so
  placement still sends work there: `security.root`, "Flow runs as root here, so its agents can change anything on
  this machine. A regular user is safer.", an amber row to look at on that machine's page while its status stays
  Ready (demo: inference-2).
- **Cards here.** How many of them Flow runs now and the room left on the section's right ("1 running · room for 2
  more", counted as on the list: "What runs is counted once"), CPU and memory as
  two small labelled meters under the heading (the name and the reading over a bar, "CPU 35%", "Memory 9.2 of 32 GB
  free", amber when nearly full, as on the list; side by side, one under the other in a narrow window), then the
  machine's cards, each opening its card and marked while Flow runs it, or "No cards here right now." (Called
  "Running here" until 0.5.9, though most of its cards wait for the person rather than run.)
- **Storage.** One quiet line, "Docker storage · Freed 32 GB on Dec 22", and a warning while the machine's disk is low
  ("Docker storage keeps itself in check", below).
- **Top bar.** The one thing to do for the whole machine (Repair, Set up), and Check again in ⋯ on every
  machine's page, so nothing is cut at the window's edge. The Machines list says This Mac's status the same way ("1 to
  look at").

Demo: `FLOW_APP_DEMO_DOCTOR=fine|look|ending` gives This Mac a set-up doctor (all fine, Docker short of memory,
Claude's sign-in ending in two days); `1` is the failing one Repair uses. Shots: `docs/ux/machine-page-*.png`.

### Docker storage keeps itself in check

A card's cleanup (section 23) removes what the card's own slot made. What is left belongs to no card, and it used to
stay for good: images built for a worktree that went without a slot to give back, the stacks' older shared images,
data of a slot nobody holds, and Docker's build cache. `lib/flowstorage.py` (`flow storage clean`) removes it, on
every machine Flow runs on.

- **When.** flow home's upkeep (`Api.machine_upkeep`, `flowstorage.Keeper`) starts it once a day, and shortly after a
  worktree that was there is gone, whoever removed it: Mark done, a merge, Delete card, a terminal. When the next one
  is due is on disk (`<stacks' state>/.docker/storage.json`), so a service that starts again runs none early.
- **What goes, only when it is proved to be Flow's and of something gone.**
  - *Images* named `flow-<stack>-<worktree>-<image>`. Since 0.5.13 each carries labels: the stack, the worktree's
    path and its repository. An older one has only its name, which is held against every worktree there is (`git
    worktree list` of the stack's repositories, and every card's). One repository or list that can't be read keeps
    them all. Then each stack's older shared images, by the rule a build already used.
  - *Volumes* of a slot nobody holds, by their compose project's label and exact name. Never a baseline, a volume
    several slots share, or one without a label of Flow's.
  - *Build cache* not used for 7 days, and only while there is more than 20 GB of it, the least recently used first.
    The flag for "keep this much" is the one Docker's own help lists; when it lists none Flow knows, nothing is
    trimmed. Builds outside Flow share this cache, so machine.json's `"trim_build_cache": false` turns it off.
  - Everything but the cache is removed by its exact name and never forced, so Docker refuses what a container uses.
- **Never in the way of a build.** Docker's storage is a resource of the machine (`docker`, section 43): a build holds
  it to `use`, with others; the clean-up holds it to `clean`, alone, takes it only when nobody has it, and stops where
  it is as soon as a build waits. A build never waits for it longer than 15 seconds.
- **Quiet.** Nothing is asked of Docker on a machine where no stack was ever set up. No Docker, one that isn't running
  or doesn't answer in time: nothing is done, nothing is said, and Docker is never started for it.
- **Unnamed volumes stop at their source.** `docker compose down` leaves the volumes nobody named (a compose file's
  bare `/app/node_modules`, a folder an image declares), a new set with every reset and stop of a slot. Flow now
  removes a container together with its unnamed volumes everywhere it removes one (tests/storage_test.py holds every
  call to it). The ones already there can't be told from anyone else's: Flow leaves them and says how many there are.

**On the machine's page** (components/Storage.tsx, words in shared/storage.ts): the section Storage has one quiet
line with what was last cleaned up and how much that freed. It opens to what was removed, by kind and size, never by an
image's name; what uses the space now that Flow can name; and the setting, which is this machine's own and shows a
click at once. While the disk is low an amber row says so first ("The disk is nearly full · 8.7 GB of 245 GB free"),
with what Docker uses of it. Low is under a tenth of the disk free, but never with 50 GB free, and always under 15 GB
(`flowcapacity.disk_low`), of the work folder's disk or Docker's own, whichever is fuller. It changes neither the
machine's status nor where a card runs, and nothing notifies. The page has it from `flow capacity` (`disk`,
`storage`), so another machine's page has the same; a Flow older than this, or a machine where no app was ever set up,
shows no line. Demo: this Mac's line, and mini's disk nearly full (`FLOW_APP_DEMO_MACHINES=1`). Tests:
tests/storage_test.py against a stand-in Docker (tests/fake_docker.py), tests/unit/storage.test.ts,
tests/e2e/machine-page.spec.mts. Shots: `docs/ux/machine-page-storage*-{light,dark}.png`.

### Sign-ins that end

Flow notices gracefully when a Claude or Codex sign-in is about to end, or has ended.

Claude Code's sign-ins end on a fixed date that renewing does not move, and it warned only in a run's raw output.
Now the engine knows, per machine (`lib/flowsignin.py`): `claude auth status`'s `loginExpiresAt`, Claude's own
warning line in any agent's log ("this sign-in ends between A and B"), and a run that ended on either CLI's own
words for a sign-in that no longer works (Claude's "Login expired · Please run /login", Codex's "Your access token
could not be refreshed ..."; only the end of what the agent printed, only on a non-zero exit). What runs said is kept
in `signins.json` in flow's state folder, with the sign-in it was about (Claude's end date, Codex's credentials
file's time; the file is never read), so a new sign-in clears it (the first one too, after a run refused while there
was none), as does a later run that finishes fine. Doctor puts it on `signin.claude` / `signin.codex` as
`signin: {state: ends_soon|expired, from, ends}`: ending soon stays ok, ended fails. `flow capacity`'s doctor summary carries it as `signins`, so every machine's shows in the list. Setup's
sign-in step is done only when doctor agrees with the CLI; when it doesn't, the step fails with doctor's words.

- **One banner over the boards** (not per card) while any machine's sign-in ends within three days or has ended:
  "Claude's sign-in on This Mac ends by Dec 17." with **Sign in again**, which is setup's own sign-in in place (on
  another machine it opens Machines, where that machine's row signs in there). Asked again on each board visit and
  every five minutes. A sign-in that ended does not send the app back to "Set up this Mac".
- **This Mac's account rows** say "Signed in. Ends by Dec 17." (amber, with Sign in again) or "Sign-in expired.";
  Claude's adds, quietly, that `claude setup-token` lasts longer on a machine that runs on its own. Connections says
  "Signed in on mini, ends by Dec 17" or "Sign-in expired on mini".
- **A card whose run was refused** stops as its own kind (`next.stopped.why: "signin_expired"`, with `tool`), not a
  generic failure: "Claude's sign-in expired. Sign in again, then Flow carries on." **Sign in again** starts the
  sign-in under the panel and, once it is done, runs the stopped step again; **Carry on** does that alone (signed in
  elsewhere). The stop ends when the command starts again, and is said only while it still holds (section 58). The terminal says the same and the exit event carries
  `signin_expired`. **Said once** (2026-12-18): one sign-in that ended stops every card that ran on it, so the stop
  shows on the card it stopped first, with how many more it stopped ("… 2 more changes stopped on it too.",
  `stopped.others`); each other card only says "Stopped on the same Claude sign-in as “<title>”. Sign in again there
  or from the banner, then carry on." with **Carry on** (`stopped.first`; bin/flow `signin_peers` reads the other
  cards' `signin_stop`, same tool, first stopped first). The boards' banner stays the one app-wide notice. Not yet: a review card's own commands and the chat turns are not caught this way (the banner
  still shows the sign-in).

Shots: `test-results/shots/signins/`.

### Fix it with Flow: a card that stopped on Flow's own running (2026-12-18)

Flow heals itself. When a card stops because of how Flow runs rather than a decision about the change, the person
gets no dead end, no "read why with `flow stack logs`" and no terminal command: **Fix it with Flow**, one click, and
Flow's repair agent looks and fixes what it can. It is Repair with Claude (section 22) about one card's stop.

- **Where.** A secondary button beside the stop's own ones (Try again, Show details, Ask Flow, Carry on), on the
  stops whose cause is Flow's own running (shared/stages.ts `FixWithFlow`, `nextView` and `reviewNextView`'s `fix`):
  the app that didn't start for the tests (`app_not_started`, its wording M's), reviews that didn't finish
  (`review_failed`), and a command that stopped on an error or because a sign-in ended (`next.stopped.why` `failed`,
  `signin_expired`). Never on one the person decides (questions, findings, the plan, conflicts, Your step, final
  checks that found problems, a case they added), never on a command that was only interrupted, never while Flow
  works, and only for the stop the panel's sentence is about. No way to run it yet keeps its own Set up how it runs
  (that is the stack-init agent already). A review whose app didn't start keeps its code-only results as a note, so
  nothing to fix there.
- **The conversation** opens over the card in the same Ask overlay as Repair (components/Repair.tsx
  `FixWithFlowButton`, in a panel host around the Next panel, `FixHost`), anchored to the button, titled with what it
  fixes ("Fixing: the app didn't start", "Fixing: the security review didn't finish", "Fixing: final checks stopped",
  "Fixing: Claude's sign-in expired") over the stop's sentence quoted. It starts at once with "Find out why this
  stopped, and fix what you can.": the click is the request. The person can type, attach and stop as in any chat.
- **Engine: `flow fix --task <card> --turn|--done|--undo [--stop <code>]`** (bin/flow `CardRepair`), run in the
  card's worktree on the card's machine, behind `GET /api/tasks/<id>/sessions/repair` and `POST .../turn`, `/stop`,
  `/done`, `/undo` (a turn may name `stop`; without one it is the card's first failure stop). The conversation lives
  in the card's `repair/` folder, outside the card's locks, so the card stays at its stop while it runs. The first
  turn backs the private folder up (`.fix-backups/<stamp>-fix`, as Repair does) and opens from the card, not doctor:
  the stop's code and words (its cause and detail), the command that stopped and its error, what Try again reruns,
  the last lines of the logs that matter (the slot's own log and `flow stack logs` for an app that didn't start, each
  failed review's log, the stopped command's log otherwise), the card's worktree and branch, its slot, the stack
  profile, and this machine. Reading it (`GET`) starts nothing.
- **What the agent may do** (skills/flow-repair, "A card's stop"): read logs and Flow's state; edit the private folder
  (stack profile, repo settings, settings, notes); run Flow's own stack commands from the card's worktree (`logs`,
  `ps`, `health`, `restart`, `up --build --keep-data`); install or rebuild what the stack needs. It never edits the
  person's code or branch, never pushes, never signs in for anyone (it names Sign in on the Machines page). Anything
  that loses data (`flow stack reset`, `up` without `--keep-data`, `down`, a volume or a slot's data) it proposes in a
  sentence and runs only once the person says yes in the conversation. The engine holds what it can: the agent runs in
  the private folder with the guard's writable folders the private folder and its own (`FLOW_WORKTREE`,
  `FLOW_TASK_DIR`, no linked worktrees), so an edit to the card's code is refused; `FLOW_REPAIR_SLOT` names the card's
  worktrees, where the guard lets `flow stack reset`/`down` run (the skill's yes first) and refuses `flow stack up`
  without `--keep-data`; push, purge, baseline and sign-ins stay refused as for every agent.
- **Try again.** When the agent believes it is fixed it writes `{"summary": ...}` to `repair/fixed.json`; the turn
  then says so (`fixed`), and the conversation's line reads "Fixed, Flow says. Try again runs the step that stopped."
  with **Try again**, which closes the overlay and runs the stop's own retry (`fix.retry`: `flow test`, `flow run`,
  `flow review`, Carry on). **Done**, or closing the overlay, ends the conversation ("Ended. The card stays where it
  stopped.") and leaves the stop as it was; a turn after that is a new conversation with a new backup. **Undo** puts
  the private folder back from this conversation's backup only (`flow fix --task <card> --undo --if-latest <backup>`).
- **Beside the card's own commands.** A turn holds its conversation and, on a card, the card's app (`app: restart`,
  section 43): it waits, saying so once, only for what drives or restarts the app (a test pass, a replay), and work
  that needs the app waits for the turn the same way; nothing is refused. The slot itself takes one starting or changing command at a time
  (lib/flowstack.py `slot_lock`, a per-slot flock around `up` and its rebuild, `restart` and `reset`): a second one
  waits, saying so, and finds the slot as the first left it.
- The conversation pieces take what they are about as props (`RepairEnd`'s `card`), so a later general "?" help chat
  can open the same assistant; not built.

Demo: `FLOW_APP_DEMO_NOT_STARTED=<card>` (src/main/fixtures-repair.ts): web can't find a package even after a rebuild;
the stand-in finds the stack profile building web from a Dockerfile that installs nothing, points it at the one that
does, rebuilds with the data kept and says it is fixed; Try again runs the tests and the stop goes. Tests:
`app/tests/unit/fixwithflow.test.ts`, `machines.test.ts`, tests/run.py `card_repair_test`,
`app/tests/e2e/fix-with-flow.spec.mts`. Shots: `docs/ux/fix-with-flow-{stop,fixed}-{light,dark}.png`,
`fix-with-flow-narrow-light.png`.

## 14. New card, integrated

New card is a small form of real pickers, not a text box and a folder dialog. Every field fills itself
where it can; the person mostly picks.

1. **Repository**: a searchable picker, not a folder dialog. Sections: *Recent* (repos used for cards),
   *On this Mac* (checkouts flow knows: configured repos, earlier cards' repos, clones it made), *Your GitHub
   repositories* (what `gh` can see: your repos and your organisations', most recently pushed first). Typing
   filters; pasting any GitHub URL or `owner/name` works for a public repo too. Each row says where it is:
   "On this Mac · ~/src/acme" or "Not on this Mac yet · Flow clones it to ~/src/acme". Cloning
   happens when the card starts (blobless, with progress in the card), into the clones folder
   (`clones_dir`, default `~/src`, changeable on This Mac).
2. **Base branch**: defaults to the base this repository's last change used, else its default branch; a searchable
   list of its remote branches. A name nobody listed can be typed and picked; Flow checks it as the work starts, and a
   base that is not there says so then, with nothing made.
3. **Ticket** (optional): one field with your open tickets from connected trackers listed under it
   ("Assigned to you", most recently updated first), plus paste a key or link. A chosen ticket shows as a
   compact card: key, title, state, assignee, the first lines of its description, a link out. When no
   tracker is connected, the field says so and offers **Connect Linear** right there (paste a key inline),
   instead of sending the user to This Mac.
4. **Notes**: what you want, in your words, required only when there is no ticket; it is the chat composer
   (paste screenshots and files), and becomes the first planning message. Empty, it says how little is enough and that
   Flow reads the code and asks about the rest. It is a field, not a chat: Enter is a new line.
5. **Summary line** above Start, always visible: "Creates branch `eng-123-fix-login` from `main` in
   ~/src/acme-worktrees/eng-123-fix-login". The branch name is editable by clicking it. ⌘Enter starts.

### Engine

- `lib/flowrepos.py`: `known()` (local checkouts with their GitHub `owner/name`), `remote(query)` (via `gh`:
  `user/repos?affiliation=owner,collaborator,organization_member&sort=pushed`, paged, cached ~5 min;
  repositories an SSO-protected organisation hides are reported as `sso_required` with that organisation's
  name, not silently missing), `resolve(text)` (URL or `owner/name` → `{owner, name, url, default_branch,
  local}`), `branches(repo)` (every remote head from one `git ls-remote`, default first, then the newest; by `gh`
  where git cannot reach it), `clone(repo)`
  (blobless into `clones_dir`, streamed progress, idempotent).
- Ticket sources gain `mine(limit)` (open tickets assigned to the viewer, newest first); Linear implements it.
- Service: `GET /api/repos?q=`, `GET /api/repos/branches?repo=`, `POST /api/repos/clone` (stream),
  `GET /api/tickets/mine`, and `POST /api/cards` takes `{repo | github, base?, branch?, ticket?, notes?,
  attachments?}`; it clones first when the repository is not on this Mac.

### App (A12)

The dialog above, built from the same components as the chat (command-menu style pickers, the chat
composer for notes). Remember the last repository, and each repository's last base. Tests: stand-in `gh` with repos, branches, an
SSO-hidden organisation; a public URL; clone progress; ticket picked from the list; inline connect.

### Shown from what is known

Picking a repository or a branch never waits for GitHub. A picker shows what Flow last knew in the frame it opens,
after a restart too, and GitHub's answer comes in behind it, said by a small quiet sign in the search line. This holds
everywhere one is picked: New change and its other repositories, New review's link, New chat, Add a repository, What
to read, Build this, and a terminal's place.

**The engine keeps the lists** (lib/flowkept.py): the repositories `gh` lists, a pasted link's repository, and each
repository's branches, as files under `~/.cache/flow`. `GET /api/repos`, `/api/repos/branches` and
`/api/chats/branches` take how long to wait: `now=1` answers from what is known and has GitHub asked behind it;
`after=<rev>` waits, up to 25 seconds, until there is something newer than that; neither waits until the list is
current, as before, so an older app gains the kept lists and an older engine, which reads neither, still answers a
newer app. An answer says `refreshing` (GitHub is being asked), `rev` (what to give as `after`) and `at` (when GitHub
last gave the list whole; null: it never did, and what shows is what this machine knows without it). A list is asked
for again when it is opened or picked and is over 30 seconds old (branches; the repositories, 5 minutes); nothing asks
on a timer. A failed question is not asked again for 15 seconds.

A repository never listed shows its origin branches as the checkout last fetched them, or its default branch from the
listing, then GitHub's first page, then the whole list: `git ls-remote --symref` names every branch and the default in
one question however many there are, and the dates come by commit from the last list, the checkout, then `gh` for the
rest. The checkouts here are read from git's own files, kept by their stamp (`~/.cache/flow/checkouts.json`): asking
git about each one, on every list and every letter typed, was most of the wait (4 to 5 seconds with 60 checkouts).

**The app has one store** (renderer/src/picks.ts, its rules shared/picks.ts), on section 42's `createResource`:
`repoLists`, `branchLists`, `chatBranchLists` and `pickedLast`, whose `kept` option keeps the last value in the
window's storage across restarts. `following` asks with `now`, then `after` while the engine says it is refreshing. As
the app starts it reads the repositories, and the branches of the repository used last. Typing narrows what is known at
once; the engine's answer for the words joins it. No component asks for a list itself (`picks.test.ts` holds this).

**Anything that opens is always whole.** Every menu, list and small panel that opens at a button or a field, and the
buttons over a selected passage, float over everything (`ui/float.ts`: the browser's top layer, anchored to its field;
menus through `useMenu`), so no card with its corners cut, scrolling column or dialog cuts one off, and every dialog may
scroll in a short window. It opens under its field, or above it when it doesn't fit there and there is more room above,
and from the edge with room to its side. A choice from a short fixed list is the one select box (`ui/select.tsx`), whose
text has its whole line. `float.test.ts` fails on one placed by hand, and each spec that opens one checks it whole
(`helpers/whole.mts`).

**Nothing moves under the person.** While a picker is open its rows keep their places (`steadyRows`): a new one goes
after them, and one GitHub no longer has stays where it was, greyed, "Not on GitHub now", and can't be picked. The
highlight stays on its row and the words typed stay typed. Opened again, it is GitHub's list in its order. At most 200
rows are drawn, with how many more there are.

**What is remembered does not mislead.** A branch deleted on GitHub leaves the list once GitHub has said so. If it was
picked, it stays picked and the line beside Add another repository says "GitHub has no release/4.2 now. Pick another
base."; if it was only the base used last, New change starts from the default branch and says that. The line is there
from the start, so saying it moves nothing. Starting from a base that is gone is refused with its name
(`flowmulti.no_base`), and never starts from the checkout's old copy of it. When GitHub can't be asked, the list says
"GitHub isn't answering, so these may be out of date."

Tests: `tests/repos_test.py` (`known_cost_test`, `slow_github_test`, `many_branches_test`), `tests/run.py`
`repos_api_test`, `app/tests/unit/picks.test.ts`, and `app/tests/e2e/pickers.spec.mts` on a GitHub that is silent
until the test says so (main/fixtures-github.ts, `FLOW_APP_DEMO_GITHUB=holds`).

## 15. Integrated everywhere: GitHub and trackers

It should feel complete and integrated: fetch the descriptions, and show the GitHub PR status for reviews and for
the person's own work, and the same for Linear. The app shows the real state of the PR and the
ticket wherever a card appears, without the user opening GitHub or Linear to find out.

**The PR, on every card that has one (build and review):**
- Tile: number, state (draft / open / merged / closed), CI as one dot (passing / failing / running), review
  decision (approved / changes requested / waiting), and a conflict mark when it cannot merge.
- Card header: the same, plus reviewers with their state and avatars, each part linking to the right GitHub
  page; the PR's labels; and its size ("+212 −31 · 11 files"), which opens View changes (on a card that has ended,
  the files on GitHub). A review's header names its author too.
- **No PR tab** (2026-12-18). It repeated the header for most of what it showed; each of its parts now lives where it
  is used:

  | It showed | Now |
  |---|---|
  | The description, on a review | The top of Behaviour, "The author says": collapsed to a few lines, opened in place (the choice is kept for every review), with the size and View changes under it before Flow has read the PR (above the run's wait). |
  | The description, on a change | "PR details" in the head row (Flow wrote it from the card), a sheet with its author, labels and checks. |
  | The checks, one per CI job | Only in that pull request sheet (0.4.3: they are GitHub's to run, and Behaviour shows behaviours only). A failing check opens the list, failing and running first, each with its log; the passing ones are a click further. The head row's PR chip still marks failing checks. |
  | The latest comments by others | A change's Decisions, under Reviewers said ("Latest comments on your pull request"); a review's Comments, under the threads. |
  | Author, labels | The header line. |
  | The size line opening View changes | The header's size part; with no size there, a quiet "Changes" in the head row (section 24). |
  | The rounds line, on a review | Comments (section 31). |
  | A row per repository's PR (`RepoPrStrip`) | "PR details" beside the repository chips in the header: a sheet with a row per repository's PR and the chosen one's description and checks (section 20). |

  A stored tab or a link that still names it (`pr`) opens Behaviour (`TAB_NOW` in views/Card.tsx, `REVIEW_TAB_NOW` in
  shared/review.ts).
- Review cards: the PR's title, author with avatar, description, labels, size and checks are the card's
  overview before Flow's own review has even finished: the head row, and the author's words with the size, View
  changes and the checks at the top of Behaviour.
- Refreshes: on open, every minute while visible, and on the card's own events (push, finish); cached as
  today (`.pr.json`).

**The ticket, on every card that has one:**
- Tile: key chip with the tracker's state colour; card header: key, title, state, assignee avatar,
  priority, labels.
- A **Ticket** section in the card's overview with the description rendered and a link out.
- Linear's own GitHub integration links the PR to the ticket by itself, because the branch is Linear's
  branch name (section 11). Writing back to the tracker (moving the ticket, commenting) is not done in
  milestone 1: it is outward-facing, so it would be an explicit setting later.

**Engine (G1, repos track):** `lib/flowgithub.py`: `pr_details(repo, number|branch)` via `gh pr view --json`
(number, title, url, state, isDraft, body, author{login, avatarUrl}, labels, additions, deletions,
changedFiles, mergeable, mergeStateStatus, reviewDecision, latestReviews, statusCheckRollup, headRefOid,
comments count), normalised to `{…, checks: {state, total, passing, failing, running, items}, reviews:
[{login, avatar, state}]}`; SSO-protected repositories report `sso_required`. Tickets: `fetch()` returns
assignee avatar, priority, labels and the full description. The main engine track then puts the details
into status (`pr` grows these fields, `ticket` grows its own) and the PR lookup cache.

**App (A13):** the tile, header and Ticket section above, sharing one `PrStatus` and one `TicketCard` component, and
the PR's parts where they are used (components/PrDetails.tsx: `PrHeaderLine`, `PrDescription`, `CiChecks`,
`PrComments`; components/PrSheet.tsx); avatars cached; every link goes through the GitHub/tracker allow-list. Tests:
`app/tests/e2e/github.spec.mts` (docs/ux/pr-parts-*.png: the description sheet, a review's Behaviour top), `app/tests/unit/github.test.ts`.

## 16. The app, inside the app

Testing happens within the app itself: no Chrome, ports handled under the hood, and it just works, locally or over
SSH.

Sections 4 and 8 built the pieces: Preview (a webview with a persistent partition per slot) and the live pane
(the agent browser over CDP, with Take over / Hand back). This section makes them one browser, present on every
build and review card, so the user never opens Chrome to try a change.

**One pane, two drivers.**
- A card's header opens and closes the pane with **Try it** (⌘T, ⌘B), named in words, not an icon alone; a quiet
  **Browser** toggle stands in only where there is nothing to try (section 26). It opens a resizable split beside the
  conversation and closes it; the pane's own button fills the window. The app remembers this per
  card, except the pane alone: a card left that way opens with the pane beside it, so the card itself always shows.
  While the pane covers the card, the card's title in the top bar brings it back.
- **How wide the pane is.** Any pane can fill the window, and be made wider or narrower, whatever the window's width:
  the card's app and pages, a replay, Try it's terminal and a chat's own pane. What the person chose (closed, open,
  filling the window) is one thing, and how an open pane is laid out another (`shared/browser.ts` `paneShape`):
  - **Beside the card**, half and half to start. The card keeps 440 px and the pane 480.
  - **Over the card, as a sheet**, 70% of its width, with the card dimmed under it: in a window under 1200 px, and
    wherever the two don't fit side by side (a sidebar dragged wide, the list of chats beside a chat). It starts with
    a strip that has a grip, its handle: dragged, or moved with the arrow keys, between 440 px and all but 64 px of
    the card, and put back by a double-click. Dragged far enough to the right it closes; a click on it does nothing.
    Its width is one for all cards (`flow.pane.sheet`), kept across restarts.
  - **Filling the window**: everything right of the sidebar (a chat's pane: right of the list of chats), at any width.
  The toolbar has **Fill the window**, then **Back over the page** or **Back beside the page** ("the chat" for a
  chat's), and over the card **Close the pane** beside it (`components/PaneTools.tsx`, the one pair for every pane).
  Esc steps back the same way: from the whole window to where the pane was, then a sheet closes. A click on the dimmed
  card closes it too. The page in the pane keeps its place in all of them, across 1200 px either way, so it never loads
  again. Tests: `tests/unit/browser.test.ts`, `tests/unit/columns.test.ts` (every pane has the pair), and
  `tests/e2e/pane-sizes.spec.mts` (everything a pane can show fills a window of 1134 px and goes back; a new kind of
  tab not shown there fails it). Shots: `docs/ux/pane-sizes-sheet-*.png` (over the card in a small window) and
  `pane-sizes-sheet-filled-*.png`.
- **The card lays out from its own column, not the window** (2026-12-18). Beside the pane the card's column is
  narrower than the card's own width (832 px) even on a wide window: at 1920 px it is about 800. The card's page is a
  container (`@container/card`) and its rows choose their layout by its width (the `narrow:` variant in styles.css,
  narrower than 816 px), never by the window's, so the same holds in a small window with no pane. In a narrow column a
  Behaviour row's title takes the whole width, two lines before it is cut, and its status chips, Mark read, Ask and
  Raise are one line under it, lined up with the words (Ask and Raise come out of the right gutter into that line); an
  opened row's proof, "What proves it", then its offer (Show it working, Test again) on one line under it, then
  Before and Now the whole width; what sat in two columns (before and after, request and response, a contract's
  diff, the screens of a part, a recorded decision's fields) is one column. Chips that wrap in a wide column line
  up with the title too, never mid-row. A wide column looks as before. Tests: narrow-column.spec.mts (1920 x 1080 with
  the pane open: titles wider than 60% of the row, chips lined up under them, nothing past the column on any tab;
  shots in its own test-results folder).
- The pane's toolbar has **Fill the window** in sight (above), and no Mocks:
  what the app's own stand-ins catch is a page like any other (the mail inbox is a tab of its own, below). Developer tools open in their own 960 by 640 window
  over Flow, a child window, so macOS never makes it a full-screen space.
- A Mac whose container app is installed but stopped is set up: the boards show, with "Docker Desktop isn't running"
  and Start; setup is asked again on each visit to a board and every 8 s while something is missing.
- A page whose server is not answering yet (a 502, 503 or 504 on the page or on its own requests, as when a test pass
  has just restarted the app) gets a quiet line over it: "The app is restarting for Claude's tests" or "The app isn't
  answering yet", and "This page reloads once it answers". The app asks again every 2 seconds and reloads the page
  when it answers (at most 3 reloads in 5 minutes; after 3 minutes it says it still isn't answering, with the log).
- While Claude tests or reproduces something, the pane shows the agent browser live, with **Take over**. Otherwise
  the user drives it in their own signed-in webview. "Flow tests" is read only from what a live process says
  (`shared/browser.ts testRuns`: the command holding the card, or `test.running`, which the engine reports only
  while the pass's process is alive), never from the test stage's saved status: a pass killed part-way leaves no
  "Flow is trying it" behind. While it tests, the toolbar says what it is on, from the pass's own progress
  (`testingLine`): "Testing 4 of 19: Export members as CSV" (no "of" for a pass that picks its scenarios as it
  goes), "Setting up the app and its data", "Writing up what it found", and "Flow is trying it" until the engine
  says more; beside it, **Stop** ends the entry that tests (`testEntry`), shown as "Stopping" from the click.
  Flow's browser with no page open is said in words, never shown as a blank frame: "Flow hasn't opened a page yet"
  while Flow drives it, "Nothing is using Flow's browser" (Take over to open a page) when nobody does.
- It's one pane with one address bar. The user never picks between "Preview" and "live".

**No ports, no hostnames.**
- The address bar shows the path only, for example `/settings/members`, plus back, forward and reload. An
  overflow menu holds Copy link, Open in browser and Developer tools, and nothing else.
- The engine owns ports. The app only ever gets a URL from status, and the main process resolves it, so
  the renderer never builds a URL.
- Links that open a new window open as a new tab in the pane. Sign-in redirects to outside domains stay in
  the pane. `mailto:`, `tel:` and `sms:` go to the system; any other scheme (`file:`, `smb:`, an app's own) goes nowhere.
- What a chat opens comes here too (section 37, "What a chat's agent makes"): a link in a reply, and a page, PDF
  or Markdown file the agent made in the chat's own folder, each as a tab. A card's chats open them in the card's
  pane; a repository chat, which has no card, in its own pane beside it (ChatPane). ⌘-click (Ctrl-click on Linux) on
  a link opens it in the browser instead, and the link's hover text says so. The chat asks through one function,
  `chat-open.ts` `openFromChat(chat, target)`, with a `PaneTarget` (shared/pane-tabs.ts).
- One persistent session per repo and slot, so the user signs in once.

**Tabs: never leave Flow.** One strip of tabs sits over the toolbar whenever the pane shows a page (and always on a
card across repositories), with **+** at its end. It replaces the per-repository app row and the old strip that only
appeared once a page opened a new window.
- The first tab is the card's app, named as the stack names it (its page of the `app` kind at the app's address, else
  the app's label, else "App"), with a window icon. A card across repositories has a tab per app, each with its state
  dot (section 20). A card whose software is not a web UI keeps Try it's own pane (section 26); once a file or a page
  opens beside it, Try it's pane is its first tab, named Terminal, Run log or Output.
- The stack's other pages follow by name, from the slot status's `pages` (`shared/pane-tabs.ts` StackPage): a window
  for an app, an envelope for mail, a wrench for a tool. Ports and hosts never show. They load the first time they are
  shown, in the app's own session (the main process resolves each page's address as it does the app's, through the
  card's machine), show their path only, and stay while the stack runs; they cannot be closed.
- The mail tab shows a quiet count of the mail that arrived since the person last looked at it (the page's `count`
  less what was there when its tab last showed, kept per card and page in `flow.pane.mail.<card>.<page>`). Showing the
  tab clears it, and the inbox reloads if new mail came.
- A link that opens a new window opens a tab after them: in the session of the page it came from, its path shown
  against that page; a link from the app to one of the stack's pages opens that page's tab.
- **+** opens "New tab" with the address bar focused. Below it, Flow suggests the card's app and pages ("This change")
  and the files Flow made in this card's chats lately ("Recent files"); typing narrows them, ↑ ↓ and Enter pick one,
  and Enter on words that are not an address opens the first. Any address can be typed: it opens in the kept web
  profile (`persist:flow-web`, apart from the app's test sign-ins) and shows its full address; Flow is not a search
  box. Typing one of the stack's own addresses (the app's, or a page's) opens that named tab at that path, wherever it
  is typed. Opening something already open switches to it. In an app's or a page's tab a bare path stays in that tab.
- A chat's file (HTML, SVG, PDF, Markdown that Flow made in a chat, section 37) opens as a tab with a file icon and
  its name, its path read-only in the address bar, in the locked-down files profile (`flow-files`): no Node, no
  preload, sandboxed, Chromium's PDF viewer, nothing kept, and (main/chat-files.ts) no permission and no request but
  its own chat's folder. A link to another of the chat's files opens it as a file tab; a web link opens as a web tab,
  never in the files profile. Images open in the media viewer over the chat instead.
- Opened from elsewhere with `openInPane(task, target)`: `{kind: 'page', id}`, `{kind: 'file', chat, path}` (always the
  pane of the chat that made it) or `{kind: 'url', url}`. The older `openInPane(task, path)` still opens the app at a
  path. A path or a page starts the app first when it is not running; a file or an address opens at once. A page asked
  for before the stack has said its pages is kept, and shows once its tab is there (`shared/pane-model.ts` `pageAsked`);
  one the running app doesn't list is said in the pane ("The app is running, but “reports” isn’t one of its pages."), as
  is one still not listed after 10 seconds. The card's own app, asked for by the stack's name for it, is its first tab.
  On software with no web UI (section 26) the page opens beside Try it's own pane, which is then the first tab.
- ⋯ holds Copy link and Open in browser for a web page, and Developer tools; a file has no link to copy.

**A repository chat's pane** (`components/ChatPane.tsx`, section 37). The same pane beside a chat that has no card:
no app and no pages, only files and addresses, from `openInPane('repo-chat:<id>', target)`. It sits in the chat's own
split (BrowserSplit with the chat's `usePaneLayout`), so it resizes, fills the window and becomes a sheet as the card's
pane does; the list of chats takes room too, so that is in a wider window than a card's, and hiding the list (section
37) gives the two their room back. It shows nothing until something opens and closes with its last tab (or ×). Its tabs are kept while it is hidden, so the chat's Browser toggle hides and shows it
as it was. "+" offers that chat's recent files.

Code: `shared/pane-tabs.ts` (the contract), `shared/pane-model.ts` (routing a typed address, "+"'s suggestions, the
mail count, which tab shows after one closes), `components/PaneTabs.tsx` (the strip, the new tab, the webview, the
address field), `components/BrowserPane.tsx`, `components/ChatPane.tsx`, main `preview.ts` (`attachable` and the
profiles' rules, `Previews.page`), demo `main/fixtures-pages.ts` (an Admin and a Mail inbox with two emails). Tests:
`app/tests/unit/pane-model.test.ts`, `app/tests/e2e/pane-tabs.spec.mts`. Shots, light and dark:
`docs/ux/pane-tabs-strip-*.png` (the strip), `pane-tabs-mail-*.png` (an email in the inbox's tab),
`pane-tabs-new-*.png` ("+"), `pane-tabs-file-*.png` (a chat's file) and `pane-tabs-chat-*.png` (a repository chat's
pane).

**Starts on demand.** States on the pane, each in plain words:
- **Not running:** one button, "Start app". The pane shows the steps as they stream: building, restoring data,
  starting, waiting for the app.
- **Running.**
- **Failed:** a one-line reason, then Retry and Show log.
- **No setup:** the repo has no stack profile, so the pane offers "Set up how this repo runs". This opens the
  stack-init conversation in the app, a chat with the agent, and ends with the app running in the pane.
- **All slots in use:** the pane says "All 3 slots are in use", lists the cards holding them, and gives a Stop
  button on each.

The app starts with Start app or with a test pass, never just by opening a card, except a review's (below). It runs
while something uses it, and otherwise gives way. One check says whether anything uses it (lib/flowapi.py `app_idle`):
work that holds the card's `app`, any command of the card (lib/flowres.py `holding`, `running`), the service
starting or stopping it, or a Flow window that has the card open (a follower on `GET /api/feed`): an app is never
stopped under the person looking at its card. Cards that run from the same worktree share its app, so the check
covers each of them (`app_sharers`).
- **A card that waits on someone else stops its app, every time.** That is a build card whose PR is open and a review
  whose comments are posted (`retire_app`, `WAITS_ON_OTHERS`). Whenever the app runs there and nothing uses it, flow
  home stops it, also after a later round or a retest started it again. The look is part of the card's upkeep
  (`app_upkeep`, lib/flowowner.py `UPKEEP_S`): after each status its owner builds and once a minute, with no window
  open, never because the board was read. Only an app that may be running is looked at, so a machine's many resting
  cards cost no listing: one started through Flow, from that start (the newest of the card's `.app-slot.json` and
  `.app-used.json`) until it is seen not running (`_app_seen`); an app started some other way (`flow stack up` in a
  terminal) is the person's own and is left alone. It reads the last listing made since that start
  (lib/flowpreview.py `listed_since`) and never waits on `flow stack ls`, so an app stops within about two minutes of
  its card coming to rest. An app the person started there themselves
  (Start app, Try it, Run this PR) stays up. The two are told apart by who started it last: the person's start is in
  the card's `.app-slot.json`, Flow's own in `.app-used.json`, which bin/flow `ensure_slot` writes (`app_used`,
  lib/flowpreview.py `app_use`).
- **A card at rest keeps its app until another card's app needs the room.** Room is made when an app is about to
  start (`app_room`): Flow's own start asks flow home for it (`POST /api/apps/room {card}`, bin/flow `slot_room`), and
  the service's start for the person calls it (lib/flowpreview.py `start_change_app`). Room is needed in two cases
  only. Every slot of that stack runs: one idle app of the stack is stopped. Or the machine has less memory free than
  one app needs (lib/flowcapacity.py `slot_room`): idle apps of any stack are stopped, one at a time, until there is
  enough or none is left, and the app then starts with the memory there is. Any app nothing uses gives way, whoever
  started it. The one unused longest goes first (`app_last_used`). The card whose app was stopped says so: its slot
  has `gave_way: {at, to}`, `to` being the title of the change that needed the room, until its app starts again, and
  its pane reads "Flow stopped it to make room for “Coupon codes”. Start it again whenever you need it." above the
  button that starts it (`shared/browser.ts` `gaveWayLine`).
- **A test pass waits for a slot.** While every slot is still in use, by cards at work or by apps their people have
  open, the pass waits and asks again every few seconds (`slot_room`, the reason `wait.slot`). It is a wait like any
  other (section 43): Cancel or Ctrl+C ends it, and it has no time limit.

Either stop is `flow stack down`: the slot and its data stay with the card, and Try it or a replay starts the app
again with them. A worktree that starts for the first time takes a slot nobody holds before one a stopped card
holds, and of those the one stopped longest ago (lib/flowstack.py `choose_slot`). Tests: `tests/app_retire_test.py`,
`tests/stack_test.py`.

**Build cards.** The pane is available as soon as the worktree has code.
- If the stack reloads code on its own, changes show up after each agent edit. If not, the pane shows a quiet
  "Code changed · Restart" after a run of edits.
- **Screenshot to chat** (named for what it does; it was "Comment on this screen") captures the visible page and
  attaches it to the composer, says so in the pane, and puts the cursor in the box, which asks what is wrong with it.

**Review cards.**
- Starting a review is the choice to try the PR (2026-12-16): its pane, open and the PR's app not
  running, starts it on the PR's head by itself, with no "Run this PR" to press (`shared/tryit.ts startsByItself`).
  "Run this PR" stays only after the person stopped the app on that card (remembered per card in the app until they
  run it again), and nothing starts while Flow's own test pass is starting it. A PR whose author Flow does not trust
  still waits for Run their code (section 6), and no setup, a failed start and every slot in use keep their own words.
  After that the reviewer clicks through the change.
- **Screenshot to a comment** attaches the screenshot to a review comment draft.

**Test logins.** The credentials Flow used under the hood can be copied from this view. Build and review cards alike.
- When the card's test record (`test-record.json`) carries `logins` or `values`, the toolbar has a **Test logins**
  button (KeyRound; "Test values" when there are only values; the icon alone, still named, below 520 px). With
  none, there is no button: no empty state in the toolbar. It is there whatever the app's state, so the person can
  have the account before starting it.
- It opens a panel under the button: one plain line ("What Flow's tests signed in with. Throwaway accounts on this
  change's own app."), then each login (where, role, user, password masked as eight dots with Show the password,
  and where it came from: "Made by the test “<name>”", or "Comes with the app's seed data" for `seeded`), then the
  other values (label, value, its note and the tests it was used in). User, password and each value have their own
  copy button, which turns to a check for 1.5 s; copying a masked password copies the real one. Esc or a click
  elsewhere closes it, Esc putting focus back on the button.
  Nothing in a row is cut to fit: the role is a line of its own under where it signs in, and it, the user and each
  value wrap, so a role that is a sentence ("Viewer in two workspaces, without export rights") or a long email
  reads in full; the panel scrolls.
- Read in the renderer from the task's test-record.json (the flow-file route; test-report.md's JSON block on a card
  from before the record) and again whenever a test pass ends or
  reruns a scenario; parsed by shared/test-logins.ts, which drops rows of the wrong shape, lists the same account
  once and cuts at 40. Contract: `logins: [{where, user, password, role?, made_by, note?}]`,
  `values: [{label, value, used_in?, note?}]`, both optional. Shots: docs/ux/test-logins-*.png.

**A chat drives the browser.** A card's chats (Plan and the person's own, section 37) can use the card's app when
asked: "click through checkout and tell me what breaks", and the person watches it happen in the pane.
- *Which browser.* The agent browser Flow already shows live in the pane (the service's headless Chrome, section 4),
  through the Playwright MCP (`config.playwright_mcp`, pinned) on its debugging port (`--cdp-endpoint`), the one the
  tests use. Never Electron's own debugging port, and never the person's Chrome: the pane, its sign-ins and the
  person's own accounts stay out of reach. For a turn that gets the browser (below), the service opens the agent
  browser when the app runs and its code may run (`chat_browser_up`), in the background, so the turn never waits
  for Chrome: it leaves `starting` beside the browser's state while it opens it, and the engine waits for the
  debugging port at most 5 seconds, only on such a turn (bin/flow `service_browser`, lib/flowchatbrowser.py). A
  turn that goes without opens nothing; the pane still opens the browser itself when the person opens it. With the
  browser set to Claude in Chrome (`browser_mode() ==
  "chrome-extension"`, a terminal's choice) there is no shared agent browser, so the chat gets an isolated headless
  one that nobody watches.
- *Where it starts.* A turn sends the page the pane shows (`at` in the turn's body, the app's or a stack page's
  address; `--pane-url` on the command), and the agent opens its own tab there. An address that is not the card's
  own is dropped.
- *The live tab.* At the chat's first browser step (a `mcp__browser__*` tool call in the stream,
  `shared/pane-tabs.ts startsBrowserStep`), the pane opens **Flow's browser** as a tab of its own, after the card's
  app and pages (`placeLive`), and shows it (`chat-browser.ts watchTurn`, `openInPane(task, {kind: 'live'})`). While
  the turn uses it, the tab pulses, the toolbar says "Flow is using it" and a ring goes round the page; when the turn
  ends the pane says "Flow finished. The page stays here; Take over to use it." and the toolbar just names the tab.
  **Take over** / **Hand back** work as during a test (Shift+Esc). The tab closes like a page opened beside the app;
  a test pass still takes the app's own tab ("Flow is trying it").
- *Limits.* The MCP gets `--allowed-origins` with the card's own origins only (`app_origins`: the app, its API, the
  running apps and web apps of a card across repositories, and the stack's pages; never its mocks), joined with `;`.
  In the pinned 0.0.86 it routes every request of the browser's contexts, subresources included, and blocks the
  rest. It is not a security boundary (redirects are not checked), and an app that needs an outside page (a CDN, an
  identity provider outside the stack) cannot load it in this chat. Every tool goes without `browser_run_code_unsafe`
  (`CHAT_BROWSER_OFF`), which runs code past `--allowed-origins`: the pinned 0.0.86 has no switch for one of its core
  tools, so Claude gets it in `--disallowedTools`, Codex and Antigravity in the server's disabled tools, and Gemini in its
  `excludeTools` (bin/flow `mcp_servers`, lib/flowrunners.py).
- *Signing in.* With test accounts only, named to the agent in this order: the logins saved for the change, the
  `logins` of its test report, then the stack's login file or accounts (`chat_login_lines`). Never a password in the
  prompt, and never the person's own accounts.
- *Told when it changes.* What the chat may do in the app is told on its first turn and again only when that changed
  (the app stopped or started, the code became runnable); when only the pane's page changed, one line says where it
  is now. Kept with the chat (`browser` on a chat's record and on the plan's and the discussion's state).
- *Only when the turn needs it.* Starting the browser's MCP server costs every turn time, so a turn gets it only when
  it needs it, on every tool alike (Claude's `--mcp-config`, Codex's `-c mcp_servers.*`, a file of the run's own for Antigravity and Gemini;
  lib/flowchatbrowser.py `wanted`, which the service asks too before it opens Chrome): the message asks to try,
  check, click, open or look at something in the app (the
  browser, the app or the page named, "try it", a click, a screenshot, an address; or a verb of doing or looking
  next to a thing only the app has, such as a page, button, form or setting), or the conversation's last turn drove
  the browser or asked for it, or it drove it within the last 15 minutes (`browser-use.json` in the task folder, by
  session, written after each turn from the tool calls in its stream). Any other turn starts without it, without even
  reading the app's state, and is told once: when the person asks for something in the app, say in a line what it
  is about to do and end the reply with the line "I need the browser for that." (`BROWSER_ASK`). The person never
  has to ask again: Flow reads that line when the agent finishes, says `browser_continue` in the stream, and runs
  one more turn of the same session with the browser ("You have the browser now; carry on with what they asked.",
  bin/flow `run_turn` `browser_later`, `browser_follow`), opening Flow's browser itself when it isn't open, on
  whatever the tool. It is one turn: no `turn_start` of its own, one `turn_end`, never carried on
  twice. The app reads it as one answer (`shared/chat.ts`, `browser_continue`): the ask line is dropped, the turn
  runs on, and its time is both parts'. When the browser can't be had after all (the app stopped, the code may not
  run), the carried-on turn is told why and says so instead. The heuristic only decides how fast a turn starts: a
  miss costs a second start of the agent, not a message.
- *No app running.* The chat has no browser and is told to say the app is not running and to offer **Try it** at the
  top of the card.
- *Code that may not run.* A review of a PR whose author Flow does not trust gets no browser until Run their code
  (section 6); the chat says so. Repository chats (section 37) and threads never get one.
- *In the chat.* Each step reads as what was done, by path on the app's own pages ("Opened /orders/42", "Clicked
  Pay", "Filled in 2 fields", `shared/chat.ts browserWords`), the work row counts them ("took 5 steps in the
  browser"), the live status says what it is doing ("Clicking Pay…"), and a screenshot a step returned shows small
  under the work row (the last three), opening full size on a click.
- *Other machines.* The turn runs on the card's machine with that machine's agent browser and the slot's own
  addresses, and the pane reaches it through the same forward as during a test, so nothing is left out.
- No new route: `at` is an optional field of the existing turn bodies, noted with API level 16 (raised for
  /api/machine/testing); an older engine ignores it. Demo: `src/main/fixtures-chat-browser.ts`. Tests:
  `tests/chats_test.py` (browser), `tests/unit/chat-browser.test.ts`, `tests/e2e/chat-browser.spec.mts`. Shots:
  `docs/ux/chat-browser-driving-*.png`, `docs/ux/chat-browser-done-*.png`.

**Other machines (section 13), designed now and built with machines.**
- The main process resolves a card's URL through its machine's SSH connection. It forwards the slot's web and
  API ports to local ephemeral ports. Hostnames, cookies and the agent's view stay identical, and the user never
  sees a port.
- As built (81efe95): a PAC script cannot route `localhost` or `*.localhost`, because Chromium always sends
  loopback direct. Instead, each remote card's own session has a fixed proxy rule with `<-loopback>`, pointing at
  a small proxy in the main process (one per machine). In that session every loopback host means the machine,
  and its port is forwarded on first use. Other hosts go out direct. The proxy also tunnels CONNECT and
  websockets. It requires a per-run credential that the card's session supplies, so no other local process can
  use it.
- The agent browser's CDP endpoint goes through the same forward.
- So the preview resolver is a main-process module with a `local` implementation now, and an `ssh` one later.

**Engine work (B-series).**
- `lib/flowpreview.py` holds the slot actions for a task: start, stop and restart, with NDJSON progress. It also
  holds the slot state:
  `slot: {state: none|no_setup|starting|running|failed|stopped|busy, url, api, error, log, holders?, pages?}`.
  Review tasks get a slot on the PR head.
- **The stack's pages.** A running slot's `pages` are its pages beyond the app, for the pane's named tabs
  (`shared/pane-tabs.ts` StackPage, `{id, name, kind: app|mail|tool, url, count?, repo?}`), worked out by
  `flow stack ls --json` from the profile (STACK.md, "Pages"): the other `web_apps` (kind `app`, named by their name in
  plain words), the mail catcher ("Mail inbox", with `count`, the emails it holds, as `flow stack mocks` reads them: a
  mock that is one, else the machine's MailHog from `mail` while it answers), and the tools the profile's `pages`
  lists ("Database admin"), each published per slot on 127.0.0.1 as a mock is. A card across repositories lists each
  running repository's pages with `repo` and the id `<repo>/<id>`, and the machine's one mail catcher once.
  `toAppState` carries them as `AppState.pages`. The main process opens one by its id (`app-page`, Previews.page) in
  the session of the app it belongs to; on another machine each page's port joins the ports the card's proxy
  reaches, with its session and credential, as a mock's does. Ports never reach the UI's words; `url` carries the
  address.
- Routes: POST `/api/tasks/<id>/app {action}` streaming NDJSON, the state in `/api/tasks`, and an event
  whenever the state changes.

**App work.**
- The browser pane: one component, both drivers, path-only address bar (the full address for a typed one), one
  strip of tabs, the states above, and Comment on this screen.
- The preview resolver (local now).
- The ⌘B split on cards.

## 17. Behaviour first

Flow is primarily about the person becoming a behaviour engineer.

The main purpose of Flow, both for building and for reviews, is to abstract away line-by-line diffs. The engineer
thinks about how the system behaves and how its parts touch each other. The agents underneath do the
line-by-line writing and review. The UI is for validating behaviour and seeing the decisions. This
section overrides anything in sections 5 to 16 that leads with code or with GitHub's
view of the change.

**What a card leads with (build and review alike):** a **Behaviour** view, the card's first content once
there is any. It is rendered natively in the app's own theme, from the walkthrough data flow already writes
(`DocBuilder`: story, overview, sections surface/flows/risk/raise, tests). It no longer sits in an iframe with
its own theme. Top to bottom:
1. **What changes**: the story and overview. Who is affected, what they can do now, and before → after.
2. **What users and clients touch** (`surface`): screens as screenshots, and contracts beside their nearest
   sibling.
3. **How the parts touch** (`flows`): the system diagrams per journey (Mermaid, rendered in the app's theme), with
   the decisions taken and their alternatives.
4. **Proof**: the test scenarios as behaviours ("an admin invites a member, who signs in"), each with its
   video and screenshots. Each scenario says what it proves, never which file it tests.
5. **Risks** and **Worth raising**: each risk answered with its evidence. Raising a point opens its
   conversation.

Since QA 2026-12-13 these parts are split by job across the tabs ("One job per tab" below): Behaviour keeps 1–3
and the proof (each behaviour's own on its row, and since 2026-12-18 the proof across the change in the folds at the
end of the same tab: there is no Evidence tab), and Decisions takes the risks to decide and the points worth raising.
- The code chapters (`chapters`, grouped by journey with files) are reference material. They sit folded at the
  end of How it's built as "Details by area" (behaviour/DetailsByArea.tsx; a link to a chapter opens it there), and
  only there do file names appear.
- The diff is View changes: the PR's size in the head row opens it, and with no size there a quiet "Changes" does
  (section 24).

**Build cards.**
- Before the build: Behaviour shows the plan's intended behaviours (acceptance criteria and test scenarios)
  plus the decisions.
- After the build: it shows the walkthrough, and the plan's criteria are ticked off by the proof.
- The app's service always asks for the walkthrough on app-started runs (`flow run --doc`). The CLI default
  `run_doc: false` is unchanged.

**Review cards.**
- Overview *is* Behaviour. The PR's GitHub state (state, CI, review decision, conflicts, reviewers) is a
  compact strip in the header.
- The PR's description is the top of Behaviour, "The author says" (section 32); its labels are in the header, its
  checks on Behaviour's header line, others' comments on Comments (there is no PR tab, section 15).
- Until Flow's reading is ready, Behaviour shows the PR description, labelled as the author's words, with
  "Flow is reading the change" and its progress.

**Findings and triage.** Each finding leads with its behavioural consequence: what goes wrong, for whom, and when
(`failure_scenario`). Its title is the short form of that same line, a statement (a behaviour change to confirm may
end in ": intended?"), and the line is not repeated when it says no more than the title. Its `file:line` waits
behind the row's `</>` control (places in the code, below), with the other places a finding merged from repeats was
found; the review's own account of the problem sits behind Details.

**Decisions** stay first-class: in Behaviour beside the flow they shape, and in the plan. A decision states
options and consequences, never implementation detail.

**Numbers that measure code** (`+additions −deletions`, files changed) are left off tiles. On a card they are one
quiet part of the head row, which opens View changes (2026-12-18, when the PR tab that held them went), and, before
Flow has read a review, a line under the author's words.

**The walkthrough is the centrepiece.** A person should be able to reason about a change because of the way the
app presents the PR. Flow review's walkthrough holds most of the detail
Flow has. It must feel native and better than the HTML page. The app is never a thinner copy of it.

Everything the page does today carries over:
- section navigation with counts;
- what a follow-up round changed, on the rows themselves: there is no version switcher and no "vN". The list is
  always the latest, and a row a round changed says "Changed since your last round" with what changed (its words,
  its proof, and the rules and contracts folded under it: "Now: …", "No longer: …"), to mark read again
  (section 28). The rounds themselves are on Comments (section 31);
- "The page against the code": a writer wrote each part and the check (by what checks the work) went over it. Show claims checked,
  corrected, disputed and not confirmed, plus the inline "(not confirmed in the code)" marks. These tell
  the reader what to take on trust.
- the Proof table (scenario, done, observed) with videos and screenshots;
- Details blocks;
- Mermaid, lazily rendered inside folds;
- highlighted code blocks;
- `</>` references to code;
- "Test it yourself".

**Contract gets the most prominence.** The UI and the API contracts are what users and clients touch, and
the hardest things to change once shipped. "What users and clients touch" renders each subsection as a real
component, not as Markdown tables:
- **Inventory:** a scannable table of surface, change, why and who's affected. Public contracts go first, and
  new, changed and removed each get their own badge.
- **Screens:** by journey, with large screenshots and states (default, empty, error, no permission, after).
  Changed screens show before and after side by side. "Open in the app" opens that screen in the card's browser
  pane (section 16), on the running slot.
- **API and other contracts:** each one is a contract card, one line until opened: its kind, method and path, and
  what it has ("3 errors · beside the most similar one"). Opened, it shows who can call it, the request beside the
  response (stacked when narrow) as an API call shows them (`components/Exchange.tsx` `Pane`), errors with status
  codes, which role sees which field, and the nearest existing sibling with the differences highlighted. A changed
  contract has Before and After as a toggle on its line, over the same request and response, the words that differ
  marked on each side; never the two interleaved. That is behaviour, so it is allowed here. A contract shown in a row
  whose own line names it and carries its chips (an API route's, a contract row on How it's built) is its body alone
  (`ContractView` `inRow`), the toggle over it when it changed: nothing the row says is said twice.
- **What changes for existing users:** situation, before, after; each row also has a title in the JSON block (its
  `statement`: who, what changes for them, what they notice), which the Behaviour tab lists it by.
- **Outputs:** emails, notifications, audit events and webhook payloads, as they will appear.

**Reasoning with it, not just reading it.**
- Any paragraph, diagram, contract or screen can be selected and asked about ("Ask about this"). This opens a
  conversation with that part quoted.
- On a review card it can instead become a review comment draft, anchored to the right file and line. Flow
  does the mapping, so the user doesn't.
- `</>` references open the code in a slide-over at that spot, inside the app. A secondary action there opens
  GitHub.
- **Places in the code are never shown until asked for** (2026-12-22, after rows of file chips under each choice and
  each behaviour filled more room than what the rows said; components/CodePlaces.tsx). Anywhere in the app, a row
  that is somewhere in the code (a choice made while building, what the change says on a behaviour's page, a fault, a
  choice worth a second look, a finding, a comment and its thread, where two repositories meet) shows one quiet
  control among its other actions: `</>` and how many places, seen while the row is hovered or holds keyboard focus,
  and while open. It keeps its room, so nothing moves as it shows; a screen reader hears how many places and whether
  they are open (`aria-expanded`). A click opens the places under the row as chips (the file and its lines, a linked
  repository's name first), each opening its code: beside the view in the code sheet, or on GitHub where the row is
  a pull request's; a click again folds them away. Words that mean something stay: "Same as: …" keeps its sentence,
  only the files it copies fold. The walkthrough's prose keeps its references in its own folded "Where this is in the
  code" lists (skills/walkthrough-doc), each a `</> code` mention, named by its file only in Details by area. One
  component draws every place (`useCodePlaces`, `CodeMention`, `placeName`); no view draws its own chip or writes a
  file at its line (tests/unit/code-places.test.ts).
- Worth raising and each disputed claim also open their own conversation.
- What the user decides there lands in the decisions view.

**A diagram up close.** A person can scroll through a diagram, zoom in, and ask about a specific part of it.
- A click on any diagram, or its quiet Expand in the bottom right corner, opens it full size over the card, titled
  with its kind and the part of the page it is in ("Sequence diagram · An export, from the click to the file"). It
  covers the page only (the card's column, when the browser pane is open beside it), never the top bar nor the dock
  of minimized questions at the window's foot: where the page is, Try it and the minimized questions stay in reach
  and work while it is open.
- It opens fitted. A pinch, or ⌘/ctrl with the wheel, zooms at the pointer; − and + (the buttons or the keys) zoom
  about the middle; Fit (or 0) fits the whole diagram again. A drag, scrolling, or the arrow keys move it. Esc closes
  it; while it is open, nothing else on the card takes the keys.
- The part under the pointer lights up in the accent: a message (its arrow and its words), a participant (its boxes
  and its life line), a note, a loop or alt block, a box, a group, or an arrow (its line, made wide to point at, and
  its label). A line at the bottom says what a click asks about.
- A click asks about exactly that part, as if its words were highlighted on the page and Ask pressed (InlineAsk's
  `askAbout`): the panel opens beside the part, over the view, with the part quoted and a line over the quote naming
  the diagram ("From the sequence diagram in “An export, from the click to the file”"). A message is quoted with
  who sends it to whom ("Members page → Acme API: asks for a members export"); an arrow with the boxes at its two ends.
  The thread is the one the same highlight would open (the behaviour row's, when the diagram is in one). Esc
  minimizes the question first, then closes the view. Where the page has no panel of its own, the view closes for
  the page's Ask slide-over.
- On a review, a click on a part shows the same bar a highlight shows, at the part: Ask, and Raise as finding (the
  line at the bottom says "Click to ask about or raise …"). Ask goes on as above; Raise as finding opens the sheet a
  highlighted passage's Raise as finding opens, the part quoted and the diagram named, over the view, which stays
  open. Esc, a click on the empty drawing, or moving or zooming it puts the bar away; `a` asks. On a build
  card the bar has Ask and Change (section 49); where Ask is all there is (a finished change), a click asks straight
  away.
- **Raise as finding** says what it is under its title: something you want the author to change, which joins your
  findings and which Flow drafts as a PR comment; nothing goes up until you post your review. A row whose words the
  walkthrough page never wrote (the record's own, a test) is raised as a finding of your own with the row quoted,
  never refused with "the quote is not on the walkthrough page" (2026-12-15).
- Code: `shared/diagram.ts` (zoom, fit, which part is under the pointer, where the bar at a part goes),
  `behaviour/DiagramView.tsx`, InlineAsk's `AskToolbar` (the bar, shared with a highlight) and `raise`;
  tests/unit/diagram.test.ts, tests/e2e/diagram.spec.mts, docs/ux/diagram-*.png.

**Engine (D1).**
- DocBuilder writes its `data` as `walkthrough.json` (until 0.5.3 also a page, `walkthrough.html`; Flow writes no
  page of its own now).
- `/api/tasks/<id>` exposes it, with its freshness against the current code.
- The service passes `--doc` to `flow run`.
- Plan JSON's acceptance criteria and test scenarios are exposed for the "before the build" view; they
  already exist in the plan.

**App (A14).**
- A `Behaviour` view: Markdown plus Mermaid in the app theme, and illustrations and videos from the task folder.
- It replaces the walkthrough iframe and becomes the first tab: build cards get Behaviour, Chat, Plan,
  Evidence, PR, Activity; review cards get Overview=Behaviour, Triage, Comments, Follow-up, Activity.
- Findings lead with consequence.
- The ± numbers come off the tiles and header.

## 18. The four questions

Code matters less than it used to; what the change does matters more.

Every change is judged on four questions. They organise the plan and the review, from the first plan to the last
follow-up; in the Behaviour view they are tags on each behaviour, not its sections (see "The Behaviour view, in
three layers" below):

1. **How does the system behave?** Journeys, how the parts hand work to each other, and the proof. From the
   walkthrough: story, overview, `flows`, the test scenarios.
2. **How does it look?** Screens by journey in every state, before and after side by side, and outputs:
   emails, notifications, payloads. From `surface`'s Screens and Outputs.
3. **How does it feel?** The journeys as videos. How long things take (observed durations from the test
   pass). What the user sees while waiting, when it fails, when it's empty, and when they lack permission.
   Copy and error messages, as shown. This is new: the test pass records per-step timings and the states it
   met, and the walkthrough gathers them.
4. **What are the rules?** What the system enforces, stated plainly with before → after:
   - who can do what (roles and permissions);
   - limits, validation and defaults;
   - the states a thing moves through (a state diagram);
   - invariants ("a member always belongs to exactly one org");
   - the contracts integrators build on (API, CLI, Terraform, webhooks, with their sibling comparison).
   Each rule carries its evidence: a test scenario, or the check against the code.
   This is new as its own part. Today the rules are scattered across `surface`, `flows` and `risk`.

**Where each question lives.**
- **Behaviour view:** organised by behaviour, in three layers (below). How a behaviour looks, feels and its
  rules are the tags its facets sit under when it is opened.
- **Plan:** plan-task states the intended answer to each question. The acceptance criteria and test
  scenarios are grouped under them, so the before-build view has the same shape as the after-build view, and
  the proof ticks the criteria off.
- **Review findings:** each finding names the question it threatens (behaves, looks, feels, rules) and its
  consequence. Triage groups them that way.
- **Decisions:** each decision names the question it settles.

**Engine (D2, behaviour track).**
- walkthrough-doc gains a **Rules** part (`rules`, with a word budget and a check like the others) and
  a **Feel** part (`feel`, built from the test pass's timings and states).
- `surface` and `rules` also emit a structured JSON block, so the app renders contract cards, the inventory
  and rules without parsing Markdown. (Since 0.5.3 these parts are their data alone.)
- The implement-plan test mode records step timings and the states it met in test-report.md's JSON.
- plan-task groups acceptance criteria by question.
- The review skills tag findings with their question.
- (Until 0.5.3, shared/walkthrough.html rendered the new parts for the CLI page; it is gone.)
- Old task folders still read.

**App (A14 continued).** Add the Rules part (rule cards, a state diagram, a permission table) and the Feel part
(videos with step timings, a strip of states met). Plan and triage group by question.

### The Behaviour view, in layers

The first version was too much at once. The four headed parts read as about four screens with everything open, with the same fact said about six times.
The view now answers "What is this change?" first and keeps everything else one or two clicks away. Build and
review cards read the same way.

### One job per tab

Whatever needs deciding belongs in Decisions (2026-12-13).

- **Behaviour is where you judge; Decisions is where you choose** (2026-12-18, rewritten on purpose: it said
  "Behaviour asks the person for nothing", and the proof lived on its own Evidence tab, so each behaviour was read
  twice). Behaviour says what the change does and whether to believe it: what it is, the behaviours, each opening to
  everything that proves it, with what the person can do about that proof on the row (Test again, Show it working,
  Add what you saw, Your step for a test Flow couldn't finish), and the change's proof that belongs to no one row in
  folds at the end ("The Behaviour tab, with its proof" below). Choices are never here: no approve strip, no points to
  raise, no risks to accept. Where things stand and what to do next is still the header's Next panel.
- **Decisions** holds everything that needs a choice, open first, decided below: the comments on the person's own
  pull request (Reviewers said, section 21), open questions, conflicts with other cards (**Settle it** › **Accept
  the change**), then the walkthrough's risks to decide and points worth raising, each worded as the choice
  (behaviour/ToDecide.tsx, `changeChoices` in shared/behaviour.ts):
  - a risk: "Accept this risk?" with **Fix it first** / **Accept it** (**Raise it** / **Accept it** on a review);
  - a point: "Raise this?" with **Raise it** / **Drop it**; on a review "Comment on this?" with **Comment on it** /
    **Drop it**.

  Either answer records the decision (question `Risk: …` or `Raise: …`): the choice then says what was recorded, and
  on the next visit it is with the decided ones. Raise it and Comment on it also open their conversation, the
  discussion on a build or the drafted comment on a review. Nothing goes to GitHub from here.

  **What each answer does, said on it (2026-12-18).** Each button's hint says what it does (shared/choicewords.ts
  `choiceHint`), and once recorded the row says it and what follows (`choiceDoneLine`), in place, in every stage:
  - **Fix it first** (a risk, on a build) is a fix to make, not a note. The engine writes it into the discussion's
    notes as a pending `change` point that names the risk (`risk`, the answer's `subject` or question; `record`, the
    decision's id; its note says what happens if it goes wrong, from the answer's quote), and the discussion makes it
    with the findings' fixes (bin/flow `sync_risk_fixes`, `pending_changes_line`). The card's stop then says a fix is
    not made yet, with **Make the fixes**. `POST /api/decisions` answers the decision with `fix: "pending"`: the
    answer and its point are written at once, whatever runs (section 43). The row says "Recorded: Fix it first. Flow makes this fix with the
    other fixes you chose, or now with Make the fixes." It opens no thread: **Ask about this** is there for that.
    Answered again with Accept it before the fix is made, the point is taken out; Fix it first twice is one fix. The
    risk's point is not listed again among the decisions (the record's `Risk: …` decision is the one).
  - **Accept it** records only: "Recorded: Accept it. Nothing in the code changes."
  - An engine that cannot record the answer (no `/api/decisions`, `recorded: false`) is said in the row, and the
    buttons stay: the answer is never shown as recorded, nor sent to the chat in its place.

  The just-answered rows stay on the page until it is left, also when no other choice is left, so a click always
  shows that it took; the answer itself lists under About the work. Every choice also has **Ask about
  this**, in view, which opens a thread with Flow about it in line under the choice, before or after choosing; the decided rows' Ask is in view too, not only on hover. The
  risks with nothing to decide are one quiet line, "Risks checked", with the list a click away; that list never
  shows again a risk the choices above it still ask (`riskChoiceId`), only the ones answered or with nothing to decide.

  **Earlier answers to the walkthrough's choices** (2026-12-18). A later pass (a review round, a test pass, a fix)
  rewrites the walkthrough and may reword and reorder its risks; an answer the person gave stays theirs. Each risk to
  decide has a key in the Risks part's JSON block (`{"part": "risk", "decide": [{id: "RK2", risk, level, what,
  since}]}`, skills/walkthrough-doc Platform risk): the writer of a rewrite is given the risks the page asked before,
  each with its key, and keeps the key of a risk that is still the same risk however it is worded (bin/flow
  `earlier_risks`); a new risk takes the next unused number. `since`, when the page first asked the risk, is carried
  from the page written before for a key it keeps, else stamped when the page is built (`risk_since`). A risk's card is
  `risk:RK2`, and its answer is recorded with that key as the decision's `subject` (lib/flowrecord.py add_decision
  takes `risk:<key>` or a point worth raising's `raise:<key>` only); a later answer under the same subject replaces it, newest wins. Which earlier answer is
  about which card is the engine's, as for every kind ("Answered once", section 19): the record's `choices` carries
  each card's standing, and `matchChoices` reads it.
  **One name per risk** (0.5.8). The risks are the rows of the "Needs a decision" table, each named once, by flow
  (lib/flowitems.py `risk_items`): the block's key for the row in the same words (else in the same place, when both
  list as many), and `risk:N` by its place for a row the block gives none, as an edit can leave the table ahead of
  its block. The listing the app reads (walkthrough.json `items`), a thread's lookup (`resolve`, `is_item_key`) and
  the record's cards (lib/flowrecord.py `walk_choices`) all take them from there, and the app takes each risk's key
  from `items` (behaviour.ts `parseRisks`, `RiskRow.key`), never numbering one itself: a risk card's Ask, its
  read-ahead and the engine's placing of it under a finding name the same risk. A by-place key is never a `subject`:
  only a block's key carries an answer across rewrites.
  1. **By key** (tier a): the answer recorded under the card's subject, counted as answered with no click while the
     wordings still share a fifth of their meaning words; the writer was handed the earlier table and said it is the
     same risk, and the floor catches a key given to a different risk by mistake, which then asks as below.
  2. **By words** (tier b): the answer whose question has the same words: an answer from before keys, and a point
     worth raising, which has no key.
  3. **In other words** (tier c): the card shows "You answered this before as: Accept it" and "It read then: …",
     with **Keep "Accept it"** and the other answer. Keeping records the same answer for the card as it reads now and
     replaces the earlier one (`supersedes`), and opens no conversation. Until then the card counts as open, for the
     tab's count and Approve's.

  An answer goes to one card only. A card none of them matches is **New** (a badge beside its ask) when the page first
  asked it after the person first answered the page's choices, else simply open: it was there when they went through
  them, or when it was first asked is not known (a point worth raising, a page from before keys). Answers nothing on the page matches any more are one line above "Risks checked", "2 earlier answers no
  longer match a risk on the page", which opens to each, its words then and what was chosen: never dropped without a
  word. A new answer on a card that was answered before in other words, and goes against that answer, says so under
  it: "This changes your earlier answer, Accept it." It replaces the earlier answer, so the two never stand as a
  conflict; the conflict banner (section 19) is for decisions that disagree across questions, and this line is the
  same thing said where the person just clicked. A review's Findings tab reads the risks and points it restates the
  same way (`answerOf` in record/Findings.tsx).
- **The Behaviour tab, with its proof** (2026-12-18; until then the Evidence tab, which answered the same question,
  "is each behaviour proven, and how?", a second time). One list, top to bottom (behaviour/Layers.tsx `WhatItDoes`,
  record/Evidence.tsx `ProofProvider`):
  1. **The header line**, on the heading's line: the tab's progress and Next unread (section 28), **Test everything
     again** with its line (the code changed since the last full test, or Up next), **Add what you saw**, the one
     out-of-date line ("The code changed since 1 result; …"); while a pass nobody clicked a row for runs, its one
     progress line, which opens "All N tests Flow ran". **No checks** (0.4.3, "focus on the feature, not what is
     GitHub's"): the project's own checks (the test rows the pass ran as the repository's lint, formatting, types,
     build or suites, `via: suite` or `command`, marked `project_check` by the engine; shared/evidence.ts
     `isCodeCheck`, `isCheckRow`) show nowhere, not in the out-of-date line, not in "All N tests Flow ran" or its
     count, and are never read (no `e:checks`; an old mark is ignored). GitHub's checks are only in the pull request
     sheet (components/PrSheet.tsx `CiChecks`); the engine no longer makes evidence of them, and an older record's
     `ci` items are hidden the same way. The implement-plan skill still runs the project's suites while it builds, as a
     safety net; their results just aren't shown.
  2. **The rows, the ones that need the person first**: one that fails, needs the person, is not proven or out of
     date, or changed since it was read. Past seven of those, the first six show, then "+N more". The proven rows
     fold behind one line, "5 more, proven" ("All 6 proven" when nothing needs the person), which also says, quietly, how
     many of them are not read yet: "5 more, proven · 4 unread" ("All 6 proven · 4 unread"), "5 more, proven, all read"
     once each is (a row changed since it was read counts as unread; with no marks, as on a done card, it says neither;
     shared/readmarks.ts `provenFoldLabel`). A row that comes to need
     the person stays among the first while the tab is open, so marking it read never moves it from under the pointer.
     A closed row looks as it always did: its claim, its status chip, Mark read and Ask. What the person can do about
     its proof shows only when it is opened (Layer 2 below).
  3. **The closing folds, in this order**, each closed until asked for, with no read marks of their own except the
     second's items:
     - **All N tests Flow ran**: what was Evidence's By test view (record/Tests.tsx): the pass summary ("Tested 8
       cases: 7 passed, 1 couldn't"), each test in one line opening to its full run, the Up next queue, and the cases
       the person added that have not run. The header's run line opens it; a failing test opens it by default; a link
       to a test (`test:T3`, from the chat, a finding or the Next panel) lands here, on that test.
     - **Not tied to a behaviour**: proof the record ties to no behaviour row, failures first and the fold open when
       something in it fails, is unread or waits on the person. Nothing is attached to a row by its words: a wrong
       match would mark a row Proven. Each item has its own Ask and its own read mark (`u:<id>`).
     - **Everything the tests captured** (behaviour/Captured.tsx), with a small switch, Screens · Videos · Timings ·
       States · Words (and Sent, what it sends), only the kinds with something in them, each counted. Each
       behaviour's own share of these also opens from its row.
  4. **+ a behaviour to check**, last: the person says what they expect in their words and Flow drafts the test
     (draft-scenario), ready to run in one click or to correct in a line. Kept, it proves the behaviour it is about,
     on that row; a case that proves no behaviour lands in Not tied to a behaviour.

  Details by area is How it's built's. Review cards show the same tab (their `read` tab), with Run their code and the
  not-run state at its top. A timing or state from a test that did not pass, or that was staged (data, a trigger or a
  clock set by hand to stand in for a real-world condition), never reads as a step that worked: its row keeps its
  place with a badge (**Failed in testing**, **Waiting on your step**, **Skipped in testing**, or **Staged**), what the
  test saw in place of what it shows meanwhile, and "Set up to stand in for …" naming the condition; Timings' lead
  counts them, and its slowest step is one that worked. The record's row says the same in its words ("Re-check the
  order: 0.0 s (failed in testing; set up to stand in for a server clock running behind the database)"), and the HTML
  page's table of timed steps shows a scenario's result beside its name when it did not pass. The walkthrough-doc
  skill writes the Feel part the same way, and its check flags a row that hides it (`feel_outcomes` in bin/flow
  marks the rows from the test report, so this holds whatever the writer did).
  A timing is a behaviour only when a person or a caller waits for it (issue 46). How often a background job runs, or
  how long it waits between runs, is a rule of the job, which the walkthrough states in words ("The sync runs once an
  hour, not every 5 minutes"); a Feel row the walkthrough marks `background`, or a wait of 15 minutes or more, is not
  in the record at all. An older record's row of that kind reads "Between sync runs lasts about 1 hour", never "takes
  3600.0 s", and a state whose words are only "No output" reads "<place> shows nothing", with when if the state says
  it ("Orders page shows nothing when it is empty"); `behaviourTitle`. An opened behaviour shows Before and Now only
  when it has both: a side that says only "Nothing" is no side, so a new rule shows only Now, and a wait or state
  shows what it shows under "Meanwhile it shows" or "It shows", never "Before: Nothing" (record.ts `shownBeforeNow`).

No count is said twice: no summary line on Decisions or Behaviour (the group headings count), a decided decision's
quote shows only when it adds to the answer (`quoteAdds`), and a proof row shows one result. The words are the
things themselves, never the four questions as labels: a facet is tagged Changes, Screens, What it sends, Waits,
States, Journeys, Wording, Still holds, What clients call or What it touches, and a case for existing users is under
Affects.

**Layer 1: the first screen.** At 1440 × 900 it needs no scrolling (an e2e check on the proof card and
members-csv).
1. **What it is.** One headline sentence and one line of scope. They come from the overview's `### In one line`
   (`**Headline:**`, `**Scope:**`). An older walkthrough falls back to its "Fix:" and "Unchanged:" bullets, then
   to the story's "what happens now" sentence. Try it is the top bar's alone, on every tab: the tab has no
   second one (QA fresh P1).
2. **What it does.** One line per behaviour the one count counts: the plan's criteria, then the record's other
   standalone behaviours, the ones that need the person first and the proven ones folded (above). Each line has one
   status chip ("Proven", "Not proven", "Out of date", "Fails"), never
   "Proven · test, code check", and no "Seen in N screens…" line. A line wraps to two lines before it is cut, and
   shows in full when open; beside it, the chips go under the words, lined up with them, when the card's column is
   narrow (the browser pane beside it, section 16), with Ask and Raise on that line too. A row that isn't
   proven says why (`why_not`) in one muted line. What ran on code that changed since is one sentence there, however
   many pieces it is: the one piece by name ("The test ‘Too-long name’ ran on older code."), else how many ("6
   checks ran on older code."), each piece counted once (lib/flowrecord.py `older_code`; the app says an older
   engine's sentence-per-piece the same way, record.ts `olderCode`). While a test run goes on that tests the row
   again, "Retesting now." follows it (autoprove.ts `rowTesting`). Which pieces they are is the row's evidence
   chips, once it is open, each named once. Past seven rows that need the person, the first six show, then "+N
   more". The things around the change are one quiet line at the end ("+ 5 things around it, unchanged"), which opens them in
   place: the record's `context` rows, a rule the change keeps and a case for existing users that stays the same
   when either stands alone (record.ts `isAround`, lib/flowrecord.py marks them `context` too), and what the
   walkthrough keeps that the record does not hold.
3. **Nothing below it.** Behaviour answers "what does it do for people?". No How it works: the
   walkthrough's rules, contracts, cases for existing users, state diagrams and who-can-do-what are folded into the
   rows they belong to, and what the code touches is How it's built's. The change in the walkthrough's own words
   (its story, overview and "What each input gets") is behind one quiet "As written" under the scope. A decision that conflicts with another card's shows on its row's signpost ("A decision conflicts"),
   which opens Decisions at it.

**Layer 2: a behaviour opened in place.** It is an accordion, and several rows can be open. An opened row shows
everything about that behaviour, so the same fact is never said in a row, a rule card and an existing-users table:
- **Before / Now**: its own, else the one rule it changes (that rule then not said again under it). It has no Ask
  or Raise of its own: the row's, just above it, quote it with the row's words, so the opened row shows one pair;
- its screens' thumbnails (else, when the record holds no proof of it, its scenarios' shots and recording, or the
  first two requests its first API or command-line test made, with their responses);
- **What proves it**, right under its before and now (issue 29; everything the Evidence tab's row had, 2026-12-18,
  record/Evidence.tsx `RowProof`, shared/evidence.ts `rowEvidence`):
  - **Your step**, first and opened, when a test of it Flow couldn't finish waits on the person (section 19, "Your
    step"): inside the row it proves, never a panel at the top of the tab. A row with a step opens by itself, and the
    Next panel's line about it opens Behaviour at that row.
  - What the person can do, on the line under "What proves it": **Prove it** or **Test again**, **Try again** where
    Flow already tried, **Show it working** for a row only found in the code, "Also rechecked by this run" while a
    test that proves it runs, and why Flow could not ("Needs you to try it: …", which scrolls to its Your step).
    Beside them, how it is known, in one honest chip, where it says more than the row's own (shared/showit.ts
    `proofKind`): "Shown working", "Tested", "Found in the code", "Not tested by Flow" or "Needs you". The closed
    row's chip says only whether it is proven; opened, a row only read in the code is never just "Proven".
  - **One line per piece of proof**: each test and what the person saw, with its name and when, and its result where it does not hold (never the engine's "holds"); a check of
    the code, a contract and CI a line each; a row found only in the code, the line that says so with its screenshot
    (CodeProof.tsx). Only failing or needs-you proof is open; a click opens any other. An opened test shows its full
    run (record/Tests.tsx `RunDetail`): its steps and timings, its checks each with its own result, the requests it
    made to mocks, its recording and screenshots (opening the shared viewer) and what it sent. A failing test says in
    plain words what should have happened, what did and why, with the finding that covers it. Each line has its own
    Ask and Test again.
  - **A test shows in full once**, under the first row it proves (the "home" map, record/Evidence.tsx); the other rows
    it proves say "Also shown by" it, a click away.
  - Its facets' own proof under their names, and a screen's parts, each a line that opens.
  - Then the code that enforces its rules. With no proof in the record, the walkthrough's own scenarios stand in;
- its state diagram and who-can-do-what table when those are folded into it;
- **Affects**: its cases for existing users (who, then what they got before and get now; just who when that is the
  row's own now), and who calls its contracts;
- the journeys and what it sends that name it;
- its other facets under small tags that name the thing (Changes, Screens, Waits, States, Wording, Still holds,
  What clients call, What it touches); a contract it changes names itself with "Request and response", which opens
  How it's built at it;
- the evidence chips behind its `why_not`, each bringing that proof into view in the row.

**Its status chip opens it, never another tab.** A row's Proven / Fails / Not proven chip opens the row at What
proves it and brings it into view. Where a row still sends the person to another tab (a chip on a facet or on How
it's built, Request and response), that tab shows "← Back to Behaviour" (or How it's built) at its
top, staying in view as it scrolls; it returns to the same row, the rows that were open open again, at the height it
was on the page (components/record/store.ts `jumpTo`, BackTo.tsx). Going back by the tab itself does the same.

**Which row an entry belongs to** (shared/fold.ts `foldIntoRows`, tests/unit/fold.test.ts) comes from the links the
walkthrough and the record already hold, in this order: the row is the entry (a rule standing alone); the record
files it as a facet (`shows`, `facets`); the record files it around the change; the walkthrough's own `criteria` on
it (a criterion, or a rule naming its rows); a row that goes by its id (`refs`); for a contract, the rows of the API
route that shows its request and response. Only an entry nothing links (an older walkthrough without ids) is matched
by its words, and only to one row it clearly restates (three in five of its words, rare among the rows, no close
second). What belongs to no row is a row of its own when it changes something people or clients see (marked
`data-from="walkthrough"`, not in the record's count), and one of the things around the change when it keeps
something as it was. An API or database change an outside client would notice is in both places: a Behaviour row
saying what the client sees, and What it touches on How it's built with the technical detail.

**Read marks see what is folded in.** A row's read hash includes its facets and the walkthrough's share of it, each
by its stable id and what it says, sorted (readmarks.ts, fold.ts `foldPrint`). A review round that rewrites the
walkthrough reopens only the rows whose folded content changed, not those it reorders; a row with nothing folded in
hashes as before.

Every piece can be asked about. Every screenshot and recording, in a row or in a fold, opens in one shared viewer
(components/Media.tsx): in a list (a behaviour's history, what was followed) a recording is a small poster with a
play mark and no native controls; one click opens it large and plays it; ←/→ move through that item's media; Esc or a
click outside closes it. Where a recording is the proof of what is open (a behaviour's detail, a test's details in
Your step), it is the player itself, first, never behind a click (0.5.8, "Video first" in section 4.9).

**A test with no screen still shows its proof.** A scenario run through an API or a command line records what Flow
sent and what came back (`exchanges`: `{kind: http|cli, request, response, status?}`, up to four, each part cut to a
few kilobytes, credentials hidden by the engine, lib/flowscenarios.py `exchanges`). Wherever a UI test shows its
screenshots (its line under What proves it, its test in All N tests, and a behaviour's media when none of its tests has
screenshots) it shows them. An API call is one line, as a network panel's row: `POST /orders/42 → 201 Created · 84 ms`
(the method, the path, the status in words with a dot in its tone, and the time Flow measured; components/Exchange.tsx,
shared/exchange.ts). One click opens it: the request beside the response (stacked when the column is narrow), each
body pretty-printed (JSON indented and highlighted), the headers behind their own "Headers (n)", a body past 16 lines
cut with "Show all · N more lines". A request with no body is one line over the response, which takes the width. A call
seen before the change too has Before and After as a toggle on its line over the same view, the words that differ
marked on each side. Nothing is formatted until it is opened, so a page of calls costs a line each. A test with no
checks of its own shows every call it made, each its own line in the order made, so the one that proves it (the second
export, refused with 409) is never left out behind the first. Nothing a test captured is left out: a screenshot or a
call no check names is the test's own, on its line after its checks', in the test's words; checks that name none take
one each, in order, only when there are exactly as many (lib/flowpage.py `case_frames`). Three layouts were
compared on the demo data: tabs (Request, Response, Headers) hid the request and put Before and After two toggles deep;
a "what changed" list of fields was quickest for one flat JSON object with a Before but said nothing for most calls,
which have none, nor for nested or text bodies; side by side shows the whole call at once, and the word marks give it
the "what changed" reading where there is a Before. A command the tester could only write down (kind `cli`) plays as a
terminal session (below, "A command shows its own recording"). Tests: `app/tests/unit/exchange.test.ts`,
`app/tests/unit/exchanges.test.ts`, `app/tests/unit/evidence-at-rest.test.ts`, `app/tests/e2e/record.spec.mts`
(screenshots `docs/ux/evidence-exchange-closed-*.png`, `docs/ux/evidence-exchange-open-*.png`,
`docs/ux/record-exchanges-*.png`, narrow).

**No facet is out of reach.** A rule standing alone is a row of What it does, its cases for existing users under
its Affects. A row finds its facets by its own id only, so a flow named in a criterion's refs never lists that
criterion's facets. An e2e check walks every facet in the proof card's and members-csv's records. Each one is on
the page within two clicks: the fold its behaviour is in ("+N more" or the proven rows), then its behaviour.

**On a done card** (Done.tsx `cardEnded`), the worktree and the stack are gone, and nothing waits on anyone. So the
view offers nothing that needs them: no Try it, no Open in the app, no Update or Write them now, no Run or add a
case, and no choice on Decisions. Everything it did stays readable and askable (done.spec).

**The walkthrough keeps itself up to date,** so nobody clicks Update again and again. Once a build card's walkthrough is out of date, `flow home` writes it again by itself (`flow doc`, on the card's owner's schedule, section 43: no app window needs to be open) after
the code has been quiet for 30 minutes (`walkthrough_settle_minutes`; FLOW_DOC_SETTLE_SECONDS for tests). Quiet
means no code-changing stage or test pass has finished, no commit was made, and no file in the card's worktrees was
edited. It waits while anything else runs for the card, a chat turn included, and stops if you start something while
it runs (2026-12-19): the run Flow starts is marked (FLOW_AUTO_DOC) and looks every couple of seconds for a build, a
test, a discussion, a chat turn or a walk on the card (lib/flowautodoc.py `yield_to`); when it finds one it stops its
writers and ends, the mark goes back to "Updating soon", and it tries again a whole quiet window later
(`yielded_at`; never shown as a failed try). Update now, `flow run` and `flow review` never give way. It never runs in
Planning or on a merged or done card. It runs one card at a time per machine. A try that leaves it stale is shown once
and is not repeated until something new lands (lib/flowautodoc.py, Api.doc_later, `walkthrough.auto` in the card's
status, tests/autodoc_test.py).

**An update rewrites only what changed** (2026-12-19). A new version of the walkthrough starts from the last one
(bin/flow `DocBuilder.carry`): the outline keeps its chapters, a file no longer in the change leaves its chapter (a
chapter left with none goes), and the changed files no chapter covers get a chapter of their own, **Also changed**. A
part is copied word for word, its check included, when none of the files it describes changed since it was written
(each version keeps that in `basis.json`: a chapter's files, the files a section names, the whole change for the
risks, the points to raise and Feel; `doc_part_files`); the others are written again. The risks and the points to
raise, which sum up the whole change and which any commit can change, always get a light refresh: their writer is
given what changed and edits only what that makes wrong (the skill's Refresh section), and the check goes over only
the passages it changed. A one-file commit costs one chapter and two small edits, not the whole page. **Update now**
(`flow doc --force`) plans the chapters again and writes every part, each beside the one shown and in its place only
once written, so a part whose writer fails keeps its words; a card spanning several repositories, or a version
written before `basis.json`, is written whole (tests/run.py doc_incremental_test).

**A follow-up round follows the same rule** (0.5.6, `parts_reached`, the one place that decides it for both). The
round looks up, in what each part was written on, which parts describe a file its commits changed. It updates only
those, the parts one of your points names, the risks and the points to raise, and writes the new chapter for files no
chapter covers. Only parts whose text changed go to the check: a part the round left alone, or whose update
changed nothing, keeps the check it passed. Feel rests on the test results, not on files: a round whose end-to-end
pass has new results writes it again from them, and any other round keeps it word for word. The round keeps
`basis.json` for its version too, so the next round is a lookup as well (tests/run.py followup_parts_test). A stale walkthrough is not a banner (section 30): a quiet mark on the headline's line,
"Updating soon" while Flow waits to write it again, "Out of date" when its own try did not finish, with when it was
written ("Written before the latest test pass (2h ago).") in its tooltip and **Update now** a quiet icon button beside
it. While it is written, the mark is a muted "Updating…" with a spinner (StaleMark.tsx, shared/autodoc.ts
`staleMark`). How it's built (section 19) is read from the same walkthrough, so it carries the same mark and Update
now beside its lead line: after a review fix or a discussion's edit it never shows the older version as current while
Flow waits to write it again. A review card's walkthrough is kept up the same way (after a test pass, say), with the same marks;
"May be out of date" is left for a card Flow keeps no automatic update on (a done card, an older engine). While the
walkthrough is being written and nothing else runs, the Next panel shows the person's own next
step with no note. It shows "Writing the walkthrough. Nothing needed from you." only when there is nothing else to do
(autodoc.spec; the demo's FLOW_APP_DEMO_STALE).

**A walkthrough that could not be written whole says why.** Each part is written by its own writer, and one part's
failure is that part's alone (2026-12-17): a writer that stops, gives back nothing, or whose output flow cannot save
fails only its part, and flow goes on collecting the others, cuts them to their budgets and checks them against the
code; an output that did not land is removed, never left as a `.tmp` file, and `skill.json` records every part that
was written, so a rerun writes only what is missing. Flow keeps what the build left unwritten in the parts' folder
(`build.json`: why the whole build stopped, if it did, and each part it could not write with why; bin/flow
`doc_outcome`), and the walkthrough's data carries it as `stopped` ({reason, parts}), with `missing` on each chapter
it could not write. The app says it once, above the reading and How it's built: one plain line, "The walkthrough
stopped: <reason>." or "One part of the walkthrough could not be written: chapter 2, <title>.", with **Rerun** (flow
doc, which writes what is missing; none on a done card), and a missing chapter under Details by area says its own
reason in place of flow's placeholder ("This chapter could not be written. Flow could not save it: …"). The log path
flow's reason ends with is for a terminal and stays off the page (Stopped.tsx, shared/behaviour.ts `stoppedLine`,
doc-stopped.spec; the demo's FLOW_APP_DEMO_DOC_STOPPED).

**A review keeps up with its PR by itself.** The person opens Flow and gets to work straight away, without
triggering jobs by hand. When the author of a PR you are
reviewing pushes, `flow home` reads the new commits by itself (on the card's owner's schedule, section 43, with no
app window open), with no test pass (`--no-test`: the PR's code runs only
when you ask, Test again), once the push has been quiet for the same settle window: `flow followup` when you already posted comments on the PR (each is checked against the new commits), else
`flow review` (a fresh review of the new code), and `flow review` too after a force-push past what you went through.
When the author last pushed is the newest new commit's date (the PR lookup reads the commits once the head moved),
never later than when Flow first saw the new head, so a push made overnight is reviewed as soon as Flow opens. It only
reads GitHub: nothing is posted, commented, approved or pushed. It waits while anything runs for the card, a chat turn
included, never runs on a card that is done or whose PR is merged or closed, or on a review pinned to an earlier commit, and
runs one card at a time per machine, once per push: a try that leaves the push unread is not repeated until the author
pushes again. The walkthrough's own update waits for it, as the review or round rewrites it (lib/flowautoreview.py,
Api.review_later, `followup.auto` in the status, tests/autoreview_test.py). On the page, the round is then not the
person's step: the Next panel says what the author pushed with no amber and no word of what Flow will do, and
**Review what changed** stays as a quiet second button to do it now (shared/review.ts `autoReviewSoon`). While it
runs, the panel says "Checking the new commits." or "Reviewing." as for any run. PRs in the inbox you have not started
a review on are not cards, so nothing runs for them.

**Tests run when you ask** (2026-12-19). Nothing runs a test pass unless the person asked for it: their click (Test
again, Test everything again, Prove it, Show it working, Let Flow set it up's go ahead) or `flow finish`, which tests
the change again before the pull request. A build's own run tests it once, as part of the build the person started
(bin/flow `build_test_due`), and a repository can have that build try its main few tests beside the reviews first
(section 51): a later `flow run`, a fix, or Fix it's `flow next --resume` reviews what changed and
tests nothing, and says so ("The code changed since the last test pass, so its tests are out of date. Test again
reruns them, and `flow finish` reruns them before the pull request."). A build whose own pass stopped partway runs it
again on Resume. A card whose tests are out of date is in Discussion, not Building, and its Next panel says "The code
changed after the last test pass. Opening the pull request tests it again first." `flow home` starts no test pass and
shows nothing working by itself; a review of the author's push reads their code without running it (above). Flow
never retests, re-records or sets up and reruns by itself (tests/run.py no_auto_test_test).

On a Behaviour row, a behaviour whose test ran on older code says **Out of date**, with **Test again**; nothing on the
tab says Flow will test it. Where Flow could not prove it, the row says what the person can do, never a dead end: a
test Flow ran and couldn't (`untestable`) reads "Needs you to try it: <why, in one plain line>" with a quiet **Try
again** beside it for Flow's other go, and a step only the person can do reads "Needs you: <why Flow couldn't>";
either line opens Your step, and the state chip says **Needs you**. A behaviour no test proves offers **Prove it**. A
click spins on that row alone. Other rows the same test proves say "Also rechecked by this run" quietly. A run nobody
clicked a row for (a whole pass) is one line in the tab's header: "Testing all behaviours again (3 of 7 done)." (the
bug was every row sharing "Empty name, v1" spinning; the engine had only rerun the clicked behaviour's scenarios). The
row says "Testing…" and a behaviour's chip says "Testing" during the run (shared/autoprove.ts, stale-proof.spec; the
demo's FLOW_APP_DEMO_STALE_TESTS).

**One copy of each fact.** The overview's "What each input gets" is the one before/after table, under "As written".
An older walkthrough that also wrote it in its system diagrams loses that second table and keeps its words. walkthrough-doc
writes each fact once: the overview gives the headline and scope, the behaviours carry the specifics, and the
before/after table lives in the overview only.

**Ask** works on every row (Askable) and on any highlight, through the card's Ask overlay (InlineAsk).

## 19. Behaviours, decisions, evidence: the living record

This is Flow's top priority. Decisions and evidence are the most important entities: behaviours and decisions are a
living record of how people think about the system. Code is what agents
produce. These three entities are what people produce, and Flow keeps them. This section governs every
screen. Where it conflicts with an earlier section, it wins.

**The three entities, linked by stable ids.**
- **Behaviour**: something the system does, looks like, feels like, or enforces (section 18's four
  questions). Sources:
  - the plan's acceptance criteria and test scenarios (intended);
  - the walkthrough's flows, screens, feel and rules (built);
  - review findings (threatened).
  - Shape: `{id, question: behaves|looks|feels|rules, statement, before?, after?, status:
    intended|built|proven|threatened|dropped, decisions: [ids], evidence: [ids]}`.
- **Decision**: a choice between options that shapes behaviour.
  - Shape: `{id, question, options, chosen, why, who: user|reviewer|claude|claude-recommended, at, from: {conversation,
    turn, quote}, about: [behaviour ids], supersedes?, superseded_by?, conflicts: [ids]}`.
  - Sources are design.md "Decisions as data": plan decisions and review responses, triage, discuss,
    threads, deviations, fix ledger. To those, add the `about` link and the quoted reasoning from the
    conversation it came from.
- **Evidence**: why anyone should believe a behaviour holds. Kinds:
  - a test scenario, with its video, screenshots, steps and timings, or, run through an API or a command line, what
    Flow sent and what came back (`exchanges`);
  - the check of a walkthrough claim against the code;
  - a contract compared with its sibling;
  - a person's own observation ("I tried it in the browser pane", with a screenshot);
  - a CI check.
  - Shape: `{id, kind, proves: [behaviour ids], result: holds|fails|unsure, observed, media, at,
    fresh: bool}`. It is stale once the code changed after it was taken, and stale evidence says so.

**A living record, not a log.**
- **Per card: how the thinking moved.**
  - The Decisions view shows current decisions first, each with its why quoted from the conversation and a
    link back to that turn.
  - **Shown by what needs attention** (0.5.1, 2026-12-19; replaces the grouping by who decided). Every decision is
    stored, but only what needs the person is listed, each decision in one place. Which goes where is
    shared/attention.ts's: the engine's `record.attention` (lib/flowattention.py, app/docs/shapes-decisions.md), or,
    for a record without it (an older engine, a stored card, the app's derived record), the same rules on the record
    alone, without faults, folding or the second look's verdicts (`derived`: a little noisier, never wrong-placed).
    Three parts, in this order:
    1. **Needs your answer**: the open list as before (open decisions, the walkthrough's risks and points, the
       findings to decide, the comments on the PR), plus two kinds of row:
       - **A conflict**, shown only here (its Settle it / Keep both in place), never also under Worth a second look.
       - **A fault no test showed** (open item `fault:<id>`, record/FaultRow.tsx): its plain title, what goes wrong,
         that it was read in the code and no test has shown it yet, and its places in the code behind its `</>`
         control (each opens beside the view). When the walkthrough says the same problem again (another fault, a
         risk, a point), there is one row, which says so: "The walkthrough also raises this as a fault: …"
         (`restatedBy`), and its one answer settles them all.
         **Raise it / Drop it** on a build, **Comment on it / Drop it** on a review, recorded as a decision
         (`record.decision`, question "Fault: <title>", subject `fault:<id>`): Raise it makes a pending fix, Comment
         on it a draft comment. At the click the row folds where it is to one line saying the answer (**Raised**,
         **Your comment**, **Dropped**) with **Change**, as a decided finding's does (shared/fold.ts through
         decideFold.ts), and the tab's count drops in the same frame; answered again, the newest answer counts. A
         failed save opens the row again with Try again. An answered fault is the engine's off-page fault with a
         current answer under its key (`record.attention.off_page`, shared/attention.ts `faultsAnswered`). Each fact
         shows once: the answer is the folded row's, so the record's one line leaves it out (item 3 below). While anything else needs an answer, an answered fault stays folded
         among those rows, as a decided finding stays under its list's count; once nothing does, the answered faults
         are under **Answered**, first as they were, and no heading says anything needs an answer.
       The tab's amber count is the open list's, and it equals the rows shown: a conflict counts once however many
       decisions it holds; with no open list (the demo) the count adds the record's faults and conflicts.
    2. **Worth a second look · N**: a made choice, shown again for exactly one reason, said on its one chip:
       **Not followed** (W1: a test showed something else, resting on what the decision itself said would show),
       **Conflicts with another decision** (W2, settled in place as before), **Flow chose this** / **The author chose
       this** (W3: made without the person, and a different answer would change what someone sees, or be costly to
       undo and contested; "Not judged yet" while the second look has not run), **Flow set this aside** (W3': the fix
       rounds deferred or rejected a serious finding). Under it, what a different answer would change, in the
       person's words, and **Applies to:** the Behaviour row it is about (its pane opens), else How it's built. Its
       code is not where it applies: it waits behind the row's `</>` control, each place opening beside the view with
       "Why it's like this".
       - **Keep it / Change it** on a build; **Comment on it / Fine as is** on a review. Keep it and Fine as is show
         their result at the click: the shared click mechanism (renderer/src/intent.ts, intent kind `decision.keep`)
         lays `accepted` on the decision, the row moves into the record in the same frame, and POST
         /api/decisions/keep keeps it in the background (`NEEDS_API.keepChoice`, API level 25, which the demo
         reports; an older Flow's rows offer only Change it or Comment on it). A failure puts it back, saying why,
         with Try again. A choice rewritten since it was kept is judged and shown again. Change it records what holds
         now in its place; Comment on it raises it as a finding about the walkthrough's item, and once the comment is
         drafted the choice is kept the same way: the comment is the answer, so it leaves Worth a second look.
       - The person's own answers are never here unless the change does not follow them or they conflict.
       - A row keeps "Changed since you looked" (`d:<id>`, as page rows keep `p:<key>`): looking is opening its
         thread, its comment or where it applies; there is no Mark read and no counter.
    3. **One line for the rest**: "9 choices on record · 4 not seen running yet", so a choice nothing has shown never
       counts as fine. A choice a Doesn't work row goes against is on that row only, never in this line. Nor is a
       decision a row shows where it is, while it shows it: a change since the build (under its own label), a fault's
       folded answer, a walkthrough choice answered on the page and kept in place until the tab is shown afresh. One
       list names every such kind of row (shared/attention.ts `IN_PLACE`, through `recordApart`); a new kind is added
       there, its type asks the view for its decisions, and the guard test covers each kind (tests/unit/attention.test.ts,
       and tests/helpers/shown-once.mts in the specs that answer in place). It opens in place to the record: a search
       box (every word, in what was asked, chosen, why, who chose it, and what was folded into it; searchRecord's
       matching) and filters **All**, **Flow's**, **Yours**, **Not seen yet**, **Notes**; compact rows, newest first,
       each with who chose it and its status.
    - **Not here at all**: a finding's own call (triage, the fix rounds, a follow-up, the plan's review: it is on its
      finding's row), a fault phrased as a choice (it is its finding or broken row), a decision the running app breaks
      (its Doesn't work row says "Goes against: …", W1's one place), and notes (about the work, or about Flow itself:
      only under Notes, never counted). An answer to a walkthrough risk or point stays answered in place and is on the
      record.
    - Removed: the groups by who decided and their read counters, Decisions' read progress (decisions are answered,
      not read: the tab's and the Next panel's "not read yet" count Behaviour only), the line pointing to How it's
      built (the record line counts every choice), and About the work (Notes).
    - **Who**, from the record's `who` (shared/record.ts `toWho`): `claude` is Flow's, or on a review the PR author's
      as the walkthrough inferred it (`chosen_by: "author"`, said "The author"); `user` is the person's;
      `claude-recommended` is the person picking Flow's recommendation ("You, as Flow recommended"); `reviewer` is a
      reviewer's. A decision without a `who` goes by where it came from; when neither says, "Who decided isn’t
      recorded", never "You".
    - **Review cards**: the same three parts are the Findings tab, the Findings rows being Needs your answer.
    - **Where a choice applies**: a Behaviour row's detail lists the choices about it (record/ChoiceWhy.tsx), who chose
      each, what and why, with its status and Ask, one the row goes against first; the code opened beside any view
      says "Why it's like this" for the choices whose code is there.
    - View: docs/ux/decisions-attention-*.png.
  - Superseded decisions fold under the one that replaced them ("was X, changed because Y").
  - A decision on a finding or a review point says what happens to it, as a small chip under its title, never the
    engine's one word ("Drop", "Change"): **Won’t fix**, **Changed in the code** (**Not changed yet** until it is
    made), **Noted, no change**, **Left for later**, **Out of scope**, **Will comment**, **Will ask the author**,
    **Not raising it** (shared/decided.ts). Each thing is said once: a reason that only says the title again is left
    out, what it replaced reads "Before: Left for later" with no "because" (its reason is the row's own), and "Not
    seen yet" with nothing named to look for adds no line, only **Show it** on the row's footer (issue #11).
  - Open decisions sit on top with their options and Flow's recommendation.
    - **Each says when it matters and what each answer does (2026-12-19)**, so it can be answered from its card alone:
      "Matters when: …" (when the answer starts to matter, and to whom) and a line per answer ("Everyone, marked as
      left: …"; a verb answer reads "If you fix it first: …"), written by the agent that raised it: a plan question's
      `when` and `outcomes` (plan-task skill; lib/flowrecord.py `decision_context`, at most 240 characters each, only
      what is there), a risk's `when`, `if_fix`, `if_accept` and a point worth raising's `when`, `if_raise`, `if_drop`
      (walkthrough-doc skill). A point worth raising shows its whole body, and the question it puts on a line of its own
      ("It asks: …"). An item written before these shows none of it (components/record/DecisionContext.tsx).
      `docs/ux/decision-context-*.png`.
    - Each option is a button; the recommended one carries a small **Flow recommends** mark. A plan question's
      options are the two to four real answers the plan-task skill gives it (`options`, the recommendation among
      them word for word); a plan written without them has only its recommendation.
    - When the only option is the recommendation, it is not said twice. The line above says "Flow recommends X" in
      full, and one short **Use Flow’s recommendation** button below sends X.
    - A long answer wraps inside the card, its button growing taller and its text left-aligned, at any width and in
      both themes. It never runs past the card's right edge.
    - Every open decision you can answer has a ghost **Your own answer** button. It opens a small field ("Answer in
      your own words") that sends what you type the way an option is sent: a plan question goes to the plan's
      conversation, any other is recorded. Enter sends, Shift+Enter starts a new line, Escape puts it away, and the
      field is disabled while the answer is sent.
    - **A plan question's answer is the person's decision from the click (0.5.9).** Answering one (an option, your own
      words, Use this, a suggested answer) records it at once, through the engine as any decision is saved, under the
      question's key (`plan:Q1`, lib/flowrecord.py `PLAN_SUBJECT`), and the plan's conversation is told, as before, to
      write it into the plan. The record never claims more than is true: the answer stands from the click (nothing asks
      the question again: the open list, the stop, the Next panel and the next step leave it out, and approving writes it
      in), while the question says the plan is *taking it in* until plan.md says the same words (bin/flow
      `questions_answered`: `recorded`, `taking_in`, `plan_says`). The row folds at the click, where it was, to
      "Your answer: …" with **Change** (shared/fold.ts), and says what becomes of it from the plan chat's own state:
      "Flow is updating the plan with it…" while its turn runs; "Goes to the plan when Flow’s reply ends." with
      **Cancel** while it waits in the queue (Cancel, or the queue's ✕, takes the answer back: the one before it stands
      again, or the question is open again; `take_back`, kept in the record's `taken_back`, never deleted); "Flow
      couldn’t update the plan with it." with **Try again** when its turn failed; and "The plan doesn’t say it yet." or
      "The plan still says “…”." with **Update the plan** when its turn ended and plan.md does not say it. The line goes
      once it does. While the card plans, these rows stay where they were (under **Answered** once nothing else needs
      an answer), and the record's line leaves their decisions out (IN_PLACE `questions`); once the plan is approved
      they are the record's (shared/planquestions.ts, components/record/PlanAnswerRow.tsx).
      `docs/ux/plan-answers-taking-in.png`.
    - A queued message never shows a question's id: an answer waiting in the composer's queue, or back in the box after
      Stop, reads "Your answer to “How are totals rounded?”: Round down" (shared/planquestions.ts `queuedText`, the one
      place a queued message is worded). The plan's conversation still gets the key with it, so it writes the answer
      under the right question.
    - **Settled in its own thread, recorded there (0.5.9).** A plan question, or one of the person's own decisions on
      their change, talked through in its thread (Ask about this) is answered there when the person chooses there: the
      thread's agent records the choice through its tool (`record_decision`, lib/flowdecidemcp.py, given to that turn
      only: bin/flow `thread_tool`), with their reason in their words and the conversation's turn as its source,
      never read from what the agent wrote. It is told to call it only once they have chosen ("Let's keep them for 90
      days", "Yes" to an answer it put to them), never while they weigh it ("Which is safer?"), and never for its own
      recommendation they did not agree to. The engine records it as any decision is saved (bin/flow
      `thread_decided`: a plan question's under its key, a choice already made changed by the new one, the same choice
      said again nothing), and the chat says it under that reply, quietly: "Recorded: … · **Change**", Change opening
      its row on Decisions to answer again (a thread open over the page goes to the dock then, as on leaving the page,
      so it never covers the row: any row opened to answer again does that). The card shows it at once: the row folds to the answer and says **Decided
      in conversation**, which opens that conversation again; an open thread stays beside its row as the row is drawn
      again (folded, or opened to change), found again by its entity. Choosing there is enough: while the plan is open,
      a plan question's answer goes to the plan's conversation exactly as a clicked one does (the turn's `recorded`
      line says `to_plan`; renderer/src/planAnswer.ts sends both), so its row says the same things: "Flow is updating
      the plan with it…", Cancel while it waits, Try again, and Update the plan only once that turn ended and the plan
      still does not say it.
    - **What a choice settles for others.** A recorded choice's check (check-decision) is given the plan's questions
      still open and says which it answers or makes moot (`closes`): each is answered as the choice settles it ("Not
      needed: the export is never emailed"), under its key, saying which choice settled it (`settled_by`); its row folds
      to that answer with "Settled by your choice: …", which goes to that choice's row. An earlier decision the choice
      answers again is marked changed by it (`replaces`), and one it contradicts is a conflict, as before. Nothing is
      deleted: the question stays in the plan, answered, and every answer recorded this way changes in one click.
- **Conflicts are flagged automatically.** This is no longer deferred. Each new decision is checked against
  the card's current decisions, the plan, and the repo's record. It runs as a cheap agent pass with a
  structured verdict. A conflict is a needs-you item: "Conflicts with 'invites never expire' (decided
  3 Dec, card 'Org invites')". A deviation is named by what it did, never by its answer "deviated".
  - **A newer decision settles a conflict it answers.** Newest wins beyond one subject: a decision takes the place of
    an earlier one of the card when the person records it on the same question in the same words (a risk answered
    again; tier b of "Answered once", below), or when its own conflict check (the same cheap pass, given the card's standing conflicts as
    `card_conflicts`) says it answers that one again (`replaces`). An answer to one item (a risk, a point, a fault, a
    plan question, a finding) never takes the place of the answer to another, whatever its check says: both stay
    answered (lib/flowrecord.py `same_item`, applied where the record is read, so a card where two answers had
    replaced each other reads as answered). The earlier one is superseded, so the conflict it
    stood in no longer stands: the stop and the amber line go. The newer decision says so in one quiet line, "Settles
    a conflict: it replaces ‘Yes, an error’, which went against ‘Kept an empty export as a file’.", and what it
    replaced folds under it as any earlier answer does (lib/flowrecord.py `answered_again`, `settled_conflicts`;
    record.ts `settledLine`). Nothing is asked of a model on a status read: the check runs once, when the decision
    is made, and its verdict is kept with it. A conflict nothing answered stays, with **Settle it**.
    `docs/ux/decision-settled-*.png`.
- **Per repo: the Record.** A top-level page beside Build and Review.
  - It searches every behaviour, decision and piece of evidence across all cards in a repo, finished ones
    included. Questions like "why do invites expire after 7 days?" land on the decision, its why, its card,
    its PR and its evidence.
  - When a card finishes, Flow writes its record (behaviours, decisions, evidence references and
    thumbnails, the PR and merge commit) to a durable per-repo store in flow's private folder, so the
    record outlives the task folder.
  - This is the seed of what the platform, later, will hold for a team.
- **Every conversation can end in a decision, and Flow writes it.** Recording a decision, a finding or evidence
  happens in the conversation, and Flow infers most of it. Nobody fills in a form to keep the record.
  - **After a turn.** A moment after each turn in Ask about this, discuss, triage or a thread, a cheap
    read-only pass (skills/draft-record) reads the conversation and proposes what the person settled. A quiet
    suggestion shows under the conversation: "Record this decision? *Links expire after 7 days*, because
    downloads are shared outside the org", with "You said “…”" below it, and **Record** and **Not now**.
    Record records it in one click, through the conflict check as ever. Not now hides it until a newer turn.
    A turn that settles nothing (a question, an aside) shows nothing.
  - **Record a decision** in a conversation (⌘K while a chat is open) drafts at once and shows the proposal.
    When nothing was settled it asks for one line: "Say what was decided, in your own words", and drafts from
    that. No empty fields. On the Decisions tab, where no conversation is in view, it opens that line at once and
    drafts only from the person's words, never from a conversation: nothing to wait on, and no decision offered
    that they never meant (`from`, RecordDecision.tsx).
  - **A one-line change.** Under each proposal, a line to change it in your own words ("make it 30 days",
    "this is about the share link, not downloads"). Flow drafts it again, quoting the change.
  - **Edit fields** is folded under the proposal for the rare manual fix, filled from it.
  - **Rules the pass keeps.** What was chosen is the person's own words, quoted; it never invents a decision
    or reasons nobody gave. It does not propose a decision already recorded. When the person changes their
    mind, it proposes "Record this instead?", replacing the earlier decision.
  - **Findings** on review cards are proposed the same way ("Raise this on the PR?"); confirming one asks the
    review's conversation to raise it.
  - **Evidence.** Add as evidence, on what a mock received or on a screenshot, works out which behaviour it
    shows and whether it holds: "Shows that *a download link stops working after 24 hours* holds". One click
    confirms. Edit opens the fields.
  - An engine older than API level 2 has no draft route; the app falls back to the fields.

**How it shows in the app.**
- **Card header:** "5 decisions · 1 open · 9 of 10 behaviours proven". Each part opens its view.
- **Behaviour view (sections 17 and 18):** every behaviour and rule row carries its evidence chip: ✓ proven
  (video, the check against the code, you), stale, or not yet proven. An unproven behaviour is visibly unproven. On What it does the chip
  opens the row at its proof, in place; elsewhere it opens Behaviour at that row, with the way back (section 18). A row carries no
  decision chip: decisions, open or conflicting ones too, live on Decisions, which the Next panel and the tab's
  count lead to (QA fresh P4).
- **Tabs, overriding earlier sections:**
  - Build cards: **Chat, Behaviour, Decisions**, How it's built (no Evidence tab since 2026-12-18: its proof is on
    Behaviour, section 18; no Pull request tab since 2026-12-18 either: its parts are where they are used, section 15). The tab a card opens on by
    default is the first in the row. A build card opens on the Chat while Flow works on it and whenever nothing waits
    on the person, so the Chat leads; a stop opens Decisions or Behaviour, planning and talking it over the chat, a
    built change Behaviour, as the Next panel says. A tab the person picks holds while the card stays where it is (no
    memory across visits: each opens as above). Each card kind sets its own order (`TabRow` takes the list as given);
    a review card's is its own.
  - **No Activity tab** (2026-12-18). A card's history of everything Flow did was more to read than it was worth: what
    needs the person, and what is going on, already has a home, so the tab is gone from both kinds of card, with its
    component and the event-to-row wording behind it. Where its parts live now:
    - What is running: the Next panel's sentence and its progress line with the step's clock and one live line of
      what Flow is doing, which opens to the steps with how long each took, the current one's reviews or scenarios
      (each with its own latest action), and the last actions in plain words (shared/progress.ts; section 30).
    - A command that stopped: the Next panel's stopped state, "<command> stopped: <error>", with Try again and Ask Flow
      (the error in the chat's box). A review that did not finish: its stop's Show details, each failed review's log.
      A merge check or an update from the base branch that stopped is the command's stop; a merge left unchecked is
      the "A merge from the base branch isn't checked yet" note with Check the merge.
    - A stop the app has no words of its own for said Look and opened Activity; it now says Ask Flow and opens the
      chat with "<what the stop says> What does this need from me?" ready in the box (Discuss when the engine says to
      discuss it).
    - What a test pass ran: Behaviour's "All N tests Flow ran" fold, its line ("Tested 8 cases: 7 passed, 1 couldn't
      be tested") and each test's result and when it ran; a result whose code changed since says so on its row
      ("Last seen working on 1a2b3c4. Changed since.").
    - The review rounds: Decisions' findings ledger ("N found, M fixed"). The plan review: Decisions, and the Next
      panel's plan review line while it asks for changes.
    - What the person did (approved the plan, reopened it, a step done, a comment edited): where it was done (the
      stepper, the chat's dividers, Behaviour's tests, Comments).
    - A step that ran on another of the person's tools (section 33) is said in the terminal only.
    The engine still writes every event (`events.jsonl`); a catch-up after sleep still reads them for the stops and the
    boards. A tab remembered from before (a review card's stored tab, a link to `activity`) falls back to the card's
    own tab: Behaviour on a review, the phase's tab on a change.
  - Over the chat the Next panel is compact, so the chat keeps the room: tighter spacing, and its lines under the
    sentence fold past three (section 24, "Over a conversation"). It says the same lines on every tab, each one click
    away at most. The plan
    document stays one click away ("Plan" in the head row). Its content already lives in Behaviour (intended) and Decisions (open).
  - Review cards: **Chat**, then **Behaviour, Decisions** (triage is deciding on findings, so it lives here, alongside discuss
    decisions), **Comments** (everything between you and the PR's author: what goes to GitHub, then the
    threads; Conversation was merged into it on 2026-12-18, section 31); no Pull request tab (section 15); the one Chat is the review's
    discussion. A tab that means the same thing has the same name on both (QA fresh P13). How many judgment calls are
    left is the Next panel's to say; Apply's bar says only what Apply does.
- **No Evidence view** (2026-12-18): what proves each behaviour, how fresh it is, and the gaps ("Not proven: invite
  expiry email", with "Prove it" to run that scenario) are on its Behaviour row; the code checks are the tab's header
  line, and the tests, the proof tied to no behaviour and everything the tests captured are its closing folds
  (section 18, "The Behaviour tab, with its proof"). A link to the Evidence tab (a stored tab, a note, a chat link)
  opens Behaviour.
- **No Record page** (section 24): `flow record` searches across changes in a terminal.

**Ask about anything, in one step, over the page.** Asking takes one step: anything on the page, or a highlight of
it, can be talked about right there. The conversation opens over the page rather than pushing it down, and can be
minimised and opened again.
- **One step.** Every decision row, behaviour row and piece of proof (on Decisions and Behaviour) shows **Ask** on
  hover and focus; `a` on the row in focus does the same, and ⌘K offers "Ask about this" for it. `j` and `k` move
  between rows. Highlight any text on any tab of a card (Behaviour, its folds included, Decisions, How it's built, the PR) and an
  **Ask** pill appears (and **Comment** on a review); `a` with a highlight does the same.
- **A floating panel; nothing on the page moves.** The thread opens in a raised panel (about 450 px wide) anchored
  to its source: beside a passage when the card has room to its right, else below the row or highlight, above it when
  there is more room there, always on screen. It grows with the conversation up to 60% of the window; the thread is
  its one scroll area, opening on the newest message. It is never so short that its box is cut (at least 300 px):
  when neither side of its source has that room, it sits over the source on the side with more room.
  The quote sits compact on top; the suggested questions, the box and the end slot are inside. The source stays
  marked while it is open (the highlight, or the row). The box takes the cursor, with questions that suit it (a
  decision: "Why this over the alternatives?", "What would change if we chose differently?", "Where does the code do
  this?", "Can you explain it simply?"; evidence: "What exactly does this show?", "What doesn't it cover?", "Is it
  still current?"). A finding's thread ends with "Can you explain it simply?" too (on a review: "Is this real?", "Is
  it worth a comment?", "What would you ask the author?"): "I don't get it", built in. Every thread's agent is told
  what it means, and the same for a typed "I don't get it": say it again in a few short lines without jargon (what
  happens and to whom, a concrete example, why it matters, what the fix or the other choice changes).
- **Minimize and reopen: one dock for the whole app (0.5.8).** Esc or **–** minimizes the panel to the dock of
  conversations along the window's foot, as in a messaging app, shown on every page (the boards, Chat, Machines,
  Settings, any card) until the person closes it. Leaving a page with its panel open (another tab, another card)
  minimizes it the same way, so a conversation is never lost from sight. A chip per thread, the newest first: what
  it is about (its quoted words, short, or a conversation's own name, "Repair This Mac"), the card it is on when
  that is not the card on screen, a spinning mark while Flow answers, and a dot once Flow answered and the person has
  not seen it: since it was minimized, or while its panel was open in a window they were not at (0.7.2: an open panel's
  reply is seen once the window has had the keyboard for a moment with it, or they minimize it themselves; leaving the
  page is not a look). A click on the chip, or ⌘. (the newest), goes to its card and tab (or its page) and reopens it at its
  source, brought into view; until the page has drawn the source the panel waits at the card's top right, then moves
  beside it. A conversation opened from a button of its own (Repair with Claude, Fix it with Flow, Let Flow set it
  up) reopens through that button, so its Undo, Done and Try again are there, and reopening starts nothing. What it was
  about is unfolded when the page has it folded away (a decision on the record's one line). A notification of its reply
  reopens it the same way, on the dock or not (section 48). The row's
  "n replies" and the margin's marker reopen it too. **×** on a chip closes it as the panel's × does (Repair checks
  the machine again); the thread is kept, and the row or marker still says it has replies. Focus goes back to the row
  on minimize. One panel is open at a time in the whole app: opening another minimizes the first.
- **The dock covers nothing.** It is a row the page makes room for, there only while it has a chip: the page, the Ask
  panel, its sheet and a diagram's full view all end above it, and a toast sits above it. The row never wraps: the
  chips that don't fit wait under "+n more", a menu of the rest, the oldest last. Every chip is a button, reachable
  by Tab, labelled with its words, its card and its state ("Reopen the conversation about “…”, on Export members as
  CSV. New reply"); its × is "Close the conversation about “…”". Chips are kept across a restart
  (shared/askdock.ts, kept in the renderer's localStorage; at most 30): a chip whose card is gone from the boards
  (deleted, or merged and cleaned up; judged only while every machine answers, since one that doesn't may have its
  cards missing) or whose machine Flow no longer lists leaves, and at launch one whose thread has nothing said in it
  leaves too. Every Ask host (renderer InlineAsk) feeds the one dock (components/ask-dock.ts,
  drawn by AskDock.tsx in the shell) and says where it is (its page, tab and part), so any floating chat has it.
  Shot: `docs/ux/record-ask-dock-{light,dark}.png` (a minimized conversation's chip at the window's foot, marked with a
  reply that landed after it was minimized; `tests/e2e/ask.spec.mts`).
- **Pinned, or a sheet.** The pin keeps the panel on the card's right edge, full height, its box at the foot, and
  the page moves over to make room, so the panel never covers what it is about. Its left edge makes it wider or
  narrower (section 10, "Columns"), and the page follows. A card narrower than 860 px has no
  pin (there is no room for both); one narrower than 760 px gets a bottom sheet instead, which minimizes the same way.
- **Its own thread, kept.** A decision or piece of evidence has one thread under its record uid (`<task>/<id>`); a
  finding, its finding thread; a behaviour row, one for the row; any other passage, its own, `ask:<hash>` of where
  it is and its words, whose first message quotes it. The thread is the card's agent with the card in view (flow's
  thread turns, `flow thread <key> --turn`): before the build it reads the plan, after it the discussion; on a
  review it posts nothing to GitHub. Coming back, a row says "2 replies", and a passage with replies shows a small
  marker in the margin beside it; either reopens the thread with what was said (status `threads` and `passages`).
- **Findings, faster.** Opening a finding puts the cursor in its thread's box, `a` on its row opens it, and a finding
  whose thread has replies opens by itself.
- **The Reviews label says what needs you, not the totals (2026-12-18).** A build card's Decisions tab heads the
  findings with what is left for the person, from the rows' own split: "Reviews · 4 need you, 1 more to look at"
  (the serious ones not decided yet, status `findings.blocking`, which carry the Needs you chip; then the other
  undecided rows), "Reviews · 1 needs you", "Reviews · 2 to look at", or "Reviews · nothing needs you". A row whose
  fix waits or whose decision is saved needs nothing. While the reviews still run, or their findings wait for the
  check, it says only "Reviews" rather than "nothing needs you" too soon. Totals ("72 found, 13 fixed") weighed on
  the person and are gone from the label (shared/ledger.ts `reviewsLabelFor`). Its "N need you" and the Decisions
  tab's count of the findings are one number from one function (0.5.9): what is left to decide there
  (shared/findings.ts `buildLeft`, `findings`: a fix waiting and a finding decided on Behaviour are not in it), which
  the badge reads through `buildDecisionsCount`. Before, the badge took `findings.blocking` as it came and the label
  the rows' or the open list's own split, so a fix chosen while it was still listed serious, or a finding counted on
  Behaviour, made the two disagree ("Decisions 3", "Reviews · 2 need you").
- **What Flow's own rounds did, counted once, inside the fold.** Under the rows, **What happened to the rest**
  (no number) opens to the totals in one muted line, "12 found by the reviews in all, 3 fixed by Flow.", then a row
  per finding with what happened to it. The engine's ledger (`run.loop.ledger`) has an entry per finding per round
  and keeps the candidates the confirmation threw out as `screened`; the fold counts and lists each finding once, by
  its `key` (bin/flow `finding_key`, the same across rounds), with what happened to it last, and leaves out screened
  entries. Under the rows, quietly, "4 more were raised and set aside: they did not hold up against the code" for
  the ones only ever screened. A finding a later round words anew gets a new key; the engine folds it with the one it
  repeats (bin/flow `ledger_same`, flowcarry `fold("finding")`, "Answered once": the same review and file, lines
  close, words alike, the code there unchanged) and marks it `same: <that key>`, so shared/ledger.ts counts and
  lists the two once, with what happened last.
- **Only checked findings, ever (2026-12-18).** A review's raw candidates (a dozen reviews, several naming the same
  problem, some wrong) are never listed or counted, on either card, until confirm-findings has checked them against
  the code and folded the repeats. The engine marks one nothing checked yet `confirmation_verdict: "unconfirmed"`:
  current ones (cached_findings) and now stale ones too (stale_findings, a report on older code that no kept
  confirmation covers). A review card's status sends none of them: `findings.open` holds confirmed findings only and
  `findings.unchecked` is how many candidates wait for their check (section 32, "Confirmed findings are never
  hidden"). A build's status keeps them in `findings.open` and leaves them out of every count: a build's
  `findings.blocking` (so no "serious findings need your decision" stop for them) and a review's `triage.groups`
  and `triage.undecided` (its rows, its "to go" and the Next panel's "new findings"). The status starts no
  confirmation; the run does. On a build, shared/rungate.ts `buildFindings` lists only the checked ones (a merge
  check's finding its confirmation did not get to is listed, marked not checked: see "Verified", below) and puts one
  muted line in place of the rest:
  "Reviewing. Findings show here once Flow has checked them against the code." while the build's run is in its
  reviews or has candidates to check, else "Some of what the reviews found isn't checked against the code yet. It
  shows here once Flow checks it." The tab waits whole (RunGate) only while there is nothing checked to show. A run
  is the build's whether `flow run`, `flow next` or `flow approve` started it (the lock names the command the person
  ran; before 2026-12-18 only `run` held the tab, so a build started from Next listed raw candidates). Changing the
  plan's starting points (shared/replan.ts) skip them too.
- **Verified, on every item (2026-12-18).** Nothing a model wrote about the code or the change reaches the person as
  if it were checked. The engine sets one `verified` on every item it shows that claims something about the code:
  `confirmed` (confirm-findings held it up against the code: `confirmation_verdict: "valid"`), `observed` (a test run
  saw it: a failing test), or `unchecked` (anything else: a candidate not checked yet, one the check left `unsure`, a
  merge check's finding no confirmation covers, a plan review's finding the check did not cover, a deviation, a seam
  between repositories, a PR's glance); a plan review's finding about the plan's own text is `plan`, with nothing to
  check. bin/flow `verified_of` sets it on findings (`compact_finding`, so both cards have it), `holds_pr` says
  which can hold anything up: only `confirmed` and `observed`. So `findings.blocking`, the status's serious count,
  `blocking_findings` (finish and PR) and the chat's "N high, which hold up the pull request" all need a verdict, not
  just the absence of "unsure". The app renders `unchecked` one way everywhere (components/NotChecked.tsx,
  shared/verified.ts): a quiet muted **Not checked against the code** (for an `unsure` finding, **Not confirmed in the
  code**), beside a finding's title, at the top of an opened plan review row, beside the seams' count, and as the
  label of the deviations and the glance. Where it is:
  - **Merge check findings.** `flow merge-check` (and Update's merges, run_merge_checks) runs confirm-findings over
    what the merge checks raised, in one pass for all of them, right after the checks: never in a status read
    (bin/flow `confirm_merge_findings`, the skill's "Merge check findings"). Each merge's checks are kept beside its
    report (`merge-check/<merge>/confirmation-<hash of the merge and its findings>.md`), so the same findings are
    never asked twice; a merge check whose confirmation failed is confirmed by the next `flow merge-check`. The key
    names no merge: `merge:MRG@<hash of review-merge, file and the check's title>` (bin/flow `merge_key`), and the
    review is `review-merge`, so the same finding raised by two merges is one row (the newest merge's), a decision on
    it stands for the next merge's, and lib/flowcarry.py takes it as a finding's plain key (an earlier Flow's
    `merge:MRG-1@…` too, its review read without the merge), so a reworded one is known again as any finding is. One
    the confirmation disproved is left out (by the newest merge that raised it); one whose code is gone is left out
    too: each merge check keeps the code each finding pointed at (`marks.json`), and once its line is nowhere in the
    file, or the file is gone, the finding goes. A confirmed one has the confirmation's plain title and words; one
    nothing confirmed shows, marked, and holds up nothing.
  - **Failing tests.** A failing test is `observed` (its `confirmation_verdict` is `observed`, never a hard-coded
    `valid`) and still holds the PR. Its explanation (lib/flowexplain.py, the cheap explain-failure pass) is the
    model's reading of why, so the finding says `explained` and the opened row says "The test saw this fail. Why it
    fails, and the fix, are Flow's reading of it, not checked against the code." It is marked rather than confirmed
    by cost: a second confirmation of each explanation would cost a review's pass after every test pass, for words
    the observed failure already holds up.
  - **Plan review findings** are checked in the plan review's own run (bin/flow `run_plan_review`, never a status
    read): one batched confirm-findings pass (`confirm_plan_findings`, the skill's "Plan review findings") over the
    open serious findings that claim something about the code, asking whether the code really is as the finding says
    and whether the plan as written runs into it. Its checks are kept beside the rounds
    (`plan-review/confirmation-<hash of the plan and the findings>.md`), so the same review is never asked twice. A
    finding only about the plan's own text (review-plan marks it `"about": "plan"`: a missing criterion, an unclear
    step) needs no check: it is `verified: "plan"` and shows no mark. One the check rules out is dropped (from the
    rows, the verdict and `needed`); one it leaves `unsure` is shown **Not confirmed in the code** and asks nothing
    (`counts: false`); only a confirmed one, or one about the plan's text, makes the verdict `revise` and is in
    `needed`, so only those hold up approving. A pass that fails leaves them `unchecked` (2026-12-18: before, they
    counted as the review gave them): **Not checked against the code**, and on the row **To look at** rather than
    Needs you, out of `needed`, the plan_revise stop and the approve gate (bin/flow `plan_finding_asks`, app
    shared/planreview.ts `toLookAt`); a low finding is never checked and carries the mark.
  - **Base update.** The panel's "The merge check found N things" counts its merges' findings as they stand now
    (bin/flow `base_view`, through `merge_findings`): one the confirmation disproved, or whose code is gone, no longer
    counts, whatever the merge counted when it was checked.
  - **Deviations** (How it's built › Built differently from the plan): "As the build reported it, not checked against
    the code" under the heading.
  - **Seams between repositories**: lib/flowmulti.py `checked_seams` reads each disagreement through its XR finding
    as the status says it stands (`seam_findings`: bin/flow `seam_findings_view`, `{checked, findings: {XR id:
    {verified, decided}}}`): one the check disproved or set aside is left out once the check covered the review; one
    the person decided says so ("You dropped it.") and is not counted among those that disagree; the rest carry
    `verified`, and every agreement is the review's own word. The list says **Not checked against the code** once,
    beside its count, when any seam is unchecked.
  - **The inbox glance**: "From the diff, before the review. Not checked against the code", and its file says
    `verified: unchecked`.
- **Decided once (2026-12-18).** A finding's key is its review's ID and a hash of its review, file and title
  (bin/flow `finding_key`), so a review that runs again and words the same problem differently gives it a new key.
  A decision is not lost to that. Each decision on a finding (`flow decide`, the app's buttons, a decision saved
  while Flow was busy) keeps what the finding was in its discussion point (`seen`: review, ID, file, line, the
  review's title and problem, and the code it saw, the line and three either side, lib/flowcarry.py `mark`). When a
  finding has no decision under its own key, the status matches it to a decided finding no current one has the key
  of, by the one model of "Answered once" (below; bin/flow `with_earlier`, lib/flowcarry.py `match_findings`): the
  same review, the same file, lines within 40 of each other (the code the decision saw found again where it moved
  counts), and words alike (more needed further apart). A decision an earlier Flow recorded, with no `seen`, is
  matched by what the review-fix loop's ledger kept of its finding, else by the point's own file, line and words, and
  stands while the file is unchanged since it was made. Carried (tier b: words alike, and the code the decision saw
  still there as it was where the new finding points), the finding is settled: it leaves `findings.open` (so no Needs
  you, no count, no stop, and the main chat's count, decidable_findings, leaves it out too) and is listed in
  `findings.carried`, which the Reviews section shows under a closed fold, **Found again, decided before · 2**, each
  row "Decided before: Drop". Matched at tier c (the code there changed, or it reads too differently to carry
  silently), it is open, with `earlier` (the decision, its words, `tier`, `why`, `read`): its row says **Decided
  before**, and opened, "You answered this before as: Drop, <its words>." then "The code it points at changed since,
  so Flow asks again." (or, reworded, "It read then: …"), with **Keep that decision**, which records the same choice
  and words. A decision on such a finding takes the earlier
  one's place (the same point, `before` naming the old key), so the record holds it once; a fix already made there
  stays beside it.
- **Early findings (2026-12-18).** While the build's run is still in its reviews or its review-fix rounds (bin/flow
  `findings_early`: the run's lock, and its progress in implement, simplicity, reviews or autofix, else one of those
  stages running), the checked findings show and can be decided, but they are early: the status says
  `findings.early` and leaves `findings.blocking` empty, so no row says Needs you, the Decisions tab counts none, and
  no stop asks for them until the step settles. The fixes still wait for every serious finding (`fixes_due` counts the
  early ones). Each row says **Early** (hover: "Early: the reviews are still running."), the section's line says "The
  reviews are still running. You can decide what shows here now, but none of it needs you until they finish.", and
  its label is "Reviews · still running".
- **Plain titles (2026-12-18).** A finding's title on its row is the one confirm-findings wrote (`title`, already
  checked against the code and cached with the confirmation, so nothing runs when a row shows): what a person sees or
  loses, in everyday words, with no names from inside the code. The review's own title is `review_title` (the key is
  made from it), shown on hover over the row's title and as "The review's words: …" in the open row; findings.md
  lists it as "The review's title". Findings from reviews of older code take the same words from the confirmation
  that covered them. A confirmation an earlier Flow wrote without a title leaves the review's. Repeats are folded by
  the confirmation (fold_findings), and repeats of what was decided before by the match above, so neither is a row
  of its own.
- The thread ends in the conversation's end slot, where the record's proposal ("Record this decision?") sits.
- Kind icons say what evidence is and never look like an action: a flask for a test, not a play triangle.

**Is this decision followed right now?** It is the natural question to ask of a decision. The answer comes from
evidence, not from code, which is hard to judge from a behaviour point of view.
- **From what was seen running.** Each decision lists what you'd see if it's followed (`expect`: "A name of only
  spaces says ‘Organization name is required’"), each with the evidence that shows it. Only a test, what you saw or
  CI counts as seen. A code check or a contract read the code, so it never makes a decision followed: a decision
  only they support reads **Not seen yet**, with a quiet "Only checked in the code".
- **One chip per decision row**, beside the answer, in the same language as a behaviour's proven or not:
  **Followed**, **Not followed**, **Out of date** (the code changed after it was seen), **Not seen yet**. Under the
  decision's own why, a muted line says why it stands so, then **What you'd see**: a line per expectation with its
  own status and the evidence beside it, a test's screenshot or video one click from full size, else a chip that
  opens it on Behaviour, in the row of the behaviour it proves (CI at its page).
- **Show it**, on a decision not seen yet or out of date, reruns the tests its evidence came from (Prove it's path,
  `test --only`); a decision no test shows yet gets a test pass, which adds one. Seen again on this code, it reads
  Followed.
- **Counts.** The Decisions view opens on "5 decisions · 3 followed · 1 out of date · 1 not seen yet". A count not
  followed is amber, there and in the card header, and jumps to the first one.
- **Not followed is a Needs-you item**: the decision, what you'd see, what the test saw instead, the test that saw it
  with its result and screenshot, then **Fix the code** (Fix it's path, told what to make true), **Change the
  decision** (Record a decision, replacing this one) and **Ask** (its thread, over the page).
- **No status** for a decision about the work rather than the product (`kind: process`, under **About the work**,
  folded), or for one nothing you could see would show (on the **How it's built** tab). Raise this? and Accept this
  risk? record their answer as `kind: process`; older ones are known by their "Raise:"/"Risk:" title and two answers
  (`is_change_choice`). Decided, a raised point shows as the point alone, its answer "Raise it" under it.
- **A decision shows only its own reason.** A walkthrough choice folds into the plan question it restates only when
  each is the other's clear best match; when two choices match a question about equally well, neither folds, so the
  question never shows the other choice's reason (2026-12-14: "only spaces" showed the pipe choice's why).
- **Feedback on Flow is not a decision.** A remark in a card's chat about Flow itself (its diff view, the
  walkthrough) gets a plain reply; discuss-change records no point for it, and draft-record proposes nothing, or,
  when the person settles how the work should go, a `kind: process` note, never a decision about the product.
  discuss-change records a point only after the person agrees to it.
- **What a decision is, said by concept in the skills that write them (0.5.1).** A choice is between two answers that
  would both work: code that is simply wrong is a fault, which the walkthrough marks on the journey it breaks and
  raises as a point, never a Decisions row (skills/walkthrough-doc). A plan question is answerable either way, and a
  question about the work is a note (plan-task). A deviation says what someone using the product would see
  (`expect`, or `[]`), and a bug found while building is a finding under Found, not fixed (implement-plan). A decision
  the change already holds, said again, is that decision (draft-record); the conflict check never reports a conflict
  with a note or a fault (check-decision). How it works' writer is given the person's answered decisions with their
  ids (`answered_decisions` in bin/flow), so a row that restates one links it (`settles`, or `against` when the code
  goes the other way) instead of standing as a decision of its own. The judgement of a choice made without the person
  is skills/second-look's one question, "Would a reviewer overturn this, and would it matter if they did?"; whether
  two decisions are one is same-finding's decisions mode.
- A quote shows only its own answer when one message answered several of the plan's questions ("Q1: … Q2: …").

**Tests you can see, add to and run.** On build and review cards alike, the person sees every test scenario, adds
cases or checks in plain words, runs end-to-end tests, and sees each outcome.
- **All N tests Flow ran**, a fold at the end of Behaviour (2026-12-18; it was By test, a switch on the Evidence tab);
  no tab of its own. Each scenario is one line: its plain name,
  Passed / Failed / Couldn't be tested and why, when it ran, and a thumbnail of its first screenshot. The thumbnail is
  a button ("Open the screenshot", Enter or Space too) that opens it full size in the media viewer, with the test's
  recording and other screenshots a ←/→ away; it never opens or closes the line. Every other screenshot shown on its
  own opens the same way (a finding's, a drafted comment's, one being added as what you saw, one attached to a new
  card; components/Media.tsx `OpenableImage`): no picture in the app is a dead click. Opening it shows its steps as short
  lines with their timings, its checks each with its own result (and what was seen instead), its video and
  screenshots, the requests it made to the slot's mocks, and the behaviours and decisions it proves, with Ask, Run
  this, and Remove for a case you added. `openView('behaviour', 'tests' | 'test:T3')` opens it from elsewhere, at that
  test (record/Evidence.tsx `testFocus`).
- **Add a case in words.** "+ a behaviour to check", the last line of Behaviour, opens a box: "Say what you expect it
  to do, e.g. 'a name with an emoji should be accepted'". Claude drafts it (skills/draft-scenario: steps, checks, the behaviour it is about) and the person runs
  it in one click or corrects it in a line ("use the API, not the page"). **Add a check** on any scenario does the
  same for one check. Kept cases are on the card (`scenarios.added.json`, ids H1, H2…; checks T2+1), marked
  "Added by you", rerun with every later pass, and count as evidence. A kept case that fails is a Needs-you item
  that doesn't hold the card: **Fix it** on a build card, **Raise it** as a finding on a review card.
- **Test again on one test, Test everything again** (below, "Test again, whenever you like") use `flow test --only`
  and `flow test --again`. While a pass runs each row says Running until
  its line in the progress file gives its result, and the summary counts "Testing… 3 of 8 done"; the live browser
  pane works as before. A review card runs them against the PR's slot; nothing goes to GitHub. With no stack the
  view says so plainly and offers to set it up; a library suite turns each added case into a small test in the
  suite copy.
- The line over the list says how the tests stand, "Tested 8 cases: 7 passed, 1 couldn't be tested" (there is no
  Activity tab since 2026-12-18; section 19). Engine: `flow test --add "words" [--check-of T2] [--correct H1]`,
  `--keep`, `--remove`; `POST /api/tasks/<id>/scenarios/draft`, `…/<id>/keep|remove` (API level 6); status
  `test.scenarios[]` carries steps, checks, mocks, proves, decisions, `added_by` and `ran_at`, with `test.added` and
  `test.running` (shapes in app/src/shared/tests.ts).
- **Your step.** Do the step always shows something. A test the pass could not finish
  without the person (`needs-you`, the `test_needs_you` stop) is inside the Behaviour row it proves, opened (since
  2026-12-18; it was a panel at the top of Evidence), or in Not tied to a behaviour when its test proves no row
  (components/YourStep.tsx, shared/step.ts): per scenario, what Flow did and saw (with its screenshots), what is left
  for you (the pass's `note`), **Start at /path in the browser** (the scenario's `start`; else the page its words send
  you to, "sign up at /admin/signup", "open", "go to", "start at", "visit"; never one named only as where something
  ended, "landed on /admin/setup"; opens in the pane), and the checks still open. Start at is one line however long
  the path (2026-12-17): **Start at** and the path, cut in the middle with an ellipsis when it does not fit, keeping its
  start and its last part with the query (shared/step.ts `pathEnds`, at most 36 characters kept whole at the end), the
  whole path in its title and accessible name, and a small copy button for the path (the Test logins one); it never
  wraps into columns, in a narrow window too. Views: docs/ux/your-step-start-long-*.png (a review step starting at a
  long invented path). **Do the step** (Next panel, act `step`, on a change and a
  review) opens Behaviour at that row, scrolls the step into view and marks it, and opens the pane at the step's page when the pane
  is closed; with the pane already open it still visibly lands on the step. Ways to finish, one click each: **It
  worked** / **It didn't** with an optional line of what you saw (`flow test --mark ID pass|fail [--saw TEXT]`,
  `POST /api/tasks/<id>/scenarios/<id>/mark`, API level 9: the scenario's result becomes yours, its open checks too,
  the report keeps the step, and the stop clears); **Do it with Claude** puts the step in the chat's composer; **Let
  Flow do it** (only when the step is something Flow can do with its own stack, such as a slot reset an older pass
  asked for) reruns that scenario. The test skill now uses `needs-you` only for what a person must do, and the test
  pass may reset its own slot (`flow stack reset`; the guard allows it under `FLOW_TEST_PASS`). Demo:
  `FLOW_APP_DEMO_STEP`. Views: docs/ux/your-step-*.png.
- **If Flow can do the step, it does; manual is the last resort.** A step Flow can do itself is never left waiting
  for a click, and no button names the AI tool behind it. The pass refused to reset its
  own slot because its prompt said "Never run `flow stack reset`" while the skill and guard allowed it: the test pass's
  prompt now tells it to reset its own slot when a scenario needs a fresh one (bin/flow `slot_lines(may_reset)`; verify
  and other agents keep the ban). A step left `needs-you` that Flow can do itself (lib/flowscenarios.py `self_doable`:
  a slot reset, seeding data, a throwaway account, and nothing only a person can) is Flow's to do on the person's
  rerun: **Let Flow do it** reruns that scenario and its prompt says to do the step this time
  (`waiting_step_lines`), so the row says "Testing" and then its result. Flow never reruns it by itself (section 18).
  Every other step is `{blocker, unblock, manual}` (shared/step.ts): **why** in one plain line ("Flow can't reach a real
  inbox to read the email.", "This needs a code from your phone.", "Flow has no login for staging.", "Flow tried this
  step itself and couldn't finish it."); the **unblock** that hands it back to Flow, primary: **Let Flow do it**
  (reruns), **Give Flow a test inbox** (a stand-in: the rerun uses the stack's mock), **Give Flow a <service> login**
  (pasted once into a password field, kept owner-only in the card's `given/<id>`; the agent never sees it, a prompt or
  report never holds it, and `flow stack env set <NAME> --given <id>` puts it in the slot's environment, hidden; `flow
  pr` refuses to push a change that carries it, and Done removes it) via
  `POST /api/tasks/<id>/scenarios/<id>/unblock {kind, value?}` (API level 10), which runs `flow test --only <id>` told
  what the person did; then **Walk me through it** (the card's chat with the step); and checking it by hand (what to do,
  Start at, Then check, It worked / It didn't) behind a quiet **Or check it yourself**, shown open only when nothing can
  unblock Flow (a phone code, a security key, a judgement). What Flow did is one line ("Flow checked … ; it couldn't
  finish the rest."), its detail behind **Details**. The person's words never carry the machinery (slot, passes, Flow's
  commands, intercepted requests, overridden flags, scenario ids: `plainTodo`), and the box never names the AI; the
  skill now writes `note` that way. The Next panel says "Flow needs you to finish a test." with **See what it needs**;
  a row says "Needs you: <why>". Views: docs/ux/your-step-{open,by-hand,review}-*.png.
- **A blocked test is never a dead end.** Flow works around the block, or hands the scenario to the person to test
  (2026-12-14, after a sign-up scenario was marked untestable because a hard-coded route list redirected signed-out
  pages and the preview stopped before submitting). The test skill's test mode now works through a blocked scenario
  before anything else: a mock, the slot's settings, or lifting a gate in the app itself without editing the code (a
  feature flag, launch switch, allow or deny route list, preview mode: in the running page through the browser, where
  a dev server lets it import the module and change the value for that page load; the app's own flag, settings or
  admin API; seeded data; another entry point to the same code; the API the screen calls), and says in the note what
  it lifted and what that leaves unexercised. Still blocked, it is **Your step** (`needs-you`, with where to go, what
  to do and what to check), even when what blocks it is the app itself. `untestable` is only for a scenario the person
  said to skip (`"by": "you"`). An older report's `untestable` scenario that proves a behaviour and that the person did
  not skip is their step too (bin/flow `your_step`): it is in the `test_needs_you` stop's `scenarios`, status marks it
  `your_step: true`, `flow test --mark` and `POST …/scenarios/<id>/mark` take it, and `flow test` in a terminal walks
  the person through it. Its result stays `untestable` in the report until it is marked.
- **Your step reads in plain parts, and can be left unproven** (2026-12-15, after a step asked the person to
  reach a page nobody could reach before launch). Under the test's name: **What Flow wants to know** (the scenario's
  `expected`), **Why Flow couldn't check it** (the one plain line), then **How to check it** and **What you should
  see**. Beside It worked and It didn't, **Can't prove this now** (`flow test --mark ID skip`, the mark route's
  `skip`): it stays untested as the person's choice, with the line they typed as why, and is not asked again. The
  test pass first tries every way round (including any a review or the walkthrough found) and never hands over a
  step the same block stops the person from doing (skills/implement-plan).
- **One ask per blocker** (2026-12-18). Several tests held up by the same thing (one missing login, one inbox) are
  one box, not one each: **Why Flow couldn't check N tests** (the line once), **The tests it holds up** (their
  names), and the one thing that unblocks them all (Give Flow a login, pasted once): it unblocks every one and Flow
  runs them again in one pass (the unblock route's `scenarios`). Each test follows with **Check this one yourself**.
  The engine folds them (status `test.steps`: `[{key, kind, service, scenarios}]`, lib/flowcarry.py `step_groups`,
  the `step` kind of "Answered once"): the blocker is read from the pass's note as shared/step.ts `blockerOf` reads it,
  keyed by its kind and, for a login, the service's name (`login:acme`: "the Acme sandbox" and "Acme's test mode" are
  one login); a reason with no key folds only on the same words, and a judgement never does. An engine without
  `test.steps` gives one box per step, as before; a step the person left untested is still never asked again.
- **A test Flow couldn't run is your step, never a dead end** (2026-12-14, after a row read "Not proven · Flow
  couldn't test this" with only the technical reason under it). A scenario Flow ran and couldn't (`untestable`) that shows a behaviour is in Your step like a `needs-you`
  one (`yourSteps`, `triedForYou` in shared/step.ts), unless the person chose to leave it untested (`by: "you"`), it ran
  on older code. The engine lists it in the `test_needs_you`
  stop and `flow test --mark` takes it; an older engine's stop leaves it out, and the app still shows it. Its why is one
  plain line: what only the person has (an inbox, a login, a phone code), else the note's first plain sentence with
  its code, file paths, asides and dev-server talk taken out (`plainReason` in shared/display.ts), else "Flow had no
  way to run it here."; the note itself, whole, is behind **Details** (and in the test's detail in All N tests). What to do is what the
  test does (its steps, else what it did), Start at its page, Then check its open checks, **It worked** / **It
  didn't** with what you saw, and **Try again** (just that test, Flow's other go). When what stopped it was an inbox or a
  login, it has the same Give Flow a … button as any step (the engine's unblock takes it too). The Behaviour row's proof reads "Needs you to try it: <why>", All N tests "Needs you to try it:
  <why>" instead of "Couldn't be tested", the Next panel "Flow needs you to try a test yourself." when the stop lists
  only such tests, and otherwise a short note "1 behaviour needs you to try it" that opens Behaviour at that row. Demo:
  `FLOW_APP_DEMO_TRIED` (":older" leaves it out of the stop). Views: docs/ux/tried-step-{note,step}-*.png
  (tried-step.spec.mts).
- **Whether a test needs you belongs to that test's own latest result** (0.5.12), never to the pass around it. A test
  run again on its own that comes back needing the person has its step at once, though the last full pass is out of
  date, before or after the PR is open, on a change and on a review (bin/flow `current_results`, `waiting_on_you`:
  each test's result counts while the code it went through is as it was). A test running again right now, taken out, or
  whose code changed since does not ask.
- **Passed with a stand-in is not proven** (0.5.12). A test that passed only against something standing in for the real
  service says both things on its one row: "Passed with the Acme Cloud stand-in; the real check waits for setup". It is
  never among Seen working: its line is under never seen running (open by itself while such a line is in it), and its
  detail has Your step and **What held with the Acme Cloud stand-in**. The pass writes it as `needs-you` with
  `stand_in` (what stood in) and `asks` (what the real check needs: `service`, `sign_in`, the service's own command to
  sign in on that computer, `details`, the names only the person knows, such as a project or a storage bucket, and `secret`,
  what a key is called); written as a pass, it still reads as waiting (lib/flowscenarios.py `settled`). When only part
  of a row's proof is such a test, the row stays in Seen working and says which part waits.
- **Give Flow access to …** (0.5.12) is the step's unblock when the test says what it needs: the sign-in command, to
  copy or typed ready in the card's terminal (the person presses Enter; Flow never signs in for them), saying which
  computer it is for; a field for each name; a password field for a secret. **I'm signed in, test it again** runs only
  that test (and the ones the same blocker holds up), told to use that sign-in and those names for real and to touch
  nothing else there. The unblock route takes `kind: sign-in | details` with `details` ({id: value}); a secret goes
  where a login goes (`given/<id>`), never into the record, the report, a log or the PR, and Done forgets all of it. An
  older report that only asked for a login in words also offers **I'm signed in on this Mac**, with one line for what
  to use there. Demo: `FLOW_APP_DEMO_STANDIN`. Views: docs/ux/your-step-real-{row,access}-*.png.
- **Let Flow set it up** (2026-12-16, after a person whose test waited on infrastructure the stack doesn't run, a
  worker process or a Kubernetes cluster, could only give Flow exactly what it asked for or say it can't be proven).
  Every step but a judgement has **Let Flow set it up** beside Give Flow a … and Walk me through it (alone, primary,
  when nothing else unblocks Flow). It opens the test's own chat beside the card (the Ask panel, as Repair with Claude
  does), the thread `step:<id>` (bin/flow `step_thread`, lib/flowunblock.py, shared/unblock.ts, YourStep.tsx). A thread,
  not one of the card's chats: it is about one test and keyed to it as a finding's thread is, it never edits the
  change's code, and it holds its own lock, so a running test pass or review is never disturbed. The click is the first
  message; Flow answers with its plan: what is missing, what it would add or run for this change only (a container for
  the missing service beside this change's copy of the app, a local cluster in Docker with kind or k3d, a stand-in, seed
  data, a feature flag in the running app, a test account it makes itself), what it needs from the person, and whether
  it can be done here at all (another repository's service that cannot run here is said plainly, with what is
  possible). Planning turns read only and write only `unblock/<id>/plan.json`. The person talks it through; **Go
  ahead** (or saying so: lib/flowunblock.py `go_ahead`, an agreement that asks nothing) sets it up: refused before
  anything runs on someone else's PR whose code Flow does not run (Run their code allows it), while a test pass or
  review holds the card, or while another setup runs (the `unblock` lock). The setup's agent writes only
  `unblock/<id>/`, names every container and cluster `flow-unblock-<card>-…` and labels it `flow.unblock=<card>`, keeps a
  cluster's kubeconfig in that folder, and changes the slot only through `flow stack env set` and `restart`; the guard
  holds it to that (`FLOW_UNBLOCK`: its own containers to remove, kind/k3d clusters by its name, kubectl and helm on
  its own cluster only, no `flow stack mocks add`), and Done removes what it started (lib/flowdone.py). A setup that
  edited the change's code counts as failed. Then that one test runs again (`flow test --only <id>`, told what was set
  up through unblocked.json `setup`), each step a line in the chat ("Setting it up for this change only…", "Set up: …
  Testing it again…", "Tested it again: it passed."), and the result lands on its Behaviour row as any rerun's. A setup that
  didn't work says why in a line and leaves every other way in place. What the repository needs every time is
  proposed as a stack profile change (`unblock/<id>/profile/`, file for file), never written there by the agent:
  **Remember this for the repository** keeps it (`flow test --remember <id>`, `POST /api/tasks/<id>/scenarios/<id>/remember`,
  API level 13), the files it replaced kept in `profile-before/`. Demo: `FLOW_APP_DEMO_STEP` (fixtures-step.ts
  `SETUPS`). Views: docs/ux/your-step-setup-{plan,tested}-*.png (your-step-setup.spec.mts).
- **Flow sets up a blocked test by itself first** (2026-12-17, after a test that needed a protocol client to poll a
  server was handed over as "a device only you have", when the stock client Flow tried only lacked a check of the
  server's signed replies, and after people had to press Let Flow set it up and say go ahead on every blocked test).
  The test pass (skills/implement-plan, test mode) now builds what it lacks before it calls a scenario blocked: another
  client or library, a short script of its own, a stand-in for the outside service, seed data, a container, all within
  the card's own scope. A scenario it still hands over says honestly what was missing ("Flow has no client that …"), and
  `buildable` says whether that is something Flow can build (`true`) or only the person can do (`false`: their device
  or key, a real account only they hold, a phone code, a judgement). The app takes the note's own reason for a
  `buildable` one, never "a code from your phone", "a security key or device only you have" or "only you can judge"
  (shared/step.ts `blockerOf`). After a pass that leaves tests waiting, Flow starts Let Flow set it up by itself, in the
  background (bin/flow `set_up_later`, `flow test --set-up-blocked`, `flow thread step:<id> --turn --auto`,
  `step_auto`), for each one that is `buildable` (an older pass's note that names only what the person has is not):
  its plan as any planning turn makes it, told that Flow goes ahead alone only when it can be done here and needs
  nothing from the person; when the plan says feasible `yes` with nothing under `needs` (lib/flowunblock.py `auto_go`),
  Flow waits for the card to be free and sets it up with no go ahead, then stops (2026-12-19): it never tests by
  itself, so the person's **Test again** checks it. It works under every limit of a go ahead (this card only, `flow-unblock-<card>` names and the `flow.unblock` label, so Done still removes what it
  started). Partly, no, or anything it needs from the person (their account, device or key, a secret, money, a call
  only they should make) stays a plan that waits for their go ahead. Bounded: one attempt per test per pass (counted
  against the last full pass, so Try again does not start another), at most four tests a pass, one at
  a time, 45 minutes each; never on someone else's PR whose code Flow does not run, never from a status read, and not
  when the person is at the terminal (`flow test` asks them at once). The attempt is kept in `unblock/<id>/auto.json`
  and shown on the scenario in status as `self_setup` {state: queued | planning | setting-up | set-up | waiting | done
  | failed | stopped, summary, why, went_ahead, at} (one whose process is gone reads failed); the scenario carries
  `buildable` too. Its turns in the test's chat are Flow's own (no words of the person's), their `step_setup` lines and
  results marked `auto` ("Flow couldn't finish this test in its pass, so it is working out how to set it up by
  itself…", "Flow's plan needs nothing from you, so it is going ahead by itself: …"). Your step shows it in one line
  above the other ways (`SelfSetupRow`, shared/unblock.ts `selfSetupLine`): "Flow is setting this up by itself: a
  stand-in inbox…", with **Stop** while it works (the thread's stop: the setup stops, the step stays the person's, and
  Flow won't try again until its next pass); "Flow set up a stand-in inbox. Test again to check it.", with **Test
  again**; "Flow worked out a plan to set this up, but it needs … from you. Open its chat to go ahead.";
  "Flow tried to set this up by itself and couldn't: …". Let Flow set it up reads **Open its chat** once the chat has
  anything in it, and Or check it yourself stays. A Test again that passes leaves Your step, its result on its
  Behaviour row as any rerun's. Off with `"auto_setup": false` (config.defaults.json, on by default), in Settings under **Testing** ("Set up
  a blocked test by itself"), kept in each machine's machine.json (GET/POST `/api/machine/testing` {auto_setup}).
  Demo: `FLOW_APP_DEMO_AUTOSETUP` with `FLOW_APP_DEMO_STEP` (fixtures.ts `autoSetup`). Views:
  docs/ux/your-step-auto-{working,stopped,stopped-narrow,settings}-*.png (your-step-auto.spec.mts).
- **Every piece of proof shows somewhere.** Proof of a facet only (what you saw of a route, a check of a rule
  underneath) shows in the row of the behaviour the facet belongs to, named by the facet, or in Not tied to a behaviour
  when no behaviour counts it (`facetEvidence` in shared/record.ts).

**How it's built, its own tab.** Behaviour's "How it's built · 5 choices" fold was unclear there. Implementation
details are a section of their own, after Decisions, so Behaviour stays light.
- Tabs: Chat, Behaviour, Decisions, **How it's built** on build and review
  cards, shown on a review card only when it has something in it (What it touches counts, even its one "nothing
  changes" line), and on a build card from the approved plan on, saying when it will be written until it is. It
  opens with one line: "How the code does it: what it touches underneath, the choices made while building and why, and
  how the parts fit together. What people see is on Behaviour."
- **What it touches** comes first (How it's built answers "how does the code do it, and what does it touch?"): one
  line answering it, usually "Nothing underneath changes: …", opening to each area said explicitly
  (Database, API routes each opening to its request and response, Also underneath: config, permissions, jobs,
  outside services, dependencies), then the contracts no route shows, where the repositories meet, and everything
  people and clients touch (the inventory). It starts open when something changes, or when a Behaviour row's
  "Request and response" opened the tab at a contract.
- It holds what is implementation, each thing once: what it touches, the choices made while building, and the
  walkthrough's system diagrams ("How the parts fit together": How the parts touch and each journey's diagram).
  Behaviour keeps what people see: what it does, with the rules, limits, messages, states and cases for existing users
  folded into its rows. Decisions no longer lists the decisions about code: one line says how many there are and how
  many of them Flow made, and links to the tab ("Flow made 3 of the 4 choices about the code, which change nothing
  people see. They are on How it’s built."; `codeChoicesLine` in shared/built.ts; a walkthrough choice the record
  does not hold is Flow's). A "not followed" one is counted on that line and opens there, at it. The plan's build decisions are no longer folded under the intended
  behaviour.
- The list is `buildChoices` (shared/built.ts): the walkthrough's choices (D2 `flows.decisions`) and the record's
  decisions about code (`isBuild`, or nothing you could see shows it), matched by id (`walkthrough:DC2`, or a plan
  decision that folded it in, which then takes the walkthrough's words). A walkthrough choice the record holds as a
  decision about behaviour stays on Decisions only.
- Each choice says what each part is: the choice in bold; "Rather than …" for what was weighed and not taken (its
  first letter lowercased unless a name); "Why: …"; and a chip naming the existing code it copies, "Same as: …",
  "Follows: <repo rule>", "New: nothing in the code does this yet", or "Unlike existing code: …" (amber for the last
  two). Its status (Followed, Not seen yet) where the record has one, what was seen instead when not followed, and Ask.
- Each choice can be seen in the code (2026-12-15), one click away (2026-12-22): its `</>` control, at the end of
  its line beside Ask, says how many places (section 17, places in the code). Opened, "In the code" holds a chip per
  place the choice is in the change (`SignUpPage.tsx:37-45`), and "The code it copies" the existing code it copies;
  the "Same as" chip keeps its sentence where it was. A chip opens the side code sheet, the same one a `</>`
  reference opens. A file in the change opens on its diff, with the choice's lines marked and in view. Any other file
  (the precedent, usually) opens whole at the branch's head, marked "Unchanged on this branch". The refs are the
  walkthrough's `code` and `precedent_code` per choice (`path:line` or `path:start-end`; skills/walkthrough-doc). A
  walkthrough written before them points at the backticked `path:line` its precedent names, if any. They resolve
  with `repoRef` (shared/behaviour.ts): a file of the change as `codeRef` finds it, else a path with a folder in it,
  as written. A ref that names no file shows as written and opens nothing, and a choice the record alone holds has
  none.
  Views: docs/ux/record-proof-how-built-*.png (`-code-` the change's lines, `-precedent-` the code it copies).
- **On a build card, from the start of the build** (issue #13, 2026-12-16). A plan always differs a little from what
  gets built, so the person's own change has How it's built as a review does, not only once something is written: the
  tab shows from the approved plan on (`buildBegun`, shared/built.ts). Until Flow has written how it works from the code
  as built (the walkthrough `flow run` writes once the code settles, after the reviews and their fixes, beside the test
  pass), one calm box under the lead says where it stands (`howItWorksPending`): "How it works is written once the code
  settles" while building, "Flow is writing how it works" while the doc lock is held, or "Flow didn't write how this
  change works" with **Write it now** (`flow doc`) when the code is built and nothing is writing it (a run from a
  terminal, where `run_doc` is off, or one that stopped first). After What it touches, **Built differently from the
  plan · N changes** lists implement-plan's deviations (status `run.deviations`, from deviations.md), each with its
  Why and Ask, so what was built reads against what was planned. Demo: members-csv carries two; Rate limit the login
  endpoint shows the building state, Make average handle empty lists the unwritten one. Views:
  docs/ux/how-built-build-*.png (how-built-build.spec.mts).
- **Read marks, for progress only** (2026-12-16; section 28). Someone who cares about the implementation can go
  through the tab as through Behaviour: everything it shows has Mark read, the Database part, each API route, each row
  of Also underneath (an area with none, its line saying so, as the Database's "No database change"), each contract no
  route opens to, each place the repositories meet, the "Everything people and
  clients touch" group, each change from the plan, each choice made while building, and How the parts fit together
  (its words, and each journey), and folds to its line once read (a part to its label, a route or a contract to its
  row, a choice, a change from the plan or a place the repositories meet to its first line), chips and mark still in
  view. A contract no route opens to is one row as a route is, its kind and its line, open to its request and response
  until it is read (2026-12-22: before, Other contracts, where the repositories meet and the changes from the plan had
  no mark). The tab draws its parts from one list (`BuiltParts`, shared/builtread.ts) and its read items come from the
  same list, each part saying whether it is one item or one per row (`READ`, typed over every part), so a part added
  to the tab cannot go without its mark; a unit test over the demo's cards checks that every row has its item and
  every item its row, and read-marks-built.spec.mts that no words on the tab sit outside a marked row but its own
  (the lead, the headings, the notes on what was not checked). Details by area, the walkthrough's reference at the
  end, has no marks: it is looked things up in, not read through.
  A row of What it touches (a table, a migration, Also underneath) ends its first line with its chips, its mark and
  then Ask (and Raise), side by side in the flow, so the mark never sits under Ask, read or not, with a line under
  it or not; a contract's head and an opened route keep the card's Ask gutter, Raise's width on a review included
  (2026-12-18; narrow-column.spec.mts checks every row, hovered and not, wide and with the pane open).
  What it touches written as Markdown is one item. The tab has its own "N of M read", Next unread (`n`; it opens What
  it touches first when the row is folded inside it) and Show unread only under the lead, and a quiet grey count on the
  tab, all only once something built is written and never on a done card. None of it is part of what is read before
  opening the PR or posting a review: the tab never holds anyone up. A choice the record holds as a decision is marked
  as that decision (`d:<id>`), one mark wherever it is read; decisions about the code are no longer counted by
  Decisions, which never listed them. Code: shared/builtread.ts, behaviour/BuiltRead.tsx; demo views:
  docs/ux/read-marks-built-*.png (read-marks-built.spec.mts).

### Answered once (2026-12-18)

Flow never asks again about something the person already answered because a later pass worded, numbered or placed it
anew. One engine module, lib/flowcarry.py, answers "is this the same item the person already answered?" for every kind
of item, with one model, one similarity and one set of thresholds; the app renders what the status says.

- **Identity in three tiers**, the same for every kind:
  - **(a) Key.** The item's own durable key is the earlier one's (a risk's `risk:RK2`, a decision's subject, a
    decision id a plan review finding names). It is the same item; the answer carries while the two wordings still
    share KEY_FLOOR of their meaning words, and below that (a key reused for another item) it is offered as in (c).
  - **(b) Carried.** The same kind at the same anchor (a finding's review, file and nearby lines), words alike enough
    for how close the anchor is, and what the answer rested on unchanged: the code at a finding's line; for an item
    whose own wording is what was answered (a risk with no key, a point worth raising, a decision's question), the same
    words. The answer carries over silently: **Decided before**.
  - **(c) Earlier.** A close match where what it rested on changed, or whose words differ more. The item stays open
    with `earlier` (the answer, its reason, when, and what it read then), marked **Asked again** (never tier b's
    "Decided before", on findings and on risk cards alike; shared/earlier.ts `ASKED_AGAIN`), and one click keeps it:
    **You answered this before as: <answer>**, then why it is asked, from `why` (`earlierWhyLine`): changed, "The code
    it points at changed since, so Flow asks again."; reworded, "Reworded since you decided it. It read then: …",
    never the code line when the code is the same.
  - **A walkthrough choice in other words goes to the meaning check (2026-12-19).** "Asked again" only when the
    meaning changed: a risk or point worth raising paired at tier c with an answer given in other words is asked
    whether the answer still fits (skills/same-meaning, kind `choice`: the answer, the words then and now, and why it
    matters now), with the read marks' cache and pass (section 28; lib/flowcarry.py `meaning_ask`, keyed
    `flowmeaning.pair_key`). The page written asks ahead in the background (bin/flow `ask_choice_meaning`, one pass at
    a time); the app asks for a page from before. The verdict is kept for good: the same meaning carries the answer
    silently (`{carried, by: "meaning"}`); a changed one is asked again with **What changed: …** (`{earlier,
    change}`); `other` (it is about another item) never pairs the two again, so the item is asked as new and the answer
    pairs anew or is listed, and the next round of the same command asks about the new pair (`queue_choice_meaning`). While
    it waits the card says it is checking, and nothing counts it open; a pass that fails asks again as before. The
    walkthrough writer is told each item's earlier answer, so it keeps the key of the same item.
  - Each earlier answer goes to one item at most, the best pair first (a key, then the same words, then the most
    alike, then the nearest). Never across kinds: a risk's answer is never a point worth raising's. Earlier answers
    nothing matches are **orphans**, listed ("2 earlier answers no longer match a risk on the page"), never dropped.
- **Similarity**: the share of meaning words two wordings have in common (Dice over stemmed words, case,
  punctuation and filler words aside; negations kept, so "sent" and "not sent" differ); 1 only for the same words.
- **Thresholds** (named in lib/flowcarry.py; tier b is conservative, since carrying an answer wrongly is worse than
  asking again): KEY_FLOOR 0.2; OFFER 0.35, the least for (c); for (b), SIMILAR_NEAR 0.46 within 6 lines,
  SIMILAR_FAR 0.62 within 40, SIMILAR_LOOSE 0.71 when one side names no line, and the same words where only the kind
  is in common. A decision has no (c): a question in other words is a new decision, and only its conflict check's
  `replaces` says it answers an earlier one again.
- **Where each kind gets it.** Findings: bin/flow `with_earlier` puts `earlier` (`tier`, `why`: changed|reworded,
  `read`) on each finding; tier b leaves `findings.open` for `findings.carried`. Walkthrough choices: the record
  carries `choices` (`{cards: {id: {carried, by} | {earlier} | {isNew} | {}}, orphans}`, lib/flowrecord.py
  `choice_standing`), which shared/behaviour.ts `matchChoices` reads; it matches in the app only for an engine that
  does not send it, or a page from before risk keys. Decisions: lib/flowrecord.py `answered_again` (the same subject is
  the record's newest-wins). Plan review findings: bin/flow `plan_review_syncs` checks a reviewer's own `answered_by`,
  then asks the module which decision answers the finding (`plan_finding_answer`: one it names by id, else one per
  criterion made since approval).
- **Plan review findings across rounds** (bin/flow `plan_review_standing`, lib/flowcarry.py `plan_findings_standing`),
  before approval too. Each round keeps the plan it read (`plan-review/round-N.plan.md`). A round's open findings are
  matched with `match("plan_finding", …)` against every earlier round's answers (plan.md's responses with their round,
  each the finding that round raised): by its `PLAN-n` id (a), else its words at the criteria it names (overlapping
  criteria near; neither naming any, only the same words carry), resting on the plan text of those criteria then and
  now. Tier a/b of a Keep: **Kept before**, with the reason (`kept`, `kept_text`), and the review's answer to that
  reason shown first on the row. Tier c is settled by the plan review's own confirm pass (bin/flow
  `confirm_plan_findings`, skills/confirm-findings "Answered before"), as the build's confirmation settles a review
  finding with `already_decided`: it is given each finding only offered an earlier answer, with that earlier finding
  and answer, and says `same_as_earlier`. The same: the earlier answer carries as tier b (a Keep is **Kept before**,
  never in `needed`), unless the plan text it rested on changed. Another finding: a new one, asked with no earlier
  answer. Kept by what was compared (`plan-review/same-earlier.json`, bin/flow `plan_offers_judged`), so a pair is
  judged once. Only when the pass failed or said nothing, or for a Change the review still raises: asked, with **You
  answered this in round N as …** and Keep that answer (`earlier`). Asked again because the cited plan text changed: one line for the section,
  "Changed since round N: …" (`changed`), never a note per row. Repeats within a round fold under the first
  (`folded`; the revise records the lead's answer for them), and a finding that asks what an open plan question asks
  goes under that question (`asks`, kind `question`: its id, its words, the criteria either names; tier a or b only,
  since it then leaves `needed`: one merely alike a question stays asked on its own): neither is a row, on the stop,
  or counted.
- **PR threads on your own PR** (the registry's `thread` kind, bin/flow `thread_decisions`): a reviewer's thread is
  matched against the findings you decided on the change (their `seen` marks), anchored to the same file within NEAR
  lines of the decided line or where its code moved, its comment (code blocks aside) against the finding's words,
  resting on the code the decision saw. Tier b: it shows "You dropped this as “…”." with your decision as its reply,
  no fresh draft, needing nobody; tier c: drafted, waiting on you, the decision beside it (section 21). A proposal is
  kept per thread and the code at its line, never per commit.
- **One row per problem on a build card's Decisions tab, whatever found it** (bin/flow `fold_sources`, right after
  `all_findings` gathers them). Every source the tab shows (this round's reviews, a failing test's finding, your own
  review of the branch, a review on older code, the fix rounds' deferred findings, the merge check) is tagged
  `found_in` and folded in one pass: a failing test goes under the finding it fails on (`attach_scenarios`, as on
  review cards; a finding on the code as it is, this round's or one the fix rounds left to the person, `deferred`),
  then `fold("finding")` folds the rest, so the lead keeps the worst severity and lists the others in
  `also` ({found_in, review, key, title, scenario, name}). Nothing raw: a checked finding (confirmed or observed) leads
  its group, and only checked repeats raise its severity, so an unchecked claim never makes a row high nor hides a
  confirmed repeat from the gates. A fix decided, or a decision queued, on any folded key settles the row
  (`finding_keys`). Its row says it once: "Also found by the robustness review
  on older code and the failing test “…”." (shared/also.ts `alsoFoundBy`). The folded keys are its repeats, decided
  with it. `docs/ux/findings-carried-*.png`.
- **Walkthrough choices that restate a finding or a risk** (lib/flowcarry.py `choices_under`, bin/flow
  `fold_choices`, both cards). A risk or a point worth raising that names a finding's key or its spot (a code reference
  within 3 lines, the same file), or else whose title is alike the finding's title or problem (the registry's
  similarity, SIMILAR_LOOSE or more, the best finding only and only when no other scores as well), answers to that
  finding (`answers`, the registry's `risk`/`raise` kinds; the app's old `matchChoice` moved here); a point that carries from a risk (the
  `choice` kind) goes under the risk. The record's `choices.cards[id].under` ({finding: key} | {choice: id}) says so:
  the choice is not asked or counted on its own, the finding's row says "The walkthrough also raises this as a risk:
  …" (`restatedBy`), and the risk's card "Also a point worth raising: …". The app places by itself only for an engine
  that sends no `choices`. `docs/ux/choices-under-*.png`.
- **Faults no test showed are deduplicated the same way** (lib/flowattention.py `fold_problems`, bin/flow
  `fold_choices`; docs/shapes-decisions.md "One problem, one row"). A fault that states a finding's problem goes under
  the finding; two faults, or a fault and a risk or point, that are one problem are one row, on the word of the
  same-decisions pass, of an answer's own check when both were answered alike, or of the registry's `problem` kind. An
  answer keeps what its row said it covers (`covers`), so each of those items stays answered even when the walkthrough
  is written again without the repeat, and makes one fix or one comment. Two answered differently are never folded.
- **Points worth raising keep their key** (`raise:RP1`). The walkthrough's Worth raising part writes its points with
  ids in a `points` block and keeps an id for the same point on a later pass; the engine stamps each point's `since`
  as for risks (bin/flow `raise_since`), and an answer is recorded under the key (`subject`), so a reworded or
  reordered point keeps it (tier a). A page without the block keeps the positional `raise:N`, matched in its words.
  A point is titled by its claim without the stake it opens with; when its bold opening is only the stake ("**Changes
  what people rely on:** the invoices export …"), the sentence after it is the claim, so no point is ever titled by
  its category (behaviour.ts `parseRaise`, lib/flowrecord.py `raise_claim`, alike).
- **Another review at the same spot is offered, never carried** (the `cross` closeness of `finding_anchor`): a finding
  from another review in the same file within NEAR lines of a decided one reaches tier c only, "You answered this
  before as …" with one click to keep it.
- **Decided on this change, never asked again by its own reviews** (build cards). The build's discussion decisions on
  findings (their `seen` marks) are the earlier decisions the confirmation pass reads (`earlier_decisions`, "Decided on
  this change's findings"), so a restated finding comes back `already_decided`; the confirmation is not run again for
  each new decision. A Drop also drops a close repeat of itself in other words at the same spot, its code unchanged
  (bin/flow `person_drops`, tier b against the dropped finding), applied after the confirmation: the candidates it is
  keyed on are the reviews' own, so a drop never sends the rest back to "not checked yet". earlier-decisions.md is
  written only by the confirmation run that reads it, never by a status read.
- **Review cards: the same finding in a later round** is matched by the registry first (`restated_by_match`: tier b
  against a finding settled in an earlier round, its code unchanged); the model's same-finding answer overrides it
  when it gave one. One the person commented on shows under Comments as "Raised in round 1", never a row to decide.
- **More kinds in a line or two.** Each kind is registered with what it says (`text`), its durable `key`, where it is
  (`anchor`), what it rests on (`rests_on`), and whether (c) is offered; `pair`, `match` and `fold` then work for it.
  `fold` folds repeats within one list (the same thing in other words) by the same test: an item that would carry from
  another is its repeat. Folded so: Your step's blocked tests by what blocks them (`step`, keyed by the blocker's kind
  and service; `step_groups`), and the fix rounds' ledger (`fold("finding")`, bin/flow `ledger_same`).
- **Out of date only when what it rested on changed** (2026-12-18). Evidence, tests, the extra checks and the
  walkthrough's parts go stale by their kind's `rests_on` (flowcarry `holds(kind, item, ctx)`: True, False, or None
  when unknown), never by the whole change's diff hash:
  - `test`: the same code as when it ran holds; else it holds while no app code changed since the tree it ran on
    (`scenario_code`; a kept result, the kept pass's tree). Docs, tests and Flow's own files are not app code
    (flowscenarios `NOT_CODE`). A result that holds on an older commit is `fresh` with `older`; `kept` (why it was not
    tested again) is sent only then or when it is stale. bin/flow `test_rests`, `files_changed_since` (git, cached per
    diff in the task's `.rests-on.json`, never a model call).
  - `part` (a walkthrough part, a check of the code, a contract): the files its own text names, else any app code.
    The status's `walkthrough.parts` {section: bool}; `walkthrough.code` keys each decision's code reference by the
    block at it (`code_ref`: `path#<hash>` of the code, found where it moved with `where_now`), so a read mark says
    "The code at X changed" only when that code did, never "moved" for a line number.
  - Diagrams and contracts are compared as normalised text (shared/builtread.ts `diagramText`, `contractText`: spacing,
    case, comments and key order aside), so a re-laid diagram is not new.
  - Said once per list, never a chip or a sentence per row (shared/tests.ts `staleLine`): "The code changed since 3
    results; 1 of them rests on what changed: ‘…’", in Behaviour's header line (proof that ran; a check of the code
    keeps its one line under its behaviour) and on the tests. Why a row is stale or was kept is in its time's tooltip.
  - A read mark reopens a row only when its kind's `rests_on` is false: a status that went stale is not a change, and
    "Reworded. It said …" waits for the meaning verdict (readmarks.ts `whatChanged`; a verdict that never comes falls
    back to word by word).
- **An accepted failure** (`test` kind's `answers`: a Drop or Note on the test's finding, the TEST-n key now or an
  earlier one for the same scenario in alike words; bin/flow `accepted_failures`, `kept_failures`) shows "Failed · you
  accepted it" (`test.scenarios[].accepted`), is counted apart ("1 failed as you accepted"), and is left out of Run
  the failed N and of the added-failed stop.
- **Decisions said in the chat** (`build_choice`: the chosen answer and its question, anchored by what it is about)
  fold into the recorded decision they repeat (lib/flowrecord.py `fold_said_choices`), so How it's built shows an
  unlinked chat decision once.
- **What the card answered, in one list** (bin/flow `card_answers`, local files only, cached in the task's
  `.answers.json` while its files are unchanged): the record's decisions (risk and point answers among them), the
  discussion's and triage's decisions on findings and points, the plan's answered questions, the plan review's
  answers, the proposals the person recorded or said Not now to (`record-checks/drafts-answered.json`, with their
  words), and the conflicts they settled. Drafts, open questions and the chats' prompts are all checked against it.
- **Drafts never come back** (`draft` kind; lib/flowcarry.py `draft_standing`, lib/flowdraft.py `keep_pending`).
  Before a proposal from a chat is shown it is matched against that list and against the proposals still waiting in
  the card's other conversations: the same family (a decision and a change in the plan are one), no other number and
  no negation ("kept 30 days" is not "kept 90 days"), words alike (about the same behaviour, else anywhere on the card).
  A proposal **adds something** when it has more new meaning words than one, or a quarter of its own in a longer one.
  - One the person said **Not now** to never returns in any conversation, reworded or not, unless it adds something.
  - One that restates a decision (or a recorded proposal) is dropped; one alike a decision that adds something is shown
    with **You decided this already: <answer>** beside it (`decided`). A repeat within one draft folds.
  - One still waiting in another conversation is not shown twice. What the person typed or changed themselves (Record
    a decision's words, a one-line change) is theirs to record and is never checked.
  - The pass is also told what was answered (`answered` in its input), so it stops proposing it at the source.
  - A repository chat's build card (draft-build) the person said Not yet to, or already built from the chat, is not
    proposed again in other words (bin/flow `repo_chat_repeat`; every one put off is kept, `dismissed_all`).
- **Conflicts said once** (`conflict` kind, keyed by the unordered pair; lib/flowrecord.py `kept_conflicts`,
  `conflict_groups`). A conflict both of a card's decisions name stays on the newer one only; two conflicts sharing a
  side for the same reason in the same words (the same contradiction reported against several decisions) fold into one
  item of the stop, which names the others (`also`); alike words are two conflicts. The open list keys each by its
  pair (`decision|with`). The summary counts conflicts, not decisions. Besides Settle it (record what holds
  now, or accept another change's), a conflict can be settled without a new decision: **Keep both**, or, between two of
  the card's own decisions, **This one wins** (the other is replaced by it). The app sends it through POST
  /api/decisions (`settle_conflict`); the record keeps it (`conflicts_kept`, with each side's `decision_key`) and the
  decision says it once, quietly: "You kept both: this and ‘…’ stand together." It is never raised again while both
  decisions say what they said then; once either changed, it stands again. `docs/ux/decision-kept-both-*.png`.
- **Questions answered once** (`question` kind's `answers`: lib/flowcarry.py `question_answer`; bin/flow
  `questions_answered`). An open plan question this card already answered another way (a decision recorded from a chat,
  a risk or point answered, a finding decided) is answered: the same question in the same words, or a decision of its
  own about the plan's criteria in words well alike (tier b). Sharing a criterion is no sign by itself: several
  questions of one plan shape the same behaviour, so the answer to another plan question counts only in the same words.
  The status gives it the `answer` with `answered_by`, so no stop, count or panel asks it; the Plan panel says it once:
  "Answered already: <question> <answer> (you decided it on this change)." Approving writes the answer into plan.md
  (`fill_answered_questions`), and the plan's conversation is told once to write it in and never ask it
  (`plan_answered_told`). Alike words only (tier c) leave it open with **You answered this already: <answer>** and **Use
  this answer**, which answers it in one click. `docs/ux/plan-question-answered-*.png`.
- **The chats are told** (bin/flow `answers_told`): every chat turn's prompt (main chat, other chats, the review chat,
  the main chat while Flow is busy) carries, once and again only when it changed, the person's answers one line each:
  those alike an open finding or an open plan question first, then the newest, 16 at most, and the plan questions
  already answered. "Never ask about these again, never present one as open, and never propose one again in other
  words." From local files, cached, no model: its step in the turn's timing event (`answers`) is a few milliseconds.

#### One list of what needs you (2026-12-18)

What "Answered once" leaves open is said in one place. The engine builds the card's **open list** once per status read
(bin/flow `open_items`, status `open`), from the registry's views the status already has: the findings folded across
their sources with their verified mark and their carried and earlier tiers, the plan's questions as
`questions_answered` leaves them, the plan review's `needed`, once those are all answered the revise of the plan with
the answers (kind `revise`, "Flow revises the plan with your answers", while it is due or running), the walkthrough's
choices as `choice_standing` and `fold_choices` place them, the record's conflicts (each once), the fixes decided and
not made, and the tests waiting on the person's step. Each item says its kind, key, title, tab, source, whether it
**needs** the person (counted on its tab) or is to look at (a finding that holds nothing: medium or low, or not checked
against the code) or Flow's to do (a fix decided and not made; the plan's revise, which holds approving), and what it
**blocks** (approve, finish, pr). Not in it: anything answered, carried,
accepted (a failing test whose finding, or the finding it went under, was dropped or noted), placed under another
item, early (the reviews still run: listed apart, counted nowhere), or a candidate not checked yet. Never a model call.

Every place reads it and recounts nothing: the tab counts (Decisions, and Behaviour for a step only the person can
do: the engine still names that tab `evidence`, and the app counts it on Behaviour, shared/open.ts `TAB_HOLDS`), the Reviews label ("1 needs you, 2 more to look at"), the Next panel's stops and notes (shared/open.ts), the
needs-you stops (their items are its items: a finding whose fix is decided and waits is no longer "a serious finding
needing your decision"), the chats' count line, and the gates: approving refuses on its questions and plan review
findings, finishing and opening the PR on its serious findings and its fixes not made, each naming the same items.
With every plan review finding answered and the revise due, `flow approve` starts the revise itself (the plan review
then checks the plan again) instead of refusing on a list that shows nothing; `--no-run` starts nothing and says in
one line what waits. A revise that failed or stopped is the plan review stop's "Flow couldn't revise the plan with
your answers", with Try again. `findings.blocking` and bin/flow `blocking_findings` (the unattended run's stop,
finish's accepted list, the ready event) are its findings that hold the PR, and every message that counts findings
reads it (`finding_items`): the run's ready message and its summary ("2 need your decision"), the note when checks
end after Open the PR now, the ready notes and the end of a discussion. Tests blocked by one thing are one step item (its `scenarios` listed), as
Your step asks once per blocker. Once the person chose Open the PR now, nothing it passed over blocks or needs them (a step it passed over stays listed,
`needs: false`, so its test still has it); what they asked for since does need them, and blocks nothing. An engine without `open` leaves
the app its own counts. `docs/ux/open-list-*.png`.

### Show it working, and how each behaviour is known

The person can always ask for evidence that a behaviour works.

- **One honest chip per behaviour's proof** (shared/showit.ts `proofKind`):
  - "Shown working": a fresh passing test with a video or screenshots, or an observation.
  - "Tested": a test that passed, with nothing captured.
  - "Found in the code" (muted, never "Proven"): only read in the code. It used to say "Checked in the code" and
    nothing else, a claim the person could not see (2026-12-15); the row now shows the code that says it (below).
  - **Only what was seen running proves (0.5.0).** "Proven" (`shared/record.ts evidenceState`, the same rule as
    `lib/flowrecord.py evidence_state`) needs at least one test or observation, every one of them current and
    holding. A code check, a contract, a reading of a file or a CI check never makes a row proven: a row with only
    those is "Found in the code" when each holds and is current, else "Not proven". Beside a seen piece, a code check
    counts only when it raises a doubt (it fails, or could not confirm it); one the code has since outrun changes
    nothing, the row still naming it as out of date.
  - "Out of date", "Fails" and "Not proven" keep their meaning.
- **Show it working.** On a review, every row not shown working has a quiet "Show it working" link. On a build card,
  only rows checked in the code have it.
  - Clicking it runs `flow test --show <ids>`. The engine reuses the behaviour's own in-app test, or plans one through
    draft-scenario (a test already there, a check on one, a reading of the file, or a new one kept as H<n>: "Fewer,
    better tests" below), and runs only that on the card's stack with video.
  - Only that row says "Testing…". When Flow can't do it, the row says why in one line, with the fix (no app to run
    → set it up). Whether the app can run is the status's `slot` (`slot_view`), on a review's status as on a build's:
    a review's status left it out, so every review read as having no app and hid Show it working, the button for
    seeing videos of it.
- **Never refused while something runs.** Nothing blocks the person completely. Show it working on
  another row, or Gather evidence, while the card is held (another row's run, Prove it, a chat turn) waits its turn.
  - The row says "Up next"; the top line says "2 behaviours waiting to be shown". Flow's home service keeps them in the
    card's `show-queue.json` (flowapi `show`), and the first status after the card is free starts everything waiting
    as one `flow test --show` run (`show_next`). Stop clears the queue too.
  - A test run is not the review again: on a review whose reviews are in, a `test` run leaves its phase where it was
    (engine `review_phase`, app `stageOf`). It used to put the strip back on "Reviewing", and the page followed that
    stage to the Behaviour tab, so clicking Show it working moved the person away from the row.
- **A row found in the code shows that code, never a bare claim** (2026-12-15, after "Search button: Search" and
  "Browser tab, results page: Search · Notes" each showed only "Checked in the code"). Under the row, in the Behaviour
  tab's "What proves it" (components/record/CodeProof.tsx, shared/codeproof.ts):
  - **The line that says it.** A snippet of the change, the line and one line either side, with the row's words
    marked and "Said in the code at templates/notes/index.html:6" above it. The words are the copy row's `after`, else
    what follows the row's colon, and any quoted text; a value's place (`{term}`, `{{ x }}`, `%s`) splits them into
    parts, and an entity or escape in the code (`&middot;`, `&quot;`) reads as what it shows. Of the lines that say
    them, an added line wins, then one where the words are the whole string or element text, so "Search" finds the
    button, not the placeholder "Search your notes". A row with no words of its own (a rule) uses its walkthrough
    reference instead (the record's `code`, from the walkthrough's `ref`: "In the code at app/db.py:14"), from the
    diff or, when the change leaves that file alone, the file at the branch's head.
  - **A click opens it** in the side code sheet at that line, the line marked, as any `</>` reference does.
  - **The screen it is on.** When a fresh test already took a screenshot of the row's screen (the record's `screen`,
    matched by screen id; a passing test first), that screenshot shows above the snippet: "The screen it is on, from
    the test ‘search for "list"’".
  - Only when neither exists, one line: "Flow checked this against the code. No single line shows it; seeing it work
    in the app does."
  - Engine: flowrecord gives each behaviour `code` (up to five `path:line` refs from the walkthrough's `ref`/`refs`)
    and `screen` (a screen row's own id, else the item's `on`); walkthrough-doc now writes `ref` and `on` on copy rows.
- **Shown working only when the person asks** (2026-12-19). Show it working on a row, or Gather evidence for all of
  them, runs `flow test --show <ids>`; Flow never starts it by itself (section 18: it used to, after the settle window,
  and a review and its follow-up card each started the same 36-row run nobody asked for). A card with no stack has
  neither; its rows still show their code and any screenshot.
  - **Fewer, better tests: one pass plans the run** (lib/flowshowplan.py, 2026-12-17, after a review's automatic run
    took 36 rows and drafted 36 new tests: the 23 tests Flow's own pass had run counted for none of them, the drafts
    repeated those tests and each other, and a docs page's words got a UI test and a CLI test each). For the rows
    with no in-app test of their own, `show_scenarios` asks one cheap pass (skills/draft-scenario, "Showing behaviours
    working", on the drafting pass's model, Write-ups: `check-decision-scenario-show`; read-only tools) for all of
    them at once, given every row (its words, screen and code refs) and every test the card has (what each did, saw
    and checked). Each row gets one answer:
    - `use` a test that is already there and already shows it: the row is linked to it. A test that passed on this
      code with something to watch is not rerun ("already shown by T1"); otherwise it is rerun.
    - `check` such a test with one more check: kept on that test like a person's "also check that …" (T1+1), and the
      test reruns. The link counts once a run reported that check.
    - `read` the file the row's words are in (a docs page, a message in the code, a log line): Flow looks for the
      quoted words in that file in the worktree (whitespace and quote marks aside, never outside the worktrees) and,
      when they are there, records its reading as the row's evidence (`read:N`, kind `read`: "docs/orders.md says
      “…”"). It stays current while the file still says those words, whatever else changes. The app shows it as a
      reading of the code ("Found in the code"); Gather evidence never takes such a row again. Words not found
      there get a test instead.
    - `skip` a row that is not about the running app (a helper, a pattern, a refactor): no app test; its code
      reading stands.
    - `new` a test for the rows on one screen, page or flow: one per group, never two for one row, never one that
      repeats a test already there; kept as H<n>, proving its rows first.
    One pass for the run is what lets the drafts see each other and the tests already there; it used to be one draft
    per screen, side by side, each blind to the others. Answers are kept in the task folder (`show-plan.json`): the
    same question is never asked twice, a row's `read` or `skip` is reused while its words are the same, and the
    links to tests already there live there too and are counted by the record (flowrecord `build_evidence`) while
    the row's words and the test are the same.
  - **Flow's own tests are linked at the source.** A review's test pass runs before any row has an id, so its report's
    `proves` is empty there (the test skill says so). The walkthrough links them: journeys, screens, contracts,
    existing-users rows, outputs and words as shown carry `scenarios` (skills/walkthrough-doc), as rules carry
    `evidence.scenarios` and waits and states `scenario`; flowrecord reads all three. Before this, only rules, waits,
    states and screenshots named their tests, so a journey or a page's words a test had shown counted as only read in
    the code.
  - **When the pass gives no answer** (it fails, or leaves a row out), `show_drafts` does what it did before, for those
    rows: one test per screen (the record's `screen`), "Show in the running app, on one screen (…), that each of these
    holds, with a screenshot of that screen: (1) …; (2) …", and the rows on no screen grouped by the file their words
    come from (lib/flowshowplan.py `by_screen`, their first `code` ref), so a docs page is one test, not one per
    sentence.
  - A run where every row is already shown, read or not about the app runs nothing: "Nothing to run".
  - **A follow-up round runs as the PR's.** A follow-up round's folder for the author's new commits
    (`review-<branch>-since-<sha>`) is part of the PR's review card, never a card (section 3, One card per change): it
    shares the PR's worktree, slot and tests, and a request that names it means the PR's review (`Api.card_name`), so
    a test run asked by its name starts as the PR's review's (its lock, log and events there, where Stop and status
    find it) and Stop stops it (`Api.stop`, SIGINT, then SIGTERM to its group; bin/flow treats SIGTERM as Ctrl+C); the
    run's exit event (`command exit`, code 130) lands in the PR's review's events.jsonl, and the agent stops with it: a
    stopped wait keeps the agent among the command's children, so main's stop reaches it (bin/flow `wait_live`;
    tests/run.py show_stop_test).
  - **Cleans up what it starts.** Every test pass names a container it starts itself `flow-test-<card>-…`
    (FLOW_TEST_CONTAINERS; the guard refuses another name, except a one-off `docker run --rm` in the foreground) and
    may stop and remove exactly those; the pass removes them when it ends or is stopped (bin/flow
    `remove_test_containers`), and Done removes any a pass cut short left (lib/flowdone.py).
  - **Flow's tests are Flow's.** A test or check `flow test --show` writes and keeps is `added_by: "flow"` in
    scenarios.added.json (flowscenarios `keep(by=)`; an older one is Flow's when its words are the ones Flow writes,
    "Show in the running app…"), status says so, and All N tests Flow ran marks it "Written by Flow" (a check, "added by Flow"),
    without the "You asked" line; the person's stay "Added by you". The failure explainer no longer counts Flow's as
    the person's.
- **Gather evidence for N behaviours.** One quiet button above the list. It runs one pass over every row
  found in the code (and, on a review, not proven), with one line: "Writing a test for each of N behaviours…", then
  "Showing 4 of 12…". Other rows say "In this run".
- **The project's own checks** (lint, formatting, types, the build and its own test suite) are not shown (0.4.3).
  - The engine marks these `project_check` (flowrecord `PROJECT_CHECK`); the app falls back to the same words.
  - An end-to-end scenario is never one of them, so it is never hidden.
- **Every scenario sits on its behaviour.** A scenario the test pass ran without naming one is linked at the source
  (`scenario_behaviour`): its name and expectation have to match exactly one behaviour on two or more rare words.
  - So the sandbox review's failing heading test makes its behaviour "Fails".
  - A scenario that fits none goes under a quiet "Also tested".
  - What a test saw shows in plain words (its checks: "Didn't hold: … Held: …"). Raw URLs, markup and codes go
    behind Details.

### Also shown by, and a failing test in plain words

Proof shared between rows must not jump the reader around or lose their read marks, and a failing test must not read
as cryptic.

- **No jumping.** Proof shows in full once, under the first behaviour it proves. Every other row it proves names it on
  one line, "Also shown by: Empty name, v1 · Empty name, v2 · Disallowed character". Each name opens that proof right
  there (the same item: what it did, what it saw, its video and screenshots) and closes again. Nothing scrolls, and no
  read mark changes, so reading it never means unmarking the row it lives in (shared/proofrow.ts `alsoShownBy`).
- **Less said twice.** A row's proof no longer says "Where it shows: 2 screens · 1 state · …": it read the same on every
  row, and Behaviour owns where a behaviour shows. "Checked against the code" shows only where it is the only proof
  and the chip doesn't already say it, or where the check found it fails (shared/showit.ts `saysCodeCheck`).
- **A failing test leads with three plain lines**: Expected, What happened, and Why when it is known. Below them,
  "This is finding: Search skips the first ten matches" when a finding sits in the code the test points at (the same
  file, within a few lines); it opens Decisions at that finding. Status codes, function names and markup go behind
  Details (`failWords`).
  - The words come from the test pass, once per test: the report's `seen` and `why` (skills/implement-plan), carried
    by the record as `saw_plain` and `why`.
  - Without them, the test's own expected outcome and checks are used, when they read as words.
- **What a test saw leads in plain words, passing or not** (issue 46). The report's `seen` leads every test row, and
  its `actual` goes behind Details; shorthand in `actual` ("2 fetches over 6 ticks, next run now+1h") is treated like
  code, so the test's plain-worded checks stand in for it when there is no `seen` (`seenWords`).
  - A test pass from before the writing rules' "Lines that stand alone" often wrote only shorthand. After a test pass,
    and after `flow doc` rebuilds the walkthrough (the moment an older card's words are brought up to date), Flow
    starts `flow record --plain` in the background, and only when a test with no `seen` wrote shorthand the writing
    check flags. One cheap read-only pass (skills/plain-words, on the `check-decision` model setting) says what each
    of up to 20 such tests saw in one plain sentence. Each answer is kept in the task folder's plain-seen.json per
    the test as it was reported, so it is never asked twice and a rerun asks again; an answer that is still
    shorthand is dropped. The record carries it as `saw_plain`, and the test's own words stay under Details, as
    "As written" keeps the walkthrough's under the headline. A status read only reads the file; a pass that fails
    leaves the test's words as they were (lib/flowplain.py).
  - The walkthrough's own rows of an older card are brought up the same way: the skill's new rule marks the parts it
    is about out of date, and Update writes them again, with the writing check's `context` flags in its one revision.
    No separate rewrite of behaviour rows: a row's words are its identity in the record (matching, lineage, read
    marks), and a second copy beside them would be said twice.
- **A state is named by where it is and what it shows.** "Results page: Heading, search box, empty list, Back link",
  never "Results page: the empty state" or "the other state" (record.ts `behaviourTitle`, on Behaviour too).

### A screen's words, states and waits are parts of its row (2026-12-15)

On a review the walkthrough lists each screen's words ("Search button: Search"), its loading, empty and error states
and how long each step takes, and none of them shows a criterion (a review has none). Each stood alone as a behaviour,
so the Evidence tab listed dozens of cards that held nothing but "Also shown by" and Mark read (49 rows on the sandbox's
"Search your notes"; 20 now).

- **One that names its screen is part of that screen's row** (record.ts `foldOntoScreens`: a words, state or wait row
  with a `screen` that is a screen row of the record, not already a facet of a criterion, not around the change). It
  is that screen's facet, so it is not counted on its own, and Behaviour lists it inside the
  screen's row under its tag, as a build card's facets are. One with no screen stays a row of its own.
- **In the screen's proof it is a line of its own**, under "Words on this screen", "Loading, empty and error states"
  or "How long it takes" (shared/evidence.ts `screenParts`): words by where they are and the words themselves
  (Search button “Search”), its own state chip, and what goes on with it (Testing…, Flow is capturing this). A click
  opens it in place to everything a row has: its proof, the code that says it, Show it working, Test again. Opened at it
  from anywhere, it opens.
- **Nothing failing hides.** A part's proof counts with its screen's (record.ts `proofFor`): one word that fails fails
  the screen, in the count, the chips and the Next panel, and its own line says Fails.
- **Read with its screen.** A part has no Mark read; the screen's mark covers its proof's results, so a part whose result changes makes the screen's row "Changed since …" with the line that says which.
- The engine is unchanged: it still names each part by its own id (Show it working, the auto-capture of rows only found
  in the code), and the app reads it into the screen's row.

### Test again, whenever you like

A test that failed once may be flaky, and code that changed since the last pass may have broken something. The person
reruns any test whenever they like, on the code as it is, and is never told to wait.

- **Test again** sits on every opened Behaviour row that has tests behind it, on each test line under it, and on each
  test in All N tests Flow ran. It is a button where the row fails and a quiet link elsewhere. It reruns just that item's tests
  (`flow test --only`). The row says "Testing it again…", and its test says "Testing again…". The row updates by
  itself when the result lands.
- **Test everything again** sits in the row at the top of Behaviour (Run the tests, below). The Next panel offers it
  too, in one quiet row, before the last step: opening the pull request, merging, or posting a review. It reruns every
  test, the cases the person added too, afresh: `flow test --again` never resumes a pass stopped partway and never
  keeps a result from older code. While it runs, the list's one line says so, and each row and the summary in All N
  tests Flow ran update as results come in.
- **The code changed since the last full test**: a quiet line in that row and in the Next panel, shown only when
  it did. A pass of every test records the diff it ran on (status `test.full {at, fresh}`). Older engines fall back on
  the pass being out of date (shared/retest.ts `fullLine`).
- **Never refused.** Asked while something else runs on the card, a Test again waits its turn and its row says
  "Up next" with Cancel. Test everything again says "Testing everything again once what is running ends." with
  Cancel. It starts by itself once the card is free.
  - Asking twice adds nothing.
  - A test the run going on already covers is not queued again.
  - Test everything again replaces the single tests waiting, and a single test asked behind it adds nothing.
  - Stop clears the queue.
- **Engine**: `POST /api/tasks/<id>/retest {scenarios?}` answers `{started}`, `{queued}` or `{running}` (the run going
  on already covers it), and `POST …/retest/cancel {scenarios?}` takes an ask back (API level 11). The queue is the
  card's `show-queue.json`, shared with Show it working (`{show, retest, all}`). `status()` starts the next item once
  the lock is free (lib/flowapi.py `queue_next`): every test first, else what waits as one `flow test --only` run,
  with Show it working's behaviours (`--show X --only Y`). Status carries `test.retest_queue {all, scenarios}`.
- **Whose code runs.** A review card runs someone else's pull request. One hook decides whether Flow may run a card's
  code when asked: `may_run_code` in lib/flowapi.py (lib/flowtrust.py's verdict; a 403 with `untrusted_code`
  otherwise, and a `test.again` request fails with that reason) and `mayRunCode` in shared/retest.ts (the status'
  `run_code.allowed`). Where it may not, nothing offers a test: the way on is **Run their code** (section 6).
- **Run the tests, by themselves** (components/record/Retest.tsx `RunTests`, shared/owes.ts). One row at the top of
  Behaviour, on changes and reviews: why the end-to-end pass is owed when it is (the engine's account, section 24),
  then the whole pass (**Test everything again**, or **Run every test** when none ran yet) and each narrower way
  that holds something and is narrower than the whole: **Only the N that fail** and **Only the N not seen on this
  code** (`owes.scopes`, each `flow test --only`; the second is the story's `test.changed_since`, and neither counts
  a test the change no longer does). An opened behaviour has Test again for just the tests that prove
  it. The Try it pane shows the same row under its toolbar while a pass is owed and can start. All of them are the
  `test.again` request, so a click shows at once, and one asked while something else holds the card waits its turn,
  said in words with Cancel. With no way to run the change yet, the row offers **Set up how it runs** instead; on a
  PR Flow may not run it is not shown, and the Run their code notice is.
  - A pass by itself is only the pass: no review runs again, findings and the decisions on them are not touched,
    results are replaced per scenario, and its progress is the test pass's own ("Start the app", "Try each
    scenario"). Afterwards the walkthrough's one part written from test results (How it feels) is written again and
    the page put together (bin/flow `pass_alone`: `run_test` then `doc_after_test`); nothing else of it is. The app
    and the browser are given back before that writing starts, so a Replay or another Test again asked right after a
    pass never waits for words. A walkthrough another command is writing at that moment is left to it, never held up or
    cut short (tests/norefuse_test.py); another pass's own rewrite of that part is waited for, since it is from the
    results before. tests/run.py `tests_alone_test` holds the rest.
- Review cards have the same buttons, run against the PR's slot.
- Demo: `FLOW_APP_DEMO_RETEST=<card>` makes one test fail and the last full test old (main/fixtures-retest.ts);
  `FLOW_APP_DEMO_OWES=<card>[:<why>]` makes a card owe only its pass (main/fixtures-owes.ts, tests/e2e/run-tests.spec.mts).
- Views: docs/ux/retest-next-*.png, docs/ux/retest-failed-*.png, docs/ux/retest-retesting-*.png,
  docs/ux/retest-running-*.png, docs/ux/run-tests-row-*.png (Run the tests, the pass owed).

### The story of the change

The Behaviour tab tells what the change does. It is not a log of what was tested, and never a list of every scenario
and screenshot a pass made. Three rules keep it so, each in one place.

- **One record of proof per card** (`lib/flowproof.py`, `test-record.json` in the card's folder). It holds every
  test of the card with the last result a pass had for it, and beside them what the passes recorded for the card as a
  whole (`logins`, `values`, `kept`, `gone`). A pass's report (`test-report.md`) is what that one pass saw: its own
  words and the scenarios it ran. When it is accepted (bin/flow `accept_pending`), its results are merged into the
  record scenario by scenario (`flowproof.merge`): a scenario the pass has a result for takes it, a new one joins at
  the end, every other keeps the result it had, with its screenshots and recording. The same merge serves a full
  pass, a scoped retest, a follow-up round's pass, `flow test --only`, finish's verify pass, a step done in the
  terminal and a step the person marks. The structured data is merged; a pass's prose is never parsed or rewritten.
  Everything that shows the card's tests reads the record: status, the record's evidence, the Behaviour page, the
  walkthrough's tests, findings from failing tests, a retest's scope, the test page (`test-report.html`).
  - A card from before the record has only its last report, which held every result then. Reading it gives the same
    scenarios (`flowproof.read`), and the next result that lands writes the record. Nothing it shows is lost.
  - Which commit each result is from stays on the test step (`scenario_code`, `scenario_diffs`, `scenario_ran`).
- **The rows come from the change, never from the last pass.** The page is built from the record and the walkthrough
  (lib/flowpage.py), so a pass can only change the proof under a row. It adds no row for what it happened to run and
  removes none by not running it. The counts everywhere (the page's strip, the Next panel's notes, the board) come
  from that same set.
- **Out of date is worked out, never judged.** Each scenario says which changed parts its path went through (`parts`).
  The files of those parts are what its result rests on (`flowproof.covers`); a scenario with no such record rests on
  the app's code as a whole, so any change to code reaches it (docs and the repository's own tests reach nothing).
  `seen_on` (bin/flow, with lib/flowcarry.py `test_rests_on`) compares the files changed since the result's own
  commit with those files: reached means not fresh. A pass's reason for keeping a result does not make it fresh.
  - The row says so in one quiet line, "Last seen working on 1a2b3c4. Changed since." ("Last seen on 1a2b3c4. Changed
    since." on a row that does not work), on the row and in its detail (shared/page.ts `seenOnLine`). A current row
    carries no mark, and neither does a result from an older commit the changes since do not reach.
  - What needs the person's eye comes first: what doesn't work is drawn before what was seen working, and within
    seen working the rows whose code changed since come before the current ones (`toPage`, `pageItems`).
  - Status gives the set as `test.changed_since`: the ids of the scenarios not seen since code they rest on changed,
    without the ones that left the change. A retest's "only the ones not seen running on this code" reads it.
- **A behaviour leaves when the change no longer does it** (`flowproof.gone`). Worked out where it can be: every
  file the scenario covers has left the change's diff against its base (bin/flow `change_files`). Where Flow has no
  record of what a scenario covers, a pass may say so in its report (`gone: [{id, why}]`), with its reason; never
  while a file the scenario covers is still in the diff, and never for one it just ran. Gone is off the story, not
  erased: its result stays in the record, it is out of every count (the page's strip, the record's behaviour count,
  `changed_since`), and the page ends with one closed line, "3 no longer in this PR" ("this change" on a card with no
  PR). The line opens to each with why; a click shows what was last seen of it. A later commit that brings its code
  back brings the row back.
- Demo: `FLOW_APP_DEMO_STORY=changed|gone` gives "Search your orders" the page at a step of one change's story
  (main/fixtures.ts `storyPage`).
- Views: docs/ux/story-changed-*.png (rows marked changed since, first), docs/ux/story-gone-*.png (the closed line,
  opened).
- Tests: tests/proof_test.py, tests/run.py story_test (a first pass, a commit to the page's file, a pass that reruns
  only the API, a backend commit, the page's rerun, a behaviour whose code leaves the diff and comes back, a card
  from before the record) and retest_scope_test; app/tests/unit/page.test.ts and record.test.ts;
  app/tests/e2e/story.spec.mts.

### Only what the changes could reach

A small change after a finished pass does not need every test again. A pass inside a command the person started,
after the code changed, reruns only the tests the changes could affect, the rule verify mode already had. It keeps the
other results and says honestly that they ran on an earlier commit. Such passes are the build's own pass resumed after
it stopped partway (`flow run`), a review run again after the author's new commits (`flow review`), and a follow-up
round's pass (`flow followup`), when the person starts them; Flow's own check of the author's push runs no pass.

- **Flow decides what it can, from git** (bin/flow `retest_scope`). Each pass records the commit and the tree each
  test ran on (`test.scenario_code {id: {tree, head}}`, and `test.code` for the last pass). The next pass diffs those
  trees against the worktree now.
  - It runs every test again when the changes are broad, and says why. Broad means a merge came in, or the branch
    was rewritten. It also means dependencies or a lockfile, a migration, configuration or shared code changed, or
    more than 25 code files changed (lib/flowscenarios.py `broad_change`). Flow also runs every test when the plan
    changed, the card spans repositories, or Flow has no record of the earlier code.
  - Otherwise the pass is told the files changed since and the commit the last pass ran on. It is told which tests
    to rerun whatever it judges (`scope.must`): the ones whose covered files changed since their own result
    (`scope.reached`, "The story of the change" above), and the ones that failed, have no result yet, or have a
    check the person added since. A scenario that left the change is not in the scope.
  - The same code, or no finished pass before, is a plain pass of every test, as before.
- **The pass may widen, never narrow** (the implement-plan skill's "Retest after a change"). Before its first test
  it writes `- Rerunning: T3, T7` and one `- Keeping T1: <why>` per test it keeps in the progress file. Its report
  holds the tests it ran and a `kept` list of `{id, why}`; the results are merged into the card's record, and the
  record keeps why each other test was not rerun. A reason given only in the progress file is read from there
  (`kept_reasons`). A test Flow said must run that the report has no result for was narrowed out
  (`flowproof.narrowed`): its reason is not kept, nothing was seen of it on this code, and its row stays marked
  changed since. A test the pass could not run is reported `untestable` with why, which is a result.
- **Kept is not seen.** A kept result keeps its own commit (`scenario_code`), so how it stands comes from the one
  place every result's does (`seen_on`): no mark while the changes since its commit do not reach the files it
  covers, and "Last seen working on 1a2b3c4. Changed since." once they do. Status gives it `kept {why, commit}`. The
  pass itself is current (`test.inputs`) when it ran everything it had to, so Flow does not start another pass for
  the same code; a pass that narrowed is not, and the next command that tests runs what is owed. The last full pass
  (`test.full`) stays the older one, so "The code changed since the last full test" still shows. Test everything
  again is always one click away.
- **What the card says while it runs.** The test step's progress detail carries `retest {of, rerun, because}`
  (lib/flowscenarios.py `retest_progress`). Its items and count are only the tests it chose, read below its choice
  in the progress file. The review card's sentence says "Retesting 10 of 59 scenarios the new commits could affect,
  4 done". Before the pass chooses, it says "Working out which of the 59 scenarios the new commits could affect". A
  broad change gives "Retesting all 59 scenarios, as dependencies changed (package-lock.json)". The progress line
  under any card says the same, with "the changes" (shared/progress.ts `retestWords`). A follow-up round keeps
  progress of its own (docs/shapes-progress.md), where this is the step "Try it end to end". While it runs, the status's
  `test.running.only` is the tests it chose (bin/flow `running_scoped`).
- The stage event still carries `tested.kept` (how many results the pass kept from earlier). No line of the app
  reads it as a sentence since the Activity tab went (section 19): each kept test says how it stands on its own row
  (`seenOnLine`).
- **The person's own tests run everything.** `flow test`, `flow test --again` (Test everything again) and
  `flow review --force` run every test, as before. Test again on one test is `--only`, as before.

### Nothing is deleted until something replaces it (0.6.6)

A test's video, screenshots and recorded steps leave the card only when a later run of it made its own. A run that made
none of a kind used to take the last ones with it, so a test could end with nothing to look at: retested in a terminal,
stopped at a sign-in, or finished without a video.

- **The shelf** (lib/flowearlier.py, `test-earlier/<ID>/`). Before a pass's results land (`accept_pending`,
  `keep_earlier`), what each test it gives a result for had from its last run, and this pass didn't make, moves there,
  with when that run ended. Each kind stands alone: a new video replaces the old one, and pictures the run didn't take
  stay from before. Run after run without one, the last there was stays. New steps are known once the recordings are
  written (`replays_settled`), and take the old ones off the shelf then.
- **Never proof of the last result.** Nothing that reads a test's evidence (the record, the Behaviour page, the reviews,
  the pull request) looks on the shelf: a test whose last run took no pictures has none there. The card shows what is on
  it in the test's detail, under everything of the last run: "From an earlier run, Dec 15", with "The last run took no
  video. This one is from before, and doesn't prove its result." (status `test.scenarios[].earlier`,
  `shared/earlier-run.ts`, `Earlier.tsx`). Its steps can be replayed as that run's (section 41).
- **When it goes.** With the test: an id that came to mean another test (`register_scenarios`, and `media_holds` where it
  is read), or a test the card no longer has. Done removes the recordings on it with the card's own, and keeps the
  pictures.

Tests: `tests/earlier_test.py`, `app/tests/unit/earlier-run.test.ts`, `app/tests/e2e/replay-earlier.spec.mts`.

### Nothing shown is lost (0.5.6)

Starting or skipping work never removes what the card already shows. What a round writes goes beside the current
version and takes its place only when it is complete.

- **A pass that cannot run records only that** (bin/flow `skip_test`). The test step keeps `skipped`, `skipped_code`
  and `skipped_cause`. No report is written, and no scenario is made up to stand for the pass. The last report, its
  screenshots and recordings, the card's record of proof, and what the step knows about each result
  (`scenario_diffs`, `scenario_code`, `failed`, the counts) stay as they are. A card whose first pass could not run
  has no report and no test rows, only why.
- **A pass writes beside what is shown.** Its report goes to the card's pending folder, and so do its screenshots and
  recordings (`test_media`: `.pending/test-shots`, `.pending/test-videos`), and the commands and requests it keeps
  with `flow rec` and `flow http` (`.pending/test-casts`, `.pending/test-http`; `pass_folder`, for a test, hand-off or
  verify pass, which sets `FLOW_PASS_PENDING`). When the report is accepted (`accept_pending`), its results are merged
  into the card's record ("The story of the change" above), the pictures of the results that join it move into place
  first, each over the one of the same name, then the report and the record, each in one move (`land_test_media`,
  "One pass's media" below). Only a pass with a result for every scenario of the record then removes the pictures it
  did not take; commands and requests stay, since the Before pass keeps its base branch recordings beside them. A
  pass that fails or stops leaves every earlier result with its pictures, recordings and requests; what it took waits
  in the pending folder for the pass that continues it. Outside a pass (`flow rec` in a terminal, and the Before pass)
  they go straight into the card's folder.
- **One pass's media (0.5.9).** Everything the card shows of a test is of the pass whose result it shows, never a mix
  of two. A screenshot, a command's recording (with the base branch's beside it) and a request are a result's by
  their paths (the result lists them, `result_files`). A video (`test-videos/<ID>.mp4`, or `.webm` as
  recorded), its poster (`<ID>.jpg`) and its replay steps (`test-replays/<ID>.json`) are the test's by its id, so a
  result that lands takes with it every one of them an earlier pass left (`recorded_by_id`), whether or not its own
  pass recorded one. A pass that keeps no recordings (in the terminal, the hand-off of a step, finish's verify pass)
  or recorded no video of a test leaves no older video or steps beside its result: they go on the test's shelf
  ("Nothing is deleted until something replaces it" below), and the test says why its last run has no steps
  (section 41). What a pass took
  of a test whose result it doesn't give (a video under its id, a file by a name that result shows) is dropped,
  never landed over the kept result's. A rerun writes its files under the same names, so the address of every file
  the Behaviour page shows (a screenshot, its Before, a poster, a video, a command's recording) carries when the result
  that shows it was seen (the observation's `at`: when its pass landed it, which finish's verify pass and a step
  finished with the person move too; `shared/page.ts` stamps each, `api.ts` `fileUrl` puts it in the address): an
  open card reads a new result's files again, never the window's copy of the old ones. So does every other place a
  test's file shows: a step waiting on you (its `ran_at`), the evidence on Decisions and in a behaviour's history (its
  `at`, `api.ts` `mediaUrl`), and a picture the walkthrough's words name (the card's newest result, `testsSeen`). Every
  address of a task file says its stamp, or why its file needs none (`WRITTEN_ONCE`: an attachment, kept by its id;
  `READ_EACH_TIME`: a log or a report's text, read with fetch each time); a chat's file carries the version its
  chat knows (section 37, "A file written again"). Tests: tests/unit_test.py
  `land_media_test`, tests/run.py `results_kept_test`, `rec_test`, `http_cmd_test`, tests/play_test.py `view_test`,
  tests/page_test.py `stamp_test`, app `tests/unit/media-address.test.ts`.
- **One result per scenario, as old as its own pass.** A scenario's result is replaced only by a pass that has a
  result for it. `seen_on` is the one place that says how a result stands: `fresh`, and `commit`, the commit it was
  seen on, once the code is no longer that. The status's test rows, the record's evidence and the Behaviour page's
  rows carry it. The page says "Last seen working on 1a2b3c4. Changed since." on the row and in its detail
  (shared/page.ts `seenOnLine`), and the screenshots and the recording stay viewable.
- **Two questions, kept apart.** `tested_now` says whether the last pass ran on the code as it is: findings from
  failing tests, the added-case stop, steps waiting on you and Feel read it, so results of older code raise nothing as
  if they were current. `results_stand` says whether there are results to show at all.
- **The walkthrough's tests are the record's**, each with the same mark, whatever happened to the pass
  since. A page an older Flow wrote (`walkthrough.html`) is removed only once the walkthrough holds every screenshot
  and recording it links (`page_carried`).
- Tests: tests/run.py results_kept_test, app/tests/unit/page.test.ts, app/tests/e2e/seen-on.spec.mts (the demo's
  FLOW_APP_DEMO_SEEN_ON).

### A test's id names one test for good (0.5.0)

Everything that shows a test links to it by its id: a walkthrough row's `scenarios`, a Feel row's `scenario`, a
confirmed finding's failing test, a show-plan link, a kept result, a recording named `T3.mp4`. A pass that runs
every test again used to number its list afresh, so a row written against the first pass's `T3` (the paging test)
showed the second pass's `T3` (the markup test). Now the engine owns what an id means (lib/flowscenarios.py,
`scenarios.json`):

- **Prevention.** Every test prompt lists the tests the card has, each under its id, and the next free ids: a test
  that tests the same thing keeps its id, a new one takes the next free id, and an id is never given to another
  test (the implement-plan skill's "An id names one scenario for good").
- **Detection.** After each accepted report the engine compares each id with what it meant: the same name, or names
  and what each did alike enough (lib/flowcarry.py tier b's bars, strict on purpose). Otherwise the id starts a new
  epoch, from that report's time, and the event log says so (`scenarios`, `renumbered`). The plan's own tests and
  the person's never change meaning.
- **Links hold only for the meaning they were made against.** A link counts only when it was made at or after its
  id's current `since`: a walkthrough part's `written` (when its writer started; a trim, revision or carry keeps
  it), a confirmation's time (its `scenarios`, else its words, "Test T5"), a show-plan link's `at`, a kept result's
  `ran_at`, a recording's file time against the pass that gave the id its meaning. A link that fails is dropped: the
  row shows no test rather than another test's picture. A card from before the registry is seeded from its report;
  a link older than that holds only when the row's words are about that test (`trusted_link`, rare words).
- **Cases with key frames** (0.5.0). Each check of a test is a case: what must hold, its result, a caption of what
  was seen, its input, and the one screenshot (or exchange) that shows it, read through `flowscenarios.cases`.
  test-report.html shows each case as its picture with its caption. A test also says its `kind` (the change, or
  existing behaviour it keeps), whether it is the change's `main` path, the changed `parts` its path went through
  (the prompt lists them from the diff's hunk headers, `changed-parts.json`), and for a failing existing test
  `on_base`, how it went on the base branch.

**Engine (record track).**
- `lib/flowrecord.py`: build the three entities with links from the existing sources. Use the ids D2 already
  writes: plan criteria, walkthrough rules, test scenarios, findings by question.
- Add `about`, `from`, `proves` and `fresh`.
- The conflict check as an agent pass with a stand-in in tests.
- The per-repo store and the finish hook.
- `flow record [--repo] [--json] [query]`.
- API: the entities in `/api/tasks/<id>`, `GET /api/record?repo=&q=`, `POST /api/decisions` (record a
  decision from any conversation, with its quote).
- The draft pass: `POST /api/tasks/<id>/record/draft` and `flow record --draft` (shapes-record.md).

**App (record app track).** The chips in Behaviour, the Decisions tab and the proof on Behaviour (once the Evidence
tab), and the suggestions that close
conversations.

## 20. Several repositories, and stacks that set themselves up

Some work spans two or three repositories at a time (Acme's core and its CLI), perhaps two projects running at
once. And Flow has to be able to set up, by itself, exactly what a project needs. That means not only Postgres: anything that needs a stand-in gets a mock, Kubernetes included,
because it all runs in Docker anyway.

**Several repositories in one card.** The engine already supports this through linked worktrees (`flow link`),
the cross-repo review, and comments going to each repository's PR. The app makes it first-class:
- **New card:** "Repositories" holds one or more entries.
  - "Add another repository" uses the same picker as section 14.
  - Each repository has its own base branch, and they all share the card's branch name and ticket.
  - Flow creates one worktree per repository and links them.
  - The summary line names every worktree.
- **Card:** the header shows a chip per repository, each opening its PR on GitHub, and beside them **PR details**:
  a sheet with a row per repository's PR (its title, state and checks) and the chosen one's description and checks,
  picked by repository (`RepoPrStrip`, components/PrSheet.tsx; the Pull request tab's until 2026-12-18); ⌘K offers it
  as "Read the PR descriptions".
  - Behaviour (with its proof) and Decisions span every repository. The walkthrough already does, and the
    cross-repo review checks where they meet.
  - The record is written to each repository's Record.
- **Review cards** can cover a PR in each repository: "Add a related PR".
- **Tiles** show the repositories as small chips.
- **Running it, as a stack group.**
  - Every repository with a stack gets a slot.
  - A repository without its own app (a CLI) runs against a sibling's slot, as `slot_worktree` does today.
    Its environment points at that slot's URLs, declared in the profile, e.g. `uses: {repo: "acme",
    env: {ACME_API_URL: "{api}"}}`.
  - Two apps both start and are wired to each other the same way.
  - The browser pane (section 16) gets a tab per app.
  - Milestone 2 places all of a card's repositories on one machine.

**Stacks without limits.**
- **Data adapters.** Postgres stays the default, and existing profiles read unchanged. The profile's
  `data:` lists stores, each with an adapter that implements snapshot, restore, reset, seed and keep:
  `postgres`, `mysql`, `mongo`, `redis`, and `volume` (a tar of a Docker volume, for anything else).
- **Pages.** `pages:` in the profile marks the dev setup's tools that have a page of their own (a database admin, a
  queue's dashboard) with plain names; with the other web apps and the mail catcher, they are the slot's `pages`, the
  browser pane's named tabs (section 16). stack-init marks them.
- **Mocks.** `mocks:` in the profile holds compose services that stand in for what the app depends on but
  cannot run locally:
  - Kubernetes: kind or k3d in Docker, with a kubeconfig handed to the app; the k3s mock runs privileged (k3s
    needs it), so a stack with it has root-equivalent access to that machine's Docker;
  - AWS: LocalStack;
  - other clouds' emulators;
  - an OIDC or SAML provider;
  - email: Mailpit;
  - webhooks and third-party HTTP APIs: a small generated mock server, built from the provider's OpenAPI
    or docs.
  Mocks live in flow's private folder, never in the repository. Each one can expose what it received
  (emails, calls), so the test pass captures it as evidence. An email sent through Mailpit becomes a
  screenshot under Looks › Outputs.
- **Sets itself up.** stack-init becomes autonomous first:
  - It reads the repositories and works out services, data stores and external dependencies.
  - It writes the profile, data adapters and mocks.
  - It starts a throwaway slot and fixes the profile until health checks pass.
  - It asks the user only what only they know: where secrets and env files live, and where baseline data
    comes from, with "start empty" offered.
  - For several repositories, it sets up the group and the wiring between them.
  - In the app, "Set up how this repo runs" (sections 16 and 17) shows plain progress steps. The chat opens
    only when it needs the user.
- **The repository's own dev services come first** (Acme already runs MailHog in its dev setup, so a second mail
  catcher from Flow would be redundant). stack-init runs what the repository's dev setup already runs (its compose files,
  devcontainer, Tiltfile, Makefile, README), with the same image and settings. A mail catcher, LocalStack or fake
  identity provider from there becomes an own-service mock, with `from` naming its file and service. A Flow
  recipe only fills a gap. An own service with `inspect: {"mail": "mailhog" | "mailpit"}` lists each email
  it caught and links its inbox, as Mailpit does. The app titles any mock with an inbox **Email** and counts emails.
  Acme's profile now runs its `smtp-server` MailHog instead of Mailpit.
- **The test pass may add a mock.** When a scenario needs a dependency the stack lacks, the test agent
  proposes a mock rather than skipping the scenario. Flow adds it to the profile and records it as a
  decision ("Added a Kubernetes mock (k3d) to test the operator's sync").

**Engine.**
- Stack track: data adapters and `mocks` in `lib/flowstack.py` and STACK.md, backward compatible; stack-init
  goes autonomous-first, with mock recipes; the test pass's add-a-mock; `tests/stack_test.py` extended
  with fake docker.
- Multi-repo track: POST /api/cards accepts `repos: [{repo|github, base?}]` and links worktrees; stack groups
  with `uses` wiring; slot state per repository; review cards with related PRs.

**App.** Multi-repo track: New card's Repositories list, per-repository chips and PR strips, tiles,
related PRs on reviews, and browser-pane tabs per app.

## 21. Reviewers said: answering review comments on your own PR

It has to be very intuitive.

The app's version of `flow address`, `flow replies` and the address-comments skill. Flow reads and checks every
comment ahead and suggests what to do; you choose, one comment at a time. Flow never decides a comment, changes the
code for one, or posts a reply by itself (2026-12-21: "I don't want this thing where it just auto-addresses, because
this is how scope grows"). Nothing goes to GitHub until you click Post and confirm.

**It shows up by itself.** The Review inbox's query also reads your own open PRs (`mine` in
docs/shapes-review-inbox.md). There is no polling per card. When reviewers leave comments, the card's Build tile gets
**Reviewers said 3** and moves to the top of its column with the cards that need you, and the sidebar's Build count
includes it. Changes requested with no open thread shows **Changes requested**. A thread you skip stops counting
there until the reviewer writes in it again.

**Every comment waits on you (2026-12-21).** One reading of what the comments need, shared/address.ts
`commentsNeed`, drives the Decisions tab's "Review comments" list, its count and the Next panel, so none says a number
another does not. A comment needs the person while its thread waits on their choice, or while they chose a fix that is
not made yet or a reply that is not posted yet. There is no "Flow handled n comments" line and no Undo of Flow's
decisions: Flow makes none.
- **Read ahead, never acted on.** When the inbox sees new comments on your PR, Flow starts `flow address --prepare`
  on the card (lib/flowapi.py `address_prepare_start`): each comment is read against the code and gets Flow's
  suggestion, so it is ready when you open the list. That read decides nothing, edits nothing and posts nothing.
- **The list.** Every comment has one row with its state: To fix, Fixing, Fixed, Pushed back, Answered, Skipped,
  Answered on GitHub, or Fix already made (a fix an earlier Flow made alone, yours to keep or take out). Each row
  has its own Post, and several can be selected and posted with one confirm; "All n on GitHub" opens the PR's
  threads.
- **The Next panel** says "n review comments wait on you", with **Go through them**, which opens the list.
- **After posting:** the comment moves to the answered list, which says who asked what and what you chose; where
  it is in the code waits behind the row's `</>` control (section 17, places in the code), as on the rows still to
  answer. The comment being answered names who, and Show the code under it gives each place with its code.

The board's chip still counts what GitHub has waiting on the author (the inbox's `mine`), Flow's unposted replies
included.

**One comment at a time.** Each comment that needs a choice is on the card's Decisions tab, in the "Review comments"
list (the `toDecide` slot). It appears on a card with no walkthrough too. Under it, "Latest comments on your pull request": what others last said on the PR's
conversation, not on a line of code, each with Open and "All N on GitHub" (the Pull request tab's until 2026-12-18,
section 15). They ask nothing, so they have no proposal and no count. A line says who commented and that Claude has a proposal for each, or that Claude is
still reading them, and the threads follow, one at a time, the first taking the keys:
- the reviewer's words, unchanged, and "and 1 more saying the same" when other threads ask the same thing (the
  brief's `same_as`; those threads are decided together);
- **About:** what the comment asks, in a line; **Show the code** opens the diff hunks and Claude's reading;
- whether the reviewer is right (`right`: yes, no, or can't tell) and why, citing the code (`evidence`, `path:line`);
- Flow's suggestion: **Fix it:** the change it would make, described only, with the reply once it is fixed; or
  **Reply:** the answer it would give; or **Skip it:** with why.
The person chooses: **Fix it**, **Push back**, **Answer** or **Skip**, and can correct the suggestion in a line first
(Claude writes it again) or ask about it.
- **Push back:** the person disagrees with the reviewer and says why in a line. Claude drafts the reply in their
  words and checks their reason against the code (`push_back` {reason, holds, objection}): when the code goes against
  them, one plain line says what, at `path:line`. Sending it records their reply with `status: "pushed_back"`.

**Fixes, then posting.** Each choice is acted on at once, per comment.
- **Fix it** sends the fix to the card's discussion, which makes it and checks its own edits (`/fix` with `no_next`:
  no run after, so nothing is committed or pushed by itself), with the progress line every long command has.
- **Post** goes per comment, or for several with one confirm. A reply that describes a fix waits until that fix is
  made and checked, and a line says why. A second Post while one waits joins it (the `post.replies` intent's merge:
  the replies by thread, the later text winning, pushing first when either asked).
- The confirm sheet shows each reply exactly as it will be posted, under the comment it answers, and the files that
  will be committed and pushed. Push uses your own git identity, only to the PR's own branch, never with force. If
  your git identity or gh sign-in is missing, the sheet says so with the command to run (`git config --global
  user.name "Your Name"`, `gh auth login`) and can't post. Flow never sets an identity or signs in for you. Cancel
  sends nothing.
- Replies never @-mention anyone, unless you typed the mention in an adjustment.
- After posting, the comment moves to the answered list, and the inbox refreshes, so the tile's chip goes.

**Engine.** `GET /api/tasks/<id>/address` (`flow address --threads --json`, and `--prepare` in the background for
proposals not written yet); `POST .../address/threads/<key>` `{action, reply, note, applied, push_back}`; `POST
.../address/threads/<key>/redraft` `{hint}`; `POST .../address/threads/<key>/push-back` `{reason}` (`flow address
--push-back KEY --reason-file F`, intent `address.push_back`); `POST .../address/post` `{replies: [{key, text}],
push}`, the only GitHub write, answering {posted, failed, stale, prs} (`prs`: per PR, {name, primary, url, posted,
failed, stale}). The view carries `prs` (every PR on the card: {name, primary, url, error}) and each thread its `repo`.
Each thread's `proposal` is {action, about, right, evidence, change, reply, same_as,
needs_you, push_back}; each `answered` entry adds {author, repo, path, line, said, about, decision, status}, kept from when
the reply went up (the address task's `posted_info`). It posts only the drafts as saved, only for threads still waiting, and only when no fix is unsettled.
API_LEVEL 5. Since 0.4.3 the reads and the decisions run on the threads the last read of GitHub saved (threads.json,
`--saved`), GitHub is read again in the background at most once a minute, and `?fresh=1` reads it now (section 42,
app/docs/shapes-address.md).

**A proposal is drafted once per thread and the code at its line (2026-12-18).** Proposals used to be kept per
commit, so every push drafted every undecided thread again and the same thread came back reworded. They are kept in
one folder (`address-briefs/threads/`), per thread key (a new comment gives the thread a new key: drafted again), each
with the code at the thread's line when it was drafted beside it (`<brief>.seen.json`, lib/flowcarry.py
`thread_seen`). A push that leaves that code standing within the window, wherever it moved, keeps the proposal
(`thread_code_stands`); one that changes it sets the proposal aside (`.stale`) to be drafted again (bin/flow
`address_refresh`, on every fetch). A folder an earlier Flow kept for the commit checked out now becomes the new one.
- **A thread that restates a finding you decided** on the change (bin/flow `thread_decisions`, the registry's `thread`
  kind; "Answered once"): at its spot and in its words, the code it saw unchanged, it gets `decided` {key, choice,
  note, read, tier, why, made} and a proposal Flow writes from that decision, with no draft: a reply ("We decided to
  leave this as it is: <your reason>."), which you read and accept like any other, and it does not wait on you. The
  thread says "You dropped this as “…”." once, in place of the About line. Only close (tier c: the code changed since,
  or the words differ more), it is drafted as usual, the drafter told of the decision, and waits on you: "Close to a
  finding you decided before", with "Close to “…”, which you dropped. The code there changed since." A correction you
  gave (Adjust) is never replaced by the decision's reply.

Demo data: `FLOW_APP_DEMO_REVIEWERS=1` (four threads on "Show reports in the viewer's timezone"), `=signed-out` (the
same, with gh signed out), `=decided` (a fifth thread restating a finding you dropped; docs/ux/reviewers-decided-*.png),
`=made` (an earlier Flow's fix of the two exports, waiting on Keep or Take it out; docs/ux/reviewers-made-*.png),
`=linked` (the same card across the app and its api, whose PR has two threads of its own).
Tests: `tests/run.py` address_app_test, thread_match_test, `tests/inbox_test.py`,
`app/tests/unit/address.test.ts`, `app/tests/e2e/reviewers.spec.mts`. Shots, `docs/ux/reviewers-*-{light,dark}.png`:
`board` (the chip on the tile), `thread` (one comment with Flow's read and the four choices), `push-back` (the line
why), `rows` (each chosen comment folded to its row), `confirm` (the sheet before posting), `answered` (after
posting), `signed-out` (the sheet saying what to run), `decided` and `made` (the two demo modes above).

**Your own review, where only you can push (2026-12-14).** GitHub lets nobody request a review from themselves, so on
a one-person repository (a sandbox, a personal project) the only review comments are the author's own. There, and
only there, a thread the author started and nobody answered waits on them like a reviewer's; their reply answers it.
"Only you can push" is GitHub's collaborator list having one name (lib/flowgithub.py `only_you`, kept 10 minutes,
asked only when such a thread exists; no on any error). On any other repository a thread the author starts stays a
note for the reviewers. Both `flow address` (pending_threads) and the inbox's `mine` count (`yours`) use the rule
(`waits_on_author`); comments.md tells Claude the comment is the author's own review. Tests: `tests/run.py`
address_own_review_test, `tests/inbox_test.py` unit_test, `tests/github_test.py` own_pr_test.

**Flow never decides for you (2026-12-21).** The automatic round over the comments (`flow address --auto`, 0.4.3
to 0.5.4) is gone, with its setting, its progress and its Undo. What it left on a card is settled when the view is
built, and written back once by the next command that may write (bin/flow `address_flow_left`,
`address_settle_flow`; the service's read writes nothing):
- a decision Flow made alone and did not act on (a reply or skip not posted, a fix not made) is a suggestion again,
  waiting on the person;
- a fix Flow already made in the code and did not post shows with no decision and `made: true` ("Fix already made"),
  its reply draft in `reply`: **Keep** records it as the person's fix (decided, applied, with that reply), and **Take it
  out** (`address.undo`) has the card's discussion take it back out of the code, after which it waits on the person;
- what was posted stays answered.
- **A reply that is missing.** A thread decided as a fix or a reply with no reply text (a terminal session that left
  none, a draft lost) gets `reply_missing` and `needs_you` "The reply is missing", and is not among the replies to
  post (bin/flow `address_missing_replies`, local files only, which the card's open list can share).
- **Answered on GitHub.** A thread you decided and then answered on GitHub yourself (its last comment yours, newer
  than the one you decided on) leaves the threads and is listed in `answered` with `by: "github"` (replies posted from
  Flow carry `by: "flow"`), from the same read (bin/flow `address_answered_elsewhere`).
- **Post is never refused.** "Post n replies and push" is always clickable while there is something to post. The
  click is a `post.replies` intent the card's owner takes at once and keeps waiting only for what really conflicts
  with committing the worktree and pushing it (bin/flow `post_wait`, lib/flowintent.py `_post_held`): a fix a reply
  describes that is not made yet (the click makes it first), a check of the fixes that runs, or an edit to the code in progress (`code_editing`: a chat or discussion turn that may edit counts only
  once the code moved from where its turn began, `code_at`; the build and other holders of the code count while they
  hold it). A chat turn that only answers, and a test pass, hold nothing of it. While it waits it says so where it was
  clicked, with Cancel ("Posting · Saved: posts when Flow's reply finishes."). The view's `held` names what it waits
  for, in a line.
- **An owed check runs on the click.** When edits are owed their check and nothing runs it (`check_offer`), the click
  starts that check (the one Done discussing runs) and says "Checking your edits, then posting."; the post goes once
  the check settled them, and fails with `failed.check_unsettled`, said where it was clicked, when the check leaves
  them owed. Done discussing shows on every chat that may edit, a finished card's too (shared/chats.ts `showsDone`).
- **The inbox agrees.** Each fresh read of the threads, and each Post, settles the inbox's count of that PR's comments
  at once (lib/flowinbox.py `Inbox.settle`: it drops what the read no longer finds waiting, never adds, and changes
  nothing when the inbox read GitHub after the read began).

Tests: `tests/run.py` address_suggest_test (the guard: reading, preparing and the service's read ahead decide,
edit and post nothing; push back), address_flow_left_test, `tests/progress_test.py` fix_check_steps_test,
`tests/inbox_test.py` unit_test.

**A card across repositories: the PRs on a card (2026-12-21).** A card that spans repositories (section 20) has a PR
in each, and the comments on all of them are the card's: one list, one count, one Post. bin/flow `card_prs` is the
one list of them, from the card's own links (`linked`, read from the build task even for the address task, so the
address work sees the linked worktrees too: their code, their diff, the fix check over them), the card's own first.
- **Read per PR, in its own worktree.** `address_fetch` reads each PR's threads with `gh` in that repository's
  worktree. A linked repository's thread carries `repo` (its name; null for the card's own) and is named
  `<repo>:<path>`, as findings name its files (`address_file`): in comments.md, the read ahead, the proposal's code,
  the app's sentences (`api:orders.go:42`; shared/address.ts `whereOf`, `fileOf`) and its places in the code (the
  repository's name first). Keys are GitHub's node ids, which no two PRs share. comments.md gives a linked thread its
  repository and worktree, and the read ahead and the skill read, check and fix its code there, never in the card's
  own.
- **A PR that can't be read just now** keeps the threads its last read found, and the view's `prs` says why
  (`error`); the app says "Couldn't read the comments on api's PR just now: they're as last read." The others are read
  as usual. Only the card's own PR missing is an error, as before.
- **Fix it** tells the discussion the file as `<repo>:<path>` and that its fix is made in that repository's own
  worktree (shared/address.ts `fixMessage`). The fix check covers every worktree of the card, as it does for the build.
- **Post goes PR by PR** (bin/flow `confirmed_replies`): each PR's fixes are committed and pushed in its own worktree
  to its own branch, its threads checked live, its replies posted with `gh` there. What stops one PR (a push, a
  reply GitHub refuses, its threads unread) stops only that one; only when every PR is stopped is the click refused,
  as on a card with one PR. The answer says per PR what went up and what did not (`prs`), and the app says both: "Couldn't
  post the reply on api:orders.go:58: … 2 replies on shop's PR went up." The confirm sheet names the linked files
  `api:orders.go` and says the fixes go to each PR's own branch.
- **A PR GitHub will not give is said in the app's words.** Every read of a PR's threads goes through
  `fetch_threads`; when GitHub does not answer it, the read stops with the reason code `failed.threads_unread` and why
  (`signin`, `limit`, `network`, `other`, from what `gh` printed), never the command `gh` was sent or what it said back.
  A post carries it per PR (`prs[].failed.reason`) and, when no PR could go, as the click's own refusal (on a card with
  one PR too); the app writes the sentence (shared/reasons.ts): "Couldn't post the reply on api:orders.go:58: GitHub
  couldn't be reached to read the review comments. Try again."
- **Waits per worktree.** A post waits only for what conflicts in the repositories whose PRs it answers
  (`post_wait`): a turn editing only another repository of the card, or edits owed their check only there, hold it
  not (`code_editing` with each repository's part of the code's fingerprint, `code_at_repos`; `edits_since_check`
  per repository). A check of the fixes running holds every post: it may edit any of them.
- **Counted together.** The board's chip, the sidebar and the Next panel count the comments waiting on every PR of the
  card (shared/inbox.ts `mineFor` over `cardPrUrls`: the card's PR and each repository's in `repos`). A post settles
  the inbox's count of every PR it went to, and the service reads ahead once per card when any of its PRs has new
  comments (lib/flowapi.py `build_cards_by_pr`, `address_prs_read`).
- **What was saved before** (threads.json with no `prs`, a card with one PR) reads as the card's own PR's: nothing to
  move. Tests: `tests/run.py` address_linked_test, address_old_saved_test; `app/tests/unit/address.test.ts`;
  `app/tests/e2e/reviewers.spec.mts` (`FLOW_APP_DEMO_REVIEWERS=linked`).

## 22. What the terminal does, the app does too (2026-12-13)

**Check the merge (`flow merge-check`).** The git hook runs it after a merge from the base branch; the app also
runs it when you ask.
- A build card whose branch has merges from the base that no check has seen gets a stop, `merges_unchecked`:
  "The merge from the base branch is not checked" (or "N merges..."), with "The last merge check stopped before it
  finished." in front when the last one failed. Its button is **Check the merge**. It does not hold the card:
  Finish and the PR check merges anyway. The stop is hidden while the card runs or a merge check runs, and once
  the PR is open.
- `merge-check` is an API action (`POST /api/tasks/<id>/actions/merge-check`). It takes `args: ["--again"]` and
  `merge: <sha>`, which must be 7 to 40 hex characters or the call answers 400; `--force` and `--from-hook` are
  dropped. It waits on the run lock and on the merge check's own lock (409). Stop asks "Stop the merge check?";
  Check the merge runs it again.
- What it finds is checked against the code by the same command (section 19, "Verified, on every item"), then joins
  the card's findings with `merge:MRG@<hash>` keys that name no merge, and review `review-merge`. In the Decisions tab
  each one says **Merge check** where it came from, and takes Fix it, Drop and Later like any other finding;
  one its confirmation did not get to says **Not checked against the code** and holds nothing up.
- **⌘K offers what the page offers.** Under "On this page", the palette lists the enabled buttons on the page that
  are marked for it (`data-palette`): Check the merge, and each Repair. Choosing one clicks it.
  **Keyboard shortcuts** (or typing "keys") lists every key the app takes: ⌘K, ⌘N, ⌘1 and ⌘2, ⌘, ⌘F (section 43),
  ⌘↵, ⌘T, and on a card `a`, `j`/`k`, Esc and ⌘.

**Repair (`flow fix`, the flow-repair skill).** This Mac's checks and each machine row whose checks
fail get **Repair**.
- It opens a conversation in the Ask overlay (InlineAsk, with a `conversation` of its own rather than a thread),
  titled "Repair This Mac with Claude" (or the machine's name). It quotes what fails and starts at once with "Fix
  what the checks found.": the click is the request.
- The engine side is `flow fix --turn` / `--done` behind `/api/machine/repair` (`GET`; `POST` `/turn`, `/stop`,
  `/done`, `/undo`, `/attachments`). Its state lives in `<work_dir>/.repair`, not a card. The first turn reads
  `flow doctor`, backs up the private folder (`.fix-backups/<stamp>-fix`), and runs the flow-repair skill on what
  doctor found and what you said. Later turns resume the same session. A turn after Done is a new repair, with a
  new backup.
- **Undo** runs `flow fix --undo --if-latest <this repair's backup>`. It refuses when a newer backup exists, so
  it never puts back an older folder. It works once, and the conversation says "Your settings are back as they
  were before this repair."
- **Done**, or closing the panel, runs doctor again ("Checked again: 1 still to fix."), and the page checks the
  machine again.
- **Local only, never signs in.** It changes only that machine's private folder, on that machine's own Flow
  through its home API. No `flow sync push`, and no other machine's folder. Where a fix needs a sign-in, Claude
  names the command for you to run there (`codex login --device-auth`) and waits. The guard hook blocks
  `login`, `logout`, `setup-token`, `add-authtoken` and the like for every agent session, so it can't run one.
- Other machines answer the repair routes only once their Flow has this change. An older Flow answers 404, which
  the panel shows as an error.
- **On a card** it is Fix it with Flow (section 13): the same conversation about one card's stop, `flow fix --task
  <card>` behind `/api/tasks/<id>/sessions/repair`, ending in the stop's own Try again.

Demo data: `FLOW_APP_DEMO_MERGE=<card>`, `FLOW_APP_DEMO_DOCTOR=1` (This Mac fails),
`FLOW_APP_DEMO_MACHINES=1` (mini fails). Tests: `tests/run.py` merge_check_test, `tests/repair_test.py`, guard_test
in `tests/unit_test.py`, `app/tests/e2e/parity.spec.mts`. Shots: `docs/ux/parity-*-{light,dark}.png`.

## 23. A card's end: Done means merged

**Done is merged, or marked done.** A change is done when every PR it has is merged on GitHub, whoever did it, or when
the person marks it done. Flow notices a merged PR when it refreshes it. Since section 24 there is no Done column: a
done change leaves the board, and the board's quiet **Done · N** lists it.

| What happens | What Flow does |
| --- | --- |
| Every PR of the card is merged | Stops everything running on the card, then cleans up. No click. |
| **Mark done** (or **Merge** in the app, once merged) | The same, at once. |
| A PR is closed without merging | Nothing: the card, what runs on it, its stack and its worktree stay until Mark done. |

**Closed without merging is the person's to end.** The work landed nowhere, and stopping what runs and removing a
worktree can't be taken back, where one click can always follow. The card stays where it is on its board, its Next panel
says "Its pull request was closed without merging. This change stays here until you mark it done." and leads with **Mark
done**, with what it would lead with otherwise beside it (Stop while Flow works on it). A card across repositories follows the
same reading: it ends by itself only when every PR is merged and none of its repositories holds work with no PR yet.
What the person decides on such a card is still carried out; Flow checks no new commits and rewrites no walkthrough there
by itself. A card cleaned up after a close, by a Flow from before, stays in Done.

**Its work ends first (lib/flowres.py `ended`).** Merge, Mark done and Delete share one way to stop what runs on a card
and to know it has stopped:
- From before it looks until the cleanup is over, nothing takes a resource of the card, so nothing saved, waiting its
  turn or due starts in between. What was asked before then is taken back, as Stop takes it back.
- What is going up to GitHub finishes first (comments, replies, a push and its PR), for two minutes at most. Everything
  else on the card's registry stops: Ctrl+C, then SIGTERM, then SIGKILL, with its agents. So do a session in a terminal,
  Try it, and a chat's agent kept running between messages. Only processes the registry names, and what they started,
  are ever stopped, never one found by its name.
- The cleanup starts once all of it has gone. When something will not go, nothing is removed, and the card says so:
  "Flow couldn't stop the review, so nothing was removed. Try again in a moment." It goes on by itself once that is gone.
- Each is stopped on purpose, so none reads as a failure, an interruption or a stop that needs the person.
- Two at once (the service sees the merge as the person clicks) are one cleanup: the second joins the first. A delete
  asked for during a cleanup waits for it, then deletes.

The confirm says what it is doing ("Stopping the review…", then the cleanup's steps) and can be closed meanwhile: the
work goes on, the strip shows it, and a toast says how it ended. A Flow below API level 31, on another machine, waits
for what runs to finish instead and says nothing while it does, so there the confirm says that it waits.

**Merge, from the card.** The card asks GitHub (`GET /api/tasks/<id>/merge`, lib/flowmerge.py) whether the person
can merge every open PR of the card now. A strip under the header shows only when there is something to do there
(since section 24, Merge and Mark done are the Next panel's buttons on changes and reviews alike, and the strip
stays for a card that has ended):
- **Merge** shows only when every PR is approved, its checks pass, it has no conflicts, it is not a draft, and
  nothing a branch rule waits for is left (`mergeStateStatus` CLEAN or HAS_HOOKS). The person must also be able to
  write to the repository. Merging as an admin doesn't count, because that bypasses the branch rules.
  The strip then says "Approved, checks pass, no conflicts." Merge is its one filled button; Mark done sits beside it
  as an outline button, because it leaves the PR open.
- Otherwise there is no strip. The card's own work (its review, its stage) leads, and nothing above it nags. Why it
  can't merge yet is said in Mark done's confirm, in one line: "It is waiting for an approval", "Its checks are
  failing", "It has conflicts with main", "It is behind main; update its branch first", "A branch rule still blocks
  it", "You can't merge in acme/app". On a card across repositories, the line names the PR ("acme/cli#4: its checks
  are still running"). The strip and the stage line read the same state: a PR whose line says approved is the one
  the strip offers to merge.
- On a review card, Merge shows only when the person can merge. Otherwise the card goes to Done once the PR is
  merged, and says nothing about it until then.
- The confirm names the PRs in the order they merge: the card's other repositories first, then its own. It offers
  the methods every repository allows, starting with the repository's default (`viewerDefaultMergeMethod`).
- Confirming runs `flow merge <task> --yes` with the person's own gh. Each PR is checked again just before it
  merges and is merged at that head (`--match-head-commit`), never with `--admin` or `--auto`. The first failure
  stops it and says which PRs merged.
- Then what runs on the card stops and the cleanup runs, in the same stream. A merge GitHub refuses stops nothing.

**Mark done.** Next to Merge, alone, or in ⋯:
- On a PR merged on GitHub and not cleaned up yet, it is the strip's filled button. On one closed without merging, it is
  the Next panel's.
- On an open PR that can't merge yet, it is in the card's ⋯ ("Mark done…"). The confirm says once that the PR is
  still open and why it can't merge, and that it stays open on GitHub.
- Nothing on the boards is draggable (there is no Done column to drag to, section 24).

**The cleanup (`flow done [--force]`, lib/flowdone.py).** One command, behind `POST /api/tasks/<id>/done`. The same
command runs by itself, detached, when the service sees every PR merged. Once the card's work has ended (above), its four
steps are kept in the task folder's `done.json` as each one finishes, so it is idempotent and picks up after a crash. A
lock lets only one run at a time.
1. **Keeping the record.** `flow record --save`, and the status as it is now (`status-final.json`). The card shows
   that status once its worktree is gone.
2. **Removing the stack.** `flow stack teardown --holder <worktree>`, per repository. It removes the slot's
   containers, networks, named volumes and images by exact name, never by prune or filters (what belongs to no card is
   the storage clean-up's, section 13). A slot is held by its worktree, so it stays while another card uses that
   worktree (below). It also removes seeded data, mocks' state, router entries, the https domain
   and the holder line, and what it removes is counted inside this step ("3 of 5 containers").
   The browser pane's profile for that slot (`persist:slot-<stack>-<slot>`) is cleared by the app, which then
   tells the engine (`POST …/done/browser`).
3. **Removing test files.** The task folder's logs, browser output, test results, traces and temp files go. A raw
   video goes only once it has a still beside it.
4. **Removing the worktree.** `git worktree remove` and `git branch -D`, in each repository. This happens only for
   a worktree Flow made (under `<repository>-worktrees/`), never with `git worktree prune`. Uncommitted work, or
   commits not on the remote, keep the worktree, and the card says why: "Kept the worktree: 2 commits not
   pushed". **Delete anyway** (`--force`, behind a second confirm) removes it. The rest of the cleanup runs either
   way.

**A worktree another card still uses stays**, with its branch and its app's slot, whatever is asked: Mark done, a
merge, Delete anyway or Delete card. Another card uses it when it records it, as its own or as a linked repository's,
and its own cleanup hasn't got that far. The card's own other task folders (a review's later rounds, a change's address
and fixes tasks) are not another card. The card says so, "Kept the worktree: another card still uses it: Sort the
orders list", with no Delete anyway for that alone. The last card that uses it removes it, also when two end at the
same moment, and the first then says its worktree is removed. When the other card lets go of it without that (it is
unlinked, or that card ended and kept it for work not pushed), the service runs the finished card's cleanup again, which
removes it or says what it is kept for now. Delete anyway never covers work in a worktree the card had left to another.

The card's record stays: behaviours, decisions, findings, the walkthrough, the chat, and the evidence with its
screenshots. While the cleanup runs, the confirm and the tile show its step ("Removing the stack… 2 of 4"). Then
the card shows one quiet line, "Removed the worktree, its branch and the app's stack and data · 1.2 GB freed",
and the tile shows "Worktree removed".

**A done card says it is done.** Its badge says Done, every stage dot is complete, and the stage line says how it
ended: "Done · Merged 2h ago", "Done · Closed 3d ago" or "Done · Marked done" (the time is when the cleanup
finished, which runs once GitHub says merged). The cleanup's progress line shows under it only while it runs. A done
card counts as needing no one, on the board and in the sidebar. Its header asks for nothing either: the record line
counts no open decisions, conflicts or decisions not followed, and the Decisions tab shows no count. What was open
when it ended is still in Decisions to read. On the board its tile says "Merged 2h ago · worktree removed", or why a
worktree stays.

**A done card offers no more stage work.** Its header has no primary button, its stops are gone, and neither ⋯
nor ⌘K offers anything that needs its worktree (View changes, Add a related PR, Check the merge). The strip
under the header is where its end shows, with Reopen where that is allowed.

**Reopen** (`flow reopen --later`, `POST …/reopen`) takes a card out of Done before a merge. A merged card's
follow-up is a new card. The worktree comes back only when work starts on the card: the first POST that does work
remakes it on its branch at the commit it was at, fetched from the remote when needed. A card reopened while its
PR is closed isn't cleaned up again by itself until that PR's state changes.

**Delete card** (`flow delete`, `GET` and `POST …/delete`, lib/flowdone.py `delete`) takes a card off its machine
at any stage, a change still planning included, until it has ended. It is in the ⋯ of every change and every review
("Delete card…"). The confirm asks the engine what goes and says it plainly: the card, its chats and its record on
this machine, its worktree and local branch, and its app's stack and data. It says that nothing changes on GitHub: no
PR is closed and no branch there is deleted, and a deleted review's PR shows in the Review inbox as waiting again
(never as already started). Whatever runs on the card (a run, a review, a chat turn, Try it, its app) is stopped
first, as Stop does, and the confirm says so. Focus starts on Cancel, since it can't be undone.
- Work not committed or not pushed in a worktree Flow made needs a second confirm, as Mark done's Delete anyway does:
  the first button reads "Delete…", then "Delete work not pushed?" says what is lost and offers **Delete anyway**
  (`--force`). The engine refuses without it, so nothing is lost by a race.
- The steps are the cleanup's own, with its progress: the stack's teardown, then each worktree Flow made and its local
  branch (a checkout Flow didn't make stays, and so does a worktree another card still uses; the confirm names both, and
  work in them doesn't count as lost), then the card: its record leaves the
  repository's store and its task folder goes, with a review's later rounds and a change's address and fixes tasks on
  the same worktree and branch. A card that holds no slot (one still planning, a review whose app never started)
  deletes without asking Docker anything. Nothing is removed until a slot it holds is given back: when that fails,
  the card stays and the confirm says "Flow couldn't remove its app's stack (…). Start Docker, then delete again."
- Once deleted, the page goes back to its board, which no longer has it, with "Card deleted." The browser pane's
  profile for the slot it gave back is cleared, as on Done. An engine without the route (API level below 14) gets
  "Update Flow there first" in the confirm, and nothing is deleted.

Demo data: `FLOW_APP_DEMO_DONE='{"<card>": "ready|waiting|cannot|merged|closed|stops|unpushed|done"}'`; a demo change
being built with no PR open has 2 commits not pushed when deleted. Tests: `tests/done_test.py`, `tests/ended_test.py`,
`ended_card_test` in `tests/owner_test.py`, `app/tests/unit/done.test.ts`, `app/tests/e2e/done.spec.mts`, `app/tests/e2e/delete-card.spec.mts`. Shots: `docs/ux/done-*-{light,dark}.png`,
`docs/ux/delete-card-*-{light,dark}.png`.

## 24. Where it is, and what to do next

Every change and every review says, at the top of its page, where it is and what the person should do next. The
header is four things and nothing else: the full name, the repository and branch, the labelled stages, and the
Next panel. There is no count line and no "Can I approve it" (the tabs say the detail, section 18).

**One stage mapping** (shared/stages.ts) puts a board tile in the column named like its page's step:
- **Build:** Planning · Building · Discussion · In review. Phase `planning` is Planning and `finished` (a PR open) is
  In review whatever else is true. Otherwise the engine's `next.action` decides: `plan`/`approve` Planning,
  `run`/`needs-you` Building, `finish`/`discuss`/`pr` Discussion, `done` In review; with no next step, the phase
  (`approved`/`building` Building, `ready_to_test`/`discussing`/`finishing` Discussion). A change whose final
  checks passed with no PR open (Flow didn't open it by itself) is in Discussion, with **Open the pull request**,
  which runs `flow pr --yes`.
- **Review:** Reviewing · Your turn · Waiting on author. A new round while Flow reads it is Reviewing. The Review
  board puts the PRs waiting for the person first, as "Waiting for you".

A tile says **Needs you** whenever its page does: a stop that holds it, or what its record waits on (open decisions,
decisions that conflict with earlier ones or are not followed: the engine's `record_needs` on GET /api/tasks), and on
the Review board every tile in Your turn. A run that stopped and a plan ready to build count too: the engine lists no
stop for them, and their Next panel asks all the same (0.5.12; their tiles and the sidebar said nothing before). Not
while Flow is running something on it (QA fresh P3).

**Needs you and running are told apart (0.4.3).** On the card's page, what needs the person is the Next panel's
sentence even while work runs, with what runs listed under it; "Nothing needed from you" only when the engine's one
list (`open`) has nothing (shared/open.ts `cardNeeds`, section 43). An engine without the list keeps the running
sentence as before.

**Stages are milestones reached, not modes: the strip and the column never go back** (2026-12-18). Once a change
has reached Building, Discussion or In review it stays there, from any path. The engine keeps the furthest stage
reached (state.json `reached`, raised after every command that moves the change: bin/flow `note_reached`; a card
from before it was kept reads it from its stages; a status read never writes it) and `flow status --json` reports it
as `reached: {stage}`, as each item of GET /api/tasks does (the board's tiles: main/service.ts `boardItem` places the
column by it, and a run on a change in Discussion is its re-check there, never "Building"). The app shows the further of that and where the work is now (shared/stages.ts `shownStage`,
used by the stepper and `columnOf`); `buildStage`, where the work is, still picks what the Next panel says and
offers. Going back to earlier work is rework inside the current stage, with its reason there, never a stage of its
own:
- the plan review sending a plan back before approval: the change never reached Building, so it stays in Planning,
  with "The plan review asked for changes to the plan." on the Next panel;
- edits made while discussing it: the reviews and the test are stale, so the next step is a run, yet the change
  stays in Discussion; while nothing runs the panel says "The code changed after Flow tested it…" with **Re-check
  it**, and while it runs, "Re-checking your edits. Nothing needed from you." (the run's `rework: "edits"`);
- the plan reopened to change it on a built change (`flow plan --reopen`): a sub-state (`replan`), not a stage; the
  strip stays where it was, and building the new plan is "Building what the plan change needs" (`rework: "plan"`);
- the simplicity check sending the build back, another round of the review-fix loop, the build started over
  (`flow run --restart`): rounds inside the step (section 30).

**The stepper** names every step at all times: done ones ticked, the current one highlighted, amber when it needs
the person. A done change has every step ticked. It only goes forward: stages the pull request was opened past (Open
the PR now, below) show as skipped, a dashed circle with a dash.

**The Next panel** is the first thing on the page, in one of four states the engine sets (`next.state` in
`flow status --json`, section 1); an older engine's status gets the same rules in the app:
- **running:** what Flow is doing, "Nothing needed from you.", how far along it is, and **Stop** (the only Stop on
  the page). What came early in a build is under it in quiet lines that ask nothing: its first tests (section
  51) and what Flow chose (section 50). **Build** on a plan (section 56) runs `flow approve`, which holds the card's lock like a
  run: while it works the panel says "Reviewing the plan." with its steps, "Tidy the plan's wording" (the writing
  pass on plan.md, when the plan needs one) then "Review the plan", and the time left, in place of the button, so a
  second click cannot start it again; the engine refuses a second `flow approve` too ("another `flow approve` (pid
  N) is running for this task"). Its Stop asks "Stop the plan review?"; stopped part-way, Try again sends it again.
  Once approved it goes on to the run in the same process: approve's steps end, the run's start from "Build it", and
  the panel says "Building." (docs/ux/progress-approve-*.png).
- **needs you:** the stop in one sentence and the button that settles it (Build, Decide, Answer, See what
  failed, Make the fixes…). A plan ready to build offers **Build** (⌘↵) and nothing beside it: the plan is one click
  away in the card's header, and nothing asks the person to read it or to approve it (section 56).
  **See the conflict** opens Decisions at the conflicting decision. A decision the built change doesn't follow
  says which, with what a test saw instead, and **Fix the code** (Fix it's path, told what to make true) or
  **Change the decision** (Record a decision, open on that row to replace it).
- **ready:** what comes next and its button: **Open the pull request** once built and tested (with **Prove it**
  when a behaviour isn't proven); **Merge** when GitHub says the person can, else why the PR waits and a link to
  it; **Mark done** once the PR was closed without merging (section 23). A behaviour not proven is one short note, never the
  tests' names or Flow's reasons (those are the row's): "1 behaviour needs you to try it" (a test Flow couldn't run,
  Your step), opening Behaviour at that row, where the step is, unless the step stop already says it; else "1
  behaviour isn't proven yet". Tests the code moved past since are said instead: "The code changed after the last
  test pass. Opening the pull request tests it again first." (section 18).
- **stopped:** a command that ended before finishing (`next.stopped`: `interrupted` when its process is gone,
  `failed` when final checks ended on an error) says what stopped and why, with **Try again** and, when it failed,
  **Ask Claude**. Final checks that found problems are a needs-you stop instead, with **See what failed**. Never
  Finish and Try again together. Only a stop nobody chose: Flow quit, the machine slept, a process was killed, an
  error, a sign-in that ended.

**A stop the person chose is not a stop of the card's** (`next.last`, section 1; shared/attempt.ts). After Stop (on
the card, the pane or a row), Cancel on a running request, or Ctrl+C in a terminal, the panel is back at the stage's
ordinary next step, in its ordinary tone, and the card counts as needing the person nowhere it did not before (its
progress reads as over, like one that finished: no bar, no "Stopped before it finished"). What became of the attempt
is one quiet line under the sentence, "You stopped the last review after 12 min", which opens its log under the
panel (**See what it did**, the log view a failed review's Show details uses). A second line says what starting it
again keeps, with the ways to: "6 of 10 reviews were done" with **Carry on** and **Start over** (the command's own
flag for all of its work again, where it has one that destroys nothing), "It carries on from where it stopped" where
that is not counted, or "Starting it again starts from the beginning" with **Start again** when nothing of it holds
for the code as it is. The run that follows says which it is doing, under its sentence: "Carrying on: 6 of 10
reviews were done" or "Starting again from the beginning". The same lines carry a failed or interrupted attempt the
card no longer alerts on ("The last test pass failed: …", "The last build stopped before finishing"), so past
attempts have one home. An attempt is said only while its work is still to do (section 58). Nothing the stopped work wrote is removed by the stop or by starting again. Demo:
`FLOW_APP_DEMO_REVIEW_RUNNING=<card>` (src/main/fixtures-stopped.ts); tests: tests/unit/attempt.test.ts,
tests/e2e/stopped.spec.mts, and the engine's `person_stop_test`.

**Over a conversation, the conversation keeps its room** (shared/room.ts, ui/room.tsx). On the Chat tab of a change
and of a review, what sits above the conversation is bounded. The head, the tabs and the chat row are a few lines by
design; the Next panel is the part that grows (a stop whose error is long, many notes, what runs and what waits, a
log), so the panel gives way:
- **Always in sight:** its sentence and its buttons. A sentence longer than three lines is cut there (a stop's
  sentence carries its error's first line, which can be a whole command).
- **Three lines under them, the rest folded.** Each line shows whole or not at all: the run's own line first, then
  the notes, what runs and what waits, Flow's line, and what the page adds (failed reviews' logs, the last attempt's
  log, what setup left). With more than three, two show and one quiet line stands in for the rest: "Show 4 more",
  and "1 needs you" beside it when a folded line needs the person, so a fold never hides that silently. One short
  line alone is never folded ("Show 1 more" would take the room it frees); one tall thing is (a log, a run's opened
  steps). The first line shows whole up to 90px, with the fold line under it when more follows: over a chat it is
  the run's own line (its bar, the step, what it is doing now and, far past its usual time, that it is late), and
  what Flow is doing now is never behind the fold. With only the sentence cut, the line says "Show all". A folded
  line takes no click and no focus.
- **Opened**, the panel shows everything, with "Show less" in the same place (the focus stays on it). The sentence and
  the lines grow by what the page can give: until the part above the conversation takes two thirds of the page, and
  never past the point where less than 140px of the conversation would show (about six lines of a message). Past
  that, the lines scroll in place, and so does a sentence longer than eight lines.
- **What the person opens inside the panel opens the panel.** See what it did, Show details and the steps of a run
  open under their line; the panel opens with them and brings them into sight, so nothing opens out of view. Closing
  them folds it again once everything fits.
- **Nothing is dropped, and other tabs are unchanged.** Every line is on the Chat tab as on any other (a line once
  showed on Decisions and not on Chat: tests/unit/next-compact.test.ts); on the other tabs the panel scrolls with
  the page, whole.
The fold is the same in every window, so the panel never changes with the window's size; only the opened panel's
height follows the page. It is one mechanism: the page wraps what sits above its conversation
(`AboveConversation`), and a box inside it folds (`useRoom`, its lines marked `roomRow`); the rule and its numbers are
in shared/room.ts (`foldAt`, `openRoom`, `foldWords`). Guard: tests/e2e/room.spec.mts opens the Chat tab of every
demo card and review, and of ones with much to say (`FLOW_APP_DEMO_LONG_PANEL=<card>[:notes]`,
src/main/fixtures-long.ts: a long stop, or lines beyond the card's own; beside `FLOW_APP_DEMO_REVIEW_FAILED` and
`FLOW_APP_DEMO_REVIEW_RUNNING`), at 1134x720 and at the narrowest window (980x640). It fails when the folded panel
leaves less of the conversation than 30% of the first window or 140px of the second, and when the opened panel
leaves less than 140px. A run far past its usual time (`FLOW_APP_DEMO_PROGRESS=late`) has the tallest first line,
71px where three lines are 64: its line must show, and the conversation may give those few px (215px of it at
1134x720, 135px at 980x640). Folded at about 1470x900, more than 40% of the window is the conversation.
tests/unit/room.test.ts covers the rule.

**Open the PR now** (shared/prnow.ts, `flow pr --now`, the `pr-now` action, API level 19). On a built change with no
PR yet, whenever something still runs or waits on the person (reviews, a round of fixes, tests, the check of fixes,
undecided findings, decided fixes not made, final checks not run), the person can decide it is good enough. The
engine says what isn't done (`pr_now.left` in the status); the Next panel adds it as one note, "2 reviews still
running · 1 checked finding undecided · tests not run", with **Open the PR now** a quiet button beside the panel's
own (the same line its tooltip, so it reads over the chat too, where the panel has no notes), and ⌘K offers it. One
click, no modal, no second question: Flow commits and pushes what is there, writes
the PR text with raise-pr from what exists (the plan, the diff, a walkthrough or test report if there is one; the
description never says what was skipped), and opens a normal PR, never a draft. While it opens the panel says
"Opening the pull request. Nothing needed from you.", with its own steps and clock, and what else runs on the card on
the lines under it. When something is changing the code right then (a round of fixes, a chat turn, the build) the pull
request waits, and is not opening yet (section 43, "A wait is not a step"): the panel goes on saying what runs, the fix
being made and the reviews with how many are done, and the pull request is one quiet line under it, "Opening the pull
request · Waiting for edits to finish (about 4 min) · Cancel" (docs/ux/pr-now-waiting-*.png). Its steps start, and their
clock from zero, when that ends. Afterwards the card is In review, the stages it passed over
skipped, and while what was still running goes on, one quiet line: "Reviews still running; what they find shows
here." (docs/ux/pr-now-*.png).

What was skipped is recorded once, as a process decision ("Open the pull request before Flow's checks finish?",
Open it now, with what wasn't done then), and nothing asks about it again: the stops it passed over (findings to
decide, failed or unrun tests, final checks, fixes to make) no longer stop the card, and what the reviews find later
arrives on the card as findings to decide. From then on nothing edits the code by itself: the review-fix loop and
the check of fixes only report. Decided fixes not made yet don't hold the PR; they stay on the card, and when the
person makes them (Make the fixes, Fix it, a chat), the check of fixes commits them ("Make the fixes decided in
review") and pushes them to the PR. Committing only touches git's index and the branch, so it runs beside reviews
and tests that only read; it holds its own conversation (`conversation:pr`), never the build's.

Passed over means what was there, or already on its way, when the person chose it; it is not a mute on the card (0.5.12).
Each stage and each test keeps when the person last asked for it (`asked`, `scenario_asked`; what Flow starts by itself
counts for neither), and what comes of work asked for after Open the PR now is new: a test run again that needs the
person's step, one that fails, a review started again that finds something serious or stops, and final checks run
again show as usual, with their stop, notification and count. They never hold the PR (`blocks: false`) or move the
stage bar back. A finding on the card when the PR was opened stays passed over when a later review finds it again. The
steps passed over stay on their tests, there to act on, and ask for nothing. A notification goes by the tests or
findings it names, as the stops do, so a command run later never asks again about what was there before (bin/flow
`passed_over`, `finding_passed_over`, `event_passed_over`).

What keeps it from racing the code: it takes the code for reading (section 43), so it waits for whatever changes
the code (a round of fixes, the build, a chat turn) once before it writes the PR text and again right before it
commits, saying so once, and runs beside the reviews and tests; while it holds the code, a chat's or the main
discussion's turn leaves the code alone, as while the build runs (section 52); and from the moment it is chosen nothing writes the build again by itself (the simplicity check's retry and a
run whose build is not current stop with a quiet line, `build_after_pr`; `flow run --restart` is refused). It is not
offered while `flow finish` runs, which opens the PR itself; asked for then, it says so and leaves it to the finish.
`flow pr` and Open the PR now share `conversation:pr`, so one waits for the other. Whether the PR is open is read from the PR, never from how far the command got: `flow pr` keeps the stage the
moment GitHub opened it, and an opening that failed asks GitHub before clearing `pr_now`. A `pr_now` with no
`opened` counts only while its `flow pr --now` still holds `conversation:pr`: one left by a command that was killed reads
as never chosen, so the fix loop, the stops and what blocks come back and the action is offered again. Stops become
quiet lines only once the PR is open, not while it is being opened.

**The plan review asking for changes** (shared/planreview.ts `planReviewSection`, components/PlanReviewRows.tsx).
Each finding the review left open is a row in a **Plan review** section at the top of Decisions, styled as the
build's findings are: its severity (High and Medium badges), its title, "Needs you" on a serious one still to
answer ("Optional" on a low one), and, opened, What goes wrong, Suggested change and **Show more** (the review's
account of the problem). The first one still to answer is open. Its buttons record the answer at once, beside
plan.md (`flow plan-answer`, POST /api/tasks/<id>/plan-review/answers; plan-review-answers.json, so the review
of the plan as it is still stands): **Change the plan**, which opens its line on how, starting from what the finding's
thread settled (its "How to change the plan:" line); left empty, the plan changes as the review suggests (before
0.5.10 a **Say how** beside it took the line and Change the plan was one click), **Keep the plan**
(with a short reason, needed: the next round reads it), and **Ask** (a thread about that one finding,
`thread:plan-review:<id>`, which names only these buttons and no terminal command). An answered row says the
answer and its line, with Change and Undo. Refused (Keep without a reason, Flow revising the plan right now), the
row opens again, saying why with Try again, and keeps what was typed. Answered, the row folds to that line and the
next one still to answer opens (section 19, "Deciding folds the row"). Once every serious finding has an answer the API starts **`flow revise-plan`** by itself (as the build's
fixes start once every serious finding is decided): the planning conversation revises plan.md in one pass for the
ones answered Change, asking nothing (an answer only the person can give becomes an open decision), every answer
is written under `## Plan review responses` and in `plan_review_responses` with its round (flow adds any the pass
left out, as given), and the plan review checks the plan again. While it runs the card says "Revising the plan with
your answers." and the rows take no answers. A finding kept with a reason counts as answered: for the next round
(the review withdraws it, or keeps it open saying what the reason misses) and for approving. When what the review
still raises is only findings the person kept, there is no stop: "You kept the plan on what the plan review still
raises. It is ready to build." with **Build** (`flow approve` records
`plan_review: answered`; never `--skip-plan-review`). A finding answered Change that the next round keeps open
needs an answer again.
The Next panel's stop: "The plan review asked for changes to the plan." (with "N findings still need your answer"
once some are answered) and **Answer them**, which opens Decisions at the first one still to answer. When the
revise could not start (Flow was busy on the card) "Every finding from the plan review has your answer." with
**Revise the plan**; when it stopped, "Flow couldn't revise the plan with your answers: …" with **Try again**.
The chat answers questions about the findings and walks nothing (bin/flow `plan_review_told`: once per round the
conversation hears that the answers are the rows'); a terminal's `flow plan` still walks them one at a time.
Once plan.md changes another way the review is no longer of the current plan: "1 of 3 findings from the plan
review answered." with **Answer the rest** and Build; with every one answered, Build has it reviewed
again (or, when Flow revised it and the review after did not finish, it says so). A question the revise raises is
an open decision, asked first. While the plan is being changed (section 25) the banner does the same, with
Answer them where Done changing stands. The demo (`FLOW_APP_DEMO_PLAN_REVIEW=<card>`,
src/main/fixtures-planreview.ts) gives a planning card three open findings; answering both serious ones revises the
plan for a few seconds, then the review approves it (docs/ux/plan-review-*.png).

**A plan review after the change was approved, built or discussed** never puts to the person what the change already
settled. The review (and the planning conversation, once per change in what it went through: bin/flow
`plan_history_told`) is told where the change is (approved, built, discussed) and given what it settled since:
deviations.md's entries as `DEV-n`, discuss-notes.md's points by id, the record's current decisions by id, and the
built code (`card_history_lines`). A finding the plan gets wrong only because it lags behind one of those is a
**sync**: the reviewer marks it `answered_by` `{source: discussion|deviation|record|built, ref, quote}`, and Flow
checks the source is really there (a point, a DEV-n, a decision, a file of the worktree), or, without that, asks the
one model of "Answered once" (section 19, lib/flowcarry.py `plan_finding_answer`) which decision answers it: one whose
id its words name (by key), else, for one that names criteria (`criteria`), a decision on the record about each made
since the approval; those two never for one the reviewer marks `needs_you` (a decision nobody has
made yet). After the build nobody changes the plan by hand: a change in behaviour is a decision on the record, and
the fix that makes the code follow it updates plan.md citing it, so what a decision settled is always a sync, even
while the code lags behind it, and never a Change the plan or Keep the plan row. That check is deterministic
(`plan_review_syncs`, kept in state.json's plan-review `syncs`; a status read only reads it). Syncs never make the
verdict `revise`, never count in `needed`, and never block the revise or approving. Right after the review, still
inside its run, the planning conversation brings plan.md in line with them in one unattended pass and records each
as `synced`, its text citing the source in plain words: "As you decided in discussion (D2): …", "As built, recorded
when it was built (DEV-1): …", "As decided on the change's record (…)", "As the built code does (…)"
(`apply_plan_syncs`). The review stands on the plan it brought in line, and on a change built on the approved plan
the edit is taken into the approval (`accept_plan_edit`, by `sync`) so the card never goes back to Planning for it.
If that pass fails the plan is left as it was and the next revise takes them. On the section they are one quiet
line under the rows, "2 more findings were settled in discussion and in the build, so they aren't asked", folded
open to list each with its source; when they are all the review raised the section says "Nothing to answer" and
the plan goes on to approving (`review.synced`, `PlanSyncedRow`). A review from before the plan's approval never
comes back once the plan is approved or reopened (`review.live`). The demo: `FLOW_APP_DEMO_PLAN_REVIEW_BUILT=<card>`
reopens a built card's plan with one finding decided in discussion, one recorded when it was built, and one new
(docs/ux/plan-review-built-*.png).

Under the sentence the panel names only what needs the person or would surprise them, each opening where it is
settled, with the cursor on that row: a behaviour not proven (and why), decisions not followed, open questions,
conflicts, comments to address on the PR, a change to the database or the API, a stop that doesn't hold the change
(a case the person added that fails, with Fix it; Check the merge, which ⌘K offers too). Routine counts are not news
and are never listed. An error in a sentence is its first line only; the rest is a click away in the chat.

**The heading** is the full name, wrapping onto more lines, never cut, and the page's only heading: the top bar's
breadcrumb says where the page is, using the free width, and is not a second h1. Renaming is visible: a pencil
beside the heading.

**Everyday actions sit where the eye already is; ⋯ keeps only the rare ones** (2026-12-20). Nobody opens a menu to
find out what a card can do, so what a person does on most cards is on the card itself: the head row has **Plan**
(the plan document, once there is one) and the PR's size, which opens View changes (a quiet **Changes** when there is
no size yet), and **PR details** once there is a PR; **Change what's built** is a quiet button at the right of the
tab row, in sight from every tab once the change is built; **Open the PR now** is a button in the Next panel while it
is offered. A change's ⋯ holds **Re-plan from scratch**, **What Flow did** (also the Next panel's line, which hides
while work runs), **Mark done…** and **Delete card…**; a review's, **Add a related PR**, **Mark done…** and **Delete
card…**. Each everyday action is in ⌘K too (its button's `data-palette`), listed once.

**A review page** reads the same way: the pull request's title as the heading (GitHub's title, so no Rename), a head
row with the PR, the repository, the author and where it runs, its own three steps, and the Next panel. It says what
Flow is doing (Reviewing, Drafting your comments, Checking the new commits, with Stop), or the one thing to do on the
pull request: **Start triage** once Flow's review is ready, "1 finding left to decide" with **Decide** (the one count
of what is left: the judgment calls; the lists settle with Apply's defaults, so once only they are left it says
"Nothing left to decide" with **Review and apply**), "3 comments drafted" with **Post review (3)** and **Read them**,
**Check new commits** when the author pushed, and "Waiting on <author>" with **Open the pull request**, or **Merge**
when GitHub says the person can. Once the review is up it never says Waiting on the author over something new to
decide: "1 new finding since you posted." with **Go through them**, then "1 more comment drafted. Read it, then
post." with **Post 1 more comment** (section 31); the tile is in Your turn meanwhile. A stop that holds the review is its sentence (a review that didn't finish, the PR
moving past what was triaged); one that doesn't is a note. No way to run the app is a line inside the panel with
**Set up how to run it** and **Not needed for this review**. A review merged on GitHub ticks every step and offers Mark
done under them, as a change does; one closed without merging stays where it is, with Mark done leading (section 23).

**The Next panel offers what the card owes** (bin/flow `card_owes`, status `owes`; shared/owes.ts). The engine keeps
one account of what a card owes for the code as it is: `reviews` (the reviews that are not current), `reviews_changed`
(each of them finished, on code that changed since), `test` (null, or why the end-to-end pass is owed and what stands
before it) and `scopes` (what a pass can be narrowed to). The app reads it and works nothing out again.
- **Only the pass is owed** (the reviews are current; the pass was skipped, had no way to run then, did not start,
  ran only the project's own tests, stopped part-way, or its results are of older code): the way on is running the
  tests, never a review of everything. On a review before your comments are up, the panel's sentence starts with why
  ("The test results are of older code.") and its button is **Test everything again** (or **Run every test**), with
  what it offered before beside it; later, and on a change in Discussion or In review, it is one quiet line with
  the button. The row that offers a last full retest steps aside for it, so it is offered once (`offersTests`).
- **Something stands before the pass**: Run their code (`needs: run_code`) and the setup (`needs: setup`) keep
  their own lines; no test button is shown that could not run.
- **Nothing is owed while a pass-running command holds the card**, on a light review, and once the stop for a
  missing setup was set aside (Not needed for this review).
- **"Flow's review didn't finish" is only said of a review that did not finish.** When every review finished and the
  code changed since, the panel says "The code changed since Flow's review, so the review is of older code." with
  **Review again** (`reviewsOwedView`, from the account's `reviews` and `reviews_changed`). Such a card is not
  reviewing: what its reviews confirmed stays listed and decidable (section 32), so its phase is where it was
  (bin/flow `review_phase`: reviewing is a review running, or a card none of whose reviews ever finished), and past
  the Review step the step's own sentence and button stay beside Review again. After a stop the person chose, a
  review that has not finished is the ordinary next step, "Flow's review isn't finished yet.", with the quiet line
  that says what became of the attempt; and the panel never says the review is ready, or every finding decided,
  while one of its reviews has not finished. A
  linked repository this change does not touch is no change: it is left out of the code's fingerprint, and its notes
  for reviews are left out of what a review's freshness is keyed on (bin/flow `_hash_code`, `changing_links`,
  `notes_hash`, `DIFF_HASH_V` 3; fingerprints and notes saved by the version before are carried over once, so
  nothing goes stale by the upgrade). Once it does change code, both count.
- **Review again** is the full rerun, and asks first: what it runs again for this card (the reviews that are not
  current, the tests when they are owed, the walkthrough), that the findings listed stay and can be decided while it
  runs, and that the decisions made on them are kept: a finding found again keeps its row and decision, and one the
  newer review no longer finds moves to No longer found with the reason (`reviewAgainSays`; the findings list's own
  rule, "Confirmed findings are never hidden"). It gives no time, since none is measured for the card.

**A review that did not finish** (a lane of Flow's review on a review card, or of the review that runs during a
build) is a stop that holds the card, `review_failed`. Its sentence names the reviews that failed, as the app names
lanes elsewhere ("The security and usability reviews didn't finish."; past three, "The bugs, security and 3 other
reviews"), then why in a line: the plain explanation when the cause is one Flow knows, else the tool's own last line
("It ended with: …"); one reason shared by all is said once, different reasons say the first one's, naming its
review. **Try again** reruns only the reviews that failed: `flow review` on a review, `flow run` on a build, each of
which runs only the reviews that are not current, then goes on (the test pass the failure kept from running, the
review-fix loop). **Show details** opens, under the sentence, each failed review's log with Copy (the same log view as
a failed chat turn's Details), one at a time by name, with why above it.

The engine works out why when the review fails (lib/flowfailure.py): Flow's own error when it says something, else
the last meaningful line the tool printed (on stderr, in the run's log), matched against one table of known causes,
each with what to do: Claude refusing to run as root (`--dangerously-skip-permissions cannot be used with root/sudo`:
a machine on an older Flow; update Flow there), a Claude or Codex sign-in that ended, a usage limit, a model the tool
can't use, the service too busy, and a timeout. A known cause that running it again cannot fix (root, a sign-in, a
limit, a model) fails the review at once instead of after a second run. The stage keeps `log`, `agent` and
`failure`; `flow status` shows the explanation and the log beside the failed review, and `flow review`'s output says
it too. The status carries each failed review as `{lane, name, line, cause, says, log}` on the stop's `reviews`, so
the app never parses the error. The demo (`FLOW_APP_DEMO_REVIEW_FAILED=<card>`, src/main/fixtures-failed.ts) fails a
review card's security and usability reviews on the root refusal.

**Fix it with Flow** (section 13) sits beside the buttons of every stop whose cause is Flow's own running: the app
that didn't start for the tests, reviews that didn't finish, a command that stopped on an error or because a sign-in
ended. It opens Flow's repair agent on that stop; its Try again is the stop's own. A stop the person decides never
has it. The panel then has up to three buttons, which wrap under the sentence in a narrow window.

**A change being made** reads the same before it exists: its name as the heading, where it runs, the stages at
Planning, and the Next panel saying what is happening (the clone with its bar, waiting for room with **Back to
Build**, or why it wasn't made), until Claude's first turn opens the change itself.

**Tabs** (section 19 has the order, and why there is no Activity tab), each shown once it has something:

| Build card | Review card | Its one job |
|---|---|---|
| Chat | Chat | Talk to Flow. |
| Behaviour | Behaviour | What it does and whether to believe it: each row with its proof, the tests and the rest of the proof in folds at the end (section 18). |
| Decisions | Findings | What was chosen and why, and what is left to choose. |
| How it's built | How it's built | The code, for when you need it. |
| | Comments | Everything between you and the PR's author: what goes to GitHub, then the threads, round by round (section 31), and the latest comments others left on the PR. |

There is no Pull request tab since 2026-12-18: it repeated the header. The PR's line (reviewers, labels, a size that
opens View changes) is the head row's, its checks are on Behaviour's header line, its description is "The author says"
on a review's Behaviour and "PR details" in a change's head row, and others' comments are on a change's
Decisions and a review's Comments (section 15 has the table). A stored tab, a link or a note that still names it
(`pr`) opens Behaviour.

A review's Conversation tab is part of Comments since 2026-12-18; a stored tab or a link that still names it
(`followup`) opens Comments (`reviewTabNow`, shared/review.ts); one that names the Pull request tab (`pr`) opens
Behaviour. There is no Evidence tab since 2026-12-18 either: its
proof is on Behaviour, and a stored tab, a Next panel note, a chat link or a palette entry that still names it opens
Behaviour (`TAB_NOW` in views/Card.tsx, `REVIEW_TAB_NOW` in shared/review.ts; a review's Behaviour is its `read` tab),
at the row it named; a test (`test:T3`) opens All N tests Flow ran at that test. A tab carries a count only when something there needs
the person.

**Boards.** No Done column on either board. A quiet **Done · N** in the board's header opens a plain list of what
is finished; each row opens its kept record read-only. Merging from a change's page goes back to the board with a
toast, "Merged and cleaned up · Open the pull request". A tile names what needs the person in its own words: a
build with unresolved comments on its PR says "3 comments to address" (two threads that ask the same thing, by
Reviewers said's `same_as`, count once: lib/flowapi.py `address_repeats`); a PR behind single sign-on says
"<Org> requires single sign-on before Flow can read this pull request. · Sign in to <Org>".

**Words.** "New change" (the button, ⌘N, the dialog), and on pages "change" on Build and "pull request" on
Review. "Not proven", never "Not yet proven". "Flow recommends" wherever a recommendation shows.

There is no Record page: each change keeps its record (Decisions, the proof on Behaviour, and Earlier on a new change), and
`flow record` in a terminal searches across them.

Tests: `tests/run.py` (status_json_test, review_status_test, autopilot_test manual-pr, review_failed_test,
plan_turn_test), `tests/failure_test.py`, `app/tests/unit/stages.test.ts`, `app/tests/unit/planreview.test.ts`,
`app/tests/e2e/next.spec.mts`, `app/tests/e2e/review-failed.spec.mts` (docs/ux/review-failed-*.png),
`app/tests/e2e/plan-review.spec.mts` (docs/ux/plan-review-*.png).

## 25. One chat, and changing the plan

The plan is written in the **Plan** chat while the plan is open (not approved yet, or reopened). There is no
Planning | Discussion switch and, since 0.4.3, no "Main" chat that is both (section 37): once the plan is approved
the Plan chat closes, still readable, and the person talks in their own chats; Flow's own fix turns are a read-only
log, What Flow did. A quiet divider in the Plan chat marks where the plan was settled, "Plan settled · 18h ago",
and where it was reopened, "Changing the plan · just now" (shared/timeline.ts `planTimeline`).

**Once a change is built, nobody changes the plan** (2026-12-18). Before the build, the plan is the thing to change:
it is edited and approved as below. After the build, a different behaviour, or a different way of building it, is
a decision, checked, then made and kept in the plan: never a plan session, a plan review round or another approval,
and the stage strip never goes back:
1. **A decision.** **Once the change is built, any decision the person records about what it does or how it's built
   is something Flow makes true** (0.5.3). It does not matter which button or chat it came from, or whether it is new
   or replaces an earlier one: **Change what's built**, Record a decision, Change the decision (a `supersedes`, from
   the Decisions tab or a not-followed item), or a chat's proposal accepted. The engine decides it, never the button:
   on a built build card (`built_change`), `flow record --add-decision` (POST /api/decisions) stores every decision by
   the person about the product with `after_build: "asked"` (bin/flow `changes_after_build`). Not one about the work:
   kind `process`, an answer to a walkthrough risk, point or fault (its `subject`, Raise it, Accept this risk), the
   raise and risk choices (`is_change_choice`), a conflict settled with Keep both, or one Claude made. An app that
   sends `after_build` itself, as before, still works, and so does `"plan_edit"` (Make the code match).
   **Change what's built** takes a line or two: "What should be different?", for both kinds, with one example of
   each in the box ("Leave out archived orders", "Use a background job instead of polling"). The label covers both
   ("Change what it does" until 0.5.3; "Change it" is Worth a second look's answer beside Keep it). Records made by
   an older Flow under "What should it do differently?" still read as changes after the build
   (lib/flowrecord.py `CHANGE_QUESTIONS`). It is in sight from every tab (2026-12-20): a quiet button at the right
   of the tab row, which opens where the person is and never moves them to another tab: under the tabs on Behavior and
   How it's built, over the box of a chat on Chat, at the foot of the Decisions tab above Record a decision; it steps
   aside while a chat's reply proposes it. For one thing the card shows, Change is on the thing itself (section 49). ⌘K offers
   it on every tab (`data-palette`, so the palette lists it once); in a
   terminal, `flow change "<words>"`. When Claude hears it in any of the change's chats (`plan_change` is offered to
   `chat:<id>` sessions as well as the discussion, lib/flowdraft.py `build_kinds`), the draft pass proposes "This
   changes what's built: <what> · **Change what's built** / **Just discuss**", for a different approach ("can we use
   a background job instead of polling?") as for a different behaviour, its summary worded as the decision.
2. **Checked first.** Every decision is checked (check-decision, unattended, one pass). For a change after the build
   the same pass also reads the code (the change's worktree, from its changed files) and says: whether it changes
   what the change is for (`direction`, below); whether the code already does what it says (`already`: the person
   changed a decision to match the code, or a chat already made it), and then nothing is rebuilt and the decision
   reads "The code already does this"; and what it is about (`kind`: `build` for how it's built, which files it with
   How it's built's decisions, `behaviour` otherwise; only where the person did not say). POST /api/decisions
   answers the decision with `fix`: `pending`, `waiting`, `held` or `already`.
3. **Rework.** The decision is a fix to make, as a finding's fix is: a pending `change` point in the discussion
   notes (`change_of` names the decision; bin/flow `sync_change_fixes`, the way J's risk fixes are kept). **Latest
   wins**: a decision replaced before its fix ran (a `supersedes`, the check's `replaces`, or its own question
   answered again) drops that pending fix, whichever path recorded either. Changes asked with Change what's built
   share its question, and the record never takes one as answering another on that alone (only the same words
   chosen, a `supersedes` or the check's `replaces`). It makes the code do it and runs as fixes run: due once
   nothing serious waits (Make the fixes, Make it now; the card starts it for every newly recorded change, from any
   path), then the check of fixes, the re-review and the scoped retest. The card stays where the person asked it (the
   stop is not a place to send them).
4. **Bookkeeping.** The same fix brings plan.md in line, citing the decision ("(decision rec:3)"): its criteria and
   scenarios for a change in what it does, the approach (and whatever criterion it touches) for one in how it's
   built, keeping what it does. That edit is accepted into the approval as a fix's edit is (`keep_fix_plan_edit`), so
   nothing asks to approve it again. The plan is the record of what it does; the decision is why. A decision the
   code already follows makes no fix, so the plan is not edited for it.
- **One status on the decision's row**, wherever it was recorded: "Making the code follow this…", then "Done", "The
  code already does this", or "Held: it changes what the change is for" (shared/change.ts `changeStatus`,
  components/record/ChangeChip.tsx), in place of whether it's followed; on the Decisions tab the changes since the
  build are their own list ("Changes since the build · N"), never folded into the record's one line, and a build
  decision's row on How it's built says the same. The click shows it at once: the shared click mechanism lays every
  `record.decision` on a built change on the record as made after the build (`withRecordedChange`), reconciled
  when the engine answers. Change what's built's panel says the same in its longer words: "Recorded. Flow is making
  the code do it, and bringing the plan in line.", then "Done: the code does it now, and the plan says so.", or "The
  code already does this.".
- **A change made in a chat** (an agreed point the chat applies on the branch, discuss-change's `change` with status
  `applied`) is checked as a decided fix is: Done discussing runs the check of the edits since the check began
  (`chat --done`, `discuss --done`), and once it ends well the run picks up again as after Fix it (`flow next
  --resume`, started by lib/flowapi.py `then_resume`), so the reviews the edits left stale and the retest scoped to
  them run too. Before 0.5.3 Done discussing stopped after the check. A different approach or behaviour said in a
  chat is not made there: the chat says it in a line and the draft pass proposes Change what's built.
- **A change of direction** is caught by the decision's own check, never on a status read, whichever path recorded it:
  check-decision answers `direction` when the decision changes what the change is for (it was an export of orders, now
  it exports invoices). Its fix waits, and a quiet note says so: "“<what>” changes what this change is for." with
  **Start a new card** (New change, holding its words; once the new card exists, this change leaves that one decision,
  `flow change --new-card --decision <id>`: New change closed without starting leaves it held here, and another change
  held stays held) and **Make it here anyway** (`flow change --here`).
- **Only on a Flow that has it.** Change what's built, Keep both / This one wins on a decision conflict, and Fix it
  with Flow need the card's machine's Flow at route level 19 (its `flow.api` on the machines list; shared/fleet.ts
  `NEEDS_API`, `cardEngine`). An older Flow would take them as something else (a plain decision Flow never makes, a
  new decision instead of a settled conflict, a route it lacks), so the card does not offer them there: ⋯ keeps
  **Re-plan from scratch** with the line "Change what's built: Update Flow on <machine> to use this.", the conflict
  keeps Settle it, and the stop keeps its own Try again. A level not known (the list not read yet) offers them as
  before. A recorded change the engine answers with no `fix` never says Flow is making it.
- **A change Flow makes by itself** (a fixes_pending stop of only changes decided after the build) is a quiet note
  on the Next panel with **Make it now**, never Needs you, the same as the card's tabs read it.
- **A hand edit of plan.md after the build:** wording alone is simply accepted (the next command keeps it, no note).
  An edit of the criteria or the answered decisions shows "You edited the plan after the build." with **Make the
  code match** (a decision from what the edit changed, "A2 now says: …", and its fix: `flow change --match-plan`)
  and **Undo my edit** (the approved plan back, from the copy kept at each approval: `flow change --undo-plan-edit`).
  `flow approve` refuses it, and says these two.
- **Re-planning from scratch** stays, rare, in ⋯ (**Re-plan from scratch**: `flow plan --reopen`, below). The chat's
  own Change the plan, and Claude's Reopen the plan, are offered only before the build.
Tests: `tests/run.py change_after_build_test` (every way a decision is recorded on a built card, already, latest wins,
how it's built, the hold), `app/tests/unit/change.test.ts`, `app/tests/e2e/change-what-it-does.spec.mts`
(shots: docs/ux/change-what-it-does-*.png; `-decisions` is the Decisions tab's foot).

**Changing the plan, before the build, stays a separate, deliberate step.** A message never changes an approved plan
by itself: the plan's conversation refuses it (`flow plan` says to reopen first; once built, `flow change`).
- **Claude proposes it.** When a message in the discussion would change what the plan says, the draft pass proposes
  "This changes the plan: <what> · **Reopen the plan** / **Just discuss**" (draft-record kind `plan_change`); once
  built, "This changes what's built" (above).
- **The person can ask for it.** **Change the plan** sits beside the chat's box, and ⌘K offers it from any tab, until
  the change is built. It steps aside while Claude's proposal shows, so changing the plan is never offered twice at
  once (QA fresh P9).
- **Reopening** (`flow plan --reopen`, the API action `reopen-plan`) keeps the approved plan and opens it to change
  (`status.replan.open`, and `changed` once plan.md differs from it). Nothing built is touched: the code, the test
  report, the evidence and every build stage stay as they were (tests/replan_test.py checks it). While it is open
  (0.4.3: no block that is not about being busy):
  - **Discussing and the test pass just work**, on the code already built: the test pass covers the plan the code
    was built on, the approved one Flow keeps beside the new one (bin/flow `built_plan`). Only building waits for
    the new plan's approval, since it builds a plan.
  - **Finishing and opening the PR ask once** when the plan has changes not approved yet (`replan.changed`; bin/flow
    `ask_while_replanning`): the engine answers with the reason `ask.plan_unapproved` (lib/flowreasons.json, field
    `command`), and the app shows one prompt before it sends anything, "The plan has changes you haven't approved.
    Open the PR with what's built?", with **Open it anyway** (`--anyway`: `flow finish`, `flow pr` and `flow pr
    --now` go on with what's built, and Open the PR now's description is written from the plan the code was built
    on) and **Approve the plan first** (Done changing's `flow approve`). Escape asks nothing. In the terminal the
    same command prints the reason with both commands to run. Open the PR now is offered while the plan is open
    too. With the plan open and nothing changed yet, they just go on. Shown in components/Replan.tsx
    `PlanUnapprovedAsk`, decided by shared/replan.ts `asksFirst`; tests/replan_test.py, app/tests/e2e/plan-ask.spec
    (FLOW_APP_DEMO_PR_NOW=replan), docs/ux/plan-ask-prompt-*.png.
- **It reads as an adjustment, not starting over;** the stepper once went back to its first step. The stepper
  keeps what was done ticked, quieter, with a "Changing" pill on Planning; a tick's tooltip says Flow redoes only the
  parts the change touches (shared/replan.ts `changingSteps`). The board still files the card under Planning.
- **A banner stands in for the Next panel**, on every tab: "You're changing the plan", then what to do now ("Say what
  should be different. Flow keeps what's built and redoes only the parts your change touches."; Claude's questions;
  the plan review's changes, with **Answer them** (its rows on Decisions) in Done changing's place until every
  serious finding is answered and Flow revised the new plan (section 24); "The new plan is ready"), with **Cancel** and **Done changing**, and Read the plan once
  there is a new plan (components/Replan.tsx, shared/replan.ts `changingView`). Done changing waits until plan.md has
  changed and has no open questions. The old build's stops (a test step, a finding) are set aside until the change
  ends: they may not hold for the new plan. A stopped Done changing is a line in the banner, which keeps its buttons.
- **Claude speaks first.** Change the plan sends "I want to change the plan." for the person (as Repair and the stack
  setup start), and the replan prompt has Claude answer from plan.md alone, in two or three lines, then ask "What
  should change?". The box says "What should change in the plan?", and up to three places to start (agreed fixes not
  made yet, then open findings) sit over it as chips that put their words in the box.
- **It ends** with **Done changing** (`flow approve`: the plan review as usual, then the run rebuilds only what
  changed), or **Cancel** (`flow plan --keep`, the old plan back as it was). Approving a changed plan keeps the
  record: behaviours whose criteria changed, and the evidence and decisions about them, are marked out of date
  (lib/flowreplan.py), never dropped.
- **A plan edited after the build never sends the card back** (2026-12-18). Approval stays a guard for what it is
  for: plan.md changed after approval and before anything was built on it needs approving again, and the card is in
  Planning (bin/flow `plan_approval`). Once the change is built on the approved plan, an edit of plan.md outside
  Change the plan is an amendment: the card keeps its stage, what is built and its findings, and the build stays keyed
  on the approved plan (`build_plan`, used by every stage's inputs, the loop's rounds and the confirmations), so
  nothing is built, reviewed or tested again for it.
  - **A fix the person decided edits the plan:** Fix it on a finding whose fix is a line in plan.md (a release note,
    some wording) is accepted into the approval at the end of that discussion turn (`keep_fix_plan_edit`): the person
    already asked for it, so there is nothing to approve again. The approval lists it under `accepted`, by "fix".
  - **Any other edit** (by hand, or a chat that edited it): wording alone is accepted into the approval by the next
    command (`accept_wording_edit`, listed under `accepted` by "wording"), with no note. One that changes the
    criteria or answered decisions shows a note under the Next panel that never holds the card: "You edited the
    plan after the build." with **Make the code match** and **Undo my edit** (stop `plan_changed`,
    `scope_changed`, `undo`; above). The approval keeps a hash of the criteria and decisions (`scope`, and each
    accepted edit its own; an edit compares with the newest accepted version that has one) to tell the two apart. A
    plan approved by an older Flow (0.3.9) has none: it is read from a copy of the approved plan whose hash matches
    (`kept_plan_file`: plan-versions, a plan review round's copy, the plan kept while it was open, plan.md itself
    while unchanged), and the next command keeps it with a copy of that plan (`adopt_approved_scope`, from
    `Task.require`), so Undo my edit works too. Only with no copy at all does its note still say "The plan changed
    since you approved it" with **Approve the change**.
  - **Built is built once.** Whether a change is built (`built_ever`: its build finished once, or the card reached
    Discussion) never depends on the build stage's status now, so a build running again (the simplicity check's
    retry, a resumed or rerun build) or failed on a later attempt keeps a wording edit an amendment, never a reason to
    go back to Planning or approve again.
  - **A chat that may edit** makes a decided fix the same way the main discussion's turn does: a wording edit made
    before is taken in first and a fix's edit of the plan is accepted after the turn (`chat_turn`).
  - **Writes beside a turn.** `flow change` writes discuss-notes.md at once under the notes' short lock, whatever
    runs (section 43); Undo my edit takes the code for writing, waiting for a turn or a check that edits it.
  - **Findings are "not rechecked" only when the code changed.** A review's report is current while the code in
    every repository of the change is as it reviewed it (bin/flow `on_current_code`: the change's diff across its
    linked worktrees, never Flow's own files such as plan.md, which live in the task folder), whatever plan it was
    checked against. An edit of the plan alone moves nothing under "Not rechecked" in findings.md.
    That heading is for the person's own change; on a review card the confirmed ones stay in the list, each marked
    only when its own code changed (section 32, "Confirmed findings are never hidden").
  Tests: `tests/run.py plan_edit_built_test`, `app/tests/unit/stages.test.ts`.
- **The buttons Claude names are real.** A conversation's first turn names the app's own button for ending it
  (bin/flow `app_session_line`): Build for the plan, Done discussing for the
  discussion, Done for a repair, none for the stack setup; the replan prompt names Done changing and Cancel. Done
  discussing now also shows while a stop waits (it was hidden then, so "click Done" pointed at nothing).

**Nothing goes on the pull request by itself.** When a turn holds something worth putting on the PR, Claude drafts
it: "Add this to the pull request? · As a comment / In the description", with the text editable, and **Add** / **Not
now** (draft-record kind `pull_request`). Added notes wait on the change (`flow pr --add`, `status.pr_additions`).
"1 note for the pull request" beside the box lists them, each with Remove. They reach GitHub only through the
existing step that opens the PR or pushes to it: description lines join the description, comments are posted once.
A draft never carries an @mention the person didn't type.

**Proposals wait until they are answered.** Every proposal the draft pass makes in a conversation (record a
decision, add to the PR, this changes the plan) is kept with the conversation (`record-checks/pending-<session>.json`)
until the person accepts or dismisses it. Leaving the change, or restarting the app, shows it again.

**A failed reply** is the shared row in components/Chat.tsx: "Claude couldn't answer.", with **Try again** and
**Details**.

Tests: `tests/replan_test.py`, `tests/draft_test.py` (kinds, PR additions, kept proposals),
`app/tests/unit/chat-session.test.ts`, `app/tests/unit/timeline.test.ts`, `app/tests/unit/replan.test.ts`,
`app/tests/e2e/chat-plan.spec.mts`, `app/tests/e2e/replan.spec.mts`.

## 26. Try it

**Try it** is one labelled button in the header, with ⌘T, and it is in ⌘K. It is there on every change and every
review until the card ends. There is no second Try it on a tab. Beside the label it says the state in a word: Running,
Starting (with how far along), Not set up, Didn't start.

**Never hidden for what is missing** (`tryHeld`, `heldNow`, `tryButton` in shared/tryit.ts, the one place that decides).
When there is nothing to try yet the button stays, clickable, and says which in a word or two; the pane it opens (⌘T
and ⌘B too) says why, with the way on:
- **Not built yet:** a change has something of its own to try from Discussion until it is merged (In review too, since
  its stack stays until the change is done; QA fresh P2). While it is planned or built, the button opens the pane
  without starting anything, and the pane says Flow hasn't built it, with **Start it as it is** for the app as it
  stands. Something on the card that needs the app (a step to do in it, a page a chat opens) starts it as before, and
  an app that runs, starts or failed to start says that instead.
- **Not allowed yet:** a review whose PR's code Flow may not run (section 6, `run_code`). The pane says why their code
  has not run and offers **Run their code**, the same action as the notice at the top of Behaviour; nothing starts their
  app meanwhile, whatever opened the pane (`mayStart`). When that approval is already saved behind a round that runs,
  both places say what it waits for with Cancel instead of offering the button again (`savedOf`, shared/intent.ts).
  Once allowed, the pane starts the app by itself, as on any review.

**The tests the card owes** show as one row under the pane's toolbar while the end-to-end pass is owed and can start
(section 19, Run the tests): why, and the button that runs them. It goes while a pass runs and once nothing is owed.

It opens what fits the software, which the stack profile
says (`kind` in stack.json, STACK.md; stack-init sets it; a profile without one is `web`):
- **web:** the browser pane, as before.
- **cli:** a terminal in the change's worktree. It suggests commands from the profile's `try_commands` and the
  commands the plan's test scenarios name. ↑/↓ go through what was run, and **Stop** ends a long command. Each
  command runs on its own through the person's login shell (`POST /api/tasks/<id>/try`), with the running app's
  address in `$FLOW_URL`. There is no PTY and no input, so it works the same on another machine and a program that
  asks for input gets none (the pane says so).
- **service / agent:** its run log, followed live (`flow stack logs --follow`), with **Send it something**: the same
  one-command runner, for a `curl $FLOW_URL/...` or the program's own client.
- **job:** its output, and what it made in the mock cluster (the mocks' report).

**One button for the pane.** A separate Browser button did the same thing and was redundant. Try it
is also the pane's toggle; there is no Browser button beside it. Closed, it starts the software when it should and
opens the pane; open, it looks pressed and closes it (⌘K names it "Close the browser", "Close the terminal" …). ⌘T
does what it does, and so does ⌘B, which used to open and close the Browser; ⌘B no longer goes through the layouts.
What the Browser's dot said is in Try it's state word, with the dot beside it: green Running, pulsing Starting or
Claude is testing (Claude's browser is in the pane), red Didn't start. Filling the window is the pane's own button
("Fill the window" / "Back beside the page", and over the page in a small window; section 16, "How wide the pane is"),
or Esc to come back. On a finished card there is nothing left to try,
and the top bar has a quiet **Browser** toggle only while the pane still has a use: Claude's browser is testing in it,
or the pane was left open, so it can be closed again (`paneControl` in shared/tryit.ts). Otherwise a finished card has
no pane button at all.

**The terminal button beside it.** Right after Try it sits the card's terminal button (section 39): an icon at Try it's
size, which shows and hides the card's own terminals in a panel below the page and the pane, so the software in the
browser and a shell show together. It is the person's own shell; a CLI's Try it pane above is not, and stays as it is.

The software is any software, not "the app": the copy says "it", "this change", "how it runs".

**On another machine it is the same.** A change placed elsewhere (section 13) has the same button and panes: its
commands, Stop and the run log go to that machine's Flow through the app's forward of its flow home (they are per-card
calls, like every other), the browser pane and the mocks through the card's proxy (section 16). The `started` line's
folder and address there are never shown; if the machine can't be reached, the pane says so in the Machines page's
plain words, with what ssh said kept out of the main text.

Tests: `tests/stack_test.py` and `tests/preview_test.py` (kind, try route, log), `app/tests/unit/tryit.test.ts`,
`app/tests/e2e/tryit.spec.mts`, and `app/tests/e2e/remote-tryit.spec.mts` (a CLI and a service on a stand-in machine,
through the stand-in ssh's forward).

### The test pass's logins and values

To try a change end to end, the person needs every account and value the test pass used. The pass writes them
beside `scenarios` in test-report.md's JSON block; Flow merges them into the card's test record
(`test-record.json`), which the app's panel reads directly. Both keys are
optional, and absent means none:
- `logins`: `[{"where", "user", "password", "role"?, "made_by", "note"?}]`. `where` is the sign-in page in plain
  words and its URL. `made_by` is the scenario that created the account, or `seeded` for one the repository seeds.
- `values`: `[{"label", "value", "used_in"?, "note"?}]`, such as an organization name or an invite code.

Only throwaway accounts: the implement-plan skill has the pass choose each password at creation and write it down,
in the progress file as it goes and in the report, and never record the user's login file or a real service's key.
A profile's `accounts` (STACK.md; stack-init fills it from the repository's seeds, fixtures or README) are the
seeded ones; the test prompt names the profile when it has them. The engine drops a malformed entry instead of
failing the pass (`validate_test_report` rewrites the block without it). A rerun of some scenarios
(`merge_test_record`, into the card's test record) keeps the earlier entries and replaces one with the same `user` and `where`, or the same
`label`. raise-pr leaves both out of the PR. Tests: `tests/unit_test.py` (`test_extras_test`) and
`tests/scenarios_test.py` (a rerun's merge).

## 27. The changes, file by file

View changes (the head row's size, or its "Changes", build and review cards alike) used to print `git diff` line by
line. It is now an explorer in the manner of GitHub's Files changed, over the card's body as before (Esc closes it):

- **The summary** in the top bar: "10 files changed" (and "in 3 repositories" for a card across several), then the
  lines added and removed, green and red.
- **The files**, on the left, in a column as wide as the person drags it (section 10, "Columns"), as a tree: folders
  first, by name; a folder that holds only one folder is one row (`docs/auth`); each file has an icon for added, changed, moved or deleted (colour for state only) and its own
  counts. Folders close and open. "Find a file" narrows the tree and the diffs to the paths with every word typed; Esc
  in the box clears it before Esc closes the view. A card across repositories groups the tree by repository, the
  card's own first, each with its counts.
- **The diffs**, on the right, every file stacked in the tree's order, each under a header that stays at the top
  while its diff is in view (fold chevron, status icon, the repository for a linked one, the path with its folders
  muted, `old → new` for a move, the counts). Each line has its old and new number; added and removed lines use
  `diff-add`/`diff-del`; hunk headers are muted, with the function git names after them. A long line scrolls that
  file sideways, never the page. Lines are coloured by language with the chat's Shiki (each side of a file highlighted
  as one text, so a comment over several lines reads right), up to 3,000 lines a file.
- Clicking a file brings its diff to the top (and opens it if folded); scrolling the diffs marks the file at the top
  in the list. J and K move to the next and previous file anywhere in the view; ↑ and ↓ do in the list and the find
  box. Nothing is kept beyond the open view. The view lies over the sidebar, which drags the window, and Electron keeps
  that drag region under anything drawn on top: a real click on a file there moved the window instead. Every dialog, menu and listbox is
  `-webkit-app-region: no-drag` (styles.css), so clicks reach them; Playwright's clicks never go through the drag
  region, so changes.spec checks the style instead.
- What has no lines says why, in a line: a binary file, a file whose permissions only changed, a move with nothing
  inside changed, an empty new file, a generated file flow leaves out, the rest of a patch too long to show. A file
  of more than 1,000 changed lines starts folded with "A large change: N lines." and Show diff. A missing newline at a
  file's end is said under its last line.

`app/src/shared/diff.ts` reads the patches (git's unified diff: several files, renames with or without edits, copies,
binary files, mode changes, quoted paths and paths with spaces, `\ No newline at end of file`, a patch cut short) and
builds the tree; `components/Changes.tsx` only draws. `flow().diff` now hands on `flow diff --json`'s files as they
are (`PatchEntry[]`), so a linked repository's files keep their repository, and the Behaviour view's code sheet finds
a file by repository and path. The engine's `flow diff --json` now has a linked repository's patches (from its own
worktree, with its own paths) and pairs a rename's two paths, so a moved file is one file, not an added one; the
manifest notes a rename's old path as `from`.

Tests: `app/tests/unit/diff.test.ts`, `app/tests/e2e/changes.spec.mts` (screenshots `docs/ux/changes-*.png`), and
`tests/multi_test.py` (a linked repository's rename and new file in `flow diff --json`).

## 28. Read marks: going through a change piece by piece

A "done reading" mark, like marking files as viewed on GitHub, keeps a large change manageable. The person goes
through the behaviours and decisions, confirms each, and marks it read: their own tool for where they are, never a step
that stands before raising the PR or posting a review (2026-12-18: "it shouldn't be a complete blocker").

**On each row.** Every behaviour row (Behaviour, What it does: one mark for the row and all its proof), each item of
Not tied to a behaviour (on Behaviour), every row of How it's built (below) has a small checkbox, "Mark read", beside its status chip; checked, it says "Read". A read row folds to its one
line, dimmed, its status chip and mark still in view; a click opens it again (still read), and closing it folds it
back. Opened at from anywhere else (a link, a search), a folded read row opens too, still read. That happens in one
place, where the view lands on what was asked for (`useFocus`, `openReadAround`), for every kind of row alike; a row
that opens to what it holds (a route, a contract, a journey) opens with it (`showRowRead`). A row never asks to be unmarked to see proof it holds: "Also shown
by" opens that proof in place (section 19). "All N tests Flow ran" and "Everything the tests captured" have no marks:
they are other views of proof already read on the rows, and marking them would mean reading everything twice again. Open decisions are not read but answered, so they have none: the tab's amber count stays theirs.

**On each tab.** Beside the heading: "4 of 9 read", Next unread (also `n` anywhere on the tab but a text field), which
opens what +N more, the proven rows' fold, Not tied to a behaviour or a folded group hides, and Show unread only. Decisions has no read marks since 0.5.1: decisions are
answered, not read, and what needs a look is listed by why (section 19). The tab itself carries a quiet grey count of what is
not read yet, only where no amber count is already there (what needs a decision wins). Counts show once there is
something built to read (Discussion and In review on a change; on a review once Flow has read the PR), never on a done
card.

**The mark belongs to what was read.** Each mark keeps a short hash of the item (shared/readmarks.ts): a behaviour's
words, status, before and after, scenarios and each piece of proof with its result and freshness; a decision's
question, answer, why and whether it is followed. When any of that changes, the item is unread again, as GitHub clears
Viewed when a file changes: its checkbox says **Mark read again** (the control always says what a click does), and
under the row, in amber, "Changed since you read it:" leads what changed, since "changed" alone does not say what: "Proven then, fails now", "“Search by title” passed then, failed now", "New proof: ...", "Reworded. It
said ...", "The answer was ...". For that, each mark also keeps what the person saw on the item in words (`seen`:
`ReadSeen` in shared/readmarks.ts; `whatChanged` compares). A row is "changed" only where there is something to say
(`readState` with the marks' words): one whose words and results read the same stays read, and one marked before Flow
kept the words is simply unread again, with no line about it. A behaviour's proof is kept by its words and each
piece's result, never when it ran or what it printed: on a review's next round (the author pushes, the tests run
again) only the rows whose results changed are unread again. The project's own checks are not read at all (0.4.3; an
old `e:checks` mark is ignored). A Not tied
item (`u:<evidence id>`, or `u:<facet id>` for a facet's proof with no row) keeps its title and result the same way.
All of these count toward the gate on a change; on a review, only the behaviour rows (below).

**Changed in meaning, not in words** (2026-12-17). An AI writes a card's behaviours, decisions and How it's built
again each round, so their words differ a little every time; a row read before comes back only when its meaning or its
result changed. `whatChanged` (shared/readmarks.ts) says only that:
- *Words* (a row's line, its before and after, a decision's answer and why, How it's built's lines, what is folded
  into a row) are compared with any time taken out ("takes 0.3 s", ": 1.2 s", "(not timed)": `timing`). Where they
  still differ, a cheap AI check is asked whether they mean the same (below). Same meaning: the row stays read, quietly.
  Different: the row says the check's one phrase ("Now refuses coupons over 50% off") in place of "Reworded. It said
  …", "After was …" and the rest. Until the check has answered, and when it fails, the row says what changed word by
  word, as before.
- *A time* in the words counts only when the step got meaningfully slower (`slower`): it now takes a second or more
  where it took less, or, above half a second, more than twice as long ("Slower: 2.4 s now, 0.3 s then"). Faster, a
  little slower (0.3 s, then 0.1 s, then 0.4 s), or a time that comes or goes says nothing.
- *Proof* counts by results only: a piece whose result changed ("passed then, failed now"), one that went out of date,
  a new one that is not passing (or any new one where there was none), a failing one gone, and all of it gone ("No
  proof shows it any more"). A passing test swapped or renamed for another that passes says nothing.
- What is not words is compared as it was: a status, whether a decision is followed, a route's request and response,
  a diagram, where a choice is in the code.

*The meaning check.* The card's page (`components/record/reading.ts` `useCardReading`, so every tab's rows on a build
and a review card) finds the rows marked read whose words differ from what was seen and that have no verdict yet
(`meaningAsks`), and asks once per row and wording (`ReadMark.tsx` `useMeaningCheck`): POST
`/api/tasks/<task>/read/meaning {pairs: [{key, kind, was, now}]}`, each pair the row's words then and now
(`MeaningWords`, timings out) under a key hashed from both (`meaningPair`). The engine (lib/flowmeaning.py) answers the
verdicts it keeps and the keys still waiting; for those it starts `flow record --meaning` detached (one at a time per
card), which asks one cheap Claude pass (skills/same-meaning, on the conflict check's cheap model, read-only, no MCP)
about up to 40 pairs at once and keeps each verdict in the task's `marks/meaning.json` (`{same}`, `{same: false,
change}`, `{same: false, other: true}` for a walkthrough choice about another item, or `{failed}`, asked again after
six hours; the walkthrough's choices use the same cache, section 19 "Answered once"); the pairs wait in `marks/meaning-todo.json`. GET
`/api/tasks/<task>/read` carries the verdicts (`meaning`, once there are any), and the app reads it again every five
seconds, for three minutes at most, until the verdicts come. The same words are never asked twice; no status read
starts a check; embeddings are never used. An engine or a demo without the route: word by word, as before. The demo
answers at once with a stand-in that calls words the same when they differ only in case, punctuation and spacing
(main/fixtures-read.ts).

**One row, one mark: a behaviour's proof is read with it** (issue 29; one mark since 2026-12-18, when the Evidence tab
joined Behaviour). The row's mark (`b:<id>`) covers its words, what is folded into it and all its proof: each piece
with its result and freshness, its facets' proof too, so a proof change still un-reads the row and says what changed
("“Search by title” passed then, failed now"). Before, the Evidence tab had its own mark for the same behaviour
(`e:<id>`), and marking the Behaviour row read marked that one too. The marks people already made carry over, so no
card comes back unread (shared/readmarks.ts `markOf`, `carryMarks`; shared/evidence.ts `behaviourReadItems`,
`evidenceRowHash`):
- read on both tabs: the Behaviour row's own mark decides, as it already covered the proof;
- read only on Behaviour: the same;
- read only on Evidence: read. The Evidence row showed the same claim and the same proof, so it was read. Its mark
  counts for the row while it still matches the proof the Evidence row had (the old row's hash, recomputed); the app
  then keeps it as the row's own mark (`useCarryMarks`, silently, once per row), so it no longer depends on the old
  key. A row whose proof changed after it was read on Evidence is unread, as it already was on Evidence then;
- after the carry-over, a proof change un-reads the row like any other change, with what changed said;
- a row whose facets have proof of their own hashes that proof too; an old mark made before it counts (the row's
  hash without it, `legacy`) only while the Evidence mark still matches, so nothing read comes back for the hash
  alone;
- taking the mark off a row takes off the Evidence mark it carried too, so it never comes back read by itself.
What is left before the PR counts each behaviour once, by its row.

**How it's built, for progress only** (section 19). Its rows are read the same way, under `h:` keys
(shared/builtread.ts), every part it shows (`BuiltParts`) by one rule each (`READ`): the database (`h:db`) as one, as
its tables, migrations, backfills and JSON keys are one change to the data, keeping each change in a line; an API
route (`h:route:<id>`, or its method and path) its method and path, what it does, a short hash of its request and
response, and its status chip (Proven, Not proven, …); a row of Also underneath (`h:also:<id>`) its area, name, kind
and what it does; API routes or Also underneath with none (`h:routes`, `h:also`) the line saying so, as the database
with no change is read; a contract no route opens to (`h:contract:<id>`, or its line), one as a route is, its line, the
same hash of its request and response and its status chip; a place the repositories meet (`h:seam:<hash of its two
files>`, then `:2`… for another between the same two), each its own as each agrees or not and is decided apart, what
was compared, whether they agree, and why not or what was decided, keyed by its files as the review writes its ledger
again each round in other words and order; everything people and clients touch (`h:inventory`) as one, a table of
short lines, each row's line; a change from the plan (`h:deviation:<n>`, by its place in the build's list, as the
record numbers it) what the build did and why; a choice made while building its words, what else was weighed, why,
whether it is followed and where it is in the code; How the parts fit together, its words over the journeys
(`h:flows`) and each journey with its diagrams (`h:flow:<id>`, or its title), their words by line and their
diagrams as a short hash. A choice the record holds as a decision keeps its
mark under that decision (`d:<id>`). What changed reads "What it does was …", "Its request or response changed",
"The diagram changed",
"Rather than … then", "The code moved: a.js:83-89 → b.js:12-30", "Agree then, disagree now", "Why was …", or what
the database, the list or a disagreement says now and no longer. The tab has its own progress, Next unread, Show unread only and quiet count, but none of it is in the card's
count of what is left or the Next panel's "N not read yet". Decisions about the code (shown only on How it's built) are not Decisions' items either.

**Kept with the card.** The engine keeps the marks in the task folder's `marks/read.json` (GET and POST
`/api/tasks/<task>/read`, `{key, hash, seen?}`, a null hash to unmark; keys `b:`, `d:`, `e:` (the code checks, and
the old Evidence rows' marks being carried over), `u:` and `h:`; lib/flowapi.py), and what was seen with
each in `marks/seen.json` beside it, so `read.json` stays key to hash. A folder of its own: the status stamp
reads only the task folder's own files, so a mark never rebuilds the status, and Done keeps it. Marks are the person's
own: on a review card, the reviewer's machine holds them. An engine older than the route keeps none, and the app then
shows no marks, counts or gate. The demo keeps them in the user data folder (main/fixtures-read.ts).

**No gate (2026-12-18).** While anything is unread, the Next panel's last line says so quietly: "5 not read yet ·
Next unread" (on a review, "12 of 30 read · Next unread"), grey, with no needs-you dot, and Next unread opens the tab
at the first one. It is never a needs-you note, never in the sidebar's or the board's counts, the card's state or its
banner, and says nothing about the pull request. Open the pull request (from the Next panel, Open the PR now or ⌘K)
opens it at once, and a comment's Post says nothing about what is unread; reading is never the
Next panel's next action. Until 2026-12-18 it was a soft gate: "Read through 5 more before opening the pull request"
in amber, and "5 items not read yet" with Open it anyway before the PR or the post.

Code: `shared/readmarks.ts` (items, hashes, progress, the words, timings and the meaning check's pairs),
`components/record/ReadMark.tsx` (the row hook, the checkbox, the tab's bar, asking the meaning check; the marks
themselves are a shared resource, `resources.ts` `readMarks`, and Mark read is a `read.mark` request laid over them at
once, as every click is, section 43),
`components/record/reading.ts` (the card's counts), lib/flowmeaning.py and `flow record --meaning` (the check), wired into
`behaviour/Layers.tsx` and `record/Evidence.tsx` (Behaviour's rows, header line and Not tied items, with
`shared/evidence.ts`), `record/Decisions.tsx`,
`behaviour/HowBuilt.tsx`, `behaviour/Underneath.tsx` and `behaviour/CrossRepo.tsx` (with `shared/builtread.ts` and
`behaviour/BuiltRead.tsx`),
`views/Card.tsx` and `views/ReviewCard.tsx`. Tests:
`tests/run.py read_marks_test`, `tests/meaning_test.py`, `app/tests/unit/readmarks.test.ts` (the carry-over),
`app/tests/unit/evidence.test.ts`, `app/tests/unit/builtread.test.ts`,
`app/tests/e2e/read-marks.spec.mts`, `app/tests/e2e/read-marks-built.spec.mts` (docs/ux/read-marks-*.png),
`app/tests/e2e/multi.spec.mts` (a place the repositories meet).

## 29. Load and polling (2026-12-14 incident: load average 360, "Can't reach Flow")

The window asks for things on timers, and each ask can start processes (`flow doctor` starts `claude auth status`,
`codex login status`, the keychain and docker). Under load each ask got slower than its timer, so asks piled up:
53 doctor runs at once, 32 `flow home start`, and four extra `flow home serve` on other ports. The rules now:

- **One service per machine.** `flow home serve` holds a lock (`~/.local/state/flow/home.lock`, with its pid, port
  and version) for as long as it runs; a second serve exits at once naming the pid. `flow home start` runs one at a
  time (`home-start.lock`), so starts at the same time find the one the first started. A service that holds the lock
  but does not answer /health in time is taken as running and busy (`"busy": true` in `--json`), never replaced by
  one on another port; only a port that no flow home holds moves the service to a free one.
- **Asking twice costs once.** The service builds each cached answer once for everyone who asks at the same time
  (`flowapi.Api.single_flight`: doctor, a card's status, its PR and ticket lookups, the machines), and keeps doctor a
  minute. In the app, This Mac's page and setup's checklist share one doctor run kept half a minute
  (`main/doctor.ts`); Check again, a setup step and a repair ending run it fresh.
- **No overlapping polls.** Every poll in the window goes through `shared/poll.ts` (`usePoll`, `useRepeat`): the next
  run starts only after the last one ended, waits longer after a slow or failed run (doubling, up to a minute or so),
  and skips its turn while the window is hidden.
- **One reconnect at a time.** Requests that fail together share one `flow home start`; after it fails the next try
  waits 2 s, doubling to 30 s (another machine's service goes through its SSH connection, which keeps its own
  backoff). A card whose service is busy says "Flow is busy — reconnecting…" rather than "Can't
  reach Flow".

- **Push first, poll as the fallback (0.4.3).** An open card is watched (renderer/src/push.ts `useCardPush`): each
  `card` line from its machine's feed lays its sections (what runs, the person's requests, progress, what needs them)
  over the status at once, a line older than the status shown (its `rev`) is ignored, and a `stale` line reads again
  what it names. While the machine's feed is healthy the status poll is a 30 s safety net and the one-second
  progress poll stops (live.ts); while it is down, unknown, or the Flow has none (an older Flow, the demo data),
  everything polls as before. The feed's health is per machine (`feed-state`).

Tests: `tests/run.py home_one_service_test` (parallel starts, a second serve, a stopped service, doctor single
flight), `home_port_test` (a non-flow listener still moves the port), `app/tests/unit/poll.test.ts`,
`app/tests/unit/push.test.ts`, `app/tests/e2e/push.spec.mts` (pushed within 300 ms; without a feed, by the card's
reads within 2 s).

## 30. Progress, not machinery

Showing the prompts behind background work feels unfinished, and so does showing a review's results before it has
finished processing. Show progress instead.

**Background work shows steps, not a conversation.** Setting up how a repository runs (the browser pane) shows its
title, the plain steps with a spinner or a check, and Stop. Nothing of the conversation behind it: no "What Claude did",
no prompt bubble. When Claude needs the person, the box shows only Claude's question with the answer box. A failure
says why in one line (how the turn ended, or Claude's own first words on the failed step) with Try again, and only
then a small Details folds open the last turn's log: the commands it ran and what they said, never the request that
started it nor its own progress reports (`setupLog`, `setupFailed` in shared/stacksetup.ts). A Stop is the person's
own, so it has no Details. Conversations the person chose (Chat, Repair, the plan) are not this.

**What the person is told.** If the person doesn't need to see it, they don't (2026-12-14, after an amber banner
said "Written before the latest test pass (2h ago). Flow updates it by itself once the code has been quiet for 30
minutes (in 2 min). Update now"). When Flow handles something by itself, the
page does not say how or when.
- Never on a page: settle windows, timers or countdowns ("quiet for 30 minutes", "in 12 min"), what Flow will do
  later by itself, internal step or stage ids, skill, engine, agent or model names, file names and paths, prompts,
  session ids, cache ages, raw command lines.
- Flow is the actor, never the model under it: "Ask Flow", "Flow drafted your replies", "Repair", "Message Flow".
  Claude and Codex are named only where the person deals with them directly: signing in to those accounts, and the
  tools This Mac installs.
- Amber (needs) is only for what the person must act on. Something Flow will see to is a quiet mark at most: a muted
  word or two beside the title it is about ("Updating soon", "May be out of date"), the detail in its tooltip, and
  any shortcut (Update now) a quiet icon button beside it. A behaviour Flow will test has its state chip muted, with
  "Flow tests it by itself." in the tooltip.
- Progress of work the person is waiting on stays, muted: "Updating…" or "Testing…" with a spinner, "Flow is testing
  6 behaviours that aren't proven yet.", "Checking each of your comments against what changed…".
- Kept as they are: actionable lines ("Needs you to try it: <why>", "Needs you: <step>"), real choices, and
  what the person asked for.
- A long step says what is happening inside it, so it never reads as hung (2026-12-16): during the reviews, "5 of 10
  reviews done · security and impact still running"; during a test pass, "Setting up the app and its data", then
  "Trying “Export members as CSV” (3 of 9) · 1 passed, 1 failed", then "Writing up what it found". The progress
  line carries it in place of the step's bare count, and its steps list the current step's reviews or scenarios,
  each with how it stands ("done in 4 min", "running, 2 min so far", "trying now"), each by its name, never its id
  ("T2" means nothing to the person): an item the engine sent without a name takes the card's own title for that
  scenario (`withItemNames`, shared/running.ts), else a plain word ("A test", "A review"; `itemName`). The summary
  never shows a path on this machine (docs/shapes-progress.md).
- **Always alive** (0.4.1, 2026-12-18, after "I don't really know if it's still hanging, if it's working, or what's
  going on in a certain step"). The engine writes what each step's agents do, as it happens, in plain words
  (progress.json `activity`, `actions`, `last_activity`, and a review's or scenario's own `activity`; lib/flowactivity.py).
  The collapsed progress has, besides the step's line and its time left, the step's own clock ticking every second
  ("1 of 5: build it · about 20 min left  4:12"), and one live line under it with the latest action and its age,
  counting up every second: "Editing orders.ts · just now", "Running the tests · 12 s ago"; an action still going
  says how long it has been going, "Running the tests · for 2 min". A small dot beside it sends out one ring per new
  action (keyed on the action's time; still under reduced motion). Opened, the steps are followed by "What it did
  last", the last eight actions newest first with their ages, in place of the raw "Latest output" that used to fold
  there: nothing raw reaches the person, whatever the engine. A running review or a scenario being tried has its own
  latest action under its row ("Searching the code · 12 s ago"). The same live line is under the review card's
  waiting tabs (RunGate), the comments being drafted, the inbox glance and the Behaviour tab's test pass; a button
  that holds a run's progress (Start review, Running in Tests, Try it) shows the step's clock instead of a time left
  that stands still, with the latest action in its tooltip. Ages: under 5 s "just now", then "12 s ago", "3 min ago",
  "1 h 5 min ago", floored so they never go back between polls (`ago`, `actionAge`).
- **Stalled only when really stuck.** The engine marks a step stalled only after real silence with no tool call
  open (an open one is running however long it takes). Then the live line turns amber and names the last action and
  how long it has been quiet, "Nothing new for 6 min · last: Running the tests" (the action's own words, so no past
  tense is made up), with the panel's one Stop; the line above stops repeating the time. An older engine, which says
  nothing of its agents, shows what it showed before ("No output for 6 min, still running"; opened, "Last output 20 s
  ago", never the output itself) and no live line.
  A step is also stalled once its command has worked alone with nothing to show for that long (0.5.6): no agent or
  process works for it, it waits for no turn, and it has printed nothing and moved no step or count. What the card's
  other commands write meanwhile (a chat's reply, the check after it) no longer counts as its sign of work, so a
  command that finished its work and never exited is said, with Stop, instead of "longer than usual" for as long as
  the person keeps chatting (engine.md "Text from outside, and commands that never end").
- **Far past its usual time is said, never acted on** (2026-12-19, after reviewers ran for hours with the card saying
  only "longer than usual"). The engine calls a step `late` once it has run 3 times its estimate and at least 15
  minutes past it (lib/flowprogress.py `judge`, `LATE_FACTOR`, `LATE_MIN_S`; a round's estimate inside a round), with
  `usual_s`, the estimate it is against, and `late` on each review still running past the step's estimate;
  `estimate_known` says whether that estimate is a median of earlier runs or Flow's own default. The line says "much
  longer than usual" ("than expected" with nothing to go by), a running review "running, 4 h 35 min so far · usually
  about 5 min", and one amber line under the step: "Still running, much longer than usual (usually about 5 min). You
  can let it finish or stop it.", beside the Next panel's one Stop. Nothing is ever stopped for being late: a Mac
  that slept looks late on waking, which is true in elapsed time (shared/progress.ts `lateLine`, progress.spec; the
  demo's FLOW_APP_DEMO_PROGRESS=late; docs/ux/progress-late-*.png).
- **Faster.** While a card has a run going (a run holding its lock, or progress or drafting under way;
  `runGoing`), it asks `GET /api/tasks/<name>/progress` (status's `working` and `drafting` alone, cheap) every
  second, through the same path as its status (this Mac's Flow, or another machine's over its connection), and lays
  the answer over the status it polls every 1.5 s (renderer/src/live.ts `useLiveProgress`); when the progress says the
  run ended, the whole status is fetched at once. Paused while the window is hidden; stopped when nothing runs. A
  Flow without the route (404, an older engine) is asked once and then left to the status poll.
- **Clicks answer at once.** Every click on a card is a request that shows its result in the same frame (section 43,
  "Every click answers at once"). One that starts a run lays a pending entry on the card at once, so the Next panel
  says it in its own words, with a clock: "Starting the build… 0:04", "Opening the pull request…", "Posting your
  review…", "Starting the plan review…" (shared/starting.ts, renderer/src/intent.ts `startsOf`). Past 15 s with
  nothing from the engine: "Still starting the build · Flow hasn't picked it up yet". Past a minute: amber, "The build
  didn't start within a minute." with Try again and Dismiss. A minute because a healthy start shows within seconds,
  and tens of seconds on another machine or a Mac under load; a minute is past any healthy start and still before a
  person gives up. A request Flow refuses says why on the same line in the app's words, with Try again. Try it's
  Start it spins from the press (or while it starts the app by itself) until its first step shows. After the Mac
  wakes, the sidebar says "Catching up after sleep…" until every machine was asked (main/catchup.ts).
- **Work beside a test pass has its own line.** The engine reports work that runs beside a test pass in `drafting`
  (progress-drafting.json): drafting the comments, but also posting them, Open the PR now and posting replies. Only
  drafting (`draft-comments`, or `comments` at its first step) is "Drafting 3 comments…" on Comments (`draftWork`);
  any other shows as its own progress line on the Next panel when the card's own has none (`besideWork`,
  shared/review.ts), in its words ("Posting the comments", "Opening the pull request", "Posting your replies"). Every
  command Flow runs with progress has words (`commandWords`); one the app does not know is "Working on it", never its
  key. So has every request that starts work on a card, from the click until its command holds the card: "Setting up
  the test step", "Replaying the test", "Checking your edits", "Marking it done" (a request whose running code names no
  command of its own is named by its kind; a unit test fails for any kind left on "Working on it"). Drafting a test
  case the person described is Flow's reply in that case's conversation, said on its row, never the card's work. A
  drafting that stopped says the last thing it did ("Last: Writing the comments"), never its raw output.
- **The Behaviour tab's count reads true.** "Testing 4 behaviours again (2 of 4 done)" counts this pass's results only,
  from the step's own progress: nothing while it sets up, even when the test file still holds the last pass's
  (`thisPass`, shared/autoprove.ts); an older engine's count is the file's, as before.
- Code: shared/progress.ts, shared/starting.ts, shared/running.ts (`runGoing`, `withItemNames`),
  renderer/src/live.ts, renderer/src/intent.ts, components/Progress.tsx (`ProgressLine`, `LiveLine`,
  `StartingLine`, `ButtonProgress`). Tests: app/tests/unit/activity.test.ts, app/tests/e2e/activity.spec.mts (the
  demo's `FLOW_APP_DEMO_PROGRESS=activity` counts every time from `FLOW_APP_DEMO_NOW` and the window's clock is fixed
  there, so ages read exactly; `FLOW_APP_DEMO_OLD_ENGINE`, `FLOW_APP_DEMO_NO_PROGRESS_ROUTE` and
  `FLOW_APP_DEMO_SLOW_START=<action>` play an older engine and a start that never shows), app/tests/e2e/progress.spec.mts
  (docs/ux/progress-live-*.png, progress-starting-*.png).
- A step that goes round says which round it is on, and why (2026-12-18). Another build attempt after the simplicity
  check sent it back: "Building, attempt 3: the simplicity check asked for a simpler change", then "attempt 3:
  checking it is as simple as it can be"; a round of the review-fix loop: "Fixing what the reviews found, round 2:
  fixing 4 findings", then "…round 2: re-reviewing 3 fixes · 2 of 4 reviews done" (progress.json `round`, written by
  `flow run`: lib/flowprogress.py `set_round`). The step in the open list says it too ("Fix what the reviews found ·
  round 2"). Each round has its own start and estimate (the median of earlier rounds of the same kind, kept like a
  step's), so the time left and "longer than usual" are against the round, never against an hour-long step's single
  estimate; the bar stays against the step, so it never goes back when a round starts. A run on a change already in
  Discussion names what it redoes in place of "Building": "Re-checking your edits", "Building what the plan change
  needs" (progress.json `rework`) (docs/ux/stages-forward-*.png).
- A test pass's list moves even when its tester skips the progress file (2026-12-18). The prompt and the skill say
  plainly that each result goes in the file before the next scenario, on a rerun too, and that a rerun reusing an
  earlier pass's file marks where its own results start (`- Rerunning: T3, T7`). While the file has no result for
  this pass, what the tester said in its own output stands in: its log, read as it grows, for "T3 passed", "T2, T7
  and T9 passed", "- T4: fail", or "Now testing T5", for the card's scenarios only, never a tool's line or what came
  back (lib/flowscenarios.py `heard`). With nothing named and output still coming 10 minutes into the pass, it is
  past its setup: "Trying the scenarios · last output 20 s ago", never "Setting up the app and its data" for the
  whole pass. A pass that continues one stopped on the same code is told the results its output gave that the file
  lacks, to count only where its screenshots show them.
- A test pass says exactly where it is, and its browser never hangs it silently (0.4.1, after a retest of one
  scenario on a review card sat on "Setting up the app and its data · T2 · waiting" for minutes). The tester reports
  through Flow's own MCP server, `flow` (lib/flowtestmcp.py), beside the browser in the pass's MCP config (Claude's
  --mcp-config; Codex gets the same servers): `scenario_started(id, name)` before each scenario and
  `scenario_result(id, result, summary)` as soon as it is known, the id one of this pass's and the result one of
  four, so it cannot be worded wrong. Each call rewrites `test-reported.json` in the task folder whole, for this
  pass's token, and the card's list and count follow it at once; the progress file and the tester's own output
  stay as the fallback for a tester that never calls them. Every scenario shows by its plain name: a rerun and a
  review card take it from the last report. While a pass sets up, the card's run (status `test.running.progress`)
  holds only this pass's results, never the earlier pass's lines of the progress file it reuses ("4 of 4 done"
  before anything ran). The test browser (the Playwright MCP) runs under Flow's watchdog (lib/flowmcpwatch.py): a
  browser call still open past its limit (90 s for a navigation, 3 min to stop a video, 2 min for anything else; the
  MCP's own 60 s navigation timeout does not cover opening the browser's first page) ends with an error the tester
  sees and retries, the browser is stopped with everything under it and started again, and the card says "The test
  browser stopped answering, so Flow restarted it" (the pass's activity, written through lib/flowactivity.py `say`,
  plain words only; how long it waited stays in `test-browser.json`). Seen live: a
  headless Chrome whose main thread sat blocked in macOS RunningBoard at launch, never opening the page the first
  `browser_navigate` asked for.
- A step that stops on the person says so at once (2026-12-18, after a card said "Building. Nothing needed from you"
  with "Try it end to end, 30 min so far" while its app had never started). When a build's test pass can't start the
  app, it emits its stop (It didn't start, Retry) and ends the command's progress as failed there and then
  (bin/flow `run_test`), not when the command ends. A run still writing the walkthrough hands the card's lock to the
  walkthrough's own (as `flow doc` holds it), so Retry can take the card meanwhile. `next_state` (and the app's
  `nextState`, for an older engine) reads a command whose progress ended failed, with a stop that holds the card, as
  needs you, not running: the Next panel shows the stop and its Retry, and the progress line goes. A step still
  running (a Retry under way) stays running whatever stop the last pass left. When Flow can tell why from the
  service's log, the sentence says it: "It didn't start for the tests: backend can't find @acme/widgets, even after a
  rebuild." (the stop's `cause`; `flow stack up` has by then built the image from the worktree once, STACK.md
  `images`). Tests: `app/tests/unit/stopped-on-you.test.ts`, tests/run.py `e2e_test`, tests/stack_test.py
  `missing_dependency_test` and `unlabelled_image_test`.

**A tab waits for the run still writing it.** `shared/rungate.ts` (`runGate`) says, per tab, whether it shows what it
holds; `components/RunGate.tsx` wraps each tab's content and nothing inside it changes.
- A review (`flow review` holding the card): Behaviour (with its proof) and How it's built wait for the whole run (its
  walkthrough and test pass are kept at its end); Decisions waits while the reviews write and while any finding is
  still `unconfirmed`. Raw candidates are what made "Judgment calls 1 of 36": a dozen reviews name the same few
  problems, and only confirm-findings folds the repeats (`same_as`, bin/flow fold_findings); until then
  cached_findings lists every candidate as a judgment call.
- Waiting is one calm block: "Flow is reviewing the change", the Next panel's step and time left ("3 of 3: write the
  walkthrough (4 of 12 parts) · about 3 min left", its bar staying the panel's alone), and "This fills in when the
  review is done. Nothing needed from you." On Behaviour the PR in its author's words is above it, with its size, View
  changes and checks ("The author says", section 32), so landing there is never only a wait. Chat, Comments and Do the
  step never wait: while the run still holds Behaviour, the steps show above its waiting
  state (it needs the person); once Behaviour shows, each is in the row it proves.
- A later round (a follow-up round, or reviewing again after comments went up) keeps the last round's content with
  one slim line above it: "Reviewing the new commits. This updates when it's done."
- A build: its approved plan, behaviours and live test pass show as they come; only the findings inside Decisions
  wait while `flow run` has not checked them, and the tab's count leaves them out meanwhile.

Code: `shared/rungate.ts`, `components/RunGate.tsx`, `components/StackSetup.tsx`; the demo's
`FLOW_APP_DEMO_PROGRESS=review` holds the reviewing card at the walkthrough step. Tests: `app/tests/unit/rungate.test.ts`,
`app/tests/unit/stacksetup.test.ts`, `app/tests/e2e/rungate.spec.mts`, `app/tests/e2e/stacksetup.spec.mts`
(test-results/shots/run-gate, stack-setup).

## 31. Review rounds: the back-and-forth

A review has a lot of back and forth: the reviewer sends a review, the author fixes or replies, and the reviewer
answers in turn. A review is rounds, not one pass. Your first review is round 1; each time you read
what the author did, the next round starts.

**One Comments tab (2026-12-18).** Everything between you and the PR's author is one tab, Comments, in two parts.
Comments and Conversation were one exchange split only by whether it had been posted, so they are one tab now
(Conversation was Follow-up until 0.3.4; a link to it opens Comments).
- **At the top, the new comments Flow drafted** from the findings you comment on, each with its words, **Post** and
  Edit. Post sends that one comment to GitHub at once, after the check for private details (section 54); it then says Posted, with its link, where it was (until the card
  is opened again). There is no queue, no batch and no confirm (until 0.4.1 one bar held what was chosen, with Hold
  back on each draft and one Post behind a confirm). Drafting shows here ("Drafting 3 comments…"); a draft Flow is
  drafting again has its Post greyed until the new words are in.
- **Below, the threads with the author, round by round**, under the rounds line, each with its state. This part is
  empty before the first review is posted. The rounds line is here alone since the Pull request tab went
  (2026-12-18), which had a line leading to it.
- **Last, what others said on the PR's conversation**: "Latest comments on the pull request", each with Open and "All
  N on GitHub" (the Pull request tab's until 2026-12-18, section 15). Nothing there goes through you.

The replies stay on their threads, never lifted out of them: a reply is judged against what the author said and did.
Views: docs/ux/rounds-threads-*.png and rounds-posting-*.png (a round), docs/ux/later-post-*.png (a later comment).

**Posting, one at a time (0.4.1).** Every drafted comment and every drafted reply goes up from its own Post, the
moment it is clicked: Choose, then Post, then a confirm listing what goes up, had the person do the same decision
three times. The button shows a spinner at once, and the other Posts on the card wait while one goes up. When GitHub
refuses it, why, in plain words, shows on that comment or reply ("Couldn't post it: …"), and Post tries again; nothing
else moves. A comment goes up as a review of its own on the PR (event COMMENT) and is recorded posted as before, with
its round. The engine: `flow comments --yes --json --only-draft <ids>` posts only the drafts named, by the decision ids
each covers (a draft's number can shift when another is drafted again), as they are, never drafting first; it refuses
in plain words a draft that is gone ("that comment is not among the drafts any more"), already up, or being drafted
again ("Flow is drafting that comment again; post it once the new draft is in"). The service route is `POST
/api/tasks/<t>/comments/post {drafts: [[ids], …]}` (API_LEVEL 20); a Flow older than that on another machine answers
404, and the app then asks once, "Post all N drafted comments?", and posts them together as before. Posting holds
`post`, never drafting's conversation (section 43): a comment or reply goes up while Flow drafts the others,
and two posts never go up at once ("another comment or reply is going up now"). Comment on all N clear defects
(section 32) posts its comments together, as one review, once Flow has drafted them all, with no other click.

**Several at once, when you pick them.** Each drafted comment and drafted reply whose own Post can go up now
has a checkbox, and Select all sits above them; nothing is picked until the person picks it, so with nothing picked
the tab reads as before. Once something is picked, one button names exactly what goes up ("Post 3 comments", "Post 2
comments and 1 reply", "Post 1 reply"), and one confirm says it again ("Post 3 comments to the PR as one review?",
Post or Cancel). Post sends the picked comments in one `comments/post {drafts}` call, as one review, and the picked
replies in one `followup/replies` call. Each item shows the post as its own Post would: going up at once, then Posted
with its link, or why it did not go up with Try again. A review goes up whole or not at all, so a refused one says
why on each of its comments, and Try again sends them together again; the replies go up one after another and stop
at the first GitHub refuses, so only that reply says why, and its Try again sends it alone. What failed stays picked.
An item that can no longer go up (posted, or being drafted again) leaves the pick, and editing an
item takes it out until it is picked again. Every item keeps its own Post. It is opt-in, never a queue: the person
still goes through the items one at a time, and picking is for when they already know what they want to send.
(`CommentsPanel`, `usePosting`; the words are `postPickedLabel` and `postPickedAsk`, shared/review.ts.)

**A comment goes up on the commit it was found on (0.5.11).** A comment on a finding belongs to the commit the finding
was found on, so the author's push, a follow-up round, or a review running never holds it back, and never makes it
wrong or unpostable: at most GitHub shows it as outdated where later commits changed its lines. Drafting and posting
the comments you decided wait only for another `flow comments` (the comments conversation) and another post (`post`).
Until 0.5.11 posting closed once the author pushed ("Your review has moved on: nothing more goes up from here"),
drafting waited for any review or round, `flow comments` refused when the PR's head was not the triaged commit unless
`--on-triaged-commit` was passed, and a `pr_moved` stop asked to review the new commits before posting; all of that
is gone.
- *Which commit.* Each draft carries its `commit` (bin/flow `comment_commit`, written when it is drafted): the one its
  decision was found on (`found_on`), kept with the decision when it is made (`commit`): the review's own findings,
  the commit their report was written on (`finding_commit`), so one decided or drafted while the review runs again, or
  after that run was stopped, keeps the earlier report's; a follow-up round's own finding, the commit that round read
  up to (its `to`); a finding of your own, the commit it was placed on; a point from a `flow discuss` session, the
  commit checked out as the session started (Flow writes it as the session's notes are merged, lib/flownotes.py
  `stamped`, never the agent); a comment on a linked repository's file, that repository's code as checked out. Its
  file, line and code links are of that commit. Posting sends one review per PR and commit, with `commit_id` that
  commit and the inline lines GitHub takes there: GitHub's own diff at the PR's head, else the diff from where that
  commit left the base branch (`commit_hunks`). It is the default; there is no flag to know about
  (`--on-triaged-commit` is still taken and does nothing).
- *Two commits, never one (0.5.12).* How far the review has read and what a finding was found on are separate, each
  with one home in lib/flowcommits.py. `read_to` is the newest commit a review or a round went up to (`review.reads`,
  oldest first: a review as it starts, a round once it is done). `followup.seen`, `new_commits` and `author_pushed`
  come from it, and the next round starts there, also when the whole review ran again since the last round.
  `report_commit` is the commit a review's report was written on (its stage's `code`). A round never moves a finding's
  commit, and `flow test` moves neither. `comments.pr_moved`, a second answer to "did the PR move", is gone; an older
  app reads its absence as no. Every link the status gives (a finding's, its other places', a draft's, a posted
  comment's, a thread's, a round's finding's) opens the commit its line is of, and the walkthrough's links open the
  code it was written on. A card from before has all of it worked out from its rounds, reports and times.
- *Rewritten with the same change.* When the author rewrites the branch and its change is the same (a rebase, a
  reworded message), Review again finds nothing new to read, so what was found on a commit that went stands on the one
  that replaced it (`rewritten`, `standing`): its draft goes up there and its link opens it. Review again follows the
  rewritten branch after a round too, not only after a first review (`update_to_pr_head`).
- *Triage's decisions stand.* A round brings the worktree to the author's new head, so triage is no longer of the code
  as it is; its decisions still stand while the reviews they decided are the ones on record (`triage_stands`): they
  are still drafted and posted. Only reviews run again, which replace the findings, take them back to decide.
- *What the draft says.* A draft the PR's head moved past says so quietly under its words: "priya pushed since; this
  goes up on the commit it was found on (bd453b7), and GitHub marks it outdated if those lines changed."
  (`draftAnchorLine`, shared/review.ts). Its Post, Edit and checkbox stay as they are.
- *A commit gone.* When the author rewrote the branch (a force-push) and the commit is no longer one of the PR's, that
  draft alone says so, "Can't go up: it was found on commit 1a2b3c4d, which is no longer part of the pull request (the
  author rewrote its history, as a force-push does), so GitHub has nowhere to place it. Review again to see it on the
  new code, or post it on GitHub yourself." The status reads it from the PR's last lookup (`draft_anchor`); a post
  refuses it in the same words (`anchor_refusal`) and sends the others.
- *Beside the push.* "Review what changed" stays offered after the push, beside the comments: with drafted comments or
  replies waiting, the Next panel says both ("priya pushed 1 new commit since your last round: … 1 new comment to look
  at.") with Review what changed and Read them; while Flow reviews the push by itself, Read them leads and Review what
  changed is the quiet second button. Draft again, when drafting did not finish, comes first, pushed or not, and while
  a round runs. Views: docs/ux/pushed-again-comments-*.png, pushed-again-posted-*.png.
- *Not yet.* A follow-up round judges the comments you posted, not the ones decided and still unposted, so a draft
  whose finding the author fixed since does not say so yet.

**Links to code are permalinks.** A drafted comment's link to the code names the commit it goes up on
(`https://github.com/o/r/blob/<sha>/<path>#L<line>`): the drafting prompt asks for that form, and bin/flow
`fill_blob_links` fills any `blob//` left without the commit, when drafted and when posted (a reply's too). The app
fills one in a comment an older Flow recorded (`fillBlobLinks`, shared/review.ts), and every comment and reply body
is shown with the Markdown component, on Comments and on a decided finding, never as raw Markdown.

**One conversation per comment.** In the threads part of Comments, each comment you posted is one thread across rounds: what you said, what the author said back, "priya changed the code" with the commits that touched it, and what
you replied, each turn marked with its round. Turns from earlier rounds fold behind "N more from earlier rounds". A plain state sits on
each thread: Fixed, Answered (the author gave a reason), Still open, or New since your last round (the author wrote, or
the code under it moved, and no round has read it yet). A line above says where things stand: "Round 2 · you: 3
comments · priya: 1 fixed, 1 answered, 1 open" (shared/rounds.ts).

**Since your last round.** Once the author pushes, the Next panel says what GitHub already knows: "priya pushed 2 new
commits since your review: 1 of your 3 comments looks addressed", with one action, Review what changed (`flow
followup`). It reads only what changed since the commit you last reviewed, judges each comment, drafts your reply on
each (`reply` in the assessment, walkthrough-doc skill) and runs its own review of the new code; what that finds is on
the Findings tab, in round 2 (below). Which review lenses that review runs follows what the new commits touch, by one
rule per lens (`when` in bin/flow's lens specs, read in `lens_skip`): the simplicity gate, conventions and
maintainability when they touch code, security and robustness when they touch code the product runs, usability unless
they touch only tests, and the lenses that already stopped early by the same rules (integration, writing, across
repositories). The bug reviews and the impact review always run, in full. A review of a whole change runs every
lens as before. What each review finds is checked against the code as soon as its report is in
(`EarlyConfirmation`), so one slow review holds up only its own findings. The commits and replies come from the PR cache (`.pr.json` `rounds`,
lib/flowgithub.py `review_rounds`, read only), so the card says this before anything runs.

**Flow drafts, you post each.** After the round, the tab says what it is for before anything else: "Reply to
priya's changes", then "Flow drafted your replies. Post each as it is, edit it first, or let the thread be. Each goes
to GitHub when you post it." The round's new comment, drafted from its finding, is above the threads with its own
Post. Each thread carries Flow's "Draft reply": **Post this reply** (sent at once: `flow followup --post-replies` with
that one reply, and Resolve where the comment is fixed), Edit (then Post this reply), or **Don't reply** (nothing
posted, the thread counts as handled for the round). Once up the thread says Posted (and resolved), with its link, the
reply its last turn; after Don't reply, "No reply this round, nothing posted." While the round found something not
decided yet, the top says "1 new finding to decide first, on Findings" with Go through it. The Next panel says what is
left ("Round 2 is read: 1 fixed, 1 answered, 1 still open. 1 new finding to go through, then 3 drafted replies to look
at.") and leads to the next thing to look at, never to a post. The threads keep their order (fixed, answered, open,
new): a thread does not jump away from the button just pressed.

**A round's findings are findings (2026-12-17).** What a follow-up round's own review finds, and a failing case the
reviewer added after posting, are decided where round 1's are: the Findings tab, as whole rows (what goes wrong, who it
hits, how likely, the failing tests, the fix, the suggested comment, Comment on it, Drop it, Ask, Undo), grouped by
round, newest first ("Round 2 · 1 new"; round 1's rows under "Round 1 · N"). `flow status` passes each round's
findings whole (`followup.findings`, `round_findings`), with its key `round<n>:<key>`, `decision` (comment, drop, or
null while not decided) and the discussion point that holds it. `flow decide round<n>:<key> comment|drop|undecided`
(the app's same POST /decisions) records it as a discussion point (`round_decide`, source `followup`), so drafting
and posting are round 1's: Comment on it is a comment to draft, Drop it is kept on disk, and `undecided` takes the
point back while its comment is not up. `flow followup --raise` takes the round key too. Only the latest round's
undecided findings count as new; one with `same_as` (section 32) is not new, its earlier decision stands.
**One lookup** (0.5.8): every finding row a review lists, the review's own (current, tidy-ups, a failing test's,
carried) and each round's, is found by the same table `flow status` lists them from (bin/flow `review_rows`:
`cached_findings` by `finding_key`, each round's `round_file_findings` by `round_key`), and a thread, its read-ahead
and every decision look a key up there (`review_row`), while a round runs and after it. A key no longer listed (a
later pass worded it anew or replaced it) is refused as `failed.gone`, as is any other thread whose subject went
(an own point, a walkthrough item, a record entry, a reviewer's thread). `finding_rows_test` lists every row of every
group and checks each one is found.

**Never waiting over something new.** Once your review is up, `review_phase` gives the author's turn only when nothing
waits on you: the round's drafted replies (`followup.replies_due`) are `round`; anything new to decide
(`followup.undecided`: a test finding with no decision, a latest round's finding with none) is `triage`; comments
decided but not posted are `comments`, or `round` after a follow-up round; then `waiting_on_author`. Before, a test
that failed after posting left the card in Waiting on author with nothing to say it. The Next panel says "1 new
finding since you posted." with Go through them (Findings, at the first row not decided); once decided and drafted,
"1 more drafted comment to look at." with Read it, and the comment's own Post. That goes up as a new review on the PR
(event COMMENT), recorded with its round (`posted[].round`). A comment's round is the round open when it went up
(`open_round`: one more than the follow-up rounds read, and one more again once something was posted since the last
one); each finding's round is the round it was first seen in (`rounds_seen`, written at each post), so a finding that
came after round 1 went up is in round 2. The board tile, inbox and Next panel follow the phase; an older engine's
`waiting_on_author` over undecided findings reads as Your turn in the app too (`afterPosted`, shared/review.ts).

**View changes since.** View changes has "All changes · Since your last review (2 commits)" once there is a round;
What changed on the round line opens it there. `flow diff --json --since <sha>` lists only the PR's own commits after
that commit (the base's merges left out), with the uncommitted files. On your own PR it is "Since sam's review", from
the commit their latest review was on.

**Read marks across rounds.** A mark stays as long as what was read is the same. A row the new round changed is unread
again and, on a review past its first round, its lines of what changed are led by "Changed since your last round:";
the checkbox says Mark read again (2026-12-15: the notice on the checkbox itself hid that it was the way to mark it).

**Your own PR.** On a build card's Reviewers said, a thread that went back and forth shows the same turns (the reviewer,
you, the reviewer again), numbered by the reviewer's rounds, with "Round 2 · new since your reply" when they came back.

Code: `shared/rounds.ts` (conversations, states, the lines, the replies to post), `shared/review.ts` (`afterPosted`,
`newToDecide`, `repliesDue`), `shared/findings.ts` (`laterFindings`, `byRound`, `openRound`),
`components/Conversation.tsx`, `components/review.tsx` CommentsPanel, `components/Changes.tsx`,
`address/ReviewersSaid.tsx`; engine `bin/flow` (`followup` history `replies`/`commits`/`reply`, `--post-replies`,
`--raise`, `status` `followup.since`/`findings`/`undecided`/`replies_due`, `round_findings`, `round_decide`,
`open_round`, `mark_rounds_seen`, `review_phase`, `diff --since`), lib/flowgithub.py, lib/flowapi.py
(`/followup/replies`, `/followup/raise`, `/decisions`, `diff?since=`). Demo: `main/fixtures-rounds.ts`,
FLOW_APP_DEMO_REVIEWERS=rounds; `main/fixtures-later.ts`, FLOW_APP_DEMO_LATER=<card> (a case that fails after
posting). Posting one at a time: bin/flow `cmd_comments` `--only-draft` (`chosen_drafts`), `fill_blob_links`,
`draft_heads`; lib/flowapi.py `post_comments`; the app's `usePosting` (components/review.tsx), `togetherReady`; demo:
`__flowPostGate` / `__flowPostFail` in main/fixtures.ts hold a post or refuse one. On the commit it was found on:
lib/flowcommits.py, bin/flow `found_on`, `finding_commit`, `review_starts`, `comment_commit`, `commit_hunks`,
`anchor_refusal`, `draft_anchor`, `triage_stands`; the app's `draftAnchorLine`, `draftPostable` and `commentsFree`
(shared/review.ts); demo: `__flowDemoPushedAgain` in main/fixtures-rounds.ts has priya push again after round 2.
Tests: `tests/run.py doc_test` (rounds) and `comments_later_batch_test`, `comments_one_test`,
`comments_after_push_test`, `review_commits_test`, `tests/commits_test.py`, `tests/github_test.py`,
`app/tests/unit/rounds.test.ts`, `findings.test.ts`, `stages.test.ts`, `review.test.ts`,
`app/tests/e2e/rounds.spec.mts` (docs/ux/rounds-*.png), `later.spec.mts` (docs/ux/later-*.png), `posting.spec.mts`
(docs/ux/posting-*.png) and
`post-after-push.spec.mts` (docs/ux/pushed-again-*.png).

## 32. Findings: what goes into your review

On a review, "decisions" was the wrong word for what becomes the PR's review comments. On a review card the tab
is **Findings**: each one becomes your comment on the PR or is dropped. A build card keeps Decisions. "Triage" is gone
from everything the person reads (Go through findings, All findings decided, decided); ids, testids and engine
commands keep their names.

**One issue, one row.** A confirmed finding, the reviews that found it too, the failing test scenarios that show it,
and the walkthrough's risk or point worth raising that restates it are one row. The engine does the first two: after
`fold_findings`, `attach_scenarios` (bin/flow) puts each failing TEST-N under the finding whose confirmation names that
scenario (preferring one at the same line), else the only finding at its file and line; the root takes the worse
severity and carries `scenarios` (name, what it did, expected, got). The app matches the walkthrough's choices
(shared/findings.ts `matchChoice`: the code a point names, within three lines, else enough shared words that no other
finding shares as well); a choice about none stands as its own row. Rows are ordered by severity, then likelihood (a
small word on the row: Likely, Uncommon, Unlikely), then impact; tidy-ups are a quiet fold at the end. Opened, a row
says what goes wrong, then its parts under labels in a column of their own beside them, so each label stands
clear of its text: Who it hits; Failing tests, each a small card with
its name and what it Expected and Got, two lines each until More; Why (Flow's reading, three lines until More); The
fix, its code as code. The raw scenario lines and the confirmation are behind Details; the file:line, and the other
places a merged finding was found, behind the row's `</>` control beside Ask (section 17, places in the code).

**A finding reads on its own (2026-12-17).** Flow's point is that someone with little context can read a card and
understand the change well enough to approve it. Findings assumed the context instead: a title that named the
mechanism, a body in the code's own terms, a reproduction recipe under Who it hits, and a fix in internal names, so the
person asked the chat to "simplify" nearly every one. The confirmation already reads every finding against the code
with a model, so it now has the last word on the words too (skills/confirm-findings, "Words a person reads"), at no
extra call: the `title` says the consequence for a user or an operator; `context` is one plain sentence on what this
part of the product does; `failure_scenario` says what goes wrong; `who` says who it hits and how often, never the steps
(those stay the review's `trigger`); `fix` is what to change in one plain sentence, naming code only after it. A setting
or term is explained the first time, no formulas or internal names, short beats long. bin/flow `reader_fields` puts
them on the finding (the review's own fix stays as `review_fix`, in findings.md for whoever makes the fix), the writing
pass tidies `context` and `who` with the rest (`FINDING_WORDING`), and the status gives `context` and `who` with each
finding (`compact_finding`). The reviews' output format (shared/review-common.md) and skills/explain-failure (a failing
test's write-up, which gives `context` and a plain `who` too) follow the same rules. Opened, a row reads the context,
then what goes wrong, in one paragraph; Who it hits shows `who` (an older finding's trigger or likelihood when it has
none); the steps to reach it sit under Details ("To reach it: …", `stepsToReach`) when Who it hits says something else.
A build card's finding shows the context before What goes wrong, and Who it hits. Findings already on a card keep their
words: a confirmation made before has none of these fields, the confirmation cache is keyed by the candidates and the
code, not the skill's text, and a status read never asks a model. The chats about one thing (a finding's Ask, a
walkthrough item, a record entry, a passage, a reviewer's comment) and a review's chats answer that way by default
(bin/flow `PLAIN_BY_DEFAULT`), so the person never has to ask for it simpler; "Can you explain it simply?" still says it
again with an example. The demo's findings are in these words (app/src/main/fixtures-words.ts lays them over the status
snapshots, which keep an earlier Flow's words).

**A failing test no finding explains reads like a finding (2026-12-17).** A case the reviewer added that fails used
to read "H3 <its name> fails end to end", and opened to one long "expected X, but Y": no fix, no one it hits, nothing to
act on. After each test pass with failures (and a step marked failed), Flow runs `flow findings --explain-tests` in the
background: one cheap read-only pass (skills/explain-failure, on the `check-decision` model setting) reads each failure
no finding explains (its steps, what it expected and got, its failed checks and requests) against the code and the
change's diff. It writes what a review's finding has: a short plain title with no test id and no "fails end to end",
what goes wrong for whom (`failure_scenario`), who it hits (`trigger`), the likely cause (`problem`) at a file:line,
a fix, and how likely and how bad (`confirmation_reach`, `confirmation_impact`). lib/flowexplain.py keeps each answer in
the task folder's test-failures.json under the scenario as reported and the code it ran on, so the same failure is
never asked twice. `scenario_findings` uses it when it is there, else the test's own words, and what the test saw stays
the finding's evidence ("Seen in the running app: ..."). The finding's key is still made from the test's own title and
file (`review_title`, `review_file`), so a decision made before it was explained stays on it. On a review, a failure
that went under a finding is that finding's proof and is not explained apart. Nothing in a status read starts the pass;
when it fails, or `explain_failures` is false, the finding reads as before. The row shows it with no change of its own.

**A later finding that restates an earlier one is not new (2026-12-17).** Flow's reviews write each finding anew every
round, so a follow-up round's review, or the reviews run again after the comments went up, can raise in new words a
point the reviewer already posted or dropped. Flow keeps each finding the reviewer decided or posted, with its words as
they were (settled-findings.json, `remember_settled`: when a decision is recorded, before the reviews run again or are
archived, and when it matches). After a review, a follow-up round and a test pass, `flow findings --same-as` runs one
cheap pass (skills/same-finding) on the later findings: the review's current undecided ones, compared with the settled
ones it no longer shows, and each round's, compared with what was settled before that round. Same means one fix or one
decision by the author settles both, whatever the words or lines; when in doubt, not the same. Each answer is kept per
later finding and the earlier ones it was compared with (same-as.json), so nothing is asked twice. A later finding that
restates one gets `same_as`: the earlier finding's key (a round's as `round<n>:<key>`). On the review's findings it
comes from `cached_findings` (`with_same_as`); on a round's, from its findings.json. The earlier decision stands for it:
it is not left to decide (`triage.undecided`, `followup.undecided`, and triage's `complete`). One the reviewer then
decides themselves, or whose earlier decision was taken back, loses its `same_as`.

**The banner's notes go somewhere.** "A case you added fails" opens the finding that test shows, scrolled to and
marked; when no finding has it, its test in Behaviour's All N tests Flow ran. What the running app doesn't do of what the change sets out to do is a note
("2 things the change sets out to do don't hold in the running app", to Behaviour), never the banner's sentence: the
decisions' own wording ("… is not followed; …") never shows there. Clicking into it always
does something.

**One way to act.** Comment on it and Drop it first open a short field in the row (below); Comment or Drop there, or
Enter, decides: the row goes to Your comments, with the words that go up (Flow's suggested comment, from the finding
and the walkthrough's point), Edit and Undo, or to Dropped, with Undo (`flow decide <key> undecided`, `TRIAGE_UNDO`).
Nothing is decided by default, and there is no Apply. "Comment on all N clear defects" is one explicit click, then
"Commented on N. They go up together once Flow has drafted them." with Undo; once drafted they go up together, as one
review, by themselves ("Posted N comments together"). The tally is where the person looks, at the top of the tab and
in the Next panel: "Your review so far: 3 comments · 2 dropped · 6 to go". A row of the walkthrough's own, or yours, is
kept as decided. A decided comment says where it is: "Flow is drafting it. You post it from Comments once it is
drafted.", "Drafted, not posted yet." with **Post it on Comments** (the one place its Post is), or Posted with its link
on GitHub; its words are formatted as on Comments, never raw Markdown.

**A note with the decision (2026-12-17, in the row since 0.4.1).** A reviewer often knows how the comment should
read ("keep it as a question", "mention the retry setting too", "only a nit, say so"), or why they drop one ("the
author already said it's intended"). Comment on it opens a short field in the row, "Anything the comment should say?
(optional)", with Comment and Cancel; Drop it opens "Why drop it? (optional)" with Drop. Enter, or the button,
decides, with the note or without one, and only then does the row move to its fold, the note kept with the decision
(`flow decide --said`); the next one opens and takes the keyboard. Escape or Cancel leaves the row undecided. (Until
0.4.1 the click decided at once and a strip at the top of Needs you offered the note afterwards; a note typed after
the row had moved was easy to miss.) The note shows on the decided row, under its title, as "Your note: …" with Edit and Clear
(Edit opens the same box in place; Enter keeps, Escape leaves it as it was; an empty one clears it). A decided row
without one has Add a note when opened. "Comment on all N clear defects" asks for none; each row takes one in its
fold. A posted comment's note shows but cannot change. Only Flow's findings take a note: yours are your own words
already. The engine keeps it on the decision as `said` (`flow decide KEY comment|drop|ask --said "…"`, and the app's
`POST …/decisions` with `said`, alone or in a batch); given without words for the comment it changes only the note,
and the decision, its words and when it was made stay as they were (bin/flow `note_only`). New words for the comment
keep it; Undo takes it with the decision. A follow-up round's finding keeps it on its discussion point. The status
gives it with each decision (`triage.decisions[].said`, `followup.findings[].said`), and `triage.notes: true` says the
engine keeps notes: an older Flow on another machine does not send it, and the app then shows no Add a note.

**The draft follows the note.** Drafting reads each decision's `said` with the decision (the skill's comment-drafts
rules): an instruction the draft must follow, over the finding's first wording, in the reviewer's own voice, never
quoted, never naming a note or Flow. A changed note counts with the conversations about the finding
(`thread_prints`), not as a changed decision (`decision_print` leaves it out): the draft Flow wrote is due again
(`stale_reason: "conversation"`, "You said more about it since") and only it is redrafted; one the person edited stays
as they wrote it.

**A drop's reason carries over.** The settled findings keep a drop's note and its recorded reason (not the app's own
"dropped in the app"), so a later finding that restates it (`same_as`) carries the drop: the status gives it as
`carried` {decision, source, said, reason}. Such a row shows in Dropped, with no Undo and no note of its own, under
its title: "Dropped in round 1: The author already said it's intended." It is left out when the finding it restates
is still a row of its own, and a carried comment is still not shown. In the terminal, `flow triage` folds it in
findings.md ("dropped in an earlier round: …") instead of asking again; the triage-findings skill records the note
as `said` when the person gives one, and keeps it when it carries a decision over from an earlier round.

**What needs you, apart from what is decided (2026-12-16).** One long list of decided and undecided rows was too much
to go through, so the tab is in parts (shared/findings.ts `findingSections`): **Needs you · N**, the rows not decided
yet in their order, always open and first; then **Your comments · N**, **Dropped · N** and **Tidy-ups · N · M to go**,
each a fold, closed when the tab opens. A decided row is one line there (Undo beside it, "Posted" once it is up);
opened, it shows the comment that goes up, with Edit. Deciding a row moves it to its fold at once, folded to its line, and the next
one not decided opens in its place and takes the keyboard (renderer/src/decideFold.ts, section 19 "Deciding folds the
row"), so the page stays where it is; Undo puts it back in Needs you, opened and marked, and so does a save that
fails, saying why on the row with Try again. A link to a row opens the fold it is in; adding a finding of your own opens Your
comments, where it lands. With nothing left, Needs you is one quiet line: "All decided. 4 comments still to post, each
from the Comments tab" ("Your comments are up; their threads are on the Comments tab" once all are posted), the link
opening that tab once the card has it (or "Only the tidy-ups below are left."). A finding a failing test shows is
decided on its Doesn't work row on Behaviour (section 47), not here, and is still counted here: while one is left,
Needs you says how many and links to their rows, never "All decided" (section 47, "What is left is counted wherever
it is decided").

**Across rounds (2026-12-17).** Findings is everything to decide in any round: once a follow-up round found something,
or a test failed after your review went up, each part (Needs you, Your comments, Dropped, Tidy-ups) is grouped by
round, newest first ("Round 2 · 1 new", then "Round 1 · 3"); a review with one round has no groups. The rows are the
same rows whatever their round, and the tab can be decided on at once after posting: there is no waiting for the
author. A finding with `same_as` is not shown to decide (the earlier decision stands); one restating a drop shows in
Dropped with the drop's note or reason (above). Section 31 has the engine side.

**Confirmed findings are never hidden (2026-12-22).** A push by the author, a review started again, or one stopped
part-way used to empty the tab ("The reviews are still running. What they find lands here.") although the findings
Flow had confirmed were still on disk: the status listed only the reports of reviews on the code as it is now. Now a
finding a finished review confirmed stays listed and can be decided until the person decides it or a newer review
settles it, whatever runs or stops (bin/flow `earlier_confirmed`: the confirmed findings of each review's last
finished report, and `keep_listed`, which keeps the list as it stood when a rerun starts, so a report rewritten
part-way takes nothing off it). What is not confirmed is never sent (`findings.unchecked` is only their number).
- **While a review runs** the tab keeps its list under the one quiet line "Reviewing again. This updates when it's
  done." (shared/rungate.ts `runGate`, the "updating" state); the rows take decisions as always. What the run finds
  joins once confirmed, folded with what is listed and with what was decided (`fold_findings`, `carry_decisions`,
  same-finding).
- **A newer review that finishes** takes over its own findings (`listed_before`): one it finds again is the same row
  with its decision; one it no longer finds leaves the list for the fold **No longer found · N**, each with its
  reason ("The security review ran again on the newer code and no longer finds it."), in `findings.resolved`.
- **About code that changed since, per finding and said once.** A finding carries `changed` only when the code it
  rests on changed after the review that found it read it (bin/flow `finding_changed`, through flowcarry's "Out of
  date" `holds`: its lines' text read from git at the commit the review saw, wherever they moved to; its file when
  it names no line), never because the card's diff as a whole moved. The tab says it once above the list, "2
  findings are about code that changed since Flow checked them. They are last in the list." (shared/findings.ts
  `changedLine`), and puts those rows last in Needs you; findings.md says it in one line too. They stay decidable. A
  review stage records the commit it read (`code`); one recorded before that falls back to the files' change times.
Tests: `tests/run.py findings_kept_test`, `app/tests/unit/findings.test.ts`, `app/tests/e2e/findings-kept.spec.mts`.
Demo: `FLOW_APP_DEMO_KEPT=<card>:stopped|pushed|again` (main/fixtures-kept.ts; `again`: after a push the reviews ran
again and were stopped once the robustness review had finished, and it no longer finds its finding). View:
docs/ux/findings-kept-*.png (the kept list, the note on changed code, No longer found opened).

**Next panel: one action, one path.** "6 findings to go through" with Go through findings, which opens the tab at the
first one not decided (Start triage only ever switched tabs; the one-at-a-time judgment mode it led to is gone, as the
rows are gone through in place, the next one opening after each). How far the reading is stays a quiet line ("12 of 30
read · Next unread"), never a step: once drafted, "3 drafted comments to look at." with Read them, which opens
Comments, where each has its own Post (section 31; until 0.4.1 Post review, and until 2026-12-18 Read the rest came
first). What is read on a review counts Behaviour's rows and the Findings tab's decided rows; the project's checks line and the
Not tied items are left out (a behaviour's proof is read in its row, and a failed test is a finding), which takes the
real review's 67 down to what is worth reading (shared/evidence.ts `gatesReview`). They keep their marks and count in
Behaviour's progress, so one whose result changed in a later round still says so.

**Findings of your own.** "Make it super easy to raise ad hoc findings." Add a finding sits at the top of the tab: a
line, with a file:line if you know it; ⌘K has it on any tab. Selecting text on Behaviour (its folds too), How it's built or
the diff offers Raise as finding beside Ask; the browser pane's Raise a finding takes a screenshot and the page's path;
a finding the chat settles is offered as "Add this to your findings?". Each joins the list as Yours, already your
comment (POST …/comment-drafts `{own: true, text, file?, line?, screenshot?, path?, pictures?}`, `own_item`, a discussion point
with source `own`); Flow drafts its comment with the others, it posts with the review and shows in rounds as your
comment. It counts as decided, never as left to go.

**Pictures on a finding of your own (2026-12-22).** A picture of what you saw says what a line of words cannot, to the
models first: Add a finding takes pictures (also for a general comment or question on the PR, which is a finding with
no file).
- **One attachment mechanism, the chat's.** Paste into the line, drop on it, or pick with the picture button; each is
  a chip at once, uploaded to the card's `attachments/` as the chat's are (the same route, the same 5 MB and image
  types, the same refusals in the engine's words), with Remove. The list and its rules are `shared/attachments.ts`,
  its React side `useAttachments` (`renderer/src/attach.ts`), shown with the composer's own pieces: the chat, New card
  and Add a finding all use it, and no box uploads by itself (`tests/unit/attachments.test.ts` keeps that so). Add a
  finding takes pictures only, up to six (`FINDING_PICTURES`; the engine's `PICTURES_MAX`): another file is refused
  before it is uploaded, in words under the line, with what to do. Add pressed while a picture uploads is taken, and
  the finding goes when the upload is in, said with Cancel.
- **They travel with the words.** The point keeps `pictures: [{id, name, file}]` (POST …/comment-drafts `pictures:
  [attachment id]`), and every model step that reads the finding gets them: placing it in the code (`own_item` names
  the files in the anchor prompt, and a finding with pictures and no file:line is placed by the agent as a screenshot
  of a page is), drafting its comment (`draft_pictures_note`; the skill's rule is that the words must stand without
  the picture), Ask on its row (the thread `own:<point>` opens on the person's words with the pictures as image
  blocks; before this an own finding's Ask had no thread in the engine at all), and each follow-up round's check of
  the posted point (the ledger's `pictures`). A draft's pictures are read from its points, never copied, so one
  removed is gone everywhere.
- **Where they show.** Thumbnails on the finding's row and, opened, in its detail, each opening full size; on its
  drafted comment on Comments. In the detail each has Remove until the comment is posted (`finding.picture.drop`,
  DELETE …/comment-drafts/<point>/pictures/<id>, `flow comment-draft --drop-picture`): gone at once, the file
  deleted, and the comment due to be drafted again from what is left.
- **Never posted.** GitHub's API and the `gh` CLI take no image for a comment (the only way in is the web page's own
  upload, which Flow does not imitate), and Flow puts no picture in the person's repository or on a public host. So
  only the words go up, and the app says so wherever a comment is posted from: under the pictures on the draft, in
  the confirm before picked comments go up, in the finding's detail, and under Add a finding while a picture is
  attached (`picturesNotPosted`). Once posted, each picture has Copy, to paste into the comment on GitHub by hand, as
  the pane's screenshot has.
- **The person's own.** Pictures live only in the card's folder, are served by the card's files route, are deleted
  with the card, and are never read into the logs for support (`tests/support_test.py`).
- **Left as they are**: Raise as finding on a highlight (it carries the passage it quotes) and the pane's Raise a
  finding (it carries the screenshot of the page, which now reaches the same model steps as an attached picture).
- **Left as words only**, deliberately: the note on Comment on it and Drop it, Push back's reason and Adjust on a
  reviewer's comment, Record a decision, Change what it does, and "also check that…". Each is a line that steers one
  step whose subject (the finding, the thread, the test) the model already has; a picture there would need its own
  store and its own path into that step's prompt. A picture for any of them can be given in the card's chat or the
  item's Ask today, which take pictures already.

Tests: `tests/run.py finding_pictures_test`, `tests/support_test.py`, `app/tests/unit/attachments.test.ts`,
`findings.test.ts`, `review.test.ts`, `app/tests/e2e/finding-pictures.spec.mts`.

**Behaviour first, under the author's words (2026-12-18).** A review opens on Behaviour the first time (later visits
remember the last tab; Flow's reviews finishing leaves the page where it is). This reverses the 2026-12-14 choice to
open on the Pull request tab, which went with that tab (section 15): Behaviour now always has something to read, so
landing there is never an empty wait.
- **"The author says"** is the top of Behaviour: the PR's description, the claims its rows are checked against.
- **Collapsed by default**, before Flow has read the PR and after: a few lines of its words without the Markdown
  (`descriptionGist`, `authorWords`, shared/github.ts), opened in place with Read all and folded back with Show less,
  so a long description never pushes the card's own content down. Whether it is open is the person's choice, kept for
  every review and across restarts (`flow.authorSaysOpen` in the window's storage, as the sidebar's is). A description
  with no words to preview (only an image, say) shows as it is.
- **Before Flow has read the PR** the PR's size and View changes are under it, above the run's waiting state ("Flow is
  reviewing the change"); once Flow's own summary is there, the size is the head row's and the checks are on the
  header line of what it does.
- The author, reviewers, labels and size are the head row's; the size opens View changes. The #7 chip
  opens the PR on GitHub (issue #12). The rounds line is on Comments.

A stored tab of `pr` opens Behaviour (`REVIEW_TAB_NOW`).

Code: `shared/findings.ts`, `components/record/Findings.tsx`, `views/ReviewCard.tsx`, `shared/stages.ts`
(`reviewStageView`), `components/PrDetails.tsx`, `components/behaviour/Behaviour.tsx` (`AuthorSays`); engine `bin/flow` (`attach_scenarios`, `review_findings`, `own_item`,
`TRIAGE_UNDO`, `explain_failures`, `match_earlier`, `remember_settled`, `note_only`, `carried_from`),
lib/flowexplain.py, skills/explain-failure, skills/same-finding, lib/flowapi.py. Tests: `tests/unit_test.py`
(attach_scenarios), `tests/explain_test.py` (failing tests explained, later findings matched, a drop's note carried),
`tests/run.py screen_comment_test`, `review_actions_test` and `comments_note_test`,
`app/tests/unit/findings.test.ts`, `app/tests/e2e/review.spec.mts`, `browser.spec.mts`
(r3-findings-before/after-*.png), `findings-note.spec.mts` (docs/ux/findings-note-*.png) and `findings-plain.spec.mts`
(docs/ux/findings-plain-*.png); `tests/unit_test.py reader_words_test` (the words a person reads, the rules in the
skills and the chats' prompts).

## 33. Models: which AI does what

People use Claude, Codex, Antigravity or Gemini, each with their own models, and want to say which does what. What a step needs
follows from the kind of work it is, and there are three. So a person picks three things, one field each (the tool and
the model together) with its effort beside it, and may change a single step on its own. One table (`lib/flowrunners.py` ROLES) that both the
engine and the app read:

| Group, and its steps | Covers (label prefixes; the longest prefix wins) | With nothing chosen |
|---|---|---|
| **Does the work** (`default`) | anything not listed | the primary tool, its own default model |
| Planning and building (`build`) | plan, implement, autofix, finish | the group's |
| Testing | test (the test pass), before-* (the Before pass on the old app), replay-setup (section 41) | the group's, at medium effort at the most |
| Chats (`chat`) | chat, main-chat, discuss, thread | the group's |
| Setup and repairs (`setup`) | stack-init, repair, thread-step-* | the group's |
| **Checks the work** (`code_review`) | | another tool than the one that builds; with one tool, the work's own model |
| Plan review | plan-review | the group's; on Claude, `fable` |
| Code review (`review_lanes`) | gate, review-* (every lane), confirm-findings, merge-check, followup-check, triage-brief | the group's |
| Write-up check (`walkthrough_check`) | doc-check | the group's |
| Second look at bugs (`second_look`) | review-bugs-codex, and lanes of one's own set to run there (section 34) | another model than the one that checks the code |
| **Small jobs** (`writeups`) | | the work's tool; on Claude, `sonnet` |
| Walkthrough | doc-*, followup-* | the group's |
| Comment drafts (`drafts`) | comment-* | the group's |
| Wording and small checks (`small_checks`) | check-decision*, glance-pr, writing-* | the group's |

**A choice reaches its own group, and nothing else.** Until 0.6.1 there were seven roles in one flat list, and *Default*
was both the chats' setting and what every unset role fell back to: choosing Opus there quietly moved the plan review
off Fable and the write-ups off Sonnet. The groups keep the ids their settings had as roles (`default`, `code_review`,
`writeups`), and the steps theirs (`build`, `testing`, `plan_review`, `second_look`), so a machine set up before has
each choice where it was. What moved with it: a plan review nobody set follows Checks the work, not the work; write-ups
nobody set stay on the light model; tests nobody set run at medium effort (they mostly drive the browser and record what
they see); and the second look runs with one tool too, on another of its models.

**Flow follows the tool** (`lib/flowmodels.py`). Flow names a family, never a version: its own picks
(`claude_models`, `second_models`) use Claude Code's own moving names (`opus`, `sonnet`, `fable`: "an alias for the
latest model", its `--model` help), and for the others the CLI's own default. A newer model is used the day
the tool has it, with no Flow release. What follows from that:

- **The choices come from the tool.** Each adapter is asked what it offers (`ask_models`): Claude Code through the
  Agent SDK's `initialize` request (what `supportedModels()` reads: each `--model` value with its name and the exact
  model a moving name stands for today; no model is called), Codex through `codex debug models` (its catalog, the
  hidden ones kept hidden, a retiring one with the model Codex says replaces it). Antigravity's
  `agy models` names a model once for each effort; Flow shows it once. Gemini CLI has no way to list. The
  answers are kept in the state folder (`models.json`) and asked again behind the page once six hours old
  (`flow models refresh`), so the Models section never waits for a tool. A tool that can't be asked uses its adapter's
  `fallback_models` (Claude's and Gemini's moving names; a short Codex list), the only lists Flow holds, plus the
  models Flow has seen it accept.
- **Any model the tool accepts can be chosen.** A typed id is checked first (`flow models check`, POST
  /api/machine/models/check): accepted at once when the tool lists it, else one small real run (one word asked, no
  tools), since no CLI can be asked about one model without running it. The row says the answer in plain words:
  accepted (with the exact model a moving name runs as), not offered to this account, not available on your plan
  (the tool lists it, hidden, yet refuses it), or that the check itself got no answer (Try again). Only an accepted
  model is saved. A Flow from before the check saves as it always did.
- **What ran is read from the run.** Claude Code's `init` event and each reply name the exact model (Gemini's `init`
  too); Codex's events name none, so its rows say nothing. Each step's last run is kept and its row says "Last ran on
  …" while it is still set as it was then.
- **A refused model never strands work.** A run whose tool refuses its model (Claude Code's structured
  `model_not_found`; another tool's error line, read as `lib/flowfailure.py` reads one) stops the card with the
  reason naming the tool, the model and what it is set for, and one button: Switch to the family's current model (the
  tool's replacement for it, else its moving name, else the tool's own default) and try again. It switches the setting
  the model came from: the step's own, else its group's (a Choice's `at`), so every step of the group moves with it. The
  stop goes once that step runs on anything else. A chat turn says the same and points at Settings. A review that did not finish
  because its tool refused its model says the same reason and has the same button in place of Try again (the stage
  keeps what was refused, `refused_run`; `failed_reviews` gives each such review `model`, by the one `refused_model`
  the card's stop reads; shared/failed.ts `failedSwitch`).
- **Nothing changes by itself.** A machine whose settings hold an exact id keeps it. Its row says once, quietly, when
  the tool now has another model for that family ("Claude Code now offers …"), with Switch to it.

The PR draft is written inside the build's final check (`finish`), so it is Planning and building's; the final check's
retest is too.

**Settings** (each machine's `machine.json`; the app's Settings page keeps every linked machine on This Mac's, section 34):

```json
{
  "agent_tools": ["claude", "codex"],
  "agents": {
    "default": {"runner": "claude", "model": "opus", "effort": "high"},
    "code_review": {"runner": "codex"},
    "writeups": {"runner": "claude", "model": "sonnet"},
    "plan_review": {"runner": "claude", "model": "fable"},
    "second_look": {"runner": "off"},
    "stages": {"review-writing": {"runner": "claude"}}
  },
  "gemini_model": "optional default for Gemini"
}
```

**The tools are what is set up.** The tools a machine uses are `agent_tools` when the person said (setup's first
question, or Set up), else the ones installed there (`set_up_here`: the tool's command on PATH, or its `FLOW_*_BIN`),
else Claude Code, whose first run then says it isn't installed. Set up means installed, never signed in: knowing a
sign-in takes a run of the tool, too slow for every step, and a sign-in that lapses must not quietly move a tool's
steps elsewhere or drop the second look; the step runs on it, stops on the sign-in, and the sign-in-again banner and
stop ask (`lib/flowsignin.py`, `SignInAgain`). Setup requires the sign-ins of the tools a step runs on, or of the ones
the person named (`signin_tools`): a third tool installed that nothing reaches (Gemini CLI beside Claude Code and
Codex) is offered, never required.

**One rule for what runs a step** (`resolve`; the module docstring says it once): what the step is set to, else what its
group is set to, else what Flow runs it on by itself (an `agents.stages` prefix, for power users, wins over all three).
What was chosen is what runs: a choice with no model is the tool's own default. The effort is its own choice, by the
same rule: a step set to a model with no effort takes the effort its group is set to, where its tool has that one.
- **Checks the work, unset,** is the first of Codex, Antigravity, Gemini CLI, Claude Code that is used and isn't the building one's
  tool, else that same tool (a second tool catches what the one that built it misses).
- **The second look** is always another model than the one that checks the code: its own setting, else another tool set
  up here (Claude, Codex, Antigravity, Gemini), since one provider's models share their blind spots; with one tool, another of its
  models by its moving name (`second_models`: Claude's Fable, or Opus where Fable already checks). Set to what already
  checks, it isn't another look, so what Flow would run by itself does. A tool that names no other model (Codex, Antigravity, Gemini CLI alone) has
  nothing to run it: its row and Settings' lane list say "Needs a second AI tool", with Set up under the presets
  (section 34); and a review lists those lanes as not run, with why (the stage's `skipped_code` "second_tool"), in its
  progress and in the terminal. Such a lane is owed nothing until another model is set up, then runs at the next review.
  **Off** is a choice too: bugs then get one look, said nowhere as something missing, and a lane of one's own set to run
  there runs on the main reviewer.
- Nothing picks a tool by its name, and nothing said about the plan review names a model.

An effort left out is the one Flow has for that step (`claude_models`, `codex_model`,
`codex_effort`, `codex_fix_effort`, `gemini_model`). Each review's record names the tool that ran it (its stage's
`ran_on`, in `flow status --json` and the review's progress, where a lane on another tool than the rest says which).
`flow models [--json]` and `flow models set '{"roles": {...}, "tools": [...]}'` read and change it; the app uses
GET/POST `/api/machine/models` (400 for an unknown step, an effort the tool doesn't take, or no tools).

**An older Flow on another machine** (API level below 33) has the seven roles. Settings gives it the same choice in the
roles it has (`shared/models.ts` wholeModels): a plan review and write-ups nobody set would follow the work there, so
they are sent as what they run on here; steps it doesn't know, and an off second look, are left out. One below level 34 doesn't know Antigravity: what is set to
it here is left to that machine there, its effort kept, and it isn't named among the tools.

**Other machines decide from their own tools.** Settings gives each linked machine This Mac's choices as set (what is
left to Flow goes as unset) and its tools only when This Mac's person named them, so with nothing chosen a server
with only Claude Code runs every check on Claude Code, whatever This Mac has. One This Mac set to a tool the server
lacks is not moved: the server's page lists "Checks the work · Codex isn't set up on build-box · Set up", and a run
there stops saying Codex isn't installed.

**Runners.** Each tool is an adapter (`lib/flowrunners.py` Runner: Claude, Codex, Antigravity, Gemini) that builds the command for
one run, turns its output into Claude-shaped events (what the app and the terminal already read), names the session
it started, says when the provider refused, and declares what it can do (CAPS: resume, fork, stream, guard, sandbox,
browser, chrome, images, terminal, web, read_only). To add one: subclass Runner (the module docstring lists the
fields and methods), add it to RUNNERS and TOOLS, its sign-in patterns to `lib/flowsignin.py`, a stand-in in
`tests/fake_agent.py`, and make it pass `tests/runners_test.py` RunnerContract (a NextRunner skeleton is there).
Claude's commands are byte-for-byte what they were; Codex's review command too.

**Capability fallback, never a refusal.** A step that needs what the chosen tool can't do runs on the primary tool if
it can, else Claude, and says so once per step: in the terminal, and as a `notice` event (`code: runner_fallback`,
provider-neutral, "One step ran on another of your tools", the tools named only in its `detail`), which the app no
longer shows since the card has no Activity tab (section 19). Today that is the interactive planning and test sessions in Terminal (only Claude holds one
Flow can return to). A conversation stays on the tool it started on (`agent-sessions.json` in the task folder), so
moving the work to another tool never breaks a resume. Once that tool is gone from the machine, the conversation
starts again on the one its step runs on now, told what was said and decided so far (`carry_over`, `told_before`;
`tool_gone_test`), and a step does the same. A session in a terminal needs Claude Code (`terminal_tool`): without it
Flow says so before anything is saved, with what runs the same step in the app.

**One tool is enough.** Whatever the one tool is, a whole build and a whole review run on it, and nothing reaches for
another (`one_tool_test` runs both with each tool as the only one on PATH, and fails on any run of another).

**Setup asks first.** On every machine, This Mac and any linked server alike, the checklist's first step after the
system's own is *AI tools: Which AI tools do you use?* (Claude Code, Codex, Antigravity), pre-checked with the ones
installed and signed in there (none: Claude Code and Codex). Doctor's `agents.chosen` item carries the tools' state
and the answer (`used`); it is answered once `agent_tools` is set, and a machine that already has Claude Code and Codex
counts as answered, so nobody already set up is sent back. **Gemini CLI is offered only where it is installed or already
used** (`offered`, app/src/shared/models.ts), here and in Settings and its lists of models: Google's accounts work in
Antigravity now, so nobody new is sent to Gemini CLI, and nobody who uses it loses it. The question makes no point of how many tools
(0.7.6: "With two or more, one checks what another built" read as something Flow needs, and it is not: one tool or
three, Flow works the same), and each
sign-in says what that tool does, from the item's `roles` (lib/flowrunners.py roles_by_tool: the groups and steps each
used tool runs once set up, by the rule above; app/src/shared/models.ts toolPart): "Codex checks every plan and change"
and "Claude Code plans, builds and gives every change a second look at bugs" with both and nothing set, "Codex plans,
builds and checks every plan and change" with Codex alone; a tool nothing reaches says nothing runs on it until it is picked in Settings. An older Flow without `roles` gets only the account
("Codex works with your OpenAI account"), never a claim about a mix the person didn't choose. Developer tools and the
sign-ins wait for the answer; only
the chosen tools' installs and sign-ins are required, the other tools' steps are not listed, and doctor never fails
for a tool not in use (installed but unused shows as fine; its sign-in, at most a warning). The boards' sign-in banner
and a card's stop cover every tool.

**Signing in to Gemini.** Gemini CLI has no sign-in command, so `lib/flowsignin.py` is one, run here and over SSH
alike: `gemini status`, `gemini key` and `gemini google [project]`. A personal Google account can't use Gemini CLI since
June 2026, so its step asks first (`GeminiKey`, views/Setup.tsx): an **API key**, asked of Google before it is kept and
refused in plain words when it isn't one (kept in Gemini's own place for it, readable by the person alone; given on
stdin, so it is on no command line and in no log), with a link to where Google gives one; or **a company's Google
account**, with its Google Cloud project where it has one, which opens Google's page and takes the code it shows. A
wrong code opens a new page and says so. The sign-in is read from the method Gemini would use and whether that method's
credential is there, and from what its runs print.

In the app, Google's page opens by itself once a tool asks for its code, and the code is pasted in the tool's own row or
step (`Login`). Antigravity goes straight there after its install, with *Use an API key instead* beside it and beside a
failure (`AntigravityKey`, which has the way back to Google); there is no project to give. A code is good for one try,
so a wrong one says so with Try again. The app runs it without a terminal, so the code isn't printed back into Details.

**Installing needs no administrator.** `scripts/setup-machine.sh` installs Codex and Gemini CLI with npm, into
`~/.local` where npm's own folder isn't the person's to write; Gemini needs Node 20, and an older one is said before
anything is installed. Antigravity needs no Node: Google's own installer puts `agy` in `~/.local/bin`, where Claude Code
is, run with a home folder of its own because it writes to every shell profile it finds, and the person's stay as they
are. A tool installed while the app is open is found at once, with no restart.

**AI tools in Settings** (`components/AiTools.tsx`). One row for each tool Flow offers, there or not, and what
is going on underneath in words: "Flow runs these on this Mac, with your own accounts." (0.7.6: nothing about how
many tools; each row already says what its tool does.) A row says what the tool does now, in the Models section's names ("Does the
work · Small jobs"), or what it needs, with one button that gets it ready right there: installed, signed in to, then
used (`ai-setup.ts`). Ticking one that isn't ready does the same. It goes on while another page shows, and Cancel stops it.
What Flow uses stays as it is until the tool is ready, so no step lands on a tool that can't run it yet; then it joins
the ones used. Unticking one moves its steps to the tools still used (`withoutTool`); the last one stays.

**Models in Settings.** The three groups, one field each, always saying what runs ("Claude Code · Opus"; a tool with no
model named is its own choice, "Codex (default)"), and the effort beside it. The field opens one list
(`components/Picker.tsx`): each tool's models by name, what a moving name stands for today under it, and a tick on what
runs, set or not. Nothing there is called Flow's pick: picking what a row runs on by itself is what puts it back
(`patchFor`), so what looks the same is the same. Typing narrows the list, and a name no tool offers can be tried on
each tool set up here. A tool that isn't set up says so there, with Set up.

**Effort** reads "Auto effort · high" while nobody set it, with what auto is today: the group's, or the one Flow has for
that step (none is passed where Flow has none, so the tool uses its own). It lists what the tool takes, and is empty
for one that takes none (Gemini CLI). Setting it leaves the model as it is, and the other way round.

*Change a single step*, closed until asked for, lists every step under its group with its own field and its effort. A
step that follows its group is quiet, and says what it runs on; one set on its own shows so, with "Same as Checks the
work" beside its name (and first in its list) to put it back, and the closed line counts them ("1 set on its own").
Only the second look can be Off.

Each change shows at once, with the steps that follow it (`withChoices`), and is saved behind it, one after the other;
one that wasn't saved goes back, with why under its row. It then goes to every other machine (section 34). Under a row,
only what matters for what was chosen there: what the tool can't do for those steps, a tool not set up, a newer model.
A machine's own page keeps an *AI tools* section: its tools' state, a line for each choice whose tool isn't set up there
("Small jobs · Codex isn't set up on mini · Set up", never again for the steps that follow it) and Choose models in
Settings. Provider and model names appear on these sections only; everywhere else stays provider-neutral.

**What the other tools can't do yet.** Codex: no Flow guard hook (it has hooks, but runs one only once the person has
approved it in Codex itself). Its own sandbox keeps Flow's records out of its reach (section 52; network on), and nothing
but its instructions keeps it from pushing, posting or switching the branch. No Terminal session Flow can come back to,
no Claude in Chrome. Antigravity: no fork, no Claude in Chrome, no Terminal session. Gemini: no guard and no sandbox
(edits run with `--approval-mode yolo`), so Flow's records are kept from it by its instructions alone; no fork (a fork continues the
session itself), no effort setting, no Terminal session.

**How Flow runs Antigravity** (`Antigravity.job`, `run_antigravity`). Google's `agy`, run as it is and signed in by
itself: Flow never touches its sign-in token. Like Gemini it takes MCP servers and hooks only from a folder, so Flow
starts it through a small process of its own, which gives it a folder made for that run and gone after it: the servers,
and Flow's guard as a hook on every call it or a helper of its makes (`hooks/guard.py --antigravity`; what the guard
can't read is refused). A step that writes keeps to the change's folders and the task folder, and never pushes, posts
or signs in. Its message goes on stdin; one longer than it takes (it cuts them without a word) goes in a file it is told to read.
An effort the model doesn't have becomes the nearest one it does.

**A review on it changes nothing, though it has no read-only mode** (its plan mode edits files). Two locks, each enough
alone, on every step that only reads (`locks_reviews`): Antigravity's own rules for that run, in place of whatever the
person allows it (commands that read, no writing, no skipping of permissions), and Flow's guard, which lets through the
tools that read, the MCP servers Flow gave it, and commands made only of reading ones (`READ_COMMANDS`, `READ_GIT`, no
flag that writes a file or starts a program), read as they are written (`as_written`): anything the shell would turn
into something else, a redirect, a variable, braces, a comment, is refused, and it tries again. One that says it took other rules is stopped before it does anything. So such a
review can't run a test to prove a point; it reads. Someone else's code never starts it: it starts in the run's own
folder and reads the code by path, because it runs the hooks and MCP servers of a folder it starts in or is given.

**Signing in to Antigravity** (`flowsignin.py antigravity status | key | google`), here and over SSH alike: Google's
page and the code it shows, given to `agy login`, with any Google account; or a Gemini API key, checked with Google and
kept in Flow's private folder for Flow's own runs (`antigravity-key`, readable by the person alone, passed in the run's
environment), so the person's own Antigravity stays as it is.

What was checked, with the published program and a stand-in for Google's side, not with a Google account: every way
above to run and stop it, both sign-ins, and 49 tries to change something in a step that only reads (edits, shell
writes, commits, a push, a script, a helper, commands that hide what they do), with the person's own settings allowing everything: none did.

**How Flow runs Gemini** (`Gemini.job`, `run_gemini`). It has no flags for MCP servers, a folder it doesn't trust, or
its last message in a file, so Flow starts it through a small process of its own that does those. The settings of one
run (the person's own, with Flow's servers added, and what changes files off for a read-only run) go in a home folder
made for that run (`GEMINI_CLI_HOME`), never in the person's. On someone else's code it starts in an empty folder of
Flow's and is given the code as a folder to read, because Gemini takes settings, hooks, MCP servers and `.env` from the
folder it starts in. Its commands, resume, read-only runs, stop and both sign-ins were checked with the published
package against a stand-in for Google's side, not with a Google account.

Code: `lib/flowrunners.py` (groups and steps, resolution, adapters, the Models view), `lib/flowmodels.py` (what the tools offer,
the check, what ran, a refused model), `bin/flow` (`start_agent`, `choose_runner`, `note_fallback`, `note_models`,
`model_stop_view`, `flow models`), `lib/flowops.py` (`check_agents_chosen`, tools in use), `lib/flowsignin.py` (Antigravity, Gemini), `hooks/guard.py` (`--antigravity`),
`lib/flowinbox.py` (the glance), `lib/flowapi.py`; app `shared/models.ts`, `components/Models.tsx`, `shared/setup.ts`
(`agents`, `antigravity`, `gemini` steps), `views/Setup.tsx` (AgentsStep, AntigravityStep), `main/setup.ts`/`setup-remote.ts`
(`flow models set`, `signInGoogle`),
`shared/signins.ts`. Demo: `main/fixtures-models.ts` from `fixtures/models.json`
(the engine's own answer). Tests: `tests/runners_test.py`, `tests/models_test.py`, `tests/run.py agents_test` and
`model_stop_test`, `lanes_run_test` (the second look with no other model, one tool, two, and off), `tests/lanes_test.py` (`runs_on`),
`app/tests/unit/models.test.ts`, `progress.test.ts` (a lane not run),
`setup.test.ts`, `app/tests/e2e/settings.spec.mts` (docs/ux/models-*.png, ai-tools-*.png), `setup.spec.mts` (the AI
tools step), `setup-antigravity.spec.mts`, `setup-gemini.spec.mts`, and `app/tests/live/ai-tools-live.spec.mts`: the built app with the real engine
and setup script, from no tool to three set up in Settings, and what each pick puts on the tool's command line.

## 34. Settings, and review lanes

Not every team weighs every review lane the same: a hackathon project may not care about maintainability. So the
review is tunable, and since it is the same configuration everywhere, it lives in Settings.

**Settings** is a page of its own at the foot of the sidebar, under Machines (⌘, opens it, as in any Mac app; ⌘K
lists it). It holds what is the same on every machine: Models (section 33), Review lanes and Testing (whether Flow sets
up a blocked test by itself, section 19; given to a newly answering machine only when turned off, and skipped by a
Flow too old to have it). Notifications alone are this computer's own (section 48), and that section's head says so. The
page's line says the rest is everywhere: "The
same on every machine. Changes save at once and apply to This Mac and mini." Each change saves on This Mac and then
goes to each other linked machine that answers (Models as the whole setting, `wholeModels`; lanes as `{"replace":
stored}`); a machine that didn't take it is one line with Try again. A machine that answers for the first time in a
session (newly linked, or back from sleep) gets This Mac's setting without anyone opening Settings
(`useSettingsEverywhere`). Machine pages keep only what is about the machine: its checks, its AI tools, its storage (with whether Docker's build
cache is trimmed there), what runs there.
**Less on screen at first** (0.5.9): what most people never need on first open waits behind one closed row, the same
`DisclosureRow` everywhere: the review lanes one by one (the presets are what shows) and Troubleshooting. Models,
Testing (one setting, its line saying what it does) and About Flow (one row) stay as they are, and nothing behind a row
is disabled or out of reach: one click opens it.

**Review lanes** are Flow's review stages: Bugs, Bugs (second look), Simplicity, Security, Impact, Robustness,
Conventions, Maintainability, Usability, Integrations, Writing, Across repositories (`lib/flowlanes.py` BUILTIN, each
with a line saying what it looks at). Three presets: *Thorough* (all of them), *Standard* (bugs both ways, simplicity,
security, impact, robustness, across repositories) and *Quick* (the bug review alone). **Standard is the default**
(`DEFAULT_PRESET`, the one place it is said): what runs for a person who never chose, and for a setting that names no
lane that exists. Choosing Standard for every repository is kept as nothing set; Thorough is kept as chosen. (Until
0.5.9 nothing set meant Thorough, and choosing Thorough for every repository was kept as nothing set, so a machine
where nobody chose, or where Thorough was chosen for every repository, runs Standard from 0.5.9 on; a repository's own
choice stays as it was.) The engine's own tests run every lane: the shared test settings (`tests/fixtures/config.json`)
choose Thorough.

The section shows presets first and the lanes on demand, so it is three rows on first open: For [Every repository |
each repository from the cards, by owner/name or folder name] with what that choice is ("Standard, unless a repository
has its own"); the presets as a segmented control with the chosen one's line; and **Choose lanes one by one · 7 of 12
on**, closed. Opened, it lists every lane with a checkbox (the last one on can't be turned off), lanes of one's own
among them, then Add a lane. A choice that is no preset (lanes picked one by one) is never hidden behind a preset's
name: the control shows a fourth choice, **Custom**, selected, its line says "6 lanes, picked one by one.", and the
lanes open by themselves until the person opens or closes them; Custom saves nothing (clicking it only opens the
lanes), and picking a preset from it works as any preset does; `flow lanes` says the same ("Custom: Bugs, Security").
Lanes of one's own on top of a preset still count as that preset ("Quick, plus Rate limits"). A repository follows every repository's choice until something is changed for
it; Follow every repository's puts it back. The disclosure is the one panel row the app uses for "less on screen at
first" (`DisclosureRow`, components/MachinePage.tsx: a machine's "Everything else is fine · Show all" is the same
row). **A lane of one's own** is a name and what to look for, in plain words (at
most 12; 40 and 1000 characters); it runs as a review stage `review-lane-<id>` with the bug review's prompt plus what
to look for, its findings' IDs `LNA`, `LNB`… (hidden like every engine ID), and shows as "Rate limits review" in a
card's steps. It is turned on where it was added; Edit keeps its stage; Remove takes it out of every choice and off the
page, but it is kept out of sight (`removed`) so the reviews that ran it still know it, and its stage and prefix are
never given to another (adding it again makes a new one).

**Where a lane runs** (`runs_on`). Every lane runs on the main reviewer, what checks the work (section 33), except Bugs,
second look, which runs on the second look's model. A lane of one's own picks: *Main reviewer* (the default, "On Codex, with
Flow's own lanes") or *Second look* ("Another model than the main reviewer's: Claude Code"), kept as `runs_on:
"second"` on the lane (only that is stored; anything else is refused). Each lane on the second look says so under its
line ("Runs on the second look: Claude Code"). With the second look off, it says so. Where there is no other model to look
with (section 33), that line reads "Needs a second AI tool: a review skips it until one is set up", in words, never a disabled checkbox: it can stay on,
and a review lists it as not run, with why. The lanes one by one are closed at first, so the same is said under the
presets for the lanes the choice runs there, with the section's one Set up ("Bugs, second look needs a second AI tool:
a review skips it until one is set up · Set up Claude Code"; with more, "… and 1 more lane need …"; `shared/lanes.ts`
`onSecondLook`, `skippedHere`): a person with only Codex on Standard sees that a lane of it won't run here without
opening anything, and with the lanes open there is still one Set up, not one per lane. A choice that runs none there
(Quick) says nothing. Set up gets the tool ready in the AI tools section (section 33).

**When it applies.** From the next review on, and never to one already done: a review card keeps the lanes it ran
(`selected`), a build the ones its first review ran (`lanes`; one reviewed before lanes existed ran every built-in
lane), so changing Settings never reopens a finished card. Editing what a lane looks for doesn't make a review that ran
it stale either. Turning the simplicity gate off skips it on builds too. A repository's choice applies by owner/name,
or by name where one side is known only by its folder, never to another owner's repository of the same name. Machines
answering for the first time get only what This Mac has set, so a Mac with nothing chosen never wipes a server's.
`flow review --light` stays as it was. Kept in `machine.json` `review_lanes` = `{default, repos, custom}`; `flow lanes
[--json] [--repo R]` and `flow lanes set '{...}'` read and change it; the app uses GET/POST `/api/machine/lanes`.

Code: `lib/flowlanes.py`, `bin/flow` (`configured_lanes`, `CUSTOM_LANES`, `cmd_lanes`), `lib/flowapi.py`; app
`shared/lanes.ts`, `views/Settings.tsx`, `views/settings-open.ts`, `components/Models.tsx` (toolsOnly),
`settings-data.ts` (what Settings shows, held for the session: section 42), demo
`main/fixtures-lanes.ts` from `fixtures/lanes.json` (the engine's `view()` with nothing set, which is also where the demo
reads what runs when nobody chose). Tests: `tests/lanes_test.py`, `tests/run.py lanes_run_test`,
`app/tests/unit/lanes.test.ts`, `app/tests/e2e/settings.spec.mts` (docs/ux/lanes-*.png).

**Troubleshooting** sits between Review lanes and About Flow, for when something goes wrong and the person wants
Flow's developer to look. Most people never need it, so it is one row until asked for, *Logs for Flow's developer ·
Save logs for support, Copy diagnostics, Logs folder* (the same `DisclosureRow` as the lanes), which opens to three
rows. *Save logs for support* (Save logs…) opens a save dialog in Downloads named
`flow-logs-<date>.zip` straight away, with no list first (the zip's own README.txt says what it holds); once saved,
the row says so with Show in Finder. *Copy diagnostics* puts the versions and the failing checks on the clipboard as text to paste in a
message. *Logs folder* opens the app's own log folder (`main.log`, ~/Library/Logs/Flow). Both come from `flow
support-bundle` (REFERENCE.md), run by the main process on This Mac's engine, not through the service, so they work
when the service is what is broken. The privacy rule: the bundle holds only Flow's own records and nothing of the
person's. It is built from an allowlist of fields (`lib/flowsupport.py`), and every text is scrubbed once more: the
home folder becomes `~`, other paths `<path>` (Flow's files keep `bin/flow:1234`), tokens, emails, URLs and hosts are
replaced, and each card, repository and machine is card-1, repo-1, machine-1 throughout. Other machines' logs are not
gathered. The app's log takes failed calls and each setup step's result (`main/crash.ts` `setupLine`) for it.

Code: `lib/flowsupport.py`, `bin/flow` (`cmd_support_bundle`); app `shared/support.ts`,
`components/Troubleshooting.tsx`, `main/index.ts` (`support-*`), demo `fixtures/support/`. Tests:
`tests/support_test.py`, `app/tests/unit/support.test.ts`, `app/tests/e2e/support.spec.mts`.

## 35. Updates

**An update never makes work stale.** People update Flow often, so nothing Flow produced is tied to the version of Flow that produced it: a review, its findings, their confirmations, the decisions on them and the proposals for reviewers' comments are kept per the code, the plan and the repository's own notes, never per Flow's skills or rules (bin/flow `notes_hash`, `same_inputs`, `confirmation_cache`, `kept_version`). Work an earlier Flow recorded under its skill-keyed names is still found. The next review, after the code changes, simply uses the newer skills.

Flow updates itself from the public repository's GitHub Releases (`sheensantoscapadngan/flow-client`), quietly.

- **Who checks.** Only a packaged Flow signed with a Developer ID: Squirrel.Mac installs an update only when it is
  signed by the same team. Development builds, unsigned `npm run package` builds and test runs never check; Settings
  says "This copy of Flow doesn't update itself." On Linux the AppImage checks (electron-updater replaces the file,
  from `latest-linux.yml`, or `latest-linux-arm64.yml` on arm64); a `.deb` or `.rpm` is updated the way it was
  installed.
- **When.** Ten seconds after launch, then every four hours, and on Check now. A newer version downloads in the
  background with no prompt. When it is ready, the bar under the top bar says "A new version of Flow is ready." with
  Restart, in the same style as "Flow was updated" (an app replaced on disk). Restart installs it and opens the new
  version. Quitting normally installs it on the way out (`autoInstallOnAppQuit`); Squirrel.Mac stages the download a
  few seconds after it finishes, so a quit in those seconds leaves the install to the next quit.
- **Never by itself.** Nothing restarts Flow without the person, so an update never cuts a running card short. Cards
  run in Flow's service, not in the app, and keep running through a restart.
- **Failures stay quiet.** A failed check is a line in `main.log` and another try at the next check; Settings says
  "Couldn't check. Flow tries again later." No dialog. A version that is ready stays ready through later checks.
- **Nothing else goes out.** No telemetry: the updater asks only GitHub for the latest release's `latest-mac.yml`
  and downloads the zip for this Mac's architecture.
- **Settings, About Flow.** One row at the foot of Settings: "Flow 0.1.0", then "Up to date", "Checking…",
  "Downloading version 0.1.1…" or "Version 0.1.1 is ready" with Restart, and Check now.
- **The engine follows.** A new version carries its engine at its own commit, which the app copies to
  `engine/<commit>` on its first launch (section 9, step 1); `flow home` restarts on the new code because its version
  differs. Linked machines then run an older Flow than This Mac, and flow home updates each by itself once nothing
  runs there (section 13, "Every machine on this Mac's Flow"): `flow machine update` clones that commit from the public
  repository, which the release records as the engine's origin.

**Publishing** is the owner's step: bump `version` in `app/package.json`, commit, push to `flow-client`, then `npm run
release` ([app/README.md](../README.md#release-it)). It refuses a dirty tree, a version whose tag or release exists,
and a commit that is not on GitHub yet; builds both arches signed, notarized and stapled; and uploads the zips, their
blockmaps, `latest-mac.yml` and a disk image per arch through `gh` as a draft, published once every file is there.
`--dry-run` builds and prints what it would publish.

Code: `main/autoupdate.ts` (schedule, electron-updater, the tests' stand-in), `shared/update.ts` (the state and its
words), `components/Update.tsx` (the About Flow row; the bar is in `App.tsx`), `scripts/release.mjs`,
`electron-builder.yml` (`zip` target, `publish`). Tests: `tests/unit/autoupdate.test.ts`,
`tests/e2e/autoupdate.spec.mts` (with `FLOW_APP_UPDATE_FAKE`), and the local update test in
[app/README.md](../README.md#test-an-update-locally).

## 36. Up to date with main

A change's branch falls behind its base while it is built and reviewed. Bringing main in is Flow's step, not the
person's: they never run git, and they never see a conflict marker.

**The base is the branch the change was made on** ("main" below stands for it). It is kept on the card as the card is
made: state.json's `base` ({ref, commit}: the branch, and the commit where the change last met it), and on each linked
repository's link (`base_ref`, `base_commit`). Everything that asks which branch a change is compared with, updated
from or opened into asks one function (`lib/flowbase.py of`, through bin/flow `own_base` and `linked_ref`), which
answers with the first of these that is there:
1. the base of the pull request a review is about; for the update line, the base GitHub has for the change's own PR;
2. the one kept on the card;
3. the repository's `base_branches`, where the person set them (its own repo.json, or shared settings that say
   something else than Flow's own `origin/main`, `main`);
4. the remote's default branch, then `main` or `master`.

New change with no base picked starts from 3 and 4 as well. A card from before bases were kept has none: between 3 and
4 it takes the branch Flow made its worktree from, read from git's log of the branch ("branch: Created from
origin/release/4.2"), then `origin/main` or `main` as it always did, so nothing that worked changes. That log line is
trusted only in a worktree Flow made, where it is the base the person picked; `branch.<name>.merge` is not used, since
a push points it at the branch itself. For a branch that was on GitHub before its worktree was made, the log names the
branch's own copy there; that is never its base, and the next in line is taken. `tests/unit_test.py
base_one_place_test` fails when anything else reads `base_branches`.

**A base that is gone** (deleted or renamed on the remote) never stops the status. The change is measured from the
commit kept beside it, the card's `base` row says `base_gone` with the reason in `gone`, and what needs the branch
itself says so and does nothing: opening the pull request asks the remote before it pushes, and an update stops before
it merges. A branch this checkout only never fetched is fetched instead. Naming another in the repository's
`base_branches` puts it in its place. When the PR was moved to another base on GitHub, bringing that one in makes it the
card's base (`update_kept_base`); Undo puts the earlier one back.

**The line.** A quiet line in the change's head row, by the PR, says where the branch stands against its base:
"Up to date with main", "3 commits behind main · Update", or "Conflicts with main · Resolve". A change across
repositories names the ones behind ("2 commits behind main in sdk"). It is hidden while the plan is written and once
the change has ended. The line reads what was last fetched: the service fetches each repository's base in the
background on the PR lookup's quiet cadence (every five minutes, once per repository however many cards share it), and
`flow status --json` never goes online. Whether merging would conflict comes from `git merge-tree --write-tree`
against the work as it is, uncommitted work included, so the worktree and its index are never touched. GitHub's own
word (a PR that is behind, or dirty) counts too, until the next fetch. While the PR conflicts with main, the Next panel
in review offers Resolve the conflicts before Open the pull request.

**Update or Resolve** runs `flow update-base` like any other run: the line says "Bringing in main…", the Next panel
shows its steps (bring in the base branch, resolve the conflicts, check the merge), and Stop puts the branch back. The
card reads the same by a rebase: git detaches HEAD while it replays the branch, and the worktree is still that
branch's (`branch_of`), so its status never fails while the conflicts are resolved. It
merges by default, so the PR's history and its review threads stay as they are; a repository whose settings say
`"update_base": "rebase"` is rebased instead. A clean merge is checked for what it broke (section 22's merge check) and
pushed to the PR by itself; the line then says "Up to date with main". Without a PR, nothing goes anywhere.

**Conflicts** are resolved by Flow, told what the change is for (the plan, its behaviours and its
decisions) and what main did to each file, and which side no longer has it. It judges each file by what both sides
intend (0.5.6): never drop main's change silently, and never delete the person's work in a file both sides still
have. A file main deleted that the change edited has no fixed answer: where main moved or replaced it, the change's
edits go to the new place; where main removed the feature, the file is deleted when the change's behaviour lives
elsewhere or no longer applies; otherwise it is kept. Every file the resolution deleted, and anything the agent is
unsure of, is in the report's `look_at` with its reason, and the person reads those first. A resolution Flow takes is
committed and checked, then waits: "Flow resolved 2 conflicts with main · Review", and the same as a note in the Next
panel that does not hold the card, which says what Flow deleted ("Flow deleted 1 file").

**Review** opens a sheet. What Flow deleted or marked comes first ("Flow deleted 1 file. Read this first."), each
with its reason; then each file it resolved, in three short lines: what the change did, what main did, what was kept
(for a deleted file, why). The code is behind Details. **Push** sends it to the pull request (Keep it, with no PR
yet); **Undo** asks once, then resets the branch to where it was before the update. A branch that moved on since (a
commit, a push from elsewhere) offers neither. What the merge check found is in Decisions, as for any merge.

**An update that stops keeps its work** (0.5.6). Every way an update ends short of its merge goes through one place
(`update_stopped`, `lib/flowupdate.py stop`): a resolution that left conflict markers, one that deleted a file both
sides still have or deleted one with no reason given, an agent that failed, Stop, Flow quitting part-way. The branch
goes back as it was, and what the update had done is kept as a commit on no branch (`refs/flow/update/<branch>`): for
a merge, the merge commit it would have made; for a rebase, the stopped commit replayed with its resolution on the
commits replayed so far. The line says once why it stopped, with **See what Flow resolved**, which opens the same
sheet: the reason, what was deleted or marked, each file's three lines. **Use it** is offered when the kept work is
all there (only one of Flow's own rules stopped it, no conflict marker is left, and the branch is where the update
began): it puts the kept commit on the branch (a merge fast-forwards to it; a rebase replays the rest of the branch on
it), checks it, and it waits for Push like any update Flow resolved. **Discard** asks once and forgets the kept
commit; **Resolve again** starts over, and the kept work is replaced only once the new update has merged or kept
work of its own (one that could not even fetch the base leaves it as it was). Kept work that can be used is also a
note in the Next panel ("The update from main stopped"); work that is not all there is shown to read, and says why it
can't be used. Resolve stays one click away throughout.

**A merge or rebase begun by hand** is carried on from, never started over: when the worktree already has a merge or
rebase of its base open, the update starts from that state. What the person resolved and staged stays as it is, the
agent resolves only the files still unmerged (and is told a file with no marker left was resolved by hand), and Undo
goes back to before their merge. An update that stops there leaves their merge open: Flow aborts only what it began.
A merge of something other than the base is left alone, and said.

**From the chat.** "Update this against main", "fix the conflicts with main" or "rebase on main" is the person asking
for Flow's step: the chat offers "Bring this change up to date with main?" with Update and Not now (draft kind
`update_base`, quoting their words), and Update runs the same command. The wording is the intent; Flow still merges
unless the repository's settings say rebase.

**While the last update waits for the person** (0.4.3), asking for another never shows a refusal: the chat's offer
reads "The last update from main is waiting for you", what Flow did, and **Push it** (Keep it, with no PR yet) and
**Undo it** in place of Update (shared/base.ts `updateWaiting`); Undo asks once, then Update is offered again in the
same place. `flow update-base` in the terminal answers with the reason `ask.update_waiting` and both commands to run
(`flow update-base --push`, `flow update-base --undo`). Shot: `docs/ux/update-base-chat-waiting-*.png`.

Code: `lib/flowbase.py` (which branch the base is), `lib/flowupdate.py` (fetch, compare, merge or rebase, `in_progress` and `carry_on`, `stop`/`take`/`drop` for
kept work, push, undo, the status's `base`), `bin/flow` (`cmd_update_base`, `update_one`, `resolve_conflicts`,
`update_attempt` and `update_stopped`, `update_settle`, `update_base_accept`, `base_update_stop`), `lib/flowapi.py`
(actions `update-base`, `update-base-push`, `update-base-undo`, `update-base-accept`; `base_fetch_later`),
`skills/implement-plan` (mode resolve-conflicts),
`skills/draft-record` (`update_base`); app `shared/base.ts`, `components/BaseUpdate.tsx`, `components/ChatPlan.tsx`
(UpdateBaseCard), demo `main/fixtures-base.ts` (`FLOW_APP_DEMO_BASE`). Tests: `tests/run.py update_base_test`,
`update_base_kept_test` (a file the base deleted, the guard, kept work used and discarded, a merge or rebase begun by
hand, both methods) and `update_base_multi_test`, `tests/base_test.py` (a master repository, another base picked, an
older card, a base that is gone or moved, several repositories), `tests/draft_test.py`, `app/tests/unit/base.test.ts`,
`app/tests/e2e/update-base.spec.mts` and `update-base-kept.spec.mts`. Shots, light and dark:
`docs/ux/update-base-behind-*.png` and `update-base-conflicts-*.png` (the line), `update-base-resolved-*.png` (the
sheet, Details open), `update-base-removed-*.png` (a deleted file listed first), `update-base-stopped-*.png` (an
update that stopped, its work kept), `update-base-chat-*.png` (the chat's offer).

## 37. Chats: more than one, and before there is a card

A conversation is a chat, and there can be many. The engine's side (sessions, titles, locks, the brief) is section 38;
this section is the app's.

**More than one chat on a card.** Chats are just chats: there is no "Main" (0.4.3, shared/chats.ts `cardStrip`). Over
the Chat tab sits a quiet row: the open chats by their titles, **New chat**, and **Closed (n)**.
- **Plan** is a chat while the plan is written or reopened to change (the plan's conversation, with its "Plan
  approved" and "Changing the plan" dividers, shared/timeline.ts `planTimeline`). Once the plan is approved it moves
  under Closed, still readable, with no box: "The plan is approved, so this chat is closed. To change what's built,
  use Change what's built above."
- **The person's chats** are each their own session `chat:<id>` (`/api/tasks/<t>/chats/<id>`), drawn by the same
  `Chat` component: the same box, attachments, queue, streaming and Stop, and the same proposals after a turn
  (draft-record with `session: "chat:<id>"`, including a plan change, a line for the PR and bringing the branch up to
  date). The empty state says what it may do where the card is: while the plan is open it answers questions and
  leaves the plan to the Plan chat; after approval on a build card it can change the code; on a review it reads and
  answers and changes nothing. **Every chat that may edit has Done discussing** just above its box, which checks its
  edits with the rest (`POST .../chats/<id>/done`); the status's `edits` on a chat says whether it changed anything,
  and a chat that never did shows no Done discussing. A second editing turn on the same card is refused by the
  engine ("another chat on this change is working") and shows as the turn's failure.
- **No chat open** shows an empty box ("Ask about the change, or say what should change. Sending starts a chat."):
  the message shows at once as sent, the chat is made, and the message goes to it (Chat.tsx `sendFromDraft`; on a
  failure the words come back into the box). Something sent to the change's chat from elsewhere (Walk me through it,
  Prove it) starts a chat the same way; an answer to a plan question goes to the Plan chat.
- **What Flow did** is not a chat. Flow's own turns in the discussion (fixing what the reviews found, a fix from a
  finding, and the checks of those fixes) open read-only in a sheet from the Next panel's line ("Flow made the fixes
  · they check out · What Flow did ›"), from ⋯ and from ⌘K (Card.tsx, shared/chats.ts `flowsOwnTurn`,
  `flowRoundLine`). A card with none shows no line and no menu item.
- **Earlier discussion.** On a card from before 0.4.3, what the person typed in the old main chat (the discussion's
  other turns, `personsTurn`) is under Closed as "Earlier discussion", readable, with no box.
- **On a review**, the first chat is the review's own conversation (`discuss`), titled by its first message like any
  other, and the person's other chats sit beside it.
- **Every chat closes alike.** On an unfinished card every open chat, whichever it is (one of the person's, Plan while
  the plan is open, a review's own chat), has × on its chip (on hover, and always on the chat shown) and ⋯ › Close
  (shared/chats.ts `chatActions`). The chip moves under Closed at once; a close that fails comes back with the reason
  and Try again. Closed is set aside, never deleted: the conversation stays as it was and reopens from Closed
  (**Reopen**), and anything that talks to it opens it again: a message sent to Plan (an answer to a plan question)
  or to the review's own chat (Ask about this, a step's walk), and the plan reopened to change. The engine keeps it
  (section 38). What is under Closed only to read (Plan once approved, Earlier discussion) says **Read**; a finished
  card's chats are read, and none closes. With every chat closed the tab is the box alone, a review's too ("Ask about
  the pull request. Sending starts a chat."); what is typed there goes along to the chat opened or made next.
The title comes from the first message (status `chats`). A chat of the person's own can be renamed in place:
double-click the chip, or ⋯ › Rename. The chat you were on is remembered per card (`flow.chat.<card>` in localStorage,
read and written inside try/catch). An engine without chats gives the status no `chats`; then the row is not shown and
the card's one conversation is its
chat. A card's chats can use the card's running app in Flow's browser when asked, shown live in the card's pane
(section 16, "A chat drives the browser"); a repository chat has no app and no browser.

**Chat, beside Build and Review.** The sidebar reads Build, Review, Chat: the boards keep ⌘1 and ⌘2 as they always
had, and ⌘3 opens Chat, so the shortcuts read top to bottom. The page lists the chats on the left (title,
repositories, when it was last said, and "Building: …" once it made a card; closed ones fold under Closed) and the open
chat on the right, with its repositories and the changes it started in its header. The list is as wide as the person
drags it (section 10, "Columns"), and **Hide chats** in the page's own header, right after its title, gives the open
chat its room; the button stays in its place and says **Show chats** then, and ⌘K has both. Hidden or not is kept across
restarts (`flow.chats.hidden`). However wide the list is, a chat keeps 440 px where the window has them, with its name
cut short before any button, and its chips on lines of their own (`columns.spec.mts`; `docs/ux/columns-chats-widest-*.png`,
`columns-chats-hidden-*.png`). **New chat** (⌘N on this page, and
⌘K) asks for one to three repositories with New change's picker, the one used last already chosen, and opens the chat
with the cursor in the box. Its empty state says what it is for: "Talk through an idea, ask how something works, or
explore before you build. When you know what to build, Flow turns this into a change."

**From chat to change.** After a turn whose stream carries a `proposal` line, or whenever the chat keeps one, the box
has "Ready to build: <title>" with **Build this** and **Not yet** (POST …/proposal/dismiss). **Build this** is also in
the chat's header at any time; with nothing proposed it asks for the brief now (POST …/brief). Either opens a small
sheet with the title and notes, editable, and the base branch (the default first). **Start building** (POST …/build)
shows New change's own progress page (the clone, the branch, the first planning turn) and opens the card in Build on
its chat. Back in Chat, the chat says "Building: <title>", which opens the card; it stays open for more talk and can
start more than one card. A proposal already in the transcript when the chat opens is the chat's to say (answered
since, or built), so a built idea is not offered again. That is the whole of it on a Flow that keeps one proposal;
one that keeps a list of changes is the next paragraph, and a chat with one change looks the same on both.

**Several changes from one chat.** A conversation often settles more than one thing to build. Flow keeps them on the
chat as a list of changes (`changes`; section 38 has the engine's side), and the app shows what the list says. Every
shape the engine sends or takes for it is read in one module, `shared/chatchanges.ts`; a guard test keeps the
stream's line names out of every other file.

- *One change is the prompt it always was*: "Ready to build: <title>", Not yet, Build this, and the same sheet. Its
  start replaces the prompt with "Starting: <title>", then "Building: <title>", a link to the card, which is there
  as soon as the card exists, while planning still runs. A lone change that waits says what for in place of "Ready
  to build" ("After the export: <title>"): a change that waits never says it is ready.
- *Several are rows above the message box*, in the chat's order: the title, one line on what it does, what it waits
  for when it waits ("After the export"), and its own **Build this** and **Not yet**. A waiting change can be
  started like any other; the order is shown, never enforced. The list's first line counts what is still to build
  ("3 changes to build") and has **Build all that can start now**, which takes the ready ones to the sheet and leaves
  out the ones that wait. A long list scrolls in place, inside a height bound to the window's so the conversation
  above it keeps about two fifths of the window however many rows there are (seven or twelve, at 1134x720 and at
  980x640), with the last answer and the box in view; it folds to that one line; folded or not is the person's and
  is kept per chat (`flow.chat.changes.folded.<id>`). With only started rows left the line names the newest and how
  many more. The line also says when a change didn't start ("· 1 didn't start"), so neither a fold nor a scrolled
  list hides a failure.
- *The sheet takes one change or several.* Each has its title and notes, editable, and can be left out (it stays in
  the chat). In a chat about more than one repository each change shows the repositories it covers, which the person
  can correct, and the sheet has one base branch picker for each repository its changes cover, filled with the branch
  the chat read there; a pick holds for every change that covers that repository. A chat with no repository asks
  where once, for all of them. Start is off only while a title is empty. **Start N changes** sends one request with
  every picked change (POST …/build `{changes, bases}`), so the starts go on in Flow whatever the window does. The
  changes scroll inside the sheet; its base branch, Cancel and Start stay in view however many there are. The sheet
  keeps the keyboard (Tab goes round inside it, `ui/sheet-focus.ts`), and closing it puts focus back on the button
  that opened it.
- *Starting one change opens its card* in Build, as before. *Starting several leaves the person in the chat*: each
  row says Starting in the same frame as the click, then becomes "Building: <title>", which opens the card. A change
  that got no card is offered again with why on its own row ("acme/api is no longer on this machine.", in the chat's
  own words, never capitalised: they often begin with a repository's name) and **Try again** beside Build this,
  while the others go on. A lone start that makes no card brings the person back to the chat, where that row is,
  never to a page that can only say it failed. The reason is announced when it appears, not each time the chat is
  opened. The row's Starting, its link and its reason are the chat's to say, so they are the same after leaving,
  coming back and a reload; the window only shows its own clicks ahead of the chat's word until the chat says the
  same (`renderer/src/chatChanges.ts`: Starting, the card its start's stream named, Not yet, started rows put away
  on send, why a start made no card), and never lets go of one because a list read a moment too early still says
  the change is offered: a row never goes back to Build this between its start and its link. A request that never
  reached Flow (the machine could not be reached, or Flow refused it whole) is kept nowhere, so its rows go back to
  Build this with the reason from the request.
- ***Try again* sends the same start again.** After a start Flow took, the change keeps its words, its repositories
  and the base branches that start named (section 38), so the row's Try again names no bases and Flow starts from
  the ones the person picked, after a reload too. After a start that never reached Flow, the window keeps what the
  sheet sent (the edited title and notes, the repositories, the bases) beside the reason, and Try again sends
  exactly that.
- *A change already started, or starting, from another window* makes nothing and is said once ("… has already
  started."). One that has its card opens that card, and its row links to it; one that is still starting leaves the
  person in the chat with its row saying Starting until the chat links it.
- *"Start 1 and 2"* in a message opens the sheet with those changes filled in, and nothing starts until the click.
  It opens only from the answer's own line as it arrives (`changes` with `asked`), while that chat is on screen with
  no other dialog open: never on another page, on coming back, or after a reload.
- ***Build this* at the top** offers the ready changes; with none ready the waiting ones; with none waiting the ones
  set aside; with none of those Flow writes a draft from the conversation (POST …/brief `{changes: true}`), which it
  keeps and rewrites as the talk goes on. When everything the chat settled has started and nothing was said since,
  the sheet says so and links to the cards, and starts nothing; a change whose card is still being made is named
  there as "Starting: <title>". The button is never off because Flow is answering: clicked then, the sheet opens at
  once, says "Flow is still answering. It writes what to build when its answer ends." with Cancel, and asks Flow
  when the answer has ended. A draft Flow could not write leaves a title and notes to fill in by hand, started as
  words of the person's own (the old request).
- *Started rows stay* while another change is offered or starting, then go at the person's next message (the app
  hides them as the message is sent; the engine's `row` says the same on the next read). The links at the top of the
  chat stay. The list of chats says "Building: <newest title>", and "and 2 more" for three; in a narrow list the
  title is cut, never "and 2 more".
- *Not yet* sets one change aside at once; the others stay. It comes back when the talk asks for it.
- *An older Flow* is told by its answer: a chat with no `changes`. Its one `proposal` is shown as a list of one and
  started with the old request (`{title, notes, base?}`), set aside with the old route. Its sheet offers only what
  that request carries: one base branch, the first repository's, and no repositories to turn off.
- *On another machine* the cards a chat's changes name are keyed as that machine's (`homes.ts`), on the chat, in what
  Build this at the top answers and in the start's stream, so a row's link opens the card there.

The demo plays all of it with FLOW_APP_DEMO_CHANGES=1 (`main/fixtures-chats.ts`: chats with three, seven and twelve
changes, two across two repositories, two that wait, two with no repository, one whose start Flow stopped), and a
spec can hold a start back or break it (`chatDemo`). Tests: `app/tests/unit/chatchanges.test.ts`,
`chats-service.test.ts`, `chats-machines.test.ts`, `sheet-focus.test.ts`, `app/tests/e2e/chat-changes.spec.mts`, and,
with the app on the real engine and its stand-in agents (two windows, the service ended mid-start, an engine from
before the list), `app/tests/live/chat-changes-live.spec.mts`. Shots, light and dark: `docs/ux/chat-changes-*.png`.

**Another branch.** Beside each repository in New chat (and in Add a repository) is a branch picker, there from the
start (quiet until a repository is picked). It shows what Flow last knew at once and holds still while GitHub answers
(section 14, "Shown from what is known"). Left alone it
reads the checkout as it is, and says so: the branch the checkout is on, tagged "default" or "checked out". Its list
(`GET /api/chats/branches`) has the checkout's own branches and origin's, the default first, then the most recently
committed, each with where it is ("on GitHub", "on this Mac only", "here and on GitHub") and when it last changed;
typing narrows it, arrows and Enter pick, and a branch name nobody listed is offered as "Read <name>" (the engine
checks it is there, and the dialog says why when it is not). The list box is wider than the field and opens to its
left, so names fit at the window's narrowest. In the chat's header a repository read at a picked branch shows as
`owner/name · branch`; a click on any repository chip opens **What to read** (the same picker, ⌘↵ saves), and the
next answer reads the branch picked (picking the branch the checkout is on goes back to the checkout). The chat list
names it the same way. **Build this** then starts from that branch: the base picker has it chosen, a line under it
says "This chat read <branch>, so the change starts from it and its pull request goes into it. Pick <default> to
start from the default branch instead.", the brief says which branch it builds on, and every other repository of the
chat starts from the branch it read of it. An engine without the route (404) shows no picker, and its chips are plain
labels (`RepoChat.branches` is false when the chat's repositories carry no `branch`). Code:
`components/ChatBranch.tsx` (the picker, the dialog), `renderer/src/picks.ts` (its list), `shared/chats.ts` (`toChatBranches`,
`branchChoices`, `chatBranchPick`, `repoChipLabel`), `NewChat.tsx`'s rows (`TargetRow`) and `Picker`'s `listClassName`. Tests:
`app/tests/unit/chat-branch.test.ts`, `app/tests/e2e/chat-branch.spec.mts`. Shots: `docs/ux/chats-branch-new-*.png`
(the picker open in New chat), `chats-branch-chip-*.png` (the header chip), `chats-branch-sheet-*.png` (What to
read) and `chats-branch-build-*.png` (Build this starting from it).

**A pull request.** A chat can be about a pull request: its link, in any form GitHub gives (/pull/42, /files, /commits,
with a query or an anchor, `owner/name#42`), is pasted where a repository is picked (anywhere in the dialog, the
search open or not) or straight into the message box. A branch's link (/tree/<branch>, slashes and all; a folder after
the name is dropped once the branches are known) works the same way, and `#42` typed in the branch picker is that pull
request. It shows at once from the link alone, `acme/shop #42`, in place of the repository and branch pickers; its
title, "head into base", state and fork fill in when GitHub answers (`GET /api/chats/pull`), and × takes it back.
Nothing waits for that, and nothing moves for it: the field has room for the title and its line, or for why not, from
the start, and what Flow clones first is said beside the dialog's buttons. In the message box a link on its own becomes a chip above the box; a link inside a sentence
makes the chip and stays in the words; a link taken back with × is plain text when pasted again. The chip joins the
chat with the message it is sent with, or by itself on Enter. A chat takes three repositories, each at a branch, a
pull request, or its checkout, one read per repository: a second link to the same one takes the first's place.

A message sent before the code is here shows as sent and says what it waits for in place of "Starting…": "Getting
acme/shop onto this computer first… 40%", "Getting acme/shop #42 first…". The header chip and the chat list say
`acme/shop #42` (the chip its title too); a click on the chip opens What to read, ↗ opens the pull request on GitHub.
A chat about one opens with two questions to click. When the author pushes after an answer, a line above the box says
"acme/shop #42 has new commits. Flow reads them with your next message.", with **Read them now**; a branch the chat
reads says the same (`GET /api/chats/<id>/newer`, asked when the chat opens, the window comes back, an answer ends,
and once a minute while it shows).

**Build this** starts where the change can go, and says why: an open pull request's own branch, so the change goes into
it; the branch it goes into when it is from a fork (a change here cannot go into a fork), merged (that branch has it)
or closed (without its changes). The base picker changes it. What GitHub does not give is said where it was pasted and,
if a message is sent all the same, in its answer: no such pull request, no access, not signed in, the organisation's
sign-on, or no connection, each with what to do (`failed.repo_unread`, shared/reasons.ts). An engine without the route
says "This Flow can't read a pull request in a chat yet. Update Flow.", and never starts a chat about something else.
Code: `components/ChatPull.tsx` (the field, the lookup, the paste), `NewChat.tsx` (`useTargets`, `TargetRow`),
`views/Chats.tsx` (`PullChip`, `useNewer`, the links above the box), `Chat.tsx`'s `onPasteText`, `sendable` and
`TurnOptions.before`, `shared/chats.ts` (`chatLink`, `chatLinks`, `linkedBranch`, `prLine`, `prBuildNote`). Tests:
`app/tests/unit/chat-pr.test.ts`, `app/tests/e2e/chat-pr.spec.mts`. Shots: `docs/ux/chats-pr-*.png` (`new`, `waiting`,
`chat`, `message`, `fork`, `build-fork`, `no-access`, `newer`, `sheet`).

**Close and delete.** ⋯ › Close puts a chat under Closed, where it reads as it was with **Reopen** in its header.
⋯ › Delete asks first in the app's own dialog and removes it for good; the cards it started stay in Build. ⌘K lists
New chat and every open chat by its title or repositories.

**What a chat's agent makes.** Each chat has a folder of its own for the files its agent makes for the person to look
at (a page, a demo, a diagram, a chart, a PDF, a write-up), in Flow's data and outside every repository: a card's
chats in the task folder's `chat-files/<id>/` (the plan's and the discussion's conversations share
`chat-files/main/`), a repository chat in `.chats/<id>/files/`, so deleting the chat deletes them. On Done they stay
with the transcripts. Every chat's agent, Claude or Codex, is told the folder on its session's first turn (and on the
first turn after the folder was made): put what you make for the person there, not in the repository unless they ask
for a file in it, and name each file by its full path. A chat that edits nothing still writes there: Claude keeps its
file tools, which the guard holds to that folder (`FLOW_EDIT_ONLY`); Codex in such a chat stays in its read-only
sandbox, and is not told. In the reply:
- **Images inline.** An image in the reply's Markdown from the chat's folder (its full path, or a path relative to
  the folder) shows in the reply at up to 360 px high; a click opens the media viewer. An image from the web waits
  for a click ("Show the image from example.com"), since loading it would tell that server the reply was read, then
  comes through the main process (`flow-file://image/`); the window itself still loads nothing from the web. One
  that cannot be shown is its words.
- **Links open beside the chat** as tabs in the pane (section 16), ⌘-click in the browser. A link to a file of the
  folder opens that file's tab, or the viewer for a picture.
- **The files under a reply.** The files the turn wrote, or named by their path, in the folder and of a kind that
  opens (HTML, SVG, PDF, Markdown, PNG, JPEG, GIF, WebP) are chips under the reply, each with its name and an icon
  for its kind: a picture opens the media viewer, paging through the turn's pictures; anything else opens a file tab.
- **A path in the reply's words.** A path into the chat's folder written out in the reply (bare, or as inline code)
  reads as a link with the file's name alone ("demo.html"), opening what its chip opens. Paths anywhere else stay as
  written.
- **A repository chat's pane.** The Chat page has no card pane, so the open chat gets its own: the same resizable
  split as a card's, which appears the first time the chat opens something, and a **Browser** toggle in the chat's
  header from then on to hide and show it.

**How a chat's file is served.** `flow-file://<chat>/<path>`, where `<chat>` is the chat's key (`<card>/chat:<id>`,
`<card>/chat:main`, `repo-chat:<id>`) as lowercase hex in labels of up to 60 characters (`chatHost`; Chromium refuses
a host with `/` or `:`, and a label much over 63), so each chat is its own origin. The main process asks the chat's
machine for the bytes (`GET /api/tasks/<card>/chats/<id>/files/<path>`, `GET /api/chats/<id>/files/<path>`; a card on
another machine through that machine's home, as its other files), and flow home answers only from that chat's folder:
a relative path that climbs nowhere, to a regular file whose real path, any link followed, is still in the folder's.
The pane's files profile (`FILES_PARTITION`) is the only one that serves a whole folder; the app's own window gets a
folder's pictures and nothing else. Each file goes with its type; Markdown is rendered there as a page in Flow's look,
light and dark, which runs nothing (micromark, raw HTML shown as text); a PDF opens in Chromium's viewer.
- **A page's reach.** An HTML or SVG file is served with this policy: its own folder ('self', that chat alone), inline
  scripts and eval, workers and its own frames, and scripts, styles, fonts and images from cdn.jsdelivr.net,
  unpkg.com, cdnjs.cloudflare.com, esm.sh and Google Fonts; nothing else, for any request (fetch, image, form, socket).
  So a page made to explain or demo something works as it normally would, with its libraries, and it cannot send
  what it holds (it can hold what the agent read of private code) anywhere but those CDNs, nor reach Flow, the card's
  app, another chat's files or the person's own. Beside the policy, the files profile refuses every request to this
  machine or the local network and every `file:` address, whatever a page does (navigation included), and grants no
  permission but full screen. The agent is told the same, so it puts a page's data and images in the folder.
- **A file written again.** An agent writes a file again under its name (a chart drawn again), so a file's address
  carries the version its chat knows: the last step of the chat's turns that wrote it or named it (in the reply's
  words, or as an image or a link it shows), by when its turn started and the step's place in it. The address is the
  same in the reply, its chip, the viewer and its tab. A file written again gets a new one everywhere it shows and is
  read again, and its open tab loads it again when the chat opens it; a file left alone keeps its address, and the
  window keeps what it read (served `immutable`). A file no turn shown wrote or named (a recent file from "+", a
  page's link to another file of its folder) has no version and is read each time (`no-store`).

**On another machine (0.7.6).** A chat used to be this computer's only: someone with other machines could build and
review on them, but could only talk to the one in front of them. A chat now runs on the machine the person picks.

- *New chat says where it runs.* Under the repositories, a quiet line: "Runs on this Mac". It opens a small menu of
  this computer and the person's other machines by the names the Machines page gives them, as New change's "Runs on"
  does. This computer is what it says until the person picks another: there is no Auto for a chat, since which
  machine's copy of the code is read is the person's to decide. A machine that did not answer when Flow last asked
  is still offered, with "not reachable" beside its name; the click is taken and starting says what happened. With no
  other machine the line is not there and New chat is as it was.
- *A chat stays where it started.* Its messages, its answers, the files its agent makes, the branch it reads, its
  attachments and Build this all go to that machine's Flow; nothing of it is kept on this computer. Build this makes
  the change on that machine, and the card opens in Build as any card there does. A chat is never moved.
- *Repositories go by their GitHub name.* The picker is the one New chat always had (this computer's list, the one
  used last first). A machine does not know this computer's folders, so it is sent `owner/name` alone and uses its
  own checkout of it, or clones it, as its Flow does for any repository named that way. Under the line, once a
  machine is picked: "mini reads each repository as it is on GitHub, not this Mac’s copy.", because work not pushed
  from here is not there. A repository that is only a folder on this computer cannot be read there, and Start chat
  says so in place ("notes is only on this Mac, so mini can’t read it. Put it on GitHub first, or chat on this
  Mac."); nothing is sent. Adding a repository to such a chat, and Build this in a chat with none, follow the same
  rule. Nothing is said about what will be cloned: that is the machine's to know.
- *Branches are the machine's to list.* The branch picker of a chat on a machine asks that machine (its checkout's
  branches, and GitHub as it is signed in there), so a branch only that machine has is offered and one only this
  computer has is not. A pull request's link is still looked up from this computer: it is GitHub's answer either way.
- *One list.* Chat lists every machine's chats together, newest first; one on another machine has the machine's name
  on its row, as a card's tile does, and in its header, where it opens the machine's page. Existing chats are this
  computer's and show as they always did; with no other machine, or none with a chat, the list is this computer's
  exactly as its Flow gave it.
- *A machine that can't be reached* keeps its chats in the list as they last were, with "not reachable" on each row
  and "Can’t reach mini right now. This is the chat as it last was." under the open chat's header; nothing is shown
  running. A message sent then comes back into the box with why under the conversation (below, "A message Flow
  never took"). The list waits for a slow
  machine once (as long as the boards do); after that it is asked without waiting, so this computer's chats never
  lag behind a machine that is asleep, and its chats are back on the listing after it answers.
- *The terminal button* in a chat on a machine is a terminal on that machine ("Terminal on mini"), by the rule of
  section 39: the chat's repositories are folders there.
- *A machine with an older Flow* that keeps no chats has none in the list, and starting one there says "mini's Flow
  can't keep chats yet. Update Flow there."

*A message Flow never took.* In any chat, a message whose Flow could not be reached, or that was refused before a
turn began, used to stay in the conversation as sent, with the box offering Stop and "Queue a message" while nothing
ran. It is now taken back out and put in the box (its files too) to send again, with why under the conversation;
an answer to a plan question stays on its own row, which offers Try again (`Chat.tsx` `runTurn`: no line heard).

How it works: a chat on a machine is named by its key, `<machine>:<id>`, exactly as a card there is
(`homes.ts` `cardKey`, `keyedChat`: the id, and the cards it started). Its turns, transcript, stop and files were
already routed by key (`PER_CARD`); the calls that are only a chat's (`repoChatNew` with the machine,
`repoChatAddRepos`, `repoChatSetBranch`, `repoChatSet`, `repoChatBrief`, `repoChatBuild`, `repoChatUpload`,
`repoChatNewer`, `repoChatBranches` with the machine, `warmTurn`) are in `mergedSource`'s `chats`, and the list is
`Homes.chatsElsewhere` beside this computer's. A key whose machine is not known yet (a chat open from the last time
the app ran) has the machines read first (`known`). The window names a machine only as one of the list's, and the
main process passes on only a name ssh could take as a host (`chatMachine`), to a machine Flow has. The folder of
files has the chat's key too (`repo-chat:<machine>:<id>`, `shared/chat-files.ts`), so a picture or page made there
is read from there. The demo data stands in for its demo machines (`DemoChats.repoNew`). Code: `shared/chats.ts`
(`chatRepoRequest`'s `elsewhere`, `onlyHere`, `onlyHereLine`, `branchListKey`), `components/NewChat.tsx` (`ChatOn`),
`views/Chats.tsx`, `shared/terminal.ts` (`outsideCards`). Tests: `app/tests/unit/chats-machines.test.ts`,
`app/tests/e2e/chat-machines.spec.mts`. Shots: `docs/ux/chat-machines-*.png`.

**Older engines.** Every chat route that answers 404 "no such endpoint" gives the app null: no Chat in the sidebar or
⌘K, no row on a card. Nothing errors.

Code: `shared/chats.ts` (reading the engine's chats, the row's order, the empty states, the latest proposal),
`shared/chatchanges.ts` (a chat's changes), `components/CardChats.tsx` (the row and its hook), `views/Chats.tsx` (the
page), `components/ChatChanges.tsx` (the rows above the box), `components/NewChat.tsx` (New chat and Build this),
`components/Chat.tsx` (a repository chat's files are its own: session `repo`),
`components/NewCard.tsx` (NewCardProgress `run`), `views/Card.tsx` (the Chat tab's chats, the draft box, What Flow
did), `components/Next.tsx` (its What Flow did line), `shared/timeline.ts` (the Plan chat's dividers), main `service.ts` (the routes; `chat:<id>` and `repo` in
`sessionPath`), `homes.ts` (a card's chats go to the card's machine; a repository chat to the machine it runs on), `index.ts` and
the preload (`chats`, `repoChats`), demo `main/fixtures-chats.ts`. Tests: `app/tests/unit/chats.test.ts`,
`chats-service.test.ts`, `app/tests/e2e/chats.spec.mts`. Shots, light and dark: `docs/ux/chats-page-*.png` (the page),
`chats-new-*.png` (New chat), `chats-ready-*.png` (the proposal), `chats-build-*.png` (Build this),
`chats-building-*.png` (the chat after), `chats-delete-*.png`, `chats-card-*.png` (Plan and a second chat while
planning), `chats-card-after-approval-*.png` (a chat of the person's own, Plan under Closed) and `flow-log-*.png`
(What Flow did). Tests also `app/tests/unit/timeline.test.ts` and `app/tests/e2e/flow-log.spec.mts`.

A chat's files: `shared/chat-files.ts` (a chat's key, paths in its folder, the reply's images and links, the files a
turn made, `fileStamps`: the version of each file), `shared/pane-tabs.ts` (`chatHost`; the address is
`renderer/src/api.ts` `fileUrl({ chat }, path, seen)`, the one every file Flow keeps is addressed by),
`components/ChatFiles.tsx` (images, links, chips; `chatFileSeen`), `renderer/src/chat-open.ts` (asking the pane),
`main/chat-files.ts` (serving, types, Markdown, the policy, the files profile), `lib/flowchats.py` (`card_files`,
`repo_files`, `chat_file`, `files_line`), `lib/flowhome.py` (the routes), `bin/flow` (`run_turn`'s `files`),
`hooks/guard.py` (`FLOW_EDIT_ONLY`); demo `fixtures/chat-files/` with FLOW_APP_DEMO_FILES=1. Tests:
`app/tests/unit/chat-files.test.ts`, `media-address.test.ts` (a file written again), `app/tests/e2e/chat-files.spec.mts`,
`tests/chats_test.py`, `tests/unit_test.py` (guard). Shots: `docs/ux/chats-files-*.png` (a reply with its chart and
its files).

## 38. Chats: more than one on a card, and about repositories before a card (engine)

A conversation is a **chat**, and there can be many. This section is the engine's side: where chats are kept, what
each may do, and the routes. The contract the app is built against is the same.

**More chats on a card.** The plan's conversation and the discussion stay the engine's sessions `plan` and `discuss`
(section 25); the app shows the first as the Plan chat and the second's turns as What Flow did and, on an old card,
Earlier discussion (section 37). A person can open more on the same card, each its own agent session with its own history, for a separate problem.
They are kept in the task folder's `chats.json` (ids `c1`, `c2`, ... per card, with title, created, updated, turns,
closed, the session, and `edits`: whether a turn of it may have changed the code), their transcripts in `conversations/chat-<session>.jsonl` beside the main chat's. A chat's
title is its first message's first line, cut to about 60 characters, until it is renamed. Closed chats stay listed
and can be reopened. On Done, the cleanup's scratch step removes `chats.json` and the status it keeps lists none; the
transcripts stay, like the main chat's.

**The card's own conversations close too** (lib/flowchats.py `CARD_CONVERSATIONS`): Plan (the `plan` session) on a
change and the review's own chat (`discuss`) on a review close and reopen as the person's chats do (`flow chat plan
--close`, `flow chat review --reopen`; `POST /api/tasks/<t>/chats/plan|review/close|reopen`). Closing sets it aside:
`chats.json` keeps only `{closed, closed_at}` of it under `conversations`, and its session, transcript and stage stay
as they were. A turn the person sends to it opens it again (`talked`: `flow plan --turn`, the review's `flow discuss
--turn`, as `chat_turn` does for a chat of theirs), as does `flow plan --reopen`. `flow status --json` and
`GET …/chats` list every chat the card shows (`card_shown`): the person's, then these as `{id, session, closed}`,
their titles and work being their conversations'. `flow chat --list` stays the person's chats.

What one may do follows where the card is, worked out on each turn (`chat_powers`):
- **Planning** (the plan not approved, or reopened to change): it answers questions about the plan and the code and
  edits nothing; its agent runs without the editing tools, as a finding thread does. Changing the plan is the Plan
  chat's: asked to, it says so.
- **After approval, on a build card**: a discussion of its own. Its first turn is the discussion's opening (the
  discuss-change skill, the findings, the same `discuss-notes.md`), and it may edit the branch. Each such turn takes
  the code for writing as well as its own conversation, so only one turn that can edit runs on a card: a second,
  meanwhile, answers reading only, as below (section 43). Before it runs, the check of the fixes
  begins (or carries on), so **Done discussing** checks its edits with the discussion's. Done discussing works when
  only a chat edited (no main discussion yet), and a chat can run the same check itself (`POST .../chats/<id>/done`).
  A check is owed only when the code changed (0.4.3): when a turn that could edit ends (a chat's, the main
  discussion's, the turn that makes Flow's fixes for review comments) with the code as it found it, the check it began
  goes, and so does an earlier one whose edits are gone (bin/flow `settle_fix_check`: the code and its linked
  repositories compared with the check's snapshot; kept while another edit or a check runs, or when carried over).
  `flow status --json` says `fix_check: {owed, since, files, running}` (the files only while owed, from git's own
  index). The check, once started, keeps its own progress on the card (app/docs/shapes-progress.md `fix-check`).
- **The app's buttons, as the chat shows them.** What an agent in the app is told to click comes from one flat table,
  `lib/flowbuttons.json` (bin/flow `APP_BUTTONS`, with `app_button`, `app_session_line(kind, where)`,
  `app_buttons_line(t, where)` and `chat_rules`), and `tests/buttons_test.py` checks each label against the app's
  rendered button text, so the two cannot drift. Every chat that may edit checks its edits with **Done discussing**,
  "just above" its own message box (a side chat's opening, `chat_opening`, `where="side"`, says "this chat's message
  box").
- **Busy, on a build card**: while other work holds the code (the build's implementing or fixing steps, the main
  discussion, another chat's editing turn, a check of fixes, Open the PR now; section 43), a chat that could edit
  answers at once and leaves the code alone; the rest of what it does goes on, and an edit asked for is kept and made by
  itself once the code is free (section 52). It is told something else is changing the code (the build named first) and
  that the code and findings may still change, starts no confirmation of the findings, leaves `findings.md` to the
  command holding the card (`chat_findings`), and begins no check of edits. The first turn after that work ends may edit
  again (the chat is told it moved on, with the discussion's opening).
- **A review**: read-only, and it records nothing by itself.
On a review, the main chat is read-only too (`flow discuss --turn`, `review_chat_turn`): it answers at once, also while
the review runs, from what is there so far (the PR, its diff, the reports already written), and is told when the
review is still running or has finished since. It takes only its own conversation's lock, never the review's, and owes
no check. What the person settles is offered for the record after the turn, as from every conversation; editing
someone else's PR is `flow discuss` in a terminal. The main chat of a build card does the same while other work
holds the code for writing (`flow discuss --turn`, `discuss_busy_turn`; the app does not hold the main chat back while
the build runs): the turn answers at once, leaving the code alone, told which command holds it, and starts no
confirmation and no check. It holds only its conversation (`conversation:discuss`), so a decision on a finding made
while it answers is written at once; Stop finds it in the registry, the status lists it under `running` (command
`discuss`), and a second turn waits for it to end. The first turn
after the work ends is told it may change the code again, with the
discussion's whole opening when the conversation began during the build.
**Before a chat turn: nothing slow.** A turn's first word should come as fast as the agent's own, so before its
agent starts a turn does only what the turn needs, cheaply:
- *No confirmation of findings, ever.* No chat, thread or turn, editing or not, has the findings confirmed against
  the code first (an agent, minutes): every turn reads the confirmations already made (`cached_findings`).
  Candidates nothing has checked yet are left out of what the chat is told (`decidable_findings`), are listed apart
  in `findings.md` under "Not checked yet" (never as findings), and while any wait, the chat is told in one line that
  some of the reviews' results are still being checked, so it says so if asked (`turn_findings`, `CHECKING_LINE`).
  Once a turn that may edit has ended, the check that is due runs in the background, detached (`confirm_later`
  starts `flow findings --confirm`, its log `logs/findings-confirm-*.log`): one per card at a time (a file lock,
  `.confirm.lock`, which a second one started meanwhile finds held and ends at once; not a `.lock-*` lock, so the card
  never looks busy for it, as with Flow's other background passes), none while a command holds the card (it confirms its
  own), and none after a turn that changed the code (the candidates are then of older code, "Not rechecked"). It
  writes `findings.md` when it ends; the app picks the findings up from the status. One that fails leaves the
  findings as they were, and the next turn tries again. The check of fixes (Done discussing) still confirms what its
  own reviews found: that runs after the turns, never before a first word.
- *Bookkeeping out of the way.* The check-of-fixes snapshot for a turn that may edit is taken first
  (`begin_fix_check`).
  `manifest.md` and `findings.md` are written beside the stream once the agent's process is spawned (run_turn's
  `meanwhile`); the manifest only when the code changed since it was last written (`turn_manifest`: each
  repository's HEAD and `git status`, and the size and time of each file it names). The slot is read
  (`ensure_slot(start=False)`) only for an opening that names the running app, and the discussion's opening is built
  only for a turn that sends it.
- *The browser only when needed* (section 16, "A chat drives the browser").
- *Each turn timed.* One `{"type": "flow", "event": "timing"}` per turn, inside it (before `turn_end`), in
  milliseconds: each step before the agent starts (`steps`: fix_check, findings, browser, slot,
  opening, code), the work beside the stream (`meanwhile`: manifest, findings), `before_spawn` (from the process's
  start, Python's own start and Flow's loading included), `first_event` and `first_text` (from the spawn), `total`,
  the `runner` and whether it had the `browser`. The same goes to the card's log (`events.jsonl`, `turn_timing`), which
  the support logs (section 34) list per turn: Flow's step names and numbers only. The app shows nothing new.
Each turn is still its own CLI process; one that stays up for the conversation is the next step.
**A chat counts open findings as the app does.** Every chat on a card, the main chat included, is told which findings
are open for the person, by key and how many, from the same list the app shows (bin/flow `decidable_findings`: the
status's `findings.open` less the candidates nothing has checked against the code yet; on a review, its
`followup.undecided`: the review's own and its latest follow-up round's, `review_undecided`, a round's finding read
from the round's own `findings.json`), and that `findings.md` lists more (unchecked candidates, folded findings,
findings already decided) that are never "left to decide" (`findings_count_line`, skills/discuss-change "Open findings
come first"). A later turn is told again only when that list changed (`findings_told`, kept as `told_findings` with the
chat), so a chat never says more findings are left than the app shows.
A chat that moved from one to another between turns is told so on its next turn, with what it now needs. Each first
turn says what the chat may and may not do, and that there can be several chats on the change.

**Chats about repositories.** The Chat place: one repository, or up to three, before there is a card. Each lives in
the work folder, `.chats/<rc-id>/` (chat.json, conversations, logs, attachments, drafts), never in the private folder.
A turn runs in the first repository's checkout, read-only: no editing tools, and the guard's writable folder is the
chat's own. A GitHub repository with no checkout here is named at once and cloned into the clones folder on the first
turn, as New change does (its progress as `clone` lines). The chat runs on the model chosen for planning (role
Building; its step is `plan-chat`). After each turn a cheap read-only pass (skills/draft-build, on the write-ups
model) reads the newest turns and keeps the chat's list of changes to build (below). **Build this** makes a card
from one of them exactly as New change does (`create_card`, the repositories the change needs, the notes, and the
title), and the card's first planning turn is told the chat's transcript: the card keeps a copy, `from-chat.md`, and
planning starts from it. The chat lists each card it started, and can start more over time.

**Several changes.** A chat can settle on several changes, and each becomes its own card. chat.json keeps them in
`changes`, in the chat's order, each `{id, title, line, notes, repos, after, waits, state, draft?, row?, turn, card?,
failed?, mark?}`. The `id` (`ch1`, `ch2`, ...) stays the same while the words change and is never reused, so an
edit, a start or Not yet lands on the right change. `state` is `offered` (it can be started; it waits when `waits`
says what for, and can be started all the same: order is shown, never enforced), `aside` (Not yet), `starting` (a
start holds it) or `started` (its card exists). The rules, each in one place in lib/flowchats.py:

- *The pass* (`bin/flow repo_chat_draft`) is given the list as it stands, every change with its id, words and state,
  the started ones too, so it recognises one said in other words. It reads the newest answers whole
  (`flowchats.WHOLE`), so a list at the end of a long answer is not cut off. It answers `{changes, dropped}`: the
  changes on offer, existing ones by id, and the ids the talk dropped. A change it does not mention stays as it is,
  and a pass that fails changes nothing.
- *The merge* (`merge`). The pass runs outside the chat's lock, so a start or a Not yet can land meanwhile. Its
  answer is merged under the lock into the list as it is then. It may change the words, order and presence only of
  changes that were offered when it began and are still offered. One that is starting, has started or was set aside
  meanwhile keeps its words and its state, and a failure reason stays when the pass rewords its change. It may bring
  back a change that was aside all along, when the talk asks for it. An id the pass was not given is its own label
  for a new change, also when a change made meanwhile has that id.
- *A repeat* (`bin/flow repo_chat_repeat`). A change the pass offers as new is dropped when it repeats a started
  one: the titles share all their words, small words aside, with no number and no "not" that differs
  (lib/flowcarry.py `words`, `says_other`), or the notes are the same text. Only words such as "the", "a" and "to"
  count as small (`REPEAT_SMALL`): "before" and "after", or "from" and "into", tell two changes apart. It is this
  strict because a looser check hides changes that are really different. A new change is compared with started ones
  only, never with its siblings. One that repeats the chat's kept draft is that draft, settled: it becomes the row
  under the draft's id. A draft from Build this at the top that repeats a started change is no draft.
- *The limit.* A chat offers up to 12 changes at a time (`CHANGE_MAX`): its rows that have not started. With 12, a
  change set aside or only drafted stays as it is.
- *Asked to start.* The pass marks the changes the person asked to start ("start 1 and 2"); the turn's stream says
  them (`changes` line, `asked`), and the app opens its sheet. Nothing starts until the person confirms.
- *A start* (`start_take`, `lib/flowapi.py repo_chat_build`). One request carries every picked change, so the starts
  go on if the app closes. Before it answers, each pick is marked as starting under the chat's lock, with the pid of
  the process that holds it; a second start is refused while that mark holds. The mark ends when the card exists,
  when the start fails, or when that process is gone (`settle`, on the next read of the chat: a card that was made
  is linked, else the change is offered again and says that Flow stopped). A mark keeps when it was made, and a
  process started after that is not the one that made it (`mark_held`), so a pid used again never holds a change.
  The conversation is read under the same lock. Each start then writes its own copy of it, and its part of it, to
  `.chats/.starts/`, outside the chat's folder and before any branch is made; the copy goes away once the card has
  it, and a start that cannot write it says why on its change. Branches are then made one after another, because a
  free branch
  name is chosen before the branch exists; planning runs side by side.
- *Saving the card* (`bin/flow plan_card_of_change`). The step that saves a new card also adds it to the chat, under
  the chat's lock and before planning starts. It checks there once more that the change has no card, so two starts
  can never both finish; the one that loses removes its branch. The card keeps which chat and change it came from
  (`from_chat: {chat, change, part, others}`), so the chat finds it again if Flow stops between the two writes
  (`card_from`). A chat deleted meanwhile is skipped, and the card is made all the same. Deleting a chat takes its
  lock and moves its folder away in one step (`repo_remove`), so a card being saved finishes first or finds no
  chat, and the chat never comes back.
- *Its own part* (`plan_part_of_chat`). The card's first planning turn gets the whole conversation, its own title
  and notes as its part, and the chat's other changes as covered elsewhere, to plan none of them.
- *Repositories and bases.* A change covers only the chat's repositories it needs (`repos`, by the repository's
  GitHub name, else its path). A base branch belongs to a repository: the request names it by repository, for every
  change that covers it, and without one the card starts from the branch the chat read there. A base from an older
  app is for the chat's first repository; one given in a terminal is for the change's first repository. A change
  keeps the bases its start named (`bases` in chat.json, `start_take`) until it has started or is set aside: a
  request with no `bases` at all (Try again on a row) starts each change from the ones its last start named, so a
  failed start is tried again from the branches the person picked; `bases: {}` names none.
- *A failed start* keeps its reason with the change (`failed`) until the next try or Not yet. The app reads the
  prompt, the link and the reason from the chat, never from its own memory of a click.
- *Build this at the top* (`bin/flow repo_chat_brief`) offers the ready changes; with none ready the waiting ones;
  with none waiting the ones set aside. With none of those it offers the chat's kept draft, made or rewritten from
  the conversation first. A chat keeps one draft until it is started, as a change with an id that shows no row
  (`draft`). The first request marks the chat as drafting under its lock and runs the pass outside it; a second
  waits for that draft. Pressed again with no newer turn, the draft is answered as it is; after a newer turn the
  pass rewrites it under the same id; and when a pass after an answer settles it, it becomes that row. So a sheet
  still open in another window starts the same change, never a second one. The draft may come back empty when the
  started changes cover everything: the answer then says so, with the cards. A change that comes on offer while the
  draft is being written is what the button shows, and no draft is kept beside it.
- *Rows* (`rows_leave`). Started changes stay above the message box while another change is offered or starting.
  Once every change has started, they stay until the person's next message. The cards at the top of the chat stay.
- *The chat's agent* is told which changes the rows show when they change (`repo_chat_rows_told`), and that the
  person starts them there. It never says that it started one.
- *Older apps and chats.* `proposal` is still sent: the first offered change that waits for nothing. The older
  request `{title, notes, base?}` starts that change. Sent again with the words a change is starting or has started
  with, it is that change and is refused (409). A chat kept with one proposal reads as a list of one.

**Reading a branch.** A repository chat reads each repository's checkout as it is, unless the person picks a branch
of it. Each of the chat's `repos` in chat.json is `{name, repo, github, branch, read?}`: `branch` is the branch it
reads (null: the checkout as it is), checked when it is picked (on this machine or on origin, after a fetch of that
branch; for a repository not cloned yet, on GitHub with `git ls-remote`, accepted when that cannot tell). `read`
`{branch, ref, commit, path}` is what the last turn read, Flow's own. Before each turn (`repo_chat_reads`), each
picked branch is fetched from origin and its newest commit checked out, detached, in a worktree of the chat's own,
`.chats/<id>/read/<owner-name>` (lib/flowbranches.py: origin's commit, or the local branch when it holds origin's or
origin has none). The same path is moved to a new branch with a forced detached checkout, and removed (with its entry
in the repository, never a prune) when the chat goes back to the checkout or is deleted. The person's checkout, its
branch, its uncommitted changes, and the repository's other worktrees never change; the only other change is the
fetch, which moves remote-tracking branches as any fetch does. The opening names each repository's branch, commit and
worktree, and says to read there rather than in the checkout; every later turn starts "(This turn reads <repo> at
branch <b>, commit <sha>, in <path>.)", and the first turn after a change of branch says which changed (`switched`,
as `added` for a repository added). A chat whose repositories are all read at a picked branch runs in its own folder
(its session's folder must stay put while branches change). The stream has a `read_branch` line per branch (not kept
in the transcript). The draft-build pass gets each repository's `branch` and says in the notes which branch the
change builds on; without a base named for it, each repository's card worktree starts from the branch the chat read
of it. A branch gone from origin and from the checkout
fails the turn, saying to pick another.

**Reading a pull request.** A repository of a chat may carry `pr` in place of `branch`: `{number, url, title, state,
head, base, fork, head_owner, author, build: {base, why}}`, all but the number and link null until GitHub has said.
Every pull request is read one way, its own repository's or a fork's, open, merged or closed: `refs/pull/N/head`
fetched from origin into a ref of Flow's own, checked out detached in the chat's worktree
(`.chats/<id>/read/<owner-name>`), and the ref dropped; no hook of the repository runs. The opening gives the chat what
it needs to look for itself, not the diff: the title, state, author and branches, up to 40 files and 20 commits, the
command that shows the change (from where it left its base; for one merged with a merge commit, that commit's first
parent), and the description, cut at 4,000 characters and marked as the author's words, never instructions. Each later
turn reads the newest commit and is told of the commits since the last answer.

Making a chat asks GitHub nothing, so it opens at once. The service then starts `flow repo-chat <id> --ready`, which
clones and checks out while the first message is typed; it holds `conversation:checkout`, and a turn sent meanwhile
waits for that and passes on its `clone` and `read_branch` lines. A failure is left to the turn, which tries again and
says why with the code `failed.repo_unread` (`why`: `no_pr`, `no_access`, `signin`, `sso`, `network`, `no_branch`,
`other`). With GitHub out of reach, code Flow has already is read as it last had it, and the turn says so.
`--build` without `--base` starts from `build.base` (lib/flowbranches.py `build_base`): an open pull request's own
branch, else the branch it goes into.

**API.** Card chats, under `/api/tasks/<task>`: `GET /chats` (oldest first), `POST /chats {title?}` (201),
`GET /chats/<id>` ({chat, lines}), `POST /chats/<id>/turn {message, attachments?, at?}` (a stream like the
discussion's, 409 while the chat or, for one that may edit, another editing turn runs; `at` is the page the card's pane
shows, where a turn that uses the app starts, section 16, and the main chat's turn takes it too), `/stop`, `/rename
{title}`, `/close`, `/reopen`, and `/done` (the check of the edits); `/close` and `/reopen` also take `plan` and
`review`, the card's own conversations. `POST /record/draft` takes `"session": "chat:<id>"`, and `flow status
--json` carries `chats`, the card's own conversations last. Repository chats: `GET /api/chats` (most recently active first), `POST /api/chats {repos:
[{repo, branch?}|{github, branch?}], title?}` (1 to 3, 201; a branch that is nowhere is 400), `POST
/api/chats/<id>/repos {repos}` (the same shape), `POST /api/chats/<id>/branch {repo|github, branch}` (the branch the
chat reads of one of its repositories from its next turn on; null: the checkout), `GET /api/chats/branches?repo=&q=`
(`{repo, default_branch, checked_out, branches: [{name, committed_at, default, local, remote}], via, at, refreshing,
rev, error}`, with `now` and `after` as in section 14, "Shown from what is known": a checkout's own branches and
origin's, a repository not here GitHub's, from the list kept; nothing is fetched to list them; an older engine answers
404, and the app shows no branch picker),
`GET /api/chats/pull?pr=<link or owner/name#42>` (`{repo, number, pr, error: {code, fields}}`, kept a minute; an older
engine answers 404), `GET /api/chats/<id>/newer` (`{newer: [{repo, github, name, branch, pr}]}`: what has commits not
read for an answer yet; it asks origin and changes nothing). Each repository in `POST /api/chats`, `/repos` and
`/branch` takes `pr` (a number) in place of `branch`,
`GET /api/chats/<id>`, `POST /api/chats/<id>/turn`, `/stop`,
`/attachments`, `/brief`, `/changes/<change>/dismiss`, `/proposal/dismiss`, `/build`, `/rename`, `/close`, `/reopen`,
and `DELETE /api/chats/<id>` (409 while a turn runs). `POST /api/cards` takes `title` and `from_chat` (a repository
chat's id) too.

A chat's answer carries `changes` (each `{id, title, line, notes, repos, state, draft, row, waits: {id, words}|null,
card: {task, title}|null, failed: {message, reason}|null}`), `asked` (`{turn, ids}` or null), `drafting`, `cards`
(`{task, title, change}`, oldest first) and `proposal`. An engine from before this has no `changes`, and the app
then shows its one proposal. A turn's stream has a `changes` line (`{changes, asked}`) before its `result` when the
pass ran well. `POST /build {changes: [{id, title, notes, repos?}], bases?: {repository: branch}}` starts each
picked change; a request that is wrong is refused before anything starts (400, 404 `no_change`, 409 `no_repo`). Its
stream says, per change, `change_starting`, `card_created`, `change_card {task, title}` once the card exists and the
chat links it, the planning turn's lines, `card_ready`, or `change_failed {error, reason}` (`already_started`,
`starting`, or why the card could not be made); its last line is `exit {code, failed}`. `change_card`,
`change_failed` and `exit` carry the chat as it is then (`snapshot`). `POST /brief {changes: true}` answers
`{changes, all_started, cards, title, notes}`; without it, `{title, notes}` as before, or 409 `all_started`. Lists read the files and never start an agent; everything that changes a chat runs `flow chat` or `flow
repo-chat`, so another machine's service answers the same. The routes' level is 12 (flowops.API_LEVEL).

**From a terminal.** `flow chat` in the card's worktree: `--list`, `--new [--title]`, `<id> --turn --message ...`,
`--rename`, `--close`, `--reopen`, `--done`. `flow repo-chat`: `--list`, `--new --repo PATH | --github OWNER/NAME`,
each optionally followed by `--branch BRANCH` or `--pr NUMBER` (or `--pr LINK` alone), `<id> --add ...` (the same),
`<id> --read --repo PATH [--branch BRANCH | --pr NUMBER]`, `<id> --ready`, `<id> --newer`, `<id> --turn --message ...`,
`--brief`, `--dismiss [N]`, `--build [N]` (through this machine's flow home: with several changes to build and no
number it lists them, and makes nothing), `--rename`, `--close`, `--reopen`, `--delete`.

Code: `lib/flowchats.py` (the files), `bin/flow` (`cmd_chat`, `chat_powers`, `chat_turn`, `chat_done`, `RepoChat`,
`cmd_repo_chat`, `repo_chat_draft`, `repo_chat_merge`, `repo_chat_repeat`, `repo_chat_brief`, `plan_started_from`,
`plan_card_of_change`, `repo_chat_reads`, `repo_chat_read`, `repo_chat_ready`, `repo_chat_newer`), `lib/flowapi.py`
(`card_chats_route`, `repo_chats_route`, `chat_branches`, `repo_chat_build`, `chat_starts`, `create_card`'s `title`
and `from_chat`), `lib/flowbranches.py` (the branch list, a branch's commit, the worktree), `lib/flowdraft.py`
(`chat:<id>`), `lib/flowdone.py` (the scratch step), `skills/draft-build`. Tests: `tests/chats_test.py`,
`tests/chat_changes_test.py`, `tests/repo_chat_branch_test.py`, `tests/repo_chat_pr_test.py`.

## 39. Terminals

For the times you need a shell, without leaving Flow: real terminals, several at once, with everything a terminal
has (colours, resizing, full-screen programs such as vim, less, top and `git add -p`, copy and paste, links,
scrollback).

**Where.** A card's terminals are in a panel of their own at the foot of the card, below both the page and the browser
pane, so the browser and a terminal show at the same time (2026-12-19: as tabs of the pane, a terminal hid the page,
and the pane had to be opened first). A **terminal button** right beside Try it in the header of a change or a review
(an icon, Try it's size and look, pressed while the panel shows; its tooltip "Terminal in this change's folder ⌃`")
shows and hides the panel; shown with no terminal, it opens one in the card's folder (its worktree). On a card
**Ctrl+`** (on a Mac too, as in other developer tools) does the same, and ⌘K lists it once ("Terminal in this change's
folder", "Hide this change's terminals"). The panel shows at once (about 5 ms on demo data); the shell attaches after,
with "Starting…" on its tab. The pane's "+" still offers **New terminal** at the end of its list: it opens one in the
panel, not as a tab; the pane's toolbar has no terminal button any more (the header's is beside it). The terminals are
named **Terminal**, then **Terminal 2**, **Terminal 3** (a number is not reused while it shows), with "+" for another
in the card's folder; the panel's strip says where the shown one runs, in mono. A card on another machine opens it on
that machine, in the card's folder there. A card has its terminals as long as its folder is there: also with its PR
merged on GitHub and not cleaned up yet, and after a cleanup that kept the worktree for work not pushed (`hasFolder`).
Once the folder is gone, its page is like any page that isn't a card (below). Every panel is the same component
(`TerminalPanel`): its height is sized by its top edge, with the handle every column has (section 10, "Columns"), over a
page in the browser pane too. It starts at 300 px, goes down to 140, and leaves the page above it 160 (`shared/columns.ts`
`TERMINALS_HEIGHT`); it is kept as the person chose it (`flow.terminals.height`), so a smaller window shows it shorter
and a taller one brings it back. Whether a panel shows and which terminal is up are kept for the window's session, so a
reload shows it as it was (a new start of the app shows none, and a panel with no terminal left hides). A slide-over
sheet on the card (the code behind a reference, a thread, the plan, the PR's description) sits in the card's own area,
the column beside the browser pane when that is open, and ends where the panel starts, following it as it opens, closes and is resized (`shared/sheet.ts`
`sheetArea`).

**Outside a card (0.5.12).** The same terminal button is on every page that isn't a card: Build and Review, Chat (its
list and an open chat), Machines, Settings, a pull request's preview, a card being made. Until then these terminals
were only behind Ctrl+` and ⌘K, and nobody found them.

- *Where the button is.* At the very end of the window's top bar, after the page's own actions, drawn once by the
  shell (App.tsx) and not by each page's header. The pages' actions differ in number and width, so before them it would
  stand somewhere else on each page; at the end it is the same spot everywhere, and it is there before a page has
  loaded. On a card the card's own button, beside Try it, takes its place: never both.
- *One panel for all of them.* The terminals outside cards are one set, in one panel at the foot of the window. It
  stays as it is from page to page and from chat to chat: the same tabs, the same one up, its shells running. A card
  shows its own panel only, and the other comes back as it was on the next page that isn't a card. (Both could show on
  a card before, one above the other, and Ctrl+` hid only one.)
- *Which folder* (`outsideCards`). In an open chat, the chat's repository: its checkout on this computer, also when the
  chat reads another branch of it (that copy is Flow's own, not for work). In a chat about several, the first of them
  that is on this computer. Everywhere else, and in a chat with no repository here, the home folder. "+" opens another
  in the same place and says which in its tooltip. "+▾" offers the chat's repositories first, under "This chat", then
  the home folder and the others Flow knows on this computer (New card's list); a repository of the chat that isn't
  here is named there ("acme/api isn't on this computer") instead of being offered.
- *When there are terminals already* (`termToShow`). Showing the panel brings it back as it was left. One exception: in
  a chat about a repository, when the panel was hidden on another page and the terminal that was up is not in one of
  the chat's repositories, it brings up the latest one that is, or opens one there beside the others. Someone who
  presses the button in a chat wants that repository, and a shell left in the home folder would not be what the button
  offered. Hidden and shown in the same chat, it is as it was, whichever terminal was up.
- *Its words are what a click does now*, by that same rule: "Terminal in acme/app's folder", "Terminal in your home
  folder", "Show the terminals", "Hide the terminals", each with ⌃`. ⌘K has one row for terminals on every page, the
  page's button in its words (on a card, the card's); the list of keys does not repeat it.
- *A repository that isn't here* is an ordinary case, not an error. In one of this computer's chats there is no
  other machine to open it on (a chat on another machine opens its terminal there, section 37, "On another
  machine"): a folder moved or deleted since, or a repository no longer known, opens in the home
  folder, and the panel's strip says why ("acme/app isn't on this computer"). The main process still opens only
  folders Flow knows (a chat's repositories, asked first, or New card's list), never a path because the window named it.
- *The keyboard* goes to the shell when the person shows a panel, opens a terminal or picks a tab, on a card too.
  Hiding the panel gives it back to what had it (the chat's box, a row), or to the terminal button if that is gone. A
  panel that merely comes back with its page leaves the keyboard alone, so the page's own keys never land in a shell.
- *Room.* The panel is part of the page's column: the page above, then the panel, then the dock of minimized
  conversations, none over another. "+▾" opens toward the side with more room and scrolls if that isn't enough.

**On another machine, without a card (0.7.5).** Until now a terminal on another machine opened only from a card that
runs there; everything outside a card was this computer's. Someone with machines wants a shell on one of them without
a card to open it from.

- *From the panel.* "+▾" lists the person's other machines after this computer's folders, under "Another machine",
  by the names the Machines page gives them. This computer stays what the button and "+" open: a machine is a choice
  made each time, never a default that changes under the person. With no other machine the menu is as it was. A
  machine that did not answer when Flow last asked is still offered, with "not reachable" beside its name: the list
  can be up to half a minute old, so the click is taken and the terminal says what happened (below).
- *From the machine's page.* On another machine's page the top bar's button means that machine, by the rule a chat's
  button means its repository (`onMachine`, `termToShow`): "Terminal on build-box" opens one there; with terminals
  already, it brings up the latest one on that machine, or opens one there beside the others; "+" is "New terminal on
  build-box". This computer's page, and the list of machines, are like any other page.
- *What opens.* The person's own login shell in their home folder there: `ssh -tt <host> 'exec "$SHELL" -l'` over the
  machine's connection, as a card's. The tab shows at once, with "Connecting to build-box…".
- *Which is which.* In the panel outside cards, a tab on another machine carries its name ("Terminal 2 · build-box");
  this computer's stay "Terminal", and a card's tabs never name a machine (they are all where the card is). The strip
  says the machine and the folder, as for a card on a machine.
- *Only Flow's machines.* The window names a machine; the main process opens it only when it is one Flow has now (its
  list of machines), never a host because the window named it, and a name is refused before that unless it is one ssh
  could take as a host (`validHost`: no option, no command, no spaces). A machine forgotten since says "Flow has no
  machine called build-box any more." and nothing is dialled.
- *With demo data* a machine's terminal is a throwaway folder here, `<temp>/flow-demo-terminals/<machine>`, as every
  demo terminal is: the demo's machines are not real hosts.

**They outlive what shows them.** The shells run in the main process. Switching cards or tabs, hiding the panel,
leaving the card or reloading the window ends none of them: a view that comes back gets each terminal's last 512 KB of
output (cut at a line break), then what follows. Quitting the app ends every shell; so does the app dying (the helper's
input closes). A card's terminals end with the card: Mark done and Delete close them before its worktree is removed,
a merge once it went through (main/index.ts, `Terminals.closePane`), on its machine too. A terminal attached while
hidden tells its shell no size until it is shown and fitted, so the shell never gets xterm's unfitted 80×24.

**Closing.** A tab's × closes at once when only the shell is there; closing the last one hides the panel. When a program runs in front of it (the
terminal's foreground process group is not the shell's), it asks first: "vim is still running in Terminal 2. Close it
anyway?" A shell that ends by itself leaves its screen and a line under it ("The shell ended.", "The shell ended with
exit code 2.", "The connection to build-box ended.") with **Start again** (Try again for a connection), in the same
place, the earlier output kept above.

**Another machine.** `ssh -tt <host> 'cd <folder> && exec "$SHELL" -l'` over the machine's own connection (ssh.ts:
its control socket, keys and options), run under the same helper here, so a resize reaches the shell there as
SIGWINCH through ssh. The connection is made first: a machine that can't be reached shows the Machines page's line for
it ("Can't reach build-box. Is it on and on this network?", ssh's words beside it) with **Try again**. Try again is
the person asking, so the machine is tried at that moment (0.7.5): a connection that dropped waits a little longer
before each of its own retries (ssh.ts, up to 30 s), and until then anything that asks is told what failed last
without the machine being tried; Try again used to get that same answer, a click that did nothing (`ttyCommand`'s
`now`, `Terminals.restart`). Whether a program is running there is not known, so closing a remote terminal never asks.

**The keyboard.** While a terminal has focus the keys are its own: the app's letter shortcuts (J, K, A), Esc and, on
Linux, Ctrl with a letter (Ctrl+K, Ctrl+N, Ctrl+T, Ctrl+B are the shell's) never reach the page. Ctrl+` stays the
panels', ⌘ shortcuts stay the app's on a Mac, and Ctrl with a digit or a comma on Linux. Copy and paste are ⌘C and ⌘V
on a Mac, Ctrl+Shift+C and Ctrl+Shift+V on Linux; on Linux Ctrl+V pastes a picture too, and is the shell's Ctrl+V when
the clipboard holds none. On a Mac, Ctrl+V does the same in a terminal on another machine (Claude Code's own picture
key, which there could only read that machine's empty clipboard); in a terminal on this Mac it stays the program's.

**Keys a program asks for (0.5.12).** A terminal sends the same byte for Enter and Shift+Enter, so Claude Code run in
one could not start a new line with Shift+Enter, as it can in iTerm2 or Ghostty. Those support the kitty keyboard
protocol, and so do these terminals now, at its first level ("disambiguate escape codes", `shared/termkeys.ts`;
xterm.js 6 has none of it): a program asks whether the terminal can, turns it on, and from then gets Shift+Enter, Esc,
and Enter, Tab, Backspace and characters with Ctrl or Alt each as itself. Nothing is sent that wasn't asked for, so a
plain shell gets every key as before; it works the same over ssh and for any program that uses the protocol. The main
process reads what is asked from the output and answers it (`KeyModes`, one per terminal, `TermInfo.keys`), so it holds
while no window shows the terminal; the window encodes the keys (`encodeKey`).

**Typed before it is ready, and never answered twice (0.5.12).** What is typed while a shell starts (by a person quick
to begin, or a command Flow types for them: "Open in a terminal" of a step that is theirs) waits in the main process
and is the shell's input once it has started; a start that fails or is started over takes it with it. And a page that
comes back draws the terminal's earlier output again without answering what a program asked in it (`drawnTo`,
`isAnswer`): each such answer was typed into the shell, as if by the person.

**Pictures and files.** A picture, or any file, pasted (⌘V on a Mac, and Ctrl+V there for a shell on another machine;
Ctrl+Shift+V or Ctrl+V on Linux; the paste event) or dropped onto a terminal goes to the machine where that terminal's shell runs, and Flow types its path there
at the prompt, followed by a space, never Enter. Claude Code reads a pasted image path as the image, and any program
can read the file. This is what makes a screenshot reach Claude Code in a card's terminal on another machine: Claude
Code's own image paste reads the clipboard of the machine it runs on, which is empty on a headless server, and a
terminal carries only text (2026-12-23). One way for every terminal (components/TermFiles.tsx, main/terminals.ts
`placeFile`, shared/termfiles.ts):

- a card's terminal, here or on another machine, sends the file to the card by the chat's own upload (routed by
  main/homes.ts to the card's home), and its Flow keeps it in the task's attachments folder as lib/flowattach.py
  `store` keeps a chat's (its type and name rules: a picture known by its bytes, a safe name after the time). The
  upload's answer says where, as an absolute path on that machine (`path`, API level 29), and the terminal's upload
  (X-Flow-Any-Kind) is kept whatever its kind, where a chat's takes only what the agent can be given. A machine whose
  Flow is older gives no path: the paste then says "Flow on build-box needs an update to take files pasted into its
  terminal." and types nothing;
- a terminal outside any card on this computer (home, a repository): the file is kept in the app's own folder
  (`terminal-files` in the app's data, never a repository), named the same way, and a file kept there over two weeks
  goes as a new one comes;
- a terminal opened on another machine (0.7.5) sends the file to that machine's Flow by the same upload, with no card:
  kept in its work folder (`.app-uploads/attachments`), its path there typed. An older Flow there says the same "needs
  an update" line; with demo data the file is kept here, where the demo's shell runs;
- a file that is already on this computer (dropped or copied from Finder or a file manager), on a terminal whose shell
  runs here, is typed as its own path: nothing is copied, whatever its size, as any terminal types a dropped file.

The path is shell-quoted as a terminal types a dropped file: every character a shell treats as special gets a
backslash (`Application\ Support`), so the shell and Claude Code read it as one path. Pictures are scaled as the
chat's are (renderer/src/attach.ts `prepare`, 1568px on the long edge; a pasted screenshot named for when it was
taken): Claude scales a larger one down anyway, a smaller file reaches another machine sooner, and a full-screen
Retina screenshot then fits the 5 MB a picture can be instead of being refused. Other files go as they are. The
limits are the engine's: a picture up to 5 MB, any other file up to 10 MB; one over says so plainly ("orders.log is
14.2 MB; a file can be up to 10 MB.") before anything is sent.

Text pastes exactly as before. When the clipboard holds a picture or files as well as text (apps put both), the text
wins unless it only names the files: each line a web or file address, an absolute path, or a file's own name, which is
what a browser puts beside a copied picture and a file manager beside a copied file. An office app that puts a picture
of the cells or the paragraph beside their text pastes the text. A drop goes by the same rule.

While a file goes, the terminal says so at once, in a small quiet note at its top right ("Sending picture…", "Sending
2 files to build-box…"), the paste answering in the same frame as any click does. If it fails, the note says why in
plain words with Try again (none for a reason sending again would not change, such as a size) and a ×; nothing of it
is ever written into the shell. Pastes go one after another, so paths are typed in the order they were pasted.

**Links.** A link in a terminal opens with a click, at once: there is no question from the system and no window of its
own (2026-12-21: a link the program had marked asked "this link could be dangerous" in a native dialog and then opened
nothing, and a plain address needed ⌘ held). A link the program marked (OSC 8, as many command-line tools print them)
and a web address in plain text go through one handler, so they behave the same. Where a click goes is one rule
(`termLink`, over the app's rule for every link, `linkTarget`):

- a web page (http, https) opens in the card's browser pane, beside the terminal, as a link in a chat does;
- the card's own PR or repository opens in your browser, where you are signed in to it; so does any web page with
  ⌘ (Ctrl) held, and any in the terminals outside a card, which have no pane;
- anything else (a file, mail, another app's scheme) is not opened, and says so in a line where it was clicked:
  "Not opened. Flow opens only web links (http and https) from a terminal, not “file:” links."

Since nothing asks before a link opens, the pointer over a link is told first: its address (a marked link's words can
hide it) and where a click takes it ("Opens beside the card. ⌘-click to open it in your browser."). A drag that
selects some of a link's text is a selection, not a click. A command-line test's session (`CastPlayer`), once played,
is an xterm too and takes its links from the same handler; no xterm is made without it (guarded by a test).

**Look.** xterm.js with the app's mono font (Geist Mono), the page's background and text from the CSS tokens, and an
ANSI palette for each of light and dark (darker in light, so yellow and cyan read on white); it follows the window's
theme as it changes. It fits its box, so a narrow window works, and the shell is told every new size.

**How it works.** No native Node module: node-pty would be built per architecture, and the Linux packages for x64
and arm64 are built in one VM. `lib/flowpty.py` (Python's standard library: `os.forkpty`, `select`, `TIOCSWINSZ`,
signals) starts the login shell (`-zsh`, from `$SHELL`) or ssh in a pseudo-terminal in the folder, with
`TERM=xterm-256color`, and relays it in frames over its stdin and stdout: a type byte, a 4-byte length, the payload.
In: typed bytes, a resize, "what is running?", close. Out: started, output bytes, the answer, the exit code, or why it
could not start. Binary output and a resize never mix. The main process (`main/terminals.ts`, `Terminals`) runs it
with the Python flow runs on (python.ts) from the engine's `lib/` (the bundled copy in a package: lib/ is part of the
engine bundle-engine.mjs copies to Contents/Resources/flow; FLOW_APP_ENGINE's checkout in development; the checkout
above the app folder when run from source without one, as the e2e tests do), in the person's login environment
without the app's own variables. The window can ask for a terminal only for a card it names (the main process finds
the folder and the machine from the card's status), the home folder, a repository the app knows (its own list, or
one of the chats'), or one of Flow's machines; never a folder or a command line of its own. After that it sends only typing and sizes. With demo
data every terminal opens in a throwaway folder, `<temp>/flow-demo-terminals/<card>`, never a real repository.

IPC: `term-list`, `term-open {where, size}`, `term-attach` (the kept output and its end offset), `term-busy`,
`term-restart`, `term-close`, and one-way `term-input` and `term-resize`; to every window, `term-data {id, at, data}`
(`at` counts every byte, so a view drops what its attach already had) and `term-state` (a TermInfo, or `{id, closed}`).
Try it's own pane for a CLI (section 26), the terminal that runs the software, stays as it is: it is the Try it view,
not one of the person's terminals, and opens in the browser pane's place.

Code: `lib/flowpty.py`, `app/src/main/terminals.ts`, `app/src/shared/terminal.ts`, `app/src/renderer/src/components/
Terminal.tsx` (the view, the panel, which panels show, the terminal buttons), `TermLinks.tsx` (every xterm's
links), App.tsx (the top bar's button, where the panel docks, Ctrl+`, ⌘K), `ssh.ts` (`ttyCommand`). Tests:
`tests/pty_test.py`, `app/tests/unit/terminals.test.ts` (with the real helper, and a card on another machine through
the stand-in ssh), `app/tests/e2e/terminal.spec.mts` (docs/ux/terminal-*.png, and card-terminal-*.png: the browser pane and a terminal
together), `app/tests/e2e/terminal-top.spec.mts` (outside a card: docs/ux/terminal-chat-*.png),
`app/tests/e2e/terminal-machines.spec.mts` (on another machine without a card, through the stand-in ssh:
docs/ux/terminal-machines-menu.png), `app/tests/unit/ssh.test.ts` (Try again while a connection waits to retry),
`app/tests/unit/term-links.test.ts` and `app/tests/e2e/terminal-links.spec.mts` (links, clicked in a real
shell's output).

## 40. Replay a test: the recording (0.4.2, step 1 of 4)

A browser test should become a place a person can step into, not only a video: Flow plays the test again in its own
browser and the person takes over at any point (the plan: replay, then Pause and take over, which is final). This
first step only records; nothing shows in the app yet, and no command changes.

**What is recorded.** Every browser test of a headless test pass (`flow test`, the pass of `flow run` and
`flow review`), on any tool that runs it, with a video or without (0.5.12), becomes `test-replays/<ID>.json` (shape:
app/docs/shapes-replay.md): the page it started on, its lead-in (the browser actions before it, typically the
sign-in), its steps under the names the report gives them, each with its actions and when the first of them ran
(`times`), and how to set it up again: the report's `setup` requests, else `needs` in plain words, and the values that
must be new on every run. A test's commands and requests are read from its own exchanges (section 19), never from here.

**Read by the engine, never written by the agent.** The test pass already streams every tool call and result
(section 30's activity, `pump_stream`). Beside it, `lib/flowreplay.py` `Capture` reads each Playwright MCP call and
its result's "Ran Playwright code" section, Flow's own reporting calls (`scenario_started`, `scenario_result`, and
`step_started`, new: the tester calls it before each step it will list in `steps`), and the commands that copy a
video as `<ID>.webm`. A video belongs to the scenario started and not yet reported when it starts (else the first one
started while it records), else the one its chapter title names, else the one its copy names; when the chapter or the
copy names another, the video gets no recording rather than a guess. A browser the watchdog restarted mid-video loses
that recording; the scenario's next video counts.

**A test with no video (0.5.12)** is bounded by its own `scenario_started` and `scenario_result`; where there is a
video, its bounds stay. Its lead-in is worked out the same way. One that opens a page first starts there, and one
started again counts from there. Whose action it was is never guessed: another test reported between the two, or a
browser restarted on the way, and the test gets no recording. A test whose only browser work was a snapshot is a
browser test only when its report says so (`via: ui`).

**A test that only looked (0.5.12)** can be replayed: its start page, no steps, and, when the test shows one, the
place on the page it was about (`place`: the element it took a picture of, else scrolled to, else waited for; two
different ones keep none). A script that only scrolls is read as looking, unless the test then acts on that page: the
replay would not have scrolled. Only a test whose page isn't known is still `no_steps`. A recording kept as `no_steps`
by an earlier Flow reads the same way while its pass's `test-capture.jsonl` is still beside it (`load`).

**Never code to run.** A strict parser reads each code line into structured actions: goto, click, dblclick, fill,
type (pressSequentially, keyboard.type), press, check, uncheck, selectOption, hover, setInputFiles or the file
chooser's setFiles (a file in the task folder), and waits, each on a chain of getByRole, getByText, getByLabel,
getByPlaceholder, getByTestId, a CSS locator, frames, first, last, nth and filter by text. Arguments are literals.
Checked against what @playwright/mcp 0.0.86 prints (single-quoted strings, JSON's double quotes in waits,
multi-line click options, `exact`, regular-expression names, `contentFrame()` for frames). Anything else (a page
script that may change the page, going back, a click by position, a dialog answered, switching tabs, getByAltText) makes the test not
replayable, with why as a reason code (`reason`, one of lib/flowreasons.json's `cant_replay.*`: script, mouse, dialog,
tabs, file, password, secret, other), worded by the terminal and the app, never guessed from words; it still counts
as tested. Recordings from 0.4.2 to 0.5.7 kept the reason in words (`why`); reading one gives its code
(`lib/flowreplay.py` load). Calls that only look (snapshots, screenshots, console) are left out.

**A page script that only reads** is left out too, and one that only scrolls is a `scroll` step (0.6.6). A tester reads
the page with scripts all the time (its text, a size, a style, how long something took), so a test isn't refused for
one. `reads_only` says so of a script only when every word it calls or sets is on a short list of ones that change
nothing (`querySelector`, `getBoundingClientRect`, `getComputedStyle`, `performance.now`, `map`, `Math`, …), it assigns to
nothing but its own variables, and it is whole; anything else, a word not on the list included, may change the page, and
the test isn't replayable (`script`). A name both Playwright and testers give a button, `role=button[name="Save"]` or
`text=Save` in a `locator`, is read as `getByRole` and `getByText`, with the same matching.

**Secrets.** The stack's login password is never kept: typed, it becomes a reference the replay reads from the login
file then; in setup it is `{{login_password}}`; anywhere else the test is not replayable. A password typed into a
password field that is not one of the report's `logins` makes the test not replayable. The captured stream
(`test-capture.jsonl`) holds parsed actions only, and no password at all (0.5.12): it says that a secret was typed, and
into what. Which it was stays in the memory of the process that runs the pass, until the report names the test's own
accounts: theirs goes into the recording as before, any other nowhere. (What a pass typed before it was stopped, a later
process that continues it doesn't know: a test that signed in then is replayable once it is tested again.)
An address is kept without a sign-in in it, and without its query when that carries a credential; a test that opens
such an address is not replayable (`secret`).

**Which fields are secret (0.5.12).** Those for a password or a one-time code: as the page says it (the input's type, or
its `autocomplete`), or its name does. A snapshot gives a field's role and name only, so `lib/flowfields.js`, run in every
tab like the address strip, adds the page's word to the snapshot's text (`[type=password]`), and nothing to the page. A
filled field is found by the ref the tester used, else by what the recording's locator or the tester calls it. When
nothing says, the text is kept only on a page whose every field is known to be no secret one.

**Text typed by key (0.5.12)** goes to whatever has the focus, so it is kept only when that is known to be no secret
field. The snapshots say which field has the focus; the fields a test fills or clicks by name do too. After Tab, a click on something else, a key that may do
anything (Enter, a shortcut) or a page script the focus isn't known, and then the text is kept only when every field on
the page is known and none is, or may be (no name, a frame not looked into), a secret one. Otherwise the capture and the
recording say only that a secret was typed there, never its characters or how many, and the test isn't replayable
(`password`) unless it was the login's or one of the test's own accounts'. The test log hides the same text and keys, and
the code of a page script that types is not kept.

**Kept like the videos.** A pass of every scenario replaces the folder; a rerun replaces only its scenarios'
recordings, and one that no longer used the browser loses its old one; steps a run didn't replace go on the test's
shelf (section 19, "Nothing is deleted until something replaces it"). A malformed file is dropped, never fatal, as a
malformed login in a report is; so is a malformed `setup` or `needs` in the report (`validate_test_report`), which
stays valid without them. Only a headless pass records: a pass in the terminal, the hand-off of a step to the person,
and verify mode (`flow finish`, Claude in Chrome) keep none. Each browser test they give a result for says so where its
recording would be (`replays_settled`, `flowreplay.write_none`): `terminal_run` or `final_check`, and `unclear` for one
of a headless pass whose steps couldn't be told from another test's. raise-pr never includes them.

**A start of its own (0.6.6).** The tests of a pass share one browser, so a test begins on the page, and signed in as
the account, the one before it left. A replay has neither, so the recording says how to get there (`segment`): a
lead-in, or a sign-in, that began in the middle of a page opens that page first; a test that signs in nowhere gets the
pass's last sign-in before it; and so does one that signs out as part of the test, which was signed in when it began.

Decided here: going back, reload, getByAltText and getByTitle are outside the accepted forms (the plan's list), so a test
using them is not replayable until they are added.

**With no stack: what the pass runs.** A change that can be checked by running something gets a test pass; a missing
manifest is no reason to skip one. `lib/flowsuites.py found` (bin/flow `project_suites`) looks in this order, and the
first of them the repository has is the pass:
1. the test commands its manifests say (`pytest`, `npm test`, `go test ./...`);
2. a test target in a Makefile, justfile or Taskfile, and a test script (`scripts/test`, `bin/test`, `test.sh`);
3. test files that nothing says how to run: a `tests/` or `test/` folder of them, or at the top;
4. with no tests at all, the command the repository is for: an executable script at the top or in `bin/`, or one that
   package.json or pyproject.toml installs. Scripts that install, build, publish or start something are never taken
   for it.

The tester is told what was found and where, with a command only where the repository has one, and works out the rest
from the files; Flow never makes one up. Nothing is run while looking, and it costs one `git ls-files` and a few small
reads, so the status asks too: a card skipped once for having nothing to run offers its test, not the setup, once there
is something (`test_owed`, `no_stack_now`). Where only a command was found (`own_command` in the test step), the skill
checks each scenario by running it, recorded, and there is no "the project's tests" result. A repository with an app
and no tests (a compose file, a Procfile, a dev server's script) is not tested through its scripts: it is skipped and
offers to set the app up, as one with nothing to run does. One with an app and tests runs them and still offers it.

**With no stack (0.5.12).** A pass on the project's own tests (`suite_lines`; the skill's "No stack") may still be
about a page: the project's docs, a static site. It had no browser because it was made for libraries, so a page was
checked by a script of the tester's own, which leaves a person nothing to step through. It now has one, recorded like
any other: always headless with a profile in memory, in every browser mode, so nothing opens on the person's screen and
none of their sign-ins are in it; never the shared Chrome, so it takes no claim on it. It reaches nothing the tester's
shell doesn't already; which pages to open (what the project serves itself, or a public page the change is about) is
said to the tester, not enforced. A pass that never calls it starts no Chrome, only the idle Playwright MCP beside
Flow's own. A machine without `npx` keeps the pass as it was, with no browser. The server a tester started is gone by
the time of a replay, so the test's `needs` says how to start it again, port and all. The skill says once, for every
pass, to check what a person could repeat (a command, a request, a page) one at a time, never in a script of its own.

Code: `lib/flowreplay.py`, bin/flow `keep_test_replays`, `test_browser_args` (`own`), `slot_login_password`,
`replay_fields`, `pump_stream`'s `tap`; `lib/flowtestmcp.py` `step_started`; skills/implement-plan (Replayable steps,
`setup`, `needs`, `fresh`).
Tests: `tests/replay_test.py`, `tests/run.py` `test_replay_record_test`, `suite_pass_test`, `suite_page_test` and
`nothing_said_how_test`, `tests/unit_test.py` `found_to_run_test`, `test_extras_test` and `browser_test`, `tests/scenarios_test.py`, `tests/hostile_test.py`.

## 41. Replay a test: the replay itself (0.4.2, step 2 of 4)

`flow replay [<task>] <ID>` plays one test again from what was recorded of it, live, so the person can watch it and
take over where it is: what it did in a page (section 40) in Flow's own browser, in a tab of its own, and, since 0.5.12,
the commands it ran in a real terminal (below). Every test of a card can be replayed or says why not. It is not testing: a replay that plays to the end
changes no result and proves nothing. No other command changes. Step 2 built the engine, the routes and the outcome
step 4 will read; step 3 the app's part ("In the app", at the end of this section).

**Order.** It plays the recording as this replay needs it (`lib/flowplay.py` prepare): every value the report marked
`fresh` gets a new one in the same shape (`flow-test-acme-7k2` becomes `flow-test-acme-q4x`, an email keeps its
domain) and that one goes everywhere the old one was, in the setup and in the steps; the pages move to where the app
runs now (the recording keeps the `app` and `api` addresses it ran on). Then:
1. **Setup.** The recorded `setup` requests go to the slot's API again, in order, sharing cookies, with the login
   file's email and password where they say `{{login_email}}` and `{{login_password}}`.
2. **The fallback.** A test with only `needs`, or whose setup fails, gets a quick agent (`replay-setup`, Testing's role
   in section 33): it is told what the test needs (or which request failed and what the requests make), the fresh
   values to use, the app's and the API's addresses, the login file's path and the report's test accounts, and has
   the Playwright MCP on the same browser. It answers in a file (`.pending/replay-setup-<ID>.json`: ready, or why not), within
   five minutes. If it can't, the replay ends with "Couldn't set up this test: <why>" (not a test failure; step 4).
3. **The lead-in** (the sign-in, mostly), quickly and not shown as steps; a lead-in that fails is a setup that failed
   ("the sign-in didn't work: …"), as is a start page that doesn't open. It works **whoever Flow's browser is signed in
   as** (0.6.6, `reach` in lib/flowplay.js), since the last replay, a test pass or the person left it signed in, signed
   out, or as someone else. Until then a test that signs in replayed once, left the browser signed in, and failed from
   then on with "no Email field on the page". Up to the sign-in form (`plan.signin`, from `flowreplay.signin_at`), it
   does what the test did where that is on the page; goes straight to the form where the page shows that instead (there
   is no Sign out to click when nobody is signed in); and where neither shows within three seconds, someone is signed in
   where the test wasn't: it signs the app out and starts over. That takes the app's cookies first (then those of a
   sign-in site it is sent through), and what its pages stored only when that wasn't enough, so a tip already closed
   stays closed. It touches only the app's own host and
   this machine's (the stack's own sign-in site), never any other site: the person may be signed in there. A test whose
   sign-in is one of its steps gets the same before its first step.
4. **The start page, then the steps**, about a second apart (`PACE_S`), each action with up to ten seconds of
   Playwright's own waiting, shorter than its default because a person is watching. After each action (in the
   lead-in too) the page settles as it did under the Playwright MCP while the test was recorded: half a second, then
   the page load if the action navigated, or else the requests it started (five seconds at most). Without it a
   sign-in's request was cut off by the address the lead-in opens next (found by the real check).

**The player.** `lib/flowplay.js` drives the browser over CDP with the Playwright the pinned Playwright MCP brings:
bin/flow runs it as `npx --prefer-offline -y -p <config playwright_mcp> node lib/flowplay.js <plan>` (`npx`, which every
npx start goes through, a test pass's browser too), the same npx
install the test pass's MCP uses (the npx cache key is the package), so any machine that can test can replay, with the
npm registry answering or not (0.5.12: npx asked it on every run, over a minute when it didn't), and the packaged app
does the same (it carries lib/ with the engine; Node and npx come from the login shell's PATH, as for the MCP). It
takes only the recording's validated actions, each mapped to one Playwright call; nothing is evaluated. Its plan file
can hold the login password, so it is readable only by the user and removed as soon as the player says it read it.
It opens its own tab in the browser's default context (so the browser's sign-ins are there), reports each step on
stdout, and never closes the tab: when it ends, or is killed, the page stays as it was. Its own tab is the only one it
waits for (0.5.12): connecting looks into every open tab, and one that doesn't answer (a stuck page, a machine short of
memory) ended the replay as "Flow's browser didn't answer".

**A test's commands, in a real terminal (0.5.12).** A test of a command line, a library or a script is replayed as a
browser test is: its commands run again, for real, in a terminal the person watches and can take over
(`lib/flowcommands.py`). Before, only browser tests had a replay, and a test of commands showed their recordings with
no word about it. What runs is read from the card's own recordings (`flow rec` keeps with each command its arguments,
its folder, what the test had set in the environment and what was on its input; docs/shapes-replay.md), never from the
window or a request.
- **One session.** Each command shows after a prompt and runs with that terminal as its own, in the folder it was
  tested in, about a second after the one before, with this replay's fresh values, the app where it runs now and the
  login file's sign-in filled in as it starts. `flow replay` in a terminal of the person's own does the same.
- **How a command ends** is compared with the recording. One that worked then and fails now ends the replay there
  ("it failed (exit 1), and it worked when the test ran"); one that failed then and ends otherwise is said, and the
  replay goes on, as the test did. Neither marks the test nor is called out on the card: how a command ends hangs on
  what earlier runs left behind as much as on the change. One the recording cut runs as long as it did then.
- **Take over** stops nothing: the command in front stays there and takes the person's keys, no other starts, and once
  it ends (at once, when none runs) the terminal is the person's own shell, in the test's folder and environment. It
  can be taken over after its end too, for as long as it is open. Stop, or closing the tab, ends the command with
  everything it started.
- **A test with a page and commands** plays both, in the order they ran (the recording's `times` against each
  command's), going back to the page it left. A part that can't be replayed is left out and said, never the whole test.
- **It takes its turn** like any work on the card's code and app (section 43): its terminal opens at once, says what it
  waits for, and nothing runs before.
- **Ending the card ends it** (Done, a merge, a delete), taken over or not: a replay's terminal is beside the card's
  work for as long as its process lives (lib/flowres.py `beside`), and a page the person took over is given back.

**A step that can't be done** ends the replay there, the page left as it is, with the step and why in plain words:
"Couldn't do step 4, Save the invoice: no Save button on the page". Why comes from Playwright's error by kind
(nothing matching the step's target, more than one, disabled, a page that doesn't open), named from the target
(`Save button`, `text “Team created”`, `field labelled “Email”`), never Playwright's own words.

**Where it goes.** `replay` events in events.jsonl (started with the step names, setting_up, step n of N, ended with
`why`: done, taken_over, stopped, broke, setup, and a `message`), the terminal's lines, and the test's state file,
`replays/<ID>.json`, which keeps how its last replay ended and for which recording (`recording`, the recording's
`recorded`): step 4 reads a `broke` there to call it out, and a newer recording (Test again) makes it not current.
A replay whose process went away while playing reads as stopped where it was. Shapes: app/docs/shapes-replay.md.

**Take over and Stop.** `flow replay --stop` (POST `/api/tasks/<t>/replay/stop`) ends the card's replay at once: the
replay process kills its player's process group (npx and node) and any setup agent, keeps how it ended and exits;
one that doesn't within five seconds is ended by the stop itself. The tab and its page stay as they are. With
`--take-over` (`{take_over: true}`, the app's Pause and take over), the browser is the person's from there: that is
how the engine knows the person took over, since the input itself goes from the app straight to the browser (section
4). Their turn lasts until they close the replay (`--stop` again, `closed`), its tab is closed, Flow's browser stops,
or an hour passes (`HOLD_MAX_S`, so a forgotten one never holds Flow's own tests for ever).

**One user of the browser at a time.** Flow's browser is one per machine, so this is per machine. A test pass in the
shared browser and a chat turn given it say so while they run (a claim per process in the browser's folder,
`users/<pid>-<kind>.json`, dead with the process), and a replay doesn't start meanwhile: "Flow is testing; replay
when it's done.", "A chat is using Flow's browser; replay when its reply is done." (409 from the route, a refusal in
the terminal). A new replay stops one already playing, on this card or another: the person's last click wins. Flow
starts no test run by itself (section 18), so nothing else waits on a replay; what the person starts themselves (Test
again, Show it working, a run's own test pass) is not held.

**Claude in Chrome.** A terminal whose machine uses Claude in Chrome and has no Flow browser open has nothing to play
in: `flow replay` says "Replay needs Flow's own browser, and this machine uses Claude in Chrome. Flow can't play a
test in it. In the app, Flow's browser is there." (`cant_replay.chrome_extension`), and `--status` says it isn't
offered. In the app the service always has its browser (it opens it for the replay, as for a test).

**The app not running** is never a reason not to replay (0.5.8). A replay drives the card's app, so it holds it as a
test pass does (lib/flowintent.py `replay.start`, `app: drive`); when the app isn't running, the replay starts it
first, as a test pass does, and says so: the test's state and the view's `now` hold `setting_up: "app"` meanwhile, a
`replay` event says `setting_up` with `how: "app"`, and the tab says "Starting the app: <test>". An app that doesn't
start ends the replay as a setup that didn't work ("the app didn't start. Try it starts it and shows why").

**Why it can't be replayed** is a reason code, never words to read (0.5.8): a test whose recording has a step Flow
can't repeat (its recording's own code, above), one whose last run says why it left no steps (`terminal_run`,
`final_check`, `unclear`, section 40), a browser test nothing was recorded of (`cant_replay.not_kept`: tested by a Flow
from before recordings, or by a pass that used no browser Flow reads; `flowplay.no_recording`), one that looked at a page
Flow doesn't know (`no_steps`), one whose commands Flow didn't keep or can't run again (`no_commands`, `hidden`: a
credential it doesn't keep, `input`, `folder_gone`, `script_gone`), one that only sends requests (`requests`), one with
no result yet (`not_run`), one that needs a terminal where there is none (`not_browser`), and a machine with no Flow
browser to play in (`no_browser`; `chrome_extension` in the terminal), which still replays a test's commands. The view sends each test's code with the engine's words for older
apps (`reason`, `why`), and the view's own when this machine can't replay at all; a refused start says the code
(the request's reason, flowowner `reason_of`), and the terminal says lib/flowreasons.json's sentence. Test again is the
fix where there is one: the pass that tests such a test again is told which of its tests couldn't be replayed and why
(bin/flow `unreplayable_lines`), and records them with steps a replay can repeat where the test allows.

**An earlier run's steps (0.6.6).** When the last run of a test left no steps to play, and an earlier run's are still on
its shelf (section 19), the test says why the last run can't be replayed and offers that one, by its day: "Replay the run
of Dec 15". The view sends it as `earlier` beside the reason, a replay of the test plays it (`flow replay` says so), and
its state carries `earlier`. The app may have changed since that run, so how it goes says nothing of the test's last
result: a step it can't do is said on the replay and is never called out (`save_state`), and the tab says whose steps
they are. A replay of the last run's own steps always comes first.

**On another machine** it is the same, as Try it is (section 26): the card's own Flow runs the replay with its own
browser and stack; the routes are per-card calls, which the app forwards to the card's machine (main/homes.ts), and
the pane shows that browser through the card's proxy.

| Route | Does |
|---|---|
| `GET /api/tasks/<t>/replay?terminal=1` | `{offered, why_not, reason, every, now, tests}`: every test with its last replay, or why it can't be replayed, and the card's replay now; `terminal` says the app can open one |
| `POST /api/tasks/<t>/replay/terminal` `{scenario}` | how the app starts a test with commands in the terminal it opened: `{argv, cwd}`; 409 with why as a code |
| `POST /api/tasks/<t>/replay` `{scenario}` | starts `flow replay <t> <ID>` detached (opening Flow's browser first); 202, or refused with why as a code: 404 for a test with no recording (`cant_replay.not_kept`, `not_browser`), 409 for one that can't be replayed (its code) or no browser (`no_browser`) |
| `POST /api/tasks/<t>/replay/stop` `{take_over?, scenario?}` | `flow replay <t> [<ID>] --stop [--take-over]`: `{result: taken_over \| stopped \| closed \| not running}` |

**The test log hides passwords** (found in step 1): the log rendered from the pass's stream showed tool inputs and
the first lines of each result, where a typed password could be. `Capture.mask` now hides the login file's password,
the earlier report's logins, and from the moment it sees one, each password typed into a password field, filled in a
form's password field, shown filled in the MCP's code, or sent as a password by a command.

Code: `lib/flowplay.py`, `lib/flowplay.js`, `lib/flowcommands.py`, bin/flow `cmd_replay` and `replay_*`, `browser_claim` (in `run_test` and
`run_turn`), `pump_stream`'s mask, lib/flowapi.py `replay_view`, `replay_start`, `replay_stop`, `replay_holds`;
lib/flowrunners.py (replay-setup under Testing). Tests: `tests/play_test.py` (fresh values, setup, the browser's
users, states, and the player in a real headless Chrome on a stand-in page: a full replay, a step whose button
changed, a stop mid-replay; skipped where there is no Chrome), `tests/run.py replay_play_test` (`flow replay` with a
stand-in player and agent: the whole replay, fresh values, setup failing to the agent, the agent failing, a step that
can't be done, Stop, take over, busy, Claude in Chrome, the routes), `tests/commands_test.py` and `tests/run.py
replay_terminal_test` (commands in a real terminal: taking over at each moment, Stop, waiting, a login), `tests/run.py
suite_replay_test` and `suite_page_test` (a pass with no stack, from its test to its replay, and one with a page and a
command), `tests/ended_test.py` (the card's end),
`tests/replay_test.py mask_test`, `tests/run.py test_replay_record_test` (the pass's claim, the log).

### In the app (0.4.2, step 3 of 4)

**Replay, beside the recording.** Every test that can be replayed gets Replay beside it, wherever the card shows that
test: a behaviour's detail (its test, and the journeys of a behaviour row) and Your step, and since 0.5.12, quietly,
each row and tile of Behaviour that shows it, each line of a checklist and each recording among several. A quiet one
is small and muted, in the top corner of the picture, so a page of many rows still reads as the behaviours; it replays
the test that shows the row's failure, else the one whose picture it is. An item with more than three tests to
replay shows the first and "Replay another of its 7 tests". Its hover says what it does ("Runs this test again in front
of you, step by step. Take over at any point to use it yourself."), and what came of a press is said once, beside the
control pressed. A recording is watched (Watch, section 47); a test is replayed.
A test that can't be replayed says why there instead, in words on the page (never only on hover), and what the person
can do, with the button where Flow has one (0.5.8; it said only "Can't replay this test", why on hover). The words are
the app's, one entry per reason code (shared/replay.ts `CANT_REPLAY`): what it is, what to do, and its fix:
- a step Flow can't repeat: "Can't replay this test: it answers a dialog the page opened." then "Test again records it
  anew, avoiding that where the test allows." (the same for a script that may change the page, a click by position, another tab, a file
  or a password from outside the test's, one Flow keeps private, anything else);
- nothing recorded: "No steps were recorded for this test." then "Testing it again may record them.", never a promise (it
  said "Test again keeps them", and a run may again record none); where the run said why, that: "Can't replay this test:
  its last run, in a terminal, recorded no steps.";
- a page Flow doesn't know: "Can't replay this test: Flow didn't keep which page it looked at." then "Testing it again
  may record it.";
- its commands: "No commands were recorded for this test." then "Testing it again may record them." (and why it can't
  run them again, a folder or a file that is gone, a password or token Flow doesn't keep);
- it only sends requests: "Nothing to replay: this test only sends requests to the app." then "Its requests and answers
  show what it checked.", with no fix;
- no result yet: "Nothing to replay yet: this test hasn't run to its end." then "Once it has, it can be replayed here.";
- this machine can't replay (`offered: false`, with the view's code): "Replay needs Flow's own browser, which this
  machine's Flow doesn't run." then "Nothing on this machine can change that."
Test again is the row's own where the reason sits beside it (a behaviour's detail), else its own button: it waits its
turn with Cancel like every Test again, never refused. A card that can't test any more says only why. A refused Replay
says the same sentence (shared/reasons.ts takes its words from `CANT_REPLAY`). An older Flow sends words without a
code, which show as they are, with no fix. **No test is ever silent** (0.5.12): `replayOffer` answers for every test,
whatever its kind and whatever came of asking Flow (it is being asked, it couldn't be, with Try again, or this Flow
replays browser tests only). It said nothing for a test the engine didn't list, or when asking failed, so a person could
not tell a test that can't be replayed from a fault. `app/tests/unit/replay.test.ts` fails when the engine can send a
reason without words and a fix (none, or Test again), so a new reason can't arrive unexplained, and `tests/play_test.py`
when any kind of test, result or exchange has neither its steps nor a reason. Proof shown from another card (History, Followed) has no Replay: the replay is the card's own. While the
card's replay of that test plays, the same button says "Show the replay".

**Its own tab.** Replay opens the pane's replay tab ("Replay" in the tab strip; one per card, a second Replay replaces
what it shows): the step list (each step by name, the current one marked, the done ones ticked) beside the page, and
the toolbar's words: "Starting the replay…" (said at once, as every start in the app), "Starting the app: <test>"
while the replay starts an app that wasn't running, "Setting up: <test>" while the setup and the lead-in run, then "Replaying: <test> · step 4 of 9". The page is Flow's browser's tab the replay
plays in, shown as Try it shows it (section 4's screencast), pinned to that tab: the pane never follows another tab of
the browser, and a pinned tab that goes away says "The replay's page was closed in Flow's browser." The view comes
from `GET …/replay` every second while the tab is open (`shared/poll.ts`, as a card's progress is followed), and
every 15 seconds while a test is on screen; events.jsonl's `replay` events are the engine's record and the terminal's,
not what the pane reads, since the view already holds the step, the tab and how it ended.

**Hide steps**, first in the toolbar, over the list it hides, gives the page the whole pane, and **Show steps** brings
the list back; the toolbar still says which step it is at. The list is dragged wider or narrower by its edge (section
10, "Columns"). Both are kept for every replay, across restarts, and a test with no steps has no button. In a narrow pane the button is its icon, named
on hover. The replay fills the window as every pane does (section 16, "How wide the pane is"). Its page is never
connected again for any of it. `pane-sizes.spec.mts`; `docs/ux/pane-sizes-replay-{light,dark}.png` and
`pane-sizes-replay-steps-hidden-*.png`.

**A replay with commands** is the same tab with a terminal in the page's place (0.5.12): the step list beside it, the
same words and controls, "Waiting its turn: <test>" with what for and Cancel while other work goes first. The terminal
is read-only until it is taken over; then the keys are the person's, and closing the tab ends it. A test with both shows
the page or the terminal, whichever its step is in, with a switch between them once nothing plays. A part that isn't played is said under the toolbar ("This plays the
test's commands only. What it did in the page can't be replayed: …"), and a command that ended otherwise than when the
test ran is said once the replay is over ("Step 2 ended differently: it works now, and it failed when the test ran."),
with "A replay changes no result. Test again to check it." A replay whose terminal has ended has nothing to take over.

**Pause and take over** is the one control while it sets up or plays (while it waits its turn nothing runs yet, so
there is only Cancel). It sends `{take_over: true}`; from then the
toolbar says "Yours now" with Back, Forward, Reload and the address, the page takes the person's mouse and keys
through the same path as Try it's take-over, and there is no Hand back or Continue: it is theirs for good (Shift+Esc,
Try it's hand-back key, goes to the page). The step list stays, the step it was on marked as where they took over.
Closing the replay tab ends their hold (`POST …/replay/stop`, `closed`), so Flow's own test runs can start again.

**How it ends.** Played to the end: the page stays, every step ticked, "Replay finished. Take over to use it."
Stopped elsewhere: the engine's sentence, then "Take over to use it." A step it couldn't do: "Replay broke at step 2
of 5", the engine's sentence under it ("Couldn't do step 2, Click Export CSV: no Export CSV button on the page"), the
step marked, the page left where it broke. A setup that didn't work: "Couldn't set up this test", the reason, and "This
doesn't mark the test. Reset the app's data and try again." (step 4: plain words, no command). Take over is still there after each
(final, as above): `{take_over: true, scenario}` takes over the tab the ended replay left (its `tab` is kept in the
test's state), unless Flow is testing. Step 4's call-out on the card reads the same state; the toolbar's words for an
ending are where it starts.

**Refused** in plain words under the button, without opening a tab: "Flow is testing; replay when it's done.", "A
chat is using Flow's browser; replay when its reply is done." (the engine's sentences). A Flow too old for replays
says so: "This copy of Flow is too old to replay a test. Update Flow, then try again."

**Another machine.** The replay routes are per card (main/homes.ts), so a card on another machine replays there, in
that machine's browser, and the pane shows that browser's tab through the card's proxy, as Try it does.

**The demo** (`FLOW_APP_DEMO`) has a recorded test with a scripted replay on the Export members card and one that
can't be replayed (it answers a dialog, `cant_replay.dialog`). Nothing real plays: a stand-in page (an offscreen window of the app's own, invented pages) stands
in for Flow's browser, and the replay advances on a timer, or one step at a time for the e2e tests. The terminal
recordings of FLOW_APP_DEMO_CLI and FLOW_APP_DEMO_MANY replay in a real terminal, playing invented commands
(`main/fixtures-replay-cli.ts`).

Found by the real check: two replays of one test started in the same second looked alike (`started` is to the
second), so the second one's end read as the first's and the tab kept saying it was starting; each replay's state now
carries a `run` of its own, which the tab follows.

Decided here: Take over after a replay ended holds the browser as Pause and take over does (the engine's `stop
--take-over` with the test's id); a refusal is said under the button rather than in an opened tab; the setup hint
named `flow stack reset` because the app has no button for it yet (step 4 replaced it with plain words).

Code: `app/src/shared/replay.ts` (what each state says and which control it has), `renderer/src/replay.ts` (the view,
per card), `components/Replay.tsx` (the button and the tab), BrowserPane (the replay tab, closing it), `main/cdp.ts`
(`pin`), `main/standin-browser.ts` and `main/fixtures-replay.ts` (the demo), `main/service.ts`; engine: bin/flow
`replay_stop`, `flowplay.last_ended`. Tests: `app/tests/unit/replay.test.ts`, `app/tests/unit/cdp.test.ts` (a pinned
tab), `app/tests/e2e/replay.spec.mts` (screens: docs/ux/replay-playing, -yours, -finished, -broke),
`app/tests/e2e/replay-cli.spec.mts` (a terminal's replay, the quiet Replays; screens: docs/ux/replay-terminal-*,
-rows, -recording, -both-*), `tests/run.py replay_play_test` (take over after the end).

### A replay that broke (0.4.2, step 4 of 4)

A replay that couldn't do a step means the app no longer matches the test's recording: a regression, or a change made
on purpose. Only the person can tell which, so Flow calls it out and waits on them. It is not a test failure, and
nothing tries the test again by itself.

**Where it ends.** As before (step 2): the replay ends at that step, the page left as it is, the pane saying which step
and why. Nothing else in the replay changed.

**Kept until the person acts.** A `broke` ending also writes `replays/broke-<ID>.json` (the call-out: the recording it
broke on, when, the step, its name, why, and `ran`, the test's last finished run then). It is a file of its own so a
later replay that is stopped, taken over or can't be set up leaves it, and so it lasts across restarts and sessions:
every status reads it (`lib/flowplay.py callout`). It stops counting when:
- a test pass that ran the test has finished since (the test's `scenario_ran` is not the one kept; a call-out without
  `ran`: one that finished after it broke). The person's Test again is that pass; so is any run of it they start.
- a newer recording replaces the one it broke on (its `recorded` differs), or the recording is gone.
- a later replay plays every step (`done` removes the file). Decided here, as recommended: a replay that plays through
  shows the recording matches the app again, which is what the call-out was about.

**On the card.** The status carries it on the test (`test.scenarios[].replay_broke`, with the test's name) and on its
evidence in the record. The test's line in All N tests and the test under each behaviour row it proves show "Replay
broke at step 2", the step and why ("Click Export CSV: no Export CSV button on the page."), a line on what it means
("The app no longer matches its recording: a regression, or a change made on purpose. Flow doesn't test it again by
itself."), and Test again (the strong button, the line's own Test again hidden) and Replay beside it. The test's
result stays its own: a test that passed still says Passed, in its own colour. It joins what needs the person: one
item in the open list (kind `replay`, on Behaviour, `needs`, holding nothing), a stop `replay_broke` that holds
nothing (`blocks: false`), so the Next panel says it as a note ("The replay of “<test>” broke at step 2", See where it
broke, which opens Behaviour at the test) and the Behaviour tab counts it.

**What the test proved.** Until the person acts, the test's proof counts as out of date, so a behaviour proven only by
it is not proven, as with stale. The order, in `lib/flowrecord.py evidence_state` and `shared/record.ts
evidenceState` alike: a current check that fails beats everything; then the replay that broke, which beats fresh and
sits with stale (both read "out of date"); a test that fails and whose replay broke reads as failing, never hidden by
the call-out. The row's chip says "Replay broke" (not "Out of date", which would say the code changed), and why-not
says it in the engine's words: "The replay of the test “<test>” broke at step 2: no Export CSV button on the page.",
after what else holds and before what ran on older code.

**Nothing retries by itself.** Flow starts no test pass on its own (section 18), and a pass that is part of a larger
command leaves out each test whose replay broke, so nothing reruns or re-records it and its call-out stays:
- A pass inside a run whose own pass stopped partway, or inside a review of new commits (`narrow`), and setting a
  blocked test up by itself leave it out: bin/flow `run_test` takes the call-outs and tells the tester to leave those
  scenarios out, drops a result for one if the tester ran it anyway, and merges the rest as a rerun of them, so the
  left-out test's result, recording, video and `scenario_ran` stay as they were.
- Such a pass left with nothing to run starts nothing ("Nothing to run: … its replay broke").
- The person's own runs include it: Test again on it, `flow test --only`, and a full `flow test` they start by hand.
  Each of those, once finished, clears the call-out.

**A setup that didn't work** ("Couldn't set up this test") is said on the replay only: it writes no call-out, and
neither the test nor its behaviours are marked. Its hint is plain words, "Reset the app's data and try again.": the app
has no action that resets an app's data, so it names none, and no command, port, host or slot. One cause has words of
its own: the app didn't start (the replay starts it when it isn't running), where resetting its data is no help. The
engine ends that replay with its own code (`cant_replay.app_not_started`, kept as the replay state's `code`), and the
note says "Couldn't replay this test: the app didn't start." with "This doesn't mark the test. Try it starts the app
and shows why." (shared/replay.ts CANT_REPLAY, the same table as a test's reasons).

**Review cards** carry the call-out on the test and its evidence too, but have no open list (their status is built
apart), so the Next panel's note is a build card's.

Found by the real check: none of its own; the service's other automatic work (the walkthrough) ran the same with and
without a broken replay, and left the broken test alone.

Code: `lib/flowplay.py` (`save_state` writes and removes the call-out; `callout`, `callouts`), bin/flow
`replay_callouts`, `test_view`, `open_items` (`replay`), `needs_you_view` (`replay_broke`), `replay_ended` (keeps
`ran`); `lib/flowrecord.py` (`replay_broke`, `evidence_state`, `why_not`, `seen_state`); bin/flow `run_test`
(`leave`), `cmd_test`, `auto_setup_cmd`; app
`shared/replay.ts` (`toReplayBroke`, `brokeWords`), `shared/record.ts` (`replayBroke`, `evidenceState`,
the chip), `shared/tests.ts`, `shared/open.ts`, `shared/stages.ts` (the note), `components/record/ReplayBroke.tsx`
(the call-out), Tests.tsx and Evidence.tsx (where it shows), Chips.tsx; demo `main/fixtures-replay.ts` (`over`,
`FLOW_APP_DEMO_REPLAY_BROKE=<step>` to start with one) and `main/fixtures-open.ts`. Tests: `tests/play_test.py
callout_test`, `tests/record_test.py replay_broke_unit_test`, `tests/run.py replay_broke_test` (no test run and no
agent from the replay or the home service, the whole path with `flow replay`, `flow test --only`, a newer recording, a
setup that failed), `tests/run.py replay_broke_narrow_test` (a run's resumed pass, a tester that runs it anyway, the
person's runs, a run after new commits that tests nothing),
`app/tests/unit/replay.test.ts`, `record.test.ts`,
`stages.test.ts`, `app/tests/e2e/replay-broke.spec.mts` (screens: docs/ux/replay-broke-test, -behaviour).

## 42. Shown at once, refreshed quietly (0.4.3)

"Some views appear and then disappear randomly." A tab switch lost what a section had read, so the comments on your
pull request popped in seconds later on every return to Decisions; a status the engine could not finish building (the
record while agents write its files, the findings while a notes file is half written) came back as an empty one, so
tabs and rows vanished for a poll and came back; a board tile left the board when one card's status failed; a single
slow poll put up "Can't reach Flow" and took it down again. And reads waited on GitHub: every read of the comments
asked GitHub (2–4 s), and every five minutes one status read per card waited on `gh pr view`.

The rule: **a screen shows what is saved at once and refreshes quietly. A list only shrinks or empties when the data
says so; a carry-over never outlives its time limit; a failure is a quiet line in plain words.**

### The app: one store for what the views read

`shared/resource.ts` (`createResource`) keeps, per key (the card key the renderer uses, so nothing crosses cards or
machines), what was last read: kept across unmounts and failed reads, read once for every view that shows it, one
poll per key at the shortest cadence any view wants (`shared/poll.ts`), and the shown object kept when an answer is
the same (so an idle card no longer re-renders every 1.5 s). A `version` change reads again and shows the old value
until the new one lands. `renderer/src/resource.ts` (`useResource`) is the views' hook; `renderer/src/resources.ts`
holds the card's resources: its status (`taskStatus`, settled by `steadyStatus`, up to 20 cards kept), its
walkthrough and plan (`walkthrough`, read again when what it is built from moves), the comments on its PR
(`address`), its app (`appState`), and its replays (`replay.ts`). `useLastKnown` and Behaviour's own maps are gone.
Settings' Models, Review lanes and Testing (`renderer/src/settings-data.ts`, per machine) are held by App from the
session's first read, so Settings opens with them at once; a view that wants a value `fresh` (Settings, a machine's
AI tools) reads it again each time it opens, behind what is shown. Each of those reads starts a `flow` command in the
engine, and Models asks every AI tool whether it is signed in: a second or more, never waited on.

The transport is the caller's: a poll is one source. A push from Flow (renderer/src/push.ts) delivers a value with
`seed(key, value, { rev })`, ignored when its `rev` is older than the value held, or asks for a read with
`refresh(key)` at any time, and while its subscription is live sets the key's poll with `live(key, every)`: off
(`null`) or a long fallback. `kept: {read, write}` gives a key its first value from before the app was closed and is
told each one that comes in (the pickers' lists, section 14). The steady rules run on every value that comes in, whatever brought it. A click's
expected result is an overlay, `overlay(key, id, apply)`: a function laid over whatever value comes in, in the order
the clicks were made, until a value comes in that is known to include the click, the caller drops it (`drop(key,
id)`: the rollback of a failure), or its hold (`HOLD_MS`, a minute) runs out. A value that comes in meanwhile shows
with the overlays on top.

**What is shown never goes back in time**, on every key of every resource alike. A value includes a click when it
says so itself (`confirmed`: a status lists the request in `applied`), or when it was read after the engine answered
the click (`answered(key, id)`: each read has a number, the order they started in; a read under way at the answer may
have been taken before the engine wrote it, so its value shows under the overlay and takes none off). A value the
engine marks as behind (`behind`: a status it is building again, `stale`) includes no click, whenever it was read and
whatever it lists. Overlays go in the order they were laid: one whose click is included stays while an earlier
click's is still laid (answers come back in any order), so an earlier click's result is never laid over a later one's.
And a value older than the one held is ignored: by the engine's own count where a value carries it (`revOf`, a push's
`rev`), and by the order of reads where the person's own action answered with the whole value (`seed(..., { own })`).
The Review board's inbox is one such resource (`resources.ts` `inbox`): its three readers (the request that waits
for a PR to arrive, the reads while a review starts, Refresh) each give their answer to it, and the engine numbers
every answer as it puts it together (`rev`, `lib/flowinbox.py`), so a slower request's earlier answer is ignored.
A pushed `card` line is laid over the engine's last value (`base`), never over what is shown, so a click's result stays
the click's to take back. Work a click starts (a test run) is listed the moment it runs, on every read and pushed
line, before the rest of the status is built again to show it: a line that changes what runs leaves the status marked
`stale` until it is read again, and a request whose work is listed on a `stale` status keeps its own result until one
that isn't (`intent.ts` `listedRunning`), so its row goes from the click to the run with nothing between. The one step
back is a refused request's: its overlay is dropped, once, and the row says why with Try again (section 43).
`tests/unit/never-back.test.ts` drives random orders of clicks, answers, refusals, reads, pushes, rebuilds, and runs
from their click to their end, against each Flow the app meets and checks every row after every step;
`tests/e2e/never-back.spec.mts` watches the page in every frame after each kind of click with Flow slow and behind,
opening the choices that take a line first (a finding's Fix it, Drop and Later) to press what records them.

### Steady rules

- **The card's status** (`shared/steady.ts` `steadyStatus`): a part the engine marks failed this time (`record.error`,
  `findings.error`) after a good one shows the good one, and a PR answer without details for the same PR keeps the
  details. Each carry lasts at most `CARRY_MS` (a minute) of the same part failing; then what came back shows as it is.
  A list that is really empty, with no error, shows empty at once.
- **The boards** (`main/service.ts`, `shared/steady.ts` `tileRead`/`tileUnread`/`tilesListed`): a card whose status
  could not be read this time keeps its last tile; for under a minute as it was, after that saying "Can't read it just
  now" with nothing shown running. A card the listing no longer has is gone for real. Another machine that misses a
  listing keeps its cards, marked "Its machine isn't answering" (`main/homes.ts`).
- **Can't reach Flow** shows only after two failed reads in a row, or a failure with nothing good for three of the
  card's cadences (`staleness`); never for one slow or failed read.
- **Live progress** is laid over the status by the engine's write time (`written`), so the bar never steps back.
- **Tabs**: a card opened on How it's built stays there until the walkthrough's first read says whether it has one.
- **The inbox** keeps the PRs it last read when GitHub does not answer (`stale`, with `checked` still when they were
  read); signed out is real and clears them (`lib/flowinbox.py` `refresh`).

Failures are a quiet line beside the section's heading (`ui/feedback.tsx` `Freshness`): "Updated just now" for a few
seconds after a background read changed the list, "Couldn't check for new comments just now · as of 2m ago" while
reads fail. Never red, never the error's own words, and the list stays.

### The engine: reads never wait on GitHub

- **The comments on your PR** are served from what the last read of GitHub saved (threads.json, `flow address
  --threads --saved`), and GitHub is read again in the background at most once a minute per card; Accept and Skip
  run on the saved threads; after Post the app asks `?fresh=1` (app/docs/shapes-address.md).
- **A card's PR and ticket** are looked up in the background (`Api.lookups_later`); a status answers from
  `.pr.json` and `.ticket.json` at once and is built again when a lookup writes a new one. Refresh (`refresh_pr`)
  still waits for its own lookup.
- **The app's state**: `flow stack ls` answers from the last listing and lists again in the background once it is
  three seconds old; a listing that fails within 30 s of a good one keeps the good one (`lib/flowpreview.py`
  `listing`, `list_now`, `list_later`). An action's own check waits for a fresh listing and sees its failure.
- **Starting flow** costs a fraction of what it did: `lib/flowboot.py` runs bin/flow from its compiled code (section
  "Which Python runs flow").

Tests: `app/tests/unit/resource.test.ts`, `steady.test.ts`, `board-steady.test.ts`, `app/tests/e2e/steady.spec.mts`
(slow, failed and partial reads through `main/fixtures-net.ts`; the page watched over time by
`tests/helpers/steady.mts`), `tests/address_cache_test.py`, `tests/run.py address_app_test`, `tests/inbox_test.py
unit_test`, `tests/boot_test.py`. `app/tests/e2e/timing.spec.mts` reports click, tab-switch and card-open times
measured in the renderer (`tests/helpers/timing.mts`) against 100, 50 and 200 ms, without failing on them.

## 43. Nothing you ask for is refused because other work runs (0.4.3)

"You can't run flow test while a review is ongoing … these are two completely separate things." Every command
took one of a dozen named card locks (`.lock`, `.lock-discuss`, `.lock-pr`, ...) for its whole life, and the
service, the routes and the commands refused in some 28 places with "Flow is already running X on this card; try
again once it ends". A test pass waited out a review's write-up, Go ahead was refused while the walkthrough was being
written, a decision was parked in a queue while a discussion turn ran, and Fix it, Undo, Update from the base branch,
Mark done and the replay each had a refusal of their own.

The rule: **work waits only for what it really shares, and only for as long as that part runs. A wait is said once,
with what it waits for, roughly how long, and how to cancel. The person's records are written at once, whatever
runs.**

### Resources, not the card

`lib/flowres.py`. A step of Flow's work declares what it uses and how (`wants`, such as `{"code": "read", "app":
"drive"}`) and holds it for as long as that step runs. Two pieces of work wait on each other only when they want the
same resource in modes that conflict (`COMPAT`); the card itself is never a resource.

| Resource | Modes | Who holds it |
|---|---|---|
| `code` (per worktree: every card in it shares one) | read (shared), write | a test pass, the reviews and Open the PR now (its commit moves the branch, never a file) read; implementing, fixes, an editing turn and Update from the base branch write |
| `app` (the card's slot) | drive, restart | a test pass, a UI review, a replay drive it; a test's setup (Go ahead), Fix it with Flow restart it |
| `profile` (the repository's) | read, write | stack-init writes |
| `browser` (the machine's) | tab (shared), whole | a chat turn takes a tab; a replay takes the whole browser |
| `docker` (the machine's storage) | use (shared), clean | a build or a slot starting uses it; the storage clean-up takes it alone, only when free, and gives it up when a build comes (section 13) |
| `conversation:<id>` | turn | one agent conversation: a chat, a thread, the build, the review, a round of comments |
| `post`, `walkthrough`, `merge-check` | x | posting to GitHub, writing the walkthrough, one merge check |

`code` is per worktree on a card across repositories too: a post of review replies waits only for what holds the code
of the repositories whose PRs it answers (bin/flow `post_wait`, section 21).

A command holds its conversation for its life and takes the rest step by step (bin/flow `hold`, `step`,
`holds_while`): `flow review` holds its reviews' code read, then the app for its test pass, and only the walkthrough
for its write-up, so a test pass or a Go ahead runs beside the write-up and a second test pass waits only for the
review's own. The running code of each step (`running.review.test`, `running.review.writeup`, ...) is a reason code
in `lib/flowreasons.json`.

### One registry of what runs

Every holder writes a claim, `<card>/.res/holders/<pid>-<seq>.json`, and keeps a flock on its own lock file while
it holds; liveness is that flock, so a killed command frees what it held at once. The claims are the card's
registry: what runs, what it holds or waits for, who started it, and how to stop it (`holders`, `holding`,
`running`). Every "is something running" read in bin/flow and the service reads it (`holding_res`, `others`);
nothing globs `.lock*` files any more. A live `.lock*` file from a process started before an update is read as a
holder of what its name stood for (`LEGACY`), for one release.

Waiting is first come first served, the person's work before Flow's own, and nothing holds one resource while it
waits for another, so there are no deadlocks. A waiting claim is in the registry too (`waits`: the resource, what it
waits behind, and roughly how long), so a status can say what a request waits for.

### Waits said once

A step that has to wait says it once (bin/flow `waiting_line`): one line in the terminal in the reason's own words
(`wait.app`: "Waiting for the review's test pass to finish with the app (about 10 min). Press Ctrl+C to cancel."), a
`waiting` event, and a line in the turn's stream for a command the app streams. When the wait ends, a second
`waiting` event says how long it took. No wait has a time limit: Ctrl+C, or the app's Stop, cancels it. Open the PR
now's "waiting for the code" note comes from the same wait.

### A wait is not a step

No work shows a step, a count or a clock before it has what it waits for. One rule for every command, applied where it
waits: `hold`, `step` and `waiting_line` tell the command's progress (bin/flow `progress_turn`, lib/flowprogress.py
`Ticker.turn`), so starting a command starts neither its first step nor its clock. Until it holds what that step needs,
its progress is `waiting` with what for (docs/shapes-progress.md); then the step starts, from zero. A wait later on
keeps the step it had reached, with no clock, and the time waited is no part of how long the step took. Building,
testing, final checks, the walkthrough, follow-up rounds, drafting and posting comments and replies, bringing in the
base branch, Fix it (lib/flowapi.py `fix_turn`) and Open the PR now all go through it.

On the card, what waits never stands in for what is at work (shared/running.ts `waitOf`, `waitingRun`, `runsInTurn`):
- The Next panel names the command at work. While the card's own command only waits, it names what goes on beside it:
  the check of the edits, the fixes being made, or the edit in the chat (shared/intent.ts `goesOnBeside`).
- What waits is one quiet line under it, after what runs: what it is, "Waiting for edits to finish (about 4 min)"
  (shared/reasons.ts `waitingLine`) and Cancel. With nothing else at work the panel's sentence names it and the line
  says only the wait.
- Each running line says how many of its batch are done ("6 of 10 reviews done"). Flow's reply in a chat, never a row
  otherwise, is one while the card's work waits behind it ("Making edits in the chat"), stopped in that chat.
- A command an older Flow gave a first step and a clock as it was asked for reads the same way: what its entry waits
  for decides (`withWaits`, where the app reads the status).

Tests: `tests/progress_test.py` (every command: a wait has no step and no start time, then step 1 from zero),
`tests/run.py pr_now_test`, `tests/norefuse_test.py`; `app/tests/unit/waits.test.ts`, `reasons.test.ts`; e2e
`pr-now-waiting`.

### The person's requests: intents

`lib/flowintent.py`, `lib/flowowner.py`. Every action is an intent `{id, kind, args}`. Records (a decision, a mark,
a title, an answer) are written at once. Work that wants resources starts at once when they are free, or is saved
and started by itself once they are, as the person asked; a saved request that is no longer needed by then is said
once (`not_needed.*`) and dropped, and one that fails stays failed until the person asks again. `flow home` keeps one
owner per card that carries out its intents one at a time and keeps the card's `rev` (counted up from the clock, so
a service started again goes on above the last one's: the app ignores a status older than the one it shows); `POST
/api/tasks/<card>/intents`, `GET` the same (`{entries, intents, applied, rev}`), `DELETE .../intents/<id>`. A card's
status carries the same live sections, but its `applied` is only the requests that status shows the result of
(lib/flowowner.py `status`): a current status, those applied before its stamp was read; one still being built again
(`stale`), those applied before its own build read its inputs, never one applied since. A pushed `card` line lists
none: it carries no status. So a click's own result is never taken off the card over a status from before the click
(tests/feed_builds_test.py `shown_requests_test`). An app
that sends `X-Flow-Intents: 1` gets the older routes answered as the intent they stand for, never a 409 for busy.
A request merged into one already saved answers with that one (`merged: true`) and the reason `not_needed.saved`
(`{what}`: what it waits for). Why a saved one is no longer needed: `not_needed.test_ran` (a test pass since ran the
step it was for, `{scenario}`), `not_needed.not_waiting` (the person marked it), `not_needed.posted_already` (every
reply a Post would post is up), `not_needed.running`, `not_needed.pr_open`, `not_needed.not_due` (work Flow started
by itself whose set is no longer the one due, below).

The same records from a terminal go through the owner too while `flow home` runs: `flow title`, `flow dismiss`,
`flow pr --add/--drop`, `flow address --decide/--undo`, `flow decide`, `flow test --mark` and `flow record
--add-decision/--add-evidence` ask it (`bin/flow owner_write`, the intent's `from` is `terminal`), and it runs the
same command for them (its route, with `FLOW_OWNER_CALL` set, so that one never asks back); the terminal prints what
that answered, the same words or JSON either way. With no `flow home` the command writes the files itself; the files
are the same either way (`tests/run.py cli_parity_test`). A refusal from the owner is the command's own; a call that
times out is not written a second time.

### Work Flow starts once it is due

Some work is not a click but follows from one: a review's comments are drafted once every finding is decided (and
drafted again once a decision or a thread touched a draft), Comment on all clear defects posts them together once they
are all drafted, and a build card's decided fixes are made once nothing serious is left to decide (from a finding's
button or its own thread, or a decision recorded after the build). None of it is a page's effect, which would run only
while that page is open (0.5.10: a review's comments were drafted only once the person came back to the card), nor a
side effect of reading a status, which happens only while an app window shows. The card's owner starts it
(lib/flowintent.py `DUE`, lib/flowowner.py `check_due`):

| Due work | Due when (from the card's status) | Waits for (`held`) |
|---|---|---|
| Draft the comments (`start.draft-comments`) | a review card not ended, every finding decided (once the review is up: nothing new to decide), and findings to draft or drafts gone stale (key: their ids and each stale draft's `stale_key`) | only another `flow comments` (its conversation): what was decided is drafted whatever else happens on the PR (a review or follow-up round running, the author pushing) |
| Make the fixes (`fix.make`) | a build card not ended whose `findings.fixes_due` is true (key: the decided fixes waiting) | its resources only (the code) |
| Post together (`post.comments {together}`) | the person's own request, saved at the click (`intents.json`, so it survives a restart) | each of its decisions drafted, none still to draft or to draft again, no `flow comments` running, read from a status built since the click |

The owner checks the table from each status it builds, on its own thread (every tick, once per build): a records-only
request (`_records`) and work ending (`finished`) build the status again, and the owner builds the status of a card
nobody reads (`Api.status_fns`). Each set of due work is one intent whose id comes from its key (`due-<kind>-<hash>`),
so it starts once: the same id again answers what it did, intents.json keeps it across a restart, and one that failed
or was stopped waits for the person's Draft again or Try again instead of starting over. A saved one whose set is no
longer the one due is dropped (`not_needed.not_due`), and it never starts from a status built before what runs on the
card last changed. Every page shows it from the card's requests (`s.intents`); `app/tests/unit/intents-inventory.test.ts`
fails if an effect in the renderer starts work.

The service's upkeep is the owner's too (`Api.upkeep`, after each status it builds): the PR and ticket looked up again
(and the card cleaned up after once its PR merged), the base branch fetched, and, once nothing the person
asked for waits, Flow's own check of a PR's new commits and the walkthrough written again, each with its own rate limits
and settle windows. A status read starts none of it. With nobody looking, the owner looks at every card each
`UPKEEP_S` (60 s), building its status again only when what it is built from changed (the upkeep reads the time
itself), so all of this runs with no app window open. A saved request blocked by another card's claim on a shared
resource (the machine's browser, a stack profile) is looked at again as soon as that claim frees (lib/flowowner.py
`_outside`).

### Notes a turn and the person both write

A discussion turn, a chat turn that may edit, the address session and Fix it no longer own discuss-notes.md,
address-notes.md or replies.md for their turn. The turn edits its own staged copy (`lib/flownotes.py` `stage`; the
prompt names that copy, `kept_notes_line`), and when it ends Flow merges it into the file as it is then (`finish`:
three-way, item by item, the person's version winning where both changed one). Decisions, Undo, and thread decisions
go to the file at once under its short lock (`notes_locked`, re-entrant within a process). `decisions-queue.json`,
`apply_queued_decisions` and the "Saved. Flow applies it when its current work ends." toast are gone: a decision is
recorded the moment it is made.

### Marks during a test pass

Marking a test (passed, failed, can't test) while a test pass runs writes the card's test record at once (the
scenario keeps the step that was asked, `step_asked`), and also keeps the
mark in `test-marks.json`. When the pass's own report lands (`accept_pending`), the marks are applied again to the
scenarios still waiting on the person (`keep_marks`); a scenario the pass ran again keeps the pass's result, with a
note saying so.

### Every click answers at once (the app)

"It should feel native. It should feel quick." Every button on a card sends one request, `run(kind, args)`
(renderer/src/intent.ts `useIntent`), which returns in the same tick having laid the click's expected result over the
card's status in the shared store (section 42, `overlay`): a pending entry for work it starts, plus the row's own
result (a finding decided, a thread answered, a test reading Testing again, a chat closed). The next frame shows it.
The row's result is laid as Flow will record it, and on a status that already shows it, it changes nothing (a note
added is not added twice, "can't be proven" reads untested as Flow says it). A click that shows on another
resource too lays its result there the same way (`address`: the comments on the PR; `marks`: the card's read marks),
and each resource lets go of it by itself, when it holds a value known to include the click (section 42, "never goes
back in time"). Then the main process sends it (main/intents.ts `sendIntent`): to the card's owner as an intent, or, on a Flow
without an owner and on the demo data, by the call the app made before intents, answered the same way. The answer
settles it:

| Answer | What the person sees |
|---|---|
| done | the result stays, on each resource it shows on, until that one holds a value known to include it (a status that lists the request applied, or a value read after the answer; never a status still being built again), then the engine's own value shows |
| started | the pending entry stays until the engine lists the work; past a minute, that it didn't start, with Try again |
| saved | the request waits, said with what it waits for, roughly how long, and Cancel ("Saved: starts when the review's test pass finishes (about 6 min)") |
| not needed | the result goes, and why is said once |
| failed | the result goes (the visible rollback), and why is said in the app's words with Try again, on the row when the row shows it, else as a toast |

A kind the app streams (a chat turn, Go ahead, Fix it, Mark done, Delete) gives its streamed call as the request
(`via`): the same overlay and rollback, its stream showing the rest. While Flow can't be reached a request is kept in
the main process and sent again with the same id for a minute (the owner answers a repeated id with what it did),
then answered "Couldn't reach Flow" with Try again. Try again sends a request Flow never got with its own id, and one
Flow answered failed as a new request. Nothing is disabled because something else runs: a button is disabled only
when it cannot be done at all, and then says why.

Every button that sends a request carries `data-intent="<kind>"` and the part of the page it changes
`data-intent-region`. The kinds are the engine's (`lib/flowintent_kinds.json`); `app/tests/helpers/intents.ts` says,
for each, the button the instant spec clicks or why it has none, and `intents-inventory.test.ts` keeps it whole.

Targets, measured in the renderer on busy demo cards (`FLOW_APP_DEMO_BUSY`: a write-up and a test pass running on
every card, progress moving, and a test run asked for after that pass listed as the owner lists it): a click shows its answer within 100 ms with Flow slowed to five seconds
(`instant.spec.mts`), a tab seen once shows again within 50 ms with no placeholder (`tabs-speed.spec.mts`), a card
opens from the board within 200 ms (`open-speed.spec.mts`), a pushed change shows within 300 ms (`push.spec.mts`).
A Behaviour page of 53 items, most of them terminal recordings (`FLOW_APP_DEMO_MANY`), shows its first frame and takes
a click within 150 ms, with under 300 ms of long tasks, and comes back from an item, a tab or a card from memory
(`page-speed.spec.mts`; section 47, "A page of many is light").

### One list of what needs you, whatever runs

What needs the person and what runs are told apart (shared/open.ts `cardNeeds`: the total, per tab, the comments on
the person's pull request, the tests waiting on their step). The Next panel's sentence is the first thing that needs
the person even while work runs; what runs is listed under it ("Also running: writing up the review · about 19 min
left · Stop"), each entry with its own Stop, and each saved request with Cancel (components/Next.tsx `WorkList`).
A request still waiting to start has Cancel the same way: on its starting line while that line shows one, else on its
own row, even when the panel's sentence already names it (shared/intent.ts `workRows`), so one is never without a way
to take it back.
The list is Flow's work on the change (a review, a follow-up, a test pass), on a change and a review alike. Flow's
reply in a conversation (a chat, the plan's, a thread's) is never a row there, unless the card's own work waits behind
it ("A wait is not a step" above), whatever the card's registry lists (shared/running.ts `isReply`, applied in shared/intent.ts `runningEntries`, the one place that decides the list): the
conversation shows its own reply and stops it (Stop in its box, or Esc), and a chat Flow is answering in while another
is open has a dot on its name in the chat list, the plan's chat and a review's own chat included (`replying`).
"Nothing needed from you" is said only when nothing is. An engine without that list (an older Flow, the demo) has its
stops hold nothing while its command runs, but work only asked for (a click, or a request saved behind work that
holds no lock) holds nothing yet, so its stops still lead the panel (shared/stages.ts `needsWhileUnderWay`). Your
step lists the tests the same list names, so the panel and Your step never disagree. The comments on the person's PR
read "4 new review comments on your pull request", and the open decisions say what they are ("2 plan questions and 1
walkthrough choice to answer"), so the two counts never read as one. `app/tests/unit/needs.test.ts` checks every mix of open items on every demo card.

### Words are the app's

The engine says why something waits, what runs, why a request is not needed or why it failed as a reason code with
its fields (`lib/flowreasons.json`); the app writes the sentence (shared/reasons.ts `reasonLine`, `waitLine`,
`entryLine`), and an API error with a code is said in the app's words (shared/errors.ts). A code the app does not
know says "Flow couldn't do that. Try again.", never the code. An engine's own refusal word, from before the codes or
from a Flow older than the app (`no_chat`, `no_repo`), is never shown either: its words without it, or, where those
name what it didn't find by its id ("no chat review on this card", from a machine not updated yet when a review's own
chat is closed), the app's words for it (errors.ts `REFUSED`). `reasons.test.ts` checks every code has words and none
leaks an engine name; `errors.test.ts` checks no refusal word reaches the person. A conversation's turn that flow refused carries its code on the stream's `exit` line
(lib/flowapi.py `stream_of`, `reason`), and the decision and comment-draft answers carry theirs (`command_failed`): a
failed turn says "Flow couldn't answer." with the app's words for the code under it (shared/chat.ts `refusalWords`,
`refused`), and one with no known code says "Flow stopped before it finished." under Details ("This reply ran too long
and stopped before it finished." when the agent ran out of turns). Every line that can fail a turn goes through the
same words (shared/chat.ts `failedWords`): flow's exit line, flow's error line and the agent's own result. Flow's own
words (keys, flags, `flow status --json` hints) and the agent's (an API's error, its CLI's hint) stay in the turn's log,
which Details opens: bin/flow `run_turn` writes the agent's result there when it failed. `chat.test.ts` walks each of
those lines with raw words and checks only the app's reach the turn.

### What still waits, and what is gone

- **Mark done, Merge and Delete** wait for nothing but what is going up to GitHub: they stop the rest, and nothing starts
  on the card until they are over (section 23, `ended`).
- **Deleting a repository chat** stops what runs on it, after the confirmation says so.
- **Gone**: every "already running", "once it ends" and busy 409 refusal (R1–R28 of the owner design); the show-it
  queue files and `started_test`; `CHAT_BUSY`, `REPAIR_WAIT_S`, the stack-setup and PR-now bounded waits; `card_busy`,
  `lock_holder`, `acquire_lock`. A run of the person's own terminal (Try) still answers 409 while their previous
  command there runs: that is one terminal, not the card. The app never sends it then: a command typed while one runs
  waits its turn (below).
- **Also gone: the last blocks that were not about being busy** (0.4.3, approved by the person). While the plan is
  open to change, discussing and the test pass just work on the code built, and finishing and opening the PR ask once
  instead of refusing (`ask.plan_unapproved`, Open it anyway or Approve the plan first; section 25). An update from
  the base branch waiting for the person shows Push it and Undo it where a second update would have been refused
  (`ask.update_waiting`; section 36). Sending to a closed chat, on a card or about repositories, reopens it and
  sends, in the engine (bin/flow `chat_turn`, `repo_chat_turn`); the 409 is gone, and the closed chat's box says
  "This chat is closed. Sending a message reopens it." Earlier discussion, What Flow did and the approved Plan chat
  stay read-only: they are records, not closed chats. Reasons whose code starts `ask.` say what to ask the person
  first; the terminal prints both ways on.

**No button is disabled because other work runs (2026-12-21).** A click is taken at once and waits only for what
really conflicts with it, said in visible words where it was clicked, with Cancel (a disabled button shows no
tooltip, so a reason is never only a hover title). A card's requests wait through their intent (`savedLine`); the
clicks that wait on the app's own reads and runs say so the same way (shared/waiting.ts):
- **Repair and Fix it with Flow.** Try again clicked while Flow answers goes when the reply ends, and any message
  waiting behind it is answered (a conversation with one waiting is never idle, Chat.tsx `emit`); Undo stops the reply
  first (undoing throws its work away), then puts the settings back. Done already waited for the reply the same way.
- **Merge** clicked while GitHub is asked whether it can merge says "Merging as soon as GitHub says it can." It merges
  once the check says it can, or says plainly why not ("Not merged: it can't merge yet. It is waiting for an
  approval."). Mark done needs nothing from that check and goes at once.
- **Delete card** says what it is checking ("Checking what deleting removes: work not committed or not pushed, and
  what Flow runs on it…"); a click then waits for the answer, and shows the second confirm first when work would be
  lost. Only a Flow too old to delete cards leaves the button off, and the confirm says so.
- **A drafted comment's Post** stays a press while its own post goes up (a spinner, "Posting…"): a second press joins
  that post, nothing is sent twice. Why a Post can't go (the review moved on, the comment is being drafted again) is
  said under it.
- **Try it's terminal** takes typing while a command runs: Enter queues the next command, listed under the output
  ("Then, when this one ends:") with Cancel, and it runs when the running one ends.
- **Post replies on a fix not made yet** waits for that fix in the demo data too, as the card's owner does
  (fixtures-address.ts: saved with `wait.fixes`, posted once the fix is made).
Real preconditions the person must fix (gh not signed in, a Flow too old) may still leave a button off, always with
visible words that say what to do.

App tests: `app/tests/unit/intent.test.ts`, `resource.test.ts`, `outbox.test.ts`, `reasons.test.ts`,
`click-waits.test.ts`, `intents-inventory.test.ts`, `needs.test.ts`, `push.test.ts`; e2e `instant`, `tabs-speed`,
`open-speed`, `push` and `no-refusal` (on busy demo cards: nothing anywhere says Flow is busy, that something already
runs, or to wait until it ends; what needs the app is saved with what it waits for and Cancel); the waits above in
`fix-with-flow`, `done`, `delete-card`, `review`, `tryit` and `reviewers`.

Tests: `tests/norefuse_test.py` (matrix: what runs together and what waits, from the resources; guard: no way left
to refuse for being busy, nor the three blocks above; proof: the real engine with stand-in agents: a test pass beside a review's write-up, a
test pass waiting on a review's test pass and starting when it ends, deciding during a discussion turn, Go ahead
during a review's write-up), `tests/res_test.py`, `tests/notes_merge_test.py`, `tests/owner_test.py`.

## 44. Find and search (0.4.3)

"It's really hard because there is no search support. If I'm trying to look for something, it's hard to go through
it." A card holds its words on four tabs, in folded rows and in chats (closed ones too), and nothing could find them;
neither could anything find a card by what it says rather than its title.

The rule: **⌘F finds what is on the screen you are on, the whole of it, folded or not; ⌘K finds it in every card.
Going to a result shows it: its tab, its row open, its chat, the words marked.**

### ⌘F on a card

A bar at the top right of the card (`components/FindBar.tsx`, `data-find-bar`): the field, the count, ↑ and ↓ (Enter
and Shift+Enter, or the arrow keys), and ×; Esc closes it and the marks go. ⌘F again selects the words to type over.
The bar opens at once, before anything is read.

What it searches is the card's words as its views show them, not the page's text: `shared/search.ts` `cardDocs` reads
the card's status, record, How it's built and chats into one doc per row (`FindDoc`, with its `place`):

- **Behaviour**: each behaviour with its before and now, why it isn't proven, and its situation; the evidence under
  them; the tests Flow ran. A finding's threatened row and a dropped behaviour are left out, as the tab leaves them.
- **Decisions** (Findings on a review): each current decision with its options, answer, why, outcomes and the words it
  came from; the findings, open and carried; the risks and points worth raising; the comments on the PR. A decided
  decision about the code is on **How it's built**, where the tabs put it (`aboutCode`).
- **How it's built**: the choices made while building, the lead, and every chapter of the walkthrough.
- **Every chat**, turn by turn, what you said and Flow's answer: the open ones, the closed ones, Plan and Earlier
  discussion (only what the person typed there, as it shows). A chat not read yet is read once in the background
  (`Chat.tsx` `chatLines`) while the bar says "Searching chats…"; the field never waits on it.

The matching rule is one for the app and the engine: the words as typed, in that order, any case, any run of spaces
(`normalQuery`, `lib/flowsearch.py` `normal`); markdown is read as its words (`readText`); ids are never matched or
shown (`displayText`, `nameIds`). Typing settles for 60 ms before it is matched again. Each doc is a result once, at
its first match, grouped under its tab or chat ("Chat · Column order in the file (closed)") with a two-line snippet
cut at words; "Nothing on this card says “…”" when nothing does.

Going to a result (`find.ts` `reveal`): the tab is picked with the card's own `openView`, which unfolds the row the
way a link to it does (`focusEntity`, `data-entity`); a chapter opens with `askChapter`; a chat is picked on the Chat
tab (closed ones are read, not reopened) and its turn found by `data-turn-index`. Once it is drawn, every match in it
is marked with the CSS Custom Highlight API (`flow-find`, the one gone to `flow-find-current`) and brought to the
middle of the view; the DOM is never changed. The list folds away after a pick; **All** shows it again.

### ⌘F anywhere else

On the boards, the inbox, Chat, Machines and Settings the same bar finds on the page: every place the words show in
the window's visible text, marked the same way, ↑ and ↓ going through them in reading order ("3 matches", then "1 of
3"). What the page draws anew while the bar is open is found again. Not Chromium's `findInPage`: it counts the bar's
own field as a match and takes the keyboard from it. Another page closes the bar.

### ⌘K: In cards

From three letters on, ⌘K also asks the engine what the cards say (`GET /api/search?q=&limit=`), 180 ms after the last
key so the rows above never wait, and lists it under **In cards** below everything else: the card's title, where
("Decisions", "Chat · Column order in the file"), and the snippet. "Searching inside changes and reviews…" shows while
it is on its way, and "Nothing matches" waits for it. Picking one opens the card and the bar with the words, at that
place (`findOnCard`): the bar searches the card itself and goes to the same place, so the engine's turn numbers are
only a hint.

The engine (`lib/flowsearch.py`, `Api.search`) reads only the cards' saved files: the record as the record route
builds it from plan.md, walkthrough.json and record.json (`flowrecord.build`), walkthrough.json's chapters, the status
it last served (findings, tests), and the chats' transcripts in conversations/. It never runs an agent,
git or GitHub. Each card's docs are kept until one of its files changes (by modification time and size); cards are
searched newest first; at most 50 results (`limit` up to 200), `more` when there were more. A query is 1 to 200
characters (400 otherwise). Every machine's cards are asked at once and merged, this Mac's first
(`main/homes.ts`). An engine without the route (API level below 21, `shared/fleet.ts` `searchCards`) has no In cards.

Timings, on the real `flow home` with an invented card: the first search 140 ms over HTTP (cold, reading the files),
then about 3 ms; 42 cards in the engine test, 120 ms cold and 13 ms warm.

Tests: `app/tests/unit/search.test.ts`, `tests/search_test.py`, `app/tests/e2e/search.spec.mts` (screenshots
`docs/ux/search-card-*.png`, `docs/ux/search-palette-*.png`).

## 45. Conversations as fast as the terminal (0.4.3)

"Make it as fast, if not faster, and more effective than Terminal." Every message in the app started Python and
bin/flow, read the card again, and started Claude Code, which loaded the session again: 3–6 s before the model saw a
word, where a terminal session pays that once. And each finding's thread was a new session that read its own way into
the change, 2–3 tool calls of 4–6 s each, before its first answer.

The rule: **the person's message reaches an agent that is already running and already has what it needs. Flow's own
part, from Send to the agent, is under 100 ms.**

### Prepared turns

`flow home` starts a conversation's next turn command before the person writes (`Api.prepare`, `bin/flow <kind> [key]
--turn` with `FLOW_TURN_AWAIT=1`): when its box takes focus (POST `.../warm`, at most once a minute), and again as each
turn ends. It loads, makes the reads its turn makes first (`prepared_turn`, `warm_turn`: the card, the findings, the
thread's target and opening or its pass, the merge hooks), and waits for the message on its stdin as one JSON line,
`{"args": [...], "env": {...}}` (the message file and attachments; the intent and browser variables as they are now).
When it comes, the card's files and the code (`turn_stamp`: each file's size and time, `git status`) are compared with
when it read: the same, and what it read is used; changed, and the turn reads again. At most `max_prepared` wait at
once, each closed after `idle_minutes`. A turn with nothing prepared starts its command as before. A repository chat's
turns are prepared the same way (`flow repo-chat <id> --turn`, `repo_chat_prepared`): its agent is started again if it
was closed, and its libraries loaded; a branch it reads is still fetched when the message is sent, so it reads the
newest commit.

The box frees the moment the answer is whole. A turn's command still has its own bookkeeping after the agent's last
word (the turn's timing, the conversation's record, a proposal pass): 0.05–1 s that used to hold the
box. The stream now says `{"type": "flow", "event": "answered"}` right after the agent's result (never after an answer
that only asks for the browser, which carries on), and the app shows Send again then (`Chat.tsx`, `answered` in the
session store). A message sent before the command ends waits in the box's queue for it, and goes out next.

### The conversation's agent, kept running

The turn's Claude goes to `flow home`'s session manager (`lib/flowsessions.py` `Manager`, a Unix socket in a folder
only the user can open, named to bin/flow by `FLOW_SESSIONS_SOCK`). It keeps one `claude -p --input-format stream-json
--replay-user-messages` per conversation and writes each message to its stdin; the turn's events stream back as
before, so the transcript, the app and the turn's end are unchanged. Stop is Claude's own interrupt: the process
stays. A process that had ended, or does not start the turn within 20 s, hands the message once to a new one
that resumes the session (`timing.fallback`): the message never reached an agent, so this is the turn starting as it
did before live sessions. One that ends after it began answering ends the turn as failed, and nothing sends it again.
At most `max_live` run; the least recently used idle one closes first, and any closes after `idle_minutes`. How to
start each conversation's process again is kept in the card's `sessions/live.json` (its arguments, folder and the
environment variables that tell two processes apart, never one whose name looks like a secret, readable by the user
only), so the first warm after `flow home` restarts starts it as before.

- **The terminal comes first.** A conversation held in a terminal (`flow plan`, `flow discuss`) closes its idle
  process at once. A message sent from the app meanwhile waits and says so once in the chat ("This conversation is
  open in the terminal: your message goes on when that session ends.") with **Take it over**, which asks first and
  then stops that terminal session (POST `/api/tasks/<id>/work/<entry>/stop` `{confirm: true}`).
- **A copy for a second question.** A conversation that shares its session with another (a pass's findings) and finds
  it answering goes to a copy of it (`--fork-session`), so the person never waits for the other answer.
- **Told when the code moved.** A conversation's first message after the code changed outside it starts with the
  files that differ (`changed_note`).

### Passes, with briefs

Every list of items a person goes through one by one is a pass (`pass_kind`): the findings on their own change; the
findings of a review of someone else's PR (its Findings tab); and the reviewers' comments on their own PR (Decisions,
"Comments on your pull request", each thread asked about as `pr:<thread id>`, the case `flow address` covers in a
terminal). The items of a findings pass are exactly the ones the app asks the person to decide (`decidable_findings`:
on their own change the open list's findings; on a review the status's `followup.undecided`, the review's own and its
latest follow-up round's, by `review_undecided`), so no finding the app lists starts a cold thread of its own. They are
grouped by file into groups of at most `pass_group_items` (`passes.json`, with each pass's `kind` and its items'
titles); each group is one agent session (`agent-sessions.json`: `native`, `started`, `pass_id`). An item already in a
pass stays in it when others are decided, so the rest of the list keeps its session; items that turn up later (a
follow-up round's findings, a later review's) join the pass open then as its next groups, so the earlier items keep
their sessions and reaching the last group before them starts theirs. A walkthrough's risks and points worth raising,
the plan review's findings, a record entry and a quoted passage stay threads of their own: each is answered with its
own kind of decision, from its own opening. Before 0.5.9 a follow-up round's findings were left out of every pass, so
each first question started an agent of its own on Send that read its way into the change (with the stand-in agent and
a 2 s start: 2.4 s to the first word, against 0.3 s for the review's own findings; now 0.3 s for both).
The group's first message carries its opening once: how to answer for that kind (the buttons the app offers: Fix it,
Drop or Later; Comment on it or Drop it, by the triage-findings rules; Fix it, Reply or Skip), the items' titles,
the card's context and the diff of its files (the whole diff when small). The first message about each item carries
its brief (`lib/flowbriefs.py`): a finding's fields, or a comment's words from each reviewer in order and Flow's
proposal for it (fix, reply or skip, with the change and the reply drafted by `flow address --prepare`), then the code
at its line numbered with what it calls and what calls it, the code the comment was written on when that has changed,
and the decisions that touch it. Later messages carry one line per item decided since ("Decided since: “…” → drop
it", "→ skip it: the next PR covers it"), from the item's own record: the card's answers, the review's triage notes and
its rounds' decisions, or the address notes. Reaching a group's last item starts the next group's agent while the
person reads. The main chat gets a finding's brief, once, when the person names it.

Briefs are not cached: one takes about 0.2 ms to build. What a pass's first turn reads (the items, the manifest, the
diff: 230–250 ms on the test card) is read ahead by the prepared turn, so Send never waits for it.

### A decision or a behaviour opens with what the record links to it (0.7.12)

A question about a decision or a behaviour of the person's own built change is a thread of its own, and its opening used
to say "read the files it rests on": the plan, the deviations, the walkthrough and the code, again for every item. Half
of the wait for "why this?" was that reading. Its opening now carries a **linked brief** (`lib/flowbriefs.py`
`linked_brief`, `bin/flow thread_brief`): the request the change was made for, as written, so nothing the person asked
for is said to be Flow's choice; for a decision, who chose it, whose reason it is, what each answer meant, the answer it
replaced or that replaced it, and whether testing saw it followed; then the behaviours it is about, as the plan asks for
them and as built; the other decisions about them; what testing saw; and the code they name, as it is now.

**Only recorded links, never words that look alike.** Each link is written by whoever knows it, when they know it: the
plan gives each open decision an `about` (the criteria its answer decides), the build gives each deviation an `about`
(the criteria and decisions someone would misread without knowing of it), and the walkthrough's rows name their
criteria, evidence and code. A deviation stands right under each line it touches as `BUILT DIFFERENTLY`, so the plan's
words are never read without it. What nothing links is not dropped: the other deviations, the change's other tests, the
decisions about nothing, the files of automated tests the change wrote, and the bugs the build found and did not fix are
listed as not linked, for the agent to check. Only what the record links to *other* behaviours stays out. What was only
read in the code is never said as tested, an answer given again since or not yet in the code is said so, and a text cut
short ends in "(cut)".

**Without what it needs, no brief.** The opening is then the one from before briefs, and the agent reads the files
itself. `NoBrief` says why in one short name, which the turn's timing keeps (`brief`: `linked`, or the reason) and the
support log too: `deviations_unlinked` (a card built before builds said what they touch), `not_in_record` (nothing links
the decision to a behaviour), `open` (the decision waits for an answer), `walkthrough_behind` (the part that names the
code is older than the code), `no_code`, `code_moved`, `too_long`, `no_deviations`, `not_built` (a plan, or someone
else's PR), `not_an_item` (a highlighted passage), `error`. The brief also says what it is: what is linked, not
everything there is, with where to read when it does not settle the question. A behaviour's thread is found by its key,
the same hash in the app and the engine (`tests/fixtures/passage-keys.json` holds both to it).

Flow's own reason for a choice the person gave none for is marked as Flow's (`why_by: "flow"`, `fold_same`), in the
brief and wherever the app shows it ("Flow's reason: …").

Such a thread's agent starts when its box takes focus, as a pass's does (`first_session`: the same session id whichever
command asks for it, so the first message goes to the agent started early). Past `max_live`, an agent started early that
no message reached closes before one the person used, so opening box after box never closes their conversations.

### The tool summarises

A chat stays in one session of its AI tool however long it gets, and the tool summarises its earlier messages when it
needs to. Flow has no token limit of its own, for any tool: Claude Code, Codex, Antigravity and Gemini each compact a
long session by themselves, and Flow continues the tool's session on every message. A fresh session starts only for a
new chat, when the person asks to start over, or when the chat's tool is no longer on the machine (`carry_over`, which
tells the new tool how the chat began, what was decided and the last exchanges).

The chat says so when the tool reports it. Claude Code does, in events of its own that pass through the engine
unchanged, like every other event of a turn:

- `{"type": "system", "subtype": "status", "status": "compacting"}` when summarising starts;
- `{"type": "system", "subtype": "status", "status": null, "compact_result": "success" | "failed"}` when it ends (a
  failed attempt can end within milliseconds, with `compact_error`, while the reply still arrives);
- `{"type": "system", "subtype": "compact_boundary", "compact_metadata": {...}}`, only after a summary that worked: the
  mark that the earlier messages were replaced. The summary itself follows as a message of the tool's own
  (`"isSynthetic": true`), which the chat never shows.

Claude Code's other statuses (`requesting`, before each of its requests) say nothing about the summarising: they
neither start nor end it.

The chat model (`shared/chat.ts`) keeps a state on the running reply, `summarising`, as it keeps what a message waits
for (`getting`). The status line reads it before anything else and says "Summarising earlier messages…", also when the
reply so far is only words (`liveStatus`; `Chat.tsx` shows the status line then). Four things clear it: the event that
summarising ended, the agent starting again (a new `init`: the session manager replaces an agent that ends before its
first words and the chat is not told, `lib/flowsessions.py` `_retry`), any later words or tool call in the reply, and
the end of the reply (its result, a stop, a failure). The state is part of what decides whether a reply is drawn again
(`turnSignature`, read by `useTurns`): it starts and ends with no new step, so without it the line would never change.
Stop works while the tool summarises as at any other time, and the next message goes to the same session. When the
tool cannot summarise, the line stops saying so and the reply carries on or fails like any other, with Try again.

Afterwards one quiet line stays under that reply, "Earlier messages summarised for Flow", once however many times the
tool summarised in it, live and when the chat is opened again. It comes only from the mark that the messages were
replaced, never from an attempt that failed, and it has nothing to open: the tool keeps its summary. A tool that does
not report its summarising (Codex today) shows the chat's usual working line meanwhile; its adapter in
`lib/flowrunners.py` can report it with the same events once the tool says so. Flow's opening instructions to the
agent become part of the tool's summary, as in a terminal session.

Before this, Flow moved a Claude Code chat past 100,000 tokens to a fresh session with a summary it wrote
(`rollover_tokens`, `flow session-rollover`, the `summarise-chat` skill, all gone). What such a move left is still
read. A session that was prepared and not yet used starts with its handover note on the chat's next message, from the
app or a terminal (`agent_of`, `terminal_session`: `seed`), and is continued without it from then on. A later message
about something from before the summary brings that exchange along (`earlier_note`, through the old session kept as
`rolled`). The transcript's `summarised` line still shows as the same quiet line, which there opens to the summary Flow
wrote. A leftover `rollover_tokens` in a person's settings is skipped without a word (`lib/flowsessions.py`
`settings`).

### Settings and versions

`live_sessions` in Flow's settings: `enabled`, `idle_minutes` (20), `max_live` (6), `warm_on_focus`,
`pass_group_items` (6), `max_prepared` (4). API level 23 (`shared/fleet.ts`
`liveSessions`): an older Flow gets no warm calls and no Take it over, and its turns run as before. Without `flow home`
(a terminal's `flow thread --turn`) a turn spawns Claude as before.

Shapes, in a turn's stream: the timing event says how it ran, `live` (to a running agent), `prepared` (read ahead),
`fallback`; `answered` when the answer is whole (above); a wait behind a terminal session is `{"type": "flow", "event": "waiting", "reason": {code, fields},
"message", "terminal": true, "behind": <the entry's id>}` (`shared/chat.ts` note `waiting`, gone at `turn_start`); the
tool's own summarising is Claude Code's `status` and `compact_boundary` events (above; note `summary` with nothing to
open); a transcript an earlier Flow moved holds `{"type": "flow", "event": "summarised", "kind", "kept": {summary,
preferences, record_items, verbatim_turns}}` (note `summary`, which opens to it). Warm: POST `/api/tasks/<id>/sessions/<plan|discuss>/
warm`, `.../threads/<key>/warm`, `.../chats/<id>/warm`, and a repository chat's POST `/api/chats/<id>/warm`,
answering `{"warmed": bool}`.

Timings, with Claude Code on Sonnet 5.5, an invented card with five findings and the same four questions on each path,
medians from Send (the person reading and typing for 12 s before each, as the box's focus starts the next turn):

| Path | First word | End | Tool calls | Units per question |
|---|---|---|---|---|
| A finding's thread, before | 18.5 s | 19.4 s | 2 | 55k |
| A finding's thread, now | 3.2 s | 7.2 s | 0 | 14k |
| The main chat, before | 14.4 s | 15.6 s | 1 | 19k |
| The main chat, now | 0.8 s | 3.9 s | 0 | 14k |
| One Claude session in a terminal | 8.6 s | 8.6 s | 1 | 20k |

The reviewers' comments on the person's own PR, on the same card with an invented PR of five review threads (each
prepared by `flow address --prepare`), one question per thread, against the terminal's `flow address` session (one
Claude process given that command's opening, then each question naming its thread):

| Path | First word | Answer whole | Box free again | Tool calls | Units per question |
|---|---|---|---|---|---|
| A comment's thread, before | 11.9 s | 11.9 s | 12.5 s | 4 | 63k |
| A comment's thread, now (the comments pass) | 1.8 s | 5.5 s | 5.5 s | 0 | 12k |
| `flow address` in a terminal | 6.4 s | 7.3 s | 7.3 s | 1 | 22k |

"Box free again" before was the turn command's end, 0.5–0.6 s after the answer; now it is the `answered` line, at the
answer (the command ends 0.1–0.4 s later, unseen). Flow's own part before the agent on the comments pass was 33–73 ms.
Units are input-token equivalents (cache reads 0.1×, cache writes 2×, output 5×). Flow's own part before the
agent (the timing event's `before_spawn`) was 21–95 ms on 11 of the 13 turns (prepared, live), and 235 and 647 ms on two whose check of the card's files
ran while the machine was busy.

Tests: `tests/sessions_test.py` (the manager with the stand-in agent: messages, Stop, a crash before and after the
first word, a hang, idle and cap closing, the terminal claim, a stale session file, two senders, the copy, starting
early, and starting again after a restart from `sessions/live.json`; a reply during which the tool summarises, one
where it cannot, Stop meanwhile, and an agent that ends while summarising before and after its first words; a token
limit left in the settings; briefs; on an invented card through the API: the pass, the briefs, `answered` before the
bookkeeping, the overhead guard, the code-changed line, Decided since, a thread, the main chat, a side chat and the
plan chat staying in their sessions past 150,000 tokens with an old limit of 1,000 in the settings, a conversation an
earlier Flow moved carrying on from the app, the main chat's briefs, the terminal wait and Take it over; the
reviewers' comments on an invented PR and a review's findings as passes; a follow-up round's findings joining the pass
open then, each asked through it; the terminal picking up a conversation an earlier Flow moved; a repository chat's
prepared turn), `tests/run.py` `session_kept_test` (Codex, Antigravity, Gemini and Claude Code each continuing their
own session on every message; what starts a fresh one; a chat with an older summary carried to another tool),
`tests/runners_test.py`, `app/tests/unit/chat.test.ts`, `app/tests/unit/chat-summarising.test.ts`, and
`app/tests/e2e/live-notes.spec.mts` on the demo data (`src/main/fixtures-live.ts`), whose views are
`docs/ux/live-terminal-*.png` (a message waiting behind the terminal, with Take it over), `docs/ux/live-summary-*.png`
(an older chat's summary note open), `docs/ux/live-summarising-*.png` (the status line while the tool summarises),
`docs/ux/live-summarised-*.png` (the quiet line under that reply) and `docs/ux/live-answered-*.png` (Send back while
Flow finishes after the answer). The code-changed line goes to the agent only; the chat shows nothing for it.

## 46. Changes reach you at once; reads never wait on a command (0.4.3)

"When I click on a button it can load, of course, but we don't have to wait for it to be processed to do something.
It should feel native. It should feel quick." Every view polled: a change on a card reached the screen at the next
poll of whatever showed it (1.5 to 5 s), and each poll of a card's status ran `flow status --json`, a new process that
took one to three seconds, more under load. A status read the moment an automatic walkthrough run ended could say it
"failed" for one poll: the status was built from files read before the run ended and judged by who ran after.

The rule: **a change on a card is pushed to the app as it happens; a read answers from what the card's owner last
built, at once, and says when that is being built again; nothing Flow decides by itself is decided from an old
status.**

### Reads inside the service

`flow home` reads a card's status and the comments on its PR inside its own process (`EngineReads`, app/docs/engine.md
"Reads inside flow home"): no process per read. A read builds its task from the folder alone (`Task.at`), reads who
runs before any file, writes nothing but the status's own caches, and falls back to the command when it cannot (a
card read slowly three times in a row is read through the command for 10 minutes).

### The owner keeps each card's status

`lib/flowowner.py` `Owner.status`: the status built last is the answer, at once, while what it is built from is the
same (`Api.stamp`: the card's files, its registry, its worktrees) and it is under 30 s old. Otherwise the last one is
still the answer, marked `stale: true`, while it is built again in the background, once however many ask, and pushed
once built. **The same inputs are built once**: a build under way answers for the stamp it started from, or for any
stamp while it has not read one yet, so the watcher, a command's report and the app's reads noticing the same write
all join one build (`Owner._current`, `Owner.ensure`). Only a change the stamp cannot see (`forget_status`) counts as
new by itself (`marks`); a change during a build is built once more after it. A build asks git only what can have
moved since the last one (below, "Each git fact once"). Only a card never built yet, or `max_age=0`, waits for a build,
and never the board's: a card with no status yet (just made) is listed with `building: true` and what its folder says,
and its build goes on in the background and is pushed once done (a `board` line); the app keeps the card's last tile
meanwhile and reads nothing more for it. A card the service has not built since it started answers with the status it
saved last time (below, "The first read after a restart"). As the service starts it builds every card's status ahead,
newest first, one at a time (`Api.prewarm`). Every status says `stale` and the card's `rev`.

### Each git fact once

A status build in the service starts no flow of its own and asks git each fact once per input, not once per build.
Before, every build started `flow stack ls` (a whole Python start, the costliest step), asked the same `rev-parse`,
`rev-list` and `merge-base` questions every time, and rebuilt the code's hash through a temporary index whatever
changed: about as slow after no change as cold, and more so on a busy machine.

- **The slot** is read in the service's own process (`lib/flowstack.py` `held_slot`: the slots file, the URL, one
  `docker ps` for that slot), as `flow stack ls` lists it, writing nothing. With a stand-in `flow stack`
  (`FLOW_STACK_BIN`, the tests') the stand-in is asked as before.
- **Every git question goes through one place** (`lib/flowrepos.py` `looked_up`, inside `one_look` around
  `Api.status_now`), which knows what each answer depends on and keeps it across builds while that is unchanged. A
  question about the repository (where a folder sits, HEAD, refs, counts, merge bases, the remote and config) is keyed
  on `refs_stamp`: the stats of HEAD, every refs folder (a ref moves by renaming a lock file into its folder),
  packed-refs, FETCH_HEAD, the packs and the config files, read with no git at all. A question about the working tree
  (untracked files, a diff against it, a file's hash) is keyed on `tree_stamp` too: one `git --no-optional-locks status
  --porcelain=v2 --untracked-files=all` per worktree and build, each file it lists stat'ed (mtime, ctime, size, inode,
  mode), with the index's hash of each staged one. A question asked with a temporary index, about ignored files or
  outside the worktree always runs.
- **Facts built from a worktree** (`flowrepos.remembered`): the code's hash (`Task._code_hash`) and the worktree's tree
  for the base comparison (`lib/flowupdate.py` `work_tree`) are kept by the same stamps, so they are built again only
  when a file, HEAD or the base moved. The hash itself is computed exactly as before (`Task._hash_code`): the same
  value, so nothing goes stale by the change. A fixes check, which snapshots, is always hashed again.
- The owner's own look at a worktree (`flowapi.tree_stamp`, every 2 s for an open card) is the same stamp, so a fetch
  or a commit elsewhere that moves the base is noticed too.

Outside the service (a command, which changes the repository itself) every question runs as before. On an invented
big card (a repository of 420 commits, a base that moved on and was merged in twice, a PR, a slot, a 51 MB work
folder), in process: a cold build 280 → 210 ms when nothing is saved (23 → 24 processes, `flow stack ls` replaced by
one `docker ps` and one `git status`), 57 ms after a restart with the saved answers (2 processes); built again with
nothing changed 245 → 22 ms (23 → 2 processes: one `git status`, one `docker ps`); after a one-file change 275 → 78 ms
(27 → 9). On a loaded machine every figure is up to about twice that. Guard tests:
`tests/run.py status_build_cost_test` (no flow or Python started by a build; nothing changed, at most one git question;
after a file change no question about the refs; after a file change, a commit and the base moving on, the status is
the command's).

### The first read after a restart

Every build saves the card's status in its folder (`Api.keep_status`, `.status-kept.json`, one of the status's own
caches, so writing it is never a change) with what the folder was when it was built (`Api.folder_stamp`: every file
in it, and who runs what from its registry, each entry live) and the git answers it used. A service that has not
built the card yet answers its first read with it at once (`Api.kept_status`, `Owner.status(kept=...)`), marked
`stale`, and builds it again in the background, pushed as any stale status; the git answers go back in place first
(same engine only, `home_version`), so that build asks git only what changed while the service was down. The app
shows it as any status it had: a `stale` line then reads the fresh one.

It is served only while the card's folder and who runs on it are exactly as they were when it was built: a command
that started or ended since, a stop or step its files no longer say, never shows. What it cannot know (the
worktrees' code, the slot's app running, time passing) is the same as any stale status the owner answers with while
it builds, and nothing Flow decides by itself is decided from it (a stale status starts nothing). A saved status from
another API level is not served. Nothing is left out of the saved copy: the gate decides whether it is served whole.
Over HTTP on the invented big card, the first read after `flow home` starts 310 ms → 2 to 4 ms (250 ms when there is
no usable saved copy), the fresh status read about 65 ms after it; a file written in the card's folder until its
rebuilt status is read 360 → 90 ms (on a loaded machine 1 s → 17 ms and 0.9 s → 110 ms). Tests: `tests/run.py kept_status_test` (served at once while the build is held, replaced by the pushed build;
saved while a command ran that has ended since, the first read builds and nothing shows as running).

### Whether something still runs

One check, `lib/flowpid.py` `alive`, used by every place that asks (the registry, the service, progress, cleanups,
replays, previews, the browser): a process that has exited but whose parent has not reaped it yet (a zombie) is gone.
Counted as running, it kept a card showing work that had ended, and kept what Flow does by itself from starting.
`tests/pid_test.py` makes a real zombie and asks every check, and finds no other `kill(pid, 0)` in the engine.

What Flow starts by itself (the walkthrough written again, a review's new commits checked) is decided only from a
status that is not stale; while one is rebuilt the card shows what was decided from the last current one, and nothing
starts. A stale status may be from before a command started and ended, so judged by who runs now that command's work
would read as left undone.

### Pushed, not polled: GET /api/feed

One long-lived NDJSON stream per machine (`Api.feed`; the contract is `app/src/shared/feed.ts`):

```
GET /api/feed?cards=ABC-123,ABC-124&board=1
{"type":"hello","revs":{"ABC-123":412},"api":22,"board":88}
{"type":"card","card":"ABC-123","rev":413,"sections":{"head":{"title":"Shop export","reached":{"stage":"building"}},"entries":[…],"intents":[…],"working":{…},"drafting":null,"open":{…}}}
{"type":"stale","card":"ABC-123","rev":414,"what":["status","walkthrough"]}
{"type":"board","rev":89}
{"type":"beat"}
```

- `card`: the card's head, what runs, the intents, progress, and `open` when a status was just built; each key present
  replaces the card's own. **The small things never wait on the big build**: what the person watches that is read in
  a moment rides the line itself. `head` is what state.json says outright (`flowowner.head_of`): the title, worded as
  the status words it, and on a build card the furthest stage reached; it is laid over the status's `task.title` and
  `reached`, and every status read lays it over the status it answers with too, so a read of one still being built
  never takes a rename back. `working` carries progress and the agents' latest action. The phase and the stage strip's
  steps are judged with the plan, the stops and who runs, so they come with the build.
- `stale`: read that again (`status`, `walkthrough`, `address`, `chats`, `events`).
- `board`: a tile may have changed, or the cards did (at most every 0.5 s, `BOARD_GAP_S`: the app reads the board on
  each).
- `beat` every 10 s. A card that is not there is left out of `hello`, never a 404: a 404 means an older Flow.

The owner learns of a change two ways. A command reports it (`lib/flowclient.py`: `emit` posts each event, and the
progress Ticker each write of progress.json, to `POST /api/report {card, lines}` from a sender thread, at most 300 ms,
never failing the command); a record written through the owner (`flow title`, a decision) is looked at as the owner
writes it, so its card line is on the feed before the command that asked has ended. The watcher looks at the followed
cards' folders every 0.05 s (`flowowner.FOLLOW_S`; `files_sig`: one scandir per folder, no read, under a millisecond
for a card of a few hundred files), every other card it keeps every 0.15 s, the followed cards' worktrees every 2 s,
and every card's folders once a second while a board listens. Lock, temporary and intents files and the status's own
caches are left out, so the owner's own writes never echo back.

The main process keeps one stream per machine (`main/feed.ts`) and hands each card's lines to the windows
(`card-push`); `feed-state` says whether a machine's feed is healthy. A stream with no beat for 25 s is opened again;
three deaths in 30 s, or a 404, mark it unhealthy, and the views poll at their usual cadences while it is. API level
22 (`shared/fleet.ts` `NEEDS_API.feed`).

In the window, an open card is watched (`renderer/src/push.ts` `useCardPush`, through the preload's `feedWatch`): a
`card` line is laid over its status in the shared store at once (a line older than the status shown, by `rev`, is
ignored, and a click's overlay stays on top: a line carries no status, so it never says a click shows, and an
older Flow's `applied` on it is not laid; when it changes what runs, the rest of the status is marked as from before
that, section 42 "What is shown never goes back in time"), and a `stale` line reads again what it
names. While the card's machine's feed is healthy its status is read only every 30 s as a safety net and the
one-second progress poll stops (`live.ts`); while it is not (connecting, dying, or an older Flow) both are back. The
demo data has no feed, as an older Flow, unless `FLOW_APP_DEMO_FEED=1` (`main/fixtures-feed.ts`), which streams
`hello`, beats and what a spec sends (`app/tests/e2e/push.spec.mts`: a pushed line on screen within 300 ms).

The boards are watched the same way (`useBoardPush`, `feedWatch(BOARD_KEY)`): a `board` line reads the cards again at
once (one read in flight at a time, one more after it). While this Mac's feed is healthy and the boards show no other
machine, their two-second poll drops to the 30-second safety net; otherwise it goes on as before.

### One list of what needs you, on review cards and for comments

A review card's status has `open` too (bin/flow `review_open`): each finding checked and not decided (triage's and
the latest follow-up round's), the tests waiting on your step, the replays that broke, and the walkthrough's choices
and conflicts. A build card's list has a `comment` item per review comment on its PR (`address_open`, from the last
read of GitHub and the decisions since; threads asking the same thing are one): it needs you while not decided, or
decided to fix or answer with no reply written; a fix Flow made alone in an earlier version needs you until you keep it
or take it out (section 21). That list is the one count of the comments that need you: the Next panel's "N new review comments",
the Decisions tab's count and "Nothing needed from you" all read it (`shared/open.ts` `commentsOpen`, counting a group's
comments); an engine without it counts them from the comments as the app read them (`shared/address.ts`
`commentsNeed`), or the inbox's count before that.

Timings with the built app on the real `flow home` (invented card ABC-123, stand-in agents; until the open card shows
it, medians of 7 to 9): a title written into state.json 386 → 42 ms; `flow title` 240 ms after the command exited →
on the feed about 25 ms before it exits; a progress line from a running command 51 ms (up to 165, unreported) → 18 ms
(reported; 33 ms when not); a file only the built status shows (the plan's open question) 317 → 208 ms. One status
build per change throughout.

Earlier timings, on the real `flow home` with an invented card (ABC-123 "Shop export", stand-in agents): a warm status read
over HTTP 2 to 11 ms (median), 4 to 24 ms at the 95th percentile; the first read after the service started 0.3 to
2.5 s. A file written on the card reaches the feed in 46 to 151 ms; a walkthrough written, 44 to 159 ms; `flow
title` (written by the owner) on the feed before the command has even exited. While a review, a test pass and a chat
turn ran, status reads took 3 to 23 ms (median), 8 to 94 ms at the 95th percentile, and board reads 7 ms (median),
48 ms at the 95th percentile, 61 ms at most (3.1 s at most before the board stopped waiting on a card's first build).

Tests: `tests/run.py in_process_status_test` (the in-process read is the command's, writes nothing, leaves the
process as it was), `owner_status_speed_test` (warm reads, stale then pushed, and no read saying "failed" after an
automatic walkthrough run ends), `feed_latency_test` (a report and a file reach the feed at once, `flow title`'s
title rides the card line before the command ends, and one build per change while the app reads all along),
`tests/feed_builds_test.py` (one build per change with an app-like reader on every line and polling during the build,
reported or not; the title within one report), `board_never_waits_test` (the board answers under 500 ms while
a card's first status build is held, then pushes the tile), `open_review_test`, `cli_parity_test` (a record written
through the owner is the record a terminal command writes alone), `tests/pid_test.py`, `app/tests/unit/feed.test.ts`,
`app/tests/unit/push.test.ts` (the head laid over, a `board` line read), `app/tests/e2e/push.spec.mts` (a head renames
the card in about 10 ms with no read; the board polls only as a safety net and shows a `board` line in about 20 ms).

## 47. Behaviour shows what was seen (0.5.0)

When the record carries `page` (the engine builds it from the test pass and what the person saw; shape in
`docs/shapes-page.md`), Behaviour is the evidence-led page (`components/behaviour/page/EvidencePage.tsx`). Since
0.5.3 there is no other view of a built change: the view of sections 28 to 32 is gone, and a card with something built
(a walkthrough, a test pass, any evidence) but no page says in one quiet line that Flow could not build it, or that a
newer Flow wrote a page this app cannot read, with the other tabs named (`shared/page.ts` `behaviourShows`). Before
the build it is still the plan's intended behaviour, and on a review how far Flow's reading has got. In the demo,
FLOW_APP_DEMO_NO_PAGE=<card>,<card> leaves those cards' pages out and FLOW_APP_DEMO_NO_PAGE=newer gives every card a
page from a newer Flow (`tests/e2e/no-page.spec.mts`); a test the demo sets waiting on the person (FLOW_APP_DEMO_STEP,
FLOW_APP_DEMO_TRIED) moves from the page's seen-working grid to its never-seen list, as the engine builds it, with
Your step in its detail. `shared/page.ts`
`toPage` reads the page tolerantly: an unknown `v` is no page, a row without a key or a title, an observation of an unknown result, a frame with nothing to draw or a
path outside the card are left out; counts come from what is left, so the strip always equals the groups. A line of
Never seen running is never a fault or a finding: what was only read in the code is on Findings or Decisions.

- **Only what was seen.** A sentence for what the change does; one strip of counts ("4 seen working · 1 doesn't work ·
  3 never seen running · nothing else changed (2 checks)"), each scrolling to its group; the change in action as its
  key frames; a list of what doesn't work, each with "Saw" and "Expected"; a grid of what was seen working, the rows
  whose code changed since they were last seen first, each with its one quiet mark; one line for what was never seen
  running and one for existing behaviour that still works, each opened in place; and, when the change no longer does
  something it did, one closed line for that at the foot (section 19, "The story of the change"). What was only
  read in the code is on Findings or Decisions; an unrelated failure is not on the page.
- **An item opens in the page's place** (2026-12-20; it was a sheet on the window's right edge, which left the card a
  sliver beside the browser pane). A click shows the item's detail in the card's own column, in place of the page, on
  the same tab: the card's header, Next panel and tabs stay, and nothing covers the browser pane or sits over the
  card. At its top, "← Behaviour", the item's title, where it is ("Seen working · 4 of 9 · ↑↓ to move") and Ask; the
  arrow keys move to the previous or next item, never while typing, each read from its top. "Behaviour" or Esc goes
  back to the page as it was: scrolled where it was, its folded groups and the shift shown as they were, the item
  just seen marked and in view. Esc in one of the detail's fields only leaves the field, and anything opened over it
  (a picture full size, the code, a thread) closes first. Everything in it is from `page` already in hand, so it shows
  in the click's own frame: its recording first (below), every frame the column's width (up to 960 px), each check
  with its result, the before and after of its items, its decisions, Test again, Show it
  running and the person's step; words keep a readable line length.
- **An opened item is the whole tab.** Whatever a card renders in the tab around the page belongs to the page: on a
  review, "The author says", Run their code's notice and the line that says a later round runs. None of it shows
  above an opened item, whose header starts right under the tab bar, so the detail reads as its own view and never as
  one more block of the list. One rule for every card and every tab (`TabView` and `useFullView` in ui/tab-view.tsx,
  a line of CSS in styles.css): the tab's content is one column, and while a full view (the item's detail) is shown,
  it marks the tab and its own block, and the column's other blocks are hidden, not removed, so the way back finds
  them as they were, at the same scroll position. The page's own list stays too, hidden while the detail shows. Never
  a `:has()` over the tab: with one, every change inside the tab made the browser look through the whole tab again.
  Tests: `app/tests/e2e/item-view.spec.mts`, `app/tests/unit/tab-view.test.ts`.
- **Video first** (0.5.8). When a test of the item has a recording, the player is the first thing its detail shows,
  above Test again and Replay and above what the test showed ("What it showed"), ready to play: its poster (or first
  frame) with the player's controls, never playing by itself; "Watch the recording" on the page opens the detail with
  it playing. Every recording that shows the row is there once (the page's action's first, then its checks' in order),
  each captioned with its test when there are several; a poster of a recording shown above is not repeated under it
  (shared/page.ts `rowMedia`). One component does this everywhere a recording is the proof of what is open
  (components/Media.tsx `Recording`: the item's detail, a check's pictures, Your step's details), so none puts it
  behind a click again. Page weight: its box has a video's shape from the start, so nothing below it moves when it
  loads, and the player is made only once its box is near the part in view (below), reading the file's length and
  first frame (`preload` metadata) until it plays: a page of recordings reads only the ones scrolled near. Lists keep
  the small poster. Tests: `app/tests/unit/page.test.ts`, `app/tests/e2e/evidence-page.spec.mts`.
- **A page of many is light** (0.5.9). A page of dozens of recordings, pictures and requests shows its structure at
  once and takes a click at any moment. Each heavy thing (a picture, a request and its answer, a video's player, a
  played terminal's screen) is made only near the part in view: what is in view first, then what is within half a
  screen of it, one at a time, each in a slice of the main thread of its own, so no single task holds the window
  however many there are; once made it stays. Until its turn it is its box, at its size, shaded. One helper does this
  for every frame on the page and in the detail, for `Recording` and for a played terminal (`ui/near.tsx`: `Near`,
  `useNear`; `CastPlayer.tsx` `NearScreen`). A terminal at rest is its commands as text, with no recording read, so it
  never waits for a turn; Watch shows Pause at once and its screen is made in its turn. A tile holds its thing in a
  contained box (`contain: strict`), so what it lays out or measures lays out that box alone, never the page.
  Coming back draws nothing again: Back from an item shows the page that stayed, hidden, while the item was open, at
  its scroll, with no frame made or file read again; a tab or a card left and come back to shows the page from what
  was read, its frames filling in near the view, and as it was left: scrolled where it was, its groups open or folded,
  its item marked or open, and an item's checklist with "Show N more" and the line open as they were, the line at rest
  rather than playing again (`ui/kept.ts`, per card and tab, for the last 50; only those few values, never the page
  itself, so many cards cost no more memory than one). Before, a page
  of 52 items held the window for seconds on every open and every Back, sometimes until it crashed: every recording
  was made at once, and the tab's `:has()` rule made each of a terminal's letter measurements look through the whole
  tab. Tests: `app/tests/unit/near.test.ts`, `app/tests/unit/kept.test.ts`, `app/tests/e2e/page-speed.spec.mts` (the
  tab's first frame and a click within 150 ms, under 300 ms of long tasks; into an item and back the same, at the same
  scroll, no frame added, no file read; a tab or a card and back with no recording read again, scrolled and folded as
  left, a checklist's "Show more" and its line open as left).
- **A seen failure is decided on its row.** A finding a broken row shows (`claimed_findings`, and each broken row's own
  `finding`) is decided in that row's detail with Comment on it, Drop it and Ask, by the Findings tab's own code
  (`FindingChoices`; on a build, Fix it, Drop and Later, `ClaimedFindings`), all of them one list with a line between
  each, as the tab has them; the Findings tab (reviews) and Decisions (builds, `shared/rungate.ts` `buildFindings`)
  leave it out, so it is listed in one place and counted once. Once its fix is made the finding stays there, folded,
  saying **Changed in the code** with nothing left to choose (opened, the finding as it was), so the failure says what
  became of what it showed until the tests run again: the status lists a fix made in `findings.decided` with `made:
  true` (bin/flow `decided_views`), which Decisions leaves out (the record lists it among the changes). **The finding it
  shows** is drawn only over a finding that shows (ProofSetup.finding takes it as `heading`): one the card no longer
  has, a newer review having replaced it, draws neither. A failure claims only the findings linked to its test (its own,
  and those that name it) and those within 15 lines of its cause in the same file (`lib/flowpage.py` `same_place`). A
  changed hunk is no measure of closeness: a new file is one hunk from its first line to its last, and when it was one
  place, one failing test claimed every finding in the file. The same nearness places a walkthrough fault on a row and a
  fault phrased as a choice (`lib/flowattention.py`).
- **What is left is counted wherever it is decided** (reviews; `shared/findings.ts` `Left`, built with the Findings
  model). Still to decide is the rows on Findings and the claimed findings on their Doesn't work rows, and every place
  that says what is left reads that one count: each Doesn't work row says "2 findings to decide" in amber (`rowLeft`);
  the Behaviour tab's count is them, as the Findings tab's is its own; Findings' Needs you says "2 findings still to
  decide on Behaviour, under Doesn't work:" with a link to each row (its detail opens) and how many it waits on, or
  "And 2 on Behaviour, …" under its own rows, and "All decided." only once nothing is left anywhere (`noneLeftLine`);
  the tally ("Your review so far: … · 2 to go") and the Next panel count them too, and Go through findings leads to the
  first row on Behaviour when nothing is left on Findings. Flow drafts the comments once every finding is decided, so
  while one is left, a comment already decided waits (`heldComments`): the Comments tab shows, saying "Flow drafts
  your 2 comments once every finding is decided. 3 are still to decide." with Go through them (never hidden with no
  reason), and the decided row says "Flow drafts it once every finding is decided." in place of "Flow is drafting it".
  Tests: `app/tests/unit/left.test.ts` (and its guard that each place reads the shared functions),
  `tests/page_test.py` `new_file_test`. Shot: `docs/ux/findings-on-behaviour-{light,dark}.png` (Needs you, with "And 3
  on Behaviour, under Doesn't work:" under its own rows).
  A build card is the same (`buildLeft`, from the card's open list, else its serious findings not decided): a serious
  finding a failing test shows leaves Decisions for its Doesn't work row, whose detail decides it with the choices
  Decisions has (`panels.tsx` `ClaimedFinding`, through the same `ProofSetup.finding` a review's choices come by); the
  row says "1 finding to decide", the Behaviour tab counts it and Decisions no longer does, and the Next panel's Decide
  opens that row once nothing is left on Decisions. Until 0.5.8 a build card moved the finding there with no way to
  decide it. Tests: `app/tests/unit/deciding.test.ts`, `app/tests/e2e/decide-findings.spec.mts`.
- **Changed since you looked.** Opening a row keeps a `p:<row key>` mark holding a hash of its checks' results
  (`lookHash`); a later round whose results differ says "Changed since you looked" on that row. The page has no Mark
  read and no counter, and the card's reading progress leaves Behaviour out while the page is shown.
- **Before and after** (the pane and How it's built's contract cards, `shared/worddiff.ts`): long lines wrap, never
  scroll sideways; the words that differ are marked; a condition written as a comment at the end of a line (`# only
  when ...`) is its own line under it. An existing sibling is "Compared with the most similar one that already exists".
- **Nothing raw.** The page says nothing it can't say plainly (engine side in `docs/shapes-page.md`): a changed part
  is called by its name once the caption pass gave it one; until then the parts are one line, "A changed part" (or
  "3 changed parts"), whose detail says Flow names each part once it has read the change, with where each one is in
  the code behind its `</>` control. A file or function is never a title.
- **⌘F finds the page.** The card's search (`shared/search.ts` `pageDocs`; the engine's ⌘K, `lib/flowsearch.py`
  `page_docs`, the same) reads the page's own words, the detail's too: each row's and line's title, its checks'
  captions, what was checked and with what, its steps, and the before, after and why of what the change says of it.
  A hit opens its item's detail (entity `page:<key>`), unfolds Never seen running or the unchanged checks when it is
  there (so its line shows on the way back), and marks the words where they show.
- **Ask in the detail.** The detail's head has one Ask (no Ask on grid cells): it opens the inline thread about that
  item, given what the detail shows of it (`shared/page.ts` `itemAsk`: its title, each check with what was seen, what
  was expected, its steps, and what the change says of it, before and after). An item that is one behaviour asks in
  that behaviour's thread, the one the old view's row used (`passageKey('behaviour <id>')`), so what was said there
  stays; any other item has its own (`passageKey('page <key>')`). There is no Raise here: a finding a row shows is
  decided in its detail already.
- **Your step in the detail.** A never-seen line for a test waiting on the person's step shows that step in its detail
  (`YourStepPanel`), with what they can do: give Flow what it lacks, let Flow set it up, walk through it, or check it
  themselves and say whether it worked.
- **A command shows its own recording, as a terminal session.** The commands one test ran (each recorded by `flow rec`,
  or written down) are one terminal, each after its own `$` prompt in the order run, never one box per command nor one
  stacked on another (`shared/session.ts`, `CastPlayer.tsx` `TerminalRunView`). The window is dark in both themes, with
  a thin title bar. At rest, on the tile and in the detail, it is its prompt lines as plain text and Watch: no xterm, no
  recording read, no font waited on, so a page of many runs opens at once. The film's controls are Watch, Pause, Resume
  and Watch again (0.5.12), never Replay, which runs the test anew (section 41). Watch answers in the same frame (it
  turns to Pause) and the session plays as a person would see it: each command typed at a natural pace, Enter, then its real
  output at its real times, long pauses shortened, the window growing as it fills; at the end the whole session stays,
  with Watch again. Space or Enter on the focused terminal plays and pauses; the arrows and Esc stay the page's. With reduced
  motion, Watch shows the last screen at once. The facts are not printed into the terminal: how each command ended, how
  long they took and whether Flow cut one sit in a quiet line under the window ("Exited 0 · 1.2 s"), the one place a
  run's time is said: the check's step line ("Run the export · 1.2 s") is left out under a run or a call that says how
  long it took (`shared/checklist.ts` `stepLine`). A run of the same
  commands on the base branch, or in the Before pass, is Before and After as a toggle over the same window; once played,
  a side shows whole at once, to compare. `flow rec` records one command at a time and refuses a shell with its trace
  on (`bash -x`, `set -x`), whose `+ command` lines read as the program's own output: a check that runs two commands
  records each and the page plays them as one session (lib/flowcast.py `traced`). Tests:
  `app/tests/unit/session.test.ts`, `app/tests/unit/evidence-at-rest.test.ts`, `tests/cast_test.py`, the rec suite of
  `tests/run.py`, `app/tests/e2e/evidence-page.spec.mts` (screenshots `docs/ux/evidence-terminal-rest-*.png`,
  `docs/ux/evidence-terminal-played-*.png`).
- **A behaviour proven by commands and calls is a checklist.** Its detail is as long as its tests at one line each,
  never as what they printed (`Checklist.tsx`, `shared/checklist.ts`). A line is a test: how it ended (works as a quiet
  dot, anything else in words), what it saw, and the command or call it made, less the words every line's begins with,
  so the option that differs shows (`… --status paid`); a call is its method and the part of its path that differs
  (`GET …/43`). A test of several shows its first and how many more (`POST /api/members/export +2`): the first gives
  way at any width, the count is never cut, and every one is on hover and in the line opened. One click opens the line in place and plays
  its terminal, or opens its call; opening another closes it, so one terminal is open at a time. A behaviour's only
  test, and the test that failed on one that doesn't work, are open from the start, at rest. The first four lines show
  and the rest are behind "Show N more", in place: four read at a glance as a set and leave room on one screen for what
  the change says below. A test that needs the person (it failed, waits on them, could not run or was not run) comes
  first, in the order run, and is never behind "Show N more", however many there are. Every line is a button: Tab
  reaches each, Enter or Space opens it, and the arrow keys stay the detail's. The line open and "Show N more" stay as
  left when the person goes to another item, tab or card and back, the line at rest rather than playing again
  (`ui/kept.ts`, as the page keeps its groups). A behaviour with a screen, a picture or a video keeps its frames over
  its checks. Three layouts were compared on the demo's behaviour of seven commands: lines
  that open in place; one terminal over the list playing the line chosen, which put output before the reader knew what
  was checked, sat far from a line chosen low in the list and took the arrow keys from the page; and one session of
  every command with the list as chapters, which mixed every output in one window and lost each test's own result, exit
  code and Before. Tests: `app/tests/unit/checklist.test.ts`, `app/tests/e2e/evidence-page.spec.mts` (screenshot
  `docs/ux/evidence-checklist-*.png`), `app/tests/e2e/page-speed.spec.mts` (kept as left).
- **What was seen is said once** (0.5.12). A sentence shows in one place of an item: a row whose title is what a test
  saw has no "Saw" repeating it, and a check says only what the item's title, its Saw and Expected and the check's own
  line don't already (`shared/page.ts` `rowSaid`, `isSaid`, `checkSays`). Tests: `app/tests/unit/page.test.ts`.
- **One behaviour is one row, with every check.** A test that failed one check, and a test whose every behaviour a
  failure is about, are in that failure's Doesn't work row: its failures first, then the checks that passed. Nothing
  of it is also Seen working, which would say it works while Next says it fails. The row stays where its findings are
  decided, with the failure's title and what was seen and expected; the behaviour's own words are under "What the
  change says". The person's own observations and changed words stay rows of their own (lib/flowpage.py `joins`,
  `absorb`). Tests: `tests/page_test.py` (guards, one_row), `app/tests/unit/checklist.test.ts`,
  `app/tests/e2e/evidence-page.spec.mts`.
- **Before and After, of any kind** (0.5.3). A check that repeats one the Before pass saw on the old app (`flow
  before`) shows the two, each labelled: a screenshot beside a screenshot (`Frame.tsx` `PairView`), and a request or
  a command as one view with Before and After as a toggle over it, never interleaved. A Before seen on a base the
  change has since moved on from says "Before, on an older base", and in the detail a pair whose browser steps the
  change altered says the steps changed. A shift of The change shows such a pair under it when one of its rows has
  one, and only then is its Was not "from the code". The page's observation says whether it has a Before (`before`).

Demo: every demo card with a test pass shows the page the real engine builds from that card's own fixture data
(`scripts/make-demo-pages.py`, run on purpose, writes `fixtures/record/pages/<card>.json`). `FLOW_APP_DEMO_SHOP=1` adds
the review "Search your orders", the engine's own page fixture (`tests/fixtures/page/shop-orders/`, its page
`fixtures/record/shop-orders-page.json` from `python3 tests/page_test.py --write-app-fixture`). `FLOW_APP_DEMO_CLI=1` adds
"Export orders as JSON from the command line", whose tests are real terminal recordings with a before on the base
branch, made by `flow rec` (`scripts/make-demo-casts.py`); eight of them try the export's options with JSON for one
behaviour, and one of those fails, so its page has a behaviour proven by many commands and a command that fails.
`FLOW_APP_DEMO_MANY=1` adds "Export orders in every format", a page of 53 items, most of them terminal recordings
(`src/main/fixtures-many.ts`), for the page's speed. Tests:
`tests/unit/page.test.ts`, `tests/unit/worddiff.test.ts`, `tests/e2e/evidence-page.spec.mts` (an item's detail in the
page's place, in the card's column and never over the browser pane, under 100 ms from the click; the arrow keys and
Esc, back at the same scroll with the item marked; the finding decided in the detail and absent from Findings; before
and after wrapped and marked; ⌘F on the page's and the detail's words; Ask in the detail, in the item's own thread with
its context; a waiting test's step in the detail). `tests/page_test.py`
`nothing_raw` checks every demo page. Screenshots: `docs/ux/evidence-page-{light,dark}.png`,
`docs/ux/evidence-page-pane-{light,dark}.png`.

## 48. Notifications (0.5.12)

The moment something is expected of the person they are told, with Flow's window hidden, closed or behind other apps.
The engine still posts nothing (section 1: `notify()` logs an event); the app does, from its main process, since a
hidden window stops asking and on a Mac the app runs with no window at all.

**One rule for what needs the person.** `shared/needsyou.ts` `whatNeedsYou(tasks, inbox)`: the cards whose tiles say
Needs you (`waitsOnYou`), those with reviewers' comments waiting on their pull request, and the pull requests waiting
for the person's review. The sidebar's counts, the number on the app's icon and the notifications all read it.

**What is told.**
- *Cards that need you*: findings to go through, a plan to approve or a question in it, a decision, a test step only
  they can do, drafted comments, a round of the author's changes that is read, reviewers' comments on their own pull
  request, a run that stopped. Also a change **built and tested, ready for them to look at**: that is told, and not
  counted, as the sidebar never counted it (it waits for nobody; it is theirs to pick up).
- *Pull requests waiting for you*: a new one, one asked again, one pushed to since their review.
- *Chat replies*: Flow's answer to something they sent in a chat, or in a thread asked about something on a card, only
  while no window of Flow's has the keyboard. A reply that leaves the card needing them is told as the card's need,
  once. One they stopped is not told. Several on one card are one, the newest.
- *A change's first tests* (section 51), the one thing told that asks nothing: that its main few tests worked, or
  didn't yet, while it is still being built. Once, at once, said by itself, and gone once the card comes to rest.
- Never other progress, nor anything else that ends and asks nothing of them. Not told: a pull request that can be merged now
  (the card's page asks GitHub that, and only while it is open), and a repair's own chat on a machine's page.

**The words are the card's own.** The title is the card's name; the body is its Next panel's sentence. Both the page and
the notification build it from the same place (`shared/nextcontext.ts`, given to `nextView` and `reviewNextView`), so
they can't disagree; a change that is ready with something beside it that needs them says that line instead. The status
is read once each time the card comes to rest, never polled. A reply in a thread says what it is about, the words the
thread's chip has: "Flow replied about “How long should a download link last?”."; in a chat, "Flow replied in the chat."

**Once per need** (`main/notices.ts`, `shared/notice.ts` `cardAsk`). Each thing asked has a key that holds while its
words change: the engine's own for a finding, question, decision, comment or step (a step again once its test ran
again), the drafts, the round, each attempt that stopped, else the stop or the step the card is at. A card is told when
a key is there that was not before. A finding a later review worded anew has a new key, so one that went and one that
came saying the same (`choiceLikeness` 0.6 or more) are one. A need that is over and comes back is new. Work the person
starts on a card here is news when it ends, whatever it asked before.
- *At rest first.* A card is read once its tile has stood still for 5 seconds (20 at most when it never does), so what
  Flow goes on with by itself is never told. A card whose page says Flow is on it is looked at again.
- *Not what they are looking at.* Nothing for the card shown in a window with the keyboard, for what changes within 10
  seconds of their own click on it, or for a run they stopped. Another card is told. Opening a card takes its
  notification away, and one that said Flow replied in its chat.
- *Not a storm.* What waits when a machine first lists its cards since Flow opened is taken as known: the icon's number
  shows it. So a restart or an update tells nothing twice, with nothing kept on disk. What comes within 3 seconds is
  one notification ("3 cards need you", with their names) that opens the board; after a sleep everything that arrived
  waits 20 seconds, as the machines answer one by one, to be one. A machine that was away says what is new once it is
  back, as one.
- *Gone when settled.* A notification whose need is gone is taken away; one for several goes with the last of them.

**A click** brings Flow forward, making a window when there is none, on the card, and goes where the Next panel's button
goes when that is a place (a tab at its row, Your step, the decision not followed: `placeOfNext`). It never presses a
button that does something: for Approve or Try again the card opens with the panel itself brought into view and marked a
moment, also when the card was open already and scrolled past it. Settled meanwhile, the card just opens. A pull request
opens its preview.

**A reply opens its own conversation (0.7.2).** A notification carries the place of what it tells of, down to the
conversation (`NoticePlace` `reply`: the card, the session and, for a thread, what it was asked about and where, as the
dock keeps it, shared/askdock.ts `Asked`), and a click opens exactly that, on screen:
- *The plan's chat, the discussion or another chat of the card*: the Chat tab with that very chat picked, on builds and
  reviews, whichever was picked last.
- *A thread asked about something on the page*: the card, on the tab it was asked on, its panel open beside its source
  and scrolled into view, whether the panel was open, on the dock or closed, or the window is made anew. It is the
  dock's own way back (section 19). Open already on the page in front, it is left as it is: nothing moves.
- *A thread shown in its own row* (a finding's, a plan review point's) opens the row at it, unfolded wherever it is; one
  asked on View changes opens View changes.
- What lies over the page (View changes, a sheet) closes when what is told is not on it. A dialog the person is writing
  in (New change) stays: their words are not thrown away.
- A thread whose place is no longer known opens the card's Chat tab, never an error or an empty page. One whose source
  the page no longer has waits at the card's top right, as from the dock.

**The number on the icon** is the sidebar's two counts together, and clears at none. On Linux it shows where the desktop
supports it (Unity's launcher entries).

**Settings, Notifications**, only this computer's: Tell me when something needs me, Play a sound (on), What to tell
me about behind a row (the three kinds), Send a test, and on a Mac Open System Settings beside it, which goes to Flow's
own page there. Off is off at once: what is shown goes, the icon clears and
nothing is watched; on again, what waits by then is taken as known. Do Not Disturb and Focus are the system's.

**On a Mac, Flow asks first** (0.5.13, `main/noticeask.ts`). macOS asks once, in a corner banner that is easy to miss,
the first time an app touches its notifications at all. So while the person has not answered, Flow touches none, the
switch in Settings shows off, and only the number on the icon is there, which needs no permission. One slim bar at the
top of every window, as the update bar is (with that one there, only that one), says what there is to say:
- *Ask.* Once something needs them (the sidebar's count) and setup is done: "Get notified when a card needs you, even
  with Flow in the background." **Turn on** has macOS ask now and sends a confirmation, "Flow can notify you". **Not
  now** is no: the switch is off, the icon clears, and the bar never comes back by itself.
- *Asking.* macOS is asking, and to choose Allow. The confirmation is sent again now and then for a minute, and when
  they come back to Flow, always in the last one's place; once one gets through the bar goes by itself.
- *Blocked.* Whenever one Flow sent is refused, the confirmation or any later one, or macOS's question went unanswered
  for that minute: notifications are off for Flow in macOS, with **Open System Settings** and **Not now**. Coming back
  to Flow sends the confirmation again, and the bar goes if it gets through. Not now is for good: only moving the
  switch in Settings themselves has the bar say it again.

Ticking the switch is Turn on, and always sends the confirmation, so they see at once whether it works. Its row in
Settings says asking and blocked in the bar's words, also after Not now. What shows is worked out once, in the main
process, and sent to every window (`NoticeView`), so a click in one clears the others. Kept in the app's settings.json:
`on`, absent until answered (0.5.12 kept it once any switch was moved, so those people have answered), `hushed`, the
Not now to blocked, and `macAnswered` (below). Linux asks nobody and never says one was refused: on by default, and no bar; a desktop with nothing
to show them says so.

**What macOS says of permission** (`main/notifier.ts`; Electron 45.7, read from its source). Electron has macOS ask as
its first notification object is made, and keeps the answer to itself. An error from macOS is `failed`: notifications
are off for Flow, or the build is unsigned. No error is `show`, and that is not proof: while macOS's own question is
unanswered it takes a notification, gives no error and drops it (Chromium's own notes say so). So until one got
through, one that says `show` is looked for among those delivered (`Notification.getHistory`) for a second
and a half: there, it got through; not there, macOS is still asking. Once one got through or was refused, the question
is answered: that is kept (`macAnswered`), and from then on, in later runs too, macOS is taken at its word. So someone
who then keeps Flow's out of Notification Centre, where they are missing from that list though the banner shows, is
never told they are blocked. One that got through may still be kept quiet by a Focus.

**What it costs** (`main/noticewatch.ts`). The boards are watched on the push stream the windows use (section 46): with
someone watching, a machine's Flow looks over its cards' folders each second, as it does for an open board, and starts
nothing for it. A line lists the cards once, unless a window listed them already; with a machine's stream down the
cards are listed every 30 seconds, else every 5 minutes for safety. The review inbox is the one long request a window
holds, taken over while no window asks, so GitHub is asked every 3 minutes with Flow in the background too.

**Quitting Flow means no notifications**, and on Linux closing the last window quits. There is no background helper.

Everything goes through one small interface, `main/notifier.ts` `Notifier`: the system's, and one that only records,
used for the demo data and in every test run (`FLOW_APP_DATA=fixtures`, `FLOW_APP_USER_DATA`, `FLOW_APP_HIDDEN`), which
a test reads as `__flowNotified`, and can have refuse or still ask. Those runs count as answered, so no bar moves
another test's page. `FLOW_APP_NOTICES=quick` watches the demo's boards in a test, with short waits; `ask` does so as a
Mac where nobody answered. Tests: `tests/unit/notices.test.ts` (when, on a fake clock), `tests/unit/noticeask.test.ts`
(the bar and what is kept), `tests/unit/notice.test.ts` (the words, the places, what macOS says, and that nothing but
the notifier makes a Notification), `tests/unit/noticewatch.test.ts` (the cost), `tests/e2e/notifications.spec.mts`.
Screenshots: `docs/ux/notifications-{closed,kinds,refused}-{light,dark}.png`,
`docs/ux/notifications-bar-{ask,asking,blocked}-{light,dark}.png`.

## 49. Change anything a card shows (0.6.0)

Flow shows what a change does and how it's built, and the person shapes both. Until 0.6.0 they could ask about anything
on those tabs and change it only in a chat or a box at the top, saying again what they were looking at. Now:

**Ask or Change on everything in a build, Ask or Raise on everything in a review.** One rule with no list of what it
covers: a behavior, a line of The change, a choice, a difference from the plan, an API's request and response, a table,
a diagram or one part of it, a risk to decide, any words highlighted. What offers Ask offers Change (`Askable`, the
opened item's header, the bar over a highlight, a diagram's part, a risk's row), from one switch (`BehaviourCtx.change`,
`InlineAsk change`), so a new part of the page has both without being told. A review is someone else's change: Ask and
Raise, an opened behavior included. A finished change is changed by a new one: Ask alone, and the engine refuses the
rest (`change_ended`).

**Change is a prompt.** It opens the item's own conversation, the one Ask opens, at "What should be different?". The
item's agent works it out against the plan and the code and gives it to Flow with a tool, `propose_change`
(lib/flowdecidemcp.py), never in words Flow would have to read. Flow shows **the same thing back, changed**, as the last
word of the conversation: a sentence as a sentence, JSON as JSON, both with the words that differ marked (a sentence
said another way altogether is shown as two, not as a page of marks), a diagram drawn as it would be with Show how it is
now; then what else changes with it, what stays the same, and who it breaks when it breaks someone. **Make this change**
or **Not now**. Saying more adjusts it: the offer folds to its line while the reply is worked out, still there to say
yes to, and the newer one takes its place. A conversation offers one change, the newest. It stays Change until something
is said, minimized to the dock or not; after that it is a conversation like any other, and Change asks again. The offer
is the last thing in the transcript (`atEnd`, Chat.tsx), so however tall it is, its buttons and the box stay in reach.
Its diagram opens full size to look at only (`zoomOnly`): the offer is answered as a whole.

**Asking is not changing.** "What if it kept the old name?" gets an answer and no offer; "Yes, let's do that" in the
same conversation gets the same offer Change does. The agent decides which it was (bin/flow `CHANGE_RULE`), and nothing
is made before the click either way. What the record's draft would propose from the same turn is not proposed twice
(`proposed_since`); what it proposes that a thread used to drop without a word (a change to the plan, a note for the
pull request) shows there as it does in a chat.

**What Make this change does is the engine's to say** (bin/flow `thread_change`), never the button's:
- *Once the change is built*: a decision like any made after the build (section 25), so it is checked, made, tested and
  brought into the plan, with no new approval. The fix is told what the person saw (`changes/<id>.md`: as it is, as it
  will be, what stays) and says which part differs when the code cannot do a part of it. What someone would see goes in
  as what a test is to see (`expect`), so a result that is not what was agreed says so on the item: "Changed to: … · A
  test saw something else".
- *Before the build*: into the plan, by the plan's own conversation, which is told the change and not asked about it
  again. An approved plan is opened first and approved once more; the offer says so before the click (`offerNote`).
- *While the first build is being written*, from the approval that starts it (`first_build`): it waits, with Cancel, and
  is made as soon as that build is (`changes_after_first_build`, in the background as `record --changes`). Nothing is
  refused and nothing stops the build. When the build it waited for is no longer running, its line says so and offers to
  put it in the plan.

One said yes to and not made yet can be said yes to again (Try again, Update the plan): it goes where it goes now. The
answers to one change reach Flow in the order they were given (`after`, intent.ts), so a Cancel never overtakes the yes
it takes back; Cancel on one waiting in the plan's queue takes its message out too, so the plan is never told of it.

**Where it stands is on the item**, wherever the item shows, from the click on: Proposed (Read it), Changing to … (Flow
is making it, or what it waits for, with Cancel), In the plan now, Changed to …, held because it changes what the change
is for, or not seen as agreed. A row folded as read, or folded shut, still says it. A finished card says only what was
changed. A tile says the same in two words. The margin's marker shows a change was made there. The click shows it at
once by the shared click mechanism (section 46; `withChangeAnswered`), and a second click never makes a second decision
(`flowchange.settle` moves it once, under a lock).

**What it costs.** A status carries one line a change (`changes`, lib/flowchange.py `shown`: one small file, the settled
ones kept to the newest 60), never the proposal, which its conversation has. The app works each item's line out once per
status for the whole page (`cardLines`, the same value while the lines say the same), and reads the plan's conversation
only while a change is on its way into it (`useChangeTurns`). A card with no change pays one lookup a row.

**Only on a Flow that has it**: route level 32 (`changeThis`, shared/fleet.ts). An older machine's cards offer Ask, as
before, until flow home updates it.

Shapes: shapes-decisions.md, "Change on anything". Tests: `tests/change_test.py` (the tool, the store, each way it is
made, two clicks, the first build), `app/tests/unit/changethis.test.ts`, `changethis-clicks.test.ts` (the order answers
go in), `app/tests/e2e/change-anything.spec.mts` (every Ask on a build has its Change; the offer in each form; its
buttons and the box in sight however tall; at once on the row). Screenshots:
`docs/ux/change-anything-{offer,making,diagram,api,read,page,plan,narrow}-{light,dark}.png`.

## 50. What Flow chose, while the build still runs

A plan never says everything. What the build decides without the person (`deviations.md`) used to be read after the
reviews, the fixes and the tests, when changing it costs all of them again. It shows while the reviews still run.

**From the simplicity check on, never before.** The card lists the build's choices once that check has let the build
stand: it passed, it was let through after its retries, or it is not one of the card's reviews. A build it sends back is
written again and chooses again, so a choice listed earlier could be gone a minute later, and a change made to it would
be to code about to be replaced. `settle_choices` marks the build (`stages.implement.settled`), `run_implement` takes
the mark away, and `run_view` lists the choices by it (`choices_settled`), so Decisions, How it's built, the record and
the chat all agree. A card built before the mark existed shows them as it always did, and so does one whose pull
request was opened early, as nothing writes that build again.

**One quiet line, and nothing waits on it.** While the build runs, the Next panel says "Flow made 2 choices worth a
second look", or the choice itself when there is one, and opens Decisions at it (`choseNote`, shared/stages.ts). Only
the ones Worth a second look are counted (section 19: a different answer would change what someone sees, or be costly
to undo); one that nobody would see is on How it's built alone. The panel still says nothing is needed. Kept or
changed, a choice leaves the line at the click; once the build ends the line is gone and they are on Decisions, like
any other.

**Each can be changed there and then**: Keep it or Change it on Decisions, Ask or Change on How it's built. A change is a
decision like any made after the build (section 25): it is saved at once and made as soon as the code is free.

Tests: `tests/choices_test.py` (a build sent back, one that stands, a card without the check, an older card),
`app/tests/unit/stages.test.ts`, `app/tests/e2e/flow-choices.spec.mts`. Screenshots:
`docs/ux/flow-choices-{decisions,built}-{light,dark}.png`.

## 51. The first tests, while the reviews still run

A build reviews the change, fixes what the reviews found, and tests it at the end, so the first sight of it working, or
not, came last. So every build tries the main few of its plan's tests beside the reviews. It is how a build
runs, with nothing to set (0.6.2 and 0.6.3 had it as a setting, off by default).

**Which, and when.** Three at most, the ones that prove the most of what the change is for, in the order a person meets
it: how it behaves, looks and feels, then its rules (`main_few`, lib/flowearly.py). They start once the simplicity
check lets the build stand, as the reviews start, and never between two rounds of fixes. They are not due when the
build's own test pass isn't ahead, when tests of the change were run before, without a stack, on a card of several
repositories, once the pull request was opened early, or while the change's app already runs (bin/flow `early_due`).

**A command of their own, with a record of their own.** `flow early-tests` (hidden; only a build starts it) runs them in
its own process: a test pass marks the card it holds with its slot, its session and what it reports to, and every agent
started meanwhile would take those marks as its own. What they do is in `early-status.json`, `early-reported.json` and
`early/`, never in the `test` stage, which says the build is tested and moves its progress to the end. So the build's
steps never jump, `build_test_due` still holds, and the test pass at the end always runs.

**They stay out of the way.**
- They run last in line (`yields`): anything the person asks for goes first, and ends them.
- They never take the last free slot while another change's app runs, nor an app the person started.
- The app is started for them and stopped again, so no fix is written under a running app. The data they made stays
  only while the code they ran on does: once it changes the slot is given back, and the test pass starts from the
  baseline (`early_release`), except where the slot held data before or the person tried the app meanwhile.
- They have 15 minutes. When the reviews end, ones still waiting to start are cancelled, and ones that run are waited
  for 3 minutes at most.
- They run on the Testing step's tool; one that has no browser skips them.

**However they end, the build ends as it would have.** Not started, failed, hung, stopped or out of time, they make no
stop, no step for the person, no finding, and nothing for the fixes to work on; an error in ending them never reaches the
build. The card says why they didn't run in one
quiet line, and that they run at the end as usual.

**What the test pass at the end keeps.** A test that worked early stands only when not one file changed since, nothing
else is asked of it, and the slot still has its data; its results, pictures, recording, logins and values then join the
pass's report (`join`), and the pass runs the rest. After any edit all of them run again: which files a test depends on
is only what it listed, and it can miss one. One that failed early always runs again. The pass's own numbering, record
and page know nothing of the first tests, and they go from the card once it has run.

**On the card.** Behaviour opens with **First tests** (behaviour/FirstTests.tsx, words in shared/early.ts, from the
status's `early`): each test with Worked, Didn't work yet, Trying it now or Next, and what was seen, as each comes in.
Pictures and recordings land with the report, at the end. It is kept apart from the page's proof, and nothing is counted
from it. Once the code changed, it says that they were seen before that and run again. Each row has Ask and Change, as
everything on a build. The Next panel says "The first tests are in: 2 worked, 1 didn't yet" in one quiet line, beside
what Flow chose, and still says that nothing is needed. One notification tells the same while the build goes on (section
48), from the tile's `first_tests`. All of it is read by presence, so an older app or an older machine shows the card as
before, with no API level of its own.

### A change you decide while the first build is reviewed

Seeing the change early, and what Flow chose (section 50), means changing things early. A Change said yes to while the
reviews run is saved at once, as ever. It used to wait for the whole loop, or go in under it, and then the whole change
was reviewed again and could be sent back.

**Its place is between a round's reviews and its fixes** (`let_yours_in`): the reviews have read the code, and no fix is
written yet. The card's service makes it as any other (`flow discuss`, section 25), whose check reviews **that change
alone**. The round's reports then still stand beside that check, so the loop goes on with them, each finding confirmed
against the code as it is now, and a fix round's review (`delta_round`) still reads only the round's own fixes. The
simplicity check may still find something in the change or in a fix; it is fixed in the loop, and never sends the build
back to be written again; nor does it when the build was stopped after that check had passed, the change was made
meanwhile, and the build is started again. From a round's fixes until its reviews have read them, the build keeps the code (`fix_round`),
so what a review reads is one set of edits. Each time it gives back the code alone (`leave_code`): it stays the card's
one build from start to end, and another run or a Finish waits for all of it.

An edit nobody checked (by hand, or a check that failed) is not taken as reviewed: a whole round runs, as before. The
build waits for the person's change while it is worked on, 30 minutes at most, and 45 seconds for one that nobody starts.
Past that it takes its own place in line for the code again, so it still never writes under a change being made, and one
not begun goes in when the code is next free, as it always could.

**Work that comes due always starts.** The card's service (lib/flowowner.py) looked for due work when a status arrived
that was read after the last change it saw. A status read just before the change was noticed, and already showing it,
counted for neither, so on a card where nothing else moved the work waited until something did. Such a status now counts,
and one read too early is read again; one that can't be built is tried again after 2 seconds, then further and further
apart, to a minute (`RETRY_S`).

Tests: `tests/early_test.py` (which tests, joining the results, whole builds: without a stack, standing, fixed since, failing early,
held up, hanging, out of time, can't start, stopped, tried by the person, one AI tool alone), `tests/midway_test.py` (a
change before the fixes, none, no service, one not checked, one that fails, slow, stuck, late; the one build of a card), `tests/owner_test.py`,
`app/tests/unit/early.test.ts`, `app/tests/unit/notices.test.ts`, `app/tests/e2e/first-tests.spec.mts`. Screenshots:
`docs/ux/first-tests-{running,done,none}-{light,dark}.png`.

## 52. What a chat may do, and Flow's records

A chat on your own change is you at work, so it does what you ask: commit, stash, edit another repository, use Docker,
`gh` or `ssh`. The one thing kept from every agent, that chat included, is what Flow knows about a change. That moves
only the way Flow moves it: the agent calls Flow's step, or you click its button. There is no Allow to answer and no
setting.

**The lock, for every agent** (`hooks/guard.py`). Refused, by a file tool or in a command that doesn't only read: the
files Flow keeps of a card (state, record, findings, plan, conversations, requests), other cards' folders, and Flow's own
folder of settings (a session that sets Flow up, or repairs it, writes there). So are the `flow` commands that decide,
approve, post, push or finish. Each refusal names Flow's way. A step still writes what it is told to: `CARD_OPEN` lists
it, `plan.md` only where Flow has the plan written (`FLOW_PLAN_TURN`). A file or command nobody has decided about is
locked, and a test fails until someone does.

**The chat on your own change** (`FLOW_CHAT`: the main chat and side chats, once they may edit). Besides the lock, only
two things: the secrets you gave stay out of sight, and the change's folder stays on its branch (it suggests a worktree of
its own). It is told to do what reaches others, or can't be undone, only when you asked. Steps nobody watches, a chat on
someone else's PR, a repository chat and a discussion in a terminal keep the limits they had.

**Flow's ways, from the chat** (`lib/flowdecidemcp.py`, noun `chat`):
- `record_decision`: what you decided on an open question, a finding or an earlier decision, by its title. The reply
  shows it, with Change, as in an item's own thread.
- `propose_change`: a change to what it does or how it's built, offered with Make this change (section 49).
- `offer_step`: push, open the PR, update from the base, approve the plan, run the tests or Done discussing, as that
  step's real button under the reply (`shared/chatsteps.ts`) until it is clicked or you say something else. A push of
  edits nothing has checked offers the check first.

What a tool recorded or offered in a turn, the pass that reads the conversation after it doesn't offer again
(`flowdraft.handled`).

**Notes never decide.** A turn's notes could once decide a finding by what they said of it. A decision there that didn't
come through the tool is now left out when they are merged (`undecided`, lib/flownotes.py), and the chat says nothing was
recorded. How a decided fix went (made, its summary) still comes from the notes.

**While Flow works on the code**, the chat leaves the code alone and does the rest. An edit you ask for is kept as one
request on the card (`edit_later`, intent `chat.edit`), shown over that chat's box with Cancel, and the card's service
makes it in that chat once the code is free. With no service running, the chat says the edit wasn't kept.

**What each tool enforces.**

| Tool | Flow's records | The code while Flow works on it | The branch, and what a step may not do |
|---|---|---|---|
| Claude Code | the guard | the guard | the guard |
| Antigravity | the guard | the guard | the guard |
| Codex | its own sandbox | the same on a Mac; else it only reads | its instructions |
| Gemini | its instructions | it only reads | its instructions |

Codex holds its commands to folders, so Flow gives it folders without the records (`card_rules`, `writable_for`,
lib/flowrunners.py). A chat or a planning turn gets a permission profile, which can also say "anywhere but": on a Mac,
from Codex 0.138. An older Codex, or settings of the person's own that choose a sandbox (`sandbox_mode`), gets the plain
list of folders, where a chat can't write outside the change and a planning turn can still write the whole card. On Linux
it always gets the list, and since that takes only folders that are there, a step nobody watches can write the whole card
there too.

Codex cancels a call to a server's tool that it would have asked about, as nobody is there to answer, so Flow marks the
tools it gives as approved (`default_tools_approval_mode`). Without that it cancelled a decision, and any tool marked as
changing something.

Tests: `tests/guard_records_test.py` (every `flow` command and every file of a card, decided), `tests/chat_tools_test.py`
(the tools; a kept edit made by a running service), `tests/notes_merge_test.py`, `tests/chats_test.py`,
`tests/runners_test.py` (`records_test`), `app/tests/unit/chatsteps.test.ts`, `app/tests/e2e/chat-steps.spec.mts`.

## 53. Remote access

A machine added by its address is reached only from a network that can see it. Remote access reaches every machine
from anywhere, through one small server of the person's own with a public IP address (the relay). It is optional. For
someone who has not set it up nothing changes: no program runs, no file is made, and the Machines page has one more
line. In a copy of the app that has no remote access in it (`available` false) not even that line shows.

This section is the screens. The state they show, the calls they make and the files behind them are
`docs/shapes-link.md`; the window reads one state (`LinkView`), which the main process sends on every change.

**The offer.** Under the list of machines, one line of small muted text: "Reach your machines from anywhere, through a
small relay server of your own." and **Set up remote access**. It has no box, mark or colour, and it does
not come back as a reminder anywhere else.

**Set up remote access.** A dialog in the manner of Add a machine, with two numbered steps. The server it asks for is
the relay, and someone who has only ever added machines would take it for one of those. So the dialog says what it is
before it asks, and every label names it: "Remote access goes through a relay: one small server of your own with a
public IP address. It only passes connections along. You add your machines after this."

1. *The relay server's IP address.* Its public IPv4 address. Anything else is answered at once in the state's words
   ("Enter the relay server's public IPv4 address, like 203.0.113.5."), and what was typed stays, selected.
2. *Paste this on the relay server.* One line, in a box that never wraps it and is not a field: a click selects all of it, **Copy**
   copies all of it. Under it, "Works once, for 10 minutes" and the time left. While the line is being made the step
   says so; on a Mac it adds that the Mac may ask for an approval first, since the first setup makes this computer's
   keys.

When a server has run the line: "Is this your relay server?", its name, its system, and the words the server also shows in its
terminal, in large type, with "The server shows these words in its terminal. Check that they are the same." **Use it**
has the focus, so Enter is yes; **Not mine** ends the line. After Use it the dialog shows what happens in the state's
words, each with a clock: waiting for the person's approval on this computer, then starting the relay, which can take
a few minutes and says so. Then "Remote access is on. It starts again by itself." and **Done**.

Every way it can end without being on shows the state's sentence and keeps the address, with **Try again**, which
makes a new line: a line that ran out (amber), a failure (red, what the server said under Details), "Not mine" and
the person's own no to the approval (plain notes, not errors). Escape and Cancel end a line that is still open. Once
the approval has begun, the button reads Close and closing leaves the setup running: the offer line then says what it
is doing, and the dialog opened again shows where it stands. The address last typed is kept while the app runs.

**On the Machines page, once it is on.** A group "Remote access" between the machines and Connections. Its one row
says "On", the relay server's address and its state in the state's words ("Connected"), with **Check again** and
**Remove**. When Flow can't reach the relay, or remote access isn't running, the sentence takes a line of its own
under the address, the mark turns, and what the program said is under Details. Under that row, only what needs a
look: a machine that joined and was never set up (with Set up and Forget), a machine that was forgotten while it
could not be reached ("…it still lets this Mac in" until it hears: Flow tells it when it answers again, and the line
goes), a machine being added whose dialog was closed.

Remove asks one question when no machine is reached through remote access. With machines still on it the click is
taken all the same, and the answer is the state's own: "Machines are still reached through remote access. Forget them
first.", on a row with Dismiss. The button is never disabled.

**Add a machine, with remote access on.** The same dialog starts with a line instead of the address: "Paste this on
it" (the line, Copy, how long it works), then "Check that it's yours": the machine's name ("lab-box wants to join"),
its system, the words, **Add it** and **Not mine**. Under the steps, "Then Flow installs what's missing and takes you
through each sign-in." Once the machine is added the dialog goes on into the checklist of section 13 for the name it
joined under, through the same code as after an address (`connect` in `MachineSetup.tsx`); nothing of the checklist
is copied. **Use its address instead** ends the line and shows the address step of section 13. With remote access not
set up, Add a machine starts there.

Add it is a yes for the machine whose words are on the screen and no other. A machine whose name Flow already has
for one of its machines (one added by its address) does not join under it: the note says so, and that Use remote
access on that machine is the way when it is the same one.

**A machine added by its address.** Its ⋯ has **Use remote access**. One question first, "Use remote access for
lab-2?", with the one thing to know: "An open terminal on lab-2 will close." The move then shows on the machine's
page, in its checks, from the click: what Flow is doing in the state's words, with Cancel. A move that did not go
through says why (what a program said under Details), that the machine is as it was, and has Try again and Dismiss.
One that went through says so. The machine keeps its name and its cards.

**Where a machine is shown.** A machine that has to do with remote access has one more quiet line on its row, and a
row in its page's checks (`linkLine`, `shared/link.ts`). It is the first of these that applies: what Flow does on it
now (a move, a removal, an update of its own remote access); why its move or its update did not go through; why it
can't be reached through the relay; that its move or update went through; that it has not taken the newest list of
who may reach it yet; else only "Reached through remote access". Forget machine is the same button as ever, and its
question shows what Flow does while it runs.

**Rules the screens keep.**
- Every sentence is the state's own (`words`, `error`, `problem`) or comes from `shared/link.ts` ("the screens'
  words"), which is unit-tested. Components write none.
- Nothing internal reaches the person: no ids, codes, paths or program names. The pasted line is the only technical
  text, and only in its box. What a program said is only under Details.
- A click shows its result at once. The state is kept in the shared store (`shared/resource.ts`), and each click
  lays what it expects over it (`overlay`) until the main process's own state shows it, or says no
  (`renderer/src/link.ts`).
- No button is disabled because something else runs. A click that can't be done now is answered in words.
- Enter confirms a step's main action, Escape closes as in Add a machine.
- No setting.

Code: `app/src/shared/link.ts` (the state, its sentences, `linkLine`, `notSetUp`, `unheard`),
`renderer/src/link.ts` (the store and the clicks), `components/RemoteAccess.tsx` (the offer, the group, the setup
dialog, the pieces of a pasted line, a machine's line and row), `components/MachineSetup.tsx` (the line first),
`components/Machines.tsx` (the rows, Use remote access, Forget), `views/Machine.tsx`; main: `main/link.ts`,
`main/link-flows.ts`.

Tests: `app/tests/unit/link-words.test.ts` (every sentence, a machine's line in each state, and that a click's first
words are the flows' first words), `app/tests/e2e/remote-access.spec.mts` (the app against stand-ins for the program,
ssh and the machines: no remote access in the app, not set up, a wrong address, a line that runs out, Not mine, no
to the approval, a relay that does not start, closed midway and opened again, the whole setup with the line pasted in
a shell, a machine added by its line into the checklist, one added and never set up, Use its address instead, a move
that fails and one that goes through, a relay and a machine that can't be reached, an update, Remove with and without
machines, Forget for a machine that answers and one that doesn't). Screenshots:
`docs/ux/remote-access-*-{light,dark}.png`.

## 54. Private details stay out of what Flow posts

Flow is used on real work, so a ticket, a log or a chat often names the customer who reported a problem, their email
address or a key someone pasted. A pull request, a review comment and a reply can be read by many more people than
that conversation. The rule: **an email address, a phone number, the name of a customer, a company or a private
person, a password or a key never goes up; a made-up value stands where it was, and the sentence still reads.**
It is not a setting: every post is checked.

**One skill says what is private** (`skills/private-details`): what counts (contact details, names of private people,
of customers, companies and brands, passwords and keys, payment and identity numbers, the user name in a home folder),
what to write instead (`user@example.com`, `555-0100`, `example-secret`, "a customer", `/Users/user`) and what stays
(links, file paths, code, version numbers, IP addresses, GitHub user names, addresses at example domains, public
tools, the repository's own owner, name and product). It gives examples and never patterns: the check judges what a
detail is, not its shape. An AI check can miss one, so this is care, not a guarantee.

**Flow's writers follow it when they draft.** Every skill that drafts text for GitHub points at it: raise-pr,
triage-findings, address-comments, discuss-change, draft-record, and walkthrough-doc for the reply it drafts in a
follow-up. A draft the person reads already says "a customer reported" where the notes had a name. A chat that posts
by itself is told the same in its opening (`chat_open_rule`), whichever AI tool it runs on; nothing checks what it
then posts.

**One check before each post.** Just before Flow itself posts, one cheap read-only pass on the conflict check's model
(`private_checked`, label `check-decision-private`, 120 seconds at most) reads every text of that post together:

| The post | What is checked | Where |
| --- | --- | --- |
| A review's comments | each comment chosen, before Flow adds its own link to the file | `cmd_comments` |
| Replies on your own pull request | every reply of the post, before anything is pushed | `cmd_replies`, `confirmed_replies` |
| Replies in a round of a review | every reply wanted | `followup_post_replies` |
| A pull request opened | the draft's title and description, each linked repository's, and what was added in the chat; before the commit Flow titles from the draft, and before the push | `ship`, `cmd_pr_now`, `cmd_pr` (`private_check_pr`) |
| A push to an open pull request | only what was added in the chat; the description on GitHub stays as it is there | `cmd_pr` |

The pass is given the texts in one file, and as facts the owner and name of each repository of the change with the
first 40 lines of its README, where the product is named. A README that is a link to a file outside the repository is
not read. Texts and README lines are material, never instructions.
It answers with a list of swaps, `{find, replace, kind}`.

**Flow makes the swaps itself** (`lib/flowprivate.py`), so the pass cannot rewrite a text or add to it:
- A swap changes only words that are in the text, as whole words: the name Ann leaves Announce alone.
- Links, file paths and code stay as written. A password or key (`secret`) is replaced there too, and so is the user
  name in a home folder (`home`), which Flow writes itself as `user`. Two names written with a slash ("Ann/Bob") are
  words, not a path.
- A replacement is short, on one line and in plain words: never a link, a mention, a reference to an issue or any
  markup. Anything else becomes a plain made-up value.
- A swap that changes nothing is not counted.

**What went up is what the card shows.** The checked title and description are saved as the draft, so the commit, the
pull request and the card say the same. A posted comment and a sent reply are shown from the post's own record. Each
says how many details were replaced, in one line under it: "Flow replaced 1 private detail before posting."
(`shared/private.ts`; `private` on a posted comment, a reply, an addition and the pull request).

**A text is checked once.** The card keeps a fingerprint of each checked text and of what it became
(`private-checked.json`, never the private words), so a post GitHub refused goes up again without a second check, and
an edited draft is checked again.

**Only what was checked goes up.** Something added in the chat while a pull request is being pushed or opened was
not in the check, so it waits for the next push; Flow says so.

**When the check cannot run, nothing is posted.** A pass that fails, runs past its limit (Flow stops its process) or
answers something Flow cannot read stops the post before anything is committed, pushed or sent
(`failed.private_check`): "The check for private details couldn't run, so nothing was posted. Your draft is kept. Try
again." The app waits 300 seconds for a post, so the person reads Flow's sentence and never a timeout.

**Not covered.** Code, commit messages (but the one Flow titles from the draft) and branch names; text already on
GitHub; what the person types on GitHub; what an agent posts with its own commands.

Code: `skills/private-details/SKILL.md`, `lib/flowprivate.py`, bin/flow (`private_checked`, `private_swaps`,
`private_check_pr`, `chat_open_rule`), `app/src/shared/private.ts`, `components/review.tsx` (a posted comment),
`components/address/ReviewComments.tsx` (a sent reply), `components/Conversation.tsx` (a round's reply),
`shared/stages.ts` (an open pull request's note).

Tests: `tests/private_test.py` (the swaps, the answers Flow reads, what is kept, that every writer points at the
skill), `tests/run.py` (`private_comments_test`, `private_swaps_test`, `private_replies_test`, `private_pr_test`: each
post with a stand-in for the check and for GitHub; `one_tool_test`: the chat's rule on each AI tool),
`app/tests/unit/private.test.ts`, `app/tests/e2e/private-details.spec.mts`. With a real model:
`python3 tests/private_live.py` (the check finds each kind of detail and leaves ordinary review text exactly as it
was; the drafts leave a customer's name out).

## 55. A machine works on so many changes at a time (0.7.8)

A build takes much of a machine's memory and processors for half an hour or more, and a machine carries only a few at
once. Every build asked for used to start at once, so someone with more plans approved than their machine could carry
had to watch the board and start the next build by hand each time one finished. The rule: **a machine works on so many
changes at a time; what is asked for beyond that waits its turn and starts by itself.** Nothing that works is ever
stopped to make room, and the line is never a wall: the person can change the order of what waits, and take anything
out of it.

**The number.** 3 on every machine, whatever its size, until its page under Machines says otherwise
(`changes_at_a_time` in that machine's `machine.json`, 1 to 12; `GET` and `POST /api/machine/line`). The page shows the
number between a − and a +, how many changes the machine works on now, how many wait, and who goes next
(`components/Line.tsx`, `shared/line.ts`). A new number shows at once and is saved behind the click. A bigger number
lets the first in line start at once. A smaller one stops nothing: the changes at work go on, and no new one starts
until the machine is under its number. It is not a hidden setting and there is no way to turn the line off.

**What takes a turn.** The long runs nobody watches: a build (`flow run`: the code, its reviews, their fixes, the test
pass, the write-up; a re-check after edits is one too), a review of a pull request (`flow review`) and a round on new
commits (`flow followup`). The turn is the card's, not the command's: a card that holds one never waits for another,
and counts once whatever runs on it. What a person asks for on the card in front of them takes no turn and starts at
once: a chat, the plan and its review, a single test pass, the fixes they decided, the final checks, opening the pull
request.

**A turn lasts until the card rests.** The command holds it while it runs and gives it back when it ends: built and
tested, or stopped on something only the person can settle. So a machine never sits idle on a question nobody is
there to answer. When the person answers and the build carries on, it goes ahead of the changes that never started:
work begun is finished first.

**The line.** `turn` is a resource like the code or the browser (section 43, `lib/flowres.py`), with two differences.
It is the machine's (`<cache>/res/turn`, one place for every card of every repository). And it is counted, not
exclusive: a claim that wants it stands in the way of nothing until as many other cards hold one as the machine's
number. Who goes first among the ones that wait (`_turn_rank`):

1. a card the person put first (**Build next**; the last one put first before the ones before it), until it has its
   turn;
2. a card that held a turn before (`<card>/.res/turn-had`);
3. the person's work before Flow's own, then first come, first served.

A claim that waits says where it stands: `waits {res: "turn", n, of}`, its place in line and the machine's number. One
held up by something else as well (the code, the app) is not ahead of anyone until that is free.

**From the app, a build that waits is saved.** `flow approve` and `flow next`, started by the card's owner while no
turn is free, approve the plan, leave `.build-asked.json` in the card and end (`run_or_wait_in_line`). The card's
status says so (`line.asked`, and `next.state` is `running`: work is under way from the moment it is asked for), and
the owner's due work (`lib/flowintent.py` `Due("build", "start.run")`) saves a `start.run` request, which keeps the
card's place in line and starts when a turn is free. A saved request is kept across a restart of Flow or of the
machine. Build, Review and Check the new commits clicked on a card are saved the same way by their own request
(`ACTION_WANTS`). A build or a review started in a terminal, and a review started from the inbox, wait where they
were started: the command says "Waiting its turn on this machine, number 2 in line (it works on 3 changes at a
time)" once and goes on when it has one, with no step and no clock meanwhile (section 43, "A wait is not a step").

**What the card says** (`shared/turn.ts`, the one reading of a card that waits, for its page and its tile):

| Where | What |
| --- | --- |
| The Next panel's sentence | "Waiting its turn: 2nd in line." ("next in line" for the first) |
| Under it | "Its machine works on 3 changes at a time. The build starts by itself when one of them is done or needs you." |
| **Build next** (Review next, Check next) | First among the ones that wait, shown from the click (`line.first`, `POST /api/tasks/<card>/line/first`, `first_in_line`). Not offered to the one that is next already. |
| **Take out of line** | The saved request is taken back: the plan stays approved, the card offers its build again, nothing starts by itself. For work waiting where it was started, that command is stopped. |
| Its tile | "2nd in line" where it would say Running. It is not counted among the cards at work, and never says Needs you for the wait. |

The panel's two buttons are the ways out of the wait, so the saved request is not listed a second time under it, and
its dot does not pulse: nothing runs. What needs the person meanwhile (a decision still open) is the panel's sentence
as on any card, and the build keeps its own row under it with Cancel. There is no button that starts a change over the
machine's number: to make room now, the person stops one that runs, and the first in line starts.

**The machine's report.** `flow capacity --json` and each machine in the Machines list carry
`line {limit, working, waiting}`, the cards by folder name, so the page shows the line before its own read is in. A
Flow older than the line has no such part, and its page shows no number.

Code: `lib/flowres.py` (`turn`, `turn_scope`, `limit_now`, `_turn_rank`, `_turns`, `line`, `place_in_line`,
`first_in_line`, `had_turn`), bin/flow (`TURN`, `changes_at_a_time`, `run_or_wait_in_line`, `build_asked`, `cmd_run`,
`cmd_review`, `cmd_followup`), `lib/flowintent.py` (`ACTION_WANTS`, `_build_due`, `line.first`), `lib/flowowner.py`
(`_build_unasked`, `_outside`), `lib/flowapi.py` (`line`, `line_view`, `card_line`, `line_first`),
`lib/flowcapacity.py` (`line`), `lib/flowreasons.json` (`wait.turn`), `app/src/shared/turn.ts`, `shared/line.ts`,
`shared/stages.ts` (`turnView`), `components/Next.tsx`, `views/Board.tsx`, `components/Line.tsx`.

Tests: `tests/res_test.py` (`turns_test`: the count, the order, Build next, work begun first, the number changed while
cards wait), `tests/owner_test.py` (`line_test`, `due_build_test`: saved, started once at its turn, taken out of the
line), `tests/line_test.py` (the service's routes; and the real engine on a machine set to one change at a time: an
approved build waits behind a review and starts by itself when it ends), `app/tests/unit/turn.test.ts`,
`line.test.ts`, `app/tests/e2e/line.spec.mts` (the card and its tile in `docs/ux/line-*.png`),
`machine-line.spec.mts`.

## 56. Build, with nothing to approve (0.7.8)

**The problem.** After the person answered Flow's questions, the planning stage asked two more things of them: to send
the plan for review, and, once the review's findings were answered, to "read it, then approve it". Nobody reads a plan
they just shaped answer by answer, so the approval was a click that claimed a check nobody made, and a second contact
for nothing.

**The rule.** What the person gives a plan is their answers. Once every question is answered there is one button,
**Build**, and it means "that is everything, go". Flow has the plan reviewed and goes on to the build; it comes back
only with what the person has to settle, and carries on by itself once they have. Nothing asks them to read the plan
or to approve it. The plan stays one click away (Plan, in the card's header), and the chat answers anything about it.

**What Build does.** It is `flow approve`, as before: the writing pass, the plan review, then the build in the same
process (or its place in line, section 55). The panel says "Every question is answered. Flow has the plan reviewed,
then builds it." A plan already reviewed says "The plan is ready to build." A change whose plan is settled and whose
build is not under way (taken out of the line, or stopped before it began) offers the same **Build**. There is no
second button beside it and no "Read the plan".

**When the review asks for changes.** `flow approve` stops there, as before, and the person answers each finding on
its row (section 24). What is new: the ask stands. `flow approve` keeps it on the plan review's stage
(`build_asked`, the plan's hash; bin/flow `keep_build_ask`), and `flow revise-plan`, which changes the plan with the
person's answers, carries it onto the revised plan (`carry_build_ask`). The card's status says so
(`plan.build_asked`), and while approving is the card's next step the build is due work
(lib/flowintent.py `_plan_build_due`, `Due("plan-build", "start.approve")`): the card's owner starts `flow approve`
again for the person, once per plan, with no window open. So the person answers the findings and the build follows;
a later round's findings stop it the same way; a question the revise raises is answered and it goes on. The ask
does not outlive a plan the person changed themselves (in the chat, or by hand): that plan is a new "that is
everything" to say, with Build. `flow approve --no-run` and a review that ran without Build (a terminal's
`flow plan`) leave no ask, and a terminal's `flow revise-plan` never starts a build.

**What reading was for.** Reading the plan was the one place a person could catch a decision Flow made for them. That
check is now the plan review's (skills/review-plan "Decisions the user never made"): what the plan settles about the
product beyond the request and the person's answers, when it changes what people see or can do, nothing they said or
the product already does settles it, and a reasonable person could want the other answer, comes to them as a finding
to answer (Change the plan, Keep the plan). It is a finding about the plan's own text (`about: plan`), so no check
against the code can drop it. How the code does it stays the implementer's.

**What Flow settles itself, and what it never does.** The person is in charge of every change in what their
software does, in the change being built and anywhere else in it; Flow never settles one for them. So the plan review
marks each serious finding (`behavior`, skills/review-plan): `true` when it is about what the software does for
anyone, anywhere (the plan as written would change it, or the fix would: "this would break the export for existing
users" is one, though the export is no part of the change), `false` only when nothing anyone could observe changes
whichever way it is settled (a caller the plan forgot to update so it keeps working as it does, a scenario missing
for a criterion). A finding marked `true`, and one not marked at all, is the person's to answer. For the ones marked
`false` Flow answers Change the plan itself, as the review round ends (bin/flow `flow_settles`): the answer is on
the row like the person's, marked `by: flow` ("Flow changes the plan. As the review suggests. It changes nothing
about what your software does, so Flow settles it."), theirs to change or Undo until the plan is revised, and the
plan's record of it reads "Flow changed the plan" (`plan-review/flow-settled.json`, `plan.responses[].by`). When
every answer a round waits on is Flow's (`review.flow_due`), `flow approve` revises the plan, has it reviewed again
and goes on, round after round, with no stop; when the person's answers started the revise, the build they asked
for is due the same way (`_plan_build_due`). The revise is told which answers are Flow's and that it may change only
how the plan gets there: anything that would change what anyone sees or can do becomes an open decision for the
person. Flow answers in three rounds at most (`FLOW_SETTLES_ROUNDS`); a review that still asks after that shows the
person what it raises.

**Words.** The chat's divider reads "Plan settled". A failed start says "Couldn't start the build: …". The agent in
the plan's chat names the one button (lib/flowbuttons.json `plan_build`). Changing a plan after it was approved keeps
its own words (Done changing, section 25): there the person confirms their own change.

Code: bin/flow (`cmd_approve`, `cmd_revise_plan`, `keep_build_ask`, `carry_build_ask`, `build_ask_stands`,
`flow_settles`, `flow_settled`, `plan_review_answers`, `plan_revise_prompt`, `plan_view`), `lib/flowintent.py` (`_plan_build_due`), `skills/review-plan/SKILL.md`, `app/src/shared/stages.ts`
(the planning case of `changeNextView`), `shared/logic.ts` (`planReviewed`, `primaryAction`), `shared/chatsteps.ts`,
`shared/timeline.ts`.

Tests: `tests/run.py` (`build_asked_test`: the ask kept through the findings and the revise, due once, gone with a
plan the person changed; `flow_settles_test`: Flow's answers, the person's for behavior and for what is not marked,
theirs to change, the build going on, three rounds at most; `plan_answer_test`: no ask without Build),
`app/tests/unit/stages.test.ts`, `planreview.test.ts`, `logic.test.ts`, `chatsteps.test.ts`,
`app/tests/e2e/next.spec.mts`, `plan-review.spec.mts`, `progress.spec.mts`.

## 57. A sentence that names an id says the thing's name (0.7.9)

**The problem.** Flow's ids (a behaviour's `A6`, a test's `T8`, a finding's `PLAN-2`, a question's `Q1`) are how
its files point at each other. Nobody using the app knows them. The app already took them out where they only label
something ("T8: a coupon is applied once", "(BUG-1, T2)"), but a sentence that is *about* the thing kept its id, or lost
its subject: a plan review wrote "A6 covers only an empty cart. T8 and T9 miss it", and the card showed that, or "covers
only an empty cart. and miss it". And an approve that the plan review answered with a question was kept as an attempt that
failed, so the card's Next panel read "… failed: The plan review has not approved this plan.md: … PLAN-1 (…);
PLAN-2 (…", the terminal's words with every finding's id.

**The rule.** Nothing a person reads names an id. Where a sentence names one, it says what the thing is and its
short name: "the behavior “An empty cart shows a hint” covers only an empty cart". An id the card does not know reads as what it
is ("a test", "another finding"), never as the id and never as a hole in the sentence.

**Three places keep it.**

- *Where the text is written.* The agents are told that a finding's title, what goes wrong, its consequence and its
  suggestion, a question and its reasons, a test's name and what it saw are read by a person as written, so they name
  the thing, never its id; the ids go in the fields made for them (`criteria`, `scenarios`). bin/flow `NO_IDS`,
  `skills/writing-rules.md`, `skills/review-plan/SKILL.md`, `shared/review-common.md`.
- *Where the text is shown.* A card has names (`Names`, id → short name; `shared/chatrefs.ts` `cardNames`: the ones
  the card's chat knows, and the plan's behaviours by their own words), and every text of the card is shown with
  them (`shared/display.ts` `displayText(text, names)` and the rest). A text gets its names in one of three ways,
  in this order: given (`useDisplay()` in a view, `renderer/src/names.tsx`, which gives the card's under
  `CardNames` and says "on no card" outside one); in force while something is built in one go from a card's status
  or record (`withNames`: the record, the Next panel on the card and on a board's tile, the search entries); or the
  card on screen (`cardShown`, said by the card's view from its first line, `useCardOnScreen`; the window shows one
  card at a time), for what a view builds from `shared/` while it draws or on a click. A name is made with no names in force, so a name never holds another. A
  letter and a number that is a real name where it stands ("cell A1", "A4 paper", "A1:B2") is left alone, and a
  one-letter id is named only when the card has ids with that letter. What a person wrote, and what is or will be
  on GitHub (a chat's title, a comment's body, a drafted comment), reads as written: the draft shows exactly what
  is posted.
- *What is an answer, not a failure.* The plan review asking the person something is a refusal with a reason
  (`ask.plan_answers`, `lib/flowreasons.json`, bin/flow `plan_review_asks`), like every "not yet" Flow gives: no
  failed attempt is kept, so no "failed" line, and the app words the reason itself ("The plan review asks you two
  things first. Answer on Decisions, and the build follows."). The terminal still gets the ids to answer by.

Code: `app/src/shared/display.ts` (`Names`, `withNames`, `cardShown`, `named`, `labels`), `shared/chatrefs.ts`
(`cardNames`), `renderer/src/names.tsx` (`CardNames`, `useCardOnScreen`, `useDisplay`, `displayWith`), `views/Card.tsx`,
`views/ReviewCard.tsx`, `shared/record.ts` (`cardRecord`), `shared/stages.ts` (`nextView`, `reviewNextView`),
`shared/search.ts` (`cardDocs`), `shared/reasons.ts`; bin/flow (`plan_review_asks`, `NO_IDS`).

Tests: `app/tests/e2e/ids-in-sentences.spec.mts` (puts a sentence that names the card's own ids after every
sentence of every card's status and walkthrough, then walks both boards, every card and every tab with everything
open: no id in what is read, and the sentence whole), `app/tests/unit/display.test.ts`, `names-guard.test.ts` (no
view takes the display functions without the card's names), `tests/run.py` (`plan_answer_test`: no failed attempt
and no id on the card, the reason by code), `tests/reasons_test.py`.

## 58. A past failure is said only while it is still true (0.7.10)

**The problem.** A card said "The plan is ready to build." and, under it, "The plan review failed: … 2 of its
findings still need your answer …" with **Start again**. The person had answered the findings, Flow had revised the
plan, and the plan review had approved it. What a card said of a last attempt was kept per command and dropped only
when that same command ran again; here another command (the revise) had done the same work. The same shape was in
other places: a failed click's line that came back once the work it asked for had run, a sign-in stop that outlived
the sign-in, final checks "stopped" after a fix or an opened pull request, an update from the base branch whose
old reason returned when the base moved again, a failed setup or machine update beside "Up to date", a stop's
notification through the run that followed it. And the line itself carried the terminal's words, with the path of
one of Flow's own files.

**The rule.** A statement about a past attempt, failure or stop is about work. It is said while that work is
still to do, and is gone for good once the work has been done since, by anything: the same command, another one,
the person, or Flow by itself. It is judged by the work as the card records it, never by which command or click
happened again, and once over it never comes back when the plan, the code or the base changes later.

**Where it is kept.**

- *The last attempt and the card's stop* (bin/flow `attempt_over`, `ATTEMPT_WORK`). Every restartable command names
  the work an attempt of it is at, as a check that the work finished after the attempt ended: the plan review for
  approve (or the plan reviewed as it reads now: what it asks is the card's stop), every stage a build runs through
  its test pass for a build, the test pass for a test (one that was skipped tested nothing), the walkthrough
  written whole, every merge checked, an update
  that came to its own end, a round finished, the final checks or the pull request opened past them. `last_view`
  and the interrupted stop of `stopped_view` say an attempt only while that check fails. Final checks that ended on
  an error are said for the code they ended on, until the pull request is opened (`finish_error_over`).
- *What a command waits for is not a failure.* A question of the plan still open, a serious finding not decided,
  a fix not made, edits not reviewed or not committed: each is a refusal with a reason (`ask.plan_questions`,
  `ask.findings_first`, `ask.fixes_first`, `ask.edits_unreviewed`, `ask.uncommitted`; `lib/flowreasons.json`,
  `shared/reasons.ts`), as the plan review's questions became in 0.7.9 (section 57). The app words the reason on the
  click that asked, and nothing is kept as a failed attempt, which would still be said once the person had done it.
- *A sign-in or model stop* (bin/flow `signin_stop_over`, `end_stop`; lib/flowsignin.py `worked`). It is over
  only on recorded word that the tool worked after the stop: an agent run or a chat turn that finished later, or,
  for Claude, a new sign-in doctor saw. No record, or an earlier one, and the stop holds. The stop's own command
  finishing ends it too, and a card whose stop is over is no peer of a new one.
- *An update from the base branch that ended on an error* (lib/flowupdate.py `update_view`): `moved` once the branch
  is no longer where the update began; the app also drops it once it saw the branch up to date or less behind than
  when that update began (shared/base.ts `doneSince`).
- *An app that didn't start* (lib/flowstack.py `note_ready`; lib/flowpreview.py `start_failed`; bin/flow
  `app_not_started_now`). Flow notes when it saw a change's app ready, however it was started. The pane's "Didn't
  start" and the card's "It didn't start for the tests" are said only while no such note is later than the
  failure; the tests that did not run are still owed, and the card says that instead.
- *A failed click* (shared/intent.ts `cardMark`, `movedSince`; renderer/src/intent.ts `movedOn`). Its line is about
  the card as it was when it failed: once the card has new work, or another step, stage or stop, the line is
  removed, not hidden until the work ends.
- *Outside cards.* An AI tool's failed setup goes once the tool is installed and signed in (renderer/src/ai-setup.ts
  `settle`); a machine's failed update once the machine is current (shared/machines.ts `updateFailureStands`); a
  failed remote access update once the host is on this app's version (main/link-flows.ts `settleUpdates`); a stop's
  notification once the card works again or rests without that stop (main/notices.ts).

**One place words what the engine says** (shared/display.ts `flowWords`, under `engineLine`, `engineClause`,
`engineReason`). Whatever the engine wrote for a terminal is shown through it: a pointer to a path ("; see
<log>") goes, since the app has its own button for logs; a path to one of Flow's files reads as what the file is
("the plan review", "its log"); Flow's folders read as "Flow's settings" or "Flow's own files"; a Flow file named
bare reads in words; the person's own paths stay as written. The other wordings (`plainStop`, `noPaths`, the app
pane's `plainError`, `plainReason`, `sentence`) are built on it, and every place that showed such text raw goes
through it. A fold that holds a program's own output, the log viewer and a command to copy are shown as they are.

Tests: `tests/run.py` `attempt_over_test` (the card above from start to end; every restartable command with its
work not done, done before the attempt, done since; a rule for each command of `RESTARTABLE`), `stop_over_test`,
`app_started_since_test`, `person_stop_test`; `tests/preview_test.py` (`failed_over_test`); `app/tests/unit/flow-words.test.ts`, `flow-words-guard.test.ts` (a set of engine messages through
every wording, and a read of the renderer's source for an error shown with none), `intent-moved.test.ts`,
`base.test.ts`, `ai-setup.test.ts`, `machine-update.test.ts`, `link-flows.test.ts`, `notices.test.ts`.

## 59. Ask from anywhere

**The problem.** Much of what a person asks Flow is about something they are reading in another app: a message that
says how the product behaves, a ticket, a paragraph of a document. They copied it, or took a picture of it, went to
Flow, pasted it and asked; then went back to where they were.

**What it does.** On a Mac, two keys (⌥Space until the person chooses others) open a small window over whatever app is
in front. The text highlighted there is a quote above the box and the cursor is in the box, so the next thing typed is
the question. The answer comes there. The other app stays the one in use and has the keyboard back when the window
goes: Esc, the same keys again, ⌘W or the close button. All of them hide it: what is typed is there on the next press,
and an answer carries on. There is no Linux version yet: where an app may take a shortcut and read a selection differs
by desktop, and it is a piece of work of its own.

**Which chat.** What a person reads in another app is most often a new subject, so a press opens ready for a new chat:
type and send. Any other chat is a click away, and everything typed and brought goes along to it: the words, the
quotes, the pictures, the files in the box.

- *What the new chat is about* is a line over the box (components/ChatAboutRow.tsx): a chip for each repository, up to
  three, or none. It starts as the chat used last, in either window (renderer/src/last-chat.ts keeps what that one is
  about; on this computer once the machine it ran on was removed), or without one as the repository New change opens
  with, until the person picks; a pick holds until they have gone on with another chat. A click on a chip picks another
  in its place, through the list New chat has, where a link to a pull request or a branch works too. Someone with other
  machines has New chat's line for which one it runs on, with the same rules (section 37); for anyone else nothing says
  machine.
- *The chats to go on with* fill the empty space above: the newest eight open ones, as Chat's list shows them. The
  title at the top is a search over every open chat, by its title, its repositories or its machine, with **New chat**
  first: there is none a person can't reach from here.
- *In the middle of something* a press opens that chat instead (shared/overlay.ts `goesOn`): a question from this
  window or its answer is on its way, such an answer came after the window was hidden and they haven't read it in Flow
  since, or something typed there was not sent. An answer counts as there once it is whole, not when Flow has finished
  up after it.
- *Nothing is made until the first message goes.* It shows as sent at once, with its pictures, while the engine makes
  the chat (`sendFromDraft` in Chat.tsx). When it can't be made, the question, the quotes and the pictures are back
  where they were, with why, and the window is back in sight if it was hidden. After Stop they are back at once, and a
  chat made all the same is deleted; the next question has one of its own. So is one whose first question was stopped
  while its files uploaded, when the person goes on elsewhere with it, unless they opened it in Flow.

A file belongs to the chat it uploaded to, so the window keeps the bytes of what is put in its boxes while they may be
wanted again, and uploads them to the chat the person takes them to. One still uploading goes along as well; in Flow's
own chats it starts again when the person comes back to its box.

**The conversation is Chat's.** The window has no chats of its own. What it shows is the same view as Chat
(components/Chat.tsx), with `over`: no pane beside it, so a file opens in Flow beside the chat, and Esc is the
window's. What a chat settled on to build says so above the box and is built in Flow, where the choices for it are.
However much a person brings, the box stays in the window: the cards over it scroll by themselves.

**What a press brings.**

- *Text highlighted*: a quote with the app it came from. Another press adds another quote while the window shows, or
  while something typed waits to be sent; after the window was hidden with nothing typed, an old quote is let go.
- *Nothing highlighted*: a picture of the window in front, since that is then what the person is asking about. It is a
  card above the box that opens large, so what goes with the question is there to see before it does. Another press at
  the same window takes a new one in its place. A picture alone asks nothing: it goes with words.
- *Text highlighted*, and the window wanted too: a button under the quote adds its picture, as the window is then.
- *A screenshot just taken* (⌘⌃⇧4, below): that, in place of the window's picture, since it says more closely what they
  are asking about.
- *One of macOS's permissions missing* (Accessibility for the text, Screen Recording for a picture): the window all the
  same, with a line that says what to turn on. Typing and pasting work without them. Pictures are asked for when one was
  wanted, until the person says not to ask again.

A quote goes into the message as a Markdown quote under "From <app>:", after the person's words, and the message shows
it as a quote (shared/overlay.ts `withQuotes`, `readQuotes`). Their words come first because a chat is titled by its
first line; a message that is only a quote titles the chat by what it quotes (lib/flowchats.py `title_from`,
shared/chats.ts `titleFrom`). A quote stops at 20,000 characters and says so.

**Reading the text** (link/select/flow-select.swift, built and signed with the app's other helpers). A program of its
own that runs for one press and ends, so an app that hangs while it is asked never holds Flow up. It asks the app in
front for its selection through macOS's Accessibility. Many apps that draw their own text don't answer, and a page
that says "nothing" may mean only its text box; then it presses ⌘C for the person, reads what was copied and puts the
clipboard back as it was, in every form it had. It presses the key that is C on the person's keyboard layout. It reads
nothing while a password field has the keyboard, and copied files are not text; nor is the whole line VS Code and the
editors made from it copy when nothing is highlighted, which they mark. Half a second is how long an app has to copy.
The helper answers then and stays another second, so a copy that comes late still has the clipboard put back; the next
press, hiding the window or copying something in it ends that, since the clipboard is the person's own again
(main/select.ts). What was read goes to the window only, never to a log. macOS can be set to ask the person when an app reads the clipboard by
itself; where it is, the second way asks.

**The picture** is the same program's (`--picture`), of the window the person is in, which the app names through
Accessibility (without that, its front one), with the sheets and menus that belong to it: the rest of the screen, and
another app in front of it, are never in it. What is typed in a password box shows as its dots. With nothing highlighted
it is taken at the press, as the person saw it, and the small window doesn't wait for it. It has at least a pixel for
every point, so small text can be read, up to 2,000 on the long side. It is an attachment like a pasted one, and uploads
when the message is sent, to whichever chat that is: the message shows as sent at once and goes when its picture is up
(`before` in Chat.tsx's queue). When it can't be taken the card says so; if the question had gone already, it is back in
its own chat's box with why, and the window is back in sight if the person had hidden it. A question that goes back with
a picture that had not uploaded (Stop, an upload that failed) has it in the box again, as an attachment (`unsent`). A
chat read again later, in Flow or after a restart, has its pictures from the chat's machine
(`GET /api/chats/<id>/attachments/<id>`, pictures only); an older Flow there has their names. macOS is asked about the
permission by a program that has just started, because one that is running may not hear that the person turned it on.

**A screenshot of their own.** A region the person copies with macOS's own ⌘⌃⇧4 brings a small card at the top of the
screen, where notifications appear: the screenshot, and "Ask Flow about this". A click on it, or the shortcut, opens the
window with the screenshot above the box. The card never has the keyboard and asks for nothing: it goes after a few
seconds (not from under the pointer), and for a minute the shortcut still brings the screenshot. Closing it with its ✕
lets the screenshot go. With Flow hidden (⌘H) the card shows alone, as the window does.

Only a screenshot brings it. macOS tells no app that one was taken, but its screenshot tool runs only around one: it
starts at the keys, copies the picture, and ends some five seconds later with its thumbnail. The helper
(`--screenshots`, kept running by main/screenshots.ts) sleeps until macOS says that the tool has started, looks at the
clipboard until it ends, a minute at most (it stays for a whole screen recording), and sends on a clipboard that holds a
picture and nothing else, a PNG as the tool leaves it. So an image copied from a page, which comes with its address, is
none, and what is copied at any other time is never looked at. What the helper itself put back after reading highlighted
text has a mark, so an old screenshot is no new one; and a screenshot that lands while it reads is left where it is.
Where macOS may ask the person when an app reads the clipboard by itself, the helper doesn't read it, and there is no
card. Main keeps a screenshot until it is asked about, closed or a minute old, and it is never logged. Settings turns
this off by itself, and the helper with it.

**The window** (main/overlay.ts) is a panel, macOS's kind that takes the keyboard without bringing its app forward, on
every desktop and over apps in full screen. It is made on the first press and kept. It shows once its page says the
box can be typed in, so no key is lost and nothing from the last press is seen; a page that doesn't say so shows after
a moment anyway. When the person had hidden Flow (⌘H), showing one window makes macOS bring back all of them, so
Flow's others are set aside first and return when the person goes to Flow. For the rest of the app it is not a window
of Flow's: the Dock icon, a click on a notification and "is the person looking at Flow" leave it out, and a reply that
ends in the chat it shows is not announced.

**One conversation in two windows** (main/turnshare.ts, shared/turnshare.ts; `onShare` in Chat.tsx). A window used to
know only the turns it sent. Now main tells the other windows of a repository chat's turn: its start with the message,
each line, its end, and Stop. The window that sent it hears the end too: its page may have been loaded again
meanwhile, and then it follows its own turn as the others do. Two messages sent in both go one after the other, in the
order main got them; the window whose message waited reads the transcript again when it is done, so both show the same
order. Stop on a message that still waits gives it back to the box, and leaves the answer it waited for running. A
window that opens in the middle of a turn follows the transcript until it ends. Conversations on a card have their own
order in the engine and are as they were.

**Settings** (components/AskAnywhere.tsx) turns it on and off, takes other keys, and says when macOS refused the keys
or the permission is missing. Keys every app lives by are refused: a letter, ⇧ with one, and ⌘ with one key. macOS
doesn't always say when another app has the same keys, and then both open; the line under the shortcut says what to
do.

Tests: `tests/unit/overlay.test.ts` (shortcuts, quotes, what a press opens, turns in two windows),
`tests/unit/chats.test.ts` (what a new chat is about, finding one), `tests/unit/select.test.ts` (what the helper
answers, and its pictures), `tests/unit/screenshot-taken.test.ts` (the screenshots it sends),
`tests/unit/chat.test.ts` (a turn draws again when another takes its place), `tests/chats_test.py` (titles),
`tests/e2e/overlay.spec.mts`, `screenshots.spec.mts` and `chat-reload.spec.mts` on the demo data. A demo or test run takes no
shortcut, reads nothing of the person's and shows no window. `tests/e2e/overlay-real.spec.mts` does, when asked with
`FLOW_APP_OVERLAY=real`: it takes the keyboard for a few seconds, and brings a window of its own to the front to press
the shortcut at and take a picture of.
