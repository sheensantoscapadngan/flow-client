# Stack profiles (`flow stack`)

`flow stack` runs the git worktree you are in as a full app, in one of a few fixed slots with fixed URLs.
A slot owns its data: starting it copies the repository's baseline of each data store (Postgres, MySQL, MongoDB,
Redis, or any Docker volume) into the slot, keeps what you list (login sessions, so the browser stays signed in),
and applies seed files. What the app depends on but cannot run locally (Kubernetes, AWS, an identity provider,
email, a third-party API) runs beside it as a mock, and every mock can show what it received. File changes reload
live and never reset anything.

A repository gets a stack by having a profile in flow's private folder:

```
~/.config/flow/repos/<name>/
  repo.json            # matches the repository (see config.example.json)
  stack/
    stack.json         # this file's format
    compose.yml        # the app, written for `flow stack` (see below)
    seed/*.sql         # optional, applied after every reset, in name order
    mocks/<name>/      # a mock's own files (an HTTP mock's routes and OpenAPI spec)
    ...                # files the profile names: patches, line settings, a login file
```

Everything here is flow's: nothing goes in the repository.

A repository without its own stack can borrow another's for testing, for example a CLI that needs the
server running: `"stack": {"use": "<other repo name>"}` in its `repo.json`. See "Several repositories" below for
wiring it to that app.

## stack.json

