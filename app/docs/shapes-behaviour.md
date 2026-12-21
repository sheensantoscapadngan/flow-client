# Behaviour data shapes (D2, as of fe330cc)

The behaviour-engine track reported these shapes, and the Behaviour view, record track and record app track
build on them. The source is `bin/flow`'s DocBuilder, plus the walkthrough-doc, plan-task and implement-plan
skills.

## walkthrough.json `sections`

`sections` holds the parts in this order: surface, flows, rules, feel, risk, raise.
- Each part is `{id, title, md, raw, check, data}`. `md` never contains the JSON block; `raw` does.
- `data` is null for risk written before 2026-12-18, and for any part written before D2. Raise's `data` is
  `{part: "raise", points: [{id: "RP1", point, since}]}` from 2026-12-18 (the bullets' order and count; flow fills
  `since` as for risks, bin/flow `raise_since`), else null; a point's answer is recorded under `raise:RP1` when the
  block lines up with the bullets, else under the positional `raise:<n>` (lib/flowitems.py `raise_items`).
- When there was no test pass, feel's `data` is null and its `md` is "".
- A feel wait or state whose scenario did not pass has `result` (`fail`, `needs-you`, `untestable`), and a wait's
  `shows` is then what the test saw. A row from a staged scenario (data, a trigger or a clock set by hand) has
  `stands_in`, the real-world condition it stood in for. Flow fills both from the test report (bin/flow
  `feel_outcomes`); a row from a passing, unstaged scenario has neither.
- A feel wait or state about something no person waits for or sees (a job's schedule, a worker between runs) has
  `background: true`. The record leaves it out of the behaviours, and so a wait of 15 minutes or more
  (lib/flowrecord.py `unattended`); the walkthrough says what changed about the job as a rule instead.

```
surface.data = {part:"surface", summary,
 inventory:[{id:"I1", surface, kind: endpoint|field|cli|terraform|sdk|webhook|event|audit|screen|email|config|operator,
             change: new|changed|removed, what, why, who, public: bool}],
 screens:[{id:"S1", journey, screen, change, what, states:[default|empty|loading|error|no permission|after],
           criteria:["A1"], shots:[{shot:"test-shots/..png", caption, state}]}],   // flow fills shots from illustrations
 contracts:[{id:"C1", kind: http|cli|terraform|sdk|webhook|event|crd, change, method (null if not http),
             path (command/resource/event when not http), request, response, errors:[{status, when}], who,
             fields_by_role:[{field, roles}], sibling:{name, shape, differences:[..]}|null,
             before:{request, response, errors}|null}],
 existing_users:[{id:"U1", situation, statement, before, after, criteria:[..]}],   // statement: the row's title, who
                                                                                  // and what changes (none before 2026-12-17)
 outputs:[{id:"O1", kind, name, sample}]}

flows.data = {part:"flows",
 journeys:[{id:"J1", title, statement, before|null, after, criteria:[..]}],
 decisions:[{id:"DC1", choice, instead_of, why, precedent, about:["J1"]}]}

rules.data = {part:"rules", summary:"2 new, 1 changed: ...",
 rules:[{id:"R1", kind: permission|limit|validation|default|state|invariant|contract,
         change: new|changed|removed|kept, statement, before|null, after|null,
         evidence:{scenarios:["T3"], refs:["path:line"]}, criteria:["A2"]}],
 permissions:{roles:[..], rows:[{action, cells:{role: "yes"|"no (was yes)"}}]}|null,
 states:[{id:"ST1", thing, diagram: mermaid stateDiagram-v2 text|null, moves:[{move, when, before}]}]}

feel.data = {part:"feel", summary,                       // written after the test pass, rewritten when it changes
 waits:[{id:"FW1", step, ms, shows, scenario:"T1", slow: bool, criteria:[..], result?, stands_in?, background?}],
 states:[{id:"FS1", state, where, shows, scenario:"T2"|null (null = not met in the test pass), criteria:[..],
          result?, stands_in?, background?}],
 copy:[{id:"FC1", where, text}]}

risk.data = {part:"risk",                                // the Needs a decision table's rows, same order and words
 decide:[{id:"RK1", risk, level, what,
          since: "2026-12-18T09:30:00"}]}                // flow fills since: kept from the page before for a kept key
```

- A risk's `id` is the key its answer is recorded under (the decision's `subject`, `risk:RK1`). A rewrite keeps the
  key of a risk that is still the same risk, however it is worded or moved: its writer is given the earlier risks
  with their keys (bin/flow `earlier_risks`). `items` lists each as `risk:RK1`.

## What the last build left unwritten

- `stopped`: `{reason, parts: {<part key>: why}}`, or null when the last build wrote every part (or predates flow
  keeping track). `reason` is why the whole build stopped ("the walkthrough stopped: ..."), null when only some parts
  failed; `parts` holds each part still missing, by its key (a chapter's id, a section's key, `overview`,
  `testing`). Kept in the parts' folder as `build.json` (bin/flow `doc_outcome`).
- Each chapter carries `missing: true` when its part was not written; its `md` is then flow's placeholder.

