#!/usr/bin/python3
"""A card across two repositories through `flow home`, the way the desktop app drives it (design.md section 20):
python3 tests/multi_live.py [--three | --machine] [--keep DIR] [--engine PATH/bin/flow]

Mirrors Acme's core and CLI: `core` is a server with a stack (tests/fake_stack.py serves its slot), `cli` has no
app of its own and runs against core's slot. One card spans both: New card with both repositories, the first planning
turn, approve, the run (build, reviews with the cross-repository one, the test pass against both apps, the
walkthrough), a decision recorded, and finish, which keeps the record in both repositories' stores. Every call goes
through `flow home call`, as the app's requests do; the agents are tests/fake_agent.py, GitHub is bare repositories on
disk and the stand-in gh. Nothing touches this Mac's own flow, gh or agents.

--three adds `notify`, a third repository with a small stack of its own and a Mailpit mock, and runs two such cards at
once: both runs side by side, then both cards' apps started together (a slot each for core and notify, no address
twice, each CLI pointed at its own card's core). The first card finishes; the second is left with its apps running.

--machine is --three on another machine (design.md section 13): two stand-in machines, `box` with all three
repositories cloned and `box-b` without notify, each a HOME under DIR/hosts reached by a stand-in ssh. Placement must
pick box and say plainly what box-b lacks; both cards are made through this Mac's home with "Runs on" box; their
groups' slots run on box from its own checkouts, none here; finish keeps the record in box's stores, not this Mac's.
`DIR/machine` names the machine for app/tests/live/multi-live.spec.mts, which then checks the app reaches it: the
tile and head say box, the pane's tabs go through box's connection and proxy, and the Record finds the card there.

With --keep DIR the throwaway HOME, work folder and flow home stay up afterwards (the home is stopped otherwise), so
the packaged app can be pointed at them: `env.json` in DIR holds the environment to launch it with. --engine runs
another copy of flow (the one a package carries), so the app's copy finds the home it already runs.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import shlex
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
args = sys.argv[1:]
KEEP = Path(args[args.index("--keep") + 1]).resolve() if "--keep" in args else None
FLOW = Path(args[args.index("--engine") + 1]).resolve() if "--engine" in args else ROOT / "bin" / "flow"
THREE = "--three" in args or "--machine" in args
MACHINE = "--machine" in args
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg, flush=True)
    if not cond:
        failures.append(msg)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def free_base(count=4):
    """A base port with `count` free ports above it, for the stand-in stack's slots."""
    for _ in range(50):
        base = free_port()
        ok = True
        for n in range(1, count + 1):
            s = socket.socket()
            try:
                s.bind(("127.0.0.1", base + n))
            except OSError:
                ok = False
            finally:
                s.close()
        if ok:
            return base
    raise SystemExit("no free ports")


S = KEEP or Path(tempfile.mkdtemp(prefix="flow-multi-live-"))
if KEEP and KEEP.exists():
    shutil.rmtree(str(KEEP))
S.mkdir(parents=True, exist_ok=True)
HOME, BIN, COUNT, STACK, WORK = S / "home", S / "bin", S / "count", S / "stack", S / "work"
GITHUB, SRC = S / "github.com", S / "src"
CONFIG = HOME / ".config" / "flow"
for d in (CONFIG, BIN, COUNT, STACK, WORK, GITHUB, SRC):
    d.mkdir(parents=True, exist_ok=True)
shutil.copy(str(HERE / "fixtures" / "config.json"), str(CONFIG / "config.json"))
(CONFIG / "machine.json").write_text(json.dumps({"home_port": free_port(), "autopilot": True}))
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
(STACK / "delay").write_text("0.02")
for name in ("claude", "codex", "gh", "curl", "pbcopy", "chrome"):
    (BIN / name).write_text('#!/bin/sh\nexec %s %s %s "$@"\n' % (sys.executable, HERE / "fake_agent.py", name))
    os.chmod(str(BIN / name), 0o755)
(BIN / "flow-stack").write_text('#!/bin/sh\nexec %s %s "$@"\n' % (sys.executable, HERE / "fake_stack.py"))
os.chmod(str(BIN / "flow-stack"), 0o755)

