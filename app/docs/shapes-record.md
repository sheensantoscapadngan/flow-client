# Record data shapes (record track, as of 09894f0 and 423ec08)

These are the shapes for design.md section 19. They are built by `lib/flowrecord.py` from the ids in
`shapes-behaviour.md`.

## `record` in GET /api/tasks/<id> and `flow status --json`

```
record: {behaviours, decisions, evidence, repo,
         summary: {decisions, open, behaviours, proven, stale, threatened, conflicts}}
```

- `summary.decisions` counts current decisions. `open` counts unanswered ones (plan Q, undecided triage).
- `behaviours` and `proven` leave out findings and dropped behaviours. `threatened` counts everything.
- Every entity has `id` (the task's own D2 id) and `uid` (`<task>/<id>`).

### Behaviour

```
{id, uid, question: behaves|looks|feels|rules, statement, before, after, source: plan|walkthrough|finding,
 origin: intended|built|threatened, kind (criterion|scenario|journeys|screens|outputs|contracts|existing_users|
 rules|states|waits|copy|finding), section, change, criteria:[A ids],
 status: intended|built|proven|threatened|dropped, decisions:[ids], evidence:[ids],
 delivered_by:[built ids] (criteria only), severity/title (findings), how (scenarios), where?,
 situation? (existing_users only)}
```

A case for existing users (`kind: existing_users`) has `situation`, who it is about, always present (empty when the
walkthrough gave none), and its `statement` is its title: the walkthrough row's own `statement`, else "<situation>:
<after>". Records from before 2026-12-17 have no `situation` and only who in the statement; the app reads those as
`situation` and titles them "<who>: <after>" (`app/src/shared/record.ts existingTitle`), never rewriting the store.

A contract (`kind: contracts`) has its response as `after`. One the walkthrough marks as changed, with its `before`
(`{request, response, errors}`), has its request and response from before the change as `before` and from after it as
`after`, so the two can be shown side by side; records from before 0.5.0 have only the new response.

`where` is the label of a row Flow names from a label and words: a screen (`S*`, its screen), a line of copy (`FC*`,
where it shows; a criterion's `A*.C*`, when it shows), a JSON key or another change underneath (its key or name). The
statement then reads as a sentence on its own ("An Invite button opens a dialog", `Shows "No invites yet"`), and the
app shows `where` as a small tag before it. Records from before 2026-12-17 have no `where` and say both in the
statement, "<label>: <sentence>"; the app splits a short label off such a statement when it shows it
(`app/src/shared/rowlabel.ts`) and never rewrites the stored record.

Ids:
- Plan criteria are `A*`. A plan scenario `T*` counts as a behaviour only when it proves no criterion (older
  plans).
- Walkthrough items are `J`, `S`, `O`, `C`, `U`, `R`, `ST`, `FW`, `FS` and `FC`.
- Findings use their key.

Status, checked in this order:
1. **dropped**: a current decision drops it.
2. **threatened**: a finding, or fresh evidence that fails.
3. **proven**: something was seen running (a `test` or an `observation` piece, its facets' too), and every piece
   seen running holds and is fresh. This is the app's evidenceState rule: a fresh "unsure" piece (an extra check
   that could not run, or a code check's doubt) leaves it not proven, and a stale piece seen running makes it out of
   date. Neither is proven, so each falls through to built or intended. A code check, a contract comparison or
   Flow's reading of a file never proves a row (0.5.0): a row with only those is `built`, whatever their age.
   `summary.stale` counts the out-of-date ones: no fresh piece fails or is unsure, some piece seen running is stale,
   and one holds.
4. **built**: the walkthrough has it, or implement is done.
5. **intended**: none of the above.

### Decision

```
{id, uid, subject, question, settles: behaves|looks|feels|rules|null, options:[], chosen, recommended, why,
 who: user|reviewer|claude|claude-recommended, at,
 source: plan|plan_review|deviation|review_fix_loop|discuss|triage|followup|walkthrough|recorded,
 ref:{file, anchor}, from:{conversation:"discuss-<session>", kind, turn (1-based), quote}|null,
 about:[behaviour ids], supersedes, superseded_by, conflicts:[ids],
 conflict_details:[{id, card, card_title, question, chosen, at, why}],
 check:{at, verdict: clear|conflict|failed, error?}|null (recorded only),
 replaces:[ids] (what its conflict check found it answers again), settled?:[{decision, with}],
 status: open|current|superseded, pending, kind: behaviour|build|process,
 expect:[{id: "E1", what, via: test|screen|timing|mock|output, from?: behaviour id, state?, refs?}],
 followed:{state: followed|not_followed|unchecked|stale|null, why, refs:[evidence ids], checked_at, instead?}|null,
 when?, outcomes?:[{option, then}]}
```

An open plan question may carry `when` (when its answer starts to matter, and to whom) and `outcomes` (what each
answer means, one per option it says something about), each at most 240 characters, from the plan-task skill
(lib/flowrecord.py `decision_context`; also on the status's plan questions). A decision from before them has neither.

Whether a decision is followed (`expect`, `followed`) comes from what was seen running, never from reading
the code:
- `expect` is what someone would see if the decision is followed. plan-task writes it on each plan question,
  draft-record on a decision drawn from a conversation, and a person may give it when recording one. A decision
  with none given takes one per behaviour it is `about` (`from` names the behaviour), judged by that behaviour's
  evidence. `expect: []` is a decision nobody could see.
- The test pass shows each expectation. A scenario lists the ones it shows in `decisions`
  (`["plan:Q1/E1"]`; a bare decision id covers all of its expectations; a `<card>/` prefix is accepted). An
  observation may carry `decisions` too (POST /api/evidence).
- Only a test, an observation or CI counts as seen. Each expectation's `state` and `refs` come from its seen
  evidence, under the proven rule:
  - every piece holds and is current → `followed`;
  - a current piece fails → `not_followed`, with `instead` (what the failing test saw);
  - some piece holds but the code changed since → `stale`;
  - nothing seen, or a current piece couldn't show it → `unchecked`. "Only checked in the code, not seen
    running" when only a code check or contract backs it.
- The decision takes the worst of its expectations, in that order: not_followed, unchecked, stale, followed.
  `why` is plain words with no ids ("Seen in the test “Blank name”."); `refs` are the evidence ids it speaks
  of; `checked_at` is when the latest seen piece ran.
- `followed` is null for open and superseded decisions, for calls on a review's findings (triage, the fix loop,
  follow-up), and for `kind: process`, a decision about the work,
  not the product ("Which change should the proof run build?"). process has `settles: null` and `expect: []`.
  The plan's or the person's `kind` wins; otherwise a plan or recorded question about a run, a milestone or the
  card is process.
- `state: null` is a current decision given `expect: []`. Its `why` says nothing you could see shows it. A
  decision with no `expect` given and no behaviours to take one from is `unchecked`: nothing says yet what to
  look for.
- `summary.decisions_followed` is `{followed, not_followed, unchecked, stale}` over current decisions.
- A plan turn that answers several questions ("Q1: … Q2: …") is quoted for each in `from.quote` only up to the
  next label.

- Open decisions come first.
- Ids look like `plan:Q1`, `plan-review:PLAN-1`, `deviation:1`, a finding key, `discuss:D1`,
  `walkthrough:DC1` or `rec:N`. A repeated subject gets `#2`.
- A recorded decision's `subject` is its id, except an answer to a walkthrough risk card, recorded with the risk's
  key (`risk:RK2`, POST /api/decisions `subject`), a point worth raising's (`raise:RP1`), or a fault's the Behaviour
  page does not show (`fault:DC2`, app/docs/shapes-decisions.md); any other value is refused. A later answer under the
  same subject supersedes it, however the risk is worded by then.
- A conflict with a decision on another card has the id `<card>/<id>`.
- `from` is filled in automatically for discuss and thread decisions, with the last user turn before the
  decision.

### Evidence

```
{id, uid, kind: test|codex|contract|observation, proves:[behaviour ids], result: holds|fails|unsure,
 observed, media:{video, screenshots:[task-folder-relative]}|null, at, fresh}
```

GitHub's checks are not evidence (0.4.3): they prove no behaviour, and the app shows them only in the pull request
sheet. A record built before then may still hold `ci` items; the app hides them.

Fields each kind adds:
- **test**: `scenario`, `name`, `project_check` (one of the repository's own checks, shown nowhere), `expected`,
  `raw_result`, `steps:[{name, ms}]`, `states_seen` and `decisions` (the
  decision expectations the scenario shows, as the report lists them).
- **codex**: `section` and `check {claims, flagged, unconfirmed, disputed, doubts}`.
  - `doubts` is `[{kind: disputed|unconfirmed, items:[row ids], text}]`, one per Disputed note or claim "(not
    confirmed in the code)" in the part, with the ids of the part's rows it is about. Only a part with rows (its
    JSON block) and at least one doubt has it.
  - When every doubt names its rows, the part's check is two pieces. `codex:<part>` holds for every row it
    checked. `codex:<part>:doubt` is unsure for the rows named in a doubt, and its `observed` is the doubt's
    own words.
  - A check with no `doubts` (written before them), or with a doubt that names no row, stays one piece: unsure
    for every row of the part.
- **contract**: `sibling`.
- **observation**: `who: "user"`.

Ids look like `test:T1`, `codex:rules`, `codex:feel:doubt`, `contract:C1`, `ci:<workflow>/<name>` or `obs:N`.

## Needs-you item for a decision conflict

A conflict adds this item to `needs_you`:

```
{code: "decision_conflict", title, label, detail, action: "decisions",
 items: [{key: decision id, label: "X conflicts with 'Y' (decided 2026-12-03, card 'Z')", with, why}],
 decisions:[ids]}
```

- The card's phase becomes `needs_you`, unless the card is planning, running or finished.
- An event goes out too: `{type: needs_you, code: decision_conflict, decision, conflicts}`.

A current decision seen not followed adds, the same way:

```
{code: "decision_not_followed", title, label, detail, action: "decisions",
 items: [{key: decision id, label: "X is not followed", instead}], decisions:[ids]}
```

## API

### GET /api/record?repo=&q=

Returns:

```
{query, repo,
 cards: [{card, kind, title, repo, ticket, branch, pr:{url, number, title, state}, merge_commit, saved, live, summary}],
 hits:  [{kind: decision|behaviour|evidence, id, card, title, repo, pr, merge_commit, score, at, entity}]}
```

- It searches the store (finished cards) and every card in progress.
- Matching is plain text: stopwords are dropped, and at least 60% of the query's words must match.
- Results are ranked by score.

### POST /api/decisions

Body: `{task, question, chosen, why?, options?, about?, from?:{conversation, turn, quote?}, supersedes?, settles?,
kind?: behaviour|build|process, expect?:[{what, via}]}`

- Returns the decision as stored, after the conflict check.
- An answer to one of the walkthrough's risks (`question` `Risk: …`) on a build answered **Fix it first** also has
  `fix`: `"pending"` (written into the discussion's notes as a fix to make, made with the findings' fixes) or
  `"waiting"` (Flow holds the discussion now; it is written once that work ends). Any other answer to that risk takes
  a fix not made yet back out. bin/flow `sync_risk_fixes`.
- `after_build?: "asked" | "plan_edit"`: a change in what a built change does (design.md section 25, Change what it
  does; `plan_edit` is Make the code match after a hand edit of the plan). Refused with 400 on a change not built
  yet ("change its plan instead"). Stored on the decision; the returned decision also has `fix`: `"pending"` (a
  `change` point in the discussion's notes, `change_of: <decision id>`, made as the findings' fixes are, and it
  brings plan.md in line citing the decision), `"waiting"` (written once Flow's current work ends) or `"held"` (its
  check said it changes what the change is for: `check.direction`, plain words; `flow change --here` sets
  `check.here` and makes it, `flow change --new-card` supersedes it). bin/flow `sync_change_fixes`.
- The conflict check is an agent pass, so the call takes seconds.
- A bad body gets a 400 `{error}`.
- To resolve a conflict, record a new decision with `supersedes`. A new decision that answers the same question as
  an earlier one of the card settles it too, with no `supersedes` (see "A newer decision settles a conflict").

### POST /api/evidence

Body: `{task, proves:[ids], decisions?:[decision ids, or id/E2], observed, result?: holds|fails|unsure, screenshot?}`

- `proves` may be empty when `decisions` names what it shows.

- Returns the observation.
- `screenshot` is either an attachment id (upload it first with POST /api/tasks/<t>/attachments) or a path inside
  the task folder.

### POST /api/tasks/<id>/record/draft

Reads one of the card's conversations and proposes what it settled (skills/draft-record, a cheap read-only agent
pass). It records nothing: the app confirms a proposal through POST /api/decisions or /api/evidence. API level 2
(`flowops.API_LEVEL`); on an older engine the route answers 404 and the app shows the fields instead.

Body: `{session, said?, hint?, proposal?, item?:{observed, source}}`

- `session`: `plan`, `discuss`, `stack-init` or `thread:<key>`. It is required. A conversation the card has
  not had gets a 400.
- `said`: words typed into Record a decision ("Say what was decided").
- `hint` with `proposal`: a one-line change to a proposal ("make it 30 days").
- `item`: Add as evidence, the thing seen in words and where it came from (`mock:<name>`, `screenshot`).
- It reads the last 12 turns, with the plan's criteria, the card's behaviours and current decisions, and, on a
  review card, its findings.

Answer: `{proposals: [...], from_turn, conversation}`, at most 3 proposals, none when nothing was settled.

```
decision: {id, kind:"decision", question, chosen, why, alternatives:[], about:[behaviour ids], settles?, supersedes?,
           decision_kind?: behaviour|build|process, expect?:[{what, via}], quote, turn, from:{conversation, turn, quote}}
finding:  {id, kind:"finding", title, detail, where?, severity: high|medium|low, quote, turn, from}   (review cards)
evidence: {id, kind:"evidence", about:[behaviour ids], shows, source?, holds, result: holds|fails|unsure}
```

- A decision or finding is kept only when its `quote` is words the person said (a turn, `said` or `hint`).
  `from.turn` is null for `said` and `hint`.
- Recording a proposal passes `decision_kind` as the decision's `kind`, and `expect` as is.
- A decision whose `chosen` repeats a current decision is dropped. `supersedes` must be a current decision's id.
- `about` keeps only the card's behaviour ids. Evidence needs one.
- Answers are cached per input in `record-checks/draft-<key>.json`.

## CLI and store

- `flow record --draft TASK --session S [--hint "..."] [--json]`: the same draft pass from a terminal. It prints
  each proposal ("Decision: question -> chosen", its why and the quote) or "Nothing to record from ...".

- CLI: `flow record [--repo R] [--json] [query]`.
- Store: `<private folder>/repos/<name>/record/cards/<task>.json`, with thumbnails in `media/<task>/`.
- The store is written when a card finishes, when its PR opens or is pushed, when a review is done, and after
  each recorded decision or observation.

## Not done yet

- A route serving the store's thumbnails. Until it exists, the app shows media from the task folder.

## Added later (c0387f1, ca785f6)

- **Prove it.**
  - POST /api/tasks/<id>/actions/test `{"only": ["T3","X1"]}` reruns just those scenarios. Each id must match
    `^[A-Z]{1,3}\d{1,4}$`, else 400.
  - The CLI equivalent is `flow test --only T3,X1`.
  - Unknown ids, or no free slot, end with an error. No untested report is written.
- **The card's test record** (`test-record.json`, lib/flowproof.py). Rerun results replace those scenarios' entries
  in it; the others are kept. `test-report.md` is what the last pass wrote, holding only what it ran.
- **Freshness.**
  - Each `test.scenarios[]` entry gets a `fresh` flag by the `test` kind's `rests_on` (design.md "Answered once"):
    true on the same diff as when it ran (`test.scenario_diffs`), else true while no file it covers changed since
    the tree it ran on (`test.scenario_code`, always its own pass's; lib/flowproof.py `covers`: the files of the
    changed `parts` its path went through, or with none recorded any of the app's code). A result that holds on an
    older commit also has `older: true`. Linked multi-repository cards keep the diff comparison.
  - `test.changed_since: [ids]` lists the scenarios that are not fresh, without the ones that left the change.
  - A scenario that left the change has `gone: {why}` (lib/flowproof.py `gone`). Its test evidence carries the same
    `gone` and proves no behaviour; a behaviour only such tests showed has `gone: "<why>"` and is in no count.
  - The test phase stays stale until every scenario is current, except after a pass that reran only what the changes
    could affect and ran every one Flow said it must: it is current, and each result it kept has
    `kept: {why, commit}`, sent only while it is `older` or stale. Its test evidence has the same `kept`, and `at` is when that test ran.
  - A failing scenario the person accepted (a Drop or Note on its test finding, `kept_failures`) has `accepted:
    drop|note`; it is left out of Run the failed N and the added-failed stop.
  - Test evidence's `fresh`, `older` and `accepted` follow its own scenario. A check of the code (`codex`) and a
    contract are fresh by their walkthrough part's `walkthrough.parts[section]` (the files the part names, else any
    app code), falling back to the walkthrough's own freshness.
  - `walkthrough.code` is `{ref: "path#<hash>"|"path#gone"}`, the code block at each decision's code reference
    (found where it moved), for read marks; cached with the files changed in the task's `.rests-on.json`.
- **Media.** GET /api/record/media?repo=&card=&path= serves a finished card's media from the store (404 if
  missing). The card summary carries `media: [paths]`.
  A test video's poster frame (`<ID>.jpg` beside `<ID>.mp4`, which bin/flow writes) is kept and listed too,
  at the video's path with `.jpg` in place of its extension.

