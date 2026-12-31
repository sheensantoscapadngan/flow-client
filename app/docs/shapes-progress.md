# Progress for long commands

One shape for everything that takes time, so the app can show how far along it is and roughly how long is left.
The engine side is `lib/flowprogress.py` (tests: `tests/progress_test.py`, and the progress checks in
`tests/run.py` events_test and `tests/machines_test.py` update_test). The app side is `src/shared/progress.ts` and
`src/renderer/src/components/Progress.tsx` (tests: `tests/unit/progress.test.ts`, `tests/e2e/progress.spec.mts`).

## The event

A task's `events.jsonl` gets a `progress` event when a long command starts its first step or has to wait, at each step
or count change, and at its end. A streamed route (`flow machine add|update --json`) sends the same object as a line with
`"event": "progress"`.

```
{type: "progress", command, phase, step, of, label, steps: [label], count: {done, of, unit}|null,
 detail: {unit, now?, listed?, items}|null, started (this step), command_started, estimate_s|null, estimate_known,
 later_s, later_known, eta_s|null, took: [seconds per step done], last_output, pid,
 state: running|waiting|done|failed|stopped, waits?: {res, what: {code}, eta_s|null, behind?}, skipped: [{step, why}],
 round: {kind, n, of, why, doing, count, started, estimate_s, estimate_known}|null, rework: "edits"|"plan"|null}
```

