"""Mocks for `flow stack`: compose services that stand in for what an app depends on but cannot run locally.

A stack profile's `mocks` (see STACK.md) lists them, each from a recipe here or as a compose service of its own.
flow adds them to every slot of the stack in a generated compose file, gives the app's services the variables that
point at them, and `flow stack mocks` shows what each one received (emails, AWS calls, Kubernetes objects, HTTP
requests), so a test pass keeps it as evidence.

Every mock listens on the same port inside and outside Docker (`port_base + slot`, published on 127.0.0.1 only) and
answers to `<name>.localhost` in the compose network, so one URL works from the app's containers and from the browser
on this Mac, which resolves `*.localhost` to itself. That matters for an identity provider, whose issuer URL must be
the same for the browser and the backend.

This module knows nothing of slots' lifecycle: lib/flowstack.py calls `read`, `wiring`, `inspect` and `clear`.
"""
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

LIB = Path(__file__).resolve().parent


class MockError(Exception):
    pass


# --------------------------------------------------------------------------------------- recipes


class Recipe:
    name = None
    subject = "dependency"   # what it stands in for, in a few words: "How to test ... without the real <subject>"
    stands_for = ""
    image = None
    settings = {}          # recipe settings the profile may give, with what they mean
    received = ""          # what `flow stack mocks` lists for it
    env = {}               # what the app's services get
    # What the mock listens on: [{"port", "protocol", "for"}]. `{port}` is the slot's own port (port_base + slot),
    # the same inside Docker (at {name}) and on this Mac (at {host}); a plain number is inside Docker only.
    ports = [{"port": "{port}", "protocol": "http", "for": "the mock's API"}]
    limits = ""            # what it does not do that apps commonly expect, and the usual way round it

    def services(self, m, ctx):
        """{compose service name: definition} for this mock; the first is the mock itself."""
        raise NotImplementedError

    def mounts(self, m, ctx):
        """(host path, container path) mounted read-only in the services that get the mock's variables."""
        return []

    def prepare(self, m, ctx):
        """Writes the files the mock's services read into the slot's folder for it (ctx["state"]), when the slot's
        wiring is written. `services` itself writes nothing: it also runs only to learn the service names."""

    def inspect(self, m, ctx, stack):
        return {"received": []}

    def clear(self, m, ctx, stack):
        mark_cleared(ctx)

    def describe(self):
        return dict({"recipe": self.name, "stands_for": self.stands_for, "image": self.image, "ports": self.ports,
                     "env": self.env, "settings": self.settings, "shows": self.received},
                    **({"limits": self.limits} if self.limits else {}))


PLACEHOLDERS = {
    "{name}": "the mock's name, also its hostname inside Docker",
    "{port}": "the mock's port in this slot: its port_base (default web_port_base + 10 per place in the list) + "
              "the slot number; the same inside Docker and on this Mac",
    "{host}": "<name>.localhost, its hostname on this Mac (inside Docker too, through a network alias)",
    "{url}": "http://<name>.localhost:<port>, which works from the app's containers and from the browser",
    "{slot}": "the slot number",
    "{dir}": "mocks/<name>/ in the stack folder (its spec, routes and other files)",
    "{state}": "the slot's own folder for the mock (the k3s kubeconfigs)",
    "{issuer}": "the oidc recipe's issuer path (default `default`)",
}


RECIPES = {}


def recipe(cls):
    RECIPES[cls.name] = cls()
    return cls


ALIASES = {"mail": "mailpit", "smtp": "mailpit", "aws": "localstack", "kubernetes": "k3s", "k8s": "k3s", "k3d": "k3s",
           "kind": "k3s", "oauth": "oidc", "oauth2": "oidc", "openapi": "http", "webhook": "http", "webhooks": "http"}


def find_recipe(name):
    r = RECIPES.get(ALIASES.get(name, name))
    if not r:
        raise MockError("no mock recipe %r; flow has %s" % (name, ", ".join(sorted(RECIPES))))
    return r


