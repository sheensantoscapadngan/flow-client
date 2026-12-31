"""Keeping a machine's flow healthy: `flow doctor`, `flow update`, `flow sync`, and the private-folder backups
`flow fix` and `flow stack init` take before an agent edits it.

`bin/flow` passes in what it knows (its checkout, the settings, the private folder) so this module has no
import-time state of its own.
"""
import hashlib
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

import flowlink
import flowrunners
import flowsignin

# flow's state folder when the caller does not say (bin/flow passes the stack state folder's parent).
STATE_DIR = Path(os.path.expanduser("~/.local/state/flow"))
# Tracker keys (connections/) stay on the machine they were made on, out of syncs and the agents' backups.
SKIP_SYNC = {"machine.json", ".fix-backups", ".sync", "connections"}


def run(args, check=False, cwd=None, input=None, timeout=None):
    """Every outside command goes through here, so tests can replace it."""
    try:
        return subprocess.run(args, capture_output=True, text=True, cwd=cwd, input=input, timeout=timeout,
                              check=check)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, "", "timed out")
    except FileNotFoundError:
        return subprocess.CompletedProcess(args, 127, "", "%s: not found" % args[0])


# --------------------------------------------------------------------------------------- doctor


class Report:
    """Doctor's findings. Each item has a stable `id` (what it checks, the same whatever the outcome), whether
    setup must get it green (`required`), and, where this machine can fix it, an `action` an app can offer as a
    button: {kind: install|signin|command|form|open, step?, argv?}. `install` runs setup-machine.sh's `step`."""

    def __init__(self):
        self.items = []

    def add(self, level, area, message, fix=None, id=None, required=False, action=None, notes=None):
        self.items.append({"level": level, "area": area, "message": message, "fix": fix,
                           "id": id or "%s.other" % area, "required": bool(required),
                           "action": action if level != "ok" else None})
        if notes:
            # What the person may still act on, said in a line each (a stack's `left_for_you`).
            self.items[-1]["notes"] = list(notes)

    def ok(self, area, message, **meta):
        self.add("ok", area, message, **meta)

    def warn(self, area, message, fix=None, **meta):
        self.add("warn", area, message, fix, **meta)

    def fail(self, area, message, fix=None, **meta):
        self.add("fail", area, message, fix, **meta)

    @property
    def failed(self):
        return any(i["level"] == "fail" for i in self.items)

    def render(self):
        mark = {"ok": "ok  ", "warn": "WARN", "fail": "FAIL"}
        lines = []
        for i in self.items:
            lines.append("%s %-9s %s" % (mark[i["level"]], i["area"], i["message"]))
            if i["fix"]:
                lines.append("               fix: %s" % i["fix"])
        counts = {k: sum(1 for i in self.items if i["level"] == k) for k in mark}
        lines.append("\n%d ok, %d warnings, %d failures" % (counts["ok"], counts["warn"], counts["fail"]))
        return "\n".join(lines)


def read_json(path, report, area, id=None):
    try:
        data = json.loads(Path(path).read_text())
    except FileNotFoundError:
        return None
    except ValueError as e:
        report.fail(area, "%s is not valid JSON: %s" % (path, e), "fix the syntax, or run `flow fix`", id=id)
        return None
    if not isinstance(data, dict):
        report.fail(area, "%s must hold a JSON object" % path, id=id)
        return None
    return data


def setup_action(ctx, step):
    """Installing one tool with setup-machine.sh, as a program drives it."""
    return {"kind": "install", "step": step,
            "argv": [str(Path(ctx["root"]) / "scripts" / "setup-machine.sh"), "--only", step, "--json"]}


# Where a Mac keeps the container apps; flow uses whichever answers `docker`, OrbStack and Docker Desktop alike.
MAC_APPS = Path("/Applications")


def docker_runtime(info):
    """Which runtime answers docker, from `docker info`'s JSON: OrbStack, Docker Desktop, or Docker Engine."""
    system = info.get("OperatingSystem") or ""
    return "OrbStack" if "OrbStack" in system else "Docker Desktop" if "Docker Desktop" in system else "Docker Engine"


def installed_runtime():
    """The container runtime this machine has when docker is not answering: the Mac app to start (OrbStack first,
    as the app does), Docker Engine on Linux, or None."""
    if (MAC_APPS / "OrbStack.app").is_dir():
        return "OrbStack"
    if (MAC_APPS / "Docker.app").is_dir():
        return "Docker Desktop"
    return None if sys.platform == "darwin" else "Docker Engine"


# The setup-machine.sh step that installs each tool doctor checks.
# On Debian and Ubuntu git, Python, rsync and ffmpeg come in one apt step, `packages`.
if sys.platform == "darwin":
    TOOL_STEPS = {"git": "git", "python3": "python", "rsync": "rsync", "ffmpeg": "ffmpeg", "docker": "orbstack"}
else:
    TOOL_STEPS = {"git": "packages", "python3": "packages", "rsync": "packages", "ffmpeg": "packages", "docker": "docker"}
TOOL_STEPS.update(claude="claude", codex="codex", antigravity="antigravity", gemini="gemini", gh="gh", ngrok="ngrok", npx="node")
# Which tools setup must install: the required ones, docker (`flow stack`), and Node (the Playwright MCP).
REQUIRED_TOOLS = {"git", "claude", "codex", "gh", "python3", "docker", "npx"}
SIGN_IN_ARGV = {"gh": ["gh", "auth", "login", "--web", "-h", "github.com", "-p", "https"],
                "claude": ["claude", "auth", "login"], "codex": ["codex", "login"]}


SIGN_IN_STATUS = {"gh": ["gh", "auth", "status"], "claude": ["claude", "auth", "status"],
                  "codex": ["codex", "login", "status"]}
# How long a sign-in's status command may take. One that hasn't answered by then is said as that, never as "not
# signed in": the app's own check after a sign-in waits for it, and the two would disagree.
SIGN_IN_TIMEOUT = 20


def claude_signed_in(r):
    try:
        return r.returncode == 0 and json.loads(r.stdout).get("loggedIn") is True
    except ValueError:
        return False


SIGN_INS = [("gh", lambda r: r.returncode == 0, "gh auth login"),
            ("claude", claude_signed_in, "claude auth login"),
            ("codex", lambda r: r.returncode == 0 and "logged in" in (r.stdout + r.stderr).lower(),
             "codex login --device-auth")]


def git_identity():
    """This machine's global git name and email, the ones every repository's commits fall back to."""
    found = {}
    for key in ("user.name", "user.email"):
        r = run(["git", "config", "--global", key], timeout=10)
        if r.returncode == 0 and r.stdout.strip():
            found[key] = r.stdout.strip()
    return found


# The AI tools, each needed only by someone who uses it ("agent_tools"; lib/flowrunners.py).
AGENT_TOOLS = {"claude": "Claude Code", "codex": "the Codex CLI", "antigravity": "Antigravity", "gemini": "the Gemini CLI"}
# A machine that has both of these needs no answer to which tools it uses (check_agents_chosen).
USUAL_PAIR = ("claude", "codex")


def agent_tool_status(config):
    """{tool: {installed, signed_in, used}} for the AI tools, for the Models page (`flow models --json`). Installed is
    what Flow runs by (lib/flowrunners.py set_up_here); signed in is asked of each tool here, for the page only."""
    here = flowrunners.set_up_here()
    used = flowrunners.used_tools(config or {}, here)
    checks = dict((n, f) for n, f, _ in SIGN_INS)
    out = {}
    for name in flowrunners.TOOLS:
        binary = flowrunners.runner(name).bin()
        installed = name in here
        signed = False
        if installed and name == "gemini":
            signed = flowsignin.gemini_signed_in()
        elif installed and name == "antigravity":
            signed = flowsignin.antigravity_method() is not None
        elif installed:
            signed = bool(checks[name](run([binary] + SIGN_IN_STATUS[name][1:], timeout=20)))
        out[name] = {"installed": installed, "signed_in": bool(signed), "used": name in used}
    return out


