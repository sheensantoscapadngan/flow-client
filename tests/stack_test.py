#!/usr/bin/python3
"""Tests `flow stack` (lib/flowstack.py) with a stand-in for Docker: python3 tests/stack_test.py

Docker commands never run; git and patch run for real on throwaway repositories in a temp folder.
"""
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowstack  # noqa: E402
import flowmocks  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="flow-stack-tests-"))
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class FakeDocker:
    """Answers docker commands from a little state; everything else runs for real."""

    def __init__(self):
        self.calls = []
        self.running = set()          # compose projects with running containers
        self.volumes = set()
        self.images = {"app:latest"}
        self.labels = {}
        self.listing = []             # `docker image ls` rows: "<repo>:<tag>\t<created>\t<size>"
        self.used = []                # the images containers use (`docker ps -a --format {{.Image}}`)
        self.removed = []
        self.config = {"services": {"web": {"ports": [{"published": "8201", "target": 80, "host_ip": "127.0.0.1"}]}}}

    def __call__(self, args, check=True, capture=True, input=None, env=None, quiet=False):
        if args[0] != "docker":
            return REAL_RUN(args, check=check, capture=capture, input=input, env=env, quiet=quiet)
        self.calls.append(args)
        rc, out = 0, ""
        if args[1] == "ps" and "{{.Image}}" in args:
            out = "\n".join(self.used)
        elif args[1:3] == ["image", "ls"]:
            out = "\n".join(self.listing)
        elif args[1:3] == ["image", "rm"]:
            self.removed.append(args[3])
        elif args[1] == "ps":
            prefix = "label=com.docker.compose.project="
            project = next((a[len(prefix):] for a in args if a.startswith(prefix)), None)
            out = "abc123\n" if project in self.running else ""
        elif args[1:3] == ["volume", "inspect"]:
            rc = 0 if args[3] in self.volumes else 1
        elif args[1:3] == ["volume", "create"]:
            self.volumes.add(args[-1])
        elif args[1:3] == ["image", "inspect"]:
            rc = 0 if args[-1] in self.images else 1
            out = self.labels.get(args[-1], "") if "--format" in args else ""
        elif args[1] == "build":
            self.images.add(args[args.index("-t") + 1])
            if "--label" in args:
                self.labels[args[args.index("-t") + 1]] = args[args.index("--label") + 1].split("=", 1)[1]
        elif args[1] == "tag":
            self.images.add(args[3])
            self.labels[args[3]] = self.labels.get(args[2], "")
        elif args[1] == "compose" and "config" in args:
            out = json.dumps(self.config)
        elif args[1] == "compose" and "ps" in args:
            out = "dbcontainer\n"
        elif args[1:3] == ["network", "inspect"]:
            out = "172.17.0.1\n"
        result = subprocess.CompletedProcess(args, rc, out, "")
        if check and rc != 0:
            raise flowstack.StackError("%s failed" % " ".join(args[:4]))
        return result


REAL_RUN = flowstack.run


def make_profile(name, **over):
    d = TMP / name / "stack"
    d.mkdir(parents=True)
    data = {"web_port_base": 8200, "db_port_base": 5500, "database": {"user": "app", "name": "app", "password": "p"},
            "images": {"web": {"image": "app:latest"}}, "keep_tables": ["sessions"]}
    data.update(over)
    (d / "stack.json").write_text(json.dumps(data))
    (d / "compose.yml").write_text("services: {}\n")
    return d


def new_stack(d, name="app"):
    state = TMP / ("state-" + d.parent.name)
    return flowstack.Stack(flowstack.Profile(d, name, state, TMP / ("cache-" + d.parent.name)), state_root=state)


def git_repo(name, files):
    root = TMP / name
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text)
    g = lambda *a: subprocess.run(["git", "-C", str(root)] + list(a), capture_output=True, check=True)
    g("init", "-q")
    g("add", ".")
    g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    return str(root.resolve())


def quiet(fn, *a, **k):
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        result = fn(*a, **k)
    return result, err.getvalue()


def profile_test():
    print("== profile")
    d = TMP / "bad" / "stack"
    d.mkdir(parents=True)
    (d / "stack.json").write_text(json.dumps({"database": {}}))
    try:
        flowstack.Profile(d, "bad", TMP, TMP)
        check(False, "a profile without web_port_base is refused")
    except flowstack.StackError as e:
        check("web_port_base" in str(e), "a profile without web_port_base is refused")
    s = new_stack(make_profile("urls"))
    s.use(2)
    check((s.url, s.api, s.web_port, s.db_port) == ("http://slot2.localhost:8202", "http://localhost:8202", 8202, 5502),
          "slot URLs and ports follow the profile's bases")
    d = make_profile("offset")
    shifted = flowstack.Stack(flowstack.Profile(d, "app", TMP / "state-offset", TMP / "cache-offset", 100),
                              state_root=TMP / "state-offset")
    shifted.use(1)
    check((shifted.url, shifted.web_port, shifted.db_port) == ("http://slot1.localhost:8301", 8301, 5601),
          "machine.json's stack_port_offset moves this machine's slot ports")
    check(s.project() == "flow-app-slot2" and s.p.baseline_db == "flow-app-baseline-db-data",
          "compose projects and baseline volumes are named flow-<stack>-..., in their own namespace")
    env = s.compose_env({"web": "custom:1"})
    check(env["FLOW_IMAGE_WEB"] == "custom:1" and env["FLOW_WEB_PORT"] == "8202" and env["FLOW_HTTPS_ENABLED"] == "false",
          "compose gets the slot's values and images as FLOW_* variables")


def ports_test():
    print("== ports stay on this machine")
    fake = FakeDocker()
    flowstack.run = fake
    s = new_stack(make_profile("ports"))
    s.use(1)
    try:
        s.check_ports()
        check(True, "a stack publishing only on 127.0.0.1 is accepted")
    except flowstack.StackError:
        check(False, "a stack publishing only on 127.0.0.1 is accepted")
    for svc, why in (({"ports": [{"published": "8201", "target": 80, "host_ip": ""}]}, "every interface"),
                     ({"ports": [{"published": "5432", "target": 5432, "host_ip": "0.0.0.0"}]}, "0.0.0.0"),
                     ({"network_mode": "host"}, "host networking")):
        fake.config = {"services": {"web": svc}}
        try:
            s.check_ports()
            check(False, "a stack listening beyond this machine (%s) is refused" % why)
        except flowstack.StackError as e:
            check("refusing to start" in str(e) and why in str(e),
                  "a stack listening beyond this machine (%s) is refused" % why)
    flowstack.run = REAL_RUN


def slots_test():
    print("== choosing a slot")
    fake = FakeDocker()
    flowstack.run = fake
    s = new_stack(make_profile("slots"))
    a, b = "/w/a", "/w/b"
    check(flowstack.choose_slot(s, a, None) == 1, "a new worktree gets the first free slot")
    s.set_holder(1, a)
    fake.running = {"flow-app-slot1"}
    check(flowstack.choose_slot(s, b, None) == 2, "a running slot of another worktree is skipped")
    check(flowstack.choose_slot(s, a, None) == 1, "a worktree gets its own slot back")
    s.set_holder(2, b)
    s.set_holder(1, b)
    check(s.holders() == {1: b}, "taking a slot moves the worktree off its old one")
    fake.running = {"flow-app-slot1", "flow-app-slot2", "flow-app-slot3"}
    try:
        flowstack.choose_slot(s, "/w/c", None)
        check(False, "with every slot running, a new worktree is refused with the holders listed")
    except flowstack.StackError as e:
        check("all 3 slots are running" in str(e) and "slot 1: /w/b" in str(e),
              "with every slot running, a new worktree is refused with the holders listed")
    check(flowstack.choose_slot(s, "/w/c", 3) == 3, "--slot takes a slot over")
    try:
        flowstack.choose_slot(s, "/w/c", 1, if_free=True)
        check(False, "--slot N --if-free never takes over a slot another worktree runs")
    except flowstack.StackError as e:
        check("not free" in str(e), "--slot N --if-free never takes over a slot another worktree runs")
    fake.running = {"flow-app-slot1"}
    check(flowstack.choose_slot(s, "/w/c", 2, if_free=True) == 2
          and flowstack.choose_slot(s, "/w/b", 1, if_free=True) == 1,
          "--if-free takes a slot nobody runs, or the worktree's own")
    check(flowstack.choose_slot(s, "/w/c", None, prefer=3) == 3 and flowstack.choose_slot(s, "/w/c", None, prefer=1) == 2,
          "--prefer-slot takes that slot when it isn't running, else the first free one")
    s.set_holder(2, "/w/c")
    check(flowstack.choose_slot(s, "/w/c", None, prefer=3) == 2, "a worktree's own slot comes before --prefer-slot")
    try:
        flowstack.choose_slot(s, "/w/c", 9)
        check(False, "--slot outside the profile's range is refused")
    except flowstack.StackError:
        check(True, "--slot outside the profile's range is refused")

    # A stopped worktree keeps its slot, and with it its data, while a slot nobody holds is there.
    s = new_stack(make_profile("slots-held"))
    here = [git_repo("held-%s" % n, {"a.txt": "x\n"}) for n in ("a", "b", "c")]
    a, b, c = here
    fake.running = set()
    s.set_holder(1, a)
    check(flowstack.choose_slot(s, "/w/new", None) == 2,
          "a new worktree gets a slot nobody holds before a stopped worktree's")
    check(flowstack.choose_slot(s, "/w/new", None, prefer=1) == 1 and flowstack.choose_slot(s, a, None) == 1,
          "after the worktree's own slot and --prefer-slot, as before")
    s.set_holder(2, b)
    fake.running = {"flow-app-slot2"}
    check(flowstack.choose_slot(s, "/w/new", None) == 3, "a running slot is never the one, held or not")
    s.set_holder(3, c)
    fake.running = set()
    for slot in (2, 3, 1):
        fake.running = {"flow-app-slot%d" % slot}
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            flowstack.cmd_down(s, here[slot - 1], None, [])
        fake.running = set()
        time.sleep(0.01)
    check(s.stopped_at(2) < s.stopped_at(3) < s.stopped_at(1) and s.holders() == {1: a, 2: b, 3: c},
          "`down` notes when it stopped a slot, and the worktree goes on holding it")
    check(flowstack.choose_slot(s, "/w/new", None) == 2,
          "with every slot held, a new worktree takes the one stopped longest ago")
    before = s.stopped_at(2)
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        flowstack.cmd_down(s, b, None, [])
    check(s.stopped_at(2) == before, "`down` on a slot already stopped leaves when it stopped as it was")
    s.set_holder(3, "/w/removed")
    check(flowstack.choose_slot(s, "/w/new", None) == 3, "a slot whose worktree is gone goes before any other held one")
    s.set_holder(3, c)
    s.stopped_file().write_text(json.dumps({"1": s.stopped_at(1), "2": s.stopped_at(2)}))
    check(s.stopped_at(3) == 0 and flowstack.choose_slot(s, "/w/new", None) == 3,
          "a slot stopped before stops were noted counts as stopped longest ago")
    s.stopped_file().write_text("not json")
    check(flowstack.choose_slot(s, "/w/new", None) == 1, "a note that cannot be read is no stop time: the lowest slot")
    fake.running = {"flow-app-slot1", "flow-app-slot3"}
    check(flowstack.choose_slot(s, "/w/new", None) == 2, "the only slot not running, whoever holds it")
    flowstack.run = REAL_RUN


def ls_test():
    print("== ls keeps the columns flow reads")
    fake = FakeDocker()
    flowstack.run = fake
    s = new_stack(make_profile("ls"))
    root = git_repo("ls-wt", {"a.txt": "x\n"})
    s.set_holder(1, root)
    fake.running = {"flow-app-slot1"}
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        flowstack.cmd_ls(s, root, None, [])
    rows = [l.split() for l in buf.getvalue().splitlines()[1:]]
    check(rows[0][0] == "1" and rows[0][2] == "running" and rows[0][-1] == root and rows[1][2] == "stopped",
          "each row is slot, URL, status, worktree, as flow's slot lookup expects")
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        flowstack.cmd_ls(s, root, None, ["--json"])
    data = json.loads(buf.getvalue())
    check(data["stack"] == s.p.name and data["reloads"] is True and data["slots"][0]["running"] is True
          and data["slots"][0]["worktree"] == root and data["slots"][0]["url"].startswith("http://slot1.localhost:")
          and data["slots"][0]["api"].startswith("http://localhost:") and data["slots"][1]["worktree"] is None
          and len(data["slots"]) == s.p.slots, "ls --json gives the stack, each slot's URLs, state and holder")
    check(data["ready"] == {}, "ls --json says no app has come up before flow stack saw one ready")
    s.note_ready(1)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        flowstack.cmd_ls(s, root, None, ["--json"])
    ready = json.loads(buf.getvalue())["ready"]
    check(list(ready) == [root] and ready[root] == s.ready_times()[root] > 0,
          "and then when each worktree's app last came up, by the worktree")
    s.set_holder(2, "/w/gone")
    fake.calls = []
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        flowstack.cmd_ls(s, root, None, ["--holders", "--json"])
    data = json.loads(buf.getvalue())
    check(data["slots"] == [{"number": 1, "worktree": root, "gone": False}, {"number": 2, "worktree": "/w/gone",
                                                                            "gone": True}] and not fake.calls,
          "ls --holders --json lists only the held slots, from the holder file, without asking Docker (%r)" % fake.calls)
    flowstack.run = REAL_RUN


FLAGS = """export const localConfig = () => ({
  logLevel: "info",
  verboseErrors: false,
  sandbox: false,
  retries: {
    inner: false,
  },
  slowQueryLog: false,
});
"""


