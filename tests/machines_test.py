#!/usr/bin/python3
"""Tests other machines (design.md section 13): python3 tests/machines_test.py [suite...]

The machine registry (`flow machines`), placement, `flow machine add --json` and its API action, another machine's
`flow home` read over SSH, cards made on another machine, and the queue; and `flow machine add` from the Flow app's
copy of flow (a .bundled record, no .git). flow runs from a checkout of its own, made here with a local origin, so the
tests pass on an export of this repository as well. A stand-in `ssh` on PATH runs each command
on this machine as the other machine would: in a throwaway HOME of its own (hosts/<host>), with only a plain PATH.
A host without a folder does not resolve. A host's stubs (hosts/<host>.stubs.json) answer the commands that would
install, sign in or clone for real, or stand in for a machine with a given load. No real host is ever reached.
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-machines-tests-")))
HOME = TMP / "home"
HOSTS = TMP / "hosts"
WORK = TMP / "work"
for d in (HOME, HOSTS, WORK, TMP / "bin"):
    d.mkdir(parents=True)
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_UPDATE_NOTICE="1", FLOW_WORK_DIR=str(WORK),
                  FAKE_SSH_HOSTS=str(HOSTS))
for k in ("FLOW_CONFIG_DIR", "FLOW_CACHE_DIR"):
    os.environ.pop(k, None)
sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowmachines as fm  # noqa: E402
import flowops  # noqa: E402

# What scripts/bundle-engine.mjs ships: the engine without tests or the app.
ENGINE = ["bin", "lib", "skills", "scripts", "shared", "hooks", "browser", "install.sh", "config.defaults.json",
          "config.example.json"]


def engine_copy(dest):
    """The engine's files in `dest`, without tests or compiled modules."""
    dest.mkdir(parents=True)
    for name in ENGINE:
        src = ROOT / name
        if src.is_dir():
            shutil.copytree(str(src), str(dest / name), ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "tests"))
        elif src.exists():
            shutil.copy2(str(src), str(dest / name))
    return dest


def git(*args, cwd):
    return subprocess.run(["git"] + list(args), cwd=str(cwd), check=True, capture_output=True, text=True).stdout.strip()


# flow as a checkout with an origin (a bare repository here), which `flow machine add` clones from.
ORIGIN = TMP / "origin.git"
CHECKOUT = engine_copy(TMP / "flow")
git("init", "-q", cwd=CHECKOUT)
git("add", "-A", cwd=CHECKOUT)
git("commit", "-q", "-m", "flow", cwd=CHECKOUT)
git("clone", "-q", "--bare", str(CHECKOUT), str(ORIGIN), cwd=TMP)
git("remote", "add", "origin", str(ORIGIN), cwd=CHECKOUT)
FLOW = [sys.executable, str(CHECKOUT / "bin" / "flow")]
CONFIG = HOME / ".config" / "flow"
failures = []

SSH = r'''#!/usr/bin/python3
"""A stand-in ssh: runs the command in hosts/<host> as HOME, with a plain environment, as sshd would."""
import json, os, re, sys
WITH_ARG = set("bcDEeFIiJLlmOoPpQRSWw")
args, i, control = sys.argv[1:], 0, None
while i < len(args) and args[i].startswith("-"):
    if len(args[i]) == 2 and args[i][1] in WITH_ARG:
        if args[i] == "-O":
            control = args[i + 1]
        i += 2
    else:
        i += 1
host, cmd = args[i], " ".join(args[i + 1:])
root = os.environ["FAKE_SSH_HOSTS"]
with open(os.path.join(root, "log.jsonl"), "a") as f:
    f.write(json.dumps({"host": host, "cmd": cmd, "opts": args[:i]}) + "\n")
home = os.path.join(root, host)
if not os.path.isdir(home):
    sys.stderr.write("ssh: Could not resolve hostname %s: nodename nor servname provided, or not known\n" % host)
    sys.exit(255)
if control:
    sys.exit(0)
stubs = os.path.join(root, host + ".stubs.json")
for st in json.load(open(stubs)) if os.path.exists(stubs) else []:
    if re.search(st["match"], cmd):
        if st.get("stdin_to"):
            open(st["stdin_to"], "wb").write(sys.stdin.buffer.read())
        if st.get("run"):
            cmd = st["run"]
            break
        sys.stdout.write(st.get("out", ""))
        sys.stderr.write(st.get("err", ""))
        sys.exit(st.get("code", 0))
env = {"HOME": home, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "USER": os.environ.get("USER", "u"),
       "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1", "TMPDIR": os.environ.get("TMPDIR", "/tmp")}
os.chdir(home)
os.execve("/bin/sh", ["/bin/sh", "-c", cmd], env)
'''
DOCKER = "#!/bin/sh\nexit 1\n"


def write(path, text, mode=None):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    if mode:
        os.chmod(str(path), mode)
    return path


write(TMP / "bin" / "ssh", SSH, 0o755)
write(TMP / "bin" / "docker", DOCKER, 0o755)
os.environ["PATH"] = "%s:%s" % (TMP / "bin", os.environ["PATH"])


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def flow(*args, home=None, stdin=None):
    env = dict(os.environ, HOME=str(home)) if home else None
    return subprocess.run(FLOW + list(args), capture_output=True, text=True, env=env, input=stdin,
                          cwd=str(home or HOME), timeout=600)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def host(name, stubs=None):
    """A machine flow reaches over the stand-in ssh: its HOME, flow on its PATH, and a docker that does not answer."""
    home = HOSTS / name
    write(home / "bin" / "docker", DOCKER, 0o755)
    if not (home / "bin" / "flow").exists():
        os.symlink(str(CHECKOUT / "bin" / "flow"), str(home / "bin" / "flow"))
    write(home / ".config" / "flow" / "machine.json", json.dumps({"home_port": free_port()}))
    stub(name, stubs or [])
    return home


def stub(name, stubs):
    write(HOSTS / ("%s.stubs.json" % name), json.dumps(stubs))


def capacity_stub(name, in_use, total=6, headroom=40, present=True, data="fresh", doctor_ok=True, repos=("app",)):
    """Stands in for a machine's `flow version --json` and `flow capacity --json`."""
    report = {"host": name, "os": "Linux 6.1", "cpus": 16, "load": [1.0, 1.0, 1.0],
              "memory": {"total": 64 * 2 ** 30, "available": 40 * 2 ** 30}, "disk_free": 10 ** 11,
              "cpu_percent": 42, "containers": {"runtime": "Docker Engine", "running": True, "memory_total": None},
              "slots": [{"repo": r, "in_use": in_use, "total": total, "per_slot_memory_estimate": 4 * 2 ** 30,
                         "estimate_from": "default"} for r in repos],
              "running": [], "repos": [{"repo": r, "present": present, "stack_data": data} for r in repos],
              "doctor": {"ok": doctor_ok, "failing": [] if doctor_ok else ["docker"]},
              "headroom": headroom, "reason": "36.0 GB free after a 4.0 GB slot", "headroom_parts": {}}
    version = {"commit": "abc1234", "bundled": False, "dirty": False, "api": flowops.API_LEVEL}
    return {"match": "capacity --json", "out": json.dumps(version) + "\n%s\n" % fm.SEP + json.dumps(report)}


def ssh_log():
    try:
        return [json.loads(l) for l in (HOSTS / "log.jsonl").read_text().splitlines()]
    except OSError:
        return []


def api_call(base, token, path, method="GET", body=None):
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + token}
    req = urllib.request.Request(base + path, method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else (b"" if method == "POST" else None))
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            raw, code = r.read().decode(), r.status
    except urllib.error.HTTPError as e:
        raw, code = e.read().decode(), e.code
    try:
        return code, json.loads(raw or "null")
    except ValueError:
        return code, [json.loads(line) for line in raw.splitlines() if line.strip().startswith("{")]


def events(lines, name):
    return [l for l in lines if isinstance(l, dict) and l.get("event") == name]


# ------------------------------------------------------------------------------------------------ suites

def machine(mid, this=False, reachable=True, latency=20, **cap):
    stub_ = capacity_stub(mid, **cap) if reachable else None
    report = json.loads(stub_["out"].split(fm.SEP)[1]) if stub_ else None
    return {"id": "local" if this else mid, "host": None if this else mid, "name": mid, "this": this,
            "reachable": reachable, "latency_ms": latency, "error": None if reachable else "no route",
            "flow": None, "doctor": report["doctor"] if report else None, "capacity": report}