@recipe
class Mailpit(Recipe):
    name = "mailpit"
    subject = "email provider"
    stands_for = "an SMTP server: every email the app sends is caught, and none leaves this machine"
    image = "axllent/mailpit:v1.21.8"
    env = {"SMTP_HOST": "{name}", "SMTP_PORT": "1025"}
    ports = [{"port": 1025, "protocol": "smtp", "for": "the app's mail, plain SMTP with no TLS and any login"},
             {"port": "{port}", "protocol": "http", "for": "the inbox page and its API"}]
    received = "every email: from, to, subject, a snippet, and `view`, a page showing it to open and screenshot"

    def services(self, m, ctx):
        return {m["name"]: {
            "image": m.get("image") or self.image,
            "environment": {"MP_UI_BIND_ADDR": "0.0.0.0:{port}", "MP_SMTP_BIND_ADDR": "0.0.0.0:1025",
                            "MP_SMTP_AUTH_ACCEPT_ANY": "1", "MP_SMTP_AUTH_ALLOW_INSECURE": "1",
                            "MP_MAX_MESSAGES": "2000"}}}

    def inspect(self, m, ctx, stack):
        return {"received": mailpit_emails(ctx), "inbox": ctx["url"]}

    def clear(self, m, ctx, stack):
        fetch_json("http://127.0.0.1:%d/api/v1/messages" % ctx["port"], method="DELETE")


def mailpit_emails(ctx):
    data = fetch_json("http://127.0.0.1:%d/api/v1/messages?limit=200" % ctx["port"])
    items = []
    for msg in (data or {}).get("messages") or []:
        who = lambda a: (a or {}).get("Address") or ""
        items.append({"id": msg.get("ID"), "at": msg.get("Created"), "from": who(msg.get("From")),
                      "to": [who(t) for t in msg.get("To") or []], "subject": msg.get("Subject"),
                      "snippet": msg.get("Snippet"), "view": "%s/view/%s.html" % (ctx["url"], msg.get("ID"))})
    return items


def mailhog_emails(ctx):
    """MailHog's inbox, as a repository's own dev compose runs it (Acme's `smtp-server`). MailHog has no page per
    email, so an email has no `view`; the inbox is the page to open."""
    from email.header import decode_header, make_header
    data = fetch_json("http://127.0.0.1:%d/api/v2/messages?limit=200" % ctx["port"])
    items = []
    for msg in (data or {}).get("items") or []:
        who = lambda a: "%s@%s" % (a.get("Mailbox"), a.get("Domain")) if isinstance(a, dict) and a.get("Mailbox") else ""
        subject = (((msg.get("Content") or {}).get("Headers") or {}).get("Subject") or [""])[0]
        try:
            subject = str(make_header(decode_header(subject)))
        except (ValueError, LookupError):
            pass
        items.append({"id": msg.get("ID"), "at": msg.get("Created"), "from": who(msg.get("From")),
                      "to": [who(t) for t in msg.get("To") or []], "subject": subject})
    return items


# The mail catchers flow can read, for a repository's own catcher run as an own service (`inspect: {"mail": ...}`):
# how to list its emails, and how to empty it.
MAIL_READERS = {"mailpit": mailpit_emails, "mailhog": mailhog_emails}
MAIL_CLEAR = {"mailpit": "/api/v1/messages", "mailhog": "/api/v1/messages"}