def overlay_test():
    print("== overlays")
    root = git_repo("overlay-wt", {"src/config.ts": FLAGS})
    d = make_profile("overlay", overlays=[{
        "name": "config", "service": "api", "path": "src/config.ts", "target": "/app/src/config.ts",
        "patch": {"file": "config.patch"}, "set_lines": {"file": "config-extra", "line": "  {key}: {value},"}}])
    patched = FLAGS.replace("verboseErrors: false", "verboseErrors: true")
    a, b = TMP / "a.ts", TMP / "b.ts"
    a.write_text(FLAGS)
    b.write_text(patched)
    diff = subprocess.run(["diff", "-u", str(a), str(b)], capture_output=True, text=True).stdout
    (d / "config.patch").write_text(diff)
    (d / "config-extra").write_text("sandbox: true\nretries: true\nmissing: true\n# comment\n")
    s = new_stack(d)
    s.root = root
    s.use(1)
    mounts, log = quiet(s.prepare_overlays, False)
    text = mounts[0][1].read_text() if mounts else ""
    check(len(mounts) == 1 and mounts[0][0] == "api" and mounts[0][2] == "/app/src/config.ts",
          "an overlay mounts the prepared file over its target in its service")
    check("verboseErrors: true," in text and "  sandbox: true," in text and "slowQueryLog: false" in text,
          "the patch applies and set_lines sets keys by line")
    check("  retries: {" in text and "retries: true" not in text and "missing not found" in log,
          "a key that opens a block is left alone, and a missing key is reported")
    check((Path(root) / "src/config.ts").read_text() == FLAGS, "the worktree's file is never changed")
    override = json.loads(s.override_file(mounts).read_text())
    check(override["services"]["api"]["volumes"][0]["read_only"] is True,
          "overlay mounts go into a generated compose file, read-only")
    mounts, log = quiet(s.prepare_overlays, True)
    check(mounts == [] and "skipped (--no-overlays)" in log, "--no-overlays skips them")
    (Path(root) / "src/config.ts").write_text(FLAGS + "// local edit\n")
    mounts, log = quiet(s.prepare_overlays, False)
    check(mounts == [] and "its own edits" in log, "a worktree with its own edits to the file is left alone")
    subprocess.run(["git", "-C", root, "checkout", "--", "src/config.ts"], check=True)
    (Path(root) / "src/config.ts").write_text(FLAGS.replace("verboseErrors: false", "somethingElse: 1"))
    subprocess.run(["git", "-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "drift"], check=True)
    mounts, log = quiet(s.prepare_overlays, False)
    check(mounts == [] and "no longer applies" in log, "a patch that no longer applies runs without the overlay")
    flowstack.run = REAL_RUN


def overlay_from_main_test():
    print("== overlay patch from the main checkout")
    main = git_repo("main-checkout", {"src/config.ts": FLAGS})
    (Path(main) / "src/config.ts").write_text(FLAGS.replace("sandbox: false", "sandbox: true"))
    root = git_repo("main-wt", {"src/config.ts": FLAGS})
    d = make_profile("frommain", main_checkout=main, overlays=[{
        "service": "api", "path": "src/config.ts", "target": "/app/src/config.ts",
        "patch": {"from_main": True, "file": "config.patch"}}])
    s = new_stack(d)
    s.root = root
    s.use(1)
    mounts, _ = quiet(s.prepare_overlays, False)
    check(mounts and "sandbox: true" in mounts[0][1].read_text() and "sandbox: true" in (d / "config.patch").read_text(),
          "the main checkout's uncommitted diff is applied and saved as the patch file")
    subprocess.run(["git", "-C", main, "checkout", "--", "src/config.ts"], check=True)
    mounts, _ = quiet(s.prepare_overlays, False)
    check(mounts and "sandbox: true" in mounts[0][1].read_text(),
          "with a clean main checkout, the saved patch is used")


def https_test():
    print("== one https domain across stacks")
    fake = FakeDocker()
    flowstack.run = fake
    state = TMP / "https-state"
    one = flowstack.Stack(flowstack.Profile(make_profile("https1", https={"domain": "me.example"}), "one", state,
                                            TMP / "c1"), state_root=state)
    two = flowstack.Stack(flowstack.Profile(make_profile("https2", https={"domain": "me.example"}), "two", state,
                                            TMP / "c2"), state_root=state)
    one.use(1)
    one.set_https(True)
    check(one.url == "https://me.example" and one.api == "https://me.example" and one.compose_env()["FLOW_HTTPS_ENABLED"] == "true",
          "the https slot's browser and API URLs are the domain, with HTTPS_ENABLED for the app")
    two.use(1)
    check(two.url.startswith("http://slot1") and not two.is_https(1), "another stack's slot 1 is not the https one")
    fake.running = {"flow-one-slot1"}
    root = git_repo("https-wt", {"a.txt": "x\n"})
    try:
        quiet(flowstack.cmd_up, two, root, 1, ["--https"])
        check(False, "a second stack cannot take the domain while the holder's slot runs")
    except flowstack.StackError as e:
        check("already serves https://me.example" in str(e) and "one stack" in str(e),
              "a second stack cannot take the domain while the holder's slot runs")
    one.use(1)
    one.set_https(False)
    check(not one.https_file().exists() and one.url.startswith("http://slot1"), "switching https off frees the domain")
    flowstack.run = REAL_RUN


def env_test():
    print("== per-slot environment")
    fake = FakeDocker()
    flowstack.run = fake
    d = make_profile("envs", env_services=["api"])
    s = new_stack(d)
    root = git_repo("env-wt", {"a.txt": "x\n"})
    s.set_holder(1, root)
    s.wait_for_app = lambda: True
    quiet(flowstack.cmd_env, s, root, None, ["set", "A=1", "B=two=2"])
    check(s.env_file.read_text() == "A=1\nB=two=2\n", "env set records KEY=VALUE lines")
    recreate = [c for c in fake.calls if c[1] == "compose" and "--force-recreate" in c]
    check(recreate and recreate[-1][-1] == "api", "only the profile's env_services are recreated")
    quiet(flowstack.cmd_env, s, root, None, ["set", "A=3"])
    quiet(flowstack.cmd_env, s, root, None, ["unset", "B"])
    check(s.env_file.read_text() == "A=3\n", "env set replaces a key and unset removes one")
    check(s.env_file.stat().st_mode & 0o777 == 0o600, "a slot's environment, which holds keys, is readable by its owner only")
    os.chmod(str(s.env_file), 0o644)
    s.use(s.slot)
    check(s.env_file.stat().st_mode & 0o777 == 0o600, "an older slot's environment is made owner-only when it is used")
    card = TMP / "env-card"
    (card / "given").mkdir(parents=True)
    (card / "given" / "T2").write_text("sk_test_given_42\n")
    (card / "given" / "T3").write_text("ada@example.com\nHunter2024!\n")
    os.environ["FLOW_TASK_DIR"] = str(card)
    try:
        quiet(flowstack.cmd_env, s, root, None, ["set", "STRIPE_KEY", "--given", "T2"])
        quiet(flowstack.cmd_env, s, root, None, ["set", "LOGIN", "--given", "T3"])
        listed = io.StringIO()
        with contextlib.redirect_stdout(listed), contextlib.redirect_stderr(io.StringIO()):
            flowstack.cmd_env(s, root, None, ["list"])
        check(s.env_file.read_text() == "A=3\nSTRIPE_KEY=sk_test_given_42\nLOGIN_1=ada@example.com\nLOGIN_2=Hunter2024!\n"
              and "sk_test_given_42" not in listed.getvalue() and "Hunter2024!" not in listed.getvalue()
              and "STRIPE_KEY=(the key given for T2, hidden)" in listed.getvalue() and "A=3" in listed.getvalue(),
              "env set --given puts the key the person gave in the slot (one variable a line) and list never shows it")
        quiet(flowstack.cmd_env, s, root, None, ["set", "STRIPE_KEY=plain"])
        quiet(flowstack.cmd_env, s, root, None, ["unset", "LOGIN_1", "LOGIN_2"])
        check(flowstack.given_keys(s) == {}, "a key set again by hand, or unset, is no longer hidden")
        for bad in (["set", "K", "--given", "T9"], ["set", "K", "--given", "../x"]):
            try:
                quiet(flowstack.cmd_env, s, root, None, bad)
                check(False, "env set --given refuses %s" % bad[-1])
            except flowstack.StackError:
                check(True, "env set --given refuses %s" % bad[-1])
    finally:
        del os.environ["FLOW_TASK_DIR"]
    quiet(flowstack.cmd_env, s, root, None, ["set", "A=3"])
    for bad in (["set", "nokey"], ["set", "1BAD=x"]):
        try:
            quiet(flowstack.cmd_env, s, root, None, bad)
            check(False, "env refuses %s" % bad[1])
        except flowstack.StackError:
            check(True, "env refuses %s" % bad[1])
    flowstack.run = REAL_RUN


def kept_rows_test():
    print("== kept rows survive a reset")
    fake = FakeDocker()
    psql = []

    def pg(container, *args, input=None, check=False):
        psql.append((args, input))
        return subprocess.CompletedProcess(args, 0, "", "")
    s = new_stack(make_profile("kept"))
    s.use(1)
    s.pg = pg
    (s.cache / "kept-ids.json").write_text(json.dumps({"sessions": ["a1", "b'2"]}))
    (s.cache / "kept.sql").write_text("insert into sessions values ('a1');\n")
    s.restore_kept("db")
    check("delete from sessions where id in ('a1','b''2')" in psql[0][0][-1] and "insert into sessions" in psql[1][1],
          "kept rows are deleted by id, quotes escaped, then reinserted")


def images_test():
    print("== images and compose variables")
    fake = FakeDocker()
    flowstack.run = fake
    d = make_profile("img", images={"web": {"image": "app-web:latest", "dockerfile": "Dockerfile", "context": "."}})
    s = new_stack(d)
    s.root = git_repo("img-wt", {"Dockerfile": "FROM scratch\n"})
    s.use(1)
    (d / "compose.yml").write_text("services:\n  web:\n    image: ${FLOW_WEB_IMAGE}\n    env_file: ${FLOW_ENV_FILE}\n")
    try:
        s.check_variables()
        check(False, "a compose file using a variable flow does not set is refused by name")
    except flowstack.StackError as e:
        check("FLOW_WEB_IMAGE" in str(e) and "FLOW_IMAGE_WEB" in str(e) and "FLOW_ENV_FILE" not in str(e).split("It sets")[0],
              "a compose file using a variable flow does not set is refused by name, with the ones it does set")
    (d / "compose.yml").write_text("services:\n  web:\n    image: ${FLOW_IMAGE_WEB}\n")
    s.check_variables()
    fake.images.add("app-web:latest")
    images = quiet(s.pick_images, False)[0]
    check(images["web"] == "app-web:latest" and not [c for c in fake.calls if c[1] == "build"],
          "an image built before flow keyed images by their lockfiles (no label) is still used as it is")
    fake.images.discard("app-web:latest")
    images, log = quiet(s.pick_images, False)
    built = [c for c in fake.calls if c[1] == "build"]
    key = s.build_key(s.p.raw["images"]["web"])
    check(len(built) == 1 and images["web"] == "flow-app-web:deps-%s" % key and "flow.build-key=%s" % key in built[0]
          and "app-web:latest" in fake.images and "first build here" in log,
          "an image missing on this machine is built without --build, keyed by its Dockerfile and lockfiles, and "
          "also tagged with the profile's name")
    s.root = git_repo("img-wt2", {"Dockerfile": "FROM scratch\n"})
    fake.calls.clear()
    images = quiet(s.pick_images, False)[0]
    check(images["web"] == "flow-app-web:deps-%s" % key and not [c for c in fake.calls if c[1] == "build"],
          "another worktree with the same Dockerfile and lockfiles uses that image instead of building again")
    s.root = git_repo("img-wt3", {"Dockerfile": "FROM scratch\nCOPY deps/ /deps/\n", "deps/a.txt": "1\n",
                                  "package-lock.json": "{}"})
    first = s.build_key(s.p.raw["images"]["web"])
    Path(s.root, "deps", "a.txt").write_text("2\n")
    Path(s.root, "src.js").write_text("code")
    check(s.build_key(s.p.raw["images"]["web"]) != first, "a file the Dockerfile copies in by name changes the key")
    second = s.build_key(s.p.raw["images"]["web"])
    Path(s.root, "src.js").write_text("other code")
    check(s.build_key(s.p.raw["images"]["web"]) == second, "the app's own code does not")
    Path(s.root, "package-lock.json").write_text('{"lockfileVersion": 3}')
    check(s.build_key(s.p.raw["images"]["web"]) != second, "a lockfile does")
    fake.calls.clear()
    real_task = os.environ.get("FLOW_TASK_DIR")
    task = TMP / "img-task"
    task.mkdir()
    os.environ["FLOW_TASK_DIR"] = str(task)
    try:
        quiet(flowstack.main, ["progress", "Writing the profile"], None, None, TMP, TMP)
        images, log = quiet(s.pick_images, False)
        steps = flowstack.setup_state(task)["steps"]
        builds = len([c for c in fake.calls if c[1] == "build"])
        (task / flowstack.SETUP_FILE).unlink()
        quiet(flowstack.main, ["progress", "Writing the profile"], None, None, TMP, TMP)
        quiet(flowstack.main, ["progress", "Building the app's images"], None, None, TMP, TMP)
        Path(s.root, "package-lock.json").write_text('{"lockfileVersion": 4}')
        quiet(s.pick_images, False)
        own_step = flowstack.setup_state(task)["steps"]
        quiet(flowstack.main, ["progress", "Building the app's images", "--done"], None, None, TMP, TMP)
        done_step = flowstack.setup_state(task)["steps"]
    finally:
        if real_task is None:
            os.environ.pop("FLOW_TASK_DIR")
        else:
            os.environ["FLOW_TASK_DIR"] = real_task
    check(builds == 1 and "Building the app image, about 1 min" in log
          and [(x["step"], x["state"]) for x in steps] == [("Writing the profile", "done"),
                                                           ("Building the app image, about 1 min", "running")],
          "new lockfiles build a new image; flow says how long it should take from the last build, in the setup's "
          "progress too")
    check([x["step"] for x in own_step] == ["Writing the profile", "Building the app image, about 1 min"]
          and own_step[-1].get("since"),
          "when the agent already reported its build step, flow words that step instead of adding another, with "
          "when the build started")
    check(done_step[-1]["step"] == "Building the app image, about 1 min" and done_step[-1]["state"] == "done"
          and len(done_step) == 2,
          "the agent marking its own build step done, in its own words, finishes the step flow reworded")
    events = [json.loads(l) for l in (task / "events.jsonl").read_text().splitlines()]
    mine = [e for e in events if e.get("by") == "flow"]
    check([(e["step"], e.get("replaces")) for e in mine] == [("Building the app image, about 1 min", None),
                                                              ("Building the app image, about 1 min",
                                                               "Building the app's images")]
          and all(e["since"] and e["state"] == "running" for e in mine)
          and not [e for e in events if e.get("by") != "flow" and "since" in e],
          "flow's own build step is a stack_setup event marked by flow, naming the step it rewords and when it "
          "started, for the turn's stream to pass on; the agent's steps are not marked")
    images = quiet(s.pick_images, True)[0]
    check(images["web"].startswith("flow-app-img-wt3"), "--build still makes the worktree's own image")
    fake.calls.clear()
    quiet(s.pick_images, False)
    check(not [c for c in fake.calls if c[1] == "build"], "an image already built is not built again without --build")
    s.p.raw["images"]["web"].update(dockerfile="{stack}/Dockerfile", context="{stack}")
    fake.calls.clear()
    quiet(s.pick_images, True)
    built = [c for c in fake.calls if c[1] == "build"][0]
    check(str(d / "Dockerfile") in built and built[-1] == str(d),
          "a Dockerfile and context in the stack folder are named as {stack}/..., so the profile works on any machine")
    flowstack.run = REAL_RUN


def several_images_test():
    print("== a setup building several images: each is a step, and a stage of a multi-stage Dockerfile")
    fake = FakeDocker()
    flowstack.run = fake
    d = make_profile("multi", images={"vote": {"image": "vote:dev", "dockerfile": "vote/Dockerfile", "context": "vote",
                                               "target": "dev"},
                                      "worker": {"image": "worker:dev", "dockerfile": "worker/Dockerfile",
                                                 "context": "worker"}})
    s = new_stack(d, "voting")
    s.root = git_repo("multi-wt", {"vote/Dockerfile": "FROM scratch AS dev\nFROM scratch\n",
                                   "worker/Dockerfile": "FROM scratch\n"})
    s.use(1)
    task = TMP / "multi-task"
    task.mkdir()
    real_task = os.environ.get("FLOW_TASK_DIR")
    os.environ["FLOW_TASK_DIR"] = str(task)
    try:
        quiet(flowstack.main, ["progress", "Building the app's images"], None, None, TMP, TMP)
        quiet(s.pick_images, False)
        steps = flowstack.setup_state(task)["steps"]
    finally:
        if real_task is None:
            os.environ.pop("FLOW_TASK_DIR")
        else:
            os.environ["FLOW_TASK_DIR"] = real_task
    check([(x["step"].split(" (")[0], x["state"], x.get("was")) for x in steps]
          == [("Building the vote image", "done", "Building the app's images"),
              ("Building the worker image", "running", None)],
          "the agent's build step names the first image; each later image is a step of its own after it")
    built = [c for c in fake.calls if c[1] == "build"]
    vote = s.p.raw["images"]["vote"]
    key = s.build_key(vote)
    check(any("--target" in c and c[c.index("--target") + 1] == "dev" for c in built)
          and key != s.build_key(dict(vote, target=None)),
          "an image's `target` builds that stage of its Dockerfile, and is part of the image's key")
    flowstack.run = REAL_RUN


def http_status_test():
    print("== the health check asks as curl does")
    import http.server
    import threading

    class Proxyish(http.server.BaseHTTPRequestHandler):
        def do_GET(self):   # Create React App's proxy passes on only a request that accepts something
            if self.path == "/login":      # a sign-in that sends the browser to the identity provider's host
                self.send_response(302)
                self.send_header("Location", "http://idp.localhost:%d/authorize" % self.server.server_port)
            elif self.path == "/authorize":
                self.send_response(200 if self.headers.get("Host", "").startswith("idp.localhost:") else 400)
            else:
                self.send_response(200 if self.headers.get("Accept") else 404)
            self.end_headers()

        def log_message(self, *a):
            pass
    server = http.server.HTTPServer(("127.0.0.1", 0), Proxyish)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        check(flowstack.http_status("http://127.0.0.1:%d/api/health" % server.server_port) == 200,
              "a health path behind a dev server's API proxy answers, since the check sends Accept: */*")
        check(flowstack.http_status("http://127.0.0.1:%d/login" % server.server_port) == 200,
              "a redirect to <name>.localhost (a mock) is followed to this Mac, with its own Host header, as the "
              "browser does; the system resolver alone does not know those names")
    finally:
        server.shutdown()


def failed_reset_test():
    print("== a slot whose data reset fails stays the worktree's")
    fake = FakeDocker()
    flowstack.run = fake
    s = new_stack(make_profile("failreset"))
    root = git_repo("failreset-wt", {"a.txt": "x\n"})
    s.root = root
    s.use(1)
    real = s.reset_data

    def fails(*a):
        fake.running.add("flow-app-slot1")          # the store's container started, then never became ready
        raise flowstack.StackError("MongoDB in abc did not become ready")
    s.reset_data = fails
    try:
        quiet(flowstack.start_slot, s, True, False, False, False)
        check(False, "the failed reset is an error")
    except flowstack.StackError:
        pass
    s.reset_data = real
    check(s.holder(1) == root and flowstack.choose_slot(s, root, None) == 1 and s.slot_of(root) == 1,
          "the slot stays this worktree's, so the next `up` retries it and `down` stops it, instead of an unowned "
          "slot left running that the next `up` steps over")
    flowstack.run = REAL_RUN


def prune_test():
    print("== older app images are pruned: the newest two of each, and any a container uses, are kept")
    fake = FakeDocker()
    flowstack.run = fake
    d = make_profile("prune", images={"web": {"image": "shop-web:latest", "dockerfile": "Dockerfile"},
                                      "worker": {"image": "shop-worker:latest", "dockerfile": "Dockerfile"}})
    s = new_stack(d, "shop")
    s.root = git_repo("prune-wt", {"Dockerfile": "FROM scratch\n"})
    s.use(1)
    row = lambda image, day, size="1.2GB": "%s\t2026-12-%02d 10:00:00 +0000 UTC\t%s" % (image, day, size)
    fake.listing = [row("flow-shop-web:deps-aaa", 10), row("flow-shop-web:deps-bbb", 9),
                    row("flow-shop-web:deps-ccc", 8), row("flow-shop-web:deps-ddd", 7, "900MB"),
                    row("flow-shop-worker:deps-eee", 6), row("flow-shop-worker:deps-fff", 5),
                    row("flow-shopx-web:deps-111", 1), row("flow-shopx-web:deps-222", 2), row("flow-shopx-web:deps-333", 3),
                    row("flow-shop-web:latest", 1), row("<none>:<none>", 1), row("postgres:16", 1)]
    fake.used = ["flow-shop-web:deps-ccc", "postgres:16"]
    check([r["image"] for r in s.prunable_images()] == ["flow-shop-web:deps-ddd"],
          "only this stack's deps- images beyond the newest two of each are listed, never one a container uses, "
          "another stack's (even one whose name starts the same), an untagged one or anything else")
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        flowstack.cmd_ls(s, s.root, None, ["--json"])
    check(json.loads(buf.getvalue())["disk"] == {"prunable_images": [
              {"image": "flow-shop-web:deps-ddd", "size": "900MB", "created": "2026-12-07 10:00:00"}]},
          "ls --json says what a prune would remove, without removing it")
    check(not fake.removed and not [c for c in fake.calls if c[1:3] == ["image", "rm"]], "listing removes nothing")
    key = s.build_key(s.p.raw["images"]["web"])
    fake.listing += [row("flow-shop-web:deps-%s" % key, 1), row("flow-shop-worker:deps-%s" % key, 1)]
    quiet(s.pick_images, False)
    check(fake.removed == ["flow-shop-web:deps-ddd"],
          "a successful build prunes once, keeping the images it just built even when they are not among the newest")
    fake.removed.clear()
    quiet(flowstack.cmd_purge, s, s.root, None, ["--all"])
    check(fake.removed == ["flow-shop-web:deps-ddd", "flow-shop-web:deps-%s" % key, "flow-shop-worker:deps-%s" % key]
          and all("-f" not in c and "--force" not in c for c in fake.calls if c[1:3] == ["image", "rm"]),
          "flow stack purge prunes too, never forcing a removal")
    plain = new_stack(make_profile("prune-plain"), "shop")
    fake.calls.clear()
    check(plain.prunable_images() == [] and not fake.calls, "a stack that builds no image asks Docker nothing")
    flowstack.run = REAL_RUN


class TeardownDocker(FakeDocker):
    """FakeDocker with the containers, volumes, networks and images of a few slots, for teardown. Containers,
    volumes and networks carry their compose project; `busy` names what docker refuses to remove (in use)."""

    def __init__(self):
        super().__init__()
        self.ctrs = {}      # id -> (name, project, size)
        self.vols = {}      # name -> (project or None, size)
        self.nets = {}      # name -> project
        self.imgs = {}      # tag -> size
        self.busy = set()
        self.fail_once = set()

    def __call__(self, args, check=True, capture=True, input=None, env=None, quiet=False):
        if args[0] != "docker":
            return super().__call__(args, check, capture, input, env, quiet)
        label = next((a.split("=", 2)[2] for a in args if a.startswith("label=com.docker.compose.project=")), None)
        rc, text = 0, ""
        if args[1] == "ps" and "-a" in args and "{{.ID}}\t{{.Names}}" in args:
            text = "\n".join("%s\t%s" % (i, c[0]) for i, c in self.ctrs.items() if c[1] == label)
        elif args[1:3] == ["container", "inspect"]:
            text = str(self.ctrs[args[-1]][2]) if args[-1] in self.ctrs else ""
        elif args[1] == "rm":
            rc = 0 if self.ctrs.pop(args[-1], None) else 1
        elif args[1:3] == ["volume", "ls"]:
            text = "\n".join(n for n, v in self.vols.items() if v[0] == label)
        elif args[1:3] == ["volume", "inspect"]:
            rc = 0 if args[3] in self.vols else 1
        elif args[1:3] == ["volume", "rm"]:
            if args[3] in self.fail_once:
                self.fail_once.discard(args[3])
                self.calls.append(args)
                raise RuntimeError("the machine went to sleep")
            rc = 1 if args[3] in self.busy or args[3] not in self.vols else 0
            if not rc:
                del self.vols[args[3]]
        elif args[1:3] == ["system", "df"]:
            # As docker prints it: one object, each volume's Size human-readable and Links a string.
            text = json.dumps({"Images": [], "Containers": [], "BuildCache": [], "Volumes": [
                {"Name": n, "Labels": "com.docker.compose.project=%s,com.docker.compose.volume=x" % (v[0] or ""),
                 "Links": "1", "Size": v[1], "Mountpoint": "/var/lib/docker/volumes/%s/_data" % n, "Scope": "local"}
                for n, v in self.vols.items()]})
        elif args[1:3] == ["network", "ls"]:
            text = "\n".join(n for n, pr in self.nets.items() if pr == label)
        elif args[1:3] == ["network", "rm"]:
            rc = 0 if self.nets.pop(args[3], None) else 1
        elif args[1:3] == ["image", "inspect"]:
            rc = 0 if args[-1] in self.imgs else 1
            text = str(self.imgs.get(args[-1], "")) if "--format" in args else ""
        elif args[1:3] == ["image", "rm"]:
            rc = 1 if args[3] in self.busy or args[3] not in self.imgs else 0
            if not rc:
                del self.imgs[args[3]]
        else:
            return super().__call__(args, check, capture, input, env, quiet)
        self.calls.append(args)
        if check and rc != 0:
            raise flowstack.StackError("%s failed" % " ".join(args[:4]))
        return subprocess.CompletedProcess(args, rc, text, "")


def teardown_lines(s, holder, cmd="teardown"):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        quiet(flowstack.COMMANDS[cmd], s, holder, None, ["--holder", holder, "--json"])
    return [json.loads(l) for l in buf.getvalue().splitlines() if l.strip()]


def teardown_test():
    print("== teardown: everything a finished card's slot made, by exact name, never pruned, never another's")
    # Step lengths are kept for later estimates (lib/flowprogress.py): here, not in the machine's state folder.
    real_state = os.environ.get("FLOW_STATE_DIR")
    os.environ["FLOW_STATE_DIR"] = str(TMP / "teardown-flow-state")
    fake = TeardownDocker()
    flowstack.run = fake
    d = make_profile("teardown", database={"user": "app", "name": "app", "password": "p", "volume": "pgdata"},
                     volumes=[{"volume": "uploads", "reset": True}], https={"domain": "me.example"},
                     images={"web": {"image": "app:latest", "dockerfile": "Dockerfile"}},
                     mocks=[{"name": "aws", "recipe": "aws", "services": "s3"}, {"name": "idp", "recipe": "oidc"}])
    s = new_stack(d, "shop")
    wt = str(TMP / "teardown-wt")
    other = str(TMP / "teardown-other")
    s.set_holder(2, wt)
    s.set_holder(3, other)
    s.use(2)
    s.set_https(True)
    (s.cache / "env").write_text("A=1\n")
    (s.cache / "mocks" / "aws").mkdir(parents=True)
    (s.cache / "mocks" / "aws" / "state.json").write_text("{" + " " * 2000 + "}")
    s.use(3)
    (s.cache / "env").write_text("B=2\n")
    fake.ctrs = {"c1": ("flow-shop-slot2-web-1", "flow-shop-slot2", 1000), "c2": ("flow-shop-slot2-db-1",
                 "flow-shop-slot2", 2000), "c3": ("flow-shop-slot2-aws-1", "flow-shop-slot2", 300),
                 "c4": ("flow-shop-slot2-flow-router-1", "flow-shop-slot2", 10),
                 "c9": ("flow-shop-slot3-web-1", "flow-shop-slot3", 5000), "m1": ("flow-mail", None, 7)}
    fake.vols = {"flow-shop-slot2_pgdata": ("flow-shop-slot2", "40kB"), "flow-shop-slot2_uploads": (None, "5kB"),
                 "flow-shop-slot2_aws-data": ("flow-shop-slot2", "700B"), "flow-shop-slot3_pgdata": ("flow-shop-slot3", "9B")}
    fake.nets = {"flow-shop-slot2_default": "flow-shop-slot2", "flow-shop-slot3_default": "flow-shop-slot3"}
    fake.imgs = {"flow-shop-teardown-wt-web:latest": 300000, "flow-shop-web:deps-abc123": 900000,
                 "flow-shop-teardown-other-web:latest": 300000, "app:latest": 100}
    fake.calls.clear()
    lines = teardown_lines(s, wt)
    got = lines[-1]
    prog = [l for l in lines[:-1] if l.get("event") == "progress"]
    check(got["slot"] == 2 and got["stack"] == "shop" and got["holder"] == wt and not got["already"],
          "it names the stack, the slot and the worktree that held it")
    check(sorted(got["containers"]) == ["flow-shop-slot2-aws-1", "flow-shop-slot2-db-1", "flow-shop-slot2-flow-router-1",
                                        "flow-shop-slot2-web-1"], "the slot's containers go, its mocks' and router's too")
    check(sorted(got["volumes"]) == ["flow-shop-slot2_aws-data", "flow-shop-slot2_pgdata", "flow-shop-slot2_uploads"]
          and got["networks"] == ["flow-shop-slot2_default"],
          "its seeded databases, the volumes its project made (mock state) and its network go")
    check(got["images"] == ["flow-shop-teardown-wt-web:latest"],
          "only the image `up --build` made for that worktree goes; the shared :deps image stays")
    check(got["bytes"] == {"containers": 3310, "volumes": 45700, "images": 300000, "files": got["bytes"]["files"]}
          and got["bytes"]["files"] > 2000 and got["freed"] == sum(got["bytes"].values()),
          "it says the bytes it freed, by kind and in total (%r)" % got["bytes"])
    check(got["router"]["https"] and not (s.machine_state / "https.json").exists() and 8202 in got["ports"]
          and sorted(got["mocks"]) == ["aws", "idp"], "its https domain is given back and its ports are listed")
    check(s.holder(2) is None and s.holder(3) == other and not (s.p.cache / "slot2").exists()
          and (s.p.cache / "slot3" / "env").read_text() == "B=2\n",
          "its holder line and cached files (environment, mocks' state) are gone; the other slot's are not")
    check("c9" in fake.ctrs and "m1" in fake.ctrs and "flow-shop-slot3_pgdata" in fake.vols
          and "flow-shop-slot3_default" in fake.nets and "flow-shop-web:deps-abc123" in fake.imgs
          and "flow-shop-teardown-other-web:latest" in fake.imgs and "app:latest" in fake.imgs,
          "another slot's containers, data, network and image, the mail catcher and the shared images are untouched")
    removals = [c for c in fake.calls if c[1] == "rm" or c[1:3] in (["volume", "rm"], ["network", "rm"], ["image", "rm"])]
    check(removals and all(len([a for a in c[2:] if not a.startswith("-") and a not in ("rm",)]) == 1 for c in removals)
          and not [c for c in fake.calls if c[1:3] == ["image", "rm"] and "-f" in c],
          "each thing by its exact name or id, one at a time; images never forced")
    check(not [c for c in fake.calls if "prune" in c] and
          all(c[1] in ("ps", "volume", "network") and ("ls" in c or c[1] == "ps") for c in fake.calls if "--filter" in c)
          and not [c for c in fake.calls if c[1] == "compose" and "down" in c],
          "nothing is pruned; a filter only ever lists the slot's own project, never removes")
    check(prog and all(p["command"] == "stack-teardown" and p["of"] == 6 and 1 <= p["step"] <= 6 for p in prog)
          and [p["phase"] for p in prog if p["count"] is None and p["state"] == "running"] ==
          ["containers", "volumes", "networks", "images", "router", "files"]
          and any(p["count"] == {"done": 4, "of": 4, "unit": "containers"} for p in prog) and prog[-1]["state"] == "done",
          "progress lines: a step each, counts as it goes, done at the end")
    shape = {"command", "phase", "step", "of", "label", "steps", "count", "started", "command_started", "estimate_s",
             "later_s", "eta_s", "took", "last_output", "pid", "state"}
    check(all(shape <= set(p) and p["type"] == "flow" and p["event"] == "progress" and p["stack"] == "shop"
              and p["slot"] == 2 for p in prog) and len(prog[-1]["took"]) == 6 and prog[-1]["eta_s"] == 0,
          "in the shape every long command's progress has (started, estimates, time left, took), for this stack's slot")
    fake.calls.clear()
    again = teardown_lines(s, wt)[-1]
    check(again["already"] and again["volumes"] == got["volumes"] and again["freed"] == got["freed"]
          and not [c for c in fake.calls if "rm" in c], "again, it only reports what it did")
    check(teardown_lines(s, wt, "release")[-1]["volumes"] == got["volumes"],
          "`release`, the name flow done calls it by, is the same command with the same report")

    # docker system df -v --format '{{json .}}' exactly as docker prints it.
    real = ('{"BuildCache":[],"Containers":[],"Images":[],"Volumes":[{"Driver":"local",'
            '"Labels":"com.docker.compose.project=flow-acme-slot1,com.docker.compose.volume=db-data",'
            '"Links":"1","Mountpoint":"/var/lib/docker/volumes/flow-acme-slot1_db-data/_data",'
            '"Name":"flow-acme-slot1_db-data","Scope":"local","Size":"190.7MB"},{"Driver":"local","Labels":"",'
            '"Links":"0","Mountpoint":"","Name":"cache","Scope":"local","Size":"12.3kB"},{"Driver":"local",'
            '"Labels":"","Links":"0","Mountpoint":"","Name":"big","Scope":"local","Size":"1.5GB"},'
            '{"Driver":"local","Labels":"","Links":"0","Mountpoint":"","Name":"empty","Scope":"local","Size":"0B"}]}')
    real_run = flowstack.run
    flowstack.run = lambda args, **k: subprocess.CompletedProcess(args, 0, real + "\n", "")
    sizes = flowstack.Teardown(s, wt).volume_sizes()
    flowstack.run = lambda args, **k: subprocess.CompletedProcess(args, 0, "not json", "")
    unreadable = flowstack.Teardown(s, wt).volume_sizes()
    flowstack.run = real_run
    check(sizes == {"flow-acme-slot1_db-data": 190700000, "cache": 12300, "big": 1500000000, "empty": 0}
          and unreadable == {}, "volume sizes read from docker's own df output (190.7MB, kB, GB, B); none when unreadable")

    # A run that stops part way carries on where it was.
    wt2 = str(TMP / "teardown-wt2")
    s.set_holder(1, wt2)
    fake.ctrs = {"d1": ("flow-shop-slot1-web-1", "flow-shop-slot1", 100)}
    fake.vols = {"flow-shop-slot1_pgdata": ("flow-shop-slot1", "1kB"), "flow-shop-slot1_uploads": (None, "2kB")}
    fake.fail_once = {"flow-shop-slot1_uploads"}
    try:
        teardown_lines(s, wt2)
        stopped = False
    except RuntimeError:
        stopped = True
    fake.calls.clear()
    resumed = teardown_lines(s, wt2)[-1]
    check(stopped and resumed["containers"] == ["flow-shop-slot1-web-1"]
          and sorted(resumed["volumes"]) == ["flow-shop-slot1_pgdata", "flow-shop-slot1_uploads"]
          and resumed["bytes"]["volumes"] == 3000 and not [c for c in fake.calls if c[1] == "rm"]
          and s.holder(1) is None, "a run that stopped carries on: what it removed stays counted, nothing is redone")

    # In use elsewhere: kept and said; a worktree with no slot: nothing at all.
    wt3 = str(TMP / "teardown-wt3")
    s.set_holder(4 if s.p.slots >= 4 else 1, wt3)
    fake.imgs["flow-shop-teardown-wt3-web:latest"] = 5
    fake.busy = {"flow-shop-teardown-wt3-web:latest"}
    kept = teardown_lines(s, wt3)[-1]
    check(kept["images"] == [] and kept["kept"] == [{"what": "image", "name": "flow-shop-teardown-wt3-web:latest",
                                                     "why": "a container outside the slot still uses it"}]
          and "flow-shop-teardown-wt3-web:latest" in fake.imgs, "an image another container uses stays, and says why")
    fake.calls.clear()
    none = teardown_lines(s, str(TMP / "never-held"))[-1]
    check(none["slot"] is None and none["freed"] == 0 and not [c for c in fake.calls if "rm" in c],
          "a worktree that holds no slot: nothing removed")

    # The slot went to another worktree after the plan was made: that card's things are left alone.
    wt5 = str(TMP / "teardown-wt5")
    s.set_holder(1, wt5)
    td = flowstack.Teardown(s, wt5)
    td.rec = {"holder": wt5, "stack": "shop", "slot": 1, "project": "flow-shop-slot1", "status": "running",
              "done": [], "removed": {"containers": [], "volumes": [], "networks": [], "images": []},
              "bytes": {"containers": 0, "volumes": 0, "images": 0, "files": 0}, "kept": [], "mocks": []}
    td.save()
    s.set_holder(1, str(TMP / "teardown-newer"))
    fake.ctrs = {"e1": ("flow-shop-slot1-web-1", "flow-shop-slot1", 100)}
    taken = teardown_lines(s, wt5)[-1]
    check(taken["containers"] == [] and "e1" in fake.ctrs and s.holder(1) == str(TMP / "teardown-newer")
          and taken["kept"][0]["what"] == "slot", "a slot another worktree holds now is left alone, and it says so")
    flowstack.run = REAL_RUN
    if real_state is None:
        os.environ.pop("FLOW_STATE_DIR", None)
    else:
        os.environ["FLOW_STATE_DIR"] = real_state


def main_test():
    print("== flow stack command line")
    buf, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
        rc = flowstack.main(["ls"], None, None, TMP / "s", TMP / "c", cwd=str(TMP))
    check(rc == 1 and "no stack profile" in err.getvalue(), "a repository without a profile gets a clear error")
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
        rc = flowstack.main(["up", "--slot", "x"], TMP, "app", TMP / "s", TMP / "c", cwd=str(TMP))
    check(rc == 2, "--slot must be a number")


def mail_test():
    print("== mail catcher")
    d = make_profile("mail", mail={"smtp_port": 1025, "ui_port": 8025})
    profile = flowstack.Profile(d, "mail", TMP / "state-mail", TMP / "cache-mail")
    real_platform, real_open = sys.platform, flowstack.port_open
    try:
        for platform, answering in (("linux", False), ("linux", True), ("darwin", False)):
            fake = FakeDocker()
            flowstack.run = fake
            sys.platform, flowstack.port_open = platform, (lambda port, host="127.0.0.1", a=answering: a)
            quiet(flowstack.ensure_mail, profile)
            started = [c for c in fake.calls if c[1:2] == ["run"]]
            if (platform, answering) == ("linux", False):
                args = started[0] if started else []
                published = [args[i + 1] for i, a in enumerate(args) if a == "-p"]
                check(sorted(published) == ["127.0.0.1:1025:1025", "127.0.0.1:8025:8025", "172.17.0.1:1025:1025"]
                      and "flow-mail" in args and "unless-stopped" in args,
                      "on Linux with nothing on the SMTP port, flow starts flow-mail on loopback and the Docker gateway only")
            else:
                check(not started, "no mail catcher is started %s" % (
                    "when one already answers" if answering else "on a Mac"))
    finally:
        sys.platform, flowstack.port_open = real_platform, real_open
    plain = flowstack.Profile(make_profile("nomail"), "nomail", TMP / "state-nomail", TMP / "cache-nomail")
    fake = FakeDocker()
    flowstack.run = fake
    flowstack.ensure_mail(plain)
    check(not fake.calls, "a profile without `mail` never starts one")



# --------------------------------------------------------------------------------------- legacy postgres trace
# Every Docker command today's Postgres-only code makes for a profile with `database` (start, reset, baseline refresh
# from a running and a stopped main stack, import, export) was recorded in tests/fixtures/stack-postgres-trace.json
# before the data adapters existed. The adapter code must make exactly the same calls: an old profile behaves the
# same. `python3 tests/stack_test.py --record-legacy` records it again (only ever from code known to be right).

LEGACY_FIXTURE = Path(HERE) / "fixtures" / "stack-postgres-trace.json"


class TraceDocker(FakeDocker):
    """FakeDocker that also answers what the baseline code asks: the main stack's container, its mounts and whether
    it runs. Direct subprocess calls (pg_dump pipes) are recorded through TraceSubprocess."""

    def __init__(self, main_running):
        FakeDocker.__init__(self)
        self.main_running = main_running

    def __call__(self, args, check=True, capture=True, input=None, env=None, quiet=False):
        if args[0] == "docker" and args[1] == "ps" and "-a" in args:
            self.calls.append(args)
            return subprocess.CompletedProcess(args, 0, "maindb\n", "")
        if args[0] == "docker" and args[1] == "inspect":
            self.calls.append(args)
            fmt = args[args.index("--format") + 1]
            text = ("true" if self.main_running else "false") if "Running" in fmt else "main_db-data"
            return subprocess.CompletedProcess(args, 0, text + "\n", "")
        if args[0] == "docker" and args[1:3] == ["volume", "inspect"] and args[3] == "main_db-data":
            self.calls.append(args)
            return subprocess.CompletedProcess(args, 0, "", "")
        r = FakeDocker.__call__(self, args, check=check, capture=capture, input=None, env=env, quiet=quiet)
        if input is not None and args[0] == "docker":
            self.calls[-1] = args + ["<input: %s>" % input.strip().splitlines()[0][:60]]
        return r


class TraceSubprocess:
    PIPE = subprocess.PIPE
    CompletedProcess = subprocess.CompletedProcess
    TimeoutExpired = subprocess.TimeoutExpired

    def __init__(self, docker):
        self.docker = docker

    def run(self, args, **kw):
        if args[0] != "docker":
            return subprocess.run(args, **kw)
        self.docker.calls.append(["<direct>"] + list(args))
        if hasattr(kw.get("stdout"), "write"):
            kw["stdout"].write(b"fake")
        return subprocess.CompletedProcess(args, 0, b"" if not kw.get("text") else "", b"")

    def Popen(self, args, **kw):
        self.docker.calls.append(["<pipe>"] + list(args))
        return subprocess.Popen(["true"], stdout=subprocess.PIPE)


def legacy_trace():
    """The Docker calls of one round of every data operation on a legacy (`database`) profile, paths made relative."""
    trace = {}
    real_sub, real_sleep = flowstack.subprocess, flowstack.time.sleep
    base = TMP / "legacy"
    try:
        flowstack.time.sleep = lambda s: None
        for case in ("start_fresh", "refresh_stopped", "reset_existing", "import", "export"):
            shutil.rmtree(str(base), ignore_errors=True)
            d = base / "stack"
            d.mkdir(parents=True)
            (d / "stack.json").write_text(json.dumps({
                "web_port_base": 8200, "db_port_base": 5500,
                "database": {"user": "app", "name": "app", "password": "p", "image": "postgres:16-alpine"},
                "images": {"web": {"image": "app:latest"}}, "keep_tables": ["sessions", "api_keys"],
                "volumes": [{"volume": "cache", "reset": True},
                            {"volume": "uploads", "baseline_from": {"service": "api", "path": "/uploads"}}],
                "baseline": {"main_project": "main"}}))
            (d / "compose.yml").write_text("services: {}\n")
            (d / "seed").mkdir()
            (d / "seed" / "01-users.sql").write_text("insert into users values (1);\n")
            fake = TraceDocker(main_running=case != "refresh_stopped")
            flowstack.run = fake
            flowstack.subprocess = TraceSubprocess(fake)
            state = base / "state"
            s = flowstack.Stack(flowstack.Profile(d, "legacy", state, base / "cache"), state_root=state)
            root = base / "wt"
            root.mkdir()
            s.root = str(root)
            s.use(1)
            if case == "start_fresh":
                with contextlib.redirect_stdout(io.StringIO()):
                    quiet(flowstack.start_slot, s, True, False, False, False)
            elif case == "refresh_stopped":
                quiet(s.baseline_refresh)
            elif case == "reset_existing":
                fake.volumes |= {s.p.baseline_db, s.volume_name("db-data"), s.p.baseline_volume("uploads")}
                quiet(s.reset_data, {"web": "app:latest"}, [])
            elif case == "import":
                dump = base / "in.dump"
                dump.write_text("x")
                tar = base / "uploads.tar"
                tar.write_text("x")
                quiet(s.baseline_import, str(dump), ["uploads=%s" % tar])
            elif case == "export":
                fake.volumes |= {s.p.baseline_db, s.p.baseline_volume("uploads")}
                quiet(s.baseline_export, str(base / "out.dump"), ["uploads=%s" % (base / "uploads.tar")])
            trace[case] = [[a.replace(str(base.resolve()), "<TMP>").replace(str(base), "<TMP>") for a in c]
                           for c in fake.calls]
    finally:
        flowstack.subprocess, flowstack.time.sleep = real_sub, real_sleep
        flowstack.run = REAL_RUN
    return trace


def legacy_test():
    print("== an old profile (database, keep_tables, seed/*.sql) behaves exactly as before the data adapters")
    want = json.loads(LEGACY_FIXTURE.read_text())
    got = legacy_trace()
    for case in want:
        same = got.get(case) == want[case]
        if not same:
            for i, (a, b) in enumerate(zip(got.get(case) or [], want[case])):
                if a != b:
                    print("  first difference at call %d:\n    now:    %s\n    before: %s" % (i, a, b))
                    break
            else:
                print("  %d calls now, %d before" % (len(got.get(case) or []), len(want[case])))
        check(same, "%s: the same %d Docker calls in the same order" % (case, len(want[case])))



# --------------------------------------------------------------------------------------- data stores


class StoreDocker(TraceDocker):
    """TraceDocker with answers for the newer commands: `compose config --services`, a service's logs, `compose exec`
    and any docker command containing a given word."""

    def __init__(self, main_running=True):
        TraceDocker.__init__(self, main_running)
        self.services = ["web", "api"]
        self.logs = {}
        self.answers = {}
        self.inputs = []

    def __call__(self, args, check=True, capture=True, input=None, env=None, quiet=False):
        if input is not None:
            self.inputs.append(input)
        if args[0] == "docker" and args[1] == "compose" and "--services" in args:
            self.calls.append(args)
            return subprocess.CompletedProcess(args, 0, "\n".join(self.services) + "\n", "")
        if args[0] == "docker" and args[1] == "compose" and "logs" in args:
            self.calls.append(args)
            return subprocess.CompletedProcess(args, 0, self.logs.get(args[-1], ""), "")
        if args[0] == "docker":
            for word, text in self.answers.items():
                if word in args:
                    self.calls.append(args + (["<input: %s>" % input.strip()[:200]] if input else []))
                    return subprocess.CompletedProcess(args, 0, text, "")
        return TraceDocker.__call__(self, args, check=check, capture=capture, input=input, env=env, quiet=quiet)


class StoreCase:
    """A throwaway stack with `data` (and whatever else the profile says) on fake Docker; `calls()` are the Docker
    commands since the last call, as strings."""

    def __init__(self, name, profile, files=None, main_running=True):
        self.base = TMP / ("store-" + name)
        shutil.rmtree(str(self.base), ignore_errors=True)
        d = self.base / "stack"
        d.mkdir(parents=True)
        data = dict({"web_port_base": 8400, "images": {"web": {"image": "app:latest"}},
                     "baseline": {"main_project": "main"}}, **profile)
        (d / "stack.json").write_text(json.dumps(data))
        (d / "compose.yml").write_text("services: {}\n")
        for rel, text in (files or {}).items():
            (d / rel).parent.mkdir(parents=True, exist_ok=True)
            (d / rel).write_text(text)
        self.fake = StoreDocker(main_running)
        flowstack.run = self.fake
        flowstack.subprocess = TraceSubprocess(self.fake)
        flowstack.time.sleep = lambda s: None
        state = self.base / "state"
        self.stack = flowstack.Stack(flowstack.Profile(d, name, state, self.base / "cache"), state_root=state)
        root = self.base / "wt"
        root.mkdir()
        self.stack.root = str(root)
        self.stack.use(1)
        self.dir = d

    def calls(self):
        out = [" ".join(c).replace(str(self.base), "<TMP>") for c in self.fake.calls]
        self.fake.calls = []
        return out


REAL_SUBPROCESS, REAL_SLEEP = flowstack.subprocess, flowstack.time.sleep


def restore_fakes():
    flowstack.run, flowstack.subprocess, flowstack.time.sleep = REAL_RUN, REAL_SUBPROCESS, REAL_SLEEP


def has(calls, *words):
    """The first call containing every word, or None."""
    return next((c for c in calls if all(w in c for w in words)), None)


def order(calls, *words):
    """Whether calls containing each word come in this order."""
    idx = [next((i for i, c in enumerate(calls) if w in c), None) for w in words]
    return None not in idx and idx == sorted(idx)


def profile_data_test():
    print("== profile: data stores")
    for bad, why in (({"database": {}, "data": []}, "both"), ({"data": [{"adapter": "oracle", "volume": "v",
                                                                       "service": "db"}]}, "oracle"),
                     ({"data": [{"adapter": "redis", "volume": "a"}, {"adapter": "redis", "volume": "b"}]}, "two data"),
                     ({"data": [{"adapter": "volume"}]}, "volume"), ({}, "'data'"),
                     ({"data": [{"adapter": "redis", "baseline": "later"}]}, "main, import or empty")):
        d = TMP / ("badstore-%d" % abs(hash(why))) / "stack"
        d.mkdir(parents=True)
        (d / "stack.json").write_text(json.dumps(dict({"web_port_base": 8000}, **bad)))
        try:
            flowstack.Profile(d, "x", TMP, TMP)
            check(False, "a profile with %s is refused" % why)
        except flowstack.StackError as e:
            check(why in str(e), "a profile with a bad data store (%s) is refused with the reason" % why)
    case = StoreCase("ports", {"data": [{"adapter": "postgres", "port_base": 5700},
                                        {"adapter": "redis", "port_base": 6400, "baseline": "empty"},
                                        {"adapter": "volume", "volume": "uploads"}]})
    env = case.stack.compose_env()
    check(env["FLOW_DB_PORT"] == "5701" and env["FLOW_DB_PORT"] == env.get("FLOW_DB_PORT")
          and env["FLOW_REDIS_PORT"] == "6401" and "FLOW_UPLOADS_PORT" not in env,
          "each store's port_base gives FLOW_<ID>_PORT, and the first store's is FLOW_DB_PORT")
    ids = [st.id for st in case.stack.p.stores]
    check(ids == ["db", "redis", "uploads"] and case.stack.p.baseline_db == "flow-ports-baseline-db-data",
          "store ids default to the service (or the volume), and the first store is the stack's database")
    check(flowstack.store_ids(case.stack.p.raw) == ids
          and flowstack.store_ids({"data": [{"adapter": "mongo", "id": "Docs"}, {"adapter": "redis"}]}) == ["docs", "redis"],
          "`flow sync --data` reads the same ids from the profile alone")
    case = StoreCase("nodata", {"data": []})
    s = case.stack
    check(s.p.stores == [] and s.p.db is None, "`data: []` is an app that keeps no data")
    _, log = quiet(s.reset_data, {"web": "app:latest"}, [])
    check("keeps no data" in log and "baseline" not in log and not has(case.calls(), "volume rm"),
          "its reset only clears the slot's environment, with no talk of a baseline")
    restore_fakes()


def postgres_store_test():
    print("== postgres store (data) matches the database profile it replaces")
    try:
        old = StoreCase("pgold", {"database": {"user": "app", "name": "app", "password": "p"},
                                  "keep_tables": ["sessions"]})
        quiet(old.stack.ensure_baseline)
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.start_slot, old.stack, True, False, False, False)
        before = old.calls()
        new = StoreCase("pgold", {"data": [{"adapter": "postgres", "user": "app", "name": "app", "password": "p",
                                            "keep": ["sessions"]}]})
        quiet(new.stack.ensure_baseline)
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.start_slot, new.stack, True, False, False, False)
        check(new.calls() == before, "a `data` postgres store makes the same calls as the `database` it replaces")
    finally:
        restore_fakes()