## Behaviours across cards (88a1e3f, 07d02ff)

New behaviour fields:
- `anchor`: the contract path, screen or thing the behaviour is about, or null.
- `lineage`: `[{uid, relation: continues|changes|replaces, why, at}]`.

Which behaviours get linked: built behaviours, or intended ones when nothing is built yet. Findings and
dropped behaviours are never linked.

How links are found:
- Candidates come from earlier cards: those with the same anchor, or with shared word stems plus the same
  question or kind.
- Then one pass per card, using `skills/link-behaviours`.

When linking runs: when the record is saved, on `flow record --link [--again]`, on POST /api/record/link
`{task, again?}`, and before the conflict check of a decision that has `about`.

The store keeps an index at `repos/<name>/record/index.json`: `{updated, behaviours: {uid: {..., lineage,
decisions, evidence}}}`.

GET /api/record/behaviour?repo=&uid=<card>/<id> returns:

```
{behaviour: {..., later: [{uid, relation, why, at}]},
 timeline: [{uid, card, card_title, pr, merge_commit, at, live, question, statement, before, after, status,
             relation, why, earlier, decisions, evidence}]}
```

- The timeline runs oldest first.
- A decision that a later card replaced has status `superseded` and `superseded_by`.
- An unknown uid returns 404; a malformed one returns 400.