- `round` is a round of rework inside the current step (`flow run` and the check of edits, lib/flowprogress.py
  `set_round`), or null:
  another build attempt after the simplicity check sent it back (`kind: "build"`, `n` the attempt, 2 or more; `doing`
  "building" or "checking"; `why: "simplicity"`), or a round of the review-fix loop (`kind: "fix"`, `n` the round;
  `doing` "fixing" `count` findings, or "reviewing" `count` fixes). `of` is the most there can be. It belongs to its
  step (a build attempt to "Check it is as simple as it can be", a fix round to "Fix what the reviews found") and ends
  when the command moves past it or the next round starts. `started` and `estimate_s` are the round's own: the
  median of earlier rounds of the same kind and doing (`round-<kind>-<doing>` in durations.jsonl), so `eta_s` and
  "longer than usual" (status's `over`) are against the round while there is one.
- `rework` says why a run redoes work on a change that already reached Discussion (bin/flow `progress_rework`):
  "edits" (the code changed after it was tested) or "plan" (what an approved change to the plan needs). Null for a
  first build.

- `state: "waiting"` is a command waiting its turn, with `waits` as its entry on the card's registry says it
  (design.md section 43, "A wait is not a step"). Before its first step it has no `step`, `phase`, `label`, `started`,
  `command_started` or `eta_s` at all (null), only `asked`, when it was started; its first step, and the command's own
  start, are when it holds what that step needs. Waiting inside a step keeps `step` and `label`, with `started` and
  `eta_s` null; when it goes on, `started` leaves out the time it waited. An event is written when it starts to wait
  and when what it waits for changes. The app shows no progress for one (shared/progress.ts `toWorking` is null); what
  it waits for is said on its line. A command waiting for a free slot to start its app in has
  `waits: {res: "slot", what: {}, eta_s: null}`: nothing of the card runs ahead of it (bin/flow `slot_room`, design.md
  section 16).
- `step` is 1-based. The steps are fixed per command, and a command never goes back a step. A build is the one
  exception to fixed: it lists only the steps its review lanes make it run (flowprogress `steps_for`, from bin/flow
  `report_stages`, the lanes its status lists), chosen once when its progress starts. A step left out is not in
  `steps` at all, so `of`, each step's place, `took` and the time left count the listed steps only; it is never a
  skipped step, which stays listed with its reason.
- `count` is a step's inner count: reviews (6 of 10), a test pass's scenarios, and the walkthrough's parts.
- `detail` is what is going on inside the step, when the command knows (null otherwise); a change to it is an event,
  in the same one as its count:
  - The reviews (`unit: "reviews"`, the "Review it" step; with the gate in a review): each review of this run, in the
    order the lanes run, as `{id, name, state: running|done|failed|waiting, started, took}`. `name` is the lane's
    plain name (lib/flowlanes.py, a person's own lane's name, "Security (api)" on a linked repository); `started` is
    when a running one began (the app counts its time up), `took` a finished one's seconds. A review not needed for
    the change (skipped) and one from an earlier run are left out, and `count` counts the same reviews.
  - A test pass (`unit: "scenarios"`, the "Try it end to end" and "Try each scenario" steps): `now` is setup (no
    scenario started: setting up the app and its data), trying, report (every scenario it has to report has a
    result) or done; `listed` says it has a list to work through (the plan's and the person's cases; a PR's pass
    picks its own); `items` are `{id, name, state}`, state being the result so far (pass, fail, needs-you,
    untestable), trying, or waiting, and `name` the scenario's plain name (the plan's, the person's, or the last
    report's on a rerun or a review card; null only when nothing names it). From 0.4.1 they come first from what
    the tester reports through Flow's own tools (lib/flowtestmcp.py: `scenario_started`, `scenario_result`, and on a
    scoped retest `scenarios_chosen`, written to the task's `test-reported.json` for this pass's token): the
    scenario it started without a result yet is the one being tried, with `started` (ISO) when it started, and
    none is between two scenarios. What it never reported comes from the pass's progress file
    (lib/flowscenarios.py `tried`): the scenario whose line is written without a result yet is the one being tried,
    and a name the file gives comes without any local path. Only the lines below the file's last `- Rerunning:` line
    are this pass's, when it has one. While neither has a result for this pass, the tester's own output (its log)
    stands in (`heard`: "T3
    passed", "T2, T7 and T9 passed", "Now testing T5", for the card's scenarios only), for `items` and `count`
    alike. With nothing named at all, a pass still writing output 10 minutes in (`SETUP_S`) is `trying` with no item
    trying; the app says "Trying the scenarios · last output 20 s ago" (`last_output`).
  - A test pass after a finished pass on older code (design.md section 19, "Only what the changes could reach") adds
    `retest: {of, rerun, because?}`: the card has `of` scenarios, and the pass reruns `rerun` of them, null while it
    is still choosing. Its `items` and `count` are only the ones it chose (`scenarios_chosen`, else read below its
    `- Rerunning:` line in the progress file: lib/flowscenarios.py `retest_progress`). With `because`, the changes are too broad, and it
    reruns every one (`rerun` = `of`).
- `estimate_s` is the step's usual length and `later_s` the steps after it, so `eta_s` is what is left of the whole
  command when the event was written. `estimate_known` (the step's, and the round's) is true when it is a median of
  earlier runs, false when it is Flow's own default with nothing to go by: the app then says "than expected", not
  "than usual". An engine before 0.4.3 leaves it out, read as true. `later_known` says the same of the steps still to
  come. The app gives a time left only when both are known (`whenWords`): a figure made of defaults is a guess, so
  there is none, and the step and what its agents are doing say that it is moving.
- `skipped` lists the steps the command did not do, each with why in a sentence a person reads (`Progress.skip`): a
  follow-up round's end-to-end pass while Flow may not run the PR's code, or with no way to run the app. The step
  list shows such a step as Skipped with the reason under it, wherever the command is, never as running or done;
  `later_s` leaves it out, and the command never moves onto it.
- `took` is how long each step took. A step whose work is a set of stages (the reviews, with the gate in a review;
  the simplicity check) took as long as the latest run of those stages, from the first starting to the last
  finishing, even when this command found them already done and passed the step in seconds. Only stages this
  command ran count towards later estimates.
- Times (`started`, `command_started`, `last_output`, `written`, a review's `started` aside) carry the machine's
  offset (`2026-12-18T05:00:00+00:00`, flowprogress `stamp`), so they read as the moment they were from any zone.
  An older engine wrote them local, without a zone: readers take both (flowprogress `seconds`, shared/progress.ts
  `at`), and the app gives a naive one from another machine that machine's offset (main/machinetime.ts).

The steps, by command:

| command | steps |
| --- | --- |
| plan | Write the plan, Review the plan |
| approve (Build, on a plan) | Tidy the plan's wording (the writing pass on plan.md), Review the plan; it ends done before it goes on to run |
| run (also when approve or next goes on to run) | Build it, Check it is as simple as it can be (only with the Simplicity lane on), Review it (count; only with a review lane on), Fix what the reviews found, Try it end to end. So four steps with the Quick preset, or with Simplicity as the only lane. A build that was already reviewed keeps the steps of its first review's lanes; before that it follows the lanes set now. `flow run --only <reviews>` lists the named reviews' step too, though their lane is off. While the findings are checked against the code on a resumed build, the step is the last of the two checks it lists |
| test | Start the app, Try each scenario |
| finish | Run the tests again, Check what changed (test-report.md written), Write the PR description (pr.md written) |
| doc | Write the walkthrough (parts count) |
| review | Review it (count), Try it end to end, Write the walkthrough |
| followup (a review's follow-up round) | Check your comments, Review the new commits (each review listed), Confirm findings, Update the walkthrough, Try it end to end, Check the walkthrough. The round moves them itself from what it has finished (`RoundSteps`): the step shown is the earliest work not yet over, since its parts run side by side. A step with no work in this round is skipped with why, never shown as done: Update the walkthrough when the round's changes reach no part of it (or there is none yet), Check the walkthrough when no part's words changed and Feel was not written again |
| run-code (Run their code on a card already reviewed) | Try it end to end |
| stack-init | Work out how to run the app |
| machine-add | Install what Flow needs, Check the sign-ins, Put Flow there, Turn on updates, Send your settings, Check the machine |
| machine-update | Put this app's Flow there |
| fix (Fix it, Make the fixes) | Make the fixes, Check the edits; `flow next` after them keeps its own (run) |
| app (start, restart, Run this PR) | Get the app image, Restore its data, Start it, Wait for it to answer |
| glance (a PR's preview) | Read the PR and its diff, Say what it changes |
| review-start (Start review from the inbox) | Get the code (its percent), Make the review card |
| pr (`flow pr`, the app's Open the PR) | Check it is ready to open, Push and open the PR |
| pr-now (Open the PR now, `flow pr --now`) | Write the PR description, Commit the change, Push and open the PR |
| comments (Post, `flow comments`) | Write a comment for each finding raised (passed at once when the drafts are current), Post the comments |
| replies (posting replies to reviewers, `flow replies`) | Check each reply still waits, Post the replies |
| replies-push (Post and push, `flow replies --push`) | Push your fixes, Check each reply still waits, Post the replies |
| fix-check (the check of edits: Done discussing on any chat that may edit, a session's or Fix it's edits) | Review the edits (count: reviews), Check what they found against the code, Fix what they found |

The app's reads and clicks on review comments (`flow address --threads`, `--saved`, `--prepare`, `--decide`,
`--redraft`, `--push-back`, `--undo`) keep no progress: Flow reads the comments ahead and never acts on them by itself.
**fix-check** is kept by
the check itself (bin/flow `FixCheckProgress`), in its own entry's file only (below): its rounds re-reviewing the
loop's fixes are `fix` rounds doing `reviewing`, with the reviews listed in `detail` as the reviews step lists them.

Every command keeps its own progress file, `progress/p<pid>.json` in the folder its registry entry names (the address
task's folder for posting replies), and the entry says where (`progress.file`;
lib/flowowner.py `with_progress` reads it into the entry's `working`). `progress.json` stays the card's lead command's
for older apps, so two pieces of work on a card, such as posting replies and a check of fixes, each show their own.

The last five move their own steps (bin/flow `progress_to`). Post keeps the file beside the card's own
(`progress-drafting.json`, status's `drafting`), as drafting does: it runs beside a test pass. Open the PR now and
posting replies take the card's own `progress.json` while no other command keeps it, else the one beside it (they run
beside a run). Posting replies runs in the branch's address task but writes to the build card whose PR it answers.

A task command's step is read from what it is doing: its stages in state.json, the agents it started, and the
files they wrote. Another long operation can use `flowprogress.Progress(command, steps, emit=...)` and call
`step(n)`, `count(done, of, unit)`, `expect(seconds)`, `output()` and `end(state)` itself.

The home server moves the last four itself:

- **fix** (POST /api/tasks/<t>/fix): `progress` lines in its stream, and the task's progress.json.
- **app** (POST /api/tasks/<t>/app): `progress` lines in its stream, and the task's progress.json while no command of
  the task's own is running (`flowprogress.free`). A build that says "Building the app image, about 4 min" (from the
  last build of that image here) sets the step's estimate to that (`expect`).
- **glance**: GET .../glance answers `working` while it is running.
- **review-start**: each starting PR in GET /api/reviews/inbox carries `working` until its card exists; a clone
  counts in percent (unit `percent`, shown as "42%").

While a command waits its turn it keeps its progress files as any other, so another never writes over them; of the two
the card keeps (`progress.json` and the one beside it), the one at work is `working` before one that waits.

`flow stack-init --done` only checks for the profile, so it keeps no progress. A second `flow approve` or `flow run`
while another process holds the card's lock keeps none either: the lock refuses it as it starts, and it never writes
over the running one's progress.json. A SIGTERM (the app's Stop, when Ctrl+C was not enough) ends a command as Ctrl+C
does: its progress ends `stopped` and its exit event is written.

## Status

`flow status --json` and the board items of GET /api/tasks carry the current one as `working`: the same fields, as judged now (never what its agents wrote: that stays in
their logs, and `last_output` says only when):

- `state`: running; waiting (its turn, never stalled or late however long); stalled (nothing written and no action for 5 min while its process lives, and no action still
  going); stopped (the process is gone and no end was written); done; failed. An action still going (`activity.open`,
  a tool call whose result has not come: a 10-minute test suite) is running however long it takes.
- `idle_s`: seconds since the last output or action, whichever is later.
- `eta_s`: counted down to now.
- `over`: the step has run past its estimate. The app then says "longer than usual" instead of a time.
- `late`: the step has run far past it, 3 times its estimate and at least 15 minutes past it (`LATE_FACTOR`,
  `LATE_MIN_S`; a round's estimate inside a round). The app says "much longer than usual" and, under the step, "Still
  running, much longer than usual (usually about 5 min). You can let it finish or stop it." Nothing stops it.
- `usual_s`: the estimate `over` and `late` are against (the round's, in a round).
- `detail.items[].late`: a review still running that far past the step's estimate ("running, 4 h 35 min so far ·
  usually about 5 min").

What the agents are doing (progress.json only; the progress events do not carry it, and an engine before 0.4.1, or
a run whose tool does not stream its actions, leaves these out):

```
activity: {text, at, kind, open: bool, since: ISO|null} | null
actions: [{text, at, kind}]        newest last, at most 12, a repeat right after the same action folded into it
last_activity: ISO                 the last line any agent of the command wrote
busy: bool                         a running agent of the step has a tool call whose result has not come
detail.items[i].activity           a running review's (by its stage's agent) or the scenario being tried's (the test
                                   pass's agent) own latest action, same shape
```

- They come from each agent's activity file, `logs/<log name>.activity.jsonl` beside its log (lib/flowactivity.py
  writes it; one plain-words action per line, `{t, text, kind, open}` and, for an action inside another tool call (a
  skill's or a helper's), `in`, that call's id; or `{t, close}` when a tool call's result came). `kind` is read, edit, run, search, web, browser, say, helper, plan, done or error.
- The file, line by line (`t` is epoch seconds; `open` is the tool call's id until its `close` comes, null for an
  action that is not a tool call; the file starts afresh with its run and every call left open is closed when the
  run ends):

  ```
  {"t": 1766052000.512, "text": "I'll look at the order total first.", "kind": "say", "open": null}
  {"t": 1766052001.034, "text": "Reading orders.ts", "kind": "read", "open": "toolu_1"}
  {"t": 1766052001.210, "close": "toolu_1"}
  {"t": 1766052002.800, "text": "Running the tests", "kind": "run", "open": "toolu_2"}
  {"t": 1766052131.402, "close": "toolu_2"}
  {"t": 1766052133.950, "text": "Finished", "kind": "done", "open": null}
  ```

  Every agent run but a chat turn writes one (on every AI tool; app/docs/engine.md, How flow runs agents).
  The words never carry a path, a command, a tool's name, an id or JSON. Read is "Reading x.ts" and an edit
  "Editing x.ts" only for a file in the card's worktrees (its own and its linked repositories', from the card;
  `flowactivity.file_words`); Flow's own files are what they are ("Reading the plan", "Writing the findings"), a
  scratch file (`/tmp`, `.pending`) "its notes", any other file "a file". A command is its own description when
  Claude gave one, else what it runs ("Running the tests", "Installing packages", "Building the app", "Committing",
  "Checking the history", "Running a command"); a command on Flow's own files or a path outside the change is always
  what it runs ("Writing its notes"). Search is "Searching the code", the web "Searching the web" or "Reading a web
  page", the browser "Using the app in the browser", a helper agent "Handing part of it to a helper", a to-do list
  its item in progress, the agent's own words their first sentence, the end "Finished" or why it stopped ("Stopped:
  the usage limit is reached", "Stopped: the sign-in has ended", "Stopped on an error").
  The plain-words gate (`flowactivity.is_plain`): the agent's own words (what it says, a description, a to-do) are
  shown only when they are plain, 1 to 14 words, at most 100 characters, starting with a capital, each word letters
  with an apostrophe or hyphen inside and one stop after it (no digit, underscore, dot or slash inside a word, no
  camelCase, no capitals after the first letter but API, UI and PR), none of json, yaml, toml, temp, tmp, stdout,
  stderr, regex, argv, env, payload, jsonl or md, and naming no tool, skill or Flow's machinery; else the line is the
  action's own reading, or none for words alone. Every fixed phrase of Flow's own passes the same gate
  (tests/activity_test.py).
- `activity` and `actions` are the current step's agents' (running, or started in this step). Until one of them has
  done something, `activity` is null and `actions` empty: the app shows the step starting, never the last step's
  "Finished". `activity` is the newest action; an older tool call still going says itself (`open` true, `since` when
  it started) only while every action after it is still going too, at the same level: calls made together, whose
  results come back in order. Once a later action is over, or the calls inside an older one (a skill's, a helper's:
  the action's `in`, the outer call's id) have begun, the newest action is shown.
- `busy` is separate from what is shown: any tool call of a running agent still waiting for its result (a test run
  started beside a read that came back). The run is never stalled while it is true.
- An agent that ended no longer has an action going, whatever it left open.

The running command keeps `progress.json` in the task folder current: every 5 s and at once on a stage change, and,
between those, within about 0.5 s of an agent writing an action (flowprogress `ACTIVITY_S`: a look at the activity
files' sizes, reading only what each gained). It is written again only when something in it changed.
`last_output` is the newest file in the task's `logs/` and `pending/`. The home server reads that file on every
status, and leaves it out of the status cache's stamp.

`GET /api/tasks/<task>/progress` answers `{working, drafting}`, exactly as status carries them, read from the two
files alone (no status built), for the app's poll every second while a card has a run going. A card on another
machine is reached the same way as its other routes (the SSH forward of its flow home). An engine without the route
answers 404, and the app then keeps to the task poll; `flowops.API_LEVEL` is unchanged, so a machine is not refused
new cards for lacking it.

## Estimates

Each finished step's length goes to `~/.local/state/flow/durations.jsonl` (or `$FLOW_STATE_DIR`) as
`{command, phase, repo, s, at}`. An estimate is the median of the latest 20 runs of that step on this repository,
otherwise on every repository, otherwise the step's default. A step that failed is not kept.

## The app

- **Card header:** a thin bar and one line under the stage dots, e.g. "Final checks · 2 of 3: check what changed ·
  about 4 min left". With a `detail`, the line says what is happening inside the step in place of its count:
  "1 of 3: review it · 5 of 10 reviews done · security and impact still running · about 4 min left", "2 of 3: try
  it end to end · trying “Export members as CSV” (3 of 9) · 1 passed, 1 failed · about 20 min left". The line opens
  to the steps with their times, the current step's reviews or scenarios each with how it stands ("done in 4 min",
  "running, 2 min so far", "waiting"; "passed", "failed", "trying now"). Never the command's raw output.
- **Board tile:** the same bar along its bottom edge, with the line on hover.
- **Buttons:** a button that started long work (Finish, Run tests, Start review, Update) shows its step and time
  inside it, with a bar along its bottom edge, instead of a spinner. Make the fixes shows the line under it.
- **Inbox:** a starting PR's tile has the bar along its bottom edge; a glance that is reading shows a bar and its line
  in What it changes.
- **The app's pane:** starting the app shows a bar under "Starting the app" and the time left once known.
- **Sidebar and Dock:** Build and Review show how many cards are working. The Dock's progress bar
  (`setProgressBar`) shows the furthest-along running command.
- **A step's length:** the progress line opens to the steps with how long each took (there is no Activity tab since
  2026-12-18).
- **Stalled or stopped:** the line says "No output for 6 min, still running" with Stop, or "Stopped before it
  finished" with Retry.

A review run again whose reviews were current runs only its test pass and the walkthrough: once its test pass has
run, writing the walkthrough is its third step, not still "Try it end to end".
A review that will run a test pass queues it first (the test stage's `queued_at`, set when the command decides to
run it): the walkthrough is not the step until that pass has ended or was skipped, so the moment between the last
review ending and the pass starting never ticks "Try it end to end" done. A pass queued by an earlier command that
stopped is not waited for.

Demo data: FLOW_APP_DEMO_PROGRESS=1 makes the building card run through its steps (its reviews and scenarios
inside them), Finish take its three steps, the plan-ready card's Build take approve's two before it
builds (docs/ux/progress-approve-*.png),
and inbox starts and glances take a few seconds (with FLOW_APP_DEMO_INBOX=1); "stalled" shows a stalled card and a
stopped one; "testing" holds the building card trying its third scenario of four (docs/ux/progress-testing-*.png). The demo app start streams the same progress lines.