def mysql_store_test():
    print("== mysql store")
    try:
        case = StoreCase("my", {"data": [{"adapter": "mysql", "user": "app", "name": "shop", "password": "pw",
                                          "keep": ["sessions"]}]}, files={"seed/01.sql": "insert into x values (1);\n"})
        st = case.stack
        case.fake.volumes |= {st.p.baseline_db, st.volume_name("db-data")}
        case.fake.answers = {"select id from sessions": "s1\ns2\n", "--no-create-info": "INSERT INTO sessions VALUES ('s1');\n"}
        quiet(st.reset_data, {"web": "app:latest"}, [])
        c = case.calls()
        check(has(c, "MYSQL_PWD=pw", "mysqladmin ping -h 127.0.0.1 -u app"),
              "readiness is mysqladmin ping over TCP (the first-time init runs with networking off)")
        check(order(c, "--no-create-info", "down --remove-orphans", "cp -a", "delete from sessions where id in ('s1','s2')",
                    "INSERT INTO sessions", "insert into x values"),
              "kept rows are saved, the volume restored, kept rows deleted by id and reinserted, then the seeds run")
        check(not [x for x in c if "-ppw" in x or "--password" in x], "the password is never a mysql argument")
        case.calls()
        dump = case.base / "shop.sql"
        dump.write_text("x")
        quiet(st.baseline_import, str(dump))
        c = case.calls()
        check(has(c, "run -d", "MYSQL_DATABASE=shop", "MYSQL_USER=app", "mysql:8.4")
              and has(c, "<direct>", "exec -i", "mysql -h 127.0.0.1 -u app shop"),
              "import loads a mysqldump file into a temporary MySQL on the baseline volume")
        quiet(st.baseline_refresh)
        c = case.calls()
        check(has(c, "<pipe>", "mysqldump", "--single-transaction", "shop"),
              "refresh from a running main database pipes mysqldump into the baseline")
    finally:
        restore_fakes()


