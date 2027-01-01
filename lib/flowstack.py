"""`flow stack`: run a git worktree's app in one of a few fixed slots with fixed URLs.

Each repository with an app describes its stack in its private folder, `repos/<name>/stack/`: a `stack.json`
(see STACK.md) and a compose file. A slot owns its data: starting it copies the repository's baseline database
into the slot, keeping the tables listed in "keep_tables" (login sessions) so the browser stays signed in, then
applies the seed SQL files. File changes reload live and never reset anything.
"""
import contextlib
import fcntl
import hashlib
import http.client
import json
import math
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flowmocks  # noqa: E402
import flowpid  # noqa: E402
import flowres  # noqa: E402

LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost"}


class StackError(Exception):
    pass


def info(msg):
    print("flow stack: %s" % msg, file=sys.stderr)


def run(args, check=True, capture=True, input=None, env=None, quiet=False):
    """Every outside command goes through here, so tests can replace it."""
    r = subprocess.run(args, capture_output=capture, text=True, input=input, env=env)
    if check and r.returncode != 0:
        detail = ((r.stderr or "") + (r.stdout or "")).strip() if capture else ""
        raise StackError("%s failed%s" % (" ".join(args[:4]), (": " + detail[-800:]) if detail and not quiet else ""))
    return r


def ok(args):
    return run(args, check=False).returncode == 0


def out(args):
    return (run(args, check=False).stdout or "").strip()


def write_private(path, text):
    """Writes a file only its owner can read: a slot's environment holds the keys and logins it was given."""
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(str(path), 0o600)


def slugify(text):
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40]
    return s.rstrip("-")


# --------------------------------------------------------------------------------------- Docker storage, held

# The machine's Docker storage as a resource (lib/flowres.py `docker`): held in `use` by whatever builds an image or
# makes a slot from one, side by side, and in `clean` by the clean-up (lib/flowstorage.py), alone. Its claims, and what
# the clean-up last did, are kept here in the stacks' state folder; no stack's name starts with a dot (slugify).
STORAGE = ".docker"
# The clean-up gives way at once (it stops what it runs); one that could not (a machine under load) never holds a
# build up for longer than this.
GIVE_WAY_S = 15


@contextlib.contextmanager
def storage_in_use(state_root):
    """Holds the machine's Docker storage for the block, so no clean-up starts meanwhile; one that runs gives way."""
    late = threading.Event()
    timer = threading.Timer(GIVE_WAY_S, late.set)
    timer.daemon = True
    timer.start()
    claim = None
    try:
        claim = flowres.acquire(Path(state_root) / STORAGE, {"docker": "use"}, "running.other", cancel=late)
    except (flowres.Cancelled, OSError):
        pass  # never a reason to hold up or fail a build
    finally:
        timer.cancel()
    try:
        yield
    finally:
        if claim is not None:
            claim.release()


# --------------------------------------------------------------------------------------- profile

DEFAULTS = {
    "compose": "compose.yml",
    "slots": 3,
    "url": "http://slot{slot}.localhost:{web_port}",
    "api_url": "http://localhost:{web_port}",
    "health": [{"path": "/", "timeout": 360}],
    "checkout_markers": [],
    "keep_tables": [],
    "volumes": [],
    "images": {},
    "overlays": [],
    "seeds": "seed",
}


def read_mocks(profile, f):
    try:
        return flowmocks.read(profile.raw, profile.port_offset)
    except flowmocks.MockError as e:
        raise StackError("%s: %s" % (f, e))


WEB_APP_NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")
ROUTER = "flow-router"
ROUTER_IMAGE = "nginx:1.27-alpine"
# What copies a volume's files (tar, cp, cat): pinned, as the mocks' helper is (lib/flowmocks.py).
HELPER_IMAGE = "alpine:3.20"


# What the software is, so the app's Try it opens the right thing: a web UI in the browser pane, a CLI in a terminal
# in the worktree, a service or an agent as its run log with a way to send it input, a job or script as its output
# and the mock cluster's resources. A profile from before `kind` is a web app, as every profile then was.
KINDS = ("web", "cli", "service", "agent", "job")


def read_kind(raw, f):
    """(kind, try_commands): the profile's `kind` (web unless it says otherwise) and `try_commands`, the commands
    worth trying it with, each one line, shown as suggestions beside the terminal."""
    kind = raw.get("kind", "web")
    if kind not in KINDS:
        raise StackError("%s: 'kind' is one of %s" % (f, ", ".join(KINDS)))
    cmds = raw.get("try_commands", [])
    if not isinstance(cmds, list) or not all(isinstance(c, str) and c.strip() and "\n" not in c for c in cmds):
        raise StackError("%s: 'try_commands' is a list of one-line commands" % f)
    return kind, [c.strip() for c in cmds][:12]


def read_web_apps(raw, f):
    """The profile's `web_apps`: several web apps behind the slot's one web port, [{name, service, port}], the main
    one (at the slot's URL) first. Flow runs a router on the port that picks the app by hostname."""
    apps = raw.get("web_apps") or []
    if not isinstance(apps, list):
        raise StackError("%s: 'web_apps' is a list of {\"name\", \"service\", \"port\"} (see STACK.md)" % f)
    found, names = [], set()
    for i, spec in enumerate(apps):
        if not isinstance(spec, dict) or not spec.get("service") or not str(spec.get("port", "")).isdigit():
            raise StackError("%s: web app %d needs a 'service' and the 'port' it listens on inside Docker" % (f, i + 1))
        name = str(spec.get("name") or spec["service"])
        if not WEB_APP_NAME.match(name):
            raise StackError("%s: web app %d needs a 'name' of lowercase letters, digits and dashes" % (f, i + 1))
        if name in names:
            raise StackError("%s: two web apps are named %r" % (f, name))
        names.add(name)
        found.append({"name": name, "service": str(spec["service"]), "port": int(spec["port"])})
    return found


def mail_catcher(m):
    """Whether a mock is a mail catcher, whose inbox is the slot's Mail inbox page: the mailpit recipe, or an own
    service with `"inspect": {"mail": ...}`."""
    return m["recipe"] == "mailpit" or bool((m.get("inspect") or {}).get("mail"))


def read_pages(raw, f, mocks, web_apps, port_offset=0):
    """The profile's `pages`: services of the dev setup with a page of their own (a database admin, a queue's
    dashboard), each shown as a named tab beside the app: [{id, name, service, port, path, port_base, mock}]. A page on
    a mock is the mock's own address (`mock` is its name); any other service's `port` is published per slot as a
    mock's is, on `port_base + N` (default web_port_base + 10 x its place after the mocks)."""
    pages = raw.get("pages") or []
    if not isinstance(pages, list):
        raise StackError("%s: 'pages' is a list of {\"name\", \"service\", \"port\"} (see STACK.md)" % f)
    by_mock = {m["name"]: m for m in mocks}
    app_services = {a["service"] for a in web_apps}
    # What already has a tab, by its id: the other web apps, the mail catchers, and the machine's catcher (`mail`).
    taken = dict({a["name"]: "a web app's name" for a in web_apps},
                 **{m["name"]: "the mail catcher's" for m in mocks if mail_catcher(m)})
    if isinstance(raw.get("mail"), dict):
        taken.setdefault("mail", "the mail catcher's")
    found, ids = [], set()
    for i, spec in enumerate(pages):
        if not isinstance(spec, dict):
            raise StackError("%s: page %d is not an object" % (f, i + 1))
        name = spec.get("name")
        if not isinstance(name, str) or not name.strip():
            raise StackError("%s: page %d needs a 'name', plain words for its tab such as \"Database admin\"" % (f, i + 1))
        name = name.strip()
        service = spec.get("service")
        if not isinstance(service, str) or not service:
            raise StackError("%s: page %r needs the 'service' that serves it" % (f, name))
        mock = by_mock.get(service)
        if mock and mail_catcher(mock):
            raise StackError("%s: page %r: the mock %s is a mail catcher, which already shows as the Mail inbox; take "
                             "it out of 'pages'" % (f, name, service))
        if service in app_services:
            raise StackError("%s: page %r: %s is one of the web_apps, which already have tabs; take it out of 'pages'"
                             % (f, name, service))
        if mock is None and not str(spec.get("port", "")).isdigit():
            raise StackError("%s: page %r needs the 'port' %s listens on inside Docker" % (f, name, service))
        pid = spec.get("id") or slugify(name)
        if not isinstance(pid, str) or not WEB_APP_NAME.match(pid):
            raise StackError("%s: page %r needs an 'id' of lowercase letters, digits and dashes" % (f, name))
        if pid in ids:
            raise StackError("%s: two pages have the id %r; give one an 'id'" % (f, pid))
        if pid in taken:
            raise StackError("%s: page %r: its id %r is %s too; give the page another 'id'" % (f, name, pid, taken[pid]))
        ids.add(pid)
        path = spec.get("path")
        if path is not None and (not isinstance(path, str) or not path.startswith("/") or path.startswith("//")):
            raise StackError("%s: page %r: 'path' is a path on its service, such as \"/queues\"" % (f, name))
        base = None
        if mock is None:
            if spec.get("port_base") is not None:
                if not str(spec["port_base"]).isdigit():
                    raise StackError("%s: page %r: 'port_base' is a number" % (f, name))
                base = int(spec["port_base"]) + int(port_offset)
            else:
                base = int(raw["web_port_base"]) + 10 * (len(mocks) + i + 1)
        found.append({"id": pid, "name": name, "service": service, "port": None if mock else int(spec["port"]),
                      "path": path or "", "port_base": base, "mock": service if mock else None})
    return found


def plain_name(name):
    """A web app's name as its tab says it: "shop-admin" is "Shop admin"."""
    words = re.sub(r"[-_]+", " ", name).strip()
    return words[:1].upper() + words[1:]


def router_config(apps):
    """nginx's config for the router: the main app answers any host, each other app `<name>.<anything>`. The app's
    address is looked up per request (Docker's DNS), so the router starts before the apps and follows a restart."""
    def server(app, match):
        return ("server {\n    listen 8080%s;\n%s"
                "    location / {\n"
                "        set $app http://%s:%d;\n"
                "        proxy_pass $app;\n"
                "        proxy_http_version 1.1;\n"
                "        proxy_set_header Host $http_host;\n"
                "        proxy_set_header X-Forwarded-Host $http_host;\n"
                "        proxy_set_header X-Forwarded-Proto $scheme;\n"
                "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n"
                "        proxy_set_header Upgrade $http_upgrade;\n"
                "        proxy_set_header Connection $flow_connection;\n"
                "        proxy_buffering off;\n"
                "        proxy_read_timeout 1h;\n"
                "    }\n}\n" % (" default_server" if match is None else "",
                                  "" if match is None else "    server_name ~^%s\\.;\n" % re.escape(match),
                                  app["service"], app["port"]))
    head = ("# Written by flow stack for the profile's web_apps; changes here are overwritten.\n"
            "resolver 127.0.0.11 valid=5s ipv6=off;\n"
            "client_max_body_size 0;\n"
            "map $http_upgrade $flow_connection {\n    default upgrade;\n    '' close;\n}\n")
    return head + server(apps[0], None) + "".join(server(a, a["name"]) for a in apps[1:])


def app_url(url, name):
    """The URL of web app `name` beside the slot's main URL: its name before the host
    (http://result.slot1.localhost:8601)."""
    u = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit((u.scheme, "%s.%s" % (name, u.netloc), u.path, u.query, u.fragment))


class Profile:
    """A repository's stack settings, read from `<stack dir>/stack.json`, with paths resolved."""

    def __init__(self, stack_dir, name, state_root, cache_root, port_offset=0):
        self.dir = Path(stack_dir)
        f = self.dir / "stack.json"
        if not f.is_file():
            raise StackError("no stack profile at %s" % f)
        try:
            data = json.loads(f.read_text())
        except ValueError as e:
            raise StackError("%s is not valid JSON: %s" % (f, e))
        self.raw = dict(DEFAULTS, **data)
        self.name = slugify(self.raw.get("name") or name)
        if "web_port_base" not in self.raw:
            raise StackError("%s must set %r" % (f, "web_port_base"))
        if "database" not in self.raw and "data" not in self.raw:
            raise StackError("%s must set %r (or %r, its data stores)" % (f, "database", "data"))
        if "database" in self.raw and "data" in self.raw:
            raise StackError("%s sets both 'database' and 'data'; 'data' lists every store, so keep only it" % f)
        # machine.json's stack_port_offset moves this machine's slots off the ports another machine's slots use,
        # since stack.json is synced and an editor that forwards a remote slot's port takes the same local port.
        self.port_offset = int(port_offset or 0)
        if port_offset:
            for key in ("web_port_base", "db_port_base"):
                if self.raw.get(key) is not None:
                    self.raw[key] = int(self.raw[key]) + int(port_offset)
        self.slots = int(self.raw["slots"])
        self.compose = self.dir / self.raw["compose"]
        self.main = Path(os.path.expanduser(self.raw["main_checkout"])) if self.raw.get("main_checkout") else None
        env = self.raw.get("env_file")
        self.env_file = Path(os.path.expanduser(env)) if env else None
        self.state = Path(state_root) / self.name
        self.cache = Path(cache_root) / self.name
        self.seeds = self.dir / self.raw["seeds"]
        https = self.raw.get("https") or {}
        self.https_domain = https.get("domain")
        self.stores = self.read_stores(f)
        primary = self.stores[0] if self.stores else None
        # The first store is "the database" of everything written before data stores: FLOW_DB_PORT, the baseline
        # `flow stack baseline` shows, and `baseline import <dump>` without a name.
        self.db = primary.spec if primary else None
        self.baseline_db = primary.baseline_volume if primary else None
        self.mocks = read_mocks(self, f)
        self.web_apps = read_web_apps(self.raw, f)
        self.pages = read_pages(self.raw, f, self.mocks, self.web_apps, self.port_offset)
        # The page the browser pane opens first, when the app has nothing at / (a JSON API, a Swagger UI at /api).
        self.home = self.raw.get("home") or None
        if self.home is not None and (not isinstance(self.home, str) or not self.home.startswith("/")
                                      or self.home.startswith("//")):
            raise StackError("%s: 'home' is a path on the web app, such as \"/articles\"" % f)
        self.kind, self.try_commands = read_kind(self.raw, f)

    def read_stores(self, f):
        main = "main" if (self.raw.get("baseline") or {}).get("main_project") else "import"
        if "database" in self.raw:
            spec = dict(self.raw["database"], adapter="postgres", keep=list(self.raw["keep_tables"]))
            return [Postgres(spec, self, 0, main, seeds=self.seeds, legacy=True)]
        if not isinstance(self.raw["data"], list):
            raise StackError("%s: 'data' is a list of data stores (see STACK.md)" % f)
        stores, seen = [], set()
        for i, spec in enumerate(self.raw["data"]):
            if not isinstance(spec, dict):
                raise StackError("%s: data store %d is not an object" % (f, i + 1))
            kind = spec.get("adapter", "postgres")
            if kind not in ADAPTERS:
                raise StackError("%s: data store %d has adapter %r; flow knows %s"
                                 % (f, i + 1, kind, ", ".join(sorted(ADAPTERS))))
            store = ADAPTERS[kind](spec, self, i, main)
            if store.id in seen:
                raise StackError("%s: two data stores are named %r; give one an 'id'" % (f, store.id))
            seen.add(store.id)
            stores.append(store)
        return stores

    def baseline_volume(self, volume):
        return "flow-%s-baseline-%s" % (self.name, slugify(volume))


# --------------------------------------------------------------------------------------- data stores
#
# Each data store is a Docker volume in the slot's compose project, served by a compose service (except a plain
# `volume` store). Every adapter does the same five things: snapshot (the baseline, from the main checkout), restore
# (the slot's volume from the baseline), reset (restore, keeping what `keep` names, then seed), seed and keep. What
# differs is how a running database is dumped and loaded, how its readiness is checked, and what `keep` and seed
# files mean. The postgres adapter is the code flow had before data stores, moved here unchanged: a profile with
# `database` makes exactly the same Docker calls (tests/stack_test.py's legacy_test).

ADAPTERS = {}


def adapter(cls):
    ADAPTERS[cls.kind] = cls
    return cls


def store_id(cls, spec):
    """What `<id>=<file>` and FLOW_<ID>_PORT call a store: its `id`, else its service, else its volume."""
    s = dict(cls.defaults, **spec)
    return slugify(str(s.get("id") or s.get("service") or s.get("volume") or "")) or cls.kind


def store_ids(raw):
    """The ids of a `data` profile's stores, first one first, without reading the rest of the profile (for
    `flow sync --data`, which names each store's file in `baseline export` and `import`)."""
    return [store_id(ADAPTERS.get(s.get("adapter", "postgres"), Store), s)
            for s in raw.get("data") or [] if isinstance(s, dict)]


def env_name(text):
    return re.sub(r"\W", "_", text).upper()


