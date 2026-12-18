#!/usr/bin/env python3
"""The Behaviour view's demo data (app/fixtures/behaviour/<card>/): walkthrough.json shaped exactly like bin/flow's
DocBuilder `data` (assemble_doc), with D2's `rules` and `feel` parts as design.md section 18 describes them, and
status.json, laid over the card's captured `flow status --json` by the fixture source (plan criteria by question,
the test pass). Screenshots come from scripts/make-behaviour-shots.mjs. Run: python3 scripts/make-behaviour-fixtures.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
import flowitems  # noqa: E402

OUT = Path(__file__).resolve().parent.parent / "fixtures" / "behaviour"
FENCE = "```"


def check(claims, flagged=0, unconfirmed=0, disputed=0):
    return {"claims": claims, "flagged": flagged, "unconfirmed": unconfirmed, "disputed": disputed}


def write(card, name, data):
    if name == "walkthrough.json":
        # Every item by its key, as bin/flow writes it: the app takes its keys from here.
        data = dict(data, items=flowitems.listing(data))
    (OUT / card).mkdir(parents=True, exist_ok=True)
    (OUT / card / name).write_text(json.dumps(data, indent=1) + "\n")


# ------------------------------------------------------------------------------------------------ a build card: members-csv

OVERVIEW = """### At a glance

**Stakes:** medium, a new public endpoint and a new email are hard to take back.

**Client surface:** 1 new endpoint, 1 changed endpoint, 2 screens, 1 email.

**Platform risk:** low, exports run on the existing background queue with a row limit.

**Database:** 1 new table (member exports), no backfill.

### What this change does

- **Admins can export members:** owners and admins download the member list as a CSV from the Members page, with an emailed link when it is ready.
- **It runs in the background:** a large organisation's export no longer has to finish while the page is open.
- **Members see no change:** the button is disabled for people who cannot use it, and says why.
- **Where it comes from:** ENG-142, asked for by three customers' audit teams.
"""

SURFACE = f"""One new endpoint, one changed response, two screens and one email; no field is removed.

### Inventory

| Surface | Change | Why | Who's affected |
|---|---|---|---|
| Members page, Export CSV button | New: a button beside Invite member | the way in for admins | owners and admins |
| `POST /api/members/export` | New: starts an export, answers 202 with the export | exports run in the background | API clients and scripts |
| `GET /api/exports/{{id}}` | Changed values: `kind` can now be `members`, and `rows` is new | the members export reuses the exports resource | scripts that read exports |
| "Your member export is ready" email | New: sent when the file is ready | the admin may have left the page | owners and admins |

### Screens

**An admin exports the member list**

On /members, owners and admins see Export CSV beside Invite member.

![Before: only Invite member in the header](test-shots/T1-1-before.png)

![After: Export CSV sits beside Invite member](test-shots/T1-2-after.png)

Export CSV opens a dialog that says how many members go out and asks one thing: whether to include deactivated members.

![The dialog states the count and the one choice](test-shots/T1-3-dialog.png)

**When it cannot export**

With no members, the button is disabled and the page says why.

![Empty: nothing to export, and what to do first](test-shots/T3-1-empty.png)

Members without the admin role see the button disabled, with a tooltip naming who can export.

![No permission: the tooltip names the roles](test-shots/T4-1-forbidden.png)

### API and other contracts

**New: `POST /api/members/export`**

{FENCE}http
POST /api/members/export
{{ "include_deactivated": false }}

# Response 202
{{ "id": "exp_8f2k", "kind": "members", "status": "queued", "rows": 2400, "expires_at": null }}

# Errors
403 {{"error": "forbidden", "message": "Only owners and admins can export members"}}
409 {{"error": "export_running", "message": "An export is already running for this organisation"}}
422 {{"error": "too_many_rows", "message": "Exports are limited to 50,000 members"}}
{FENCE}

Who can call it: owners and admins of the organisation; API tokens need the `members:read` scope.

| | New: members export | Sibling: invoices export |
|---|---|---|
| Route | `POST /api/members/export` | `POST /api/invoices/export` |
| Answer | 202 with the export | 202 with the export |
| Row limit | 50,000 | 50,000 |
| While one runs | 409 `export_running` | queues a second export |
| Link lifetime | 24 hours | 7 days |

**Changed: `GET /api/exports/{{id}}`**

**Before:**

{FENCE}json
{{
  "id": "exp_1a2b",
  "kind": "invoices",
  "status": "ready",
  "url": "https://files.acme.dev/exp_1a2b.csv",
  "expires_at": "2026-12-19T10:00:00Z"
}}
{FENCE}

**After:**

{FENCE}json
{{
  "id": "exp_8f2k",
  "kind": "members",
  "status": "ready",
  "rows": 2400,
  "url": "https://files.acme.dev/exp_8f2k.csv",
  "expires_at": "2026-12-13T10:00:00Z"
}}
{FENCE}

Who can call it: whoever started the export, and owners and admins.

### What changes for existing users

| Situation | Before | After |
|---|---|---|
| Scripts that list exports | only `invoices` exports | `members` exports appear too; filter on `kind` |
| Members without the admin role | no Export button | a disabled button that says who can export |
| Self-hosted upgrades | nothing to do | one migration adds the exports table; no backfill |

### Outputs

The email an admin gets when the file is ready:

{FENCE}text
Subject: Your member export is ready

Hi Ada,

Your export of 2,400 members from Acme is ready. The link works for 24 hours.

Download members.csv: https://app.acme.dev/exports/exp_8f2k

You asked for this export on 12 Dec at 10:02.
{FENCE}
"""

FLOWS = f"""### 1. An export, from the click to the file

