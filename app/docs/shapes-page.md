# The evidence page (`record.page`, 0.5.0)

The Behaviour tab's evidence-led view. `lib/flowpage.py` builds it from files only (no model, no network) at the end
of `lib/flowrecord.py build()`, so it rides every `record` in GET /api/tasks/<id> and `flow status --json`, and
`flow record --page [--json]` prints it. A record without `page` (an older engine, a stored record from before 0.5.0)
is shown by the old Behaviour view.

The rule it is built by: a row exists only for something seen running; each fact appears once, in one place; words
are captions to the pictures; the model writes captions only, code builds the rows.

- **Behaviour** (this page) holds only what was seen running: Seen working, Doesn't work, and Never seen running
  (the change's own parts and items no test went through), plus one line for the checks on existing behaviour.
- **Findings** (a review) and **Decisions** (a build) keep everything read in the code: security, edge cases,
  conventions, open decisions, risks, points worth raising. A finding no observation shows is never on this page.
- A finding that a test or the person saw failing is folded into that Doesn't work row and decided there. Its key is
  in `claimed_findings`, and the Findings and Decisions tabs leave it out. No key is in both places.

## Shape

```
record.page = {v: 1,
  headline: {text, from: "caption" | "plan" | "pr"} | null,
  counts: {working, broken, unseen, unchanged},          // the lengths of the groups below; the strip reads these
  action: {row: row key, frames: [frame], video: path | null, from: "main" | "first"} | null,
  working: [row], broken: [row],
  unseen: {count, items: [unseen]},
  unchanged: {count, works, broken, items: [observation ids]},
  parts: {how: "ran" | "aimed", total, seen, items: [part]} | null,   // null: the pass named no changed parts
  observations: {<id>: observation},                     // everything the pane shows; no fetch on click
  detail: {<behaviour id>: detail},
  claimed_findings: [finding keys],                      // folded into broken rows: Findings and Decisions skip them
  sections: [],                                          // reserved for sections brought up front later
  from: {report: hash | null, walkthrough: time | null, built: time}}
```

### row

```
row: {key, group: "working" | "broken", title, seen, expected: text | null,
      obs: [observation ids], frames: [frame],           // every frame of every observation; the grid shows the first
      items: [behaviour ids], findings: [finding keys], decisions: [decision ids],
      fresh: bool, older?: true, parts: [part keys]}
```

- `key` is stable across rebuilds:
  - `scenario:T2` for a scenario's working cell;
  - `item:J1` for two or more scenarios that each show exactly that one item;
  - `copy:FC6` for changed words people already knew;
  - `problem:<lead>` for a broken row. The lead is a review finding's key when the row holds one (`BUG-1@a1b2c3`),
    else the earliest failing case (`T4/c2`).
- `title` is the row's caption:
  - a working cell: the scenario's own caption when every case passed, else its first passing case's caption;
  - a broken row: the lead finding's title (a review's, or a failing test's once explained), else the problem title
    from the caption pass, else the lead case's caption.
- `seen` is what the lead observation showed, and `expected` is what should have held (broken rows only).
- `findings` is never empty on a broken row that holds a finding, and always empty on a working row.
- A working row never holds a broken observation, a finding, or a walkthrough item marked `fault`.
- `claimed_findings`: the engine's own open list counts each of them on Behaviour (`open.items[].tab` is
  `evidence`), not on Decisions; what each one holds (finishing, the PR) is unchanged.
- `fresh: false` with `older: true` means it ran on older code. The row keeps its group and says so in one line.

### observation

The unit of the page: one case of one scenario, one of the person's own observations, or one slow step or changed
known text.

```
observation: {id: "T3/c2" | "obs:4" | "T1/slow1" | "copy:FC6",
  scenario: "T3" | null, case: "c2" | null, source: "test" | "you",
  kind: "change" | "existing",
  result: "works" | "broken" | "waits" | "skipped" | "couldnt",   // pass | fail | needs-you | skipped by you | untestable
  what,                                      // what must hold for the change to be right
  caption,                                   // what was seen: the case's `seen`, else the caption pass, else `what` on a
                                             // pass, else the test's own `actual`
  expected: text | null,                     // on broken: `what`
  frames: [frame], video: "test-videos/T3.mp4" | null, step: {name, ms} | null, input: text | null,
  items: [behaviour ids],                    // the plan criteria and walkthrough items its scenario shows; links made
                                             // against an earlier meaning of the scenario's id are dropped
  parts: [part keys], parts_how: "ran" | "aimed" | null,
  finding: key | null,                       // the failing test's finding made from it, or the finding it shows
  related: bool,                             // false: a failure about something the change did not touch (below)
  at, fresh, older?, kept?, accepted?}

frame: {kind: "shot" | "exchange" | "poster", src?: task-relative path, exchange?: {kind, request, status?, response},
        caption, obs: observation id}
```

- A case's frame is its own screenshot (`shot`) or exchange (`exchange`). A scenario that names none gives each case
  its screenshots in order (the last one repeats), then its exchanges, then its video's poster (`<id>.jpg`).
