# Decisions by what needs attention (`record.attention`, 0.5.1)

Every decision is stored, but only what needs the person is listed. `lib/flowattention.py` places each of the card's
decisions from fields the record holds, all derived by code, at the end of `lib/flowrecord.py build()` (after the
evidence page, `record.page`). The model gives one judgement (the second-look pass, below); code decides the rest. It
rides every `record` in GET /api/tasks/<id> and `flow status --json`, and `flow record --attention [--json]` prints it.
A record without `attention` (an older engine, a stored record from before 0.5.1) is placed by the app from the same
fields, with the fallback differences at the end.

The rules:
- a made choice is listed only when the running app does not follow it, it contradicts another, or it was chosen
  without the person and a different answer would change what someone sees, or be costly to undo and contested;
- each item shows in one place;
- faults are faults, not choices; notes are notes; a finding's call lives with its finding.

## Roles: what each decision is

Each decision has `role`, the first of these that matches:

| `role` | When | Where it is shown |
|---|---|---|
| `finding` | `source` is `triage`, `review_fix_loop`, `followup` or `plan_review`; or its `subject` is a finding's key (the status's findings, their rounds, the fix loop's ledger, or any `BUG-1@a1b2c3`-shaped key), a `discuss` decision on a finding included; every open `triage` decision | With its finding: the Findings rows, the ledger, the plan review rows, or the Doesn't work row that claims it (`page.claimed_findings`). Never as a decision, except a set-aside serious one (W, `set_aside`). |
| `fault` | A `walkthrough` or `deviation` decision that (a) its walkthrough row marks `fault: true`, (b) names code (`code`) a few lines from a confirmed finding or a Doesn't work row's cause (`flowcarry.CHOICE_LINES`), or (c) is only about `fault` items | Nowhere as a decision: in `attention.faults` with what it restates (`fault_of`). |
| `answer` | A recorded answer to a walkthrough risk or point worth raising (`subject` `risk:RK1` / `raise:RP1`, or a "Risk: …" / "Raise: …" question with that card's two answers) | Its risk or point, answered in place. Counted in the rest. |
| `note` | `kind: process`; a `discuss` point decided `note`; for a decision recorded before 0.5.1, one with no `about`, no `expect` and "Flow" named in its question | The full record, under Notes. Never counted, never sent to the conflict check, never in W. |
| `choice` | Everything else | The three groups below. |

A decision folded into another (the same decision from another source, `fold_same`) leaves the list for its lead's
`also`, each member there with `role: "same_as"` and `same_as: <lead id>`.

## Decision fields added (all additive)

```
decision += {role: "finding" | "fault" | "answer" | "note" | "choice",
             code?: ["path:line"],                 // a walkthrough row's `code`, at most 5
             chosen_by?: "author",                 // a review's walkthrough choice: the PR author's, as Flow read it
             accepted?: {at, key},                 // Keep it / Fine as is, while decision_key is unchanged
             judged?: {sees, costly, contested, effect},   // the second-look verdict for its current words
             followed: {..., basis: "stated" | "derived" | null}}
also[i] += {role: "same_as", same_as: <lead id>}
```

### `followed.basis`

- `stated`: the expectation was given (the plan question's `expect`, the person's or draft-record's, the walkthrough
  row's, a deviation's).
- `derived`: taken from the behaviours the decision is `about`. Only the person's own behaviour decisions derive
  (`kind: behaviour`, `source` `plan`, `recorded` or `discuss`), and never from a behaviour marked `fault`.
- `null`: nothing to judge by. A walkthrough or deviation choice with no `expect` never borrows its behaviours'
  tests: a `build` choice is `state: null`, a `behaviour` choice `unchecked`.

A `not_followed` is **reliable** (it may lead the view) when its basis is `stated` or `derived`.

## `record.attention`

```
record.attention = {v: 1,
  needs: [open item keys],            // N: a copy of the open list's Decisions-tab items that need the person
                                      // (bin/flow open_from_record fills it from status.open; the record alone fills
                                      // it with its open decisions, unclaimed open findings, unanswered `fault:` keys
                                      // and the points a fault is at). The app reads status.open; this is for the
                                      // guards and `flow record --attention`.
  look: [look],                       // W: worth a second look, each once, for one reason
  rest: {count, unseen, ids: [decision ids]},   // R: one line for every other current choice and answer
  notes: [decision ids],
  faults: [{id, fault_of: finding key | broken row key | "raise:RP1" | null}],
  off_page: [{key: "fault:<item id>", item, title, detail: text | null, refs: ["path:line"],
              fault_of: finding key | "raise:RP1" | "risk:RK1" | "fault:<item id>" | null,
              choices?: [{id, kind: "risk" | "raise" | "fault", title}]}],   // what is folded under it
  from: {verdicts: hash | null, pairs: hash | null}}

look: {id: decision id,
       why: "not_followed" | "conflict" | "unasked" | "set_aside",
       with?: [decision ids],         // conflict: the other side(s)
       effect?: text,                 // unasked: the verdict's sentence, what a different answer would change
       judged: bool,                  // unasked: false while no verdict is kept for its current words
       where: {rows: [page row or unseen keys], code: ["path:line"]}}

summary += {attention: {look, rest, unseen}}     // the lengths above
```

Only current `choice` decisions take part in W and R, plus a set-aside serious finding (W) and the answers (R).

### N, Needs your answer

The open list's items (`status.open.items`) with `tab: "decisions"` and `needs`, conflicts included. A claimed
finding is on its Doesn't work row (`tab: "evidence"`), never here. The tab's count stays
`status.open.counts.tabs.decisions`.

**One place.** What waits on the person's answer is only here: `flowattention.one_place` (run by `open_from_record`)
sets `needs` from the open list and drops from `look` every key in it (a conflict by its `decision`), so a serious
finding the fix loop set aside that the person must still decide, or a conflict with its stop, is never also W. A
record read without a status (`flow record --attention` reads the status) keeps W2 and W3' as below.

The app keeps the same rule. A conflict the open list holds (kind `conflict`, `decision` its lead) is shown once, as a
conflict row under Needs your answer, never also under Worth a second look; with no open list (the demo, an older
engine) a `look` conflict goes there too. Each answer row (an open decision, a conflict, a fault, a stake choice) is
one in the tab's count, so the count is the rows shown (`app/src/shared/open.ts` `tabCount`: conflict items count once
per decision).