def place_test():
    print("== placement: eligible machines ranked by room, with a plain reason")
    ms = [machine("mac", this=True, latency=0, in_use=0, doctor_ok=False),
          machine("inference-a", in_use=2, headroom=40),
          machine("inference-b", in_use=0, headroom=50, data="stale"),
          machine("inference-c", in_use=0, headroom=58, present=False, data=None),
          machine("inference-d", reachable=False),
          machine("inference-e", in_use=0, headroom=57, data="missing")]
    p = fm.place(ms, ["acme/app"])
    by = {m["id"]: m for m in p["machines"]}
    check(p["choice"] == "inference-a" and p["reason"] == "inference-a, 2 of 6 slots in use" and not p["queued"],
          "a warm baseline outweighs a little more headroom, and the reason counts slots")
    check([m["id"] for m in p["machines"][:2]] == ["inference-a", "inference-b"] and by["inference-a"]["warm"]
          and by["inference-a"]["score"] == 40 + fm.WARM_BONUS and by["inference-b"]["score"] == 50,
          "the eligible machines with room come first, best first")
    check(by["local"]["why_not"] == "flow doctor fails on %s: docker" % fm.HERE
          and by["inference-d"]["why_not"] == "not reachable: no route",
          "each machine that cannot run it says why: doctor, reachability")
    check(by["inference-c"]["eligible"] and by["inference-c"]["room"] and by["inference-c"]["why_not"] is None
          and by["inference-c"]["follow"] == {"clone": ["app"], "data": ["app"]}
          and by["inference-c"]["score"] == 58 - fm.FOLLOW_COST,
          "a machine that has never had the repository can run it: it is cloned there and its stack's data sent, "
          "at a cost (%r)" % by["inference-c"])
    check(by["inference-e"]["eligible"] and by["inference-e"]["follow"] == {"clone": [], "data": ["app"]}
          and by["inference-e"]["score"] == 57 - fm.FOLLOW_COST and "sync" not in (by["inference-e"]["reason"] or ""),
          "a machine without the stack's data can run it: this Mac's is sent there first, and nobody is told to sync")
    check(by["inference-a"]["follow"] == {"clone": [], "data": []} and by["inference-b"]["follow"]["data"] == [],
          "a machine with the repository and its data needs nothing sent; stale data is not sent again")
    nodata = [machine("mac", this=True, in_use=0, data="missing"), machine("box", in_use=0, data="missing")]
    check(fm.place(nodata, ["acme/app"])["machines"][1]["follow"]["data"] == []
          and {m["id"]: m for m in fm.place(nodata, ["acme/app"])["machines"]}["local"]["eligible"],
          "data this Mac does not have is not sent, and missing data rules out no machine, this Mac included")
    big = [machine("near", in_use=0, headroom=20), machine("far", in_use=0, headroom=80, present=False)]
    check(fm.place(big, ["acme/app"])["choice"] == "far",
          "with much more room elsewhere, the card goes there and the repository follows it")
    ms[1] = machine("inference-a", in_use=6, headroom=40)
    p = fm.place(ms, ["https://github.com/acme/app.git"])
    check(p["choice"] == "inference-b" and {m["id"]: m for m in p["machines"]}["inference-a"]["reason"]
          == "all 6 app slots in use", "a machine with every slot in use has no room")
    full = [ms[0], ms[1], machine("inference-b", in_use=0, headroom=0), ms[4]]
    p = fm.place(full, ["acme/app"])
    check(p["choice"] is None and p["queued"] and p["reason"].startswith("No machine has room: inference-a (all 6 app")
          and "inference-b (36.0 GB free after a 4.0 GB slot)" in p["reason"],
          "with no room anywhere the card waits, and the reason names each machine's limit")
    two = [machine("inference-a", in_use=0, headroom=25, repos=("app",)),
           machine("inference-b", in_use=0, headroom=20, repos=("app", "web"))]
    check(fm.place(two, ["acme/app", "acme/web"])["choice"] == "inference-b",
          "a card with several repositories prefers where all of them are, with about as much room")
    three = two + [machine("inference-f", in_use=0, headroom=90, repos=("cli",))]
    by = {m["id"]: m for m in fm.place(three, ["acme/app", "acme/web", "acme/cli"])["machines"]}
    check(by["inference-a"]["follow"]["clone"] == ["web", "cli"]
          and by["inference-f"]["follow"]["clone"] == ["app", "web"]
          and by["inference-b"]["follow"]["clone"] == ["cli"],
          "a machine without some of a card's repositories names each one it would clone")
    unknown = {"id": "box", "name": "box", "reachable": True, "capacity": {"headroom": 50, "repos": [
        {"repo": n, "present": True, "stack_data": "fresh"} for n in ("core", "notify")], "slots": [
        {"repo": n, "in_use": None, "total": 3} for n in ("core", "notify")]}}
    check(fm.judge(unknown, ["core", "notify"], {"core", "notify"})["reason"]
          == "core: slots in use unknown; notify: slots in use unknown",
          "each stack's unknown slot count names its repository once (%r)"
          % fm.judge(unknown, ["core", "notify"], {"core", "notify"})["reason"])
    two = [machine("inference-a", in_use=0, headroom=80, repos=("app",)),
           machine("inference-b", in_use=0, headroom=20, repos=("app", "web"))]
    p = fm.place(two, ["acme/new-thing"])
    check(p["choice"] == "inference-a" and p["reason"] == "inference-a, 36.0 GB free after a 4.0 GB slot",
          "a repository no machine has yet does not rule any out (the card clones it)")
    mine = [machine("mac", this=True, latency=0, in_use=0, headroom=60), machine("box", in_use=0, headroom=50)]
    check(fm.place(mine, ["acme/app"])["choice"] == "box"
          and {m["id"]: m for m in fm.place(mine, ["acme/app"])["machines"]}["local"]["score"]
          == 60 + fm.WARM_BONUS - fm.THIS_MAC_COST,
          "another machine with about as much room is picked over this Mac, where the person works")
    roomy = [machine("mac", this=True, latency=0, in_use=0, headroom=90), machine("box", in_use=0, headroom=20)]
    check(fm.place(roomy, ["acme/app"])["choice"] == "local", "this Mac still takes it with clearly more room")
    tie = [machine("slow", in_use=0, headroom=30, latency=200), machine("fast", in_use=0, headroom=30, latency=15)]
    check(fm.place(tie, ["acme/app"])["choice"] == "fast", "ties go to the fastest connection")
    only = fm.place([machine("mac", this=True, in_use=0, present=False), machine("box", in_use=0)], ["acme/app"],
                    local_only="the card's attachments are on this Mac", local_repos=["acme/app"])
    check(only["choice"] == "local" and only["machines"][1]["why_not"] == "the card's attachments are on this Mac",
          "a card that can only run here, here: a checkout named by path counts as present")
    here = dict(machine("mac", this=True, in_use=3, total=3), flow={"commit": "a" * 40, "api": 2})
    old = dict(machine("old-box", in_use=0, headroom=90), flow={"commit": "b" * 40})
    other = dict(machine("new-box", in_use=0, headroom=30), flow={"commit": "c" * 40, "api": 2})
    p = fm.place([here, old, other], ["acme/app"])
    by = {m["id"]: m for m in p["machines"]}
    check(p["choice"] == "new-box" and by["old-box"]["why_not"]
          == "flow on old-box is too old for this app; run `flow machine update old-box`",
          "another commit can run it; a flow without the routes this Mac's app uses cannot, and says so")
    gone = fm.place([machine("x", reachable=False)], ["acme/app"])
    check(gone["choice"] is None and not gone["queued"] and gone["reason"].startswith("No machine can run it: x (not"),
          "when no machine can run it at all, it is not queued")

    print("== placement: a New card's repositories, and its body for another machine")
    origin = {"/src/app": "acme/app", "/src/web": "acme/web"}.get
    check(fm.card_repos({"repo": "/src/app", "notes": "x"}, origin) == (["acme/app"], None, ["acme/app"])
          and fm.card_repos({"repos": ["/src/app", "acme/web"]}, origin) == (["acme/app", "acme/web"], None, ["acme/app"])
          and fm.card_repos({"repo": "/src/lone"}, origin)[1] == "/src/lone is a checkout with no GitHub origin, so "
          "only %s has it" % fm.HERE and fm.card_repos({"github": "acme/app", "attachments": ["a1"]}, origin)[1]
          == "the card's attachments are on %s" % fm.HERE, "a card's repositories, and what keeps it on this Mac")
    check(fm.for_remote({"repo": "/src/app", "base": "main", "notes": "x", "machine": "auto"}, origin)
          == {"github": "acme/app", "base": "main", "notes": "x"}
          and fm.for_remote({"repos": [{"repo": "/src/app", "base": "dev"}, "acme/web"]}, origin)
          == {"repos": [{"base": "dev", "github": "acme/app"}, {"github": "acme/web"}]},
          "another machine gets owner/name for each checkout, and no machine field")
    try:
        fm.for_remote({"repo": "/src/lone"}, origin)
        refused = False
    except fm.PlaceError as e:
        refused = e.reason == "local_only"
    check(refused, "a checkout with no GitHub origin is never sent elsewhere")

    print("== the queue: in order, claimed once, cancelled")
    q = fm.Queue(TMP / "q" / "queue.json")
    a, b = q.add({"notes": "a"}, ["app"], "full"), q.add({"notes": "b"}, ["app"], "full")
    check(a["id"] == "Q1" and b["id"] == "Q2" and b["position"] == 2 and [c["id"] for c in q.waiting()] == ["Q1", "Q2"],
          "cards wait oldest first")
    check(q.claim("Q1")["state"] == "starting" and q.claim("Q1") is None and [c["id"] for c in q.waiting()] == ["Q2"],
          "a card is claimed once")
    check(q.cancel("Q2")["state"] == "cancelled" and not q.waiting(), "a queued card can be cancelled")

    def refusal(qid):
        try:
            q.cancel(qid)
        except fm.PlaceError as e:
            return e.code, e.reason, str(e)
    started, again, missing = refusal("Q1"), refusal("Q2"), refusal("Q9")
    check(started == (409, "failed.queue_started", "It already started, so it can't be cancelled from the queue."),
          "a card that already started cannot be cancelled, and the refusal says why with a reason the app words (%r)"
          % (started,))
    check(again[:2] == (409, "failed.queue_gone") and missing[:2] == (404, "failed.queue_gone"),
          "one cancelled already, or not in the queue at all, is gone from it (%r, %r)" % (again, missing))
    check(not any(re.search(r"\bQ\d+\b", r[2]) for r in (started, again, missing)),
          "no refusal names the queue's id (%r)" % [r[2] for r in (started, again, missing)])
    check(fm.public(dict(a, body={"notes": "n" * 300, "ticket": "ENG-1"}))["notes"] == "n" * 200
          and "body" not in fm.public(a), "the API shows a card's words, not its whole body")

    print("== This Mac held back by Flow's links: says which flow the terminal finds; relinking is seen at once")
    here = machine("mac", this=True, latency=0, in_use=0)
    here["doctor"] = {"ok": False, "failing": ["install.link", "install.skills.claude"], "terminal": "/opt/acme/bin/flow"}
    judged = fm.place([here], ["acme/app"])["machines"][0]
    check(not judged["eligible"] and judged["why_not"] == "flow doctor fails on %s: install.link, install.skills.claude"
          % fm.HERE and judged["terminal"] == "/opt/acme/bin/flow",
          "a machine whose terminal runs another flow is held back, and its entry names that flow")
    check("terminal" not in fm.place([machine("mac", this=True, in_use=0, doctor_ok=False)], ["acme/app"])["machines"][0],
          "a machine held back by anything else names none")
    import flowapi
    links = TMP / "stamp-home"
    for d in ("bin", ".claude/skills", ".codex/skills", "copy-a", "copy-b"):
        (links / d).mkdir(parents=True)
    os.symlink(str(links / "copy-a"), str(links / "bin" / "flow"))
    before = flowapi.install_stamp(links)
    check(flowapi.install_stamp(links) == before, "the links' stamp holds while nothing changes")
    os.unlink(str(links / "bin" / "flow"))
    os.symlink(str(links / "copy-b"), str(links / "bin" / "flow"))
    check(flowapi.install_stamp(links) != before,
          "relinking ~/bin/flow changes it, so flow home asks doctor and the machines again on the next ask")