@recipe
class LocalStack(Recipe):
    name = "localstack"
    subject = "AWS"
    stands_for = "AWS (S3, SQS, SNS, DynamoDB, Lambda, Secrets Manager, ...) with test credentials"
    image = "localstack/localstack:3.8"
    settings = {"services": "AWS services to start, comma-separated (default: all, started on first use)",
                "buckets": "S3 buckets to create at every start, comma-separated (each slot's LocalStack starts empty)",
                "queues": "SQS queues to create at every start, comma-separated (`name.fifo` for a FIFO queue)",
                "init": "the repository's own LocalStack init scripts (paths in the worktree, such as "
                        "`.aws/localstack.sh`), run in order at every start after the buckets and queues, for what "
                        "they cannot say: SNS topics and subscriptions, secrets, SES identities, DynamoDB tables"}
    env = {"AWS_ENDPOINT_URL": "{url}", "AWS_ACCESS_KEY_ID": "test", "AWS_SECRET_ACCESS_KEY": "test",
           "AWS_REGION": "us-east-1", "AWS_DEFAULT_REGION": "us-east-1"}
    received = "every AWS call: service, operation and status (a call repeated back to back, such as a queue " \
               "consumer's polling, once with its count)"
    ports = [{"port": "{port}", "protocol": "http", "for": "every AWS service's API at one endpoint, with "
                                                            "path-style S3 and SQS URLs"}]
    limits = ("SDKs that do not read AWS_ENDPOINT_URL (the JavaScript SDK v2, `aws-sdk`; boto3 before 1.28) need "
              "the endpoint set: for `aws-sdk`, NODE_OPTIONS=\"--require /flow-mocks/{name}/aws-sdk-v2.js\" in the "
              "services that get the mock points every client at it, path-style. The mock is healthy once its "
              "buckets and queues exist and its `init` scripts succeeded; a script that fails keeps it unhealthy.")
    INIT = "/flow-init"

    @staticmethod
    def names(value):
        return [n.strip() for n in (value if isinstance(value, list) else str(value or "").split(",")) if n.strip()]

    def init_scripts(self, m):
        """[(worktree path, where the mock sees it)] for the `init` setting, in order."""
        out = []
        for i, p in enumerate(self.names(m.get("init"))):
            rel = p[2:] if p.startswith("./") else p
            if rel.startswith("/") or ".." in Path(rel).parts:
                raise MockError("%s: init %r is not a path inside the repository" % (m["name"], p))
            out.append((rel, "%s/%d-%s" % (self.INIT, i, Path(rel).name)))
        return out

    def services(self, m, ctx):
        # Path-style queue URLs (http://<name>.localhost:<port>/queue/...): the default puts the region in the
        # hostname (sqs.us-east-1.<name>.localhost), which the browser resolves but the app's containers do not.
        env = {"GATEWAY_LISTEN": "0.0.0.0:{port}", "LOCALSTACK_HOST": "{host}:{port}", "SQS_ENDPOINT_STRATEGY": "path"}
        if m.get("services"):
            env["SERVICES"] = m["services"]
        # The repository's init scripts come from the slot's own worktree, as its compose would mount them.
        volumes = ["{state}/ready.d:/etc/localstack/init/ready.d:ro"] + [
            "${FLOW_ROOT}/%s:%s:ro" % (src, dst)
            for src, dst in self.init_scripts(m)]
        return {m["name"]: {"image": m.get("image") or self.image, "environment": env, "volumes": volumes,
                            "healthcheck": {"test": ["CMD", "test", "-f", "/tmp/flow-ready"], "interval": "2s",
                                            "timeout": "2s", "retries": 90, "start_period": "60s"}}}

    def prepare(self, m, ctx):
        # The buckets, queues and init scripts the app expects, run by LocalStack's own ready hook at every start;
        # the marker it leaves last is the healthcheck, so the slot is ready only once they all exist.
        import shlex
        lines = ["#!/bin/sh", "rm -f /tmp/flow-ready"]
        lines += ["awslocal s3 mb s3://%s >/dev/null" % shlex.quote(b) for b in self.names(m.get("buckets"))]
        lines += ["awslocal sqs create-queue --queue-name %s%s >/dev/null" % (
            shlex.quote(q), " --attributes FifoQueue=true" if q.endswith(".fifo") else "")
            for q in self.names(m.get("queues"))]
        lines += ["bash %s || { echo \"flow: the init script %s failed\" >&2; exit 1; }" % (
            shlex.quote(dst), src.replace('"', "")) for src, dst in self.init_scripts(m)]
        hook = Path(ctx["state"]) / "ready.d"
        hook.mkdir(parents=True, exist_ok=True)
        (hook / "flow-resources.sh").write_text("\n".join(lines + ["touch /tmp/flow-ready", ""]))
        (hook / "flow-resources.sh").chmod(0o755)

    def mounts(self, m, ctx):
        # For apps on the AWS SDK for JavaScript v2, which ignores AWS_ENDPOINT_URL (limits).
        return [(LIB / "flowmock-aws-sdk-v2.js", "/flow-mocks/%s/aws-sdk-v2.js" % m["name"])]

    def inspect(self, m, ctx, stack):
        items = []
        for line in logs(stack, m["name"], ctx):
            hit = re.search(r"AWS ([\w-]+)\.(\w+) => (\d+)", line)
            if not hit:
                continue
            item = {"at": line.split()[0] if line.split() else None, "service": hit.group(1),
                    "operation": hit.group(2), "status": int(hit.group(3))}
            last = items[-1] if items else None
            # A queue consumer's polling (ReceiveMessage every few seconds) would bury the calls that matter: a call
            # repeated back to back is one item, with how many times and when it was last made.
            if last and all(last[k] == item[k] for k in ("service", "operation", "status")):
                last["times"] = last.get("times", 1) + 1
                last["last_at"] = item["at"]
            else:
                items.append(item)
        return {"received": items}


