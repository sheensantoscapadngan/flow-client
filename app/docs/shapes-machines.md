# Machines, placement and the queue (milestone 2 engine, 2a1bd54)

These shapes are for design.md section 13. The code is in `lib/flowmachines.py`, and the tests in
`tests/machines_test.py` use a stand-in ssh.

## Registry

`flow machines [--json]` lists this Mac first, then three more sources in order:
1. hosts `flow sync` has synced with;
2. hosts `flow machine add` set up (kept in `~/.local/state/flow/machines.json`);
3. the hosts listed under machine.json's `"machines"`.

`flow machines forget <host> [--json]` takes a host off the list, whether `flow machine add` set it up or `flow
sync` synced with it (it also drops what the last sync kept for it). A host in machine.json's `"machines"` gives a
409 and is taken out there. DELETE /api/machines/<host> runs it and returns `{forgot: host}`, or 404 for a host
that is not on the list. Cards already on the machine keep running.

GET /api/machines[?fresh=1] is cached for 30 s:

```
{machines: [{id: "local"|host, host|null, name, this, source: this|sync|added|settings, reachable, latency_ms,
             error, flow: {commit, bundled, dirty, app_version?, api}|null, flow_problem: missing|failed|null,
             doctor: {ok, failing, signins?, terminal?, warnings?}|null, capacity: <flow capacity --json>|null, checked,
             update?: {state, to, cards?}|null}], checked}
```

Each machine is probed with two ssh calls, all machines in parallel. The calls use ControlMaster=auto,
BatchMode and ConnectTimeout=5. `doctor.signins` (when there is something to say): Claude's and Codex's sign-ins
there that end soon or have ended, `{claude?: {state: ends_soon|expired, from, ends, source}, codex?: ...}`
(lib/flowsignin.py). `doctor.terminal` (with `install.link` failing): the program a terminal there runs as `flow`, or
null when it finds none. `doctor.warnings` (when there are any): the warnings the machine's page shows too, by id
(lib/flowcapacity.py REMOTE_WARNINGS: `security.root`, Flow runs as root there); they never make `ok` false.
`capacity.disk` is the fullest disk Flow uses there, `{free, total, low}` in bytes. `capacity.storage` is what the
clean-up of Docker's storage last did there, null where no stack was ever set up (also `GET /api/machine/storage`; POST
`{trim: bool}` turns trimming the build cache on or off and answers the same): `{trim, limit, checked, cleaned: {at,
freed, images: {count, bytes}, volumes: {count, bytes}, cache: {bytes}}|null, using: {images?, cache?, data?,
baselines?, unnamed?: {count, bytes}}|null}`, each part of `using` only when Docker said.
`capacity.running` lists what Flow runs there now, one `{task, stage, command, heavy}` per running stage, `[]` when
nothing runs: flow home waits for it to be empty before it updates the machine's Flow (`update`). `flow_problem` is set when the machine answers but gives no report: `missing` (no `flow` on
its PATH, which includes `~/flow/bin`, where Set up and `machine update` put it) or `failed` (flow there didn't
answer; `error` has its last line). A second call that ssh itself fails on is `reachable: false`.

`update` (flow home's answer only, on the other machines; lib/flowmachines.py `update_plan` and `Updates`): where the
machine's Flow stands against this Mac's, null when there is nothing to say (not reached and not known to need this
Flow, or Flow there failing). `to` is this Mac's Flow, by its app version, else its commit's first seven. `state`:
- `current`: the same Flow.
- `newer`: a newer one (another computer put it there): never taken back.
- `other`: not known to be older (diverged, or the update could not tell), or this Mac's Flow is a checkout.
- `checking`, `updating`: flow home's update runs there now (`checking` while it asks the machine which Flow it runs).
- `waiting`: behind, with `cards` cards running there; updated once they finish.
- `away`: it needs this Flow and could not be reached; tried again at the next read.
- `failed`: the last update failed; tried again after 10 minutes.
Reading the list is what starts an update that is due (`flow machine update <host> --auto`, logged to
`.app-logs/machine-update-<host>-<time>.log`); flow home reads it once as it starts, and again every minute on its own
while any machine's `update` is `waiting`, `away`, `failed`, `checking` or `updating` (lib/flowmachines.py `TO_COME`,
lib/flowapi.py `watch_machines`), so none waits for the app to read it.

## Add a machine

POST /api/machines `{host, with_ngrok?, sync?: false, data?: false}` streams NDJSON:

- `machine_step {step 1-6, of, id: install|sign-ins|clone|autoupdate|sync|doctor, title, host}`
- `output {step, text}`
- `sign_in_needed {tool: gh|claude|codex, command}`: the app can't sign in for you, so this names the command
  to run on that machine.
- `machine_step_end {step, id, ok, error?}`
- `machine_added {ok, error?, doctor: {ok, failing}, notes: [...]}`
- `exit {code}`

