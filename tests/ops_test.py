#!/usr/bin/python3
"""Tests `flow doctor`, `flow update`, `flow sync` and the fix backups: python3 tests/ops_test.py

HOME is a throwaway folder from the first line on, because `flow update` runs install.sh, which links into
~/bin and the skill folders. `ssh` and `rsync` are stand-ins that treat the host's home as another temp folder.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(tempfile.mkdtemp(prefix="flow-ops-tests-"))
HOME = TMP / "home"
HOME.mkdir()
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_UPDATE_NOTICE="1")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = Path(HERE).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowops  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def ctx(config_dir, **over):
    c = {"root": ROOT, "config": {}, "config_dir": Path(config_dir), "work_dir": TMP / "work",
         "state_dir": TMP / "state", "browser_ports": {"cdp": 9222, "novnc": 6080, "vnc": 5900},
         "known_keys": {"base_branches", "exclude", "browser", "work_dir", "worktree_roots", "codex_model"}}
    c.update(over)
    return c


def levels(report, area=None):
    return [(i["level"], i["message"]) for i in report.items if area is None or i["area"] == area]


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def git_identity_test():
    print("== doctor: git identity")
    gitconfig = HOME / ".gitconfig"
    saved = gitconfig.read_text() if gitconfig.exists() else None
    try:
        if gitconfig.exists():
            gitconfig.unlink()
        r = flowops.Report()
        flowops.check_tools(r, ctx(TMP / "cfg"))
        item = next((i for i in r.items if "commits" in i["message"]), {})
        check(item.get("level") == "fail" and "user.name or user.email" in item["message"]
              and 'git config --global user.email "you@example.com"' in (item.get("fix") or ""),
              "doctor fails when git has no name or email, and gives the commands to set them")
        subprocess.run(["git", "config", "--global", "user.name", "Test Person"], check=True)
        subprocess.run(["git", "config", "--global", "user.email", "test@example.com"], check=True)
        r = flowops.Report()
        flowops.check_tools(r, ctx(TMP / "cfg"))
        check(any(i["level"] == "ok" and "commits as Test Person <test@example.com>" in i["message"] for i in r.items),
              "with both set, doctor says who this machine commits as")
    finally:
        if saved is None:
            gitconfig.unlink() if gitconfig.exists() else None
        else:
            gitconfig.write_text(saved)


def doctor_test():
    print("== doctor: private folder")
    cfg = TMP / "doctor-config"
    write(cfg / "config.json", '{"base_branches": ["main"], "exlcude": []}')
    write(cfg / "machine.json", "{not json")
    write(cfg / "repos/app/repo.json", '{"remote": "acme/app"}')
    write(cfg / "repos/app/stack/stack.json", json.dumps({"web_port_base": 8200, "database": {}, "login_file": "login",
                                                          "overlays": [{"path": "a", "patch": {"file": "a.patch"}}]}))
    write(cfg / "repos/app/stack/compose.yml", 'services:\n  web:\n    ports:\n      - "${FLOW_WEB_PORT}:80"\n')
    login = write(cfg / "repos/app/stack/login", "secret")
    os.chmod(str(login), 0o644)
    write(cfg / "repos/api/repo.json", '{"stack": {"use": "nope"}}')
    write(cfg / "repos/api2/repo.json", "{}")
    write(cfg / "repos/api2/stack/stack.json", json.dumps({"web_port_base": 8200, "database": {}}))
    write(cfg / "repos/api2/stack/compose.yml", 'services:\n  web:\n    ports: ["127.0.0.1:${FLOW_WEB_PORT}:80"]\n')
    os.chmod(str(cfg), 0o755)
    r = flowops.Report()
    flowops.check_private_folder(r, ctx(cfg))
    text = "\n".join("%s %s" % x for x in levels(r))
    check("warn config.json has keys flow does not use: exlcude" in text, "a misspelled setting is reported by name")
    doc = (Path(flowops.__file__).resolve().parent.parent / "shared" / "STACK.md").read_text()
    table = doc.split("## stack.json", 1)[1].strip().split("\n\n", 1)[0]
    documented = {k for row in re.findall(r"(?m)^\| (`[^|]+)\|", table) for k in re.findall(r"`([a-z_]+)`", row)}
    check(documented and documented <= flowops.KNOWN_STACK_KEYS,
          "every stack.json key STACK.md documents is one the doctor knows (missing: %s)"
          % ", ".join(sorted(documented - flowops.KNOWN_STACK_KEYS)))
    check("fail" in text and "machine.json is not valid JSON" in text, "invalid JSON fails with the file named")
    check("readable by other users of this machine" in text, "a private folder others can read is flagged")
    check("publishes a port on every interface" in text and "a.patch does not exist" in text,
          "a stack profile publishing beyond 127.0.0.1, or naming a missing file, fails")
    check("login is readable by other users" in text, "a login file others can read is flagged")
    check("borrows the stack of 'nope'" in text, "borrowing a stack that does not exist fails")
    check("share port base 8200" in text, "two stacks on one port base fail")
    check("api2: stack profile valid" in text, "a correct profile passes")
    # STACK.md's data stores and mocks: a profile with `data` instead of `database` is valid, and a mock's ports
    # (web_port_base + 10 by default) count against other stacks' port bases.
    write(cfg / "repos/shop/repo.json", "{}")
    write(cfg / "repos/shop/stack/stack.json", json.dumps({"web_port_base": 8500, "data": [{"adapter": "redis"}],
                                                           "mocks": [{"name": "mail", "recipe": "mailpit"}],
                                                           "uses": [], "reloads": False}))
    write(cfg / "repos/shop/stack/compose.yml", 'services:\n  web:\n    ports: ["127.0.0.1:${FLOW_WEB_PORT}:80"]\n')
    write(cfg / "repos/blog/repo.json", "{}")
    write(cfg / "repos/blog/stack/stack.json", json.dumps({"web_port_base": 8510, "data": []}))
    write(cfg / "repos/blog/stack/compose.yml", 'services:\n  web:\n    ports: ["127.0.0.1:${FLOW_WEB_PORT}:80"]\n')
    r = flowops.Report()
    flowops.check_private_folder(r, ctx(cfg))
    text = "\n".join("%s %s" % x for x in levels(r))
    check("shop: stack profile valid" in text and "shop/stack.json has keys" not in text,
          "a profile with data stores and mocks is valid")
    check("share port base 8510" in text and "shop (mock mail)" in text, "a mock's port base clashing with another stack fails")
    # What the setup left for the person (left_for_you) rides on the profile's check, for the app's row; a value that
    # is not a list of sentences fails the profile.
    data = json.loads((cfg / "repos/shop/stack/stack.json").read_text())
    write(cfg / "repos/shop/stack/stack.json", json.dumps(dict(data, left_for_you=["Social sign-in needs real keys"])))
    write(cfg / "repos/blog/stack/stack.json", json.dumps({"web_port_base": 8520, "data": [], "left_for_you": "keys"}))
    r = flowops.Report()
    flowops.check_private_folder(r, ctx(cfg))
    shop = [i for i in r.items if i["id"] == "stacks.shop"]
    blog = [i for i in r.items if i["id"] == "stacks.blog"]
    check(shop and shop[0]["level"] == "ok" and shop[0]["notes"] == ["Social sign-in needs real keys"]
          and "notes" not in blog[0] and blog[0]["level"] == "fail" and "'left_for_you' is not a list" in blog[0]["message"]
          and not [i for i in r.items if i["id"] == "stacks.shop.keys"]
          and all("notes" not in i for i in r.items if i["id"] not in ("stacks.shop",)),
          "left_for_you is a known key, carried as the stack check's notes; anything but a list of sentences fails")
    # A compose file that does not load fails the check: a nested ${...} in a YAML flow list, as a stack-init agent
    # once wrote. docker compose reads it when it is here; a stand-in answers as it does when it is not.
    write(cfg / "repos/blog/stack/compose.yml", 'services:\n  web:\n    image: x\n'
          '    env_file: [${FLOW_ENV_FILE:-${FLOW_ROOT}/.env.example}, ${FLOW_SLOT_ENV_FILE}]\n')
    real = flowops.run
    if real(["docker", "compose", "version"], timeout=20).returncode != 0:
        def stand_in(args, **kw):
            if args[:2] == ["docker", "compose"] and "config" in args:
                broken = "${FLOW_ENV_FILE:-${" in open(args[3]).read()
                return subprocess.CompletedProcess(args, 1 if broken else 0, "", "yaml: line 4: did not find expected "
                                                   "',' or ']'" if broken else "")
            return subprocess.CompletedProcess(args, 0, "Docker Compose version v2", "")
        flowops.run = stand_in
    try:
        r = flowops.Report()
        flowops.check_private_folder(r, ctx(cfg))
        text = "\n".join("%s %s" % x for x in levels(r))
        check("fail blog: compose.yml does not load:" in text and "shop: stack profile valid" in text,
              "a compose file that does not parse fails the profile, and the others stay valid")
        flowops.run = lambda args, **kw: subprocess.CompletedProcess(args, 127, "", "docker: not found")
        check(flowops.compose_problem(cfg / "repos/shop/stack/compose.yml") is None,
              "without docker compose (and no YAML module to parse with) the check says nothing rather than guess")
    finally:
        flowops.run = real


def exposure_test():
    print("== doctor: ports reachable from other machines")
    cfg = TMP / "exposure-config"
    write(cfg / "repos/app/stack/stack.json", json.dumps({"web_port_base": 8200, "db_port_base": 5500, "slots": 2,
                                                          "database": {}}))
    real = flowops.listeners
    flowops.listeners = lambda: [("127.0.0.1", 8201), ("0.0.0.0", 5502), ("::", 6080), ("0.0.0.0", 22)]
    try:
        r = flowops.Report()
        flowops.check_exposure(r, ctx(cfg))
    finally:
        flowops.listeners = real
    fails = [m for lvl, m in levels(r, "security") if lvl == "fail"]
    check(len(fails) == 2 and any("app slot 2 database listens on 0.0.0.0:5502" in m for m in fails)
          and any("browser novnc" in m for m in fails),
          "flow ports listening beyond loopback fail; loopback and other services (SSH) are fine")
    tunnel = flowops.tunnel_config(ctx(cfg), "droplet")
    check("LocalForward 8201 localhost:8201" in tunnel and "LocalForward 6080" in tunnel and "5501" not in tunnel
          and "9222" not in tunnel, "the tunnel config forwards the slots and noVNC, not databases or the debug port")
    write(cfg / "repos/app/stack/stack.json", json.dumps({"web_port_base": 8200, "slots": 1, "database": {},
                                                          "mail": {"smtp_port": 1025, "ui_port": 8025}}))
    real_platform, real_gateway = sys.platform, flowops.docker_gateway
    sys.platform, flowops.docker_gateway = "linux", lambda: "172.17.0.1"
    flowops.listeners = lambda: [("127.0.0.1", 1025), ("172.17.0.1", 1025), ("127.0.0.1", 8025), ("0.0.0.0", 8025)]
    try:
        r = flowops.Report()
        flowops.check_exposure(r, ctx(cfg))
        tunnel = flowops.tunnel_config(ctx(cfg), "droplet")
    finally:
        sys.platform, flowops.docker_gateway, flowops.listeners = real_platform, real_gateway, real
    fails = [m for lvl, m in levels(r, "security") if lvl == "fail"]
    check(fails == ["mail catcher inbox listens on 0.0.0.0:8025, reachable from other machines"],
          "on Linux the mail catcher's ports count as flow's: the Docker gateway is local, every interface is not")
    check("LocalForward 8025 localhost:8025" in tunnel and "1025" not in tunnel,
          "the tunnel config forwards the mail inbox, not SMTP")


def root_check_test():
    print("== doctor: flow run as root on Linux")
    import flowcapacity
    items = {}
    for platform, euid in (("linux", 0), ("linux", 1000), ("darwin", 0), ("darwin", 501)):
        r = flowops.Report()
        flowops.check_root(r, platform=platform, euid=euid)
        items[(platform, euid)] = r.items
    root = items[("linux", 0)]
    check(len(root) == 1 and root[0]["id"] == "security.root" and root[0]["level"] == "warn"
          and root[0]["required"] is False and "root" in root[0]["message"]
          and "can change anything on this machine" in root[0]["message"] and "regular user is safer" in root[0]["message"],
          "as root on Linux: a warning, not required, that says its agents can change anything and a regular user is safer")
    user = items[("linux", 1000)]
    check(len(user) == 1 and user[0]["id"] == "security.root" and user[0]["level"] == "ok",
          "as a regular user on Linux: the same item, fine")
    check(items[("darwin", 0)] == [] and items[("darwin", 501)] == [], "on a Mac: no item at all, whoever runs it")
    # What another machine's page and placement read from it (flowcapacity.doctor).
    r = flowops.Report()
    flowops.check_root(r, platform="linux", euid=0)
    r.warn("tools", "ngrok is not installed", id="tool.ngrok")
    real = flowops.doctor
    flowops.doctor = lambda c, fetch=True: r
    try:
        placed = flowcapacity.doctor(ctx(TMP / "cfg"))
    finally:
        flowops.doctor = real
    check(placed == {"ok": True, "failing": [], "warnings": ["security.root"]},
          "placement still sends work there, and the machine's report carries the warning for its page (%r)" % placed)


def browser_check_test():
    print("== doctor: browser mode")
    for platform, ssh, mode, expect in (("linux", "", "chrome-extension", "is not a Mac"),
                                        ("darwin", "1 2 3 4", "chrome-extension", "is an SSH session"),
                                        ("darwin", "", "cdp-container", "needs Linux host networking")):
        real = sys.platform
        sys.platform = platform
        os.environ["SSH_CONNECTION"] = ssh
        try:
            r = flowops.Report()
            flowops.check_browser(r, ctx(TMP, config={"browser": mode}))
        finally:
            sys.platform = real
            os.environ.pop("SSH_CONNECTION", None)
        check(any(expect in m for _, m in levels(r)), "%s on %s%s is flagged" % (mode, platform, " over SSH" if ssh else ""))


def test_video_check_test():
    print("== doctor: test video")
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(TMP / "pw-cache")
    try:
        r = flowops.Report()
        flowops.check_test_video(r, ctx(TMP, config={"browser": "cdp-local", "playwright_mcp": "@playwright/mcp@9.9.9"}))
        check(any(lvl == "warn" and "records no video" in m for lvl, m in levels(r, "test video"))
              and any("npx -y @playwright/mcp@9.9.9 install-browser ffmpeg" in (i.get("fix") or "") for i in r.items),
              "doctor warns when the Playwright MCP has no ffmpeg, with the install command for flow's version")
        (TMP / "pw-cache" / "ffmpeg-1013").mkdir(parents=True)
        r = flowops.Report()
        flowops.check_test_video(r, ctx(TMP, config={"browser": "cdp-local"}))
        check(levels(r, "test video") == [("ok", "the Playwright MCP can record video")],
              "with Playwright's ffmpeg in place, doctor says it can record")
    finally:
        os.environ.pop("PLAYWRIGHT_BROWSERS_PATH", None)


def backup_test():
    print("== fix backups")
    cfg = TMP / "backup-config"
    write(cfg / "config.json", '{"a": 1}')
    write(cfg / "repos/app/notes.md", "keep me\n")
    first = flowops.backup_private_folder(cfg, "fix")
    write(cfg / "config.json", '{"a": 2}')
    (cfg / "repos/app/notes.md").unlink()
    write(cfg / "new.txt", "agent made this")
    name = flowops.restore_latest_backup(cfg)
    check(name == first.name and (cfg / "config.json").read_text() == '{"a": 1}' and (cfg / "repos/app/notes.md").exists()
          and not (cfg / "new.txt").exists(), "undo puts the folder back as it was before the session")
    undo = [p for p in (cfg / ".fix-backups").iterdir() if p.name.endswith("-undo")]
    check(undo and (undo[0] / "new.txt").exists(), "what the undo replaced is kept, so an undo can be undone")
    cfg = TMP / "backup-keys-config"
    write(cfg / "config.json", '{"a": 1}')
    write(cfg / "connections/linear.json", '{"key": "secret"}')
    second = flowops.backup_private_folder(cfg, "fix")
    flowops.restore_latest_backup(cfg)
    check(not (second / "connections").exists() and (cfg / "connections/linear.json").exists()
          and "connections" in flowops.SKIP_SYNC, "tracker keys stay out of backups and syncs, and an undo keeps them")
    cfg = TMP / "backup-same-second"
    write(cfg / "config.json", '{"a": 1}')
    real = flowops.time.time
    flowops.time.time = lambda: 1765600000.25  # every call in the same instant: the worst case for names
    try:
        a = flowops.backup_private_folder(cfg, "fix")
        write(cfg / "config.json", '{"a": 2}')
        flowops.time.time = lambda: 1765600000.75  # later in the same second
        b = flowops.backup_private_folder(cfg, "fix")
    finally:
        flowops.time.time = real
    check(a != b and a.is_dir() and b.is_dir() and flowops.latest_backup(cfg) == b.name and b.name.endswith("-fix"),
          "two sessions started in the same second each get their own backup, and the later one is the latest")


def connections_check_test():
    print("== doctor: one optional item per ticket source")
    cfg = TMP / "conn-config"
    saved = os.environ.get("FLOW_CONFIG_DIR")
    os.environ["FLOW_CONFIG_DIR"] = str(cfg)
    try:
        r = flowops.Report()
        flowops.check_connections(r, ctx(cfg))
        item = {i["id"]: i for i in r.items}.get("connection.linear", {})
        check(item.get("level") == "ok" and item["required"] is False
              and item["action"] == {"kind": "form", "step": "connect", "source": "linear"},
              "a source that is not connected is fine, and offers Connect")
        creds = write(cfg / "connections/linear.json", '{"key": "lin-secret-key", "account": {"name": "Ada"}}')
        os.chmod(str(creds), 0o644)
        r = flowops.Report()
        flowops.check_connections(r, ctx(cfg))
        item = {i["id"]: i for i in r.items}.get("connection.linear", {})
        check(item.get("level") == "warn" and item["action"]["argv"] == ["chmod", "600", str(creds)],
              "a key file others can read is a warning with the chmod that fixes it")
        os.chmod(str(creds), 0o600)
        r = flowops.Report()
        flowops.check_connections(r, ctx(cfg))
        item = {i["id"]: i for i in r.items}.get("connection.linear", {})
        check(item.get("level") == "ok" and "connected as Ada" in item["message"] and item["action"] is None
              and "lin-secret-key" not in json.dumps(r.items),
              "a connected source names the account, never the key")
    finally:
        if saved is None:
            os.environ.pop("FLOW_CONFIG_DIR", None)
        else:
            os.environ["FLOW_CONFIG_DIR"] = saved


def plan_test():
    print("== sync planning")
    base = {"a": "1", "b": "1", "c": "1"}
    src = {"a": "2", "b": "1", "d": "1"}
    dst = {"a": "1", "b": "9", "c": "1", "e": "1"}
    plan = flowops.plan_sync(src, dst, base)
    check(plan["send"] == ["a", "b", "d"] and plan["delete"] == ["c", "e"], "changed and new files are sent, removed ones deleted")
    check(plan["conflicts"] == ["b", "e"], "a file changed or created on the other side since the last sync is a conflict")
    check(flowops.plan_sync({"x": "1"}, {}, {})["conflicts"] == [], "a first sync to an empty machine has no conflicts")


def make_fakes():
    """ssh and rsync stand-ins: the host's home is REMOTE_HOME; commands run there with sh."""
    fake_bin = TMP / "fakebin"
    fake_bin.mkdir(exist_ok=True)
    remote = TMP / "remote-home"
    remote.mkdir(exist_ok=True)
    (fake_bin / "ssh").write_text("""#!/bin/sh
while [ "${1#-}" != "$1" ]; do case "$1" in -o) shift 2 ;; *) shift ;; esac; done
host="$1"; shift
# A real remote machine has its own PATH; this one finds the test's stand-ins first, never the flow under test.
cd "%s" && HOME="%s" PATH="%s:$PATH" exec sh -c "$*"
""" % (remote, remote, fake_bin))
    (fake_bin / "rsync").write_text("""#!/usr/bin/python3
import os, sys
remote = %r
args = []
for a in sys.argv[1:]:
    if ":" in a and not a.startswith("-") and not a.startswith("/"):
        path = a.split(":", 1)[1]
        a = os.path.join(remote, path[2:]) if path.startswith("~/") else path
    args.append(a)
os.execv("/usr/bin/rsync", ["rsync"] + args)
""" % str(remote))
    for f in ("ssh", "rsync"):
        os.chmod(str(fake_bin / f), 0o755)
    return fake_bin, remote


