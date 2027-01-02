# The engine, as the app sees it

What flow already is, written for whoever builds the app on top of it. Read with `../PLAN.md` (product
direction) and `design.md` (the interface the app needs). Written 2026-12-11 from a full read of the
repository and a run of the build path with the stand-in agents (`tests/fake_agent.py`).

## Shape of the repository

| Path | What | Size |
|---|---|---|
| `bin/flow` | The whole driver: one Python 3.9 file, standard library only, ~9,700 lines | the engine |
| `lib/flowboot.py` | How flow starts itself: `python lib/flowboot.py bin/flow <args>` runs bin/flow from its compiled code, kept in `~/.cache/flow/boot` (`FLOW_CACHE_DIR`) and compiled again only when bin/flow or the Python changes, since Python keeps no compiled copy of a script. bin/flow's `FLOW_CMD` (every flow command it, `flow home` and its API start) and the app (`flowArgs`) run flow through it | ~150 |
| `lib/flowhome.py` | `flow home`: a stdlib HTTP server on 127.0.0.1 that lists worktrees, slots, tasks, and serves task pages and videos (with Range support) | 236 |
| `lib/flowstack.py` | `flow stack`: Docker Compose slots with fixed ports, baseline DB, kept rows, overlays, seeds | ~1,060 |
| `lib/flowops.py` | `doctor` (has `--json`), `update`, `sync`, fix backups | ~730 |
| `skills/*/SKILL.md` | 24 skills: the instructions every agent stage follows | |
| `shared/` | `review-common.md` (rules every review applies), HTML templates for the follow-up and test report | |
| `hooks/guard.py` | PreToolUse hook every flow-started Claude runs with: blocks commits, pushes, GitHub writes, edits outside the worktree/task folder | |
| `tests/run.py` | 37 suites driving real `bin/flow` against throwaway git repos, a throwaway HOME, and stand-ins for claude/codex/gh/flow-stack | |
| `install.sh` | links `bin/flow` to `~/bin/flow` and each skill into `~/.claude/skills` and `~/.codex/skills`. Nothing else. | |

Constraints that come from how flow is distributed: every machine runs a git clone of this repo, and
`flow update` / `flow autoupdate` pull it. `flow update` refuses when the checkout has local changes
(`git status --porcelain`), so anything the app builds (node_modules, out/) must be gitignored.
`install.sh` must keep linking only what it links. The CLI must stay stdlib Python with no Node on its path.

## How a build task works

A task belongs to a branch in a worktree. `Task()` is constructed from the current directory: it reads
`git rev-parse --show-toplevel` and the branch, and the task folder is `<work_dir>/<branch>` (work_dir
defaults to `~/work`, overridable by `FLOW_WORK_DIR` and the `work_dir` setting). Review tasks live in
`review-<branch>`, address tasks in `address-<branch>`, checks of fixes in `fixes-<branch>-<snapshot>`. A
same-named branch in another repository gets `<branch>@<repo>`.

Address tasks, checks of fixes and a follow-up round's review (`review-<branch>-since-<sha>`) are a card's helper
folders: they belong to the build or review card of their branch and are never listed as cards
(lib/flowres.py `cards`; design.md section 3, One card per change).

**Consequence for the app:** every flow command must run with its cwd inside the task's worktree, on the
task's branch. Starting a card therefore means creating a branch and a worktree first.

### Stages and commands