ENV = {k: v for k, v in os.environ.items() if not k.startswith(("FLOW_", "FAKE_", "GIT_"))}
ENV.update(HOME=str(HOME), PATH="%s:%s" % (BIN, os.environ["PATH"]), GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1",
           FLOW_NO_NOTIFY="1", FLOW_SETUP="0", FLOW_WORK_DIR=str(WORK), FAKE_COUNTER_DIR=str(COUNT),
           FLOW_CLAUDE_BIN=str(BIN / "claude"), FLOW_CODEX_BIN=str(BIN / "codex"), FLOW_STACK_BIN=str(BIN / "flow-stack"),
           FAKE_STACK_DIR=str(STACK), FAKE_STACK_PORT=str(free_base(10)), FAKE_PLAN_ANSWER="yes", FAKE_REAL_MEDIA="1",
           FAKE_THREADS=str(S / "threads.json"),
           # git reads github.com as the bare repositories on disk.
           GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_0="url.file://%s/.insteadOf" % GITHUB,
           GIT_CONFIG_VALUE_0="https://github.com/", GIT_CONFIG_KEY_1="url.file://%s/.insteadOf" % GITHUB,
           GIT_CONFIG_VALUE_1="git@github.com:")
(S / "threads.json").write_text("[]")
(S / "env.json").write_text(json.dumps(ENV, indent=1) + "\n")


def git(*a, cwd=None):
    r = subprocess.run(["git"] + list(a), cwd=str(cwd) if cwd else None, capture_output=True, text=True, env=ENV)
    if r.returncode:
        raise SystemExit("git %s: %s" % (" ".join(a), r.stderr))
    return r.stdout.strip()


def repository(full, files):
    """github.com/<full> as a bare repository with `files` on main, and a clone of it in src/."""
    bare = GITHUB / (full + ".git")
    seed = S / "seed" / full
    seed.mkdir(parents=True)
    git("init", "-q", "--bare", "-b", "main", str(bare))
    git("init", "-q", "-b", "main", cwd=seed)
    for path, text in files.items():
        (seed / path).parent.mkdir(parents=True, exist_ok=True)
        (seed / path).write_text(text)
    git("add", ".", cwd=seed)
    git("commit", "-qm", "init", cwd=seed)
    git("push", "-q", str(bare), "main", cwd=seed)
    clone = SRC / full.split("/")[1]
    git("clone", "-q", "https://github.com/%s" % full, str(clone))
    return clone


CORE = repository("acme/core", {
    "calc.js": "export function average(xs) {\n  return xs.reduce((a, b) => a + b) / xs.length\n}\n",
    "api/device.py": "def device_code():\n    return {'device_code': 'x', 'interval': 5}\n",
    "docker-compose.dev.yml": "services: {}\n"})
CLI = repository("acme/cli", {"client.py": "def login():\n    pass\n", "README.md": "acme cli\n"})
REPOS = [CORE, CLI]
settings = [("core", {"remote": "acme/core"}),
            ("cli", {"remote": "acme/cli", "stack": {"use": "core", "env": {"ACME_API_URL": "{api}"}}})]
stacks = {"core": {"web_port_base": 9000, "database": {}}}
if THREE:
    # A third repository with a small stack of its own and a mock (Mailpit) standing in for its mail server.
    REPOS.append(repository("acme/notify", {"mailer.py": "def send(to, code):\n    pass\n",
                                                 "docker-compose.dev.yml": "services: {}\n"}))
    settings.append(("notify", {"remote": "acme/notify"}))
    stacks["notify"] = {"web_port_base": 9200, "database": {}, "mocks": [{"name": "mail", "recipe": "mailpit"}]}
    (STACK / "slots").write_text("8")
    (STACK / "mocks.json").write_text(json.dumps([{"name": "mail", "recipe": "mailpit", "url": "http://127.0.0.1:8025",
                                                   "running": True, "stands_for": "the mail server",
                                                   "received": [], "count": 0}]))
NAMES = [n for n, _ in settings]
for name, data in settings:
    (CONFIG / "repos" / name).mkdir(parents=True, exist_ok=True)
    (CONFIG / "repos" / name / "repo.json").write_text(json.dumps(data))