def flow(*args, env=None):
    e = dict(os.environ, **(env or {}))
    r = subprocess.run([str(ROOT / "bin" / "flow")] + list(args), capture_output=True, text=True, env=e, stdin=subprocess.DEVNULL)
    return r.returncode, r.stdout + r.stderr


def sync_test():
    print("== sync between two machines")
    if not Path("/usr/bin/rsync").exists():
        check(False, "rsync is installed for the sync test")
        return
    fake_bin, remote = make_fakes()
    cfg = TMP / "sync-config"
    write(cfg / "config.json", '{"codex_effort": "high"}')
    write(cfg / "machine.json", '{"work_dir": "~/work-mac"}')
    write(cfg / "repos/app/repo.json", '{"remote": "acme/app"}')
    write(cfg / "repos/app/notes.md", "rule 1\n")
    write(cfg / "repos/app/stack/stack.json", '{"web_port_base": 8200, "database": {}, "login_file": "test-login"}')
    write(cfg / "repos/app/stack/test-login", "user:pass\n")
    env = {"FLOW_CONFIG_DIR": str(cfg), "PATH": "%s:%s" % (fake_bin, os.environ["PATH"])}
    rc, out = flow("sync", "push", "droplet", "--yes", env=env)
    there = remote / ".config" / "flow"
    check(rc == 0 and (there / "repos/app/notes.md").read_text() == "rule 1\n" and (there / "repos/app/stack/test-login").exists(),
          "a first push copies the private folder")
    check(not (there / "machine.json").exists(), "machine.json never syncs")
    check(flowops.sync_hosts(cfg) == ["droplet"] and flowops.stale_hosts(cfg) == [],
          "a push remembers the host, and right after it the host is not stale")
    write(cfg / "repos/app/notes.md", "rule 1\nrule 1b\n")
    write(cfg / "machine.json", '{"work_dir": "~/work-mac", "browser": "chrome-extension"}')
    check(flowops.stale_hosts(cfg) == ["droplet"], "editing a synced file makes the host stale; machine.json does not")
    rc, out = flow("sync", "push", "--yes", env=env)
    check(rc == 0 and "== droplet" in out and "droplet is up to date" in out
          and (there / "repos/app/notes.md").read_text() == "rule 1\nrule 1b\n" and flowops.stale_hosts(cfg) == [],
          "`flow sync push` with no host pushes to every remembered host")
    write(cfg / "repos/app/notes.md", "rule 1\n")
    flow("sync", "push", "--yes", env=env)
    write(cfg / "machine.json", '{"work_dir": "~/work-mac"}')
    write(there / "machine.json", '{"work_dir": "~/work-droplet"}')
    rc, out = flow("sync", "push", "droplet", "--yes", env=env)
    check(rc == 0 and "Nothing to sync" in out and json.loads((there / "machine.json").read_text())["work_dir"] == "~/work-droplet",
          "with nothing changed there is nothing to sync, and the other machine's machine.json is left alone")
    write(there / "repos/app/notes.md", "rule 1\nrule from a fix on the droplet\n")
    write(cfg / "repos/app/notes.md", "rule 1\nrule 2\n")
    rc, out = flow("sync", "push", "droplet", "--yes", env=env)
    check(rc == 1 and "changed on the other side" in out and "fix on the droplet" in (there / "repos/app/notes.md").read_text(),
          "a push stops instead of overwriting a file changed on the other machine since the last sync")
    rc, out = flow("sync", "pull", "droplet", "--yes", "--force", env=env)
    check(rc == 0 and "fix on the droplet" in (cfg / "repos/app/notes.md").read_text()
          and json.loads((cfg / "machine.json").read_text())["work_dir"] == "~/work-mac",
          "a pull brings the other machine's change back, keeping this machine's machine.json")
    write(cfg / "repos/app/notes.md", "merged\n")
    (cfg / "repos/app/stack/test-login").write_text("user:newpass\n")
    rc, out = flow("sync", "push", "droplet", "--yes", "--no-secrets", env=env)
    check(rc == 0 and (there / "repos/app/notes.md").read_text() == "merged\n"
          and (there / "repos/app/stack/test-login").read_text() == "user:pass\n",
          "--no-secrets sends the rest and leaves the login file alone")
    (cfg / "repos/app/notes.md").unlink()
    rc, out = flow("sync", "push", "droplet", "--yes", env=env)
    check(rc == 0 and not (there / "repos/app/notes.md").exists() and "- repos/app/notes.md" in out,
          "a file removed here is removed there, and the preview says so")
    rc, out = flow("sync", "pull", "droplet", "--data", env=env)
    check(rc == 2, "--data and --code are refused on a pull")
    write(HOME / "app" / ".env", "ENCRYPTION_KEY=abc\n")
    write(cfg / "repos/app/stack/stack.json", '{"web_port_base": 8200, "database": {}, "login_file": "test-login", '
                                              '"env_file": "~/app/.env"}')
    stack_env = dict(env, FLOW_STACK_BIN="/usr/bin/false")
    rc, out = flow("sync", "push", "droplet", "--yes", "--data", env=stack_env)
    sent = remote / "app" / ".env"
    check(rc == 0 and sent.read_text() == "ENCRYPTION_KEY=abc\n" and (sent.stat().st_mode & 0o777) == 0o600
          and "sent ~/app/.env (owner-only)" in out and "no baseline here to send" in out,
          "--data sends the stack's env file to the same path there, owner-only, even with no baseline to send")
    rc, out = flow("sync", "push", "droplet", "--yes", "--data", env=stack_env)
    check(rc == 0 and "already the same" in out, "an env file that already matches is not sent again")
    sent.write_text("ENCRYPTION_KEY=theirs\n")
    rc, out = flow("sync", "push", "droplet", "--yes", "--data", env=stack_env)
    check(rc == 0 and sent.read_text() == "ENCRYPTION_KEY=theirs\n" and "left as it is" in out,
          "a different env file there is never replaced without asking, since data there may use its keys")
    write(cfg / "repos/app/stack/stack.json", '{"web_port_base": 8200, "database": {}, "login_file": "test-login", '
                                              '"volumes": [{"volume": "hsm", "baseline_from": {"service": "api", "path": "/hsm"}}]}')
    stack_bin = fake_bin / "fake-stack-export"
    stack_bin.write_text("""#!/bin/sh
# flow stack --stack app baseline export <dump> hsm=<tar>
echo dump > "$5"; echo tar > "${6#hsm=}"
""")
    os.chmod(str(stack_bin), 0o755)
    imported = TMP / "imported.txt"
    (fake_bin / "flow").write_text("""#!/bin/sh
# flow stack --stack app baseline import <dump> hsm=<tar>: records whether both files are really there
[ -f "$6" ] && [ -f "${7#hsm=}" ] && echo "both files found" > %s
""" % imported)
    os.chmod(str(fake_bin / "flow"), 0o755)
    (fake_bin / "bash").write_text('#!/bin/sh\n[ "$1" = "-lc" ] && shift\nexec sh -c "$1"\n')
    os.chmod(str(fake_bin / "bash"), 0o755)
    rc, out = flow("sync", "push", "droplet", "--yes", "--data", env=dict(env, FLOW_STACK_BIN=str(stack_bin)))
    check(rc == 0 and "Sent 1 baseline" in out and imported.exists(),
          "--data imports the baseline there from the files it sent, volume archives included")
    write(cfg / "repos/app/stack/stack.json", json.dumps({
        "web_port_base": 8200, "login_file": "test-login",
        "data": [{"adapter": "postgres"}, {"adapter": "redis", "id": "cache"}, {"adapter": "mongo", "baseline": "empty"}],
        "volumes": [{"volume": "hsm", "baseline_from": {"service": "api", "path": "/hsm"}}]}))
    stack_bin.write_text("""#!/bin/sh
# flow stack --stack app baseline export <id>=<file>...: every store has a baseline here except mongo
shift 4; echo "$*" > %s
for a in "$@"; do case "$a" in mongo=*) ;; *) echo data > "${a#*=}" ;; esac; done
""" % (TMP / "exported.txt"))
    imported.unlink()
    (fake_bin / "flow").write_text("""#!/bin/sh
# flow stack --stack app baseline import <id>=<file>...: records each name whose file is really there
shift 4; for a in "$@"; do [ -f "${a#*=}" ] && echo "${a%%%%=*}"; done > %s
""" % imported)
    os.chmod(str(fake_bin / "flow"), 0o755)
    rc, out = flow("sync", "push", "droplet", "--yes", "--data", env=dict(env, FLOW_STACK_BIN=str(stack_bin)))
    exported = (TMP / "exported.txt").read_text().split()
    check(rc == 0 and [a.split("=")[0] for a in exported] == ["db", "cache", "mongo", "hsm"]
          and exported[1].endswith("/cache.baseline") and exported[3].endswith("/hsm.tar"),
          "--data with several stores exports each as <id>=<file>, the first one included, beside the volumes")
    check(imported.exists() and imported.read_text().split() == ["db", "cache", "hsm"],
          "and imports each one it sent by the same name there, leaving out a store with no baseline here")
    for f in ("flow", "bash"):
        (fake_bin / f).unlink()