def check_python(report, ctx, meta):
    """The Python running flow, which is the one that matters (the app picks one new enough, app/src/main/python.ts),
    with its version. bin/flow refuses an older one before it gets here; this says the same if it ever does not."""
    need = tuple(ctx.get("min_python") or (3, 8))
    here = "Python %s" % platform.python_version()
    if sys.version_info[:2] >= need:
        report.ok("tools", "%s runs flow (%s)" % (here, sys.executable), **meta)
    else:
        report.fail("tools", "%s runs flow, and flow needs Python %d.%d or newer" % ((here,) + need),
                    "Install Python %d.%d or newer, or put one first on PATH as python3." % need, **meta)


def command_of(name):
    """The command a tool is found by on PATH: an AI tool's own (Antigravity's is `agy`), else its name."""
    return flowrunners.runner(name).binary if name in flowrunners.TOOLS else name


def check_tools(report, ctx):
    used = flowrunners.used_tools(ctx.get("config") or {})
    required = [("git", "the version control flow is built on")] + [
        (name, AGENT_TOOLS[name]) for name in flowrunners.TOOLS if name in used] + [
        ("gh", "the GitHub CLI"), ("python3", "runs flow")]
    optional = [("docker", "`flow stack` and the browser container"), ("rsync", "`flow sync`"),
                ("ngrok", "`flow stack up --https`"),
                ("npx", "the Playwright MCP that `flow test` and the cdp browser modes drive"),
                ("ffmpeg", "cutting the pauses out of `flow test` videos")]
    for name, why in required:
        meta = {"id": "tool.%s" % name, "required": True, "action": setup_action(ctx, TOOL_STEPS[name])}
        if name == "python3":
            check_python(report, ctx, meta)
        elif shutil.which(command_of(name)):
            report.ok("tools", "%s found" % name, **meta)
        else:
            report.fail("tools", "%s is not installed (%s)" % (name, why), **meta)
    for name in [n for n in flowrunners.TOOLS if n not in used and shutil.which(command_of(n))]:
        # An AI tool this person doesn't use: shown as there, never asked for.
        report.ok("tools", "%s found (not one you use)" % name, id="tool.%s" % name, required=False,
                  action=setup_action(ctx, TOOL_STEPS[name]))
    for name, why in optional:
        if not shutil.which(name):
            report.warn("tools", "%s is not installed; needed for %s" % (name, why), id="tool.%s" % name,
                        required=name in REQUIRED_TOOLS, action=setup_action(ctx, TOOL_STEPS[name]))
    if shutil.which("git"):
        identity = git_identity()
        missing = [k for k in ("user.name", "user.email") if not identity.get(k)]
        if missing:
            report.fail("tools", "git has no %s, so commits on this machine fail" % " or ".join(missing),
                        "; ".join('git config --global %s "%s"' % (k, "Your Name" if k == "user.name" else "you@example.com")
                                  for k in missing), id="git.identity", required=True,
                        action={"kind": "form", "step": "git-identity", "fields": ["user.name", "user.email"]})
        else:
            report.ok("tools", "git commits as %s <%s>" % (identity["user.name"], identity["user.email"]),
                      id="git.identity", required=True)
    # The sign-ins setup asks for: the tools a step runs on, or the ones the person said they use.
    asked = flowrunners.signin_tools(ctx.get("config") or {})
    for name, signed_in, fix in SIGN_INS:
        if shutil.which(name):
            meta = {"id": "signin.%s" % name, "required": name == "gh" or name in asked,
                    "action": {"kind": "signin", "step": name, "argv": SIGN_IN_ARGV[name]}}
            status = run(SIGN_IN_STATUS[name], timeout=SIGN_IN_TIMEOUT)
            # How long it still holds (lib/flowsignin.py): ends soon, or ended though the CLI still says signed in.
            ends = flowsignin.view(name, flowsignin.claude_status(status) if name == "claude" else None,
                                   ctx.get("state_dir") or STATE_DIR) if name in flowsignin.TOOLS else None
            if status.returncode == 124 and status.stderr == "timed out":
                report.fail("tools", "`%s` did not answer within %d seconds, so flow can't tell whether %s is signed in"
                            % (" ".join(SIGN_IN_STATUS[name]), SIGN_IN_TIMEOUT, name), fix, **meta)
                ends = None
            elif not signed_in(status):
                report.fail("tools", "%s is not signed in" % name, fix, **meta)
            elif ends and ends["state"] == "expired":
                report.fail("tools", flowsignin.words(name, ends), fix, **meta)
            elif ends:
                report.ok("tools", "%s (run `%s` before then%s)" % (
                    flowsignin.words(name, ends), fix,
                    ", or `claude setup-token` on a machine that runs unattended" if name == "claude" else ""), **meta)
            else:
                report.ok("tools", "%s is signed in" % name, **meta)
            if ends:
                report.items[-1]["signin"] = ends
            if name in flowrunners.TOOLS and name not in asked and report.items[-1]["level"] == "fail":
                # A sign-in this person needs for nothing they chose is never a failure.
                report.items[-1]["level"] = "warn"
    if shutil.which(command_of("antigravity")):
        check_antigravity_signin(report, ctx, "antigravity" in asked)
    if shutil.which("gemini"):
        check_gemini_signin(report, ctx, "gemini" in asked)
    check_agents_chosen(report, ctx)
    if shutil.which("docker"):
        r = run(["docker", "info", "--format", "{{json .}}"], timeout=20)
        if r.returncode != 0:
            runtime = installed_runtime()
            if sys.platform == "darwin":
                action = {"kind": "open", "argv": ["open", "-a", "Docker" if runtime == "Docker Desktop" else "OrbStack"]} \
                    if runtime else None
            else:
                # Linux: start the service, and put this user in the docker group, which docker needs to answer them.
                action = setup_action(ctx, "docker-start")
                action["argv"][-1:-1] = ["--only", "docker-group"]
            report.warn("docker", "Docker is installed but not answering", "start Docker, or check your user is in the docker group",
                        id="docker.running", required=True, action=action)
            report.items[-1]["runtime"] = runtime
        else:
            info = json.loads(r.stdout or "{}")
            mem = int(info.get("MemTotal") or 0) / 2 ** 30
            runtime = docker_runtime(info)
            desktop = runtime == "Docker Desktop"
            report.ok("docker", "%s, %.1f GB memory" % (runtime, mem), id="docker.running", required=True)
            report.items[-1]["runtime"] = runtime
            stacks = len(list((ctx["config_dir"] / "repos").glob("*/stack/stack.json")))
            if desktop and stacks and mem < 8:
                report.warn("docker", "Docker Desktop has %.1f GB; each running slot of a full app can use 3-5 GB" % mem,
                            "raise the memory in Docker Desktop's settings", id="docker.memory")

def check_antigravity_signin(report, ctx, used):
    """Whether Flow's runs of Antigravity have a sign-in: the key Flow keeps, or its own (lib/flowsignin.py
    antigravity_method), and what its runs said. The app signs it in (`flowsignin.py antigravity google`, `key`)."""
    meta = {"id": "signin.antigravity", "required": used,
            "action": {"kind": "signin", "step": "antigravity", "argv": ["agy", "login"], "manual": True}}
    ends, fix = flowsignin.view("antigravity", None, ctx.get("state_dir") or STATE_DIR), "agy login"
    if not flowsignin.antigravity_method(SIGN_IN_TIMEOUT):
        (report.fail if used else report.warn)("tools", "antigravity is not signed in", fix, **meta)
    elif ends and ends["state"] == "expired":
        (report.fail if used else report.warn)("tools", flowsignin.words("antigravity", ends), fix, **meta)
        report.items[-1]["signin"] = ends
    else:
        report.ok("tools", "antigravity is signed in", **meta)


def check_gemini_signin(report, ctx, used):
    """Gemini has no sign-in status command: whether the way it would sign in has its credential here
    (lib/flowsignin.py gemini_method), and what its runs said. The app signs it in, with an API key or a company
    account (`flowsignin.py gemini key`, `google`)."""
    meta = {"id": "signin.gemini", "required": used,
            "action": {"kind": "signin", "step": "gemini", "argv": ["gemini"], "manual": True}}
    ends = flowsignin.view("gemini", None, ctx.get("state_dir") or STATE_DIR)
    fix = "it takes a Gemini API key, or a company Google account with Gemini Code Assist"
    if not flowsignin.gemini_signed_in():
        (report.fail if used else report.warn)("tools", "gemini is not signed in", fix, **meta)
    elif ends and ends["state"] == "expired":
        (report.fail if used else report.warn)("tools", flowsignin.words("gemini", ends), fix, **meta)
        report.items[-1]["signin"] = ends
    else:
        report.ok("tools", "gemini is signed in", **meta)