@recipe
class K3s(Recipe):
    name = "k3s"
    subject = "Kubernetes cluster"
    stands_for = "a Kubernetes cluster: k3s in Docker, as k3d runs it, with a kubeconfig handed to the app"
    image = "rancher/k3s:v1.30.6-k3s1"
    env = {"KUBECONFIG": "/flow-mocks/{name}/kubeconfig"}
    ports = [{"port": "{port}", "protocol": "https", "for": "the Kubernetes API; the kubeconfig the app gets points "
                                                            "at https://{name}:{port}, and {state}/kubeconfig.host at "
                                                            "https://127.0.0.1:{port} for this Mac"}]
    received = "every object in the cluster outside its system namespaces: kind, namespace, name, when created"
    SKIP_KINDS = {"Event", "Endpoints", "EndpointSlice", "ControllerRevision", "Lease"}
    SYSTEM = {"kube-system", "kube-public", "kube-node-lease"}

    def services(self, m, ctx):
        # The sidecar rewrites k3s's kubeconfig twice: for the app's containers (the mock's service name) and for
        # this Mac (127.0.0.1). It starts first and removes the last run's, so nobody reads a stale one.
        sidecar = ("rm -f /output/kubeconfig.yaml /output/kubeconfig /output/kubeconfig.host; "
                   "while [ ! -s /output/kubeconfig.yaml ]; do sleep 1; done; sleep 1; "
                   "sed 's#https://127.0.0.1:[0-9]*#https://{name}:{port}#' /output/kubeconfig.yaml > /output/kubeconfig; "
                   "sed 's#https://127.0.0.1:[0-9]*#https://127.0.0.1:{port}#' /output/kubeconfig.yaml "
                   "> /output/kubeconfig.host; tail -f /dev/null")
        return {
            m["name"]: {"image": m.get("image") or self.image, "privileged": True, "tmpfs": ["/run", "/var/run"],
                        "command": ["server", "--disable=traefik", "--disable=metrics-server",
                                    "--https-listen-port={port}", "--tls-san={name}", "--tls-san={host}",
                                    "--tls-san=127.0.0.1", "--write-kubeconfig=/output/kubeconfig.yaml",
                                    "--write-kubeconfig-mode=644"],
                        "volumes": ["{state}:/output"], "depends_on": ["%s-kubeconfig" % m["name"]]},
            "%s-kubeconfig" % m["name"]: {"image": "alpine:3.20", "volumes": ["{state}:/output"],
                                          "command": ["sh", "-c", sidecar]}}

    def mounts(self, m, ctx):
        return [(ctx["state"], "/flow-mocks/%s" % m["name"])]

    def kubectl(self, stack, m, *args):
        return stack.compose("exec", "-T", m["name"], "kubectl", "--kubeconfig", "/output/kubeconfig.yaml", *args,
                             check=False)

    def inspect(self, m, ctx, stack):
        r = self.kubectl(stack, m, "api-resources", "--verbs=list", "-o", "name")
        kinds = [k for k in (r.stdout or "").split() if k.split(".")[0] not in
                 {"events", "endpoints", "endpointslices", "controllerrevisions", "leases", "componentstatuses"}]
        if r.returncode != 0 or not kinds:
            return {"received": [], "note": "the cluster is not answering yet", "kubeconfig": str(
                Path(ctx["state"]) / "kubeconfig.host")}
        r = self.kubectl(stack, m, "get", ",".join(kinds), "-A", "-o", "json", "--ignore-not-found")
        try:
            objects = json.loads(r.stdout or "{}").get("items") or []
        except ValueError:
            objects = []
        items = []
        for o in objects:
            meta = o.get("metadata") or {}
            ns = meta.get("namespace")
            if o.get("kind") in self.SKIP_KINDS or ns in self.SYSTEM or meta.get("name") in self.SYSTEM:
                continue
            if ns is None and o.get("kind") not in ("Namespace", "CustomResourceDefinition", "ClusterRole",
                                                     "ClusterRoleBinding", "PersistentVolume"):
                continue
            if (o.get("kind"), meta.get("name")) in {("Namespace", "default"), ("Service", "kubernetes"),
                                                     ("ServiceAccount", "default"), ("ConfigMap", "kube-root-ca.crt")}:
                continue
            if o.get("kind", "").startswith("Cluster") and meta.get("name", "").startswith("system:"):
                continue
            # What k3s itself applies at boot: Kubernetes' default roles, and k3s's own CRDs and addons.
            if set(meta.get("labels") or {}) & {"kubernetes.io/bootstrapping", "objectset.rio.cattle.io/hash"}:
                continue
            items.append({"kind": o.get("kind"), "namespace": ns, "name": meta.get("name"),
                          "at": meta.get("creationTimestamp")})
        return {"received": items, "kubeconfig": str(Path(ctx["state"]) / "kubeconfig.host")}


