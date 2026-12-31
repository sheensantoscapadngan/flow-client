"""`flow capacity --json`: how much room this machine has for more work, so the app can place a new card on the
machine with the most room. Standard library only; every probe has a timeout and is left out (null) when it fails,
so a report always comes back.

The report:
  host, os, cpus, load [1, 5, 15 min], memory {total, available} (bytes), disk_free (bytes, the work folder's disk)
  disk         {free, total, low}: the fullest disk Flow uses here, the work folder's or Docker's (null when unknown)
  storage      what the clean-up of Docker's storage last did and what uses it (lib/flowstorage.py view); null where
               no stack was ever set up
  cpu_percent  how busy the processors are, 0-100, measured over about a second (null when it can't be measured)
  containers   {runtime: OrbStack | Docker Desktop | Docker Engine | null, running, memory_total}
  slots        per repository with a stack profile: {repo, in_use, total, per_slot_memory_estimate, estimate_from}
  running      the stages running now across tasks: {task, stage, command, heavy}
  repos        each configured repository: {repo, present, stack_data: fresh | stale | missing | null}
  doctor       {ok, failing: [ids], terminal?}: the required doctor items that are not ok; `terminal` the `flow` a
               terminal finds when Flow isn't linked into it (null when none)
  headroom     0-100; `reason` says what limits it most, `headroom_parts` the numbers below
  line         {limit, working, waiting}: how many cards the machine works on at a time, and the cards that hold a
               turn or wait for one (line)

Headroom. A new card needs room for one more slot, so the slot it would need (the largest per-slot estimate here,
4 GiB when nothing tells otherwise) is reserved first:

  memory_part = clamp((free - slot_need) / memory.total, 0, 1)
  load_part   = clamp(1 - load_1min / cpus, 0, 1)
  headroom    = round(100 * memory_part * load_part / (1 + heavy_running))

where free is memory.available, except under Docker Desktop, whose VM has a fixed size: there it is at most that
size less the slots already running (in_use * per_slot_memory_estimate). So a machine with half its memory free
after the slot, idle CPUs and nothing heavy running scores 50; each heavy
stage already running (implement, the review-fix rounds, a test pass, finish's verification) halves, thirds... what
is left. Without a memory reading, memory_part is 0.5. `reason` names what limits it most.
"""
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import flowpid
import flowres

PROBE_TIMEOUT = 10
CPU_SAMPLE_SECONDS = 1.0
DEFAULT_SLOT_MEMORY = 4 * 2 ** 30
STACK_DATA_MAX_AGE = 14 * 24 * 3600
# Stages that run builds, test suites, browsers or slot containers on this machine. Plans, reviews, walks and
# conversations are Claude or Codex working in the cloud, and cost this machine little.
HEAVY_STAGES = {"implement", "autofix", "test", "finish", "verify", "fix-check", "followup-test"}
HEAVY_COMMANDS = {"test", "finish"}


def run(args, timeout=PROBE_TIMEOUT):
    """(returncode, stdout) of a probe; a missing program or a timeout is (None, "")."""
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
        return r.returncode, r.stdout
    except (OSError, subprocess.SubprocessError):
        return None, ""


# --------------------------------------------------------------------------------------- the machine

def parse_vm_stat(total, stat):
    """macOS: {total, available} from `sysctl -n hw.memsize` and `vm_stat`. Available is what macOS can hand out
    without swapping: free pages, plus the inactive, speculative and purgeable ones it reclaims."""
    page = int(re.search(r"page size of (\d+) bytes", stat).group(1))
    pages = {m.group(1).strip().lower(): int(m.group(2)) for m in re.finditer(r"^([^:\n]+):\s+(\d+)\.?$", stat, re.M)}
    avail = sum(pages.get(k, 0) for k in ("pages free", "pages inactive", "pages speculative", "pages purgeable"))
    return {"total": int(total.strip()), "available": avail * page}


def parse_meminfo(text):
    """Linux: {total, available} from /proc/meminfo."""
    values = {}
    for line in text.splitlines():
        key, _, rest = line.partition(":")
        if rest.split():
            values[key.strip()] = int(rest.split()[0]) * 1024
    return {"total": values["MemTotal"], "available": values.get("MemAvailable", values.get("MemFree"))}