for name, data in stacks.items():
    (CONFIG / "repos" / name / "stack").mkdir(exist_ok=True)
    (CONFIG / "repos" / name / "stack" / "stack.json").write_text(json.dumps(data))


# Where calls go: this Mac's flow home, or (--machine) another machine's, reached directly as the app's SSH forward
# reaches it. Its folders are where the checks look for prompts and the record.
AT = {"env": ENV, "count": COUNT, "config": CONFIG, "name": None}


def flow(*a, stdin=None, timeout=600):
    return subprocess.run([sys.executable, str(FLOW)] + list(a), cwd=str(S), env=AT["env"], input=stdin,
                          capture_output=True, text=True, timeout=timeout)


def call(method, path, body=None, timeout=600):
    """One request to flow home, as the app makes it: the answer, or the stream's lines."""
    r = flow("home", "call", method, path, stdin=json.dumps(body) if body is not None else "", timeout=timeout)
    lines = [json.loads(l) for l in r.stdout.splitlines() if l.strip().startswith(("{", "["))]
    if r.returncode or not lines:
        raise SystemExit("%s %s failed (%s): %s" % (method, path, r.returncode, (r.stderr or r.stdout)[-800:]))
    return lines if len(lines) > 1 or "type" in (lines[0] if isinstance(lines[0], dict) else {}) else lines[0]


def status(task):
    return call("GET", "/api/tasks/%s" % task)


def settle(task, secs=600, pid=None):
    """Waits for the card to stop running (the run, finish), then its status."""
    if pid:
        gone(pid, secs)
    deadline = time.time() + secs
    while time.time() < deadline:
        s = status(task)
        if not s.get("running"):
            return s
        time.sleep(2)
    raise SystemExit("still running after %ds: %s" % (secs, s.get("running")))


def gone(pid, secs):
    """Waits for the flow command an action started (its pid, from the answer) to end. Its lock can appear only once
    it has started, so status alone could read "not running" before it began."""
    deadline = time.time() + secs
    while time.time() < deadline:
        try:
            os.kill(pid, 0)
        except OSError:
            return
        time.sleep(2)
    raise SystemExit("pid %d still running after %ds" % (pid, secs))


def action(task, name):
    """POST /api/tasks/<id>/actions/<name>, without waiting; settle(task, pid=...) waits for it."""
    return call("POST", "/api/tasks/%s/actions/%s" % (task, name), {}).get("pid")


def events(lines, kind):
    return [l for l in lines if isinstance(l, dict) and l.get("event") == kind]


def new_card(description, machine=None):
    """A New card with every repository, planned and approved: made here, or (`machine`) by this Mac's home on that
    machine, as the app's New card with "Runs on" does; the calls after that go to the machine's home."""
    body = {"repos": [{"repo": str(r)} for r in REPOS], "description": description}
    if machine:
        use(HERE_MAC)
    lines = call("POST", "/api/cards", dict(body, machine=machine) if machine else body)
    if machine:
        placed = events(lines, "placed")
        check(placed and placed[0]["machine"] == machine and all(
                  l.get("machine") == machine for l in events(lines, "card_created") + events(lines, "card_ready")),
              "the card is made on %s, and its lines come back saying so" % machine)
        use(MACHINES[machine])
    ready = events(lines, "card_ready")
    task = ready[0]["task"] if ready else None
    check(task and [r["name"] for r in events(lines, "card_created")[0].get("repos") or []] == NAMES,
          "the card spans %s (%s)" % (", ".join(NAMES), task))
    if not task:
        raise SystemExit(json.dumps(lines)[-1500:])
    s = settle(task)
    check([r["name"] for r in s.get("repos") or []] == NAMES, "its status lists every repository")
    settle(task, pid=action(task, "approve"))
    return task


def side_repo(side):
    name = side.split(":")[0] if side.count(":") > 1 else ""
    return name if name in NAMES else NAMES[0]