```
flow plan  -> interactive Claude session (plan-task skill) writes plan.md
           -> on exit: validate plan.md; if no open decisions, the plan review reads it (review-plan, headless, read-only)
           -> verdict revise: flow reopens the SAME session with the findings; loop until approve or plan unchanged
flow approve -> refuses while open decisions or the plan review has not approved; then (autopilot) runs flow run
flow run   -> implement (headless Claude, implement-plan) -> deviations.md (may set blocked)
           -> simplicity gate (what checks the work) up to 2 retries back to implement, then let through
           -> 10 reviews in parallel (on what checks the work; Bugs, second look on another model;
              lib/flowrunners.py) -> confirmation (what checks the work) -> review-fix loop
              (autofix rounds, ledger in state.json, rework alarm) -> delta reviews of fixes
           -> end-to-end test pass in a slot (headless Claude + Playwright MCP, live stream-json to stdout), the
              build's own pass only (build_test_due): a later run after new commits or a fix tests nothing and says
              the tests are out of date; Test again or flow finish reruns them (design.md section 18)
           -> show_findings() printout; notify("ready for you" | "needs you")
flow doc   -> the walkthrough's parts (DocBuilder): a new version starts from the last one (carry, basis.json) and
              writes again only the parts whose files changed, with a light refresh of the risks, then
              walkthrough.json (no page of its own; it prints the Behaviour page as text); --force writes every
              part; Flow's own run (FLOW_AUTO_DOC, from flow home) gives way to the person. Parts Flow wrote before
              0.5.3 and no longer writes (DOC_GONE: overview, testing, illustrations) are left unread, and a part
              written under the skill as it read before a change that left what its writer is told as it was (the
              0.5.3 cut; 0.5.9 leaving the frontmatter out of the hash) counts as current (DOC_SIG_CARRIES)
flow discuss -> interactive Claude session (discuss-change); open findings shown first
           -> on exit: the fixes check (gate + reviews of what the session changed, confirm, loop)
flow finish -> refuses while a high finding is undecided; headless verify (implement-plan, verify mode)
           -> writes pr.md, finish-report.md; autopilot: commit (titled from pr.md), push, gh pr create
flow replay [task] <ID> -> one browser test played again in Flow's browser from test-replays/<ID>.json (design.md
           section 41): its setup (requests, else the replay-setup agent) -> lead-in -> start page -> steps, a
           second apart, by lib/flowplay.js under Node (npx, the pinned Playwright MCP's Playwright) -> `replay`
           events, replays/<ID>.json; --stop [--take-over] ends it at once, the page left as it is;
           [<ID>] --stop --take-over after it ended takes over the page it left; a step it couldn't do is
           called out on the test until a test pass of it, a newer recording or a full replay
           (replays/broke-<ID>.json); nothing reruns it by itself
```