def registry_test():
    print("== flow machines: this machine and the others, over one shared SSH connection")
    host("box-a")
    host("box-b", [capacity_stub("inference-2", in_use=2)])
    write(CONFIG / ".sync" / "hosts.json", json.dumps(["box-a"]))
    write(HOME / ".local" / "state" / "flow" / "machines.json", json.dumps({"hosts": ["box-b"]}))
    write(CONFIG / "machine.json", json.dumps({"machines": ["gone", "box-a", "-oProxyCommand=x"]}))
    r = flow("machines", "--json")
    data = json.loads(r.stdout) if r.returncode == 0 else {"machines": []}
    by = {m["id"]: m for m in data["machines"]}
    check([m["id"] for m in data["machines"]] == ["local", "box-a", "box-b", "gone"],
          "this machine first, then synced, added and listed hosts once each; an option-like name is ignored")
    here = by.get("local") or {}
    check(here.get("this") and here.get("reachable") and here.get("capacity", {}).get("headroom") is not None
          and here.get("flow", {}).get("commit"), "this machine reports its own capacity and version")
    a = by.get("box-a") or {}
    check(a.get("reachable") and isinstance(a.get("latency_ms"), int) and a.get("flow", {}).get("commit")
          == here.get("flow", {}).get("commit") and a.get("capacity", {}).get("host") == a.get("hostname")
          and isinstance(a.get("doctor"), dict), "another machine's flow answers with its version, doctor and capacity")
    b = by.get("box-b") or {}
    check(b.get("name") == "box-b" and b.get("hostname") == "inference-2" and b["capacity"]["slots"][0]["in_use"] == 2
          and b["doctor"]["ok"], "a machine is named by the host the person added it as; its own hostname is kept beside it")
    cpu = lambda m: (m.get("capacity") or {}).get("cpu_percent", "missing")  # noqa: E731
    check(all(cpu(m) is None or (isinstance(cpu(m), int) and 0 <= cpu(m) <= 100) for m in (here, a))
          and cpu(b) == 42, "this machine and the others say how busy their processors are, through the same report")
    g = by.get("gone") or {}
    check(not g.get("reachable") and "Could not resolve hostname gone" in (g.get("error") or "")
          and g.get("capacity") is None, "a machine that does not answer is listed, with ssh's reason")
    calls = [c for c in ssh_log() if c["host"] == "box-a"]
    check(calls and all("ControlMaster=auto" in c["opts"] and "BatchMode=yes" in c["opts"]
                        and any(str(o).startswith("ControlPath=") for o in c["opts"]) for c in calls)
          and len(calls) == 2, "two calls per machine, on a shared connection that never asks for a password")
    r = flow("machines")
    check(r.returncode == 0 and "box-b" in r.stdout and "app 2 of 6 slots in use" in r.stdout
          and "Could not resolve hostname gone" in r.stdout, "flow machines prints a line per machine")
    opts = lambda: [c["opts"] for c in ssh_log() if c["host"] == "box-a"][-1]
    flow("machines", "--json")
    check("StrictHostKeyChecking=accept-new" in opts() and "-i" not in opts(),
          "a machine's host key is taken the first time; without Flow's key, ssh picks the keys as it always does")
    write(HOME / ".ssh" / "id_ed25519", "k")
    write(HOME / ".ssh" / "flow_ed25519", "k")
    flow("machines", "--json")
    o = opts()
    keys = [o[n + 1] for n, a in enumerate(o) if a == "-i"]
    check(keys == [str(HOME / ".ssh" / "id_ed25519"), str(HOME / ".ssh" / "flow_ed25519")],
          "with Flow's key (Add a machine made it), ssh tries the person's own keys and then Flow's")
    for k in ("id_ed25519", "flow_ed25519"):
        (HOME / ".ssh" / k).unlink()
    write(CONFIG / ".sync" / "box-a.json", "{}")
    write(CONFIG / "machine.json", json.dumps({"machines": ["gone"]}))
    write(HOME / ".ssh" / "known_hosts", "box-b ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n"
          "other ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n")
    forgot = flow("machines", "forget", "box-b", "--json")
    check(forgot.returncode == 0 and json.loads(forgot.stdout) == {"forgot": "box-b"}
          and json.loads((HOME / ".local/state/flow/machines.json").read_text())["hosts"] == [],
          "forget takes off a machine flow machine add set up")
    check("box-b" not in (HOME / ".ssh" / "known_hosts").read_text()
          and "other" in (HOME / ".ssh" / "known_hosts").read_text(),
          "and its host key, so a machine rebuilt under that name can be added again; other machines' keys stay")
    check(flow("machines", "forget", "box-a").returncode == 0
          and json.loads((CONFIG / ".sync" / "hosts.json").read_text()) == []
          and not (CONFIG / ".sync" / "box-a.json").exists(), "and a host you sync with, with what the last sync kept")
    listed = flow("machines", "forget", "gone", "--json")
    check(listed.returncode == 1 and json.loads(listed.stdout)["code"] == 409
          and flow("machines", "forget", "never").returncode == 1,
          "a host in machine.json's list is taken out there; one not on the list is an error")
    kept = flow("machines", "remember", "box-c", "--json")
    again = flow("machines", "remember", "box-c")
    check(kept.returncode == 0 and json.loads(kept.stdout) == {"remembered": "box-c"} and again.returncode == 0
          and json.loads((HOME / ".local/state/flow/machines.json").read_text())["hosts"] == ["box-c"],
          "remember puts a machine that already runs flow on the list, once")
    check(flow("machines", "remember", "-oProxyCommand=x", "--json").returncode == 1,
          "remember takes only a host name ssh takes")
    write(CONFIG / ".sync" / "hosts.json", json.dumps(["box-a"]))
    write(CONFIG / "machine.json", "{}")
    write(HOME / ".local" / "state" / "flow" / "machines.json", json.dumps({"hosts": ["box-b"]}))


def probe_test():
    print("== a machine that answers but gives no report says why: no flow there, flow failing, or ssh dropping")
    nolink = HOSTS / "box-nolink"  # Flow in ~/flow, as Set up puts it, without install.sh's ~/bin/flow link
    write(nolink / "bin" / "docker", DOCKER, 0o755)
    (nolink / "flow" / "bin").mkdir(parents=True)
    os.symlink(str(CHECKOUT / "bin" / "flow"), str(nolink / "flow" / "bin" / "flow"))
    write(nolink / ".config" / "flow" / "machine.json", json.dumps({"home_port": free_port()}))
    stub("box-nolink", [])
    e = fm.probe_remote("box-nolink", ["ssh"])
    check(e["reachable"] and e["error"] is None and e["flow_problem"] is None and (e["flow"] or {}).get("commit")
          and isinstance(e["capacity"], dict), "Flow where Set up puts it answers without its ~/bin link (%r)"
          % e["error"])
    (HOSTS / "box-bare").mkdir()
    stub("box-bare", [])
    e = fm.probe_remote("box-bare", ["ssh"])
    check(e["reachable"] and e["flow_problem"] == "missing" and e["capacity"] is None
          and e["error"].startswith("flow is not installed there"), "a machine with no flow at all says so")
    write(HOSTS / "box-broken" / "bin" / "flow", "#!/bin/sh\necho 'ImportError: boom' >&2\nexit 1\n", 0o755)
    stub("box-broken", [])
    e = fm.probe_remote("box-broken", ["ssh"])
    check(e["reachable"] and e["flow_problem"] == "failed" and "not installed" not in e["error"]
          and "boom" in e["error"], "a flow that is there but fails is not called missing, and says what it said")
    host("box-drop", [{"match": "capacity --json", "err": "Connection to box-drop closed by remote host.\n",
                       "code": 255}])
    e = fm.probe_remote("box-drop", ["ssh"])
    check(not e["reachable"] and e["flow_problem"] is None and "closed by remote host" in (e["error"] or ""),
          "ssh dropping on the second call is not reaching it, never flow missing (%r)" % e["error"])
    calls = [c["cmd"] for c in ssh_log() if c["host"] == "box-nolink"]
    check(calls and "FLOW_NO_UPDATE_NOTICE=1" in calls[-1], "the probe asks flow there for no update notices")


def remote_home_test():
    print("== flow machine home: another machine's flow home, started over SSH, for the app to forward")
    host("box-a")
    r = flow("machine", "home", "box-a", "--json")
    out = json.loads(r.stdout) if r.returncode == 0 else {}
    try:
        check(out.get("host") == "box-a" and isinstance(out.get("remote_port"), int) and out.get("token")
              and out.get("ssh", [""])[0] == "ssh" and out.get("forward") == ["-N", "-L", "{local}:127.0.0.1:%d"
                                                                              % out.get("remote_port"), "box-a"],
              "it starts flow home there and gives its port, its token, and the forward to make")
        # The stand-in host is this machine, so its port answers here as the forward would.
        code, m = api_call("http://127.0.0.1:%d" % out.get("remote_port", 1), out.get("token", ""), "/api/machine")
        check(code == 200 and m.get("work_dir"), "the token opens that machine's API")
        again = json.loads(flow("machine", "home", "box-a", "--json").stdout or "{}")
        check(again.get("remote_port") == out.get("remote_port") and again.get("token") == out.get("token"),
              "asking again reuses the running service")
        r = flow("machine", "call", "box-a", "GET", "/api/machine")
        check(r.returncode == 0 and json.loads(r.stdout).get("work_dir") == m.get("work_dir"),
              "flow machine call reaches that service through flow home call, without a forward")
    finally:
        flow("home", "stop", home=HOSTS / "box-a")
    r = flow("machine", "home", "nowhere", "--json")
    check(r.returncode == 1 and "could not start flow home on nowhere" in r.stderr, "an unreachable machine says so")