Search hits for behaviours carry `lineage` and `later`.

The conflict check now also sees `lineage_decisions`. A recorded decision can set `supersedes: "<card>/<id>"`
to accept an intended change across cards, which settles the conflict.

## Merge, checks of every decision (052edd9)

- When the service's PR lookup first sees a merge commit, it saves the card's record again, so the stored card
  gets `merge_commit`.
- Decisions made with `flow decide` (triage and discuss) are checked for conflicts in the background. So are
  the plan's answers, when the plan is approved.
  - A conflict shows as the same `decision_conflict` needs-you item.
  - Such a decision now carries `check`, `conflicts` and `conflict_details` like a recorded one. They are kept
    in record.json `checks` with a fingerprint of the decision, so the same decision isn't checked twice.

## A newer decision settles a conflict

- The conflict check's input has `card_conflicts`: `[{decision, with, why}]`, the card's conflicts still standing.
- Its verdict may name `replaces`: `[{id, why}]`, decisions of this card the new one answers again (only ids from
  `card_decisions`). They are kept as `replaces: [ids]` on a recorded decision, or in `checks` with the rest.
- Newest wins beyond one subject (`answered_again`): a decision supersedes each one in its `replaces`, and a recorded
  decision supersedes an earlier decision asked in the same words (case, apostrophes, spaces and punctuation aside,
  at least 8 characters: tier b of design.md "Answered once", lib/flowcarry.py's `decision` kind). Never a
  later decision, nor one already superseded. The earlier one gets `superseded_by` and status `superseded`; the newer
  one gets `supersedes` when it had none.
- A conflict whose side is superseded no longer stands, so its `decision_conflict` stop goes. The current decision
  that took that side's place carries `settled: [{decision: the one it replaced, with: the other side}]`
  (`settled_conflicts`), for the line the app shows on it.
- The stop names a deviation by its summary, not its answer "deviated".

## Conflicts said once, settled without a new decision (2026-12-18)

- `summary.conflicts` counts **conflicts**, not decisions: the same pair named from both sides, or one contradiction
  reported against several decisions sharing a side, is one (lib/flowrecord.py `conflict_groups`). The
  `decision_conflict` stop has one item per conflict, the others it folds in its `also`.
- A conflict both of a card's decisions name stays in the newer decision's `conflicts` only.
- record.json keeps `conflicts_kept`: `[{pair: [id, id] (sorted), keys: {id: decision_key then}, how: both|wins,
  winner: id|null, at, said?}]`, the conflicts the person settled without a new decision.
- POST /api/decisions takes `{settle_conflict: {decision, with, how: both|wins, winner?, said?}}` (`flow record
  --add-decision`, lib/flowrecord.py `settle_conflict`). It answers the entry kept, and emits `conflict_settled`
  `{pair, how, winner}`. `wins` only between two of the card's own decisions; the loser is then superseded by the
  winner.
- Each decision a kept conflict touches carries `kept_conflicts: [{with, how, winner, at}]` (`kept_conflicts`), and
  that conflict leaves its `conflicts`, while both decisions still say what they said then (their `decision_key`). Once
  either changed, the conflict stands again.

## Questions and proposals answered already (2026-12-18)

- A plan question in `plan.open_decisions` the card already answered another way (a recorded decision, a risk or
  point answered, a finding decided) has `answer` and `answered_by: {id, kind, question, answer, at}` (bin/flow
  `questions_answered`, tier b); it is not in `plan.unanswered`, no stop asks it and no count holds it. One only alike
  (tier c) stays open with `earlier` of the same shape, kept in one click.
- A chat's proposal (POST /api/tasks/<id>/record/draft) alike an answer that adds something carries `decided: {id,
  answer, question, kind}` (lib/flowcarry.py `draft_standing`): shown with "You decided this already". One that
  restates an answer, or that the person said Not now to, is not proposed at all.

## The card's open list (`open`, 2026-12-18)

`flow status --json` (a build card) carries `open`, what needs the person now, as one list (bin/flow `open_items`,
design.md "One list of what needs you"):

```
open: {items: [{kind, key, title, tab, source, needs, blocks, severity?, verified?, id?, choice?, earlier?, point?,
                scenarios?, decision?}],
       counts: {tabs: {decisions, evidence}, needs, look, kinds: {<kind>: {needs, look}},
                blocks: {approve, finish, pr}},
       early: [finding keys], skipped: bool, choices_listed: bool}