def update_test():
    print("== update")
    origin = TMP / "origin"
    work = TMP / "seed"
    work.mkdir()
    write(work / "install.sh", "#!/bin/sh\necho installed > \"$HOME/installed-from-$(basename \"$(dirname \"$0\")\")\"\n")
    os.chmod(str(work / "install.sh"), 0o755)
    write(work / "VERSION", "1\n")
    g = lambda cwd, *a: subprocess.run(["git", "-C", str(cwd)] + list(a), capture_output=True, text=True, check=True).stdout.strip()
    g(work, "init", "-q")
    g(work, "add", ".")
    g(work, "commit", "-qm", "v1")
    subprocess.run(["git", "clone", "-q", "--bare", str(work), str(origin)], check=True)
    clone = TMP / "flow-clone"
    subprocess.run(["git", "clone", "-q", str(origin), str(clone)], check=True)
    v1 = g(clone, "rev-parse", "HEAD")
    write(work / "VERSION", "2\n")
    g(work, "commit", "-qam", "v2: better reviews")
    g(work, "push", "-q", str(origin), "HEAD:main")
    c = ctx(TMP / "cfg", root=clone)
    result = flowops.update(c)
    check((clone / "VERSION").read_text() == "2\n" and "v2: better reviews" in result["changes"]
          and (HOME / "installed-from-flow-clone").exists(), "update pulls, lists what changed, and reruns install.sh")
    result = flowops.update(c, rollback=True)
    check((clone / "VERSION").read_text() == "1\n" and result["new"] == v1 and "v2" in result["reverted"],
          "--rollback returns to the version before the last update")
    result = flowops.update(c)
    check((clone / "VERSION").read_text() == "2\n" and g(clone, "symbolic-ref", "--short", "HEAD") == "main",
          "the next update returns to the branch and its newest version")
    write(clone / "VERSION", "local edit\n")
    try:
        flowops.update(c)
        check(False, "a checkout with local edits is not updated")
    except flowops.OpsError as e:
        check("local changes" in str(e), "a checkout with local edits is not updated")
    g(clone, "checkout", "--", "VERSION")
    lock = write(TMP / "work" / "some-task" / ".lock", "%d run\n" % os.getppid())
    try:
        flowops.update(c)
        check(False, "update waits while a flow task is running")
    except flowops.OpsError as e:
        check("some-task" in str(e) and "--force" in str(e), "update waits while a flow task is running")
    auto = flowops.update(c, auto=True)
    check(auto.get("skipped", "").startswith("flow is running for some-task"),
          "the timer's update skips a running task instead of failing, to try again next time")
    lock.unlink()
    (HOME / "installed-from-flow-clone").unlink()
    check(flowops.update(c, auto=True) == {"skipped": None} and not (HOME / "installed-from-flow-clone").exists(),
          "the timer's update does nothing, not even install.sh, when the branch has nothing new")
    write(work / "VERSION", "3\n")
    g(work, "commit", "-qam", "v3: faster walk")
    g(work, "push", "-q", str(origin), "HEAD:main")
    result = flowops.update(c, auto=True)
    check((clone / "VERSION").read_text() == "3\n" and "v3: faster walk" in result["changes"]
          and (HOME / "installed-from-flow-clone").exists(), "the timer's update pulls a new commit and reruns install.sh")
    flowops.update(c, rollback=True)
    write(work / "VERSION", "4\n")
    g(work, "commit", "-qam", "v4")
    g(work, "push", "-q", str(origin), "HEAD:main")
    auto = flowops.update(c, auto=True)
    check((clone / "VERSION").read_text() == "2\n" and "pinned at" in auto.get("skipped", ""),
          "the timer's update leaves a version pinned by --rollback alone")
    units = flowops.autoupdate_units(Path("/opt/flow/bin/flow"), 7, Path("/home/me"), "/usr/bin:/bin")
    check("ExecStart=/opt/flow/bin/flow update --auto" in units["flow-update.service"]
          and "Environment=HOME=/home/me" in units["flow-update.service"]
          and "OnUnitActiveSec=7min" in units["flow-update.timer"] and "WantedBy=timers.target" in units["flow-update.timer"],
          "autoupdate's units run `flow update --auto` with the user's HOME and PATH, on the chosen interval")
    plist = flowops.autoupdate_plist(Path("/Users/me/flow/bin/flow"), 5, Path("/Users/me"), "/opt/homebrew/bin:/usr/bin",
                                     Path("/Users/me/Library/Logs/flow-update.log"))
    import plistlib
    data = plistlib.loads(plist.encode())
    check(data["ProgramArguments"] == ["/Users/me/flow/bin/flow", "update", "--auto"] and data["StartInterval"] == 300
          and data["EnvironmentVariables"]["PATH"] == "/opt/homebrew/bin:/usr/bin" and data["Label"] == "dev.flow.update",
          "on a Mac, autoupdate's launchd agent runs `flow update --auto` with the user's PATH every interval")
    detect = dict((name, signed_in) for name, signed_in, _ in flowops.SIGN_INS)
    done = lambda out, rc=0: subprocess.CompletedProcess([], rc, out, "")
    check(detect["claude"](done('{"loggedIn": true}')) and not detect["claude"](done('{"loggedIn": false}'))
          and not detect["claude"](done("not json")) and detect["codex"](done("Logged in using ChatGPT"))
          and not detect["codex"](done("Not logged in", 1)) and not detect["gh"](done("", 1)),
          "sign-in status is read from `claude auth status`, `codex login status` and `gh auth status`")


def session_test():
    print("== fix and stack init sessions")
    fake_bin = TMP / "fakeclaude"
    fake_bin.mkdir()
    rec = TMP / "claude-call.json"
    (fake_bin / "claude").write_text("""#!/usr/bin/python3
import json, os, sys
json.dump({"args": sys.argv[1:], "cwd": os.getcwd(), "worktree": os.environ.get("FLOW_WORKTREE")}, open(%r, "w"))
""" % str(rec))
    os.chmod(str(fake_bin / "claude"), 0o755)
    cfg = TMP / "session-config"
    write(cfg / "config.json", '{"bogus_key": 1}')
    env = {"FLOW_CONFIG_DIR": str(cfg), "FLOW_CLAUDE_BIN": str(fake_bin / "claude")}
    rc, out = flow("fix", "the", "slot", "will", "not", "start", env=env)
    call = json.loads(rec.read_text())
    prompt = call["args"][-1]
    check(rc == 0 and "skills/flow-repair/SKILL.md" in prompt and "bogus_key" in prompt
          and "The user says: the slot will not start" in prompt and call["worktree"] == str(cfg),
          "flow fix starts Claude on the repair skill with doctor's findings, the user's words, and the folder as its workspace")
    check(any(p.name.endswith("-fix") for p in (cfg / ".fix-backups").iterdir()) and "--undo" in prompt,
          "the folder is backed up before the session, and the prompt says how to undo")
    repo = TMP / "some-app"
    repo.mkdir()
    subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
    subprocess.run(["git", "-C", str(repo), "remote", "add", "origin", "git@github.com:acme/some-app.git"], check=True)
    write(cfg / "repos/other/stack/stack.json", '{"web_port_base": 8300, "db_port_base": 5600}')
    e = dict(os.environ, **env)
    r = subprocess.run([str(ROOT / "bin" / "flow"), "stack", "init", "use", "the", "payment", "sandbox"], cwd=str(repo),
                       capture_output=True, text=True, env=e)
    prompt = json.loads(rec.read_text())["args"][-1]
    check(r.returncode == 0 and "skills/stack-init/SKILL.md" in prompt and str(cfg / "repos" / "some-app") in prompt
          and '"remote": "acme/some-app"' in prompt and "other: web 8300, db 5600" in prompt
          and "use the payment sandbox" in prompt,
          "flow stack init names where to write, the port bases taken, and the user's request")
    write(cfg / "repos/some-app/repo.json", '{"remote": "acme/some-app"}')
    write(cfg / "repos/some-app/stack/stack.json", '{"web_port_base": 8400, "database": {}}')
    r = subprocess.run([str(ROOT / "bin" / "flow"), "stack", "init"], cwd=str(repo), capture_output=True, text=True, env=e)
    check(r.returncode == 1 and "--refresh" in r.stderr, "init refuses to replace an existing profile without --refresh")