{FENCE}mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant App as Members page
  participant API as Acme API
  participant Jobs as Background jobs
  participant Files as File storage
  participant Mail as Email (new)
  Admin->>App: clicks Export CSV and confirms
  App->>API: asks for a members export
  API->>API: checks the role, and that no export is running
  API->>Jobs: queues the export and answers 202
  Jobs->>Files: writes members.csv a page at a time
  Jobs->>Mail: sends the link, valid for 24 hours
  Mail-->>Admin: Your member export is ready
{FENCE}

- The page does not wait: the admin can leave once the export is queued.
- Both checks happen before anything is queued, so a refused export leaves nothing behind.

**Disputed:** the job reads members 1,000 at a time; Codex found 500 in the job's settings.

### 2. Where an export starts, before and after

**Before:**

{FENCE}mermaid
flowchart LR
  A[Admin] -->|1. asks support| S[Support]
  S -->|2. runs a script| D[(Members)]
  S -->|3. emails a file| A
{FENCE}

**Now:**

{FENCE}mermaid
flowchart LR
  A[Admin] -->|1. clicks Export CSV| P[Members page]
  P -->|2. starts an export| J[Background job]:::new
  J -->|3. emails a link| A
  classDef new stroke-width:3px,stroke-dasharray:5 3
{FENCE}

### Status changes

{FENCE}mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> ready
  running --> failed
  ready --> expired: after 24 hours
  failed --> [*]
  expired --> [*]
{FENCE}

### Data

**Schema changes:** one new table for member exports (who asked, status, row count, file, expiry). No backfill; it starts empty.

### Decisions

| Choice | Instead of | Why | Precedent |
|---|---|---|---|
| Run in the background and email a link | stream the CSV in the response | 50,000 rows take about 20 s; a request would time out | the invoices export |
| One export at a time per organisation | queue them all | a double click would make two files and two emails | **exception to the pattern**: invoices queue a second one |
| Links last 24 hours | 7 days, like invoices | member lists hold personal data | **new pattern** |

### Guarantees

**An export never holds a member from another organisation.** Every read is scoped to the organisation that asked.

**A link stops working after 24 hours.** The file is deleted when it expires.

<details>
<summary>Where this is in the code</summary>

- The role and the running-export check: `api/members/export.ts:18`
- The job writes the file a page at a time: `jobs/members-export.ts:31`

</details>
"""

RISK = """### Needs a decision

| Risk | Level | What happens |
|---|---|---|
| A member list leaves the product | Needs attention | Anyone with the link can download names and emails for 24 hours. |
| New table for exports | Low | A new, empty table; the migration takes no lock on existing tables. |

<details>
<summary>Details: everything else checked</summary>

### Breaking other parts

| Risk | Answer | Evidence | If it goes wrong |
|---|---|---|---|
| Permissions | None: reuses the members:read check | `api/members/export.ts:18` | roll back |
| The invoices export | None: a separate job type | `jobs/members-export.ts:12` | nothing to recover |

### Availability

| Risk | Answer | Evidence | If it goes wrong |
|---|---|---|---|
| Background jobs | Low: one export per organisation, a page at a time | `jobs/members-export.ts:31` | pause the job type |
| Database load | Low: reads use the members index (not confirmed in the code) | `api/members/export.ts:52` | nothing to recover |

</details>

### What nothing checks

- That the file is deleted when its link expires: no automated test covers it.
"""

# The part's JSON block: each risk to decide under its key, which its answer is recorded under, and when the page
# first asked it (bin/flow risk_since).
RISK_JSON = {"part": "risk", "decide": [
    {"id": "RK1", "risk": "A member list leaves the product", "level": "Needs attention",
     "what": "Anyone with the link can download names and emails for 24 hours.", "since": "2026-12-12T10:40:00"},
    {"id": "RK2", "risk": "New table for exports", "level": "Low",
     "what": "A new, empty table; the migration takes no lock on existing tables.", "since": "2026-12-12T10:40:00"}]}

RAISE = """- **Changes what people rely on:** the invoices export queues a second export, but this one refuses it ("An export is already running"). An integrator who wraps both sees two behaviours for one idea. Ask: should both exports agree, and which way? `api/members/export.ts:24`
- **Reaches outside the feature:** the email goes to whoever asked, even when their role changes before the file is ready. Ask: should the job check the role again before it sends the link? `jobs/members-export.ts:58`
- **The link lasts 24 hours, not the 7 days invoices give.** Admins used to the invoices link may come back to a dead one. Ask: is 24 hours what the customers asked for? `jobs/members-export.ts:12`
"""

RULES_MD = """### Who can do what

| Action | Owner | Admin | Member | API token |
|---|---|---|---|---|
| Export members | Yes | Yes | No | With members:read |

### Limits

- Up to 50,000 members per export.
- One export at a time per organisation.
- Download links last 24 hours.
"""

FEEL_MD = """The export is queued in 0.3 s and the file arrives about 4 s later for 2,400 members.
"""

CHAPTERS = [
    {"id": "G1", "title": "An admin starts an export", "files": ["api/members/export.ts", "web/members/ExportButton.tsx", "web/members/ExportDialog.tsx"],
     "md": f"""The Members page shows Export CSV to owners and admins, and a disabled button with a tooltip to everyone else. The dialog counts the members first, so the admin knows what will leave.

{FENCE}mermaid
flowchart LR
  B[Export CSV] -->|1. opens| D[Dialog]
  D -->|2. counts members| API[Acme API]
  D -->|3. confirms| API
  API -->|4. 202 queued| D
{FENCE}

The API refuses a second export while one runs, before it queues anything (`api/members/export.ts:24`).

<details>
<summary>Details: what the dialog says in each case</summary>

- With deactivated members: "Include 12 deactivated members".
- Over the limit: the Export button is disabled and says "Exports are limited to 50,000 members".

</details>