`flow status` prints every stage and the next step (`next_action(t)` returns `(action, why)`, the single
best source for "what now"). `flow next` runs that step; `flow next --resume` (Fix it's) runs it only when it is
`run`, an unfinished build, and otherwise prints it and stops, so it never finishes the change.

### Where state lives (one task folder)

Real listing after a stand-in run: `plan.md plan-review.md plan-review/round-N.md deviations.md manifest.md
review-*.md (11) finding-confirmations/ findings.md autofix/round-N/{findings.json,findings.md,report.md}
autofix-report.md test-report.md test-report.html test-shots/ test-videos/ test-replays/ test-earlier/ test-capture.jsonl replays/ test-progress.md
scenarios.json changed-parts.json
walkthrough.json doc-chapters/ walk-outline/
discuss-notes.md finish-report.md pr.md logs/*.log state.json .pending/ .res/holders/`.

`state.json` (written through `Task.save()`, which merges with disk under a file lock so two flow processes
can save concurrently):

```
ticket, request, branch, worktree, repo, created, kind ("build" default), linked[], rework[], findings_summary
base = {ref, commit}    <- the branch the card was made on and where the change last met it (lib/flowbase.py); a
                           linked repository's is on its link (base_ref, base_commit)
stages.<name> = {status: pending|running|done|failed|blocked|incomplete, started, finished, error,
                 inputs: {plan, diff, ...}   <- freshness fingerprint; a done stage with changed inputs is "stale"
                 session_id                  <- Claude session (plan, discuss, implement, test, finish...)
                 runner: {pid, command}      <- the process that set it running (Task.save names it); a stage saved
                                                as running shows as "stopped" once that process has no entry on the
                                                card's registry (bin/flow run_live, shown_status)}
stages.plan-review = {verdict: approve|revise, plan: <plan hash>, round}
stages.approve     = {plan: <plan hash>, plan_review: approve|answered|skipped}
stages.implement   = {mode, attempt, snapshot{ref,commit}, gate_report}
stages.gate        = {verdict: pass|fail, retries, accepted, auto_accepted}
stages.<review>    = {findings: n, skipped: why, carried, delta_round, fallback}
stages.autofix     = {rounds, ledger[{key, round, decision: applied|deferred|out_of_scope|rejected|screened,
                       reason, finding{...}}], history[{round, scope, raised, screened, applied, ...}],
                       alarm{reviews, findings[]}, last{counts}}
stages.test        = {failed[], skipped, progress_inputs}
stages.finish      = {failed_diff}
stages.pr          = {url, companions[]}
```

`plan-review-answers.json` (beside plan.md, never in it, so answering leaves the review current): the person's
answers to the last plan review's findings, `{round, answers: {PLAN-n: {answer: change|keep, text, at}},
revise: {round, status: running|done|failed|stopped, error?, review_error?}}`, written by `flow plan-answer`
and `flow revise-plan` (bin/flow `plan_review_answers` reads it for status). `stages.plan-review.syncs`: the open
findings of the last review that the change had already settled, `{PLAN-n: {source: discussion|deviation|record|built,
ref, quote, by: review|cited|criteria}}`, checked once when the review lands (`plan_review_syncs`); `stages.plan-review.sync`
`{round, status: done|failed, error?}`: the pass that brought plan.md in line with them (`apply_plan_syncs`), each
recorded in plan.md as a `synced` response. `plan-review/round-N.md` and `round-N.plan.md`: each round's review and
the plan it read, so a later round knows its findings again and whether the plan text an answer rested on changed
(`plan_review_standing`). `stages.plan.history_told`: a hash of what the planning conversation was
last told about the change's history (`plan_history_told`).

"Stale" and "fresh" are computed, not stored: `fresh(t, name)` compares the stage's recorded `inputs` with
`current_inputs(t, name)` (plan hash, diff hash, skill hashes, report hashes). So the stored status alone
does not say whether a stage is current; only flow can say.

### Agent outputs: Markdown ending in a JSON block

Every agent writes Markdown that ends with a fenced JSON block, read by `last_json(path)`. The JSON is the
contract; the Markdown is for people. Formats that matter to the app:

| File | JSON block |
|---|---|
| `plan.md` | `{"plan", "open_decisions": [{"id","question","recommended","options","answer","about":["A3"]}], "test_scenarios": [{"id","name"}], "linked_worktrees"}` |
| `plan-review.md` | `{"review","round","verdict","findings":[{"id":"PLAN-n","severity","status":open|resolved|withdrawn,"title","problem","consequence","suggestion"}]}` |
| `deviations.md` | `{"deviations":[{"summary","reason","expect","about":["A3","Q2"]}],"blocked","blocked_reason"}` |
| `review-*.md` | `{"findings":[{"id","file","line","severity","title"}], "files_reviewed", gate: "verdict"}`; Problem/Fix/Trigger text only in Markdown `### ID: title` blocks |
| `autofix/round-N/report.md` | `{"applied":[{"id","summary"}],"deferred":[{"id","reason"}],"out_of_scope":[...],"rejected":[...]}` |
| `test-report.md` | `{"scenarios":[{"id","name","via","did","expected","actual","result":pass|fail|needs-you|untestable,"note","file","line","screenshots","setup","needs","stand_in","asks":{"service","sign_in","details":[{"id","label","value"}],"secret"},"checks":[{"id":"c1","what","result","seen","actual","input","shot","exchange","step"}],"kind":change|existing,"main","parts":[part keys],"on_base":pass|fail}],"logins","values":[{"label","value","used_in","fresh"}]}`; read each scenario's checks as cases through `flowscenarios.cases(sc)` (validated: a `shot` only from its own `screenshots`, `exchange`/`step` only in range; a scenario with no checks is one case `c0`) and `kind`/`main`/`parts`/`on_base` through `scenario_facts(sc)`; videos are `test-videos/<id>.mp4|webm` by convention, recordings `test-replays/<id>.json` (shapes-replay.md) |
| `scenarios.json` | what each scenario id means now, written after each accepted test report (`flowscenarios.record`): `{"v":1,"next":{"T":10,"X":9},"items":{"T3":{"name","did","via","kind","since","epoch","retired","began"?,"fixed"?,"seeded"?}}}`. An id a report gives to another scenario starts a new epoch (`since` moves on; event `scenarios`, code `renumbered`). Every link to a scenario by id counts only when made at or after its `since` (`link_holds`, `holding`, `checked_block`); a card from before it is seeded from its report in memory (`seeded`: older links hold only when their words are about that test, `trusted_link`). Walkthrough sections carry `written` (when their writer started, `written.json` in the parts' folder) for this check |
| `changed-parts.json` | the changed parts the last test pass was aimed at (`flowscenarios.changed_parts`, read with `parts_of`): `{"v":1,"at","code":diff hash,"parts":[{"key":"src/db.js::searchOrders","file","function","lines":[[first,last]]}]}`, tests, docs and generated files left out; each scenario's `parts` names the ones its path went through (aimed, not measured) |
| `discuss-notes.md` | `{"points":[{"id":"D1","decision":change|note|drop,"status","finding":<key>,"file","line","note","summary"}]}` |
| `finish-report.md` | `{"verification":[{"command","result"}],"status"}` |
| `pr.md` | plain Markdown, first line `# <title>` |

### Findings and decisions

- Findings come from `report_findings()` (JSON plus fields scraped from the Markdown blocks with the
  `FINDING_BLOCK` / `FINDING_FIELD` regexes), are confirmed by `confirm-findings` (cached in
  `finding-confirmations/<key>.md`), folded (`fold_findings`), and keyed `ID@hash` (`finding_key`) because
  rounds reuse IDs.
- `open_findings(t)` is the list that still needs the user: current findings the loop did not settle, stale
  ones, ones the loop deferred, merge-check findings, minus those a discuss point or a walk decision
  settled. It uses `cached_findings`, so it never starts an agent: safe to call for status.
- `blocking_findings(t)` = the open list's findings that hold finishing and the PR (`open_items`): open, high
  severity, confirmed or observed, not decided already (no fix waiting, no decision queued), none once Open the PR
  now set them aside. These stop `flow finish` and `flow pr`, and stop the unattended run with "needs you"; the
  status's `findings.blocking` is the same list.
- Decisions today, by source: plan open decisions (JSON `answer`; the recommended answer is Markdown only),
  plan review responses (Markdown lines `- **PLAN-1:** changed: ...` under `## Plan review responses`,
  and the JSON block's `plan_review_responses` with each answer's round; the person's answers on the app's rows
  wait in `plan-review-answers.json` until `flow revise-plan` writes them there), the review-fix ledger (state.json), deviations.md, discuss-notes.md points, walk decisions
  (walkthrough-notes.md), triage decisions (review tasks), `followup/ledger.json`.

### The "needs you" stops of a build

1. Plan has open decisions (answer them in the planning session).
2. The plan review asks for changes (go through `PLAN-n` findings in the planning session).
3. Implementation blocked (`deviations.md` `blocked`; `next_action` returns `needs-you`).
4. High-severity finding or failing scenario open after the loop (run ends with "needs you"; settle in
   discuss).
5. Rework alarm (the loop stopped patching; keep patching or rethink).
6. Test scenario `needs-you` (a step only the user can do, or a pass with a `stand_in` whose real check `asks` for
   something; `flow test` hands the session over).
7. Final verification failed (`finish-report.md`).
8. A merge from the base branch not checked / with findings.

Today each is a printed message plus `notify()`, which also puts it in the event log (it posts no desktop
notification).

## How flow runs agents

- `spawn()` starts every agent as a subprocess with `t.env()` (FLOW_WORKTREE, FLOW_TASK_DIR, linked
  worktrees, slot project for the guard), logs to `logs/<label>-<time>.log`, and tracks it in `CHILDREN`.
- Headless Claude: `claude -p --session-id <uuid> --dangerously-skip-permissions --settings <guard> ...
  --output-format stream-json --verbose`, every unattended run (since 0.4.1). The test pass is shown live through
  `render_stream_line`; for the others (`log` and `result` modes) `pump_agent` writes what `--output-format text`
  printed from the stream (`flowrunners.TextOutput`: each `result` event's `result` and a newline, a line that is not
  an event as it is), so the final message saved to a file (`result`) and the log (`log`) are what they always were;
  stderr still goes to the log, and a result that is an error (a sign-in that ended, a usage limit) is also written
  to the log in `result` mode, where lib/flowsignin.py and lib/flowfailure.py look for why a run stopped. Codex:
  `codex exec ... -o <file> -` with the prompt on stdin; its reviews without `--json` (its words on stderr, read
  through `flowactivity.codex_text`), other steps with `--json` (its events, kept in the log as they come).
- Every run but a chat turn also writes its activity file, `logs/<label>-<time>.activity.jsonl` beside its log: each
  action in plain words as it happens (lib/flowactivity.py, the one mapping from Claude-shaped events; the
  other tools' events go through their adapters' `events()` first). Shape: app/docs/shapes-progress.md, Status. A run
  Flow reads as it comes is an `AgentProc`: once it has exited, `poll()` and `wait()` first let the reader write its
  final message (5 s at most), so a caller that sees the run end finds its out_file complete.
- Interactive Claude (`interactive()`): `claude --session-id <uuid> <prompt>` or `claude --resume <id>
  [message]`, inheriting the terminal. Used by plan, discuss, triage, walk, ui, address, and the test
  hand-off. The session id is kept in `state.json`, so a later `flow plan` resumes the same conversation.
  What happens after the session (validation, plan review, fixes check) runs when the process exits:
  **exiting the session is the "I'm done" signal.**
- The app's conversation turns (plan, discuss, a thread, a card's chat, a repository chat), with `flow home` running (since 0.4.3,
  design.md section 45): `flow home` starts the turn command ahead of the message (`--turn` with `FLOW_TURN_AWAIT=1`,
  `Api.prepare`), which reads what its turn reads and waits; the message arrives on its stdin. Its Claude turn goes
  to the conversation's agent, kept running between messages by `flow home` (`lib/flowsessions.py` `Manager`, a
  Unix socket named by `FLOW_SESSIONS_SOCK`): `claude -p ... --input-format stream-json --replay-user-messages`, one
  message per turn on its stdin (`flowrunners` mode `kept`). Without `flow home`, or when it can't take the turn, the
  turn spawns `claude -p --resume` as before. A conversation stays in its session however long it gets: Flow has no
  token limit, and the tool summarises its earlier messages when it needs to (Claude Code says so in its `status` and
  `compact_boundary` events, which the chat shows; design.md section 45, "The tool summarises"). What an earlier Flow
  left when it moved a long conversation to a fresh session (a prepared session's handover note, the old session, a
  transcript's `summarised` line) is still read.
  The manager keeps how to start each conversation's agent again in the card's `sessions/live.json` (no secrets), so
  the first warm after `flow home` restarts works. A turn's stream says `answered` right after the agent's result,
  before the command's own bookkeeping, and the app frees its box then. The items a person goes through one by one
  (findings on their change or on a review and its follow-up rounds, the reviewers' comments on their PR, exactly as
  the app lists them to decide) share one agent session per group
  (`passes.json`), each item's first message carrying its brief (`lib/flowbriefs.py`).
- `setup_chat()` (a short question before a run) only runs on a TTY and is skipped with `FLOW_SETUP=0`.
- No card locks: each step of a command holds the resources it uses (the code, the app, a conversation, ...) for as
  long as it runs, as a claim in `.res/holders/` kept alive by a flock (`lib/flowres.py`, design.md section 43).
  The claims are the card's registry of what runs; `flow home` shows "running: <command>" from them, and work that
  conflicts waits its turn, saying so once, instead of being refused.
- `notify()` prints `>> message` and, with a task, writes it to the event log. It posts no desktop notification.
- Model choice per stage: `claude_models` (the plan review on Fable, when it runs on Claude Code).

## Browser and slots

- `machine.json` `browser`: `chrome-extension` (default on a Mac: Claude in Chrome for ui/finish),
  `cdp-container` (Linux container Chrome), `cdp-local` (a Chrome you started with a debugging port).
- The test pass always uses the Playwright MCP because only it records video: on a Mac in the default mode
  it is **headless and isolated**, so nobody can watch it; in the cdp modes it attaches to that Chrome over
  `cdp_endpoint` and opens its own tab.
- Slots: `flow stack up|ls|url` (Docker Compose, Postgres required by `stack.json`). `ensure_slot` starts
  one for the task's worktree when none runs. Slot URLs are `http://slot<N>.localhost:<base+N>`. In a repo
  with no stack profile the pass runs the project's own tests, or the command it is for (lib/flowsuites.py);
  one with nothing to run is skipped ("NOT TESTED") and the run goes on.
- `flow home` already serves `/tasks/<task>/<file>` for page files (`.html .md .png .jpg .webp .gif .mp4
  .webm`) with byte ranges, and `/health` with version and pid. `flow home start` replaces a server left
  running by an older flow (version = hash of bin/flow, flowhome.py, flowstack.py).

## Reads inside flow home (0.4.3)

`flow home` reads a card's status and the comments on its PR inside its own process (`EngineReads` in bin/flow,
passed to `flowapi.Api` as `engine`), not as one `flow status --json` per read. What makes that safe:

- **`Task.at(folder)`** builds a task from its folder alone: no `git` in the working directory, no environment, no
  writes. It reads who runs on the card (the registry, `task_locks_at`) before it reads any file, so a status never
  judges a command's files from before it ended by who runs after it did. `flow status --json` reads the same way.
- **A read never writes or moves the process.** `reading()` raises if one tries to save state (`Task.save`), runs
  `git` with no folder (`ReadOutsideCard`), or leaves the working directory or stdout changed; git calls get
  `READ_GIT_TIMEOUT_S`. Settings are read fresh when their files change (`fresh_settings`). The only files a read may
  write are the status's own caches (`flowapi.STATUS_CACHES`).
- **Any failure is a fallback, not an error**: the service logs it and reads through the command
  (`Api.engine_read`). Three reads of one card over 8 s in a row read it through the command for 10 minutes.
- **Commands report to the service** (`lib/flowclient.py`): `emit` sends each event, and the progress Ticker each
  write of progress.json (`Progress(wrote=...)`), to `POST /api/report` from a sender thread (300 ms at most, never
  failing the command), so the app hears of it at once (design.md section 46).
- **A status build asks git each fact once per input** (`flowrepos.one_look`, around `Api.status_now`): every git
  question goes through `flowrepos.looked_up` (bin/flow `sh` inside a read, `repo_settings`, `repo_of`, the base and
  merge helpers, and the git helpers of flowupdate, flowmulti and flowrepos), which answers it once per build and keeps
  the answer across builds while what it depends on is unchanged: the repository's refs, HEAD and config
  (`refs_stamp`, from file stats) and, for a question about the working tree, the worktree as one `git status` lists
  it (`tree_stamp`). The code's hash and the worktree's tree are kept the same way (`flowrepos.remembered`). A build
  starts no flow: the slot is read in process (`lib/flowstack.py` `held_slot`). Each build's status is saved in the
  card's folder with the answers it used (`Api.keep_status`), for the first read after a restart (design.md section
  46, "Each git fact once" and "The first read after a restart").
