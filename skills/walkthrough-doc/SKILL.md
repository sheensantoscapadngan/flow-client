---
name: walkthrough-doc
description: Write the parts of a change's walkthrough page, unattended, so a reviewer can approve the change with conviction and leave real PR comments without reading the code line by line or testing it themselves - the overview with a status strip, what the user sees (every client-facing change shown as the real thing - screenshots, API contracts beside their nearest existing sibling - not described), how it works (system-level flow and data diagrams per journey, with the decisions and their alternatives), its rules (who can do what, limits, validation and defaults, state diagrams, invariants, and contract promises, each before and after with its evidence), how it feels (observed step timings, the loading, empty, error and no-permission states, and the words as shown, from the test pass), whether it can hurt the platform (every risk line answered with evidence), what is worth raising, and reference chapters for the detail; visuals first throughout. Codex then checks each part against the code, forming its own view first, and Claude revises what it flags or marks the disagreement on the page. Used by `flow doc`, `flow run`, and `flow review`.
---

# Walkthrough doc

flow builds `walkthrough.html` from parts you write one at a time. Your prompt names the part. Nobody
reads your output in a chat: it goes straight into the page. End your final message with the part's
Markdown between a line `<part>` and a line `</part>`; flow keeps only what is between them. Inside,
write only the part itself: never a note about what you read, checked, or are about to write.