<details>
<summary>Where this is in the code</summary>

- The role check: `api/members/export.ts:18`
- The button and its tooltip: `web/members/ExportButton.tsx:9`
- The dialog's count: `web/members/ExportDialog.tsx:27`

</details>
"""},
    {"id": "G2", "title": "The background job and the email", "files": ["jobs/members-export.ts", "emails/export-ready.mjml", "db/migrations/20261212_member_exports.sql"],
     "md": """The job writes the CSV a page at a time to file storage, marks the export ready and sends the email. A failure marks it failed and sends nothing.

<details>
<summary>Where this is in the code</summary>

- Pages of members: `jobs/members-export.ts:31`
- The email: `emails/export-ready.mjml:1`
- The new table: `db/migrations/20261212_member_exports.sql:1`

</details>
"""},
    {"id": "G3", "title": "Docs changes", "files": ["docs/api/exports.md"],
     "md": "The exports API page lists the members export beside the invoices one.\n"},
]

TESTS = [
    {"id": "T1", "question": "behaves", "proves": ["A1", "A3", "A4"], "name": "An admin exports 2,400 members and gets the link", "via": "ui", "result": "pass",
     "did": "As Ada (owner), opened Members, clicked Export CSV and confirmed.",
     "expected": "The export is queued at once and the email arrives with a link that downloads members.csv.",
     "actual": "Queued in 0.3 s; the email arrived 4.2 s later; the file had 2,400 rows.",
     "screenshots": ["test-shots/T1-2-after.png", "test-shots/T1-3-dialog.png"], "video": "test-videos/T1.webm",
     "steps": [{"name": "Open Members", "ms": 420}, {"name": "Click Export CSV", "ms": 90}, {"name": "Confirm the export", "ms": 310},
               {"name": "Wait for the file", "ms": 3600}, {"name": "Get the email", "ms": 640}],
     "states_seen": ["default", "loading", "after"]},
    {"id": "T2", "question": "behaves", "proves": ["A2", "A5"], "name": "An export that fails says so, and can be tried again", "via": "ui", "result": "pass",
     "did": "Made file storage refuse the write, then exported.",
     "expected": "The page says the export failed and nothing was sent; Try again starts a new one.",
     "actual": "The banner showed within 1.2 s; Try again queued a new export.",
     "screenshots": ["test-shots/T2-1-loading.png", "test-shots/T2-2-error.png"], "video": None,
     "steps": [{"name": "Confirm the export", "ms": 300}, {"name": "See it fail", "ms": 1200}], "states_seen": ["loading", "error"]},
    {"id": "T3", "question": "feels", "proves": ["A5"], "name": "An organisation with no members has nothing to export", "via": "ui", "result": "pass",
     "did": "Opened Members in an empty organisation.", "expected": "The button is disabled and the page says why.",
     "actual": "As expected.", "screenshots": ["test-shots/T3-1-empty.png"], "video": None, "states_seen": ["empty"]},
    {"id": "T4", "question": "rules", "proves": ["A5", "A6"], "name": "A member cannot export", "via": "ui+api", "result": "pass",
     "did": "As Alan (member), hovered Export CSV, then called the endpoint.", "expected": "A tooltip names who can export; the API answers 403.",
     "actual": "As expected.", "screenshots": ["test-shots/T4-1-forbidden.png"], "video": None, "states_seen": ["no permission"]},
    {"id": "T5", "question": "rules", "proves": ["A7"], "name": "A second export while one runs is refused", "via": "api", "result": "pass",
     "did": "Started an export, then another at once.", "expected": "The second answers 409 export_running.",
     "actual": "The second was refused with the message; one file and one email went out.", "screenshots": [], "video": None},
]

SURFACE_JSON = {
    "part": "surface", "summary": "1 new endpoint, 1 changed endpoint, 2 screens, 1 email",
    "inventory": [
        {"id": "I1", "surface": "Members page, Export CSV button", "kind": "screen", "change": "new", "what": "A button beside Invite member", "why": "the way in for admins", "who": "owners and admins", "public": False},
        {"id": "I2", "surface": "POST /api/members/export", "kind": "endpoint", "change": "new", "what": "Starts an export, answers 202 with the export", "why": "exports run in the background", "who": "API clients and scripts", "public": True},
        {"id": "I3", "surface": "GET /api/exports/{id}", "kind": "endpoint", "change": "changed", "what": "`kind` can now be `members`, and `rows` is new", "why": "the members export reuses the exports resource", "who": "scripts that read exports", "public": True},
        {"id": "I4", "surface": "Your member export is ready", "kind": "email", "change": "new", "what": "Sent when the file is ready", "why": "the admin may have left the page", "who": "owners and admins", "public": False}],
    "screens": [
        {"id": "S1", "journey": "An admin exports the member list", "screen": "Members", "change": "changed", "what": "Export CSV beside Invite member", "states": ["default", "after"], "criteria": ["A3"], "shots": [{"shot": "test-shots/T1-1-before.png", "caption": "Before: only Invite member in the header", "state": "before"}, {"shot": "test-shots/T1-2-after.png", "caption": "After: Export CSV sits beside Invite member", "state": "after"}]},
        {"id": "S2", "journey": "An admin exports the member list", "screen": "Export dialog", "change": "new", "what": "States the count and asks about deactivated members", "states": ["default", "loading", "error"], "criteria": ["A3"], "shots": [{"shot": "test-shots/T1-3-dialog.png", "caption": "The dialog states the count and the one choice", "state": "default"}]},
        {"id": "S3", "journey": "When it cannot export", "screen": "Members, no members", "change": "new", "what": "Disabled button and why", "states": ["empty"], "criteria": ["A5"], "shots": [{"shot": "test-shots/T3-1-empty.png", "caption": "Empty: nothing to export, and what to do first", "state": "empty"}]},
        {"id": "S4", "journey": "When it cannot export", "screen": "Members, as a member", "change": "new", "what": "Disabled button with a tooltip", "states": ["no permission"], "criteria": ["A5", "A6"], "shots": [{"shot": "test-shots/T4-1-forbidden.png", "caption": "No permission: the tooltip names the roles", "state": "no permission"}]}],
    "contracts": [
        {"id": "C1", "kind": "http", "change": "new", "method": "POST", "path": "/api/members/export",
         "request": "{\n  \"include_deactivated\": false\n}",
         "response": "202 {\n  \"id\": \"exp_8f2k\",\n  \"kind\": \"members\",\n  \"status\": \"queued\",\n  \"rows\": 2400,\n  \"expires_at\": null\n}",
         "errors": [{"status": "403", "when": "the caller is not an owner or admin"}, {"status": "409", "when": "an export is already running for the organisation"}, {"status": "422", "when": "the organisation has more than 50,000 members"}],
         "who": "owners and admins; API tokens need the members:read scope", "fields_by_role": [],
         "sibling": {"name": "POST /api/invoices/export", "shape": "{\"from\", \"to\"}, 202 {export}", "differences": ["answers 409 while an export runs, where invoices queue a second one", "the link lasts 24 hours, not 7 days", "takes include_deactivated instead of a date range"]},
         "before": None},
        {"id": "C2", "kind": "http", "change": "changed", "method": "GET", "path": "/api/exports/{id}",
         "request": "", "response": "200 {\n  \"id\": \"exp_8f2k\",\n  \"kind\": \"members\",\n  \"status\": \"ready\",\n  \"rows\": 2400,\n  \"url\": \"https://files.acme.dev/exp_8f2k.csv\",\n  \"expires_at\": \"2026-12-13T10:00:00Z\"\n}",
         "errors": [{"status": "404", "when": "the export is not the caller's and they are not an admin"}],
         "who": "whoever started the export, and owners and admins", "fields_by_role": [{"field": "url", "roles": ["the export's owner", "Owner", "Admin"]}],
         "sibling": None,
         "before": {"request": "", "response": "200 {\n  \"id\": \"exp_1a2b\",\n  \"kind\": \"invoices\",\n  \"status\": \"ready\",\n  \"url\": \"https://files.acme.dev/exp_1a2b.csv\",\n  \"expires_at\": \"2026-12-19T10:00:00Z\"\n}", "errors": []}}],
    "existing_users": [
        {"id": "U1", "situation": "Scripts that list exports", "before": "only invoices exports", "after": "members exports appear too; filter on kind"},
        {"id": "U2", "situation": "Members without the admin role", "before": "no Export button", "after": "a disabled button that says who can export"},
        {"id": "U3", "situation": "Self-hosted upgrades", "before": "nothing to do", "after": "one migration adds the exports table; no backfill"}],
    "outputs": [{"id": "O1", "kind": "email", "name": "Your member export is ready", "sample": "Subject: Your member export is ready\n\nHi Ada,\n\nYour export of 2,400 members from Acme is ready. The link works for 24 hours.\n\nDownload members.csv: https://app.acme.dev/exports/exp_8f2k\n\nYou asked for this export on 12 Dec at 10:02."}],
}

RULES_JSON = {
    "part": "rules", "summary": "2 new, 1 changed: only owners and admins export, one at a time, and links last 24 hours",
    "rules": [
        {"id": "R1", "kind": "permission", "change": "new", "statement": "Only owners and admins can export members.", "before": None, "after": "Members see the button disabled, with a tooltip naming who can export.", "evidence": {"scenarios": ["T4"], "refs": ["api/members/export.ts:18"]}},
        {"id": "R2", "kind": "limit", "change": "new", "statement": "An export holds at most 50,000 members.", "before": None, "after": "A larger organisation is told the list is too big to export, and nothing is sent.", "evidence": {"scenarios": [], "refs": ["api/members/export.ts:31"]}},
        {"id": "R3", "kind": "limit", "change": "new", "statement": "One export runs at a time per organisation.", "before": None, "after": "A second is refused with \"An export is already running\".", "evidence": {"scenarios": ["T5"], "refs": ["api/members/export.ts:24"]}},
        {"id": "R4", "kind": "limit", "change": "changed", "statement": "A download link lasts 24 hours.", "before": "7 days, as for invoices.", "after": "24 hours, then the file is deleted (not confirmed in the code)", "evidence": {"scenarios": [], "refs": []}},
        {"id": "R5", "kind": "default", "change": "new", "statement": "Deactivated members are left out by default.", "before": None, "after": "Included only when the admin ticks the box.", "evidence": {"scenarios": ["T1"], "refs": ["api/members/export.ts:40"]}},
        {"id": "R6", "kind": "invariant", "change": "new", "statement": "An export never holds a member from another organisation.", "before": None, "after": "Every read is scoped to the organisation that asked.", "evidence": {"scenarios": [], "refs": ["jobs/members-export.ts:22"]}},
        {"id": "R7", "kind": "contract", "change": "new", "statement": "POST /api/members/export refuses a second export with 409, where the invoices export queues it.", "before": None, "after": None, "evidence": {"scenarios": ["T5"], "refs": []}}],
    "permissions": {"roles": ["Owner", "Admin", "Member", "API token"], "rows": [
        {"action": "Export members", "cells": {"Owner": "yes", "Admin": "yes", "Member": "no", "API token": "with members:read"}},
        {"action": "Read an export's link", "cells": {"Owner": "yes", "Admin": "yes", "Member": "their own", "API token": "with members:read (was invoices:read)"}}]},
    "states": [{"id": "ST1", "thing": "export", "diagram": "stateDiagram-v2\n  [*] --> Queued\n  Queued --> Running\n  Running --> Ready\n  Running --> Failed\n  state \"Expired (new)\" as Expired\n  Ready --> Expired: after 24 hours\n  Failed --> [*]\n  Expired --> [*]", "moves": []}],
}

FEEL_JSON = {
    "part": "feel", "summary": "Quick to start: queued in 0.3 s; the file arrives about 4 s later, and the page never waits for it",
    "waits": [{"id": "FW1", "step": "Confirm the export", "ms": 310, "shows": "the dialog closes and a toast says it is being prepared", "scenario": "T1", "slow": False},
              {"id": "FW2", "step": "Wait for the file", "ms": 3600, "shows": "nothing blocks; the toast stays until the email is sent", "scenario": "T1", "slow": True},
              {"id": "FW3", "step": "See a failed export", "ms": 1200, "shows": "a red banner with Try again", "scenario": "T2", "slow": False}],
    "states": [{"id": "FS1", "state": "loading", "where": "Members, after confirming", "shows": "Preparing your export… You can leave this page.", "scenario": "T2"},
               {"id": "FS2", "state": "empty", "where": "Members, no members", "shows": "No members to export. Invite people first; they show up here.", "scenario": "T3"},
               {"id": "FS3", "state": "error", "where": "Members, banner", "shows": "The export failed. Nothing was sent. Try again", "scenario": "T2"},
               {"id": "FS4", "state": "no permission", "where": "Export CSV, tooltip", "shows": "Only owners and admins can export members", "scenario": "T4"},
               {"id": "FS5", "state": "expired link", "where": "Download page", "shows": "This link has expired. Start a new export from Members.", "scenario": None}],
    "copy": [{"id": "FC1", "where": "Dialog title", "text": "Export 2,400 members"},
             {"id": "FC2", "where": "Dialog", "text": "A CSV with name, email, role and last active. We'll email you a link when it's ready."},
             {"id": "FC3", "where": "Email subject", "text": "Your member export is ready"}],
}

FLOWS_JSON = {
    "part": "flows",
    "journeys": [
        {"id": "J1", "title": "An export, from the click to the file", "statement": "An admin confirms the export; the API checks the role and that none is running, queues it, and the job writes the file and emails a link.", "before": None, "after": "The export runs in the background and ends in an email.", "criteria": ["A1", "A4"]},
        {"id": "J2", "title": "Where an export starts, before and after", "statement": "Admins used to ask support for a file; now they start it themselves from Members.", "before": "Admins asked support, who ran a script.", "after": "Admins click Export CSV.", "criteria": ["A1"]}],
    "decisions": [
        {"id": "DC1", "choice": "Run in the background and email a link", "instead_of": "stream the CSV in the response", "why": "50,000 rows take about 20 s; a request would time out", "precedent": "the invoices export", "about": ["J1"]},
        {"id": "DC2", "choice": "One export at a time per organisation", "instead_of": "queue them all", "why": "a double click would make two files and two emails", "precedent": "**exception to the pattern**: invoices queue a second one", "about": ["J1"]},
        {"id": "DC3", "choice": "Links last 24 hours", "instead_of": "7 days, like invoices", "why": "member lists hold personal data", "precedent": "**new pattern**", "about": ["J1"]}],
}

FILES = sorted({f for c in CHAPTERS for f in c["files"]})

write("members-csv", "walkthrough.json", {
    "title": "Export members as CSV", "subtitle": "Branch members-csv", "url": None, "generated": "2026-12-12 10:40",
    "story": "Admins asked to get their member list out of Acme for audits and HR systems. This change adds Export CSV to the Members page: the export runs in the background, and the admin gets an emailed link that works for 24 hours.",
    "overview": OVERVIEW, "overviewRaw": OVERVIEW, "overviewCheck": check(9),
    "testing": "1. As an owner, open Members, click Export CSV and confirm. You should get the email within a few seconds.\n2. As a member, call `POST /api/members/export`. You should get 403.\n",
    "sections": [
        {"id": "surface", "title": "Contract: what users and clients touch", "md": SURFACE, "raw": SURFACE, "check": check(14, 1), "data": SURFACE_JSON},
        {"id": "rules", "title": "Rules", "md": RULES_MD, "raw": RULES_MD, "check": check(7, 0, 1), "data": RULES_JSON},
        {"id": "feel", "title": "How it feels", "md": FEEL_MD, "raw": FEEL_MD, "check": check(4), "data": FEEL_JSON},
        {"id": "flows", "title": "Under the hood", "md": FLOWS, "raw": FLOWS, "check": check(12, 1, 0, 1), "data": FLOWS_JSON},
        {"id": "risk", "title": "Risks", "md": RISK, "raw": RISK, "check": check(8, 0, 1), "data": RISK_JSON},
        {"id": "raise", "title": "Worth raising", "md": RAISE, "raw": RAISE, "check": check(3)},
    ],
    "reviews": {"summary": "9 reviews; 2 findings fixed, 1 noted", "href": "findings.md"},
    "versions": None, "followupPages": [], "testingCheck": check(2), "verify": True,
    "chapters": [dict(c, raw=c["md"], check=check(5) if c["id"] != "G3" else None) for c in CHAPTERS],
    "tests": TESTS, "files": FILES, "linkBase": None, "localBase": "file:///work/members-csv/", "linkBases": {},
})

CRITERIA = [
    {"id": "A1", "question": "behaves", "text": "An owner or admin can export every member as a CSV and gets an emailed link (T1)."},
    {"id": "A2", "question": "behaves", "text": "A failed export tells the admin and sends nothing (T2)."},
    {"id": "A3", "question": "looks", "text": "Export CSV sits beside Invite member; the dialog states the count (T1)."},
    {"id": "A4", "question": "feels", "text": "The page never waits for the file: the export is queued in under a second (T1)."},
    {"id": "A5", "question": "feels", "text": "Empty, failed and not-allowed each say what happened and what to do (T2, T3, T4)."},
    {"id": "A6", "question": "rules", "text": "Only owners and admins can export; everyone else sees the button disabled and why (T4)."},
    {"id": "A7", "question": "rules", "text": "One export at a time per organisation (T5)."},
    {"id": "A8", "question": "rules", "text": "Download links stop working after 24 hours."},
]
SCENARIOS = [{"id": t["id"], "name": t["name"], "expected": t["expected"], "question": t["question"], "proves": t["proves"]} for t in TESTS]
QUESTIONS = {q: {"intended": a, "criteria": [c["id"] for c in CRITERIA if c["question"] == q], "scenarios": [t["id"] for t in TESTS if t["question"] == q]}
             for q, a in [("behaves", "Owners and admins export the member list in the background and get a link by email."),
                          ("looks", "One new button on Members, a confirm dialog, and one email."),
                          ("feels", "The page never waits; every state says what happened."),
                          ("rules", "Owners and admins only, one export at a time, links last 24 hours.")]}
DECISIONS = [
    {"subject": "plan:Q1", "source": "plan", "question": "Include deactivated members?", "answer": "Only when the admin asks",
     "reason": "", "ref": {"file": "plan.md", "anchor": "Q1"}, "at": "2026-12-12T09:10:00", "status": "current", "settles": "rules"},
    {"subject": "plan:Q2", "source": "plan", "question": "How long should a download link last?", "answer": "24 hours",
     "reason": "member lists hold personal data", "ref": {"file": "plan.md", "anchor": "Q2"}, "at": "2026-12-12T09:11:00", "status": "current", "settles": "rules"},
]
PLAN_DECISIONS = [{"id": "Q1", "question": "Include deactivated members?", "recommended": "Only when the admin asks", "answer": "Only when the admin asks", "settles": "rules"},
                  {"id": "Q2", "question": "How long should a download link last?", "recommended": "24 hours", "answer": "24 hours", "settles": "rules"}]
ANSWERS = {"behaves": "Owners and admins export the member list in the background and get a link by email.",
           "looks": "One new button on Members, a confirm dialog, and one email.",
           "feels": "The page never waits; every state says what happened.",
           "rules": "Owners and admins only, one export at a time, links last 24 hours."}

DEVIATIONS = [
    {"summary": "The export job reads members a page of 1,000 at a time, not the whole list in one query as the plan said.",
     "reason": "2,400 members fit in memory, but the largest organisations have over 50,000; paging keeps the job's memory flat, as the invoices export does."},
    {"summary": "The download link is a signed file-storage link that expires on its own, not a new API route.",
     "reason": "Storage already signs and expires links for the invoices export, so no route has to check the expiry itself."}]

write("members-csv", "status.json", {
    "plan": {"title": "Export members as CSV", "scenarios": SCENARIOS, "open_decisions": PLAN_DECISIONS, "questions": QUESTIONS,
             "acceptance_criteria": [c["text"] for c in CRITERIA], "criteria": [{k: c[k] for k in ("id", "text", "question")} for c in CRITERIA]},
    "test": {"status": "done", "skipped": None, "failed": [], "report": "test-report.html",
             "scenarios": [{k: t.get(k) for k in ("id", "name", "via", "did", "expected", "actual", "result", "screenshots", "video", "steps", "states_seen", "question", "proves")} for t in TESTS]},
    "decisions": DECISIONS,
    # What the build did differently from the plan (deviations.md), shown on How it's built; laid over the snapshot's run.
    "run": {"deviations": DEVIATIONS},
})

# ------------------------------------------------------------------------------------------------ before the build: webhook-retries

write("webhook-retries", "status.json", {
    "plan": {"title": "Add retries to webhook delivery",
             "questions": {q: {"intended": a} for q, a in {"behaves": "A failed delivery is retried with backoff until it lands or a day has passed.",
                         "looks": "The webhook log shows each attempt and when the next one is due.",
                         "feels": "Customers stop seeing gaps after a short outage of their endpoint.",
                         "rules": "Up to 8 attempts over 24 hours; a 4xx other than 429 is not retried."}.items()},
             "criteria": [
                 {"id": "A1", "question": "behaves", "text": "A delivery that fails with a 5xx or a timeout is retried (T1)."},
                 {"id": "A2", "question": "behaves", "text": "Retries stop as soon as one attempt succeeds (T1)."},
                 {"id": "A3", "question": "looks", "text": "The webhook log lists every attempt with its status code and the next attempt's time (T2)."},
                 {"id": "A4", "question": "feels", "text": "An endpoint that was down for ten minutes receives every event once it is back (T1)."},
                 {"id": "A5", "question": "rules", "text": "At most 8 attempts over 24 hours, then the delivery is marked failed (T3)."},
                 {"id": "A6", "question": "rules", "text": "A 4xx other than 429 is never retried (T4)."},
                 {"id": "A7", "question": "rules", "text": "Events reach an endpoint in the order they happened, even across retries (T5)."}],
             "scenarios": [
                 {"id": "T1", "question": "behaves", "proves": ["A1", "A2", "A4"], "name": "An endpoint that is down for ten minutes gets every event", "expected": "Every event arrives once, in order, after the endpoint is back."},
                 {"id": "T2", "question": "looks", "proves": ["A3"], "name": "The webhook log shows each attempt", "expected": "Each attempt with its status and the next attempt's time."},
                 {"id": "T3", "question": "rules", "proves": ["A5"], "name": "A dead endpoint stops being retried after a day", "expected": "8 attempts, then the delivery is marked failed and the owner is emailed."},
                 {"id": "T4", "question": "rules", "proves": ["A6"], "name": "A 410 Gone is not retried", "expected": "One attempt; the delivery is marked failed at once."},
                 {"id": "T5", "question": "rules", "proves": ["A7"], "name": "Retried events keep their order", "expected": "Event 2 waits for event 1 to land."}],
             "open_decisions": [
                 {"id": "Q1", "question": "Should a 429 wait for the endpoint's Retry-After?", "recommended": "Yes, up to an hour", "answer": "Yes, up to an hour", "settles": "rules"},
                 {"id": "Q2", "question": "Email the owner when a delivery finally fails?", "recommended": "Once a day at most", "answer": "Once a day at most", "settles": "feels"}]},
    "decisions": [
        {"subject": "plan:Q1", "source": "plan", "question": "Should a 429 wait for the endpoint's Retry-After?", "answer": "Yes, up to an hour",
         "reason": "", "ref": {"file": "plan.md", "anchor": "Q1"}, "at": "2026-12-12T08:00:00", "status": "current", "settles": "rules"},
        {"subject": "plan-review:PLAN-1", "source": "plan_review", "question": "Retries could reorder events", "answer": "changed",
         "reason": "added T5 and the ordering rule", "ref": {"file": "plan.md", "anchor": "Plan review responses"}, "at": "2026-12-12T08:05:00", "status": "current", "settles": "rules"}],
})

# ------------------------------------------------------------------------------------------------ a review card: review-onboarding-copy (an older walkthrough: no rules or feel part)

R_OVERVIEW = """### At a glance