class Store:
    kind = None
    defaults = {}
    logical = False        # a running main store is dumped and loaded rather than copied
    served = True          # a compose service serves it (waited on, kept and seeded through)
    what = "store"         # how messages name it

    def __init__(self, spec, profile, index, main_mode, seeds=None, legacy=False):
        self.spec = dict(self.defaults, **spec)
        s = self.spec
        self.primary = index == 0
        self.legacy = legacy
        if not s.get("volume"):
            raise StackError("data store %d (%s) needs a 'volume'" % (index + 1, self.kind))
        if self.served and not s.get("service"):
            raise StackError("data store %d (%s) needs a 'service'" % (index + 1, self.kind))
        self.id = store_id(type(self), s)
        self.service, self.volume, self.path, self.image = s.get("service"), s["volume"], s.get("path"), s.get("image")
        self.keep = list(s.get("keep") or [])
        self.mode = s.get("baseline") or main_mode
        if self.mode not in ("main", "import", "empty"):
            raise StackError("data store %s: 'baseline' is main, import or empty, not %r" % (self.id, self.mode))
        base = s.get("port_base")
        if base is None and self.primary:
            base = profile.raw.get("db_port_base")
        elif base is not None:
            base = int(base) + profile.port_offset
        self.port_base = base
        self.seeds = seeds if seeds is not None else profile.dir / (s.get("seeds") or ("seed" if self.primary
                                                                                         else "seed/%s" % self.id))
        self.baseline_volume = profile.baseline_volume(self.volume)
        self.build_name = "flow-%s-baseline-build%s" % (profile.name, "" if self.primary else "-" + self.id)

    def label(self):
        if self.legacy or self.primary and self.what == "database":
            return self.what
        return "%s store" % self.id if self.id == self.kind else "%s store (%s)" % (self.id, self.kind)

    def kept_file(self, stack, suffix):
        return stack.cache / ("kept%s" % suffix if self.legacy else "kept-%s%s" % (self.id, suffix))

    def clear_kept(self, stack):
        for suffix in self.kept_suffixes:
            f = self.kept_file(stack, suffix)
            if f.exists():
                f.unlink()

    kept_suffixes = (".data",)

    # ---- readiness and temporary containers (for loading and exporting a baseline)
    def ready_cmd(self, container):
        return None

    def wait(self, stack, container):
        cmd = self.ready_cmd(container)
        if not cmd:
            return
        for _ in range(90):
            if ok(cmd):
                return
            time.sleep(1)
        raise StackError("%s in %s did not become ready" % (self.ready_name, container))

    ready_name = "the store"

    def temp_env(self):
        return []

    def temp(self, stack, volume):
        name = self.build_name
        remove_container(name)
        run(["docker", "run", "-d", "--name", name, "-v", "%s:%s" % (volume, self.path)] + self.temp_env()
            + [self.image] + self.temp_command())
        self.wait(stack, name)
        return name

    def temp_command(self):
        return []

    def exec_(self, container, args, input=None, env=None, check=False):
        e = []
        for k, v in sorted((env or {}).items()):
            e += ["-e", "%s=%s" % (k, v)]
        return run(["docker", "exec"] + (["-i"] if input is not None else []) + e + [container] + list(args),
                   check=check, input=input)

    # ---- baseline files: a logical dump for databases, a tar of the volume otherwise
    def load(self, stack, container, stream):
        raise NotImplementedError

    def dump(self, stack, container, fh):
        raise NotImplementedError

    def snapshot_running(self, stack, src, tmp):
        raise NotImplementedError

    def import_file(self, stack, path):
        """Replaces the baseline with `path`, a file `export_file` wrote (or the adapter's usual dump)."""
        run(["docker", "volume", "rm", self.baseline_volume], check=False)
        run(["docker", "volume", "create", self.baseline_volume])
        if self.logical:
            tmp = self.temp(stack, self.baseline_volume)
            with open(str(path), "rb") as fh:
                self.load(stack, tmp, fh)
            stop_container(tmp)
        else:
            untar(self.baseline_volume, path)

    def export_file(self, stack, path):
        if self.logical:
            tmp = self.temp(stack, self.baseline_volume)
            try:
                with open(str(path), "wb") as fh:
                    self.dump(stack, tmp, fh)
            finally:
                stop_container(tmp, check=False)
        else:
            tar(self.baseline_volume, path)

    # ---- keep and seed, on the slot's running store
    def save_kept(self, stack, container):
        pass

    def restore_kept(self, stack, container):
        pass

    seed_glob = None

    def seed(self, stack, container):
        if not self.seed_glob or not self.seeds.is_dir():
            return
        for f in sorted(self.seeds.glob(self.seed_glob)):
            r = self.apply_seed(stack, container, f)
            info("seed: %s %s" % ("applied" if r.returncode == 0 else "failed:", f.name if r.returncode == 0
                                  else "%s %s" % (f.name, (r.stderr or r.stdout or "").strip()[:400])))

    def apply_seed(self, stack, container, f):
        raise NotImplementedError


def remove_container(name):
    """Removes a container Flow made, running or not, with the unnamed volumes Docker made for it: an image that
    declares a volume no mount covers (a database's second folder) gets one per container, and without `-v` it stays
    behind with nothing left that says whose it was. A named volume is never removed this way."""
    run(["docker", "rm", "-f", "-v", name], check=False)


def stop_container(name, check=True):
    """Stops one of Flow's own containers cleanly (a database writing its files), then removes it, with its unnamed
    volumes (remove_container)."""
    run(["docker", "stop", name], check=check)
    run(["docker", "rm", "-v", name], check=check)


def tar(volume, path):
    """Writes the volume's files to `path` as a tar archive."""
    with open(str(path), "wb") as fh:
        subprocess.run(["docker", "run", "--rm", "-v", "%s:/from:ro" % volume, HELPER_IMAGE, "tar", "-C", "/from",
                        "-cf", "-", "."], stdout=fh, check=True)


def untar(volume, path):
    run(["docker", "run", "--rm", "-v", "%s:/to" % volume, "-v", "%s:/archive.tar:ro" % Path(path).resolve(),
         HELPER_IMAGE, "tar", "-xf", "/archive.tar", "-C", "/to"])


def sql_ids(rows):
    return ",".join("'%s'" % r.replace("'", "''") for r in rows)


@adapter
class Postgres(Store):
    kind = "postgres"
    what = "database"
    ready_name = "Postgres"
    logical = True
    defaults = {"service": "db", "volume": "db-data", "path": "/var/lib/postgresql/data", "image": "postgres:14-alpine",
                "user": "postgres", "name": "postgres", "password": "postgres"}
    kept_suffixes = (".sql", "-ids.json")
    seed_glob = "*.sql"

    def kept_file(self, stack, suffix):
        if self.legacy or self.primary:
            return stack.cache / ("kept.sql" if suffix == ".sql" else "kept-ids.json")
        return Store.kept_file(self, stack, suffix)

    def pg(self, stack, container, *args, input=None, check=False):
        # Through the stack, so a test can stand in for psql; the first store's login is the stack's default.
        if self.primary:
            return stack.pg(container, *args, input=input, check=check)
        return stack.pg(container, *args, input=input, check=check, store=self)

    def ready_cmd(self, container):
        # The TCP check matters: during first-time init the postgres image runs a temporary server on the Unix
        # socket only, which a socket check would mistake for ready.
        s = self.spec
        return ["docker", "exec", container, "pg_isready", "-h", "127.0.0.1", "-U", s["user"], "-d", s["name"]]

    def temp_env(self):
        s = self.spec
        return ["-e", "POSTGRES_PASSWORD=%s" % s["password"], "-e", "POSTGRES_USER=%s" % s["user"], "-e",
                "POSTGRES_DB=%s" % s["name"]]

    def snapshot_running(self, stack, src, tmp):
        s = self.spec
        dump = subprocess.Popen(["docker", "exec", src, "pg_dump", "-U", s["user"], "-Fc", s["name"]],
                                stdout=subprocess.PIPE)
        self.load(stack, tmp, dump.stdout)
        dump.stdout.close()
        if dump.wait() != 0:
            info("baseline: pg_dump reported an error; the baseline may be incomplete")

    def load(self, stack, container, stream):
        """Restores a `pg_dump -Fc` byte stream (a pipe or an open file) into the container's database."""
        s = self.spec
        r = subprocess.run(["docker", "exec", "-i", container, "pg_restore", "-U", s["user"], "-d", s["name"],
                            "--no-owner", "--no-privileges"], stdin=stream, capture_output=True)
        if r.returncode != 0:
            info("baseline: pg_restore reported errors (often harmless)")

    def dump(self, stack, container, fh):
        s = self.spec
        r = subprocess.run(["docker", "exec", container, "pg_dump", "-U", s["user"], "-Fc", s["name"]], stdout=fh)
        if r.returncode != 0:
            raise StackError("pg_dump of the baseline failed")

    def save_kept(self, stack, db):
        kept = self.kept_file(stack, ".sql")
        kept.write_text("")
        ids = {}
        for table in self.keep:
            dump = self.pg(stack, db, "pg_dump", "--data-only", "--column-inserts", "-t", table)
            if dump.returncode == 0:
                with open(str(kept), "a") as fh:
                    fh.write(dump.stdout)
            r = self.pg(stack, db, "psql", "-tAc", "select id from %s" % table)
            ids[table] = [i for i in (r.stdout or "").split() if i] if r.returncode == 0 else []
        self.kept_file(stack, "-ids.json").write_text(json.dumps(ids))

    def restore_kept(self, stack, db):
        try:
            ids = json.loads(self.kept_file(stack, "-ids.json").read_text())
        except (FileNotFoundError, ValueError):
            return
        for table, rows in ids.items():
            if rows:
                self.pg(stack, db, "psql", "-qc", "delete from %s where id in (%s)" % (table, sql_ids(rows)))
        kept = self.kept_file(stack, ".sql")
        if kept.exists() and kept.read_text().strip():
            # Rows whose user does not exist in the baseline (someone created in this slot) fail on their own.
            self.pg(stack, db, "psql", "-q", input=kept.read_text())

    def apply_seed(self, stack, db, f):
        # Seeds run against the baseline's schema, before the app migrates, so a seed that no longer fits
        # reports its error and the reset goes on without it.
        return self.pg(stack, db, "psql", "-q", "-v", "ON_ERROR_STOP=1", input=f.read_text())


@adapter
class MySQL(Store):
    kind = "mysql"
    what = "database"
    ready_name = "MySQL"
    logical = True
    defaults = {"service": "db", "volume": "db-data", "path": "/var/lib/mysql", "image": "mysql:8.4",
                "user": "root", "name": "app", "password": "mysql"}
    kept_suffixes = (".sql", "-ids.json")
    seed_glob = "*.sql"

    def login(self):
        # In the container's environment rather than mysql's own arguments, where the client warns about it.
        return {"MYSQL_PWD": self.spec["password"]}

    def client(self, *args):
        return ["mysql", "-h", "127.0.0.1", "-u", self.spec["user"]] + list(args)

    def ready_cmd(self, container):
        # Over TCP: the image's first-time init runs a server with networking off, which this must not mistake
        # for ready.
        return ["docker", "exec", "-e", "MYSQL_PWD=%s" % self.spec["password"], container, "mysqladmin", "ping",
                "-h", "127.0.0.1", "-u", self.spec["user"], "--silent"]

    def temp_env(self):
        s = self.spec
        env = ["-e", "MYSQL_DATABASE=%s" % s["name"]]
        if s["user"] == "root":
            return env + ["-e", "MYSQL_ROOT_PASSWORD=%s" % s["password"]]
        return env + ["-e", "MYSQL_ROOT_PASSWORD=%s" % s.get("root_password", s["password"]),
                      "-e", "MYSQL_USER=%s" % s["user"], "-e", "MYSQL_PASSWORD=%s" % s["password"]]

    def dump_cmd(self, container):
        s = self.spec
        return ["docker", "exec", "-e", "MYSQL_PWD=%s" % s["password"], container, "mysqldump", "-h", "127.0.0.1",
                "-u", s["user"], "--single-transaction", "--routines", "--triggers", s["name"]]

    def snapshot_running(self, stack, src, tmp):
        dump = subprocess.Popen(self.dump_cmd(src), stdout=subprocess.PIPE)
        self.load(stack, tmp, dump.stdout)
        dump.stdout.close()
        if dump.wait() != 0:
            info("baseline: mysqldump reported an error; the baseline may be incomplete")

    def load(self, stack, container, stream):
        s = self.spec
        r = subprocess.run(["docker", "exec", "-i", "-e", "MYSQL_PWD=%s" % s["password"], container]
                           + self.client(s["name"]), stdin=stream, capture_output=True)
        if r.returncode != 0:
            info("baseline: loading the MySQL dump reported errors: %s" % (r.stderr or b"").decode(errors="replace")[-300:])

    def dump(self, stack, container, fh):
        if subprocess.run(self.dump_cmd(container), stdout=fh).returncode != 0:
            raise StackError("mysqldump of the baseline failed")

    def save_kept(self, stack, db):
        kept = self.kept_file(stack, ".sql")
        kept.write_text("")
        ids = {}
        for table in self.keep:
            dump = self.exec_(db, ["mysqldump", "-h", "127.0.0.1", "-u", self.spec["user"], "--no-create-info",
                                   "--skip-triggers", "--complete-insert", self.spec["name"], table], env=self.login())
            if dump.returncode == 0:
                with open(str(kept), "a") as fh:
                    fh.write(dump.stdout)
            r = self.exec_(db, self.client("-N", "-B", "-e", "select id from %s" % table, self.spec["name"]),
                           env=self.login())
            ids[table] = [i for i in (r.stdout or "").split() if i] if r.returncode == 0 else []
        self.kept_file(stack, "-ids.json").write_text(json.dumps(ids))

    def restore_kept(self, stack, db):
        try:
            ids = json.loads(self.kept_file(stack, "-ids.json").read_text())
        except (FileNotFoundError, ValueError):
            return
        for table, rows in ids.items():
            if rows:
                self.exec_(db, self.client("-e", "delete from %s where id in (%s)" % (table, sql_ids(rows)),
                                           self.spec["name"]), env=self.login())
        kept = self.kept_file(stack, ".sql")
        if kept.exists() and kept.read_text().strip():
            self.exec_(db, self.client(self.spec["name"]), input=kept.read_text(), env=self.login())

    def apply_seed(self, stack, db, f):
        return self.exec_(db, self.client(self.spec["name"]), input=f.read_text(), env=self.login())


@adapter
class Mongo(Store):
    kind = "mongo"
    what = "database"
    ready_name = "MongoDB"
    logical = True
    defaults = {"service": "mongo", "volume": "mongo-data", "path": "/data/db", "image": "mongo:7", "name": "app",
                "user": "", "password": ""}
    kept_suffixes = (".json",)
    seed_glob = "*.js"
    # The shell: mongosh in MongoDB 5.0 and later, `mongo` in 4.x and earlier (5.0 has both), so an app pinned to an
    # old server keeps its version.
    SHELL = '"$(command -v mongosh || command -v mongo)"'

    def auth(self):
        s = self.spec
        return ["--username", s["user"], "--password", s["password"], "--authenticationDatabase", "admin"] \
            if s.get("user") else []

    def ready_cmd(self, container):
        # At the container's own address, not localhost: the image's first-time init runs a temporary server on
        # localhost only, which this must not mistake for ready.
        import shlex
        return ["docker", "exec", container, "sh", "-c",
                '%s --quiet --host "$(hostname -i | cut -d" " -f1)" %s --eval "db.adminCommand({ping: 1}).ok"'
                % (self.SHELL, " ".join(shlex.quote(a) for a in self.auth()))]

    def temp_env(self):
        s = self.spec
        return ["-e", "MONGO_INITDB_ROOT_USERNAME=%s" % s["user"], "-e", "MONGO_INITDB_ROOT_PASSWORD=%s"
                % s["password"]] if s.get("user") else []

    def dump_cmd(self, container):
        return ["docker", "exec", container, "mongodump", "--archive", "--quiet", "--db", self.spec["name"]] \
            + self.auth()

    def snapshot_running(self, stack, src, tmp):
        dump = subprocess.Popen(self.dump_cmd(src), stdout=subprocess.PIPE)
        self.load(stack, tmp, dump.stdout)
        dump.stdout.close()
        if dump.wait() != 0:
            info("baseline: mongodump reported an error; the baseline may be incomplete")

    def load(self, stack, container, stream):
        r = subprocess.run(["docker", "exec", "-i", container, "mongorestore", "--archive", "--drop", "--quiet"]
                           + self.auth(), stdin=stream, capture_output=True)
        if r.returncode != 0:
            info("baseline: mongorestore reported errors: %s" % (r.stderr or b"").decode(errors="replace")[-300:])

    def dump(self, stack, container, fh):
        if subprocess.run(self.dump_cmd(container), stdout=fh).returncode != 0:
            raise StackError("mongodump of the baseline failed")

    def save_kept(self, stack, db):
        kept = {}
        for coll in self.keep:
            r = self.exec_(db, ["mongoexport", "--quiet", "--db", self.spec["name"], "--collection", coll,
                                "--jsonArray"] + self.auth())
            if r.returncode == 0 and (r.stdout or "").strip():
                kept[coll] = r.stdout
        self.kept_file(stack, ".json").write_text(json.dumps(kept))

    def restore_kept(self, stack, db):
        try:
            kept = json.loads(self.kept_file(stack, ".json").read_text())
        except (FileNotFoundError, ValueError):
            return
        for coll, docs in kept.items():
            # Upserted by _id: a kept document replaces the baseline's copy of it.
            self.exec_(db, ["mongoimport", "--quiet", "--db", self.spec["name"], "--collection", coll, "--jsonArray",
                            "--mode", "upsert"] + self.auth(), input=docs)

    def apply_seed(self, stack, db, f):
        return self.exec_(db, ["sh", "-c", self.SHELL + ' --quiet "$@"', "mongo", self.spec["name"]] + self.auth(),
                          input=f.read_text())


# Redis keeps keys through DUMP and RESTORE, hex-encoded in Lua so values of any type and content pass through
# text pipes.
REDIS_SAVE = ("local out = {} for _, k in ipairs(redis.call('KEYS', ARGV[1])) do "
              "local v = redis.call('DUMP', k) local t = redis.call('PTTL', k) if t < 0 then t = 0 end "
              "out[#out + 1] = (k:gsub('.', function(c) return string.format('%02x', c:byte()) end)) .. ' ' .. t .. "
              "' ' .. (v:gsub('.', function(c) return string.format('%02x', c:byte()) end)) end return out")
REDIS_RESTORE = ("local function un(h) return (h:gsub('..', function(x) return string.char(tonumber(x, 16)) end)) "
                 "end redis.call('RESTORE', un(ARGV[1]), ARGV[2], un(ARGV[3]), 'REPLACE') return 1")


@adapter
class Redis(Store):
    kind = "redis"
    ready_name = "Redis"
    defaults = {"service": "redis", "volume": "redis-data", "path": "/data", "image": "redis:7-alpine",
                "password": ""}
    kept_suffixes = (".txt",)
    seed_glob = "*.redis"

    def cli(self):
        return ["redis-cli"] + (["-a", self.spec["password"], "--no-auth-warning"] if self.spec.get("password") else [])

    def ready_cmd(self, container):
        import shlex
        return ["docker", "exec", container, "sh", "-c", "%s ping | grep -q PONG"
                % " ".join(shlex.quote(a) for a in self.cli())]

    def import_file(self, stack, path):
        if str(path).endswith(".rdb"):
            run(["docker", "volume", "rm", self.baseline_volume], check=False)
            run(["docker", "volume", "create", self.baseline_volume])
            run(["docker", "run", "--rm", "-v", "%s:/to" % self.baseline_volume, "-v", "%s:/dump.rdb:ro"
                 % Path(path).resolve(), HELPER_IMAGE, "cp", "/dump.rdb", "/to/dump.rdb"])
        else:
            Store.import_file(self, stack, path)

    def export_file(self, stack, path):
        if str(path).endswith(".rdb"):
            with open(str(path), "wb") as fh:
                subprocess.run(["docker", "run", "--rm", "-v", "%s:/from:ro" % self.baseline_volume, HELPER_IMAGE, "cat",
                                "/from/dump.rdb"], stdout=fh, check=True)
        else:
            Store.export_file(self, stack, path)

    def save_kept(self, stack, db):
        lines = []
        for pattern in self.keep:
            r = self.exec_(db, self.cli() + ["--raw", "EVAL", REDIS_SAVE, "0", pattern])
            if r.returncode == 0:
                lines += [l for l in (r.stdout or "").splitlines() if l.count(" ") == 2]
        self.kept_file(stack, ".txt").write_text("".join(l + "\n" for l in lines))

    def restore_kept(self, stack, db):
        f = self.kept_file(stack, ".txt")
        if not f.exists() or not f.read_text().strip():
            return
        script = "".join('EVAL "%s" 0 %s\n' % (REDIS_RESTORE, line) for line in f.read_text().splitlines() if line)
        self.exec_(db, self.cli(), input=script)

    def apply_seed(self, stack, db, f):
        return self.exec_(db, self.cli(), input=f.read_text())