def memory():
    """{total, available} in bytes, or None."""
    try:
        if sys.platform == "darwin":
            code, total = run(["sysctl", "-n", "hw.memsize"])
            code2, stat = run(["vm_stat"])
            return parse_vm_stat(total, stat) if code == 0 and code2 == 0 else None
        with open("/proc/meminfo") as f:
            return parse_meminfo(f.read())
    except (OSError, ValueError, KeyError, AttributeError):
        return None


def parse_top_cpu(text):
    """macOS: the percent of the processors in use, from `top -l 2 -n 0 -s 1`: 100 less the idle share of its last
    "CPU usage: 5.12% user, 9.0% sys, 85.88% idle" line. The first sample counts from an arbitrary start, so with
    fewer than two there is no reading (None)."""
    idle = re.findall(r"^CPU usage:.*?([\d.]+)% idle", text or "", re.M)
    if len(idle) < 2:
        return None
    return int(round(min(max(100 - float(idle[-1]), 0.0), 100.0)))


def parse_proc_stat(text):
    """Linux: (idle, total) clock ticks from /proc/stat's "cpu" line, or None. Waiting on the disk counts as idle;
    guest time is already in user, so only the first eight fields add up to the total."""
    for line in (text or "").splitlines():
        fields = line.split()
        if fields[:1] == ["cpu"] and len(fields) >= 5:
            try:
                ticks = [int(x) for x in fields[1:9]]
            except ValueError:
                return None
            return ticks[3] + (ticks[4] if len(ticks) > 4 else 0), sum(ticks)
    return None


def cpu_between(before, after):
    """The percent of the processors in use between two /proc/stat readings, or None."""
    if not before or not after or after[1] <= before[1]:
        return None
    total = after[1] - before[1]
    busy = total - (after[0] - before[0])
    return int(round(min(max(100.0 * busy / total, 0.0), 100.0)))


def cpu_sampler(system=sys.platform, proc_stat="/proc/stat"):
    """Starts measuring how busy the processors are over CPU_SAMPLE_SECONDS, so the report's other probes run
    meanwhile; returns a function that waits for the reading and gives the percent, or None when it can't be had."""
    started = time.time()
    if system == "darwin":
        try:
            proc = subprocess.Popen(["top", "-l", "2", "-n", "0", "-s", "%d" % CPU_SAMPLE_SECONDS],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, text=True)
        except OSError:
            return lambda: None

        def mac():
            try:
                out, _ = proc.communicate(timeout=PROBE_TIMEOUT)
            except subprocess.SubprocessError:
                proc.kill()
                proc.communicate()
                return None
            return parse_top_cpu(out) if proc.returncode == 0 else None
        return mac

    def read():
        try:
            with open(proc_stat) as f:
                return parse_proc_stat(f.read())
        except OSError:
            return None
    first = read()

    def linux():
        if first is None:
            return None
        time.sleep(max(0.0, CPU_SAMPLE_SECONDS - (time.time() - started)))
        return cpu_between(first, read())
    return linux


def disk_free(path):
    path = Path(path)
    while not path.exists() and path != path.parent:
        path = path.parent
    try:
        return shutil.disk_usage(str(path)).free
    except OSError:
        return None


def disk_low(free, total):
    """Whether a disk is running low: under a tenth of it free, but never a warning with 50 GB free, and always one
    under 15 GB, about what one more build and its data need."""
    gb = 1000 ** 3
    return free < max(15 * gb, min(total / 10.0, 50 * gb))


def disk(paths):
    """{free, total, low} of the disk with the smallest share free among those `paths` are on, or None."""
    found = []
    for path in paths:
        path = Path(path)
        while not path.exists() and path != path.parent:
            path = path.parent
        try:
            use = shutil.disk_usage(str(path))
        except OSError:
            continue
        if use.total:
            found.append((use.free / float(use.total), {"free": use.free, "total": use.total,
                                                        "low": disk_low(use.free, use.total)}))
    return min(found, key=lambda x: x[0])[1] if found else None


# Where Docker keeps its data on Linux, when that is a disk of its own; a Mac's is a file on its one disk.
DOCKER_ROOT = "/var/lib/docker"