**Stakes:** low, email copy and timing that are easy to change later.

**Client surface:** 1 screen, 3 emails, 1 changed endpoint.

**Platform risk:** none, the emails use the existing scheduler.

**Database:** no schema change; one new key in each organisation's settings.

### What this change does

- **New people get a shorter, clearer series:** three emails over three days, each asking for one thing, instead of two long ones.
- **Emails stop once the job is done:** someone who already invited their team does not get "Invite your team".
- **The author's description leaves out** that the old Day 2 email is no longer sent to people who signed up before the change.
"""

R_SURFACE = f"""The emails' copy and timing change, and the settings endpoint gains one field; nothing is removed from the API.

### Inventory

| Surface | Change | Why | Who's affected |
|---|---|---|---|
| `GET /api/settings/notifications` | Changed values: new `onboarding_series` field | the settings page reads the series from here | API clients that read settings |
| `POST /api/onboarding/preview` | New: renders one email for a test send | Send me a test needs a rendered email | the settings page |
| Settings, Onboarding emails | Changed: three emails, and a note that they stop early | the new series | owners |
| Onboarding emails | Changed: new copy and timing | shorter, one ask each | everyone who signs up |

### Screens

**An owner checks the onboarding emails**

On /settings/emails, the list now shows three emails, each with the day it goes out.