The private folder is sent with `--yes`, because adding the machine in the app counts as consent. A host that
looks like a command-line option gets a 400. In the terminal, `flow machine add` behaves as before.

Where flow comes from: a checkout clones its origin and follows its branch. The Flow app's copy (no .git) clones
the origin and commit `.bundled` records and stays on that commit, or sends the copy itself over the shared
connection when the repository doesn't have that commit. machine.json's `flow_origin` names the repository when
neither says.

## Update a machine

The app shows where a machine's Flow stands from its `update` (above), with Update now or Try now.
POST /api/machines/<host>/update `{force?, auto?}`, or `flow machine update <host> [--force | --auto] [--json]`,
streams `machine_step {step: 1, of: 1, id: update}`, `output`, then `machine_updated {ok, commit, relation?, there?,
skipped?, error?, reason?, running?}`. It puts the machine on this copy's commit the way Add does, keeps its settings
and cards, and stops its `flow home` so the next call starts the new code. While cards are running there it stops with
`running: [task, ...]`, unless `force`. Without `force` it first reads which Flow runs there (`there`: its commit) and
how it stands to this one (`relation`: same, behind, ahead, diverged, missing, or none when it can't tell); with
`auto` (flow home's own update, and Try now) it leaves one that is not behind as it is (`ok`, `skipped`). An ssh
failure says `reason: "unreachable"`. One update per machine at a time: through flow home a second POST follows the
one running from its first line; `flow machine update` itself waits for one already running for that machine.

## Placement

GET /api/placement?repos=owner/a,owner/b[&fresh=1]:

```
{repos, choice: id|null, queued: bool, reason: "inference-2, 2 of 6 slots in use",
 machines: [ranked {id, name, this, eligible, room, score, reason, why_not, warm,
                    slots: [{repo, in_use, total}], latency_ms, headroom, terminal?}]}
```

A machine is eligible when all of these hold:
- it is reachable;
- its flow has the routes this Mac's app uses: `flow.api` at least this Mac's (`flowops.API_LEVEL`); a different
  commit is fine;
- `flow doctor` passes;
- every repository is there (or no machine has it yet, in which case the card clones it);
- no stack data is missing.

A machine has room when the repository's slots aren't all in use and its headroom is above 0.

Ranking:
- The score is the headroom, plus 15 when every stack the card needs has a fresh baseline.
- Ties go to the lowest latency.
- All of a card's repositories go on one machine.

`why_not` reads plainly, for example "flow doctor fails on X: docker" or "app is not cloned on X". `terminal`, when
Flow isn't linked into its terminal: the `flow` the terminal there finds (null for none), from `doctor.terminal`.
A machine whose Flow is being updated is eligible without room until it ends: `updating: true`, reason "updating its
Flow to 0.5.8".

## Remote home

POST /api/machines/<host>/home, or `flow machine home <host> --json`:

```
{host, remote_port, token, version, page_key, port_taken, ssh: [argv with the shared ControlPath],
 forward: ["-N", "-L", "{local}:127.0.0.1:<remote_port>", host]}
```

It starts `flow home` on the machine if it isn't running, and reuses it if it is. The app runs the ssh argv with
`{local}` filled in, or `-O forward` on the same ControlPath. An unreachable machine gives a 502 with reason
`unreachable`.

## Cards and the queue

POST /api/cards takes `machine`:
- omitted or `"local"`: a card on this Mac, as today;
- a host: the card is made on that machine;
- `"auto"`: placement chooses.

When a card is placed:
- The stream starts with `{event: "placed", machine, auto, reason}`.
- A remote card goes through `flow machine call <host> POST /api/cards`. A local checkout is sent as
  `{github: owner/name}`.
- `card_created` and `card_ready` carry `machine`.
- A card with attachments, or one from a checkout with no GitHub origin, stays on this Mac.

What `"auto"` returns:
- No room anywhere: 202 `{queued: {id: "Q<n>", state: "queued", reason, repos, queued_at, started_at, machine,
  task, error, ticket, notes, position}, placement}`.
- No machine can run it at all: 409 with reason `no_machine`.

An unknown host gives a 404. A host whose Flow is being updated gives the same 202 `{queued, placement: null}`, the
queued card with `on: <host>` and reason "<host> is updating its Flow to 0.5.8"; the queue starts it there once the
update ends.

The queue routes:
- GET /api/queue returns `{cards: [... state: queued|starting|started|failed]}`.
- DELETE /api/queue/<id> cancels a waiting card or clears one that failed to start. It refuses with a reason the app
  words (lib/flowreasons.json), never the queue's id: 409 `failed.queue_started` for a card that is starting or
  started (its card is stopped or deleted instead), 409 `failed.queue_gone` for one cancelled already, and 404
  `failed.queue_gone` for one not in the queue.
- POST /api/queue/check returns `{started: [{id, machine}], waiting}`.

The queue file is `work/.card-queue.json`. The service checks the queue in three cases:
- when a card's app stops;
- every 60 s while cards wait;
- on board polls.

Each check starts one card.