def check_run(task, s):
    """What a run leaves on a card across the repositories: the test pass heard about every app, each scenario names
    its apps, the seams cover every pair of repositories, the evidence names the apps, the walkthrough has every
    repository's files."""
    stages = {x["name"]: x.get("status") for x in s.get("stages") or []}
    check(stages.get("test") == "done" and stages.get("review-cross-repo") == "done",
          "the run reaches the test pass (phase %s; %s)" % (s.get("phase"), stages))
    scen = (s.get("test") or {}).get("scenarios") or []
    check(scen and all(x.get("apps") for x in scen) and set(NAMES) == set(scen[0]["apps"]),
          "each test scenario says which apps it exercised (%r)" % [(x.get("id"), x.get("apps")) for x in scen])
    seams = s.get("seams") or []
    pairs = {frozenset((side_repo(x["sides"][0]), side_repo(x["sides"][1]))) for x in seams if len(x["sides"]) == 2}
    want = {frozenset((a, b)) for i, a in enumerate(NAMES) for b in NAMES[i + 1:]}
    check(want <= pairs and any(not x["ok"] for x in seams), "the seams cover every pair of repositories (%r)"
          % sorted(sorted(p) for p in pairs))
    ev = [e for e in (s.get("record") or {}).get("evidence") or [] if e.get("kind") == "test"]
    check(ev and all(e.get("apps") for e in ev), "the record's test evidence names the apps (%r)"
          % [(e["id"], e.get("apps")) for e in ev])
    files = (call("GET", "/api/tasks/%s/walkthrough" % task).get("data") or {}).get("files") or []
    check(all(any(f.startswith(n + ":") for f in files) for n in NAMES[1:]),
          "the walkthrough's files include every linked repository's (%r)" % files)


def finish(task):
    d = call("POST", "/api/decisions", {"task": task, "question": "Which side polls?", "chosen": "the CLI polls",
                                        "options": ["the CLI polls", "the server pushes"],
                                        "why": "the CLI already has a loop", "about": []})
    check(isinstance(d, dict) and d.get("id"), "a decision is recorded (%s)" % d.get("id"))
    # Decide the findings that hold finish back, as the card's "Decide the findings" does.
    held = [i["key"] for x in status(task).get("needs_you") or [] if x.get("code") == "high_findings"
            for i in x.get("items") or []]
    if held:
        call("POST", "/api/tasks/%s/decisions" % task,
             {"batch": [{"key": k, "decision": "drop", "note": "the stand-in's finding"} for k in held]})
    s = settle(task, 900, action(task, "finish"))
    check(s.get("phase") == "finished" and (s.get("pr") or {}).get("url"),
          "finish opens the PR (phase %s, pr %s, %r)" % (s.get("phase"), (s.get("pr") or {}).get("url"),
                                                        s.get("needs_you")))
    prs = [(r["name"], (r.get("pr") or {}).get("number"), ((r.get("pr") or {}).get("details") or {}).get("body") or "")
           for r in status(task).get("repos") or []]
    check(len({n for _, n, _ in prs if n}) == len(NAMES) and all(b.strip() for _, _, b in prs),
          "each repository has a PR of its own, with its own number and description (%r)"
          % [(name, n, b[:40]) for name, n, b in prs])
    prompt = (AT["count"] / "finish-last-prompt").read_text() if (AT["count"] / "finish-last-prompt").exists() else ""
    check("This card spans several repositories" in prompt, "finish's retest hears about every app too")
    ev = [e for e in (s.get("record") or {}).get("evidence") or [] if e.get("kind") == "test"]
    check(ev and all(e.get("apps") for e in ev), "after finish the test evidence still names the apps (%r)"
          % [(e["id"], e.get("apps")) for e in ev])
    kept = sorted(p.parts[-4] for p in AT["config"].glob("repos/*/record/cards/%s.json" % task))
    check(kept == sorted(NAMES), "finish keeps the record in every repository's store (%r)" % kept)
    for name in NAMES:
        found = next((c for c in call("GET", "/api/record?repo=acme/%s" % name)["cards"] if c["card"] == task),
                     None)
        check(found and [x["name"] for x in found.get("repos") or []] == NAMES,
              "the Record of acme/%s has the card, with every repository" % name)