def doctor_data_test():
    print("== doctor: every item as data, with an id, whether setup needs it, and the fix this machine can run")
    fake = TMP / "doctor-bin"
    fake.mkdir(exist_ok=True)
    for name in ("git", "python3"):
        os.symlink(shutil.which(name), str(fake / name))
    (fake / "gh").write_text("#!/bin/sh\nexit 1\n")
    os.chmod(str(fake / "gh"), 0o755)
    saved = os.environ["PATH"]
    os.environ["PATH"] = str(fake)
    try:
        r = flowops.Report()
        flowops.check_tools(r, ctx(TMP / "cfg"))
    finally:
        os.environ["PATH"] = saved
    items = {i["id"]: i for i in r.items}
    claude = items.get("tool.claude", {})
    check(claude.get("level") == "fail" and claude["required"] and claude["action"] == {
        "kind": "install", "step": "claude", "argv": [str(ROOT / "scripts" / "setup-machine.sh"), "--only", "claude",
                                                      "--json"]}, "a missing required tool says which setup step installs it")
    check(items.get("tool.ffmpeg", {}).get("required") is False and items["tool.ffmpeg"]["action"]["step"] == flowops.TOOL_STEPS["ffmpeg"]
          and items.get("tool.npx", {}).get("required") is True and items["tool.npx"]["action"]["step"] == "node",
          "optional tools are not required, except Node, which the test pass needs")
    check(items.get("tool.git", {}).get("level") == "ok" and items["tool.git"]["action"] is None,
          "an item that is fine offers no action")
    gh = items.get("signin.gh", {})
    check(gh.get("level") == "fail" and gh["required"] and gh["action"]["kind"] == "signin"
          and gh["action"]["argv"][:3] == ["gh", "auth", "login"] and gh["fix"] == "gh auth login",
          "a missing sign-in offers the sign-in command, and keeps its fix text")
    check(items.get("git.identity", {}).get("required") is True, "the git identity is its own required item")
    # A status command that doesn't answer in time: flow can't tell, and says that, not "not signed in".
    real_run = flowops.run
    flowops.run = lambda args, **kw: (subprocess.CompletedProcess(args, 124, "", "timed out") if args[:3] == ["gh", "auth", "status"]
                                      else real_run(args, **kw))
    os.environ["PATH"] = str(fake)
    try:
        r = flowops.Report()
        flowops.check_tools(r, ctx(TMP / "cfg"))
    finally:
        os.environ["PATH"] = saved
        flowops.run = real_run
    gh = {i["id"]: i for i in r.items}.get("signin.gh", {})
    check(gh.get("level") == "fail" and "did not answer within 20 seconds" in gh["message"]
          and "not signed in" not in gh["message"], "a sign-in check that times out says so, not that you are signed out")
    report = flowops.doctor(ctx(TMP / "nothing-here"), fetch=False)
    ids = [i["id"] for i in report.items]
    kinds = {"install", "signin", "command", "form", "open"}
    check(all(isinstance(i["required"], bool) and not i["id"].endswith(".other") for i in report.items)
          and all(i["action"] is None or i["action"]["kind"] in kinds for i in report.items),
          "every item of a whole doctor run has a known id, a required flag, and an action of a known kind")
    check("settings.folder" in ids and "install.link" in ids and "security.exposure" in ids,
          "the private folder, the install and the network check are items with stable ids")
    text = report.render()
    check(not any(x in text for x in ("tool.", "signin.", "install.link", "required")),
          "the text output shows none of it")
    code, out = flow("doctor", "--json", "--offline")
    data = json.loads(out[out.index("["):])
    check(data and all({"id", "required", "action", "level", "area", "message", "fix"} <= set(i) for i in data)
          and {"install.link", "install.skills.claude", "install.skills.codex"} <= {i["id"] for i in data},
          "flow doctor --json --offline gives every item with its id, required flag and action")


def setup_script_test():
    print("== setup-machine.sh: --only, --json, Homebrew without prompts, sudo through SUDO_ASKPASS")
    script = (ROOT / "scripts" / "setup-machine.sh").read_text()
    steps = {}
    for line in script.splitlines():
        for var in ("MAC_STEPS", "LINUX_STEPS"):
            if line.startswith(var + "="):
                steps[var] = line.split("=", 1)[1].strip('"').split()
    mine = steps["MAC_STEPS" if sys.platform == "darwin" else "LINUX_STEPS"]
    check(set(flowops.TOOL_STEPS.values()) | {"orbstack", "playwright-ffmpeg"} <= set(steps["MAC_STEPS"]) | set(steps["LINUX_STEPS"])
          and set(flowops.TOOL_STEPS.values()) <= set(mine),
          "every step doctor offers is one setup-machine.sh runs on this system")
    # Stand-ins: a PATH of only the shell tools the script uses plus logging brew, npm, npx and curl, and a uname
    # that names the system under test, so the macOS and Debian paths run on any machine.
    base = TMP / "setup-base"
    base.mkdir()
    for name in ("sh", "sed", "tr", "head", "grep", "ls", "id", "cat", "cut", "env"):
        os.symlink(shutil.which(name), str(base / name))
    log = TMP / "setup.log"

    def tools(name, system, brew=True, brew_fails=False, arch="x86_64", extra=()):
        d = TMP / ("setup-" + name)
        d.mkdir()
        logged = ["npm", "npx", "curl", "dpkg"] + (["brew"] if brew else []) + list(extra)
        for t in logged:
            write(d / t, '#!/bin/sh\necho "%s $*" >> "%s"\n%s' % (t, log, "exit 3\n" if t == "brew" and brew_fails else ""))
        write(d / "uname", '#!/bin/sh\n[ "$1" = -m ] && echo %s || echo %s\n' % (arch, system))
        write(d / "node", "#!/bin/sh\necho v22.1.0\n")
        for f in d.iterdir():
            os.chmod(str(f), 0o755)
        return "%s:%s" % (d, base)

    def run(path, *args, env=None, script_text=None):
        home = TMP / "setup-home"
        shutil.rmtree(str(home), ignore_errors=True)
        home.mkdir()
        if log.exists():
            log.unlink()
        target = ROOT / "scripts" / "setup-machine.sh"
        if script_text is not None:
            target = write(TMP / "setup-machine.sh", script_text)
        r = subprocess.run(["/bin/sh", str(target)] + list(args), capture_output=True, text=True,
                           env=dict({"HOME": str(home), "PATH": path}, **(env or {})))
        ran = log.read_text().splitlines() if log.exists() else []
        return r, ran

    def lines(out):
        try:
            return [json.loads(x) for x in out.splitlines()]
        except ValueError:
            return None

    mac = tools("mac", "Darwin")
    r, ran = run(mac, "--dry-run", "--json")
    got = lines(r.stdout)
    check(r.returncode == 0 and got and all(set(x) == {"step", "state", "message"} for x in got)
          and all(x["state"] in ("ok", "add", "note") for x in got) and {x["step"] for x in got} <= set(steps["MAC_STEPS"])
          and not ran, "--dry-run --json prints one JSON line per step and runs nothing")
    by = {x["step"]: x for x in got or [] if x["state"] != "note"}
    check(by.get("homebrew", {}).get("state") == "ok" and by.get("node", {}).get("state") == "ok"
          and by.get("gh", {}).get("state") == "add" and by.get("codex", {}).get("state") == "add"
          and by.get("path", {}).get("state") == "add" and "ngrok" not in by,
          "steps already done say ok, missing ones say add, and ngrok waits for --with-ngrok")
    check("would run: brew install gh" in r.stderr and "would run" not in r.stdout,
          "under --json what would run goes to stderr, keeping stdout to the step lines")
    r, ran = run(mac, "--json", "--only", "gh", "--only", "codex")
    check(r.returncode == 0 and lines(r.stdout) == [
        {"step": "gh", "state": "done", "message": "gh"},
        {"step": "codex", "state": "done", "message": "Codex CLI (npm package @openai/codex)"}]
          and ran == ["brew install gh", "npm install -g @openai/codex"], "--only runs just the named steps and says done")
    # A Mac whose npm keeps its tools where only an administrator can write (Node from nodejs.org).
    if os.getuid() != 0:
        locked = TMP / "setup-locked"
        (locked / "bin").mkdir(parents=True)
        (locked / "lib" / "node_modules").mkdir(parents=True)
        write(locked / "bin" / "npm", '#!/bin/sh\n[ "$1" = prefix ] && { echo "%s"; exit; }\necho "npm $*" >> "%s"\n' % (locked, log))
        for f in ("bin/npm", "bin", "lib/node_modules"):
            os.chmod(str(locked / f), 0o555)
        r, ran = run("%s:%s" % (locked / "bin", mac), "--json", "--only", "codex", "--only", "gemini")
        into = "npm install -g --prefix %s/.local " % (TMP / "setup-home")
        check(r.returncode == 0 and ran == [into + "@openai/codex", into + "@google/gemini-cli"],
              "a Mac whose npm folder needs an administrator gets its AI tools in ~/.local, with no password")
        os.chmod(str(locked / "lib" / "node_modules"), 0o755)
        os.chmod(str(locked / "bin"), 0o755)
        r, ran = run("%s:%s" % (locked / "bin", mac), "--json", "--only", "gemini")
        check(ran == ["npm install -g @google/gemini-cli"], "and where npm can write, npm puts them where it always does")
    old = TMP / "setup-oldnode"
    old.mkdir()
    write(old / "node", "#!/bin/sh\necho v18.19.0\n")
    os.chmod(str(old / "node"), 0o755)
    r, ran = run("%s:%s" % (old, mac), "--json", "--only", "gemini")
    check(r.returncode == 1 and not ran and lines(r.stdout) == [{"step": "gemini", "state": "failed", "message":
          "Gemini CLI needs Node 20 or newer, and this has v18.19.0. Update Node, then try again."}],
          "Gemini CLI on a Node too old for it says so, and installs nothing")
    r, ran = run(mac, "--json", "--only", "ngrok")
    check(ran == ["brew install ngrok"], "naming ngrok installs it without --with-ngrok")
    r, ran = run(tools("brokenbrew", "Darwin", brew_fails=True), "--json", "--only", "tmux", "--only", "path")
    check(r.returncode == 1 and [x["state"] for x in lines(r.stdout) or []] == ["failed", "done"],
          "a step whose install fails says failed, the rest still run, and the exit is 1")
    nobrew = tools("nobrew", "Darwin", brew=False)
    r, ran = run(nobrew, "--json", "--only", "node")
    check(r.returncode == 1 and lines(r.stdout) == [{"step": "homebrew", "state": "failed", "message": lines(r.stdout)[0]["message"]}]
          and "--only homebrew" in r.stdout, "without Homebrew a brew step fails at once and names the homebrew step")
    r, ran = run(nobrew, "--json", "--dry-run", "--only", "homebrew", "--only", "tmux")
    check([x["state"] for x in lines(r.stdout) or []] == ["add", "add"] and "would run: brew install tmux" in r.stderr
          and 'would run: NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"' in r.stderr,
          "naming the homebrew step installs Homebrew with NONINTERACTIVE=1")
    r, ran = run(nobrew)
    check(r.returncode == 1 and r.stdout.startswith("Homebrew is missing. Install it first") and not ran,
          "a plain run without Homebrew stops with the same message as before")
    r, ran = run(mac, "--dry-run")
    check(r.returncode == 0 and "{" not in r.stdout and "add   gh\n  would run: brew install gh\n" in r.stdout
          and r.stdout.rstrip().splitlines()[-1].startswith("done  Next:") and not ran,
          "a plain --dry-run prints what it always printed")
    r, ran = run(mac, "--only", "nope")
    check(r.returncode == 2 and "unknown step: nope" in r.stderr, "an unknown step is a usage error")

    release = write(TMP / "os-release", "ID=ubuntu\nVERSION_CODENAME=noble\n")
    debian = script.replace("/etc/os-release", str(release))
    linux = tools("linux", "Linux")
    r, ran = run(linux, "--dry-run", "--json", script_text=debian)
    got = lines(r.stdout)
    check(r.returncode == 0 and got and {x["step"] for x in got} <= set(steps["LINUX_STEPS"])
          and by_state(got, "packages") == "ok" and by_state(got, "gh") == "add", "the Debian steps report the same way")
    if os.getuid() != 0:
        r, ran = run(linux, "--dry-run", "--json", "--only", "codex", env={"SUDO_ASKPASS": "/bin/true"}, script_text=debian)
        check("would run: sudo -A npm install -g @openai/codex" in r.stderr, "sudo asks through SUDO_ASKPASS when it is set")
        r, ran = run(linux, "--dry-run", "--json", "--only", "gh", env={"SUDO_ASKPASS": "/bin/true"}, script_text=debian)
        check("would run: sudo -A install -d -m 0755 /etc/apt/keyrings" in r.stderr
              and "would run: sudo -A apt-get install -y -qq gh" in r.stderr, "apt runs through sudo -A too")
        r, ran = run(linux, "--dry-run", "--only", "codex", script_text=debian)
        check("would run: sudo npm install -g @openai/codex" in r.stdout, "and through plain sudo without it")
    setup_linux(tools, run, lines, linux, steps["LINUX_STEPS"])


# os-release as each distribution ships it (the lines setup-machine.sh reads).
OS_RELEASES = {
    "ubuntu": 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\nVERSION_CODENAME=noble\n',
    "fedora": 'NAME="Fedora Linux"\nID=fedora\nPRETTY_NAME="Fedora Linux 41 (Server Edition)"\n',
    "rhel": 'NAME="Red Hat Enterprise Linux"\nID="rhel"\nID_LIKE="fedora"\nPRETTY_NAME="Red Hat Enterprise Linux 9.5 (Plow)"\n',
    "rocky": 'NAME="Rocky Linux"\nID="rocky"\nID_LIKE="rhel centos fedora"\nPRETTY_NAME="Rocky Linux 9.5 (Blue Onyx)"\n',
    "amzn": 'NAME="Amazon Linux"\nID="amzn"\nID_LIKE="fedora"\nPRETTY_NAME="Amazon Linux 2023.6.20241212"\n',
    "arch": 'NAME="Arch Linux"\nID=arch\nPRETTY_NAME="Arch Linux"\n',
}


