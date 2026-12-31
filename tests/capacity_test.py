#!/usr/bin/python3
"""Tests `flow capacity`: python3 tests/capacity_test.py

A stand-in docker answers `info`, `ps` and `stats` from files; task folders with lock files stand in for work in
progress; HOME is a throwaway folder.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(tempfile.mkdtemp(prefix="flow-capacity-tests-"))
HOME = TMP / "home"
HOME.mkdir()
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_UPDATE_NOTICE="1")

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = Path(HERE).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowcapacity  # noqa: E402
import flowops  # noqa: E402

failures = []
GiB = 2 ** 30


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


# A stand-in docker: `info` prints FAKE_DOCKER_INFO (or fails without it), `ps` and `stats` print their files.
FAKE = TMP / "bin"
write(FAKE / "docker", """#!/bin/sh
case "$1" in
  info) [ -n "$FAKE_DOCKER_INFO" ] || exit 1; printf '%s' "$FAKE_DOCKER_INFO" ;;
  ps) [ -f "$FAKE_DOCKER_PS" ] || exit 1; cat "$FAKE_DOCKER_PS" ;;
  stats) [ -f "$FAKE_DOCKER_STATS" ] || exit 1; cat "$FAKE_DOCKER_STATS" ;;
  *) exit 1 ;;