def api_test():
    print("== the service: machines, adding one, placement, cards elsewhere, and the queue")
    host("box-a")
    body_file = TMP / "remote-card-body.json"
    ready = [{"type": "flow", "event": "card_created", "branch": "x", "worktree": "/there/x"},
             {"type": "flow", "event": "exit", "code": 0},
             {"type": "flow", "event": "card_ready", "task": "x"}]
    card = {"match": "home call POST", "stdin_to": str(body_file), "out": "".join(json.dumps(l) + "\n" for l in ready)}
    host("box-b", [card, capacity_stub("inference-2", in_use=2)])
    write(CONFIG / ".sync" / "hosts.json", json.dumps(["box-a"]))
    write(HOME / ".local" / "state" / "flow" / "machines.json", json.dumps({"hosts": ["box-b"]}))
    port = free_port()
    write(CONFIG / "machine.json", json.dumps({"home_port": port}))
    started = json.loads(flow("home", "start", "--json").stdout.strip().splitlines()[-1])
    base, token = "http://127.0.0.1:%d" % port, started["token"]
    api = lambda path, method="GET", body=None: api_call(base, token, path, method, body)  # noqa: E731
    try:
        code, out = api("/api/machines")
        check(code == 200 and [m["id"] for m in out["machines"]] == ["local", "box-a", "box-b"],
              "GET /api/machines is the registry")
        code, out = api("/api/placement?repos=acme/app")
        check(code == 200 and out["choice"] == "box-b" and out["reason"] == "box-b, 2 of 6 slots in use"
              and {m["id"]: m for m in out["machines"]}["box-a"]["why_not"].startswith("flow doctor fails on "),
              "GET /api/placement ranks the machines for a card's repositories")
        check(api("/api/placement")[0] == 400, "placement needs the repositories")

        code, lines = api("/api/cards", "POST", {"machine": "auto", "github": "acme/app", "notes": "Add a flag"})
        sent = json.loads(body_file.read_text()) if body_file.exists() else {}
        check(code == 200 and lines[0] == {"type": "flow", "event": "placed", "machine": "box-b", "auto": True,
                                           "reason": "box-b, 2 of 6 slots in use"}
              and events(lines, "card_ready") == [{"type": "flow", "event": "card_ready", "task": "x",
                                                   "machine": "box-b"}]
              and events(lines, "card_created")[0]["machine"] == "box-b"
              and [l.get("code") for l in events(lines, "exit")] == [0],
              "machine auto makes the card where placement says, and its lines come back tagged with the machine")
        check(sent == {"github": "acme/app", "notes": "Add a flag"}, "that machine gets the card without machine")
        checkout = TMP / "src" / "app"
        checkout.mkdir(parents=True)
        subprocess.run(["git", "init", "-q"], cwd=str(checkout), check=True)
        subprocess.run(["git", "remote", "add", "origin", "https://github.com/acme/app.git"], cwd=str(checkout))
        code, lines = api("/api/cards", "POST", {"machine": "box-b", "repo": str(checkout), "notes": "Two"})
        check(code == 200 and lines[0]["auto"] is False and json.loads(body_file.read_text()).get("github") == "acme/app",
              "a named machine gets owner/name for a checkout named by path")
        check(events(lines, "following") == [{"type": "flow", "event": "following", "machine": "box-b", "step": "done",
                                               "ok": True, "notes": ["nothing sent: flow does not sync with box-b"]}],
              "a machine flow does not sync with is sent nothing, and the card is made there all the same")
        write(CONFIG / "repos" / "app" / "repo.json", '{"remote": "acme/app"}')
        write(CONFIG / ".sync" / "hosts.json", json.dumps(["box-a", "box-b"]))
        code, lines = api("/api/cards", "POST", {"machine": "box-b", "github": "acme/app", "notes": "Three"})
        follow = [(l["step"], l.get("ok")) for l in events(lines, "following")]
        order = [l.get("event") for l in lines if l.get("event") in ("following", "card_created")]
        check(code == 200 and follow == [("settings", None), ("done", True)] and order[-1] == "card_created"
              and (HOSTS / "box-b" / ".config" / "flow" / "repos" / "app" / "repo.json").exists(),
              "the repository's settings follow the card there before it is made, with their progress (%r)" % follow)
        write(CONFIG / ".sync" / "hosts.json", json.dumps(["box-a"]))
        check(api("/api/cards", "POST", {"machine": "elsewhere", "github": "acme/app", "notes": "x"})[0] == 404
              and api("/api/cards", "POST", {"machine": "-oProxyCommand=x", "github": "acme/app", "notes": "x"})[0] == 400
              and api("/api/cards", "POST", {"machine": "auto", "github": "acme/app"})[0] == 400,
              "an unknown machine, a bad one, or a card with nothing to build is refused at once")

        print("== the queue: no room anywhere, then a slot frees up")
        stub("box-b", [card, capacity_stub("inference-2", in_use=6)])
        api("/api/machines?fresh=1")
        code, out = api("/api/cards", "POST", {"machine": "auto", "github": "acme/app", "notes": "Queued one"})
        q1 = (out or {}).get("queued") or {}
        check(code == 202 and q1.get("state") == "queued" and q1.get("position") == 1 and q1.get("id") == "Q1"
              and q1.get("reason", "").startswith("No machine has room: box-b (all 6 app slots in use)")
              and q1.get("notes") == "Queued one" and out["placement"]["queued"],
              "with every slot in use, the card is queued with the reason")
        code, out = api("/api/cards", "POST", {"machine": "auto", "github": "acme/app", "notes": "Second"})
        check(code == 202 and out["queued"]["position"] == 2, "a second card waits behind it")
        check(api("/api/queue/Q2", "DELETE")[1].get("state") == "cancelled" and api("/api/queue/Q9", "DELETE")[0] == 404,
              "a queued card can be cancelled")
        code, out = api("/api/queue/Q2", "DELETE")
        check(code == 409 and out == {"error": "It isn't in the queue any more.", "reason": "failed.queue_gone"},
              "a cancelled card cannot be cancelled again, and the answer's reason is for the app to word (%r)" % out)
        check(api("/api/queue/check", "POST")[1] == {"started": [], "waiting": 1}, "still no room: nothing starts")
        stub("box-b", [card, capacity_stub("inference-2", in_use=5)])
        if body_file.exists():
            body_file.unlink()
        code, out = api("/api/queue/check", "POST")
        check(code == 200 and out == {"started": [{"id": "Q1", "machine": "box-b"}], "waiting": 0},
              "when a slot frees up, the oldest queued card starts there")
        for _ in range(100):
            cards = {c["id"]: c for c in api("/api/queue")[1]["cards"]}
            if cards["Q1"]["state"] != "starting":
                break
            time.sleep(0.1)
        check(cards["Q1"]["state"] == "started" and cards["Q1"]["task"] == "x" and cards["Q1"]["machine"] == "box-b"
              and "Q2" not in cards and json.loads(body_file.read_text()) == {"github": "acme/app", "notes": "Queued one"},
              "the queue shows where it started, and as which task")
        code, out = api("/api/queue/Q1", "DELETE")
        check(code == 409 and out.get("reason") == "failed.queue_started" and "Q1" not in out.get("error", ""),
              "Cancel once it started is refused with the reason, not the queue's id (%r)" % out)

        print("== POST /api/machines: flow machine add, with its progress as it goes")
        new = host("box-new", [
            {"match": "NONINTERACTIVE=1 sh ~/.cache/flow/setup-machine.sh", "out": "Installed git, gh, docker\n"},
            {"match": "gh auth status", "out": "Logged in\n"},
            {"match": "claude auth status", "out": '{"loggedIn": false}', "code": 1},
            {"match": "codex login status", "out": "Logged in using ChatGPT\n"},
            {"match": "git clone", "run": "ln -sfn %s ~/flow && echo 'cloned flow'" % CHECKOUT},
            {"match": "autoupdate on", "out": "Automatic updates are on.\n"}])
        write(CONFIG / "notes.md", "my notes\n")
        code, lines = api("/api/machines", "POST", {"host": "box-new"})
        steps = [(l["id"], l["step"]) for l in events(lines, "machine_step")]
        ends = {l["id"]: l["ok"] for l in events(lines, "machine_step_end")}
        added = events(lines, "machine_added")
        check(code == 200 and steps == [("install", 1), ("sign-ins", 2), ("clone", 3), ("autoupdate", 4), ("sync", 5),
                                        ("doctor", 6)] and all(ends.get(s) for s, _ in steps if s != "doctor"),
              "each step it already takes streams as it starts and ends")
        check({l["of"] for l in events(lines, "machine_step")} == {6},
              "each step says it is one of 6, as the progress does")
        prog = events(lines, "progress")
        check(prog and all(x["command"] == "machine-add" and x["of"] == 6 for x in prog)
              and [x["step"] for x in prog if x["state"] == "running"] == [1, 2, 3, 4, 5, 6]
              and prog[-1]["state"] == "done" and len(prog[-1]["took"]) == 6 and prog[0]["label"] == "Install what Flow needs",
              "adding a machine streams the progress every long command does, step by step, ending done (%r)"
              % [(x["step"], x["state"]) for x in prog])
        check(events(lines, "sign_in_needed") == [dict(events(lines, "sign_in_needed")[0], tool="claude",
                                                       command="claude auth login")] if events(lines, "sign_in_needed")
              else False, "a sign-in it cannot do in the app is named, with the command to run there")
        check(any(l.get("text") == "Installed git, gh, docker" for l in events(lines, "output"))
              and any("cloned flow" in l.get("text", "") for l in events(lines, "output")),
              "what the machine printed comes as output lines")
        check(any(l.get("text") == "Copying your Flow settings to box-new, keys included, with each stack's env file "
                  "and baseline." and l.get("step") == 5 for l in events(lines, "output")),
              "it says plainly that your settings, keys and the stacks' env files are copied there")
        check(len(added) == 1 and added[0]["ok"] and isinstance(added[0]["doctor"], dict)
              and any("claude" in n for n in added[0]["notes"]) and lines[-1]["event"] == "exit"
              and lines[-1]["code"] == 0, "it ends with the machine's doctor and what is left to do")
        check((new / ".config" / "flow" / "notes.md").read_text() == "my notes\n"
              and (new / ".cache" / "flow" / "setup-machine.sh").exists(),
              "the setup script and the private folder reach the machine")
        code, out = api("/api/machines?fresh=1")
        check("box-new" in [m["id"] for m in out["machines"]], "the new machine joins the registry")
        code, lines = api("/api/machines", "POST", {"host": "nowhere"})
        fail = events(lines, "machine_step_end")
        check(fail and not fail[0]["ok"] and "could not reach nowhere over SSH: ssh: Could not resolve" in fail[0]["error"]
              and events(lines, "machine_added")[0]["ok"] is False and lines[-1]["code"] == 1,
              "a machine that cannot be reached ends the stream with the reason")
        check(api("/api/machines", "POST", {"host": "-oProxyCommand=sh"})[0] == 400, "a host that is an option is refused")
        print("== POST /api/machines/<host>/update: refused while a card runs there")
        sleeper = subprocess.Popen(["sleep", "60"])
        try:
            write(new / "work" / "card-a" / ".lock", "%d\n" % sleeper.pid)
            code, lines = api("/api/machines/box-new/update", "POST", {})
            done = events(lines, "machine_updated")
            check(code == 200 and done and done[0]["ok"] is False and done[0]["running"] == ["card-a"]
                  and "cards are running on box-new: card-a" in done[0]["error"],
                  "Update says which cards are running there and changes nothing")
        finally:
            sleeper.kill()
        sleeper.wait()
        check(api("/api/machines/-x/update", "POST", {})[0] == 400, "an update names another machine")
        # A name with an @ in it arrives encoded in the path, and is the same machine.
        check(api("/api/machines/tester%40no-such-box", "DELETE") == (404, {"error": "tester@no-such-box is not on the list"})
              and api("/api/machines/%2Dx", "DELETE")[0] == 400 and api("/api/machines/tester%40%2Dx%20y", "DELETE")[0] == 400
              and api("/api/machines/box-new%0A", "DELETE")[0] == 400 and api("/api/machines/box-new%0A/update", "POST", {})[0] == 400
              and not fm.valid_host("box-new\n") and fm.valid_host("tester@box-new"),
              "Forget takes a name with an @ in it, and still refuses one that is not a machine's, a line break at "
              "its end included")
        code, out = api("/api/machines/box-new", "DELETE")
        check(code == 200 and out == {"forgot": "box-new"}
              and "box-new" not in [m["id"] for m in api("/api/machines")[1]["machines"]]
              and api("/api/machines/box-new", "DELETE")[0] == 404, "Forget takes a machine off the list")
        r = flow("machine", "add", "box-new", "--no-sync", "--bogus")
        check(r.returncode == 2 and "Usage" in r.stdout, "the terminal command's usage is unchanged")
    finally:
        flow("home", "stop")


