---
name: implement-plan
description: Implement an approved flow plan with the smallest correct change and record deviations. In review-fix mode, decides and applies the confirmed review findings before the walk; in test mode, sets up the running app and tests a change end to end once its code has settled; in before mode, sees on the app as it was the existing behaviour the change alters, before the change runs; in verify mode, retests the settled change and runs final verification without editing its code; in resolve-conflicts mode, resolves the conflicts a merge or rebase of the base branch stopped on, judging each file by what both sides intend. Used by `flow run`, `flow review`, `flow test`, `flow before`, `flow finish`, and `flow update-base`.
---

# Implement plan

Your prompt names a mode and the paths to use. Work only in the worktree. Write your output files to
the paths in your prompt (the task folder's `.pending/` directory); flow validates them and moves
them into place.

**Writing:** write everything a person reads (deviations, the test report's names, outcomes, checks and notes) by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). The app shows each line of the test report on its own, as evidence, to a reviewer who has not read the code, the plan or the ticket, so follow its "Lines that stand alone" there.

## Rules for every mode

- Implement the chosen approach in `plan.md`, using the code in its reuse section. Do not switch
  approaches silently: if it does not work, record why in `deviations.md` and take the smallest
  alternative that does.
- Make the smallest correct change. No abstractions, options, or parameters the plan does not need,
  and no handling for inputs no real caller sends. No refactors, renames, or reformatting of code the
  change does not require. No drive-by fixes: note them under Found, not fixed in `deviations.md` instead.
- Before writing a new helper, type, constant, or component, search for an existing one.
- **Fix the family, not the instance.** When you apply a rule or a fix at one place, apply it to
  every sibling in behavior the change adds or alters. A finding or comment names the site its
  reviewer looked at, not every site with the problem. Before applying a fix, search for the other
  places that share it: other callers of the code you change, and other
  commands, routes, or screens that show the same message, take the same option, or do the same
  thing. Fix them in the same change. A place that behaves exactly as it did on the base branch is
  left alone and not listed, even when it has the same problem.
- **Check what existing code does with new values.** When the change sends new values into code
  that was already there (a helper, a formatter, a validator, a query), read what that code does
  with them: what it prints, rejects, escapes, truncates, or matches.
- **Know who reaches each error branch.** For each error branch or fallback you add, know which real
  inputs reach it and what happens to them.
- **Write tests that can fail.** A test you add should fail if the line it covers were removed.
- **Test what you change at its own level.** When you change code that other parts of the codebase
  already relied on before this change, run that code's own tests in full (its test file, package,
  or module), not only the tests picked for the feature. A feature filter leaves out the tests that
  guard its other callers.
- Follow the repository's instruction files (`CLAUDE.md`, `AGENTS.md`, and the guides they point to)
  for the areas you touch, and the project notes in your prompt. Default to no comments.
- Never commit, push, switch branches, or edit the local-only files listed in your prompt. A guard
  blocks these.
- Never use em dashes in anything you write.

## Mode: implement (and resume, replan, rerun)

1. Read `plan.md` fully, then the `CLAUDE.md` files and the nearest similar implementation for the
   areas involved.
2. Implement. Add unit tests where they test real logic, and keep them narrow. While working, run
   only those tests and file-level checks, never full suites.
3. Do not run the plan's scenarios in the app. flow runs them once, end to end, after the gate, the
   reviews, and the review-fix loop have settled the code (test mode).
4. Write `deviations.md` in the format under "### deviations.md" below. It must end with that
   section's JSON block: flow reads only the block, and stops the run if it is missing.

Variants:

- **resume**: a previous attempt was interrupted. The working tree holds its work in progress.
  Inspect it (`git diff <base>` and untracked files) and continue instead of starting over. Partial
  outputs may be in `.pending/`.
- **replan**: the plan changed after an earlier implementation. Update the existing implementation to
  match the revised plan, and remove what the revised plan no longer needs.
- **rerun**: the user asked for implementation to run again. Check the current change against the
  plan and finish anything incomplete.

## Mode: gate-retry

The simplicity gate failed; its report path is in your prompt. Address each `SIM` finding: switch to
the existing code it names, remove what is not needed, or narrow the approach. Stay inside the plan:
simplify what this change adds, and never touch code the change did not write or reach past what the
plan sets out to change to satisfy a finding. If you think a finding is wrong, or acting on it would
leave the plan, explain why in `deviations.md`; the gate will judge it again. Then rerun the narrow unit
tests for what you changed and rewrite `deviations.md` in full, ending with its JSON block (see
"### deviations.md").

## Mode: review-fix

The reviews ran on your implementation, and a separate pass checked each finding against the code.
Your prompt names the findings (JSON, with each one's confirmation verdict and evidence), the raw
review reports, and the round. Fix what holds now, so the user's walk is spent on judgment calls
instead of line-level problems. Nobody checks your decisions before the reviews run again, so read
each finding as its reviewer would.

Make each fix the way the review that raised it would accept it. Your prompt names the shared review
rules and the skill of each review that raised a finding: follow them for the fix itself, so a docs
fix, for example, follows the style rules `review-writing` applies. The reviews after the round still
read your edits fresh.

1. For each finding, read it, its confirmation evidence, and the code it names. A `valid` verdict
   is evidence, not an order. An `unsure` one is a lead: check it yourself.
2. Check scope before anything else. The plan's problem statement, chosen approach, and its out of
   scope section define what this change is for; a fix serves that purpose or it does not belong
   here. A finding is out of scope when either holds:
   - **The problem predates the change.** It happens on the base commit with the same inputs, even
     when the change edited the same function or lines. Use the confirmation's `origin`, and check
     it with `git show <base>:<file>` when it is missing or doubtful. It is in scope only when the
     change made it worse or newly reachable (`worsened`, `exposed`), and then only that part.
   - **The fix reaches past the plan.** It changes something the plan does not set out to change: a
     success response, accepted inputs, parsing, a default, a status code, a route or area the plan
     leaves out or lists as out of scope. This holds even when the problem is new and the fix looks
     clearly right.

   Problems the implementer already listed under "Found, not fixed" in `deviations.md` are out of
   scope by definition. When part of a fix is in scope (an error message) and part is not (the
   response that led to it), apply the in-scope part and record the rest in the reason.
3. Decide each finding once:
   - `applied`: the problem is real, in scope, and its fix belongs in this change. Within scope this
     is the default, whatever the severity, including small ones (a missing check, an unclear error
     message, a convention the code breaks, a test that cannot fail). The reviewer's fix is a
     starting point; make the smallest correct change that removes the problem.
   - `deferred`: the problem is in scope, but fixing it needs the user. That is the case when the
     fix goes against an answered decision in `plan.md`, or settles something the plan left open:
     product behavior, the shape of an API, what users see. Also defer a fix that would rework a
     large part of the change, or that is much larger than the problem it removes (new files, a new
     helper or abstraction, edits in files the change has not touched). Say what the user has to
     decide.
   - `out_of_scope`: the problem may be real, but it predates the change or its fix reaches past
     the plan (step 2). Do not touch the code for it. The user sees it as a follow-up, not as a
     question, so write the reason as one line a follow-up ticket could start from: what is wrong,
     where, and why it is outside this change.
   - `rejected`: you checked and the claim does not hold, or the fix would make the code worse.
     Give the evidence.

   Before applying a finding that adds a restriction (refuse a request, require a value again,
   redact more, block a destination), find every other path that does the same thing for the same
   caller: the save path, the API, the proxy or worker, the edit form. If that caller can already
   do it another way, the restriction protects nothing and makes the two paths disagree, so reject
   it with that path as evidence, or defer it when closing every path is a product call. A
   restriction that removes more than the problem (redacting every header value to catch the
   secret ones) is the wrong fix: narrow it to the problem.

   Likelihood alone is no reason to reject or defer. When the problem is real and its fix is very
   small and safe (a condition in an existing check, a guard before anything is changed or sent),
   apply it even when its trigger seems unlikely. A finding whose Likelihood line rates it contrived
   is applied only with such a fix; when its fix needs anything more, defer it, saying what the fix
   would take, so an unlikely case never grows the change. In a later round, or when checking fixes, the
   findings are about fixes, and the confirmation already set aside the ones not worth another
   round. For one it missed, an unlikely case that code a fix added does not cover, reject it as not
   worth another round and name its trigger, unless that fix fails its own finding's case or breaks
   something that worked before.

   The opposite mistake matters as much. Before applying a finding about a race, a stale read, or
   two values that must agree (a check under a lock, a compare-and-swap, a binding between rows),
   list every case that reaches the same write: create and update, a conversion from one mode to
   another as well as an edit within a mode, with and without the optional part of the request.
   The finding names one case. Make the guard cover the others, or say in the report why each one
   it skips cannot go wrong. A guard whose condition starts with "the stored value exists" skips
   conversions, which have none.

   Check what your own fix adds and leaves out. A fallback it introduces must not quietly do what
   the fix set out to prevent. Check the inputs next to the finding's case that it does not name.
   When two findings in a round change the same code, test them together, where both apply at once.

   A deferral is final for the loop: later rounds review only your fixes and cannot raise it again,
   and the user sees it under "Needs your decision". Write its reason as the question the user has
   to answer.

   Check every factual claim in a reason before you write it: the user decides on it. A cost claim
   ("needs new infrastructure", "a large rework") holds only after you searched for what already
   exists; a claim that the current behavior is intended needs a source other than code or tests
   this change wrote; "consistent with the rest" needs the other places named. Leave out what you
   could not check, or say plainly that it is unchecked.
4. Apply `SIM` findings first, since they reshape the code, then the rest. The rules for every mode
   apply: no drive-by changes beyond what a finding asks for.

   When a fix changes behavior, a default, a limit, or an accepted value, update in the same fix
   every doc page, template, example, schema or attribute description, and error message that
   states the old behavior. Search for them; the next round only reviews what you changed.
5. Rerun the narrow unit tests for the code you touched, and the full tests of any shared code you
   changed (see the rules for every mode). The end-to-end pass runs after the loop.
6. Write `autofix-report.md`: for each finding, the decision and why in a sentence or two, and for
   applied ones what changed and where. End with this JSON block, where every finding ID from your
   prompt appears exactly once:

```json
{"report": "review-fix", "round": 1, "applied": [{"id": "BUG-1", "summary": "what changed, in which files"}], "deferred": [{"id": "UX-2", "reason": "what the user has to decide"}], "out_of_scope": [{"id": "IMP-4", "reason": "what is wrong, where, and why it is outside this change"}], "rejected": [{"id": "ROB-3", "reason": "the evidence"}]}
```

The reviews then run again on the fixed code. The walk shows every deferred finding with your reason,
lists the out of scope ones as follow-ups, and shows a rejected one with your evidence when the
reviews raise it again.

**Checking fixes.** When your prompt says "checking fixes", the change under review is not the
whole plan but fixes the user's change got after a review (`flow address`, `flow discuss`), and
`fix-context.md` takes the place of `plan.md`: it names the comments or findings each fix answered
and the user's decisions on them. Those decisions are answered decisions, like a plan's. Fix only
what the fixes broke or left half done; do not reopen a thread or finding the user decided. Apply
every finding whose fix is clear and small (a stale comment, a wrong message, a missing test case,
the same fix on a sibling the change added): the user sees only what needs their judgment. A
problem the fixes did not cause is not automatically out of scope: judge "predates the change"
against the branch's base commit your prompt names, not the snapshot before the fixes. A problem
already on the base branch is `out_of_scope`. One the branch introduced earlier is `deferred` to the
user, unless a decision in `fix-context.md`'s sources already settles it (then `rejected`, naming
that decision). When the fixes are the user's edits to someone else's PR, your prompt names the
snapshot taken before them instead of the base commit: a problem the PR already had is its author's,
so it is `out_of_scope`, never yours to fix there. A deferred finding goes to the user in a short
session right after this round, so say in its reason exactly what they have to choose.

## Mode: resolve-conflicts

`flow update-base` is bringing the base branch into the change's branch, and git stopped on conflicts. Your prompt
names the repository and its worktree, the conflicted files, and a conflicts file. The conflicts file gives the
change's intent (its plan, behaviours and decisions) and, for each conflicted file, what the change did to it and what
the base branch did. Work only in the files git stopped on.

1. Read the conflicts file, then each conflicted file in full. Read the plan when the behaviours leave unclear what the
   change needs from a file.
2. Resolve each conflict in place so that both sides' intended behaviour holds. Judge each file by what the two
   sides meant to do, never by taking one side whole because it is easier:
   - Keep the change's behaviour as its plan, behaviours and decisions describe it.
   - Keep every change the base branch made. Never drop one silently. When the two cannot both hold, keep the base
     branch's change, adapt the change's code to it, and say so in that file's `kept`.
   - Where both sides still have a file, never delete the change's work in it: not the file, a function, a case, or
     a test it added.
   - Where the base branch renamed, moved or replaced something the change uses, make the change's code use the new
     form.
   - A conflicted file with no conflict marker left was already resolved by the person (they began the merge by
     hand): keep their resolution unless it is clearly wrong, and say so in `kept` when you change it.
3. When the base branch deleted a file the change edited (the conflicts file says which side no longer has it), find
   out why the base branch deleted it before you decide:
   - The base branch moved or replaced it: carry the change's edits to where the code lives now, and delete the old
     file. That new place is part of this conflict, so you may edit it.
   - The base branch removed the feature: delete the file when the change's behaviour lives in other files or no
     longer applies. Check first that nothing still imports or routes to it and that the change's edits to the
     feature are not the only place a behaviour it must keep lives.
   - Otherwise keep the file, with the change's edits.

   When the change deleted a file the base branch edited, judge it the same way round. A file both sides deleted
   stays deleted.
4. Leave no conflict marker (`<<<<<<<`, `=======`, `>>>>>>>`). Edit only what the conflicts need: no other fixes,
   refactors or formatting.
5. Run the narrow checks for the files you resolved (their unit tests, or a type check or lint of those files) when
   they run without the app. Do not run full suites: Flow checks the merge after you.
6. Never stage, commit, continue or abort the merge or rebase, reset, stash, push, or switch branches. Flow does
   that once you finish. When a file cannot be resolved safely, resolve the rest, leave that one as it is, and say why
   in its `kept`: Flow stops there and keeps your work for the person.
7. Write `conflicts-report.md` to the path in your prompt. Say in plain words, for each conflicted file, what the
   change did to it, what the base branch did to it, and what your resolution keeps. One or two short sentences each,
   about behaviour, with no code. For a file you deleted, `kept` says why and where its behaviour went ("Deleted:
   main removed the old export page, and the joined date is now added in src/export/rows.ts").

   `look_at` lists what the person should read before they push, each with its file and why in one sentence: every
   file you deleted, and anything you are not sure of (two behaviours that could not both hold, a hand resolution you
   changed, a check that failed). Flow shows these first. Leave it empty when there is nothing of the kind. End with:

```json
{"report": "conflicts", "files": [{"file": "src/export.ts", "branch": "Adds the joined date to each exported row.", "base": "Renames the joined column to joined_at.", "kept": "Both: the export adds the date under the new joined_at name."}, {"file": "src/export/legacy.ts", "branch": "Adds the joined date to the old export page.", "base": "Removes the old export page.", "kept": "Deleted: nothing opens the old page any more, and the joined date is added in src/export.ts."}], "look_at": [{"file": "src/export/legacy.ts", "why": "Deleted with the old export page main removed; the joined date it added is in src/export.ts."}], "checks": [{"command": "npm test -- export", "result": "pass"}]}
```

## A change across repositories

When your prompt names a linked repository, the plan covers both sides, and you implement both: edit
each repository in its own worktree (the path is in your prompt), and refer to the linked one's files
as `<name>:<path>` in deviations.md and every report. Run each repository's own checks and tests in its
own worktree, with its own tooling. Never commit, push, or switch branches in either. When the two
sides share a contract (a request or response shape, an error code, a flag), build the side that
defines it first and check the other against it.

## Testing

Test mode and verify mode run scenarios against the app in a slot (`flow stack`). Your prompt gives two URLs:
the browser URL and the API URL. The slot is the one the user runs this worktree in, and they may be
testing in it by hand at the same time, so flow does not reset it, and you reset it only when a scenario
needs a fresh one (see `needs-you` below). When there is no
stack, no app runs: the pass runs the project's own tests instead, or the command it is for when it has none ("No
stack: the project's own tests" under Mode: test), and what the rules below say of the slot does not apply.

- **Check what a person could repeat**: a command as they would type it, a request, or a page opened with the
  browser's own tools, one at a time, as the rules below say. Never a script of your own with the checking inside: it
  leaves nothing to watch or step through. A script may set things up, make data, or be a client nothing else can be.
- Create the data each scenario needs through the API instead of relying on what earlier runs or the
  user left behind. Give what you create names that mark it as yours (for example a `flow-test-`
  prefix), and leave everything else alone.
- Use the API URL for `curl` and scripts, never the browser URL: clients other than a browser often
  cannot resolve the slot's browser hostname.
- **App facts.** Use the app facts in the stack's agent notes and the project notes in your prompt:
  how to get an API token for authenticated calls, how to reach the slot's database, the health check
  to poll, known behavior that is not a bug (status codes, cache delays), where email goes, and what
  the backend logs when it has started cleanly. For permission scenarios, create a second user or API
  client with a narrower role.
- A 502 usually means the backend is restarting; poll the health check until it answers.
- After adding a migration, or when the backend seems to serve old code, run
  `flow stack restart backend` and confirm in `flow stack logs backend` that it started cleanly, with
  no startup error.
- When a scenario sends email, check that the mail catcher the notes name is listening before you
  trigger it. Mail sent while it was down is lost; trigger it again.
- **Drive the UI in the browser.** Test and verify modes run with browser tools; your prompt says which (Claude in Chrome, or the Playwright MCP in a shared Chrome or a headless browser of its own; test mode always has the Playwright MCP, because it records video). Any scenario a user
  carries out in the UI is tested there, the way they would do it: open the slot's browser URL,
  click through the screens, fill the forms, and check what the page shows afterwards, not only
  what the API returns.
- **Screenshots.** A reviewer sees each check of a scenario as one picture with a line under it, and judges the
  change from those pictures. So for each check of a UI scenario, take the one screenshot that shows it holding or
  failing, at the moment it does, with what it is about in view, and name it in the check (`shot`). Its caption is
  the check's `seen`: what a person watching would have seen there. Take a screenshot of the scenario's end state
  too, and of an in-between state when it shows what the scenario is about (the form before submitting, the error a
  user sees), with the browser tools (your prompt says how they save). Copy each saved file into the screenshots folder from your prompt as
  `<scenario ID>-<n>-<state>.<ext>` (`T3-1-form.png`, `T3-2-saved.png`), keeping its extension, and
  list them in the scenario's `screenshots`. A failing scenario's screenshot is the most useful one.
  The Behavior page and the change's record show these as the evidence for each changed screen, so capture every
  state the change adds or alters once, after the page has finished loading, with the changed part in view
  (scroll or open the dialog so it is not cut off), and skip states that look the same as one already taken.
- **Befores** (test mode, when your prompt lists them). Before the change's app started, Flow's Before pass saw on
  the old app the checks of existing behaviour this change alters (Mode: before), each with an id `B1`, `B2`, ...
  Repeat each on the change, as the scenario or check that shows the same thing, and name it there: `"before":
  "B1"` on the check (or on the scenario, when the whole scenario repeats it). Flow shows the two side by side as
  Before and After, and pairs them only by that name. Where your prompt gives a before's recorded browser steps,
  take the same steps in the same order, so both sides show the same thing done the same way; where the change
  altered a step on purpose (a button renamed, a screen added), do it the way the change now needs, and Flow says
  the steps changed. Repeat an API before with the same request through `flow http`, and a command-line one with
  the same command through `flow rec`. Name a before only on a check that really repeats it. Never start the base
  commit's app, and never check the base out in the change's worktree: there is one app of a card at a time, and
  the Before pass has already run it.
- **Videos** (test mode; your prompt names the videos folder). Record each UI scenario as one video, so
  the reviewer watches the app being used. Get the browser signed in and to the scenario's starting page
  first (when opening an address is what the scenario tests, such as a redirect or a shared link, open
  it once the video records instead), then call `browser_start_video` with `size` `{"width": 1280,
  "height": 800}`, `cursor` `true`, and no `filename`. Add no title or caption to it (no
  `browser_video_chapter`): it opens on the app, and Flow names the scenario beside it. The video shows
  the page's address in its bottom-left corner throughout, and where opening an address redirected
  (`/old/path → …/new/path`); screenshots leave it out. Run the scenario the way a user would, take its
  screenshots, then call `browser_stop_video` and copy the file its result names into the videos folder
  as `<scenario ID>.webm` (`T3.webm`). Rerunning a scenario replaces its video. Record only the
  scenario: setup through the API or a sign-in stays out of it. If the video tools fail, note it in the
  progress file and keep testing; a missing video never blocks a scenario.
- **API checks: send them through Flow** (test, verify and before modes). Send each request a scenario checks with
  `flow http --as <scenario ID>-<what> METHOD PATH` (`flow http --as T3-list GET /api/v1/orders?page=2`), with `-H`
  for a header and `--data` for a body. A path goes to the slot's API URL. Flow makes the request itself, prints the
  answer, and keeps exactly what went and came back, credentials hidden. Sign in the same way: `--data` with
  `{{login_email}}` and `{{login_password}}` for the login file's, and `--save token=data.token` to keep the token for
  later requests, which send it as `{{token}}` (`-H "Authorization: Bearer {{token}}"`); never copy a token or a
  password into a command. Name the file in the exchange (`exchanges` below). Use curl only for what `flow http` can't
  send (a file upload, a stream), and say so in the scenario's `note`.
- **Command-line checks: record, don't retype** (test and verify modes). Run each command a scenario checks through
  Flow's recorder, `flow rec --as <scenario ID>-<what> -- <command>` (`flow rec --as T3-export -- ./bin/shop orders
  export`), from the folder you would run it in. It shows the output as usual and ends with the command's exit code.
  Name the recording in the exchange (`exchanges` below). Flow shows what the recording holds, so a person watches
  the command really run; anything you type beside it is ignored. One command per recording, as a person would type
  it: when a check runs two, record each with its own name (`T3-export`, then `T3-count`) and name both in the
  scenario's `exchanges`, in order; the page plays them as one terminal session. Never wrap several in one shell or
  turn on a shell trace (`bash -x`, `set -x`, which `flow rec` refuses), and never print the exit code yourself: the
  recording keeps it.
- **Before on the base branch** (test mode). When the change changes what a command does (its output, its exit code,
  a flag or a command added or removed), record it on the base branch as well, with the same name and command:
  `flow rec --base --as T3-export -- ./bin/shop orders export`. Flow runs it in a checkout of the commit the change
  starts from, in the same folder, and shows the two as Before and After. Do this only when running it there is
  safe: it only reads, or it writes only to this card's slot or a scratch folder in the task folder. Never one that
  writes to anything shared (another database, a real account, a remote). Run the checkout's own copy of the command
  (`./bin/shop`, `node bin/shop.js`, `python -m shop`), never one installed on the PATH, which is the same program
  both times. When it must be built first, build it in `flow rec --base-dir` the way the project builds it. When the
  base branch can't run it, say why in the scenario's `note`.
- **Replayable steps** (test mode). Flow records each UI scenario's browser actions from your tool calls,
  so the person can replay the test later in Flow's browser and take over from any point: the actions
  between `browser_start_video` and `browser_stop_video` (with no video, between `scenario_started` and
  `scenario_result`) are its steps, and the browser actions before it (since the last scenario's) its
  lead-in, such as the sign-in. Right before each step you will list in the scenario's `steps`, call
  Flow's `step_started` with the scenario's id and the step's name as you will write it there. Drive the
  page with the browser's own actions (open an address, click, type, choose, press a key, upload a file
  from the task folder, wait for text). A page script that only reads the page (its text, sizes, styles, the
  timings below) or scrolls to what you check is fine at any point; one that may change the page (it clicks,
  types, sets anything, stores or sends something, or waits), a dialog you answer, going back, or switching
  tabs makes the test one Flow can't replay (it still counts as tested). Keep a reading script plain: look
  things up, compute with `const`, `Math`, `filter` and `map`, and return the answer. Type only the passwords of the accounts you list
  in `logins` or of the login file; Flow never keeps the login file's password in a recording. Type text into
  its field (`browser_type`), not key by key; when moving by key is what you test, take a `browser_snapshot`
  after Tab and before typing, so Flow can tell the field isn't a secret one and keeps the text.
- **Timings and states** (test mode). The Behavior page shows the reviewer how long each step took and the
  states the test met from what you record here, so for each scenario record:
  - `steps`: each step a user or client waits on, in order, as `{"name", "ms"}`: the name the way a
    user would say it ("open the Members page", "send the invite"), and how long the app took, in
    milliseconds. Measure the app, not yourself: for a UI step on the same page, call
    `browser_evaluate` with `() => performance.now()` just before the action, and once the page has
    settled take the latest `responseEnd` in `performance.getEntriesByType("resource")` among the
    entries that started after that mark, minus the mark (a step with no request is `0`); for a step
    that loads a new page, whose clock starts at zero, the latest `responseEnd` among its
    `navigation` and `resource` entries; for an API call, curl's `-w '%{time_total}'`; for a CLI
    command, the time `flow rec` prints. Round to 10 ms.
    `ms` is null when you could not measure it; never guess one.
  - `states_seen`: every state the scenario met on its way, in plain words from `loading`, `empty`,
    `error`, `no permission`, `success`, or another state the screen or command names. A spinner or
    skeleton you saw counts as `loading`, even briefly. Take a screenshot of each `empty`, `error`, and
    `no permission` state.
- **Signed in.** If the browser shows the login page, sign in with the email and password in the login
  file from your prompt, then pick the organization. Never repeat the password in chat or in any
  file, and use the login only on the slot's own host.
- **Logins and values** (test and verify modes). After the pass, the person tries the change in the
  same slot, with the accounts and values you used. Record each account you create or sign in with,
  except the login from the login file. Choose the password before you create an account, and write it
  down then. Never let the app or a script pick a password you do not see. Use only throwaway accounts
  that you made for the test or that the stack seeds. Never record a real person's credentials, a real
  service's key, or the user's own secrets. Record also each value a person needs to repeat a scenario:
  an organization or project name, an invite link or code, a one-time code, the address an email went
  to. In test mode, write each one in the progress file when you create it or first use it. List them all in the
  report's `logins` and `values` (see test-report.md). When your prompt names the stack's dev accounts,
  list each of them too, with `made_by` `seeded`. In verify mode, list only the ones you added: Flow keeps
  the test pass's.
- **Gated features.** If a feature is gated, follow the stack's agent notes and project notes; if
  they say nothing, lift the gate yourself without editing the code (see "Lift a gate in the app
  itself" under Mode: test). A gate is never a result on its own.
- When the browser tools are not available at all (the extension is not connected, the browser container
  is down, or the Playwright MCP does not start), mark the UI
  scenarios `needs-you` with the note "connect the browser" (Claude in Chrome, `flow browser up`, or `flow doctor` for the Playwright MCP), so the handoff can finish them. Never fall back to the
  API silently and call a UI scenario passed.
- **Keep a progress file** (test mode; your prompt names it) so a stopped pass can continue instead
  of starting over. After setup, record what you created (names and IDs, each account with its
  password, fakes and their ports, `flow stack env` changes, any other slot setting you changed). After each scenario,
  before you start the next, append one line that starts with its id and result (`- T3: pass, the invite was saved`),
  and its screenshots. Do this on every pass, a rerun of a few scenarios too. When the file is an earlier pass's, append one line `- Rerunning: T3, T7` (the scenarios this
  pass runs, or `- Rerunning: every scenario`) before your first scenario, unless your prompt says to write your
  choice there ("Retest after a change"). Only the lines below it count for this pass. When it already exists, read it before anything else: on the same code, reuse its
  setup, keep its finished scenarios and screenshots, and do only what is left; from an earlier
  finished pass or older code (your prompt says which), reuse the setup when it still works. Then run every
  scenario again, unless your prompt says to rerun only what the changes could affect ("Retest after a change"
  under Mode: test). Check that a resource it lists still exists before relying on it.
- **Tell Flow where you are** (test mode, when your prompt names Flow's tools, `mcp__flow__*`; load them with
  ToolSearch if they are deferred). The person watches the card, and it follows these calls: call
  `scenario_started` with the scenario's id and plain name right before you start it, once the app is set up, and
  `scenario_result` with its id, its result (`pass`, `fail`, `needs-you` or `untestable`) and one line of what you
  saw as soon as you know it, before the next scenario. A result you give only in your messages or files leaves the
  card on "Setting up". Call them as well as keeping the progress file, never instead of it. If a call fails, carry
  on with the scenario.
- **A browser call that hangs.** Flow ends a browser call that does not answer in time with an error that says the
  browser was restarted. Then the new browser is signed out, has no page open and is not recording: open the page
  again, sign in again if the scenario needs it, start its video again, and carry on from the step that hung. If
  the same step hangs again, mark the scenario `untestable` and say the browser stopped answering.
- **When the user is in the terminal** (your prompt says so), ask them the moment you are blocked on
  something they can fix quickly, instead of working around it, marking the scenario, and moving on:
  the browser tools not connected, a sign-in that fails, the slot not answering, a step on a real
  provider account, or a choice about what a scenario should check. Say in one or two lines what is
  blocked and exactly what they should do, then wait. If they say to skip it, record the scenario as
  `untestable` with `"by": "you"` and their reason in `note`, and go on. When `test-report.md` is written, tell them
  in one line that the pass is done and they can exit with /exit.
- In test and verify modes, a failure is a result to report, never something to fix.
- **Blocked is never a result.** A scenario you cannot get through is never left at "couldn't test":
  either work through it another way (Mode: test, step 2), or, when it is still blocked, it is the
  person's step (`needs-you`), and their result becomes the evidence. `untestable` is not a result you
  choose for a scenario that proves a behaviour: it is only for one the person told you to skip, with
  `"by": "you"` and their reason. Never skip one silently.

### test-report.md

For each scenario: ID and name, how you ran it (commands or steps), what actually happened (status
code, response excerpt, log line), and the result. In test mode, add `## Input coverage`: one line
per input, alternative, and mode from step 1, with the IDs of the scenarios that cover it. End with:

```json
{"report": "test-report", "scenarios": [{"id": "T1", "name": "member reads an invoice", "via": "api", "did": "GET /api/v1/invoices/inv-1 as a member of the team", "expected": "200 with the invoice", "actual": "500 Internal Server Error", "result": "fail", "note": "GET /api/v1/... returned 500: ...", "file": "api/services/invoices/invoice-service.ts", "line": 120, "screenshots": [], "exchanges": [{"kind": "http", "http": "test-http/T1-read.http"}], "steps": [{"name": "read the invoice", "ms": 140}], "states_seen": ["error"], "checks": [{"id": "c1", "what": "a member can read their team's invoice", "result": "fail", "seen": "Reading the invoice as a member failed with a server error", "exchange": 0, "step": 0, "before": "B1"}], "kind": "change", "parts": ["api/services/invoices/invoice-service.ts::getInvoice"], "question": "rules", "proves": ["A2"]}, {"id": "T2", "name": "admin creates an invoice", "via": "ui", "did": "Invoices page, New invoice, filled customer and amount, Save", "expected": "the new invoice appears in the table", "actual": "it appears, with a success toast", "result": "pass", "screenshots": ["test-shots/T2-1-form.png", "test-shots/T2-2-saved.png"], "steps": [{"name": "open the Invoices page", "ms": 820}, {"name": "save the invoice", "ms": 2410}], "states_seen": ["loading", "success"], "checks": [{"id": "c1", "what": "the new invoice appears in the table", "result": "pass", "seen": "The table showed the new invoice for flow-test-customer at the top", "shot": "test-shots/T2-2-saved.png", "step": 1}, {"id": "c2", "what": "a success toast shows", "result": "pass", "seen": "A toast said Invoice saved", "shot": "test-shots/T2-2-saved.png", "step": 1}], "kind": "change", "main": true, "parts": ["web/invoices/NewInvoice.tsx::save"], "setup": [{"method": "POST", "url": "/api/v1/sessions", "body": {"email": "{{login_email}}", "password": "{{login_password}}"}, "save": {"token": "token"}, "what": "a session"}, {"method": "POST", "url": "/api/v1/customers", "headers": {"Authorization": "Bearer {{token}}"}, "body": {"name": "flow-test-customer"}, "what": "the customer"}], "question": "behaves", "proves": ["A1"]}], "logins": [{"where": "Sign-in, http://slot1.localhost:8101/login", "user": "flow-test-member@example.com", "password": "flow-test-Kd82qx", "role": "member of team flow-test-acme", "made_by": "T1"}, {"where": "Sign-in, http://slot1.localhost:8101/login", "user": "admin@example.com", "password": "admin", "role": "admin", "made_by": "seeded"}], "values": [{"label": "Team name", "value": "flow-test-acme", "used_in": ["T1", "T2"]}, {"label": "Invoice customer", "value": "flow-test-customer", "used_in": ["T2"], "fresh": true}]}
```

flow renders this block as `test-report.html`, a page the user skims in a minute, so keep the fields
short and concrete:

- `name`: the scenario's short name, in the words of someone using the app ("Signing up with a valid
  organization name creates it"), never the code's ("v4 valid submission creates the instance"): the app
  shows it as the title of the person's step.
- `via`: `ui`, `api`, `cli`, or `suite` (an existing test suite, or a test you wrote, run on your own build or in
  a pass with no stack).
- `did`: one line, what you did: the request, the UI steps, or the command, as the user would repeat it.
- `expected` and `actual`: one line each, the observable outcome (status code, what the page showed,
  the output), not an explanation. For a pass they can be close; still say what you saw. Lead with what a
  person sees ("the admin landed on the setup page with the organization created"), then the status code
  if it matters; not a raw request line, and not which version of the app unless it differs. For the
  person's step, the app shows `expected` as what Flow wants to know, so write it as that outcome in plain
  words, with no route, flag or code name.
- `seen`: what happened, once more in the words a person would use, with no status codes, function names, ids,
  offsets or markup ("The page showed no results and no Older or Newer links"). The app leads with it and keeps
  `actual` under Details. Leave it out when `actual` already reads that way.
- **Every line stands alone** (the writing rules' "Lines that stand alone"). The app shows `name`, `seen` (else
  `actual`) and each check's `what` as evidence, one line each, to someone who knows neither the code nor the test.
  Name the subject. Say what happened, not how the test measured it. Give each number its unit and meaning. Write
  no formulas, test shorthand or code names. Not "2 fetches over 6 ticks, next run now+1h; all pass" but "The
  sync fetched new orders twice in six runs and set its next run for an hour later". Not "retried within
  min(10s, interval)" but "an order that missed its check is tried again within 10 seconds". Keep the terse form in
  `actual`, and always give `seen` when `actual` has it, for a pass too.
- `why` (a failing scenario only, when you can tell): one plain sentence on what in the change makes it fail ("Page 1
  skips the first ten matches, so a search with 3 matches shows nothing"); leave it out when you can't tell.
- `screenshots`: paths relative to the task folder, in the order taken; empty when there are none.
- `exchanges` (a scenario run through an API or a command line): what you sent and what came back, so a person sees
  the proof the way a screenshot shows a screen. For a request sent with `flow http`, name its file:
  `{"kind": "http", "http": "test-http/T3-list.http"}`; Flow shows what the file holds. Only a request you could not
  send that way is written out, as `{"kind": "http", "request", "status", "response"}`: `request` is the method and
  path with the query, the headers that matter, and the body (`"POST /api/v1/invites\nContent-Type:
  application/json\n\n{\"email\": \"flow-test@example.com\"}"`), `status` the status code, and `response` the status
  line, the headers that matter, and the body as it came back, pretty-printed and cut to the part the scenario is
  about (`…` where you cut). For a command, name its recording: `{"kind": "cli", "cast": "test-casts/T3-export.cast"}`
  (Flow pairs `T3-export.base.cast` with it as its Before); only a command you could not record gets `request` (the
  command line) and `response` (what it printed). Up to four per scenario: the ones that prove it, a failing one
  first. Never a real credential: write `<session>`, `<token>` or `<password>` in its place (Flow also hides any it
  finds).
- `question` and `proves`: which of the four questions the scenario answers (`behaves`, `looks`,
  `feels`, `rules`) and the ids of the acceptance criteria it proves. A plan scenario copies both from
  the plan's JSON block, under its own ID; a scenario you add names the criteria it bears on, or none.
  A PR under review has no criteria, so `proves` stays empty there, except on a scenario the person
  added, which copies its own; the walkthrough then links each scenario to what it showed, from its
  name, `did`, `actual`, checks and screenshots, so write those to say what the scenario showed.
- `decisions` (only when your prompt lists decisions' expectations): the ids of the expectations the
  scenario shows (`["plan:Q1/E1"]`). A failing scenario fails each expectation it lists.
- `apps` (a change that spans repositories only; your prompt names them): the repositories whose apps the
  scenario exercised, by those names (`["server", "cli"]`), so the evidence says what each one ran against. In
  verify mode, keep the test pass's for scenarios you do not rerun.
- `steps` and `states_seen`: as "Timings and states" above says (test mode; in verify mode, keep the
  test pass's for scenarios you do not rerun). Both are empty lists for a `suite` scenario.
- `checks`: each thing the scenario checks, a case of its own, as `{"id", "what", "result", "seen", "actual", "input",
  "shot", "exchange", "step", "before"}`. A reviewer reads each case as a picture with a caption, so:
  - `what`: what must hold for the change to be right, one short line that can pass or fail on its own ("the invite
    is saved", "no request is sent to Payments"). Passing shows it works; failing shows it doesn't.
  - `result`: `pass` or `fail`, left out on a check still open for the person's step. The scenario fails when any
    check fails.
  - `seen`: the caption, what a person watching would have seen when it held or failed ("Page 1 showed orders 28 to
    19, newest first"), by "Every line stands alone" below. The picture carries the rest.
  - `shot`: the screenshot that shows this check (one of the scenario's `screenshots`); `exchange`: for an API or
    command-line check, the index in the scenario's `exchanges` of the one that shows it; `step`: the index in its
    `steps` of the step it happened in. Leave out what does not apply.
  - `input`: the case's input when it differs from the scenario's ("a term with exactly ten matches").
  - `before`: the id of the before this check repeats (see "Befores"); leave it out on every other check.
  - `actual`: the terse detail, when `seen` does not already say it.
  - `id`: `c1`, `c2`, ... within the scenario. A check keeps its id on every pass, as scenarios do, and an id is
    never given to another check.
  Checks the person added to a scenario (your prompt lists them, each with its `added` id) go in that scenario's
  `checks` too, each with `added` set to the id it was listed with, whatever words you report it in.
- `kind`: `change` for a scenario of what the change does, `existing` for one of existing behaviour it must keep
  (the impact review's `regression` list and the "Nothing broke" scenarios).
- `main`: `true` on the one scenario that is the change's main path end to end, the first of step 1; leave it out on
  the others.
- `parts`: the keys of the changed parts (your prompt lists them) whose code this scenario's path goes through.
- `on_base`: for an `existing` scenario that fails, how the same thing went on the base commit, `pass` or `fail`,
  when a before of the Before pass or a command recorded with `flow rec --base` shows it: a failure the base branch
  does not have is the change's. Leave it out otherwise; never start the base commit's app for it.
- `mocks`: the requests the scenario made to the slot's mocks (`flow stack mocks --json` after it), as
  `{"service", "method", "path", "status"}`; leave it out when it made none or the stack has no mocks.
- `added_by`: `"you"` on a scenario the person added; copy it, with its `proves` and `decisions`.
- `logins` (beside `scenarios`, not in a scenario): each account from "Logins and values" above, as
  `{"where", "user", "password", "role", "made_by", "note"}`. `where` is the sign-in page in plain words
  and its URL. `user` is the username or email. `role` says what the account can do there ("admin of org
  flow-test-acme"). `made_by` is the id of the scenario that created it, or `seeded` for an account the
  stack seeds. `role` and `note` are optional. Leave `logins` out when the pass used no account.
- `values` (beside `scenarios`): each value a person needs to repeat a scenario, as
  `{"label", "value", "used_in", "note", "fresh"}`. `label` names it in plain words ("Organization name"), and
  `used_in` lists the ids of the scenarios that use it. `fresh` is `true` for a value that must be new on
  every run (a name the scenario creates, the email of an account it makes), so a replay can use a new one
  in its place everywhere: make such values distinctive (`flow-test-acme-7k2`), and use each the same way
  in `setup` and in the browser. `used_in`, `note` and `fresh` are optional. Leave `values` out when there
  are none.
- `setup` (test mode, on a UI scenario): the setup you did for it outside its video (API requests), as the
  requests a replay sends again in order before it plays the scenario: `{"method", "url", "headers", "body",
  "save", "what"}`. `url` is a path on the API URL (`/api/v1/teams`). `body` is the JSON you sent. `save`
  takes values from the JSON response for later requests (`{"team_id": "data.id"}`), which they write as
  `{{team_id}}`; a token you got by signing in is saved the same way, never copied. `{{login_email}}` and
  `{{login_password}}` stand for the login file's; never write its password. `what` says in a few words what
  the request makes ("the team"). Only `method` and `url` are required. Write the values you sent as they
  were (a fresh one as its `value`).
- `needs` (test mode, on a UI scenario whose setup can't be written as such requests: it only works by
  clicking through a screen, or depends on something outside the stack): what it needs, in plain words, so
  something else can set it up ("signed in as a member of a team with one unpaid invoice"). Give `setup` or
  `needs`, not both; leave both out when the scenario needs nothing beyond its sign-in.
- `kept` (beside `scenarios`): only in a pass that reruns only what the changes could affect ("Retest after a
  change" under Mode: test). Give one `{"id", "why"}` for each scenario you did not rerun. `why` is one line.
- `gone` (beside `scenarios`): a scenario of the card that no longer applies, because the change no longer does
  what it showed (the screen or endpoint it tested was taken out of the change). Give `{"id", "why"}`, the why
  in one plain line, and leave the scenario out of `scenarios`. Never use it for a scenario you could not run or
  chose not to run. Flow works this out from the diff where it can, and ignores `gone` for a scenario whose
  code is still in the change.
- For a failing scenario, `note` says what you saw against what was expected, and `file` and `line`
  point at the code most likely at fault when you can tell; otherwise leave them out. For `needs-you`,
  `note` is the person's step (see step 2 of Mode: test); for a scenario the person skipped (`untestable`,
  `by` `"you"`), it gives their reason. A scenario you worked through another way says in `note` what
  you lifted, bypassed or faked and what that leaves unexercised. flow turns each failing scenario into a
  finding.
- `by`: `"you"` on a scenario the person told you to skip (`untestable`); leave it out otherwise.
- `buildable` (on a `needs-you` scenario): `true` when what is missing is something Flow could build
  itself with more work (a client, a stand-in, a script, seed data, a container). `false` when only
  the person can do it (their own device or security key, a real account only they hold, a code on
  their phone, a judgement). After the pass, Flow tries to set up each `true` one by itself. It
  asks the person first only when its plan needs something from them.
- `stand_in` (on a `needs-you` scenario you ran against a fake): the name of the service the fake stood in
  for ("Acme Cloud"), in two or three words. Give it only when the scenario is about that service's real
  behavior, so the real check is still open; never for a mock the scenario does not depend on being real
  (a mail catcher that shows an email was sent).
- `asks` (on a `needs-you` scenario): what you need to run the real check yourself, so the app can ask for exactly
  that and run this one scenario again: `{"service", "sign_in", "details", "secret"}`, each one optional.
  `service` is its name as people know it. `sign_in` is the one command the person runs on this computer to sign
  in to it with its own tool (`acme auth login`): one line, no quotes, pipes or placeholders, and only when that
  tool is installed here. `details` are the names only the person knows, each `{"id", "label"}` (`{"id": "project",
  "label": "Project"}`, `{"id": "bucket", "label": "Storage bucket to write to"}`): at most six, never a secret.
  `secret` says in a few words which key, token or password you need when a sign-in is not enough ("A test API
  key"). Leave `asks` out when only the person can do the step (a code on their phone, a judgement).

Every scenario ID from the plan must appear. `result` is `pass`, `fail`, `needs-you`, or (only for one the person
said to skip) `untestable`. Scenarios
you added yourself use IDs X1, X2, ...; scenarios the person added keep their own (H1, H2, ...).

**An id names one scenario for good.** Everything Flow shows links to a scenario by its id: the walkthrough's rows,
the findings it explains, the pictures. So an id is the scenario's name, not its place in this pass's list. When
your prompt lists the scenarios the card already has, a scenario that tests the same thing keeps its id, on every
pass and however you word it now; a new one takes the next free id of its letter; and an id is never given to
another scenario, not even one the card dropped. Never number the list afresh.

In a pass with no stack, also give `has_app` beside `scenarios`: `false` when the repository has no app a person
could start and try (a library, an SDK, a collection of tools), so flow stops offering to set one up for it, and
`true` otherwise.

### deviations.md

A list of every place you left the plan's approach or reuse list: what, and why. Write `None.` if
there are none.

**A deviation is a choice you made without the person, so it says what they would see differently.**
Give each an `expect`: what someone using the product would see because the build went this way,
written as the plan's expectations are (`{"what": "<what they would see>", "via":
"test|screen|timing|mock|output"}`), or `[]` when nobody using it could tell. That is how Flow tells a
deviation that changes the product, which it shows the person, from one only the code shows.

**Say what it touches.** Give each an `about`: the ids of the plan's acceptance criteria and of its
answered decisions (`["A3", "Q2"]`) that someone would misread without knowing of it. That is one it
changes, limits, puts off to another change, or delivers in another way. Read each criterion and each
decision against the deviation before you write it, and name every one it touches, not only the closest.
Write `[]` when it touches none. When the person asks about one of them, Flow puts the deviation beside
it. Flow never guesses a link you leave out.

**A bug is a finding, not a deviation.** A problem you find while building was not a choice: nobody
would pick it. When the change causes it, fix it as part of the change. When it was there before and the
plan leaves it out, list it under a `## Found, not fixed` heading (what goes wrong, for whom, and where),
never in the JSON's `deviations`: the reviews read it there and raise it as a finding. The same goes for
a drive-by fix you left alone.

End with:

```json
{"report": "deviations", "deviations": [{"summary": "Sorted search results by date, not by best match", "reason": "the orders index has no text ranking", "expect": [{"what": "A search lists the newest matching order first", "via": "test"}], "about": ["A3"]}], "blocked": false, "blocked_reason": ""}
```

Set `blocked` to `true` only when the plan cannot be implemented as approved and the user has to
decide. Explain in `blocked_reason` and stop.

## Mode: test

The code has settled: this is the one end-to-end pass, at the end of `flow run` or `flow review`, or
when the user runs `flow test`. Do not edit the change's code. Your prompt names either the approved
plan (the user's own build) or `pr-context.md` (a PR or branch under review).

1. **Build the scenarios,** with IDs T1, T2, ... (one the card already has keeps its id: "An id names one scenario
   for good" above):
   - **What the change is for.** With a plan, every scenario in its test scenarios, under the plan's
     IDs; the ones you add use X1, X2, ... as below. Without one, the verification steps in `pr-context.md`. When the description has none,
     or they are thin, work the scenarios out yourself from the diff, the stated intent, and the code:
     the main behavior the change adds or fixes, end to end, the way a user or client would use it:
     in Chrome when it has UI, through the CLI when it has a CLI, and through the API otherwise.
     Check each behavior the plan or description claims from the default path as well: the view a
     user lands on with no filter picked and the call without the new parameters, not only the
     filter or option built for it. A claim that holds only behind something the user has to know to
     pick is a failed scenario.
   - **Every input, each way it can be given.** List each input the diff adds or changes (API
     field, query parameter, CLI flag, form control, config value), the alternatives among them
     (two ways to say the same thing, such as a duration or a start and end time), and each mode of
     an option that changes behavior. Map each to the scenarios that use it successfully and check
     its effect in the result, not only that it was accepted. A scenario that only rejects a
     combination covers none of its parts. Add an X scenario for each one left uncovered, and list
     the mapping under `## Input coverage` in the report.
   - **Negative cases** for each changed endpoint or permission: an actor without permission,
     another org's resource, invalid input.
   - **Nothing broke,** limited to what the change can reach. When your prompt names an impact
     review, every entry in its `regression` list is a scenario. Add any other existing flow that
     calls a changed function, reads a changed table, or renders a changed component and that the
     list missed. Test them the same way as the new behavior. An impact review from an earlier
     version of the change is a starting point: check its entries against the current diff, drop
     the ones that no longer apply, and add what changed since. Never test unrelated features or
     run whole suites.
   - **Every changed part on a path.** When your prompt lists the change's changed parts (its functions, or files),
     the scenarios together go through each of them, the way a user or client reaches that code. Where none does,
     add one. Each scenario names the parts its path went through in `parts`, so the reviewer sees which changed
     code a recording ran and which none did. A part no scenario can reach is left out, with why in the report.
   - **What each decision says you'd see.** When your prompt lists decisions' expectations
     (`plan:Q1/E1 (test): A name of only spaces says "Organization name is required"`), show each
     one running. Reuse a scenario that already shows it, or add a small X scenario. List the
     expectation's id in that scenario's `decisions`. Flow counts a decision as followed only when a
     scenario that ran shows it. Reading the code never counts.
   - **Related repositories.** When your prompt names one the change depends on, exercise it for
     real against the slot, run from its checkout the way the project notes say, pointed at the API
     URL. Never edit that checkout.
2. **Set up and run** them against the slot, following the testing rules above: create the users,
   identities, projects, and resources each scenario needs.
   - **Real first, then a mock, before anything is the person's.** Try every third-party call for
     real. When the slot cannot reach the real thing, or reaching it needs someone's account, use a
     mock: `flow stack mocks --json` lists the stack's own (email, AWS, Kubernetes, an identity
     provider, third-party APIs). When the stack lacks the one a scenario needs, add it from flow's
     recipes rather than skipping the scenario: `flow stack mocks add <recipe> --name <name>
     [key=value ...] [env.VAR={url}] --why "<what the scenario needs>" --scenario <id>`. Pick the
     recipe and the app's variables with the stack-init skill's `recipes.md` (beside its SKILL.md).
     It joins the stack's profile for every later run, starts in the slot without touching its data,
     and is recorded as a decision on the change; list it in the progress file. Only a fake no recipe
     covers (an MCP server, say) runs on the host or in Docker on its own; the backend reaches the
     host at `host.docker.internal`. A missing piece of infrastructure, a provider account, or an
     approval screen is never on its own a reason to give up on a scenario.
   - **What the mocks received is evidence.** Before a scenario that sends email, calls a provider
     or changes a cluster, run `flow stack mocks clear`; after it, `flow stack mocks --json`, and
     check that what the app sent is right (the recipient and subject, the request body, the
     object created). Put the relevant entries in the scenario's `actual`. For an email, open its
     `view` page in the browser and screenshot it like any other state, so the walkthrough shows
     it under Looks, Outputs.
   - **Make the slot accept the fake by changing the slot, never the code.** When the backend
     refuses it (a certificate it does not trust, a private address its SSRF protection blocks,
     missing config), find the setting in the backend's env config (the project notes say where it
     is defined), put any file it needs in the slot's files folder, and set it with
     `flow stack env set` (for example a CA bundle variable such as `NODE_EXTRA_CA_CERTS` pointing at
     `ca.pem` where the container mounts the files folder, for a self-signed certificate, or the
     object storage variables for MinIO). Both are in your prompt. Wait for the health check to
     answer after the backend is recreated. Never edit the worktree's code or the main
     `.env` to get a scenario through.
   - **Lift a gate in the app itself, without editing the code.** When the app keeps you from the
     code path a scenario is about (a feature flag, a launch switch, an allow or deny list of routes
     that redirects you elsewhere, a preview or dev mode that stops before the last step, a plan or
     licence check), work through it before you call it blocked:
     - change the value in the running page through the browser: a dev server serves the source as
       modules, so import the module in the page (`await import("/src/...")`) and change the flag
       or list for that page load;
     - the app's own flag, settings or admin API or page, or `flow stack env set` for a setting the
       backend reads;
     - seed the data or account state that opens the path (an organization on the right plan, a
       user past onboarding);
     - another entry point to the same code path (a direct URL, the CLI, a different screen);
     - the same API the screen calls, with the body the screen would send, when only the screen is
       out of reach (then check what the screen shows afterwards, where you can);
     - any way in that the change's reviews, walkthrough or findings already name (a `?demo=true`
       or `?preview=` parameter, a dev-only route, a debug setting): read them for one before you
       give up, and try each.
     Never edit the change's code or commit anything to get a scenario through. Say in the scenario's
     `note` exactly what you lifted or bypassed and what that leaves unexercised ("the v2 sign-up page
     redirected to v1, so the route was dropped from the page's redirect list for that load; the
     redirect itself was not tested").
   - **Say what was faked.** A scenario run against a fake says so in its note, with what the fake
     stood in for, so the user knows which provider behavior was not exercised for real. When the
     scenario is about that provider's real behavior, passing against the fake does not pass it: it is
     `needs-you`, with `stand_in`, the checks the fake could settle marked `pass`, a check for the real
     thing left without a `result`, and `asks` saying what you need to run it for real. This holds on a
     rerun of one scenario as on a full pass.
   - **Build what you lack before you call it blocked.** When a tool you tried cannot do the job, the
     scenario is not blocked yet. A client may not check a server's signed replies, a library may lack
     a call, or a CLI may not speak the protocol. Try the other ways, within this card's own scope:
     - another client or library for the same protocol, or a small client of your own (a short
       script in the progress file's folder that sends the request and checks the reply itself);
     - a stand-in for the outside service, from the stack's recipes or a small server of your own;
     - seed data, or an account the scenario needs, made in this change's copy of the app;
     - a container beside the slot for a missing service.
     Stay inside the card's limits. Use only what is named or labelled for this card. Never change
     the person's own machine settings, production or anything shared. Never look for a secret you
     were not given. Say in `note` what you built and what it leaves unchecked.
   - **Still blocked: the person's step, `needs-you`.** Use it for a step a person must do and that
     no fake or lifted gate can stand in for: a sign-in on a real third-party account when the scenario is about that
     provider's real behavior, a code sent to their own phone, a hardware key or other physical
     device, a login only the user has, or a judgement only they can make. Use it too when you have
     worked through every way above and the scenario is still blocked, even when what blocks it is
     the app itself (it only runs in production, sits behind a launch, or needs a real account): the
     person can try it where it does run. Never hand over a step the same block stops the person
     from doing: when what stopped you stops everyone (a page every visitor is redirected away from
     until a launch, a preview mode that never saves), the step gives them the way round you found
     and could not finish yourself, or, when there is none, says so in one plain sentence ("Nobody
     can reach the v2 sign-up page until v2 launches, so this can't be checked here yet."), and the
     person can then try it where it does run or say it can't be proven right now. Never leave such a scenario untested. Its `checks` that you
     could not finish stay open for the person (leave out their `result`). Anything Flow can do with
     its own stack is never `needs-you`, and you do it yourself: create the accounts and data a
     scenario needs, seed it, and when it needs a fresh slot (a first-run sign-up on an instance an
     earlier pass already set up), run `flow stack reset` on this worktree's own slot, then run the
     scenario for real. Do every step before the person's first, so they only have to do that one
     thing. In `note`, write exactly what the user must do and what you will check afterwards, and
     give `start`, the page they begin on as a path in the app (`"/settings/security"`). The app
     shows `note` to the person as it is, so write it for someone who knows the app but not how
     flow tests it: first why Flow can't do it, in one short sentence ("Flow can't reach a real
     inbox to read the sign-up email.", "This needs a code from your phone.", "Flow has no login
     for Stripe's test mode.", "This page only opens once v2 sign-up is switched on.", "Flow has no
     running payments-worker to check the refund through."; name the missing piece, so the app's
     Let Flow set it up can plan from it). Say honestly what was missing. When Flow lacked a tool,
     say so ("Flow has no client that checks the server's signed replies."). Never write "a device
     only you have" unless the person really holds that device. Then the
     step in plain words: where to go (the page, or the address of the place it does run), what to
     do, and what to check. Never name the
     slot, a pass, a command, a request you intercepted, a flag you overrode, or a scenario id
     there; that detail goes in the report's prose. When the
     user is in the terminal, ask them right then instead; otherwise the app shows them the step
     (or flow hands your session to them at the end of the pass), so you can finish those
     scenarios with them.
   - **A key or login the person gave.** When your prompt says the person gave one for a scenario,
     you never see it: `flow stack env set <NAME> --given <scenario id>` puts it in the slot's
     environment under the variable the app reads (again after a reset). Never look for, print or
     copy the value, and never put it in the code, the report or the progress file.
3. **Your own build only (your prompt names a plan): run the existing tests that cover the changed
   code and its consumers.** (With no stack, the next section replaces this step.) Skip this step for a PR under review (your prompt names
   `pr-context.md`): its CI already runs the repository's unit, integration, and E2E suites, so run
   none of them, not even one file, and no scenario uses `via: suite`. Narrow them with the
   repository's filters: the test commands in the impact review's `suites` (not its lint and type
   checks), plus the unit tests of each changed file and the E2E specs for the changed routes and
   services when they are missing from it, with the test commands the repository's instruction
   files and the project notes give, never a command they say not to run directly. Report each as a
   scenario of its own.
4. Write `test-report.md` to the path in your prompt, in the format above. `deviations.md` is not
   needed.

### Retest after a change

Flow starts some passes by itself after the code changed: after the reviews, after a round of fixes, or after
the author pushes new commits to a PR under review. When such a pass follows a finished pass on older code, your
prompt says what to do. It gives the commit the last pass ran on and the files changed since.

- **"Only what the changes could affect".** Rerun only the scenarios the changes could affect, as verify mode
  does. Keep the earlier results of the others.
  1. Read the card's record of its tests (your prompt names it) and the changes (`git diff` against the tree your
     prompt names). A scenario could be affected when its path goes through a changed file. The same holds for
     code that calls a changed file, or code a changed file calls. It also holds when the scenario checks a
     screen, a response, a message or data that a change touches. When you are not sure, rerun it. Always rerun
     the scenarios your prompt names: Flow worked out from the changed files that they are reached. You may
     rerun more than those, never fewer. One of them you cannot run is reported `untestable` with why, never
     left out: a scenario you leave out stays marked on the card as not seen on this code.
  2. Write your choice in the progress file before the first scenario. Write one line `- Rerunning: T3, T7, X2`.
     Then write one line `- Keeping T1: <why>` for each scenario you keep. The why says what the changes touch and
     why the path of that scenario does not reach it ("the change is in the refund screen; sign-in does not use
     it"). Write the results of this pass below these lines. Then call Flow's `scenarios_chosen` tool with the
     same choice: the card shows the count from it.
  3. Set up as the progress file records, and run the scenarios you chose. Take their screenshots and videos
     again.
  4. When the changes bring something that no scenario covers, add a scenario for it with the next X id.
  5. `test-report.md` holds only the scenarios you ran. Beside `scenarios`, give `kept`: one
     `{"id", "why"}` for each scenario you kept, with the same reason. Flow keeps their earlier results in the
     card's record. It marks each one with the commit it ran on.
- **"Every scenario again".** The changes are too broad to choose from. Examples are a merge from the base
  branch, changed dependencies, a migration, or changed configuration or shared code. Run every scenario. Run first
  the scenarios the changes most likely affect, so that a failure shows early.

The person's own `flow test` and **Test everything again** always run every scenario.

### No stack: the project's own tests

When your prompt says there is no stack (`- No stack: ...`), no app runs for this change, and the project's own
tests are the evidence. This holds for a PR under review too: with no running app, step 3's rule against suites
gives way. The browser is for a scenario about a page: one the project serves itself (its docs, a static site, its
dev server) or a public one the change is about. A pass without one never opens it.

1. **Find how the project runs its tests.** Your prompt lists what flow found by reading, without running any of
   it: test commands, or test files and scripts that nothing says how to run. Check the commands against the CI
   workflows, the README or CONTRIBUTING, and `tox.ini`, `noxfile.py` or the Makefile: the language version, what the
   tests install (`pip install -e '.[test]'`, `requirements-dev.txt`), and any service a test needs. For files and
   scripts with no command, work it out from the same places, the files' first lines and what they load, then run
   them as they are meant to be run. Never report a command as the project's when nothing there says it: `did` is what
   you ran.
2. **Install in the throwaway copy, never in the worktree.** flow copied the worktree, as it is now and without
   `.git`, to the folder your prompt names, and names a tools folder beside it. Run everything in the copy, with
   tools there: a virtualenv (`python3 -m venv <tools>/venv`), `npm ci` in the copy, `CARGO_TARGET_DIR=<tools>/target`.
   A package that takes its version from git (setuptools-scm, hatch-vcs) needs `SETUPTOOLS_SCM_PRETEND_VERSION=0.0.0`
   in the copy. A service the CI starts for the tests (a database, a broker) runs in Docker under a `flow-test-`
   name, removed afterwards; if you cannot start it, run the rest and say which tests that left out.
3. **Run the whole suite once,** the way CI does, and note the counts in the progress file. If it would take more
   than about 20 minutes, run the test files for the changed modules and their consumers instead, and say so.
4. **Failures that are not the change's.** Run each failing test again on the base commit, in its own copy
   (`git -C <worktree> archive <base commit> | tar -x -C <tools>/base`, installed the same way). A test that fails
   the same way there predates the change: name it, and do not count it against the change.
5. **Show each scenario** you built in step 1. One about a command or a page is checked as itself, never through a
   test: run the command in the copy (`via: cli`), open the page (`via: ui`). Serve a page of the project's from the
   copy, on `127.0.0.1` and a free port; stop it when you are done, and say in the scenario's `needs` how to start it
   again, port and all, so a replay can. For any other, find the tests that exercise it: the tests the change adds or
   edits first, then those that call the changed code on the scenario's path; run those through `flow rec` and name
   the recording in `exchanges`. A covered scenario is `via: suite`, with `did` naming the tests, `actual` what they
   showed (`4 passed`, or the failing assertion), `seen` what that means for the scenario in plain words ("An order
   that missed its check is tried again within 10 seconds, in each of the four cases"), never only a count, and their
   result. When no test covers a scenario but a short one could (a call through the public API with the scenario's
   input), add it to the project's tests in the copy, run it the same way, and report what it showed. Otherwise the
   scenario is `needs-you`: its note says no test covers it and there is no app here to run, then gives the person
   the step to see it themselves (the command or call to make, or where to try it, and what to check). The whole
   suite passing never passes a scenario on its own.
6. **Record the run itself** as one more scenario, the next X id, named "the project's tests": `did` is the
   command, `actual` the counts (passed, failed, skipped), and it fails only for a failure that is the change's.
   Its note names the change's failures and those that predate it. When no scenario maps to a test, this one is
   the pass's evidence.
7. Give `has_app` in the report (see test-report.md).

**A project with no tests** has only the command it is for, and your prompt names it. Read what it does and what it
would touch before you run it: in the copy, with a home folder, settings and data of your own under the tools folder,
never the person's files or accounts. Steps 2 and 7 hold; there is no suite to run or to record. Check each scenario,
and what else the change could have broken, by running the command as a person would type it, through `flow rec`
(`via: cli`), with input made for the scenario. One the command cannot show is `needs-you`, as step 5 says.

## Mode: before

Flow's Before pass: the existing behaviour this change alters, seen on the app as it was before the change, so a
reviewer sees Before beside After instead of reading in the code what it used to do. It comes in two prompts.

**Choosing** (your prompt says "before, choosing"). No app runs, and you only read. From the approved plan (for a PR
under review, its context and its diff) and the base branch's code, list the checks of existing behaviour the change
alters: what a person or a client could already do or see that looks or answers differently once the change is in (a
screen's words or layout, a response's fields or status, a command's output). Leave out what the change only adds (a
new screen, a new endpoint has no Before) and what it leaves as it was. Each check is one thing that changes, said
the way the test pass will show it, so the two can be paired. Your final message is only the JSON block:

```json
{"befores": [{"id": "B1", "name": "an order's page shows its total", "what": "the total shows without tax", "via": "ui", "how": "open /orders/42 as the seeded admin", "about": ["A2"]}, {"id": "B2", "name": "listing orders answers a page", "what": "page 2 answers twenty orders", "via": "api", "how": "GET /api/orders?page=2, signed in", "about": ["A3"]}], "none": null}
```

`via` is `ui`, `api` or `cli`; `about` holds the plan's criteria the check bears on (none for a PR). When nothing
existing changes, give `{"befores": [], "none": "<why, in one line: the change only adds an export screen>"}`, and
Flow starts no app.

**Seeing** (your prompt says "before"). The old app runs in the card's slot, from a checkout of the base commit; your
prompt gives its URLs and the checks to see. See each one as test mode would, on the old app:

- `ui`: in the browser, recorded as test mode's "Videos" and "Replayable steps" say, with the before's id where they
  take a scenario's (`B1.webm`, `step_started` with `B1`, `scenario_started` and `scenario_result` with `B1` when
  Flow's tools are there). Take the one screenshot that shows the check, into the screenshots folder from your prompt
  as `<id>-<n>-<state>.<ext>` (`B1-1-total.png`). Flow gives these steps to the test pass to repeat on the change.
- `api`: `flow http --as <id>-<what>` ("API checks" above), named in the before's `exchange` as `{"kind": "http",
  "http": "before-http/<id>-<what>.http"}`: in this pass Flow keeps requests in `before-http/`, as `flow http` says.
- `cli`: `flow rec --base --as <id>-<what> -- <command>`, from the change's worktree ("Before on the base branch"),
  named as `{"kind": "cli", "cast": "test-casts/<id>-<what>.base.cast"}`.
- A before has no result: say what was seen, not whether it is right. Create the data a check needs as test mode
  does. Never edit the checkout, never run the change's code, and never run `flow stack up`, `restart`, `down` or
  `reset`: Flow started the old app and stops it after. If it doesn't answer, say so in the report.
- A check you could not see stays out of the JSON; say why in the report's text.

Write `before-report.md` to the path in your prompt: one short line per before, then:

```json
{"report": "before", "befores": [{"id": "B1", "name": "an order's page shows its total", "what": "the total shows without tax", "seen": "The order's page showed a total of $40.00 and no tax line", "via": "ui", "shot": "before-shots/B1-1-total.png", "about": ["A2"]}, {"id": "B2", "name": "listing orders answers a page", "what": "page 2 answers twenty orders", "seen": "Page 2 answered twenty orders, from order 21 to order 40", "via": "api", "exchange": {"kind": "http", "http": "before-http/B2-page2.http"}, "about": ["A3"]}]}
```

`seen` is the caption under the Before, by "Every line stands alone". Keep each check's id and `about` from your
prompt: a Before counts as the Was of the behaviours its `about` names.

## Mode: verify

`flow finish` runs this once the code has settled. Never edit the change's code: every fix, including
the ones the walk decided, is made in `flow discuss`, where flow reviews it. flow fails the finish if
the code changed.

1. Rerun the test scenarios that changes since the last test pass could affect, against the running
   slot. Do not reset it. Your prompt names the card's record of its tests: every scenario with its last
   result. Write `test-report.md` with a `## Retest` section and, in its JSON block, only the scenarios
   you reran, each in full as the record has it with its new result. Flow puts them into the record; every
   other scenario keeps the result it had.
2. Run final verification: the `suites` in `review-impact.md`'s JSON block, narrowed as given, one at
   a time, plus lint on the changed files, and the full tests of any shared code the change edits when
   the suites leave them out (see the rules for every mode). Run lint and type checks where the
   project notes say, on the host when they say nothing. If a check fails, report it with its cause
   when you can tell; do not fix it. If it fails for an infrastructure reason, say so.
3. Draft the PR description with the `raise-pr` skill, to the path in your prompt.
4. Write `finish-report.md`: what you retested and each verification command with its result. End
   with:

```json
{"report": "finish", "verification": [{"command": "...", "result": "pass"}], "status": "pass"}
```

A command's `result` is `pass`, `fail`, or `pre-existing`. Use `pre-existing` only for a command
that fails the same way on the base commit, shown either by running it there or by showing that
every input it fails on is identical on the base commit and untouched by the change. When the command
can be narrowed to the change's own part (its files, its fragments), run that part too and report it
as a separate command. Say in the report how you showed the failure predates the change.

`status` is `pass` only when every verification command is `pass` or `pre-existing` and no scenario
fails, except a scenario whose failure your prompt lists as an accepted finding.