@recipe
class Oidc(Recipe):
    name = "oidc"
    subject = "identity provider"
    stands_for = "an OpenID Connect / OAuth 2 provider (mock-oauth2-server): any username signs in, with any claims"
    image = "ghcr.io/navikt/mock-oauth2-server:2.1.10"
    # flowmock-oidc-shim.py runs in front of it, on the mock's port: the implicit flow and Auth0's logout.
    shim_image = "python:3.12-alpine"
    settings = {"issuer": "the issuer's path (default `default`)"}
    env = {"OIDC_ISSUER_URL": "{url}/{issuer}", "OIDC_CLIENT_ID": "flow", "OIDC_CLIENT_SECRET": "flow"}
    received = "the issuer and its discovery URL, and each authorize, token and userinfo call"
    limits = ("no hybrid flow (response_type `code id_token`). The implicit flow (`id_token`, `id_token token`, "
              "express-openid-connect's default) works, through a shim that runs the code flow behind it. Sign-out "
              "is {url}/{issuer}/endsession; Auth0's own logout (/v2/logout) sends the browser to its returnTo.")
    ports = [{"port": "{port}", "protocol": "http", "for": "the provider: {url}/{issuer}/.well-known/"
                                                           "openid-configuration, and its login page"}]
    PROVIDER_PORT = 8080

    def services(self, m, ctx):
        provider = "%s-provider" % m["name"]
        return {
            m["name"]: {"image": self.shim_image, "depends_on": [provider],
                        "environment": {"PORT": "{port}", "UPSTREAM": "http://%s:%d" % (provider, self.PROVIDER_PORT)},
                        "volumes": ["%s:/flow/flowmock-oidc-shim.py:ro" % (LIB / "flowmock-oidc-shim.py")],
                        "command": ["python3", "-u", "/flow/flowmock-oidc-shim.py"]},
            provider: {"image": m.get("image") or self.image,
                       "environment": {"SERVER_PORT": str(self.PROVIDER_PORT), "LOG_LEVEL": "DEBUG",
                                       "JSON_CONFIG": json.dumps({"interactiveLogin": True})}}}

    def inspect(self, m, ctx, stack):
        issuer = "%s/%s" % (ctx["url"], m.get("issuer") or "default")
        # At DEBUG it logs each call as "handle <kind> request OAuth2HttpRequest(... originalUrl=<url>, body=...)",
        # the body on later lines. Only the kind and the URL are kept: the body holds client secrets and codes.
        items, lines = [], logs(stack, "%s-provider" % m["name"], ctx)
        for i, line in enumerate(lines):
            hit = re.search(r"OAuth2HttpRequestHandler - (?:handle ([\w ]+?) request|returning ([\w -]+?) for "
                            r"url=(\S+))", line)
            if not hit:
                continue
            url = hit.group(3)
            for j, later in enumerate(lines[i:i + 60] if not url else ()):
                if j and " DEBUG " in later or j and " INFO " in later:
                    break
                found = re.search(r"originalUrl=([^,\s]+)", later)
                if found:
                    url = found.group(1)
                    break
            call = (hit.group(1) or hit.group(2)).strip()
            items.append({"at": line.split()[0], "call": "discovery" if "well-known" in call else call,
                          "url": (url or "").split("?")[0]})
        # What the shim answered itself (it logs "flow-oidc <call> <url>", never a code or token).
        for line in logs(stack, m["name"], ctx):
            hit = re.search(r"flow-oidc (implicit authorize|implicit token|logout) (\S+)", line)
            if hit:
                items.append({"at": line.split()[0], "call": hit.group(1), "url": hit.group(2)})
        items.sort(key=lambda item: item["at"] or "")
        return {"received": items, "issuer": issuer, "discovery": issuer + "/.well-known/openid-configuration"}