| Key | Required | Meaning |
|---|---|---|
| `web_port_base` | yes | Slot N serves on `web_port_base + N`. Keep bases of different stacks apart. |
| `data` | one of these two | The data stores, each with an adapter: see "Data stores" below. `[]` for an app that keeps no data. |
| `database` | | The older form of one Postgres store: `service`, `volume`, `path`, `image`, `user`, `name`, `password`. It still works exactly as before; with it, `keep_tables` and `seeds` belong to that store. Use `data` or `database`, not both. |
| `db_port_base` | no | Slot N's database on `db_port_base + N` (`FLOW_DB_PORT`). |
| `mocks` | no | Stand-ins for what the app depends on but cannot run locally: see "Mocks" below. |
| `uses` | no | Other repositories' apps this one calls: see "Several repositories" below. |
| `web_apps` | no | Several web apps on the slot's one web port: see "Several web apps" below. |
| `pages` | no | The dev setup's tools that have a page of their own (a database admin, a queue's dashboard), shown as named tabs beside the app: see "Pages" below. |
| `name` | no | Used in Docker names (`flow-<name>-slotN`). Defaults to the repo folder name. |
| `slots` | no | Number of slots (default 3). |
| `slot_memory_gb` | no | About how much memory one running slot takes, for `flow capacity` before any slot has run here (default 4). |
| `url`, `api_url` | no | Browser and API URLs; `{slot}` and `{web_port}` are filled in. Defaults: `http://slot{slot}.localhost:{web_port}` and `http://localhost:{web_port}`. Separate hostnames per slot keep their cookies apart. |
| `home` | no | The page the app's browser pane opens first, a path such as `/articles` or `/api` (Swagger), for an app with nothing at `/`. `url` stays the origin agents build paths on; `flow stack url --home` prints this page and `flow stack ls --json` gives it per slot. |
| `kind` | no | What the software is, for the app's Try it: `web` (the default: the browser pane), `cli` (a terminal in the worktree), `service` or `agent` (its run log and a way to send it input), `job` (its output and the mock cluster's resources). `flow stack ls --json` gives it. |
| `try_commands` | no | A few one-line commands worth trying it with (`./bin/acme --help`), shown beside the terminal as suggestions. |
| `checkout_markers` | no | Paths a worktree must have to run in this stack. |
| `main_checkout` | no | A checkout that is never run in a slot; overlay patches and the baseline can come from it. |
| `env_file` | no | Env file passed to the compose file as `FLOW_ENV_FILE`. |
| `env_services` | no | Services `flow stack env` recreates (default: all). |
| `health` | no | What "ready" means after a start, besides every service being up (healthy where compose gives it a healthcheck, or finished cleanly when it runs once): `{"path", "status", "timeout"}` on the web port, and `{"service", "command", "timeout"}`, a command that exits 0 in that service's container once it works (a worker's ping). Default: `/` answers 200 within 360 s. With `web_apps`, a path entry with `"app": "<name>"` asks that web app. `flow stack health` checks it now. Waiting (`up`, `health --wait`) stops before the timeout when, for two minutes with every other service up, the app itself keeps giving the same error answer (a 500 or 404, not a proxy's 502-504) or a service keeps crashing (restarting, or exited with an error). |
| `keep_tables` | no | With `database`: tables whose rows survive a reset (by `id`), such as login sessions. With `data`, each store has its own `keep`. |
| `volumes` | no | Other volumes: `{"volume", "reset": true}` is emptied on reset; `{"volume", "baseline_from": {"service", "path"}}` is copied from the main stack's baseline once. |
| `baseline` | no | `{"main_project", "main_compose"}`: where `baseline refresh` snapshots from (the main checkout's running compose project, or its compose file). Without it, load a dump with `flow stack baseline import`, or give a store `"baseline": "empty"`. |
| `images` | no | `{"<name>": {"image", "dockerfile", "context", "build_args", "target"}}`; passed as `FLOW_IMAGE_<NAME>`. `target` builds that stage of a multi-stage Dockerfile. `--build` builds them from the worktree. `dockerfile` and `context` are paths in the worktree, or `{stack}/...` for a Dockerfile kept in the stack folder. Without `--build`, an image with a `dockerfile` is built once per machine and shared by every slot and setup, keyed by its Dockerfile, build args and the dependency files it installs from (lockfiles, `requirements*.txt`, files it copies in by name): a lockfile change builds a new one, and a code change does not. An image runs only for the key it was built for (its `flow.build-key` label; `--build` labels the worktree's own image too). The profile's own `image` without that label (built by hand, or before flow keyed its images) is taken to hold the main checkout's dependencies: it runs while the worktree's key is the main checkout's, and a branch that changes them gets an image built for its own. Each build says how long it should take from the last one. When a slot starts but is not ready and a service's log shows a missing dependency (Node's `Cannot find module`, Python's `No module named`, Ruby's `cannot load such file` or `Could not find gem`, Go's `no required module provides package`), `up` builds the images from the worktree once, keeping the data, and waits again; if it still fails, its error ends on the line from the log. `up` on a running slot whose app is not ready starts it again the same way. After a build, on `flow stack purge` and in `flow storage`'s daily clean-up, flow removes the older of these images (tagged `flow-<stack>-<name>:deps-<key>`, labelled `flow.build-key`), keeping the newest two of each and any a container uses. A worktree's own image (`--build`) says which worktree it is of (`flow.worktree`), and goes once that worktree is gone. `flow stack ls --json` lists what it would remove as `disk.prunable_images`. |
| `overlays` | no | Files mounted over a container path, prepared from the worktree's copy without changing it. See below. |
| `seeds` | no | With `database`: the seed folder (default `seed`). Write seeds to be idempotent. With `data`, each store has its own `seeds`. |
| `https` | no | `{"domain"}`: `--https` serves a slot there through ngrok. One slot on the machine holds it at a time. |
| `login_file` | no | A file with test credentials agents may use to sign in (`email=...` and `password=...` lines, or the email and password on two bare lines); its path is given, never its contents. `flow connect`'s home page copies them to the clipboard on a click. |
| `accounts` | no | The dev accounts the repository seeds (its seed scripts, fixtures, or the README's dev logins): `[{"where", "user", "password", "role"}]`, such as `{"where": "Sign-in, http://localhost:8080/login", "user": "admin@example.com", "password": "admin", "role": "admin of org Acme"}`. Throwaway dev accounts only. A test pass lists the ones it used in its report's `logins`, so a person can sign in with them too. |
| `reloads` | no | Whether the app picks up code changes by itself (default true). With `false`, the desktop app offers "Code changed · Restart" after edits. |
| `restart_on_checkout` | no | Services flow restarts after a git operation rewrites many files. |
| `agent_notes` | no | Extra lines for agents working in the slot; `{slot_cache}` is the slot's cache folder. |
| `left_for_you` | no | What the person still has to do for a part of the app to work, a short sentence each ("Social sign-in needs real Google keys in the env file"). The app shows them, quietly, on This Mac's row for the app and on the card that set it up; `flow doctor --json` carries them as the stack check's `notes`. |
| `helper_services` | no | `[{"compose", "service"}]` agents may start with `docker compose -f <compose> up -d <service>`, such as a mail catcher. |
| `mail` | no | `{"smtp_port", "ui_port", "image"}` (1025, 8025, a MailHog image): the mail catcher the slots send to through `host.docker.internal`. On Linux, `flow stack up` and `reset` start it as the `flow-mail` container when nothing answers on `smtp_port`, published on 127.0.0.1 and the Docker bridge's gateway only, never on every interface (Docker-published ports bypass ufw). The inbox is `http://localhost:<ui_port>`, which `flow doctor --tunnel` forwards, and the slots' Mail inbox page whenever something answers there (see "Pages"). On a Mac, flow leaves mail to your own dev setup. |

### Data stores

```json
"data": [
  {"adapter": "postgres", "service": "db", "volume": "db-data", "image": "postgres:16-alpine",
   "user": "app", "name": "app", "password": "app", "port_base": 5600, "keep": ["sessions"], "seeds": "seed"},
  {"adapter": "redis", "service": "cache", "volume": "redis-data", "keep": ["sess:*"], "baseline": "empty"},
  {"adapter": "volume", "id": "uploads", "service": "api", "volume": "uploads", "path": "/app/uploads"}
]
```

Each store is a volume in the slot's compose project (`volume`, as the compose file names it) and, except for
`volume`, the compose service that serves it (`service`). Every adapter does the same five things:

- **snapshot** (`flow stack baseline refresh`): copies the main checkout's store into the baseline. A running
  database is dumped and restored (so the copy is consistent); a stopped one, or a plain volume, is copied.
- **restore** (`flow stack up`, `reset`): the slot's volume is replaced by a copy of the baseline.
- **reset**: restore, keeping what `keep` names, then applying the seeds.
- **seed**: the files in `seeds` (a folder in the stack folder), in name order, after every reset.
- **keep**: what survives a reset: login sessions, so the browser stays signed in.

| Key | Meaning |
|---|---|
| `adapter` | `postgres` (default), `mysql`, `mongo`, `redis`, or `volume`. |
| `id` | The store's name in commands and variables (default: `service`, or `volume` for a `volume` store). |
| `service`, `volume`, `path`, `image` | The compose service, its volume, where the volume is mounted, and its image (for a temporary container while a baseline is loaded or exported). Defaults per adapter below. |
| `user`, `name`, `password` | Database login and database name (`postgres`, `mysql`, `mongo`), or the password (`redis`). |
| `port_base` | Slot N's store on `port_base + N`, given to the compose file as `FLOW_<ID>_PORT` (the first store's is also `FLOW_DB_PORT`). |
| `keep` | What survives a reset; see the table below. |
| `seeds` | Seed folder (default `seed/<id>`; `seed` for the first store). Write seeds to be idempotent. |
| `baseline` | `main`: snapshot from the main checkout (default when `baseline.main_project` is set). `import`: loaded with `flow stack baseline import` (default otherwise). `empty`: every reset starts the store empty, so the app's own migrations and seeds fill it; importing a baseline later replaces that. |

| Adapter | Defaults (`service`, `volume`, `path`, `image`) | `keep` | Seed files | Baseline file (`import`, `export`) |
|---|---|---|---|---|
| `postgres` | `db`, `db-data`, `/var/lib/postgresql/data`, `postgres:14-alpine` | tables, rows kept by `id` | `*.sql` | `pg_dump -Fc` |
| `mysql` | `db`, `db-data`, `/var/lib/mysql`, `mysql:8.4` (user `root`) | tables, rows kept by `id` | `*.sql` | `mysqldump` SQL |
| `mongo` | `mongo`, `mongo-data`, `/data/db`, `mongo:7` | collections, documents kept by `_id` | `*.js` (mongosh) | `mongodump --archive` |
| `redis` | `redis`, `redis-data`, `/data`, `redis:7-alpine` | key patterns (`sess:*`) | `*.redis` (redis-cli commands) | `dump.rdb`, or a tar of the volume |
| `volume` | (none), `path` only for snapshots | paths inside the volume | `*.tar`, extracted into it | a tar of the volume |

`flow stack baseline import <file>` loads the first store's baseline; name the others as `<id>=<file>`, the same
way as `<volume>=<tar>` for `volumes`. `baseline export` takes the same arguments, and skips a named store
with no baseline here. `flow sync push --data` sends a `data` profile this way, every store named, so a store
that starts empty is left out rather than stopping the rest. A profile with `database`
behaves exactly as it always has: the same Docker commands in the same order (`tests/stack_test.py` checks it).

### Mocks

```json
"mocks": [
  {"name": "mail", "recipe": "mailpit"},
  {"name": "aws", "recipe": "localstack", "services": "s3,sqs", "buckets": "uploads", "queues": "jobs"},
  {"name": "k8s", "recipe": "k3s"},
  {"name": "idp", "recipe": "oidc"},
  {"name": "stripe", "recipe": "http", "openapi": "mocks/stripe/openapi.json",
   "env": {"STRIPE_API_BASE": "{url}"}},
  {"name": "ldap", "service": {"image": "bitnami/openldap:2.6", "environment": {"LDAP_PORT_NUMBER": "{port}"}},
   "inspect": {"logs": true}},
  {"name": "mail", "from": "docker-compose.dev.yml: smtp-server",
   "service": {"image": "jcalonso/mailhog:v1.0.1", "ports": ["127.0.0.1:{port}:8025"]},
   "inspect": {"mail": "mailhog"}, "env": {"SMTP_HOST": "mail", "SMTP_PORT": "1025"}}
]
```

A service the repository's own dev setup already runs for something outside (a mail catcher, LocalStack, a fake
identity provider) is an own `service` with the repository's image and settings, not a recipe, and `from` says
where it came from. Run it as a mock rather than in the compose file when the browser opens it (an inbox) or the
app reaches it by its own variables: it gets its port per slot and shows in `flow stack mocks`. A recipe is for
what the repository's dev setup does not provide.

A mock is a compose service flow adds to every slot of the stack, beside the profile's own compose file (the
generated file is in the slot's cache folder), so each slot has its own mocks and a reset starts them clean.
`flow stack mocks recipes [--json]` lists the recipes, with the ports each listens on, the `env` it gives the app by default, its settings and the placeholders:

| Recipe | Stands in for | What the app gets (`env`) | What `flow stack mocks` shows |
|---|---|---|---|
| `mailpit` | an SMTP server | `SMTP_HOST`, `SMTP_PORT` (1025) | every email: from, to, subject, and a page to open and screenshot |
| `localstack` | AWS (S3, SQS, SNS, DynamoDB, ...) | `AWS_ENDPOINT_URL`, test keys, `AWS_REGION` | every AWS call: service, operation, status |
| `k3s` | a Kubernetes cluster (k3s in Docker, as k3d runs it) | `KUBECONFIG`, a kubeconfig mounted at `/flow-mocks/<name>/kubeconfig` | every object outside the system namespaces |
| `oidc` | an OpenID Connect provider (mock-oauth2-server, behind flow's shim for the implicit flow and Auth0's `/v2/logout`; any username signs in) | `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | the issuer, and each authorize, token, userinfo and logout call |
| `http` | a third-party HTTP API or a webhook receiver | nothing by default; set `env` | every request: method, path, query, body, the answer |

| Key | Meaning |
|---|---|
| `name` | The compose service's name, and the mock's in commands (`[a-z0-9-]`). |
| `recipe` or `service` | A recipe above, or a compose service of your own (any image). |
| `port_base` | Slot N's mock answers on `port_base + N` (default `web_port_base + 10 x (its place in the list + 1)`). |
| `to` | The services that get `env` (default: `env_services`, else every service in the compose file). |
| `env` | Variables for those services, on top of the recipe's. |
| `image` | Another image for the recipe. |
| `networks` | The compose networks it joins (default `["default"]`). |
| `inspect` | For your own `service`: `{"http": "/path"}` (a JSON list it serves), `{"mail": "mailhog"}` or `{"mail": "mailpit"}` (a mail catcher: each email it caught, and its inbox at `{url}`), or `{"logs": true}`. |
| `from` | Where the service came from: the repository's file and service (`docker-compose.dev.yml: smtp-server`). `flow stack mocks` shows it. |
| (recipe settings) | `localstack`: `services`; `buckets` and `queues`, made at every start; `init`, the repository's own LocalStack init scripts (worktree paths such as `.aws/localstack.sh`), run in order after them at every start (topics, subscriptions, secrets, SES identities). The mock is healthy once all of these exist and every script succeeded. `oidc`: `issuer` (default `default`). `http`: `openapi`, `routes`, `default_status`. |

In strings, `{name}`, `{port}`, `{host}` (`<name>.localhost`), `{url}` (`http://<name>.localhost:<port>`),
`{slot}`, `{dir}` (`mocks/<name>/` in the stack folder) and `{state}` (the slot's own folder for the mock) are
filled in. Each mock listens on the same port inside and outside Docker and answers to `<name>.localhost` in the
compose network, so `{url}` works both from the app's containers and from the browser on this Mac (the browser
resolves `*.localhost` to this machine). Ports are published on 127.0.0.1 only. The compose file can use
`FLOW_MOCK_<NAME>_URL` and `FLOW_MOCK_<NAME>_PORT` too.

The `http` recipe is flow's own small server (`lib/flowmockhttp.py`, in a `python:3.12-alpine` container). It
answers from `mocks/<name>/routes.json`, a list of `{"method", "path", "status", "body", "headers"}` (`{param}`
and `*` match a path segment; later routes win), and from `openapi` (a JSON OpenAPI 3 or Swagger 2 spec: each
operation answers with its first success response's example, or a value made from its schema). Requests no route
matches get `default_status` (200 with `{}` when there are no routes, so it doubles as a webhook receiver; else
404). While it runs, `POST /__flow/routes` adds a route, for a scenario that needs a provider's error.

Commands:
- `flow stack mocks [N] [--json]`: each mock of this worktree's slot (or slot N), whether it runs, and what it
  received. A test pass keeps the JSON as evidence; an email's `view` is a page to screenshot.
- `flow stack mocks clear [N]`: forgets what they received (emails, requests), so a scenario sees only its own.
- `flow stack mocks add <recipe> [--name NAME] [--to svc,svc] [key=value...] [--why TEXT] [--scenario ID]`: adds
  a mock to the profile, and starts it in this worktree's running slot (recreating the `to` services so they get
  its variables; the data is kept). Run inside a flow task, it records the choice as a decision on the card.
- `flow stack mocks up`: starts the profile's mocks in the running slot after an edit.
- `flow stack mocks recipes [--json]`.

### Several repositories

A card can span repositories (design.md section 20). Each repository with its own app has its own stack and
gets its own slot; the shape that wires them together:

- An app that calls another repository's app, in its `stack.json`:
  `"uses": [{"repo": "acme", "env": {"ACME_API_URL": "{api_docker}"}, "to": ["web"]}]`.
- A repository without its own app (a CLI), in its `repo.json`:
  `"stack": {"use": "acme", "env": {"ACME_API_URL": "{api}"}}`. The environment is for the commands
  that run it (the test pass, the agent), not for a container.

`repo` is the other repository's folder name under `repos/`; `to` defaults as a mock's does (`env_services`, else
every service of the compose file). In `env`, `{url}`, `{api}`, `{web_port}` and `{slot}`
are that repository's slot (the one running the same card), and `{api_docker}` is its API URL as the containers
reach it (`host.docker.internal` in place of `localhost`). Whoever starts the group passes the sibling slots to
`flow stack up` as `FLOW_STACK_USES={"<repo>": {"url", "api", "web_port", "slot"}}` (JSON); a `uses` entry whose
repository is not running yet is reported and left out.

### Overlays

```json
{"name": "local-config", "service": "api", "path": "src/config/local.ts", "target": "/app/src/config/local.ts",
 "patch": {"file": "local-config.patch", "from_main": true},
 "set_lines": {"file": "local-settings", "line": "  {key}: {value},"}}
```

flow takes the worktree's `path`, applies the patch (with `from_main`, the main checkout's uncommitted diff
of the same file, saved to `file` so it survives a clean checkout), then sets each `key: value` line of the
`set_lines` file on lines of exactly that shape, and mounts the result read-only at `target` in `service`.
A worktree with its own edits to the file, or a patch that no longer applies, runs without the overlay.
Use overlays for local development settings the repository does not commit, such as a payment provider's
sandbox endpoint or verbose error output. Respect the licenses of the software you run.

## Setting it up: `flow stack init`

The stack-init skill (`skills/stack-init/`) works the profile out by itself: it reads the repository (or the
card's repositories), finds the services, data stores and outside dependencies, writes the profile with its
data stores and mocks, proves it by starting a throwaway slot until the health checks pass, and then asks only
what only you know (where the env file and test login are, where the baseline comes from, "start empty" being
one answer), all in one message.

From the desktop app it runs as `flow stack-init --turn` on the card. Its progress reaches the app as data:

- `flow stack progress "<step>" [--done | --failed]` appends a `stack_setup` event (`{step, state}`) to the task's
  `events.jsonl` and to `stack-setup.json` in the task folder (`FLOW_TASK_DIR`); outside a task it only prints.
- `flow stack progress --ask "<one-line summary>"` ends the turn needing the user: `stack-setup.json` gets
  `{"state": "needs_you", "question": ...}`, and the agent's reply holds the questions. The app opens the chat
  only then.
- `flow stack progress --ready "<summary>"` ends it done: `{"state": "ready"}`.

What is left for the person once it is ready goes in the profile's `left_for_you`; `flow status --json` shows it on
the card that ran the setup as `stack_setup: {"left", "summary"}` (null on other cards, and when nothing is left).

`stack-setup.json` is `{"state": "working" | "needs_you" | "ready" | "failed", "steps": [{"step", "state",
"at", "since"}], "question", "summary", "updated"}`. Each turn's `result` event, and `--done`'s `done` event, carry it as
`setup`.

flow reports one step itself: while `flow stack up` builds an image it rewords the agent's running "Building ..."
step to say how long it should take ("Building the app image, about 4 min"), with `since`, when the build started.
Its `stack_setup` event says `"by": "flow"` and which step it `replaces`, and `flow stack-init --turn` passes it into
the turn's stream as a `stack_setup` line as it happens, so the app shows it, with the time so far, during the build.

## The compose file

Write it for the variables flow exports, and publish every port on `127.0.0.1` only:

```yaml
name: ${FLOW_PROJECT}
services:
  web:
    image: ${FLOW_IMAGE_WEB}
    ports: ["127.0.0.1:${FLOW_WEB_PORT}:80"]
    env_file: [${FLOW_ENV_FILE}, ${FLOW_SLOT_ENV_FILE}]
    environment: [SITE_URL=${FLOW_SITE_URL}]
    volumes: ["${FLOW_ROOT}/src:/app/src", "${FLOW_SLOT_FILES}:/slot-files:ro"]
  db:
    image: postgres:16-alpine
    ports: ["127.0.0.1:${FLOW_DB_PORT}:5432"]
    volumes: [db-data:/var/lib/postgresql/data]
volumes:
  db-data:
```

Variables: `FLOW_PROJECT`, `FLOW_ROOT` (the worktree), `FLOW_STACK_DIR`, `FLOW_WEB_PORT`, `FLOW_DB_PORT`,
`FLOW_SITE_URL`, `FLOW_HTTPS_ENABLED`, `FLOW_ENV_FILE`, `FLOW_SLOT_ENV_FILE` (`flow stack env`),
`FLOW_SLOT_FILES` (a per-slot folder for files such as a CA certificate), `FLOW_IMAGE_<NAME>`,
`FLOW_<ID>_PORT` for each data store with a `port_base`, `FLOW_MOCK_<NAME>_URL` and `FLOW_MOCK_<NAME>_PORT`
for each mock, and `FLOW_WEB_<NAME>_URL` for each of the `web_apps`.

`flow stack` refuses to start a stack that publishes a port beyond `127.0.0.1` or uses host networking:
Docker's published ports bypass host firewalls such as `ufw`. Reach slots from another machine through an
SSH tunnel.

## Several web apps

A slot has one web port. When the repository serves more than one web app (a shop and its admin, a vote page and
its results page), list them in `web_apps`, the main one first, and publish none of them on `FLOW_WEB_PORT`:

```json
"web_apps": [
  {"name": "vote", "service": "vote", "port": 80},
  {"name": "result", "service": "result", "port": 80}
]
```

Each entry is the app's `name` (`[a-z0-9-]`), its compose `service`, and the `port` it listens on inside Docker.
Flow adds a router (nginx, the service `flow-router`) on the slot's web port: the main app answers at the slot's URL
(`http://slot1.localhost:8601`), each other one at its name before it (`http://result.slot1.localhost:8601`), which
the browser and curl resolve to this Mac. Websockets and the `Host` header pass through, and the router finds each app
by name per request, so it starts first and follows a restart. `flow stack url --app result` prints one app's URL,
`flow stack ls --json` lists each slot's `web_apps` (and, while it runs, each other app among its `pages`), and the
desktop app's browser pane shows a tab per web app. Behind
an `https` tunnel only the main app is served.

## Pages

The desktop app's browser pane shows the stack's own pages as named tabs beside the app, never with a port or a host:
the other web apps, the mail inbox, and the tools the dev setup runs that have a page of their own (a database admin,
a queue or job dashboard, an object storage console, a workflow engine's UI). The web apps and the mail catcher are
found by themselves; a tool is listed in `pages`:

```json
"pages": [
  {"name": "Database admin", "service": "adminer", "port": 8080},
  {"name": "Job dashboard", "id": "jobs", "service": "worker", "port": 9181, "path": "/jobs"},
  {"name": "Storage console", "service": "storage"}
]
```

| Key | Meaning |
|---|---|
| `name` | Plain words for the tab, as a person would say them: "Database admin", "Queue dashboard". |
| `service` | The compose service that serves the page, or one of the profile's `mocks` (`storage` above): a mock's page is the mock's own address, so it needs no `port`. A mail catcher is the Mail inbox already, and a web app has its tab already, so neither goes here. |
| `port` | The port the service listens on inside Docker, for a compose service. |
| `path` | The page's path on the service, such as `/jobs` (default: its root). |
| `id` | The page's name in the status (`[a-z0-9-]`; default: made from `name`, "database-admin"). It must differ from the web apps' names and the mail catcher's. |
| `port_base` | Slot N's page on `port_base + N` on this machine (default `web_port_base + 10 x (its place in the list + the number of mocks + 1)`, the places after the mocks'). |

Flow publishes a compose service's page as it publishes a mock: `127.0.0.1:<port_base + N>:<port>` in the slot's
generated compose file, on 127.0.0.1 only, at `http://<id>.localhost:<port_base + N><path>`. The service must be in
the compose file (`flow stack up` says so when it is not), and the compose file publishes nothing for it itself.

`flow stack ls --json` lists each running slot's `pages`, in this order:

- each of the `web_apps` after the main one: kind `app`, named by its name in plain words ("shop-admin" is "Shop
  admin");
- the mail catcher: kind `mail`, named "Mail inbox", with `count`, how many emails it holds (as `flow stack mocks`
  reads them). It is each mock that is a mail catcher (the `mailpit` recipe, or `"inspect": {"mail": ...}`), else the
  machine's own catcher from `mail` while something answers on its `ui_port`;
- each entry of `pages`: kind `tool`.

```json
"pages": [
  {"id": "admin", "name": "Admin", "kind": "app", "url": "http://admin.slot1.localhost:8401"},
  {"id": "mail", "name": "Mail inbox", "kind": "mail", "url": "http://mail.localhost:8411", "count": 2},
  {"id": "database-admin", "name": "Database admin", "kind": "tool", "url": "http://database-admin.localhost:8421"}
]
```

`url` is where the page answers on the slot's machine. The desktop app loads it in the session of the card's app,
and for a card on another machine through that card's own connection, so nobody sees the address. On a card across
repositories, each page also has its `repo`, and its `id` is `<repo>/<id>`.

## Where state lives

- Slot holders, the baseline's date and source, the https holder: `~/.local/state/flow/stack/`
  (`stack_state_dir` in `machine.json`).
- Per-slot env overrides, files, prepared overlays, kept rows: `~/.cache/flow/stack/<name>/slotN/`
  (`stack_cache_dir`).
- Docker: compose projects `flow-<name>-slotN` (the mocks run in them too), baseline volumes
  `flow-<name>-baseline-<volume>`.
- A mock's slot folder (`{state}`, a kubeconfig): `~/.cache/flow/stack/<name>/slotN/mocks/<mock>/`.
- A finished card's teardown plan and what it removed: `~/.local/state/flow/stack/<name>/teardown/<hash>.json`.

## When a card is done: `flow stack teardown`

`flow done` (marking a card Done, or its PR merged or closed) calls `flow stack teardown --holder <worktree>
--json` in each repository of the card, from its main checkout. `release` is the same command. It removes
everything the slot that worktree held made, each by its exact name or id, one at a time:

- the slot's containers, listed by its own compose project `flow-<name>-slotN` (its mocks and router run there);
- the volumes the profile names for the slot (its seeded databases) and the ones its project made (mock state);
- its networks;
- the images `flow stack up --build` made for that worktree (`flow-<name>-<worktree>-<image>:latest`), never
  forced, so an image another container uses stays;
- the https domain and its tunnel, when the slot holds them;
- its cached files (environment, mocks' state, router config), then its holder line, which frees its ports.

Nothing is pruned and nothing is removed by a filter. It never removes the shared `:deps-<key>` images, the
baseline volumes, the mail catcher, another slot, or the profile. If another worktree holds the slot by now, it
leaves the slot alone and says so.

With `--json`, it prints a progress line per step and per item, in the shape every long command's progress has
(`app/docs/shapes-progress.md`: `command: "stack-teardown"`, its phase and step, `count` such as 2 of 5
containers, estimates and time left, `state`), then the report:
`{stack, slot, holder, containers, volumes, networks, images, mocks, router, ports, bytes: {containers, volumes,
images, files}, freed, kept: [{what, name, why}], already}`. `freed` is the total in bytes, and `slot` is null
when the worktree holds none. The plan is written before anything is removed and ticked off as it goes, so a run
that stopped carries on, and a finished one only reports again (`already: true`).
