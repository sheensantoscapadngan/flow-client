# A test's recordings, and its replay

These shapes are for design.md sections 40 (the recording) and 41 (the replay, from "A replay" below). A test has up
to two kinds of recording: what it did in a page (`test-replays/<ID>.json`, next) and each command it ran (`flow rec`'s
files, "A command's recording" below). Its replay plays both, in the order they ran.

The page recording's code is in `lib/flowreplay.py`, written by bin/flow `keep_test_replays` after a test pass; the
tests are `tests/replay_test.py` and `tests/run.py test_replay_record_test`.

One file per browser test, in the task folder's `test-replays/`, beside `test-videos/`, named by the scenario's id.
A reader takes a file through `flowreplay.load(path)`: a file that does not hold this shape reads as no recording,
and the next pass removes it. Nothing in a file is code: every action is data a replay maps to Playwright calls.

## The file

```
{"replay": 1, "id": "T1", "name": "Create a team", "recorded": "2026-12-18T10:00:00", "replayable": true,
 "start": "http://localhost:8101/teams.html",
 "app": "http://localhost:8101", "api": "http://localhost:8101",           (optional)
 "lead_in": [<action>, ...],
 "steps": [{"name": "fill in the team", "actions": [<action>, ...]}, ...],
 "times": [1766052001.4, 1766052009.8],           (optional)
 "place": <target>,                               (optional, only without steps)
 "setup": [<request>, ...],                       (optional)
 "needs": "signed in, with a team",               (optional)
 "fresh": [{"label": "Team name", "value": "flow-test-acme-7k2"}]}   (optional)
```

- `name`: the scenario's name from the report, the words the app shows.
- `recorded`: when the pass wrote it (local time, as Flow's other stamps).
- `start`: the page the browser was on when the scenario's video started; null when no page address was seen, or when
  opening the page is itself the first named step.
- `app` and `api`: the slot's app and API addresses (scheme, host and port) when the pass ran, so a replay moves the
  pages and the setup's addresses to where the app runs then. A recording without them plays its addresses as they
  are.
- `lead_in`: the browser actions before the video, since the previous scenario's video ended (typically the sign-in
  and opening the page). When neither the lead-in nor the steps type a password, the pass's last sign-in before it
  (from its last page opened before the password to the click or key that sent the form) comes first, so a test
  that relied on an earlier test's sign-in still starts signed in; so it does for a test that did something else
  (signed out) before signing in as part of its steps. Actions done on a page an earlier test left open start with
  opening that page (0.6.6). A replay plays the lead-in quickly, not as steps, and gets to its sign-in form whoever the
  browser is signed in as (design.md section 41).
- `steps`: the actions between the video's start and its end, grouped under the step names the tester gave with
  Flow's `step_started` (in the report's spelling when it names the same step). An action before the first named
  step joins it; a named step with no actions is left out. A tester that named no steps gives one step named as the
  scenario. Empty for a test that only looked at its start page: its replay opens that page (0.5.12).
- `times`: when each step's first action ran, in epoch seconds, one per step: a replay puts the test's commands between
  its page steps by them. Without it (a recording from before 0.5.12), the page steps come first.
- `place`: for a test with no steps, the one element it was about, as a target: the replay brings it into view.
- `setup` and `needs`: the scenario's, from the report (skills/implement-plan, test-report.md): the requests a replay
  sends again before the lead-in, or what it needs in plain words when its setup can't be written as requests.
- `fresh`: the report's values marked `fresh` that this recording uses (in `start`, `lead_in`, `steps` or `setup`).
  A replay makes a new value for each and puts it everywhere the recorded one appears, the longest first.

A scenario Flow can't replay keeps no actions:

```
{"replay": 1, "id": "X1", "name": "Open an order and come back", "recorded": "...", "replayable": false,
 "reason": "cant_replay.other", "detail": "await page.goBack();"}
```