def containers():
    import flowops
    code, out = run(["docker", "info", "--format", "{{json .}}"])
    if code is None:
        return {"runtime": None, "running": False, "memory_total": None}
    if code != 0:
        return {"runtime": flowops.installed_runtime(), "running": False, "memory_total": None}
    try:
        info = json.loads(out or "{}")
    except ValueError:
        return {"runtime": flowops.installed_runtime(), "running": False, "memory_total": None}
    return {"runtime": flowops.docker_runtime(info), "running": True, "memory_total": int(info.get("MemTotal") or 0) or None}


# --------------------------------------------------------------------------------------- slots and repos

def profiles(config_dir, state_root, cache_root, port_offset=0):
    """(repo name, Profile) for each repository with a stack profile; profiles that do not load are left out."""
    import flowstack
    found = []
    for f in sorted((Path(config_dir) / "repos").glob("*/stack/stack.json")):
        try:
            found.append((f.parent.parent.name, flowstack.Profile(f.parent, f.parent.parent.name, state_root,
                                                                   cache_root, port_offset)))
        except Exception:
            continue
    return found


def running_projects():
    """The compose projects with running containers: {project: [container names]}, or None when docker does not
    answer."""
    code, out = run(["docker", "ps", "--format", '{{.Label "com.docker.compose.project"}}\t{{.Names}}'])
    if code != 0:
        return None
    projects = {}
    for line in out.splitlines():
        project, _, name = line.partition("\t")
        if project:
            projects.setdefault(project, []).append(name)
    return projects


def container_memory():
    """{container name: bytes in use} from one `docker stats` snapshot, or {}."""
    code, out = run(["docker", "stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}"], timeout=20)
    if code != 0:
        return {}
    units = {"b": 1, "kb": 1e3, "kib": 2 ** 10, "mb": 1e6, "mib": 2 ** 20, "gb": 1e9, "gib": 2 ** 30}
    found = {}
    for line in out.splitlines():
        name, _, usage = line.partition("\t")
        m = re.match(r"^\s*([\d.]+)\s*([A-Za-z]+)", usage)
        if m and m.group(2).lower() in units:
            found[name] = int(float(m.group(1)) * units[m.group(2).lower()])
    return found


def slots(found_profiles):
    """Each stack's slots in use (running containers) and an estimate of one slot's memory: measured from a running
    slot when there is one, else the profile's slot_memory_gb, else 4 GiB."""
    projects = running_projects()
    usage = container_memory() if projects else {}
    out = []
    for repo, p in found_profiles:
        prefix = "flow-%s-slot" % p.name
        live = {name: names for name, names in (projects or {}).items()
                if name.startswith(prefix) and name[len(prefix):].isdigit() and 1 <= int(name[len(prefix):]) <= p.slots}
        measured = [sum(usage.get(n, 0) for n in names) for names in live.values()]
        measured = [m for m in measured if m]
        if measured:
            estimate, source = max(measured), "measured"
        elif p.raw.get("slot_memory_gb"):
            estimate, source = int(float(p.raw["slot_memory_gb"]) * 2 ** 30), "profile"
        else:
            estimate, source = DEFAULT_SLOT_MEMORY, "default"
        out.append({"repo": repo, "in_use": len(live) if projects is not None else None, "total": p.slots,
                    "per_slot_memory_estimate": estimate, "estimate_from": source})
    return out


def repos(config_dir, found_profiles, work_dir):
    """Each repository the private folder configures: whether a checkout of it is here, and the state of its stack
    data (the baseline that `flow sync --data` or `flow stack baseline` makes)."""
    by_repo = dict(found_profiles)
    task_repos = set()
    for state_file in Path(work_dir).glob("*/state.json"):
        try:
            state = json.loads(state_file.read_text())
        except (OSError, ValueError):
            continue
        if state.get("repo") and Path(state.get("worktree") or "").is_dir():
            task_repos.add(str(state["repo"]).split("/")[-1].lower())
    out = []
    for d in sorted(p for p in (Path(config_dir) / "repos").glob("*") if p.is_dir()):
        name = d.name
        p = by_repo.get(name)
        present = bool(p and p.main and p.main.is_dir()) or name.lower() in task_repos
        data = None
        if p:
            created = p.state / "baseline-created"
            env_missing = p.env_file is not None and not p.env_file.is_file()
            if not created.is_file() or env_missing:
                data = "missing"
            else:
                data = "fresh" if time.time() - created.stat().st_mtime < STACK_DATA_MAX_AGE else "stale"
        out.append({"repo": name, "present": present, "stack_data": data})
    return out


