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
| `fault` | A `walkthrough` or `deviation` decision that (a) its walkthrough row marks `fault: true`, (b) names code (`code`) at the place of a confirmed finding or of a Doesn't work row's cause (`flowpage.same_place`), or (c) is only about `fault` items | Nowhere as a decision: in `attention.faults` with what it restates (`fault_of`). |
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
                                      // it with its open decisions and unclaimed open findings). The app reads
                                      // status.open; this is for the guards.
  look: [look],                       // W: worth a second look, each once, for one reason
  rest: {count, unseen, ids: [decision ids]},   // R: one line for every other current choice and answer
  notes: [decision ids],
  faults: [{id, fault_of: finding key | broken row key | "raise:RP1" | null}],
  off_page: [{key: "fault:<item id>", item, title, refs: ["path:line"], fault_of: finding key | "raise:RP1" | null}],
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

The open list's items (`status.open.items`) with `tab: "decisions"` and `needs`, except conflicts, which are W. A
claimed finding is on its Doesn't work row (`tab: "evidence"`), never here. The tab's count stays
`status.open.counts.tabs.decisions`.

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
here). `unseen` counts those whose `followed.state` is `unchecked` or `stale`, so a decision nothing showed never
counts as fine.

### Faults left off the Behaviour page

A walkthrough item marked `fault` that no failure showed (`flowpage` leaves it off the page) is in `off_page`, with
the finding or point worth raising at its place (`fault_of`), else `null`. It always reaches the person:
- `fault_of` a finding: decided with that finding;
- `fault_of` a point worth raising: that point is asked (it needs the person, as one with a stake does);
- `null`: the open list gets an item of its own, kind `fault`, key `fault:<item id>`, on the Decisions tab (a build: a
  decision to make, Raise it or Drop it) or as a finding to triage (a review: Comment on it or Drop it).

## `row.against` (`record.page`)

`broken[].against: [decision ids]`: the current decisions with a reliable `not_followed` whose failing evidence is
this row's observations (each failing ref is a test of one of the row's observations, or the person's own
observation). They are also in the row's `decisions`. ItemPane leads with them ("Goes against: <chosen>").

`broken[].cause: [{file, line}]`: where the row's failures and findings are, for the `fault` role.

## Leaving W: Keep it, Fine as is

POST /api/decisions/keep `{task, id, key?}` (API level 25), `flow record --keep ID [--key KEY]`:
`flowrecord.keep_choice` stores `{id, key: decision_key(d), at}` in `record.json` `accepted`. The decision then has
`accepted` and leaves W while what it says is unchanged; a rewritten choice is judged and shown again. `key`, when
given, must be the decision's current key (a stale click is refused, 400). The answer is `{id, key, at}`.

Change it (a build) is Change what it does (`after_build`, POST /api/decisions). Comment on it (a review) is the
walkthrough item's draft comment.

## The model's one judgement: the second-look pass

Asked in the background `flow record --plain` (`second_look_pass`, model setting `check-decision-second`,
skills/second-look), only for W3's candidates with no verdict kept for their current words.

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
asked again, a reworded one once.

## The same-decisions pass (`fold_same`)

One decision from several sources is one entry. In order:
1. **Links.** A walkthrough row's `settles: <decision id>` (or `against: <id>`, which is a conflict), a decision's
   `supersedes`, the conflict check's `replaces`.
2. **Words.** The same question in the same words (a person's answer given again), or alike words about the same
   behaviour that chose the same (`flowcarry` `build_choice`), or a Flow restatement of a person's answer by rare
   shared words, each the other's clear best match.
3. **The pass.** Pairs the links and words leave apart that share an `about` item or a code file are asked in the
   background (`same_decisions_pass`, skills/same-finding, Decisions mode, model setting `check-decision-same-as`).

The lead of a group is the newest of the person's answers, else the earliest of Flow's. Flow's members go to the
lead's `also`; an older answer of the person's is superseded by the lead. A `disagree` pair is a conflict on the
newer one, with the pass's `why`.

The walkthrough's risks and points are placed under a finding by the same rule (`fold_choices`): its key named or
code at its place (links), else only by the pass, asked for a point and a finding at one file or alike in words.

Input, `record-checks/same-decisions-ask.json`:
```
{mode: "decisions",
 pairs: [{id: "plan:Q1|rec:1", a: {id, question, chosen, why, about: [statements], code}, b: {...}}],
 items: [...]}                       // a risk or point and a finding: {id: "risk:RK1|SEC-1@9f8e7d", a: {id, title,
                                     //  detail}, b: {id, title, problem}}
```
Answer:
```
{"pairs": [{"id": "plan:Q1|rec:1", "same": "decision" | "disagree" | "different", "why": "..."}]}
```
Kept in `record-checks/same-decisions.json` `{<hash of the pair's input>: {same, why}}`.

## Older records

An app reading a record without `attention` derives the groups from the same fields: roles from `source`, `kind`,
`subject` and the status's findings; no `fault`, no `same_as`, no verdicts; `not_followed` leads only for
non-walkthrough, non-deviation decisions; and Flow's `behaviour` choices (deviations) are W, marked not judged.