def prepare_test():
    print("== flow machine prepare: what a card placed on another machine takes from here, sent first")
    box = host("box-p")
    hosts_file = CONFIG / ".sync" / "hosts.json"
    kept = hosts_file.read_text() if hosts_file.exists() else None
    write(CONFIG / "config.json", '{"codex_effort": "high"}')
    write(CONFIG / "repos" / "app" / "repo.json", '{"remote": "acme/app"}')
    write(CONFIG / "repos" / "app" / "notes.md", "rule 1\n")
    there = box / ".config" / "flow"
    try:
        write(hosts_file, json.dumps([]))
        r = flow("machine", "prepare", "box-p", "--json")
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        check(r.returncode == 0 and lines == [{"type": "flow", "event": "following", "machine": "box-p", "step": "done",
                                               "ok": True, "notes": ["nothing sent: flow does not sync with box-p"]}]
              and not (there / "repos" / "app" / "repo.json").exists(),
              "a machine flow does not sync with gets nothing (%r)" % (lines or r.stderr[-300:]))
        write(hosts_file, json.dumps(["box-p"]))
        r = flow("machine", "prepare", "box-p", "--json")
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        check(r.returncode == 0 and [l["step"] for l in lines] == ["settings", "done"] and lines[-1]["ok"]
              and (there / "repos" / "app" / "notes.md").read_text() == "rule 1\n",
              "the private folder is sent, with its progress as lines (%r)" % (lines or r.stderr[-300:]))
        write(there / "repos" / "app" / "notes.md", "rule from a fix there\n")
        write(CONFIG / "repos" / "app" / "notes.md", "rule 2\n")
        write(CONFIG / "config.json", '{"codex_effort": "medium"}')
        r = flow("machine", "prepare", "box-p", "--json")
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        check(r.returncode == 0 and lines[-1]["ok"]
              and (there / "repos" / "app" / "notes.md").read_text() == "rule from a fix there\n"
              and json.loads((there / "config.json").read_text()) == {"codex_effort": "medium"},
              "a file changed there since the last sync is kept, and the rest is sent without asking")
        write(CONFIG / "repos" / "app" / "stack" / "stack.json", '{"web_port_base": 8200, "database": {}}')
        write(CONFIG / "repos" / "web" / "stack" / "stack.json", '{"web_port_base": 8300, "database": {}}')
        stack_log = TMP / "stack-calls.txt"
        stack_bin = write(TMP / "bin" / "fake-stack", "#!/bin/sh\necho \"$*\" >> %s\nexit 1\n" % stack_log, 0o755)
        env = dict(os.environ, FLOW_STACK_BIN=str(stack_bin))
        r = subprocess.run(FLOW + ["machine", "prepare", "box-p", "--data", "app", "--json"], capture_output=True,
                           text=True, env=env, cwd=str(HOME), timeout=600)
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        check(r.returncode == 0 and [(l["step"], l.get("repo")) for l in lines]
              == [("settings", None), ("data", "app"), ("done", None)]
              and (there / "repos" / "web" / "stack" / "stack.json").exists()
              and stack_log.read_text().split()[:2] == ["--stack", "app"] and len(stack_log.read_text().splitlines()) == 1,
              "--data sends only the named stack's data, after the settings (%r)" % (lines or r.stderr[-300:]))
        r = flow("machine", "prepare", "nowhere", "--json")
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        check(r.returncode == 0 and lines and lines[-1]["step"] == "done" and lines[-1]["ok"] is True,
              "a machine flow does not know is not synced to, and nothing fails")
        write(hosts_file, json.dumps(["box-p", "nowhere"]))
        r = flow("machine", "prepare", "nowhere", "--json")
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        check(r.returncode == 0 and lines[-1]["ok"] is False and lines[-1]["notes"][0].startswith("settings not sent"),
              "a sync that fails is a note on the last line, never a stop (%r)" % lines[-1:])
        check(flow("machine", "prepare", "-oProxyCommand=x").returncode == 2, "an option-like host is refused")
    finally:
        if kept is None:
            hosts_file.unlink()
        else:
            hosts_file.write_text(kept)
        for f in (CONFIG / "repos", CONFIG / "config.json", CONFIG / ".sync" / "box-p.json",
                  CONFIG / ".sync" / "nowhere.json"):
            shutil.rmtree(str(f), ignore_errors=True) if f.is_dir() else (f.unlink() if f.exists() else None)