- **A terminal's record goes through the card's owner** while `flow home` runs (`bin/flow owner_write`, flowclient
  `call`): title, dismiss, PR additions, thread decisions and Undo, decisions, marks, recorded decisions and evidence.
  The owner runs the same command for it and the terminal prints its answer; with no service the command writes
  alone (design.md section 43).
- **A refusal's reason code** (lib/flowreasons.json) is the answer's `reason` (`ApiError(..., refusal=code)`, or
  `bin/flow Refusal(code, message)` through its `flow-reason:` line), except where the app still reads an older word
  there (replay's `no_browser`, `not_replayable`): an intent that fails on it records the code either way.

## Text from outside, and commands that never end (0.5.6)

A recording, an agent's output, a log, what `gh` prints and a terminal's bytes are whatever they are. Three layers
keep any of it from hanging Flow, each with a test that fails when the layer is broken:

1. **Two shapes of code are refused** (`tests/patterns_test.py`, which reads the syntax tree of `bin/flow` and
   `lib/*.py`): a backspace written as a word boundary (in a pattern `\b` is a backspace only inside `[...]`; a
   pattern with both, or a word boundary in a function that also handles a real `"\x08"`, needs an entry in the test's
   `REVIEWED` with the reason), and a `while` whose body only substitutes (`re.sub`, `.replace`), which ends only when
   the substitution stops matching. Write one `re.sub` with no count, one pass over the characters
   (`lib/flowcast.py` `plain`), or a bounded `for`.
2. **Every reader ends on hostile text** (`tests/hostile_test.py`): each function in its `READERS` list is called
   with control characters, backspaces, carriage returns, escape sequences whole and cut short, long lines, markers
   never closed and nothing at all, at 20,000 characters and at a recording's full length, under a hard limit of 3 s
   of the processor's time a call (so a busy machine changes nothing; a call that only waits is ended after a
   minute); and every pattern written out in a `re.` call in the engine is searched and substituted over the same
   texts at 2,000 characters. A function in one of the test's `MODULES` that uses a pattern or a `while` must be in
   `READERS` or in `EXEMPT` with why it reads no outside text, or the test fails. The modules are the ones that
   read a recording, the tester's progress and report, agents' output and logs, what `gh` prints, a saved request,
   the code a browser test ran (`flowreplay`), what an agent wrote for a page (`flowwriting`, `flowrecord`,
   `flowpage`) and the logs a support export reads (`flowsupport`). Not covered: `bin/flow`'s own
   functions (only their patterns), patterns built at run time, and a pattern that is merely quadratic on a long
   run, which is bounded by what its reader hands it (`lib/flowactivity.py` `SAY_READ`, `ARG_READ`).