- The findings in the status (`findings.open`) carry `scenario` (a failing test's own finding) and `scenario_ids`
  (the failing tests placed under a finding), which the page folds by.
- Media paths are relative to the task folder and are served by GET /api/record/media (`flowrecord.card_media`
  keeps every frame of a finished card).

### unseen

```
unseen: {key, title, why: "read_in_code" | "not_tested" | "waits_on_you" | "couldnt_run" | "skipped" | "code_not_run",
         finding: null, items: [behaviour ids], refs: ["path:line"], action: "show" | "retest" | "step" | null}
```

- It lists:
  - every plan criterion and every standalone walkthrough journey, screen, rule, contract, existing-users row and
    output that no observation shows (`read_in_code` when a code check read it, else `not_tested`; action `show`);
  - each scenario waiting on the person (`waits_on_you`, action `step`), one Flow couldn't run (`couldnt_run`, action
    `retest`), and one the person skipped (`skipped`);
  - each changed part no scenario ran or aimed at (`code_not_run`).
- Feel rows (waits, states, copy) and what changed underneath are never listed: they are detail.
- A walkthrough item marked `fault: true` (its words state a defect) is never listed here, nor anywhere on the page,
  unless a failure shows it: it joins a broken row when that row's failing scenario shows it or the row's cause is at
  its place (as findings fold). Otherwise it was only read in the code, and it reaches the person as one of the
  walkthrough's points worth raising (or a risk to decide), on Findings or Decisions.
- A confirmed finding no observation shows is not here (it stays on Findings or Decisions): `finding` is always
  null in v1.

### part and detail

```
part:   {key: "src/orders/search.js::searchOrders", name, file, function | null, lines: "80-110" | null,
         by: [observation ids]}
detail: {kind, title, before, after, why, refs: ["path:line"], decisions: [decision ids]}
```

- `name` is the caption pass's plain name for the part, else "<function> in <file>".
- `detail` holds every behaviour a row or an unseen line names, for the pane: its words, before and after, why, where
  in the code, and the decisions about it.

## How the rows are made

1. **Observations** come from the latest test report (each `checks[]` entry is a case; a scenario with none is one
   case `c0` from its `expected`, `seen` and `actual`), the person's observations (record.json `evidence`, kind
   `observation`), slow steps and changed known text. The repository's own checks (lint, its test suite) are left
   out.
2. **Doesn't work**: every `broken` observation about the change, folded by problem:
   - existing links: a failing test's finding (`scenario`), a finding's `scenarios` and `also` entries;
   - the place of the fault: two causes in the same file and the same changed part's lines, or within 15 lines;
   - the fold pass's groups (cached; it only decides members the links leave apart and that share a scenario, an
     item or a file).
   A failure is about the change when its scenario is a `change` one, runs through a changed part (`parts`), or is a
   `regression` (it passed on the base branch). An `existing` scenario's failure that touches no changed part is a
   finding or a setup problem, never a row, and its finding is not claimed. When the pass named no parts at all, every
   failure counts.
3. **Seen working**: one cell per `change` scenario from its passing cases. Two scenarios that each show exactly one
   and the same item are one cell. A change with no `change` scenarios takes its `existing` ones that went through a
   changed part.
4. **In action**: the `main` scenario's row, else the first `change` scenario with a video, else the first with a
   frame. Its frames are that scenario's key frames in step order.
5. **Unchanged**: every `existing` observation that is not in a cell. A broken one is also a Doesn't work row.
6. **Never seen running**: as listed above.
7. **Counts** are the lengths of 2, 3 and 6 and the count of 5.

What leaves the page because it is not an observation: waits under 3 s (`SLOW_MS`), wording, and screen states. Two
come back as observations, by data:
- a step of 3 s or more, or a Feel wait marked `slow`, is a working observation ("Run the search took 3.4 s") in its
  scenario's cell;
- a Feel copy row with `before` that differs from its `text`, shown by a scenario, is its own working cell
  ('Orders page title now reads "Your orders" (was "Order history")').

## What the page reads from the test report

All optional; an older report gives each scenario one case and counts every scenario as `change`.

```
scenario: {..., kind: "change" | "existing", main: true?, parts: [part keys], regression: true?,
           checks: [{id: "c1", what, result: "pass" | "fail" | absent, seen?, actual?, input?, shot?, exchange?,
                     step?, file?, line?}]}
```

- `shot` must be one of the scenario's own screenshots, and `exchange` and `step` must be in range; anything else is
  dropped.
- The changed parts are `lib/flowscenarios.py changed_parts(task_dir)` when the engine has it, else the task
  folder's `changed-parts.json` (`{parts: [{key, file, function, lines}]}`).

## Captions (`flow record --plain`)

One cheap pass (skills/plain-words) fills only the slots the page left empty, each by the id it was given:

| Slot | Input | Answer |
|---|---|---|
| a case's caption (a failing check with no `seen`, or one whose `what` is shorthand; a scenario with no checks is said by its plain words, `seen`) | `{id, scenario, what, actual, result, note}` | `{captions: [{id, caption}]}` |
| the headline | the change's title and the main scenario's captions | `{headline}` |
| a broken row's title, with no finding | the folded cases' captions | `{problems: [{key, title}]}` |
| a changed part's name | `{key, file, function}` | `{parts: [{key, name}]}` |

Then, when two failures are left apart that share a scenario, an item or a file, one fold pass (skills/same-finding,
problems mode) answers `{groups: [[member keys]]}`.

Each answer is kept in the task folder's `captions.json` under a hash of the slot's input, so the same input is never
asked twice, and an answer for an id not asked, an extra field, or a row is dropped.

## The fixture

`tests/fixtures/page/shop-orders/` is an invented review (acme's shop, "search your orders, ten at a time"), and
`app/fixtures/record/shop-orders-page.json` is the page the engine builds from it (`python3 tests/page_test.py
--write-app-fixture` writes it again).
