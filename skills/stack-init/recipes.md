# Mock recipes: what stands in for what

Used by stack-init (writing a profile) and by implement-plan's test mode (adding a mock a scenario needs).
`flow stack mocks recipes --json` lists what this flow has, with each recipe's ports, env defaults, settings,
placeholders and `limits` (what it does not do that apps commonly expect); STACK.md, "Mocks", defines the fields. Each mock answers at `{url}` (`http://<name>.localhost:<port>`)
from the app's containers and from the browser alike.

Use a recipe only for what the repository's own dev setup does not run. When its dev compose (or devcontainer,
Tiltfile, Makefile, README) already runs a stand-in, such as MailHog, Mailpit, smtp4dev, LocalStack or a fake
identity provider, run that one instead, with its image and settings (SKILL.md, "Reuse the repository's own dev
services").

## How to recognise a dependency

| The code or config has | It needs | Recipe | Give the app (in its own variable names) |
|---|---|---|---|
| `nodemailer`, `smtplib`, `ActionMailer` SMTP, `net/smtp`, `SMTP_HOST`/`MAIL_HOST`, SendGrid/Postmark/SES used through SMTP | an SMTP server | `mailpit` | host `{name}`, port `1025`, no TLS, any username and password |
| an email API SDK (`@sendgrid/mail`, `postmark`, `resend`, `@aws-sdk/client-ses`) | that provider's HTTP API | `http` from its OpenAPI spec (SES: `localstack`) | the SDK's base URL setting, pointed at `{url}` |
| `@aws-sdk/*`, `aws-sdk`, `boto3`, `aws-sdk-go`, `AWS_REGION`, `S3_BUCKET`, `SQS_QUEUE_URL` | AWS | `localstack`, with `services` set to the ones it uses (`s3,sqs`) | `AWS_ENDPOINT_URL` (recent SDKs read it), or each client's endpoint setting; test keys; path-style S3 where the SDK has the option |
| `@kubernetes/client-node`, `client-go`, `kubernetes` (Python), `fabric8`, `KUBECONFIG`, an operator or controller, Helm charts the app applies | a Kubernetes cluster | `k3s` | `KUBECONFIG=/flow-mocks/<name>/kubeconfig` (mounted for you); in-cluster config does not apply |
| `openid-client`, `passport-openidconnect`, `next-auth` with an OIDC provider, `authlib`, `omniauth_openid_connect`, `OIDC_ISSUER`, `AUTH0_DOMAIN`, Okta, Keycloak, Google sign-in | an OpenID Connect provider | `oidc` | issuer `{url}/default`, any client id and secret (`flow`/`flow`); the redirect URI is the slot's own |
| SAML (`passport-saml`, `python3-saml`, `ruby-saml`) | a SAML identity provider | your own `service`, for example `kristophjunge/test-saml-idp`, with its port set to `{port}` | its metadata URL at `{url}` |
| `stripe`, `twilio`, `@slack/web-api`, `octokit`, any SDK or `*_API_URL`/`*_BASE_URL` of a third-party API | that API | `http`, from the provider's OpenAPI spec (Stripe, Twilio, GitHub, Slack publish one) or routes from the calls the code makes | the SDK's base URL or host setting, pointed at `{url}` (keep the path prefix the SDK adds) |
| the app sends webhooks or callbacks (`WEBHOOK_URL`, `CALLBACK_URL`) | somewhere to receive them | `http` with no routes (answers 200 to everything) | the webhook URL setting, `{url}/<any path>` |
| GCP (`@google-cloud/*`), Azure (`@azure/*`) | that cloud | your own `service`: the emulator (`gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators` for Pub/Sub and Datastore, `fsouza/fake-gcs-server`, `mcr.microsoft.com/azure-storage/azurite`) | the emulator's host variable (`PUBSUB_EMULATOR_HOST`, `STORAGE_EMULATOR_HOST`, an Azurite connection string) |
| S3 only, and LocalStack is too heavy for the machine | object storage | your own `service`: `minio/minio` with `server /data --address :{port}` | the S3 endpoint `{url}`, path-style |

Not a mock: a database, queue, cache or search engine the repository's own dev compose already runs. Put that in
the profile's compose file (and in `data` when it holds state).

Not a recipe: a stand-in the repository's own dev setup already runs. A mail catcher it runs is an own `service`
with its image, its inbox published on `{port}` (`"ports": ["127.0.0.1:{port}:8025"]` for MailHog, whose inbox
listens on 8025), and `"inspect": {"mail": "mailhog"}` (or `"mailpit"`), so `flow stack mocks` lists each email
and links the inbox.

## Tools with a page

A tool the dev setup runs that people open in a browser is not a mock: it runs in the slots as the dev setup runs it,
and the profile marks it as a page (STACK.md, "Pages") so the app shows it as a named tab beside the app. Name it in
plain words for what it is to the person, not for the tool:

| The dev setup runs | Its entry in `pages` |
|---|---|
| a database admin (Adminer, pgAdmin, phpMyAdmin, Mongo Express, a Redis browser) | `{"name": "Database admin", "service": "<its service>", "port": <its port inside Docker>}` |
| a queue or job dashboard (a background-job library's web UI, a message broker's management page) | `{"name": "Job dashboard", "service": "<its service>", "port": <port>, "path": "<its path, such as /jobs>"}` |
| an object storage console (MinIO's console, an emulator's web UI) | `{"name": "Storage console", "service": "<its service, or the mock's name>", "port": <port>}` |
| a workflow or scheduler engine's UI | `{"name": "Workflows", "service": "<its service>", "port": <port>}` |
| a mail catcher | nothing: as a mock with `inspect` (or the `mailpit` recipe) it is the Mail inbox already |

A page on a mock names the mock as its `service` and has no `port` (the mock's own address is the page). Publish no
port for a page's service in the compose file; flow publishes it per slot on 127.0.0.1. For example, a shop whose dev
compose runs `db-admin` on 8080 and a job queue's dashboard at `/queues` on the `worker` service's 9181:

```json
"pages": [
  {"name": "Database admin", "service": "db-admin", "port": 8080},
  {"name": "Job dashboard", "service": "worker", "port": 9181, "path": "/queues"}
]
```

## Notes per recipe

- **mailpit**: `flow stack mocks --json` lists each email with `view`, a page that shows it, to open in the browser
  and screenshot as evidence (Looks, Outputs).
- **localstack**: resources start empty in every slot (a reset starts a new LocalStack). Name the buckets and
  queues the app expects in the mock's `buckets` and `queues` (`"buckets": "uploads", "queues": "jobs,events.fifo"`):
  LocalStack makes them at every start and is healthy only once they exist, so the app can wait for it with
  `depends_on: {<name>: {condition: service_healthy}}`. What the repository makes with its own init scripts
  (topics and their subscriptions, secrets, SES identities, tables) goes in `init`, the scripts' paths in the
  worktree (`"init": ".aws/localstack.sh"`): they run after the buckets and queues, with `awslocal` and the
  scripts' own `--region`, and one that fails keeps the mock unhealthy. A polling consumer's `ReceiveMessage`
  calls show in `flow stack mocks` as one line with how many times. An app on the AWS SDK for JavaScript v2 (`aws-sdk`) ignores
  `AWS_ENDPOINT_URL`: give its services `NODE_OPTIONS=--require /flow-mocks/<name>/aws-sdk-v2.js` (mounted for
  you) rather than patching the code. The pinned image runs without an account; a newer `localstack/localstack`
  may need `LOCALSTACK_AUTH_TOKEN`. Queue URLs are path-style
  (`http://<name>.localhost:<port>/queue/...`), so the same URL works from the app's containers and from this Mac.
- **k3s**: needs a privileged container and about 512 MB. The kubeconfig for this Mac is
  `~/.cache/flow/stack/<stack>/slot<N>/mocks/<name>/kubeconfig.host`. Agents change the cluster with
  `docker exec <slot>-<name>-1 kubectl --kubeconfig /output/kubeconfig.yaml apply -f -` (flow's guard blocks
  `kubectl apply` from the host). `flow stack mocks` lists every object the app made, custom resources included, and
  leaves out what k3s applies itself at boot.
- **oidc**: the login page takes any username and lets you set the token's claims, so a test can sign in as an
  admin and as a member. `flow stack mocks` lists each authorize, token and userinfo call (never their bodies). It
  does the authorization-code flow (with or without PKCE) and the implicit flow (`response_type=id_token`,
  express-openid-connect's default, as in Auth0's Express samples), so neither needs a change to the app; only the
  hybrid flow (`code id_token`) is missing. Sign-out is `{url}/{issuer}/endsession`, and an Auth0 SDK's own logout
  (`/v2/logout`) sends the browser back to its `returnTo`.
- **http**: `mocks/<name>/routes.json` is a list of `{"method", "path", "status", "body", "headers"}`; `{param}` and
  `*` match one segment. While the slot runs, `curl -X POST {url}/__flow/routes -d '<route JSON>'` adds a route
  that wins over the rest (a declined card, a 500), so a scenario can test the app's handling of a provider error.
  `flow stack mocks --json` lists every request with its body, so a test can check what the app sent.

## Adding one during a test pass

```sh
flow stack mocks add <recipe> --name <name> [--to svc,svc] [key=value ...] [env.VAR=value ...] \
  --why "<what the scenario needs it for>" --scenario <id>
```

For example `flow stack mocks add http --name stripe openapi=<spec.json> env.STRIPE_API_BASE={url} --why "T4 charges
a card" --scenario T4`. It goes into the profile for every later run, starts in the running slot (recreating the
`to` services so they read its variables; the data is kept), and is recorded as a decision on the card.