@adapter
class Volume(Store):
    """Any other data: a Docker volume, snapshotted and restored as files. `service` and `path` only say where the
    main checkout's copy is mounted, for `baseline refresh`."""
    kind = "volume"
    served = False
    kept_suffixes = (".tar",)

    def save_kept(self, stack, container):
        vol = stack.volume_name(self.volume)
        with open(str(self.kept_file(stack, ".tar")), "wb") as fh:
            subprocess.run(["docker", "run", "--rm", "-v", "%s:/v:ro" % vol, HELPER_IMAGE, "sh", "-c",
                            'cd /v && for p; do [ -e "$p" ] && echo "$p"; done | tar -cf - -T -', "sh"] + self.keep,
                           stdout=fh)

    def restore_kept(self, stack, container):
        f = self.kept_file(stack, ".tar")
        if f.exists() and f.stat().st_size:
            with open(str(f), "rb") as fh:
                subprocess.run(["docker", "run", "--rm", "-i", "-v", "%s:/v" % stack.volume_name(self.volume),
                                HELPER_IMAGE, "tar", "-xf", "-", "-C", "/v"], stdin=fh, capture_output=True)

    def seed(self, stack, container):
        if not self.seeds.is_dir():
            return
        for f in sorted(self.seeds.glob("*.tar")):
            r = run(["docker", "run", "--rm", "-v", "%s:/v" % stack.volume_name(self.volume), "-v", "%s:/seed.tar:ro"
                     % f.resolve(), HELPER_IMAGE, "tar", "-xf", "/seed.tar", "-C", "/v"], check=False)
            info("seed: %s %s" % ("applied" if r.returncode == 0 else "failed:", f.name))


# --------------------------------------------------------------------------------------- slots


# How many of each shared app image (`flow-<stack>-<image>:deps-<key>`) are kept, whatever their age.
KEEP_IMAGES = 2
# `docker` arguments that list the images Flow built, with what older_images reads of each.
SHARED_IMAGES = ["image", "ls", "--filter", "label=flow.build-key", "--format",
                 "{{.Repository}}:{{.Tag}}\t{{.CreatedAt}}\t{{.Size}}"]


def builds_images(profile):
    return any(spec.get("dockerfile") for spec in profile.raw["images"].values())


def shared_images(profile, listing):
    """The stack's shared app images in a SHARED_IMAGES listing: {repository: [{image, size, created}]}."""
    repos = {"flow-%s-%s" % (profile.name, slugify(name)) for name in profile.raw["images"]}
    found = {}
    for line in listing.splitlines():
        parts = line.split("\t")
        repo, _, tag = parts[0].rpartition(":")
        if len(parts) >= 3 and repo in repos and tag.startswith("deps-"):
            found.setdefault(repo, []).append({"image": parts[0], "size": parts[2], "created": parts[1][:19]})
    return found


def older_images(profile, listing, used):
    """The shared app images beyond the newest KEEP_IMAGES of each, but any in `used`, newest first."""
    extra = []
    for rows in shared_images(profile, listing).values():
        rows.sort(key=lambda r: r["created"], reverse=True)
        extra += [r for r in rows[KEEP_IMAGES:] if r["image"] not in used]
    return extra


def slot_volume(name, project):
    """Whether a volume's name is the slot's own (`flow-<stack>-slot<N>` and more after it). One a compose file names
    itself (a cache every slot shares) carries the label of the slot that happened to make it, and is not."""
    return bool(re.match(re.escape(project) + r"(?!\d).", name))