def check_agents_chosen(report, ctx):
    """Which AI tools this person uses: setup's first question on a machine (`flow models set '{"tools": [...]}'`).
    Answered once "agent_tools" is set; a machine that already has Flow's usual tools counts as answered (they keep
    Flow as it was). `tools`: each AI tool's state, from the items above, so the question comes pre-checked."""
    config = ctx.get("config") or {}
    level = {i["id"]: i["level"] for i in report.items}
    tools = {n: {"installed": shutil.which(flowrunners.runner(n).bin()) is not None,
                 "signed_in": level.get("signin.%s" % n) == "ok"} for n in flowrunners.TOOLS}
    used = flowrunners.used_tools(config)
    answered = isinstance(config.get("agent_tools"), list) or all(tools[n]["installed"] for n in USUAL_PAIR)
    meta = {"id": "agents.chosen", "required": True, "action": {"kind": "form", "step": "agent-tools"}}
    if answered:
        report.ok("tools", "you use %s" % ", ".join(used), **meta)
    else:
        report.fail("tools", "choose the AI tools you use", "`flow models set '{\"tools\": [\"claude\"]}'`", **meta)
    report.items[-1]["tools"] = tools
    report.items[-1]["used"] = used
    # What each of them runs, for setup's words about it (lib/flowrunners.py roles_by_tool).
    report.items[-1]["roles"] = flowrunners.roles_by_tool(config)


def check_install(report, ctx):
    root = ctx["root"]
    name = Path(sys.argv[0]).name
    user_path = os.environ.get("FLOW_USER_PATH")
    link = {"id": "install.link", "required": True,
            "action": {"kind": "command", "argv": [str(Path(root) / "install.sh")]}}
    if name not in ("flow", "", "-c"):
        found = shutil.which(name, path=user_path)
        if found and Path(found).resolve() == (root / "bin" / "flow").resolve():
            report.ok("install", "installed as `%s` beside another flow; its agents read the skills from %s, so they "
                                 "need no skill links" % (name, root / "skills"), id="install.link", required=True)
        else:
            report.warn("install", "`%s` on PATH is not this checkout (%s)" % (name, root), id="install.link",
                        required=True)
        return
    on_path = shutil.which("flow", path=user_path)
    found = Path(on_path).resolve() if on_path else None
    own = own_copy(root, found)
    if found and found == (root / "bin" / "flow").resolve():
        report.ok("install", "`flow` on PATH is this checkout (%s)" % root, **link)
    elif own:
        report.ok("install", "`flow` on PATH is your own copy of Flow at %s; the app uses the one it came with" % own,
                  **link)
    elif on_path:
        report.warn("install", "`flow` on PATH is %s, not this checkout (%s)" % (found, root),
                    "run %s/install.sh, or ignore this if you run this checkout by its path on purpose" % root, **link)
    else:
        report.warn("install", "`flow` is not on PATH", "run %s/install.sh and add ~/bin to PATH" % root, **link)
    # The program a terminal runs as `flow`, so the app can say which one it finds.
    report.items[-1]["terminal"] = str(found) if found else None
    # The skills come from the copy the terminal uses: the person's own checkout links its own.
    source = own or root
    if own:
        link = dict(link, action={"kind": "command", "argv": [str(own / "install.sh")]})
    for dest in (Path.home() / ".claude" / "skills", Path.home() / ".codex" / "skills"):
        linked, elsewhere, absent = skill_links(source, dest)
        missing = sorted(elsewhere + absent)
        meta = dict(link, id="install.skills.%s" % dest.parent.name.lstrip("."))
        # Connected is whether Flow is linked there, not whether every skill of today's version is: ones it gained
        # since are Flow's to link (app/src/main/engine.ts linkNewSkills, `flow update`), never the person's to-do,
        # and hold no work back. More links into another copy than into this one is that copy connected, not this one.
        if missing and len(linked) <= len(elsewhere):
            report.warn("install", "%d skill%s not linked into %s (%s)" % (
                len(missing), "" if len(missing) == 1 else "s", dest, ", ".join(missing[:4])),
                "run %s/install.sh" % source, **meta)
            # How many of them are links into another copy of Flow, rather than not there at all.
            report.items[-1]["elsewhere"] = len(elsewhere)
        else:
            report.ok("install", "skills linked into %s%s" % (dest, "; not linked yet: %s (%s/install.sh links them)" % (
                ", ".join(missing), source) if missing else ""), **meta)


def skill_links(source, dest):
    """The skills of the copy of Flow at `source`, by where a tool's skills folder `dest` has them: (linked to this
    copy, a link that leads elsewhere, not there). A folder of the person's own by a skill's name is in none:
    install.sh leaves it alone, so there is nothing to link. engine.ts skillLinks reads them the same way."""
    linked, elsewhere, absent = [], [], []
    for skill in (source / "skills").iterdir():
        at = dest / skill.name
        if not skill.is_dir():
            continue
        if at.resolve() == skill.resolve():
            linked.append(skill.name)
        elif at.is_symlink():
            elsewhere.append(skill.name)
        elif not at.exists():
            absent.append(skill.name)
    return linked, elsewhere, absent


def app_copy(root):
    """Whether `root` is the copy of flow the Flow app runs: the one it carries (.bundled), or the checkout its
    FLOW_APP_ENGINE names in development."""
    root = Path(root).resolve()
    if (root / ".bundled").exists():
        return True
    dev = os.environ.get("FLOW_APP_ENGINE")
    return bool(dev) and Path(dev).expanduser().resolve() == root


def own_copy(root, found):
    """The person's own git checkout of Flow that the terminal's `flow` (`found`, resolved) comes from, when `root` is
    the app's copy and not that checkout: a developer Mac, or Flow installed from git before the app. The app leaves
    `flow` on it (app/src/main/engine.ts terminalCheckout), so its links are as intended. None otherwise."""
    if not found or not app_copy(root):
        return None
    checkout = found.parent.parent
    if checkout == Path(root).resolve() or found.name != "flow" or found.parent.name != "bin":
        return None
    if (checkout / ".git").exists() and (checkout / "skills").is_dir() and (checkout / "install.sh").exists():
        return checkout
    return None


KNOWN_STACK_KEYS = {"web_port_base", "database", "db_port_base", "name", "slots", "url", "api_url", "checkout_markers",
                    "main_checkout", "env_file", "env_services", "health", "keep_tables", "volumes", "baseline",
                    "images", "overlays", "seeds", "https", "login_file", "restart_on_checkout", "agent_notes",
                    "helper_services", "compose", "slot_memory_gb", "data", "mocks", "uses", "reloads", "mail",
                    "left_for_you", "web_apps", "home", "kind", "try_commands", "accounts", "pages"}


def stack_extra_ports(data):
    """(port base, label) for a profile's data stores, mocks and pages (STACK.md); a mock without one takes
    web_port_base + 10 x its place in the list, and a page the places after the mocks. Labels name stores as
    databases, which tunnels leave out."""
    found = []
    for st in data.get("data") or [] if isinstance(data.get("data"), list) else []:
        if isinstance(st, dict) and isinstance(st.get("port_base"), int):
            found.append((st["port_base"], "database (%s)" % (st.get("id") or st.get("service") or st.get("volume"))))
    for i, m in enumerate(data.get("mocks") or [] if isinstance(data.get("mocks"), list) else []):
        if not isinstance(m, dict):
            continue
        base = m.get("port_base")
        if not isinstance(base, int) and isinstance(data.get("web_port_base"), int):
            base = data["web_port_base"] + 10 * (i + 1)
        if isinstance(base, int):
            found.append((base, "mock %s" % (m.get("name") or m.get("recipe"))))
    # A page on a service of the compose file has a port of its own, after the mocks' (flowstack.read_pages); a page
    # on a mock is the mock's.
    mocks = data.get("mocks") if isinstance(data.get("mocks"), list) else []
    names = {m.get("name") or m.get("recipe") for m in mocks if isinstance(m, dict)}
    for i, p in enumerate(data.get("pages") or [] if isinstance(data.get("pages"), list) else []):
        if not isinstance(p, dict) or p.get("service") in names:
            continue
        base = p.get("port_base")
        if not isinstance(base, int) and isinstance(data.get("web_port_base"), int):
            base = data["web_port_base"] + 10 * (len(mocks) + i + 1)
        if isinstance(base, int):
            found.append((base, "page %s" % (p.get("name") or p.get("service"))))
    return found


