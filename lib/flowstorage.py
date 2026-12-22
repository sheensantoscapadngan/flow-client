"""Docker storage no single card owns, kept in check by itself (app/docs/design.md section 13, `flow storage`).

A card's cleanup (lib/flowdone.py) removes what the card's own slot made. What is left belongs to no card: images built
for a worktree that has since gone, the shared app images past the newest two, data of a slot nobody holds, and
Docker's build cache. flow home looks once a day, and shortly after a worktree went (Keeper), and `flow storage clean`
removes, in this order:

  1. images    `flow-<stack>-<worktree>-<image>:latest`, once that worktree is gone. One Flow labelled says which
               worktree and repository it is of (lib/flowstack.py image_labels); an older one only has its name, which
               is held against the name of every worktree there is. Then the stack's older shared images
               (flowstack.older_images).
  2. volumes   a slot's own (its compose project's label and name), when nobody holds that slot. Never a baseline,
               one several slots share, or one with no label of Flow's.
  3. cache     Docker's build cache not used for CACHE_UNUSED, and only while there is more than CACHE_LIMIT of it, the
               least recently used first. It is shared with builds outside Flow, so machine.json's
               `"trim_build_cache": false` turns this one off.

Ownership is proved, never guessed: whatever can't be read (a repository, a stack profile, Docker's list of containers)
keeps what it would have told about. Every image and volume is removed by its exact name, never forced, so Docker
refuses one a container uses, running or stopped. The one prune is the build cache's, which can always be built again.

It never gets in the way: it takes the machine's Docker storage as a resource (lib/flowres.py `docker`) only when no
build has it, and a build that comes stops it at once. No Docker, one that is not running, not on this machine, or too
slow to answer: nothing is done, and Docker is never started for it. Nothing is asked of Docker on a machine where no
stack was ever set up (used_here).

What it did is kept in the stacks' state folder (.docker/storage.json), which `flow capacity` gives the app (view).
Standard library only."""
import json
import os
import re
import shutil
import subprocess
import time
import traceback
from pathlib import Path

import flowres
import flowstack

FILE = "storage.json"
SETTING = "trim_build_cache"
CACHE_LIMIT = 20 * 1000 ** 3
CACHE_UNUSED = "168h"
DAY = 24 * 3600
# After a build was in the way, or a build stopped it; after Docker did not answer; and the least time between two
# looks because a worktree went.
SOON, LATER, BETWEEN = 600, 3600, 600
# A worktree that went is looked after once it has been gone this long: the card's cleanup has ended by then.
SETTLE = 60
POLL = 0.1
# The most seconds one command may take: a question, Docker adding up what it uses, a removal, the cache's prune.
ASK, COUNT, REMOVE, PRUNE = 20, 180, 120, 900


class GaveWay(Exception):
    """A build wants Docker's storage: the clean-up stops where it is and carries on later."""


class Silent(Exception):
    """Docker did not answer in time."""


def iso(at):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))


def read(state_root):
    """What the last clean-up here wrote: {result, tried, next, watch, checked, cleaned, using}."""
    return read_json(Path(state_root) / flowstack.STORAGE / FILE)


def read_json(path):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def write(state_root, rec):
    path = Path(state_root) / flowstack.STORAGE / FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".%d.tmp" % os.getpid())
    tmp.write_text(json.dumps(rec, indent=1) + "\n")
    os.replace(str(tmp), str(path))


# ------------------------------------------------------------------------------------------------ the stacks here

def holders(state):
    """{slot: the worktree that holds it} from a stack's state folder, or None when it can't be read."""
    try:
        lines = (Path(state) / "slots").read_text().splitlines()
    except OSError:
        return None
    return {int(s): root for s, _, root in (line.partition("\t") for line in lines) if s.isdigit() and root}


def used(state):
    """Whether a stack ran here, from what running one leaves in its state folder (looking at one makes the folder)."""
    state = Path(state)
    return bool(holders(state)) or any((state / n).exists() for n in ("baseline-created", "build-times.json", "teardown"))


def used_here(state_root):
    """The names of the stacks that ever ran on this machine. None: Docker is asked nothing at all."""
    try:
        folders = [d for d in Path(state_root).iterdir() if d.is_dir() and not d.name.startswith(".")]
    except OSError:
        return []
    return sorted(d.name for d in folders if used(d))