def mongo_store_test():
    print("== mongo store")
    try:
        case = StoreCase("mg", {"data": [{"adapter": "mongo", "name": "app", "user": "root", "password": "pw",
                                          "keep": ["sessions"]}]}, files={"seed/01.js": "db.x.insertOne({a: 1})\n"})
        st = case.stack
        case.fake.volumes |= {st.p.baseline_db, st.volume_name("mongo-data")}
        case.fake.answers = {"mongoexport": '[{"_id": "s1"}]\n'}
        quiet(st.reset_data, {"web": "app:latest"}, [])
        c = case.calls()
        check(has(c, "hostname -i", "mongosh", "ping"),
              "readiness asks the container's own address (the first-time init listens on localhost only)")
        check(has(c, "command -v mongosh || command -v mongo)", "ping")
              and has(c, "command -v mongosh || command -v mongo)", "insertOne"),
              "readiness and seeds use mongosh, or the `mongo` shell of MongoDB 4.x and earlier, which has no mongosh")
        check(order(c, "mongoexport", "cp -a", "mongoimport", "insertOne")
              and has(c, "mongoimport", "--mode upsert", '_id": "s1"'),
              "kept collections are exported, then upserted by _id after the restore, then the seeds run")
        quiet(st.baseline_refresh)
        c = case.calls()
        check(has(c, "<pipe>", "mongodump --archive") and has(c, "<direct>", "mongorestore --archive --drop")
              and has(c, "MONGO_INITDB_ROOT_USERNAME=root"),
              "refresh pipes mongodump into a temporary MongoDB with the same login")
    finally:
        restore_fakes()


def redis_store_test():
    print("== redis store")
    try:
        case = StoreCase("rd", {"data": [{"adapter": "redis", "keep": ["sess:*"], "password": "pw"}]},
                         files={"seed/01.redis": "SET feature on\n"})
        st = case.stack
        case.fake.volumes |= {st.p.baseline_db, st.volume_name("redis-data")}
        case.fake.answers = {"EVAL": "736573733a31 0 0a0b\n"}
        quiet(st.reset_data, {"web": "app:latest"}, [])
        c = case.calls()
        check(has(c, "redis-cli -a pw --no-auth-warning ping"), "readiness is a PONG from redis-cli")
        check(has(c, "--raw EVAL", "sess:*") and "DUMP" in has(c, "--raw EVAL"),
              "keys matching the keep patterns are dumped")
        restore = [x for x in case.fake.inputs if x.startswith("EVAL")]
        check(restore and "RESTORE" in restore[0] and restore[0].rstrip().endswith("0 736573733a31 0 0a0b")
              and order(c, "cp -a", "<input: EVAL"),
              "after the restore, kept keys come back with RESTORE ... REPLACE, hex-encoded through text pipes")
        check(has(c, "<input: SET feature on"), "*.redis seeds are fed to redis-cli")
        case.calls()
        rdb = case.base / "dump.rdb"
        rdb.write_text("REDIS")
        quiet(st.baseline_import, str(rdb))
        c = case.calls()
        check(has(c, "/dump.rdb:ro", "cp /dump.rdb /to/dump.rdb") and not has(c, "run -d"),
              "a dump.rdb is imported by copying it into the baseline volume, with no temporary server")
        quiet(st.baseline_export, str(case.base / "out.rdb"))
        check(has(case.calls(), "<direct>", "cat /from/dump.rdb"), "and exported the same way")
        quiet(st.baseline_refresh)
        c = case.calls()
        check(has(c, "cp -a /from/. /to/") and not has(c, "<pipe>"), "refresh copies the main volume")
    finally:
        restore_fakes()


def volume_store_test():
    print("== volume store")
    try:
        case = StoreCase("vol", {"data": [{"adapter": "postgres"},
                                           {"adapter": "volume", "id": "uploads", "volume": "uploads",
                                            "service": "api", "path": "/app/uploads", "keep": ["avatars"]}]},
                         files={"seed/uploads/01.tar": "x"})
        st = case.stack
        case.fake.volumes |= {st.p.baseline_db, st.volume_name("db-data"), st.volume_name("uploads"),
                              st.store("uploads").baseline_volume}
        quiet(st.reset_data, {"web": "app:latest"}, [])
        c = case.calls()
        check(not has(c, "up -d --no-deps uploads") and not has(c, "up -d --no-deps api"),
              "a volume store starts no service of its own")
        check(order(c, "tar -cf - -T -", "volume rm flow-vol-slot1_db-data flow-vol-slot1_uploads",
                    "flow-vol-baseline-uploads:/from:ro -v flow-vol-slot1_uploads:/to", "tar -xf - -C /v",
                    "/seed.tar:ro"),
              "kept paths are tarred, the volume replaced from the baseline, the paths put back, the seed tars extracted")
        helpers = [x for x in c if re.search(r" alpine(:\S+)? ", x + " ")]
        check(helpers and all(" alpine:3.20 " in x + " " for x in helpers),
              "the helper that copies a volume's files runs a pinned alpine, never whatever `alpine` is today")
        uploads = case.base / "u.tar"
        uploads.write_text("x")
        dump = case.base / "db.dump"
        dump.write_text("x")
        quiet(st.baseline_import, str(dump), ["uploads=%s" % uploads])
        c = case.calls()
        check(has(c, "pg_restore") and has(c, "flow-vol-baseline-uploads:/to", "tar -xf /archive.tar"),
              "baseline import takes the first store's dump and <id>=<tar> for a volume store")
        quiet(st.baseline_import, None, ["uploads=%s" % uploads])
        c = case.calls()
        check(not has(c, "pg_restore") and has(c, "tar -xf /archive.tar"), "a named store can be imported on its own")
        check(st.split_baseline_args(["uploads=%s" % uploads]) == (None, ["uploads=%s" % uploads])
              and st.split_baseline_args(["a.dump", "uploads=b"]) == ("a.dump", ["uploads=b"]),
              "`baseline import` reads a leading <id>=<file> as a named store")
    finally:
        restore_fakes()


def empty_store_test():
    print("== stores that start empty")
    try:
        case = StoreCase("empty", {"baseline": {}, "data": [
            {"adapter": "postgres", "baseline": "empty"}, {"adapter": "redis", "baseline": "empty"}]})
        st = case.stack
        quiet(st.ensure_baseline)
        check(not has(case.calls(), "volume create"), "an empty store needs no baseline before its first start")
        _, log = quiet(st.reset_data, {"web": "app:latest"}, [])
        c = case.calls()
        check(not has(c, "cp -a") and has(c, "volume create", "flow-empty-slot1_db-data")
              and has(c, "volume create", "flow-empty-slot1_redis-data") and "start empty" in log,
              "a reset gives each empty store a new, empty volume")
        case.fake.volumes.add(st.p.baseline_db)
        quiet(st.reset_data, {"web": "app:latest"}, [])
        check(has(case.calls(), "flow-empty-baseline-db-data:/from:ro"),
              "once a baseline is imported for it, the store starts from that instead")
        mixed = StoreCase("mixed", {"baseline": {}, "data": [{"adapter": "postgres"},
                                                             {"adapter": "redis", "baseline": "import"}]})
        mixed.fake.volumes.add(mixed.stack.p.baseline_db)
        try:
            quiet(mixed.stack.ensure_baseline)
            check(False, "a missing baseline for a second store is named")
        except flowstack.StackError as e:
            check("redis" in str(e) and "redis=<file>" in str(e), "a missing baseline for a second store is named")
        # `flow sync --data` names every store, so one with no baseline here is skipped rather than stopping it.
        out = TMP / "mixed-export"
        out.mkdir()
        quiet(flowstack.cmd_baseline, mixed.stack, None, None,
              ["export", "db=%s" % (out / "db.baseline"), "redis=%s" % (out / "redis.baseline")])
        c = mixed.calls()
        check(has(c, "pg_dump") and not has(c, "flow-mixed-baseline-redis-data:/from"),
              "an export that names every store writes the ones with a baseline and skips the rest")
    finally:
        restore_fakes()