def check_private_folder(report, ctx):
    cfg_dir = ctx["config_dir"]
    if not cfg_dir.is_dir():
        report.warn("settings", "no private folder at %s; flow runs on its defaults" % cfg_dir,
                    "create it (see config.example.json), or copy it from another machine with `flow sync pull`",
                    id="settings.folder", action={"kind": "form", "step": "settings-folder"})
        return
    mode = cfg_dir.stat().st_mode & 0o077
    if mode:
        report.warn("settings", "%s is readable by other users of this machine" % cfg_dir, "chmod -R go-rwx %s" % cfg_dir,
                    id="settings.permissions", action={"kind": "command", "argv": ["chmod", "-R", "go-rwx", str(cfg_dir)]})
    known = set(ctx["known_keys"])
    for name in ("config.json", "machine.json"):
        sid = "settings.%s" % name.split(".")[0]
        data = read_json(cfg_dir / name, report, "settings", id=sid)
        if data is None:
            continue
        unknown = sorted(set(data) - known)
        if unknown:
            report.warn("settings", "%s has keys flow does not use: %s" % (name, ", ".join(unknown)),
                        "check the spelling against config.example.json", id=sid)
        else:
            report.ok("settings", "%s is valid" % name, id=sid)
    ports = {}
    for repo_json in sorted((cfg_dir / "repos").glob("*/repo.json")):
        name = repo_json.parent.name
        rid = "repos.%s" % name
        data = read_json(repo_json, report, "repos", id=rid)
        if data is None:
            continue
        unknown = sorted(set(data) - known - {"remote", "stack"})
        if unknown:
            report.warn("repos", "%s/repo.json has keys flow does not use: %s" % (name, ", ".join(unknown)), id=rid)
        use = (data.get("stack") or {}).get("use")
        if use and not (cfg_dir / "repos" / use / "stack" / "stack.json").is_file():
            report.fail("repos", "%s borrows the stack of %r, which has no stack/stack.json" % (name, use),
                        id="%s.stack" % rid)
        stack = repo_json.parent / "stack"
        if (stack / "stack.json").exists():
            check_stack_profile(report, name, stack, ports)
        else:
            report.ok("repos", "%s: settings valid" % name, id=rid)
    for base, users in ports.items():
        if len(users) > 1:
            report.fail("stacks", "%s share port base %d" % (" and ".join(users), base),
                        "give each stack its own web_port_base and db_port_base", id="stacks.ports.%d" % base)


def check_stack_profile(report, name, stack, ports):
    sid = "stacks.%s" % name
    data = read_json(stack / "stack.json", report, "stacks", id=sid)
    if data is None:
        return
    problems = []
    if "web_port_base" not in data:
        problems.append("missing 'web_port_base'")
    if "database" not in data and "data" not in data:
        problems.append("missing 'database' (or 'data', its data stores)")
    unknown = sorted(set(data) - KNOWN_STACK_KEYS)
    if unknown:
        report.warn("stacks", "%s/stack.json has keys flow does not use: %s" % (name, ", ".join(unknown)),
                    "check the spelling against STACK.md", id="%s.keys" % sid)
    compose = stack / data.get("compose", "compose.yml")
    if not compose.is_file():
        problems.append("its compose file %s does not exist" % compose.name)
    elif re.search(r'^\s*-\s*"?\$\{FLOW_(WEB|DB)_PORT\}:', compose.read_text(), re.M):
        problems.append("%s publishes a port on every interface; write \"127.0.0.1:${FLOW_WEB_PORT}:...\"" % compose.name)
    else:
        why = compose_problem(compose)
        if why:
            problems.append("%s does not load: %s" % (compose.name, why))
    for o in data.get("overlays", []):
        for part in ("patch", "set_lines"):
            f = (o.get(part) or {}).get("file")
            if f and not (stack / f).is_file() and not (part == "patch" and (o.get(part) or {}).get("from_main")):
                problems.append("overlay %s: %s file %s does not exist" % (o.get("name") or o.get("path"), part, f))
    left = data.get("left_for_you", [])
    if not isinstance(left, list) or not all(isinstance(n, str) and n.strip() for n in left):
        problems.append("'left_for_you' is not a list of sentences")
        left = []
    login = data.get("login_file")
    if login:
        f = stack / login
        if not f.is_file():
            problems.append("login_file %s does not exist" % login)
        elif f.stat().st_mode & 0o077:
            report.warn("stacks", "%s: %s is readable by other users" % (name, login), "chmod 600 %s" % f,
                        id="%s.login" % sid, action={"kind": "command", "argv": ["chmod", "600", str(f)]})
    env = data.get("env_file")
    if env and not Path(os.path.expanduser(env)).is_file():
        report.warn("stacks", "%s: env_file %s does not exist; the app starts without it" % (name, env),
                    id="%s.env" % sid)
    for key in ("web_port_base", "db_port_base"):
        if isinstance(data.get(key), int):
            ports.setdefault(data[key], []).append("%s (%s)" % (name, key))
    for base, what in stack_extra_ports(data):
        ports.setdefault(base, []).append("%s (%s)" % (name, what))
    if problems:
        report.fail("stacks", "%s: %s" % (name, "; ".join(problems)), "run `flow fix`", id=sid)
    else:
        report.ok("stacks", "%s: stack profile valid" % name, id=sid, notes=left)


def compose_problem(compose):
    """Why a stack's compose file does not load, as `docker compose config` says with no variables filled in (so it
    needs neither the Docker daemon nor flow's variables), or as a YAML parse when docker compose is not here; None
    when it loads, or when nothing here can tell."""
    if run(["docker", "compose", "version"], timeout=20).returncode == 0:
        r = run(["docker", "compose", "-f", str(compose), "config", "-q", "--no-interpolate"], cwd=str(compose.parent),
                timeout=30)
        if r.returncode == 0:
            return None
        lines = [l.strip() for l in (r.stderr or r.stdout or "").splitlines() if l.strip() and "level=warning" not in l]
        return (lines[-1] if lines else "docker compose config failed")[:300]
    try:
        import yaml
    except ImportError:
        return None
    try:
        yaml.safe_load(compose.read_text())
    except yaml.YAMLError as e:
        return str(e).splitlines()[0][:300]
    return None