class Stack:
    def __init__(self, profile, root=None, state_root=None):
        self.p = profile
        self.root = root
        self.machine_state = Path(state_root) if state_root else profile.state.parent
        self.p.state.mkdir(parents=True, exist_ok=True)
        self.p.cache.mkdir(parents=True, exist_ok=True)
        self.slots_file = self.p.state / "slots"
        if not self.slots_file.exists():
            self.slots_file.write_text("")
        self.empty = self.p.cache / "empty"
        if not self.empty.exists():
            self.empty.write_text("")
        self.slot = None

    # state: one line per slot, "<slot>\t<worktree root that last used it>"
    def holders(self):
        rows = {}
        for line in self.slots_file.read_text().splitlines():
            if "\t" in line:
                s, r = line.split("\t", 1)
                rows[int(s)] = r
        return rows

    def holder(self, slot):
        return self.holders().get(slot)

    def slot_of(self, root):
        return next((s for s, r in sorted(self.holders().items()) if r == root), None)

    def set_holder(self, slot, root):
        rows = {s: r for s, r in self.holders().items() if s != slot and r != root}
        rows[slot] = root
        self.slots_file.write_text("".join("%d\t%s\n" % (s, r) for s, r in sorted(rows.items())))

    def drop_holder(self, slot):
        rows = {s: r for s, r in self.holders().items() if s != slot}
        self.slots_file.write_text("".join("%d\t%s\n" % (s, r) for s, r in sorted(rows.items())))

    # when each slot was last stopped by `down`: {"<slot>": seconds}, for choose_slot
    def stopped_file(self):
        return self.p.state / "stopped.json"

    def stopped_at(self, slot):
        """When `down` last stopped the slot, in seconds; 0 when that was never noted (stopped by a flow from before
        the note was kept, or by Docker itself), which reads as stopped longest ago."""
        try:
            at = json.loads(self.stopped_file().read_text()).get(str(slot))
        except (OSError, ValueError, AttributeError):
            return 0
        return at if isinstance(at, (int, float)) and not isinstance(at, bool) else 0

    def note_stopped(self, slot):
        try:
            rows = json.loads(self.stopped_file().read_text())
        except (OSError, ValueError):
            rows = {}
        rows = dict(rows if isinstance(rows, dict) else {}, **{str(slot): time.time()})
        try:
            self.stopped_file().write_text(json.dumps(rows) + "\n")
        except OSError:
            pass  # the slot is stopped all the same; it then reads as stopped longest ago

    # when flow stack last saw each worktree's app ready: {"<worktree root>": seconds} (ready_times)
    def ready_file(self):
        return self.p.state / "ready.json"

    def ready_times(self):
        return ready_times(self.p)

    def note_ready(self, slot):
        """Notes that the app of the worktree holding the slot is ready now (wait_for_app: the end of `up`'s wait, of
        `health --wait`), whoever asked: a test pass, a build, the app's pane, a terminal. What says an app did not
        start reads it, to stop saying so once it has started since (lib/flowpreview.py state, bin/flow
        app_not_started_now). Worktrees that are gone leave the note."""
        root = self.holder(slot)
        if not root:
            return
        rows = {r: at for r, at in self.ready_times().items() if Path(r).is_dir()}
        rows[root] = time.time()
        try:
            tmp = self.ready_file().with_name("ready.json.tmp%d" % os.getpid())
            tmp.write_text(json.dumps(rows) + "\n")
            os.replace(str(tmp), str(self.ready_file()))
        except OSError:
            pass  # the app is ready all the same; what said it did not start goes on saying so until its own retry

    def valid(self, slot):
        return isinstance(slot, int) and 1 <= slot <= self.p.slots

    def project(self, slot=None):
        return "flow-%s-slot%d" % (self.p.name, slot or self.slot)

    def running(self, slot):
        return bool(out(["docker", "ps", "-q", "--filter", "label=com.docker.compose.project=%s" % self.project(slot)]))

    # https: one slot across every repository can hold the domain, recorded machine-wide.
    def https_file(self):
        return self.machine_state / "https.json"

    def https_holder(self):
        try:
            return json.loads(self.https_file().read_text())
        except (FileNotFoundError, ValueError):
            return None

    def is_https(self, slot):
        h = self.https_holder()
        return bool(h and h.get("stack") == self.p.name and h.get("slot") == slot)

    def use(self, slot):
        self.slot = slot
        self.web_port = int(self.p.raw["web_port_base"]) + slot
        base = self.p.raw.get("db_port_base")
        if base is None and self.primary() and self.primary().port_base is not None:
            base = self.primary().port_base
        self.db_port = int(base) + slot if base is not None else None
        values = {"slot": slot, "web_port": self.web_port, "stack": self.p.name}
        if self.is_https(slot):
            self.url = "https://%s" % self.p.https_domain
            self.api = self.url
        else:
            self.url = self.p.raw["url"].format(**values)
            self.api = self.p.raw["api_url"].format(**values)
        self.cache = self.p.cache / ("slot%d" % slot)
        self.env_file = self.cache / "env"
        # Which of its variables hold a key the person gave ({name: scenario id}), shown hidden.
        self.given_file = self.cache / "env-given.json"
        self.files = self.cache / "files"
        self.files.mkdir(parents=True, exist_ok=True)
        if not self.env_file.exists():
            write_private(self.env_file, "")
        else:
            os.chmod(str(self.env_file), 0o600)

    # ---------------------------------------------------------------- compose

    def compose_env(self, images=None):
        env = dict(os.environ)
        env.update({
            "FLOW_PROJECT": self.project(),
            "FLOW_ROOT": str(self.root or self.p.dir),
            "FLOW_STACK_DIR": str(self.p.dir),
            "FLOW_WEB_PORT": str(self.web_port),
            "FLOW_DB_PORT": str(self.db_port or ""),
            "FLOW_SITE_URL": self.url,
            "FLOW_HTTPS_ENABLED": "true" if self.is_https(self.slot) else "false",
            "FLOW_ENV_FILE": str(self.p.env_file if self.p.env_file and self.p.env_file.exists() else self.empty),
            "FLOW_SLOT_ENV_FILE": str(self.env_file),
            "FLOW_SLOT_FILES": str(self.files),
        })
        for app in self.web_app_urls():
            env["FLOW_WEB_%s_URL" % env_name(app["name"])] = app["url"]
        for st in self.p.stores:
            if st.port_base is not None:
                env["FLOW_%s_PORT" % env_name(st.id)] = str(int(st.port_base) + self.slot)
        for m in self.p.mocks:
            ctx = self.mock_context(m)
            env["FLOW_MOCK_%s_URL" % env_name(m["name"])] = ctx["url"]
            env["FLOW_MOCK_%s_PORT" % env_name(m["name"])] = str(ctx["port"])
        for name, spec in self.p.raw["images"].items():
            env["FLOW_IMAGE_%s" % re.sub(r"\W", "_", name).upper()] = (images or {}).get(name) or spec["image"]
        return env

    def override_file(self, mounts):
        """Overlay mounts go in a generated compose file, so the profile's compose file never needs placeholders."""
        f = self.cache / "overlays.compose.json"
        services = {}
        for service, source, target in mounts:
            services.setdefault(service, {"volumes": []})["volumes"].append(
                {"type": "bind", "source": str(source), "target": target, "read_only": True})
        f.write_text(json.dumps({"services": services}, indent=2))
        return f

    # ---------------------------------------------------------------- mocks and wiring to other repositories

    def wiring_file(self):
        return self.cache / "flow.compose.json"

    def mock_context(self, m):
        return flowmocks.context(m, self.p.dir, self.slot, self.cache)

    def app_services(self):
        """The services of the profile's own compose file: every one gets a mock's variables unless it says `to`."""
        r = run(["docker", "compose", "-p", self.project(), "-f", str(self.p.compose), "config", "--services"],
                check=False, env=self.compose_env())
        mocks = set(flowmocks.service_names(self.p.mocks))
        return [l.strip() for l in (r.stdout or "").splitlines() if l.strip() and l.strip() not in mocks]

    def uses_env(self):
        """The variables `uses` gives this stack's services from the sibling slots the caller names in
        FLOW_STACK_USES: [(its `to`, or None for the default services, {VAR: value})]. A repository that is not
        running is reported and left out."""
        uses = self.p.raw.get("uses") or []
        if not uses:
            return {}
        try:
            siblings = json.loads(os.environ.get("FLOW_STACK_USES") or "{}")
        except ValueError:
            raise StackError("FLOW_STACK_USES is not JSON")
        found = []
        for u in uses:
            sib = siblings.get(u.get("repo"))
            if not isinstance(sib, dict):
                info("uses %s: its slot is not running for this change, so its variables are left out" % u.get("repo"))
                continue
            values = {k: sib.get(k, "") for k in ("url", "api", "web_port", "slot")}
            values["api_docker"] = re.sub(r"//(localhost|127\.0\.0\.1)([:/]|$)", r"//host.docker.internal\2",
                                          str(values["api"]))
            env = {k: re.sub(r"\{(url|api|web_port|slot|api_docker)\}", lambda h: str(values[h.group(1)]), str(v))
                   for k, v in (u.get("env") or {}).items()}
            found.append((u.get("to"), env))
        return found

    def write_wiring(self):
        """The generated compose file with the slot's mocks and what they and `uses` give the app's services. A
        profile with neither has none, so its compose commands are what they always were."""
        f = self.wiring_file()
        uses = self.uses_env()
        published = [p for p in self.p.pages if not p["mock"]]
        if not self.p.mocks and not uses and not self.p.web_apps and not published:
            if f.exists():
                f.unlink()
            return None
        everyone = []

        def targets(m):
            if m.get("to"):
                return list(m["to"])
            if self.p.raw.get("env_services"):
                return list(self.p.raw["env_services"])
            if not everyone:
                everyone.extend(self.app_services())
            return everyone
        try:
            data = flowmocks.wiring(self.p.mocks, self.p.dir, self.slot, self.cache, targets)
        except flowmocks.MockError as e:
            raise StackError(str(e))
        for to, env in uses:
            for svc in targets({"to": to}):
                data["services"].setdefault(svc, {}).setdefault("environment", {}).update(env)
        if self.p.web_apps:
            conf = self.cache / "router.conf"
            conf.write_text(router_config(self.p.web_apps))
            data["services"][ROUTER] = {"image": ROUTER_IMAGE, "ports": ["127.0.0.1:%d:8080" % self.web_port],
                                        "volumes": ["%s:/etc/nginx/conf.d/default.conf:ro" % conf],
                                        "labels": {"flow.router": "web_apps"}}
        if published:
            have = set(self.app_services())
            for page in published:
                if page["service"] not in have:
                    raise StackError("page %r names the service %s, which %s does not have (its services: %s)"
                                     % (page["name"], page["service"], self.p.compose, ", ".join(sorted(have)) or "none"))
                # Published as a mock's port is: per slot, on 127.0.0.1 only.
                data["services"].setdefault(page["service"], {}).setdefault("ports", []).append(
                    "127.0.0.1:%d:%d" % (page["port_base"] + self.slot, page["port"]))
        f.write_text(json.dumps(data, indent=2))
        return f

    def home_url(self):
        """The page the browser pane opens first: the profile's `home` on the slot's URL; None without one."""
        return self.url.rstrip("/") + self.p.home if self.p.home else None

    def web_app_urls(self):
        """[{name, url, main}] for the profile's web apps in this slot; empty without `web_apps`. Behind an HTTPS
        tunnel only the main app has a public address."""
        apps = self.p.web_apps
        if not apps:
            return []
        out = [{"name": apps[0]["name"], "url": self.url, "main": True}]
        if not self.is_https(self.slot):
            out += [{"name": a["name"], "url": app_url(self.url, a["name"]), "main": False} for a in apps[1:]]
        return out

    def page_url(self, page):
        """A `pages` entry's address in this slot: its mock's, or `<id>.localhost` on its own published port."""
        if page["mock"]:
            mock = next(m for m in self.p.mocks if m["name"] == page["mock"])
            base = self.mock_context(mock)["url"]
        else:
            base = "http://%s.localhost:%d" % (page["id"], page["port_base"] + self.slot)
        return base + page["path"]

    def pages(self, running):
        """The slot's pages beyond the app, for the browser pane's named tabs (app/src/shared/pane-tabs.ts StackPage):
        the profile's other web apps, the mail catcher (a mock's, else the machine's own when it answers), and the
        services listed in `pages`. `count` is how many emails the inbox holds, read as `flow stack mocks` reads it
        (only while the slot runs). Ports never reach the UI's words; `url` carries the address."""
        found = [{"id": a["name"], "name": plain_name(a["name"]), "kind": "app", "url": a["url"]}
                 for a in self.web_app_urls()[1:]]
        catchers = [m for m in self.p.mocks if mail_catcher(m)]
        for m in catchers:
            report = flowmocks.inspect(m, self.mock_context(m), self, running)
            found.append(dict({"id": m["name"], "name": "Mail inbox", "kind": "mail", "url": report["url"]},
                              **({"count": report["count"]} if running else {})))
        ports = mail_ports(self.p)
        if ports and not catchers and port_open(ports[1]):
            page = {"id": "mail", "name": "Mail inbox", "kind": "mail", "url": "http://localhost:%d" % ports[1]}
            if running:
                page["count"] = len(flowmocks.mailhog_emails({"port": ports[1]}))
            found.append(page)
        found += [{"id": p["id"], "name": p["name"], "kind": "tool", "url": self.page_url(p)} for p in self.p.pages]
        # Ids are unique within the slot: a web app and a mail mock of one name (an older profile) keep apart.
        seen = set()
        for page in found:
            base, n = page["id"], 2
            while page["id"] in seen:
                page["id"], n = "%s-%d" % (base, n), n + 1
            seen.add(page["id"])
        return found

    def check_variables(self):
        """Names every ${FLOW_...} the compose file uses that flow does not set. Docker would quietly use a blank
        and then fail with something unrelated, such as a service with no image."""
        env = self.compose_env()
        provided = sorted(k for k in env if k.startswith("FLOW_") and k not in os.environ)
        unknown = sorted(set(re.findall(r"\$\{?(FLOW_[A-Z0-9_]+)", self.p.compose.read_text())) - set(env))
        if unknown:
            raise StackError("%s uses %s, which flow does not set. It sets: %s (see STACK.md)"
                             % (self.p.compose, ", ".join(unknown), ", ".join(provided)))

    def compose(self, *args, images=None, mounts=None, check=True, capture=True):
        files = ["-f", str(self.p.compose)]
        override = self.cache / "overlays.compose.json"
        if mounts is not None:
            override = self.override_file(mounts)
        if override.exists():
            files += ["-f", str(override)]
        if self.wiring_file().exists():
            files += ["-f", str(self.wiring_file())]
        return run(["docker", "compose", "-p", self.project()] + files + list(args), check=check, capture=capture,
                   env=self.compose_env(images))

    def compose_down(self, images=None, capture=True):
        """Removes the slot's containers and network, keeping its named volumes. `down` alone leaves each container's
        unnamed volumes behind (a folder a compose file mounts with no name, one the image declares), a new set
        every time the slot is reset or stopped; `rm --volumes` takes exactly those, and `down -v` would take the
        named ones too."""
        self.compose("rm", "--stop", "--force", "--volumes", images=images, check=False, capture=capture)
        self.compose("down", "--remove-orphans", images=images, check=False, capture=capture)

    def check_ports(self, images=None):
        """Refuses a stack that would listen beyond this machine: Docker's published ports bypass host firewalls
        such as ufw, so a port on 0.0.0.0 is open to anyone who can reach the machine."""
        cfg = json.loads(self.compose("config", "--format", "json", images=images).stdout)
        problems = []
        for name, svc in (cfg.get("services") or {}).items():
            if self.p.web_apps and name != ROUTER and any(
                    str(p.get("published") if isinstance(p, dict) else "") == str(self.web_port)
                    for p in svc.get("ports") or []):
                raise StackError("%s publishes the slot's web port, which flow's router takes for the profile's "
                                 "web_apps; remove that port from %s's ports in %s" % (name, name, self.p.compose))
            if svc.get("network_mode") == "host":
                problems.append("%s uses host networking" % name)
            for port in svc.get("ports") or []:
                host = port.get("host_ip") if isinstance(port, dict) else None
                if port.get("published") and host not in LOCAL_HOSTS:
                    problems.append("%s publishes port %s on %s" % (name, port.get("published"), host or "every interface"))
        if problems:
            raise StackError("refusing to start: %s. Publish ports as \"127.0.0.1:<port>:<port>\" in %s so only this "
                             "machine can reach them (use an SSH tunnel from elsewhere)."
                             % ("; ".join(problems), self.p.compose))

    # ---------------------------------------------------------------- images

    def pick_images(self, build):
        """The image each `images` entry runs from. `--build` makes this worktree's own. Otherwise an image built
        from a Dockerfile is shared by every slot and setup on this machine, keyed by its Dockerfile and the
        dependency files it installs from (lockfiles), so a lockfile change builds a new one and nothing else
        does. An image runs only for the dependencies it was built for: flow labels each it builds with its key
        (`flow.build-key`). One without that label (the profile's own image, built by hand or before flow keyed its
        images) says nothing about what it holds, so it runs only while this worktree's key is the main checkout's,
        which it was presumably built from; a branch that changes the dependencies gets an image of its own."""
        tag = "flow-%s-%s" % (self.p.name, slugify(Path(self.root).name))
        images, built = {}, False
        for name, spec in self.p.raw["images"].items():
            own = "%s-%s:latest" % (tag, slugify(name))
            has = lambda image: ok(["docker", "image", "inspect", image])
            if not spec.get("dockerfile"):
                has(own) or has(spec["image"])   # the checks flow has always made, in order (tests/stack_test.py)
                images[name] = own if has(own) else spec["image"]
            elif build:
                self.build_image(name, spec, own, self.build_key(spec), own=True)
                images[name] = own
            else:
                key = self.build_key(spec)
                cached = "flow-%s-%s:deps-%s" % (self.p.name, slugify(name), key)
                # The worktree's own `--build` image, unless it was built for other dependencies (one an older flow
                # built carries no key, and runs as before).
                if has(own) and self.image_key(own) in ("", key):
                    images[name] = own
                elif has(cached):
                    images[name] = cached
                elif has(spec["image"]) and self.runs_as_is(spec, key):
                    images[name] = spec["image"]
                else:
                    self.build_image(name, spec, cached, key)
                    # The profile's name follows flow's newest build, but never replaces an image flow did not build.
                    if not has(spec["image"]) or self.image_key(spec["image"]):
                        run(["docker", "tag", cached, spec["image"]])
                    images[name] = cached
                    built = True
            if not has(images[name]):
                hint = " run: flow stack up --build" if spec.get("dockerfile") else ""
                raise StackError("image %s not found;%s" % (images[name], hint))
        if built:
            # A new image makes an older one spare; the ones this slot is about to run are kept whatever their age.
            self.prune_images(keep=set(images.values()))
        return images

    def image_key(self, image):
        """The dependencies' key an image was built for (its `flow.build-key` label), or "" when it has none."""
        found = out(["docker", "image", "inspect", "--format", '{{index .Config.Labels "flow.build-key"}}', image])
        return "" if found == "<no value>" else found

    def runs_as_is(self, spec, key):
        """Whether the profile's own image can run for this worktree's dependencies (`key`): one flow built says
        which it holds; one without a key is taken to hold the main checkout's, so it runs only when this worktree's
        are the same. Without a main checkout to compare with, it runs as it always did."""
        found = self.image_key(spec["image"])
        if found:
            return found == key
        main = self.main_checkout()
        if not main or not main.is_dir() or main.resolve() == Path(self.root).resolve():
            return True
        try:
            same = self.build_key(spec, root=main) == key
        except OSError:
            return True
        if not same:
            info("%s was built without a record of its dependencies, and this worktree's differ from the main "
                 "checkout's; building an image for them" % spec["image"])
        return same

    def main_checkout(self):
        """The repository's main checkout: the profile's `main_checkout`, else the one this worktree was added from."""
        if self.p.main:
            return self.p.main
        common = out(["git", "-C", str(self.root), "rev-parse", "--git-common-dir"])
        if not common:
            return None
        common = Path(common) if Path(common).is_absolute() else Path(self.root) / common
        return common.parent if common.name == ".git" else None

    def prunable_images(self, keep=()):
        """The app images flow built for this stack (`flow-<stack>-<image>:deps-<key>`, labelled flow.build-key)
        beyond the newest two of each image, leaving any image a container uses and `keep`: [{image, size,
        created}], newest first. Nothing else is ever listed: not another stack's, not an image flow did not label."""
        if not builds_images(self.p):
            return []
        listing = out(["docker"] + SHARED_IMAGES)
        if not shared_images(self.p, listing):
            return []
        used = set(out(["docker", "ps", "-a", "--format", "{{.Image}}"]).split()) | set(keep)
        return older_images(self.p, listing, used)

    def prune_images(self, keep=()):
        """Removes the images prunable_images lists, by tag and never forced: Docker refuses one a container
        still uses."""
        for r in self.prunable_images(keep):
            if ok(["docker", "image", "rm", r["image"]]):
                info("removed the older app image %s (%s)" % (r["image"], r["size"]))

    LOCKFILES = ("package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb",
                 "poetry.lock", "Pipfile.lock", "uv.lock", "pdm.lock", "Gemfile.lock", "composer.lock", "go.sum",
                 "Cargo.lock", "mix.lock", "packages.lock.json")

    def build_key(self, spec, root=None):
        """A hash of what an image's dependencies come from: its Dockerfile, build args, the lockfiles at the
        context's top, `requirements*.txt`, and the files the Dockerfile copies in by name before the code. `root`:
        another checkout's (the main one's), else this worktree's."""
        dockerfile = Path(self.build_path(spec["dockerfile"], root))
        context = Path(self.build_path(spec.get("context", "."), root))
        text = dockerfile.read_text() if dockerfile.is_file() else ""
        h = hashlib.sha256(text.encode())
        h.update(json.dumps(spec.get("build_args") or {}, sort_keys=True).encode())
        if spec.get("target"):
            h.update(("target=%s" % spec["target"]).encode())
        files = {p for p in context.glob("requirements*.txt")} | {context / n for n in self.LOCKFILES}
        for line in text.splitlines():
            words = line.split()
            if len(words) < 3 or words[0].upper() not in ("COPY", "ADD") or any(w.startswith("--from") for w in words):
                continue
            for src in (w for w in words[1:-1] if not w.startswith("--") and w not in (".", "./", "*")):
                path = context / src
                if path.is_file():
                    files.add(path)
                elif path.is_dir():
                    inside = [f for f in path.rglob("*") if f.is_file()]
                    files.update(inside if len(inside) <= 200 else [])
        for f in sorted(f for f in files if f.is_file()):
            h.update(str(f.relative_to(context) if context in f.parents else f.name).encode())
            h.update(f.read_bytes())
        return h.hexdigest()[:12]

    def image_labels(self, key, own):
        """What an image Flow builds says about itself, so what may remove it never has to guess from its name
        (lib/flowstorage.py): the dependencies it was built for, its stack and, on a worktree's own (`own`), the
        worktree and the repository it belongs to."""
        labels = {"flow.build-key": key, "flow.stack": self.p.name}
        if own:
            labels["flow.worktree"] = str(self.root)
            labels["flow.repository"] = out(["git", "-C", str(self.root), "rev-parse", "--path-format=absolute",
                                             "--git-common-dir"])
        return {k: v for k, v in labels.items() if v}

    def build_image(self, name, spec, target, key=None, own=False):
        """Builds an image, saying how long it should take from the last build of it on this machine (in the
        app too, as a step of the setup when one is running), and remembers how long this one took."""
        times_file = self.p.state / "build-times.json"
        try:
            times = json.loads(times_file.read_text())
        except (OSError, ValueError):
            times = {}
        what = "the app image" if len(self.p.raw["images"]) == 1 else "the %s image" % name
        last = times.get(name)
        step = ("Building %s, about %d min" % (what, max(1, math.ceil(last / 60.0))) if last is not None else
                "Building %s (the first build here can take several minutes)" % what)
        info("%s: %s from %s" % (step, target, self.root))
        report_step(step)
        args = ["docker", "build", "-t", target, "-f", self.build_path(spec["dockerfile"])]
        for k, v in self.image_labels(key, own).items():
            args += ["--label", "%s=%s" % (k, v)]
        if spec.get("target"):
            # A multi-stage Dockerfile's development stage, when its last stage is the production one.
            args += ["--target", spec["target"]]
        for k, v in (spec.get("build_args") or {}).items():
            args += ["--build-arg", "%s=%s" % (k, v)]
        with storage_in_use(self.machine_state):
            started = time.time()
            run(args + [self.build_path(spec.get("context", "."))], capture=False)
        times[name] = round(time.time() - started)
        self.p.state.mkdir(parents=True, exist_ok=True)
        times_file.write_text(json.dumps(times, indent=1) + "\n")

    def build_path(self, path, root=None):
        """An image's `dockerfile` or `context`: in the worktree (or `root`), or in the stack folder as
        `{stack}/...` (a Dockerfile the repository lacks or cannot build with; an absolute path would break on
        another machine the private folder syncs to)."""
        if path.startswith("{stack}"):
            return str(self.p.dir) + path[len("{stack}"):]
        return str(Path(root or self.root) / path)

    # ---------------------------------------------------------------- overlays

    def prepare_overlays(self, skip):
        """Each overlay takes the worktree's copy of a file, applies a patch and line settings to it, and mounts
        the result read-only over the file in a container. The worktree itself is never changed."""
        mounts = []
        for i, o in enumerate(self.p.raw["overlays"]):
            label = o.get("name") or o["path"]
            if skip:
                info("overlay %s: skipped (--no-overlays)" % label)
                continue
            src = Path(self.root) / o["path"]
            if not src.is_file():
                info("overlay %s: %s not found in this worktree; running without it" % (label, o["path"]))
                continue
            patch = self.overlay_patch(o)
            if patch is None and not o.get("set_lines"):
                info("overlay %s: nothing to apply" % label)
                continue
            if patch is not None and not ok(["git", "-C", str(self.root), "diff", "--quiet", "--", o["path"]]):
                info("overlay %s: skipped, this worktree has its own edits to %s" % (label, o["path"]))
                continue
            dest = self.cache / ("overlay-%d-%s" % (i, src.name))
            if patch is not None:
                for leftover in (dest, Path(str(dest) + ".orig"), Path(str(dest) + ".rej")):
                    if leftover.exists():
                        leftover.unlink()
                r = run(["patch", "-s", "-f", "-o", str(dest), str(src)], check=False, input=patch)
                for leftover in (Path(str(dest) + ".orig"), Path(str(dest) + ".rej")):
                    if leftover.exists():
                        leftover.unlink()
                if r.returncode != 0:
                    if dest.exists():
                        dest.unlink()
                    info("overlay %s: patch no longer applies to this worktree's %s; running without it"
                         % (label, o["path"]))
                    continue
            else:
                shutil.copyfile(str(src), str(dest))
            self.apply_set_lines(o, dest, label)
            mounts.append((o["service"], dest, o["target"]))
            info("overlay %s: applied (worktree file untouched)" % label)
        return mounts

    def overlay_patch(self, o):
        """The patch text: the main checkout's uncommitted diff of the same file when "patch_from_main" is set
        (saved to the patch file so it survives a clean main checkout), else the patch file, else None."""
        spec = o.get("patch") or {}
        saved = self.p.dir / spec["file"] if spec.get("file") else None
        if spec.get("from_main") and self.p.main and ok(["git", "-C", str(self.p.main), "rev-parse", "--git-dir"]):
            diff = out(["git", "-C", str(self.p.main), "diff", "--", o["path"]])
            if diff and saved:
                saved.write_text(diff + "\n")
            if diff:
                return diff + "\n"
        if saved and saved.is_file() and saved.read_text().strip():
            return saved.read_text()
        return None

    def apply_set_lines(self, o, dest, label):
        """Sets `key: value` pairs from a file by key on top of the patched file, so they keep working when the
        patch's context drifts. "line" is the line's format, e.g. "  {key}: {value},"."""
        spec = o.get("set_lines")
        if not spec:
            return
        f = self.p.dir / spec["file"]
        if not f.is_file():
            return
        fmt = spec.get("line", "{key}: {value}")
        prefix, _, rest = fmt.partition("{key}")
        sep, _, suffix = rest.partition("{value}")
        text = dest.read_text()
        for line in f.read_text().splitlines():
            if not line.strip() or line.strip().startswith("#") or ":" not in line:
                continue
            key, value = line.split(":", 1)
            key, value = key.strip(), value.strip().rstrip(",").strip()
            # The whole line must have the format's shape, so a key that opens a block (`  key: {`) is left alone.
            pattern = re.compile(r"^%s%s%s.*%s$" % (re.escape(prefix), re.escape(key), re.escape(sep),
                                                     re.escape(suffix)), re.M)
            if pattern.search(text):
                text = pattern.sub(lambda _: fmt.format(key=key, value=value), text)
                info("overlay %s: %s set to %s" % (label, key, value))
            else:
                info("overlay %s: %s not found in %s, skipped" % (label, key, o["path"]))
        dest.write_text(text)

    # ---------------------------------------------------------------- baseline and data

    def main_container(self, service):
        project = (self.p.raw.get("baseline") or {}).get("main_project")
        if not project:
            return ""
        lines = out(["docker", "ps", "-a", "-q", "--filter", "label=com.docker.compose.project=%s" % project,
                     "--filter", "label=com.docker.compose.service=%s" % service]).splitlines()
        return lines[0] if lines else ""

    def main_volume(self, service, path):
        container = self.main_container(service) if service else ""
        vol = ""
        if container:
            vol = out(["docker", "inspect", container, "--format",
                       '{{range .Mounts}}{{if eq .Destination "%s"}}{{.Name}}{{end}}{{end}}' % path])
        compose = (self.p.raw.get("baseline") or {}).get("main_compose")
        if not vol and compose and Path(os.path.expanduser(compose)).is_file():
            cfg = run(["docker", "compose", "-f", os.path.expanduser(compose), "config", "--format", "json"],
                      check=False).stdout or "{}"
            try:
                c = json.loads(cfg)
            except ValueError:
                c = {}
            for v in ((c.get("services") or {}).get(service) or {}).get("volumes") or []:
                if v.get("type") == "volume" and v.get("target") == path:
                    vol = ((c.get("volumes") or {}).get(v.get("source")) or {}).get("name", "")
                    break
        return vol if vol and ok(["docker", "volume", "inspect", vol]) else ""

    def copy_volume(self, src, dst):
        run(["docker", "run", "--rm", "-v", "%s:/from:ro" % src, "-v", "%s:/to" % dst, HELPER_IMAGE, "sh", "-c",
             "cp -a /from/. /to/"])

    def primary(self):
        return self.p.stores[0] if self.p.stores else None

    def store(self, sid):
        return next((st for st in self.p.stores if st.id == sid), None)

    # The first store's operations under the names they had when Postgres was the only store.
    def pg(self, container, *args, input=None, check=False, store=None):
        db = (store or self.primary()).spec
        return run(["docker", "exec"] + (["-i"] if input is not None else []) + [container] + list(args)
                   + ["-U", db["user"], "-d", db["name"]], check=check, input=input)

    def wait_for_pg(self, container):
        self.primary().wait(self, container)

    def temp_pg(self, volume):
        return self.primary().temp(self, volume)

    def restore_dump(self, container, stream):
        self.primary().load(self, container, stream)

    def save_kept(self, db):
        self.primary().save_kept(self, db)

    def restore_kept(self, db):
        self.primary().restore_kept(self, db)

    def apply_seeds(self, db):
        self.primary().seed(self, db)

    def record_baseline(self, source):
        (self.p.state / "baseline-created").write_text(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()) + "\n")
        (self.p.state / "baseline-source").write_text(source + "\n")

    def snapshot(self, store):
        """Copies the main checkout's store into its baseline: a running database is dumped and restored, anything
        else is copied as a volume. Returns the main volume's name."""
        src_vol = self.main_volume(store.service, store.path)
        if not src_vol:
            if store.legacy:
                raise StackError("could not find the main stack's database volume; set baseline.main_project and "
                                 "baseline.main_compose in stack.json, or load a dump with "
                                 "`flow stack baseline import`")
            raise StackError("could not find the main stack's volume for the %s; set baseline.main_project and "
                             "baseline.main_compose in stack.json, give it \"baseline\": \"empty\", or load one with "
                             "`flow stack baseline import %s`" % (store.label(), "<file>" if store.primary
                                                                  else "%s=<file>" % store.id))
        run(["docker", "volume", "rm", store.baseline_volume], check=False)
        run(["docker", "volume", "create", store.baseline_volume])
        src = self.main_container(store.service) if store.logical else ""
        if src and out(["docker", "inspect", src, "--format", "{{.State.Running}}"]) == "true":
            info("baseline: snapshotting the running main %s (%s) with %s" % (
                store.label(), src_vol, {"postgres": "pg_dump", "mysql": "mysqldump"}.get(store.kind, "mongodump")))
            tmp = store.temp(self, store.baseline_volume)
            store.snapshot_running(self, src, tmp)
            stop_container(tmp)
        else:
            info("baseline: copying the %s main %s volume (%s)" % ("stopped" if store.logical else "", store.label(),
                                                                    src_vol) if store.logical else
                 "baseline: copying the main %s volume (%s)" % (store.label(), src_vol))
            self.copy_volume(src_vol, store.baseline_volume)
        return src_vol

    def baseline_refresh(self):
        """Re-snapshots the baseline of every store that comes from the main checkout, and the other volumes it names."""
        stores = [st for st in self.p.stores if st.mode == "main"] or [st for st in self.p.stores if st.mode != "empty"]
        sources = [self.snapshot(st) for st in stores]
        for v in self.p.raw["volumes"]:
            frm = v.get("baseline_from")
            if not frm:
                continue
            target = self.p.baseline_volume(v["volume"])
            run(["docker", "volume", "rm", target], check=False)
            run(["docker", "volume", "create", target])
            src = self.main_volume(frm["service"], frm["path"])
            if src:
                self.copy_volume(src, target)
        self.record_baseline(", ".join(sources) or "nothing")
        info("baseline: ready")

    def named_files(self, specs, what):
        """`<id>=<file>` arguments: (store or None, the `volumes` entry's name, file)."""
        found = []
        for spec in specs:
            name, _, path = spec.partition("=")
            store = self.store(slugify(name))
            if store is None and name not in {v["volume"] for v in self.p.raw["volumes"]}:
                raise StackError("unknown volume or missing archive: %s" % spec)
            if what == "import" and not Path(path).is_file():
                raise StackError("unknown volume or missing archive: %s" % spec)
            found.append((store, name, path))
        return found

    def split_baseline_args(self, args):
        """The first store's file (positional), and the named ones. A first argument that names a store or volume
        (`cache=redis.rdb`) is a named one, for a stack whose first file is not given."""
        if args and "=" in args[0] and (self.store(slugify(args[0].split("=", 1)[0]))
                                        or args[0].split("=", 1)[0] in {v["volume"] for v in self.p.raw["volumes"]}):
            return None, list(args)
        return args[0], list(args[1:])

    def baseline_import(self, dump_file, volumes=()):
        """Loads a baseline file (`pg_dump -Fc` for Postgres; see STACK.md for the others) as the first store's
        baseline, and `<id>=<file>` for the other stores and `<volume>=<tar file>` for the profile's other baseline
        volumes. How the files got here (another machine, a migration) is not flow's concern."""
        if dump_file is not None:
            dump_file = Path(dump_file)
            if not dump_file.is_file():
                raise StackError("no such dump: %s" % dump_file)
            if not self.primary():
                raise StackError("this stack keeps no data")
        named = self.named_files(volumes, "import")
        if dump_file is not None:
            self.primary().import_file(self, dump_file)
        for store, name, path in named:
            if store:
                store.import_file(self, path)
                continue
            target = self.p.baseline_volume(name)
            run(["docker", "volume", "rm", target], check=False)
            run(["docker", "volume", "create", target])
            untar(target, path)
        files = ([dump_file.name] if dump_file is not None else []) + [Path(f).name for st, _, f in named if st]
        self.record_baseline("import %s" % ", ".join(files))
        info("baseline: ready")

    def baseline_export(self, dump_file, volumes=()):
        """Writes the first store's baseline to `dump_file`, the named stores' and baseline volumes' to theirs, for
        `baseline import` on another machine."""
        primary = self.primary()
        named = self.named_files(volumes, "export")
        if dump_file is not None:
            if not primary or not ok(["docker", "volume", "inspect", primary.baseline_volume]):
                raise StackError("no baseline to export")
            primary.export_file(self, dump_file)
        for store, name, path in named:
            source = store.baseline_volume if store else self.p.baseline_volume(name)
            if not ok(["docker", "volume", "inspect", source]):
                continue
            if store:
                store.export_file(self, path)
            else:
                tar(source, path)
        info("baseline: exported to %s" % (dump_file or ", ".join(p for _, _, p in named)))

    def ensure_baseline(self):
        missing = [st for st in self.p.stores if st.mode != "empty"
                   and not ok(["docker", "volume", "inspect", st.baseline_volume])]
        if not missing:
            return
        if any(st.mode == "main" for st in missing):
            self.baseline_refresh()
            missing = [st for st in missing if st.mode != "main"]
        if missing:
            first = missing[0]
            raise StackError("no baseline yet; load one with `flow stack baseline import <dump>`" if first.primary
                             else "no baseline yet for the %s; load one with `flow stack baseline import %s=<file>`, "
                             "or give it \"baseline\": \"empty\"" % (first.label(), first.id))

    def db_container(self, store=None):
        store = store or self.primary()
        lines = (self.compose("ps", "-q", store.service, check=False).stdout or "").split()
        return lines[0] if lines else ""

    def volume_name(self, volume):
        return "%s_%s" % (self.project(), volume)

    def reset_data(self, images, mounts):
        for st in self.p.stores:
            st.clear_kept(self)
        for st in self.p.stores:
            if not (st.keep or st.legacy) or not ok(["docker", "volume", "inspect", self.volume_name(st.volume)]):
                continue
            if not st.served:
                st.save_kept(self, None)
                continue
            self.compose("up", "-d", "--no-deps", st.service, images=images, mounts=mounts, check=False)
            db = self.db_container(st)
            if db:
                st.wait(self, db)
                st.save_kept(self, db)
        self.compose_down(images)
        # Environment overrides and the files folder are part of the slot's state, so a reset clears them.
        if self.env_file.read_text().strip() or any(self.files.iterdir()):
            info("slot %d: clearing its environment overrides and files" % self.slot)
        write_private(self.env_file, "")
        if self.given_file.exists():
            self.given_file.unlink()
        shutil.rmtree(str(self.files), ignore_errors=True)
        self.files.mkdir(parents=True, exist_ok=True)
        resets = [v["volume"] for v in self.p.raw["volumes"] if v.get("reset")]
        gone = [self.volume_name(st.volume) for st in self.p.stores] + [self.volume_name(v) for v in resets]
        if gone:
            run(["docker", "volume", "rm"] + gone, check=False)
        for st in self.p.stores:
            self.create_volume(self.volume_name(st.volume), st.volume)
            # An empty store starts empty until a baseline is imported for it.
            if st.mode != "empty" or ok(["docker", "volume", "inspect", st.baseline_volume]):
                self.copy_volume(st.baseline_volume, self.volume_name(st.volume))
        for v in self.p.raw["volumes"]:
            if v.get("baseline_from") and not ok(["docker", "volume", "inspect", self.volume_name(v["volume"])]):
                self.create_volume(self.volume_name(v["volume"]), v["volume"])
                if ok(["docker", "volume", "inspect", self.p.baseline_volume(v["volume"])]):
                    self.copy_volume(self.p.baseline_volume(v["volume"]), self.volume_name(v["volume"]))
        for st in self.p.stores:
            if not st.served:
                st.restore_kept(self, None)
                st.seed(self, None)
                continue
            self.compose("up", "-d", "--no-deps", st.service, images=images, mounts=mounts)
            db = self.db_container(st)
            st.wait(self, db)
            st.restore_kept(self, db)
            st.seed(self, db)
        created = self.p.state / "baseline-created"
        if not self.p.stores:
            info("slot %d: reset (this stack keeps no data)" % self.slot)
        elif not created.exists() and all(st.mode == "empty" for st in self.p.stores):
            info("slot %d: data reset; its stores start empty" % self.slot)
        else:
            info("slot %d: data reset to the baseline (%s)" % (self.slot, created.read_text().strip()
                                                               if created.exists() else "unknown date"))

    def create_volume(self, name, short):
        run(["docker", "volume", "create", "--label", "com.docker.compose.project=%s" % self.project(),
             "--label", "com.docker.compose.volume=%s" % short, "--label", "flow.stack=%s" % self.p.name,
             "--label", "flow.slot=%d" % self.slot, name])

    # ---------------------------------------------------------------- app

    def wait_for_app(self):
        """Ready means every service the app needs answers: each `health` entry passes (a path on the web port,
        or a command in a service's container), and every container is up, healthy where compose gives it a
        healthcheck, or finished cleanly when it runs once. Waits up to the longest entry's timeout."""
        info("waiting for the app (migrations and first-time bundling can take a few minutes)")
        deadline = time.time() + max([int(c.get("timeout", 360)) for c in self.p.raw["health"]] or [360])
        settling = Settling()
        while True:
            report = self.health_report()
            failing = [r for r in report if not r["ok"]]
            if not failing:
                info("slot %d: ready (%s)" % (self.slot, ", ".join(r["check"] for r in report)))
                self.note_ready(self.slot)
                return True
            why = settling.why(failing, time.time())
            if time.time() > deadline or why:
                info("slot %d: not ready: %s%s; check: flow stack logs %s" % (
                    self.slot, "; ".join("%s %s" % (r["check"], r["detail"]) for r in failing),
                    " (%s, so flow stopped waiting)" % why if why else "", failing[0].get("service") or ""))
                return False
            time.sleep(3)

    def health_report(self):
        """Each readiness check once: [{"check", "ok", "detail", "service"}]."""
        report = []
        for check in self.p.raw["health"]:
            if check.get("command"):
                container = self.service_container(check.get("service") or "")
                rc = run(["docker", "exec", container, "sh", "-c", check["command"]], check=False,
                         quiet=True).returncode if container else None
                report.append({"check": "%s: %s" % (check.get("service"), check["command"]), "ok": rc == 0,
                               "service": check.get("service"),
                               "detail": "is not running" if container is None else "exits %s" % rc})
            else:
                # A web app other than the main one: its hostname, which the router picks it by.
                host = "%s.localhost" % check["app"] if check.get("app") else "localhost"
                status = http_status("http://%s:%d%s" % (host, self.web_port, check["path"]))
                want = int(check.get("status", 200))
                report.append({"check": "%s %s" % (check["app"], check["path"]) if check.get("app") else check["path"],
                               "ok": status == want, "status": status,
                               "detail": "answers %s" % status if status == want else
                               "answers %s, not %d" % (status or "nothing", want)})
        for c in self.containers():
            state, health, code = c.get("State"), c.get("Health") or "", c.get("ExitCode")
            ok = state == "running" and health in ("", "healthy") or state == "exited" and code == 0
            detail = health if state == "running" else "exited with %s" % code if state == "exited" else state
            report.append({"check": c.get("Service"), "ok": ok, "detail": detail, "service": c.get("Service")})
        return report

    def missing_dependency(self):
        """The dependency a service of the slot stopped on, read from the end of its log: {service, name, line}, or
        None. The services not ready are read first. A slot whose image was built for other dependencies (a branch
        that adds a package) fails this way, and building the image again from the worktree fixes it."""
        report = self.health_report()
        services = [c.get("Service") for c in self.containers() if c.get("Service")]
        failing = [r["service"] for r in report if not r["ok"] and r.get("service")]
        for service in list(dict.fromkeys(failing + services)):
            text = self.compose("logs", "--no-color", "--no-log-prefix", "--tail", "200", service, check=False)
            found = missing_dependency_in((text.stdout or "") + (text.stderr or ""))
            if found:
                return dict(found, service=service)
        return None

    def containers(self):
        """This slot's containers as `docker compose ps -a --format json` gives them (one JSON object per line on
        recent Compose, a JSON list on older ones)."""
        text = (self.compose("ps", "-a", "--format", "json", check=False).stdout or "").strip()
        if text.startswith("["):
            try:
                return json.loads(text)
            except ValueError:
                return []
        rows = []
        for line in text.splitlines():
            try:
                rows.append(json.loads(line))
            except ValueError:
                pass
        return rows

    def service_container(self, service):
        lines = (self.compose("ps", "-q", service, check=False).stdout or "").split()
        return lines[0] if lines else None

    # ---------------------------------------------------------------- tunnel

    def tunnel_pid(self):
        try:
            pid = int((self.machine_state / "ngrok.pid").read_text())
        except (FileNotFoundError, ValueError):
            return None
        if not flowpid.alive(pid):
            return None
        return pid if "ngrok" in out(["ps", "-p", str(pid), "-o", "comm="]) else None

    def tunnel_serves(self, port):
        log = self.machine_state / "ngrok.log"
        return bool(self.tunnel_pid()) and log.exists() and ("addr=http://127.0.0.1:%d " % port) in log.read_text()

    def stop_tunnel(self):
        pid = self.tunnel_pid()
        if pid:
            os.kill(pid, signal.SIGTERM)
            info("ngrok: stopped")
        f = self.machine_state / "ngrok.pid"
        if f.exists():
            f.unlink()

    def start_tunnel(self):
        if self.tunnel_serves(self.web_port):
            return
        self.stop_tunnel()
        if not shutil.which("ngrok"):
            raise StackError("ngrok is not installed")
        log = self.machine_state / "ngrok.log"
        with open(str(log), "w") as fh:
            proc = subprocess.Popen(["ngrok", "http", "--url=https://%s" % self.p.https_domain,
                                     "http://127.0.0.1:%d" % self.web_port, "--log=stdout", "--log-format=logfmt"],
                                    stdout=fh, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                    start_new_session=True)
        (self.machine_state / "ngrok.pid").write_text(str(proc.pid))
        for _ in range(20):
            if 'msg="started tunnel"' in log.read_text():
                info("ngrok: https://%s -> 127.0.0.1:%d (log: %s)" % (self.p.https_domain, self.web_port, log))
                return
            if proc.poll() is not None:
                break
            time.sleep(1)
        self.stop_tunnel()
        raise StackError("ngrok could not open https://%s (is another ngrok agent already serving it?)\n%s"
                         % (self.p.https_domain, "\n".join(log.read_text().splitlines()[-5:])))

    def set_https(self, on):
        f = self.https_file()
        if on:
            f.write_text(json.dumps({"stack": self.p.name, "slot": self.slot}))
        elif self.is_https(self.slot):
            f.unlink()
        self.use(self.slot)

    def release_https(self):
        if self.is_https(self.slot):
            self.https_file().unlink()
            self.stop_tunnel()