# --------------------------------------------------------------------------------------- mocks


MOCKS = [{"name": "mail", "recipe": "mailpit"},
         {"name": "aws", "recipe": "aws", "services": "s3,sqs", "to": ["api"], "buckets": "uploads, avatars",
          "queues": ["jobs", "events.fifo"], "init": ".aws/localstack.sh, ./scripts/topics.sh"},
         {"name": "k8s", "recipe": "k3s", "port_base": 9100},
         {"name": "idp", "recipe": "oidc"},
         {"name": "stripe", "recipe": "http", "openapi": "mocks/stripe/openapi.json",
          "env": {"STRIPE_API_BASE": "{url}/v1"}},
         {"name": "ldap", "service": {"image": "ldap:1", "environment": {"LDAP_PORT": "{port}",
                                                                          "CONFIG": '{"port": {port}}'}},
          "inspect": {"http": "/log"}}]


def mocks_profile_test():
    print("== mocks: reading the profile")
    try:
        found = flowmocks.read({"web_port_base": 8400, "mocks": MOCKS}, port_offset=100)
        check([m["recipe"] for m in found] == ["mailpit", "localstack", "k3s", "oidc", "http", "service"],
              "recipes are found by name or alias (aws is localstack), and a mock with its own service is one too")
        check([m["port_base"] for m in found] == [8410, 8420, 9200, 8440, 8450, 8460],
              "port bases default to web_port_base + 10 per place in the list; an explicit one moves with the offset")
        listing = io.StringIO()
        with contextlib.redirect_stdout(listing):
            flowstack.main(["mocks", "recipes", "--json"], None, None, TMP, TMP)
        listing = json.loads(listing.getvalue())
        rows = {r["recipe"]: r for r in listing["recipes"]}
        used = {f for r in rows.values() for p in r["ports"] for f in re.findall(r"\{\w+\}", str(p["port"]) + p["for"])}
        check(all(r["ports"] and r["stands_for"] and "env" in r for r in rows.values())
              and {"port": 1025, "protocol": "smtp", "for": rows["mailpit"]["ports"][0]["for"]} in rows["mailpit"]["ports"]
              and rows["mailpit"]["env"]["SMTP_PORT"] == "1025" and used <= set(listing["placeholders"]),
              "`mocks recipes --json` gives each recipe's ports, env defaults and what it stands for (Mailpit's SMTP "
              "on 1025 inside Docker), with every placeholder they use explained")
        check("no hybrid flow" in rows["oidc"]["limits"] and "implicit flow" in rows["oidc"]["limits"]
              and "/v2/logout" in rows["oidc"]["limits"]
              and "aws-sdk-v2.js" in rows["localstack"]["limits"] and "limits" not in rows["mailpit"],
              "a recipe says what it does and does not do that apps commonly expect: the oidc mock's flows and "
              "logouts, the SDKs that ignore AWS_ENDPOINT_URL")
        for bad, why in (([{"name": "Bad Name", "recipe": "http"}], "lowercase"), ([{"recipe": "nope"}], "no mock recipe"),
                         ([{"name": "a"}], "needs a 'recipe'"), ([{"name": "a", "recipe": "http"},
                                                                 {"name": "a", "recipe": "http"}], "two mocks")):
            try:
                flowmocks.read({"web_port_base": 1, "mocks": bad})
                check(False, "a bad mock (%s) is refused" % why)
            except flowmocks.MockError as e:
                check(why in str(e), "a bad mock (%s) is refused with the reason" % why)
    finally:
        restore_fakes()


def mocks_wiring_test():
    print("== mocks: in the slot's compose project")
    try:
        spec = {"openapi": "3.0.0", "paths": {}}
        case = StoreCase("mk", {"data": [], "mocks": MOCKS, "env_services": []},
                         files={"mocks/stripe/openapi.json": json.dumps(spec)})
        st = case.stack
        case.fake.services = ["web", "api", "worker"]
        f = st.write_wiring()
        w = json.loads(f.read_text())["services"]
        check(w["mail"]["ports"] == ["127.0.0.1:8411:8411"] and w["mail"]["networks"]["default"]["aliases"] == ["mail.localhost"]
              and w["mail"]["environment"]["MP_UI_BIND_ADDR"] == "0.0.0.0:8411",
              "a mock listens on the same port inside and out, published on 127.0.0.1 only, and answers to <name>.localhost")
        check(w["aws"]["environment"]["SERVICES"] == "s3,sqs" and w["aws"]["environment"]["SQS_ENDPOINT_STRATEGY"] == "path"
              and w["api"]["environment"]["AWS_ENDPOINT_URL"] == "http://aws.localhost:8421"
              and "AWS_ENDPOINT_URL" not in w["web"].get("environment", {}),
              "`to` limits a mock's variables to the services named; queue URLs are path-style, so containers reach them")
        hook = case.base / "cache/mk/slot1/mocks/aws/ready.d/flow-resources.sh"
        script = hook.read_text() if hook.is_file() else ""
        check("awslocal s3 mb s3://uploads" in script and "awslocal s3 mb s3://avatars" in script
              and "--queue-name jobs >" in script and "--queue-name events.fifo --attributes FifoQueue=true" in script
              and script.strip().endswith("touch /tmp/flow-ready") and os.access(str(hook), os.X_OK)
              and any(v.endswith("/ready.d:/etc/localstack/init/ready.d:ro") for v in w["aws"]["volumes"])
              and w["aws"]["healthcheck"]["test"] == ["CMD", "test", "-f", "/tmp/flow-ready"],
              "LocalStack makes the buckets and queues the profile names at every start (each slot's starts empty), "
              "and is healthy only once they exist")
        init = script.splitlines()
        check(any(v == "${FLOW_ROOT}/.aws/localstack.sh:/flow-init/0-localstack.sh:ro" for v in w["aws"]["volumes"])
              and any(v == "${FLOW_ROOT}/scripts/topics.sh:/flow-init/1-topics.sh:ro" for v in w["aws"]["volumes"])
              and [l.split(" ||")[0] for l in init if l.startswith("bash ")] == [
                  "bash /flow-init/0-localstack.sh", "bash /flow-init/1-topics.sh"]
              and init.index("bash /flow-init/0-localstack.sh || { echo \"flow: the init script .aws/localstack.sh "
                             "failed\" >&2; exit 1; }") > max(i for i, l in enumerate(init) if "create-queue" in l)
              and init[-1] == "touch /tmp/flow-ready",
              "`init` runs the repository's own LocalStack scripts from the slot's worktree, in order, after the "
              "buckets and queues; one that fails leaves the mock unhealthy")
        here = os.getcwd()
        try:
            os.chdir(str(case.base))
            names = flowmocks.service_names(flowmocks.read({"web_port_base": 8400, "mocks": MOCKS}))
            check("aws" in names and not (case.base / "ready.d").exists(),
                  "learning a mock's service names writes nothing (no ready.d in the folder flow runs in)")
        finally:
            os.chdir(here)
        try:
            flowmocks.wiring([{"name": "aws", "recipe": "localstack", "port_base": 1, "init": "../outside.sh"}],
                             str(case.base), 1, str(case.base / "cache/x"), lambda m: [])
            check(False, "an init script outside the repository is refused")
        except flowmocks.MockError as e:
            check("not a path inside the repository" in str(e), "an init script outside the repository is refused")
        check(any(v["target"] == "/flow-mocks/aws/aws-sdk-v2.js" and v["source"].endswith("lib/flowmock-aws-sdk-v2.js")
                  for v in w["api"]["volumes"]),
              "the services it serves get the preload that points the AWS SDK for JavaScript v2 at it")
        check(w["web"]["environment"]["SMTP_HOST"] == "mail" and w["worker"]["environment"]["SMTP_PORT"] == "1025"
              and "SMTP_HOST" not in w["mail"].get("environment", {}),
              "without `to` or env_services, every service of the compose file gets them, but no mock does")
        check(w["k8s"]["privileged"] is True and "--https-listen-port=9101" in w["k8s"]["command"]
              and w["k8s"]["depends_on"] == ["k8s-kubeconfig"] and "https://k8s:9101" in w["k8s-kubeconfig"]["command"][2]
              and w["web"]["environment"]["KUBECONFIG"] == "/flow-mocks/k8s/kubeconfig"
              and any(v["target"] == "/flow-mocks/k8s" and v["read_only"] for v in w["web"]["volumes"])
              and (case.base / "cache/mk/slot1/mocks/k8s").is_dir(),
              "k3s runs privileged with a sidecar that rewrites its kubeconfig, mounted read-only in the app")
        check(w["web"]["environment"]["OIDC_ISSUER_URL"] == "http://idp.localhost:8441/default"
              and w["idp"]["environment"] == {"PORT": "8441", "UPSTREAM": "http://idp-provider:8080"}
              and w["idp"]["ports"] == ["127.0.0.1:8441:8441"] and w["idp"]["depends_on"] == ["idp-provider"]
              and any(v.endswith("/flow/flowmock-oidc-shim.py:ro") for v in w["idp"]["volumes"])
              and w["idp-provider"]["environment"]["SERVER_PORT"] == "8080" and "ports" not in w["idp-provider"]
              and "OIDC_ISSUER_URL" not in w["idp-provider"].get("environment", {}),
              "the identity provider's issuer is one URL for the browser and the backend, served by the shim in front "
              "of the provider, which publishes nothing itself")
        check(any(v.endswith("/flow/flowmockhttp.py:ro") for v in w["stripe"]["volumes"])
              and any("/mocks/stripe/openapi.json:/mock/openapi.json:ro" in v for v in w["stripe"]["volumes"])
              and w["stripe"]["environment"]["OPENAPI"] == "/mock/openapi.json"
              and w["web"]["environment"]["STRIPE_API_BASE"] == "http://stripe.localhost:8451/v1",
              "the HTTP mock runs flow's server with the spec from the private folder, and `env` fills {url}")
        check(w["ldap"]["environment"] == {"LDAP_PORT": "8461", "CONFIG": '{"port": 8461}'}
              and w["ldap"]["image"] == "ldap:1", "an own service gets its placeholders filled, other braces kept")
        env = st.compose_env()
        check(env["FLOW_MOCK_STRIPE_URL"] == "http://stripe.localhost:8451" and env["FLOW_MOCK_K8S_PORT"] == "9101",
              "the compose file can use FLOW_MOCK_<NAME>_URL and _PORT")
        case.calls()
        st.compose("ps")
        check(case.calls()[-1].endswith("-f <TMP>/cache/mk/slot1/flow.compose.json ps"),
              "every compose command of the slot includes the generated file")
        case.fake.config = {"services": {"mail": {"ports": [{"published": "8411", "target": 8411, "host_ip": "127.0.0.1"}]}}}
        st.check_ports()
        check(True, "the mocks' ports pass the loopback check")
        plain = StoreCase("nomk", {"data": []})
        plain.stack.wiring_file().write_text("{}")
        plain.stack.write_wiring()
        check(not plain.stack.wiring_file().exists(), "a profile without mocks has no generated file (a stale one goes)")
    finally:
        restore_fakes()


def mocks_inspect_test():
    print("== mocks: what they received")
    real_fetch = flowmocks.fetch_json
    try:
        case = StoreCase("mi", {"data": [], "mocks": MOCKS[:5] + [MOCKS[5]], "env_services": ["web"]},
                         files={"mocks/stripe/openapi.json": "{}"})
        st = case.stack
        st.set_holder(1, str(case.base / "wt"))
        fetched = []

        def fetch(url, method="GET", body=None):
            fetched.append((method, url))
            if "/api/v1/messages" in url:
                return {"messages": [{"ID": "m1", "Created": "2026-12-12T10:00:00Z", "Subject": "Your invite",
                                      "From": {"Address": "app@example.com"}, "To": [{"Address": "ada@example.com"}],
                                      "Snippet": "Join"}]}
            if "/__flow/requests" in url:
                return [{"method": "POST", "path": "/v1/charges", "status": 200}]
            if url.endswith("/log"):
                return [{"line": "bind"}]
            return None
        flowmocks.fetch_json = fetch
        case.fake.answers = {"-q": "abc\n", "api-resources": "pods\nevents\ndeployments.apps\nwidgets.example.com\n",
                             "--ignore-not-found": json.dumps({"items": [
                                 {"kind": "Deployment", "metadata": {"name": "op", "namespace": "apps"}},
                                 {"kind": "Pod", "metadata": {"name": "coredns", "namespace": "kube-system"}},
                                 {"kind": "Widget", "metadata": {"name": "w1", "namespace": "default"}},
                                 {"kind": "ConfigMap", "metadata": {"name": "kube-root-ca.crt", "namespace": "apps"}},
                                 {"kind": "ClusterRole", "metadata": {"name": "edit", "labels": {
                                     "kubernetes.io/bootstrapping": "rbac-defaults"}}},
                                 {"kind": "CustomResourceDefinition", "metadata": {"name": "helmcharts.helm.cattle.io",
                                                                                    "labels": {"objectset.rio.cattle.io/hash": "x"}}},
                                 {"kind": "CustomResourceDefinition", "metadata": {"name": "widgets.example.com"}}]})}
        case.fake.logs = {
            "aws": "2026-12-12T10:00:01Z 2026-12-12T10:00:01.000  INFO --- [et.reactor-0] localstack.request.aws : "
                   "AWS s3.PutObject => 200\nnoise\n" + "".join(
                       "2026-12-12T10:00:%02dZ x localstack.request.aws : AWS sqs.ReceiveMessage => 200\n" % t
                       for t in (5, 10, 15)) +
                   "2026-12-12T10:00:16Z x localstack.request.aws : AWS sns.Publish => 200\n"
                   "2026-12-12T10:00:20Z x localstack.request.aws : AWS sqs.ReceiveMessage => 200\n",
            "idp-provider": "2026-12-12T10:00:02Z DEBUG no.nav.security.mock.oauth2.http.OAuth2HttpRequestHandler - "
                            "handle token request OAuth2HttpRequest(headers=Host: x\n2026-12-12T10:00:02Z , "
                            "method=POST, originalUrl=http://idp.localhost:8441/default/token, body=client_secret="
                            "s3cret)\n",
            "idp": "2026-12-12T10:00:01Z flow-oidc implicit authorize /default/authorize\n"
                   "2026-12-12T10:00:03Z flow-oidc logout /v2/logout\n"}
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            quiet(flowstack.main, ["mocks", "1", "--json"], case.dir, "mi", case.base / "state", case.base / "cache",
                  cwd=str(case.base))
        got = {m["name"]: m for m in json.loads(buf.getvalue())["mocks"]}
        mail = got["mail"]["received"][0]
        check(mail["subject"] == "Your invite" and mail["to"] == ["ada@example.com"]
              and mail["view"] == "http://mail.localhost:8411/view/m1.html" and got["mail"]["count"] == 1,
              "mailpit: each email with a page to open and screenshot")
        check(got["aws"]["received"] == [
            {"at": "2026-12-12T10:00:01Z", "service": "s3", "operation": "PutObject", "status": 200},
            {"at": "2026-12-12T10:00:05Z", "service": "sqs", "operation": "ReceiveMessage", "status": 200, "times": 3,
             "last_at": "2026-12-12T10:00:15Z"},
            {"at": "2026-12-12T10:00:16Z", "service": "sns", "operation": "Publish", "status": 200},
            {"at": "2026-12-12T10:00:20Z", "service": "sqs", "operation": "ReceiveMessage", "status": 200}]
              and got["aws"]["count"] == 6,
              "localstack: each AWS call from its log, a call repeated back to back (a consumer polling) once with "
              "how many times, so the calls that matter stay in sight; the count is every call")
        check([(o["kind"], o["name"]) for o in got["k8s"]["received"]] == [
            ("Deployment", "op"), ("Widget", "w1"), ("CustomResourceDefinition", "widgets.example.com")]
              and has(case.calls(), "exec -T k8s kubectl --kubeconfig /output/kubeconfig.yaml get pods,deployments.apps,widgets.example.com"),
              "k3s: the objects the app made, custom resources included, without k3s's own (roles, CRDs, addons)")
        check(got["idp"]["received"] == [
            {"at": "2026-12-12T10:00:01Z", "call": "implicit authorize", "url": "/default/authorize"},
            {"at": "2026-12-12T10:00:02Z", "call": "token", "url": "http://idp.localhost:8441/default/token"},
            {"at": "2026-12-12T10:00:03Z", "call": "logout", "url": "/v2/logout"}]
              and "s3cret" not in buf.getvalue() and got["idp"]["issuer"] == "http://idp.localhost:8441/default",
              "oidc: each call the provider and the shim answered, with its URL, never a request body (client secrets)")
        check(got["stripe"]["received"][0]["path"] == "/v1/charges" and got["ldap"]["received"] == [{"line": "bind"}],
              "http and own services: what they report")
        fetched.clear()
        quiet(flowstack.main, ["mocks", "clear", "1"], case.dir, "mi", case.base / "state", case.base / "cache",
              cwd=str(case.base))
        check(("DELETE", "http://127.0.0.1:8411/api/v1/messages") in fetched
              and ("DELETE", "http://127.0.0.1:8451/__flow/requests") in fetched
              and (case.base / "cache/mi/slot1/mocks/aws/cleared").exists(),
              "clear empties the inboxes and request logs, and marks the time for log-based mocks")
        case.calls()
        quiet(lambda: flowmocks.inspect(st.p.mocks[1], st.mock_context(st.p.mocks[1]), st, True))
        check(has(case.calls(), "logs", "--since", "aws"), "after a clear, a log-based mock reads only newer lines")
        case.fake.answers = {"-q": ""}
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            flowstack.mocks_inspect(st, str(case.base), ["1"])
        check("mail (mailpit) http://mail.localhost:8411: not running" in buf.getvalue(), "a stopped mock says so")
    finally:
        flowmocks.fetch_json = real_fetch
        restore_fakes()


REPO_MAIL = {"name": "mail", "from": "docker-compose.dev.yml: smtp-server",
             "service": {"image": "jcalonso/mailhog:v1.0.1", "ports": ["127.0.0.1:{port}:8025"]},
             "inspect": {"mail": "mailhog"}, "to": ["api"], "env": {"SMTP_HOST": "mail", "SMTP_PORT": "1025"}}


