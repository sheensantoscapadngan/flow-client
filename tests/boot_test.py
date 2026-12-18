#!/usr/bin/python3
"""Tests lib/flowboot.py (how flow starts itself: bin/flow run from its compiled code kept in the cache):
python3 tests/boot_test.py

Each check runs the launcher as flow and the app do, a child process, on a small invented script, and compares it
with running that script directly: the same output, exit code, __name__, __file__, sys.argv and sys.path[0]. Then the
cache: kept after the first start, read and not rewritten after that, compiled again when the script changes or the
kept file is damaged, never in the way when its folder cannot be written, and rid of the files of scripts that are
gone. Last, the real bin/flow answers the same through it. FLOW_CACHE_DIR is a throwaway folder per check, and
HOME a throwaway folder.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-boot-tests-")))
# A throwaway HOME, so flow never reads the real private folder or cards.
HOME = TMP / "home"
HOME.mkdir()
ROOT = Path(__file__).resolve().parent.parent
BOOT = ROOT / "lib" / "flowboot.py"
FLOW = ROOT / "bin" / "flow"
sys.dont_write_bytecode = True
failures = []

# Says how it was started, then exits with the code its first argument names ("raise" raises instead).
PROBE = """import json, sys
print(json.dumps({"name": __name__, "file": __file__, "argv": sys.argv, "path0": sys.path[0], "v": %d}))
if sys.argv[1:2] == ["raise"]:
    def shop():
        raise ValueError("no orders for acme")
    shop()
if sys.argv[1:2] == ["say"]:
    sys.exit("flow: order 42 is not there")
sys.exit(int(sys.argv[1]) if sys.argv[1:] else 0)
"""


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def folder(name):
    d = TMP / name
    (d / "bin").mkdir(parents=True)
    return d


def probe(d, version=1):
    script = d / "bin" / "shop"
    script.write_text(PROBE % version)
    return script


def run(argv, cache, cwd=None):
    env = dict(os.environ, FLOW_CACHE_DIR=str(cache), HOME=str(HOME), FLOW_NO_UPDATE_NOTICE="1")
    for k in ("FLOW_CONFIG_DIR", "FLOW_WORK_DIR"):
        env.pop(k, None)
    return subprocess.run([sys.executable] + [str(a) for a in argv], cwd=str(cwd or TMP), env=env,
                          capture_output=True, text=True)


def kept(cache):
    """The cache's files, by name."""
    boot = Path(cache) / "boot"
    return sorted(p.name for p in boot.iterdir()) if boot.is_dir() else []


def stamp(p):
    st = os.stat(p)
    return st.st_ino, st.st_mtime_ns


def same_as_direct_test():
    d = folder("same")
    script = probe(d)
    (d / "link").mkdir()
    os.symlink(script, d / "link" / "shop")
    cache = TMP / "same-cache"
    starts = [("by its full path", script, None, []), ("by a relative path", Path("bin/shop"), d, ["7"]),
              ("through a link", Path("link/shop"), d, ["3", "x"])]
    for how, given, cwd, args in starts:
        direct, booted = run([given] + args, cache, cwd), run([BOOT, given] + args, cache, cwd)
        check((booted.stdout, booted.stderr, booted.returncode) == (direct.stdout, direct.stderr, direct.returncode),
              "started %s: the same output and exit code as running it directly" % how)
    seen = json.loads(run([BOOT, Path("link/shop"), "3"], cache, d).stdout)
    check(seen["name"] == "__main__" and seen["file"] == str(d / "link" / "shop") and
          seen["argv"] == ["link/shop", "3"] and seen["path0"] == str(d / "bin"),
          "it runs as __main__ with the script's own __file__, sys.argv[0], and sys.path[0] (the real file's folder)")


def exits_test():
    d = folder("exits")
    script = probe(d)
    cache = TMP / "exits-cache"
    said = run([BOOT, script, "say"], cache)
    check(said.returncode == 1 and said.stderr == "flow: order 42 is not there\n",
          "sys.exit with a message prints it and exits 1, as directly")
    direct, booted = run([script, "raise"], cache), run([BOOT, script, "raise"], cache)
    check(booted.returncode == 1 and booted.stderr == direct.stderr,
          "an uncaught error exits 1 with the same traceback as a direct run")
    check("flowboot" not in booted.stderr and 'File "%s", line 5, in shop' % script in booted.stderr,
          "and the traceback names the script's own lines, none of the launcher's")
    bad = d / "bin" / "broken"
    bad.write_text("orders = (\n")
    r = run([BOOT, bad], cache)
    check(r.returncode == 1 and "SyntaxError" in r.stderr and str(bad) in r.stderr and "flowboot" not in r.stderr,
          "a script that does not compile says so as Python does, and exits 1")
    r = run([BOOT, d / "bin" / "nowhere"], cache)
    check(r.returncode == 2 and "can't open file" in r.stderr, "a script that is not there exits 2, as Python does")