HOSTS = S / "hosts"
SSH = r'''#!/usr/bin/env python3
"""A stand-in ssh: runs the command in hosts/<host> as its HOME, with a plain environment, as sshd would; a
control command (-O) answers at once. A host without a folder does not resolve. The app's shared connection and its
forwards (-N, -O) go to $FAKE_SSH_FORWARDS (app/tests/helpers/fake-ssh), whose machine is this Mac, where the
machines' ports really are."""
import os, sys
WITH_ARG = set("bcDEeFIiJLlmOoPpQRSWw")
forwards = os.environ.get("FAKE_SSH_FORWARDS")
if forwards and ("-N" in sys.argv or "-O" in sys.argv):
    os.execv(forwards, [forwards] + sys.argv[1:])
args, i, control = sys.argv[1:], 0, False
while i < len(args) and args[i].startswith("-"):
    if len(args[i]) == 2 and args[i][1] in WITH_ARG:
        control = control or args[i] == "-O"
        i += 2
    else:
        i += 1
host, cmd = args[i], " ".join(args[i + 1:])
home = os.path.join(os.environ["FAKE_SSH_HOSTS"], host)
if not os.path.isdir(home):
    sys.stderr.write("ssh: Could not resolve hostname %s: nodename nor servname provided, or not known\n" % host)
    sys.exit(255)
if control:
    sys.exit(0)
env = {"HOME": home, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "USER": os.environ.get("USER", "u"), "LANG": "C.UTF-8",
       "TMPDIR": os.environ.get("TMPDIR", "/tmp")}
os.chdir(home)
os.execve("/bin/sh", ["/bin/sh", "-c", cmd], env)
'''
MACHINES = {}


def machine(name, skip=()):
    """Another machine: hosts/<name> as its HOME, with flow's private folder (the same repository settings and stack
    profiles, each profile's main checkout in ~/src), a clone of each repository but `skip`, its own work folder,
    stand-in stack and agents' counters, and ~/bin/flow running this engine with that environment, as `flow machine
    add` leaves a machine. The stand-in ssh reaches it."""
    home = HOSTS / name
    cfg, work, count, stack = home / ".config" / "flow", home / "work", home / "count", home / "stack"
    for d in (cfg, work, count, stack, home / "bin", home / "src"):
        d.mkdir(parents=True, exist_ok=True)
    shutil.copy(str(CONFIG / "config.json"), str(cfg / "config.json"))
    (cfg / "machine.json").write_text(json.dumps({"home_port": free_port(), "autopilot": True}))
    shutil.copy(str(HOME / ".gitconfig"), str(home / ".gitconfig"))
    for f in ("delay", "slots", "mocks.json"):
        if (STACK / f).exists():
            shutil.copy(str(STACK / f), str(stack / f))
    for repo_name, data in settings:
        (cfg / "repos" / repo_name).mkdir(parents=True, exist_ok=True)
        (cfg / "repos" / repo_name / "repo.json").write_text(json.dumps(data))
    for repo_name, data in stacks.items():
        (cfg / "repos" / repo_name / "stack").mkdir(exist_ok=True)
        (cfg / "repos" / repo_name / "stack" / "stack.json").write_text(
            json.dumps(dict(data, main_checkout="~/src/%s" % repo_name)))
        # Its stack data, as `flow sync push <machine> --data` leaves it.
        (home / ".local" / "state" / "flow" / "stack" / repo_name).mkdir(parents=True, exist_ok=True)
        (home / ".local" / "state" / "flow" / "stack" / repo_name / "baseline-created").write_text("2026-12-12T09:00:00Z\n")
    env = dict(ENV, HOME=str(home), FLOW_WORK_DIR=str(work), FAKE_COUNTER_DIR=str(count), FAKE_STACK_DIR=str(stack),
               FAKE_STACK_PORT=str(free_base(10)))
    for repo_name in NAMES:
        if repo_name not in skip:
            git("clone", "-q", "https://github.com/acme/%s" % repo_name, str(home / "src" / repo_name))
    # `flow capacity` answers as this machine, by its name, without the doctor, and with room: the stand-in machine's
    # sign-ins, Docker and CPUs are this Mac's, which other work may be loading, not the machine's.
    capacity = ("import json, subprocess, sys; d = json.loads(subprocess.run(sys.argv[1:], capture_output=True, "
                "text=True).stdout); d['host'] = %r; d['headroom'] = max(d.get('headroom') or 0, 50); "
                "print(json.dumps(d))" % name)
    (home / "bin" / "flow").write_text("#!/bin/sh\n%sif [ \"$1\" = capacity ]; then exec %s -c %s %s %s capacity --json "
                                       "--no-doctor; fi\nexec %s %s \"$@\"\n" % (
        "".join("export %s=%s\n" % (k, shlex.quote(v)) for k, v in sorted(env.items())), sys.executable,
        shlex.quote(capacity), sys.executable, FLOW, sys.executable, FLOW))
    os.chmod(str(home / "bin" / "flow"), 0o755)
    MACHINES[name] = {"env": env, "count": count, "config": cfg, "name": name, "stack": stack}
    return MACHINES[name]