# --------------------------------------------------------------------------------------- work running now

# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
live = flowpid.alive


def running(work_dir):
    """What flow runs now across tasks: each task's stages marked running while a flow process holds it, else the
    command holding it."""
    out = []
    for d in sorted(p for p in Path(work_dir).glob("*") if p.is_dir()):
        if not (d / "state.json").exists():
            continue
        holders = [h["command"] for h in flowres.lock_holders(d)]
        if not holders:
            continue
        try:
            stages = json.loads((d / "state.json").read_text()).get("stages") or {}
        except (OSError, ValueError):
            stages = {}
        busy = [n for n, st in stages.items() if isinstance(st, dict) and st.get("status") == "running"]
        if busy:
            out += [{"task": d.name, "stage": n, "command": holders[0], "heavy": n in HEAVY_STAGES} for n in busy]
        else:
            out += [{"task": d.name, "stage": c, "command": c, "heavy": c in HEAVY_COMMANDS} for c in holders]
    return out


# --------------------------------------------------------------------------------------- doctor and headroom

def doctor(ctx):
    import flowops
    try:
        items = flowops.doctor(ctx, fetch=False).items
    except Exception as e:
        return {"ok": False, "failing": ["doctor"], "error": str(e)[:300]}
    failing = [i["id"] for i in items if i.get("required") and i["level"] != "ok"]
    # Sign-ins that end soon or have ended (lib/flowsignin.py), by tool: the app's banner covers every machine.
    signins = {i["id"].split(".", 1)[1]: i["signin"] for i in items if i.get("signin") and str(i.get("id")).startswith("signin.")}
    # Which `flow` a terminal finds when Flow isn't linked into it, so the app can say so in plain words.
    link = next((i for i in items if i.get("id") == "install.link" and i["level"] != "ok"), None)
    terminal = {"terminal": link.get("terminal")} if link and "terminal" in link else {}
    # The warnings another machine's page shows too (REMOTE_WARNINGS); they never make the machine not ok.
    warnings = [i["id"] for i in items if i["level"] == "warn" and i.get("id") in REMOTE_WARNINGS]
    extra = dict(terminal, **({"signins": signins} if signins else {}), **({"warnings": warnings} if warnings else {}))
    return dict({"ok": not failing, "failing": failing}, **extra)


# Warnings the app shows on another machine's page, not only on This Mac's: Flow runs as root there.
REMOTE_WARNINGS = ("security.root",)


def slot_memory(mem, slot_rows, box=None, repos=None):
    """The memory one more slot needs and what is free for it, in bytes: {need, free, capped}. `need` is the largest
    per-slot estimate here (of `repos` only, when given and known: the stack about to start), 4 GiB when nothing tells
    otherwise. `free` is memory.available, except under Docker Desktop, whose VM has a fixed size: there it is at
    most that size less the slots already running (`capped` says that limits it). None without a memory reading."""
    rows = [s for s in slot_rows if repos and s["repo"] in repos] or slot_rows
    need = max([s["per_slot_memory_estimate"] for s in rows] or [DEFAULT_SLOT_MEMORY])
    free, capped = None, False
    if mem and mem.get("total"):
        free = mem["available"]
        if box and box.get("runtime") == "Docker Desktop" and box.get("memory_total"):
            in_vm = box["memory_total"] - sum((s["in_use"] or 0) * s["per_slot_memory_estimate"] for s in slot_rows)
            capped = in_vm < free
            free = min(free, in_vm)
    return {"need": need, "free": free, "capped": capped}


def slot_room(config_dir, state_root, cache_root, port_offset=0, stack=None):
    """slot_memory read now, for the app of `stack` (a profile's name) about to start: what flow home asks before it
    stops idle apps to make room (lib/flowapi.py app_room). With `estimates`, each stack's own per-slot estimate by
    name: what stopping one of its slots gives back. Every probe has its timeout; None when memory cannot be read."""
    found = profiles(config_dir, state_root, cache_root, port_offset) if config_dir else []
    rows = slots(found) if found else []
    room = slot_memory(memory(), rows, containers(), {repo for repo, p in found if p.name == stack})
    if room["free"] is None:
        return None
    by_repo = {r["repo"]: r["per_slot_memory_estimate"] for r in rows}
    return dict(room, estimates={p.name: by_repo[repo] for repo, p in found if repo in by_repo})