def bundled_add_test():
    print("== flow machine add from the Flow app's copy of flow (.bundled, no .git)")
    head = git("rev-parse", "HEAD", cwd=CHECKOUT)
    stubs = [{"match": "NONINTERACTIVE=1 sh ~/.cache/flow/setup-machine.sh", "out": "Installed git, gh, docker\n"},
             {"match": "gh auth status", "out": "Logged in\n"},
             {"match": "claude auth status", "out": '{"loggedIn": true}'},
             {"match": "codex login status", "out": "Logged in using ChatGPT\n"}]

    def bundle(name, **record):
        """A copy as the app carries it; `record` goes into its .bundled beside the commit."""
        b = engine_copy(TMP / name)
        write(b / ".bundled", json.dumps(dict({"commit": head, "app_version": "0.1.0"}, **record)))
        return [sys.executable, str(b / "bin" / "flow")]

    def add(flow_cmd, name):
        """`flow machine add <name> --json` with flow_cmd; the machine clones from the stand-in origin for real."""
        host(name, stubs)
        r = subprocess.run(flow_cmd + ["machine", "add", name, "--json", "--no-sync"], capture_output=True, text=True,
                           cwd=str(HOME), timeout=600)
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        said = "\n".join(l.get("text", "") for l in events(lines, "output"))
        added = events(lines, "machine_added")
        return r.returncode == 0 and bool(added) and added[0]["ok"], said, HOSTS / name

    ok, said, home = add(bundle("bundle-pushed", origin=str(ORIGIN)), "box-app")
    check(ok and git("rev-parse", "HEAD", cwd=home / "flow") == head and not (home / "flow" / ".bundled").exists()
          and (home / "bin" / "flow").resolve() == (home / "flow" / "bin" / "flow").resolve(),
          "the app's copy clones flow from the repository it was packaged from, at the commit it runs")
    check("stays on flow %s" % head[:12] in said and not any("autoupdate on" in e["cmd"] for e in ssh_log() if e["host"] == "box-app"),
          "and keeps the machine on that commit rather than following the branch")

    settings = CONFIG / "machine.json"
    before = settings.read_text() if settings.exists() else None
    write(settings, json.dumps(dict(json.loads(before or "{}"), flow_origin=str(ORIGIN))))
    try:
        ok, said, home = add(bundle("bundle-no-origin"), "box-setting")
    finally:
        settings.unlink() if before is None else settings.write_text(before)
    check(ok and git("rev-parse", "HEAD", cwd=home / "flow") == head,
          "a copy that does not say where it came from clones from machine.json's flow_origin")

    write(CHECKOUT / "lib" / "unpushed.txt", "only here\n")
    git("add", "-A", cwd=CHECKOUT)
    git("commit", "-q", "-m", "not pushed", cwd=CHECKOUT)
    head = git("rev-parse", "HEAD", cwd=CHECKOUT)
    unpushed = bundle("bundle-unpushed", origin=str(ORIGIN))
    ok, said, home = add(unpushed, "box-copy")
    sent = json.loads((home / "flow" / ".bundled").read_text()) if (home / "flow" / ".bundled").exists() else {}
    check(ok and sent.get("commit") == head and not (home / "flow" / ".git").exists()
          and os.access(str(home / "flow" / "bin" / "flow"), os.X_OK) and "sent flow %s" % head[:12] in said
          and (home / "bin" / "flow").resolve() == (home / "flow" / "bin" / "flow").resolve(),
          "a commit the repository does not have: the copy itself is sent, through the same connection")
    ok, said, home = add(unpushed, "box-app")
    check(ok and (home / "flow" / ".bundled").exists() and list(home.glob("flow.before-*"))
          and "moved the old ~/flow aside" in said,
          "a machine on another commit gets the copy too, its old ~/flow moved aside")
    ok, said, home = add(bundle("bundle-dirty", origin=str(ORIGIN), dirty="abc123"), "box-dirty")
    check(ok and (home / "flow" / ".bundled").exists(), "a copy built with uncommitted changes is sent, never cloned")

    lone = engine_copy(TMP / "flow-lone")
    git("init", "-q", cwd=lone)
    host("box-lone", stubs)
    r = subprocess.run([sys.executable, str(lone / "bin" / "flow"), "machine", "add", "box-lone", "--json"],
                       capture_output=True, text=True, cwd=str(HOME), timeout=600)
    added = events([json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")], "machine_added")
    check(r.returncode == 1 and added and "flow_origin" in added[0]["error"],
          "a checkout with no origin says how to name one")


def update_test():
    print("== flow machine update: onto the flow this copy runs, keeping settings and cards")
    stubs = [{"match": "NONINTERACTIVE=1 sh ~/.cache/flow/setup-machine.sh", "out": "Installed\n"},
             {"match": "auth status|login status", "out": "Logged in\n"}]
    git("push", "-q", "origin", "HEAD:main", cwd=CHECKOUT)
    first = git("rev-parse", "HEAD", cwd=CHECKOUT)

    def copy(name):
        b = engine_copy(TMP / name)
        write(b / ".bundled", json.dumps({"commit": git("rev-parse", "HEAD", cwd=CHECKOUT), "app_version": "0.2.0",
                                          "origin": str(ORIGIN)}))
        return [sys.executable, str(b / "bin" / "flow")]

    def run(flow_cmd, *args):
        r = subprocess.run(flow_cmd + ["machine"] + list(args), capture_output=True, text=True, cwd=str(HOME),
                           timeout=600)
        lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        return r, lines

    home = host("box-up", stubs)
    run(copy("update-1"), "add", "box-up", "--json", "--no-sync")
    write(home / ".config" / "flow" / "config.json", json.dumps({"mine": True}))
    write(home / "work" / "card-a" / "status.json", "{}")
    check(git("rev-parse", "HEAD", cwd=home / "flow") == first, "the machine starts on the app's first version")
    write(CHECKOUT / "lib" / "newer.txt", "next\n")
    git("add", "-A", cwd=CHECKOUT)
    git("commit", "-q", "-m", "next", cwd=CHECKOUT)
    git("push", "-q", "origin", "HEAD:main", cwd=CHECKOUT)
    second = git("rev-parse", "HEAD", cwd=CHECKOUT)
    newer = copy("update-2")
    sleeper = subprocess.Popen(["sleep", "60"])
    try:
        write(home / "work" / "card-a" / ".lock", "%d\n" % sleeper.pid)
        r, lines = run(newer, "update", "box-up", "--json")
        done = events(lines, "machine_updated")
        check(r.returncode == 1 and done and done[0]["running"] == ["card-a"]
              and git("rev-parse", "HEAD", cwd=home / "flow") == first,
              "it refuses while a card is running there, and changes nothing")
        r, lines = run(newer, "update", "box-up", "--json", "--force")
    finally:
        sleeper.kill()
        sleeper.wait()
    done = events(lines, "machine_updated")
    check(r.returncode == 0 and done and done[0] == dict(done[0], ok=True, commit=second)
          and git("rev-parse", "HEAD", cwd=home / "flow") == second,
          "--force (the app's confirm) puts it on the app's commit")
    prog = events(lines, "progress")
    check(prog and prog[0]["command"] == "machine-update" and prog[0]["label"] == "Put this app's Flow there"
          and prog[-1]["state"] == "done" and all("eta_s" in x and "last_output" in x for x in prog),
          "its progress lines have the one shape every long command uses (%r)" % [(x["label"], x["state"]) for x in prog])
    check(json.loads((home / ".config" / "flow" / "config.json").read_text()) == {"mine": True}
          and (home / "work" / "card-a" / "status.json").exists(), "its settings and cards stay as they were")
    write(CHECKOUT / "lib" / "local-only.txt", "x\n")
    git("add", "-A", cwd=CHECKOUT)
    git("commit", "-q", "-m", "not pushed", cwd=CHECKOUT)
    r, lines = run(copy("update-3"), "update", "box-up", "--json")
    sent = json.loads((home / "flow" / ".bundled").read_text()) if (home / "flow" / ".bundled").exists() else {}
    check(r.returncode == 0 and sent.get("commit") == git("rev-parse", "HEAD", cwd=CHECKOUT)
          and (home / "work" / "card-a" / "status.json").exists(),
          "a commit the repository does not have: the app's copy is sent, the cards kept")
    if r.returncode:
        print(r.stdout[-2000:], r.stderr[-2000:])

    print("== flow machine update on a Linux machine without flow: the app's Set up puts it there")
    fresh = HOSTS / "box-fresh"
    fresh.mkdir(parents=True)
    stub("box-fresh", [{"match": "uname -s", "out": "Linux\n"}])
    r, lines = run(copy("update-4"), "update", "box-fresh", "--json")
    added = [json.loads(f.read_text()) for f in HOME.rglob("machines.json") if "box-fresh" in f.read_text()]
    check(r.returncode == 0 and (fresh / "flow" / "bin" / "flow").exists() and added and "box-fresh" in added[0]["hosts"]
          and json.loads((fresh / ".config" / "flow" / "machine.json").read_text()) == {"browser": "cdp-container"},
          "flow arrives, the machine joins the list, and Linux gets the browser in a container")
    if r.returncode:
        print(r.stdout[-2000:], r.stderr[-2000:])


def stored(config, name, at, chosen):
    """A finished card in config's record store for acme/app, with one decision about invites."""
    write(Path(config) / "repos" / "app" / "repo.json", json.dumps({"remote": "acme/app"}))
    write(Path(config) / "repos" / "app" / "record" / "cards" / ("%s.json" % name), json.dumps({
        "card": name, "kind": "build", "title": name.replace("-", " "), "repo": "acme/app", "saved": at,
        "record": {"behaviours": [], "evidence": [], "summary": {"decisions": 1}, "decisions": [
            {"id": "D1", "uid": "%s/D1" % name, "question": "Do invites expire?", "chosen": chosen, "why": "safer",
             "status": "current", "at": at}]}}))


def record_test():
    print("== flow record: the other machines' records too, a card there named <host>:<card>")
    machines = HOME / ".local" / "state" / "flow" / "machines.json"
    # The earlier suites' machines (added, synced, or in machine.json) set aside, so only this suite's are known.
    kept = {}
    for f in (machines, HOME / ".config" / "flow" / ".sync" / "hosts.json", HOME / ".config" / "flow" / "machine.json"):
        if f.exists():
            kept[f] = f.read_text()
            f.unlink()
    stored(HOME / ".config" / "flow", "invites-here", "2026-12-10T09:00:00", "after a week")
    host("box-r")
    stored(HOSTS / "box-r" / ".config" / "flow", "invites-there", "2026-12-11T09:00:00", "after a day")
    # A machine that never answers until the suite lets it go (a release file, not a sleep, so a busy Mac can give
    # box-r a long wait without box-slow ever making it), and one that does not resolve.
    release = HOSTS / "box-slow.release"
    if release.exists():
        release.unlink()
    host("box-slow", [{"match": "home call", "run": "while [ ! -e %s ]; do sleep 0.2; done" % release}])
    wait = 30
    alone = flow("record", "--json", "invites")
    try:
        flow("home", "start", "--json", home=HOSTS / "box-r")
        write(machines, json.dumps({"hosts": ["box-r", "box-slow", "nowhere"]}))
        os.environ["FLOW_RECORD_WAIT"] = str(wait)
        started = time.time()
        r = flow("record", "--json", "invites")
        took = time.time() - started
        out = json.loads(r.stdout) if r.returncode == 0 else {}
        check([(h["card"], h["entity"]["uid"]) for h in out.get("hits") or []]
              == [("box-r:invites-there", "box-r:invites-there/D1"), ("invites-here", "invites-here/D1")],
              "a search finds the cards on every machine, newest first, one elsewhere as <host>:<card> (%r)"
              % [(h["card"], h["entity"].get("uid")) for h in out.get("hits") or []] if out else r.stderr[-300:])
        check(sorted(c["card"] for c in out.get("cards") or []) == ["box-r:invites-there", "invites-here"],
              "its cards list both")
        missed = {m["machine"]: m["error"] for m in out.get("unreachable") or []}
        check(missed.get("box-slow") == "did not answer in %d s" % wait and "Could not resolve hostname nowhere"
              in (missed.get("nowhere") or "") and "box-r" not in missed and took < wait + 20,
              "the machines that did not answer are named with why, the slow one once the wait is up (%r, %.0f s)"
              % (missed, took))
        r = flow("record", "invites")
        check("card: invites there, on box-r, 2026-12-11" in r.stdout and "card: invites here, 2026-12-10" in r.stdout
              and "box-slow's record is left out: did not answer in %d s." % wait in r.stdout
              and "nowhere's record is left out: ssh: Could not resolve hostname nowhere" in r.stdout,
              "the plain answer says where each card is and which machines are left out:\n" + r.stdout[-600:])
        r = flow("record", "--recent", "--json")
        out = json.loads(r.stdout) if r.returncode == 0 else {}
        check([(i["card"], i["uid"]) for i in out.get("items") or []]
              == [("box-r:invites-there", "box-r:invites-there/D1"), ("invites-here", "invites-here/D1")]
              and {m["machine"] for m in out.get("unreachable") or []} == {"box-slow", "nowhere"},
              "--recent merges the machines' feeds, newest first (%r)" % (out.get("items") or r.stderr[-300:]))
        del os.environ["FLOW_RECORD_WAIT"]
        before = len(ssh_log())
        here = flow("record", "--json", "--here", "invites")
        check(here.stdout == alone.stdout and len(ssh_log()) == before, "--here searches only this machine")
        machines.unlink()
        check(flow("record", "--json", "invites").stdout == alone.stdout and len(ssh_log()) == before,
              "with no other machine, flow record is as it was")
    finally:
        write(release, "")
        os.environ.pop("FLOW_RECORD_WAIT", None)
        if machines.exists():
            machines.unlink()
        for f, text in kept.items():
            write(f, text)
        flow("home", "stop", home=HOSTS / "box-r")


def plan_test():
    print("== update_plan: whether flow home updates a machine's Flow now, and to what")
    ours, older, newer = "c2" * 20, "c1" * 20, "c3" * 20
    here = {"commit": ours, "bundled": True, "app_version": "0.5.8", "api": flowops.API_LEVEL}

    def box(commit=older, app_version=None, reachable=True, running=(), problem=None, checked="2026-12-22T10:00:00Z"):
        cap = {"running": [{"task": t, "stage": "build", "command": "run", "heavy": False} for t in running]}
        return {"id": "build-box", "host": "build-box", "name": "build-box", "this": False, "reachable": reachable,
                "flow": {"commit": commit, "bundled": bool(app_version), "app_version": app_version,
                         "api": flowops.API_LEVEL} if reachable and problem is None else None,
                "flow_problem": problem, "capacity": cap if reachable and problem is None else None, "checked": checked}
    now = 1797933600 + 30  # 30 s after the entries above were read
    plan = lambda m, last=None, at=now, mine=here: fm.update_plan(mine, m, last, at)  # noqa: E731
    state = lambda m, last=None, at=now, mine=here: (plan(m, last, at, mine) or {}).get("state")  # noqa: E731
    found = lambda **f: dict({"at": now - 5, "here": ours, "there": older}, **f)  # noqa: E731

    check(plan(box(commit=ours)) == {"state": "current", "to": "0.5.8", "go": False}, "the same Flow is up to date")
    check(plan(box(app_version="0.5.7")) == {"state": "due", "to": "0.5.8", "go": True},
          "a copy from an older app is updated now, to this app's version")
    check(state(box(commit=newer, app_version="0.5.10")) == "newer" and not plan(box(app_version="0.5.10"))["go"],
          "one from a newer app (0.5.10 after 0.5.8, by number, not by text) is left as it is")
    check(plan(box())["go"], "a clone at another commit is updated (its git says first whether it is older)")
    check(state(box(), found(relation="ahead")) == "newer" and state(box(), found(relation="diverged")) == "other"
          and state(box(), found(relation="unknown")) == "other" and not plan(box(), found(relation="ahead"))["go"],
          "once its git said it is newer, or neither, it is left as it is: never taken back")
    check(state(box(), found(relation="ahead", here="c9" * 20)) is not None and plan(box(), found(relation="ahead",
          here="c9" * 20))["go"], "what was found against another Flow of this computer's is asked again")
    check(plan(box(running=["card-a", "card-a", "card-b"]), found(relation="behind"))
          == {"state": "waiting", "to": "0.5.8", "go": False, "cards": 2},
          "an older one with cards running waits for them: never updated under a card")
    check(plan(box(), found(relation="behind", running=["card-a"]))["go"],
          "and is updated once its report says nothing runs there")
    check(plan(box(running=["card-a"]))["go"], "cards running on a clone not known to be older: its git is asked "
          "(the update then stops for the cards)")
    check(state(box(reachable=False)) is None and state(box(reachable=False), found(relation="behind")) == "away"
          and not plan(box(reachable=False), found(relation="behind"))["go"],
          "one not reached: nothing to say, unless it was waiting for this Flow, which is tried again at the next check")
    check(plan(box(problem="missing")) == {"state": "due", "to": "0.5.8", "go": True}
          and state(box(problem="failed")) is None, "Flow put on one without it; one whose Flow fails is Set up's")
    check(state(box(), found(error="ssh: connect", reason="unreachable", at=now - 10)) == "away"
          and plan(box(), found(error="ssh: connect", reason="unreachable", at=now - 70))["go"],
          "a try that could not reach it says so, and goes again at about the next check")
    check(state(box(), found(error="could not put", at=now - 120)) == "failed"
          and plan(box(), found(error="could not put", at=now - 700))["go"],
          "a try that failed otherwise says so, and goes again a while later")
    check(state(box(), found(relation="behind", updated=True)) == "current"
          and plan(box(checked="2026-12-22T10:00:40Z"), found(relation="behind", updated=True, at=now - 5))["go"],
          "what was read of it before its update ended is not taken for its Flow now; what was read after is")
    checkout = {"commit": ours, "bundled": False, "api": flowops.API_LEVEL}
    check(state(box(), mine=checkout) == "other" and state(box(commit=ours), mine=checkout) == "current"
          and not plan(box(), mine=checkout)["go"] and plan(box(problem="missing"), mine=checkout)["go"],
          "a checkout here changes no machine's Flow by itself (its machines follow their branch): Update now is the "
          "person's; one with no Flow yet is still given it")
    check(fm.update_plan(here, dict(box(), this=True)) is None, "this machine is not updated by itself")
    check(fm.compare_versions("0.5.10", "0.5.8") == 1 and fm.compare_versions("0.5", "0.5.0") == 0
          and fm.compare_versions("dev", "0.5.8") is None and fm.relation(here, {"commit": older, "ancestry": "behind"})
          == "behind" and fm.relation(here, {"commit": older}) is None and fm.flow_label({"commit": ours}) == "c2c2c2c",
          "versions compare by number, a clone by its history, and a Flow is named by its app version or commit")

    print("== Updates: one update per machine at a time, followed by whoever asks, and a card waits for it")
    go, calls, ended = threading.Event(), [], []

    def start(host, flags):
        calls.append((host, list(flags)))
        go.wait(30)
        yield {"type": "flow", "event": "machine_step", "step": 1, "id": "update", "host": host}
        yield {"type": "flow", "event": "machine_updated", "host": host, "ok": True, "commit": ours,
               "relation": "behind", "there": older}
        yield {"type": "flow", "event": "exit", "code": 0}
    u = fm.Updates(start, lambda h, end: ended.append((h, end.get("ok"))))
    data = {"machines": [{"id": "local", "this": True, "flow": here}, box(checked=fm.now())]}
    shown = u.shown(data)
    check(shown["machines"][1]["update"] == {"state": "checking", "to": "0.5.8"} and calls == [("build-box", ["--auto"])]
          and "update" not in data["machines"][1], "a read finds it due and starts its update, Flow's own (--auto)")
    u.shown(data)
    joined = u.run("build-box")
    check(len(calls) == 1 and joined is u.busy("build-box"), "asked again while it runs, it is the same run")
    made = []

    def card():
        with u.card_start("build-box"):
            made.append(calls[:])
    t = threading.Thread(target=card)
    t.start()
    time.sleep(0.3)
    check(not made, "a card for that machine waits for its update")
    go.set()
    t.join(10)
    lines = list(joined.follow())
    check(made == [[("build-box", ["--auto"])]] and ended == [("build-box", True)]
          and [l["event"] for l in lines] == ["machine_step", "machine_updated", "exit"],
          "then it is made, and whoever followed the run saw it from its start to its end")
    check(u.shown(data)["machines"][1]["update"]["state"] == "current" and len(calls) == 1,
          "what was read before the update ended is taken as updated, not as due again")
    with u.card_start("build-box"):
        # Since put back on an older app's copy (another commit than the one just updated from).
        again = u.shown({"machines": data["machines"][:1] + [box(commit="c0" * 20, checked=fm.now(),
                                                                  app_version="0.5.1")]})
    check(again["machines"][1]["update"] == {"state": "waiting", "to": "0.5.8", "cards": 1} and len(calls) == 1,
          "while a card is being made there, Flow's own update waits for it as for a running card")

    print("== A card waiting for an update says so, and Cancel takes it back before anything is made")
    hold = threading.Event()

    def held(host, flags):
        hold.wait(30)
        yield {"type": "flow", "event": "machine_updated", "host": host, "ok": True, "commit": ours}
    u = fm.Updates(held)
    for wanted in ("cancel", "go"):
        hold.clear()
        run, told, stop, out = u.run("build-box", force=True), [], threading.Event(), []

        def waiting_card():
            try:
                with u.card_start("build-box", told.append, stop.is_set):
                    out.append("made")
            except fm.StartCancelled:
                out.append("cancelled")
        t = threading.Thread(target=waiting_card)
        t.start()
        time.sleep(0.3)
        check(told == [run] and not out, "it hears of the run it waits for, once, before anything is made (%s)" % wanted)
        if wanted == "cancel":
            stop.set()
            t.join(5)
            check(out == ["cancelled"] and not u._starting, "Cancel while it waits takes it back: nothing is made there, "
                  "and no update is held off for it")
        hold.set()
        t.join(5)
        run.wait(5)
        if wanted == "go":
            check(out == ["made"] and told == [run] and not u._starting, "not cancelled, it is made once the update ends")


def watch_test():
    print("== flow home reads the machines again on its own while one of them is still to be updated")
    import flowapi
    ours, older = "c2" * 20, "c1" * 20
    here = {"commit": ours, "bundled": True, "app_version": "0.5.8", "api": flowops.API_LEVEL}
    running, there, reads, updated = ["card-a"], {"commit": older, "app_version": "0.5.7"}, [], []

    def box(**over):
        return dict({"id": "build-box", "host": "build-box", "name": "build-box", "this": False, "reachable": True,
                     "flow": dict({"bundled": True, "api": flowops.API_LEVEL}, **there), "checked": fm.now(),
                     "capacity": {"running": [{"task": t, "stage": "build", "command": "run", "heavy": False}
                                              for t in running]}}, **over)

    def until(cond, seconds=10):
        deadline = time.time() + seconds
        while time.time() < deadline and not cond():
            time.sleep(0.05)
        return bool(cond())

    def service(start):
        """flow home's API with the registry it reads (`flow machines --json`) and the updates it starts stood in."""
        work = Path(tempfile.mkdtemp(dir=str(TMP), prefix="watch-"))
        api = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], work, "token", "test")

        def registry(args, cwd, task=None, timeout=120):
            reads.append(list(args))
            return {"machines": [{"id": "local", "this": True, "flow": here}, box()]}
        api.flow_json = registry
        api._updates = fm.Updates(start, api.machine_updated)
        return api

    def start(host, flags):
        updated.append((host, list(flags), list(running)))
        there.update(commit=ours, app_version="0.5.8")
        yield {"type": "flow", "event": "machine_updated", "host": host, "ok": True, "commit": ours,
               "relation": "behind", "there": older}
    saved = flowapi.MACHINES_CHECK
    flowapi.MACHINES_CHECK = 0.2
    try:
        api = service(start)
        first = {m["id"]: m.get("update") for m in api.machines(fresh=True)["machines"]}
        check(first["build-box"] == {"state": "waiting", "to": "0.5.8", "cards": 1} and not updated
              and api._updates.pending() == ["build-box"],
              "a machine behind this Flow with a card running there waits for it (%r)" % first)
        seen = len(reads)
        time.sleep(1)
        check(len(reads) > seen and not updated, "with no one reading the machines (the app closed), the service "
              "reads them again on its own, and never updates a machine under a running card (%d reads)"
              % (len(reads) - seen))
        running.clear()
        check(until(lambda: updated) and updated == [("build-box", ["--auto"], [])],
              "once the card is done, the next read of its own updates it, with Flow's own update, which only ever "
              "puts a newer Flow there (%r)" % updated)
        check(until(lambda: api._machines_watch is None), "once it is on this Flow nothing waits, and the service "
              "stops reading the machines")
        seen = len(reads)
        time.sleep(0.6)
        check(len(reads) == seen and api._updates.pending() == [], "and reads them no more (%d reads)"
              % (len(reads) - seen))

        print("== the service reads them on its own only while a machine is still to be updated")
        settled = service(lambda host, flags: iter(()))
        for flow_there, state in ((dict(commit=ours, app_version="0.5.8"), "current"),
                                  (dict(commit="c3" * 20, app_version="0.5.10"), "newer")):
            there.clear()
            there.update(flow_there)
            shown = {m["id"]: m.get("update") for m in settled.machines(fresh=True)["machines"]}
            check((shown["build-box"] or {}).get("state") == state and settled._machines_watch is None,
                  "one that is %s leaves the service idle" % state)
        u = fm.Updates(lambda host, flags: iter(()), clock=lambda: 1797933600.0)
        there.update(commit=older, app_version=None)
        u._last["build-box"] = {"at": 1797933600.0 - 5, "here": ours, "there": older, "relation": "behind"}
        u.shown({"machines": [{"id": "local", "this": True, "flow": here}, box(reachable=False, flow=None,
                                                                                 capacity=None)]})
        check(u.pending() == ["build-box"], "one that needs this Flow and isn't reached is looked at again until "
              "it answers")
        u._last["build-box"] = {"at": 1797933600.0 - 5, "here": ours, "there": older, "relation": "behind",
                                "error": "could not put", "reason": None}
        u.shown({"machines": [{"id": "local", "this": True, "flow": here}, box()]})
        check(u.pending() == ["build-box"], "and so is one whose last try failed, until its next try")
    finally:
        flowapi.MACHINES_CHECK = saved
        there.clear()