MAIL_CONTAINER = "flow-mail"
MAIL_IMAGE = "jcalonso/mailhog:v1.0.1"  # a multi-arch build of MailHog: SMTP on 1025, inbox and API on 8025


def port_open(port, host="127.0.0.1"):
    try:
        with socket.create_connection((host, port), timeout=1):
            return True
    except OSError:
        return False


def mail_ports(profile):
    mail = profile.raw.get("mail")
    if not isinstance(mail, dict):
        return None
    return int(mail.get("smtp_port", 1025)), int(mail.get("ui_port", 8025))


def ensure_mail(profile):
    """Starts the machine's mail catcher for the profile's `mail` setting when nothing answers on its SMTP port.

    Only on Linux: a Mac's dev setup normally runs its own catcher (the profile's helper_services can start it),
    while a Linux server has none, and a compose file's `1025:1025` there would publish the inbox past ufw. So
    flow binds it to loopback and to the Docker bridge's gateway, the address `host.docker.internal:host-gateway`
    gives the slots, and never to every interface."""
    ports = mail_ports(profile)
    if not ports or not sys.platform.startswith("linux") or port_open(ports[0]):
        return
    smtp, inbox = ports
    gateway = out(["docker", "network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}"])
    remove_container(MAIL_CONTAINER)
    publish = ["-p", "127.0.0.1:%d:1025" % smtp, "-p", "127.0.0.1:%d:8025" % inbox]
    if re.match(r"^\d+\.\d+\.\d+\.\d+$", gateway):
        publish += ["-p", "%s:%d:1025" % (gateway, smtp)]
    run(["docker", "run", "-d", "--name", MAIL_CONTAINER, "--restart", "unless-stopped", "--log-driver", "none"]
        + publish + [profile.raw["mail"].get("image") or MAIL_IMAGE])
    info("started the mail catcher for this machine's slots: SMTP on port %d, inbox http://localhost:%d" % ports)


class _LocalhostConnection(http.client.HTTPConnection):
    """Connects `<name>.localhost` to this Mac, as browsers and curl do and the system resolver does not, keeping the
    hostname in the Host header: a slot's redirect to a mock (`http://oidc.localhost:8511/...`) is followed."""

    def connect(self):
        host = self.host
        if host.endswith(".localhost"):
            self.host = "127.0.0.1"
        try:
            super().connect()
        finally:
            self.host = host


class _LocalhostHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_LocalhostConnection, req)


_OPENER = urllib.request.build_opener(_LocalhostHandler)


# How long a slot may stay broken the same way, with every other service up, before waiting stops early.
SETTLE = 120


# A service that stopped on a dependency its image lacks, as each runtime says it: Node's "Cannot find module 'x'"
# (and ESM's "Cannot find package 'x'"), Python's "No module named 'x'", Ruby's "cannot load such file -- x" and
# Bundler's "Could not find gem 'x'", Go's "no required module provides package x". A path ('./util', '/app/x') is
# the code's own file, which no rebuild brings.
MISSING_DEPENDENCY = [re.compile(p) for p in (
    r"Cannot find (?:module|package) ['\"]([^'\"./][^'\"]*)['\"]",
    r"No module named ['\"]?([A-Za-z_][\w.]*)",
    r"cannot load such file -- ([^\s./][^\s]*)",
    r"Could not find gem ['\"]([^'\"]+)['\"]",
    r"no required module provides package ([^\s;:]+)",
)]


def missing_dependency_in(text):
    """The first missing dependency a log names: {name, line} (the line as the log says it), or None."""
    for line in (text or "").splitlines():
        for pattern in MISSING_DEPENDENCY:
            m = pattern.search(line)
            if m:
                return {"name": m.group(1), "line": line.strip()[:240]}
    return None


class Settling:
    """Whether waiting longer can still change a starting slot's health. It cannot once, with every other service up,
    for SETTLE seconds: the app itself keeps giving the same error answer (a 500, a 404; not a proxy's 502-504 while
    the app boots), or a service keeps crashing (restarting, or exited with an error)."""

    def __init__(self):
        self.answer, self.since, self.crashing = None, None, {}

    def why(self, failing, now):
        """None while waiting may still help; else what settled, in words."""
        for r in failing:
            if r.get("service") and r["check"] == r["service"] and (
                    r["detail"] == "restarting" or r["detail"].startswith("exited with")):
                self.crashing[r["service"]] = (self.crashing.get(r["service"], (now,))[0], now)
        # A crash loop shows as restarting and running by turns: it is still crashing until not seen for a minute.
        self.crashing = {svc: seen for svc, seen in self.crashing.items() if now - seen[1] <= 60}
        # Besides the web paths (which a crashing app cannot answer), nothing else may be failing.
        others = [r for r in failing if "status" not in r and r.get("service") not in self.crashing]
        crashed = sorted(svc for svc, (first, _) in self.crashing.items() if now - first >= SETTLE)
        if crashed and not others:
            return "%s kept crashing for %d seconds with everything else up" % (", ".join(crashed), SETTLE)
        answer = sorted((r["check"], r["status"]) for r in failing) if all(
            r.get("status") and r["status"] not in (502, 503, 504) for r in failing) else None
        if answer != self.answer:
            self.answer, self.since = answer, now
        if answer and now - self.since >= SETTLE:
            return "the same answer for %d seconds with every service up" % SETTLE
        return None