def setup_linux(tools, run, lines, debian_tools, linux_steps):
    print("== setup-machine.sh on any Linux: Debian, Ubuntu, Fedora, RHEL and Amazon Linux, on x86_64 and arm64")
    release = {k: write(TMP / ("os-release-" + k), v) for k, v in OS_RELEASES.items()}
    sudo = "" if os.getuid() == 0 else "sudo -A "

    def at(kind, systemd=True):
        # FLOW_SYSTEMD_DIR: whether systemd runs the machine (a folder that exists, or one that does not).
        return {"FLOW_OS_RELEASE": str(release[kind]), "SUDO_ASKPASS": "/bin/true",
                "FLOW_SYSTEMD_DIR": str(TMP if systemd else TMP / "no-systemd")}

    r, _ = run(debian_tools, "--json", "--only", "system", env=at("ubuntu"))
    check(r.returncode == 0 and lines(r.stdout) == [{"step": "system", "state": "ok", "message": "Ubuntu 24.04.1 LTS · x86_64"}],
          "--only system names the distribution and the processor, from FLOW_OS_RELEASE")
    r, ran = run(debian_tools, "--dry-run", "--json", "--only", "system", "--only", "gh", env=at("ubuntu"))
    check([x["step"] for x in lines(r.stdout) or []] == ["system", "gh"] and "apt-get install -y -qq gh" in r.stderr and not ran,
          "Ubuntu still takes the apt path")
    r, _ = run(debian_tools, "--dry-run", "--json", env=at("ubuntu"))
    check("system" not in [x["step"] for x in lines(r.stdout) or []], "a whole run says nothing about the system unless asked")

    # dnf: rpm says only git is installed; systemctl says Docker is not running.
    dnf = tools("dnf", "Linux", extra=["dnf", "sudo"])
    bin_dir = Path(dnf.split(":")[0])
    write(bin_dir / "rpm", '#!/bin/sh\n[ "$2" = git ]\n')
    write(bin_dir / "systemctl", '#!/bin/sh\necho "systemctl $*" >> "%s"\n[ "$1" != is-active ]\n' % (TMP / "setup.log"))
    for f in ("rpm", "systemctl"):
        os.chmod(str(bin_dir / f), 0o755)
    r, ran = run(dnf, "--dry-run", "--json", "--only", "system", "--only", "packages", env=at("fedora"))
    got = lines(r.stdout)
    check(r.returncode == 0 and got == [{"step": "system", "state": "ok", "message": "Fedora Linux 41 (Server Edition) · x86_64"},
                                        {"step": "packages", "state": "add", "message": "python3 tmux rsync ffmpeg-free"}]
          and "would run: %sdnf install -y -q python3 tmux rsync ffmpeg-free" % sudo in r.stderr and not ran,
          "Fedora: the missing packages through dnf, ffmpeg as ffmpeg-free, and any curl will do (%r)" % got)
    r, ran = run(dnf, "--dry-run", "--json", env=at("fedora"))
    got = lines(r.stdout) or []
    by = {x["step"]: x for x in got}
    check(r.returncode == 0 and {"packages", "docker", "gh", "node", "claude", "codex", "path"} <= set(by)
          and set(by) <= set(linux_steps) and by["docker"]["state"] == "add" and "fedora repository" in by["docker"]["message"],
          "a whole dry run lists each Linux step, the same names as on Debian")
    for want in ("curl -fsSL https://download.docker.com/linux/fedora/docker-ce.repo | %stee /etc/yum.repos.d/docker-ce.repo" % sudo,
                 "%sdnf install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin" % sudo,
                 "%ssystemctl enable --now docker" % sudo,
                 "curl -fsSL https://cli.github.com/packages/rpm/gh-cli.repo | %stee /etc/yum.repos.d/gh-cli.repo" % sudo,
                 ".bash_profile"):
        check("would run: " in r.stderr and want in r.stderr, "Fedora runs: %s" % want)
    r, _ = run(dnf, "--dry-run", "--json", "--only", "docker", env=at("rhel"))
    check("https://download.docker.com/linux/rhel/docker-ce.repo" in r.stderr, "RHEL takes Docker's rhel repository")
    r, _ = run(dnf, "--dry-run", "--json", "--only", "docker", "--only", "system", env=at("rocky"))
    check("https://download.docker.com/linux/centos/docker-ce.repo" in r.stderr
          and lines(r.stdout)[0]["message"] == "Rocky Linux 9.5 (Blue Onyx) · x86_64", "Rocky and its kin take the centos one")
    arm = tools("dnf-arm", "Linux", arch="aarch64", extra=["dnf", "systemctl", "sudo"])
    write(Path(arm.split(":")[0]) / "rpm", "#!/bin/sh\nexit 1\n")
    os.chmod(str(Path(arm.split(":")[0]) / "rpm"), 0o755)
    r, _ = run(arm, "--dry-run", "--json", "--only", "system", "--only", "packages", "--only", "docker", env=at("amzn"))
    got = lines(r.stdout) or []
    check(r.returncode == 0 and got[0] == {"step": "system", "state": "ok", "message": "Amazon Linux 2023.6.20241212 · aarch64"}
          and any(x["state"] == "note" and "ffmpeg is not in Amazon Linux" in x["message"] for x in got)
          and "Amazon Linux's docker package" in next(x["message"] for x in got if x["step"] == "docker")
          and "%sdnf install -y -q docker" % sudo in r.stderr
          and "docker/compose/releases/latest/download/docker-compose-linux-$(uname -m)" in r.stderr,
          "Amazon Linux on arm64: its own docker package with the compose plugin, and a note that it has no ffmpeg")
    (Path(arm.split(":")[0]) / "node").unlink()
    r, _ = run(arm, "--dry-run", "--json", "--only", "node", env=at("amzn"))
    check(lines(r.stdout) == [{"step": "node", "state": "add", "message": "Node.js 22 (NodeSource rpm repository)"}]
          and "curl -fsSL https://rpm.nodesource.com/setup_22.x | %sbash -" % sudo in r.stderr
          and "%sdnf install -y -q nodejs" % sudo in r.stderr, "Node.js comes from NodeSource's rpm repository")
    r, ran = run(dnf, "--json", "--only", "docker-start", env=at("fedora"))
    check(r.returncode == 1 and lines(r.stdout)[0]["state"] == "failed" and "not installed yet" in lines(r.stdout)[0]["message"],
          "docker-start without Docker says to install it first")
    write(bin_dir / "docker", "#!/bin/sh\nexit 1\n")
    os.chmod(str(bin_dir / "docker"), 0o755)
    r, ran = run(dnf, "--json", "--only", "docker-start", env=at("fedora"))
    # The sudo here is a stand-in that only logs; as root there is no sudo and systemctl itself is logged.
    check(r.returncode == 0 and lines(r.stdout) == [{"step": "docker-start", "state": "done",
                                                     "message": "Start Docker, and start it at boot (systemctl enable --now docker)"}]
          and ran == ["systemctl is-active --quiet docker", "%ssystemctl enable --now docker" % sudo],
          "docker-start starts Docker through sudo when systemd says it is not running (%r)" % ran)
    r, ran = run(dnf, "--json", "--only", "docker-start", env=at("fedora", systemd=False))
    check(r.returncode == 0 and not [x for x in ran if x.startswith("systemctl")]
          and lines(r.stdout)[0]["step"] == "docker-start" and "systemctl" not in lines(r.stdout)[0]["message"],
          "with systemctl but no systemd running it (a container, WSL), docker-start takes `service` (%r %r)"
          % (ran, lines(r.stdout)))

    for kind, args, why in (("arch", (), "This is Arch Linux."),):
        r, ran = run(dnf, "--json", "--only", "system", "--only", "gh", env=at(kind))
        got = lines(r.stdout)
        check(r.returncode == 1 and got == [{"step": "system", "state": "failed", "message": got[0]["message"]}]
              and got[0]["message"].startswith(why + " Flow sets up Debian, Ubuntu, Fedora, RHEL") and "arm64" in got[0]["message"]
              and not ran, "an unsupported distribution fails at once, naming what is supported")
        r, ran = run(dnf, env=at(kind))
        check(r.returncode == 1 and r.stdout.startswith(why + " Flow sets up") and "install these yourself" in r.stdout and not ran,
              "and in a terminal it says what to install by hand")
    old = tools("armv7", "Linux", arch="armv7l")
    r, ran = run(old, "--json", "--only", "system", env=at("ubuntu"))
    check(r.returncode == 1 and lines(r.stdout)[0]["message"].startswith("This machine's processor is armv7l. Flow sets up"),
          "an unsupported processor says so plainly")

    # --user: the desktop app runs a whole step as root (pkexec), one password for all of it, setting up the person
    # who asked. Stand-ins: an id that says root, getent with their home, and a runuser that logs and runs the rest.
    r, ran = run(debian_tools, "--json", "--only", "claude", "--user", "tess", env=at("ubuntu"))
    check(os.getuid() == 0 or (r.returncode == 2 and "--user needs root" in r.stderr and not ran),
          "--user without root is refused before anything runs")
    root = tools("as-root", "Linux", extra=["usermod", "setfacl"])
    root_bin = Path(root.split(":")[0])
    tess = TMP / "tess-home"
    tess.mkdir()
    write(tess / ".bashrc", "# their own\n")
    write(root_bin / "id", '#!/bin/sh\ncase "$1" in -u) echo 0 ;; -un) echo root ;; -nG) echo "${2:-root}" ;; *) echo 0 ;; esac\n')
    write(root_bin / "getent", '#!/bin/sh\n[ "$2" = tess ] && echo "tess:x:1000:1000::%s:/bin/sh"\n' % tess)
    write(root_bin / "runuser", '#!/bin/sh\necho "runuser $*" >> "%s"\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n'
          % (TMP / "setup.log"))
    write(root_bin / "docker", "#!/bin/sh\nexit 0\n")
    write(root_bin / "bash", "#!/bin/sh\ncat >/dev/null\n")
    for f in ("id", "getent", "runuser", "docker", "bash"):
        os.chmod(str(root_bin / f), 0o755)
    r, ran = run(root, "--json", "--only", "claude", "--only", "codex", "--only", "docker-group", "--only", "path",
                 "--user", "tess", env=at("ubuntu"))
    as_tess = "runuser -u tess -- env HOME=%s USER=tess LOGNAME=tess PATH=" % tess
    check(r.returncode == 0 and [x for x in ran if x.startswith("runuser")] and all(
              x.startswith(as_tess) for x in ran if x.startswith("runuser"))
          and any(x.startswith(as_tess) and "curl -fsSL https://claude.ai/install.sh | bash" in x for x in ran)
          and "npm install -g @openai/codex" in ran and "usermod -aG docker tess" in ran
          and any(x["step"] == "docker-group" and x["message"].startswith("tess to the docker group") for x in lines(r.stdout) or [])
          and (tess / ".bashrc").read_text().endswith('export PATH="$HOME/bin:$HOME/.local/bin:$PATH"\n')
          and not any(x.startswith("sudo") for x in ran),
          "as root with --user: Claude Code and the PATH line as the person in their home, Codex and the docker "
          "group as root, no sudo%s" % ("" if r.returncode == 0 else " (%s)" % r.stderr[-300:]))


def by_state(items, step):
    return next((x["state"] for x in items if x["step"] == step), None)


def docker_runtime_test():
    print("== doctor: OrbStack, Docker Desktop and Docker Engine alike, whichever answers docker")
    fake = TMP / "docker-bin"
    fake.mkdir()
    os.symlink(shutil.which("git"), str(fake / "git"))
    write(fake / "docker", "#!/bin/sh\n[ -z \"$FAKE_DOCKER_OS\" ] && exit 1\n"
                           "printf '{\"OperatingSystem\": \"%s\", \"MemTotal\": 4294967296}' \"$FAKE_DOCKER_OS\"\n")
    os.chmod(str(fake / "docker"), 0o755)
    apps = TMP / "Applications"
    apps.mkdir()
    saved = (os.environ["PATH"], flowops.MAC_APPS)
    os.environ["PATH"] = str(fake)
    flowops.MAC_APPS = apps
    cfg = TMP / "docker-config"
    write(cfg / "repos/app/stack/stack.json", "{}")

    def items(system, installed=()):
        for app in ("OrbStack.app", "Docker.app"):
            (apps / app).mkdir() if app in installed and not (apps / app).exists() else None
            if app not in installed and (apps / app).exists():
                (apps / app).rmdir()
        os.environ["FAKE_DOCKER_OS"] = system
        r = flowops.Report()
        flowops.check_tools(r, ctx(cfg))
        return {i["id"]: i for i in r.items if i["id"].startswith("docker.")}

    try:
        for system, runtime in (("OrbStack", "OrbStack"), ("Docker Desktop", "Docker Desktop"),
                                ("Ubuntu 24.04 LTS", "Docker Engine")):
            got = items(system)
            check(got["docker.running"]["level"] == "ok" and got["docker.running"]["runtime"] == runtime
                  and got["docker.running"]["message"].startswith(runtime + ", 4.0 GB") and "docker.orbstack" not in got,
                  "%s answering docker is fine as it is, and named as the runtime" % runtime)
        check("docker.memory" in items("Docker Desktop"), "Docker Desktop with little memory still gets the memory warning")
        mac = sys.platform == "darwin"
        got = items("", ("OrbStack.app", "Docker.app"))["docker.running"]
        check(got["level"] == "warn" and got["runtime"] == "OrbStack" and got["message"] == "Docker is installed but not answering"
              and (not mac or got["action"]["argv"] == ["open", "-a", "OrbStack"]),
              "when nothing answers, OrbStack is the one to start if it is installed")
        got = items("", ("Docker.app",))["docker.running"]
        check(got["runtime"] == "Docker Desktop" and (not mac or got["action"]["argv"] == ["open", "-a", "Docker"]),
              "otherwise Docker Desktop")
        got = items("")["docker.running"]
        check(got["runtime"] == (None if mac else "Docker Engine") and (got["action"] is None if mac else got["action"]["step"] == "docker-start"),
              "with neither app there is nothing to open")
        real = sys.platform
        sys.platform = "linux"  # the Linux branch, on any machine: doctor reads sys.platform as it checks
        try:
            got = items("")["docker.running"]
        finally:
            sys.platform = real
        check(got["action"] == {"kind": "install", "step": "docker-start", "argv": [
            str(ROOT / "scripts" / "setup-machine.sh"), "--only", "docker-start", "--only", "docker-group", "--json"]},
              "on Linux, Docker not answering offers setup's docker-start and docker-group steps")
    finally:
        os.environ["PATH"], flowops.MAC_APPS = saved
        os.environ.pop("FAKE_DOCKER_OS", None)