def autoupdate_test():
    print("== flow home keeps every machine on this computer's Flow")
    origin_head = lambda: git("rev-parse", "HEAD", cwd=CHECKOUT)  # noqa: E731
    git("push", "-q", "origin", "HEAD:main", cwd=CHECKOUT)
    older = origin_head()

    def commit(name):
        write(CHECKOUT / "lib" / ("%s.txt" % name), "%s\n" % name)
        git("add", "-A", cwd=CHECKOUT)
        git("commit", "-q", "-m", name, cwd=CHECKOUT)
        git("push", "-q", "origin", "HEAD:main", cwd=CHECKOUT)
        return origin_head()
    ours = commit("auto-ours")
    app = engine_copy(TMP / "auto-app")
    write(app / ".bundled", json.dumps({"commit": ours, "app_version": "0.3.1", "origin": str(ORIGIN)}))
    newer = commit("auto-newer")
    app_flow = [sys.executable, str(app / "bin" / "flow")]
    # build-box runs Flow where Flow puts it: a clone of the repository in ~/flow, on the older commit.
    box = HOSTS / "box-auto"
    write(box / "bin" / "docker", DOCKER, 0o755)
    write(box / ".config" / "flow" / "machine.json", json.dumps({"home_port": free_port()}))
    git("clone", "-q", str(ORIGIN), str(box / "flow"), cwd=TMP)
    git("checkout", "-q", "--detach", older, cwd=box / "flow")
    os.symlink(str(box / "flow" / "bin" / "flow"), str(box / "bin" / "flow"))
    release = TMP / "auto-release"
    ready = write(TMP / "auto-card.ndjson", "".join(json.dumps(l) + "\n" for l in [
        {"type": "flow", "event": "card_created", "branch": "export", "worktree": "/there/export"},
        {"type": "flow", "event": "card_ready", "task": "export"}]))
    card_call = {"match": "home call POST", "run": "git -C ~/flow rev-parse HEAD > ~/card-saw; cat %s" % ready}
    # Its report: the Flow it really runs, and a load and doctor written here, with the cards running there.
    canned = TMP / "auto-report.json"

    def report(running=()):
        rep = json.loads(capacity_stub("box-auto", in_use=0)["out"].split(fm.SEP)[1])
        rep["running"] = [{"task": t, "stage": "build", "command": "run", "heavy": False} for t in running]
        write(canned, json.dumps(rep))
    report()
    probe = {"match": "capacity --json", "run": "~/bin/flow version --json; echo '%s'; cat %s" % (fm.SEP, canned)}
    stub("box-auto", [card_call, probe])
    # vm-box runs this computer's own files (as a Mac's Linux VM sees them through its shared folder).
    host("box-vm")
    head = lambda: git("rev-parse", "HEAD", cwd=box / "flow")  # noqa: E731
    state_dir = HOME / ".local" / "state" / "flow"
    kept = {}
    for f in (state_dir / "machines.json", CONFIG / ".sync" / "hosts.json", CONFIG / "machine.json"):
        if f.exists():
            kept[f] = f.read_text()
            f.unlink()
    port = free_port()
    write(CONFIG / "machine.json", json.dumps({"home_port": port}))
    write(state_dir / "machines.json", json.dumps({"hosts": ["box-auto", "box-vm", "gone"]}))
    fetched = (CHECKOUT / ".git" / "FETCH_HEAD")
    fetched_before = fetched.stat().st_mtime if fetched.exists() else None
    try:
        r = subprocess.run(app_flow + ["home", "start", "--json"], capture_output=True, text=True, cwd=str(HOME),
                           timeout=120)
        token = json.loads(r.stdout.strip().splitlines()[-1])["token"]
        api = lambda path, method="GET", body=None: api_call("http://127.0.0.1:%d" % port, token, path, method, body)  # noqa: E731

        def until(cond, seconds=120):
            deadline = time.time() + seconds
            while time.time() < deadline:
                if cond():
                    return True
                time.sleep(0.5)
            return False

        def update_of(mid, fresh=False):
            code, out = api("/api/machines%s" % ("?fresh=1" if fresh else ""))
            return {m["id"]: m.get("update") for m in (out or {}).get("machines") or []}.get(mid, "missing")
        check(until(lambda: head() == ours), "as flow home starts, a machine on an older Flow is put on this app's, "
              "with no one asking (%s)" % head()[:7])
        check(until(lambda: (update_of("box-auto", fresh=True) or {}).get("state") == "current", 60),
              "and it then says it is up to date (%r)" % update_of("box-auto"))
        check(update_of("gone") is None, "a machine that is not reached has nothing to say about its Flow")
        check(until(lambda: (update_of("box-vm") or {}).get("state") == "other", 60)
              and git("rev-parse", "HEAD", cwd=CHECKOUT) == newer and not (HOSTS / "box-vm" / "flow").exists()
              and (fetched.stat().st_mtime if fetched.exists() else None) == fetched_before,
              "one whose Flow is not where Flow put it (this computer's own files, as its VM sees them) is left as "
              "it is, and never fetched into (%r)" % update_of("box-vm"))

        sleeper = subprocess.Popen(["sleep", "120"])
        try:
            git("checkout", "-q", "--detach", older, cwd=box / "flow")
            write(box / "work" / "card-a" / "state.json", "{}")
            write(box / "work" / "card-a" / ".lock", "%d build\n" % sleeper.pid)
            report(running=["card-a"])
            time.sleep(1.1)
            check(until(lambda: update_of("box-auto", fresh=True) == {"state": "waiting", "to": "0.3.1", "cards": 1}, 60)
                  and head() == older, "with a card running there, it waits for the card and says so (%r)"
                  % update_of("box-auto"))
        finally:
            sleeper.kill()
            sleeper.wait()
            report()
        check(until(lambda: update_of("box-auto", fresh=True) is not None and head() == ours),
              "once the card is done, the next check updates it (%s)" % head()[:7])

        git("checkout", "-q", "--detach", newer, cwd=box / "flow")
        time.sleep(1.1)
        check(until(lambda: (update_of("box-auto", fresh=True) or {}).get("state") == "newer", 60) and head() == newer,
              "a machine another computer put on a newer Flow is left on it, never taken back (%r)"
              % update_of("box-auto"))
        asked = len([c for c in ssh_log() if c["host"] == "box-auto" and "merge-base" in c["cmd"]])
        update_of("box-auto", fresh=True)
        check(len([c for c in ssh_log() if c["host"] == "box-auto" and "merge-base" in c["cmd"]]) == asked,
              "and is not asked again while it stays on that Flow")

        print("== a card for a machine being updated waits for it, with Cancel, and runs on the new Flow")
        git("checkout", "-q", "--detach", older, cwd=box / "flow")
        calls_before = len(ssh_log())
        stub("box-auto", [card_call, probe, {"match": "git checkout -q --detach", "run": (
            "while [ ! -e %s ]; do sleep 0.2; done; cd ~/flow && git checkout -q --detach %s && ./install.sh | tail -1"
            % (release, ours))}])
        time.sleep(1.1)
        check(until(lambda: (update_of("box-auto", fresh=True) or {}).get("state") == "updating", 60),
              "the update is under way (%r)" % update_of("box-auto"))
        code, out = api("/api/cards", "POST", {"machine": "box-auto", "github": "acme/app", "notes": "Export invoices"})
        q = (out or {}).get("queued") or {}
        check(code == 202 and q.get("state") == "queued" and q.get("on") == "box-auto"
              and q.get("reason") == "box-auto is updating its Flow to 0.3.1",
              "a card started there meanwhile waits in the queue, saying why (%r)" % (out,))
        code, out = api("/api/cards", "POST", {"machine": "box-auto", "github": "acme/app", "notes": "Second one"})
        second = ((out or {}).get("queued") or {}).get("id")
        check(api("/api/queue/%s" % second, "DELETE")[1].get("state") == "cancelled", "and can be cancelled")
        placed = api("/api/placement?repos=acme/app")[1]
        there = {m["id"]: m for m in placed["machines"]}.get("box-auto") or {}
        check(there.get("updating") and not there.get("room") and there.get("reason") == "updating its Flow to 0.3.1",
              "placement gives a machine being updated no room until it ends")
        joined = {}

        def update_now():
            joined["code"], joined["lines"] = api("/api/machines/box-auto/update", "POST", {})
        t = threading.Thread(target=update_now)
        t.start()
        time.sleep(1)
        write(release, "")
        t.join(120)
        check(until(lambda: head() == ours), "the update ends (%s)" % head()[:7])
        check(until(lambda: {c["id"]: c for c in api("/api/queue")[1]["cards"]}.get(q.get("id"), {}).get("state")
                    == "started", 120) and (box / "card-saw").read_text().strip() == ours,
              "the card waiting for it then starts there, on the new Flow")
        cards = {c["id"]: c for c in api("/api/queue")[1]["cards"]}
        check(second not in cards and cards[q["id"]]["machine"] == "box-auto", "the cancelled one never starts")
        done = events(joined.get("lines") or [], "machine_updated")
        checkouts = [c for c in ssh_log()[calls_before:] if c["host"] == "box-auto"
                     and "git checkout -q --detach" in c["cmd"]]
        check(joined.get("code") == 200 and done and done[0]["ok"] and len(checkouts) == 1,
              "Update now while Flow's own update ran followed that one: one update of a machine at a time (%r)"
              % (done or joined))
    finally:
        write(release, "")
        subprocess.run(app_flow + ["home", "stop"], capture_output=True, cwd=str(HOME), timeout=60)
        for f in (state_dir / "machines.json", CONFIG / "machine.json"):
            if f.exists():
                f.unlink()
        for f, text in kept.items():
            write(f, text)


SUITES = [place_test, registry_test, probe_test, remote_home_test, api_test, prepare_test, bundled_add_test, update_test,
          plan_test, watch_test, autoupdate_test, record_test]
try:
    for suite in SUITES:
        if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
            suite()
finally:
    for h in HOSTS.glob("*"):
        if h.is_dir() and (h / ".config").is_dir():
            flow("home", "stop", home=h)
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