def cache_test():
    d = folder("cache")
    script = probe(d)
    cache = TMP / "cache-cache"
    check(run([BOOT, script], cache).returncode == 0 and len(kept(cache)) == 1,
          "the first start keeps the script's compiled code")
    path = cache / "boot" / kept(cache)[0]
    before = stamp(path)
    r = run([BOOT, script, "4"], cache)
    check(r.returncode == 4 and stamp(path) == before, "the next start runs from it and leaves it as it was")
    st = os.stat(script)
    script.write_text(PROBE % 2)  # the same size, a different script
    os.utime(script, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))
    r = run([BOOT, script], cache)
    check(json.loads(r.stdout)["v"] == 2 and stamp(path) != before and kept(cache) == [path.name],
          "a changed script is compiled again, and its file replaced")
    path.write_bytes(path.read_bytes()[:-40])
    r = run([BOOT, script, "5"], cache)
    check(r.returncode == 5 and json.loads(r.stdout)["v"] == 2, "a cut-short file is compiled again")
    blob = bytearray(path.read_bytes())
    blob[-100] ^= 0xFF
    path.write_bytes(bytes(blob))
    r = run([BOOT, script, "6"], cache)
    check(r.returncode == 6 and path.read_bytes() != bytes(blob), "a damaged file is compiled again and rewritten")
    path.write_bytes(b"not a cache file at all")
    check(run([BOOT, script, "8"], cache).returncode == 8, "a file that is not one of the launcher's is ignored")


def unwritable_test():
    d = folder("unwritable")
    script = probe(d)
    cache = TMP / "a-file"
    cache.write_text("the cache folder is a file, so nothing can be kept there")
    r = run([BOOT, script, "9"], cache)
    check(r.returncode == 9 and json.loads(r.stdout)["v"] == 1, "a cache that cannot be written still runs the script")
    check(run([BOOT, script, "9"], cache).returncode == 9, "every time")


def prune_test():
    d = folder("prune")
    gone, stays = probe(d), d / "bin" / "orders"
    stays.write_text(PROBE % 3)
    cache = TMP / "prune-cache"
    run([BOOT, gone], cache)
    run([BOOT, stays], cache)
    check(len(kept(cache)) == 2, "each script has its own file")
    gone.unlink()
    os.utime(stays, ns=(0, 10 ** 18))
    run([BOOT, stays], cache)
    check(len(kept(cache)) == 1 and kept(cache)[0].startswith("orders-"),
          "compiling removes the files of scripts that are gone")
    left = cache / "boot" / "shop-0.tmp"
    left.write_text("a launch died here")
    os.utime(left, (0, 0))
    os.utime(stays, ns=(0, 10 ** 18 + 1))
    run([BOOT, stays], cache)
    check(not left.exists(), "and an old temporary file a launch left")


def together_test():
    d = folder("together")
    script = probe(d)
    cache = TMP / "together-cache"
    with ThreadPoolExecutor(8) as pool:
        runs = list(pool.map(lambda i: run([BOOT, script, str(i)], cache), range(8)))
    check([r.returncode for r in runs] == list(range(8)), "eight starts at once with no cache all run")
    check(len(kept(cache)) == 1 and run([BOOT, script, "1"], cache).returncode == 1,
          "and leave one whole file the next start runs from")


def flow_test():
    cache = TMP / "flow-cache"
    direct, booted = run([FLOW, "--help"], cache), run([BOOT, FLOW, "--help"], cache)
    check(booted.returncode == direct.returncode == 0 and booted.stdout == direct.stdout and
          "usage: flow" in booted.stdout, "flow --help through the launcher prints what it prints directly")
    again = run([BOOT, FLOW, "--help"], cache)
    check(again.stdout == direct.stdout and len(kept(cache)) == 1, "and again from its kept code")
    direct, booted = run([FLOW, "no-such-command"], cache), run([BOOT, FLOW, "no-such-command"], cache)
    check(booted.returncode == direct.returncode == 2 and booted.stderr == direct.stderr,
          "an unknown command exits as it does directly, saying the same")


for suite in (same_as_direct_test, exits_test, cache_test, unwritable_test, prune_test, together_test, flow_test):
    print("== " + suite.__name__)
    suite()
shutil.rmtree(str(TMP), ignore_errors=True)

if failures:
    print("\n%d FAILED" % len(failures))
    sys.exit(1)
print("\nALL PASSED")