## Tests

`walkthrough.json` `tests[]` and status `test.scenarios[]` also carry:
- `steps: [{name, ms|null}]`
- `states_seen: [..]`
- `question`: behaves|looks|feels|rules
- `proves: ["A1"]`: the report's own value, else the plan scenario's.

## Plan (status.plan)

- `acceptance_criteria` stays a list of strings.
- `criteria: [{id:"A1", text, question|null}]`.
- `questions: {behaves|looks|feels|rules: {intended, criteria:[A ids], scenarios:[T ids]}}`, or null for older
  plans.
- `scenarios[]` gain `question` and `proves`.

## Findings (status findings.open / folded / resolved)

- `changed` (a review card): true when the code the finding rests on changed since the review that found it read
  it. `findings.resolved[]` are the ones a newer review no longer finds, each with `resolved`, the reason;
  `findings.unchecked` counts the candidates not checked yet, which are never sent.
- `question`: behaves|looks|feels|rules. It is absent when the finding is about the code alone.
- `failure_scenario`: one sentence. Where the confirmation and the review differ, the confirmation's values
  win.
- `title`: the short form of `failure_scenario`, a statement (a behaviour change to confirm may end in
  ": intended?"): the confirmation's when it gave one, else the review's when it does not ask a question the
  failure scenario states, else that question put as "<statement>: intended?" or the scenario's first sentence
  (bin/flow headline_fields). The finding's `key` is made from the review's own title, so decisions keep their
  finding.
- `context`, `who` (2026-12-17): the confirmation's words for a reader with no context (skills/confirm-findings,
  "Words a person reads", bin/flow reader_fields): one plain sentence on what this part of the product does, and who
  it hits and how often. Where the confirmation gave a plain `fix`, it replaces the review's, which findings.md keeps
  as `review_fix`. `trigger` stays the review's steps to reach it. All absent on a finding confirmed before.
- `also_found_by` and `merged` (`[{id, key, review, title, file, line}]`): the repeats merged under a finding,
  with where each was found; a decision made on one of them counts for the finding (bin/flow carry_decisions).
- `found_in` and `also` (a build card's `findings.open`, 2026-12-18): which source the finding came from (`current`,
  `test`, `own_review`, `stale`, `deferred`, `merge`), and the other sources folded under it as one problem (bin/flow
  `fold_sources`): `[{found_in, review?, key?, title?, scenario?, name?}]`, a failing test with its scenario's id and
  name. Absent when nothing else found it.
- `choices` (`[{id, kind: risk|raise, title}]`, 2026-12-18): the walkthrough's choices that restate the finding
  (bin/flow `fold_choices`), decided with it and not asked on their own.
- `scenario` (0.5.0): on a failing test's own finding, its scenario's id. `scenario_ids`: on a finding the failing
  tests were placed under, their scenario ids. The evidence page folds by both (shapes-page.md).
- A failing test scenario gets `question` "behaves" (or its plan scenario's question) and `failure_scenario`
  "<did>: expected <x>, but <y>." Once the explain-failure pass has read it (lib/flowexplain.py, design.md section
  32), it has the pass's `title` and `failure_scenario` instead, `context` when given, `who` and `trigger` (who it
  hits), `problem` (the likely
  cause), `fix`, `file`/`line` where the cause is, `confirmation_reach`/`_impact` with their `_why` when the pass
  could tell, and `confirmation_evidence` "Seen in the running app: <did>: expected <x>, but <y>." Its `key` is
  still made from the test's own title and file.
- `same_as: "<key>"` (on a review): the finding restates an earlier one the reviewer already decided or posted
  (that one's key; a follow-up round's as `round<n>:<key>`), and the earlier decision stands for it. A follow-up
  round's findings (status followup.findings) carry it the same way. With it, `carried: {decision, source, said?,
  reason?}`: that decision, where it was made (`review` or `round<n>`), the person's own note on it and a drop's
  recorded reason (bin/flow carried_from, from settled-findings.json).
- `said` (on a review's triage decision, `triage.decisions[]`, and on a follow-up round's finding): the person's own
  note on their decision, in a line (`flow decide --said`). `triage.notes: true` says the engine keeps it; an older
  engine has no `notes`, and the app offers no Add a note.

## Ids (per task, stable)

- Plan: criteria `A1..`, scenarios `T1..` (with `proves: [A ids]`), decisions `Q1..`.
- Test-pass scenarios: `T` ids (the plan's own) and `X1..` (added), each with `proves`.
- Walkthrough: `J`, `DC`, `I`, `S`, `C`, `U`, `O`, `R`, `ST`, `FW`, `FS`, `FC`, `RK`, each numbered from 1.
- Findings: the existing `key` (`ID@hash`).

How ids stay stable:
- Skills keep an item's id across revisions, trims and follow-up edits, and never reuse a dropped id.
- A part rewritten for newer code is shown the earlier walkthrough.json so it can reuse ids.
- Rules link to evidence through `evidence.scenarios`. Built items link back to intended ones through
  `criteria`.
