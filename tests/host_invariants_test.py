#!/usr/bin/python3
"""Tests that the CLI and the hosts it runs on keep working as they always have, whatever the desktop app adds:
python3 tests/host_invariants_test.py

On a copy of the engine (the files git tracks, as they are now, without app/) and a fresh HOME with no app on the Mac:
- install.sh makes exactly the links it always made (~/bin/flow and one link per skill in ~/.claude/skills and
  ~/.codex/skills, nothing else), again on a rerun, and the same as main's install.sh makes;
- nothing on the CLI path needs Node: with no node, npm, npx or electron on PATH, `flow doctor`, `flow status`,
  `flow stack ls` and `flow home` run (doctor reports npx missing; nothing crashes), and bin/ and lib/ never call
  Electron or reach into app/'s node_modules or builds (a repository's own pinned formatter, through npm, is no app);
- bin/flow, install.sh and any script in what it links stay executable in git (mode 100755);
- the app's build output stays out of git (out/, release/, .e2e/, node_modules/, build/engine/).
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-host-tests-")))
COPY = TMP / "flow"
SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
NODE_TOOLS = ("node", "npm", "npx", "electron")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=ROOT, env=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd), capture_output=True, text=True, env=env)


def copy_engine():
    """The engine as it is now: every file git tracks outside app/ (the whole folder when this is not a checkout)."""
    listed = git("ls-files", "-z")
    files = [f for f in listed.stdout.split("\0") if f and not f.startswith("app/")] if listed.returncode == 0 else None
    if files is None:
        shutil.copytree(str(ROOT), str(COPY), ignore=shutil.ignore_patterns("app", ".git", "__pycache__"))
        return
    for f in files:
        src = ROOT / f
        if src.is_file():
            (COPY / f).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(src), str(COPY / f))


def fresh_home(name):
    home = TMP / name
    home.mkdir()
    (home / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
    return home


def env_for(home):
    """A clean environment: only the system's own tools and ~/bin on PATH, so no Node a developer has installed."""
    return {"HOME": str(home), "PATH": "%s:%s" % (home / "bin", SYSTEM_PATH), "TMPDIR": str(TMP), "LANG": "en_US.UTF-8",
            "GIT_CONFIG_NOSYSTEM": "1"}


def listing(home):
    """Everything under HOME but .gitconfig: each path, and where a link points (relative to the engine copy)."""
    out = []
    for d, dirs, files in os.walk(str(home)):
        for n in sorted(dirs + files):
            p = Path(d) / n
            rel = str(p.relative_to(home))
            if rel == ".gitconfig":
                continue
            out.append((rel, os.readlink(str(p)).replace(str(COPY), "<flow>") if p.is_symlink() else None))
        dirs[:] = [x for x in dirs if not (Path(d) / x).is_symlink()]
    return sorted(out)


def run(argv, home, cwd, timeout=180):
    return subprocess.run(argv, cwd=str(cwd), env=env_for(home), capture_output=True, text=True, timeout=timeout)