def http_status(url):
    """The status a path answers, asked as curl and fetch() ask (`Accept: */*`): a dev server that proxies API calls
    to the backend (Create React App's `proxy`) passes on only a request that accepts something. Redirects are
    followed, to `<name>.localhost` too."""
    try:
        with _OPENER.open(urllib.request.Request(url, headers={"Accept": "*/*"}), timeout=5) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:
        return None


# --------------------------------------------------------------------------------------- commands

USAGE = """Usage: flow stack <command> [options]

Runs the worktree you are in (or --path <dir>) in one of a few fixed slots of its repository's stack
(`--stack <name>` picks a stack by name, for commands that need no worktree such as `baseline`)
(repos/<name>/stack/ in flow's private folder). Starting a slot resets its data stores to the baseline,
keeping what the profile lists (login sessions), then applies the seed files. The profile's mocks run
beside the app in every slot.

Commands:
  up          Start this worktree in a slot (resetting that slot's data) and print its URL.
                --slot N       use slot N, taking it over from another worktree if needed
                --if-free      with --slot N: only while slot N runs no other worktree's app
                --prefer-slot N  take slot N when it isn't running, else choose as usual
                --keep-data    don't reset the slot's data
                --build        build images from this worktree's Dockerfiles
                --no-overlays  don't apply the profile's file overlays
                --no-wait      return without waiting for the app to answer
                --https        serve this slot at the profile's https domain through ngrok
                --no-https     switch a running slot back to plain http (data kept)
  reset       Reset this worktree's running slot to the baseline (keeps login) and restart it.
  env         Per-slot environment on top of the profile's env file:
                env | env set KEY=VALUE... | env unset KEY... | env clear
                env set KEY --given ID: in a Flow test pass, the key or login the person gave for
                scenario ID, never shown (a value of several lines sets KEY_1, KEY_2, ...)
  restart     Restart one service of this worktree's slot (default: every service), data kept.
  down        Stop this worktree's slot (or --slot N). Data stays until the next start.
  ls          Show every slot: URL, status and the worktree using it.
              --holders --json: only the slots a worktree holds, without asking Docker.
  url         Print this worktree's URL (--api for the URL non-browser clients use, --app NAME for one of
              the profile's web_apps, --home for the page the app's browser pane opens).
  logs        flow stack logs [service] [-f]
  ps          Show this slot's containers.
  health      Whether this slot is ready: every health entry passes and every service is up (healthy where
              compose gives it a healthcheck); exits 1 when not. --wait waits as `up` does; --json.
  baseline    Show the baseline. `baseline refresh` re-snapshots the main checkout's data stores;
              `baseline import <dump> [<store or volume>=<file>...]` loads files instead (a pg_dump -Fc
              file for Postgres; see STACK.md for the others);
              `baseline export <dump> [<store or volume>=<file>...]` writes them (`flow sync --data` uses both).
  purge       Delete a slot's volumes: flow stack purge --slot N | --all
  teardown    Remove everything the slot a finished card's worktree held made (the worktree may be gone):
              flow stack teardown --holder <worktree> [--json]. Its containers (mocks and router too), its
              volumes and networks, the images `up --build` made for that worktree, its https domain and
              tunnel, its cached files (environment, mocks' state) and its holder line, which frees its
              ports; each by exact name or id, never pruned or filtered, never the shared images, another
              slot or the profile. It says what it removed and the bytes freed; a rerun carries on where
              one stopped, and once done it only reports. `release` is the same command.
  mocks       What the slot's mocks received: flow stack mocks [N] [--json]
              `mocks clear [N]` forgets it; `mocks up` starts the profile's mocks in the running slot;
              `mocks add <recipe> [--name N] [--to svc,..] [key=value..] [--why TEXT] [--scenario ID]`;
              `mocks recipes [--json]` lists what flow can stand in for (Kubernetes, AWS, OIDC, email, HTTP APIs).
  progress    stack-init's progress for the app: progress "<step>" [--done|--failed] | --ask TEXT | --ready TEXT
"""


def worktree_root(stack, path):
    root = out(["git", "-C", str(path), "rev-parse", "--show-toplevel"])
    if not root:
        raise StackError("not inside a git repository: %s" % path)
    for marker in stack.p.raw["checkout_markers"]:
        if not (Path(root) / marker).exists():
            raise StackError("%s does not look like a checkout of %s (no %s)" % (root, stack.p.name, marker))
    if stack.p.main and Path(root).resolve() == stack.p.main.resolve():
        raise StackError("%s is the main checkout, which the baseline comes from; run a worktree instead" % root)
    return root


def choose_slot(stack, root, opt_slot, prefer=None, if_free=False):
    """The slot `up` starts in: `opt_slot` when given (taken over from whoever runs it, unless `if_free`); else the
    worktree's own; else `prefer` when it isn't running (a card taking back the slot its Before pass's old app used,
    bin/flow ensure_slot); else the first slot that is not running and that no worktree holds; and only then a slot
    not running that another worktree still holds, whose data that worktree then loses: one whose worktree is gone
    first, then the one stopped longest ago (Stack.stopped_at)."""
    if opt_slot is not None:
        if not stack.valid(opt_slot):
            raise StackError("no such slot: %s (1-%d)" % (opt_slot, stack.p.slots))
        if if_free and stack.running(opt_slot) and stack.holder(opt_slot) != root:
            raise StackError("slot %d is running %s; it is not free" % (opt_slot, stack.holder(opt_slot)))
        return opt_slot
    s = stack.slot_of(root)
    if s and stack.valid(s) and (not stack.running(s) or stack.holder(s) == root):
        return s
    if prefer is not None and stack.valid(prefer) and not stack.running(prefer):
        return prefer
    holders = stack.holders()
    idle = [s for s in range(1, stack.p.slots + 1) if not stack.running(s)]
    free = next((s for s in idle if not holders.get(s)), None)
    if free is not None:
        return free
    if idle:
        return min(idle, key=lambda s: (Path(holders[s]).is_dir(), stack.stopped_at(s), s))
    raise StackError("all %d slots are running:\n%s\nStop one (flow stack down --slot N) or take one over "
                     "(flow stack up --slot N)." % (stack.p.slots, "\n".join(
                         "  slot %d: %s" % (s, stack.holder(s)) for s in range(1, stack.p.slots + 1))))