@recipe
class Http(Recipe):
    name = "http"
    subject = "third-party API"
    stands_for = ("a third-party HTTP API, from its OpenAPI spec or routes written from its docs; with neither, "
                  "a webhook receiver that answers 200")
    image = "python:3.12-alpine"
    settings = {"openapi": "a JSON OpenAPI 3 or Swagger 2 spec, in the stack folder",
                "routes": "a JSON list of routes, in the stack folder (default mocks/<name>/routes.json)",
                "default_status": "the status for a request no route matches"}
    received = "every request: method, path, query, headers (Authorization hidden), body, and the answer's status"
    ports = [{"port": "{port}", "protocol": "http", "for": "the API, at the spec's server path; /__flow/ for "
                                                           "requests and routes"}]

    def files(self, m, ctx):
        stack_dir = Path(ctx["dir"]).parent.parent
        found = {}
        for key, default in (("routes", "mocks/%s/routes.json" % m["name"]), ("openapi", None)):
            rel = m.get(key) or default
            if rel and (stack_dir / rel).is_file():
                found[key] = (stack_dir / rel).resolve()
            elif m.get(key):
                raise MockError("mock %s: %s %s is not in the stack folder" % (m["name"], key, m[key]))
        return found

    def services(self, m, ctx):
        files = self.files(m, ctx)
        env = {"PORT": "{port}", "NAME": "{name}"}
        volumes = ["%s:/flow/flowmockhttp.py:ro" % (LIB / "flowmockhttp.py")]
        for key, path in files.items():
            volumes.append("%s:/mock/%s.json:ro" % (path, key))
            env[key.upper()] = "/mock/%s.json" % key
        if m.get("default_status") is not None:
            env["DEFAULT_STATUS"] = str(m["default_status"])
        return {m["name"]: {"image": m.get("image") or self.image, "environment": env, "volumes": volumes,
                            "command": ["python3", "-u", "/flow/flowmockhttp.py"]}}

    def inspect(self, m, ctx, stack):
        return {"received": fetch_json("http://127.0.0.1:%d/__flow/requests" % ctx["port"]) or []}

    def clear(self, m, ctx, stack):
        fetch_json("http://127.0.0.1:%d/__flow/requests" % ctx["port"], method="DELETE")