**No ids.** In text a person reads, never name a finding, test scenario, behaviour or decision by its id (`T2`, `BUG-1`, `A3`, `plan:Q2`, `rec:1`) or by any other internal name (a stage, `plan.md`, a `flow` command): name it by its plain title (the writing rules' "Ids stay in Flow's files"). Ids go only in the fields that ask for one (`id`, `criteria`, `scenarios` and the like in a JSON block).

## Who reads it, and what it is for

A senior engineer who knows the codebase in general but has never worked on this product area or on
the outside services it talks to. They have to approve the change, or comment on it, and stand behind
that decision. Agents already review it line by line; this page is for what only a human can judge.

From the page alone, without opening the code or running the app, they must be able to:

- say what problem the change solves, for whom, and whether it is the right problem;
- judge everything a client sees or depends on, as a user and as an integrator, and comment on it;
- explain how it works and why it was built this way rather than another way;
- say whether it can hurt the platform, existing clients, or other products, and how badly;
- know what was verified and what they are taking on trust;
- answer a teammate's question about the change with conviction.

Every change is judged on four questions, and the page is ordered by them:

1. **How does the system behave?** The journeys, how the parts hand work to each other, and the
   proof: Under the hood (part `flows`) and the test pass.
2. **How does it look?** Every screen in every state, and every output (emails, notifications,
   payloads): the Screens and Outputs of the Contract section (part `surface`).
3. **How does it feel?** How long things take, what the user sees while waiting, when it fails, when
   it is empty and when they lack permission, and the words as shown: Feel (part `feel`).
4. **What are its rules?** What the system enforces: who can do what, limits, validation and
   defaults, the states a thing moves through, invariants, and the contracts integrators build on:
   Rules (part `rules`) beside the Contract section's contracts.

The page has two layers. **The reading** (overview, then the four questions, then Risks and Worth
raising) is what the reviewer reads, in about 5 to 7 minutes on any change: about 2,000 to 2,500
visible words in all, the rest carried by diagrams, tables, contracts, screenshots and videos. A
change with a large client surface gets more contracts and screenshots, not more prose. **The
reference** (the chapters, then Test it yourself) holds the detail behind the reading, one area at a
time, for checking a point or answering a specific question.

**The Contract, Under the hood, Rules and Feel parts end with a JSON block** after their Markdown, in
the shape their section gives. The desktop app draws contract cards, the inventory, screens, rule cards, the permission
table and the waits from it without reading the Markdown, and the HTML page shows the Markdown. Both
say the same thing: every row, rule, contract and screen in one is in the other, in the same words.
The block is the part's last thing, a fenced `json` block, valid JSON, never inside a Details block.

**Every item in a block has a stable id**, because Flow keeps a living record that links each
behaviour to the decisions that shaped it and the evidence that proves it, across rewrites and
follow-up rounds. The prefixes: journeys `J`, design choices `DC` (Under the hood); inventory rows `I`,
screens `S`, contracts `C`, rows for existing users `U`, outputs `O` (Contract); rules `R`, state
diagrams `ST` (Rules);
waits `FW`, states `FS`, words as shown `FC` (Feel); numbered from 1 (`R1`, `FW2`). An id names the
item, not its place: when you revise, trim, or update a part, the same item keeps its id, a new item
takes the next number never used in that list, and a removed item's id is never given to another.
When your prompt names an earlier walkthrough of this change, reuse the id of every item that is still
the same item there (the same rule, screen, or journey, even reworded), so the record follows it from
one version of the code to the next.

**Link each item to the plan it delivers.** On your own change, the plan's acceptance criteria have
ids (`A1`, `A2`, in its JSON block) and its test scenarios `T1`, `T2`; journeys, screens, rules,
contracts, state diagrams, and Feel's waits and states carry `criteria`, the ids of the criteria they
deliver (empty when none does, or for someone else's PR, which has no plan). Flow shows each rule,
contract and existing-users row inside the behaviour its `criteria` name. An item that names none is a
behaviour of its own when it changes something. It is shown around the change when it keeps something.

**Link each item to the tests that showed it.** Journeys, screens, contracts, existing-users rows,
outputs and words as shown also carry `scenarios`: the ids of the test report's scenarios whose run
shows the item (it went through the journey, its screenshot shows the screen or the words, its check
or exchange shows the output or the response). A rule names them under `evidence.scenarios`, a wait
or a state as its `scenario`. Leave it empty when no test met the item. Flow counts those tests as the
item's evidence, so on someone else's PR, whose test pass ran before any of these items had an id,
this is what links a test to what it showed, and Flow never writes a new test to show again what a
test already showed.

**Mark an item that states a fault.** The page describes the change as it is built, and on someone
else's PR that includes what it gets wrong ("Someone on the last full page still sees Older", "A
search for % returns every order"). Give `"fault": true` to each journey, screen, contract,
existing-users row, output or rule whose words describe something a user would call broken, rather
than what the change sets out to do. Flow never shows such an item as working, whatever test passed:
when a test saw that failure, the item goes with it; otherwise it is something read in the code, which
the person decides with the findings and the points worth raising, never as behaviour. So every item
you mark is also one of Worth raising's points (or a risk the Risks part asks the person to decide):
that point is how it reaches them. The flag says only that the words describe a defect: the item
still says plainly what happens.

**Every part has a word budget** (given in its section below), counting only what is visible: not
diagrams, code blocks, or folded `<details>` blocks. A part that runs over is wrong even when every
sentence in it is true: cut the restatement, move edge cases into a Details block, or turn prose into
a table. A reviewer who finds the page heavier than the diff stops reading it.

## The level of detail

The reading stays at whiteboard altitude: components a reviewer thinks about (the UI, the app's
API, a background job, the database, a queue, an outside service such as ExamplePay), what each one
does, in what order, where a decision or check happens, and what is stored. Technical depth is
welcome at that altitude: ordering, transactions and locking as behavior ("records the void
and cancels scheduled reminders in one transaction, before calling ExamplePay"), retries as behavior
("retries three times, then marks the invoice failed"), what is stored and when.

What stays out of the reading: which file or function does something, how a function was split up,
helper refactors, field plumbing, type changes, validation library details, error classes, and line
by line logic. If a sentence needs the code to be understood, it is at the wrong altitude. When such a
detail matters, it goes in a reference chapter's Details block or its code list.

Too detailed:

> The worker reads `providerMetadata` and throws a `BadRequestError` if parsing fails. `sendInvoice`
> was split into `$getClient`, `$getInvoice` and `$buildPayload`.

The right level:

> Before, the background job always created a new invoice at the provider. Now it can ask the
> provider to re-send the existing one instead. Before submitting, it records which payment link the
> provider currently has on the invoice, so the next step can tell the new link from the old one.

## Show, do not describe

A reviewer checks a diagram, a screenshot, a contract, or a table far faster than prose, and judges
it better. Every part leans on visuals first and uses prose only to say what to notice:

- **A flow is a diagram, and the diagram is the explanation.** Any process with more than two steps
  gets a diagram, followed by at most three one-line notes on what to notice or what the diagram
  cannot show. Never a paragraph or numbered list that walks through the diagram again.
- **A change to a flow is two diagrams.** When an existing flow changes, show **Before:** and
  **Now:** as two small diagrams, one after the other, and mark what is new in the Now diagram (see
  "Diagrams").
- **New statuses are a state diagram; changed conditions are a table.** A change that adds statuses
  or lifecycle states gets a `stateDiagram-v2`. When the statuses stay the same and only when or why a
  request moves between them changes, use a table of just the changed moves (move, when, before this
  change) and fold the unchanged ones into a Details block: a diagram of mostly unchanged structure
  hides what is new in its edge labels.
- **A new kind of record or link between records is an `erDiagram`.**
- **A screen is a screenshot.** flow places the test pass's screenshots (see "Illustrations"), so
  describe each screen and state concretely where it belongs, and never describe a screen at
  length: one line on what to notice.
- **A contract is the contract.** An API request and response, a CLI command and its output, a
  Terraform block, a webhook or audit log payload is shown as a short code block of the real shape,
  copied from the code's schema, not paraphrased.
- **Several items with the same attributes are a table**, and a rule with several cases is a table
  of situation and outcome. Never nest bullets three deep.
- Prose is for the "why": a decision, a risk, what to notice in a visual. Keep it to short
  paragraphs and one-line bullets.

## Diagrams

Every diagram, table, or other visual must be intuitive to someone reading the page top to bottom:
it answers one question, says which in its title, and follows the order in which a reader comes to
understand the issue. Draw the system, not the code. The boxes are things a reviewer thinks about, named in plain words;
the arrows say what happens in plain words ("asks ExamplePay to re-send the invoice", "waits until
ExamplePay confirms delivery"). Never use function, method, class, DAO, or table names as boxes,
and never put field lists, endpoint paths, or function calls on arrows.

- Use a `flowchart` for how parts hand work to each other, a `sequenceDiagram` for back-and-forth
  over time, a `stateDiagram-v2` for statuses, and an `erDiagram` for new records and links.
- **Never compress a flow into one diagram when splitting it is easier to follow.** One diagram per
  question, even when that means several diagrams for one area. Keep each under about 8 boxes.
- **A process that repeats (polling, retries, re-queues) is drawn as separate labelled runs** on a
  timeline, with a `Note over` banner for each ("Run 1: place the order", "Run 2, 3, ...: check
  only", "Last run: the CA has issued"), never as `alt` branches of a single pass: stacked branches
  read as one run doing both. Put what happens between runs in a banner too ("Worker is free for
  other jobs for 10 s").
- **A visual answers its own title's question, or it is the wrong visual.** "What survives a
  deletion" is a question about data, so it is a table of what is kept and what is removed, before and
  after, not a chain of the steps the code runs. A straight line of steps with no decision, branch, or
  hand-off between parts is not a diagram: say it in a sentence. Boxes and labels use the reader's
  words ("marked deleted, kept for history"), never internal terms ("soft-delete transaction").
- **The notes under a visual are about that visual.** A fact on another topic (access checks, audit
  logs) goes in the subsection that owns it, or in a Details block, never under an unrelated diagram.
- **No crossing lines and no labels laid over other lines.** If the layout cannot avoid them, split
  the diagram or turn it into a table.
- Number every step arrow in the order it happens ("1. exports saved cards from the old processor"), or use a
  `sequenceDiagram` with `autonumber`. One flow per diagram: two flows at different times (a one-time
  setup, then every invoice) are two diagrams, each introduced by a bold label saying when it
  happens ("**Once per service:**", "**On every session:**"), each numbered from 1. A fact that is not
  a step (something that stays unchanged, a side path) is not an arrow in the numbered flow: put it
  in the sentence after the diagram. Only a diagram of structure with no order goes without numbers.
- Mark what the change adds: in a `flowchart`, give new boxes `:::new` and add the line
  `classDef new stroke-width:3px,stroke-dasharray:5 3`; in a `sequenceDiagram`, put "(new)" in a new
  participant's label or a new message; in a `stateDiagram-v2`, name new states with "(new)" in a
  `state "..." as X` label.
- Follow every diagram with at most three one-line notes on what to notice.
- Never put a `;` in a `sequenceDiagram` (Mermaid reads it as the end of a statement and the diagram
  fails): use a comma or "and". Never put a diagram or a screenshot inside a folded `<details>` block:
  neither renders while it is closed.

## How to write it

**Writing:** write every part by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). Keep sentences short, with one fact each, in the active voice, and use one word for one thing. Keep code, file paths and ids out of the JSON fields the app shows as plain text (a statement, a title, a before or after); a paragraph renders code formatting, so a path in backticks is fine there.

**Lines that stand alone:** the app shows every row of a JSON block on its own (a journey's, rule's or existing-users row's `statement`, its `before` and `after`, an existing-users `situation`, a Feel row's step, place and what it shows), to a reviewer who has not read the code, the plan or the ticket, and often not the rest of this page. Write each by the writing rules' "Lines that stand alone": name the subject, say what happens in plain words, explain a setting the first time, give numbers their unit and meaning ("tries again within 10 seconds, not after an hour"), and use no formulas, test shorthand or code names. Never a bare "Nothing" or "No output": say what is true. A `statement` is the row's title, read collapsed: write it by the rules' "Titles that say what changes" (who, what changes for them, what they notice), never only who it is about.

- **Assume no context beyond the overview's Background.** Describe things by what they are, not by
  their names in the code: "the hourly job that asks the provider whether the invoice was delivered",
  not `processPendingDelivery`. Add the code name in parentheses only when the reader will need it
  to find the thing. Explain every outside-service term the first time it appears.
- **Make each part stand on its own.** A reader may jump straight to it. Refer to chapters by number
  ("see chapter 3"), never by their outline ID, and say what a thing is again in a few words. The story
  and the overview never mention chapters at all: they are about the change, not the page.
- **Tell each thing once.** The reading sections each own a question; a fact lives in the section
  that answers it and others link to it ("see Under the hood") instead of repeating it. A flow with a
  backend and a UI side is one story: each step says what the screen shows and what the server does.
  A rule (a permission, a limit, a status, an invariant) lives in Rules; Under the hood shows the flow
  that enforces it and links there. A contract's shape lives in the Contract section; Rules states the
  promise it makes in one line and links to the shape.
- **Two depths in every part: the frame open, the edge cases folded.** What is open carries the
  whole design. Every edge case, exception, error message, UI string, and compatibility note that is
  worth keeping goes in a `<details>` block titled "Details: <what they cover>", placed after what it
  qualifies. A fact that changes whether the design is right (a risk, a contract change, a
  guarantee) stays open. A Details block, in exactly this shape (the blank lines matter; its content
  is ordinary Markdown):

  ```
  <details>
  <summary>Details: choosing the client and starting the sign-in</summary>

  - The service ID is required, and client fields are refused.
  - A temporary registration failure asks the member to try again in a few minutes.

  </details>
  ```
- **Code references go in a list, not in the sentences.** Every `path:line` reference a part makes,
  except in Worth raising and in a risk table's Evidence column, goes in a collapsed list at the end
  of the part, in exactly this shape (the blank lines matter):

  ```
  <details>
  <summary>Where this is in the code</summary>

  - The SDK refuses both selectors: `path/to/file.py:73`
  - Missing `services` becomes an empty list: `path/to/file.py:66`

  </details>
  ```

  Each item names the claim in a few words, then its reference; the page shows each reference as a
  small button that opens the code there. Give a reference where a reader may want to check the code
  behind a point, in the order the points appear, not one per sentence. When the change spans
  repositories, a file in a linked one is on the manifest as `<name>:<path>`; reference it the same
  way (`<name>:<path>:<line>`), and read it in that repository's worktree as your prompt says.
- **Quote code almost never**, and only when its shape is itself the thing to judge: a contract or a
  schema. Never to show how logic is implemented.
- **Respect the reader's expectations, not only the change's.** When the change does something a
  user or integrator would not expect from the screen, the field name, or how similar features
  behave, say so where it appears, even when the change intends it and documents it. That the PR
  says so does not make it unsurprising.
- Read the code yourself before writing about it: `git diff <base> -- <path>` for tracked files, the
  whole file for untracked ones, plus the callers you need. You read at the code level so that you
  can write at the design level; never describe code you have not read.
- Never mention review tools, other agents' reports, or review findings; flow adds what the reviews
  found to the page itself. Do not edit any file.
- Use `###` headings inside a part, never `#` or `##`.
- Never use em dashes.

## Outline

Plan the reference chapters and write the outline, in exactly the format of the walk-review skill's
Outline section (`skills/walk-review/SKILL.md`), because the interactive walk reuses this file: the
story in two sentences (what was wrong, then what happens now, in the words the overview's headline will
use; never the behaviours one by one, nor how the chapters are split), the numbered chapters with their files and sections, and the JSON
block with `"outline": "walk"` and the `groups` list. Choose chapters as that skill's "Choose review
groups" and "Tell it as a story" sections say: by behavior across files, in the order the change
builds up, with tests and supporting edits inside the chapter they support. Prefer a few substantial
chapters (often three to six), each titled with what it does in plain words. Every changed file that
is not skim-only belongs to at least one chapter.

Two rules here override the walk's usual layer order:

- **Chapters follow journeys, not layers.** The backend and the UI of one flow ("an admin sets up the
  service", "a member connects their account") are one chapter. A screen that serves several flows
  goes with the flow it mostly serves.
- **Docs get one chapter of their own, last**, titled "Docs changes", holding every changed page under
  `docs/` and any changed AGENTS.md or design notes. Leave it out when nothing like that changed.

## Overview

The first thing on the page: what the change is, the status strip and the introduction. **Budget: 200
words.** Each fact on the page is written once: the overview says what the change is and where it
reaches; the behaviours (the plan's criteria and the parts' rows) carry the specifics, so the overview
never lists them one by one. Sections, in this order:

1. `### In one line`: two bold lead-in lines, each its own paragraph, which the app shows first:
   - `**Headline:**` one sentence saying what the change does, in behaviour: what a user or client now
     gets, in product terms ("Both admin sign-up pages now say "Organization name is required" when the
     name is empty."). Not the problem, not how it is built.
   - `**Scope:**` one line on where it reaches and what it leaves alone ("on both admin sign-up pages,
     v1 and v2; everything else about names is unchanged").
2. `### At a glance`: the status strip, exactly these four bold lead-in lines, each one line of at most
   about 20 words (a level and a short reason, never several sentences), each its own paragraph (flow
   adds verification beside it):
   - `**Stakes:**` low, medium, or high, then why in a few words. Stakes follow how hard the change
     is to undo and how far it reaches, never its size: a new public API field or a migration on a
     large table is high even when small; a large change behind a new screen that is easy to change
     later can be low.
   - `**Client surface:**` what clients see change, counted ("2 new endpoints, 1 changed endpoint, 3
     screens, 1 Terraform attribute"), or "none".
   - `**Platform risk:**` none, low, or needs attention, then the one thing behind it in a few words.
   - `**Database:**` every schema change and migration, counted ("1 new table, 2 new columns, 1
     backfill on certificates"), or what the change stores differently in existing columns ("no
     schema change; new keys in certificate_requests.metadata"), or "none". Look for it in the diff
     (migration files, schema and model files, data access code), never from the description alone.
3. `### What this change does`: at most four bullets with bold lead-ins, each one or two short
   sentences: the problem and who has it, anything that breaks or changes for existing users, and what
   it waits on. Not what the change does about it, which is the headline, and not each behaviour,
   which the page lists from the plan. Product terms only: what changes for a user or
   operator and what could go wrong. No numbers (delays, limits, counts), no encryption or storage
   details, no field, function, or module names: those belong in Under the hood and the chapters.
   Name where the requirement comes from (the ticket, the customer request) when the intent says. For
   someone else's PR, add a bullet when the code does something different from what the description
   claims, or more than it claims.

   Too heavy: "**Waiting:** where a CA is still working, the job re-queues itself with a delay and
   frees the worker. The delay is 10 seconds, or longer when the CA's own retry-after fits inside the
   wait limit, and an ACME rate limit with no usable retry-after fails the request."
   Right: "**Waiting:** a job waiting on a CA now steps aside and checks again later, so one slow CA
   no longer holds up other certificates."
4. `### What each input gets`: only when the change is to messages, validation, limits or defaults:
   a table with the input or case, what it got before, and what it gets now ("unchanged" where it is
   the same), one row per case a reader would try, at most eight, the changed rows first, and the
   messages word for word. It is often the clearest answer on the page, so it goes here, and only
   here: Under the hood links to it and never draws a second table of the same cases. The table is
   outside the word budget.
5. `### Background`: only when the area is new to a reader: at most three one-line bullets on the
   outside service's concepts the change depends on. Leave it out otherwise.

No closing sentence about how the page reads or how its chapters are split ("Chapter 1 covers both
pages"). Any code references go in the collapsed list at the end.

## Client surface

The section headed "Contract: what users and clients touch" on the page, because what clients see
and build on is the hardest to change once it ships. **Budget: 400 words** of prose and table text;
contracts in code blocks do not count. Cover every way a person or a program meets the change, shown
as the real thing. Open with one line saying what kinds of things change ("No endpoint or field is
added or removed; message text, wait times and one error change"), then:

1. `### The change`: what someone who knew the product before this change would notice is different,
   in their terms: what they see, get, or have to do, never how the code does it. Each difference is
   one **shift**: a **Was** and a **Now**, a short phrase each. The app puts these at the top of the
   change's Behaviour page, and everything below them is the proof, so this is the core of the change
   said once, not a summary of the page. Find them by picturing someone who used the product before
   the change and uses it after: a shift is what they would tell apart. The kinds:
   - **A fix:** Was is what went wrong, Now is what happens instead. "Was: averaging an empty list
     stopped with an error. Now: it returns 0."
   - **A new feature:** Was is what people did without it, the absence or the old workaround, never
     a bare "Nothing". "Was: admins added members one at a time. Now: they upload a CSV of members."
   - **A refactor, a migration or an upgrade** meant to change nothing people meet: one shift whose
     Now says so, and Was names what they rely on that stays. "Was: an export arrives by email
     when it is ready. Now: nothing you'd notice changes; it still does." The checks on existing
     behaviour are its proof.

   What is not a shift: how the code is organised, a renamed function, a new table, a helper, a log
   line, a test. Those have their own sections. Screens, endpoints and rules that together make one
   difference are one shift, proven by all of them. When a change really makes several differences,
   list each; never fold two into one to look short, and never add detail to make one look complete.
   Write each Was from the base branch's code, as it behaved before this change, and each Now from
   the change's code. On someone else's PR, the description says what its author means to change;
   the shifts say what the code does.

   Write each shift as one bullet, its Was and Now on lines of their own:

   ```
   - **Was:** admins added members one at a time.
     **Now:** they upload a CSV of members, and see which rows were skipped and why.
   ```
2. `### Inventory`: a table of every client-facing thing that is new, changed, or removed, with
   columns Surface, Change, Why, and Who's affected. Surface names the endpoint (method and path), field,
   CLI flag, Terraform attribute, screen, payload, or operator note. Change starts with its kind (new,
   changed values, new on this route, removed) and says what is different; when an error or value
   already existed elsewhere and is newly returned here, say that, and do not call it new. **Why** says
   why the change makes it happen, in a few words ("creation now takes the sync's lock to stop racing
   the linking job"): a row without a why invites "why are we throwing this now?". Who's affected is
   who notices it, in plain words ("scripts that poll a request", "Terraform users"). List public
   contracts first (an API endpoint or field, a CLI command or flag, a Terraform resource or attribute,
   an SDK method, a CRD or Helm value, a webhook, event, or audit payload). Look for all of them in the
   diff, including ones added in passing (a new response field, a new error, a changed default). When
   nothing client-facing changes, say so in one line and end the section there.
3. `### Screens`: by user journey, in the order a user meets them: the screen, the control, and what
   changes, in one or two lines per screen, so the screenshots flow places land on them. Cover the
   states a reviewer has to judge (default, empty, error, no permission, the state after the
   action). Say what changed versus before for a changed screen.
4. `### API and other contracts`: for each public contract, the real shape as a short code block
   (method and path, request body, response body, error responses with their status codes; or the
   command and its output; or the Terraform block), then a line on who can call it and which role
   sees which field when that differs. Next to each new contract, show the closest existing one
   (another resource's equivalent endpoint, a similar Terraform resource) in a small table of name,
   shape, and behavior, and call out every difference. For a changed contract, show it before and
   after.
5. `### What changes for existing users`: a table of situation, before, and after, one short line per
   cell, for anyone who never touches the new feature. Put the behavior changes an integrator would
   trip over here as their own rows: existing API calls, existing data, existing scripts or Terraform
   state, self-hosted upgrades, changed defaults, stricter validation. Write "Nothing changes for
   existing users" only after checking each of those. **Word each row from the side of whoever meets
   it**, as Rules does: the situation names the person or caller ("Someone calling the sign-up API
   from a script", "An Acme order the provider rate-limits"), and before and after say what they
   get ("still gets \"Name must be at least 1 character\" when the name is empty"; "was retried, now
   fails with a message to try again later"), not "Scripts calling `POST /api/v1/admin/signup`".
   Routes, fields and status codes belong to API and other contracts above; where no contract changes,
   keep the route out of the row and let the code list carry it.
   **Each row also has a title** (its `statement` in the JSON block; the table keeps its three
   columns). The app lists the row collapsed under this title, and a reviewer opens it only when the
   title says it matters. So the title says who, what changes for them, and what they notice, by the
   writing rules' "Titles that say what changes": "If you set a long sync interval like 6 hours, the
   app now also syncs when an order is due, not hours later", never only who ("Someone who picks
   their own sync interval, such as 6h"). Write the row's before and after for a reviewer who has
   not read the code:
   - **Explain a setting or term the first time, in one plain clause**: "the sync interval (how
     often the app checks for new orders)".
   - **Say what the person notices, not what the code schedules or calls**: "learned an order was
     due up to 6 hours late, and nothing ran for it until then", not "the job runner could queue
     the next sync after the order was due".
   - **Say why an example value shows the difference**: with the old 10-second default a late sync
     was seconds late; a 6-hour interval made it hours. A value with no why reads as a detail.
   - **No term only the code uses** ("a stale due entry"): say "an order that is already
     overdue".
6. `### Outputs`: a sample of each email, notification, audit log event, or webhook payload the change
   adds or changes, as it will appear.

Leave out a subsection with nothing in it. Edge cases and long error lists go in Details blocks.

On the page, The change leads, Screens and Outputs answer "how does it look?" and the rest sits
beside Rules, so keep these six `###` headings exactly as named: the page files each subsection under
its question by its heading.

End the part with its JSON block (see "Who reads it"), after the code list:

```json
{"part": "surface", "summary": "2 new endpoints, 1 changed screen", "change": [{"id": "SH1", "was": "An admin added each new member to Acme by hand.", "now": "An admin invites someone by email, and they join from the email.", "proves": ["S1", "C1", "O1"]}, {"id": "SH2", "was": "Any member could invite people.", "now": "Only admins can; a member sees Invite disabled, with why.", "proves": ["U1", "U2", "R1"]}], "inventory": [{"id": "I1", "surface": "POST /api/v1/invites", "kind": "endpoint", "change": "new", "what": "Sends an invite to an email address", "why": "admins asked to invite by email", "who": "API clients and the Members page", "public": true}], "screens": [{"id": "S1", "journey": "An admin invites a member", "screen": "Members page", "change": "changed", "what": "An Invite button opens a dialog asking for an email", "states": ["default", "error", "no permission"], "criteria": ["A1"], "scenarios": ["T1"]}], "contracts": [{"id": "C1", "kind": "http", "change": "new", "method": "POST", "path": "/api/v1/invites", "request": "{\"email\": \"a@example.com\", \"role\": \"member\"}", "response": "201 {\"invite\": {\"id\": \"inv_1\", \"expiresAt\": \"...\"}}", "errors": [{"status": "409", "when": "the email already belongs to a member"}], "who": "admins; members get 403", "fields_by_role": [], "sibling": {"name": "POST /api/v1/members", "shape": "{\"userId\", \"role\"}, 201 {\"member\"}", "differences": ["takes an email, not a user ID", "answers 409 where members answers 400"]}, "before": null}], "existing_users": [{"id": "U1", "situation": "A member who invited people before", "statement": "A member who invited people before now sees Invite disabled, with a line saying only admins can invite", "before": "could invite", "after": "sees Invite disabled, with why: only admins can invite", "criteria": ["A2"]}, {"id": "U2", "situation": "A script that invites people with a member's API token", "statement": "A script that invites people with a member's API token is now refused, where it used to send the invite", "before": "could invite", "after": "is refused, with why: only admins can invite", "criteria": ["R1"]}], "outputs": [{"id": "O1", "kind": "email", "name": "Invite email", "sample": "Subject: You're invited to Acme\n\nAda invited you..."}]}
```

- `summary`: the one-line answer, as the part's opening line counts it.
- `change`: one entry per shift under The change, in the same order and words, with ids SH1, SH2, ....
  `was` and `now` are the shift's two lines without their labels, each standing alone. `proves` names
  the items whose evidence shows the shift: this part's screens, contracts, existing-users rows and
  outputs, the plan's criteria (`A1`), and a rule or journey by its id as an existing-users row names
  one (`R1`). Flow links each shift to what was seen running through these alone: a test that showed
  one of them shows the shift. A refactor's one shift names the plan criteria or existing-users rows
  that say what stays the same.
- `inventory`: one row per Inventory table row, in the same order, with ids I1, I2, .... `kind` is `endpoint`, `field`,
  `cli`, `terraform`, `sdk`, `webhook`, `event`, `audit`, `screen`, `email`, `config`, or `operator`;
  `change` is `new`, `changed`, or `removed`; `public` is true for a contract integrators build on.
- `screens`: one per screen under Screens, in journey order, with IDs S1, S2, ...; `states` names the
  states a reviewer has to judge, from `default`, `empty`, `loading`, `error`, `no permission`, and
  `after`.
- `contracts`: one per contract under API and other contracts, IDs C1, C2, .... `kind` is `http`,
  `cli`, `terraform`, `sdk`, `webhook`, `event`, or `crd`. For `http`, `method` and `path`; otherwise
  `method` is null and `path` is the command, resource and attribute, or event name. `request` and
  `response` are the code blocks' text (a CLI's command line and output, a Terraform block). `errors`
  lists each error with its status or exit code. `who` says who can call it; `fields_by_role` lists
  `{"field", "roles"}` only where roles see different fields. `sibling` is the nearest existing contract
  and every difference, or null when there is none. `before` is null for a new contract and, for a
  changed one, `{"request", "response", "errors"}` as they were.
- `existing_users` and `outputs`: the rows of those subsections (ids U1 and O1 on); `sample` is the output as
  it appears. An existing-users row's `situation`, `before` and `after` are worded as the table says: who
  meets it and what they get, with no route, field name or status code. The `situation` is a sentence's
  subject ("A member with no invites"), never a label and a colon ("Invite dialog v2, member:").
- `statement` on every existing-users row: its title, one sentence of at most about 25 words that says
  who, what changes for them and what they notice ("If you leave the sync interval out, the app now syncs
  once an hour instead of every 10 seconds"; the cost, a cancelled order seen up to an hour late, goes in
  its `after`). Flow
  lists the row by it; the `situation` stays who it is about, shown beside the before and after. Flow's
  writing check flags a row without one, a title that names only who, and a before or after about what
  the code schedules or calls.
- `criteria` on every existing-users row, as on Feel's rows: the plan criteria whose behaviour that person
  meets (the criterion the change keeps or changes for them), or, when what they meet is a rule of the Rules
  part rather than a criterion (a server rule an API caller still meets), that rule's id (`R1`). Flow files
  the row under what it names by this list alone, so a reworded row stays where it was, and a row naming a
  rule is shown with that rule. It is empty only when neither covers it (an inherited behaviour the change
  leaves alone), and such a row is shown around the change, not counted.
- An empty list for a subsection the part leaves out. When nothing client-facing changes, the block is
  `{"part": "surface", "summary": "No client-facing change", "change": [{"id": "SH1", "was": "...", "now": "Nothing you'd notice changes; ...", "proves": []}], "inventory": [], "screens": [], "contracts": [], "existing_users": [], "outputs": []}`.

## How it works

The section headed "Under the hood" on the page: the system-level design as diagrams and tables, so a
reviewer can spot a wrong pattern or a wrong way of thinking about the problem. **Budget: 500 words**
of visible prose and table text; diagrams do not count, so draw more rather than write more.

**It reads top to bottom as one story.** Order the subsections the way someone would come to
understand the problem: what happened before and why it was a problem, then the core of the fix,
then the cases and edges that follow from it, then what it stores and the choices behind it. Each
subsection answers the next question a reader would naturally ask after the one before, so nobody
has to jump ahead or back to follow it. **Every visual is intuitive on its own:** its title is the
question it answers, a reader who knows the product but not this code can follow it in one pass,
and nothing in it needs the surrounding prose to make sense. Pick whatever visual makes that easiest
(a sequence of runs, a decision tree, a before/after table, a status table); when a visual takes
effort to decode, it is the wrong visual, so redraw or split it. The overview's "What each input gets"
is the one table of what each input got before and gets now: link to it rather than drawing it again.

1. One numbered `###` subsection per question, titled as the question it answers ("### 1. Waiting on
   a CA: before and after", "### 2. Which errors are retried"), each with:
   - the diagram, or **Before:** and **Now:** diagrams one above the other when an existing flow
     changed, drawn as "Diagrams" says;
   - at most three one-line notes under it;
   - when a rule has cases (per provider, per error), a table of the cases instead of prose;
   - `**What can go wrong:**` only when it adds something the diagram does not show: at most four rows
     of failure and what the system does; the rest in a Details block.
   A status a thing moves through is a rule: its diagram lives in Rules, and a flow here links to it.
2. `### Data`: always present when the change touches the database at all: a migration, a new or
   changed table, column, index, or constraint, or data stored in a new form or new place in an
   existing column. Never folded, never cut for the word budget: the database is the hardest thing to
   change once it ships. It shows how the data moves: an `erDiagram` when the change adds tables or
   links between them, and **What is stored where**, a table of what is written, when, and when it is
   removed. The schema changes, migrations, backfills and new JSON keys themselves are listed in What
   changed underneath; point to it rather than repeating them. Leave Data out when the change touches
   no data; What changed underneath says so.
3. `### Decisions`: a table with columns Choice, Instead of, Why, and Precedent, one short line per
   cell, for each design choice a reviewer could reasonably question. Precedent names where the
   codebase already does it this way (a `path:line` or the feature), or says **new pattern** or
   **exception to the pattern** so the reviewer can judge it. This is the table a reviewer uses to
   call out a wrong pattern, so include reuse of shared modules (approvals, alerting, object storage,
   the event outbox, a shared client) and anything done differently from the nearest sibling.
   - **A row is a choice between two answers that would both work.** Code that is simply wrong is not
     a choice, even when it can be put as one ("compare dates before the end date, instead of up to
     the end of it" when orders on the last day go missing): it is a fault. Leave it out of the table.
     Say what happens in the journey it breaks and mark that journey `fault: true` (see "Mark an item
     that states a fault"), so it reaches the person as a point worth raising, never as a choice
     someone made.
   - **A choice the person already made is that decision, not a new one.** Your prompt may list what
     the person already answered on this change, each with its id. A row that says one of those again,
     in any words, names it in its JSON row: `"settles": "<id>"`. A row whose code goes the other way
     from one names it in `"against": "<id>"`, and its Choice says what the code does. Either way the
     row is the person's decision seen in the code, and Flow shows it once, as theirs; the table names
     the decision in words, never by its id.
   - **A row says what someone would see only when someone could.** Give it `expect` when a person
     using the product could tell which answer was taken, written as a plan's expectations are:
     `[{"what": "<what they would see>", "via": "test|screen|timing|mock|output"}]`. A choice only the
     code shows (where a check lives, which module holds it) has no `expect`.
4. `### What it commits us to`: short bullets on internal commitments other code must now respect: a
   new table or column, data stored in a new form, a new concept. Leave it out when there are none.
   Invariants and guarantees ("a reconnect always beats a racing refresh") are rules: they live in
   Rules.

End the part with its JSON block, after the code list: one journey per numbered subsection (the
behaviour it answers, before and after, in a sentence each; the `statement` says who does what and
what happens, with no label and colon in front), and one design choice per Decisions row:

```json
{"part": "flows", "journeys": [{"id": "J1", "title": "Waiting on a CA: before and after", "statement": "A certificate waiting on a slow CA steps aside and is checked again later.", "before": "The job held a worker until the CA answered.", "after": "The job re-queues itself and frees the worker.", "criteria": ["A1"], "scenarios": ["T1"]}], "decisions": [{"id": "DC1", "choice": "Re-queue with a delay", "instead_of": "Polling inside the job", "why": "frees the worker for other certificates", "precedent": "the renewal job does the same", "about": ["J1"], "code": ["src/jobs/issue.ts:88-104"], "precedent_code": ["src/jobs/renew.ts:41-52"]}]}
```

`before` is null for a new journey; `about` names the journeys a choice shapes. `code` is where the
choice is in this change, as `path:line` or `path:start-end` of the changed files (the few lines a
reviewer reads to see it, not the whole file); `precedent_code` is where the existing code it copies
is, at its lines on the branch. The app opens each beside the choice, so a reviewer sees the choice in
the code and the code it follows. Leave either out (or empty) when there is nothing to point at, such
as a new pattern. `settles`, `against` and `expect` are there only when the row has them, as Decisions
says:

```json
{"id": "DC2", "choice": "Search orders on the server", "instead_of": "Filtering them in the browser", "why": "a shop can have more orders than a page holds", "precedent": "the customers search does the same", "about": ["J2"], "code": ["src/orders/search.js:40-58"], "settles": "plan:Q1", "expect": [{"what": "A search finds an order from last year that is not on the first page", "via": "test"}]}
```

## Rules

The section headed "Rules" on the page. It answers "what are its rules?": what the system enforces,
stated plainly, each rule with what it was before and what it is now, and its evidence, so a reviewer
judges the rules in one place instead of finding them scattered across flows, contracts and risks.
**Budget: 350 visible words**; diagrams, code blocks, and the JSON block do not count. It is always
present. Open with one line answering the question, counted, naming the rule that matters most: "2
new, 1 changed: invites now expire after 7 days." When the change enforces nothing new, that line
says so ("No rule changes: who can do what, limits, states and contracts stay as they were"), and the
part ends with its JSON block.

Look for rules in the diff wherever they hide: permission checks and role lists, schema and request
validation, constants and config defaults, length, size, count, rate and time limits, expiry,
uniqueness and foreign-key constraints, status fields and the code that moves them, and the errors a
caller gets when a rule says no. Then, leaving out a subsection with nothing in it:

1. `### Who can do what`: a table with one row per action the change adds or whose permission changes,
   and one column per role (and API clients or service accounts when they differ). Each cell is
   `yes`, `no`, or what changed (`no (was yes)`). Unchanged actions stay out, or go in a Details block
   when the reader needs them to compare.
2. `### Limits, validation and defaults`: a table with columns Rule, Before, After, and Evidence: each
   limit (length, count, size, rate, timeout, expiry), each validation (what is now refused, and the
   error the caller sees), and each default the change adds or changes. Before is "none" for a new
   rule.
3. `### States`: for each thing whose lifecycle the change adds or alters, a `stateDiagram-v2`, new
   states and moves marked as "Diagrams" says. When the states stay the same and only when or why a
   thing moves between them changes, a table of just the changed moves (move, when, before this
   change), the unchanged ones folded into a Details block.
4. `### Invariants`: at most four bold one-line rules that hold no matter what ("**A member always
   belongs to exactly one organization.**", "**A reconnect always beats a racing refresh.**"), each
   with at most a sentence on what makes it hold.
5. `### Contracts`: one line per public contract the change adds or changes (API, CLI, Terraform,
   SDK, webhooks, events), stated as what the integrator calling it meets ("**Someone calling the
   invite API directly** with an email that already belongs to a member is told so, where adding a
   member says only that the request is invalid"), with its sibling's difference when there is one.
   The route, fields, status codes and shape live in the Contract section: never repeat them here.

**Every rule carries its evidence**: the test scenario that exercised it (its ID, "T3"), the code that
enforces it (`path:line`, inline in a table's Evidence column, otherwise in the code list), or both.
A rule you can only infer, with neither, ends with "(not confirmed in the code)". Rules about what a
role cannot do need a scenario or the check that refuses, never only the absence of a button.
**Word every rule as behaviour, from the point of view of who meets it**: name that person or caller,
then what happens to them. "Someone calling the sign-up API directly with no organization name still
gets the old message", not "POST /api/v1/admin/signup still treats organizationName as optional".
This holds for the rule's `statement`, `before` and `after`, and for server rules most of all. A
rule's `after` is what a person sees or gets ("members see the button disabled and why", "a larger
list is refused with \"Too many members to export\""), not a status code: routes, field names,
status codes and error bodies belong to the Contract section, which the Contracts subsection points to.
The app lists a rule's `statement` as a behaviour of its own, so write it as one sentence by the writing
rules' Behaviours section: never a screen, version or role and a colon in front ("Invite dialog v2,
member: no Invite link"), and never a message from the screen alone. Write "A member on the Invite
dialog sees no Invite link", and put the message in `after`.
**A background job's timing is a rule of the job.** How often it runs, how long it waits between runs, and
how soon it tries again are rules ("The sync checks for new orders once an hour, not every 5 minutes"),
with before and after in words and units, never a Feel wait. A new rule's `before` is null, never
"Nothing"; say what was true before when that helps ("No limit on how many invites an admin sends").

End the part with its JSON block, after the code list:

```json
{"part": "rules", "summary": "2 new, 1 changed: invites now expire after 7 days", "rules": [{"id": "R1", "kind": "permission", "change": "changed", "statement": "A member who tries to invite someone is stopped; only admins can.", "before": "Any member could invite.", "after": "Only admins can; a member sees Invite disabled and why.", "evidence": {"scenarios": ["T3"], "refs": ["api/invites/router.ts:42"]}, "criteria": ["A2"]}, {"id": "R2", "kind": "limit", "change": "new", "statement": "Someone opening an invite more than 7 days after it was sent can no longer accept it.", "before": null, "after": "Expires after 7 days; accepting it then shows \"This invite has expired\".", "evidence": {"scenarios": [], "refs": ["api/invites/service.ts:88"]}, "criteria": []}], "permissions": {"roles": ["Admin", "Member"], "rows": [{"action": "Invite a member", "cells": {"Admin": "yes", "Member": "no (was yes)"}}]}, "states": [{"id": "ST1", "thing": "invite", "diagram": "stateDiagram-v2\n  [*] --> Pending\n  state \"Expired (new)\" as Expired\n  Pending --> Accepted\n  Pending --> Expired: after 7 days", "moves": []}]}
```

- `rules`: every rule on the page, in its order, IDs R1, R2, .... `kind` is `permission`, `limit`,
  `validation`, `default`, `state`, `invariant`, or `contract`. `change` is `new`, `changed`, `removed`,
  or `kept` (an invariant the change must keep). `before` is null for a new rule; `after` is null for a
  removed one. `evidence.scenarios` are test scenario IDs and `evidence.refs` are `path:line`
  references; both may be empty only for a rule the Markdown marks "(not confirmed in the code)".
  `criteria` names the criteria whose behaviour the rule is part of, as on every item.
- `permissions`: the Who can do what table, or null. `states`: one per state diagram or table of
  moves, ids ST1, ST2, ..., with the diagram's Mermaid text (or null) and the changed moves as `{"move", "when",
  "before"}`.
- When nothing changes: `{"part": "rules", "summary": "No rule changes", "rules": [], "permissions": null, "states": []}`.

## What changed underneath

The section headed "What changed underneath" on the page, after Rules (part `underneath`). It answers "what
changed under the screens?": the database and the API routes first, because they are the hardest to
change once shipped and a reviewer must sign off on each, then anything else underneath the change
touches. **Budget: 300 visible words**; tables, code blocks and the JSON block do not count. It is
always present, and every line is answered from the diff (migration files, schema and model files,
route and controller files, config, job and dependency files), never from the description or the
plan: a reviewer trusts "No database change" only because someone looked.

Open with one line answering the question, counted: "1 new table and 1 migration; 1 new route, 1
changed", or "Nothing underneath changes: no database, API route, config, job or dependency change".
Then, in this order, each `###` heading exactly as named:

1. `### Database`: every table, column, index, constraint and enum the change adds, changes or
   removes, as a small table with columns Change, Object, Before and After (the column's type,
   nullability and default; an index's columns; an enum's values), then every migration by file
   name with whether it can be rolled back and what rolling it back does, every backfill or rewrite
   of existing rows with how many rows it can touch and whether it locks the table, and every new
   key stored inside a JSON column. When there is none: the one line "No database change".
2. `### API routes`: every route the change adds, changes or removes, as a table with columns
   Change, Route (method and path), What changes (request, response, status codes, who can call
   it), and Nearest route for a new one. The full request and response shapes are in the Contract
   part's API and other contracts: name the contract (`C1`) rather than repeating its shapes, and
   give the shapes here only for a route the Contract part does not show. When there is none: the
   one line "No API route changed".
3. `### Also underneath`: one row each, only for what the change touches, with columns Area, Change
   and Why: config and environment variables (name, default, required or not), permissions and
   roles, background jobs and queues, outside services it calls, and dependencies added, removed or
   upgraded (with the version). When none of these change: the one line "No config, permission,
   job, outside service or dependency change".

Each row says what changed in a few words, not why the code is shaped that way (that is Under the
hood). Edge cases go in a Details block.

End the part with its JSON block, as the Contract, Under the hood, Rules and Feel parts do, with ids
`D` (schema), `M` (migrations), `B` (backfills), `K` (JSON keys), `P` (routes) and `X` (also), each
kept from one version to the next as the shared rules say:

```json
{"part": "underneath", "summary": "1 new table and 1 migration; 1 new route, 1 changed", "schema": [{"id": "D1", "object": "table", "name": "member_exports", "change": "new", "before": null, "after": "id uuid primary key, org_id uuid not null references organizations, status text not null default 'queued', rows int", "criteria": ["A2"]}, {"id": "D2", "object": "index", "name": "member_exports_org_id_idx", "change": "new", "before": null, "after": "on member_exports (org_id)", "criteria": []}], "migrations": [{"id": "M1", "name": "20261212_member_exports.sql", "reversible": true, "down": "drops member_exports", "criteria": ["A2"]}], "backfills": [], "json_keys": [], "routes": [{"id": "P1", "method": "POST", "path": "/api/members/export", "change": "new", "what": "starts an export; 202 with the export, 403 for members", "contract": "C1", "sibling": "POST /api/exports", "criteria": ["A1"]}, {"id": "P2", "method": "GET", "path": "/api/exports/{id}", "change": "changed", "what": "kind can now be members; rows is new", "contract": "C2", "sibling": null, "criteria": ["A2"]}], "also": [{"id": "X1", "area": "jobs", "name": "members-export", "change": "new", "what": "builds the CSV on the existing export queue", "criteria": ["A2"]}]}
```

- `schema`: `object` is `table`, `column` (name it `table.column`), `index`, `constraint` or `enum`;
  `change` is `new`, `changed` or `removed`; `before` is null for a new one and `after` null for a
  removed one.
- `migrations`: `reversible` is true, false, or null when the repository has no way down; `down` says
  what rolling back does.
- `backfills`: `{"id", "what", "rows", "locks"}`, `rows` in words ("every certificate, up to about 2M").
- `json_keys`: `{"id", "column", "key", "change", "what"}`.
- `routes`: `contract` is the Contract part's contract id, or null; `sibling` the nearest existing
  route for a new one.
- `also`: `area` is `config`, `permissions`, `jobs`, `services` or `dependencies`.
- `criteria` on every item: the plan criteria it delivers, as elsewhere.
- An empty list for what does not change. When nothing underneath changes, every list is empty.

## Feel

The section headed "Feel" on the page. It answers "how does it feel?": what using the change is like,
from the end-to-end test pass, which recorded how long each step took and every state it met. **Budget:
250 visible words.** flow writes this part only after the test pass; your prompt names its
`test-report.md`, whose JSON block gives each scenario's `steps` (`name` and `ms`), `states_seen`,
screenshots, and what was done and observed, and the videos folder. Read the screenshots of each state
(Read shows images) and the code behind each message before writing about it.

Open with one line answering the question: fast or slow, and the one thing a user will notice ("Quick
everywhere except sending an invite, which waits about 2.4 s on a spinner"). Then:

1. `### How long things take`: a table with columns Step, Took, What the user sees meanwhile, and
   Scenario, in journey order: every step over a second and every step the change adds; the rest
   in a Details block. A step is one a person or a caller waits for. How often a background job runs,
   or how long it waits between runs, is not a step: it is a rule of the job, in Rules ("The sync runs
   once an hour"). Leave it out here; a row you keep for it carries `"background": true`. Step is said the way a user would ("send the invite"), Took is the observed
   time in seconds. Say once, under the table, what the times were measured against (a local slot,
   a fake standing in for a provider), when that changes what a user would see.
2. `### When it waits, fails, is empty, or is not allowed`: a table with columns State, Where, What
   the user sees, and Seen in: loading, empty, error, no permission, and any other state the change's
   screens or commands can be in. Seen in is the scenario ID that met it, or "not met in the test
   pass", so the reader knows which states nobody has looked at.
3. `### Words as shown`: the text the change adds or changes, exactly as a user or caller sees it:
   button labels, messages, errors, empty states, CLI output. A table of Where and Text; mark text
   that is a raw message from another system ("passed through from the provider").

**A test that did not pass, or a staged test.** Read each scenario's `result` and `note` before you
use its steps or states. A staged scenario makes a real-world condition by hand. Its setup edits data
directly, turns a trigger off, or moves a clock or a date. Its note says what the setup stands in
for. Keep every row from a scenario that failed, waits on the person (`needs-you`), or a staged one.
Never let such a row read as a step that worked:

- In Took, put the result after the time: "0.04 s, failed", "not timed, waits on you".
- In What the user sees meanwhile, write what the test saw (its `seen`, else its `actual`). Never use
  a default such as "a spinner" or "a plain API answer" for a step whose test did not pass.
- Name the real-world condition, not the data you changed. Write "staged: a server clock running
  behind the database", not "an order dated 8 days ahead".
- In a states row, put that condition in Where ("Order page, when the server clock runs behind the
  database"). Put the result in Seen in ("T2, failed").
- Do not count a failed step as quick in the opening line. Name it there as a failure when it matters.

When the test report has no `steps` or `states_seen` (a pass from before flow recorded them), say so
in one line and write the part from what the scenarios observed. Never guess a duration.

End the part with its JSON block:

```json
{"part": "feel", "summary": "Quick everywhere except sending an invite, which waits about 2.4 s on a spinner", "waits": [{"id": "FW1", "step": "Send the invite", "ms": 2400, "shows": "a spinner on the Send button", "scenario": "T1", "slow": true, "criteria": []}], "states": [{"id": "FS1", "state": "error", "where": "Invite dialog", "shows": "This email already belongs to a member.", "scenario": "T2", "criteria": ["A3"]}, {"id": "FS2", "state": "empty", "where": "Invites list", "shows": "No invites yet", "scenario": null, "criteria": []}], "copy": [{"id": "FC1", "where": "Invite dialog, error", "text": "This email already belongs to a member.", "before": "Something went wrong.", "criteria": ["A3"], "on": "S2", "ref": "api/invites/errors.ts:14", "scenarios": ["T2"]}, {"id": "FC2", "where": "Invite page, expired invite", "text": "This invite has expired", "criteria": ["R2"], "on": "S3", "ref": "web/invites/Accept.tsx:31"}]}
```

- `waits`: the rows of How long things take, `ms` as observed; `slow` is true for a wait a user would
  notice (over about a second with nothing moving, or over about three seconds).
- `states`: the rows of the states table; `scenario` is null for a state the test pass did not meet.
  A state is one a person or caller meets on a screen, a command or a response. `shows` says what they
  see in words ("The Orders page shows no list and no message"), never a bare "No output" or "Nothing".
- `background`: `true` on a wait or state row about something no person waits for or sees (a job's
  schedule, a worker between runs). Flow leaves such a row out of the change's behaviours, and so does
  a wait of over 15 minutes. Say what changed about the job as a rule instead.
- `result` on a wait or state row whose scenario did not pass: that scenario's `result` (`fail`,
  `needs-you` or `untestable`). Leave it out for a passing scenario. `stands_in` on a row from a staged
  scenario: the real-world condition of its setup, in a few words ("a server clock running behind the
  database"). Flow also fills both from the test report. Flow also puts what the test saw in
  the `shows` of each wait whose test did not pass. The app marks these rows, so they never look like
  steps that worked.
- `copy`: the rows of Words as shown, `text` exactly as shown. `before` on a row whose text replaces
  words people already knew (a renamed button, a reworded message or title): those words exactly as
  they read before the change. Leave it out for text that is new. Flow shows known words that changed
  as something seen working, with the screen they are on; new words are already in the pictures.
- `ref` on a copy or state row: the `path:line` of the code that says that text (the line with the literal
  string, the template, or the message's definition), checked against the code like any reference; leave it out
  only when no line of the change says it (a message passed through from another system). `on` on a copy, state
  or wait row: the id of the Client surface screen (S1) it is on, when it is on one. Flow shows the reader that
  line under the row, and shows every row on one screen working in one test.
- `criteria` on every wait, state and copy row: the criteria whose step or screen it belongs to, or, for
  a row that shows a rule of the Rules part no criterion covers (the message a limit gives), that rule's
  id (`R2`). A wait, state or message is how a criterion or rule feels, never a behaviour of its own, and
  the page shows it under what it names. Leave it empty only for a state of a screen neither is about (a
  sign-in redirect the change only inherits). Unless its scenario proves a criterion, which it then goes
  under, flow shows such a row once, around the change, under no criterion and counted nowhere.

## Platform risk

The section headed "Risks" on the page. It is always present, and every line is answered, because
silence cannot tell the reader whether someone looked. **Budget: 250 visible words.** Open with
`### Needs a decision`: a table of only the risks that are "Needs attention" or that a reviewer
should consciously accept, with columns Risk, Level, and What happens, one or two lines per cell.
A risk the plan or a design decision already settled is not open: its row goes in the details below,
answered "Decided:" and the decision in a few words. When there are none, say so in one line. A change with a migration always has its migration row in
this open table, whatever its level, because a reviewer must consciously sign off on every migration.
Then put both tables below in one Details block titled
"Details: everything else checked", so every row is still answered without taking up the reading.
Each table has columns Risk, Answer, Evidence, and If it goes wrong:

1. `### Breaking other parts`: one row each for shared modules the change touches (permissions,
   auth, encryption and key management, audit logs, approvals, alerting, event delivery, queues), shared data
   other features read, behavior that changes for people who never use the feature, rolling deploys
   (old and new code side by side, old job payloads or events read by new code and the reverse), and
   self-hosted upgrades (existing data and config, special builds).
2. `### Availability`: one row each for migrations (locks or rewrites on large tables, backfills),
   hot paths (anything on the product's busiest read path, auth, or called on every request, and whether new
   queries there use an index), database connections (transactions held across outside calls,
   deadlocks on a small pool), jobs and queues (pile-up, endless retries, fan-out), outside calls
   (timeouts, rate limits, a slow or down provider), and unbounded data (payload, list, or memory
   size, data from remote servers).

Answer is "None", "Low", or "Needs attention", then why in a few words ("None: not on that path").
Evidence is a `path:line` reference or what you checked. If it goes wrong is how bad it is and how to
recover: roll back, a feature flag, a data fix, or "nothing to recover". Rows that do not apply still
appear, answered "None" with the reason, except a whole category the change clearly cannot reach
(a docs-only change has no migration), which one line can cover ("No migrations, jobs, or outside
calls").

3. `### What nothing checks`: one-line bullets for important behavior no automated test covers and
   claims nobody could confirm, so the reader knows where the evidence ends. Leave it out when there
   is nothing.

End the part with its JSON block, one row per row of the Needs a decision table, in the same order
and the same words, with `decide` empty when the table has no rows:

```json
{"part": "risk", "decide": [{"id": "RK1", "risk": "An order id the importer won't accept stops it at start", "level": "Needs attention", "what": "The import stops at the first order whose id has a space, and imports nothing.", "when": "The first import after release, for shops whose order ids have spaces.", "if_fix": "Ids with spaces import; a day more work on the parser.", "if_accept": "Those shops see a failed import until they rename their orders."}]}
```

The person decides each risk from its card alone, without asking, so each row also says, in plain
words a person who has not read the code follows, one sentence each, under 160 characters:
- `when`: when it starts happening and to whom ("The first import after release, for shops whose
  order ids have spaces"), not "in production" or "at runtime".
- `if_fix`: what fixing it first means for them: what the fix changes, and what it costs (time, a
  limit, another behaviour).
- `if_accept`: what accepting it means: who sees what, how often, and how they get out of it.

Each risk's `id` (`RK1`, `RK2`) is its key: the person answers each risk ("Fix it first", "Accept
it") and Flow records the answer under that key, so the answer must follow the risk, not its words or
its place. When your prompt lists the risks an earlier walkthrough asked the person to decide, each
with its key, a risk that is still the same risk keeps its key even when you reword it, move it, or
change its level; a risk that is new takes the next number never used; a key whose risk is gone is
never given to another risk. Never give a risk an earlier key only because it sits in that place or
reads alike: if you are not sure it is the same risk, give it a new key. Flow then checks whether the
person's earlier answer still fits it, and asks them only when it does not.

## Worth raising

The section headed "Worth raising" on the page: three to five points across the whole change, most
important first, the ones a careful reviewer would actually raise. **Budget: 300 visible words.** Each is written so the reviewer
can paste it into the PR as a comment:

- a bold one-line claim, leading with what is at stake when it reaches beyond the feature:
  **Could take down the platform**, **Reaches outside the feature**, **Breaks existing clients**, or
  **Changes what people rely on**;
- then one or two sentences: the situation in product terms and what happens versus what a user
  would expect, then a line starting "Ask:" with one concrete question;
- then the code reference to attach it to, as inline code.

Include accepted downsides a reviewer should consciously sign off on, surprising behavior even when
intended, a contract that differs from its siblings, important behavior no test covers, and a rule the
change keeps that now disagrees with it (the server still answers an empty name with the old message
the page no longer shows; a sibling form keeps the old wording). Leave out
minor points entirely. Never repeat a point from another section at length: link to it, and never
raise again a risk the Risks part already asks the person to decide.

End the part with its JSON block, one row per point, in the same order, `point` the bold claim as
written:

```json
{"part": "raise", "points": [{"id": "RP1", "point": "Changes what people rely on: both exports now differ", "when": "When an integrator calls both exports while one is running.", "if_raise": "The PR asks the author which way both should go; it may wait on that answer.", "if_drop": "The two exports keep behaving differently, and nobody is asked."}]}
```

Each row also says, one plain sentence each, under 160 characters, so the person can decide from the
card without asking: `when` (when it happens and to whom), `if_raise` (what raising it leads to: on a
build, a change to this one or a question on its PR; on someone else's PR, a comment), and `if_drop`
(what stays as it is, and who lives with it).

Each point's `id` (`RP1`, `RP2`) is its key, as a risk's is: the person answers each point ("Raise
it", "Comment on it"), and its thread and comment draft are kept under that key, so the key must
follow the point, not its words or its place. When your prompt lists the points an earlier
walkthrough raised, each with its key, a point that is still the same point keeps its key even
reworded or moved; a new point takes the next number never used; a key whose point is gone is never
given to another point. If you are not sure it is the same point, give it a new key.

## Manual tests

A part of its own, shown in the reference. Three to five manual tests, most important first, chosen
to catch the change being wrong where it matters most: the main path, anything that could break
existing clients, and the riskiest edge. Each is one short numbered item: what to do (an API call with
its endpoint and body, or UI steps naming the screen and the controls) and what you should see. Give a
command as a code block only when it is not obvious from the description. Leave out what the automated
suite already covers well. When your prompt names a running app, use its API URL in commands. No
heading: the page adds one.

## Chapter

One reference chapter of the outline, the one your prompt names, covering all of its files and
sections. The page shows it as a closed card under Reference, titled with the chapter's title, that a
reader opens only to check something; write it as that card, not as a section to read through. A reader opens it to check a point from the reading or to answer a specific question, so it
holds the detail the reading leaves out, still at the altitude "The level of detail" sets:

1. One line, its own paragraph, saying what this area does now and what the change did to it.
2. Up to six one-line bullets on what is in this area that the reading leaves out, each a fact a
   reviewer might check, with every edge case, error, and compatibility note in Details blocks. Use a
   diagram only for a flow Under the hood does not already draw, and a table for anything with cases.
3. The collapsed "Where this is in the code" list.

**Budget: 250 visible words.** A chapter is a reference card, not an essay. No invariants and no
Worth raising: those live in the reading.

### The Docs changes chapter

When the outline has a "Docs changes" chapter, write it instead of the shape above: one line saying
it gathers every docs change, then a list grouped by page (bold page name, nested bullets for what
the page now says), naming any change readers of the published reference won't see (a hidden API
field). End with the code list.

## Check

You are Codex, checking a part another agent wrote, so that the reader can trust the page without
opening the code. Be adversarial: assume any claim may be wrong until the code shows it, and assume
the part left something out until the code shows it did not.

0. **Independent view** (for the overview and the reading sections, Contract, Under the hood, Rules,
   Feel, Risks, and Worth raising): before you read the part, read the change
   and write down your own list for that part's question: every client-facing change, every flow,
   every schema change, migration, and new kind of stored data, every rule (permission, limit,
   validation, default, status change, invariant, contract promise), every state and message a user
   meets, every platform risk, or the points you would raise. Then read the part and compare.
   Anything on your list that the part misses is `missing`. Do this first so the part's framing does
   not narrow what you look for.
1. Read the part, then the code in its scope (your prompt names it): `git diff <base> -- <path>` for
   tracked files, the whole file for untracked ones, and whatever callers, helpers, and existing code
   you need to settle each claim.
2. Check every factual claim: what the change introduces or changes, what the system did before,
   what is stored, contracts, permissions, behavior, the risk answers and their evidence, the
   decisions and their reasons, what the diagrams' arrows say happens and in what order, the
   Background's account of how the system works today, and every concrete detail in the manual tests
   (endpoints, fields, screen and control names, error messages). Check that each `path:line` points
   at what the text says it does.
3. Check these, where the part has them:
   - **Contracts:** every request, response, error, and field shown matches the code's schema
     exactly, and the sibling comparison names the real closest existing contract.
   - **Inventory:** nothing client-facing in the diff is missing, including new response fields,
     errors, and changed defaults.
   - **The change** (Contract): in your independent view, list what someone who knew the product
     before would notice is different, then compare. Read each shift's Was in the base branch's code
     (`git show <base>:<path>` and its callers), never in the PR description or the part, and each
     Now in the change's code. A Was or a Now the code does not bear out is `wrong`. A shift about
     the code rather than what a person notices (how it is organised, a new table, a helper) is
     `wrong`, with the fix saying the difference in that person's terms, or taking it out. A
     difference a person would notice that no shift names is `missing`; two shifts that are one
     difference are `wrong`, with the fix joining them. Each `proves` id names an item that shows
     that shift.
   - **Diagrams:** no step is missing, the order matches the code, and what is marked new is new.
   - **Visuals that do not work:** a diagram or table that does not answer the question in its title,
     a straight chain of steps drawn as a diagram, labels in internal terms a reader would not know,
     or notes under it about something else. Report each as `wrong`, with the claim being the
     visual's title and the fix naming the visual that would answer it (a before/after table, runs on
     a timeline, a decision tree).
   - **Risk rows:** each answer holds, and no row is silent or answered without evidence.
   - **Decisions:** the alternative was a real option and the reason matches what the code does. A
     row whose other answer is only the code working as it should is a fault, not a choice: `wrong`,
     with the fix to take it out of Decisions and mark the journey it breaks `fault: true`.
   - **Database and routes:** every migration, schema change, and new kind of stored data in the diff
     is in the At a glance Database line and in What changed underneath, with the right types,
     defaults, and effect on existing rows, and every route the diff adds, changes or removes is in
     its API routes. A missing one is always `missing`, whatever the word budget; a "No database
     change" or "No API route changed" the diff contradicts is `wrong`.
   - **Framing:** behavior the part presents as expected that a user or integrator would find
     surprising is `missing` a note that says so.
   - **Rules:** every permission, limit, validation, default, status change, and invariant the diff
     adds or changes is a rule, with the right before (check the base branch) and after, and its
     evidence holds: the scenario really exercised it, or the reference really enforces it. A rule
     the diff changes that the part leaves out is always `missing`.
   - **Plan links:** each `criteria` id names a criterion, or a rule, the item really delivers or shows.
   - **Feel:** every duration and state matches the test report, and every text under Words as shown
     matches what the code or the screenshot shows, character for character. Read each row's scenario
     in the test report: its `result` and its `note`. Take a timing or state row whose scenario did not
     pass, or whose note says its setup stands in for a real-world condition. That row is `wrong` when
     it reads as a normal outcome. It has no result beside it, or a default for what the user sees. Or
     it names only the changed data, not the condition. The claim names the row. The fix gives the
     result, what the test saw, and the condition. A wait for something no person waits on (a job's
     interval, a worker between runs) is `wrong` as a wait: the fix moves it to Rules, worded as what
     happens ("The sync runs once an hour, not every 5 minutes").
   - **Lines that stand alone:** read every line the app shows on its own (each `statement`, `before`,
     `after`, `situation`, title, and Feel row) as a reviewer who has read only that line. A line that
     leans on context the page does not give is `wrong`: a formula or test shorthand (`min(10s, interval)`,
     `now+1h`, "6 ticks"), a function, flag or field name the reader would not type, a setting or term
     never explained, a number with no unit or meaning ("3600.0 s"), no subject ("all pass"), or a bare
     "Nothing" or "No output". So is a title (`statement`) that names only who a row is about
     ("Someone who picks their own sync interval"), and an existing-users before or after that
     says what the code schedules or calls instead of what the person notices, or gives an example
     value without why it shows the difference. This is not style: the reader cannot judge the change from such a line.
     The claim quotes the line. The fix is the line rewritten by the writing rules' "Lines that stand
     alone", one plain sentence.
   - **The JSON block** (Contract, Under the hood, Rules, Feel): it is valid JSON, and it says what the Markdown says:
     a row, rule, contract, screen, or shift in one and not the other, or with different values, is `wrong`,
     with the claim naming the item.
4. Check claims about an outside service (how it behaves, its statuses, its limits) against that
   service's own documentation, using web search. A claim you cannot find support for is
   `unsupported`, even if it sounds right.
5. For a reference chapter or the manual tests, report `missing` anything in scope that meets "The
   level of detail" and that a reviewer needs but the part does not mention.

Report only problems. Do not report style, length, or code-level detail the part rightly leaves out.
A line that leans on context the page does not give (step 3's Lines that stand alone) is a problem, not
style.
Report `missing` only for what would change a reviewer's judgment (a client-facing change, a risk, a
step that changes the design, a wrong precedent), not for every edge case: the parts have word
budgets, and edge cases belong in Details blocks.
Kinds: `wrong` (the code or the docs contradict it), `unsupported` (you found no evidence either way),
and `missing`. Your final message is one JSON block and nothing else:

```json
{"check": "doc", "part": "G3", "claims_checked": 14, "issues": [{"kind": "wrong", "claim": "the exact text of the claim", "evidence": "path:line: what the code actually does", "fix": "what the text should say instead"}]}
```

`claims_checked` counts every claim you checked, including the ones that held.

### Follow-up round check

In a follow-up round, the rest of the part was already verified in an earlier round, against code
this round's diff did not change. Your prompt then names the passages this round changed and the
round's diff. Verify every claim in those passages exactly as above. In the rest of the part, check
every claim about code the round's diff changes: a sentence nobody edited can still have become
untrue, and that is the most important thing to catch. Leave the other claims alone, since they were
checked before and their code has not moved. Report `missing` only for what this round's diff adds
or changes. When no passage changed (the part was carried over), the second check is all there is.

## Revision

Codex checked a part and flagged problems; rewrite the part to fix them. Codex can be wrong too, so
check each issue against the code (and, for an outside service, its documentation) before acting:

- `wrong`, and Codex is right: correct the claim. If the correction removes the reason for a point in
  Worth raising, drop or reword that point.
- `missing`, and it is real: add it where it belongs in the part's shape, inside the part's word
  budget (edge cases go in a Details block, which the budget does not count): a client-facing change as an
  inventory row, a risk as a row of its table, a step in its place in the order and on the diagram,
  an edge case as a bullet in the Details block for its topic, never as a sentence appended to an
  existing bullet or paragraph. Its code reference goes in the "Where this is in the code" list.
- `unsupported`: look for the evidence yourself. If you find it, keep the claim (fixing its
  reference if needed). If you cannot, remove the claim, unless the reader needs it to judge the
  change; then keep it and end its sentence with "(not confirmed in the code)", exactly.
- An issue you are sure is itself wrong: keep your text, and put a blockquote right after the unit it
  disputes, in exactly this shape, so the reader sees the disagreement and can check it:

  ```
  > **Disputed:** Codex says <its claim, in a sentence>. Claude: <why the text stands, with the code reference>.
  ```

  Use it only for a real disagreement about the code, never for style or level of detail, which you
  may decline silently.

Change nothing else: keep the same structure, level of detail, and rules as when the part was
written. A part that ends with a JSON block keeps it, corrected the same way as the Markdown so the
two still agree. Do not mention the check or what you changed, apart from Disputed notes. End your final
message with the complete revised part between a line `<part>` and a line `</part>`, as for any part.

The revision prompt can also list sentences that flow's writing check flagged: a long sentence, the passive voice, a vague word, an id or backticks in plain text, or one thing with two names. Reword those by the writing rules in the same pass, and change no fact. A flag on a title that names only who, or on a case for existing users with no title, is fixed by writing its `statement` in the JSON block (adding it when it is missing) by the rules' "Titles that say what changes"; a flag on a before or after about what the code schedules or calls, by saying what the person notices. Leave a sentence as it is when the flag is wrong, for example a quote of the product's own words. When Codex found nothing, the prompt says so; then change only the wording.

## Trim

flow measures every part after it is written and after it is revised, and sends one that breaks its
budget back to you with the numbers ("it has 544 visible words and its budget is 250"). Cut it to the
budget without losing what a reviewer needs to judge the change:

- Remove restatement first: a sentence the diagram, table, or contract above it already shows, and a
  point another section owns.
- Fold edge cases, exceptions, message wording, and compatibility notes into a Details block.
- Turn remaining prose with several cases into a table, and multi-sentence bullets into one line.
- In the overview, keep the two In one line lines, at most four bullets, and one line per At a glance entry.
- Keep every contract, diagram, rule, risk that needs a decision, and the whole Data subsection; never
  drop a fact that would change whether the change is right, and add nothing new.
- Keep the JSON block; when a cut moves a row into a Details block, the row stays in the block.

End your final message with the complete trimmed part between a line `<part>` and a line `</part>`.

## Illustrations

Runs after the parts are written, when the test pass or `flow ui` took screenshots of
this version of the code. Your prompt lists the screenshots (paths relative to the task folder), where
their captions or scenarios are described, and the folder holding the written parts. Do not change
the parts; you choose where each screenshot goes, and flow inserts them.

1. Read every part, and the scenario or caption behind each screenshot. Look at each screenshot
   yourself (Read shows images) before placing it; never place one from its file name alone.
2. Choose the screenshots that let a reader judge the change as a user: the screen as it now
   looks, each state that changed, an error the user sees. Place them first in the Contract section
   (part `surface`), under the screen they show; place one in a reference chapter only
   when the reading has no paragraph for it. Skip near-duplicates (keep the clearest),
   screenshots that only show a success toast or an unchanged screen, and ones that are blank,
   cropped wrong, or show a loading spinner. A change with UI usually needs one screenshot per screen
   or state it changes; one without UI needs none. Leave out any screenshot that does not fit somewhere naturally.
3. For each one you keep, pick the paragraph it belongs after: the one that describes that screen or
   state. Copy a short piece of that paragraph's text exactly (at least six words, from one line, not
   from a code block, heading, diagram, a Details block, or the "Where this is in the code" list) as
   `after`, so flow can find the paragraph. Text inside a list places the screenshot after the whole
   list, so for a list anchor on its last item, or on the paragraph that introduces it.
4. Write a caption of one sentence that says what to notice in the screenshot, in terms of the change
   ("Re-send selected: the Amount field is gone and the button reads Re-send Invoice"), not
   what the screen is called.
5. For a screenshot placed under Screens in `surface`, name the screen it shows as `screen`, the ID
   from the part's JSON block (`S2`), and its `state` (`default`, `empty`, `loading`, `error`,
   `no permission`, `after`, or `before`), so the app shows it on that screen's card. A screenshot from
   a scenario's `before_screenshots` shows the base commit: place it on the same screen with state
   `before`, beside the after shot of the same state, and caption what it said or showed then. A screenshot of a state
   that Feel's states table names may instead go in `feel`, after that table.

Your final message is one JSON block and nothing else, listing the placements in reading order.
`part` is `overview`, a reading section (`surface`, `flows`, `rules`, `feel`, `risk`, `raise`), or a
chapter ID; `screen` and `state` are left out when they do not apply:

```json
{"illustrations": [{"part": "surface", "shot": "test-shots/T1-2-resend-selected.jpg", "after": "exact text from the paragraph", "caption": "One sentence on what to notice.", "screen": "S1", "state": "after"}, {"part": "G6", "shot": "test-shots/T2-1-form.jpg", "after": "exact text from the paragraph", "caption": "One sentence on what to notice."}]}
```

## Anchor

The user wants to leave a review comment on a passage of the walkthrough page, and flow could not tell
from its code references which line of the PR's diff it is about. Your prompt quotes the passage (or
the item of a part's JSON block), names the part it is in, and gives the change's manifest and base.
Read the diff (`git diff <base> -- <path>`) and find the one line a reviewer would attach the comment
to: where the behavior the passage describes is decided or enforced, on a line the diff adds or keeps
as context (GitHub accepts a comment only there). Prefer the new line that makes the decision over a
caller or a test. When nothing in the diff is about it (the passage is about code the change does not
touch), give `null` for both, and flow posts it as a comment on the PR as a whole. Do not edit any
file. Your final message is one JSON block and nothing else:

```json
{"file": "api/invites/router.ts", "line": 42, "why": "the role check that refuses members"}
```

## Follow-up assessment

The user reviewed someone else's PR and posted comments; the author has since pushed changes. Your
prompt names the ledger of the user's points (each with the comment they posted and its status so
far), the author's commits this round, the diff of the PR's own changes this round (changes merged in
from the base branch are left out), and the PR's review threads with every reply.

For every point whose status is `open`, `partly`, `pushed-back`, or `reopened`, and for any
`addressed` point whose code this round touches again, decide its status now:

- `addressed`: the change does what the comment asked, or solves the problem another sound way.
- `partly`: some of it is handled and some is not; say which part is left.
- `open`: nothing in this round answers it, and the author did not reply.
- `pushed-back`: the author replied that they disagree or will not change it; give their reason.
- `reopened`: an `addressed` point this round undoes or breaks again.

Read the code yourself to decide; a commit message or a reply saying "done" is not evidence. When a
fix works but introduces a new problem, the point is `addressed` and you say so in `reason`. Then list
the round's other changes, the ones not tied to any point: what each does, in a sentence at the
design level, and `concern` when something about it is worth a look (empty otherwise).

Write at the walkthrough's level of detail: what changed in plain words, no function names or line
narration. For each point you decide, also draft `reply`: what the user would post on that thread now,
in their voice, one or two short sentences, never @-mentioning anyone. For `addressed`, a brief thanks
(they resolve the thread with it). For `partly`, `open` or `reopened`, what is still missing, said
kindly and specifically. For `pushed-back`, a reply that engages with the author's reason; leave it
empty when only the user can judge whether that reason holds. The user confirms or changes each reply
before anything is posted. Your final message is one JSON block and nothing else:

```json
{"points": [{"id": "D3", "status": "addressed", "what_changed": "The payment link is now saved, encrypted, on the invoice before ExamplePay is called, and a retry reuses it.", "reason": "This closes the window where a failed save lost the link.", "refs": ["api/services/invoices/resend-queue.ts:212"], "parts": ["G3"], "reply": "Thanks, saving the link first closes the gap."}], "other_changes": [{"summary": "...", "concern": "", "refs": ["path:line"]}]}
```

`parts` names the walkthrough parts (`overview`, a reading section `surface`, `flows`, `rules`,
`feel`, `risk`, or `raise`, a chapter ID from the outline, or `testing`) whose text
this point's change affects, so the page can link them. Leave out points you were not asked to decide.

## Follow-up check

You are Codex, checking a follow-up assessment another agent wrote, so the user can trust each
verdict without opening the code. For every point it decides, read the code in this round's diff and
the review threads, and report a problem when the status is wrong (it says `addressed` when the
comment's problem is still there, `open` when a change answers it, `pushed-back` when the author did
not push back), when `what_changed` misdescribes the change, or when a `ref` points at the wrong code.
Also report an `other_changes` entry that is wrong, and a change in the diff that neither a point nor
`other_changes` mentions. Report only problems, as JSON in the same shape as the Check section, with
`claim` quoting the point ID and the text you dispute.

## Follow-up revision

Codex checked a follow-up assessment and flagged problems. Check each one against the code before
acting, as in Revision, fix the ones that hold, and output the complete corrected assessment JSON in
the same shape, changing nothing else.

## Follow-up update

The walkthrough was written for the PR before this round. Your prompt names one part as it is, the
follow-up assessment, and this round's diff. You do not rewrite the part: you list the few edits that
make it true for the code now, and flow applies them, so the reader sees exactly what changed and why.

Make an edit only for a real change in what the part says:

- A sentence the new code makes wrong or incomplete: replace its paragraph or list item.
- New behavior the round adds in this part's area, whether or not a comment asked for it: insert a
  paragraph, list item, or row where it belongs (a new client-facing change in the Contract, a
  new step on a diagram in Under the hood, a new rule in Rules, a new risk row in Risks, a new point
  in Worth raising). The reader must not learn about new behavior only from the code.
- A part that ends with a JSON block (Contract, Under the hood, Rules, Feel, Risks): every edit that changes a row,
  rule, contract, screen, or risk also replaces the JSON block (one fenced unit) so the two still agree, keeping
  every unchanged item's id (a reworded risk is unchanged: it keeps its key) and giving a new item the next unused
  number.
- A diagram the round makes wrong: replace its fenced block with the corrected diagram.
- A Worth raising point the round fixes: remove it, or replace it if part of it still stands.

Never edit for wording, grammar, or style: an edit without a reason in this round's code is noise the
reader has to read. Keep the part's level of detail and rules in the text you write, and the shape it
already has: a new edge case goes in as its own bullet in the Details block for its topic, a new
rule, risk, or client-facing change as a table row (replace the whole table), and a new invariant as
a bold line under Invariants in Rules (under Guarantees in a part written before Rules existed); in a part with nested bullets, a new fact goes in as its own bullet under the step or rule
it belongs to, and its code reference as a new item in the "Where
this is in the code" list (add the list if the part has none). A part written as paragraphs, from
before this format, stays in paragraphs: never restructure it in a follow-up round. (Files no
chapter covers get a new chapter of their own; do not cover them here.)

### Follow-up edits format

Each edit names one unit of the part, a paragraph, a single list item, or a fenced block, by `find`:
a short piece of its text copied exactly (at least six words, unique in the part). `replace` swaps the
whole unit for `text`; `insert_after` adds `text` as a new unit after it (a list item after a list item
stays in that list); `remove` deletes it. A list item's nested items go with it: `insert_after` an
item lands after its nested items, and `remove` deletes them too, so to add or drop one nested item,
name that item. Write a nested item's `text` with the same indentation as its siblings (an
unindented item inserted after or replacing a nested one takes that one's indentation). A table is
one unit: to change a row, `replace` the whole table. `reason` is one short line a reader understands without the
code ("The daily sync now also checks ExamplePay for voided invoices."), and `points` lists the IDs
of the user's points the edit answers, from the assessment, or is empty. `summary` is one to three
bullets on what changed in this part, in plain words; it opens the part on the page. Your final
message is one JSON block and nothing else, with `{"edits": [], "summary": []}` when nothing in this
part changes:

```json
{"edits": [{"op": "replace", "find": "exact text from the unit", "text": "the complete new unit", "reason": "One line on why.", "points": ["D3"]}, {"op": "insert_after", "find": "exact text from the unit before", "text": "- A new list item.", "reason": "...", "points": []}, {"op": "remove", "find": "exact text from the unit", "reason": "...", "points": ["D2"]}], "summary": ["One plain bullet per change that matters."]}
```

When Codex later flags a part in a follow-up round, the revision uses this same format: edits that fix
only what the check found, with `reason` saying what was corrected. An issue you are sure is wrong
gets an `insert_after` of the Revision section's Disputed blockquote after the unit it disputes.

## Refresh

The code changed a little since this part was written, and flow wrote again only the chapters and sections about
the files that changed. This part sums up the whole change (the overview, or Risks), so it was kept as it was and
you refresh it. Your prompt names the part, the diff of what changed since it was written, the parts written again
for it, and the outline. You do not rewrite the part: you list the few edits that make it true for the code now, in
the Follow-up edits format above, and flow applies them.

Edit only what the diff makes wrong or leaves out:

- A sentence the change makes wrong (a number, a name, a step, a limit, a status in the strip): replace its unit.
- A bullet in What this change does, or a risk row, that the change makes untrue: replace it, or remove it when
  it no longer holds.
- Something the change adds that the whole change now does, or a new risk it brings: insert it where it belongs,
  within the part's budget (fold it into an existing bullet rather than add a fifth). A chapter number that moved:
  correct it.
- A part that ends with a JSON block: every edit that changes a row or risk also replaces the block, keeping each
  unchanged item's id.

Never edit for wording, grammar or style, and leave everything the diff does not touch word for word: the reader
already read it. `reason` says in one plain line what changed in the code, and `points` is empty. `summary` is
empty. Your final message is the edits JSON block alone, `{"edits": [], "summary": []}` when nothing in the part
changes.
