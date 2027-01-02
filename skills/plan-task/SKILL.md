---
name: plan-task
description: Turn a ticket or problem description into an approved implementation plan for the flow workflow, covering the problem statement, alternative approaches, existing code to reuse, acceptance criteria, test scenarios, and open decisions. Interactive; used by `flow plan`.
---

# Plan task

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Lines that stand alone:** the app shows each acceptance criterion, scenario name, check and expected outcome on its own, to a reviewer who has not read the code, the plan or the ticket. Write each one by the rules' "Lines that stand alone": name the subject, say what happens in plain words, explain a setting the first time, give numbers their unit and meaning ("retries within 10 seconds, not after an hour"), and use no formulas, test shorthand or code names.

**No ids in the conversation:** the ids below (A1, T1, Q1, a plan review's PLAN-1) are for plan.md and Flow's own files. The app shows none of them, so never name one to the user in a reply. Name the criterion, the scenario, the decision or the review finding in plain words, or quote a few of its words (the rules' "Ids stay in Flow's files").

You are planning with the user, not implementing. Do not change code.

## 1. Understand the problem

- Your prompt gives the task folder and one of three starting points:
  - **A ticket** (`PROJ-123` or a tracker URL): when flow could read it from a connected tracker, the
    prompt includes it and it is in `ticket.md` in the task folder; start from that. Use the tracker's
    tools when you have them for anything more (comments, linked tickets). Without `ticket.md`, fetch it
    with those tools, or ask the user to paste it.
  - **A description from the user**: there is no ticket, and that's normal. Treat the description as
    the request. Ask about anything it leaves open that changes the approach.
  - **Nothing**: ask the user what they want to build.
- Restate the problem in one or two sentences: who is affected, what happens now, what should happen.
  Most oversized changes start from a misread problem, so confirm it with the user first if anything
  is ambiguous.

## 2. Research

- Read the `CLAUDE.md` and `AGENTS.md` files for the areas involved, and any code quality guide
  they point to for the code involved.
- Search for existing code that already does part of the job: helpers, shared modules (notifications,
  background jobs), services, DAL methods, components, hooks. Record what you searched for, even when you
  found nothing.
- Find the one or two existing features most like this one as a whole (the existing payment
  provider integrations for third-party credentials, an existing multi-step setup wizard) and note how they handle the
  API shape, audit events, permissions, UI layout and components, copy, and tests. The change follows
  them unless there is a reason not to, and the reason goes in the plan.
- If the change talks to an outside system, read the specs it implements, check how a reference
  implementation (the protocol's official SDK) handles the same steps, and look up how the main real
  providers behave where the spec leaves room (identifier sizes, token types, error codes, how long
  they keep clients and tokens). Note what the plan must handle.

## 3. Approaches

Propose two or three genuinely different approaches, each in a few sentences with its tradeoffs, in
terms the user can judge without knowing the code ("register a handler on the existing notification
module" against "a new service with its own table and cron"). Recommend the simplest one that fully
meets the acceptance criteria. If only one approach is sensible, say what you considered and why you
rejected it.

Do not list the files to change. The approach and the reuse list are the plan.

## 4. Test scenarios

Concrete scenarios the implementer will run against the running app, including ones that must fail:

- the main success paths
- every input the change adds or changes (API field, query parameter, CLI flag, form control, config
  value) used in a success scenario that checks its effect in the result (the stored record, the
  response, the file written), not only that the request was accepted. When inputs are alternative
  ways to say the same thing (a duration or a start and end time, an uploaded file or pasted text, a
  generated key or one the client supplies), each alternative gets its own success scenario, and so
  does each mode of an option that changes behavior. Rejecting a combination of them is an
  invalid-input scenario and covers neither alternative.
- authorization: an actor without permission gets a 403
- tenant scoping: a resource from another org or project is never returned or modified
- invalid input: rejected with a clear 4xx
- edge cases specific to this change: empty state, limits, idempotency, duplicates
- failures of what the change depends on: an outside server that is unreachable, slow, rate limited,
  or answers with an error, and what the user sees each time
- state over time, for each record the change stores: expiry, refresh or rotation, re-entering
  credentials, pointing at a different server, and deletion

Each one says how to run it (API call or UI steps) and the expected result, with an ID: T1, T2, ...

**Group the criteria and scenarios by the four questions** every change is judged on, the same shape
the walkthrough has once it is built, so the user approves the behaviour they will later check:

- **How it behaves:** the journeys after the change, and how the parts hand work to each other.
- **How it looks:** each screen in each state (default, empty, error, no permission, after), and each
  output (email, notification, payload).
- **How it feels:** what the user waits on and sees while waiting, and how quickly and clearly it answers
  when it fails, is empty, or they lack permission.
- **Its rules:** who can do what, limits, validation and defaults, the states a thing moves through,
  invariants, and the contracts integrators build on.

State the intended answer to each in one line ("Only admins can invite; an invite expires after 7
days"), or "Unchanged" when the change does not touch it. Each criterion and scenario goes under the
one question it proves. What is refused or accepted, and the message a given input gets, is a rule (a
validation message is a rule even when it is the whole change); new or changed words on a screen with no
rule behind them are a look; how long it takes, a spinner, and whether the answer comes at once are a feel.
Write each criterion as what a person sees or can do ("A member sees Export disabled, with a tooltip
naming who can"; "a second export is refused with \"An export is already running\""), never as the status
code an API answers: the code goes in the scenario's Expected, and the walkthrough's Contract shows it.
The app lists each criterion as a row of its own, so write each as one sentence by the writing rules'
Behaviours section: who does what, and what happens, in the product's words. Put no screen, version or
role and a colon in front, and never write a message from the screen as the whole criterion; the role is
who acts, the screen is said in the sentence, and the message goes in the criterion's `copy`.

- Not "Invite dialog v2, member: No invites yet. Ask your organization admin to send one." Write "A
  member with no invites sees a message telling them to ask an admin", with the message in its `copy`.
- Not "Same screens, admin: the Invite link, no ask-an-admin line". Write "An admin sees the Invite
  link, not the message about asking an admin".

Give each criterion a `short` name of 2 to 4 words ("Export disabled for members"), different from every
other criterion's in the change: the app names its rows and chips with it. A limit on an input is one rules
criterion ("A name is 1 to 64 characters"), not one per message: the messages it shows go in that
criterion's `copy`, each with when it shows.

**Ids are stable.** Number the acceptance criteria A1, A2, ... and the scenarios T1, T2, ..., and say
which criteria each scenario proves. Flow links decisions and evidence to these ids for as long as the
change lives, so an id names the item, not its place: when you reword, regroup or reorder the plan, an
item keeps its id; a new one takes the next number never used; a dropped one's id is never reused.

## 5. Open decisions

Questions only the user can answer (product behavior, scope, defaults). **A question is something
the person could answer either way, and both answers would work.** Each comes with your recommended
answer and its `options`: the two to four real answers worth choosing between, each a few words, with
your recommended one among them, word for word the same as `recommended`. For "Should the export email
carry the file?", that is `["Only a link", "Attach files under 5 MB", "Always attach the file"]`, not
the recommendation alone and not padding such as "Other". The app shows each as a button, and the user
can always answer in their own words instead. Give each a `kind`:
- `behaviour` when the answer changes what people see or can do.
- `build` when it only changes how the code does it (which library, where a check lives).
- `process` when it is about the work, not the product: which change a run builds, what to try first,
  how the work goes. Its answer is kept as a note about the work, never as a decision about the
  product, so nothing later checks the change against it.

Give each `behaviour` or `build` question an `expect`: what someone would see, if the recommended answer
is followed, in the running app, its timings, a mock's inbox or calls, or the output. Each item is
`{"what": "<one plain sentence>", "via": "test|screen|timing|mock|output"}`. For example, "A name of only
spaces says 'Organization name is required'" (test). For "a background job instead of exporting in the
request", it is "The page answers at once, and the file arrives by email a few seconds later" (mock).
The test pass shows each one, and that is how flow knows the decision is followed.
- Write `"expect": []` for a choice nobody could see, one that is purely internal.
- When the user's answer differs from your recommendation, rewrite `expect` for the answer they chose.
- `process` questions have no `expect`.

The user answers each question from its card alone, without asking you first, so each also has, in
plain words someone who has not read the code follows, one sentence each, under 160 characters:
- `when`: when the answer starts to matter and to whom ("The first time an admin exports a list of
  more than 10,000 members").
- `outcomes`: one `{"option", "then"}` per option, `option` word for word as in `options`, and `then`
  what that answer means for the people it touches ("Large exports arrive by email a minute later").

Give each question an `about`: the ids of the acceptance criteria its answer decides or changes
(`["A3", "A5"]`). Flow shows the decision beside those behaviours, and answers what the user asks about either
from both. Name every one it shapes, and write `[]` when it shapes none. Flow never guesses a link you leave out:
when a criterion is added, dropped or rewritten, go over every question's `about` again.

flow may list what related changes decided before ("Decided on TEST-30 (2026-11-02): <question> → <answer>
because <why> [TEST-30/rec:2]"). A question one of them already answers is not open: follow that answer
and cite it where the plan relies on it ("as decided on TEST-30 [TEST-30/rec:2]"). When this change
deliberately goes another way, ask it as an open decision that names the earlier answer, and give it
`"supersedes": "<uid>"` in the JSON block so the record shows the change was on purpose.

## Write plan.md

Write `plan.md` in the task folder as soon as you have a draft, and update it after every decision.
Then go through it with the user and settle the open decisions together. When nothing is unresolved,
tell them to exit: flow then has the plan reviewed (see "Plan review" below).

~~~markdown
# Plan: <title>

**Source:** <ticket reference, or "request from the user" with their words quoted>

## Problem
<One or two sentences.>

## Approaches
### A. <name> (recommended)
<How it works, tradeoffs.>
### B. <name>
<How it works, tradeoffs.>

## Chosen approach
<Filled in once the user decides.>

## Precedent
- <existing feature> (`path/`): what this change copies from it, and where it differs and why.

## Existing code to reuse
- `path/to/file.ts` `symbolName`: what it provides and how the change uses it.

**Searched for:** <what you looked for, including searches that found nothing>

## Acceptance criteria
### How it behaves
**Intended:** <one line, or "Unchanged">
- **A1:** ...
### How it looks
**Intended:** ...
### How it feels
**Intended:** ...
### Its rules
**Intended:** ...
- **A2:** ...

## Test scenarios
### How it behaves
- **T1: <name>.** How: <API call or UI steps>. Expected: <result>. Proves: A1.
### Its rules
- **T2: <name>.** How: ... Expected: ... Proves: A2.

## Open decisions
- **Q1:** <question> Recommended: <answer>. **Decision:** <the user's answer, or "open">

## Out of scope
- ...

```json
{"plan": "plan", "intended": {"behaves": "...", "looks": "Unchanged", "feels": "...", "rules": "..."}, "acceptance_criteria": [{"id": "A1", "text": "...", "short": "...", "question": "behaves"}, {"id": "A2", "text": "A name is 1 to 64 characters", "short": "Name length", "question": "rules", "copy": [{"when": "empty", "text": "Enter a name"}, {"when": "over 64 characters", "text": "Use 64 characters or fewer"}]}], "open_decisions": [{"id": "Q1", "question": "...", "recommended": "Only a link", "options": ["Only a link", "Attach files under 5 MB"], "kind": "behaviour", "expect": [{"what": "...", "via": "test"}], "about": ["A1"], "when": "...", "outcomes": [{"option": "Only a link", "then": "..."}, {"option": "Attach files under 5 MB", "then": "..."}], "answer": null}], "test_scenarios": [{"id": "T1", "name": "...", "how": "...", "expected": "...", "question": "behaves", "proves": ["A1"]}], "plan_review_responses": []}
```
~~~

The JSON block comes last and is read by a script. `acceptance_criteria` and each scenario's `how` and
`expected` repeat the Markdown, word for word, so the app can show the intended behaviour before anything is
built. `intended` holds the four **Intended:** lines, keyed `behaves`, `looks`, `feels`, and `rules`, and each
criterion's and scenario's `question` is the heading it sits under, by the same keys. A scenario's
`proves` lists the ids of the criteria it proves, as its **Proves:** line says. A criterion's `short` and
`copy` and a decision's `options`, `kind`, `expect`, `about`, `when`, `outcomes` (and `supersedes`, when it has one)
are in the JSON only. `recommended` is your recommended answer, as in the Markdown, and appears in `options` exactly as written there. `answer` stays `null` until the user decides; `flow approve` refuses while any answer is
`null`. `plan_review_responses` mirrors the `## Plan review responses` lines (see "Plan review"), empty
until there are any. The desktop app shows decisions from this block, so keep it in step with the
Markdown. Never use em dashes.

## Plan review

When a session exits with every decision settled, flow has another model review the plan against the code and
saves the result to `plan-review.md`.

**In the desktop app** the user answers each finding with its own buttons on the Decisions tab (Change
the plan, with a line on how if they want; Keep the plan, with a reason; Ask, a thread about that one
finding). Do not walk through the findings in the chat and do not record responses yourself; answer
questions about a finding when asked, checked against the code, and say which of its buttons fits.
Once every high and medium finding has an answer, flow resumes this conversation with the answers and
asks you to revise the plan in one pass: change it for the ones answered Change (following the user's
line on how, else the review's suggestion, checked against the code), leave the kept ones as they are,
record every answer as in step 4 below, ask nothing (an answer only the user can give becomes an open
decision with your recommendation), and end with one or two plain lines on what changed. Never tell the
user to run a terminal command in the app: a finding they kept with a reason counts as answered when
the build starts.

After the change was built or discussed, the review may raise what the change already settled (a point
decided in discussion, a place the build left the plan, a decision on its record, what the built code
does). Those are never put to the user. Flow asks you, unattended, to bring the plan in line with them:
change the plan to say what was settled and nothing more (a decision stands even where the code does not
follow it yet: after the build a change in behaviour is a decision, and its fix catches the code up), and
record each as `synced` under `## Plan review responses` and in
`plan_review_responses` (`{"id": "PLAN-2", "round": 2, "outcome": "synced", "text": "As you decided in
discussion (D2): ..."}`), its text starting with where it was settled in the words your prompt gives.

**In a terminal** (`flow plan`), if the review asks for changes, flow reopens this session with that
file. Then:

1. Check each `open` finding against the code yourself before agreeing with it.
2. Go through them with the user one at a time, starting at once with the first: the finding in a
   sentence or two, what you found, and what you propose (change the plan, or keep it and why). Name
   the finding and the parts of the plan it touches in words, never by id. Then stop and wait for
   their answer; present the next finding only after this one is settled. The user decides.
3. Apply each decision to the plan as soon as it is made, before presenting the next finding. A finding
   that raises a question only the user can answer becomes an open decision until they answer it.
4. Record each finding as it is settled under `## Plan review responses`, placed just before `## Out of
   scope`, one line each: `- **PLAN-1:** changed: <what changed in the plan>` or `- **PLAN-1:** kept:
   <why the plan stays as it is>`. The review reads these in the next round, so a `kept` answer gives the
   evidence that would change its mind. Keep earlier rounds' lines. Add each one to the JSON block's
   `plan_review_responses` too, with the review round it answers (your prompt names it):
   `{"id": "PLAN-1", "round": 1, "outcome": "changed", "text": "<what changed>"}` (or `"kept"` with
   the reason). The app counts a finding as settled once its line for this round is there.
5. When every open finding is settled, say so in a line and tell the user to exit. flow reviews the
   revised plan, and repeats until the review approves; exiting without changing the plan ends the loop
   and leaves the review as it was.

`flow approve` refuses until the review approves the current plan.md, or until what it still raises is only
findings the user kept with a reason (those count as answered). In a terminal, `flow approve
--skip-plan-review` approves anyway when the user decides the remaining findings are wrong.

## Changing an approved plan

The user can reopen an approved plan (`flow plan --reopen`, or Change the plan in the app) when they go back to the
drawing board before anything is built. Once the change is built, nobody changes its plan: a change in what it does is
a decision (Change what's built, `flow change`), which Flow makes as a fix and brings the plan in line with. Reopening
a built change's plan is the rare Re-plan from scratch, when the person wants to plan it again. Your prompt then says
so, where the approved plan is kept, and whether anything is built from it. When their first message only says they want to change it, answer from plan.md
alone: two or three short lines on what the plan does now, then ask what should change. Otherwise:

1. Read the approved plan and, when the change is built, `deviations.md` and the code it touched, so you know what
   the new plan changes in practice. Your prompt says where the change is (approved, built, discussed) and lists
   what it settled since: the places the build left the plan, the points the user decided in discussion
   (`discuss-notes.md`) and the decisions on its record. That stands: never ask the user about it again, and keep
   the new plan in line with it.
2. Change only what their request changes. Keep every other criterion, scenario and answered decision exactly as it
   is, with its id and words: what already proves it still counts. A changed criterion keeps its id; a new one gets
   a new id; one that no longer holds is removed, never renumbered around.
3. Add a `## Plan changes` section just before `## Out of scope`: one line per change, saying what changed and why,
   in the user's terms ("An empty list is now an error, not 0: callers should not get a silent zero").
4. Never edit code. flow rebuilds only what the new plan changes once the user approves it, and the plan review
   runs as for any plan.
5. When the request turns out not to change the plan (it is a detail the plan already allows), say so in a line and
   change nothing: the user can keep the old plan (Cancel, in the app).
6. In the app, once the change is settled, tell them to click Done changing at the top of the chat, not to exit.

## A change across repositories

When your prompt says the change spans repositories, or you find while planning that it needs another
repository (the CLI that calls a new endpoint, an SDK that wraps it), plan both sides in this one plan:
the files and reuse in each, named `<name>:<path>` for the linked one, the contract between them, the
order to build them in, and test scenarios that exercise them together (the CLI against the slot, for
example). When the other repository is not linked yet, ask the user which worktree holds it and add
its path to the JSON block's `linked_worktrees` list; flow links it when the plan is saved.