def install_test():
    print("== install.sh makes the links it always made")
    home = fresh_home("home-install")
    r = run(["sh", str(COPY / "install.sh")], home, TMP)
    skills = sorted(p.name for p in (COPY / "skills").iterdir() if p.is_dir())
    want = sorted([("bin", None), ("bin/flow", "<flow>/bin/flow")] + [
        (path, target) for dest in (".claude", ".codex") for path, target in
        [(dest, None), (dest + "/skills", None)] + [("%s/skills/%s" % (dest, s), "<flow>/skills/%s" % s) for s in skills]])
    got = listing(home)
    check(r.returncode == 0 and got == want, "install.sh links ~/bin/flow and every skill into Claude Code and Codex, "
          "and nothing else%s" % ("" if got == want else ": extra %s, missing %s" % (
              sorted(set(got) - set(want))[:5], sorted(set(want) - set(got))[:5])))
    r = run(["sh", str(COPY / "install.sh")], home, TMP)
    check(r.returncode == 0 and listing(home) == want, "a rerun changes nothing")
    main = git("show", "main:install.sh")
    if main.returncode != 0:
        print("SKIP main's install.sh: no main branch here")
        return
    (COPY / "install-main.sh").write_text(main.stdout)
    home_main = fresh_home("home-install-main")
    r = run(["sh", str(COPY / "install-main.sh")], home_main, TMP)
    (COPY / "install-main.sh").unlink()
    check(r.returncode == 0 and listing(home_main) == want, "main's install.sh makes the same links from this engine")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def no_node_test():
    print("== the CLI runs with no Node on the Mac")
    home = fresh_home("home-cli")
    run(["sh", str(COPY / "install.sh")], home, TMP)
    path = env_for(home)["PATH"]
    present = [t for t in NODE_TOOLS if shutil.which(t, path=path)]
    if present:
        print("SKIP the no-Node runs: %s is in the system's own folders (%s)" % (", ".join(present), SYSTEM_PATH))
    repo = TMP / "repo"
    repo.mkdir()
    for args in (["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "init"]):
        git(*args, cwd=repo, env=env_for(home))
    flow = str(home / "bin" / "flow")
    crashed = lambda r: "Traceback" in r.stdout + r.stderr

    r = run([flow, "doctor", "--json", "--offline"], home, repo)
    try:
        items = {i["id"]: i for i in json.loads(r.stdout[r.stdout.index("["):])}
    except ValueError:
        items = {}
    npx = next((i for k, i in items.items() if "npx" in k or "npx" in (i.get("message") or "")), None)
    check(items and not crashed(r) and (present or (npx is not None and npx.get("level") != "ok")),
          "flow doctor runs and reports npx missing, without crashing")
    r = run([flow, "status"], home, repo)
    check(not crashed(r) and (r.stdout + r.stderr).strip(), "flow status outside a task says so")
    r = run([flow, "stack", "ls"], home, repo)
    check(not crashed(r) and "stack profile" in r.stdout + r.stderr, "flow stack ls on a repository with no stack says so")

    port = free_port()
    config = home / ".config" / "flow"
    config.mkdir(parents=True, exist_ok=True)
    (config / "machine.json").write_text(json.dumps({"home_port": port}))
    r = run([flow, "home", "start", "--json"], home, repo)
    try:
        started = json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        started = {}
    try:
        ok = []
        for path in ("/health", "/api/tasks"):
            req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path),
                                         headers={"Authorization": "Bearer %s" % started.get("token")})
            with urllib.request.urlopen(req, timeout=10) as resp:
                ok.append(resp.status)
        check(started.get("port") == port and ok == [200, 200] and not crashed(r),
              "flow home starts and answers the app's API")
    except OSError as e:
        check(False, "flow home starts and answers the app's API: %s %s" % (e, (r.stdout + r.stderr)[-300:]))
    finally:
        r = run([flow, "home", "stop"], home, repo)
    time.sleep(0.5)
    try:
        urllib.request.urlopen("http://127.0.0.1:%d/health" % port, timeout=2)
        gone = False
    except OSError:
        gone = True
    check(r.returncode == 0 and gone, "and flow home stop stops it")


def static_test():
    print("== the CLI path never reaches into the desktop app; the app's build output stays out of git")
    named = []
    for f in [COPY / "bin" / "flow"] + sorted((COPY / "lib").glob("*.py")):
        for n, line in enumerate(f.read_text(errors="replace").splitlines(), 1):
            if re.search(r"\belectron\b|app/(node_modules|out|release|build|\.e2e)\b", line, re.I):
                named.append("%s:%d" % (f.relative_to(COPY), n))
    check(not named, "bin/ and lib/ never call Electron or reach into the app's node_modules or builds%s" % (
        "" if not named else ": " + ", ".join(named[:5])))
    # A commit made from a private index has dropped bin/flow's mode twice; a checkout then has no runnable flow.
    # What install.sh links or runs: itself, bin/flow, and any script (#!) under bin/ or the skill folders it links.
    staged = git("ls-files", "-s", "--", "install.sh", "bin", "skills")
    if staged.returncode == 0 and staged.stdout.strip():
        entries = [line.split(None, 3) for line in staged.stdout.splitlines()]
        runs = [(m, f) for m, _, _, f in entries if f in ("install.sh", "bin/flow")
                or (ROOT / f).is_file() and (ROOT / f).read_bytes()[:2] == b"#!"]
        lost = [f for m, f in runs if m != "100755"]
        check(any(f == "bin/flow" for _, f in runs) and not lost,
              "bin/flow, install.sh and every script they link are committed executable (100755)%s" % (
                  "" if not lost else ": not " + ", ".join(lost)))
    # The rules are tried in a scratch repository holding only the .gitignore files, so what is on disk here
    # (app/node_modules as a symlink, say, which a "node_modules/" rule does not match) cannot sway the answer.
    rules = git("ls-files", "-z", "--", ".gitignore", "*/.gitignore")
    names = [f for f in rules.stdout.split("\0") if f] if rules.returncode == 0 else [
        f for f in (".gitignore", "app/.gitignore") if (ROOT / f).is_file()]
    scratch = TMP / "ignore-rules"
    for f in names:
        (scratch / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(str(ROOT / f), str(scratch / f))
    git("init", "-q", str(scratch), cwd=TMP)
    build = ("app/out", "app/release", "app/.e2e", "app/node_modules", "app/build/engine", "app/build/link", "app/test-results",
             "link/target")
    tracked = [p for p in build if git("check-ignore", "-q", "--no-index", p + "/x", cwd=scratch).returncode != 0]
    check(not tracked, "the app's build output is ignored by git%s" % ("" if not tracked else ": " + ", ".join(tracked)))


try:
    copy_engine()
    for t in (static_test, install_test, no_node_test):
        t()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)

print()
print("ALL PASSED" if not failures else "%d FAILED" % len(failures))
sys.exit(1 if failures else 0)
