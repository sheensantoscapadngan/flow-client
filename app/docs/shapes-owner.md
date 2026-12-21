# What a card's owner says: entries, requests, reason codes, pushes (0.4.3)

The shapes the app reads from a card's owner (`lib/flowowner.py`, `lib/flowintent.py`, `lib/flowres.py`) on
`GET /api/tasks/<card>` (status), `GET /api/tasks/<card>/intents`, and the feed. App types: `src/shared/intent.ts`
(`RegistryEntry`, `CardIntent`, `IntentAnswer`), `src/shared/feed.ts` (the feed's lines), `src/shared/reasons.ts`
(the words). Design: `app/docs/design.md` section 43.

## In the card's status

| Field | Shape | What it is |
|---|---|---|
| `entries` | `RegistryEntry[]` | what runs on the card, and what waits for a resource |
| `intents` | `CardIntent[]` | the person's requests still open or lately ended |
| `applied` | `string[]` | the ids of the requests this status shows the result of (of the last 200 applied): an overlay with one of these goes. A status still being built again (`stale`) lists only the ones applied before its build read its inputs; the app takes no overlay off on a stale status at all (an older Flow lists there every request applied to date) |
| `stale` | `boolean` | the engine is building a newer status: this one may be from before what was done since |
| `rev` | `number` | the card's revision, counted up from the clock so it goes on across a restart of the service: a value older than the one shown is ignored |

An engine without an owner sends none of them: the app reads `running` and polls, as before.

### A registry entry

```json
{
  "id": "e-8f2c",
  "what": {"code": "running.review.writeup"},
  "holds": {"walkthrough": "x"},
  "wants": {},
  "waits": null,
  "by": "you",
  "started": "2026-12-18T09:00:00+00:00",
  "where": {"kind": "service"},
  "stop": {"how": "signal", "confirm": false},
  "intent": "c-41d0",
  "working": {"command": "review", "phase": "doc", "step": 3, "of": 3, "estimate_s": 1200}
}
```

- `what`: a `running.*` reason code, said by `entryLine` ("Writing up the review") and `runningWhat` ("writing up
  the review").
- `holds` / `wants`: resource to mode (`code`: read or write, `app`: drive or restart, `browser`: tab or whole, ...).
- `waits`: `{res, behind, what, eta_s}` while it waits: the resource, the entry it waits behind, what that is, and
  roughly how long. Said by `waitLine`.
- `by`: `you` or `flow` (Flow's own work, listed last).
- `where.kind`: `service`, or `terminal` with its `name` and `app`: Stop on an interactive terminal session asks first
  (`stop.confirm`).
- `working`: its progress, the shape of `shapes-progress.md`.

The app adds `pending` (a click that starts this, before the engine lists it) and `stopping` (Stop was clicked).

### A request (intent)

```json
{"id": "c-41d0", "kind": "test.again", "args": {"scenarios": ["T3"]}, "state": "saved",
 "waits": {"res": "app", "what": {"code": "running.test"}, "eta_s": 360}, "reason": null, "entry": null}
```

`state`: `saved`, `starting`, `running`, `done`, `failed` (with `reason`), `cancelled` or `not_needed` (with
`reason`). `merged`: a second request of the same kind folded into this one.

## A request and its answer

The app sends `POST /api/tasks/<card>/intents` with `{id, kind, args}`; `id` is the app's own (`c-` and 20 hex
characters), so a request sent twice is done once. The kinds are `lib/flowintent_kinds.json`. The answer:

```json
{"id": "c-41d0", "state": "saved", "waits": {"res": "app", "what": {"code": "running.test"}, "eta_s": 360}, "rev": 42}
```

`state`: `done` (a record written; `result` when it has one, such as the comments' view after a thread decision),
`started` (work started, its entry listed), `saved`, `not_needed` or `failed` with `reason`. `DELETE
/api/tasks/<card>/intents/<id>` takes back a saved request; `POST /api/tasks/<card>/work/<entry>/stop` stops one entry.
A refusal is a 422 with `{reason: {code, fields}}`; never a 409 for busy.

## Reason codes

`lib/flowreasons.json`: each code with its `fields` and the terminal's words. Families: `running.*` (what runs),
`wait.*` (what a request waits for, by resource), `not_needed.*`, `failed.*`. The app has words for every one
(`reasons.test.ts`) plus its own `failed.offline` ("Couldn't reach Flow").

## The feed

`GET /api/feed?cards=<card>,...` streams one JSON line per change (`src/shared/feed.ts`): `hello` (the revs it starts
from), `card` (`{card, rev, sections}`: `entries`, `intents`, `working`, `drafting`, `open`, laid over the
status as they are (an older Flow's `applied` is not: a line carries no status), and `head`, `{title?, reached?: {stage}}` from state.json, laid over the status's `task.title` and
`reached`), `stale` (`{card, rev, what}`: read again `status`, `walkthrough`, `address`, `chats` or
`events`), `board`, and `beat`. The main process keeps one feed per machine and tells the windows `card-push` and
`feed-state` (`{machine, healthy, why}`); the app polls whenever a machine's feed is not healthy. A status read lays
the same `head` over the status it answers with, stale or not.