def repo_service_mock_test():
    print("== mocks: the repository's own mail catcher")
    real_fetch = flowmocks.fetch_json
    try:
        try:
            flowmocks.read({"web_port_base": 1, "mocks": [dict(REPO_MAIL, inspect={"mail": "smtp4dev"})]})
            check(False, "a mail catcher flow cannot read is refused")
        except flowmocks.MockError as e:
            check("mailhog, mailpit" in str(e), "a mail catcher flow cannot read is refused, naming the ones it can")
        case = StoreCase("rm", {"data": [], "mocks": [REPO_MAIL]})
        st = case.stack
        case.fake.services = ["web", "api"]
        w = json.loads(st.write_wiring().read_text())["services"]
        check(w["mail"]["image"] == "jcalonso/mailhog:v1.0.1" and w["mail"]["ports"] == ["127.0.0.1:8411:8025"]
              and w["mail"]["networks"]["default"]["aliases"] == ["mail.localhost"] and "environment" not in w["mail"],
              "the repository's MailHog runs as its dev compose has it, its inbox published on the slot's port")
        check(w["api"]["environment"] == {"SMTP_HOST": "mail", "SMTP_PORT": "1025"} and "web" not in w,
              "the services named in `to` get the app's own SMTP variables")
        st.set_holder(1, str(case.base / "wt"))
        fetched = []

        def fetch(url, method="GET", body=None):
            fetched.append((method, url))
            if "/api/v2/messages" in url:
                return {"total": 1, "items": [{
                    "ID": "a1@mailhog.example", "Created": "2026-12-12T10:00:00Z",
                    "From": {"Mailbox": "no-reply", "Domain": "acme.localhost"},
                    "To": [{"Mailbox": "ada", "Domain": "example.com"}],
                    "Content": {"Headers": {"Subject": ["=?UTF-8?Q?Your_code_=E2=80=94_123?="]}, "Body": "x"}}]}
            return None
        flowmocks.fetch_json = fetch
        case.fake.answers = {"-q": "abc\n"}
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            quiet(flowstack.main, ["mocks", "1", "--json"], case.dir, "rm", case.base / "state", case.base / "cache",
                  cwd=str(case.base))
        got = json.loads(buf.getvalue())["mocks"][0]
        check(got["received"] == [{"id": "a1@mailhog.example", "at": "2026-12-12T10:00:00Z",
                                   "from": "no-reply@acme.localhost", "to": ["ada@example.com"],
                                   "subject": "Your code \u2014 123"}]
              and got["inbox"] == "http://mail.localhost:8411" and got["from"] == "docker-compose.dev.yml: smtp-server"
              and ("GET", "http://127.0.0.1:8411/api/v2/messages?limit=200") in fetched,
              "`flow stack mocks` lists each email MailHog caught, links its inbox, and says where the service came from")
        check(flowmocks.summary(got) == "1 email", "its count is in emails")
        fetched.clear()
        quiet(flowstack.main, ["mocks", "clear", "1"], case.dir, "rm", case.base / "state", case.base / "cache",
              cwd=str(case.base))
        check(fetched == [("DELETE", "http://127.0.0.1:8411/api/v1/messages")], "clear empties MailHog's inbox")
    finally:
        flowmocks.fetch_json = real_fetch
        restore_fakes()


def mocks_add_test():
    print("== mocks add (the test pass's add-a-mock)")
    real_env = os.environ.get("FLOW_TASK_DIR")
    try:
        root = git_repo("addmock-wt", {"a.txt": "x\n"})
        case = StoreCase("am", {"data": [], "env_services": ["web"]})
        spec = case.base / "provider.json"
        spec.write_text(json.dumps({"openapi": "3.0.0", "paths": {}}))
        task = case.base / "task"
        task.mkdir()
        recorded = []
        sys.modules["flowrecord"] = type(sys)("flowrecord")
        sys.modules["flowrecord"].add_decision = lambda d, body: recorded.append((d, body))
        os.environ["FLOW_TASK_DIR"] = str(task)
        case.stack.set_holder(1, root)
        case.fake.running = {"flow-am-slot1"}
        out, log = io.StringIO(), ""
        with contextlib.redirect_stdout(out):
            _, log = quiet(flowstack.main, ["mocks", "add", "openapi", "--name", "stripe", "openapi=%s" % spec,
                                            "env.STRIPE_API_BASE={url}", "--why", "T4 charges a card",
                                            "--scenario", "T4"],
                           case.dir, "am", case.base / "state", case.base / "cache", cwd=root)
        data = json.loads((case.dir / "stack.json").read_text())
        check(data["mocks"] == [{"name": "stripe", "recipe": "http", "openapi": "mocks/stripe/openapi.json",
                                 "env": {"STRIPE_API_BASE": "{url}"}}]
              and (case.dir / "mocks/stripe/openapi.json").is_file(),
              "the mock goes into the profile, its spec copied into the private folder")
        c = case.calls()
        check(has(c, "flow.compose.json", "up -d --no-deps stripe web"),
              "it starts in the running slot, recreating the services that get its variables")
        check(recorded and recorded[0][0] == str(task) and recorded[0][1]["chosen"] == "Added a http mock (stripe) to the stack"
              and recorded[0][1]["question"] == "How to test scenario T4 without the real third-party API" and recorded[0][1]["why"] == "T4 charges a card"
              and recorded[0][1]["who"] == "claude", "inside a task, the choice is recorded as a decision on the card")
        _, err = io.StringIO(), None
        rc = None
        with contextlib.redirect_stderr(io.StringIO()) as e:
            rc = flowstack.main(["mocks", "add", "http", "--name", "stripe"], case.dir, "am", case.base / "state",
                                case.base / "cache", cwd=root)
        check(rc == 1 and "already has a mock named stripe" in e.getvalue(), "a second mock of the same name is refused")
    finally:
        sys.modules.pop("flowrecord", None)
        if real_env is None:
            os.environ.pop("FLOW_TASK_DIR", None)
        else:
            os.environ["FLOW_TASK_DIR"] = real_env
        restore_fakes()


def uses_test():
    print("== uses: wiring a stack to another repository's slot")
    real = os.environ.get("FLOW_STACK_USES")
    try:
        case = StoreCase("us", {"data": [], "uses": [{"repo": "core", "env": {"CORE_URL": "{api_docker}/api",
                                                                              "CORE_SLOT": "{slot}"}, "to": ["web"]},
                                                     {"repo": "billing", "env": {"B": "{api}"}, "to": ["web"]},
                                                     {"repo": "search", "env": {"SEARCH_URL": "{url}"}}]})
        os.environ["FLOW_STACK_USES"] = json.dumps({"core": {"url": "http://slot2.localhost:8102",
                                                             "api": "http://localhost:8102", "web_port": 8102, "slot": 2},
                                                    "search": {"url": "http://slot1.localhost:8701"}})
        _, log = quiet(case.stack.write_wiring)
        w = json.loads(case.stack.wiring_file().read_text())["services"]
        check(w["web"]["environment"] == {"CORE_URL": "http://host.docker.internal:8102/api", "CORE_SLOT": "2",
                                          "SEARCH_URL": "http://slot1.localhost:8701"}
              and "billing" in log, "a running sibling's slot fills the variables; one not running is reported")
        check(w["api"]["environment"] == {"SEARCH_URL": "http://slot1.localhost:8701"},
              "without `to`, every service of the compose file gets them")
        hook = StoreCase("hook", {"data": [], "mocks": [{"name": "hooks", "recipe": "http"}]})
        w = json.loads(hook.stack.write_wiring().read_text())["services"]
        check(list(w) == ["hooks"], "a mock that gives the app nothing adds no entry for the app's services")
    finally:
        if real is None:
            os.environ.pop("FLOW_STACK_USES", None)
        else:
            os.environ["FLOW_STACK_USES"] = real
        restore_fakes()


def ls_mocks_test():
    print("== ls --json names each slot's mocks for the app")
    try:
        case = StoreCase("lsm", {"data": [], "mocks": [{"name": "mail", "recipe": "mailpit"}]})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            flowstack.cmd_ls(case.stack, str(case.base), None, ["--json"])
        slots = json.loads(buf.getvalue())["slots"]
        check(slots[1]["mocks"] == [{"name": "mail", "recipe": "mailpit", "url": "http://mail.localhost:8412"}],
              "each slot lists its mocks with their URLs")
    finally:
        restore_fakes()


# --------------------------------------------------------------------------------------- the HTTP mock


def http_mock_test():
    print("== flow's HTTP mock server")
    import threading
    import urllib.request
    import urllib.error
    import flowmockhttp
    spec = {"openapi": "3.0.0", "servers": [{"url": "https://api.example.com/v1"}],
            "components": {"schemas": {"Customer": {"type": "object", "properties": {
                "id": {"type": "string", "example": "cus_9"}, "email": {"type": "string", "format": "email"},
                "tags": {"type": "array", "items": {"type": "string"}}}}}},
            "paths": {"/customers/{id}": {"get": {"responses": {"200": {"content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/Customer"}}}}}}},
                      "/charges": {"post": {"responses": {"201": {"content": {"application/json": {
                          "example": {"id": "ch_1", "paid": True}}}}}}}}}
    f = TMP / "openapi.json"
    f.write_text(json.dumps(spec))
    routes = TMP / "routes.json"
    routes.write_text(json.dumps([{"method": "GET", "path": "/v1/customers/cus_err", "status": 402,
                                   "body": {"error": "card_declined"}}]))
    mock = flowmockhttp.build(str(routes), str(f))
    flowmockhttp.make_handler.__globals__["sys"] = type(sys)("quiet_sys")
    flowmockhttp.make_handler.__globals__["sys"].stderr = io.StringIO()
    server = flowmockhttp.serve(mock, 0, "127.0.0.1")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % server.server_address[1]

    def call(path, method="GET", body=None, headers=None):
        req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                     method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")
    try:
        check(call("/v1/customers/cus_1") == (200, {"id": "cus_9", "email": "user@example.com", "tags": ["string"]}),
              "an OpenAPI operation answers with a value made from its schema, under the server URL's path")
        check(call("/v1/charges", "POST", {"amount": 5}) == (201, {"id": "ch_1", "paid": True}),
              "an operation with an example answers with it and its success status")
        check(call("/v1/customers/cus_err")[0] == 402, "a route from routes.json wins over the spec")
        check(call("/v1/nothing")[0] == 404, "with routes, an unknown request is a 404")
        check(call("/__flow/routes", "POST", {"method": "POST", "path": "/v1/charges", "status": 500,
                                              "body": {"error": "down"}}) == (200, {"added": 1})
              and call("/v1/charges", "POST", {})[0] == 500, "a route added while it runs wins, for a provider's error")
        call("/v1/customers/x?expand=a", headers={"Authorization": "Bearer sk_live"})
        status, seen = call("/__flow/requests")
        last = seen[-1]
        check(status == 200 and last["path"] == "/v1/customers/x" and last["query"] == {"expand": "a"}
              and last["headers"].get("Authorization") == "<hidden>" and seen[1]["body"] == {"amount": 5}
              and last["route"] == "/v1/customers/{id}", "every request is recorded, with the Authorization hidden")
        call("/__flow/requests", "DELETE")
        check(call("/__flow/requests") == (200, []), "and forgotten on clear")
        bare = flowmockhttp.serve(flowmockhttp.build(), 0, "127.0.0.1")
        threading.Thread(target=bare.serve_forever, daemon=True).start()
        req = urllib.request.Request("http://127.0.0.1:%d/hooks/x" % bare.server_address[1], data=b"{}", method="POST")
        with urllib.request.urlopen(req) as r:
            check(r.status == 200, "without routes it is a webhook receiver that answers 200")
        bare.shutdown()
    finally:
        server.shutdown()


def web_apps_test():
    print("== several web apps behind the slot's one port, each at <app>.slot<N>.localhost")
    fake = FakeDocker()
    flowstack.run = fake
    real_status = flowstack.http_status
    asked = []
    flowstack.http_status = lambda url: asked.append(url) or 200
    try:
        d = make_profile("webapps", web_port_base=8600,
                         web_apps=[{"name": "vote", "service": "vote", "port": 80},
                                   {"name": "result", "service": "result", "port": 3000}],
                         health=[{"path": "/", "timeout": 0}, {"app": "result", "path": "/healthz", "timeout": 0}])
        s = new_stack(d)
        s.use(1)
        check(s.web_app_urls() == [{"name": "vote", "url": "http://slot1.localhost:8601", "main": True},
                                   {"name": "result", "url": "http://result.slot1.localhost:8601", "main": False}],
              "the first web app is the slot's own URL, each other one its name before the slot's host")
        env = s.compose_env()
        check(env["FLOW_WEB_RESULT_URL"] == "http://result.slot1.localhost:8601"
              and env["FLOW_WEB_VOTE_URL"] == "http://slot1.localhost:8601",
              "the compose file can hand each app the others' URLs (FLOW_WEB_<NAME>_URL)")
        f = s.write_wiring()
        router = json.loads(f.read_text())["services"].get("flow-router", {}) if f else {}
        conf = (s.cache / "router.conf").read_text() if (s.cache / "router.conf").exists() else ""
        check(router.get("image") == "nginx:1.27-alpine" and router.get("ports") == ["127.0.0.1:8601:8080"]
              and router.get("volumes") == ["%s:/etc/nginx/conf.d/default.conf:ro" % (s.cache / "router.conf")],
              "flow adds a router on the slot's web port, on 127.0.0.1 only, with a config it writes")
        main_server, other = conf.split("server {")[1], conf.split("server {")[2] if conf.count("server {") > 1 else ""
        check("listen 8080 default_server" in main_server and "set $app http://vote:80;" in main_server
              and "server_name ~^result\\.;" in other and "set $app http://result:3000;" in other
              and "resolver 127.0.0.11" in conf and "proxy_set_header Upgrade $http_upgrade" in conf
              and "proxy_set_header Host $http_host" in conf,
              "the main app answers any host, the others their own name; websockets and the Host header pass through, "
              "and each app's address is looked up per request so the router starts first")
        report = s.health_report()
        check(asked[:2] == ["http://localhost:8601/", "http://result.localhost:8601/healthz"]
              and [r["check"] for r in report[:2]] == ["/", "result /healthz"],
              "a health entry with `app` asks that app, by the hostname the router picks it by")
        fake.config = {"services": {"vote": {"ports": [{"published": "8601", "target": 80, "host_ip": "127.0.0.1"}]}}}
        try:
            s.check_ports()
            refused = ""
        except flowstack.StackError as e:
            refused = str(e)
        check("vote publishes the slot's web port" in refused and "web_apps" in refused,
              "an app that still publishes the web port itself is refused, saying the router takes it")
        fake.config = {"services": {"flow-router": {"ports": [{"published": "8601", "target": 8080,
                                                                "host_ip": "127.0.0.1"}]}}}
        s.check_ports()
        listing = io.StringIO()
        with contextlib.redirect_stdout(listing):
            flowstack.cmd_ls(s, None, None, ["--json"])
        rows = json.loads(listing.getvalue())["slots"]
        check(rows[1]["web_apps"][1] == {"name": "result", "url": "http://result.slot2.localhost:8602", "main": False},
              "`flow stack ls --json` gives each slot's web apps, for the app's browser tabs")
        for bad, why in (([{"service": "vote"}], "needs a 'service' and the 'port'"),
                         ([{"name": "Vote", "service": "vote", "port": 80}], "lowercase"),
                         ([{"service": "a", "port": 1}, {"service": "a", "port": 2}], "two web apps are named 'a'"),
                         ({"vote": 80}, "is a list")):
            try:
                flowstack.read_web_apps({"web_apps": bad}, "stack.json")
                err = ""
            except flowstack.StackError as e:
                err = str(e)
            check(why in err, "web_apps %s is refused: %s" % (json.dumps(bad), why))
        plain = new_stack(make_profile("webapps-none"))
        plain.use(1)
        check(plain.web_app_urls() == [] and plain.write_wiring() is None,
              "a profile without web_apps has no router, and no generated file for it")
    finally:
        flowstack.http_status = real_status
        flowstack.run = REAL_RUN


PAGES_PROFILE = {"data": [],
                 "web_apps": [{"name": "shop", "service": "web", "port": 80},
                              {"name": "admin", "service": "admin", "port": 3000}],
                 "mocks": [REPO_MAIL, {"name": "idp", "service": {"image": "acme/fake-idp:1"}}],
                 "pages": [{"name": "Database admin", "service": "adminer", "port": 8080},
                           {"name": "Sign-in admin", "id": "idp-admin", "service": "idp", "path": "/admin"},
                           {"name": "Queue dashboard", "service": "jobs", "port": 9181, "port_base": 8480,
                            "path": "/queues"}]}