def listeners():
    """(address, port) of every listening TCP socket on this machine."""
    found = []
    if shutil.which("ss"):
        for line in run(["ss", "-tlnH"]).stdout.splitlines():
            parts = line.split()
            if len(parts) >= 4:
                addr, _, port = parts[3].rpartition(":")
                if port.isdigit():
                    found.append((addr.strip("[]"), int(port)))
    elif shutil.which("lsof"):
        for line in run(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"]).stdout.splitlines()[1:]:
            m = re.search(r"TCP (\S+):(\d+) \(LISTEN\)", line)
            if m:
                found.append((m.group(1).strip("[]"), int(m.group(2))))
    return found


def stack_profiles(ctx):
    found = []
    for f in sorted((ctx["config_dir"] / "repos").glob("*/stack/stack.json")):
        try:
            found.append((f.parent.parent.name, json.loads(f.read_text())))
        except ValueError:
            continue
    return found


def flow_ports(ctx):
    """The ports flow's own services listen on: each stack's slot web and database ports, the mail catcher's on
    Linux (where flow runs it), and the browser's."""
    ports = {}
    offset = int(ctx["config"].get("stack_port_offset") or 0)
    for name, data in stack_profiles(ctx):
        mail = data.get("mail")
        if isinstance(mail, dict) and sys.platform.startswith("linux"):
            ports[int(mail.get("smtp_port", 1025))] = "mail catcher smtp"
            ports[int(mail.get("ui_port", 8025))] = "mail catcher inbox"
        for n in range(1, int(data.get("slots", 3)) + 1):
            if isinstance(data.get("web_port_base"), int):
                ports[data["web_port_base"] + offset + n] = "%s slot %d" % (name, n)
            if isinstance(data.get("db_port_base"), int):
                ports[data["db_port_base"] + offset + n] = "%s slot %d database" % (name, n)
            for base, what in stack_extra_ports(data):
                ports[base + offset + n] = "%s slot %d %s" % (name, n, what)
    for name, port in ctx["browser_ports"].items():
        ports[port] = "browser %s" % name
    return ports


LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def docker_gateway():
    """The Docker bridge's gateway address: only this machine's containers reach it, so a port there is local."""
    if not shutil.which("docker"):
        return None
    r = run(["docker", "network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}"], timeout=10)
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


def check_root(report, platform=None, euid=None):
    """Flow run as root on Linux works (bin/flow gives its agents IS_SANDBOX=1, lib/flowrunners.py root_env), but its
    agents can then change anything on the machine. A warning, never required: placement still sends work there."""
    platform = sys.platform if platform is None else platform
    if not platform.startswith("linux"):
        return
    if flowrunners.runs_as_root(platform, euid):
        report.warn("security", "flow runs as root here, so its agents can change anything on this machine; a regular "
                    "user is safer", "set flow up again as a regular user",
                    id="security.root")
    else:
        report.ok("security", "flow runs as a regular user", id="security.root")


def check_exposure(report, ctx):
    mine = flow_ports(ctx)
    local = LOOPBACK | ({docker_gateway()} - {None})
    exposed = sorted({(p, a) for a, p in listeners() if p in mine and a not in local and not a.startswith("127.")})
    if exposed:
        for port, addr in exposed:
            report.fail("security", "%s listens on %s:%d, reachable from other machines" % (mine[port], addr or "*", port),
                        "publish it on 127.0.0.1 only and restart it", id="security.exposure.%d" % port)
    else:
        report.ok("security", "no flow port listens beyond this machine", id="security.exposure")
    check_root(report)
    if sys.platform.startswith("linux"):
        r = run(["sudo", "-n", "ufw", "status"], timeout=10)
        if r.returncode == 0 and "Status: active" in r.stdout:
            report.ok("security", "ufw is active (Docker-published ports bypass it, which the check above covers)",
                      id="security.firewall")
        elif r.returncode == 0:
            report.warn("security", "ufw is not active", "sudo ufw allow OpenSSH && sudo ufw enable (and add a cloud firewall)",
                        id="security.firewall")
        else:
            report.warn("security", "could not read the ufw status without a password",
                        "check with `sudo ufw status`, and keep a cloud firewall that allows only SSH",
                        id="security.firewall")
        sshd = Path("/etc/ssh/sshd_config")
        if sshd.is_file():
            text = sshd.read_text(errors="replace")
            if re.search(r"^\s*PasswordAuthentication\s+yes", text, re.M | re.I):
                report.fail("security", "SSH accepts passwords", "set PasswordAuthentication no in /etc/ssh/sshd_config",
                            id="security.ssh")


# Google Chrome and Chromium on Linux, by the names their packages put on PATH.
LINUX_CHROMES = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")


def linux_desktop():
    """Linux with a desktop in front of it (a display, not an SSH session): Chrome runs there as on a Mac."""
    return sys.platform.startswith("linux") and not os.environ.get("SSH_CONNECTION") \
        and bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def check_browser(report, ctx):
    mode = ctx["config"].get("browser", "chrome-extension")
    remote = bool(os.environ.get("SSH_CONNECTION"))
    mac = sys.platform == "darwin"
    if mode == "chrome-extension":
        if remote or not (mac or linux_desktop()):
            report.warn("browser", "browser is chrome-extension, but this %s; Claude in Chrome needs a desktop Chrome here"
                        % ("is an SSH session" if remote else "machine is not a Mac"),
                        'set "browser": "%s" in machine.json' % ("cdp-local" if mac else "cdp-container"), id="browser.mode")
        else:
            report.ok("browser", "Claude in Chrome (chrome-extension)", id="browser.mode")
        return
    if mode == "cdp-container" and mac:
        report.warn("browser", "cdp-container needs Linux host networking", 'on a Mac use "cdp-local" or "chrome-extension"',
                    id="browser.mode")
    port = ctx["browser_ports"]["cdp"]
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2):
            report.ok("browser", "%s: Chrome's debugging port answers on 127.0.0.1:%d" % (mode, port), id="browser.cdp")
    except OSError:
        report.warn("browser", "%s: nothing answers on 127.0.0.1:%d" % (mode, port),
                    "flow browser up" if mode == "cdp-container" else "start Chrome with --remote-debugging-port=%d "
                    "--user-data-dir=<a separate profile>" % port, id="browser.cdp",
                    action={"kind": "command", "argv": [str(Path(ctx["root"]) / "bin" / "flow"), "browser", "up"]}
                    if mode == "cdp-container" else None)


def playwright_cache():
    custom = os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
    if custom and custom != "0":
        return Path(custom)
    return Path.home() / ("Library/Caches" if sys.platform == "darwin" else ".cache") / "ms-playwright"


def check_test_video(report, ctx):
    """`flow test` records each UI scenario with the Playwright MCP, which writes video only with its own ffmpeg
    build. Without it the recording tools report a video file and write nothing."""
    if not shutil.which("npx"):
        return
    package = ctx["config"].get("playwright_mcp", "@playwright/mcp")
    if any(playwright_cache().glob("ffmpeg-*")):
        report.ok("test video", "the Playwright MCP can record video", id="testvideo.ffmpeg")
    else:
        report.warn("test video", "the Playwright MCP has no ffmpeg, so `flow test` records no video",
                    "npx -y %s install-browser ffmpeg" % package, id="testvideo.ffmpeg",
                    action=setup_action(ctx, "playwright-ffmpeg"))
    # Outside the cdp modes the test pass launches Google Chrome itself, headless.
    mode = ctx["config"].get("browser", "chrome-extension")
    if mode == "chrome-extension" and (sys.platform == "darwin" and not any(
            (base / "Google Chrome.app").is_dir() for base in (Path("/Applications"), Path.home() / "Applications"))
            or linux_desktop() and not any(shutil.which(n) for n in LINUX_CHROMES)):
        report.warn("test video", "Google Chrome is not installed, so `flow test` has no browser to drive",
                    "npx -y %s install-browser chrome" % package, id="testvideo.chrome",
                    action={"kind": "command", "argv": ["npx", "-y", package, "install-browser", "chrome"]})


def check_mail(report, ctx):
    """On Linux, `flow stack up` starts a mail catcher for a profile with `mail`; this says whether it answers."""
    if not sys.platform.startswith("linux"):
        return
    for name, data in stack_profiles(ctx):
        mail = data.get("mail")
        if not isinstance(mail, dict):
            continue
        port = int(mail.get("smtp_port", 1025))
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=2):
                report.ok("mail", "%s: the mail catcher answers on port %d" % (name, port), id="mail.%s" % name)
        except OSError:
            report.warn("mail", "%s: nothing answers on port %d, so the slots' email is lost" % (name, port),
                        "flow stack up (from a worktree of %s) starts it" % name, id="mail.%s" % name)