def use(where):
    AT.update(where)


def apps(task):
    return {a["repo"]: a for a in call("GET", "/api/tasks/%s/app" % task).get("apps") or []}


(S / "repos").write_text("".join(n + "\n" for n in NAMES))
HERE_MAC = dict(AT)
if MACHINE:
    # Two machines: box has every repository, box-b lacks notify. This Mac's home knows them (`flow machine add`
    # remembers a host in machines.json) and reaches them through the stand-in ssh.
    (BIN / "ssh").write_text(SSH)
    os.chmod(str(BIN / "ssh"), 0o755)
    ENV["FAKE_SSH_HOSTS"] = str(HOSTS)
    ENV["FAKE_SSH_FORWARDS"] = str(ROOT / "app" / "tests" / "helpers" / "fake-ssh" / "ssh")
    machine("box")
    machine("box-b", skip=("notify",))
    state = HOME / ".local" / "state" / "flow"
    state.mkdir(parents=True, exist_ok=True)
    (state / "machines.json").write_text(json.dumps({"hosts": ["box", "box-b"]}))
    (S / "env.json").write_text(json.dumps(ENV, indent=1) + "\n")
    (S / "machine").write_text("box\n")
    (S / "box-env.json").write_text(json.dumps(MACHINES["box"]["env"], indent=1) + "\n")