@contextlib.contextmanager
def slot_lock(stack, slot):
    """One command at a time that starts or changes a slot (up and its rebuild, restart, reset), across processes: a
    test pass starting the slot, Fix it with Flow restarting it and a Try it would otherwise each recreate the same
    containers, or reset the data under the other. The second one waits, saying so once, then finds the slot as the
    first left it. Held until the command ends."""
    path = stack.p.state / ("slot%d.lock" % slot)
    with open(str(path), "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            info("slot %d: another flow stack command is starting or changing it; waiting for it to end" % slot)
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@contextlib.contextmanager
def chosen_slot(stack, root, opt_slot, prefer=None, if_free=False):
    """choose_slot, held (slot_lock): a slot chosen while another command held it is chosen again once that one ends,
    as that command may have taken it for another worktree."""
    while True:
        slot = choose_slot(stack, root, opt_slot, prefer, if_free)
        with slot_lock(stack, slot):
            if choose_slot(stack, root, opt_slot, prefer, if_free) == slot:
                yield slot
                return


def start_slot(stack, reset, build, no_overlays, wait):
    holder = stack.holder(stack.slot)
    already = stack.running(stack.slot)
    if already and holder and holder != stack.root:
        info("slot %d: taking over from %s" % (stack.slot, holder))
    stack.check_variables()
    # From picking its images until its containers run from them, nothing is cleaned up in Docker.
    with storage_in_use(stack.machine_state):
        images = stack.pick_images(build)
        mounts = stack.prepare_overlays(no_overlays)
        stack.override_file(mounts)
        stack.write_wiring()
        stack.check_ports(images)
        primary = stack.primary()
        # The worktree holds the slot before its data is reset, so a reset that fails (a store that never became ready)
        # leaves the slot this worktree's: the next `up` retries it and `down` stops it, rather than an unowned slot
        # left running that the next `up` steps over.
        stack.set_holder(stack.slot, stack.root)
        if reset or primary and not ok(["docker", "volume", "inspect", stack.volume_name(primary.volume)]):
            if primary:
                info("slot %d: restoring data from the baseline" % stack.slot)
            stack.ensure_baseline()
            stack.reset_data(images, mounts)
        info("slot %d: starting the app" % stack.slot)
        # A different worktree changes the bind mounts, which makes compose recreate those containers.
        stack.compose("up", "-d", "--remove-orphans", images=images, capture=False)
    if wait:
        # `up` leaves a running container alone, so a slot whose app died inside it (a dev server that crashed on
        # boot, its watcher still up) would never answer again: restart it once before waiting.
        if already and holder == stack.root and not reset and not all(r["ok"] for r in stack.health_report()):
            info("slot %d: running but not answering; restarting it" % stack.slot)
            stack.compose("restart", images=images, capture=False)
        ready = stack.wait_for_app()
        missing = None if ready else stack.missing_dependency()
        rebuilt = False
        if missing and not build and any(spec.get("dockerfile") for spec in stack.p.raw["images"].values()):
            # Its image lacks a dependency this worktree has (a package the branch adds): build the image from the
            # worktree, as `flow stack up --keep-data --build` would, and wait once more. Once only.
            info("slot %d: %s stopped on a missing dependency (%s); building its image from this worktree and "
                 "starting it again, keeping the data" % (stack.slot, missing["service"], missing["line"]))
            with storage_in_use(stack.machine_state):
                images = stack.pick_images(True)
                stack.compose("up", "-d", "--remove-orphans", images=images, capture=False)
            rebuilt = True
            ready = stack.wait_for_app()
            missing = None if ready else stack.missing_dependency()
        if not ready:
            failing = [r for r in stack.health_report() if not r["ok"]]
            service = (missing or {}).get("service") or next((r["service"] for r in failing if r.get("service")), None)
            # The cause from the log comes last: it is the line a test pass's stop shows (bin/flow ensure_slot).
            cause = "\n%s is missing %s%s. Its log says: %s" % (
                missing["service"], missing["name"], ", even after its image was built again from this worktree"
                if rebuilt or build else "", missing["line"]) if missing else ""
            raise StackError("slot %d started, but the app is not ready: %s.\nRead why with `flow stack logs%s`.%s"
                             % (stack.slot, "; ".join("%s %s" % (r["check"], r["detail"]) for r in failing)
                                or "it stopped answering", " " + service if service else "", cause))
    print(stack.url)


def resolve_existing(stack, path, opt_slot):
    if opt_slot is None:
        root = worktree_root(stack, path)
        slot = stack.slot_of(root)
        if not slot:
            raise StackError("this worktree has no slot yet; run: flow stack up")
    else:
        slot = opt_slot
        root = None
    if not stack.valid(slot):
        raise StackError("no such slot: %s (1-%d)" % (slot, stack.p.slots))
    stack.use(slot)
    stack.root = root or stack.holder(slot)


def current_images(stack):
    """The images the running slot uses, so recreating one service keeps them."""
    if not stack.root:
        return None
    try:
        return stack.pick_images(False)
    except StackError:
        return None


def cmd_up(stack, path, opt_slot, args):
    prefer = None
    if "--prefer-slot" in args:
        i = args.index("--prefer-slot")
        if i + 1 >= len(args) or not args[i + 1].isdigit():
            raise StackError("--prefer-slot takes a number")
        prefer, args = int(args[i + 1]), args[:i] + args[i + 2:]
    flags = set(args)
    unknown = flags - {"--https", "--no-https", "--keep-data", "--build", "--no-overlays", "--no-wait", "--if-free"}
    if unknown:
        raise StackError("unknown option for up: %s" % ", ".join(sorted(unknown)))
    if "--https" in flags and "--no-https" in flags:
        raise StackError("--https and --no-https cannot be combined")
    if "--if-free" in flags and opt_slot is None:
        raise StackError("--if-free goes with --slot N")
    stack.root = worktree_root(stack, path)
    with chosen_slot(stack, stack.root, opt_slot, prefer, "--if-free" in flags) as slot:
        up_in_slot(stack, slot, flags)


def up_in_slot(stack, slot, flags):
    """`flow stack up` once its slot is chosen and held (chosen_slot)."""
    stack.use(slot)
    ensure_mail(stack.p)
    running_here = stack.running(slot) and stack.holder(slot) == stack.root
    # https carries over only while the same worktree keeps the slot; a takeover starts on http.
    cur = stack.is_https(slot) and stack.holder(slot) == stack.root
    https = True if "--https" in flags else False if "--no-https" in flags else cur
    if https:
        if not stack.p.https_domain:
            raise StackError("the stack profile sets no https.domain")
        other = stack.https_holder()
        if other and (other.get("stack"), other.get("slot")) != (stack.p.name, slot):
            project = "flow-%s-slot%s" % (other.get("stack"), other.get("slot"))
            if out(["docker", "ps", "-q", "--filter", "label=com.docker.compose.project=%s" % project]):
                where = ("in %s" % stack.holder(other["slot"]) if other.get("stack") == stack.p.name
                         else "in the %s stack" % other.get("stack"))
                raise StackError("slot %s already serves https://%s; run 'flow stack up --no-https' %s or "
                                 "'flow stack down --slot %s' there first"
                                 % (other.get("slot"), stack.p.https_domain, where, other.get("slot")))
    stack.set_https(https)
    if https:
        stack.start_tunnel()
    elif stack.tunnel_serves(stack.web_port):
        stack.stop_tunnel()
    keep = "--keep-data" in flags
    if running_here and "--build" not in flags:
        # A slot whose containers run but whose app died inside them (crashed on boot) is started again: restarted
        # once, and built again once when it stopped on a missing dependency (start_slot).
        if https == cur and not all(r["ok"] for r in stack.health_report()):
            info("slot %d is running this worktree, but its app is not ready; starting it again (data kept)" % slot)
            start_slot(stack, False, False, "--no-overlays" in flags, "--no-wait" not in flags)
            return
        if https == cur:
            info("slot %d is already running this worktree (use 'flow stack reset' to reset its data)" % slot)
            print(stack.url)
            return
        info("slot %d: switching the site URL to %s (data kept)" % (slot, stack.url))
        keep = True
    start_slot(stack, not keep, "--build" in flags, "--no-overlays" in flags, "--no-wait" not in flags)


def cmd_reset(stack, path, opt_slot, args):
    stack.root = worktree_root(stack, path)
    slot = stack.slot_of(stack.root)
    if not slot:
        raise StackError("this worktree has no slot yet; run: flow stack up")
    with slot_lock(stack, slot):
        stack.use(slot)
        ensure_mail(stack.p)
        if stack.is_https(slot):
            stack.start_tunnel()
        start_slot(stack, True, False, False, True)


def given_keys(stack):
    try:
        data = json.loads(stack.given_file.read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def cmd_env(stack, path, opt_slot, args):
    resolve_existing(stack, path, opt_slot)
    action = args[0] if args else "list"
    rest = args[1:]
    lines = [l for l in stack.env_file.read_text().splitlines() if l.strip()]
    hidden = given_keys(stack)
    if action == "list":
        print("\n".join("%s=(the key given for %s, hidden)" % (l.split("=", 1)[0], hidden[l.split("=", 1)[0]])
                        if l.split("=", 1)[0] in hidden else l for l in lines))
        info("files folder: %s" % stack.files)
        return
    if action == "set" and len(rest) == 3 and rest[1] == "--given":
        # The key the person gave for a scenario, read from the card's folder here: it never passes through the
        # agent, a prompt or a command line, and `list` hides it.
        key, sid = rest[0], rest[2]
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            raise StackError("invalid variable name: %s" % key)
        if not re.match(r"^[A-Z]+\d+$", sid) or not os.environ.get("FLOW_TASK_DIR"):
            raise StackError("--given takes a scenario id (T2) and works in a Flow test pass")
        try:
            given = [l.strip() for l in (Path(os.environ["FLOW_TASK_DIR"]) / "given" / sid).read_text().splitlines()
                     if l.strip()]
        except OSError:
            raise StackError("the person gave no key or login for %s" % sid)
        names = [key] if len(given) == 1 else ["%s_%d" % (key, n) for n in range(1, len(given) + 1)]
        for name, value in zip(names, given):
            lines = [l for l in lines if not l.startswith(name + "=")] + ["%s=%s" % (name, value)]
            hidden[name] = sid
        info("set %s from the key given for %s (hidden)" % (", ".join(names), sid))
    elif action == "set":
        if not rest:
            raise StackError("usage: flow stack env set KEY=VALUE ... | set KEY --given <scenario id>")
        for kv in rest:
            if "=" not in kv:
                raise StackError("not KEY=VALUE: %s" % kv)
            key = kv.split("=", 1)[0]
            if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
                raise StackError("invalid variable name: %s" % key)
            lines = [l for l in lines if not l.startswith(key + "=")] + [kv]
            hidden.pop(key, None)
    elif action == "unset":
        lines = [l for l in lines if l.split("=", 1)[0] not in set(rest)]
    elif action == "clear":
        lines = []
    else:
        raise StackError("usage: flow stack env [list | set KEY=VALUE... | set KEY --given <scenario id> | "
                         "unset KEY... | clear]")
    kept = {l.split("=", 1)[0] for l in lines}
    write_private(stack.env_file, "".join(l + "\n" for l in lines))
    write_private(stack.given_file, json.dumps({k: v for k, v in hidden.items() if k in kept}))
    services = (stack.p.raw.get("env_services") or [])
    info("slot %d: recreating %s with its environment overrides" % (stack.slot, ", ".join(services) or "the stack"))
    stack.compose("up", "-d", "--no-deps", "--force-recreate", *services, images=current_images(stack), capture=False)
    stack.wait_for_app()


def cmd_restart(stack, path, opt_slot, args):
    resolve_existing(stack, path, opt_slot)
    with slot_lock(stack, stack.slot):
        stack.compose("restart", *args, images=current_images(stack), capture=False)


def cmd_down(stack, path, opt_slot, args):
    """Stops the slot, and notes when (Stack.note_stopped: of the slots other worktrees hold, choose_slot gives a
    new worktree the one stopped longest ago). `--release` gives it back too: the worktree holds no slot, so its app
    starts from the baseline next time, as on its first start."""
    resolve_existing(stack, path, opt_slot)
    was_running = stack.running(stack.slot)
    stack.compose_down(capture=False)
    if was_running:
        stack.note_stopped(stack.slot)
    stack.release_https()
    if "--release" in args:
        stack.drop_holder(stack.slot)


def cmd_ls(stack, path, opt_slot, args):
    """Every slot. `--json` prints {stack, slots: [...], reloads, kind, try_commands, disk} for the app: each slot's
    number, url, api, running, worktree (null when none), a running slot's `pages` (its pages beyond the app, for the
    browser pane's tabs: Stack.pages), `reloads` (the profile's "reloads", true unless it says code
    changes need a restart), `kind` and `try_commands` (what Try it opens), `ready` (when each worktree's app was
    last seen ready, {worktree: seconds}: ready_times), and `disk.prunable_images`, the older app images the next build
    or purge removes. `--holders --json` prints only {stack, slots: [{number, worktree, gone}]}
    for the slots some worktree holds, from the holder file alone: no Docker, for a cleanup that must run without it
    (lib/flowdone.py)."""
    if "--holders" in args:
        print(json.dumps({"stack": stack.p.name, "slots": [
            {"number": s, "worktree": r, "gone": not Path(r).is_dir()} for s, r in sorted(stack.holders().items())
            if 1 <= s <= stack.p.slots]}))
        return
    rows = []
    for s in range(1, stack.p.slots + 1):
        stack.use(s)
        holder = stack.holder(s)
        running = stack.running(s)
        tunnel_down = stack.is_https(s) and not stack.tunnel_serves(stack.web_port)
        row = {"number": s, "url": stack.url, "api": stack.api, "running": running, "tunnel_down": tunnel_down,
               "worktree": holder, "gone": bool(holder and not Path(holder).is_dir())}
        if stack.p.mocks:
            row["mocks"] = [{"name": m["name"], "recipe": m["recipe"], "url": stack.mock_context(m)["url"]}
                            for m in stack.p.mocks]
        if stack.p.web_apps:
            row["web_apps"] = stack.web_app_urls()
        if stack.p.home:
            row["home"] = stack.home_url()
        if running and "--json" in args:
            row["pages"] = stack.pages(running)
        rows.append(row)
    if "--json" in args:
        # disk.prunable_images: what a build or `flow stack purge` would remove (prunable_images), a dry run.
        print(json.dumps({"stack": stack.p.name, "reloads": stack.p.raw.get("reloads", True) is not False,
                          "kind": stack.p.kind, "try_commands": stack.p.try_commands, "ready": stack.ready_times(),
                          "slots": rows, "disk": {"prunable_images": stack.prunable_images()}}))
        return
    print("%-5s %-34s %-10s %s" % ("SLOT", "URL", "STATUS", "WORKTREE"))
    for r in rows:
        status = ("running" if r["running"] else "stopped") + (" (tunnel down)" if r["tunnel_down"] else "")
        holder = (r["worktree"] + " (gone)") if r["gone"] else r["worktree"]
        print("%-5s %-34s %-10s %s" % (r["number"], r["url"], status, holder or "-"))


def ready_times(profile):
    """When flow stack last saw each worktree's app ready (Stack.note_ready), {worktree root: seconds}; {} when none
    was noted, or the note cannot be read. Read in the asking process, writing nothing and asking Docker nothing: a
    card's status asks it (bin/flow app_ready_at)."""
    try:
        rows = json.loads((profile.state / "ready.json").read_text())
    except (OSError, ValueError):
        return {}
    return {str(r): at for r, at in rows.items()
            if isinstance(at, (int, float)) and not isinstance(at, bool)} if isinstance(rows, dict) else {}


def held_slot(profile, state_root, root, timeout=10):
    """{number, url, running} of the slot the worktree `root` holds, as `flow stack ls` lists it (the lowest slot it
    holds), or None when it holds none: read in the asking process, writing nothing (no slot or folder is made), with
    one `docker ps` for that slot. A card's status asks it (bin/flow slot_view), so no status build starts flow."""
    try:
        lines = (profile.state / "slots").read_text().splitlines()
    except OSError:
        return None
    held = sorted(int(s) for s, _, r in (l.partition("\t") for l in lines) if s.isdigit() and r == str(root))
    slot = next((s for s in held if 1 <= s <= profile.slots), None)
    if slot is None:
        return None
    try:
        https = json.loads((Path(state_root) / "https.json").read_text())
    except (OSError, ValueError):
        https = None
    if isinstance(https, dict) and https.get("stack") == profile.name and https.get("slot") == slot:
        url = "https://%s" % profile.https_domain
    else:
        url = profile.raw["url"].format(slot=slot, web_port=int(profile.raw["web_port_base"]) + slot, stack=profile.name)
    try:
        r = subprocess.run(["docker", "ps", "-q", "--filter", "label=com.docker.compose.project=flow-%s-slot%d"
                            % (profile.name, slot)], capture_output=True, text=True, timeout=timeout,
                           stdin=subprocess.DEVNULL)
        running = r.returncode == 0 and bool(r.stdout.strip())
    except (OSError, subprocess.TimeoutExpired):
        running = False
    return {"number": slot, "url": url, "running": running}


def cmd_url(stack, path, opt_slot, args):
    """The slot's URL; `--api` its API URL; `--app NAME` one of the profile's web_apps; `--home` the page the browser
    pane opens (the profile's `home`, else the URL)."""
    resolve_existing(stack, path, opt_slot)
    if "--app" in args:
        want = args[args.index("--app") + 1] if args.index("--app") + 1 < len(args) else ""
        app = next((a for a in stack.web_app_urls() if a["name"] == want), None)
        if not app:
            raise StackError("no web app %r; the profile's web_apps are: %s" % (
                want, ", ".join(a["name"] for a in stack.p.web_apps) or "none"))
        print(app["url"])
        return
    if "--api" in args:
        print(stack.api)
    else:
        print(stack.home_url() or stack.url if "--home" in args else stack.url)


def cmd_logs(stack, path, opt_slot, args):
    resolve_existing(stack, path, opt_slot)
    stack.compose("logs", "--tail", "200", *args, check=False, capture=False)


def cmd_ps(stack, path, opt_slot, args):
    resolve_existing(stack, path, opt_slot)
    stack.compose("ps", check=False, capture=False)


def cmd_health(stack, path, opt_slot, args):
    """Whether this worktree's slot is ready, by the same checks `up` waits on; exits 1 when it is not.
    `--wait` waits as `up` does."""
    resolve_existing(stack, path, opt_slot)
    if "--wait" in args:
        if not stack.wait_for_app():
            raise StackError("slot %d is not ready" % stack.slot)
        return
    report = stack.health_report()
    if "--json" in args:
        print(json.dumps({"slot": stack.slot, "ready": all(r["ok"] for r in report), "checks": report}, indent=1))
    else:
        for r in report:
            print("%-4s %s%s" % ("ok" if r["ok"] else "FAIL", r["check"], "" if r["ok"] else ": " + r["detail"]))
    if not all(r["ok"] for r in report):
        raise StackError("slot %d is not ready" % stack.slot)


def cmd_baseline(stack, path, opt_slot, args):
    if args[:1] == ["refresh"]:
        stack.baseline_refresh()
    elif args[:1] in (["export"], ["import"]):
        if len(args) < 2:
            raise StackError("usage: flow stack baseline %s <dump> [<store or volume>=<file>...]" % args[0])
        first, named = stack.split_baseline_args(args[1:])
        (stack.baseline_export if args[0] == "export" else stack.baseline_import)(first, named)
    elif not stack.p.stores:
        print("this stack keeps no data, so it has no baseline")
    elif ok(["docker", "volume", "inspect", stack.p.baseline_db]) or stack.primary().mode == "empty":
        read = lambda n: (stack.p.state / n).read_text().strip() if (stack.p.state / n).exists() else "?"
        if ok(["docker", "volume", "inspect", stack.p.baseline_db]):
            print("baseline taken %s from %s" % (read("baseline-created"), read("baseline-source")))
        for st in stack.p.stores[1:] if ok(["docker", "volume", "inspect", stack.p.baseline_db]) else stack.p.stores:
            has = ok(["docker", "volume", "inspect", st.baseline_volume])
            print("%s (%s): %s" % (st.id, st.kind, "baseline kept" if has else
                                   "starts empty" if st.mode == "empty" else "no baseline yet"))
    else:
        print("no baseline yet: `flow stack baseline refresh` (from the main checkout) or "
              "`flow stack baseline import <dump>`")


def cmd_purge(stack, path, opt_slot, args):
    if args[:1] == ["--all"]:
        slots = range(1, stack.p.slots + 1)
    elif opt_slot is not None and stack.valid(opt_slot):
        slots = [opt_slot]
    else:
        raise StackError("usage: flow stack purge --slot N | --all")
    for s in slots:
        stack.use(s)
        stack.root = None
        stack.compose("down", "-v", "--remove-orphans", check=False)
        stack.release_https()
        stack.drop_holder(s)
        shutil.rmtree(str(stack.cache), ignore_errors=True)
        info("slot %d: purged" % s)
    stack.prune_images()


def folder_bytes(path):
    total = 0
    for root, _, files in os.walk(str(path)):
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total


# --------------------------------------------------------------------------------------- teardown

# (phase, label, unit of its count, usual seconds when there is no history yet)
TEARDOWN_STEPS = [("containers", "Removing the app's containers", "containers", 20),
                  ("volumes", "Removing its data", "volumes", 10),
                  ("networks", "Removing its networks", "networks", 5),
                  ("images", "Removing the images built for it", "images", 10),
                  ("router", "Giving back its address", None, 2),
                  ("files", "Removing its files and freeing its slot", None, 3)]
SIZE_UNITS = {"b": 1, "kb": 1000, "mb": 1000 ** 2, "gb": 1000 ** 3, "tb": 1000 ** 4,
              "kib": 1024, "mib": 1024 ** 2, "gib": 1024 ** 3, "tib": 1024 ** 4}


def size_bytes(text):
    """Bytes from a size as docker prints it ("12.5MB", "1.2GiB", "0B"), or a number; 0 when it cannot tell."""
    if isinstance(text, (int, float)):
        return int(text)
    m = re.match(r"^\s*([\d.]+)\s*([kmgt]?i?b)?\s*$", str(text or ""), re.I)
    return int(float(m.group(1)) * SIZE_UNITS[(m.group(2) or "b").lower()]) if m else 0


def lines_of(args):
    return [l.strip() for l in out(args).splitlines() if l.strip()]


class Teardown:
    """`flow stack teardown --holder <worktree>`: everything a finished card's slot made, removed for good.

    It works from a plan kept in the stack's state folder (teardown/<holder's hash>.json), written before anything
    is removed and ticked off as it goes, so a run that stopped carries on and a finished one is only reported
    again. Everything goes by exact name or id, one at a time: the slot's containers (its own compose project, mocks
    and router among them), the volumes the profile names for the slot and the ones its project made, its networks,
    the images built for that worktree (`up --build`: flow-<stack>-<worktree>-<image>:latest, never forced, so one
    a container still uses stays), the https domain and tunnel when the slot holds them, its cached files
    (environment, mocks' state, router config) and its holder line, which frees its ports. Never a prune or a
    filter on removal, never the shared :deps images, another slot, the mail catcher or the profile itself."""

    def __init__(self, stack, holder, emit=None):
        self.s = stack
        self.holder = holder
        self.emit = emit
        self.prog = None
        key = hashlib.sha1(holder.encode()).hexdigest()[:16]
        self.file = stack.p.state / "teardown" / ("%s.json" % key)

    def load(self):
        try:
            data = json.loads(self.file.read_text())
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) and data.get("holder") == self.holder else None

    def save(self):
        self.file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.rec, indent=1) + "\n")
        os.replace(str(tmp), str(self.file))

    def progress(self, n, done=None, of=None):
        """Step n (and its count so far), as every long command's progress event (lib/flowprogress.py)."""
        if not self.emit:
            return
        if self.prog is None:
            import flowprogress
            slot = self.rec.get("slot")
            self.prog = flowprogress.Progress(
                "stack-teardown", [(phase, label, usual) for phase, label, _, usual in TEARDOWN_STEPS],
                emit=lambda ev: self.emit(dict(ev, type="flow", event="progress", stack=self.s.p.name, slot=slot)),
                repo=self.s.p.name)
        self.prog.step(n)
        if of:
            self.prog.count(done, of, TEARDOWN_STEPS[n - 1][2])

    def end(self, state):
        if self.prog is not None:
            self.prog.end(state)

    def report(self, already=False):
        r = self.rec
        return {"stack": self.s.p.name, "slot": r["slot"], "holder": self.holder,
                "containers": r["removed"]["containers"], "volumes": r["removed"]["volumes"],
                "networks": r["removed"]["networks"], "images": r["removed"]["images"], "mocks": r.get("mocks") or [],
                "router": r.get("router"), "ports": r.get("ports") or [], "bytes": dict(r["bytes"]),
                "freed": sum(r["bytes"].values()), "kept": r["kept"], "already": already}

    def run(self):
        self.rec = self.load()
        if self.rec and self.rec.get("status") == "done":
            return self.report(already=True)
        if not self.rec:
            slot = self.s.slot_of(self.holder)
            if slot is None or not self.s.valid(slot):
                return {"stack": self.s.p.name, "slot": None, "holder": self.holder, "containers": [], "volumes": [],
                        "networks": [], "images": [], "mocks": [], "router": None, "ports": [],
                        "bytes": {"containers": 0, "volumes": 0, "images": 0, "files": 0}, "freed": 0, "kept": [],
                        "already": False}
            self.rec = {"holder": self.holder, "stack": self.s.p.name, "slot": slot,
                        "project": self.s.project(slot), "status": "running", "started": now(), "done": [],
                        "removed": {"containers": [], "volumes": [], "networks": [], "images": []},
                        "bytes": {"containers": 0, "volumes": 0, "images": 0, "files": 0}, "kept": [],
                        "mocks": [m["name"] for m in self.s.p.mocks]}
            self.save()
        slot = self.rec["slot"]
        self.s.use(slot)
        self.s.root = None
        self.rec.setdefault("ports", self.ports())
        now_held = self.s.holder(slot)
        taken = now_held not in (None, self.holder)
        if taken:
            # Another worktree took the slot since: its containers and data are that card's now.
            self.rec["kept"].append({"what": "slot", "name": str(slot),
                                     "why": "slot %d is held by %s now" % (slot, now_held)})
            self.rec["done"] = [s[0] for s in TEARDOWN_STEPS]
        try:
            for n, (phase, _, _, _) in enumerate(TEARDOWN_STEPS, 1):
                if phase in self.rec["done"]:
                    continue
                self.progress(n)
                getattr(self, "step_" + phase)(n)
                self.rec["done"].append(phase)
                self.save()
        except BaseException:
            self.end("failed")
            raise
        if not taken:
            # use() makes the slot's folders again; a rerun after its files went leaves none.
            shutil.rmtree(str(self.s.cache), ignore_errors=True)
        self.rec.update(status="done", finished=now())
        self.save()
        self.end("done")
        info("slot %d: torn down (it held %s)" % (slot, self.holder))
        return self.report()

    def ports(self):
        """The ports the slot's address used, free again once its holder line goes."""
        found = [self.s.web_port] + ([self.s.db_port] if self.s.db_port else [])
        found += [int(st.port_base) + self.s.slot for st in self.s.p.stores if st.port_base is not None]
        for m in self.s.p.mocks:
            try:
                found.append(int(self.s.mock_context(m)["port"]))
            except (KeyError, TypeError, ValueError, flowmocks.MockError):
                pass
        return sorted(set(found))

    def gone(self, kind, name, size):
        self.rec["removed"][kind].append(name)
        if size:
            self.rec["bytes"][kind] += size
        self.save()

    def keep(self, what, name, why):
        if not any(k["what"] == what and k["name"] == name for k in self.rec["kept"]):
            self.rec["kept"].append({"what": what, "name": name, "why": why})

    def project_label(self):
        return "label=com.docker.compose.project=%s" % self.rec["project"]

    # -- 1: containers, the app's, its mocks' and its router's: listed by the slot's own project, removed by id
    def step_containers(self, n):
        rows = [l.split("\t") for l in lines_of(["docker", "ps", "-a", "--filter", self.project_label(),
                                                  "--format", "{{.ID}}\t{{.Names}}"])]
        rows = [(r[0], r[1] if len(r) > 1 else r[0]) for r in rows]
        for i, (cid, name) in enumerate(rows):
            self.progress(n, i, len(rows))
            size = size_bytes(out(["docker", "container", "inspect", "--size", "--format", "{{.SizeRw}}", cid]))
            if ok(["docker", "rm", "-f", "-v", cid]):
                self.gone("containers", name, size)
            else:
                self.keep("container", name, "docker would not remove it")
        if rows:
            self.progress(n, len(rows), len(rows))

    # -- 2: volumes, the ones the profile names for the slot and the ones its project made
    def volume_sizes(self):
        """Each volume's size in bytes by name, from `docker system df -v --format '{{json .}}'`: one JSON object
        with Images, Containers, Volumes and BuildCache, each Volumes item {Name, Labels, Links, Size, ...} with Size
        as docker prints it ("190.7MB", "12kB", "0B"). {} when docker cannot say."""
        try:
            data = json.loads(out(["docker", "system", "df", "-v", "--format", "{{json .}}"]) or "null")
        except ValueError:
            return {}
        rows = data.get("Volumes") if isinstance(data, dict) else None
        return {v["Name"]: size_bytes(v.get("Size")) for v in rows or [] if isinstance(v, dict) and v.get("Name")}

    def step_volumes(self, n):
        named = [self.s.volume_name(st.volume) for st in self.s.p.stores if getattr(st, "volume", None)] + \
            [self.s.volume_name(v["volume"]) for v in self.s.p.raw.get("volumes") or [] if v.get("volume")]
        named += [v for v in lines_of(["docker", "volume", "ls", "--filter", self.project_label(), "--format", "{{.Name}}"])
                  if slot_volume(v, self.rec["project"])]
        names = [v for v in dict.fromkeys(named) if ok(["docker", "volume", "inspect", v])]
        sizes = self.volume_sizes() if names else {}
        for i, name in enumerate(names):
            self.progress(n, i, len(names))
            if ok(["docker", "volume", "rm", name]):
                self.gone("volumes", name, sizes.get(name, 0))
            else:
                self.keep("volume", name, "a container outside the slot still uses it")
        if names:
            self.progress(n, len(names), len(names))

    # -- 3: networks its project made
    def step_networks(self, n):
        names = lines_of(["docker", "network", "ls", "--filter", self.project_label(), "--format", "{{.Name}}"])
        for i, name in enumerate(names):
            self.progress(n, i, len(names))
            if ok(["docker", "network", "rm", name]):
                self.gone("networks", name, 0)
            else:
                self.keep("network", name, "a container outside the slot is still on it")
        if names:
            self.progress(n, len(names), len(names))

    # -- 4: the images `up --build` made for this worktree, never the shared ones
    def step_images(self, n):
        tag = "flow-%s-%s" % (self.s.p.name, slugify(Path(self.holder).name))
        names = ["%s-%s:latest" % (tag, slugify(name)) for name in self.s.p.raw.get("images") or {}]
        names = [i for i in dict.fromkeys(names) if ok(["docker", "image", "inspect", i])]
        for i, name in enumerate(names):
            self.progress(n, i, len(names))
            size = size_bytes(out(["docker", "image", "inspect", "--format", "{{.Size}}", name]))
            if ok(["docker", "image", "rm", name]):
                self.gone("images", name, size)
            else:
                self.keep("image", name, "a container outside the slot still uses it")
        if names:
            self.progress(n, len(names), len(names))

    # -- 5: the https domain and its tunnel, when this slot holds them
    def step_router(self, n):
        https = self.s.is_https(self.rec["slot"])
        tunnel = bool(https and self.s.tunnel_pid())
        self.s.release_https()
        self.rec["router"] = {"web_apps": bool(self.s.p.web_apps), "https": https, "tunnel": tunnel}

    # -- 6: its cached files (environment, mocks' state, router config), then its holder line
    def step_files(self, n):
        cache = self.s.p.cache / ("slot%d" % self.rec["slot"])
        self.rec["bytes"]["files"] += folder_bytes(cache)
        shutil.rmtree(str(cache), ignore_errors=True)
        if self.s.holder(self.rec["slot"]) == self.holder:
            self.s.drop_holder(self.rec["slot"])