def pages_test():
    print("== pages: the slot's pages beyond the app, for the browser pane's named tabs")
    real_fetch, real_open = flowmocks.fetch_json, flowstack.port_open
    try:
        case = StoreCase("pages", PAGES_PROFILE)
        st = case.stack
        p = st.p.pages
        check([(x["id"], x["port_base"], x["mock"]) for x in p] == [("database-admin", 8430, None),
                                                                  ("idp-admin", None, "idp"),
                                                                  ("queue-dashboard", 8480, None)],
              "each page has an id from its name, and a port after the mocks' unless it says one; a mock's page has none")
        case.fake.services = ["web", "admin", "api", "adminer", "jobs"]
        st.use(1)
        w = json.loads(st.write_wiring().read_text())["services"]
        check(w["adminer"]["ports"] == ["127.0.0.1:8431:8080"] and w["jobs"]["ports"] == ["127.0.0.1:8481:9181"]
              and "ports" in w["idp"] and w["idp"]["ports"] == ["127.0.0.1:8421:8421"],
              "a page's port is published per slot on 127.0.0.1 only, as a mock's is; a mock's page uses the mock's")
        case.fake.services = ["web", "admin", "api"]
        try:
            st.write_wiring()
            refused = ""
        except flowstack.StackError as e:
            refused = str(e)
        check("'Database admin' names the service adminer" in refused and "its services: admin, api, web" in refused,
              "a page on a service the compose file does not have is refused, naming the services it has")
        case.fake.services = ["web", "admin", "api", "adminer", "jobs"]
        fetched = []

        def fetch(url, method="GET", body=None):
            fetched.append(url)
            if url == "http://127.0.0.1:8411/api/v2/messages?limit=200":
                return {"total": 2, "items": [{"ID": "m%d" % i, "From": {}, "To": [], "Content": {}} for i in (1, 2)]}
            return None
        flowmocks.fetch_json = fetch
        st.running = lambda s: s == 1
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            flowstack.cmd_ls(st, None, None, ["--json"])
        rows = json.loads(buf.getvalue())["slots"]
        check(rows[0]["pages"] == [
            {"id": "admin", "name": "Admin", "kind": "app", "url": "http://admin.slot1.localhost:8401"},
            {"id": "mail", "name": "Mail inbox", "kind": "mail", "url": "http://mail.localhost:8411", "count": 2},
            {"id": "database-admin", "name": "Database admin", "kind": "tool", "url": "http://database-admin.localhost:8431"},
            {"id": "idp-admin", "name": "Sign-in admin", "kind": "tool", "url": "http://idp.localhost:8421/admin"},
            {"id": "queue-dashboard", "name": "Queue dashboard", "kind": "tool",
             "url": "http://queue-dashboard.localhost:8481/queues"}],
            "a running slot lists its other web apps, the mail inbox with how many emails it holds, and each page")
        check("pages" not in rows[1] and fetched == ["http://127.0.0.1:8411/api/v2/messages?limit=200"],
              "a stopped slot lists none, and asks no inbox")
        text = io.StringIO()
        with contextlib.redirect_stdout(text):
            flowstack.cmd_ls(st, None, None, [])
        check(len(fetched) == 1, "plain `flow stack ls` asks no inbox either")

        print("== pages: the machine's own mail catcher")
        machine = StoreCase("pages-mail", {"data": [], "mail": {"ui_port": 8025},
                                           "web_apps": [{"name": "mail", "service": "web", "port": 80},
                                                        {"name": "shop-admin", "service": "admin", "port": 80}]})
        machine.stack.use(2)
        flowmocks.fetch_json = lambda url, method="GET", body=None: (
            {"items": [{"ID": "x", "From": {}, "To": [], "Content": {}}]} if url.startswith("http://127.0.0.1:8025/") else None)
        flowstack.port_open = lambda port, host="127.0.0.1": port == 8025
        check(machine.stack.pages(True) == [
            {"id": "shop-admin", "name": "Shop admin", "kind": "app", "url": "http://shop-admin.slot2.localhost:8402"},
            {"id": "mail", "name": "Mail inbox", "kind": "mail", "url": "http://localhost:8025", "count": 1}],
            "the machine's catcher (the profile's `mail`) is the Mail inbox when it answers; a web app's name reads "
            "as plain words")
        flowstack.port_open = lambda port, host="127.0.0.1": False
        check([x["kind"] for x in machine.stack.pages(True)] == ["app"], "and has no tab when nothing answers there")
        restore_fakes()

        print("== pages: the profile is checked")
        mocks = [{"name": "mail", "recipe": "mailpit"}, {"name": "idp", "recipe": "oidc"}]
        apps = [{"name": "shop", "service": "web", "port": 80}]
        for bad, why in (({"name": "X"}, "is a list"),
                         ([{"service": "adminer", "port": 8080}], "needs a 'name'"),
                         ([{"name": "DB", "port": 8080}], "needs the 'service'"),
                         ([{"name": "DB", "service": "adminer"}], "needs the 'port' adminer listens on"),
                         ([{"name": "DB", "service": "adminer", "port": 8080, "id": "Db"}], "lowercase"),
                         ([{"name": "DB", "service": "a", "port": 1}, {"name": "db", "service": "b", "port": 2}],
                          "two pages have the id 'db'"),
                         ([{"name": "Inbox", "service": "mail"}], "already shows as the Mail inbox"),
                         ([{"name": "Shop", "service": "web", "port": 80}], "one of the web_apps"),
                         ([{"name": "Shop", "service": "x", "port": 80}], "'shop' is a web app's name too"),
                         ([{"name": "DB", "service": "adminer", "port": 8080, "path": "admin"}], "'path' is a path"),
                         ([{"name": "DB", "service": "adminer", "port": 8080, "port_base": "x"}], "is a number")):
            try:
                flowstack.read_pages({"web_port_base": 8400, "pages": bad}, "stack.json", flowmocks.read(
                    {"web_port_base": 8400, "mocks": mocks}), apps)
                err = ""
            except flowstack.StackError as e:
                err = str(e)
            check(why in err and err.startswith("stack.json: "), "pages %s is refused: %s (%s)" % (json.dumps(bad), why, err))
        moved = flowstack.read_pages({"web_port_base": 8500, "pages": [{"name": "DB", "service": "a", "port": 1,
                                                                        "port_base": 8480}]}, "f", [], [], 100)
        check(moved[0]["port_base"] == 8580, "a machine's port offset moves a page's own port_base, as a mock's")
        import flowops
        check((8430, "page Database admin") in flowops.stack_extra_ports(dict(PAGES_PROFILE, web_port_base=8400))
              and not any("Sign-in" in w for _, w in flowops.stack_extra_ports(dict(PAGES_PROFILE, web_port_base=8400))),
              "flow doctor counts a page's ports among the profile's, and a mock's page as the mock's")
    finally:
        flowmocks.fetch_json, flowstack.port_open = real_fetch, real_open
        restore_fakes()


def home_test():
    print("== home: the page the browser pane opens, for an app with nothing at /")
    fake = FakeDocker()
    flowstack.run = fake
    try:
        s = new_stack(make_profile("home", home="/articles?num=5"))
        listing = io.StringIO()
        with contextlib.redirect_stdout(listing):
            flowstack.cmd_ls(s, None, None, ["--json"])
        rows = json.loads(listing.getvalue())["slots"]
        check(rows[1]["home"] == "http://slot2.localhost:8202/articles?num=5" and rows[1]["url"] == "http://slot2.localhost:8202",
              "`flow stack ls --json` gives each slot's home page beside its URL, which stays the app's root")
        out = {}
        for args in ([], ["--home"]):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                flowstack.cmd_url(s, None, 1, args)
            out[" ".join(args)] = buf.getvalue().strip()
        check(out == {"": "http://slot1.localhost:8201", "--home": "http://slot1.localhost:8201/articles?num=5"},
              "`flow stack url` is still the root that agents build paths on; `--home` is the page the pane opens")
        plain = new_stack(make_profile("home-none"))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            flowstack.cmd_url(plain, None, 1, ["--home"])
            flowstack.cmd_ls(plain, None, None, ["--json"])
        check(buf.getvalue().startswith("http://slot1.localhost:8201\n") and '"home"' not in buf.getvalue(),
              "without `home`, the pane opens the URL itself")
        for bad in ("articles", "//evil.example/x", 5):
            try:
                new_stack(make_profile("home-bad-%s" % abs(hash(str(bad))), home=bad))
                err = ""
            except flowstack.StackError as e:
                err = str(e)
            check("'home' is a path on the web app" in err, "home %r is refused: it is a path on the app" % (bad,))
    finally:
        flowstack.run = REAL_RUN


def kind_test():
    print("== kind: what the software is, so Try it opens what fits it")
    fake = FakeDocker()
    flowstack.run = fake
    try:
        listed = {}
        for name, over in (("kind-none", {}), ("kind-cli", {"kind": "cli", "try_commands": ["acme --help", " acme ls "]})):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                flowstack.cmd_ls(new_stack(make_profile(name, **over)), None, None, ["--json"])
            listed[name] = json.loads(buf.getvalue())
        check(listed["kind-none"]["kind"] == "web" and listed["kind-none"]["try_commands"] == [],
              "a profile without `kind` is a web app, with nothing to suggest")
        check(listed["kind-cli"]["kind"] == "cli" and listed["kind-cli"]["try_commands"] == ["acme --help", "acme ls"],
              "`flow stack ls --json` gives the profile's kind and the commands worth trying it with")
        for n, bad in enumerate(({"kind": "app"}, {"try_commands": "acme"}, {"try_commands": ["a\nb"]})):
            try:
                new_stack(make_profile("kind-bad-%d" % n, **bad))
                err = ""
            except flowstack.StackError as e:
                err = str(e)
            check(("'kind' is one of web, cli, service, agent, job" if "kind" in bad else "'try_commands' is a list")
                  in err, "%r is refused with what it should be" % (bad,))
    finally:
        flowstack.run = REAL_RUN