def headroom(mem, cpus, load, slot_rows, busy, box=None):
    room = slot_memory(mem, slot_rows, box)
    need, capped = room["need"], room["capped"]
    heavy = sum(1 for r in busy if r["heavy"])
    if mem and mem.get("total"):
        free = room["free"]
        mem = dict(mem, available=free)
        memory_part = min(max((free - need) / float(mem["total"]), 0.0), 1.0)
    else:
        memory_part = 0.5
    load_part = min(max(1 - load[0] / float(cpus), 0.0), 1.0) if load and cpus else 1.0
    score = int(round(100 * memory_part * load_part / (1 + heavy)))
    gb = lambda b: "%.1f GB" % (b / 2 ** 30)  # noqa: E731
    if mem and mem.get("total") and mem["available"] < need:
        reason = "%s free%s; one more slot needs about %s" % (
            gb(mem["available"]), " in Docker Desktop" if capped else "", gb(need))
    elif load and cpus and load_part < 0.25:
        reason = "busy: load %.1f on %d CPUs" % (load[0], cpus)
    elif heavy:
        reason = "%d heavy stage%s running" % (heavy, "" if heavy == 1 else "s")
    else:
        free = ("%s free after a %s slot" % (gb(mem["available"] - need), gb(need)) if mem and mem.get("total")
                else "memory unknown")
        reason = "%s, load %.1f on %d CPUs, nothing heavy running" % (free, load[0] if load else 0.0, cpus or 0)
    return {"score": score, "reason": reason, "parts": {"memory": round(memory_part, 3), "load": round(load_part, 3),
                                                        "heavy_running": heavy, "slot_need": need}}


def report(ctx, with_doctor=True):
    """The whole report. ctx is flow's ops context plus stack_state, stack_cache and stack_port_offset."""
    cpu = cpu_sampler()
    try:
        load = [round(x, 2) for x in os.getloadavg()]
    except OSError:
        load = None
    cpus = os.cpu_count()
    mem = memory()
    found = profiles(ctx["config_dir"], ctx["stack_state"], ctx["stack_cache"], ctx.get("stack_port_offset", 0))
    slot_rows = slots(found)
    busy = running(ctx["work_dir"])
    box = containers()
    import flowstorage
    room = headroom(mem, cpus, load, slot_rows, busy, box)
    repo_rows = repos(ctx["config_dir"], found, ctx["work_dir"])
    checks = doctor(ctx) if with_doctor else None
    return {
        "host": socket.gethostname(), "os": "%s %s" % (platform.system(), platform.release()),
        "cpus": cpus, "load": load, "memory": mem, "disk_free": disk_free(ctx["work_dir"]),
        "disk": disk([ctx["work_dir"]] + ([DOCKER_ROOT] if os.path.isdir(DOCKER_ROOT) else [])),
        "storage": flowstorage.view(ctx["stack_state"], ctx.get("config")),
        # Read last: the other probes ran while it measured.
        "cpu_percent": cpu(), "containers": box, "slots": slot_rows, "running": busy,
        "repos": repo_rows, "doctor": checks,
        "headroom": room["score"], "reason": room["reason"], "headroom_parts": room["parts"],
        "line": line(ctx),
    }


# How many cards a machine works on at a time when its settings do not say (bin/flow AT_A_TIME).
AT_A_TIME = 3


def line(ctx):
    """The machine's line (design.md section 55): {limit: how many cards it works on at a time (machine.json
    `changes_at_a_time`), working: the cards that hold a turn now, waiting: the ones waiting for one, in the order they
    go}, the cards by folder name."""
    config = ctx.get("config") or {}
    n = config.get("changes_at_a_time")
    cache = os.path.expanduser(os.environ.get("FLOW_CACHE_DIR") or config.get("cache_dir") or "~/.cache/flow")
    try:
        found = flowres.line(flowres.turn_scope(cache))
    except OSError:
        found = {"working": [], "waiting": []}
    return {"limit": n if isinstance(n, int) and not isinstance(n, bool) and n >= 1 else AT_A_TIME,
            "working": found["working"], "waiting": found["waiting"]}