class Own(Recipe):
    """A compose service the profile gives itself; `inspect` says how to see what it received."""
    name = "service"

    def services(self, m, ctx):
        return {m["name"]: dict(m["service"])}

    def inspect(self, m, ctx, stack):
        how = m.get("inspect") or {"logs": True}
        if how.get("mail"):
            return {"received": MAIL_READERS[how["mail"]](ctx)}
        if how.get("http"):
            data = fetch_json("http://127.0.0.1:%d%s" % (ctx["port"], how["http"]))
            return {"received": data if isinstance(data, list) else [data] if data else []}
        return {"received": [{"line": l} for l in logs(stack, m["name"], ctx)[-50:]]}

    def clear(self, m, ctx, stack):
        mail = (m.get("inspect") or {}).get("mail")
        if mail:
            fetch_json("http://127.0.0.1:%d%s" % (ctx["port"], MAIL_CLEAR[mail]), method="DELETE")
        else:
            mark_cleared(ctx)


OWN = Own()


# --------------------------------------------------------------------------------------- reading the profile

NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def read(raw, port_offset=0):
    """The profile's mocks, checked: each a dict with `name`, `recipe` (a recipe's name, or "service"), and its
    `port_base` worked out."""
    mocks = raw.get("mocks") or []
    if not isinstance(mocks, list):
        raise MockError("'mocks' is a list (see STACK.md)")
    found, names = [], set()
    for i, spec in enumerate(mocks):
        if not isinstance(spec, dict):
            raise MockError("mock %d is not an object" % (i + 1))
        m = dict(spec)
        name = m.get("name") or m.get("recipe")
        if not name or not NAME.match(str(name)):
            raise MockError("mock %d needs a 'name' of lowercase letters, digits and dashes" % (i + 1))
        if name in names:
            raise MockError("two mocks are named %r" % name)
        names.add(name)
        m["name"] = name
        if m.get("service") is not None:
            if not isinstance(m["service"], dict):
                raise MockError("mock %s: 'service' is a compose service definition" % name)
            m["recipe"] = "service"
            mail = (m.get("inspect") or {}).get("mail") if isinstance(m.get("inspect"), dict) else None
            if mail is not None and mail not in MAIL_READERS:
                raise MockError("mock %s: inspect mail is one of %s" % (name, ", ".join(sorted(MAIL_READERS))))
        elif m.get("recipe"):
            m["recipe"] = find_recipe(m["recipe"]).name
        else:
            raise MockError("mock %s needs a 'recipe' (%s) or its own 'service'" % (name, ", ".join(sorted(RECIPES))))
        if m.get("port_base") is not None:
            m["port_base"] = int(m["port_base"]) + int(port_offset)
        else:
            m["port_base"] = int(raw["web_port_base"]) + 10 * (i + 1)
        found.append(m)
    return found


def recipe_of(m):
    return OWN if m["recipe"] == "service" else RECIPES[m["recipe"]]


def context(m, stack_dir, slot, slot_cache):
    port = int(m["port_base"]) + int(slot)
    host = "%s.localhost" % m["name"]
    return {"name": m["name"], "port": port, "host": host, "url": "http://%s:%d" % (host, port), "slot": slot,
            "dir": str(Path(stack_dir) / "mocks" / m["name"]), "state": str(Path(slot_cache) / "mocks" / m["name"]),
            "issuer": m.get("issuer") or "default"}


FIELD = re.compile(r"\{(name|port|host|url|slot|dir|state|issuer)\}")


def fill(value, ctx):
    """Fills {name}, {port}, ... in every string of a JSON-like value; other braces (JSON in a variable) stay."""
    if isinstance(value, str):
        return FIELD.sub(lambda h: str(ctx[h.group(1)]), value)
    if isinstance(value, list):
        return [fill(v, ctx) for v in value]
    if isinstance(value, dict):
        return {k: fill(v, ctx) for k, v in value.items()}
    return value


def app_env(m, ctx):
    return fill(dict(recipe_of(m).env, **(m.get("env") or {})), ctx)