def oidc_shim_test():
    print("== the oidc mock's shim: the implicit flow and Auth0's logout, in front of the provider")
    import http.client
    import http.server
    import socket
    import threading
    import time
    import urllib.parse
    calls = []

    class Provider(http.server.BaseHTTPRequestHandler):
        """mock-oauth2-server as far as the shim sees it: the code flow only."""
        def answer(self, status, headers=(), body=b""):
            self.send_response(status)
            for k, v in headers:
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            url = urllib.parse.urlsplit(self.path)
            q = dict(urllib.parse.parse_qsl(url.query))
            calls.append((self.command, url.path, q, self.headers.get("Host")))
            if url.path == "/default/.well-known/openid-configuration":
                return self.answer(200, [("Content-Type", "application/json")], json.dumps({
                    "issuer": "http://%s/default" % self.headers.get("Host"),
                    "response_types_supported": ["code"]}).encode())
            if url.path == "/default/authorize":
                if q.get("response_type") != "code":
                    return self.answer(400, body=b"invalid_grant")
                return self.answer(302, [("Location", "%s?code=c-1&state=%s" % (q["redirect_uri"], q.get("state")))])
            self.answer(404)

        def do_POST(self):
            form = dict(urllib.parse.parse_qsl(self.rfile.read(int(self.headers["Content-Length"])).decode()))
            calls.append((self.command, self.path, form, self.headers.get("Host")))
            if self.path == "/default/token" and form.get("code") == "c-1":
                return self.answer(200, [("Content-Type", "application/json")], json.dumps({
                    "id_token": "id.jwt", "access_token": "at", "token_type": "Bearer", "expires_in": 3600}).encode())
            self.answer(400)

        def log_message(self, *a):
            pass
    provider = http.server.HTTPServer(("127.0.0.1", 0), Provider)
    threading.Thread(target=provider.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    shim = subprocess.Popen([sys.executable, os.path.join(os.path.dirname(HERE), "lib", "flowmock-oidc-shim.py")],
                            env=dict(os.environ, PORT=str(port), UPSTREAM="http://127.0.0.1:%d" % provider.server_port),
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def get(path):
        for _ in range(50):
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                conn.request("GET", path, headers={"Host": "oidc.localhost:%d" % port})
                r = conn.getresponse()
                return r.status, dict(r.getheaders()), r.read().decode()
            except ConnectionRefusedError:
                time.sleep(0.1)
        raise AssertionError("the shim did not start")
    try:
        cb = urllib.parse.quote("http://slot1.localhost:8501/callback", safe="")
        status, headers, body = get("/default/authorize?client_id=app&response_type=id_token&response_mode=form_post"
                                    "&nonce=n-1&state=s-1&redirect_uri=" + cb)
        sent = next((c for c in calls if c[1] == "/default/authorize"), None)
        token = next((c for c in calls if c[1] == "/default/token"), None)
        check(sent and sent[2]["response_type"] == "code" and sent[2]["nonce"] == "n-1" and sent[2]["scope"] == "openid"
              and sent[3] == "oidc.localhost:%d" % port,
              "an implicit request goes to the provider as the code flow, with its nonce, its own Host, and the "
              "openid scope the provider needs when the client sent none")
        check(token and token[2]["code"] == "c-1" and token[2]["redirect_uri"] == "http://slot1.localhost:8501/callback",
              "the shim redeems the provider's code at its token endpoint")
        check(status == 200 and 'action="http://slot1.localhost:8501/callback"' in body
              and 'name="id_token" value="id.jwt"' in body and 'name="state" value="s-1"' in body
              and "access_token" not in body,
              "form_post: the app's callback gets the ID token and state in a form, and no access token it did not ask for")
        status, headers, _ = get("/default/authorize?client_id=app&response_type=id_token%20token&nonce=n&state=s-2"
                                 "&redirect_uri=" + cb)
        frag = urllib.parse.parse_qs(headers.get("Location", "#").split("#", 1)[1])
        check(status == 302 and headers["Location"].startswith("http://slot1.localhost:8501/callback#")
              and frag.get("id_token") == ["id.jwt"] and frag.get("access_token") == ["at"] and frag.get("state") == ["s-2"],
              "the default fragment mode redirects with the tokens after #")
        status, headers, _ = get("/default/authorize?client_id=app&response_type=code&state=s-3&redirect_uri=" + cb)
        check(status == 302 and headers["Location"] == "http://slot1.localhost:8501/callback?code=c-1&state=s-3",
              "the code flow passes through untouched")
        status, headers, _ = get("/v2/logout?client_id=app&returnTo=" + urllib.parse.quote("http://slot1.localhost:8501/"))
        check(status == 302 and headers["Location"] == "http://slot1.localhost:8501/",
              "Auth0's /v2/logout sends the browser back to returnTo")
        status, _, body = get("/default/.well-known/openid-configuration")
        doc = json.loads(body)
        check(status == 200 and "id_token" in doc["response_types_supported"] and "form_post" in
              doc["response_modes_supported"] and doc["issuer"] == "http://oidc.localhost:%d/default" % port,
              "discovery says the implicit flow is supported, with the issuer the provider gives for the app's host")
    finally:
        shim.terminate()
        out = shim.communicate(timeout=5)[0]
        provider.shutdown()
    check("flow-oidc implicit authorize /default/authorize" in out and "flow-oidc logout /v2/logout" in out
          and "id.jwt" not in out and "c-1" not in out, "the shim logs the calls it handles, never a code or token")


# --------------------------------------------------------------------------------------- stack-init's progress


def progress_test():
    print("== stack-init's progress, for the app")
    real = os.environ.get("FLOW_TASK_DIR")
    task = TMP / "progress-task"
    task.mkdir()
    try:
        os.environ["FLOW_TASK_DIR"] = str(task)
        run = lambda *a: quiet(flowstack.main, ["progress"] + list(a), None, None, TMP / "ps", TMP / "pc")[0]
        run("Reading the repository")
        run("Writing the profile")
        run("Proving it in a throwaway slot", "--failed")
        state = flowstack.setup_state(task)
        check([(s["step"], s["state"]) for s in state["steps"]] == [
            ("Reading the repository", "done"), ("Writing the profile", "done"),
            ("Proving it in a throwaway slot", "failed")] and state["state"] == "failed",
              "each step is recorded; a new one ends the one before; a failed step fails the setup")
        run("Where is your env file?", "--ask")
        state = flowstack.setup_state(task)
        check(state["state"] == "needs_you" and state["question"] == "Where is your env file?",
              "--ask ends the turn needing the user, with the question")
        run("Proving it in a throwaway slot")
        state = flowstack.setup_state(task)
        check(state["state"] == "working" and state["question"] is None and state["steps"][-1]["state"] == "running",
              "the next turn's first step makes it working again")
        run("Proving it in a throwaway slot", "--failed")
        run("Installing the missing PHP extension")
        run("Proving it in a throwaway slot")
        state = flowstack.setup_state(task)
        check([(s["step"], s["state"]) for s in state["steps"][-3:]] == [
            ("Proving it in a throwaway slot", "failed"), ("Installing the missing PHP extension", "done"),
            ("Proving it in a throwaway slot", "running")],
              "proving it again after a fix is a new step after the fix, which it ends")
        run("Proving it in a throwaway slot", "--done")
        check(flowstack.setup_state(task)["steps"][-1]["state"] == "done"
              and flowstack.setup_state(task)["steps"][-3]["state"] == "failed",
              "and --done marks the latest of the two")
        run("It runs: 2 stores, 3 mocks", "--ready")
        events = [json.loads(l) for l in (task / "events.jsonl").read_text().splitlines()]
        check([e["seq"] for e in events] == list(range(1, len(events) + 1))
              and all(e["type"] == "stack_setup" for e in events) and events[-1]["state"] == "ready",
              "each report is a stack_setup event in events.jsonl, numbered like flow's own")
        check(all(re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$", e["at"]) for e in events),
              "its time is local with no zone, like flow's own events")
        check(run("x", "--bogus") == 1 and run() == 1, "a bad progress call is refused")
        os.environ.pop("FLOW_TASK_DIR")
        check(run("outside a task") == 0, "outside a task it only prints")
    finally:
        if real is not None:
            os.environ["FLOW_TASK_DIR"] = real
        else:
            os.environ.pop("FLOW_TASK_DIR", None)


STAND_IN_AGENT = r"""
import json, os, subprocess, sys
# A stand-in for Claude running the stack-init skill in the app: it reports its steps, writes the profile with a
# data store and mocks, proves it, and ends asking the user one thing.
lib, private, repo = sys.argv[1:4]
step = lambda *a: subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, %r); import flowstack; "
                                  "sys.exit(flowstack.main(['progress'] + sys.argv[1:], None, None, '/tmp', '/tmp'))"
                                  % lib] + list(a), check=True)
step("Reading the repository")
deps = open(os.path.join(repo, "package.json")).read()
mocks = [{"name": "mail", "recipe": "mailpit"}] if "nodemailer" in deps else []
if "@aws-sdk" in deps:
    mocks.append({"name": "aws", "recipe": "localstack", "services": "s3"})
step("Writing the profile")
stack = os.path.join(private, "repos", "shop", "stack")
os.makedirs(stack)
json.dump({"remote": "acme/shop"}, open(os.path.join(private, "repos", "shop", "repo.json"), "w"))
json.dump({"web_port_base": 8600, "env_services": ["web"],
           "data": [{"adapter": "postgres", "baseline": "empty", "keep": ["sessions"]},
                    {"adapter": "redis", "baseline": "empty"}], "mocks": mocks},
          open(os.path.join(stack, "stack.json"), "w"))
open(os.path.join(stack, "compose.yml"), "w").write("services: {}\n")
step("Proving it in a throwaway slot")
step("Proving it in a throwaway slot", "--done")
step("Where is the env file, and where should the baseline come from?", "--ask")
"""


def stand_in_setup_test():
    print("== stack-init in the app, with a stand-in agent")
    real = os.environ.get("FLOW_TASK_DIR")
    base = TMP / "setup"
    private, task = base / "private", base / "task"
    task.mkdir(parents=True)
    private.mkdir()
    repo = git_repo("setup-repo", {"package.json": '{"dependencies": {"nodemailer": "6", "@aws-sdk/client-s3": "3"}}'})
    agent = base / "agent.py"
    agent.write_text(STAND_IN_AGENT)
    try:
        r = subprocess.run([sys.executable, str(agent), os.path.join(os.path.dirname(HERE), "lib"), str(private), repo],
                           env=dict(os.environ, FLOW_TASK_DIR=str(task)), capture_output=True, text=True)
        state = flowstack.setup_state(task)
        check(r.returncode == 0 and state["state"] == "needs_you" and len(state["steps"]) == 3
              and all(s["state"] == "done" for s in state["steps"]) and "baseline" in state["question"],
              "the app sees three finished steps and one question: the chat opens only now")
        d = private / "repos" / "shop" / "stack"
        profile = flowstack.Profile(d, "shop", base / "state", base / "cache")
        check([st.kind for st in profile.stores] == ["postgres", "redis"] and all(st.mode == "empty" for st in profile.stores)
              and [m["recipe"] for m in profile.mocks] == ["mailpit", "localstack"],
              "the profile it wrote reads: two stores that start empty, and mocks for the dependencies it found")
        case_fake = StoreDocker()
        flowstack.run = case_fake
        flowstack.subprocess = TraceSubprocess(case_fake)
        flowstack.time.sleep = lambda s: None
        stack = flowstack.Stack(profile, state_root=base / "state")
        stack.root = repo
        stack.use(1)
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.start_slot, stack, True, False, False, False)
        calls = [" ".join(c) for c in case_fake.calls]
        check(has(calls, "flow.compose.json", "up -d --remove-orphans") and not has(calls, "cp -a"),
              "and a throwaway slot starts from it with no baseline to load")
    finally:
        if real is not None:
            os.environ["FLOW_TASK_DIR"] = real
        restore_fakes()


class HealthDocker(FakeDocker):
    """A slot like Django-Styleguide-Example's: web, a Celery worker, RabbitMQ with a healthcheck, and a one-shot
    migrate service. `states` and `ping` are what compose and the worker's ping report."""

    def __init__(self):
        FakeDocker.__init__(self)
        self.ping, self.as_list = 1, False
        self.states = [{"Service": "web", "State": "running", "Health": ""},
                       {"Service": "celery", "State": "running", "Health": ""},
                       {"Service": "rabbitmq", "State": "running", "Health": "starting"},
                       {"Service": "migrate", "State": "exited", "ExitCode": 0}]

    def __call__(self, args, check=True, capture=True, input=None, env=None, quiet=False):
        if args[0] == "docker" and args[1] == "compose" and "--format" in args:
            self.calls.append(args)
            text = json.dumps(self.states) if self.as_list else "".join(json.dumps(c) + "\n" for c in self.states)
            return subprocess.CompletedProcess(args, 0, text, "")
        if args[0] == "docker" and args[1] == "compose" and "ps" in args:
            self.calls.append(args)
            return subprocess.CompletedProcess(args, 0, "%s-container\n" % args[-1], "")
        if args[:2] == ["docker", "exec"]:
            self.calls.append(args)
            return subprocess.CompletedProcess(args, self.ping, "", "")
        return FakeDocker.__call__(self, args, check, capture, input, env, quiet)


def health_test():
    print("== ready means every service answers")
    fake = HealthDocker()
    flowstack.run = fake
    real_status, real_sleep, real_time = flowstack.http_status, flowstack.time.sleep, flowstack.time.time
    flowstack.http_status = lambda url: 200
    try:
        d = make_profile("health", health=[{"path": "/admin/login/", "timeout": 0},
                                           {"service": "celery", "command": "celery -A app inspect ping", "timeout": 0}])
        s = new_stack(d)
        s.use(1)
        report = s.health_report()
        failing = {r["check"]: r["detail"] for r in report if not r["ok"]}
        check(set(failing) == {"celery: celery -A app inspect ping", "rabbitmq"} and failing["rabbitmq"] == "starting",
              "the web answering is not enough: a worker whose ping fails and a broker still starting are not ready")
        check(has([" ".join(c) for c in fake.calls], "docker exec celery-container sh -c celery -A app inspect ping"),
              "a service's health command runs in that service's container")
        s.set_holder(1, "/w/health")
        _, log = quiet(s.wait_for_app)
        check("not ready" in log and "celery" in log and "flow stack logs celery" in log,
              "waiting gives up at the timeout, naming what is not ready and whose logs to read")
        check(s.ready_times() == {} and flowstack.ready_times(s.p) == {},
              "a wait that gave up notes nothing about the app coming up")
        fake.ping, fake.states[2]["Health"] = 0, "healthy"
        before = time.time()
        ok, log = quiet(s.wait_for_app)
        check(ok and "slot 1: ready" in log and "migrate" in log,
              "once the worker answers and the broker is healthy, the slot is ready; a one-shot service that "
              "finished cleanly counts")
        noted = flowstack.ready_times(s.p)
        check(list(noted) == ["/w/health"] and before <= noted["/w/health"] <= time.time(),
              "and flow stack notes when it saw that worktree's app ready, whoever started it (%r)" % noted)
        s.ready_file().write_text("not json")
        check(flowstack.ready_times(s.p) == {}, "a note that cannot be read is no time the app came up")
        s.ready_file().unlink()
        fake.states[3]["ExitCode"] = 1
        fake.states.append({"Service": "beats", "State": "restarting", "Health": ""})
        failing = {r["check"]: r["detail"] for r in s.health_report() if not r["ok"]}
        check(failing == {"migrate": "exited with 1", "beats": "restarting"},
              "a service that failed or keeps restarting is not ready either")
        fake.states.pop()
        fake.states[3]["ExitCode"], fake.as_list = 0, True
        check(all(r["ok"] for r in s.health_report()), "older Compose's JSON list reads the same")
        check(s.health_report()[0]["detail"] == "answers 200", "a path that answers says only what it answered")
        flowstack.http_status = lambda url: 404
        check(s.health_report()[0]["detail"] == "answers 404, not 200", "one that does not says what it wanted")
        # A clock that moves only when waiting sleeps: 3 seconds a check.
        clock = [1000.0]
        flowstack.time.time, flowstack.time.sleep = (lambda: clock[0]), (lambda n: clock.__setitem__(0, clock[0] + n))
        s.p.raw["health"][0]["timeout"] = 600
        answers = iter([502] * 10 + [500] * 1000)
        flowstack.http_status = lambda url: next(answers)
        ok, log = quiet(s.wait_for_app)
        check(not ok and "answers 500, not 200 (the same answer for 120 seconds with every service up, so flow "
              "stopped waiting)" in log and 1000 + 30 + 120 <= clock[0] < 1000 + 30 + 130,
              "an error the app itself gives (a 500), unchanged for two minutes with every service up, ends the wait "
              "then and not at the 10-minute timeout; a proxy's 502 while the app boots does not count (%ss)"
              % (clock[0] - 1000))
        clock[0], fake.states[2]["Health"] = 1000.0, "starting"
        ok, log = quiet(s.wait_for_app)
        check(not ok and clock[0] >= 1000 + 600 and "stopped waiting" not in log,
              "while a service is still starting, the same error answer is waited out to the timeout")
        fake.states[2]["Health"] = "healthy"
        # web crash-loops (air could not make its build folder): restarting and running by turns, answering nothing.
        flowstack.http_status = lambda url: None
        turns = iter(["restarting", "running"] * 1000)
        real_report = s.health_report

        def crash_loop():
            fake.states[0]["State"] = next(turns)
            return real_report()
        s.health_report = crash_loop
        clock[0] = 1000.0
        ok, log = quiet(s.wait_for_app)
        check(not ok and "(web kept crashing for 120 seconds with everything else up, so flow stopped waiting)" in log
              and clock[0] < 1000 + 130,
              "a service that keeps crashing, restarting and running by turns, with everything else up, ends the wait "
              "after two minutes (%ss)" % (clock[0] - 1000))
        clock[0], fake.states[2]["Health"] = 1000.0, "starting"
        ok, log = quiet(s.wait_for_app)
        check(not ok and clock[0] >= 1000 + 600,
              "an app that restarts until its broker is healthy (a broker still starting) is waited for")
        del s.health_report
        fake.states[0]["State"], fake.states[2]["Health"] = "running", "healthy"
    finally:
        flowstack.time.time = real_time
        flowstack.http_status, flowstack.time.sleep = real_status, real_sleep
        flowstack.run = REAL_RUN


def not_ready_test():
    print("== a slot that starts but never answers is an error, after one restart of a slot that was already up")
    fake = FakeDocker()
    flowstack.run = fake
    s = new_stack(make_profile("not-ready"))
    root = git_repo("not-ready-wt", {"a.txt": "x\n"})
    s.root = root
    s.use(1)
    s.set_holder(1, root)
    fake.running.add(s.project(1))
    fake.volumes.add(s.volume_name(s.primary().volume))  # its data is there: no reset
    dead = [{"check": "/api/status", "ok": False, "detail": "answers 502, not 200", "service": None},
            {"check": "backend", "ok": True, "detail": "", "service": "backend"}]
    s.health_report, s.wait_for_app = lambda: dead, lambda: False
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            _, log = quiet(flowstack.start_slot, s, False, False, False, True)
        check(False, "a slot whose app never answers is an error")
    except flowstack.StackError as e:
        restarts = [c for c in fake.calls if c[1] == "compose" and "restart" in c]
        check("slot 1 started, but the app is not ready: /api/status answers 502, not 200" in str(e) and restarts,
              "a running slot whose app died inside its container is restarted once, then is an error that says "
              "what does not answer (%s)" % e)
    fake.calls[:] = []
    s.health_report, s.wait_for_app = lambda: [dict(dead[0], ok=True)], lambda: True
    with contextlib.redirect_stdout(io.StringIO()):
        quiet(flowstack.start_slot, s, False, False, False, True)
    check(not [c for c in fake.calls if c[1] == "compose" and "restart" in c],
          "a slot that answers is not restarted")
    flowstack.run = REAL_RUN


def unlabelled_image_test():
    print("== an image with no record of its dependencies runs only for the main checkout's")
    fake = FakeDocker()
    flowstack.run = fake
    d = make_profile("unlabelled", images={"backend": {"image": "shop-backend:latest", "dockerfile": "Dockerfile",
                                                       "context": "."}})
    s = new_stack(d, "shop")
    main = git_repo("unlabelled-main", {"Dockerfile": "FROM scratch\nCOPY package.json package-lock.json ./\n",
                                        "package.json": '{"dependencies": {}}\n', "package-lock.json": "{}\n"})
    g = lambda *a: subprocess.run(["git", "-C", main] + list(a), capture_output=True, check=True)
    same, added = str(TMP / "unlabelled-same"), str(TMP / "unlabelled-added")
    g("worktree", "add", "-q", "-b", "same", same)
    g("worktree", "add", "-q", "-b", "added", added)
    Path(added, "package.json").write_text('{"dependencies": {"@acme/widgets": "1.0.0"}}\n')
    Path(added, "package-lock.json").write_text('{"packages": {"node_modules/@acme/widgets": {}}}\n')
    fake.images.add("shop-backend:latest")  # built by hand, no flow.build-key label
    s.use(1)
    s.root = same
    images, log = quiet(s.pick_images, False)
    check(images["backend"] == "shop-backend:latest" and not [c for c in fake.calls if c[1] == "build"],
          "a worktree with the main checkout's dependencies runs the unlabelled image as it is, without a build")
    s.root = added
    images, log = quiet(s.pick_images, False)
    key = s.build_key(s.p.raw["images"]["backend"])
    built = [c for c in fake.calls if c[1] == "build"]
    check(images["backend"] == "flow-shop-backend:deps-%s" % key and len(built) == 1
          and "flow.build-key=%s" % key in built[0] and "built without a record of its dependencies" in log,
          "a worktree whose lockfile differs from the main checkout's builds an image for its own dependencies "
          "instead of running the unlabelled one")
    check(not fake.labels.get("shop-backend:latest") and not [c for c in fake.calls if c[1] == "tag"],
          "the hand-built image keeps its name: flow's build does not take it over")
    fake.calls.clear()
    images = quiet(s.pick_images, False)[0]
    check(images["backend"] == "flow-shop-backend:deps-%s" % key and not [c for c in fake.calls if c[1] == "build"],
          "the next start of that worktree reuses the image built for its dependencies")
    # An image flow built and labelled runs for its own key only, whatever the main checkout has.
    fake.images.add("shop-backend:dev")
    fake.labels["shop-backend:dev"] = key
    s.p.raw["images"]["backend"]["image"] = "shop-backend:dev"
    fake.images.discard("flow-shop-backend:deps-%s" % key)
    fake.calls.clear()
    images = quiet(s.pick_images, False)[0]
    check(images["backend"] == "shop-backend:dev" and not [c for c in fake.calls if c[1] == "build"],
          "the profile's image labelled with this worktree's key runs without a build")
    # A worktree's own --build image is labelled too, and is not run once its dependencies change.
    quiet(s.pick_images, True)
    own = "flow-shop-unlabelled-added-backend:latest"
    check(fake.labels.get(own) == key, "--build labels the worktree's own image with its dependencies' key")
    Path(added, "package-lock.json").write_text('{"packages": {"node_modules/@acme/widgets": {"version": "2"}}}\n')
    images = quiet(s.pick_images, False)[0]
    check(images["backend"] != own, "the worktree's own image is not run after its lockfile changes")
    flowstack.run = REAL_RUN


class LogDocker(FakeDocker):
    """A Docker stand-in whose services' logs are `self.log`."""

    def __init__(self):
        FakeDocker.__init__(self)
        self.log = ""

    def __call__(self, args, check=True, capture=True, input=None, env=None, quiet=False):
        if args[:2] == ["docker", "compose"] and "logs" in args:
            self.calls.append(args)
            return subprocess.CompletedProcess(args, 0, self.log, "")
        return FakeDocker.__call__(self, args, check, capture, input, env, quiet)


def missing_dependency_test():
    print("== a slot that stops on a missing dependency is built again once, then says what is missing")
    found = flowstack.missing_dependency_in
    check(found("node:internal/modules/cjs/loader:1080\nError: Cannot find module '@acme/widgets'\nRequire stack:")
          == {"name": "@acme/widgets", "line": "Error: Cannot find module '@acme/widgets'"}
          and found("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'acme-utils' imported from /app/x.js")["name"]
          == "acme-utils"
          and found("ModuleNotFoundError: No module named 'acme_billing'")["name"] == "acme_billing"
          and found("Bundler::GemNotFound: Could not find gem 'acme-pay' in locally installed gems.")["name"] == "acme-pay"
          and found("main.go:5:2: no required module provides package example.com/acme/shop; to add it")["name"]
          == "example.com/acme/shop",
          "Node, Python, Ruby and Go each name a missing dependency their own way; each is read")
    check(found("Error: Cannot find module './routes/orders'") is None and found("listening on :3000") is None,
          "a missing file of the code's own (a relative path) is not a dependency, and a healthy log names none")
    fake = LogDocker()
    flowstack.run = fake
    d = make_profile("missing", images={"backend": {"image": "shop-backend:latest", "dockerfile": "Dockerfile"}})
    s = new_stack(d, "shop")
    s.root = git_repo("missing-wt", {"Dockerfile": "FROM scratch\n"})
    fake.images.add("shop-backend:latest")
    s.use(1)
    fake.volumes.add(s.volume_name(s.primary().volume))
    dead = [{"check": "/api/health", "ok": False, "detail": "answers 502, not 200", "service": None},
            {"check": "backend", "ok": False, "detail": "exited with 1", "service": "backend"}]
    waits = []
    s.health_report = lambda: dead
    s.wait_for_app = lambda: waits.append(1) or len(waits) > 1
    fake.log = "> shop@1.0.0 start\nError: Cannot find module '@acme/widgets'\nRequire stack:\n- /app/server.js\n"
    with contextlib.redirect_stdout(io.StringIO()) as printed:
        _, log = quiet(flowstack.start_slot, s, False, False, False, True)
    builds = [c for c in fake.calls if c[1] == "build"]
    ups = [c for c in fake.calls if c[1] == "compose" and "up" in c]
    check(len(waits) == 2 and len(builds) == 1 and len(ups) == 2 and "flow-shop-missing-wt-backend:latest" in builds[0]
          and "missing dependency (Error: Cannot find module '@acme/widgets')" in log
          and printed.getvalue().strip() == s.url,
          "a slot that stops on a missing module is built again from the worktree once, started with its data kept, "
          "and waited for again; once it answers, the start succeeds")
    fake.calls.clear()
    waits[:] = []
    s.wait_for_app = lambda: waits.append(1) and False
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.start_slot, s, False, False, False, True)
        check(False, "a slot still missing the module after the rebuild is an error")
    except flowstack.StackError as e:
        last = str(e).splitlines()[-1]
        check(len(waits) == 2 and len([c for c in fake.calls if c[1] == "build"]) == 1
              and last == "backend is missing @acme/widgets, even after its image was built again from this worktree. "
                          "Its log says: Error: Cannot find module '@acme/widgets'"
              and "flow stack logs backend" in str(e),
              "when the rebuild does not help either, it is built once only and the error ends on the missing "
              "module, from the log (%s)" % last)
    fake.calls.clear()
    waits[:] = []
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.start_slot, s, False, True, False, True)
    except flowstack.StackError as e:
        check(len(waits) == 1 and len([c for c in fake.calls if c[1] == "build"]) == 1
              and "even after its image was built again" in str(e).splitlines()[-1],
              "a start that already built the image (--build) is not built a second time, and says so")
    fake.calls.clear()
    waits[:] = []
    fake.log = "Error: connect ECONNREFUSED 127.0.0.1:5432\n"
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.start_slot, s, False, False, False, True)
    except flowstack.StackError as e:
        check(len(waits) == 1 and not [c for c in fake.calls if c[1] == "build"]
              and str(e).splitlines()[-1] == "Read why with `flow stack logs backend`.",
              "any other failure is not rebuilt, and points to the logs as before")
    # A running slot whose app died inside its containers is started again by `flow stack up` (bin/flow ensure_slot).
    fake.calls.clear()
    s.set_holder(1, s.root)
    fake.running.add(s.project(1))
    started = []
    real_start = flowstack.start_slot
    flowstack.start_slot = lambda *a: started.append(a[1:])
    try:
        quiet(flowstack.cmd_up, s, s.root, None, ["--keep-data"])
        check(started == [(False, False, False, True)],
              "`flow stack up` on a running slot that is not ready starts it again, keeping its data")
        s.health_report = lambda: [dict(r, ok=True) for r in dead]
        started[:] = []
        with contextlib.redirect_stdout(io.StringIO()):
            quiet(flowstack.cmd_up, s, s.root, None, ["--keep-data"])
        check(started == [], "a running slot that answers is left alone")
    finally:
        flowstack.start_slot = real_start
    flowstack.run = REAL_RUN


if sys.argv[1:] == ["--record-legacy"]:
    LEGACY_FIXTURE.write_text(json.dumps(legacy_trace(), indent=1) + "\n")
    print("recorded %s" % LEGACY_FIXTURE)
    shutil.rmtree(str(TMP), ignore_errors=True)
    sys.exit(0)

try:
    for t in (profile_test, ports_test, slots_test, ls_test, overlay_test, overlay_from_main_test, https_test, env_test,
              kept_rows_test, images_test, prune_test, teardown_test, failed_reset_test, http_status_test, several_images_test, main_test, mail_test, legacy_test, profile_data_test,
              postgres_store_test, mysql_store_test, mongo_store_test, redis_store_test, volume_store_test,
              empty_store_test, mocks_profile_test, mocks_wiring_test, mocks_inspect_test, repo_service_mock_test, mocks_add_test,
              uses_test, ls_mocks_test, http_mock_test, web_apps_test, pages_test, home_test, kind_test, oidc_shim_test, progress_test, stand_in_setup_test, health_test,
              not_ready_test, unlabelled_image_test, missing_dependency_test):
        t()
finally:
    flowstack.run = REAL_RUN
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
