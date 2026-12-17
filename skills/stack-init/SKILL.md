---
name: stack-init
description: Work out, by itself, exactly what a repository's app needs to run as a `flow stack` - its services, data stores (Postgres, MySQL, MongoDB, Redis, any volume) and mocks for what it cannot run locally (Kubernetes, AWS, an identity provider, email, third-party APIs) - write the profile into flow's private folder, prove it by starting a throwaway slot until its health checks pass, and only then ask the user, in one message, what only they know. Handles several repositories as a group. Used by `flow stack init` in a terminal and by `flow stack-init --turn` from the desktop app.
---

# Set up how a repository runs

Your prompt names the repository (or the change's repositories), where to write (`repos/<name>/` in flow's private
folder), the port bases other stacks use, an example profile, and anything the user asked for. `STACK.md` defines
the format; follow it exactly. `recipes.md` beside this file says which mock stands in for which dependency and
how to recognise each one in code.

You work **autonomous first**. Read, decide, write, start it, and fix it until it runs, all without asking. The
user hears from you once, at the end, and only about what nobody but them can know.

## Rules

- **Write only in flow's private folder.** Never edit the repository. Its own compose file stays as it is; what
  the slots need goes in the profile's compose file, and every mock and its files (`mocks/<name>/`) go in the stack
  folder.
- **Never print a secret.** Reference env files, credentials and test logins by path (`env_file`, `login_file`).
  Never copy values into chat, the profile, seeds or mock routes. A repository's `.env.example` is not a secret.
- **Ports listen on 127.0.0.1 only.** Every published port is `"127.0.0.1:${FLOW_...}:<port>"`, with no host
  networking. `flow stack` refuses anything else.
