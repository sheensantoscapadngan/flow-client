#!/usr/bin/env python3
"""Docker storage no card owns, kept in check by itself (lib/flowstorage.py): python3 tests/storage_test.py

Everything runs against the stand-in docker (tests/fake_docker.py), the only `docker` on this process's PATH: no real
Docker is ever asked, let alone changed."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-storage-tests-")))
BIN = TMP / "bin"
BIN.mkdir()
shutil.copy(str(HERE / "fake_docker.py"), str(BIN / "docker"))
os.chmod(str(BIN / "docker"), 0o755)
# Only the stand-in and the system's own tools; python3 as the tests run it.
os.symlink(sys.executable, str(BIN / "python3"))
os.environ["PATH"] = "%s:/usr/bin:/bin" % BIN
if shutil.which("docker") != str(BIN / "docker"):
    sys.exit("storage_test: refusing to run: the docker on PATH is not the stand-in")
os.environ.update(HOME=str(TMP / "home"), FAKE_DOCKER=str(TMP / "docker"), GIT_CONFIG_NOSYSTEM="1")
for name in ("DOCKER_HOST", "DOCKER_CONTEXT", "FLOW_INTENT", "FLOW_BY", "FLOW_WORK_DIR"):
    os.environ.pop(name, None)
(TMP / "home").mkdir()
(TMP / "docker").mkdir()
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowcapacity  # noqa: E402
import flowowner  # noqa: E402
import flowres  # noqa: E402
import flowstack  # noqa: E402
import flowstorage as fs  # noqa: E402

failures = []
GB = 1000 ** 3


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(where, *args):
    return subprocess.run(["git", "-C", str(where), "-c", "user.email=t@example.com", "-c", "user.name=t"] + list(args),
                          capture_output=True, text=True, check=True).stdout.strip()


class Machine:
    """A machine of its own: a repository with worktrees, stacks in the private folder, cards, and what Docker has."""

    def __init__(self, name, stacks=("shop",), main=True):
        self.root = TMP / name
        self.main = self.root / "src" / "shop"
        self.main.mkdir(parents=True)
        git(self.main, "init", "-q")
        git(self.main, "commit", "-q", "--allow-empty", "-m", "init")
        self.common = str(self.main / ".git")
        self.config, self.work = self.root / "config", self.root / "work"
        self.state = self.root / "state" / "stack"
        self.work.mkdir()
        for stack in stacks:
            d = self.config / "repos" / stack / "stack"
            d.mkdir(parents=True)
            self.profile(stack, **({"main_checkout": str(self.main)} if main else {}))
            self.slots(stack, {})
            (self.state / stack / "build-times.json").write_text("{}")
        self.docker = {"images": {}, "containers": [], "volumes": {}, "cache": []}
        self.trim = True
        self.stack_of = lambda path: stacks[0] if stacks and Path(path) == self.main else None

    def profile(self, stack, **over):
        data = {"web_port_base": 8200, "db_port_base": 5500, "slots": 2,
                "data": [{"adapter": "postgres", "service": "db", "volume": "pgdata", "path": "/data", "image": "postgres:16",
                          "user": "app", "name": "app", "password": "p"}],
                "volumes": [{"volume": "uploads", "baseline_from": {"service": "web", "path": "/uploads"}}],
                "images": {"web": {"image": "%s-web:latest" % stack, "dockerfile": "Dockerfile"},
                           "worker": {"image": "%s-worker:latest" % stack, "dockerfile": "Dockerfile"}}}
        data.update(over)
        (self.config / "repos" / stack / "stack" / "stack.json").write_text(json.dumps(data))

    def slots(self, stack, held):
        (self.state / stack).mkdir(parents=True, exist_ok=True)
        (self.state / stack / "slots").write_text("".join("%d\t%s\n" % x for x in sorted(held.items())))

    def worktree(self, name):
        path = self.root / "src" / "shop-worktrees" / name
        git(self.main, "worktree", "add", "-q", "--detach", str(path))
        return str(path)

    def remove(self, path):
        git(self.main, "worktree", "remove", "--force", path)

    def card(self, name, worktree, done=None):
        d = self.work / name
        d.mkdir(exist_ok=True)
        (d / "state.json").write_text(json.dumps({"task": name, "worktree": worktree, "repo": self.common}))
        if done:
            (d / "done.json").write_text(json.dumps({"finished": "2026-12-01T10:00:00", "repos": [
                {"worktree": worktree, "worktree_state": done}]}))

    def image(self, name, bytes=GB, worktree=None, stack="shop", repository=None, **labels):
        labels = {k.replace("_", "-"): v for k, v in labels.items()}
        if worktree:
            labels.update({"flow.build-key": "k", "flow.stack": stack, "flow.worktree": worktree,
                           "flow.repository": repository or self.common})
        self.docker["images"][name] = {"labels": labels, "bytes": bytes}

    def volume(self, name, project=None, bytes=GB, **labels):
        self.docker["volumes"][name] = {"bytes": bytes, "labels": dict(
            labels, **({"com.docker.compose.project": project} if project else {}))}

    def container(self, image, volumes=(), running=False):
        self.docker["containers"].append({"image": image, "volumes": list(volumes), "running": running})

    def ctx(self):
        return {"state_root": self.state, "cache_root": self.root / "cache", "config_dir": self.config,
                "work_dir": self.work, "trim": self.trim, "checkouts": lambda: [{"path": str(self.main)}],
                "stack_of": self.stack_of}

    def save(self):
        folder = Path(os.environ["FAKE_DOCKER"])
        (folder / "state.json").write_text(json.dumps(self.docker))
        for n in ("calls.jsonl", "slow-started"):
            if (folder / n).exists():
                (folder / n).unlink()

    def load(self):
        self.docker = json.loads((Path(os.environ["FAKE_DOCKER"]) / "state.json").read_text())

    def clean(self):
        self.save()
        got = fs.clean(self.ctx())
        self.load()
        return got

    def view(self):
        return fs.view(self.state, {})


def calls():
    path = Path(os.environ["FAKE_DOCKER"]) / "calls.jsonl"
    return [json.loads(l) for l in path.read_text().splitlines()] if path.exists() else []


def images_test():
    print("== images built for a worktree go once it is gone, and only then")
    m = Machine("images")
    here, gone = m.worktree("orders-page"), m.worktree("old-orders")
    by_hand, lost = m.worktree("by-hand"), str(m.root / "elsewhere" / "wt")
    m.remove(gone)
    shutil.rmtree(by_hand)
    m.image("flow-shop-orders-page-web:latest", worktree=here)
    m.image("flow-shop-old-orders-web:latest", worktree=gone, bytes=2 * GB)
    m.image("flow-shop-old-orders-worker:latest", worktree=gone, bytes=3 * GB)
    m.image("flow-shop-by-hand-web:latest", worktree=by_hand)
    m.image("flow-shop-used-web:latest", worktree=gone.replace("old-orders", "used"))
    m.image("flow-shop-ran-web:latest", worktree=gone.replace("old-orders", "ran"))
    m.image("flow-shop-wt-web:latest", worktree=lost, repository=str(m.root / "elsewhere" / ".git"))
    m.image("mytool:latest", worktree=gone)
    m.image("flow-notes:latest", worktree=gone)
    m.container("flow-shop-used-web:latest", running=True)
    m.container("flow-shop-ran-web:latest")
    got = m.clean()
    left = set(m.docker["images"])
    check(got["result"] == "done" and sorted(got["removed"]["images"]) == [
        "flow-shop-old-orders-web:latest", "flow-shop-old-orders-worker:latest"], "the gone worktree's images go (%r)" % got)
    check("flow-shop-orders-page-web:latest" in left, "one whose worktree is there stays")
    check({"flow-shop-used-web:latest", "flow-shop-ran-web:latest"} <= left, "one a container uses, running or stopped, stays")
    check("flow-shop-by-hand-web:latest" in left, "one whose worktree git still lists stays, though its folder went")
    check("flow-shop-wt-web:latest" in left, "one whose repository can't be read stays")
    check({"mytool:latest", "flow-notes:latest"} <= left, "one built from Flow's, with its labels but not its name, stays")
    check(got["bytes"]["images"] == 5 * GB and m.view()["cleaned"]["images"] == {"count": 2, "bytes": 5 * GB}
          and m.view()["cleaned"]["freed"] == 5 * GB, "what it freed is told, from Docker's own totals before and after")
    check(not [c for c in calls() if "prune" in c and "--help" not in c] and all(
        len(c) == 3 for c in calls() if c[:2] == ["image", "rm"]), "each by its exact name, never forced, nothing pruned")

    print("== older images carry no label: their name is held against every worktree there is")
    m = Machine("older", stacks=("shop", "shop-api"))
    m.worktree("orders-page")
    card = str(m.root / "elsewhere" / "checkout")
    m.card("a-card", card)
    finished = str(m.root / "src" / "shop-worktrees" / "finished")
    m.card("finished", finished, done="removed")
    held = m.root / "other" / "held-one"
    held.mkdir(parents=True)
    m.slots("shop", {1: str(held)})
    m.profile("shop", main_checkout=str(m.main), images={
        "web": {"image": "flow-shop-dev-web:latest", "dockerfile": "Dockerfile"}})
    for name in ("orders-page", "checkout", "finished", "held-one", "long-gone", "dev"):
        m.image("flow-shop-%s-web:latest" % name)
    m.image("flow-shop-api-orders-page-web:latest")
    m.image("flow-shop-long-gone-api:latest")
    m.image("flow-bookings-long-gone-web:latest")
    m.image("flow-shop-long-gone-web:v2")
    got = m.clean()
    check(sorted(got["removed"]["images"]) == ["flow-shop-finished-web:latest", "flow-shop-long-gone-web:latest"],
          "gone: no worktree of its name, and the one a finished cleanup removed (%r)" % got["removed"]["images"])
    check({"flow-shop-orders-page-web:latest", "flow-shop-checkout-web:latest", "flow-shop-held-one-web:latest"}
          <= set(m.docker["images"]), "there: listed by git, recorded by a card, or holding a slot")
    check("flow-shop-api-orders-page-web:latest" in m.docker["images"],
          "a name that also reads as another stack's stays while that one's worktree is there")
    check({"flow-shop-dev-web:latest", "flow-shop-long-gone-api:latest", "flow-bookings-long-gone-web:latest",
           "flow-shop-long-gone-web:v2"} <= set(m.docker["images"]),
          "a profile's own image, one of no image or stack Flow knows, and another tag stay")

    print("== what can't be read keeps its images")
    for why, change in (
            ("the stack's checkout is gone", lambda m: m.profile("shop", main_checkout=str(m.root / "nowhere"))),
            ("no checkout of the stack is known", lambda m: (m.profile("shop"), setattr(m, "stack_of", lambda p: None))),
            ("a stack profile does not load", lambda m: (m.config / "repos" / "broken" / "stack").mkdir(parents=True) or
             (m.config / "repos" / "broken" / "stack" / "stack.json").write_text("{"))):
        m = Machine("unread-%s" % re.sub(r"\W+", "-", why))
        m.image("flow-shop-long-gone-web:latest")
        change(m)
        check(m.clean()["removed"]["images"] == [], "kept when %s" % why)
    m = Machine("known-by-checkout")
    m.profile("shop")
    m.image("flow-shop-long-gone-web:latest")
    check(m.clean()["removed"]["images"] == ["flow-shop-long-gone-web:latest"],
          "a stack that names no main checkout is known by the checkouts that run it")


def shared_images_test():
    print("== the stack's shared images: the newest two of each and any in use stay")
    m = Machine("shared")
    for day in range(1, 6):
        m.image("flow-shop-web:deps-%d" % day, **{"flow.build-key": str(day)})
        m.docker["images"]["flow-shop-web:deps-%d" % day]["created"] = "2026-12-%02d 10:00:00 +0000 UTC" % day
    m.container("flow-shop-web:deps-1")
    check(m.clean()["removed"]["images"] == ["flow-shop-web:deps-3", "flow-shop-web:deps-2"], "the others go")


def volumes_test():
    print("== volumes: only a slot's own, and only when nobody holds the slot")
    m = Machine("volumes")
    wt = m.worktree("orders-page")
    m.slots("shop", {1: wt})
    keep = {"flow-shop-slot1_pgdata": "flow-shop-slot1", "flow-shop-baseline-pgdata": None,
            "flow-shop-baseline-uploads": "flow-shop-slot2", "flow-shop-go-cache": "flow-shop-slot2",
            "flow-shop-slot22_x": "flow-shop-slot2", "flow-shop-slot2_nolabel": None, "bookings_db": "bookings",
            "flow-other-slot1_db": "flow-other-slot1", "a" * 64: None, "flow-shop-slot2_busy": "flow-shop-slot2"}
    for name, project in keep.items():
        m.volume(name, project)
    m.volume("flow-shop-slot2_pgdata", "flow-shop-slot2", bytes=3 * GB)
    m.volume("flow-shop-slot2_aws-data", "flow-shop-slot2")
    m.container("busybox", ["flow-shop-slot2_busy"])
    got = m.clean()
    check(sorted(got["removed"]["volumes"]) == ["flow-shop-slot2_aws-data", "flow-shop-slot2_pgdata"]
          and got["bytes"]["volumes"] == 4 * GB, "the free slot's data goes, and what it freed is told (%r)" % got)
    check(set(m.docker["volumes"]) == set(keep), "never a held slot's, a baseline, one the slots share, one without a "
                                                 "label, an unnamed one, another project's, or one a container has")
    using = m.view()["using"]
    check(using["unnamed"] == {"count": 1, "bytes": GB} and using["baselines"] == 2 * GB and using["data"] == 3 * GB,
          "what is left is told by kind, with the unnamed ones counted (%r)" % using)

    print("== a stack whose profile was taken away: its slots, once their worktrees are gone")
    m = Machine("no-profile")
    (m.root / "still").mkdir()
    m.slots("bookings", {1: str(m.root / "still"), 2: str(m.root / "went")})
    for n in (1, 2, 3):
        m.volume("flow-bookings-slot%d_db" % n, "flow-bookings-slot%d" % n)
    check(sorted(m.clean()["removed"]["volumes"]) == ["flow-bookings-slot2_db", "flow-bookings-slot3_db"], "and no other")
    m.volume("flow-bookings-slot3_db", "flow-bookings-slot3")
    (m.config / "repos" / "shop" / "stack" / "stack.json").write_text("{")
    check(m.clean()["removed"]["volumes"] == [], "a profile that does not load may be that stack's: they stay")


def cache_test():
    print("== the build cache: over the limit it is trimmed, and recent cache stays")
    for flags in (["max-used-space", "min-free-space", "reserved-space"], ["reserved-space"], ["keep-storage"]):
        m = Machine("cache-%s" % flags[0])
        m.docker["flags"] = flags
        m.docker["cache"] = [{"bytes": 9 * GB, "unused_h": 900}, {"bytes": 8 * GB, "unused_h": 400},
                             {"bytes": 7 * GB, "unused_h": 200}, {"bytes": 12 * GB, "unused_h": 3}]
        got = m.clean()
        check([c["unused_h"] for c in m.docker["cache"]] == [200, 3] and got["bytes"]["cache"] == 17 * GB
              and m.view()["cleaned"]["cache"] == {"bytes": 17 * GB} and m.view()["using"]["cache"] == 19 * GB,
              "--%s: the least recently used goes until 20 GB are left" % flags[0])
    m.docker["cache"] = [{"bytes": 30 * GB, "unused_h": 100}, {"bytes": 5 * GB, "unused_h": 2}]
    check(m.clean()["bytes"]["cache"] == 0 and len(m.docker["cache"]) == 2, "cache used in the last week stays, however much")
    prunes = lambda: [c for c in calls() if c[:2] == ["builder", "prune"]]  # noqa: E731
    m.docker["cache"] = [{"bytes": 19 * GB, "unused_h": 900}]
    check(m.clean()["result"] == "done" and not prunes(), "under the limit nothing is asked of it, however old")
    m.docker["cache"] = [{"bytes": 50 * GB, "unused_h": 900}]
    m.docker["flags"] = []
    check(m.clean()["result"] == "done" and len(m.docker["cache"]) == 1 and prunes() == [["builder", "prune", "--help"]],
          "a Docker that does not say how much it would keep is not asked to prune")
    m.docker["flags"], m.trim = ["max-used-space"], False
    check(m.clean()["result"] == "done" and not prunes(), "turned off for the machine, it is left alone")


def build_test():
    print("== never while something builds, and a build never waits for it")
    m = Machine("build")
    m.image("flow-shop-long-gone-web:latest")
    m.image("flow-shop-longer-gone-web:latest")
    m.docker["cache"] = [{"bytes": 50 * GB, "unused_h": 900}]
    other = subprocess.Popen([sys.executable, "-c", "import sys, time; sys.path.insert(0, %r)\nimport flowstack\n"
                              "with flowstack.storage_in_use(%r):\n print('held', flush=True); sys.stdin.read()"
                              % (str(ROOT / "lib"), str(m.state))], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    other.stdout.readline()
    got = m.clean()
    check(got["result"] == "busy" and len(m.docker["images"]) == 2 and len(m.docker["cache"]) == 1
          and all(c[0] in ("context", "version") for c in calls()), "a build runs: nothing is looked at or removed")
    rec = fs.read(m.state)
    check(0 < rec["next"] - time.time() <= fs.SOON, "it is tried again within minutes")
    other.communicate("")

    m.docker["slow"] = {"builder prune": 60}
    m.save()
    env = dict(os.environ)
    for by in ("you", "flow"):
        code = ("import sys; sys.path.insert(0, %r)\nimport json, flowstorage\nctx = json.loads(sys.argv[1])\n"
                "ctx.update(checkouts=lambda: [], stack_of=lambda p: None)\nprint(json.dumps(flowstorage.clean(ctx)))"
                % str(ROOT / "lib"))
        ctx = {k: (str(v) if isinstance(v, Path) else v) for k, v in m.ctx().items() if k not in ("checkouts", "stack_of")}
        p = subprocess.Popen([sys.executable, "-c", code, json.dumps(ctx)], stdout=subprocess.PIPE, text=True, env=env,
                             start_new_session=True)
        started = Path(os.environ["FAKE_DOCKER"]) / "slow-started"
        for _ in range(200):
            if started.exists():
                break
            time.sleep(0.05)
        # A build of Flow's own (FLOW_BY) sends the clean-up no Ctrl+C: it gives way by itself.
        os.environ.update(FLOW_INTENT="i-1", FLOW_BY=by)
        began = time.time()
        with flowstack.storage_in_use(m.state):
            waited = time.time() - began
            out = json.loads(p.communicate(timeout=20)[0])
        for name in ("FLOW_INTENT", "FLOW_BY"):
            os.environ.pop(name)
        m.load()
        started.unlink()
        check(waited < 5 and out["result"] == "stopped" and len(m.docker["cache"]) == 1,
              "a build that comes (%s) starts at once: the prune under way is stopped (%.1f s)" % (by, waited))
    check(len(m.docker["images"]) == 0, "what it had removed by then stays removed")
    m.docker["slow"] = {}
    m.clean()
    cleaned = m.view()["cleaned"]
    check(cleaned["images"] == {"count": 2, "bytes": 2 * GB} and cleaned["cache"]["bytes"] == 50 * GB
          and cleaned["freed"] == 52 * GB, "the rest is done later, and told with it as one (%r)" % cleaned)

    stuck = flowres.acquire(m.state / flowstack.STORAGE, {"docker": "clean"}, "running.other")
    code = ("import sys, time; sys.path.insert(0, %r)\nimport flowstack\nflowstack.GIVE_WAY_S = 0.3\nt = time.time()\n"
            "with flowstack.storage_in_use(%r):\n print(time.time() - t)" % (str(ROOT / "lib"), str(m.state)))
    took = float(subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30).stdout)
    stuck.release()
    check(took < 5, "one that could not give way never holds a build up for long (%.1f s)" % took)


def quiet_test():
    print("== no Docker, none running, one elsewhere, a slow one: nothing is done, and it is never started")
    m = Machine("quiet")
    m.image("flow-shop-long-gone-web:latest")
    for why, change in (("not_running", {"down": True}), ("elsewhere", {"host": "ssh://build-box"}),
                        ("elsewhere", {"host": "tcp://192.0.2.4:2376"})):
        m.docker.update({"down": False, "host": "unix:///var/run/docker.sock"}, **change)
        got = m.clean()
        check(got == {"result": why} and len(m.docker["images"]) == 1
              and all(c[0] in ("context", "version") for c in calls()), "%s: %r" % (why, change))
    m.docker.update(down=False, host="unix:///var/run/docker.sock", slow={"image ls": 30})
    real, fs.ASK = fs.ASK, 1
    began = time.time()
    got = m.clean()
    check(got["result"] == "slow" and time.time() - began < 15 and len(m.docker["images"]) == 1, "one too slow to answer")
    fs.ASK = real
    m.docker["slow"] = {}
    path, os.environ["PATH"] = os.environ["PATH"], str(TMP / "nothing")
    got = fs.clean(m.ctx())
    os.environ["PATH"] = path
    check(got == {"result": "no_docker"}, "none installed")
    rec = fs.read(m.state)
    check(rec["next"] - time.time() > fs.LATER - 60 and "checked" not in rec and m.view()["cleaned"] is None,
          "it looks again in an hour, and says nothing was cleaned")
    m = Machine("never", stacks=())
    m.state.mkdir(parents=True)
    (m.state / "shop").mkdir()
    (m.state / "shop" / "slots").write_text("")
    check(m.clean() == {"result": "not_used"} and calls() == [] and m.view() is None,
          "a machine where no stack was ever set up: Docker is asked nothing, and the app has nothing to say")


def keeper_test():
    print("== when: once a day, across restarts, and soon after a worktree went")
    m = Machine("keeper")
    wt = m.worktree("orders-page")
    m.card("orders", wt)
    started = []

    class Ended:
        def poll(self):
            return 0
    now = [time.time()]

    def start():
        m.save()
        fs.clean(m.ctx())
        started.append(now[0])
        rec = fs.read(m.state)
        rec.update(tried=now[0], next=now[0] + fs.DAY)  # as at the test's own time
        fs.write(m.state, rec)
        return Ended()
    keeper = lambda: fs.Keeper(m.state, m.work, start)  # noqa: E731
    k = keeper()

    def tick(after, k):
        now[0] += after
        return k.tick(now[0])
    check(tick(0, k) and not tick(60, k) and not tick(60, keeper()), "the first look starts one; a restart starts no other")
    check(not tick(fs.DAY - 300, k) and tick(200, k), "the next a day later")
    m.card("later", m.worktree("later"))
    tick(700, k)
    m.remove(str(m.root / "src" / "shop-worktrees" / "later"))
    check(not tick(5, k) and tick(fs.SETTLE, k) and not tick(60, k),
          "a card's worktree went (its folder may be gone too): one more, once it settled, and only one")
    m.remove(wt)
    k = keeper()
    check(not tick(60, k) and not tick(60, k) and tick(fs.BETWEEN, k),
          "one that went while the service was down counts too; two never come close together")

    class Runs(Ended):
        def poll(self):
            return None
    k = fs.Keeper(m.state, m.work, lambda: started.append(1) or Runs())
    n = len(started)
    now[0] += 2 * fs.DAY
    k.tick(now[0]), k.tick(now[0] + 60), k.tick(now[0] + 120)
    check(len(started) == n + 1, "never two at once")
    fs.write(m.state, dict(fs.read(m.state), tried=now[0] + 9 * fs.DAY, next=now[0] + 10 * fs.DAY))
    check(tick(0, keeper()), "a clock set back does not put it off")
    never = Machine("keeper-never", stacks=())
    check(not fs.Keeper(never.state, never.work, lambda: 1 / 0).tick(), "nothing starts where no stack was ever set up")

    ticks = []

    class Api:
        def machine_upkeep(self):
            ticks.append("machine")
            raise RuntimeError("no luck")

        def cards(self):
            ticks.append("cards")
            return []
    owner = flowowner.Owner(Api(), upkeep=0)
    owner._upkeep_tick()
    for _ in range(100):
        if len(ticks) == 2:
            break
        time.sleep(0.02)
    check(ticks == ["machine", "cards"], "the service looks on its own schedule, and its trouble never stops the cards'")


def told_test():
    print("== what the machine's page is given")
    m = Machine("told")
    m.image("flow-shop-long-gone-web:latest")
    (m.root / "home").mkdir()
    conf = m.config / "machine.json"
    conf.write_text(json.dumps({"stack_state_dir": str(m.state), "stack_cache_dir": str(m.root / "cache"),
                                "work_dir": str(m.work), "clones_dir": str(m.root / "src"), "home_port": 1}))
    env = dict(os.environ, FLOW_CONFIG_DIR=str(m.config), FLOW_WORK_DIR=str(m.work))
    m.save()
    run = lambda *a: subprocess.run([sys.executable, str(ROOT / "bin" / "flow")] + list(a), capture_output=True,  # noqa: E731
                                    text=True, env=env, timeout=120)
    r = run("storage", "clean", "--json")
    check(r.returncode == 0 and json.loads(r.stdout or "{}").get("removed", {}).get("images") == [
        "flow-shop-long-gone-web:latest"], "`flow storage clean` cleans this machine (%s)" % (r.stderr or r.stdout)[-300:])
    r = run("storage")
    check("Last cleaned" in r.stdout and "1 images" in r.stdout, "`flow storage` says what was last cleaned")
    api = flowapi.Api(["flow"], str(m.work), "t", "v", config_dir=str(m.config), settings=lambda: json.loads(conf.read_text()))
    code, view = api.route("GET", "/api/machine/storage", {}, None)
    check(code == 200 and view["trim"] is True and view["cleaned"]["images"]["count"] == 1 and view["checked"],
          "GET /api/machine/storage says it too")
    check(api.route("POST", "/api/machine/storage", {}, {"trim": False})[1]["trim"] is False
          and json.loads(conf.read_text())["trim_build_cache"] is False
          and api.route("GET", "/api/machine/storage", {}, None)[1]["trim"] is False, "the build cache's trim is a setting")
    try:
        api.route("POST", "/api/machine/storage", {}, {"trim": "no"})
        check(False, "anything but on or off is refused")
    except flowapi.ApiError as e:
        check(e.code == 400, "anything but on or off is refused")
    runs = []
    api.start_command = lambda what, args, cwd, kind, log=None: runs.append((what, args, kind)) or subprocess.Popen(["true"])
    fs.write(m.state, {})
    api.machine_upkeep()
    check(runs == [("storage", ["storage", "clean", "--json"], "upkeep")],
          "the service starts it as a command of its own, with upkeep's deadline")
    low = flowcapacity.disk_low
    check(low(10 * GB, 100 * GB) and not low(16 * GB, 100 * GB) and low(36 * GB, 500 * GB) and not low(60 * GB, 2000 * GB)
          and low(40 * GB, 2000 * GB), "a disk is low under a tenth free, never with 50 GB free, always under 15 GB")
    disk = flowcapacity.disk([m.work / "not-there-yet"])
    check(disk["total"] >= disk["free"] > 0 and isinstance(disk["low"], bool), "the disk of a folder not made yet is told")


def sources_test():
    print("== nothing Flow removes leaves an unnamed volume behind")
    files = sorted((ROOT / "lib").glob("*.py")) + [ROOT / "bin" / "flow"]
    bad = []
    for f in files:
        for n, line in enumerate(f.read_text().splitlines(), 1):
            if re.search(r'"docker", "rm"', line) and '"-v"' not in line:
                bad.append("%s:%d" % (f.name, n))
            if re.search(r'compose\("down"', line) and '"-v"' not in line and "--remove-orphans" in line \
                    and "self.compose(" not in line:
                bad.append("%s:%d" % (f.name, n))
            if re.search(r'"(volume|system|image|container)", "prune"', line):
                bad.append("%s:%d prunes" % (f.name, n))
    check(not bad, "every container is removed with its unnamed volumes, and no volume or image is ever pruned (%s)" % bad)
    seen = []

    class Slot(flowstack.Stack):
        def __init__(self):
            pass

        def compose(self, *args, **kw):
            seen.append(args)
    Slot().compose_down()
    check(seen == [("rm", "--stop", "--force", "--volumes"), ("down", "--remove-orphans")],
          "a slot reset or stopped: its containers with their unnamed volumes, then its network; named ones stay")


if __name__ == "__main__":
    try:
        for test in (images_test, shared_images_test, volumes_test, cache_test, build_test, quiet_test, keeper_test,
                     told_test, sources_test):
            test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    sys.exit(1 if failures else 0)