```

- `kind`: `finding` (key: its finding key; `source` its found_in: current, stale, own_review, deferred, merge,
  test), `fix` (a fix decided and not made: key the finding's, else the point's id; source discuss, change or walk),
  `question` (key `plan:Q2`), `plan_finding` (key `plan-review:PLAN-2`), `choice` (a walkthrough risk or point still
  to answer: key its card id, `choice` risk|raise, `earlier` when an answer in other words is offered), `conflict`
  (key: its pair, `decision|with`; `decision` the stop item's key), `step` (the tests waiting on the person's step
  for one blocker, lib/flowcarry.py step_groups: key and `id` its first scenario id, `scenarios` all of them when
  more than one).
- `tab`: where it is answered: `decisions`, or `evidence` for a step.
- `needs`: it waits on the person's answer there, so the tab counts it. A finding that holds nothing (medium or low,
  or `verified: unchecked`) is to look at (`needs: false`, counted in `look`); a fix is Flow's to make.
- `blocks`: the gates it holds. A serious finding (high, confirmed or observed) and a fix hold `finish` and `pr`; an
  open question and a plan review finding to answer hold `approve` until the plan is approved.
- Never in it: a finding decided, carried, folded under another (its repeats, a failing test under the finding it
  shows), a candidate not checked yet, a failure accepted, a question answered another way, a choice answered or
  placed under a finding or a risk. While the reviews still run the findings are only in `early`.
- `skipped`: the person chose Open the PR now: nothing blocks then, and what it passed over is listed with
  `needs: false`. What came from work the person asked for after that (a test run again, another review) needs them as
  usual, still blocking nothing; a fix like that carries `since_pr: true`.
- `choices_listed`: false when the walkthrough's choices could not be listed (a page from before their keys): the
  app then counts those itself.
- The `high_findings`, `fixes_pending`, `open_decisions`, `plan_revise` (`items`, `needed`) and `test_needs_you`
  stops list exactly these items; `flow approve`, `flow finish` and `flow pr` refuse naming them; a chat's count line
  says the same findings.
- An observation (`flow record --add-evidence`) keeps `since`, the tree of the code it was seen on: it goes out of
  date only when app code changed since (the `test` kind's rests_on), as a test's result does.

## The walkthrough's choices against the earlier answers (`choices`)

- The card's record carries `choices` when the engine can list the walkthrough's choices (each risk to decide from
  the Risks part's block, each point worth raising): `{cards: {<card id>: standing}, orphans: [answer]}`
  (lib/flowrecord.py `choice_standing`, lib/flowcarry.py, design.md "Answered once").
- A card id is the app's (`risk:RK2`, else `risk:<n>`; `raise:<n>`). Its standing is one of
  `{carried: answer, by: key|words|meaning}` (answered: tier a or b, or tier c that the meaning check said means the
  same), `{earlier: answer, change}` (tier c whose meaning changed: asked again, `change` saying what changed in a
  phrase), `{earlier: answer, meaning: ask}` (tier c waiting on the meaning check: `ask` is the pair it is asked,
  `{key, kind: "choice", was: {words, answer, why?}, now: {words, why?}}`, also POSTed by the app to
  /api/tasks/<task>/read/meaning for a page from before), `{earlier: answer}` (tier c the check could not judge:
  offered, still open), `{isNew: true}` (asked after the person first answered the page's choices), or `{}` (open). A
  pair the check said is about another item is never paired again. A point worth raising
  with a durable key has the card id `raise:RP1`.
- A standing may also carry `under` (2026-12-18, bin/flow `fold_choices`): `{finding: <key>}` when the choice restates
  an open finding, `{choice: <card id>}` when a point worth raising restates a risk. The card is then not asked or
  counted on its own; the finding (its `choices`) or the risk says it once.
- An answer is `{id, kind: risk|raise, title (its words then, without "Risk: "), chosen, subject, at, then (the
  decision's quote, or null)}`. `orphans` are
  the current answers no card took, oldest first.
- Absent for a page whose risks are a table with no keys, and from an older engine: the app matches those itself
  (shared/behaviour.ts `matchChoices`), and also when `cards` does not name every card it shows.

## What changed lately (GET /api/record/recent)

GET /api/record/recent?repo=&since=&limit= returns:

```
{repo, cards: [card summary (as in GET /api/record), repos? for a card across repositories],
 items: [{kind: conflict|decision|change|stale, uid, card, at, question: behaves|looks|feels|rules|null,
          entity, other?, settles: [behaviour uids], stale_at? (stale only)}],
 more}
```

- **Order.** Conflicts come first, whatever their date. Everything else follows newest first, by `at`. Items
  without a date come last.
- **Sources.** It reads the store's cards and every card in progress. A card across repositories shows under
  each of its repositories. `cards` lists only the cards the items name.
- **`since`** is a date or an ISO time. It leaves out older items, but never conflicts. **`limit`** is 1 to
  500 (default 100). `more` is true when items were cut. A bad `since` or `limit` returns 400.

What each kind holds:
- **conflict**:
  - `entity` is a current decision with a standing conflict.
  - `other` is the decision it conflicts with: `{uid, card, card_title, question, chosen, why, who, at,
    status}`.
  - Each pair appears once.
- **decision**:
  - `entity` is a current decision with an answer. Open decisions are left out, and so are decisions that
    are in a conflict.
  - `other` is the decision it superseded, when it names one (on this card or another).
- **change**:
  - `entity` is the behaviour's index entry, for a behaviour a later card changed or replaced (from lineage).
  - `other` is the earlier behaviour: `{uid, card, card_title, question, statement, before, after, at,
    relation, why}`.
  - `at` is when the link was made.
  - `settles` is `[later uid, earlier uid]`.
- **stale**:
  - `entity` is evidence whose `fresh` is false.
  - `at` and `stale_at` are when flow first saw it out of date.

Evidence gains `stale_at` everywhere (status, store, API): null while fresh. It is the time flow first saw the
evidence out of date, because the code moved past the scenario diff it ran on, or past the PR head CI ran on.
The time is kept in record.json `stale` with what the evidence ran on, so it stays put until the evidence is
taken again.

CLI: `flow record --recent [--since TIME] [--limit N] [--repo R] [--json]` reads the stores, which include cards
in progress once their record has been kept. `--json` gives the same shape as the API.

## One behaviour per fact; decisions on what they decide

These changes come from reading a real card's record end to end.

**Facets.**
- A walkthrough item that shows a criterion is now that criterion's facet. It no longer counts as a behaviour of
  its own.
  - Every built item can name its criteria.
  - Screens, states, waits, copy, existing-user rows and outputs can also attach through the scenario that proves a
    criterion, or through the rare words they share with it.
- Each behaviour gains two fields:
  - `shows: [criterion ids]`: empty for a standalone behaviour, which includes every criterion and finding.
  - `facets: [ids]`: the items attached to a criterion. It is empty otherwise.
  - `context: bool`: true for a Feel row (a state, wait or copy line) whose walkthrough item says `criteria: []`
    and whose scenario proves no criterion. Examples: an inherited sign-in redirect, a loading state the change
    leaves alone. A context row is around the change, not part of it:
    - it is neither a facet (`shows` is empty, and no criterion lists it) nor a standalone behaviour;
    - it is left out of the summary counts and of lineage;
    - its evidence does not count toward any criterion's status.

    The app shows these rows once, under How it feels. A row from an older walkthrough, with no `criteria` key,
    still goes under the criterion it shares the most words with.
  - `why_not: text|null` and `why_not_refs: [evidence ids]`. Every behaviour that is not proven (and not dropped)
    says why, in the user's words and with no ids. It is built from its evidence (its facets' too):
    - first, what holds: the first test that holds, by name, "(and N more)"; a row nothing saw running (only a code
      check, a contract or a reading) reads "Only read in the code, never seen running." instead (0.5.0);
    - then each piece that fails, couldn't be tested (with the test report's reason), or wasn't confirmed, each
      sentence once;
    - then, in one sentence, what ran on code that changed since (`older_code`): the one piece by name ("The test
      “Too-long name” ran on older code."), else how many, each counted once ("6 tests ran on older code.", or
      "checks" when they are not all tests). An older engine said "<piece> is out of date: the code changed after it
      ran." once per piece; the app reads that as the one sentence too (record.ts `olderCode`);
    - a finding adds "a review finding says this can break";
    - nothing at all reads "No test or check shows it yet".

    `why_not_refs` lists the evidence ids the text speaks of. A proven or dropped behaviour has `why_not: null` and
    `[]`. On the real proof card, A1 reads: The test "Valid name creates the instance owner and organization" holds
    (and 4 more); the test "v2 valid submission creates the instance" couldn't be tested: live route redirects to
    /admin/signup; preview submit returns before the API call.