def signin_words_test():
    print("== sign-ins: Claude's warnings and the CLIs' refusals, read from their own words (lib/flowsignin.py)")
    import flowsignin as fs
    from datetime import datetime, timezone
    w = fs.claude_warning("x\nWarning: this sign-in ends between 2026-12-14 and 2026-12-17 (in 1 day at the earliest). "
                          "Renewing it does not move those dates. Run claude auth login before then, or use claude "
                          "setup-token for unattended jobs.\n")
    check(w == {"state": "ends_soon", "from": "2026-12-14", "ends": "2026-12-17"},
          "Claude's warning gives the days its sign-in ends between")
    check(fs.claude_warning("Warning: this sign-in can end at any time from now until 2026-12-17. Renewing it does not "
                            "move that date.") == {"state": "ends_soon", "from": "2026-12-14", "ends": "2026-12-17"}
          and fs.claude_warning("Warning: this sign-in may have ended between 2026-12-14 and 2026-12-17. If requests "
                                "are refused, run claude auth login")["state"] == "expired"
          and fs.claude_warning("all good") is None, "and its other two warnings, and nothing from other output")
    refused = [("claude", "Not logged in · Please run /login"), ("claude", "OAuth token revoked · Please run /login"),
               ("claude", "Login expired · Please run /login"),
               ("claude", "Failed to authenticate: your claude.ai login expired. Claude Code tried the saved key"),
               ("claude", 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}'),
               ("codex", "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again."),
               ("codex", "Your authentication session could not be refreshed automatically. Please log out and sign in again."),
               ("codex", "Not logged in. Run `codex login` or set CODEX_API_KEY."),
               ("antigravity", "error: authentication required. Run 'agy' to log in, then retry."),
               ("antigravity", "authentication failed or timed out"),
               ("gemini", "Please set an Auth method in your /home/tester/.gemini/settings.json or specify one of"),
               ("gemini", "When using Gemini API, you must specify the GEMINI_API_KEY environment variable."),
               ("gemini", "When using Vertex AI, you must specify either:"),
               ("gemini", "Manual authorization is required but the current session is non-interactive. Please run"),
               ("gemini", "An unexpected critical error occurred: This client is no longer supported for Gemini Code "
                          "Assist for individuals."),
               ("gemini", "This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var."),
               ("gemini", "API key not valid. Please pass a valid API key."),
               ("gemini", "API key expired. Please renew the API key.")]
    check(all(fs.auth_failure(tool, "working...\n" + line + "\n") for tool, line in refused),
          "each CLI's own words for a sign-in that no longer works are a refusal")
    check(not fs.auth_failure("claude", "The handler returns 401 with Invalid API key when the key is wrong.")
          and not fs.auth_failure("codex", "Not logged in · Please run /login")
          and not fs.auth_failure("claude", "Not logged in · Please run /login\n" + "more output\n" * 60),
          "an agent's own words about 401s, the other CLI's words, and anything before its last lines are not")
    state = TMP / "signin-state"
    log = TMP / "signin.log"
    log.write_text("$ codex exec\n\n--- prompt ---\nYour access token could not be refreshed\n--- output ---\nreviewing\n")
    check(fs.read_run("codex", log, 1)["failure"] is None, "the prompt flow sent is not what the agent said")
    log.write_text("--- output ---\nYour access token could not be refreshed. Please log out and sign in again.\n")
    os.environ["CODEX_HOME"] = str(TMP / "codex-home")
    (TMP / "codex-home").mkdir()
    (TMP / "codex-home" / "auth.json").write_text("{}")
    os.utime(str(TMP / "codex-home" / "auth.json"), (1000, 1000))
    try:
        check(fs.observe(state, [fs.read_run("codex", log, 1)]) == ["codex"]
              and fs.view("codex", None, state)["state"] == "expired", "a refused Codex run is a Codex sign-in that ended")
        os.utime(str(TMP / "codex-home" / "auth.json"), (2000, 2000))
        check(fs.view("codex", None, state) is None, "until Codex's credentials file changes: a new sign-in")
        # A machine whose Codex was never signed in: a run there is refused ("Not logged in"), then the person signs in
        # from Set up. That sign-in is the first, not the one the refusal was about.
        never = TMP / "signin-never"
        (TMP / "codex-home" / "auth.json").unlink()
        log.write_text("--- output ---\nNot logged in. Run `codex login` or set CODEX_API_KEY.\n")
        check(fs.observe(never, [fs.read_run("codex", log, 1)]) == ["codex"]
              and fs.view("codex", None, never)["state"] == "expired", "a run refused before any Codex sign-in holds")
        (TMP / "codex-home" / "auth.json").write_text("{}")
        check(fs.view("codex", None, never) is None, "and is over once Codex is signed in there")
        log.write_text("--- output ---\nNot logged in · Please run /login\n")
        fs.observe(never, [fs.read_run("claude", log, 1)], claude_mark=None, now=datetime(2020, 1, 1, tzinfo=timezone.utc))
        check(fs.view("claude", {"loggedIn": False, "loginExpiresAt": None}, never)["state"] == "expired"
              and fs.view("claude", {"loggedIn": True, "loginExpiresAt": "2099-06-01T00:00:00Z"}, never) is None,
              "the same for Claude: a refusal from before its first sign-in is over once it has one")
        kept = fs.load(never)
        check("failed" not in kept["claude"] and fs.worked_at(never, "claude") and "failed" in kept["codex"]
              and fs.worked_at(never, "codex") is None,
              "a new Claude sign-in doctor saw is kept as Claude working again; Codex's file changing is not: only a "
              "run of Codex that finishes is (%r)" % kept)
        # When a tool last worked is kept from the run that finished, by when that run ended: one that ended before the
        # failure was kept changes nothing (its command only ended late), one that ended after it clears the failure.
        # A refusal that cannot say which sign-in it was about keeps the one known.
        since = TMP / "signin-since"
        day = lambda n: datetime(2026, 12, n, tzinfo=timezone.utc)  # noqa: E731
        refusal = [{"tool": "claude", "warning": None, "failure": "Login expired", "ok": False}]
        fine = lambda n: [{"tool": "claude", "warning": None, "failure": None, "ok": True, "ended": day(n).timestamp()}]  # noqa: E731
        check(fs.worked_at(since, "claude") is None, "with nothing kept, a tool is not known to have worked")
        fs.observe(since, fine(1), now=day(2))
        fs.observe(since, refusal, claude_mark="2027-01-01T00:00:00Z", now=day(5))
        fs.observe(since, refusal, now=day(6))
        fs.observe(since, fine(4), now=day(7))
        held = dict(fs.load(since)["claude"]), fs.worked_at(since, "claude")
        fs.observe(since, fine(8), now=day(9))
        check(held == ({"failed": {"at": "2026-12-06T00:00:00Z", "line": "Login expired", "mark": "2027-01-01T00:00:00Z"},
                        "worked": "2026-12-01T00:00:00Z"}, day(1))
              and fs.load(since)["claude"] == {"worked": "2026-12-08T00:00:00Z"} and fs.worked_at(since, "claude") == day(8),
              "a run that ended before the sign-in was refused says nothing about it; one that ended after clears it "
              "(%r, %r)" % (held, fs.load(since)))
        (since / fs.FILE).write_text("{not json")
        check(fs.worked_at(since, "claude") is None and not list(since.glob("*.tmp")),
              "a file that cannot be read is no word that the tool worked, and no half-written file is left")
    finally:
        os.environ.pop("CODEX_HOME")
    now = datetime(2026, 12, 14, 10, tzinfo=timezone.utc)
    check(fs.view("claude", {"loginExpiresAt": "2026-12-17T19:46:05.815Z"}, state, now=now)
          == {"state": "ends_soon", "from": "2026-12-14", "ends": "2026-12-17", "source": "status"}
          and fs.view("claude", {"loginExpiresAt": "2027-06-01T00:00:00Z"}, state, now=now) is None
          and fs.view("claude", {"loginExpiresAt": "2026-12-13T00:00:00Z"}, state, now=now)["state"] == "expired",
          "`claude auth status`'s loginExpiresAt: ends soon inside Claude's ten days, nothing before, ended after")


# Gemini CLI as its sign-in goes: a page and a question for the code, then the sign-in written, then a run (-p) that
# Google answers or refuses. ACCOUNT says which account it is.
GEMINI_STAND_IN = """#!%s
import json, os, sys, time
home = os.path.join(os.environ["GEMINI_CLI_HOME"], ".gemini")
creds = os.path.join(home, "oauth_creds.json")
account = os.environ.get("ACCOUNT", "company")
open(%r, "a").write(json.dumps({"args": sys.argv[1:], "pid": os.getpid(), "cwd": os.getcwd(), "home": home,
                               "browser": os.environ.get("NO_BROWSER"), "had": os.listdir(home),
                               "project": os.environ.get("GOOGLE_CLOUD_PROJECT"),
                               "settings": json.load(open(os.path.join(home, "settings.json")))}) + "\\n")
if "-p" in sys.argv:
    if account == "personal":
        sys.exit("This client is no longer supported for Gemini Code Assist for individuals. Set GOOGLE_CLOUD_PROJECT.")
    if account == "no project" and not os.environ.get("GOOGLE_CLOUD_PROJECT"):
        sys.exit("This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.")
    if account == "other":
        print(json.dumps({"type": "result", "status": "error", "error": {"message": "Quota exceeded"}}))
        sys.exit(1)
    print(json.dumps({"type": "result", "status": "success"}))
    sys.exit(0)
print("Please visit the following URL to authorize the application:\\n\\nhttps://example.com/sign-in\\n")
if input("Enter the authorization code: ") != "good":
    sys.exit(41)
json.dump({"access_token": "mock", "refresh_token": "mock"}, open(creds + ".tmp", "w"))
os.rename(creds + ".tmp", creds)
time.sleep(60)
"""


