# A browser test's recording (test-replays/<ID>.json)

These shapes are for design.md section 40. The code is in `lib/flowreplay.py`, written by bin/flow
`keep_test_replays` after a test pass; the tests are `tests/replay_test.py` and `tests/run.py test_replay_record_test`.

One file per browser test, in the task folder's `test-replays/`, beside `test-videos/`, named by the scenario's id.
A reader takes a file through `flowreplay.load(path)`: a file that does not hold this shape reads as no recording,
and the next pass removes it. Nothing in a file is code: every action is data a replay maps to Playwright calls.

## The file

```
{"replay": 1, "id": "T1", "name": "Create a team", "recorded": "2026-12-18T10:00:00", "replayable": true,
 "start": "http://localhost:8101/teams.html",
 "lead_in": [<action>, ...],
 "steps": [{"name": "fill in the team", "actions": [<action>, ...]}, ...],
 "setup": [<request>, ...],                       (optional)
 "needs": "signed in, with a team",               (optional)
 "fresh": [{"label": "Team name", "value": "flow-test-acme-7k2"}]}   (optional)
```

- `name`: the scenario's name from the report, the words the app shows.
- `recorded`: when the pass wrote it (local time, as Flow's other stamps).
- `start`: the page the browser was on when the scenario's video started; null when no page address was seen.
- `lead_in`: the browser actions before the video, since the previous scenario's video ended (typically the sign-in
  and opening the page). When neither the lead-in nor the steps type a password, the pass's last sign-in before it
  (from its last page opened before the password to the click or key that sent the form) comes first, so a test
  that relied on an earlier test's sign-in still starts signed in. A replay plays the lead-in quickly, not as steps.
- `steps`: the actions between the video's start and its end, grouped under the step names the tester gave with
  Flow's `step_started` (in the report's spelling when it names the same step). An action before the first named
  step joins it; a named step with no actions is left out. A tester that named no steps gives one step named as the
  scenario. Empty when the scenario only looked at its start page.
- `setup` and `needs`: the scenario's, from the report (skills/implement-plan, test-report.md): the requests a replay
  sends again before the lead-in, or what it needs in plain words when its setup can't be written as requests.
- `fresh`: the report's values marked `fresh` that this recording uses (in `start`, `lead_in`, `steps` or `setup`).
  A replay makes a new value for each and puts it everywhere the recorded one appears, the longest first.

A scenario Flow can't replay keeps no actions:

```
{"replay": 1, "id": "X1", "name": "Open an order and come back", "recorded": "...", "replayable": false,
 "why": "it does something in the browser Flow can't repeat step by step", "detail": "await page.goBack();"}
```

`why` is said after "Can't replay this test:"; `detail` is the code that could not be read (secrets hidden), for
whoever reads the file, never shown in the app. The reasons: it runs a script in the page; it clicks or drags by
screen position; it answers a dialog the page opened; it switches between browser tabs; it uploads a file from
outside the test's folder; it types a password that isn't one of the test's own accounts; it would keep a password
Flow keeps private; it does something in the browser Flow can't repeat step by step.

## Actions

| `do` | Fields | From the MCP's code |
|---|---|---|
| `goto` | `url` (http or https) | `page.goto('…')` |
| `click`, `dblclick` | `target`; `button` (left, right, middle), `modifiers` (Alt, Control, ControlOrMeta, Meta, Shift), `count`, `position` `{x, y}` | `.click({ … })`, `.dblclick()` |
| `hover` | `target`; `position` | `.hover()` |
| `fill` | `target`; `text`, or `secret` instead | `.fill('…')` |
| `type` | `text` or `secret`; `target` (none: the keyboard) | `.pressSequentially('…')`, `page.keyboard.type('…')` |
| `press` | `key` (`Enter`, `Control+a`); `target` (none: the keyboard) | `.press('…')`, `page.keyboard.press('…')` |
| `check`, `uncheck` | `target` | `.check()`, `.uncheck()` |
| `select` | `target`, `values` (strings) | `.selectOption('…' \| ['…'])` |
| `upload` | `files` (relative to the task folder); `target` | `fileChooser.setFiles([…])` (after the click that opened the chooser), `.setInputFiles(…)` |
| `wait` | `seconds` (at most 60), or `target` and `state` (visible, hidden, attached, detached) | `new Promise(f => setTimeout(f, N * 1000))`, `.waitFor({ state })` |

`secret: "login"` stands for the stack's login file's password, read from the file when the replay runs; the file
never holds it. An `upload` without a target sets the files of the chooser the action before it opened: a replay
waits for the chooser around that click.

## Targets

A target is a locator chain, a list of links applied in order from the page:

| `by` | Fields | From |
|---|---|---|
| `role` | `role`; `name`, `exact`, `checked`, `disabled`, `expanded`, `includeHidden`, `pressed`, `selected`, `level` | `getByRole('button', { name: 'Save', exact: true })` |
| `text`, `label`, `placeholder` | `text`; `exact` | `getByText(…)`, `getByLabel(…)`, `getByPlaceholder(…)` |
| `testid` | `id` | `getByTestId(…)` |
| `css` | `selector` (CSS, with Playwright's pseudo-classes; never `text=`, `xpath=`, `internal:` or `>>`); `has_text`, `has_not_text` | `locator('…', { hasText })` |
| `frame` | | `contentFrame()`; `frameLocator('#x')` is `css` then `frame` |
| `first`, `last` | | `first()`, `last()` |
| `nth` | `index` | `nth(1)` |
| `filter` | `has_text` or `has_not_text` | `filter({ hasText: … })` |

A name or text is a string, or a regular expression as `{"regex": "save d", "flags": "i"}` (`getByRole('button',
{ name: /save d/i })`).

## Setup requests

```
{"method": "POST", "url": "/api/teams", "headers": {"Authorization": "Bearer {{token}}"},
 "body": {"name": "flow-test-acme-7k2"}, "save": {"team_id": "data.id"}, "what": "the team"}
```

`method` is GET, POST, PUT, PATCH or DELETE. `url` is a path on the slot's API address or an http(s) address.
`body` is the JSON sent. `save` takes values from the JSON response by a dotted path, which later requests use as
`{{name}}` in their url, headers and body; `{{login_email}}` and `{{login_password}}` are the stack's login file's,
filled in when the replay runs. The requests of one replay share cookies. A request that uses a name nothing saved
before it makes the whole setup malformed; the report's validation drops it, and the scenario then has no setup.

## While the pass runs (test-capture.jsonl)

The pass's stream is read as it comes (bin/flow pump_stream's `tap`, `flowreplay.Capture`) into the task folder's
`test-capture.jsonl`, one record a line, each with the pass's token (`"pass"`): `{"k": "start"}` when a run of the
pass begins (a pass that continues one stopped partway appends), `{"k": "browser", "tool", "error", "url"?,
"actions" | "why"+"detail", "tab"?, "videos"?, "chapter"?, "restarted"?}` per Playwright MCP call (its code already
parsed; looking-only tools such as snapshots, screenshots and timing reads are left out), `{"k": "flow", "tool":
"scenario_started" | "step_started" | "scenario_result", "id", "name"?}`, and `{"k": "copy", "videos": {file: id}}`
for a command that copied a video as `<ID>.webm`. It holds no secret of the login file. `keep_test_replays` builds the
files from it once the report is in.