- Facets stay in `behaviours` with their own ids, uids, status, evidence and decisions, so chips and links still
  resolve.
- A criterion's `evidence` and status include its facets' evidence.
- `summary.behaviours`, `proven`, `stale` and `threatened` count standalone behaviours only. The real proof card
  (app/fixtures/record/proof.json) has 8 behaviours. It reads 7 proven of 8, as the app does: A1's extra check X1
  could not run, and is a fresh "unsure".
- Lineage links standalone behaviours only. Records saved before this change link as before.

**Decisions.**
- A walkthrough decision's `about` now means the rows it decides. Each journey stands for the criteria it shows.
  When that is more than one, only the criteria whose rare words the choice shares are kept. If none match, the
  items stay as given.
  - On the proof card: DC1 is about [A2, A3] and DC4 about [A4, A5], not every row.
- A walkthrough decision that restates a plan decision is folded into it, so it is listed once. The match is mutual
  best by rare shared words.
  - The plan decision gains `sources: ["plan", "walkthrough"]` and `also: [{id, source, ref, question, options,
    chosen, why, precedent}]`, and takes the walkthrough decision's `about`.
  - The walkthrough id (`walkthrough:DC2`) is no longer a decision of its own. Look it up through `also`.
- Every decision now carries `sources` (normally `[source]`) and `also` (normally `[]`).
- A walkthrough decision's `question` is the choice it made: "Change v1 and v2 together, or v1 only?". It no longer
  reads "Instead of v1 only?".

