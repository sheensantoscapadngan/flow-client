"""Runs bin/flow from its compiled code kept in Flow's cache: `python lib/flowboot.py <bin/flow> [args...]` does what
`python <bin/flow> [args...]` does, without compiling bin/flow again. Python keeps no compiled copy of a script it is
given to run, and bin/flow is large: compiling it was most of the time every flow command took to start, and the app
and `flow home` start one for every read they make.

The compiled code is kept in <FLOW_CACHE_DIR, default ~/.cache/flow>/boot, one file per script and Python, under a
header naming the script, its size and modification time, the Python and this file's FORMAT; a file whose header does
not match, or whose code does not check out, is compiled again. It is written to a temporary file and renamed into
place, so a launch never reads another's half-written file. A cache that cannot be read or written only means
compiling, as a direct run does.

bin/flow runs as it would directly: as __main__, with its own __file__, sys.argv[0] and sys.path[0], its exit code,
and an error's traceback starting in bin/flow.
"""
import marshal
import os
import sys
import time
import zlib

# Changes when the cache file's layout does, so a file another version of this launcher wrote is never taken as ours.
FORMAT = 1
# A temporary file older than this was left by a launch that died before renaming it.
STALE_TMP_SECS = 3600


def cache_file(path):
    """Where `path`'s compiled code is kept for this Python: as bin/flow's own cache folder (FLOW_CACHE_DIR)."""
    folder = os.path.join(os.path.expanduser(os.environ.get("FLOW_CACHE_DIR") or "~/.cache/flow"), "boot")
    tag = sys.implementation.cache_tag or "python"
    return os.path.join(folder, "%s-%08x.%s.code" % (os.path.basename(path), zlib.crc32(os.fsencode(path)), tag))


def header(path, st):
    """The cache file's first two lines: the script's path (read back when pruning), then everything the compiled
    code depends on."""
    key = repr((FORMAT, st.st_mtime_ns, st.st_size, sys.version, sys.flags.optimize))
    return os.fsencode(path) + b"\n" + key.encode() + b"\n"


def load(cache, head):
    """The code kept in `cache` under `head`, or None when it is missing, for another script or Python, or damaged."""
    try:
        with open(cache, "rb") as f:
            blob = f.read()
    except OSError:
        return None
    if not blob.startswith(head):
        return None
    crc, sep, data = blob[len(head):].partition(b"\n")
    if not sep or crc != b"%08x" % zlib.crc32(data):
        return None
    try:
        code = marshal.loads(data)
    except (EOFError, ValueError, TypeError):
        return None
    return code if isinstance(code, type(load.__code__)) else None


def store(cache, head, code):
    """Keeps `code` in `cache`, whole or not at all; a cache folder that cannot be written is left alone."""
    data = marshal.dumps(code)
    tmp = "%s.%d.tmp" % (cache, os.getpid())
    try:
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        with open(tmp, "wb") as f:
            f.write(head + b"%08x\n" % zlib.crc32(data) + data)
        os.replace(tmp, cache)
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        return
    prune(os.path.dirname(cache), cache)


def prune(folder, keep):
    """Removes the cache's files for scripts that are gone (an engine copy the app removed after an update), and
    temporary files a launch left behind. Runs only after a compile, so a launch that finds its code pays nothing."""
    try:
        names = os.listdir(folder)
    except OSError:
        return
    now = time.time()
    for name in names:
        p = os.path.join(folder, name)
        if p == keep:
            continue
        try:
            if name.endswith(".tmp"):
                if now - os.stat(p).st_mtime > STALE_TMP_SECS:
                    os.unlink(p)
                continue
            with open(p, "rb") as f:
                script = f.readline().rstrip(b"\n")
            if not os.path.exists(script):
                os.unlink(p)
        except OSError:
            pass


def compiled(path):
    """`path`'s code object: from the cache when it is current, else compiled (and kept for the next launch)."""
    st = os.stat(path)  # before reading, so a file changed meanwhile is never kept under its newer size and time
    cache, head = cache_file(path), header(path, st)
    code = load(cache, head)
    if code is None:
        with open(path, "rb") as f:
            source = f.read()
        code = compile(source, path, "exec", dont_inherit=True)
        store(cache, head, code)
    return code


def run(code, path):
    """Runs `code` as the __main__ module, in a fresh namespace as a direct run has. An uncaught error's traceback
    starts at the script's own frames, as a direct run's does; SystemExit and KeyboardInterrupt go on as they are."""
    main = type(sys)("__main__")
    main.__dict__.update(__file__=path, __cached__=None, __builtins__=sys.modules["builtins"])
    sys.modules["__main__"] = main
    try:
        exec(code, main.__dict__)
    except (SystemExit, KeyboardInterrupt):
        raise
    except BaseException as e:
        e.__traceback__ = e.__traceback__.tb_next  # the line above, which a direct run has no frame for
        sys.excepthook(type(e), e, e.__traceback__)
        sys.exit(1)


def launch(argv):
    if not argv:
        sys.exit("usage: python flowboot.py <script> [args...]")
    path = os.path.abspath(argv[0])
    try:
        code = compiled(path)
    except OSError as e:
        # As Python says it for a script it cannot open, with its exit code.
        sys.stderr.write("%s: can't open file %r: [Errno %s] %s\n" % (sys.executable, path, e.errno, e.strerror))
        sys.exit(2)
    except (SyntaxError, ValueError) as e:
        # Only the error, as a direct run says it: the launcher's frames are not the script's.
        e.__traceback__ = None
        sys.excepthook(type(e), e, None)
        sys.exit(1)
    sys.argv[:] = argv
    sys.path[0] = os.path.dirname(os.path.realpath(path))
    run(code, path)


if __name__ == "__main__":
    launch(sys.argv[1:])