def wiring(mocks, stack_dir, slot, slot_cache, targets):
    """The compose services for the slot's mocks, and the variables and mounts they give the services that use them:
    `targets(mock)` names those services. Returns the compose file's content (a dict)."""
    services, own_names = {}, set()
    for m in mocks:
        ctx = context(m, stack_dir, slot, slot_cache)
        Path(ctx["state"]).mkdir(parents=True, exist_ok=True)
        r = recipe_of(m)
        r.prepare(m, ctx)
        own = fill(r.services(m, ctx), ctx)
        for i, (svc, d) in enumerate(own.items()):
            d = dict(d)
            d.setdefault("labels", {})
            if isinstance(d["labels"], dict):
                d["labels"]["flow.mock"] = m["name"]
            if i == 0:
                # Same port inside and out, and the <name>.localhost alias: one URL for containers and the browser.
                d.setdefault("ports", ["127.0.0.1:%d:%d" % (ctx["port"], ctx["port"])])
                d["networks"] = {n: {"aliases": [ctx["host"]]} for n in m.get("networks") or ["default"]}
            elif m.get("networks"):
                d["networks"] = list(m["networks"])
            services[svc] = d
            own_names.add(svc)
        env, mounts = app_env(m, ctx), r.mounts(m, ctx)
        for target in targets(m) if env or mounts else ():
            if target in own_names:
                continue
            s = services.setdefault(target, {})
            if env:
                s.setdefault("environment", {}).update(env)
            for src, dst in mounts:
                s.setdefault("volumes", []).append({"type": "bind", "source": str(src), "target": dst,
                                                    "read_only": True})
    return {"services": services}


def service_names(mocks):
    """The compose services the mocks add (a k3s mock adds its kubeconfig helper too)."""
    names = []
    for m in mocks:
        ctx = {"name": m["name"], "port": 0, "host": "", "url": "", "slot": 0, "dir": "", "state": "", "issuer": ""}
        try:
            names += list(recipe_of(m).services(m, ctx))
        except MockError:
            names.append(m["name"])
    return names


# --------------------------------------------------------------------------------------- what they received


def fetch_json(url, method="GET", body=None):
    """Answers JSON from a mock on this machine; tests replace it. None when it does not answer."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            text = r.read().decode(errors="replace")
    except (urllib.error.URLError, OSError, ValueError):
        return None
    try:
        return json.loads(text) if text.strip() else {}
    except ValueError:
        return None


def mark_cleared(ctx):
    Path(ctx["state"]).mkdir(parents=True, exist_ok=True)
    (Path(ctx["state"]) / "cleared").write_text(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))


def logs(stack, service, ctx):
    """The service's log lines since the last `mocks clear`."""
    since = Path(ctx["state"]) / "cleared"
    args = ["logs", "--no-log-prefix", "--no-color", "--timestamps", "--tail", "3000"]
    if since.exists():
        args += ["--since", since.read_text().strip()]
    r = stack.compose(*(args + [service]), check=False)
    return [l for l in (r.stdout or "").splitlines() if l.strip()]


def inspect(m, ctx, stack, running):
    """{name, recipe, url, running, received: [...], count, ...}: what one mock received."""
    r = recipe_of(m)
    found = {"name": m["name"], "recipe": m["recipe"], "url": ctx["url"], "port": ctx["port"], "running": running,
             "stands_for": r.stands_for or "your own service", "received": []}
    if m.get("from"):
        found["from"] = m["from"]
    if (m.get("inspect") or {}).get("mail"):
        found["inbox"] = ctx["url"]   # a mail catcher's inbox, even while stopped, as Mailpit's is
    if running:
        try:
            found.update(r.inspect(m, ctx, stack))
        except MockError as e:
            found["error"] = str(e)
    found["count"] = sum(item.get("times", 1) for item in found["received"] or [])
    return found


def summary(found):
    n = found["count"]
    unit = "email" if found.get("inbox") else {"localstack": "AWS call", "k3s": "object", "http": "request",
                                                "oidc": "call"}.get(found["recipe"], "entry")
    return "%d %s%s" % (n, unit, "" if n == 1 else "s")