try:
    r = flow("home", "start", "--json")
    check(r.returncode == 0, "flow home starts (%s)" % (r.stdout.strip()[-200:] or r.stderr.strip()[-300:]))

    if MACHINE:
        print("== placement: the card prefers where every repository is")
        full = ",".join("acme/%s" % n for n in NAMES)
        p = call("GET", "/api/placement?repos=%s&fresh=1" % full)
        by = {m["id"]: m for m in p.get("machines") or []}
        check(by.get("box", {}).get("eligible") and by.get("box-b", {}).get("eligible")
              and by["box"].get("follow", {}).get("clone") == [],
              "box, which has all three, can run it; so can box-b, which would clone what it lacks (%r)"
              % {k: (v.get("eligible"), v.get("why_not"), v.get("reason")) for k, v in by.items()})
        check(by.get("box-b", {}).get("follow", {}).get("clone") == ["notify"],
              "box-b names the repository it would clone (%r)" % by.get("box-b", {}).get("follow"))
        # This Mac's own doctor fails here (no sign-ins); box and box-b have the same room, and box needs no clone.
        check(p.get("choice") == "box", "placement picks box over a machine that lacks one of them (%s: %s)"
              % (p.get("choice"), p.get("reason")))

    print("== New card with %s, planned and approved%s" % (" and ".join(NAMES), " on box" if MACHINE else ""))
    task = new_card("Sign in from the CLI with a device code", "box" if MACHINE else None)
    tasks = [task] + ([new_card("Email the CLI's sign-in code", "box" if MACHINE else None)] if THREE else [])
    print("== run%s" % (" both cards at once" if len(tasks) > 1 else ""))
    pids = {t: action(t, "run") for t in tasks}
    done = {t: settle(t, 1500, pids[t]) for t in tasks}
    prompt = (AT["count"] / "test-last-prompt").read_text() if (AT["count"] / "test-last-prompt").exists() else ""
    check("This card spans several repositories" in prompt and "core (this card's own)" in prompt
          and all("%s, " % n in prompt for n in NAMES[1:]), "the test pass hears about every app")
    check("app-env-cli.env" in prompt and "set -a" in prompt,
          "the test pass points the CLI at its env file, app-env-cli.env")
    check("its app is" not in prompt and "is not running" not in prompt,
          "every app is running when the test pass starts, not only the card's own (%r)"
          % [l for l in prompt.splitlines() if "its app is" in l or "not running" in l])
    for t in tasks:
        check_run(t, done[t])
    if THREE:
        print("== both cards' apps at once: a slot each, no port twice")
        threads = [threading.Thread(target=call, args=("POST", "/api/tasks/%s/app" % t, {"action": "start"}))
                   for t in tasks]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        seen = {}
        for t in tasks:
            deadline = time.time() + 300
            while time.time() < deadline:
                seen[t] = apps(t)
                if all(v.get("state") not in ("starting", "stopping") for v in seen[t].values()
                       if v.get("role") == "app") and any(v.get("state") == "running" for v in seen[t].values()):
                    break
                time.sleep(2)
        for t in tasks:
            a = seen[t]
            check(a.get("core", {}).get("state") == "running" and a.get("notify", {}).get("state") == "running"
                  and a.get("cli", {}).get("role") == "uses" and a["cli"].get("uses") == ["core"],
                  "%s: core and notify run in slots of their own, the CLI against core (%r)"
                  % (t, {k: (v.get("role"), v.get("state"), v.get("slot")) for k, v in a.items()}))
        slots = [(v.get("slot"), v.get("url")) for a in seen.values() for v in a.values() if v.get("role") == "app"]
        check(len(slots) == 4 and len({x[0] for x in slots}) == 4 and len({x[1] for x in slots}) == 4,
              "four apps, four slots, four addresses (%r)" % slots)
        envs = [Path(a["cli"]["env_file"]).read_text() for a in seen.values() if a.get("cli", {}).get("env_file")]
        check(len(envs) == 2 and envs[0] != envs[1], "each card's CLI points at its own card's core")
        mocks = call("GET", "/api/tasks/%s/app/mocks" % tasks[1])
        check(any(m.get("repo") == "notify" and m.get("recipe") == "mailpit" for m in mocks.get("mocks") or []),
              "the second card's notify slot has its mail mock (%r)" % mocks)
        (S / "task-running").write_text(tasks[1] + "\n")
        if MACHINE:
            there = [v["worktree"] for v in json.loads((MACHINES["box"]["stack"] / "slots.json").read_text()).values()
                     if v]
            check(sorted((Path(w).parent.name, Path(w).name) for w in there)
                  == sorted(("%s-worktrees" % n, t) for t in tasks for n in ("core", "notify"))
                  and all(w.startswith(str(HOSTS / "box") + "/") for w in there),
                  "the groups' slots run on box, from its own checkouts (%r)" % there)
            mine = STACK / "slots.json"
            check(not mine.exists() or not any(json.loads(mine.read_text()).values()), "none of them on this Mac")

    print("== a decision, then finish")
    finish(task)
    if MACHINE:
        check(not list(CONFIG.glob("repos/*/record/cards/%s.json" % task)),
              "the record is kept on box, where the card ran, not on this Mac")
    (S / "task").write_text(task + "\n")
finally:
    if not KEEP:
        for where in [HERE_MAC] + list(MACHINES.values()):
            use(where)
            flow("home", "stop")
            try:
                for row in json.loads((Path(where["env"]["FAKE_STACK_DIR"]) / "slots.json").read_text()).values():
                    os.killpg(row["pid"], 15)
            except (OSError, ValueError, KeyError):
                pass
        stack = STACK / "slots.json"
        try:
            for row in json.loads(stack.read_text()).values():
                os.killpg(row["pid"], 15)
        except (OSError, ValueError, KeyError):
            pass
        shutil.rmtree(str(S), ignore_errors=True)
    else:
        print("kept %s (flow home still runs; env.json has its environment)" % S)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