def gemini_signin_test():
    print("== Gemini's sign-in: whether there is one, an API key, a company account (lib/flowsignin.py gemini)")
    import pty
    import signal
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    import flowsignin as fs
    base = TMP / "gemini-signin"
    home, tools, record = base / "home", base / "bin", base / "ran.jsonl"
    mine = home / ".gemini"
    # The Mac's keychain, asked only whether an item is there: this one has what KEYCHAIN names.
    write(tools / "security", "#!/bin/sh\necho \"$@\" >> %s\ncase \" $* \" in *\" -w\"*|*\" -g\"*) exit 9;; esac\n"
                              "[ \"$1 $3\" = \"find-generic-password $KEYCHAIN\" ]\n" % (base / "asked")).chmod(0o755)
    write(tools / "gemini", GEMINI_STAND_IN % (sys.executable, str(record))).chmod(0o755)
    clean = {k: v for k, v in os.environ.items() if k not in fs.GEMINI_NAMES and k != "GEMINI_CLI_HOME"}
    clean.update(HOME=str(home), PATH="%s:%s" % (tools, os.environ["PATH"]), TMPDIR=str(base))

    def command(*args, **kw):
        env = dict(clean, **kw.pop("env", {}))
        return subprocess.run([sys.executable, str(ROOT / "lib" / "flowsignin.py"), "gemini"] + list(args), cwd="/",
                              env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True, **kw)

    def status(files=(), env=None):
        shutil.rmtree(str(home), ignore_errors=True)
        home.mkdir(parents=True)
        for name, text in dict(files).items():
            write(home / name, text)
        got = json.loads(command("status", env=env or {}).stdout)
        return got["signed_in"], got["method"]

    def chose(method, more="{}"):
        auth = dict(json.loads(more), selectedType=method)
        return {".gemini/settings.json": "// mine\n%s\n" % json.dumps({"security": {"auth": auth}})}

    creds = {".gemini/oauth_creds.json": "{}"}
    dotenv = lambda line: {".gemini/.env": "# mine\n%s\n" % line}  # noqa: E731
    check(status() == (False, None) and status(creds) == (False, None),
          "no method chosen: not signed in, whatever an earlier sign-in left (Gemini would ask which)")
    check([status(chose("oauth-personal")), status(dict(chose("oauth-personal"), **creds)),
           status(creds, {"GOOGLE_GENAI_USE_GCA": "true"})] == [(False, "google"), (True, "google"), (True, "google")],
          "Google chosen, in the settings or the environment: signed in once its sign-in is there")
    check([status(env={"GEMINI_API_KEY": "x"}), status(dotenv("export GEMINI_API_KEY = 'x'")),
           status(dotenv("GEMINI_API_KEY=")), status({".env": "GEMINI_API_KEY=x\n"}),
           status(dict(dotenv("OTHER=1"), **{".env": "GEMINI_API_KEY=x\n"})),
           status(dict(chose("oauth-personal"), **dotenv("GEMINI_API_KEY=x")))]
          == [(True, "api-key"), (True, "api-key"), (False, None), (True, "api-key"), (False, None), (False, "google")],
          "a key in the environment or the .env file Gemini reads (one, never both); the method chosen wins over it")
    mac = sys.platform == "darwin"
    check([status(chose("gemini-api-key")), status(chose("gemini-api-key"), {"KEYCHAIN": "gemini-cli-api-key"})[0],
           status(dict(chose("gemini-api-key"), **{".gemini/gemini-credentials.json": "x"}))]
          == [(False, "api-key"), mac, (True, "api-key")]
          and not re.search(r"(^| )-[wg]( |$)", (base / "asked").read_text() if mac else "", re.M),
          "a key Gemini keeps itself, in the keychain (asked only whether it is there) or its own file")
    check([status(chose("vertex-ai"), e) for e in ({}, {"GOOGLE_CLOUD_PROJECT": "acme"}, {
        "GOOGLE_CLOUD_PROJECT": "acme", "GOOGLE_CLOUD_LOCATION": "global"}, {"GOOGLE_API_KEY": "x"})]
          == [(False, "vertex"), (False, "vertex"), (True, "vertex"), (True, "vertex")]
          and status(env={"GOOGLE_GENAI_USE_VERTEXAI": "true", "GOOGLE_API_KEY": "x"}) == (True, "vertex"),
          "Vertex: a project with its location, or a key of its own")
    check(status({".gemini/settings.json": "{,"}) == (False, None), "settings that can't be read are no sign-in")

    saved = dict(os.environ)
    for k in fs.GEMINI_NAMES:
        os.environ.pop(k, None)
    os.environ["GEMINI_CLI_HOME"] = str(home)
    try:
        status(dict(chose("oauth-personal"), **dict(creds, **dotenv("GEMINI_API_KEY=x"))))
        for name, at in (("oauth_creds.json", 1000), (".env", 2000), ("settings.json", 3000)):
            os.utime(str(mine / name), (at, at))
        marks = [fs.gemini_mark()]
        write(mine / "settings.json", chose("gemini-api-key")[".gemini/settings.json"])
        os.utime(str(mine / "settings.json"), (3000, 3000))
        marks.append(fs.gemini_mark())
        os.environ["GEMINI_API_KEY"] = "x"
        marks.append(fs.gemini_mark())
        check(marks == [1000, 2000, 3000], "its mark is the time of what is in use: Google's sign-in, the .env file, or "
                                           "the settings that choose a key Flow can't see the time of (%r)" % marks)
        report = flowops.Report()
        flowops.check_gemini_signin(report, ctx(base / "config", state_dir=base / "state"), True)
        del os.environ["GEMINI_API_KEY"]
        (mine / ".env").unlink()
        flowops.check_gemini_signin(report, ctx(base / "config", state_dir=base / "state"), True)
        check([i["level"] for i in report.items] == ["ok", "fail"] and report.items[1]["fix"]
              == "it takes a Gemini API key, or a company Google account with Gemini Code Assist",
              "doctor says what Gemini's sign-in takes")
    finally:
        os.environ.clear()
        os.environ.update(saved)

    # Google's answer to a key: `says` is what it does with the next one.
    asked, says = [], {"code": 200}

    class Google(BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append((self.path, self.headers.get("x-goog-api-key")))
            self.send_response(says["code"])
            if says["code"] == 302:
                self.send_header("Location", "/elsewhere")
            self.end_headers()
            self.wfile.write(b'{"models": []}' if says["code"] == 200 else b"{}")

        def log_message(self, *a):
            pass

    google = HTTPServer(("127.0.0.1", 0), Google)
    threading.Thread(target=google.serve_forever, daemon=True).start()
    url = {"FLOW_GEMINI_API_URL": "http://127.0.0.1:%d" % google.server_port}
    key = "-".join(["not", "a", "real", "key"])

    def keep(files=(), given=key, env=None):
        status(files)
        r = command("key", input=given + "\n", env=dict(url, **(env or {})))
        return r.returncode, json.loads(r.stdout), r.stdout, sorted(p.name for p in mine.glob("*")) if mine.is_dir() else []

    settings = '{\n  // mine\n  "ui": {"theme": "Default"}, "security": {"auth": {"selectedType": "oauth-personal"}}\n}\n'
    code, said, out, files = keep({".gemini/settings.json": settings, ".gemini/.env": "A=1\nGEMINI_API_KEY=old\n#c\n"})
    check(code == 0 and said == {"ok": True, "error": None} and asked == [("/v1beta/models?pageSize=1", key)]
          and (mine / ".env").read_text() == "A=1\nGEMINI_API_KEY=%s\n#c\n" % key
          and (mine / "settings.json").read_text() == settings.replace("oauth-personal", "gemini-api-key")
          and (mine / ".env").stat().st_mode & 0o777 == 0o600 and mine.stat().st_mode & 0o777 == 0o700 and key not in out,
          "a key Google accepts is kept where Gemini reads it, for this person alone, with everything else in both "
          "files as it was; the key itself goes in a header and is never printed (%r)" % said)
    check(json.loads(command("status").stdout) == {"signed_in": True, "method": "api-key"}, "and Gemini is then signed in")
    code, said, out, files = keep()
    check(code == 0 and files == [".env", "settings.json"], "the same on a machine that never had Gemini")
    before = {".gemini/settings.json": settings}
    words = {}
    for name, answer in (("refused", 400), ("busy", 503), ("sent elsewhere", 302)):
        says["code"], asked[:] = answer, []
        code, said, out, files = keep(before)
        words[name] = said["error"]
        check(code == 1 and not said["ok"] and files == ["settings.json"] and len(asked) == 1
              and (mine / "settings.json").read_text() == settings, "a key %s: nothing is kept (%s)" % (name, said["error"]))
    says["code"] = 200
    words["away"] = keep(before, env={"FLOW_GEMINI_API_URL": "http://127.0.0.1:9"})[1]["error"]
    check(words["refused"].startswith("Google didn't accept this key") and words["away"].startswith(
        "Flow couldn't reach Google") and "couldn't check" in words["busy"], "each says why, in a sentence")
    asked[:] = []
    odd = [keep(before, given=given)[1]["error"] for given in ("", "two words", "x" * 4)]
    check(all(odd) and not asked, "what can't be a key is never sent (%r)" % odd)
    code, said, out, files = keep({".gemini/settings.json": '{"security": {,}}'})
    check(code == 1 and files == ["settings.json"] and "left it as it is" in said["error"] and not asked
          and (mine / "settings.json").read_text() == '{"security": {,}}',
          "settings that can't be read are never written over (%s)" % said["error"])
    said = keep(env={"GEMINI_API_KEY": "another"})[1]
    check(not said["ok"] and "another one" in said["error"], "a different key set on the machine, which Gemini uses first, is said")
    google.shutdown()

    def sign_in(account, code="good", files=(), stop=None, project=()):
        """`gemini google [project]` in a terminal of its own, as the app runs it: (exit code, its last line, gemini's runs)."""
        status(files)
        if record.exists():
            record.unlink()
        env = dict(clean, ACCOUNT=account, FLOW_GEMINI_BIN=str(tools / "gemini"))
        pid, fd = pty.fork()
        if pid == 0:
            os.execve(sys.executable, [sys.executable, str(ROOT / "lib" / "flowsignin.py"), "gemini", "google"]
                      + list(project), env)
        seen, answered = "", False
        while True:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            seen += data.decode("utf-8", "replace")
            if "authorization code: " in seen and not answered:
                answered = True
                os.kill(pid, stop) if stop else os.write(fd, (code + "\n").encode())
        ended = os.waitpid(pid, 0)[1]
        os.close(fd)
        plain = re.sub(r"\x1b\[[0-9;?<]*[A-Za-z]", "", seen).replace("\r", "")
        runs = [json.loads(line) for line in record.read_text().splitlines()] if record.exists() else []
        check("https://example.com/sign-in" in plain, "%s: Google's page is shown in the terminal" % account)
        return ended >> 8, [line for line in plain.splitlines() if line.strip()][-1], runs

    def alive(pid):
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False

    first = {".gemini/settings.json": settings.replace("oauth-personal", "gemini-api-key"), ".gemini/.env": "A=1\n"}
    code, last, runs = sign_in("company", files=first)
    check(code == 0 and last == "Gemini CLI is signed in." and json.loads((mine / "oauth_creds.json").read_text())["refresh_token"]
          and (mine / "oauth_creds.json").stat().st_mode & 0o777 == 0o600 and (mine / "settings.json").read_text() == settings,
          "a company account: signed in once a real run worked, and only the way to sign in changed (%s)" % last)
    check(len(runs) == 2 and not runs[0]["args"] and "-p" in runs[1]["args"] and all(
        r["browser"] == "true" and r["settings"]["security"]["auth"]["selectedType"] == "oauth-personal"
        and "ui" not in r["settings"] and r["home"] != str(mine) for r in runs) and not alive(runs[0]["pid"])
          and not os.path.exists(runs[0]["home"]),
          "in a home of its own, gone afterwards, with Gemini stopped as soon as the sign-in was there")
    signed = dict(first, **{".gemini/oauth_creds.json": "before"})
    for account, words in (("personal", "Google no longer lets personal accounts use Gemini CLI. Use a Gemini API key, or a "
                                        "company account with Gemini Code Assist."),
                           ("no project", "This account needs your company's Google Cloud project."),
                           ("other", "Google took the sign-in, but this account can't use Gemini CLI: Quota exceeded")):
        code, last, runs = sign_in(account, files=signed)
        check(code == 1 and last.startswith(words) and (mine / "oauth_creds.json").read_text() == "before"
              and (mine / "settings.json").read_text() == first[".gemini/settings.json"],
              "Google refuses the account (%s): everything is as it was, and the last line says why (%s)" % (account, last))
    code, last, runs = sign_in("no project", files=first, project=["acme-tools-123"])
    check(code == 0 and all(r["project"] == "acme-tools-123" for r in runs)
          and (mine / ".env").read_text() == "A=1\nGOOGLE_CLOUD_PROJECT=acme-tools-123\n",
          "with its company's project it works, and the project is kept where Gemini reads it (%s)" % last)
    r = subprocess.run([sys.executable, str(ROOT / "lib" / "flowsignin.py"), "gemini", "google", "Acme Tools!"], env=dict(
        clean, FLOW_GEMINI_BIN=str(tools / "gemini")), capture_output=True, text=True)
    check(r.returncode == 1 and r.stdout == "That doesn't look like a Google Cloud project's ID, like acme-tools-123.\n",
          "a project that can't be one is said before anything starts")
    code, last, runs = sign_in("company", code="wrong", files=first)
    check(code == 1 and "didn't finish" in last and not (mine / "oauth_creds.json").exists(), "a wrong code: %s" % last)
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        code, last, runs = sign_in("company", files=first, stop=sig)
        check(code == 128 + sig and not alive(runs[0]["pid"]) and not os.path.exists(runs[0]["home"])
              and (mine / "settings.json").read_text() == first[".gemini/settings.json"],
              "stopped midway (%d): Gemini doesn't run on, and nothing changed" % sig)


# Antigravity's own sign-in as Flow drives it: prints Google's address, reads the code, says how it went.
ANTIGRAVITY_STAND_IN = """#!%s
import json, os, sys
there = os.environ["SIGNED_IN_FILE"]
open(%r, "a").write(json.dumps({"args": sys.argv[1:], "tty": sys.stdin.isatty(), "pid": os.getpid()}) + "\\n")
if "--status" in sys.argv:
    sys.exit(0 if os.path.exists(there) else 1)
print("Open this page: https://example.com/sign-in")
sys.stdout.write("Paste the authorization code (or full callback URL) and press Enter: ")
sys.stdout.flush()
code = sys.stdin.readline().strip()
if code != "good":
    print("\\nError: " + ("oauth2: \\"invalid_grant\\" \\"Malformed auth code.\\"" if code == "wrong" else "login cancelled" if not code else code))
    sys.exit(1)
open(there, "w").close()
print("\\nSigned in.")
"""


def antigravity_signin_test():
    print("== Antigravity's sign-in: whether there is one, an API key, a Google account (lib/flowsignin.py antigravity)")
    import signal
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    import flowsignin as fs
    base = TMP / "antigravity-signin"
    tools, record, there, config = base / "bin", base / "ran.jsonl", base / "signed-in", base / "config"
    write(tools / "agy", ANTIGRAVITY_STAND_IN % (sys.executable, str(record))).chmod(0o755)
    kept, mark = config / "antigravity-key", config / "antigravity-signed-in"
    config.mkdir()
    clean = dict(os.environ, HOME=str(base), FLOW_CONFIG_DIR=str(config), SIGNED_IN_FILE=str(there), TMPDIR=str(base),
                 PATH="%s:%s" % (tools, os.environ["PATH"]))
    clean.pop("FLOW_ANTIGRAVITY_BIN", None)
    asked, says = [], {"code": 200}

    class Google(BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.headers.get("x-goog-api-key"))
            self.send_response(says["code"])
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *a):
            pass

    google = HTTPServer(("127.0.0.1", 0), Google)
    threading.Thread(target=google.serve_forever, daemon=True).start()
    clean["FLOW_GEMINI_API_URL"] = "http://127.0.0.1:%d" % google.server_port

    def command(*args, given="", env=None):
        r = subprocess.run([sys.executable, str(ROOT / "lib" / "flowsignin.py"), "antigravity"] + list(args), cwd="/", input=given,
                           env=dict(clean, **(env or {})), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
        return r.returncode, r.stdout

    status = lambda **kw: json.loads(command("status", **kw)[1])  # noqa: E731
    check(status() == {"signed_in": False, "method": None}
          and status(env={"FLOW_ANTIGRAVITY_BIN": "/nonexistent/agy"}) == {"signed_in": False, "method": None},
          "not signed in, and not there at all")
    key = "-".join(["not", "a", "real", "key"])
    says["code"] = 400
    code, out = command("key", given=key + "\n")
    check(code == 1 and json.loads(out)["error"].startswith("Google didn't accept this key") and not kept.exists() and asked == [key],
          "a key Google refuses is not kept")
    asked[:] = []
    odd = [json.loads(command("key", given=k + "\n")[1])["error"] for k in ("", "two words", "x" * 4)]
    check(all(odd) and not asked, "what can't be a key is never sent (%r)" % odd)
    says["code"] = 200
    code, out = command("key", given=key + "\n")
    check(code == 0 and json.loads(out) == {"ok": True, "error": None} and kept.read_text() == key + "\n"
          and kept.stat().st_mode & 0o777 == 0o600 and key not in out and not (base / ".gemini").exists()
          and status() == {"signed_in": True, "method": "api-key"},
          "one it accepts is kept in Flow's private folder, for Flow's runs alone, and never printed")
    for given, words in (("wrong", "Google didn't accept that code."), ("", "Google didn't accept that code."),
                         ("the network is away", "Antigravity couldn't sign in: the network is away.")):
        code, out = command("google", given=given + "\n")
        check(code == 1 and out.splitlines()[-1].startswith(words) and kept.exists() and not mark.exists(),
              "a sign-in that fails says why, and the key stays (%s)" % out.splitlines()[-1])
    record.unlink()
    code, out = command("google", given="good\n")
    ran = [json.loads(line) for line in record.read_text().splitlines()]
    check(code == 0 and "https://example.com/sign-in" in out and out.splitlines()[-1] == "Antigravity is signed in."
          and [r["args"] for r in ran] == [["login", "--no-browser"]] and not kept.exists() and mark.exists()
          and status() == {"signed_in": True, "method": "google"},
          "Google's page is shown and the code goes to Antigravity itself; its own sign-in then takes the key's place")
    code, out = command("google", env={"FLOW_ANTIGRAVITY_BIN": "/nonexistent/agy"})
    check(code == 1 and out == "Antigravity isn't installed on this machine.\n", "without Antigravity, that is what it says")
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        record.unlink()
        p = subprocess.Popen([sys.executable, str(ROOT / "lib" / "flowsignin.py"), "antigravity", "google"], env=clean, cwd="/",
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        seen = b""
        while b"press Enter: " not in seen:
            seen += os.read(p.stdout.fileno(), 4096)
        p.send_signal(sig)
        ended = p.wait(20)
        p.stdin.close()
        p.stdout.close()
        try:
            os.kill(json.loads(record.read_text())["pid"], 0)
            left = True
        except OSError:
            left = False
        check(ended == 128 + sig and not left, "stopped midway (%d): Antigravity's sign-in doesn't run on (%s)" % (sig, ended))
    google.shutdown()

    saved = dict(os.environ)
    os.environ.update({k: clean[k] for k in ("FLOW_CONFIG_DIR", "SIGNED_IN_FILE", "PATH")})
    os.environ.pop("FLOW_ANTIGRAVITY_BIN", None)
    state = base / "state"
    try:
        def doctor(used=True):
            report = flowops.Report()
            flowops.check_antigravity_signin(report, ctx(config, state_dir=state), used)
            return report.items[0]["level"], report.items[0]["message"], report.items[0]["required"]
        fine = doctor()
        os.utime(str(mark), (1000, 1000))
        fs.observe(state, [{"tool": "antigravity", "failure": "authentication required.", "warning": None, "ok": False}])
        ended = doctor()
        os.utime(str(mark), (2000, 2000))
        again = doctor()
        there.unlink()
        check([fine, again] == [("ok", "antigravity is signed in", True)] * 2 and ended[0] == "fail" and "has ended" in ended[1]
              and doctor()[:2] == ("fail", "antigravity is not signed in") and doctor(used=False)[::2] == ("warn", False),
              "doctor: signed in, ended when a run was refused, fine again after a new sign-in, and only asked for where it is used (%r)"
              % [fine, ended, again])
    finally:
        os.environ.clear()
        os.environ.update(saved)


def install_check_test():
    print("== doctor: which flow the terminal finds, from the app's copy and from a checkout")
    import flowcapacity
    base = TMP / "install-check"
    home = base / "home"

    def copy(path, git=False, bundled=False):
        for name in ("acme-review", "acme-plan"):
            (path / "skills" / name).mkdir(parents=True)
        write(path / "bin" / "flow", "#!/bin/sh\n").chmod(0o755)
        write(path / "install.sh", "#!/bin/sh\n")
        if git:
            (path / ".git").mkdir()
        if bundled:
            write(path / ".bundled", json.dumps({"commit": "a" * 40}))
        return path

    def link(target, skills_from=None):
        for d in (home / "bin", home / ".claude" / "skills", home / ".codex" / "skills"):
            shutil.rmtree(str(d), ignore_errors=True)
            d.mkdir(parents=True)
        if target:
            os.symlink(str(target / "bin" / "flow"), str(home / "bin" / "flow"))
        for dest in (home / ".claude" / "skills", home / ".codex" / "skills"):
            for s in (skills_from / "skills").iterdir() if skills_from else ():
                os.symlink(str(s), str(dest / s.name))

    app = copy(base / "engine" / ("a" * 40), bundled=True)
    older = copy(base / "engine" / ("b" * 40), bundled=True)
    checkout = copy(base / "src" / "flow", git=True)
    other = copy(base / "src" / "other", git=True)

    def doctor(root):
        saved = (sys.argv[0], Path.home, os.environ.get("FLOW_USER_PATH"))
        sys.argv[0] = str(root / "bin" / "flow")
        Path.home = classmethod(lambda cls: home)
        os.environ["FLOW_USER_PATH"] = str(home / "bin")
        try:
            r = flowops.Report()
            flowops.check_install(r, ctx(TMP / "cfg", root=root))
        finally:
            sys.argv[0], Path.home = saved[0], saved[1]
            os.environ.pop("FLOW_USER_PATH") if saved[2] is None else os.environ.update(FLOW_USER_PATH=saved[2])
        items = {i["id"]: i for i in r.items}
        # What placement reads from it (flowcapacity.doctor), from the same items.
        real = flowops.doctor
        flowops.doctor = lambda c, fetch=True: r
        try:
            placed = flowcapacity.doctor(ctx(TMP / "cfg", root=root))
        finally:
            flowops.doctor = real
        return items, placed

    link(app, app)
    items, placed = doctor(app)
    check(items["install.link"]["level"] == "ok" and placed == {"ok": True, "failing": []},
          "linked to the app's own copy: Flow is in the terminal, and nothing holds work back")
    link(checkout, checkout)
    items, placed = doctor(app)
    check(items["install.link"]["level"] == "ok" and "your own copy of Flow at %s" % checkout.resolve()
          in items["install.link"]["message"] and items["install.skills.claude"]["level"] == "ok"
          and placed["ok"] and "terminal" not in placed,
          "a git checkout of Flow on ~/bin/flow, its skills linked: the person's own copy, fine for the app and for "
          "placement alike (%r)" % items["install.link"]["message"])
    link(checkout, None)
    items, placed = doctor(app)
    skills = items["install.skills.codex"]
    check(skills["level"] == "warn" and skills["action"]["argv"] == [str(checkout.resolve() / "install.sh")]
          and skills["elsewhere"] == 0 and "install.skills.codex" in placed["failing"],
          "that checkout's skills not linked: a problem for both, fixed by the checkout's own install.sh")
    link(checkout, checkout)
    (checkout / "skills" / "acme-new").mkdir()
    items, placed = doctor(app)
    ran = doctor(checkout)
    skills = items["install.skills.claude"]
    check(skills["level"] == "ok" and "acme-new" in skills["message"] and placed == {"ok": True, "failing": []}
          and ran[0]["install.skills.codex"]["level"] == "ok" and ran[1] == {"ok": True, "failing": []},
          "a connected copy that gains a skill stays connected, for the app and for that copy's own doctor, and holds "
          "no work back; doctor still names the new skill (%r)" % skills["message"])
    claude, codex = home / ".claude" / "skills", home / ".codex" / "skills"
    os.symlink(str(older / "skills" / "acme-gone"), str(claude / "acme-new"))
    items, placed = doctor(app)
    check(items["install.skills.claude"]["level"] == "ok" and placed["ok"],
          "nor does the new skill's name leading elsewhere, while the others lead to this copy")
    link(checkout, None)
    os.symlink(str(checkout / "skills" / "acme-new"), str(claude / "acme-new"))
    for name in ("acme-review", "acme-plan"):
        os.symlink(str(older / "skills" / name), str(claude / name))
    items, placed = doctor(app)
    check(items["install.skills.claude"]["level"] == "warn" and items["install.skills.claude"]["elsewhere"] == 2
          and items["install.skills.codex"]["level"] == "warn" and items["install.skills.codex"]["elsewhere"] == 0
          and placed["failing"] == ["install.skills.claude", "install.skills.codex"],
          "most of them links into another copy, or none at all, is still not connected")
    link(checkout, None)
    for name in ("acme-review", "acme-plan", "acme-new"):
        (claude / name).mkdir()
        if name != "acme-plan":
            os.symlink(str(checkout / "skills" / name), str(codex / name))
    (codex / "acme-plan").mkdir()
    items, placed = doctor(app)
    check(items["install.skills.claude"]["level"] == "ok" and items["install.skills.codex"]["level"] == "ok"
          and "acme-plan" not in items["install.skills.codex"]["message"] and placed["ok"],
          "a folder of the person's own by a skill's name, which install.sh leaves alone, is nothing left to do")
    shutil.rmtree(str(claude / "acme-review"))
    items, _ = doctor(app)
    check(items["install.skills.claude"]["level"] == "warn" and "(acme-review)" in items["install.skills.claude"]["message"],
          "folders of their own and no link at all, with a skill left to link: not connected, naming only that one")
    (checkout / "skills" / "acme-new").rmdir()
    link(older, older)
    items, placed = doctor(app)
    item = items["install.link"]
    check(item["level"] == "warn" and item["terminal"] == str((older / "bin" / "flow").resolve())
          and item["action"]["argv"] == [str(app / "install.sh")] and items["install.skills.claude"]["elsewhere"] == 2
          and placed == {"ok": False, "failing": ["install.link", "install.skills.claude", "install.skills.codex"],
                         "terminal": item["terminal"]},
          "linked to an earlier copy of the app's Flow: a problem for both, naming the flow the terminal finds, and "
          "the app's own install.sh fixes it (%r)" % placed)
    link(None)
    items, placed = doctor(app)
    check(items["install.link"]["level"] == "warn" and items["install.link"]["terminal"] is None
          and placed["terminal"] is None and items["install.skills.claude"]["elsewhere"] == 0,
          "no flow in the terminal at all: said as none, not as another copy")
    link(other, other)
    items, _ = doctor(checkout)
    check(items["install.link"]["level"] == "warn" and "not this checkout" in items["install.link"]["message"],
          "a checkout run by its path, with another checkout in the terminal, still says so: only the app's copy "
          "leaves the person's own alone")
    os.environ["FLOW_APP_ENGINE"] = str(checkout)
    try:
        items, _ = doctor(checkout)
    finally:
        del os.environ["FLOW_APP_ENGINE"]
    check(items["install.link"]["level"] == "ok" and "your own copy of Flow at %s" % other.resolve()
          in items["install.link"]["message"],
          "a checkout the app runs in development (FLOW_APP_ENGINE) counts as the app's copy")


try:
    for t in (install_check_test, signin_words_test, gemini_signin_test, antigravity_signin_test, doctor_data_test, docker_runtime_test, setup_script_test, git_identity_test, doctor_test, exposure_test, root_check_test, browser_check_test, test_video_check_test, backup_test, connections_check_test, plan_test, sync_test, update_test, session_test):
        t()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