![Before: two long emails on day 0 and day 2](test-shots/T1-1-before.png)

![After: three short emails, and the note that they stop early](test-shots/T1-2-after.png)

### API and other contracts

**New: `POST /api/onboarding/preview`**

{FENCE}http
POST /api/onboarding/preview
{{ "email": "day_1", "to": "me" }}

# Response 200
{{ "subject": "Set up your first project", "html": "<p>Projects keep your work…</p>" }}

# Errors
404 {{"error": "unknown_email"}}
{FENCE}

Who can call it: owners only.

| | New: onboarding preview | Sibling: invoice email preview |
|---|---|---|
| Route | `POST /api/onboarding/preview` | `POST /api/invoices/{{id}}/preview` |
| Sends an email | no, renders only | yes, to the caller |
| Who | owners | owners and admins |

**Changed: `GET /api/settings/notifications`**

**Before:**

{FENCE}json
{{
  "digest": "weekly",
  "product_updates": true
}}
{FENCE}

**After:**

{FENCE}json
{{
  "digest": "weekly",
  "product_updates": true,
  "onboarding_series": "v2"
}}
{FENCE}

### What changes for existing users

| Situation | Before | After |
|---|---|---|
| People mid-series when this ships | get the old Day 2 email | get nothing more (not confirmed in the code) |
| Scripts reading notification settings | two fields | a third field, `onboarding_series` |