`reason` is why, as a reason code of lib/flowreasons.json (its `words` and `terminal` say it; the app's words are
`shared/replay.ts` `CANT_REPLAY`); `detail` is the code that could not be read (secrets hidden), for whoever reads the
file, never shown in the app. The reasons: `cant_replay.script` (it runs a script that may change the page), `mouse` (it clicks or
drags by screen position), `dialog` (it answers a dialog the page opened), `tabs` (it switches between browser tabs),
`file` (it uploads a file from outside the test's folder), `password` (it types a password from outside the test's
accounts), `secret` (it would keep a password Flow keeps private), `other` (it does something Flow can't repeat step
by step), and `no_steps` (it only looked at a page, and Flow doesn't know which). A run that recorded nothing of a browser
test keeps such a file too (`flowreplay.write_none`): `unclear` (its steps couldn't be told from another test's),
`terminal_run` (it ran in a terminal) or `final_check` (in the final checks), where no steps are recorded. A file from 0.4.2 to 0.5.7 says `why` in
those words instead; `flowreplay.load` reads it as the code (`other` for words it doesn't know).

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
| `scroll` | one of `target` (brought into view), `y` with an optional `x` (pixels from the page's top), `to: "end"` | a page script that only scrolls: `el => el.scrollIntoView()`, `window.scrollTo(0, 400)`, `window.scrollTo(0, document.body.scrollHeight)` |
| `wait` | `seconds` (at most 60), or `target` and `state` (visible, hidden, attached, detached) | `new Promise(f => setTimeout(f, N * 1000))`, `.waitFor({ state })` |

`secret: "login"` stands for the stack's login file's password, read from the file when the replay runs; the file
never holds it. An `upload` without a target sets the files of the chooser the action before it opened: a replay
waits for the chooser around that click.

## Targets

A target is a locator chain, a list of links applied in order from the page:

| `by` | Fields | From |
|---|---|---|
| `role` | `role`; `name`, `exact`, `checked`, `disabled`, `expanded`, `includeHidden`, `pressed`, `selected`, `level` | `getByRole('button', { name: 'Save', exact: true })`, `locator('role=button[name="Save"]')` |
| `text`, `label`, `placeholder` | `text`; `exact` | `getByText(…)`, `getByLabel(…)`, `getByPlaceholder(…)`, `locator('text=Save')` |
| `testid` | `id` | `getByTestId(…)` |
| `css` | `selector` (CSS, with Playwright's pseudo-classes; never `xpath=`, `internal:` or `>>`, and `role=` and `text=` become the links above); `has_text`, `has_not_text` | `locator('…', { hasText })` |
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

## A command's recording (test-casts/, 0.5.12)

`flow rec` keeps each command a test ran as an asciicast (lib/flowcast.py). What running it again takes is in the
cast's header, as `flow.run` (`flowcast.kept_run`, read by lib/flowcommands.py):

```
"flow": {"exit": 0, "duration": 1.2, "cut": null, "base": null,
         "run": {"argv": ["python3", "shop.py", "export", "--json"], "in": {"of": "copy", "path": ""},
                 "env": {"SHOP_DATA": "/tmp/shop"}, "path": ["/…/venv/bin"], "withheld": ["SHOP_TOKEN"],
                 "input": "ABC-123\n", "app": "http://localhost:8101", "api": "http://localhost:8101"}}
```

- `argv`: the command, as arguments; null when it holds a credential. The stack's login is written
  `{{login_email}}` and `{{login_password}}`, and filled in only as the command starts.
- `in`: the folder it ran in: `of` `worktree` (the card's), `copy` (the copy of the code a pass with no stack works in,
  the card's `suite-env/src`), `card` (the task folder) or `elsewhere` (`path` from `/`); `path` is within it.
- `env`: what the test itself had set, by name; `path`: the PATH's entries, when the test changed it. Told from the
  environment the pass started with (`FLOW_ENV_MARKS`, checksums only), so nothing else of the machine's is kept, nor
  what macOS's own python3 and git set. `withheld`: the names of what may be a credential, whose values are not kept.
- `input`: what was on its standard input: the text of a small file, `""` for one that had already ended; left out when
  nothing is known to be there (a terminal), `false` when there was some Flow doesn't keep (a pipe, a big or binary
  file, a credential).
- `app`, `api`: where the app ran, as in a page recording, so its addresses move to where it runs now.

A command from before `run` is played from its `command` line, in the pass's copy of the code where the card has one,
else in the worktree. Why one can't be run again (`flowcommands.problem`): `cant_replay.hidden` (it needs a credential
that isn't kept), `input`, `folder_gone`, `script_gone` (the program, or the script an interpreter runs).

## While the pass runs (test-capture.jsonl)

The pass's stream is read as it comes (bin/flow pump_stream's `tap`, `flowreplay.Capture`) into the task folder's
`test-capture.jsonl`, one record a line, each with the pass's token (`"pass"`): `{"k": "start"}` when a run of the
pass begins (a pass that continues one stopped partway appends), `{"k": "browser", "tool", "error", "url"?,
"actions" | "why"+"detail", "tab"?, "videos"?, "chapter"?, "restarted"?}` per Playwright MCP call (its code already
parsed; looking-only tools such as snapshots, screenshots and timing reads are left out), `{"k": "flow", "tool":
"scenario_started" | "step_started" | "scenario_result", "id", "name"?}`, and `{"k": "copy", "videos": {file: id}}`
for a command that copied a video as `<ID>.webm`. It holds no secret of the login file. `keep_test_replays` builds the
files from it once the report is in.

## A replay

`flow replay [<task>] <ID>` (bin/flow cmd_replay, lib/flowplay.py, lib/flowplay.js, lib/flowcommands.py; design.md
section 41). What it plays is one list of steps, from both kinds of recording (`flowplay.recording`): a page step
`{name, actions}`, a command `{name, command}`, by when each ran. Where one kind can't be replayed and the other can,
the other is played and `left_out` says which part isn't, and why. For a test with commands only, `recorded` is
`commands:<when its last command ended, in ms>`.

### Events (events.jsonl)

```
{"type": "replay", "scenario": "T1", "name": "Create a team", "state": "started", "of": 2,
 "steps": ["fill in the team", "create the team"]}
{"type": "replay", "scenario": "T1", "name": "Create a team", "state": "setting_up", "how": "app" | "requests" | "agent"}
{"type": "replay", "scenario": "T1", "name": "Create a team", "state": "step", "step": 1, "of": 2,
 "step_name": "fill in the team"}
{"type": "replay", "scenario": "T1", "name": "Create a team", "state": "ended", "why": <why>, "step": 2, "of": 2,
 "message": "Couldn't do step 2, create the team: no Save button on the page",
 "reason": "no Save button on the page", "step_name": "create the team"}
```

`setting_up` with `how: "app"`: the app wasn't running, and the replay starts it before anything else (as a test pass
does). `why`: `done` (every step played; the page stays on the last screen), `taken_over` (Pause and take over),
`stopped` (Stop), `broke` (a step couldn't be done: `step`, `step_name`, `reason`), `setup` (Couldn't set up this
test: the app didn't start, its setup and the agent both failing, the sign-in or the start page not working; `reason`). `step` is
the step it was on (0 before the first). `message` is the one sentence to show:

| why | message |
|---|---|
| done | The replay played every step. (with what a command did otherwise after it, `differs` below) |
| done, a test with no steps | The replay opened the page this test looked at. |
| taken_over | You took over at step 3 of 9. |
| taken_over, with no steps or once it had ended | You took over. |
| stopped | Replay stopped at step 3 of 9. |
| broke | Couldn't do step 4, Save the invoice: no Save button on the page |
| setup | Couldn't set up this test: the sign-in didn't work: no Sign in button on the page |

The scenario id is for matching; nothing shown names it (the app shows `name`).

### The test's last replay (replays/<ID>.json in the task folder)

```
{"replay": 1, "id": "T4", "recording": "2026-12-18T10:00:00", "started": "2026-12-18T11:02:10", "run": "3f9c0a7d21be",
 "state": "playing" | "done" | "taken_over" | "stopped" | "broke" | "setup",
 "step": 4, "of": 9, "set_up": "requests" | "agent", "setting_up": "app", "ended": "2026-12-18T11:02:31",
 "name": "Save the invoice", "reason": "no Save button on the page",
 "message": "Couldn't do step 4, Save the invoice: no Save button on the page", "tab": "<CDP target id>"}
```

`recording` is the `recorded` of the recording it played: once the test runs again (a new recording), the state is
not the current one's (`flowplay.view` says `current: false`). `pid` is there only while it plays; one still `playing`
whose process has gone reads as `stopped` where it was (`flowplay.load_state`). A file that doesn't hold this shape
reads as no replay.

A replay with commands in it also holds (0.5.12):
- `terminal`: true. Its process is the one in the terminal, so `pid` stays while that terminal is open: after its end,
  and once taken over (the process is then the person's shell). `replays/terminal-<ID>.lock` is held for as long,
  so a process id used again by another program is never taken for it (`flowplay.in_terminal`).
- `waits`: `{"res", "what", "eta_s"}` while it waits its turn, before anything starts.
- `after`: on `taken_over`, how it had ended when the person took over; left out while it still played.
- `differs`: what a command did otherwise than when the test ran, though the replay went on, in a sentence ("Step 2
  ended differently: it works now, and it failed when the test ran.").
- `at`: `"command"` when it broke at a command. Such an end leaves no call-out (below): how a command ends hangs on
  what earlier runs left behind as much as on the change.

`setting_up` is there only while the replay starts the app. `name` and `reason` are there for
`broke` (and `reason` for `setup`). `code` is there for a `setup` whose cause has words of its own in the app
(`cant_replay.app_not_started`: the app didn't start, so Try it is what helps, not resetting its data). `run` tells this replay from
an earlier one of the test started in the same second (`started` is to the second): the app's replay tab follows the
replay whose `run` differs from the one before it was asked for. `tab` (once it ended) is
the tab of Flow's browser it left its page in, which the person may still take over (`flowplay.last_ended`); never
shown.
`.pending/replay-setup-<ID>.json` is the setup agent's answer (`{"ready": true}` or `{"ready": false, "why": "..."}`), and
`replays/.play-*.json` the player's plan while it starts (readable only by the user, removed once read).

### A replay that broke, called out (replays/broke-<ID>.json; 0.4.2 step 4)

```
{"replay": 1, "id": "T4", "recording": "2026-12-18T10:00:00", "run": "3f9c0a7d21be", "at": "2026-12-18T11:02:31",
 "step": 4, "of": 9, "name": "Save the invoice", "reason": "no Save button on the page",
 "message": "Couldn't do step 4, Save the invoice: no Save button on the page", "ran": "2026-12-18T10:00:05"}
```

Written by a `broke` ending (`flowplay.save_state`), removed by a `done` one; other endings leave it. `at` is when it
broke (its `ended`); `ran` the test's last finished run then (the test stage's `scenario_ran[<ID>]`, left out when it
had none). It counts (`flowplay.callout`) while the recording it broke on is still the test's (`recording` is its
`recorded`) and no test pass ran the test since: a `scenario_ran` other than `ran` (without `ran`, one later than `at`).
A file that doesn't hold this shape counts as none.

The status carries what counts, never the file itself:
- `test.scenarios[].replay_broke`: `{"step", "of", "name", "reason", "message", "at", "test"}` (`test` is the
  recording's name of the test), on the test whose replay broke; and the same on its evidence in the record
  (`record.evidence[]` of kind `test`). Its result is unchanged: not a failure.
- `open.items[]`: `{"kind": "replay", "key": "replay:<ID>", "id": "<ID>", "title": <the test's name>, "tab":
  "evidence", "source": "replay", "needs": true, "blocks": [], "step", "of", "reason"}`.
- `needs_you[]`: `{"code": "replay_broke", "blocks": false, "action": "test", "title": "A replay couldn't do a step"
  (or "Replays couldn't do a step"), "detail": "<ID>, ...", "scenarios": [...], "items": [{"key": "<ID>", "label": <the
  test's name>}], "label"}`.
- A behaviour it proves reads not proven (`status` `built`, as with evidence on older code), and its `why_not` says
  "The replay of the test “<name>” broke at step 4: no Save button on the page." (lib/flowrecord.py).

### What an earlier run left (test-earlier/<ID>/; 0.6.6)

```
earlier.json   {"earlier": 1, "id": "T2", "video": {"file": "video-20261215090000.mp4", "poster": "video-20261215090000.jpg",
                "at": "2026-12-15T09:00:00"}, "shots": {"files": ["shot-20261215090000-1.png"], "at": "2026-12-15T09:00:00"},
                "steps": {"file": "steps-20261215090000.json", "at": "2026-12-15T09:00:00"}}
```

What the test's last run didn't make itself, from the last run that did (lib/flowearlier.py; design.md section 19). Each
kind is there or not, and may be of another run: `at` is when that run ended. `steps` is a recording as above. A name
that isn't a file of the folder is left out, and a file that doesn't hold this shape is an empty shelf. The status
carries the video and pictures as `test.scenarios[].earlier`: `[{"at", "video"?, "screenshots"?}]`, newest first.

### Routes (lib/flowapi.py)

| Route | Answers |
|---|---|
| `GET /api/tasks/<t>/replay` | the view below; with `?terminal=1`, from an app that can open a terminal for a test that ran commands (without it, such a test reads as one that can't be replayed there, `cant_replay.not_browser`) |
| `POST /api/tasks/<t>/replay` `{"scenario": "T1"}` | 202 `{"started": "replay", "scenario", "pid"}`; 404 `{error, reason: "no_recording"}` for a test with no recording; 409 `{error, reason}` with `reason` `not_replayable` or `no_browser`. `error` is lib/flowreasons.json's sentence for why; the reason code itself (`cant_replay.not_kept` or `not_browser` for no recording, the recording's own code, `cant_replay.no_browser`) is the request's reason when the app asks as an intent (`flowowner.reason_of`). While a test pass or a chat uses the browser, the replay waits its turn for it (design.md section 43), never refused; an app that isn't running is started by the replay |
| `POST /api/tasks/<t>/replay/terminal` `{"scenario": "T1"}` | `{"argv", "cwd"}`: what the app starts in the terminal it opened, `flow replay <t> <ID> --stay`. Nothing starts here but Flow's browser, when the test has page steps too. 409 `{error, reason}` with the test's `cant_replay` code. No command ever comes from the window: what runs is read from the card's recordings |
| `POST /api/tasks/<t>/replay/stop` `{"take_over": true?, "scenario": "T1"?}` | `{"result": "taken_over" \| "stopped" \| "closed" \| "not running"}`; `closed`: the person's turn in a replay they took over ended. With nothing playing, `take_over` takes over the page the card's last ended replay left (`scenario`'s, when given): `taken_over`, or `not running` when its tab is gone or Flow is testing; 400 for a `scenario` that isn't a test's id. For a replay in a terminal, its process is told: taken over it becomes the person's shell, stopped (or `closed`) it ends with everything it started |

The view (`flowplay.view`, also `flow replay --status --json`):

```
{"offered": true, "why_not": null, "reason": null, "every": true,
 "now": {"state": "playing", "scenario": "T1", "name": "Create a team", "step": 1, "of": 2, "setting_up": "app"?,
         "waits": {"res", "what", "eta_s"}?, "tab": "<CDP target id>"}
        | {"state": "yours", ...} | null,
 "tests": {"T1": {"name": "Create a team", "replayable": true, "steps": ["fill in the team", "create the team"],
                  "last": {<the state above, without replay and pid; its code as {code, fields}>, "current": true}},
           "T3": {"name": "Export a paid order", "replayable": true, "steps": ["open the order", "export it"],
                  "commands": [null, "python3 shop.py export 42 --json"], "page": true},
           "X1": {"name": "Open an order and come back", "replayable": false,
                  "reason": {"code": "cant_replay.other", "fields": {}},
                  "why": "it does something Flow can't repeat step by step"},
           "T2": {"name": "Export the members", "replayable": false,
                  "reason": {"code": "cant_replay.terminal_run", "fields": {}},
                  "why": "its last run, in a terminal, recorded no steps",
                  "earlier": {"at": "2026-12-15T09:00:00", "steps": ["open the members", "export them"]}}}}
```

`tests` holds every test of the card (`every`; a Flow before 0.5.12 lists browser tests only and doesn't send it), each
replayable or with why not, so the app is never left without an answer. With no recording (`flowplay.no_recording`):
`cant_replay.not_kept` (a browser test, by its video or its last result, from a Flow before recordings, or last run by
a pass that used no browser Flow reads), `no_commands` (it ran commands Flow didn't
keep), `requests` (it only sends requests), `not_run` (no result yet).
`earlier` is there on a test that can't be replayed when the steps of an earlier run can (`test-earlier/<ID>/`, below):
when that run ended, and its steps. A replay of the test plays those, and its state says so (`earlier`, the same time); a
step it can't do then leaves no call-out.
`commands` is there for a test with commands to play: for each step its command as shown, or null for one in the page;
`page` says whether any of it plays in Flow's browser. `left_out` is `{"part": "page" | "commands", "reason": {code,
fields}}` where a part isn't played.
`reason` is why it can't be replayed as a reason code, `why` the same in lib/flowreasons.json's words, for
an app from before the codes. Where this machine's Flow can't replay at all, `offered` is false, `reason` says why
(`cant_replay.no_browser`, or `cant_replay.chrome_extension` from a terminal using Claude in Chrome) and `why_not` is
that in words. `now.setting_up` is there while the replay starts the app. `now.tab` is there once the replay has a tab: the app shows that tab of Flow's browser, and only that one. The app
reads the view as `shared/replay.ts` `toReplayView` (the tab as `page`), and never shows an id or a tab.

### Flow's browser's folder (the service's agent-browser folder, bin/flow agent_browser_dir)

- `users/<pid>-<kind>.json`: `{"kind": "test" | "chat", "task", "pid", "since"}` while a test pass or a chat turn
  uses the browser; a claim whose process has gone is ignored and removed.
- `replay.json`: the replay in the browser. Playing: `{"state": "playing", "task", "scenario", "name", "pid",
  "endpoint", "since", "tab"?, "player"?, "ending"?}` (`tab`: the CDP target id of its tab; `player`: the player's
  process group; `ending`: what a stop asked for). Taken over: `{"state": "yours", "task", "scenario", "name",
  "endpoint", "tab", "since"}` (also after Take over on a replay that had ended) until the person closes it, its tab is gone, the browser stops or an hour passes.
- `replay.lock`: taken while one starts or ends.

### The player (lib/flowplay.js)

Run as `npx -y -p <playwright_mcp> node lib/flowplay.js <plan>`. The plan (`flowplay.player_plan`):

```
{"endpoint": "http://127.0.0.1:9333", "start": "...", "lead_in": [<action>], "steps": [{"name", "actions"}],
 "place": <target> | null, "first": 1, "of": 2, "tab": "<CDP target id>" | null, "files": "<task folder>", "secrets": {"login": "..."}, "pace_ms": 1000, "action_timeout_ms": 10000,
 "navigation_timeout_ms": 30000, "settle_ms": 500}
```

`steps` is one stretch of the test's page steps, from its step `first`, of `of` in all: a test that goes back to its page
after a command gets another plan, with the `tab` its earlier steps left and no start or lead-in.

After each action but a wait, the player lets the page settle as the Playwright MCP did while the test was recorded:
`settle_ms`, then the page load when the action navigated, or else the requests it started (5 s at most).

It prints one JSON object a line: `{"ev": "ready"}` (the plan was read), `{"ev": "tab", "target"}`, `{"ev":
"lead_in"}`, `{"ev": "started"}` (the start page is open), `{"ev": "step", "n", "of", "name"}` before each step,
then `{"ev": "done"}`, `{"ev": "broke", "phase": "lead_in" | "start" | "step", "n"?, "name"?, "reason"}` or `{"ev":
"error", "reason"}` (it never reached the browser). Anything else on stdout is ignored; its stderr goes to the card's
`logs/replay-<ID>-*.log`.