def load_profiles(ctx):
    """([(repository's folder name, Profile)], whether every one could be read)."""
    found, whole = [], True
    for f in sorted((Path(ctx["config_dir"]) / "repos").glob("*/stack/stack.json")):
        name = f.parent.parent.name
        try:
            found.append((name, flowstack.Profile(f.parent, name, ctx["state_root"], ctx["cache_root"],
                                                  ctx.get("port_offset", 0))))
        except Exception:  # noqa: BLE001 - a profile being edited: what it would have told about is kept
            whole = False
    return found, whole


# ------------------------------------------------------------------------------------------------ the worktrees here

def git(args, timeout=60):
    try:
        r = subprocess.run(["git"] + args, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout if r.returncode == 0 else None


def card_worktrees(work_dir):
    """(the worktrees the cards on this machine record and that are there or may come back, the repositories they are
    of). One its card's finished cleanup removed is gone; any other missing one counts as there."""
    paths, repos = set(), set()
    try:
        folders = [d for d in Path(work_dir).iterdir() if (d / "state.json").is_file()]
    except OSError:
        return paths, repos
    for d in folders:
        state, done = read_json(d / "state.json"), read_json(d / "done.json")
        removed = {r.get("worktree") for r in (done.get("repos") or [] if done.get("finished") else [])
                   if r.get("worktree_state") in ("removed", "gone")}
        rows = [state] + [l for l in state.get("linked") or [] if isinstance(l, dict)]
        for row in rows:
            wt = row.get("worktree")
            if isinstance(wt, str) and wt and (os.path.isdir(wt) or wt not in removed):
                paths.add(wt)
            if isinstance(row.get("repo"), str) and row["repo"].startswith("/"):
                repos.add(row["repo"])
    return paths, repos


class Worktrees:
    """Every worktree on this machine as far as Flow can tell: what git lists for each repository it knows (one whose
    folder went by hand stays listed, and counts, until git forgets it), what the cards record, and the slots'
    holders."""

    def __init__(self):
        self.paths = set()
        self.names = set()
        self.listed = {}    # a repository's git folder -> whether its worktrees could be listed
        self.stacks = {}    # a stack's name -> its repositories' git folders

    def add(self, path):
        self.paths |= {str(path), os.path.realpath(str(path))}
        self.names.add(flowstack.slugify(Path(path).name))

    def repository(self, path, stack=None):
        """Reads the worktrees of the repository `path` (a checkout, or its git folder) is of; `stack`: whose it is."""
        common = str(path)
        if os.path.isdir(os.path.join(common, ".git")) or os.path.isfile(os.path.join(common, ".git")):
            common = (git(["-C", common, "rev-parse", "--path-format=absolute", "--git-common-dir"]) or "").strip()
        common = os.path.realpath(common) if common else str(path)
        if common not in self.listed:
            out = git(["--git-dir", common, "worktree", "list", "--porcelain"]) if os.path.isdir(common) else None
            self.listed[common] = out is not None
            for line in (out or "").splitlines():
                if line.startswith("worktree "):
                    self.add(line[len("worktree "):])
        if stack:
            self.stacks.setdefault(stack, set()).add(common)
        return self.listed[common]

    def read(self, stack):
        """Whether every worktree of a stack's repository is known: it has one, and each could be listed."""
        repos = self.stacks.get(stack)
        return bool(repos) and all(self.listed[r] for r in repos)


def worktrees(ctx, profiles, checkouts=(), wanted=lambda: False):
    """The Worktrees there are now. `checkouts`: the main checkouts Flow knows; `wanted`: as for Docker."""
    found = Worktrees()
    by_folder = {folder: p.name for folder, p in profiles}
    paths, repos = card_worktrees(ctx["work_dir"])
    for name in used_here(ctx["state_root"]):
        paths |= {h for h in (holders(Path(ctx["state_root"]) / name) or {}).values() if os.path.isdir(h)}
    for path in paths:
        found.add(path)
    for path in sorted({p for p in set(paths) | repos if os.path.isdir(p)} | set(checkouts)):
        if wanted():
            raise GaveWay()
        found.repository(path)
    # Which stack each repository runs, asked once per repository.
    for common in list(found.listed):
        main = os.path.dirname(common) if os.path.basename(common) == ".git" else common
        folder = ctx["stack_of"](main)
        if folder in by_folder:
            found.repository(common, by_folder[folder])
    for _, p in profiles:
        if p.main:
            found.repository(str(p.main), p.name)
    return found


# ------------------------------------------------------------------------------------------------ asking Docker

class Docker:
    """Runs `docker` commands, each with its time limit, stopping the one that runs the moment `wanted()` says a build
    waits."""

    def __init__(self, wanted=lambda: False):
        self.wanted = wanted

    def __call__(self, *args, timeout=None):
        """(exit code, output) of `docker <args>`; code None when there is no docker to run."""
        if self.wanted():
            raise GaveWay()
        try:
            proc = subprocess.Popen(["docker"] + list(args), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT if args[-1] == "--help" else subprocess.DEVNULL, text=True)
        except OSError:
            return None, ""
        end = time.time() + (timeout or ASK)
        try:
            while True:
                try:
                    out, _ = proc.communicate(timeout=POLL)
                    return proc.returncode, out
                except subprocess.TimeoutExpired:
                    if self.wanted():
                        raise GaveWay()
                    if time.time() > end:
                        raise Silent()
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()

    def lines(self, *args, timeout=None):
        """A listing's lines, or None when Docker could not give it."""
        code, out = self(*args, timeout=timeout)
        return [l for l in out.splitlines() if l.strip()] if code == 0 else None

    def here(self):
        """Why nothing can be cleaned up (no_docker, elsewhere, not_running), or None: Docker answers, on this machine.
        One a context or DOCKER_HOST reaches elsewhere holds other machines' work."""
        if not shutil.which("docker"):
            return "no_docker"
        code, host = self("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
        for h in [os.environ.get("DOCKER_HOST") or "", host.strip()]:
            if h and not h.startswith(("unix://", "npipe://")):
                return "elsewhere"
        if code != 0 or not host.strip():
            return "elsewhere"
        code, _ = self("version", "--format", "{{.Server.Version}}")
        return None if code == 0 else "not_running"


def totals(docker):
    """Bytes in use by kind, {images, containers, volumes, cache}, from `docker system df`; {} when it can't say."""
    try:
        rows = docker.lines("system", "df", "--format", "{{json .}}", timeout=COUNT)
    except Silent:
        return {}
    kinds = {"Images": "images", "Containers": "containers", "Local Volumes": "volumes", "Build Cache": "cache"}
    found = {}
    for row in rows or []:
        try:
            data = json.loads(row)
        except ValueError:
            continue
        if isinstance(data, dict) and data.get("Type") in kinds:
            found[kinds[data["Type"]]] = flowstack.size_bytes(data.get("Size"))
    return found


def volume_rows(docker):
    """[{name, bytes, unused}] of every volume, from `docker system df -v`; None when it can't say."""
    try:
        code, out = docker("system", "df", "-v", "--format", "{{json .}}", timeout=COUNT)
        data = json.loads(out or "null") if code == 0 else None
    except (Silent, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return [{"name": v["Name"], "bytes": flowstack.size_bytes(v.get("Size")), "unused": str(v.get("Links")) == "0"}
            for v in data.get("Volumes") or [] if isinstance(v, dict) and v.get("Name")]


def cache_flags(text):
    """The options that keep CACHE_LIMIT of the build cache and everything used in the last CACHE_UNUSED, as the
    installed `docker builder prune` names them (its --help); None when it is not clear that it takes them."""
    has = lambda flag: re.search(r"^\s+(?:-\w, )?--%s\b" % flag, text or "", re.M)  # noqa: E731
    keep = next((f for f in ("max-used-space", "reserved-space", "keep-storage") if has(f)), None)
    if not keep or not has("filter") or not has("force"):
        return None
    return ["--force", "--filter", "until=%s" % CACHE_UNUSED, "--%s" % keep, str(CACHE_LIMIT)]


def reclaimed(text):
    """The bytes a prune says it freed: "Total reclaimed space: 1.2GB", or buildx's "Total:  1.2GB"."""
    m = re.findall(r"^Total(?: reclaimed space)?:\s*([\d.]+\s*[A-Za-z]*)\s*$", text or "", re.M)
    return flowstack.size_bytes(m[-1]) if m else 0


# ------------------------------------------------------------------------------------------------ the clean-up

UNNAMED = re.compile(r"^[0-9a-f]{64}$")
SLOT = re.compile(r"^flow-(.+)-slot(\d+)$")


class CleanUp:
    """One look at this machine's Docker storage: what is Flow's and nobody's any more goes. `ctx`: {state_root,
    cache_root, config_dir, work_dir, port_offset, trim, checkouts() (the checkouts Flow knows: [{path}]),
    stack_of(checkout) (the folder name of the stack profile it runs, or None)}."""

    def __init__(self, ctx, docker, checkouts=()):
        self.ctx = ctx
        self.docker = docker
        self.checkouts = checkouts
        self.profiles, self.whole = load_profiles(ctx)
        self.removed = {"images": [], "volumes": []}
        self.bytes = {"images": 0, "volumes": 0, "cache": 0}
        self.using = None
        self.trees = None

    def run(self):
        """Removes what may go; `using`, what is left by kind, once it got to the end."""
        self.trees = worktrees(self.ctx, self.profiles, self.checkouts, self.docker.wanted)
        rows = volume_rows(self.docker)
        images = self.old_images()
        before = totals(self.docker)
        try:
            for image in images:
                if self.docker("image", "rm", image, timeout=REMOVE)[0] == 0:
                    self.removed["images"].append(image)
        finally:
            after = None
            if self.removed["images"]:
                # Images share layers, so what removing them freed is the difference, not the sum of their sizes.
                try:
                    after = totals(self.docker)
                except GaveWay:
                    after = {}
                self.bytes["images"] = max(0, before.get("images", 0) - after["images"]) if "images" in after else 0
        sizes = {r["name"]: r["bytes"] for r in rows or []}
        for name in self.spare_volumes():
            if self.docker("volume", "rm", name, timeout=REMOVE)[0] == 0:
                self.removed["volumes"].append(name)
                self.bytes["volumes"] += sizes.get(name, 0)
        left = dict(before, **(after or {}))
        self.trim_cache(left.get("cache"))
        self.using = self.what_is_left(left, rows)

    # -- images
    def old_images(self):
        """The names of the images to remove."""
        listing = self.docker.lines("image", "ls", "--format", "{{.Repository}}\t{{.Tag}}")
        containers = self.docker.lines("ps", "-a", "--no-trunc", "--format", "{{.Image}}")
        if listing is None or containers is None:
            return []
        in_use = set(containers)
        found = []
        for repo, _, tag in (line.partition("\t") for line in listing):
            name = "%s:%s" % (repo, tag)
            if tag == "latest" and repo.startswith("flow-") and not {repo, name} & in_use and self.worktree_gone(repo):
                found.append(name)
        for _, p in self.profiles:
            if flowstack.builds_images(p):
                shared = self.docker.lines(*flowstack.SHARED_IMAGES)
                found += [r["image"] for r in flowstack.older_images(p, "\n".join(shared or []), in_use)]
        return found

    def worktree_gone(self, repo):
        """Whether `flow-<stack>-<worktree>-<image>` was built for a worktree that is gone."""
        if any(repo == str(spec.get("image")).split(":")[0] for _, p in self.profiles for spec in p.raw["images"].values()):
            return False  # a profile's own image, which every slot may run
        code, out = self.docker("image", "inspect", "--format", "{{json .Config.Labels}}", "%s:latest" % repo)
        try:
            labels = (json.loads(out or "null") or {}) if code == 0 else None
        except ValueError:
            labels = None
        if not isinstance(labels, dict):
            return False
        path, stack = labels.get("flow.worktree"), labels.get("flow.stack")
        if path or stack:
            # An image built from one of Flow's has its labels too: only the name Flow gives says it is Flow's.
            name, repository = flowstack.slugify(Path(path or "").name), labels.get("flow.repository") or ""
            return bool(path and stack and repo.startswith("flow-%s-%s-" % (stack, name)) and not os.path.lexists(path)
                        and os.path.isabs(repository) and self.trees.repository(repository)
                        and path not in self.trees.paths and name not in self.trees.names)
        readings = []
        for _, p in self.profiles:
            for image in p.raw["images"]:
                start, end = "flow-%s-" % p.name, "-%s" % flowstack.slugify(image)
                name = repo[len(start):-len(end)] if repo.startswith(start) and repo.endswith(end) else ""
                if name and flowstack.slugify(name) == name:
                    readings.append((p.name, name))
        # Every way to read the name must say so: "flow-shop-api-web" is shop's "api", or the shop-api stack's own.
        return bool(readings) and self.whole and all(self.trees.read(stack) and name not in self.trees.names
                                                     for stack, name in readings)

    # -- volumes
    def baselines(self):
        return {st.baseline_volume for _, p in self.profiles for st in p.stores} | \
            {p.baseline_volume(v["volume"]) for _, p in self.profiles for v in p.raw["volumes"] if v.get("volume")}

    def spare_volumes(self):
        """The volumes of slots nobody holds that no container, running or stopped, has."""
        listing = self.docker.lines("volume", "ls", "--format", '{{.Name}}\t{{.Label "com.docker.compose.project"}}')
        found, baselines = [], self.baselines()
        for name, _, project in (line.partition("\t") for line in listing or []):
            m = SLOT.match(project)
            if not m or name in baselines or not flowstack.slot_volume(name, project) \
                    or not self.slot_gone(m.group(1), int(m.group(2))):
                continue
            if self.docker.lines("ps", "-a", "-q", "--filter", "volume=%s" % name) == []:
                found.append(name)
        return found

    def slot_gone(self, stack, slot):
        """Whether a slot is nobody's: its stack ran here and no worktree holds it. A stack whose profile was taken away
        has no cleanup that would give its slots back, so there a holder that is gone counts as none."""
        held = holders(Path(self.ctx["state_root"]) / stack)
        if held is None:
            return False
        if stack in {p.name for _, p in self.profiles}:
            return slot not in held
        return self.whole and (slot not in held or not os.path.lexists(held[slot]))

    # -- the build cache
    def trim_cache(self, size):
        if not self.ctx.get("trim", True) or not size or size <= CACHE_LIMIT:
            return
        code, text = self.docker("builder", "prune", "--help")
        flags = cache_flags(text) if code == 0 else None
        if flags:
            code, out = self.docker("builder", "prune", *flags, timeout=PRUNE)
            self.bytes["cache"] = reclaimed(out) if code == 0 else 0

    # -- what is left
    def what_is_left(self, left, rows):
        """{images, cache, data (the slots' own), baselines, unnamed: {count, bytes}} in bytes, what can be told of it."""
        out = {k: left[k] for k in ("images", "cache") if k in left}
        if "cache" in out:
            out["cache"] = max(0, out["cache"] - self.bytes["cache"])
        if rows is None:
            return out
        baselines = self.baselines()
        rows = [r for r in rows if r["name"] not in self.removed["volumes"]]
        unnamed = [r for r in rows if r["unused"] and UNNAMED.match(r["name"])]
        slots = ["flow-%s-slot%d" % (p.name, n) for _, p in self.profiles for n in range(1, p.slots + 1)]
        out["data"] = sum(r["bytes"] for r in rows if any(flowstack.slot_volume(r["name"], s) for s in slots))
        out["baselines"] = sum(r["bytes"] for r in rows if r["name"] in baselines)
        out["unnamed"] = {"count": len(unnamed), "bytes": sum(r["bytes"] for r in unnamed)}
        return out


def waited_for(state_root):
    """Whether something waits for the machine's Docker storage: a build about to start."""
    return any(c.get("waits") and c.get("pid") != os.getpid()
               for c in flowres._read_claims(Path(state_root) / flowstack.STORAGE))


def clean(ctx):
    """`flow storage clean`: one clean-up, and what it did kept for the app. Its result: done, busy (a build has the
    storage), stopped (one came), not_used (no stack was ever set up here), no_docker, not_running, elsewhere, slow,
    failed."""
    root = Path(ctx["state_root"])
    if not used_here(root):
        return {"result": "not_used"}
    rec, now = read(root), time.time()
    job, last = None, rec.get("result")
    try:
        # What it is asked for in a card's name is no reason to go before a build.
        for name in ("FLOW_INTENT", "FLOW_BY", "FLOW_INTENT_AT"):
            os.environ.pop(name, None)
        docker = Docker(lambda: waited_for(root))
        away = docker.here()
        checkouts = [] if away else [c["path"] for c in ctx["checkouts"]()]
        if away:
            result = away
        else:
            with flowres.phase(root / flowstack.STORAGE, {"docker": "clean"}, "running.other", wait=False, by="flow",
                               yields=True):
                job = CleanUp(ctx, docker, checkouts)
                job.run()
                result = "done"
    except flowres.Busy:
        result = "busy"
    except (GaveWay, KeyboardInterrupt):
        result = "stopped"
    except Silent:
        result = "slow"
    except Exception:  # noqa: BLE001 - said in the service's log; what was removed is still told, and it tries again later
        traceback.print_exc()
        result = "failed"
    rec.update(result=result, tried=now, next=now + {"done": DAY, "busy": SOON, "stopped": SOON}.get(result, LATER))
    if job:
        rec["watch"] = sorted(p for p in (job.trees.paths if job.trees else ()) if os.path.isdir(p))
        cleaned = told(job, now)
        if cleaned and last == "stopped" and rec.get("cleaned"):
            cleaned = added(rec["cleaned"], cleaned)  # the rest of the one a build stopped
        rec["cleaned"] = cleaned or rec.get("cleaned")
    if result == "done":
        rec.update(checked=iso(now), using=job.using)
    write(root, rec)
    return dict({"result": result}, **({"removed": job.removed, "bytes": job.bytes} if job else {}))


def told(job, at):
    """What a clean-up removed, for the app: {at, freed, images: {count, bytes}, volumes: {count, bytes}, cache:
    {bytes}}; None when it removed nothing."""
    if not any(job.removed.values()) and not job.bytes["cache"]:
        return None
    return {"at": iso(at), "freed": sum(job.bytes.values()), "cache": {"bytes": job.bytes["cache"]},
            **{k: {"count": len(job.removed[k]), "bytes": job.bytes[k]} for k in ("images", "volumes")}}


def added(a, b):
    out = dict(b, freed=a["freed"] + b["freed"])
    for k in ("images", "volumes", "cache"):
        out[k] = {f: a[k][f] + b[k][f] for f in b[k]}
    return out


def trims(config):
    return (config or {}).get(SETTING, True) is not False


def view(state_root, config):
    """What the machine's page says of it: {trim (whether the build cache is trimmed), limit (bytes of it kept),
    checked, cleaned (told), using (CleanUp.what_is_left)}; None on a machine where no stack was ever set up."""
    if not used_here(state_root):
        return None
    rec = read(state_root)
    return {"trim": trims(config), "limit": CACHE_LIMIT, "checked": rec.get("checked"), "cleaned": rec.get("cleaned"),
            "using": rec.get("using")}


# ------------------------------------------------------------------------------------------------ when

class Keeper:
    """flow home's part: tick() every minute or so starts a clean-up when one is due. Once a day by what the last one
    wrote, so a service started again does not start another; and once a worktree that was there has been gone for
    SETTLE, whoever removed it (a card cleaned up, deleted, a terminal). `start()` starts `flow storage clean` and
    returns its process."""

    def __init__(self, state_root, work_dir, start):
        self.state_root = state_root
        self.work_dir = work_dir
        self.start = start
        self.seen = set()
        self.went = None
        self.proc = None

    def tick(self, now=None):
        now = time.time() if now is None else now
        if self.proc is not None and self.proc.poll() is None:
            return False
        if not used_here(self.state_root):
            return False
        rec = read(self.state_root)
        here = {p for p in card_worktrees(self.work_dir)[0] if os.path.isdir(p)}
        gone = {p for p in self.seen | set(rec.get("watch") or []) if not os.path.isdir(p)}
        self.seen |= here
        self.went = (self.went or now) if gone else None
        early = gone and rec.get("result") == "done" and now - self.went >= SETTLE and now - rec.get("tried", 0) >= BETWEEN
        # A clock set back would put the next one far off: never more than a day after the last.
        if not early and rec.get("tried", 0) <= now < rec.get("next", 0):
            return False
        self.seen, self.went = here, None
        self.proc = self.start()
        return True