def cmd_teardown(stack, path, opt_slot, args):
    """`teardown --holder <worktree> [--json]`: see Teardown. With --json, a progress line per step and per item,
    then the report: {stack, slot, holder, containers, volumes, networks, images, mocks, router, ports, bytes,
    freed, kept, already} (slot null when the worktree holds none)."""
    holder = args[args.index("--holder") + 1] if "--holder" in args[:-1] else None
    if not holder:
        raise StackError("usage: flow stack teardown --holder <worktree> [--json]")
    as_json = "--json" in args
    emit = (lambda line: print(json.dumps(line), flush=True)) if as_json else None
    got = Teardown(stack, holder, emit).run()
    if as_json:
        print(json.dumps(got), flush=True)
    elif got["slot"] is None:
        info("%s holds no slot of %s; nothing to remove" % (holder, stack.p.name))


# --------------------------------------------------------------------------------------- mocks


def mock_slot(stack, path, args):
    """`mocks [N]`: slot N, else the worktree's own slot."""
    nums = [a for a in args if a.isdigit()]
    resolve_existing(stack, path, int(nums[0]) if nums else None)
    return [a for a in args if not a.isdigit()]


def print_mocks(found):
    for f in found:
        state = flowmocks.summary(f) if f["running"] else "not running"
        print("%s (%s) %s: %s" % (f["name"], f["recipe"], f["url"], state))
        for item in (f.get("received") or [])[-20:]:
            if "subject" in item:
                print("  %s  %s -> %s  %s  %s" % (item.get("at"), item.get("from"), ", ".join(item.get("to") or []),
                                                 item.get("subject"), item.get("view")))
            elif "method" in item:
                print("  %s  %s %s -> %s" % (item.get("at"), item.get("method"), item.get("path"), item.get("status")))
            elif "operation" in item:
                print("  %s  %s.%s -> %s%s" % (item.get("at"), item.get("service"), item.get("operation"),
                                              item.get("status"), " (%d times, the last at %s)" % (
                                                  item["times"], item.get("last_at")) if item.get("times") else ""))
            elif "call" in item:
                print("  %s  %s %s" % (item.get("at"), item.get("call"), item.get("url")))
            elif "kind" in item:
                print("  %s %s/%s" % (item.get("kind"), item.get("namespace") or "-", item.get("name")))
            else:
                print("  %s" % (item.get("line") or json.dumps(item)))
        for key in ("from", "inbox", "issuer", "kubeconfig", "note", "error"):
            if f.get(key):
                print("  %s: %s" % (key, f[key]))


def mocks_inspect(stack, path, args):
    """What each mock of the slot received, for a test pass to keep as evidence. `--json` prints {stack, slot, mocks:
    [{name, recipe, url, port, running, stands_for, received: [...], count, ...}]}."""
    rest = mock_slot(stack, path, args)
    found = []
    for m in stack.p.mocks:
        running = bool((stack.compose("ps", "-q", m["name"], check=False).stdout or "").strip())
        found.append(flowmocks.inspect(m, stack.mock_context(m), stack, running))
    if "--json" in rest:
        print(json.dumps({"stack": stack.p.name, "slot": stack.slot, "mocks": found}))
    elif not found:
        print("this stack has no mocks; `flow stack mocks recipes` lists what flow can add")
    else:
        print_mocks(found)


def mocks_clear(stack, path, args):
    mock_slot(stack, path, args)
    for m in stack.p.mocks:
        flowmocks.recipe_of(m).clear(m, stack.mock_context(m), stack)
    info("slot %d: the mocks forgot what they received" % stack.slot)


def mocks_start(stack, new=None):
    """Starts the profile's mocks (or the one named `new`) in the running slot, recreating the services that get
    their variables. The slot's data is kept."""
    stack.write_wiring()
    mocks = [m for m in stack.p.mocks if new is None or m["name"] == new]
    names = flowmocks.service_names(mocks)
    targets = set()
    for m in mocks:
        targets |= set(m.get("to") or stack.p.raw.get("env_services") or stack.app_services())
    info("slot %d: starting %s%s" % (stack.slot, ", ".join(names), " and recreating %s with its variables"
                                     % ", ".join(sorted(targets)) if targets else ""))
    stack.compose("up", "-d", "--no-deps", *(names + sorted(targets)), images=current_images(stack), capture=False)


def mocks_up(stack, path, args):
    mock_slot(stack, path, args)
    if not stack.running(stack.slot):
        raise StackError("slot %d is not running; `flow stack up` starts it with its mocks" % stack.slot)
    mocks_start(stack)


def mocks_recipes(args):
    rows = [r.describe() for _, r in sorted(flowmocks.RECIPES.items())]
    if "--json" in args:
        print(json.dumps({"recipes": rows, "aliases": flowmocks.ALIASES, "placeholders": flowmocks.PLACEHOLDERS}))
        return
    for r in rows:
        print("%-11s %s" % (r["recipe"], r["stands_for"]))
        print("%-11s listens: %s" % ("", "; ".join("%s %s (%s)" % (p["protocol"], p["port"], p["for"])
                                                    for p in r["ports"])))
        print("%-11s app gets: %s" % ("", ", ".join("%s=%s" % kv for kv in sorted(r["env"].items()))
                                       or "what the mock's `env` says"))
        print("%-11s shows: %s" % ("", r["shows"]))
        if r["settings"]:
            print("%-11s settings: %s" % ("", "; ".join("%s: %s" % kv for kv in sorted(r["settings"].items()))))


def option(args, name):
    if name in args[:-1]:
        i = args.index(name)
        value = args[i + 1]
        del args[i:i + 2]
        return value
    return None


def mocks_add(stack, path, args):
    """Adds a mock from a recipe to the profile and starts it in this worktree's running slot. Inside a flow task
    (FLOW_TASK_DIR), the choice is recorded as a decision on the card."""
    args = list(args)
    name, to, why, scenario = (option(args, "--name"), option(args, "--to"), option(args, "--why"),
                               option(args, "--scenario"))
    words = [a for a in args if not a.startswith("--")]
    if not words:
        raise StackError("usage: flow stack mocks add <recipe> [--name NAME] [--to svc,svc] [key=value...] "
                         "[--why TEXT] [--scenario ID]")
    try:
        recipe = flowmocks.find_recipe(words[0])
    except flowmocks.MockError as e:
        raise StackError(str(e))
    name = name or recipe.name
    f = stack.p.dir / "stack.json"
    data = json.loads(f.read_text())
    if any((m.get("name") or m.get("recipe")) == name for m in data.get("mocks") or []):
        raise StackError("the profile already has a mock named %s; pick another --name" % name)
    entry = {"name": name, "recipe": recipe.name}
    if to:
        entry["to"] = [t for t in to.split(",") if t]
    folder = stack.p.dir / "mocks" / name
    for kv in words[1:]:
        if "=" not in kv:
            raise StackError("not key=value: %s" % kv)
        key, value = kv.split("=", 1)
        if key in ("openapi", "routes"):
            src = Path(os.path.expanduser(value))
            if not src.is_file():
                raise StackError("no such file: %s" % value)
            try:
                json.loads(src.read_text())
            except ValueError:
                raise StackError("%s is not JSON; convert a YAML spec to JSON first" % value)
            folder.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(str(src), str(folder / ("%s.json" % key)))
            value = "mocks/%s/%s.json" % (name, key)
        elif key.startswith("env."):
            entry.setdefault("env", {})[key[4:]] = value
            continue
        elif value.isdigit():
            value = int(value)
        entry[key] = value
    data["mocks"] = list(data.get("mocks") or []) + [entry]
    try:
        flowmocks.read(dict(data, web_port_base=data.get("web_port_base", 0)))
    except flowmocks.MockError as e:
        raise StackError(str(e))
    f.write_text(json.dumps(data, indent=2) + "\n")
    stack.p.raw["mocks"] = data["mocks"]
    stack.p.mocks = read_mocks(stack.p, f)
    info("added the %s mock (%s) to %s" % (name, recipe.name, f))
    record_mock_decision(entry, recipe, why, scenario)
    try:
        resolve_existing(stack, path, None)
    except StackError:
        print(json.dumps(entry))
        return
    if stack.running(stack.slot):
        mocks_start(stack, name)
        info("slot %d: %s answers at %s" % (stack.slot, name, stack.mock_context(
            next(m for m in stack.p.mocks if m["name"] == name))["url"]))
    print(json.dumps(entry))


def record_mock_decision(entry, recipe, why, scenario):
    task = os.environ.get("FLOW_TASK_DIR")
    if not task or not Path(task).is_dir():
        return
    try:
        import flowrecord
        flowrecord.add_decision(task, {
            "question": "How to test %s without the real %s" % ("scenario %s" % scenario if scenario
                                                               else "the change", recipe.subject),
            "options": ["Add a %s mock to the stack" % recipe.name, "Leave the scenario untested"],
            "chosen": "Added a %s mock (%s) to the stack" % (recipe.name, entry["name"]),
            "why": why or "The scenario needs it, and the stack had nothing standing in for it.",
            "who": "claude", "settles": "behaves"})
        info("recorded the choice as a decision on the card")
    except Exception as e:  # the record is the record track's; a mock added without it still works
        info("could not record the choice as a decision (%s); say it in the test report" % e)


def cmd_mocks(stack, path, opt_slot, args):
    verb = args[0] if args and args[0] in ("clear", "add", "up", "recipes") else None
    rest = args[1:] if verb else list(args)
    if opt_slot is not None:
        rest = [str(opt_slot)] + rest
    if verb == "recipes":
        return mocks_recipes(rest)
    if verb == "add":
        return mocks_add(stack, path, rest)
    if verb == "clear":
        return mocks_clear(stack, path, rest)
    if verb == "up":
        return mocks_up(stack, path, rest)
    return mocks_inspect(stack, path, rest)


# --------------------------------------------------------------------------------------- stack-init progress


def task_event(task_dir, kind, **fields):
    """Appends one event to a task's events.jsonl, the way bin/flow's emit() does (same lock, same seq, and the same
    local time without a zone, so the app reads every event's `at` alike)."""
    import fcntl
    try:
        with open(str(Path(task_dir) / ".events.lock"), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            log = Path(task_dir) / "events.jsonl"
            seq = 1
            if log.exists():
                with open(str(log), "rb") as fh:
                    seq += sum(1 for _ in fh)
            with open(str(log), "a") as fh:
                fh.write(json.dumps(dict({"seq": seq, "at": time.strftime("%Y-%m-%dT%H:%M:%S"), "type": kind},
                                         **fields)) + "\n")
    except OSError:
        pass


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


SETUP_FILE = "stack-setup.json"


def setup_state(task_dir):
    """stack-setup.json: what the stack-init agent last reported (see STACK.md), or None."""
    try:
        data = json.loads((Path(task_dir) / SETUP_FILE).read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def report_step(text):
    """A step flow itself reports while it works for a setup (FLOW_TASK_DIR has one under way), with `since`, when
    it started, for the app's elapsed time. The agent's own "Building ..." step, when it is the one running, takes
    this wording (it says how long), so the app shows one build step. Its `stack_setup` event says `by: flow` (and
    which step it `replaces`): `flow stack-init --turn` passes those into the turn's stream as they happen, so the
    app shows the step while it runs, not only when the turn ends."""
    task = os.environ.get("FLOW_TASK_DIR")
    data = setup_state(task) if task else None
    if not data or data.get("state") != "working":
        return
    last = (data.get("steps") or [{}])[-1]
    at = now()
    # The agent's own build step takes flow's words; a step flow already reported (it has `since`: an earlier image
    # of several) ends, and this one follows it, so each image the setup builds is a step of its own.
    if last.get("state") == "running" and str(last.get("step", "")).startswith("Building") and not last.get("since"):
        was = last.get("step")
        last.update({"step": text, "at": at, "since": at, "was": last.get("was") or was})
        data["updated"] = at
        (Path(task) / SETUP_FILE).write_text(json.dumps(data, indent=1) + "\n")
        task_event(task, "stack_setup", state="running", step=text, by="flow", replaces=was, since=at)
    else:
        cmd_progress([text], by="flow", since=at)


def cmd_progress(args, **flow_step):
    """`flow stack progress "<step>" [--done | --failed]`, `--ask "<summary>"`, `--ready "<summary>"`: stack-init's
    progress, as data the app shows (events.jsonl and stack-setup.json in FLOW_TASK_DIR). Outside a task it only
    prints the line."""
    flags = [a for a in args if a.startswith("--")]
    text = " ".join(a for a in args if not a.startswith("--")).strip()
    unknown = set(flags) - {"--done", "--failed", "--ask", "--ready"}
    if unknown or not text or len(flags) > 1:
        raise StackError('usage: flow stack progress "<step>" [--done | --failed], or --ask "<summary>" or '
                         '--ready "<summary>"')
    flag = flags[0] if flags else None
    info({"--ask": "needs you: ", "--ready": "ready: ", "--failed": "failed: "}.get(flag, "") + text)
    task = os.environ.get("FLOW_TASK_DIR")
    if not task or not Path(task).is_dir():
        return
    data = setup_state(task) or {"state": "working", "steps": []}
    if data.get("state") in ("ready", "needs_you", "failed") and flag not in ("--ask", "--ready"):
        data.update({"state": "working", "question": None})     # a new turn: working again
    at = now()
    if flag in ("--ask", "--ready"):
        # The turn ends here, so no step is still running while the user reads the question or the app starts.
        for s in data.get("steps", []):
            if s.get("state") == "running":
                s["state"] = "done"
        data.update({"state": "needs_you" if flag == "--ask" else "ready",
                     "question": text if flag == "--ask" else None, "summary": text if flag == "--ready" else None})
        task_event(task, "stack_setup", state=data["state"], step=text)
    else:
        state = {"--done": "done", "--failed": "failed"}.get(flag, "running")
        steps = data.setdefault("steps", [])
        # A step flow reworded (report_step) still answers to the agent's own words for it.
        same = next((s for s in reversed(steps) if text in (s.get("step"), s.get("was"))), None)
        # Marking a step done or failed, or reporting the step in hand again, updates it. Starting an earlier step
        # again (proving it after a fix) is a new step after the fix, so the steps read in the order they ran.
        if same and (same is steps[-1] or state != "running"):
            same.update({"state": state, "at": at})
        else:
            # Starting a new step ends the one still running.
            for s in steps:
                if s.get("state") == "running":
                    s["state"] = "done"
            steps.append(dict({"step": text, "state": state, "at": at},
                              **({"since": flow_step["since"]} if flow_step.get("since") else {})))
        if state == "failed":
            data["state"] = "failed"
        # flow_step: a step flow reports itself (report_step), marked so the turn's stream passes it on.
        task_event(task, "stack_setup", state=state, step=text, **flow_step)
    data["updated"] = at
    (Path(task) / SETUP_FILE).write_text(json.dumps(data, indent=1) + "\n")


COMMANDS = {"up": cmd_up, "reset": cmd_reset, "env": cmd_env, "restart": cmd_restart, "down": cmd_down,
            "ls": cmd_ls, "url": cmd_url, "logs": cmd_logs, "ps": cmd_ps, "health": cmd_health, "baseline": cmd_baseline,
            "purge": cmd_purge, "mocks": cmd_mocks, "teardown": cmd_teardown,
            # The name `flow done` first called it by.
            "release": cmd_teardown}


def main(argv, stack_dir, name, state_root, cache_root, cwd=None, port_offset=0):
    """Entry point for `flow stack`. `stack_dir` is the repository's stack folder (None: the repository has
    none)."""
    if not argv or argv[0] in ("help", "-h", "--help"):
        print(USAGE)
        return 0
    cmd, rest = argv[0], argv[1:]
    path, opt_slot, args = cwd or os.getcwd(), None, []
    i = 0
    while i < len(rest):
        if rest[i] in ("--path", "--slot") and i + 1 < len(rest):
            if rest[i] == "--path":
                path = rest[i + 1]
            else:
                if not rest[i + 1].isdigit():
                    print("flow stack: --slot takes a number", file=sys.stderr)
                    return 2
                opt_slot = int(rest[i + 1])
            i += 2
            continue
        args.append(rest[i])
        i += 1
    if cmd not in COMMANDS and cmd != "progress":
        print(USAGE)
        return 2
    try:
        # These need no profile: stack-init uses them before it has written one.
        if cmd == "progress":
            cmd_progress(args)
            return 0
        if cmd == "mocks" and args[:1] == ["recipes"]:
            mocks_recipes(args[1:])
            return 0
        if not stack_dir:
            raise StackError("this repository has no stack profile (repos/<name>/stack/stack.json in flow's "
                             "private folder)")
        Path(state_root).mkdir(parents=True, exist_ok=True)
        stack = Stack(Profile(stack_dir, name, state_root, cache_root, port_offset), state_root=state_root)
        COMMANDS[cmd](stack, path, opt_slot, args)
        return 0
    except StackError as e:
        print("flow stack: %s" % e, file=sys.stderr)
        return 1