### Outputs

The Day 1 email, as sent:

{FENCE}text
Subject: Set up your first project

Hi {{first_name}},

Projects keep your work in one place. It takes two minutes:
Create a project → https://app.acme.dev/projects/new
{FENCE}
"""

R_FLOWS = f"""### 1. Which email goes out, and when

{FENCE}mermaid
flowchart TD
  S[Someone signs up] -->|1. day 0| W[Welcome]
  W -->|2. day 1, unless they made a project| P[Set up your first project]:::new
  P -->|3. day 3, unless they invited someone| I[Invite your team]:::new
  classDef new stroke-width:3px,stroke-dasharray:5 3
{FENCE}

- Each email checks, when it is due, whether the person already did what it asks.

### Decisions

| Choice | Instead of | Why | Precedent |
|---|---|---|---|
| Check the condition when the email is due | cancel the email when the action happens | one place to look, and no event wiring | the trial reminders |
| Store the series version in settings | a feature flag | owners can see which series they are on | **new pattern** |

### Guarantees

**Nobody gets the same onboarding email twice.** Each send is recorded before it goes out.
"""

R_RISK = """### Needs a decision

| Risk | Level | What happens |
|---|---|---|
| People mid-series lose an email | Needs attention | Anyone who signed up in the last two days never gets the old Day 2 email. |