esac
""")
os.chmod(str(FAKE / "docker"), 0o755)
os.environ["PATH"] = "%s:%s" % (FAKE, os.environ["PATH"])
CFG = TMP / "config"
WORK = TMP / "work"
STATE = TMP / "state" / "stack"
CACHE = TMP / "cache" / "stack"


def ctx():
    return {"root": ROOT, "config": {}, "config_dir": CFG, "work_dir": WORK, "state_dir": STATE.parent,
            "browser_ports": {"cdp": 9222, "novnc": 6080, "vnc": 5900}, "known_keys": set(),
            "stack_state": STATE, "stack_cache": CACHE}


def memory_test():
    print("== capacity: memory on macOS and Linux")
    stat = ("Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               10000.\n"
            "Pages active:                             50000.\nPages inactive:                           20000.\n"
            "Pages speculative:                         1000.\nPages wired down:                         30000.\n"
            "Pages purgeable:                           500.\n")
    mac = flowcapacity.parse_vm_stat("17179869184\n", stat)
    check(mac == {"total": 17179869184, "available": (10000 + 20000 + 1000 + 500) * 16384},
          "macOS: free, inactive, speculative and purgeable pages count as available")
    linux = flowcapacity.parse_meminfo("MemTotal:       32000000 kB\nMemFree:         1000000 kB\n"
                                       "MemAvailable:   12000000 kB\nBuffers:          100 kB\n")
    check(linux == {"total": 32000000 * 1024, "available": 12000000 * 1024}, "Linux: MemTotal and MemAvailable")
    here = flowcapacity.memory()
    check(here is None or (here["total"] > 0 and 0 <= here["available"] <= here["total"]),
          "this machine's own reading is sane, or left out")


def cpu_test():
    print("== capacity: how busy the processors are, on macOS and Linux")
    top = ("Processes: 612 total, 3 running, 609 sleeping, 3021 threads \n2026/12/16 10:00:00\n"
           "Load Avg: 2.10, 2.40, 2.55 \nCPU usage: 9.52% user, 14.28% sys, 76.19% idle \n"
           "SharedLibs: 600M resident, 90M data, 60M linkedit.\n"
           "Processes: 612 total, 2 running, 610 sleeping, 3019 threads \n2026/12/16 10:00:01\n"
           "Load Avg: 2.10, 2.40, 2.55 \nCPU usage: 20.50% user, 14.70% sys, 64.80% idle \n")
    check(flowcapacity.parse_top_cpu(top) == 35, "macOS: 100 less the idle share of top's second sample")
    check(flowcapacity.parse_top_cpu(top.split("SharedLibs")[0]) is None,
          "macOS: one sample alone (counted from an arbitrary start) is no reading")
    check(flowcapacity.parse_top_cpu("") is None and flowcapacity.parse_top_cpu(None) is None,
          "macOS: nothing from top is no reading")
    before = flowcapacity.parse_proc_stat("cpu  1000 50 400 8000 300 20 30 0 0 0\n"
                                          "cpu0 500 25 200 4000 150 10 15 0 0 0\nintr 123456\n")
    after = flowcapacity.parse_proc_stat("cpu  1250 50 500 8300 400 30 40 0 100 0\n"
                                         "cpu0 625 25 250 4150 200 15 20 0 50 0\n")
    check(before == (8300, 9800) and after == (8700, 10570),
          "Linux: idle and iowait are idle; the total leaves out guest time, already in user")
    check(flowcapacity.cpu_between(before, after) == 48, "Linux: the share in use between two readings")
    check(flowcapacity.cpu_between(before, before) is None and flowcapacity.cpu_between(None, after) is None,
          "Linux: no time between the readings, or a missing one, is no reading")
    check(flowcapacity.parse_proc_stat("intr 1 2 3\n") is None and flowcapacity.parse_proc_stat("cpu  a b c d\n") is None,
          "Linux: a /proc/stat without a readable cpu line is no reading")
    stat = write(TMP / "proc-stat", "cpu  1000 50 400 8000 300 20 30 0 0 0\n")
    linux = flowcapacity.cpu_sampler("linux", str(stat))
    stat.write_text("cpu  1250 50 500 8300 400 30 40 0 100 0\n")
    check(linux() == 48, "Linux: /proc/stat is read when it starts and again a second on")
    check(flowcapacity.cpu_sampler("linux", str(TMP / "no-proc-stat"))() is None, "Linux: no /proc/stat is no reading")
    began = time.time()
    here = flowcapacity.cpu_sampler()()
    check(here is None or (isinstance(here, int) and 0 <= here <= 100), "this machine's own reading is 0-100, or left out")
    check(time.time() - began < 5, "and takes about a second")


def slots_test():
    print("== capacity: slots in use per stack, and what one slot costs")
    write(CFG / "repos/app/repo.json", "{}")
    write(CFG / "repos/app/stack/stack.json", json.dumps({"web_port_base": 8100, "database": {}, "slots": 3,
                                                          "main_checkout": str(TMP / "checkouts" / "app")}))
    (TMP / "checkouts" / "app").mkdir(parents=True)
    write(CFG / "repos/web/stack/stack.json", json.dumps({"web_port_base": 8200, "database": {}, "slots": 2,
                                                          "slot_memory_gb": 2.5, "env_file": str(TMP / "no-such.env")}))
    write(CFG / "repos/broken/stack/stack.json", "{not json")
    write(CFG / "repos/docs/repo.json", '{"remote": "acme/docs"}')
    ps = write(TMP / "docker-ps", "flow-app-slot1\tflow-app-slot1-web-1\nflow-app-slot1\tflow-app-slot1-db-1\n"
                                  "flow-app-slot3\tflow-app-slot3-web-1\nflow-app-slot9\tflow-app-slot9-web-1\n"
                                  "other\tsomething-else\n\tloose-container\n")
    stats = write(TMP / "docker-stats", "flow-app-slot1-web-1\t1GiB / 7.7GiB\nflow-app-slot1-db-1\t512MiB / 7.7GiB\n"
                                        "flow-app-slot3-web-1\t2.5GiB / 7.7GiB\nsomething-else\t9GiB / 16GiB\n")
    os.environ.update(FAKE_DOCKER_PS=str(ps), FAKE_DOCKER_STATS=str(stats))
    found = flowcapacity.profiles(CFG, STATE, CACHE)
    rows = {r["repo"]: r for r in flowcapacity.slots(found)}
    check(sorted(rows) == ["app", "web"], "every stack profile that loads is listed, a broken one left out")
    check(rows["app"]["in_use"] == 2 and rows["app"]["total"] == 3 and rows["app"]["estimate_from"] == "measured"
          and rows["app"]["per_slot_memory_estimate"] == int(2.5 * GiB),
          "slots in use are its running compose projects, and a running slot's memory is the estimate")
    check(rows["web"]["in_use"] == 0 and rows["web"]["per_slot_memory_estimate"] == int(2.5 * GiB)
          and rows["web"]["estimate_from"] == "profile", "a stack with nothing running uses the profile's slot_memory_gb")
    check(not any(STATE.glob("*/slots")), "reading slots starts and writes nothing")
    os.environ["FAKE_DOCKER_PS"] = str(TMP / "missing")
    rows = {r["repo"]: r for r in flowcapacity.slots(found)}
    check(rows["app"]["in_use"] is None and rows["app"]["estimate_from"] == "default"
          and rows["app"]["per_slot_memory_estimate"] == 4 * GiB, "when docker does not answer, slots in use are unknown")
    os.environ["FAKE_DOCKER_PS"] = str(ps)

    print("== capacity: the repositories configured here")
    write(STATE / "app" / "baseline-created", "2026-12-01T00:00:00Z\n")
    write(STATE / "web" / "baseline-created", "2026-12-01T00:00:00Z\n")
    write(WORK / "docs-task" / "state.json", json.dumps({"repo": "acme/docs", "worktree": str(TMP / "checkouts" / "app")}))
    got = {r["repo"]: r for r in flowcapacity.repos(CFG, found, WORK)}
    check(got["app"] == {"repo": "app", "present": True, "stack_data": "fresh"},
          "a repo with its main checkout and a recent baseline is present and fresh")
    check(got["web"]["stack_data"] == "missing" and got["web"]["present"] is False,
          "a stack whose env file is missing has no usable data")
    check(got["docs"] == {"repo": "docs", "present": True, "stack_data": None},
          "a repo without a stack is present when a task here works in it")
    old = time.time() - 30 * 24 * 3600
    os.utime(str(STATE / "app" / "baseline-created"), (old, old))
    check({r["repo"]: r for r in flowcapacity.repos(CFG, found, WORK)}["app"]["stack_data"] == "stale",
          "a baseline older than two weeks is stale")
    shutil.rmtree(str(WORK / "docs-task"))


def running_test():
    print("== capacity: what runs now, heavy or light")
    sleeper = subprocess.Popen(["sleep", "60"])
    try:
        def task(name, lock, pid, stages):
            write(WORK / name / "state.json", json.dumps({"stages": stages}))
            write(WORK / name / lock, "%d %s" % (pid, lock.replace(".lock-", "") if lock != ".lock" else "run"))
        task("testing", ".lock", sleeper.pid, {"implement": {"status": "done"}, "test": {"status": "running"}})
        task("reviewing", ".lock", sleeper.pid, {"review-bugs": {"status": "running"}, "gate": {"status": "running"}})
        task("talking", ".lock-discuss", sleeper.pid, {})
        task("finished", ".lock", 999999, {"test": {"status": "running"}})
        got = sorted((r["task"], r["stage"], r["heavy"]) for r in flowcapacity.running(WORK))
        check(got == [("reviewing", "gate", False), ("reviewing", "review-bugs", False), ("talking", "discuss", False),
                      ("testing", "test", True)],
              "running stages under a live lock are listed, a test pass is heavy, reviews and talks are light, and a "
              "dead lock is not work")
    finally:
        sleeper.kill()
        sleeper.wait()
    check(flowcapacity.running(WORK) == [], "once the processes end nothing is running")
    for name in ("testing", "reviewing", "talking", "finished"):
        shutil.rmtree(str(WORK / name))


def containers_test():
    print("== capacity: the container runtime")
    os.environ["FAKE_DOCKER_INFO"] = json.dumps({"OperatingSystem": "OrbStack", "MemTotal": 8 * GiB})
    check(flowcapacity.containers() == {"runtime": "OrbStack", "running": True, "memory_total": 8 * GiB},
          "a runtime answering docker is named, with its memory")
    os.environ["FAKE_DOCKER_INFO"] = ""
    saved = flowops.MAC_APPS
    flowops.MAC_APPS = TMP / "Applications"
    (flowops.MAC_APPS / "Docker.app").mkdir(parents=True)
    try:
        check(flowcapacity.containers() == {"runtime": "Docker Desktop", "running": False, "memory_total": None},
              "when nothing answers, the installed app is named and it is not running")
    finally:
        flowops.MAC_APPS = saved


def headroom_test():
    print("== capacity: headroom, and why")
    mem = {"total": 16 * GiB, "available": 12 * GiB}
    slot = [{"repo": "app", "in_use": 1, "total": 3, "per_slot_memory_estimate": 4 * GiB}]
    room = flowcapacity.headroom(mem, 8, [0.0, 0.0, 0.0], slot, [])
    check(room["score"] == 50 and "8.0 GB free after a 4.0 GB slot" in room["reason"] and "nothing heavy" in room["reason"]
          and room["parts"] == {"memory": 0.5, "load": 1.0, "heavy_running": 0, "slot_need": 4 * GiB},
          "half the memory free after one slot, idle CPUs, nothing heavy: 50")
    room = flowcapacity.headroom(mem, 8, [0.0, 0.0, 0.0], slot, [{"heavy": True}, {"heavy": False}])
    check(room["score"] == 25 and room["reason"] == "1 heavy stage running", "a heavy stage running halves it")
    room = flowcapacity.headroom(mem, 8, [4.0, 0.0, 0.0], slot, [])
    check(room["score"] == 25, "load 4 on 8 CPUs halves it too")
    room = flowcapacity.headroom(mem, 8, [7.5, 0.0, 0.0], slot, [])
    check(room["reason"].startswith("busy: load 7.5 on 8 CPUs"), "a nearly full CPU is the reason")
    room = flowcapacity.headroom({"total": 16 * GiB, "available": 3 * GiB}, 8, [0.0] * 3, slot, [])
    check(room["score"] == 0 and room["reason"] == "3.0 GB free; one more slot needs about 4.0 GB",
          "no room for one more slot is 0, and says so")
    room = flowcapacity.headroom(mem, 8, [0.0] * 3, slot, [], {"runtime": "Docker Desktop", "memory_total": 7 * GiB})
    check(room["score"] == 0 and "in Docker Desktop" in room["reason"],
          "Docker Desktop's fixed VM, less the slots in it, caps the memory")
    room = flowcapacity.headroom(mem, 8, [0.0] * 3, slot, [], {"runtime": "OrbStack", "memory_total": 7 * GiB})
    check(room["score"] == 50, "OrbStack's memory grows with the host's, so it does not cap it")
    room = flowcapacity.headroom(None, 8, [0.0] * 3, [], [])
    check(room["score"] == 50 and "memory unknown" in room["reason"], "without a memory reading the memory part is 0.5")

    # What one more slot needs and what is free for it (slot_memory): headroom's own numbers, which flow home asks
    # before it stops idle apps to make room.
    two = slot + [{"repo": "web", "in_use": 0, "total": 2, "per_slot_memory_estimate": 2 * GiB}]
    check(flowcapacity.slot_memory(mem, two) == {"need": 4 * GiB, "free": 12 * GiB, "capped": False},
          "one more slot needs the largest estimate here, of what the machine has free")
    check(flowcapacity.slot_memory(mem, two, repos={"web"})["need"] == 2 * GiB
          and flowcapacity.slot_memory(mem, two, repos={"unknown"})["need"] == 4 * GiB
          and flowcapacity.slot_memory(mem, [])["need"] == flowcapacity.DEFAULT_SLOT_MEMORY,
          "for one stack it is that stack's own estimate; the largest when it is not known, 4 GiB with none at all")
    check(flowcapacity.slot_memory(mem, two, {"runtime": "Docker Desktop", "memory_total": 7 * GiB})
          == {"need": 4 * GiB, "free": 3 * GiB, "capped": True},
          "under Docker Desktop, free is at most its VM less the slots running in it")
    check(flowcapacity.slot_memory(None, two) == {"need": 4 * GiB, "free": None, "capped": False},
          "without a memory reading there is no free to compare")
    real = flowcapacity.memory, flowcapacity.containers, flowcapacity.slots
    try:
        flowcapacity.memory = lambda: {"total": 16 * GiB, "available": 3 * GiB}
        flowcapacity.containers = lambda: {"runtime": "OrbStack", "running": True, "memory_total": 8 * GiB}
        flowcapacity.slots = lambda found: [dict(r, repo=repo) for (repo, _), r in zip(found, two)]
        room = flowcapacity.slot_room(CFG, TMP / "stack-state", TMP / "stack-cache", stack="web")
        check(room and room["need"] == 2 * GiB and room["free"] == 3 * GiB
              and room["estimates"] == {"app": 4 * GiB, "web": 2 * GiB},
              "slot_room reads it now for the stack about to start, with what each stack's slot gives back (%r)"
              % (room,))
        flowcapacity.memory = lambda: None
        check(flowcapacity.slot_room(CFG, TMP / "stack-state", TMP / "stack-cache", stack="web") is None,
              "and is nothing when memory cannot be read")
    finally:
        flowcapacity.memory, flowcapacity.containers, flowcapacity.slots = real


def cli_test():
    print("== capacity: flow capacity --json")
    env = dict(os.environ, FLOW_CONFIG_DIR=str(CFG), FLOW_WORK_DIR=str(WORK))
    os.environ["FAKE_DOCKER_INFO"] = json.dumps({"OperatingSystem": "Ubuntu 24.04", "MemTotal": 8 * GiB})
    env["FAKE_DOCKER_INFO"] = os.environ["FAKE_DOCKER_INFO"]
    write(CFG / "machine.json", json.dumps({"stack_state_dir": str(STATE), "stack_cache_dir": str(CACHE)}))
    began = time.time()
    r = subprocess.run([str(ROOT / "bin" / "flow"), "capacity", "--json"], capture_output=True, text=True, env=env,
                       timeout=120)
    try:
        data = json.loads(r.stdout)
    except ValueError:
        data = {}
        print(r.stdout + r.stderr)
    check(r.returncode == 0 and set(data) == {"host", "os", "cpus", "load", "memory", "disk_free", "disk", "storage", "cpu_percent", "containers", "slots",
                                              "running", "repos", "doctor", "headroom", "reason", "headroom_parts", "line"},
          "flow capacity --json gives every part of the report")
    check(data.get("containers") == {"runtime": "Docker Engine", "running": True, "memory_total": 8 * GiB}
          and {s["repo"] for s in data.get("slots", [])} == {"app", "web"} and isinstance(data.get("headroom"), int)
          and {"ok", "failing"} <= set(data.get("doctor") or {}) <= {"ok", "failing", "terminal"}
          and isinstance(data["doctor"]["failing"], list)
          and all(isinstance(i, str) for i in data["doctor"]["failing"]),
          "it reads this machine's containers, stacks and doctor")
    check(data.get("cpu_percent") is None or 0 <= data["cpu_percent"] <= 100, "it says how busy the processors are")
    check(time.time() - began < 90, "and comes back in reasonable time")
    r = subprocess.run([str(ROOT / "bin" / "flow"), "capacity"], capture_output=True, text=True, env=env, timeout=120)
    check(r.returncode == 0 and "headroom" in r.stdout and "app: 2 of 3 slots in use" in r.stdout,
          "without --json it reads as a few lines")


try:
    for t in (memory_test, cpu_test, slots_test, running_test, containers_test, headroom_test, cli_test):
        t()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