## Scenario outcomes from the plan's Markdown

A plan scenario that stands as a behaviour of its own (it proves no criterion) takes `after` from its JSON
`expected`. When the JSON leaves that out, `after` comes from the scenario's `Expected:` line in plan.md. So a
test named "average" still has an outcome to show.

## Decided before, in `flow plan`

- `flow plan` tells the planning session what related cards decided and built before. This happens when the
  session starts (in the first prompt), and on each resume (only lines it has not been given yet). The uids it
  was given are kept in state.json's `stages.plan.decided_before`.
- It runs flowrecord.decided_before over the card's repositories' stores with the card title plus the ticket
  title. It keeps up to 5 items:
  - from other cards whose titles share two content words with it (the app's decidedBefore rule);
  - each sharing at least two of its words (and two in five);
  - standing decisions only (current, answered, not replaced by a later card);
  - standalone behaviours only (not dropped).
- Each item is one line: "Decided on <card> (<date>): <question> → <chosen> because <why> [uid]", or "Built on
  <card> (<date>): <statement> [uid]".
- skills/plan-task follows and cites an earlier answer instead of asking again. When the plan changes one on
  purpose, the open decision carries `"supersedes": "<card>/<id>"` in plan.md's JSON. Its plan decision then has
  `supersedes` set, which settles a conflict with that decision as a recorded one does.

## What changed lately (be0a677, 3062b50, 332d0f9)

- **be0a677: proven as the app counts it.**
  - A behaviour is `proven` only when every piece of its evidence (its facets' too) holds and is fresh, the app's
    evidenceState rule.
  - A fresh "unsure" piece leaves it not proven, and a stale piece makes it out of date. Either way it is `built`
    or `intended`.
  - The summary gains `stale`.
  - The real proof card reads 7 of 8: A1's v2 check (X1) couldn't be tested.
- **3062b50: `context` rows.** Every behaviour carries `context: bool`.
  - It is true for a Feel row whose walkthrough says `criteria: []` and whose scenario proves no criterion.
  - Such a row is neither a facet nor a behaviour. It is left out of the counts and lineage, and it adds no
    evidence to a criterion.
  - On the proof card: FS6, FS7 and FS12.
- **332d0f9: `why_not` and `why_not_refs`.**
  - Every behaviour that isn't proven says why, in plain words with no ids. It names what holds, then what fails,
    couldn't be tested, wasn't confirmed or is out of date.
  - `why_not_refs` lists the evidence ids it speaks of.
  - Both are null and [] for a proven or dropped behaviour.
- **A doubt counts only against its rows.**
  - The doc check (`check.doubts`) says which rows each Disputed note or unconfirmed claim is about. A row is about
    it when the claim, or the unit the note follows, names the row's id, holds its words, or names its test (T3).
  - The record then holds the doubt against those rows only, with `codex:<part>:doubt`; the rest of the part holds.
  - On the proof card, Feel's one dispute (a T3 loading row) is about T3's rows FW3, FS9 and FS10. Only A2 loses
    proven, so the card reads 5 of 7, not 1 of 7. A1 is the other: its v2 check couldn't be tested.
  - A check from before needs an Update, which only reassembles the page, to gain `doubts`.

## Decisions by what needs attention (0.5.1, API level 25)

The full shape is in app/docs/shapes-decisions.md; in short, what the record gains:
- Each decision has `role` (`finding`, `fault`, `answer`, `note`, `choice`), `code` (a walkthrough row's
  `path:line` refs), `chosen_by: "author"` on a review's walkthrough choices, `accepted: {at, key}` once kept as it
  is, and `judged: {sees, costly, contested, effect}` once the second-look pass judged it. A folded member in `also`
  has `role: "same_as"` and `same_as: <lead id>`.
- `followed.basis`: `stated` (its own `expect`), `derived` (only the person's own `behaviour` decisions take one from
  the behaviours they are about, never from a fault) or null. Nothing borrows: a walkthrough or deviation choice with
  no `expect` is null, or `unchecked` when it is about what people see. A deviation's `expect` (implement-plan) is
  read as stated.
- `record.attention`: `{v, needs, look, rest, notes, faults, off_page, from}` and `summary.attention: {look, rest,
  unseen}`. `summary.decisions` still counts every decision.
- One decision said in several places is one entry (`fold_same`): the walkthrough row's `settles`/`against`, the
  words, then the same-decisions pass.
- A broken page row carries `against` and `cause` (app/docs/shapes-page.md).
- `record.json` keeps `accepted: [{id, key, at}]` (POST /api/decisions/keep `{task, id, key?}`, `flow record --keep
  ID [--key KEY]`, lib/flowrecord.py `keep_choice`): the choice leaves Worth a second look while it says the same.
- The open list gains `fault` items (`ask: decision|finding`), answered with POST /api/decisions `{question:
  "Fault: <title>", options, chosen, subject: "fault:<id>"}`; a point worth raising a fault is at is listed whether it
  has a stake or not. `record.attention.needs` is the open list's Decisions-tab items that need the person, and
  nothing in it is also in `look`.
- Intent kind `decision.keep` (records only) carries Keep it / Fine as is through the card's owner.
- `flow record --attention [--json]`: the card's decisions by group, in plain words.
