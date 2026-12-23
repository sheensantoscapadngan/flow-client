# The evidence page (`record.page`, 0.5.0)

The Behaviour tab's evidence-led view. `lib/flowpage.py` builds it from files only (no model, no network) at the end
of `lib/flowrecord.py build()`, so it rides every `record` in GET /api/tasks/<id> and `flow status --json`, and
`flow record --page [--json]` prints it. A record without `page` (an older engine, a stored record from before 0.5.0,
or a build that failed) shows one line saying Flow could not build the page; there is no older view of it (0.5.3).

The rule it is built by: a row exists only for something seen running; each fact appears once, in one place; words
are captions to the pictures; the model writes captions only, code builds the rows.

- **Behaviour** (this page) holds only what was seen running: Seen working, Doesn't work, and Never seen running
  (the change's own parts and items no test went through), plus one line for the checks on existing behaviour.
- **Findings** (a review) and **Decisions** (a build) keep everything read in the code: security, edge cases,
  conventions, open decisions, risks, points worth raising. A finding no observation shows is never on this page.
- A finding that a test or the person saw failing is folded into that Doesn't work row and decided there. Its key is
  in `claimed_findings`, and the Findings and Decisions tabs leave it out. No key is in both places.

Nothing raw reaches the person: every string the page shows (the change, headline, titles, captions, step names, unseen lines,
a detail's title and why) is said plainly or not at all. `flowpage.said()` takes the first of a field's sources that
is plain words, with a bare id in brackets ("(T2)") cut off, and passes over anything that looks like a file path,
an engine id (T2, BUG-1@…), a page key (`scenario:…`, `file::function`) or a key word; when none is, the field falls
back to plain words of its own (`SAID_NOTHING` for a case by its result, `KIND_WORDS` for an item by its kind, "A
step"). Only a changed contract's, route's, output's or schema's before and after are kept as written (they are code).
Where in the code something is (`refs`, a part's `file`) is detail for the pane's code links, never a name.
tests/page_test.py `nothing_raw` checks every demo page and the fixture's, before and after the caption pass.

## Shape

```
record.page = {v: 1,
  headline: {text, from: "caption" | "plan" | "pr"} | null,
  change: {shifts: [shift]} | null,                      // 0.5.3: shown where the headline is; null: the headline leads
  counts: {working, broken, unseen, unchanged},          // the lengths of the groups below; the strip reads these
  action: {row: row key, frames: [frame], video: path | null, from: "main" | "first"} | null,
  working: [row], broken: [row],
  unseen: {count, items: [unseen]},
  unchanged: {count, works, broken, items: [observation ids]},
  gone: {count, items: [gone]},                          // what the change no longer does: off the rows and the counts
  parts: {how: "aimed", total, seen, items: [part]} | null,   // null: no test pass was aimed at changed parts yet
  observations: {<id>: observation},                     // everything the pane shows; no fetch on click
  detail: {<behaviour id>: detail},
  claimed_findings: [finding keys],                      // folded into broken rows: Findings and Decisions skip them
  sections: [],                                          // reserved for sections brought up front later
  from: {report: hash | null, walkthrough: time | null}}   // what it was built from; no build time, so the same inputs give the same page
```

### row

```
row: {key, group: "working" | "broken", title, seen, expected: text | null,
      obs: [observation ids], frames: [frame],           // every frame of every observation; the grid shows the first
      items: [behaviour ids], findings: [finding keys], decisions: [decision ids],
      against: [decision ids], cause: [{file, line}],    // broken rows only (app/docs/shapes-decisions.md)
      fresh: bool, older?: true, parts: [part keys],
      shifts: [shift ids]}                               // the shifts of the change this row shows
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
- A working row never holds a broken observation, a finding, or a walkthrough item marked `fault`. A broken row holds
  its failures first, then the passing checks of the same behaviour (How the rows are made, 3).
- `claimed_findings`: the engine's own open list counts each of them on Behaviour (`open.items[].tab` is
  `evidence`), not on Decisions; what each one holds (finishing, the PR) is unchanged.
- `fresh: false` means code its tests went through changed since it was last seen (bin/flow `seen_on`, worked out
  from the files each test covers; design.md section 19, "The story of the change"). The row keeps its group and
  says so in one line, with `commit`, the commit it was last seen on. `older: true` with `fresh: true` is a result
  from an older commit the changes since do not reach: current, and shown with no mark. The app draws the rows with
  `fresh: false` first.
- `against` (broken rows): the current decisions with a reliable `not_followed` whose failing evidence is this row's
  observations, each on its first such row only; they are in `decisions` too, and nowhere else on Decisions
  (record.attention). The pane leads with them ("Goes against: <chosen>").
- `cause` (broken rows): where the row's failures and findings are, each place once.
- `waits` (working rows): the scenario of this row that waits on the person, when only part of the row's proof is such a
  test; `stand_in` names what it passed with, or is `null`. The row says so and its pane has the step. A row all of
  whose observations are of tests that wait is not a working row at all: it is that test's line in `unseen`, once.
- `shifts`: the shifts of the change whose `rows` name this row, in the change's order; `[]` when it shows none. A row
  has no before or after of its own: what changed is said once, in the change.

### gone

```
gone: {key, title, why, obs: [observation ids], frames: [frame], commit?}
```

A test that left the change (lib/flowproof.py `gone`: no file it covers is in the change's diff any more, or, where
Flow has no record of what it covers, a pass said so with a reason). `key` and `title` are the ones its row had,
`why` is a plain sentence, and `obs` are what was last seen of it, still in `observations`. It is in no group and no
count; a behaviour only such tests showed is not listed as never seen running either. The app draws one closed line
for all of them at the foot of the page.

### shift (the change)

```
shift: {id: "SH1", was: text | null, now: text,
        was_from: "code" | "seen",                       // read in the base branch's code, or seen running before
        rows: [row keys],                                // working and broken rows that show it, in the page's order
        seen: frame | null}                              // when seen: a frame of one of its rows with its Before
```

The change is what someone who knew the product before would notice is different, said once at the top: one shift
per difference (a fix: what went wrong, then what happens; a new feature: the absence or the old workaround, then
the new way; a refactor: one shift whose Now says nothing you'd notice changes). The walkthrough's Client surface
part writes them (skills/walkthrough-doc, "The change", its JSON block's `change`), the check (by what checks the work)
checks each Was against the base branch's code and each Now against the change's, and the page takes them as written,
in its order:

- The model writes the words; code makes the links. A shift `proves` walkthrough items and plan criteria. Its `rows`
  are the working and broken rows whose `items` hold one of those, or a facet of one: the same links every row
  already has to the behaviours its observations' scenarios show. An id the record does not have is dropped.
- `now` and `was` are said plainly or not at all (`said()`): a shift whose Now is no person's words is left out; a
  Was that is not becomes `null`.
- `was_from` is `"seen"` when a row that shows the shift has a frame with a current Before (`frame.base`, not
  `stale`) that is about the shift: the Before pass's check it repeats, when that before's `about` holds one of
  the shift's behaviours (with no `about`, when the row's scenario shows just one), or the command recorded on the
  base branch. `seen` is that frame,
  which the app shows under the shift, Before and After. Otherwise it is `"code"`, and the app says "from the code"
  beside the Was, so it never reads as evidence. A Before seen on a base the change has since moved on from never
  makes a Was seen.
- `rows: []`: no test went through what it proves; the app says it was not seen running yet.
- `change` is null when the walkthrough names no shift (one written before 0.5.3, or a Client surface part that was
  not written): the app shows the headline in its place. A card gets its shifts when its walkthrough's Client surface
  part is next written (the next walkthrough build writes it again, as its instructions changed).

### observation

The unit of the page: one case of one scenario, one of the person's own observations, or one slow step or changed
known text.

```
observation: {id: "T3/c2" | "obs:4" | "T1/slow1" | "T1/wait-FW2" | "copy:FC6",
  scenario: "T3" | null, case: "c2" | null, source: "test" | "you",
  kind: "change" | "existing",
  result: "works" | "broken" | "waits" | "skipped" | "couldnt",   // pass | fail | needs-you | skipped by you | untestable
  what,                                      // what must hold for the change to be right
  caption,                                   // what was seen: the case's `seen` (a scenario with no checks: its own
                                             // `seen`, else its plain words), else the caption pass, else `what` on a
                                             // pass, else the test's own `actual`
  expected: text | null,                     // on broken: `what`
  frames: [frame], video: "test-videos/T3.mp4" | null, step: {name, ms} | null, input: text | null,
  items: [behaviour ids],                    // the plan criteria and walkthrough items its scenario shows; links made
                                             // against an earlier meaning of the scenario's id are dropped
  parts: [part keys], parts_how: "aimed" | null,   // the changed parts its scenario's path was aimed at
  finding: key | null,                       // the failing test's own finding (TEST-n), once folded
  related: bool,                             // false: a failure that is not the change's (below)
  slow?: true, words?: true,                 // a slow step or wait; changed words people already knew
  before: {before: "B1" | null,              // the same check seen before the change (its first frame's `base`): the
           stale: bool,                      // Before pass's check it names, or null for the command recorded on the
           steps: "same" | "changed" | null} // base branch; out of date; whether the test took the before's steps
          | null,
  at,                                        // when its result was seen: when the pass that gave it landed it (a
                                             // test pass, finish's verify pass, a step finished with the person)
  fresh, older?, kept?, accepted?}

frame: {kind: "shot" | "exchange" | "cast" | "poster", src?: task-relative path,
        exchange?: {kind, request, status?, response, http?},             // written down, or made by `flow http`
        exit?, duration?, cut?, command?,                                  // a cast: a terminal recording
        base?: twin | null,                                                // the same check seen before the change
        caption, obs: observation id}

twin: {kind: "shot" | "exchange" | "cast", src, caption,                   // a frame of its own kind: what was seen
       exchange?, exit?, duration?, cut?,                                  // there is its caption
       stale: bool,                                                        // seen on a base the change moved on from
       steps: "same" | "changed" | null,                                   // the test took the before's browser steps
       before: "B1" | null}                                                // the Before pass's check, or null
```

- A case's frame is its own screenshot (`shot`), exchange (`exchange`) or recording (`cast`). A scenario that names
  none gives each case its screenshots in order (the last one repeats), then its exchanges, then its video's poster
  (`<id>.jpg`).
- A rerun writes its files under the same names, so the app's address of every file a check shows (its frames, their
  Befores, its video and poster) carries the check's `at` (app `shared/page.ts` stamps each, `api.ts` `fileUrl` puts it
  in the address): a check with a new result is read again, never shown from what the window kept of the old one.
- A `cast` is a command-line test recorded with `flow rec` (lib/flowcast.py): `src` its asciicast v2 file
  (test-casts/T3-export.cast), `exit` the command's exit code, `duration` how long it ran in seconds, `cut` why the
  recording stops early (`size`, `time`, `stopped`, else null), `command` the command line, and `base` the same
  command recorded on the base branch (`flow rec --base`, test-casts/T3-export.base.cast), shown beside it as Before and
  After. The app plays it in its own terminal (read-only, play, pause, replay, long pauses shortened); the tile shows its
  last screen at once.
- **Before and After** (0.5.3). Any frame can carry its Before (`base`), whatever kind each side is, and the app
  shows the two side by side, Before and After. A twin comes from the Before pass (lib/flowbefore.py, `flow before`):
  the test's check names the before it repeats (`before: "B1"`), and the before report's evidence for it (a
  screenshot in before-shots/, a request saved by `flow http`, a command recorded by `flow rec --base`) is the twin.
  Pairing is explicit, never guessed: a check naming a before the report doesn't have, or whose file Flow doesn't
  read (outside the card, another kind of file, missing), has no twin, and a before no check names is shown nowhere.
  A cast with its base-branch recording (`flow rec --base`) is a twin too, with `before: null`. `stale` is true when
  the before was seen on a base the change has since moved on from (status `before.bases`, after `flow
  update-base`): the app labels it "Before, on an older base", and it never makes a shift's Was seen. `steps` is
  `"changed"` when the test could not take the before's recorded browser steps in the same order (the change altered
  them on purpose), which the app says under the pair.
- **The exchange is what Flow sent.** An exchange that names a file `flow http` saved (`{"kind": "http", "http":
  "test-http/T3-list.http"}`, lib/flowhttp.py) is what the file holds: the request as sent and the answer as it came,
  credentials hidden, transport headers left out; its `http` is `{src, status, ms, cut}`. What the tester typed beside
  it is never shown, and a file outside the card or of another kind is not read.
- **The recording is the truth.** An exchange in the report that names a recording (`{"kind": "cli", "cast":
  "test-casts/T3-export.cast"}`) is what the recording says: its command, what it printed and its exit code. What the
  tester typed beside it is never shown. A recording outside the card folder (an absolute path, `..`, a link out of
  it), one that is not a `.cast` file, or one made before the scenario's id took its meaning is not read, and the
  exchange is left out. A report whose exchanges were typed shows them as before (`exchange`).
- A picture or recording named after a scenario counts only when it was made once the scenario's id took the meaning
  it has now (`flowscenarios.media_holds`, by the file's time): a screenshot an earlier test took under the same id is
  left out, never shown as this one's.
- The findings in the status (`findings.open`) carry `scenario` (a failing test's own finding) and `scenario_ids`
  (the failing tests placed under a finding), which the page folds by.
- Media paths are relative to the task folder and are served by GET /api/record/media (`flowrecord.card_media`
  keeps every frame of a finished card, a recording's base twin included).

### unseen

```
unseen: {key, title, why: "read_in_code" | "not_tested" | "waits_on_you" | "couldnt_run" | "skipped" | "code_not_run",
         scenario: "H1" | null,              // the test it is, on a line for a test (its pane's step and Test again)
         items: [behaviour ids], refs: ["path:line"], action: "show" | "retest" | "step" | null,
         stand_in?: "Acme Cloud",            // waits_on_you: what it passed with, while the real check waits
         obs?: [observation ids],            // waits_on_you: what held so far, still in `observations`
         parts: [part keys]}                 // the changed parts the line is about (code_not_run)
```

- It lists:
  - every plan criterion and every standalone walkthrough journey, screen, rule, contract, existing-users row and
    output that no observation shows (`read_in_code` when a code check read it, else `not_tested`; action `show`);
  - each scenario waiting on the person (`waits_on_you`, action `step`), one Flow couldn't run (`couldnt_run`, action
    `retest`), and one the person skipped (`skipped`);
  - each changed part no scenario ran or aimed at (`code_not_run`): a part with a name has its own line
    (`part:<key>`, titled by its name); the parts not named yet are one line, `parts:unnamed`, said in plain words
    ("A changed part", "3 changed parts", "Another changed part" beside named ones), with their places in `refs`.
    A file or function is never a line's title.
- Feel rows (waits, states, copy) and what changed underneath are never listed: they are detail.
- A walkthrough item marked `fault: true` (its words state a defect) is never listed here, nor anywhere on the page,
  unless a failure shows it: it joins a broken row when that row's failing scenario shows it or the row's cause is at
  its place (as findings fold). Otherwise it was only read in the code, and it reaches the person as one of the
  walkthrough's points worth raising (or a risk to decide), on Findings or Decisions.
- A confirmed finding no observation shows is not here (it stays on Findings or Decisions). A line never carries a
  fault or a finding.

### part and detail

```
part:   {key: "src/orders/search.js::searchOrders", name, file, function | null, lines: [[80, 110], ...],
         by: [observation ids]}
detail: {kind, title, before, after, why, refs: ["path:line"], decisions: [decision ids]}
```

- `name` is the caption pass's plain name for the part, else `null` (a part not named yet is never called by its file
  or function; it is on the `parts:unnamed` line).
- `detail` holds every behaviour a row or an unseen line names, for the pane: its words, before and after, why, where
  in the code, and the decisions about it. A changed contract (`kind: "contracts"` with the walkthrough's `before`)
  has its request and response then as `before` and now as `after`; a new one, only its response as `after`.

## How the rows are made

1. **Observations** come from the latest test report (each `checks[]` entry is a case; a scenario with none is one
   case `c0` from its `expected`, `seen` and `actual`, whose frames are everything the scenario captured: each
   screenshot, then each exchange, in the order made), the person's observations (record.json `evidence`, kind
   `observation`), slow steps and changed known text. The repository's own checks (lint, its test suite) are left
   out. Nothing a test captured is left out (`case_frames`): a check has the screenshot and the exchange it names; the
   frames no check names go one a check, in order, to the checks that name none only when there are exactly as many
   of a kind (screenshots first), and every other is the test's own, after its last check's frames, captioned in the
   test's words. A check left with no frame has the video's poster when the test captured nothing else.
2. **Doesn't work**: every `broken` observation about the change, folded by problem:
   - existing links: a failing test's finding (`scenario`), a finding's `scenarios` and `also` entries;
   - the place of the fault: two causes in the same file within 15 lines of each other (`same_place`; a changed
     hunk is no measure, a new file being one hunk). A finding no link names joins a failure only there. A failure's
     cause is where explain-failure found it (its failing test's finding), else where the test pass suspected it (the
     scenario's `file` and `line`);
   - the fold pass's groups (cached; it only decides members the links leave apart and that share a scenario, an
     item or a file).
   A failure is about the change unless its scenario is an `existing` one and either failed on the base branch too
   (`on_base: "fail"`) or went through no changed part (`parts`) and is no regression (`on_base` is not `"pass"`).
   One that is not the change's is a finding or a setup problem, never a row, and its finding is not claimed. When the
   pass named no parts at all, only `on_base` can set a failure apart.
3. **Seen working**: one cell per `change` scenario from its passing cases. Two scenarios that each show exactly one
   and the same item are one cell. A change with no `change` scenarios takes its `existing` ones that went through a
   changed part. One behaviour is one row: a test's cell joins a broken row, after its failures, when that row holds a
   failing case of the same test, or when the row is about every item the cell shows (`joins`, `absorb`); it is then
   no cell. What the broken row goes against and where its cause is stay its failures' alone. The person's own
   observations and changed words stay cells.
4. **In action**: one scenario, the `main` one, else the first `change` scenario with a video, else the first with a
   frame, and the row it shows in. Its frames are that scenario's key frames in step order and its `video` that
   scenario's own recording, never another test's in the same row (0.5.9; `tests/page_test.py` `action_one_test`).
5. **Unchanged**: every `existing` observation that is not in a cell. A broken one is also a Doesn't work row.
6. **Never seen running**: as listed above.
7. **Counts** are the lengths of 2, 3 and 6 and the count of 5.

What leaves the page because it is not an observation: waits under 3 s (`SLOW_MS`), wording, and screen states. Two
come back as observations, by data:
- a step of 3 s or more, or a Feel wait marked `slow`, is a working observation ("Run the search took 3.4 s") in its
  scenario's cell;
- a Feel copy row with `before` that differs from its `text`, shown by a scenario, is its own working cell
  ('Orders page title now reads "Your orders" (was "Order history")').

## What the page reads from the task folder

The card's test record (`test-record.json`, lib/flowproof.py): every scenario with its last result, merged from each
pass's report (`test-report.md`, skills/implement-plan, Mode: test), in the report's own shape. A card from before
the record is read from its last report. All of it optional; an older report gives each scenario one case and counts
every scenario as `change`.

```
scenario: {id, name, did, expected, actual, seen, result, note, file, line, screenshots, exchanges, steps, ...,
  kind: "change" | "existing",        // what the change does, or existing behaviour it must keep
  main: true?,                        // the one scenario that is the change's main path end to end
  parts: [part keys],                 // the changed parts its path went through (the pass's claim: "aimed")
  on_base: "pass" | "fail"?,          // an `existing` scenario that failed, run once on the base commit
  file?, line?,                       // where the pass suspects a failure's cause
  checks: [{id: "c1",                 // c1, c2, ... kept on reruns, never given to another check
            what,                     // what must hold for the change to be right
            result: "pass" | "fail" | absent,   // absent while open for the person's step
            seen?,                    // the caption: what a person watching saw
            actual?, input?,          // the terse detail; the case's input when it differs
            shot?,                    // one of the scenario's own screenshots, that shows this check
            exchange?, step?,         // an index into its exchanges, and into its steps
            before?}],                // the Before pass's check it repeats ("B1"), so the page pairs them
  before?,                            // the same, on a scenario with no checks (its c0)
  exchanges: [{kind, request, status?, response}   // typed by the tester (an older report)
              | {kind: "cli", cast: "test-casts/T3-export.cast"}    // recorded with `flow rec`: read from the file
              | {kind: "http", http: "test-http/T3-list.http"}]}   // sent with `flow http`: read from the file
```

- The page reads the cases through `flowscenarios.cases(sc, poster)` and `kind`, `main`, `parts` and `on_base`
  through `flowscenarios.scenario_facts(sc)`: a `shot` that is not one of the scenario's screenshots, an `exchange` or
  `step` out of range, or a malformed value is dropped, never guessed. A scenario with no checks is one case, `c0`,
  from its `expected`, `seen` and `actual`, with its first screenshot (else the recording's poster) as its frame.

`before-report.md`, the Before pass's report (skills/implement-plan, Mode: before; read with `flowbefore.read`): its
last JSON block, whose `base` (the commit the old app ran) and `pass` (which run of the pass it is) Flow writes; a
report without a `base` is not read.

```
{report: "before", base: "<commit>", pass: "<run>",
 befores: [{id: "B1", name, what, seen, via: "ui" | "api" | "cli",
            shot?: "before-shots/B1-1-total.png",
            exchange?: {kind: "http", http: "before-http/B2-order.http"} | {kind: "cli", cast: "test-casts/B3.base.cast"},
            about: [plan criterion ids]}],
 none?: text}                         // why nothing existing changes, when there are no befores
```

A test report's check that repeats a before names it (`before: "B1"`), and Flow stamps the link with the run of the
pass the test pass was given (`before_pass`); the page pairs the two only when that is the report's `pass`
(`flowbefore.linked`), so a later run's B1 is never shown as an earlier check's Before. A shift's Was counts as seen
from a pair only when the before is about one of the shift's behaviours (its `about`, or the observation's own when
its scenario shows just one).

The pass's last run is in `before-status.json` ({status: running | done | none | skipped | failed | stopped, why,
count, base, slot, checkout}; a `running` one whose process is gone reads `stopped`),
apart from state.json, and status carries both as `before` ({bases, status, why, count, base, stale}, null on a card
with no before of any kind). Each browser check's recorded steps are in before-replays/<id>.json, in the shape of a
test's recording (app/docs/shapes-replay.md).

`changed-parts.json`, the changed parts the last test pass was aimed at (bin/flow `test_parts_lines`, read with
`flowscenarios.parts_of`):

```
{v: 1, at: "2026-12-19T09:20:00", code: diff hash,
 parts: [{key: "src/orders/search.js::searchOrders", file, function | null, lines: [[first, last], ...]}]}
```

One part per function a hunk header names (`@@ -85,3 +85,4 @@ function searchOrders`), else per file; tests, docs and
generated files are left out. The test prompt lists them and asks for each on some scenario's path.

`scenarios.json`, what each scenario id means now (`flowscenarios.record`, after each accepted report):

```
{v: 1, next: {T: 7, X: 3},
 items: {"T3": {name, did, via, kind, since: "2026-12-10T11:00:00", epoch: 2, retired: false,
                began?, fixed?, seeded?}}}
```

- An id a report gives to another scenario starts a new epoch: `since` moves to that report's time, and the card's
  `events.jsonl` gets `{"event": "scenarios", "code": "renumbered", "ids": ["T3", "T4"]}`. The next test prompt lists
  the registry so a pass keeps its ids.
- A link to a scenario counts only when it was made at or after its `since` (`link_holds`): the walkthrough's links
  against the part's `written` time, checked as `lib/flowrecord.py walkthrough_data` reads them (`checked_block`), so
  neither the page nor the record joins a test it was not written about; a screenshot named after a test by its file's
  time (`media_holds`); a confirmation's link by its `confirmed_at`; a kept result by when it ran; a value's
  `used_in` and a login's `made_by` are dropped from an earlier report when a rerun gives the id to another scenario;
  a person's acceptance of a failure answers a renumbered id only by the scenario's name.
- The plan's own scenarios and the person's (`H1`) are owned outright (`fixed`) and never change meaning. A card from
  before the registry is seeded in memory from its report (`seeded`): a link of unknown age holds only when its words
  are about that test (`trusted_link`).

## Captions (`flow record --plain`)

One cheap pass (skills/plain-words) fills only the slots the page left empty, each by the id it was given:

| Slot | Input | Answer |
|---|---|---|
| a case's caption (a failing check with no `seen`, or one whose `what` is shorthand; a scenario with no checks is said by its plain words, `seen`) | `{id, scenario, what, actual, result, note}` | `{captions: [{id, caption}]}` |
| the headline (shown only when there is no change) | the change's title and the main scenario's captions | `{headline}` |
| a broken row's title, with no finding | the folded cases' captions | `{problems: [{key, title}]}` |
| a changed part's name | `{key, file, function}` | `{parts: [{key, name}]}` |

Then, when two failures are left apart that share a scenario, an item or a file, one fold pass (skills/same-finding,
problems mode) answers `{groups: [[member keys]]}`.

Each answer is kept in the task folder's `captions.json` under a hash of the slot's input, so the same input is never
asked twice, and an answer for an id not asked, an extra field, or a row is dropped.

## The fixture

`tests/fixtures/page/shop-orders/` is an invented review (acme's shop, "search your orders, ten at a time"), and
`app/fixtures/record/shop-orders-page.json` is the page the engine builds from it (`python3 tests/page_test.py
--write-app-fixture` writes it again). The demo's "Search your orders" (`FLOW_APP_DEMO_SHOP=1`) is this review, and
`app/scripts/make-demo-pages.py` builds every other demo card's page with the same engine.