def bundled(root):
    """The Flow app's record of the copy of flow it carries, {commit, app_version}, or None for a checkout."""
    try:
        data = json.loads((Path(root) / ".bundled").read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


# The level of flow home's routes for the app. Raise it when the app starts needing a route an older flow does not
# have: placement (flowmachines.place) then skips another machine whose flow reports a lower level, or none, until
# it is updated (`flow machine update`). 2: POST /api/tasks/<task>/record/draft. 3: the Review inbox
# (/api/reviews/inbox, its preview, hide and start). 4: the inbox's glance (/api/reviews/inbox/.../glance). 5: Reviewers
# said (/api/tasks/<task>/address, its decisions, redrafts and post). 6: the test cases a person adds to a card
# (/api/tasks/<task>/scenarios/draft, keep and remove). 7: changing an approved plan (the reopen-plan and keep-plan
# actions) and what goes on the pull request (/api/tasks/<task>/pr-additions). 8: a review's related PRs through the
# inbox start (/api/reviews/inbox/.../start {related}, and GET .../start for how it is going), which New review uses
# when there are other machines. 9: a step only the person could do, marked done (/api/tasks/<task>/scenarios/<id>/mark).
# 10: what blocked such a step removed, so Flow does it (/api/tasks/<task>/scenarios/<id>/unblock). 11: Test again
# and Test everything again, queued while the card is busy (/api/tasks/<task>/retest, and .../retest/cancel). 12: chats
# (/api/tasks/<task>/chats, and /api/chats about repositories before there is a card). 13: Let Flow set it up, a blocked
# test's own chat (the thread step:<id>) and keeping its setup for the repository (.../scenarios/<id>/remember). 14:
# deleting a card (GET and POST /api/tasks/<task>/delete). 15: read marks by meaning (/api/tasks/<task>/read/meaning),
# and a follow-up round's own findings decided like any other (/api/tasks/<task>/decisions takes their `round<n>:` keys).
# 16: how Flow tests on a machine (GET and POST /api/machine/testing {auto_setup}, whether it sets up a blocked test by
# itself); with it, a card chat's turn (/api/tasks/<task>/chats/<id>/turn, and the main chat's) takes `at`, the page the
# pane shows, for a chat that drives the browser, which an older flow ignores. 17: the plan review's findings answered
# one by one (POST /api/tasks/<task>/plan-review/answers) and the revise-plan action that revises the plan with them.
# 18: Fix it with Flow, a card's repair conversation (GET /api/tasks/<task>/sessions/repair, and its turn, stop, done
# and undo).
# 19, with what came with it: Open the PR now (the pr-now action, `flow pr --now`), with `pr_now` in a build card's
# status: what it passes over while it is offered, and what still runs once it opened the PR (an older flow has
# neither, so the app offers nothing); Change what's built after the build (`after_build` on POST /api/decisions, and
# the change-* actions taking an optional `decision`); Keep both and This one wins on a decision conflict
# (`settle_conflict` on POST /api/decisions); and `reached` on /api/tasks items, the furthest stage a card reached.
# 20: a review's drafted comments posted one at a time (POST /api/tasks/<task>/comments/post, `flow comments
# --only-draft`); an older flow posts every draft together, so the app's Post on one comment says it posts them all.
# 21: the person's requests as intents (POST /api/tasks/<task>/intents, X-Flow-Intents), what runs on a card as its
# registry (`entries`), reason codes on refusals, and search inside the cards (GET /api/search).
# 22: push (GET /api/feed, POST /api/report: design.md section 46), a status answered from the card's owner at once
# (`stale`, `rev`), `open` on review cards, and the `comment` kind in a build card's `open`.
# 23: live sessions (design.md section 45): POST /api/tasks/<task>/sessions/<plan|discuss>/warm,
# .../threads/<key>/warm and .../chats/<id>/warm start a conversation's next turn ahead of its message; a turn's stream
# says `waiting` with `terminal` and `behind` (the entry to stop, confirmed, to take the conversation over) when a
# terminal session holds it, and a transcript's `summarised` line marks where its agent carried on from a summary.
# 24: the evidence page (`record.page`, app/docs/shapes-page.md, and `flow record --page`), built over the card's
# scenario registry (scenarios.json: a test id keeps one meaning, and links to an earlier one stop counting), and the
# `p:` read marks of its rows (POST /api/tasks/<task>/read).
# 25: decisions by what needs attention (`record.attention`, each decision's `role`, `followed.basis`, a broken row's
# `against` and `cause`, the open list's `fault` items; app/docs/shapes-decisions.md), and Keep it / Fine as is
# (POST /api/decisions/keep).
# 26: the change on the evidence page (`record.page.change`: the shifts someone who knew the product before would
# notice, each a Was and a Now with `was_from` and the rows that show it, and each row's `shifts`;
# app/docs/shapes-page.md),
# and terminal recordings (`flow rec`, lib/flowcast.py): an exchange that names a recording carries `cast`, the
# evidence page has frames of kind `cast`, and test-casts/*.cast are served; and API exchanges Flow made itself
# (`flow http`, lib/flowhttp.py): an exchange that names its file carries `http`, and test-http/*.http are kept; and
# the Before pass (`flow before`, lib/flowbefore.py): any frame can carry a `base` twin (the same check seen before
# the change, with `stale`, `steps` and the before it is), each observation says so in `before`, a shift is seen when
# a row that shows it has a current Before, status has `before` (the befores' base and the pass's last run), and
# before-shots/ and before-videos/ are served and before-http/*.http kept; a before report has the run it was (`pass`), a check's
# link to a before names it (`before_pass`) and pairs only with that run, and the pass's status can read `stopped`.
# Also in 26: the Models page's Testing role; an older Flow has no such role, which Settings then leaves out of what
# it gives that machine (shared/models.ts wholeModels).
# 27: what a card owes (`owes`: the reviews not current, the end-to-end pass and why, what a pass can be narrowed
# to), with the card's record of tests in `test` (`changed_since`, a scenario's `gone`) and the evidence page's closed
# line (`record.page.gone`); a review card's findings sent only once confirmed (`findings.unchecked` counts the rest,
# `findings.resolved` what a newer review no longer finds, a finding's `changed`; no `findings.stale`), and its phase
# no longer `reviewing` for reviews of older code; the last attempt that did not finish (`next.last`, a progress's
# `chosen` and `resumed`), and an action's `args` (Start over); a status lists as `applied` only the requests it
# shows; pictures on a finding of your own (a point's `pictures`, the `finding.picture.drop` request); the models
# each tool offers and a typed model checked with it (POST /api/machine/models/check; a stop's and a failed review's
# `model`); and the inbox's answers numbered (`rev`). The app reads each where it is there and falls back where it
# is not, so none of it is held back from an older Flow by level.
# 28: the Models page's Second look role (Bugs, second look, and lanes of one's own set to run there; a lane's
# `runs_on`), Code review one tool with no `mix`, and the tools a machine uses unset meaning the ones installed there.
# An older Flow refuses a setting naming the role, which Settings then leaves out of what it gives that machine
# (shared/models.ts wholeModels); it ignores a lane's `runs_on`, so that lane runs on its main reviewer there.
# 29: an upload's answer (POST .../attachments) carries `path`, where the file was kept on this machine (absolute), and
# an upload with X-Flow-Any-Kind: 1 (a file pasted into a card's terminal) is kept whatever its kind. The app reads
# `path` where it is there; from an older Flow, which gives none, a paste into that card's terminal says the
# machine's Flow needs an update.
# 30: a test waiting on a real service takes a sign-in done on this computer, or the names it asked for (POST
# .../scenarios/<id>/unblock, kinds `sign-in` and `details`), and a step's `asks` say which. An older Flow refuses the
# two kinds and sends no `asks`, so there the app offers only a key or login to paste.
# 31: a merge, Mark done and Delete stop what runs on the card themselves, and their streams say it first (a `stopping`
# line); a PR closed without merging is cleaned up after only once marked done. An older Flow waits for what runs
# before it cleans up, and says nothing meanwhile, so there the app says that it waits.
# 32: a change worked out in a conversation about anything a card shows (POST /api/decisions {task, thread_change: {id,
# answer: make|dismiss|undo}}, and the status's `changes`). An older Flow has neither, so there the rows offer Ask alone.
# 33: the Models section's three groups (Does the work, Checks the work, Small jobs) with the steps under each, a choice
# reaching its own group only, and the second look off ({"runner": "off"}). An older Flow has the seven roles, where the
# plan review and the write-ups follow the work and the second look can't be off, and refuses a setting naming a step it
# doesn't have: Settings gives it the same choice in the roles it has (shared/models.ts wholeModels).
# 34: Antigravity is one of the AI tools. An older Flow refuses a setting or a list of tools that names it: Settings
# leaves it out there (shared/models.ts wholeModels).
# 35: a machine works on so many changes at a time (GET and POST /api/machine/line, POST /api/tasks/<card>/line/first,
# a card's `line` on /api/tasks and in its status, `line` in a machine's capacity), and an app gives way for another
# (POST /api/apps/room, `gave_way` on a card's app). An older Flow starts everything at once and has no number: its
# machine's page shows none.
API_LEVEL = 35


def version(root):
    """The commit flow runs from: the app's record for a bundled copy, else the checkout's HEAD; and API_LEVEL."""
    info = bundled(root)
    if info is not None:
        return {"commit": str(info.get("commit") or ""), "bundled": True, "app_version": info.get("app_version"),
                "api": API_LEVEL}
    head = run(["git", "-C", str(root), "rev-parse", "HEAD"])
    top = run(["git", "-C", str(root), "rev-parse", "--show-toplevel"]).stdout.strip()
    if head.returncode != 0 or Path(top).resolve() != Path(root).resolve():
        return {"commit": "", "bundled": False, "api": API_LEVEL}
    dirty = bool(run(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no"]).stdout.strip())
    return {"commit": head.stdout.strip(), "bundled": False, "dirty": dirty, "api": API_LEVEL}


def check_updates(report, ctx, fetch=True):
    root = ctx["root"]
    info = bundled(root)
    if info is not None:
        report.ok("update", ("came with the Flow app %s" % (info.get("app_version") or "")).strip(), id="update.clone")
        report.ok("update", "Updated with the app (%s)" % (str(info.get("commit") or "?")[:12]), id="update.behind")
        return
    if run(["git", "-C", str(root), "rev-parse", "--git-dir"]).returncode != 0:
        report.warn("update", "this checkout is not a git clone, so `flow update` cannot update it", id="update.clone")
        return
    if fetch:
        run(["git", "-C", str(root), "fetch", "--quiet"], timeout=30)
    behind = run(["git", "-C", str(root), "rev-list", "--count", "HEAD..@{u}"]).stdout.strip()
    if behind.isdigit() and int(behind):
        report.warn("update", "%s commits behind its upstream" % behind, "flow update", id="update.behind",
                    action={"kind": "command", "argv": [str(Path(root) / "bin" / "flow"), "update"]})
    elif behind.isdigit():
        report.ok("update", "up to date", id="update.behind")


def tunnel_config(ctx, host="<this machine>"):
    """An ~/.ssh/config block for the user's own machine that forwards every flow port here."""
    lines = ["Host %s" % host, "  # HostName, User and IdentityFile as you already have them"]
    for port, what in sorted(flow_ports(ctx).items()):
        if "database" in what or what in ("browser vnc", "browser cdp", "mail catcher smtp"):
            continue
        lines.append("  LocalForward %d localhost:%d  # %s" % (port, port, what))
    return "\n".join(lines)


def check_connections(report, ctx):
    """One optional item per ticket source: connected, or how to connect it."""
    import flowtickets
    try:
        found = flowtickets.sources()
    except Exception as e:  # a broken extra source must not stop the rest of doctor
        report.warn("tickets", "the ticket sources could not be loaded: %s" % e, id="connection.sources")
        return
    for source in found:
        item = "connection.%s" % source.name
        path = source.credentials_file()
        creds = source.credentials()
        if creds:
            if os.stat(str(path)).st_mode & 0o077:
                report.warn("tickets", "%s is readable by other users" % path, "chmod 600 %s" % path, id=item,
                            action={"kind": "command", "argv": ["chmod", "600", str(path)]})
                continue
            who = creds.get("account") or {}
            report.ok("tickets", "%s: connected as %s" % (source.title, who.get("name") or who.get("email") or "?"),
                      id=item)
        elif path.exists():
            report.warn("tickets", "%s cannot be read; connect %s again" % (path, source.title),
                        "flow connections connect %s" % source.name, id=item,
                        action={"kind": "form", "step": "connect", "source": source.name})
        else:
            # Optional, so it stays ok; the action still lets the app offer Connect.
            report.ok("tickets", "%s: not connected (optional; tickets then come from Claude's own tools)"
                      % source.title, id=item)
            report.items[-1]["action"] = {"kind": "form", "step": "connect", "source": source.name}


def doctor(ctx, fetch=True):
    report = Report()
    check_tools(report, ctx)
    check_install(report, ctx)
    check_private_folder(report, ctx)
    check_browser(report, ctx)
    check_test_video(report, ctx)
    check_mail(report, ctx)
    check_exposure(report, ctx)
    check_connections(report, ctx)
    check_updates(report, ctx, fetch)
    return report


# --------------------------------------------------------------------------------------- update


def running_tasks(work_dir):
    """Task folders with a live flow process holding a lock."""
    import flowres
    found = []
    for d in flowres.running_cards(work_dir):
        for h in flowres.holders(d, waiting=False):
            if h.get("pid") != os.getpid():
                found.append("%s (pid %d)" % (h.get("folder") or d.name, h["pid"]))
    return sorted(set(found))


def update(ctx, to=None, rollback=False, force=False, auto=False):
    """With `auto` (the timer `flow autoupdate` installs), a running task or a version pinned with --to or --rollback
    returns {"skipped": reason} instead of failing, and nothing is reinstalled when the branch has nothing new."""
    root, state_file = ctx["root"], ctx["state_dir"] / "update.json"
    git = lambda *a: run(["git", "-C", str(root)] + list(a))
    if git("rev-parse", "--git-dir").returncode != 0:
        raise OpsError("%s is not a git clone; reinstall flow with git clone to use `flow update`" % root)
    dirty = git("status", "--porcelain").stdout.strip()
    if dirty:
        raise OpsError("this checkout has local changes, so an update could mix them with new code:\n%s\n"
                       "Commit or remove them first (this clone is meant to follow the repository, not hold edits)."
                       % dirty)
    busy = running_tasks(ctx["work_dir"])
    if auto:
        pinned = git("symbolic-ref", "--quiet", "HEAD").returncode != 0
        if pinned:
            return {"skipped": "pinned at %s by --to or --rollback; run `flow update` to follow the branch again"
                               % git("rev-parse", "--short", "HEAD").stdout.strip()}
        if busy:
            return {"skipped": "flow is running for %s; trying again next time" % ", ".join(busy)}
        r = git("fetch", "--quiet")
        if r.returncode != 0:
            raise OpsError("could not fetch: %s" % (r.stderr or r.stdout).strip())
        if git("rev-list", "--count", "HEAD..@{u}").stdout.strip() == "0":
            return {"skipped": None}
    if busy and not force:
        raise OpsError("flow is running for %s; update when it finishes so no stage runs half old, half new code "
                       "(--force to update anyway)" % ", ".join(busy))
    try:
        state = json.loads(state_file.read_text())
    except (FileNotFoundError, ValueError):
        state = {}
    old = git("rev-parse", "HEAD").stdout.strip()
    branch = git("symbolic-ref", "--quiet", "--short", "HEAD").stdout.strip()
    if branch:
        state["branch"] = branch
    git("fetch", "--quiet")
    if rollback:
        target = state.get("previous")
        if not target:
            raise OpsError("no earlier version recorded; use --to <commit>")
        r = git("checkout", "--quiet", "--detach", target)
    elif to:
        r = git("checkout", "--quiet", "--detach", to)
    else:
        if not branch:
            r = git("checkout", "--quiet", state.get("branch") or "main")
            if r.returncode != 0:
                raise OpsError("could not return to branch %s: %s" % (state.get("branch") or "main", r.stderr.strip()))
        r = git("pull", "--ff-only", "--quiet")
    if r.returncode != 0:
        raise OpsError("update failed, nothing changed: %s" % (r.stderr or r.stdout).strip())
    new = git("rev-parse", "HEAD").stdout.strip()
    if new != old:
        state["previous"] = old
    state["current"] = new
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(json.dumps(state, indent=2) + "\n")
    install = run([str(root / "install.sh")])
    changes = git("log", "--oneline", "%s..%s" % (old, new)).stdout.strip() if new != old else ""
    reverted = git("log", "--oneline", "%s..%s" % (new, old)).stdout.strip() if new != old else ""
    return {"old": old, "new": new, "changes": changes, "reverted": reverted, "install": install}


class OpsError(Exception):
    pass


AUTOUPDATE_LABEL = "dev.flow.update"


def autoupdate_plist(flow_bin, every_minutes, home, path, log):
    """The launchd agent that runs `flow update --auto` every few minutes on a Mac."""
    esc = lambda s: str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key>
  <array><string>%s</string><string>update</string><string>--auto</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key><string>%s</string><key>PATH</key><string>%s</string></dict>
  <key>StartInterval</key><integer>%d</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>%s</string>
  <key>StandardErrorPath</key><string>%s</string>
</dict>
</plist>
""" % (AUTOUPDATE_LABEL, esc(flow_bin), esc(home), esc(path), every_minutes * 60, esc(log), esc(log))


def autoupdate_units(flow_bin, every_minutes, home, path):
    """The systemd service and timer that run `flow update --auto` every few minutes."""
    service = """[Unit]
Description=Pull new flow commits (flow update --auto)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=%s
Environment=PATH=%s
ExecStart=%s update --auto
""" % (home, path, flow_bin)
    timer = """[Unit]
Description=Check for new flow commits every %d minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=%dmin
RandomizedDelaySec=30s

[Install]
WantedBy=timers.target
""" % (every_minutes, every_minutes)
    return {"flow-update.service": service, "flow-update.timer": timer}


# --------------------------------------------------------------------------------------- backups


def backup_private_folder(config_dir, label):
    """Copies the private folder (minus its backups and tracker keys) to .fix-backups/<time>-<label>/ before an agent edits it."""
    config_dir = Path(config_dir)
    # Microseconds in the name: two sessions started in the same second (Done, then a new repair) each get their
    # own backup. The name still sorts by time, and the label stays last for the "-undo" / "-fix" checks.
    while True:
        t = time.time()
        dest = config_dir / ".fix-backups" / ("%s.%06d-%s" % (time.strftime("%Y%m%d-%H%M%S", time.localtime(t)),
                                                              int((t % 1) * 1e6), label))
        if not dest.exists():
            break
    if config_dir.is_dir():
        shutil.copytree(str(config_dir), str(dest), ignore=shutil.ignore_patterns(".fix-backups", "connections"),
                        symlinks=True)
    else:
        dest.mkdir(parents=True)
    os.chmod(str(config_dir), 0o700)
    return dest


def latest_backup(config_dir):
    """The name of the backup an undo would put back (the newest one an agent session made), or None."""
    backups = sorted(p.name for p in (Path(config_dir) / ".fix-backups").glob("*")
                     if p.is_dir() and not p.name.endswith("-undo"))
    return backups[-1] if backups else None


def restore_latest_backup(config_dir):
    """Undoes the last agent session: the folder goes back to the newest backup, and what it was replaced with is
    kept as a backup itself, so an undo can be undone."""
    config_dir = Path(config_dir)
    name = latest_backup(config_dir)
    if not name:
        raise OpsError("no backups in %s" % (config_dir / ".fix-backups"))
    latest = config_dir / ".fix-backups" / name
    backup_private_folder(config_dir, "undo")
    for item in config_dir.iterdir():
        if item.name in (".fix-backups", "connections"):
            continue
        shutil.rmtree(str(item)) if item.is_dir() and not item.is_symlink() else item.unlink()
    for item in latest.iterdir():
        target = config_dir / item.name
        shutil.copytree(str(item), str(target), symlinks=True) if item.is_dir() else shutil.copy2(str(item), str(target))
    shutil.rmtree(str(latest))
    return latest.name


# --------------------------------------------------------------------------------------- sync

MANIFEST_SCRIPT = r'''
import hashlib, json, os, sys
root = os.path.expanduser(sys.argv[1]); skip = set(json.loads(sys.argv[2])); out = {}
if os.path.isdir(root):
    for d, dirs, files in os.walk(root):
        rel_d = os.path.relpath(d, root)
        dirs[:] = [x for x in dirs if (x if rel_d == "." else os.path.join(rel_d, x)).split(os.sep)[0] not in skip]
        for f in files:
            rel = os.path.normpath(os.path.join(rel_d, f))
            if rel.split(os.sep)[0] in skip:
                continue
            with open(os.path.join(d, f), "rb") as fh:
                out[rel] = hashlib.sha256(fh.read()).hexdigest()
print(json.dumps(out))
'''


def local_manifest(config_dir):
    r = run([sys.executable, "-c", MANIFEST_SCRIPT, str(config_dir), json.dumps(sorted(SKIP_SYNC))])
    return json.loads(r.stdout or "{}")


def remote_manifest(host, remote_dir, ssh=None):
    """The private folder's files on `host`, each with its hash. `ssh`: the argv before the host (bin/flow's ssh_cmd);
    left out, a plain ssh that still reaches a machine on remote access through it, never directly (flowlink)."""
    if ssh is None:
        try:
            ssh = ["ssh"] + flowlink.options(host)
        except flowlink.LinkError as e:
            raise OpsError(str(e))
    r = run(list(ssh) + [host, "python3", "-c", quote(MANIFEST_SCRIPT), quote(remote_dir),
                         quote(json.dumps(sorted(SKIP_SYNC)))], timeout=60)
    if r.returncode != 0:
        # Remote access says why in a line of its own, before ssh's: in plain words, in place of both. ssh hides
        # that line on a shared connection that persists (bin/flow's ssh_cmd, or the person's own ssh settings), so
        # when ssh itself failed (255) without it, remote access is asked (flowlink.why).
        said = flowlink.problem(r.stderr) or (flowlink.problem(flowlink.why(host)) if r.returncode == 255 else None)
        raise OpsError(flowlink.sentence(said[0], host) if said else "could not read %s:%s (%s)" % (
            host, remote_dir, (r.stderr or r.stdout).strip()[:300]))
    return json.loads(r.stdout or "{}")


def quote(text):
    return "'" + text.replace("'", "'\"'\"'") + "'"


def secret_files(manifest, config_dir):
    """Files `--no-secrets` leaves out: each stack's login file, env files, and names that say secret/token."""
    names = set()
    for f in Path(config_dir).glob("repos/*/stack/stack.json"):
        try:
            login = json.loads(f.read_text()).get("login_file")
        except ValueError:
            login = None
        if login:
            names.add(str((f.parent / login).relative_to(config_dir)))
    return {p for p in manifest if p in names or p.endswith(".env") or re.search(r"secret|token|credential", p, re.I)}


def sync_hosts(config_dir):
    """The hosts this machine has synced with, in the order they were first synced."""
    try:
        return json.loads((Path(config_dir) / ".sync" / "hosts.json").read_text())
    except (FileNotFoundError, ValueError):
        return []


def remember_sync_host(config_dir, host):
    hosts = sync_hosts(config_dir)
    if host not in hosts:
        path = Path(config_dir) / ".sync" / "hosts.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(hosts + [host]) + "\n")


def sync_state_file(config_dir, host):
    return Path(config_dir) / ".sync" / ("%s.json" % re.sub(r"[^\w.@-]", "_", host))


def stale_hosts(config_dir):
    """Hosts whose copy of the private folder is older than this one: a file here changed, appeared, or went away
    since the last sync with them. Uses only what each sync recorded, so it never connects to them."""
    here = local_manifest(config_dir)
    stale = []
    for host in sync_hosts(config_dir):
        try:
            base = json.loads(sync_state_file(config_dir, host).read_text())
        except (FileNotFoundError, ValueError):
            base = {}
        if here != base:
            stale.append(host)
    return stale


def plan_sync(src, dst, base):
    """What a sync from src to dst would change, given the manifest both had after the last sync (base). A file
    the destination changed since then, or created, is a conflict: copying would lose that change."""
    send = sorted(p for p in src if dst.get(p) != src[p])
    delete = sorted(p for p in dst if p not in src)
    conflicts = sorted(p for p in set(send) | set(delete) if p in dst and dst[p] != base.get(p))
    return {"send": send, "delete": delete, "conflicts": conflicts}