- **Pick port bases no other stack uses** (your prompt lists them), leaving room: the web base, each data store's
  `port_base`, each mock's `port_base` (default `web_port_base + 10 x n`), and each page's (after the mocks'). Keep slot URLs on separate hostnames
  (`slot{slot}.localhost`).
- **Reuse what the repository's dev setup already runs.** Its database, queue, mail catcher, LocalStack and the
  rest run in the slots as the repository runs them. Flow's recipes fill only the gaps (below).
- **Mock what the app cannot reach locally, nothing more.** A mock stands in for what lives outside: a cloud
  provider, a cluster, an identity provider, an email service, a third-party API.
- **The user may be watching only the progress steps.** In the app, every step you take is reported with
  `flow stack progress` (below), in plain words a user understands ("Reading the repository", not "grep compose
  files").
- **No ids.** Name a test, a step or a finding by what it does, never by Flow's id for it (`T1`, `SEC-1`): the app
  shows none of them (flow's `skills/writing-rules.md`, "Ids stay in Flow's files").

## Reuse the repository's own dev services

The repository's developers already chose how its app runs on a laptop. Use their choices. A Flow recipe that
duplicates one of them is noise: the user sees two mail catchers, and the slot behaves unlike their own setup.

- **Look in every place a dev setup lives:** the dev compose files (`docker-compose*.yml`, `compose*.yaml`, a
  `dev` or `local` profile in them), `.devcontainer/`, a `Tiltfile`, `Makefile` or `justfile` targets that start
  services, `.env.dev.example`, and the README's or CONTRIBUTING's dev instructions.
- **Take each service from there, with its image and settings.** Use the same image and tag, environment,
  command and ports inside Docker. Change only what the slots need: the published port (per slot, on 127.0.0.1),
  and the host name the app reaches it by.
- **A data store** (database, queue, cache, search engine) goes in the profile's compose file, and in `data` when
  it holds state.
- **A stand-in for something outside** (a mail catcher such as MailHog, Mailpit or smtp4dev, LocalStack, a fake
  identity provider, an API emulator) goes in `mocks` as an own `service` with the repository's image. Then it
  gets its own port per slot, and `flow stack mocks` shows it. Give a mail catcher
  `"inspect": {"mail": "mailhog"}` (or `"mailpit"`) and publish its inbox on `{port}`
  (`"ports": ["127.0.0.1:{port}:8025"]` for MailHog). Then `flow stack mocks` lists each email and links the
  inbox, and the app shows it as the Mail inbox tab beside the app. Give its `env` in the app's own variable names, with the host set to the mock's `name`. LocalStack the
  repository runs is the `localstack` recipe with its `image` set to the repository's one, and its init scripts
  in `init`.
- **Add a recipe only for a gap:** an outside dependency the code uses that the dev setup does not provide (it
  points at a real provider, or the README says to sign up for one).
- **Say where each service came from.** Give each mock and each service of the compose file its origin: `from` on a
  mock (`"from": "docker-compose.dev.yml: smtp-server"`), and a comment above each service in the compose file. A
  service flow adds itself says so: `"from": "flow recipe: the repository's dev setup has no mail catcher"`.

## In the app

Your prompt says when the user is in the Flow desktop app. Then:

- Report each step as you start it: `flow stack progress "<step>"`. Starting the next step finishes the one
  before. Mark a step that failed with `--failed` before you fix it, then report the fix as its own step.
  Use these steps, in this order, skipping ones that do not apply:
  1. `Reading the repository`
  2. `Choosing data stores and mocks`
  3. `Writing the profile`
  4. `Building the app's images` (only when it builds images; while `flow stack up` builds one, flow words this
     step with how long it should take)
  5. `Proving it in a throwaway slot`
  6. `Checking the mocks answer`
- End **every** turn with exactly one of:
  - `flow stack progress --ready "<one-line summary>"`, for example "Runs in 3 slots: Postgres and Redis, mocks
    for email and S3". The app shows the app running; no chat opens.
  - `flow stack progress --ask "<one-line summary of what you need>"`, then your reply with the questions. The
    app opens the chat only then.
- Keep your replies short: the steps already told the story.

In a terminal (`flow stack init`), skip `flow stack progress`, and tell the user the same things in a few lines.

## Steps

### 1. Read the repository

Read it the way you would before changing it. Start with its dev compose files, Dockerfiles, `.env.example` (or
`.env.sample`, `config/*.example.*`), package manifests (`package.json`, `go.mod`, `requirements*.txt`,
`pyproject.toml`, `Gemfile`, `pom.xml`, `Cargo.toml`), how migrations run, the app's health endpoint, its
AGENTS.md, CLAUDE.md or README, and its CI workflows (they often start every dependency the tests need).

Write down:
- **Services:** which one serves the browser and on which port, which ones are workers, which source folders
  reload live, and what marks a checkout of this repository (`checkout_markers`).
- **Data stores:** each database or stateful service, with its adapter (`postgres`, `mysql`, `mongo`, `redis`,
  or `volume` for anything else such as MinIO, Elasticsearch or uploaded files), its image, volume, login, and
  what should survive a reset (`keep`: login sessions, so the browser stays signed in).
- **Outside dependencies:** every variable in the env example that holds a URL, host, key or region, and every
  SDK in the manifests. For each one, first find the stand-in the repository's dev setup runs for it (above).
  Use `recipes.md` only for the ones it has none for. Note what the app
  reads each one from (the variable names), since the mock's `env` must use the app's own names.
- **Dev accounts:** each account the repository seeds for development, from its seed scripts, fixtures, or the
  README's dev logins. Record each one in the profile's `accounts` (STACK.md) with where it signs in, its user,
  password and role. A test pass and the person then sign in with them. These are committed dev values, like
  `.env.example`, not secrets. Never add an account the repository does not seed.

### 2. Choose and write

Run `flow stack mocks recipes --json` for the recipes on this machine: for each one, what it stands for, the
ports it listens on (Mailpit takes the app's mail on 1025 inside Docker, not on its own `{port}`), the `env` it
gives the app by default, its settings, and what each placeholder means. That is all you need to know about a
recipe; there is no need to read flow's code. Then write:
- `repo.json` (with `"remote"`), `stack/stack.json`, `stack/compose.yml`, and any overlay, seed or line-settings
  files, as before. A local setting the slots need that the repository does not commit (point at a provider's
  sandbox, turn on verbose errors) becomes an overlay.
- When the repository's Dockerfile has a development stage before its production one, name it with the image's
  `target` rather than overriding the command. When the Dockerfile cannot build the app for the slots (none, too
  old), write one in the stack folder and name it `{stack}/Dockerfile` in `images` (never an absolute path: the
  private folder syncs to other machines).
- A slot has one web port. When the repository has several web apps (a monorepo, a front end and an admin), list
  them in `web_apps` (STACK.md, "Several web apps"), the main one first, and publish none of them on the web port:
  flow runs the router that serves the main app at `slot<N>.localhost` and the others at `<app>.slot<N>.localhost`,
  and the app shows a tab for each. Give each one a `health` entry (`"app": "<name>"` for the others), and say in
  `agent_notes` that `flow stack url --app <name>` gives an app's URL. Never write a router of your own.
- When the dev setup runs a tool with a page of its own, people open it while they try the app: a database admin, a
  queue or job dashboard, an object storage console, a workflow engine's UI. Run it in the slots as the dev setup
  does, and mark it as a page in `pages` (STACK.md, "Pages") with a plain name a person would say, never the tool's
  or the service's name: `{"name": "Database admin", "service": "adminer", "port": 8080}`, where `port` is the one
  it listens on inside Docker, plus `"path": "/jobs"` when its page is not at its root. Publish no port for it in
  the compose file: flow publishes it per slot. A tool that runs as a mock (an object storage emulator) is
  `{"name": "Storage console", "service": "<mock name>"}`, with no port. A mail catcher needs no entry: as a mock
  with `inspect` it is the Mail inbox already, and so are the other web apps. The app shows each page as a named tab
  beside the app, with no address.
- An app with nothing to show at `/` (a JSON API, a Swagger UI at `/api`) gets `"home": "<path>"`, the page the
  app's browser pane opens first (a list endpoint, the API explorer). Keep `url` the bare origin: agents and
  sibling repositories build their paths on it.
- `kind` says what the software is, so the app's Try it opens what fits it: `web` (it has a UI or an API people
  open in a browser: the browser pane), `cli` (a command-line program: a terminal in the worktree), `service` (a
  long-running process with no UI of its own, such as a worker or an API nobody browses: its log, and a way to send
  it input), `agent` (an AI agent or bot: the same), or `job` (a script or a Kubernetes job that runs and ends: its
  output, and the mock cluster's resources). Leave it out for a web app. Give a non-web kind `try_commands`: a few
  one-line commands worth trying it with in the slot, from its README or `--help` (`./bin/acme --help`,
  `curl -s $FLOW_URL/health`), shown as suggestions beside the terminal.
- A dev server or watcher that writes build output (air's `tmp/`, a `dist/`, a cache) writes it outside the
  mounted worktree, so the checkout stays as the user left it.
- A worker with no port of its own gets a health entry that shows it did its job (a row it writes, a queue it
  drains), not only that its container runs.
- `data`: one entry per store, in the order the app depends on them (the main database first). Give
  every store `"baseline": "empty"` for now, a `volume` store for uploads too (without it the first start stops
  for want of a baseline), unless the user already said where data comes from; the app's own migrations and
  seeds fill an empty database. A store whose rows the app cannot recreate (a cache can always start empty) is
  worth a question at the end.
- `mocks`: one entry per outside dependency that needs one, with `env` in the app's own variable names, `to`
  naming the services that read them, and `from` saying where it came from. The repository's own stand-in comes
  first; a recipe only fills a gap.
  - For a third-party HTTP API, find its OpenAPI spec (in the repository, in its SDK's package, or the provider's
    published one; convert YAML to JSON) and save it under `mocks/<name>/openapi.json`. Without a spec, write
    `mocks/<name>/routes.json` from the calls the code makes: each method and path it calls, with a realistic
    success body in the shape the code reads.
  - For webhooks the app sends, an `http` mock with no routes receives them.
  - For AWS resources the repository creates with its own LocalStack init scripts (a compose file that mounts
    them into `/etc/localstack/init/ready.d`: topics, subscriptions, secrets, SES identities), name those scripts
    in the `localstack` mock's `init`, and the mock runs them at every start. Never write a job of your own for it.
  - For webhooks the app receives, note in `agent_notes` how to send one (the route, its signature header, and
    where the signing secret is configured), so the test pass can.
- `agent_notes`: what an agent testing in the slot needs about each mock: how to sign in through the identity
  provider, where emails land (`flow stack mocks --json`), how to create a bucket or a cluster object
  (`docker exec <slot container> kubectl ...`, `aws --endpoint-url ...`).

### 3. Prove it

1. `flow doctor --offline`; fix what it reports about the profile.
2. Start a throwaway slot in this checkout: `flow stack up --no-wait` (it picks a free slot).
3. Wait with `flow stack health --wait` (not a loop of your own) until it passes: every `health` entry, and every
   service up and healthy. It stops early when, with everything else up, the app keeps giving the same error
   answer or a service keeps crashing, so a broken path or a crash loop shows in two minutes, not at the timeout.
   Read `flow stack logs` while it waits. The web answering is not enough. Give each worker or consumer a `health`
   entry with a command that proves it reached what it needs (`celery -A <app> inspect ping`, a queue client's ping), and give a broker or
   database without one a compose `healthcheck` that checks its port, not only its process. When it fails, read
   the error, fix the profile (a missing variable, a wrong port, a service that needs another first, a migration
   command), and start again (`flow stack reset` when the data must start over, `flow stack down` then `up` for a new compose file).
   Mark the failed step with `--failed` in the app, and report the fix as its own step. This slot is yours: the
   guard lets this session reset and stop it and run commands in its containers (`docker exec
   flow-<stack>-slot<N>-<service>-1 ...`).
4. `flow stack mocks --json`: every mock is running. Where you can, trigger one thing the app does with each
   (send a password-reset email, upload a file, `kubectl create` in the cluster mock's container) and check the
   mock received it.
5. In the app, leave the slot running: the app shows it once you end with `--ready`. In a terminal, stop it with
   `flow stack down` unless the user wants it running.

Stop fixing only for something only the user can give you: a secret the app refuses to start without, a private
registry login, a licence key. Then ask (step 4), saying what you tried.

### 4. Ask once

Ask, in **one** message, only what only the user knows. Offer an answer they can accept as it is for each, so
"go ahead" is always a complete reply:
- **Secrets and env files:** "Where is the env file the app runs with? (I started it with `.env.example`.)"
- **Baseline data:** "Where should each slot's starting data come from: your main checkout's running database
  (I'd snapshot it with `flow stack baseline refresh`), a dump file, or start empty, as now?"
- **Test login:** where the file with a test account's email and password is, when the app needs a sign-in.
- Anything else you could not settle by reading, such as a choice between two ways the app can run.

Skip any question whose answer you already have. If nothing is left, do not ask: finish.

When they answer, apply it (set `env_file`, `login_file`, the stores' `baseline` and `baseline.main_project`, run
`flow stack baseline refresh` or `import`), prove it again, and finish.

### 5. Finish

Say what you wrote (files and the key settings), the slot URL scheme, each data store and how it resets, each
mock and what it stands in for, each page the app shows beside it, and anything the user still has to do. Write each thing the user still has to do
into the profile's `left_for_you` too, one short sentence each in plain words ("Social sign-in needs real Google
keys in the env file"), so the app keeps showing it after this conversation; only what they can act on, never what
you did or what already works. In the app, end with `--ready`.

## Several repositories

When your prompt names more than one repository (the change spans them, or the user asked), set each one up in
turn and then wire them together (STACK.md, "Several repositories"):
- Each repository with an app of its own gets its own profile and slot, with port bases apart from each other.
- An app that calls another's: `"uses": [{"repo": "<other>", "env": {"<ITS_VAR>": "{api_docker}"}, "to": [...]}]`
  in its `stack.json`. Use `{api_docker}` for a container calling the other app, and `{api}` for a process on
  this Mac.
- A repository without its own app (a CLI or an SDK): no profile, and `"stack": {"use": "<other>", "env":
  {"<ITS_VAR>": "{api}"}}` in its `repo.json`.
- A sibling that is not running leaves its `uses` variables unset. Then the app should fail where it calls the
  sibling, never fall back to a public or production service (a demo API, a shared staging host): the test pass
  would write its data there.
- Prove them together: start the one others use first, then the rest, and check each one's health. When you
  start them by hand, pass the running sibling's slot as flow's group start would:
  `FLOW_STACK_USES='{"<other>": {"url": ..., "api": ..., "web_port": ..., "slot": ...}}' flow stack up --no-wait`,
  with the values from `flow stack --stack <other> ls --json`.
- Report steps per repository ("Reading acme-cli"), and ask your one question for all of them together.

## Setting up what one blocked test lacks (Let Flow set it up)

A test the pass could not finish (Your step) has its own chat in the app, and Flow is asked there to set up what the
test lacks by itself. Your prompt then says which mode you are in, the test, this change's slot, and the one folder
you may write (`unblock/<id>/` in the task folder). The profile rules above still say what a good setup is; what
changes is where it goes:
- **Planning** (every turn until the user says go ahead): read and look, start nothing. Say what is missing, what
  you would add or run for this change only, what you need from the user, and whether it can be done here at all.
  Another repository's service that cannot run here, or something only a real provider does, is said plainly, with
  what is possible instead (a stand-in from `recipes.md` that covers part of it, and what that leaves unchecked).
  Write the plan to `plan.json` there, as the prompt says.
- **Go ahead**: start what the test lacks beside this change's slot, never in the profile. Each container is named
  `flow-unblock-<card>-<what>` and labelled `flow.unblock=<card>`, so it is removed with the card; a cluster is kind
  or k3d named the same way, its kubeconfig in the folder; the app learns where things are through `flow stack env
  set` and `flow stack restart`. Never the user's own machine config, production, anything shared, or a secret you
  were not given. Write `setup.json` when you finish.
- **Keeping it for the repository**: when every change's tests would need it, write the profile as it would be with
  it under `unblock/<id>/profile/` (the stack folder's own paths, `stack.json` in full), and say so in `remember`. The
  user confirms it in the app; you never write the stack folder in this mode.