### W, Worth a second look, in this order (one reason each)

| `why` | Rule |
|---|---|
| `not_followed` | `followed.state == "not_followed"`, reliable basis, and its failing evidence is not a Doesn't work row. When it is, the decision is on that row's `against` instead (`record.page.broken[].against`), and nowhere in W: the failure is in one place. |
| `conflict` | A live conflict not settled, one entry per conflict (`conflict_groups`), on its lead decision, `with` the others. A `disagree` from the same-decisions pass is a conflict too. |
| `unasked` | Chosen without the person (`who: "claude"`; on a review the PR author's, `chosen_by: "author"`), not `accepted`, and the verdict says `sees`, or `costly` and `contested`. With no verdict yet: a `behaviour` choice is listed with `judged: false`; a `build` choice waits in the rest. |
| `set_aside` | A fix-loop decision (`review_fix_loop`) that deferred, rejected or left out of scope a `high` finding. |

The person's own answers (`user`, `claude-recommended`, `reviewer`) are never in W except as `not_followed` or
`conflict`.

### R, the one line

`{count, unseen, ids}`: every other current `choice` and `answer` (folded members are in their lead's `also`, not
here), except one a Doesn't work row goes against (`row.against`): that one is on its row only. `unseen` counts those whose `followed.state` is `unchecked` or `stale`, so a decision nothing showed never
counts as fine.

### Faults left off the Behaviour page

A walkthrough item marked `fault` that no failure showed (`flowpage` leaves it off the page) is in `off_page`
(`{key: "fault:<item id>", item, title, detail, refs, fault_of}`), with the finding, Doesn't work row or point worth raising
at its place, or the risk, point or other fault that is the same problem (`fault_of`), else `null`. A choice is a
fault (`role: fault`, listed in `faults: [{id, fault_of}]`) when
its row says `fault`, when its code is a few lines (`flowcarry.CHOICE_LINES`) from a confirmed finding or a failure's
cause, or when it is only about faults; its `fault_of` is the nearest of those places. "At its place" is that near
rule, never a whole changed function, so a real choice beside a fault stays a choice. It always reaches the person:
- `fault_of` a finding: decided with that finding;
- `fault_of` a point worth raising or a risk: that one is asked (a point then needs the person, as one with a stake
  does);
- `fault_of` another fault: that fault is asked, and its row says what else it covers (`choices`);
- `null`: the open list gets an item of its own, kind `fault`, key `fault:<item id>`, on the Decisions tab, with
  `ask: "decision"` (a build: Raise it or Drop it) or `ask: "finding"` (a review: Comment on it or Drop it), and the
  entry's `detail` and `refs`. It needs the person and holds no gate. `detail` says what goes wrong: for a choice that
  is a fault, "The code does this instead of <the answer it set aside>."; `null` for a walkthrough item, which the app
  shows as read in the code and not shown by a test yet. The app shows it as a fault row under Needs your answer
  (`FaultRow`), with its place in the code.

The answer is recorded like a walkthrough point's: POST /api/decisions (intent `record.decision`, `flow record
--add-decision`) with
`{task, question: "Fault: <title>", options: ["Raise it", "Drop it"] | ["Comment on it", "Drop it"], chosen,
subject: "fault:<item id>", covers?: [{id, title}]}`. `covers` is what the row said it also covers: the answer is an
answer to each of those items too. Then:
- a build's Raise it is a fix to make: a pending `change` point in the discussion's notes (`risk: "fault:<id>"`,
  `sync_risk_fixes`, as a risk's Fix it first), made with the other fixes; the answer comes back with `fix: "pending"`;
- a review's Comment on it is a `comment` point in the discussion's notes (`fault: "fault:<id>"`, at the fault's place,
  `sync_fault_comments`), drafted and posted with the review's other comments (`flow comments`);
- Drop it is answered and nothing more; a later answer under the same subject replaces it (and takes back a fix or
  comment not made or posted yet);
- one answer that covers several items makes one fix, whose words name each, or one comment.

The row leaves at once (the intent's overlay, `withFaultAnswered`): the item is gone from the open list, the count
drops by one, and the answer is in the rest. `flow`'s answered-once check (`answered_decisions`) skips `Fault: `
answers, as it does `Risk: ` and `Raise: `: they answer a fault, not a question a later plan asks again.

A point a fault is at, and a `fault:` key with no answer under it, are in `needs`.

### One problem, one row (`fold_problems`)

The walkthrough can state one problem more than once: as two rules, as a rule and a limit, as a risk and a fault. Each
is an item the person would be asked about, so `flowattention.fold_problems` folds the risks, points and faults that are
one problem before anything counts them, by the evidence every other fold uses, strongest first:
1. the same-decisions pass said so (`decision`), or said not (`different`, `disagree`), which has the last word. Every
   pair with a fault in it that is still apart is asked, whatever its files;
2. the check of an answer said it answers the other one again (`replaces`), when the person answered both alike;
3. their words, by the registry (`flowcarry`, kind `problem`): alike enough for how close their code is, in one file;
   in different files only the same words.

Two the person answered differently (one Raise it, one Drop it) are never folded: each keeps its row and its answer,
and neither is asked again. The lead is an answered one, else a risk, a point, a fault, in that order. A fault points at
its lead with `fault_of`; a risk or point under an answered fault has `under: {choice: "fault:<id>"}` in
`record.choices.cards`; the lead lists them in `choices` (an `off_page` entry's, or its card's). A fault that is a
finding's problem goes under the finding (`fold_choices`), as a risk does, unless the person already answered it.

## `row.against` (`record.page`)

`broken[].against: [decision ids]`: the current decisions with a reliable `not_followed` whose failing evidence is
this row's observations (each failing ref is a test of one of the row's observations, or the person's own
observation). They are also in the row's `decisions`. ItemPane leads with them ("Goes against: <chosen>").

`broken[].cause: [{file, line}]`: where the row's failures and findings are, for the `fault` role.

## Leaving W: Keep it, Fine as is

POST /api/decisions/keep `{task, id, key?}` (API level 25; intent kind `decision.keep`, records only, through the
card's owner like every other action; the row leaves at once through the intent's overlay, `withKept`), `flow record --keep ID [--key KEY]`:
`flowrecord.keep_choice` stores `{id, key: decision_key(d), at}` in `record.json` `accepted`. The decision then has
`accepted` and leaves W while what it says is unchanged; a rewritten choice is judged and shown again. `key`, when
given, must be the decision's current key (a stale click is refused, 400). The answer is `{id, key, at}`.

Change it (a build) records what holds now (POST /api/decisions); on a built change the engine takes it as a change
after the build (`after_build`) and makes the code follow it, as Change what's built does (design.md section 25).
Comment on it (a review) is the walkthrough item's draft comment; once it is drafted, the choice is kept the same way
(`decision.keep`), so it leaves W: the comment is the person's answer. Nothing more is stored: the comment itself is
in the review's findings.

## Change on anything (API level 32)

A change worked out in the conversation about anything a card shows (design.md section 49), kept in the card's folder by
lib/flowchange.py. A status carries them by conversation, oldest first:

`changes: {"ask:…": [{id, key, state, summary, decision?, told?, at}]}`

`state`: `open` (waits for the person), `decision` (made one after the build; `decision` is its id, whose fix and check
say how it goes), `waits` (said yes to while the first build was being written), `plan` (to go into the plan; `told`: its
conversation has it), `planned` (the plan says it), `dismissed` (Not now, or replaced; only a conversation's newest is
listed). The whole proposal is in the conversation's lines: `{type: "flow", event: "change_proposed", change: {id,
summary, form: "text"|"code"|"diagram", language, before, after, also: [], stays: [], breaks, expect}}`.

POST /api/decisions `{task, thread_change: {id, answer: "make"|"dismiss"|"undo", about?: []}}` answers one: `{change,
...the decision}` once it is one, or `{change, plan: "approved"|"open"}` when it goes into the plan, which the app then
opens (when approved) and tells. One already answered is answered as it stands. `undo` takes back one nothing was made of.

## The model's one judgement: the second-look pass

Asked in the background `flow record --plain` (`second_look_pass`, model setting `check-decision-second`,
skills/second-look), only for W3's candidates with no verdict kept for their current words, 40 a run. `flow record
--plain` starts by itself after a test pass, after the walkthrough is rebuilt and after a decision is recorded, when a
file the decisions come from changed since the passes last looked (`flowattention.pending`, file times only).

Input, `record-checks/second-look-ask.json`:
```
{change: {title, summary},
 choices: [{id, by: "flow" | "author", choice, instead, why, about: [statements], code: ["path:line"],
            precedent: text | null, kind: "behaviour" | "build"}]}
```
Answer (the final JSON block):
```
{"choices": [{"id": "walkthrough:DC2", "sees": true, "costly": false, "contested": true,
              "effect": "A filtered list can be opened again from a shared link."}]}
```
Only ids it was given count, once; the three flags are yes/no (anything else is no); `effect` is plain words or left
out. Kept in `record-checks/second-look.json` `{<hash of the choice's input>: verdict}`: an unchanged choice is never
asked again, a reworded one once. A choice it was asked and left out is kept as `{}`: not asked again, and listed as
not judged while it is about what people see.

## The same-decisions pass (`fold_same`)

One decision from several sources is one entry. In order:
1. **Links.** A walkthrough row's `settles: <decision id>` (or `against: <id>`, which is a conflict), a decision's
   `supersedes`, the conflict check's `replaces`. `replaces` never reaches across items: an answer about one risk,
   point, fault, plan question or finding never takes away the answer about another (`flowrecord.same_item`), whatever
   the check said. It holds for a new answer to the same item, and for a decision about no item (the person's own words,
   a change to what's built), which can answer any of them again. A person's answer to a question of the walkthrough's or a deviation's
   in the same words, the other way, is a conflict too: Flow's row says how the code goes, so the change does not
   follow the answer.
2. **Words.** The same question in the same words (a person's answer given again), or alike words about the same
   behaviour that chose the same (`flowcarry` `build_choice`), or a Flow restatement of a person's answer by rare
   shared words, each the other's clear best match. The person's answers to two different items they were asked about
   are never one, and each place the build left the plan stays its own entry: never one with another, nor by words the
   person's answer said again.
3. **The pass.** Pairs the links and words leave apart that share an `about` item or a code file are asked in the
   background (`same_decisions_pass`, skills/same-finding, Decisions mode, model setting `check-decision-same-as`).

When the person gave no reason, the lead shows Flow's, marked as Flow's (`why_by: "flow"`), and never a deviation's.

The lead of a group is the newest of the person's answers, else the earliest of Flow's. Flow's members go to the
lead's `also`; an older answer of the person's is superseded by the lead. A `disagree` pair is a conflict on the
newer one, with the pass's `why`. Two that disagree are never one decision (never `same_as`), whatever words or a
later answer of the pass would fold, and the person's answer never replaces Flow's row by its words alone: the
conflict stands until the code follows the answer or the person settles it. The other side of a conflict is shown
only in it (`look[].with`), never as a choice of its own or in the rest.

The walkthrough's risks and points are placed under a finding by the same rule (`fold_choices`): its key named or
code at its place (links), else by the pass, asked for a point and a finding at one file or alike in words. Until
the pass answers, a choice whose title reads well past an offer like one finding's title or problem, and as much like
no other (`flowcarry.CHOICE_SIMILAR`), goes under it at once, so the person is never asked the same point twice; the
pass's answer then stands over the words (`decision` keeps it there, anything else brings it back out). The pass is
started (`flow record --plain`, in the background) whenever the walkthrough is rebuilt, by any command.

Input, `record-checks/same-decisions-ask.json` (40 pairs a run):
```
{mode: "decisions",
 decisions: [{id, question, chosen, why, by: "person" | "flow" | "author", about: [statements], code: ["path:line"]}],
 pairs: [{a: "plan:Q1", b: "rec:1"}]}
```
A risk or point and a finding go in as two of Flow's decisions: the choice's title and detail, and the finding's title
and problem as its question and answer. Two problems (a fault beside a fault, a risk or a point) go in the same way.
Answer:
```
{"pairs": [{"a": "plan:Q1", "b": "rec:1", "same": "decision" | "disagree" | "different", "why": "..."}]}
```
Only pairs it was given count (either way round), once. Kept in `record-checks/same-decisions.json` `{<hash of the
pair's input>: {same, why}}`; a pair it left out is kept as `{}` and not asked again.

## Older records

An app reading a record without `attention` derives the groups from the same fields: roles from `source`, `kind`,
`subject` and the status's findings; no `fault`, no `same_as`, no verdicts; `not_followed` leads only for
non-walkthrough, non-deviation decisions; and Flow's `behaviour` choices (deviations) are W, marked not judged.