<details>
<summary>Details: everything else checked</summary>

### Availability

| Risk | Answer | Evidence | If it goes wrong |
|---|---|---|---|
| The scheduler | None: same job, one extra check | `jobs/onboarding.ts:40` | roll back |

</details>
"""

R_RAISE = """- **Changes what people rely on:** people who signed up in the two days before this ships stop getting emails mid-series. Ask: should they finish the old series instead? `jobs/onboarding.ts:22`
- **The preview endpoint renders for owners only, but the invoice preview allows admins.** Admins who manage emails will be refused. Ask: should admins preview too? `api/onboarding/preview.ts:9`
"""

R_CHAPTERS = [
    {"id": "G1", "title": "The new series and when each email goes", "files": ["jobs/onboarding.ts", "emails/onboarding/day-1.mjml", "emails/onboarding/day-3.mjml"],
     "md": "The job checks each email's condition when it is due (`jobs/onboarding.ts:40`).\n"},
    {"id": "G2", "title": "The settings page and the preview", "files": ["api/onboarding/preview.ts", "web/settings/Emails.tsx"],
     "md": "Send me a test renders through the new preview endpoint (`api/onboarding/preview.ts:9`).\n"},
]

# The onboarding review's own test pass: its scenarios, not the stand-in review's ("average", "empty").
R_T2 = {"id": "T2", "name": "Someone who already invited their team is not sent \"Invite your team\"", "via": "api", "result": "pass",
        "did": "Signed up, invited a teammate, then ran the Day 1 job.", "expected": "No \"Invite your team\" email.", "actual": "As expected.",
        "screenshots": [], "video": None}
R_T1 = {"id": "T1", "name": "An owner sees the new series in settings", "via": "ui", "did": "Opened Settings, Onboarding emails.",
        "expected": "Three emails with their days, and the note.", "actual": "As expected.", "result": "pass",
        "screenshots": ["test-shots/T1-2-after.png"], "video": "test-videos/T1.webm"}

write("review-onboarding-copy", "walkthrough.json", {
    "title": "Rewrite the onboarding emails", "subtitle": "PR #18 by teammate", "url": "https://github.com/acme/app/pull/18",
    "generated": "2026-12-12 09:30",
    "story": "New sign-ups were getting two long emails that asked for everything at once. This PR replaces them with three short emails, each asking for one thing, that stop once the person has done it.",
    "overview": R_OVERVIEW, "overviewRaw": R_OVERVIEW, "overviewCheck": check(6),
    "testing": "1. Sign up a new person and check the Day 0 email.\n",
    "sections": [
        {"id": "surface", "title": "Contract: what users and clients touch", "md": R_SURFACE, "raw": R_SURFACE, "check": check(10, 0, 1)},
        {"id": "flows", "title": "Under the hood", "md": R_FLOWS, "raw": R_FLOWS, "check": check(5)},
        {"id": "risk", "title": "Risks", "md": R_RISK, "raw": R_RISK, "check": check(3)},
        {"id": "raise", "title": "Worth raising", "md": R_RAISE, "raw": R_RAISE, "check": None},
    ],
    "reviews": {"summary": "9 reviews; 4 findings to triage", "href": "findings.md"},
    "versions": None, "followupPages": [], "testingCheck": check(1), "verify": True,
    "chapters": [dict(c, raw=c["md"], check=check(3)) for c in R_CHAPTERS],
    "tests": [{"id": "T1", "name": "An owner sees the new series in settings", "via": "ui", "result": "pass", "did": "Opened Settings, Onboarding emails.",
               "expected": "Three emails with their days, and the note.", "actual": "As expected.", "screenshots": ["test-shots/T1-2-after.png"], "video": "test-videos/T1.webm"}, R_T2],
    "files": sorted({f for c in R_CHAPTERS for f in c["files"]}),
    "linkBase": "https://github.com/acme/app/blob/5b3eb8c5cfdbcd7837317e004f7e34bea123cdc2/", "localBase": None, "linkBases": {},
})
write("review-onboarding-copy", "status.json", {"test": {"status": "done", "skipped": None, "failed": [], "report": "test-report.html", "scenarios": [R_T1, R_T2]}})
# The stand-in review's walkthrough is older than its code: D1's freshness, as the service will report it.
write("review-fix-average", "status.json", {"walkthrough": {"fresh": False}})

# ------------------------------------------------------------------------------------------------ the pane's Test logins


def write_report(card, ids, logins, values):
    """test-report.md with the logins and values the tests used (the browser pane's Test logins, design.md section 16);
    the fixture source serves a card's own file before the generic one. The pane reads only these keys from it."""
    data = {"report": "test-report", "scenarios": [{"id": i, "result": "pass"} for i in ids], "logins": logins, "values": values}
    (OUT / card).mkdir(parents=True, exist_ok=True)
    (OUT / card / "test-report.md").write_text("# Tests\n\n## Findings\n\n%sjson\n%s\n%s\n" % (FENCE, json.dumps(data), FENCE))


write_report("members-csv", ["T1", "T2", "T3", "T4", "T5"], [
    {"where": "The app", "user": "admin@acme.test", "password": "Flow-admin-7c4e", "role": "Admin", "made_by": "seeded",
     "note": "Owns the Acme test organisation"},
    {"where": "The app", "user": "read-only-reviewer.shop@example.com", "password": "Flow-member-91b2", "role": "Viewer in the Acme test workspace and the Shop staging workspace, without export rights", "made_by": "T4"},
], [
    {"label": "Organisation", "value": "Acme test", "used_in": ["T1", "T4"], "note": "Pick it after signing in"},
    {"label": "Mail catcher", "value": "/mail", "used_in": ["T1"], "note": "Where the export email lands"},
])
write_report("review-onboarding-copy", ["T1", "T2"],
             [{"where": "The app", "user": "owner@acme.test", "password": "Flow-owner-3d8a", "role": "Owner", "made_by": "T1"}], [])
print("wrote", OUT)