3. **A command that spins anyway is bounded and seen.** `flow home` starts every background command in one place,
   `flowapi.Api.start_command(what, args, cwd, kind, name)`: a log (`logs/app-<what>-<time>.log`), a `background`
   event at its start and at its end in the card's `events.jsonl` (`{what, command, group, status: start|exit, pid,
   log, deadline_s?}`, then `code`, `seconds`, `error?`), and its kind's limits from one table,
   `flowprogress.LIMITS`:

   | kind | what | deadline | limit on silence |
   | --- | --- | --- | --- |
   | `check` | a cheap pass nobody waits on: the check after a reply, a rewritten row's meaning | 300 s, then ended (asked, then killed) and its end says so | none |
   | `prepare` | work done ahead of the person: a draft answer for each thread of their PR | 1800 s, then ended the same way | none |
   | `upkeep` | the record kept, a merged card cleaned up | 1800 s, then ended the same way | none |
   | `work` | what a person started: a build, a review, a test pass, a replay | none: never ended for them | 300 s, then the card says so, with Stop |

   The check after a reply runs one at a time on a card (`Api.latest_flight`): asked again while one runs, it runs
   once more when that one ends, each conversation's once, and everyone who asked meanwhile gets that answer.
   A turn the person waits on (`stream`, `turn_stream`) is streamed to them and is not a background command.

   **What the engine starts itself.** A command of `bin/flow` that leaves another `flow` command running behind it
   (the plain words and the check after a test pass, a finding's confirmation, findings told apart from earlier
   ones, a rewritten row's meaning, a session carried into a new one, setup started for a card that waits on it)
   starts it in one place too, `start_background(t, what, args, kind)`: the same log, the same `background` events
   and the same table. Nothing waits on such a command, so it keeps its own deadline: it is started with what it is
   in `FLOW_BACKGROUND`, and `background_run` (around `main`) writes its end and, for a kind with a deadline, ends
   the command and everything it started once that passes (asked, then killed; code 124, its `error` saying so).
   Setup for a waiting card is `work`: the person follows it on the card and stops it there, so it is never ended
   for them. `tests/background_test.py` reads the syntax tree of both: a detached start of a `flow` command anywhere
   else in `lib/flowapi.py` or `bin/flow` fails it (`flow home`'s own start is the one named exception).

   **Stalled.** `flowprogress.judge` calls a running step stalled after `LIMITS["work"]["quiet_s"]` in two cases.
   As before: nothing written in the card's logs or pending folder and no agent action for that long, with no tool
   call open. New: the command has worked alone with nothing to show for that long (`alone_since` in
   progress.json). The logs folder is every command's (a chat's turn and a check after a reply write there), so its
   newest file says nothing about a command that nothing works for. The Ticker asks the command each tick whether
   anything works for it (`helped`: an agent or live turn it waits on, a turn it waits for on the card
   (`flowres.waiting_now`), or any process it started (`flowpid.children`)); when nothing does, only what the
   command shows itself counts: what it printed, its pending files, and its step, count and detail. Not covered: a
   command waiting on a process of its own that hangs (a `git` or `gh` call with no timeout) still counts as helped,
   and is stalled only by the first rule.

   **A status read renders a recording once.** `flowcast.reader` keeps what each recording says by its file's size
   and time (`told`), so `flow home` reads and renders a recording once while it stays the same; a `flow status` in a
   terminal renders each once per run, in one pass that is linear in its length (at most `READ_MAX`).

## What is fragile for an app (to fix in the engine)

These are the places where today's behavior is printed text or Markdown scraping, which an app cannot
depend on:

1. **Progress and outcome are prints.** "Ready for you", "needs you", per-round counts, reasons: only in
   stdout and notifications. *(E1 added `events.jsonl`: stage changes, stops and commands as data.)*
2. **Freshness is only computable by flow.** The app cannot tell stale from done by reading state.json.
3. **Interactive sessions need a TTY**, and "done" is signalled by exiting the process.
4. **Decision data is split between JSON and Markdown:** the plan's recommended answers and the plan review
   responses exist only as Markdown; finding Problem/Fix text is regex-scraped from Markdown blocks.
5. **Videos are found by filename convention** (`test-videos/<scenario id>.<ext>`).
6. **`notify()` is the only "needs you" signal**, and it fires only from some paths (run, finish, test).
   *(E1: every stop is now also a `needs_you` event with a code.)*
7. **Machine setup is checked only by `flow doctor`'s report**, which has `--json` (items with level,
   area, message, fix): usable as is.

## This Mac (2026-12-11)

`flow doctor --offline` on the build Mac: claude signed in, Chrome and Docker.app installed. Failing:
Codex CLI not installed, `gh` not signed in, no git identity, Docker not answering, flow not installed
(`install.sh` not run), no private folder (`~/.config/flow`), no `~/work`, no ffmpeg, no Playwright ffmpeg.
So this machine cannot run a real `flow run` (the gate and most reviews need Codex) or a slot until those
are fixed. The app must therefore show machine readiness plainly, and the proof run needs either this Mac
set up or a stand-in for the missing tools.
