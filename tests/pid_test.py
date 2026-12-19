"""Whether a process runs is one check (lib/flowpid.py), and a zombie (exited, not reaped yet) is gone everywhere:
python3 tests/pid_test.py"""
import importlib.machinery
import importlib.util
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
LIB = os.path.join(ROOT, "lib")
sys.path.insert(0, LIB)
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def ps_state(pid):
    return subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()


def zombie_child():
    """A child that has exited and is not reaped: Popen without wait, until `ps` says Z (bounded, not a timer race)."""
    proc = subprocess.Popen(["/bin/sh", "-c", "exit 3"])
    deadline = time.time() + 10
    while time.time() < deadline and not ps_state(proc.pid).startswith("Z"):
        time.sleep(0.02)
    return proc


def flow_module():
    loader = importlib.machinery.SourceFileLoader("flow_pid_test", os.path.join(ROOT, "bin", "flow"))
    spec = importlib.util.spec_from_loader("flow_pid_test", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def main():
    print("== a zombie is gone: the one liveness check, and every place that asks it")
    import flowpid
    running = subprocess.Popen(["sleep", "30"])
    proc = zombie_child()
    try:
        check(ps_state(proc.pid).startswith("Z"), "the stand-in has exited and is not reaped (ps says %r)"
              % ps_state(proc.pid))
        check(flowpid.alive(running.pid) and flowpid.alive(os.getpid()), "a process that runs is alive")
        check(not flowpid.alive(proc.pid) and flowpid.zombie(proc.pid), "a zombie is not")
        check(flowpid.alive(1), "another user's process runs (not permitted to signal it)")
        check(not any(flowpid.alive(x) for x in (None, "", "x", 0, -1, 2 ** 40)), "nothing that is not a pid is alive")
        import flowapi
        import flowcapacity
        import flowdone
        import flowmcpwatch
        import flowplay
        import flowpreview
        import flowprogress
        import flowres
        import flowunblock
        flow = flow_module()
        checks = {"flowapi.pid_alive": flowapi.pid_alive, "flowres._pid_alive": flowres._pid_alive,
                  "flowres._alive": flowres._alive, "flowprogress.alive": flowprogress.alive,
                  "flowdone.alive": flowdone.alive, "flowplay._alive": flowplay._alive,
                  "flowpreview.alive": flowpreview.alive, "flowunblock.alive": flowunblock.alive,
                  "flowcapacity.live": flowcapacity.live, "flowmcpwatch._alive": flowmcpwatch._alive,
                  "bin/flow pid_alive": flow.pid_alive}
        wrong = [n for n, f in checks.items() if f(proc.pid) or not f(running.pid)]
        check(not wrong, "every liveness check in Flow says the zombie is gone and the running one runs: %s"
              % (wrong or "all"))
        # The registry: a claim by a zombie holds nothing.
        import tempfile
        card = tempfile.mkdtemp(prefix="flow-pid-test-")
        os.makedirs(os.path.join(card, ".res", "holders"))
        import json
        json.dump({"id": "%d-1" % proc.pid, "pid": proc.pid, "holds": {"code": "read"}, "what": {"code": "running.test"},
                   "by": "you", "started": "2026-12-19T09:00:00"},
                  open(os.path.join(card, ".res", "holders", "%d-1.json" % proc.pid), "w"))
        check(not flowres.holders(card), "a registry claim whose process is a zombie is not a holder")
    finally:
        running.kill()
        running.wait()
        proc.wait()

    print("== nothing asks kill(pid, 0) itself: every liveness check goes through lib/flowpid.py")
    pattern = re.compile(r"os\.kill\([^,()]+(\([^()]*\))?[^,()]*,\s*0\)")
    found = []
    for path in [os.path.join(ROOT, "bin", "flow")] + [os.path.join(LIB, f) for f in sorted(os.listdir(LIB))
                                                       if f.endswith(".py") and f != "flowpid.py"]:
        lines = open(path).read().splitlines()
        for n, line in enumerate(lines, 1):
            if pattern.search(line):
                # The one exception: the plain-Python script sent to another machine (bin/flow RUNNING_THERE), which
                # cannot import flowpid on a machine running an older flow; it writes the same rule out itself.
                near = "\n".join(lines[n:n + 12])
                if "lib/flowpid.py's rule, written out" in near:
                    continue
                found.append("%s:%d" % (os.path.relpath(path, ROOT), n))
    check(not found, "no other kill(pid, 0) in bin/flow or lib: %s" % (found or "none"))


main()
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
