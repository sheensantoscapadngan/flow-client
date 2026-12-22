#!/usr/bin/env python3
"""Terminal recordings (lib/flowcast.py, `flow rec`): a real run in a pseudo-terminal of a tiny invented script, the
credentials it prints hidden even when the terminal splits them, the cut marker, the paths Flow refuses, a shell with its trace on refused, the base
checkout made once and reused, and the exchange a recording stands for. Nothing here depends on how fast the machine
is: a split is made by the script itself, waiting between its two writes, and the time cap is checked with a wide
margin.

    python3 tests/cast_test.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowcast as fc  # noqa: E402
import flowscenarios as fs  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="flow-cast-tests-"))
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def script(name, body):
    p = TMP / name
    p.write_text(body)
    return str(p)


def text_of(path):
    return "".join(t for _, t in (fc.read(path) or {}).get("events") or [])


def hider_test():
    print("== credentials hidden whichever way the output is split")
    h = fc.Hider()
    out = h.feed(b"Authorization: Bearer abcd1234") + h.feed(b"efgh5678\ntoken=sec") + h.feed(b"ret99 done\n") + h.end()
    check("abcd1234" not in out and "efgh5678" not in out and "secret99" not in out and "ret99" not in out
          and "Authorization: Bearer <hidden>" in out and "token=<hidden> done" in out,
          "a bearer token and a token field split across chunks are hidden whole (%r)" % out)
    h = fc.Hider()
    euro = "total: 42 \u20ac\n".encode()
    out = h.feed(euro[:-3]) + h.feed(euro[-3:]) + h.end()
    check(out == "total: 42 \u20ac\n", "a character split between two reads comes out whole")
    h = fc.Hider()
    out = h.feed(b"password=hunter") + h.end()
    check(out == "password=<hidden>", "what is still held at the end is hidden too")
    h = fc.Hider()
    parts = [h.feed(b"\x1b[2mReading orders 1/3\x1b[0m"), h.feed(b"\rReading orders 2/3"), h.feed(b"\rmy tok"),
             h.feed(b"en=abcdef\n")]
    check(parts == ["\x1b[2mReading orders 1/3\x1b[0m", "\rReading orders 2/3", "\r", "my token=<hidden>\n"],
          "a progress line with nothing like a credential in it is let out as it comes; one that may begin one waits "
          "(%r)" % parts)
    h = fc.Hider()
    long = b"x" * (fc.HOLD_MAX + 10) + b" api_key=abc123"
    out = h.feed(long) + h.feed(b"def\n") + h.end()
    check("abc123" not in out and len(out) > fc.HOLD_MAX, "a long line with no end is let out at a space, never inside a "
                                                          "credential")
    # The principle: whatever the line's length and wherever the terminal splits it, no part of a credential is let
    # out. Long lines of compact JSON (no spaces, no line end) with a token at the start, middle or end.
    import random
    rnd = random.Random(7)
    secret = "eyJmbG93IjoidGVzdCJ9.SECRETSIGNATUREabcdef"  # invented ({"flow":"test"}), named in .gitleaks.toml
    leaked = []
    for size in (fc.HOLD_MAX - 50, fc.HOLD_MAX + 1, 2 * fc.HOLD_MAX, 6000, 20000):
        filler = ",".join('{"id":%d}' % i for i in range(size // 9))[:size]
        for line in ('{"items":[%s],"access_token":"%s"}\n' % (filler, secret),
                     '{"access_token":"%s","items":[%s]}\n' % (secret, filler),
                     '{"a":[%s],"token":"%s","b":[%s]}' % (filler, secret, filler)):
            data = line.encode()
            for _ in range(25):
                cuts = sorted(rnd.sample(range(1, len(data)), rnd.randint(1, 6)))
                h = fc.Hider()
                out = "".join(h.feed(data[a:b]) for a, b in zip([0] + cuts, cuts + [len(data)])) + h.end()
                if any(piece in out for piece in (secret, "SECRETSIGNATURE", "dCJ9.", "abcdef\"")):
                    leaked.append((size, cuts, out[-80:]))
    check(not leaked, "a token in a long line of JSON with no line end is never let out, however the line is split "
                      "(%r)" % leaked[:2])


def record_test():
    print("== a real run in a pseudo-terminal")
    s = script("split.py", "import sys, time\n"
                           "sys.stdout.write('\\x1b[32mExported 3 orders\\x1b[0m\\n'); sys.stdout.flush()\n"
                           "sys.stdout.write('Authorization: Bearer abcd1234'); sys.stdout.flush()\n"
                           "time.sleep(0.3)\n"
                           "sys.stdout.write('efgh5678\\n'); sys.stdout.flush()\n"
                           "print('stdout is a terminal:', sys.stdout.isatty())\n"
                           "sys.exit(3)\n")
    out = TMP / "card" / "test-casts" / "T1-export.cast"
    r = fc.record([sys.executable, s], str(TMP), out, live=None, stdin=None)
    cast = fc.read(out)
    text = text_of(out)
    check(r["exit"] == 3 and cast["header"]["flow"]["exit"] == 3 and r["cut"] is None,
          "the recording keeps the command's exit code")
    check("abcd1234" not in out.read_text() and "efgh5678" not in out.read_text() and "Bearer <hidden>" in text,
          "a token the script wrote in two parts, apart in time, is hidden in the file")
    check("\x1b[32mExported 3 orders\x1b[0m\r\n" in text and "stdout is a terminal: True" in text,
          "the command ran in a terminal: its colours are kept and it knew it had one")
    h = cast["header"]
    check(h["version"] == 2 and h["width"] == fc.COLS and h["height"] == fc.ROWS and "timestamp" not in h
          and h["command"].endswith("split.py") and isinstance(h["duration"], float),
          "an asciicast v2 header with its size, command and duration, and no time of day")
    times = [t for t, _ in cast["events"]]
    check(times == sorted(times) and len(times) >= 2, "its events are timed, in order")
    check(fc.plain(cast).splitlines()[:2] == ["Exported 3 orders", "Authorization: Bearer <hidden>"],
          "read back as plain text, without colours")

    print("== standard input")
    data = TMP / "orders.csv"
    data.write_text("id\n1\n2\n")
    fd = os.open(str(data), os.O_RDONLY)
    try:
        fc.record(["wc", "-l"], str(TMP), TMP / "wc.cast", live=None, stdin=fd)
    finally:
        os.close(fd)
    check(fc.plain(fc.read(TMP / "wc.cast")).strip() == "3" and "id" not in text_of(TMP / "wc.cast"),
          "a file given as standard input is read by the command, not typed into its terminal")

    print("== passing the output through")
    r_fd, w_fd = os.pipe()
    fc.record(["echo", "token=abc123"], str(TMP), TMP / "live.cast", live=w_fd, stdin=None)
    os.close(w_fd)
    live = os.read(r_fd, 4096).decode()
    os.close(r_fd)
    check("token=abc123" in live and "abc123" not in (TMP / "live.cast").read_text(),
          "what passes through is the command's own output; only the recording hides it")

    print("== the cut marker")
    r = fc.record([sys.executable, "-c", "print('x' * 5000)"], str(TMP), TMP / "big.cast", max_bytes=1000, live=None,
                  stdin=None)
    text = text_of(TMP / "big.cast")
    check(r["cut"] == "size" and fc.read(TMP / "big.cast")["header"]["flow"]["cut"] == "size"
          and text.count("x") == 1000 and "Flow cut the recording here" in text,
          "output past the cap is cut, and the recording ends with a line saying so")
    began = time.monotonic()
    r = fc.record(["sh", "-c", "echo started; sleep 60"], str(TMP), TMP / "slow.cast", max_seconds=1, live=None,
                  stdin=None)
    took = time.monotonic() - began
    text = text_of(TMP / "slow.cast")
    check(r["cut"] == "time" and r["exit"] != 0 and took < 30 and "started" in text
          and "Flow stopped the command here" in text,
          "a command that runs past its time is stopped, and the recording says so")
    r = fc.record(["no-such-command-flow-test"], str(TMP), TMP / "missing.cast", live=None, stdin=None)
    check(r["exit"] == 127 and "could not start" in text_of(TMP / "missing.cast"),
          "a command that isn't there is a recording that says so, with exit 127")


def paths_test():
    print("== only the card's own recordings are read")
    card = TMP / "paths"
    (card / "test-casts").mkdir(parents=True)
    fc.write(card / "test-casts" / "T2-run.cast", {"version": 2, "width": 80, "height": 24, "command": "shop orders",
                                                   "flow": {"exit": 0, "duration": 0.5}}, [[0.1, "3 orders\r\n"]])
    fc.write(card / "test-casts" / "T2-run.base.cast", {"version": 2, "width": 80, "height": 24, "command": "shop orders",
                                                        "flow": {"exit": 1, "duration": 0.2}}, [[0.1, "unknown\r\n"]])
    outside = TMP / "outside.cast"
    fc.write(outside, {"version": 2, "width": 80, "height": 24}, [[0.1, "secret stuff\r\n"]])
    (card / "test-casts" / "link.cast").symlink_to(outside)
    (card / "test-casts" / "notes.txt").write_text("x")
    for rel in ("/etc/passwd", str(outside), "../outside.cast", "test-casts/../../outside.cast", "test-casts/link.cast",
                "test-casts/notes.txt", "test-casts/none.cast", "~/x.cast", ""):
        check(fc.inside(card, rel) is None, "refused: %r" % rel)
    check(fc.inside(card, "test-casts/T2-run.cast") is not None, "the card's own recording is read")
    read = fc.reader(card)
    x = read("test-casts/T2-run.cast")
    check(x and x["request"] == "shop orders" and x["response"] == "3 orders" and x["status"] == 0
          and x["cast"]["base"] == {"src": "test-casts/T2-run.base.cast", "exit": 1, "duration": 0.2, "cut": None},
          "a recording is its exchange, with the base branch's beside it (%r)" % x)
    check(fc.reader(card, holds=lambda p: p != "test-casts/T2-run.cast")("test-casts/T2-run.cast") is None,
          "one that is not this scenario's (made before its id meant what it means) is not read")

    print("== the recording is the truth")
    sc = {"exchanges": [{"kind": "cli", "cast": "test-casts/T2-run.cast", "request": "typed", "response": "TYPED"},
                        {"kind": "cli", "cast": "../outside.cast", "request": "typed too"},
                        {"kind": "cli", "request": "shop orders --old", "response": "written down", "status": 0}],
          "checks": [{"id": "c1", "what": "it lists the orders", "exchange": 0},
                     {"id": "c2", "what": "outside", "exchange": 1},
                     {"id": "c3", "what": "the old way", "exchange": 2}]}
    shown = fs.exchanges(sc, read)
    check(len(shown) == 2 and shown[0]["response"] == "3 orders" and shown[0]["cast"]["src"] == "test-casts/T2-run.cast"
          and "TYPED" not in json.dumps(shown) and "typed" not in json.dumps(shown)
          and shown[1] == {"kind": "cli", "request": "shop orders --old", "response": "written down", "status": 0},
          "an exchange naming a recording shows the recording; one outside the card is dropped; a typed one is "
          "shown as before")
    check([c["exchange"] for c in fs.cases(sc, None, read)] == [0, None, 1],
          "each check still points at the exchange it named")
    check(fs.exchanges(sc) == [shown[1]], "without the card's recordings to read, a recorded exchange is never "
                                          "shown as typed")


def git(*a, cwd):
    return subprocess.run(["git", "-c", "user.email=t@example.com", "-c", "user.name=t"] + list(a), cwd=str(cwd),
                          capture_output=True, text=True, check=True).stdout.strip()


def base_test():
    print("== the base checkout")
    repo, card = TMP / "repo", TMP / "base-card"
    (repo / "cli").mkdir(parents=True)
    card.mkdir()
    git("init", "-q", "-b", "main", cwd=repo)
    (repo / "cli" / "shop.py").write_text("print('3 orders')\n")
    git("add", ".", cwd=repo)
    git("commit", "-qm", "one", cwd=repo)
    first = git("rev-parse", "HEAD", cwd=repo)
    path, made = fc.base_checkout(card, str(repo), first, "shop")
    (path / "build-output.txt").write_text("built")
    again, made_again = fc.base_checkout(card, str(repo), first, "shop")
    check(made and not made_again and again == path and (path / "build-output.txt").exists()
          and (path / "cli" / "shop.py").read_text() == "print('3 orders')\n",
          "made once, then reused while the base is the same commit (what was built in it stays)")
    (repo / "cli" / "shop.py").write_text("print('3 orders, total 42.00')\n")
    git("commit", "-qam", "two", cwd=repo)
    second = git("rev-parse", "HEAD", cwd=repo)
    newer, made = fc.base_checkout(card, str(repo), second, "shop")
    check(made and newer != path and not path.exists() and str(path) not in git("worktree", "list", cwd=repo),
          "a new base commit gets its own checkout, and the old one goes, from git's list too")
    # A linked repository with the same folder name: its checkout and this one's never share a folder or remove each
    # other (lib/flowcast.py repo_key).
    other = TMP / "linked" / "repo"
    other.mkdir(parents=True)
    git("init", "-q", "-b", "main", cwd=other)
    (other / "api.py").write_text("print('api')\n")
    git("add", ".", cwd=other)
    git("commit", "-qm", "api", cwd=other)
    theirs, _ = fc.base_checkout(card, str(other), git("rev-parse", "HEAD", cwd=other), "shop")
    (repo / "cli" / "shop.py").write_text("print('3 orders, total 43.00')\n")
    git("commit", "-qam", "three", cwd=repo)
    third, _ = fc.base_checkout(card, str(repo), git("rev-parse", "HEAD", cwd=repo), "shop")
    check(theirs != newer and theirs.is_dir() and (theirs / "api.py").exists() and third.is_dir() and not newer.exists()
          and str(theirs) in git("worktree", "list", cwd=other) and theirs.name == third.name == "shop",
          "two repositories of the same name keep checkouts of their own, each named as its repository, and a new base "
          "of one never removes the other's")
    check(fc.drop_base_checkouts(card) == 2 and not (card / fc.BASE_DIR).exists()
          and fc.BASE_DIR not in git("worktree", "list", cwd=repo) + git("worktree", "list", cwd=other),
          "the card's cleanup removes its base checkouts, from git's list too")


def bounded(fn, seconds=5):
    """fn()'s answer, or None when it has not ended in `seconds`: a read that loops fails its check instead of hanging
    the suite (the thread is a daemon, so the run still ends)."""
    import threading
    got = []
    t = threading.Thread(target=lambda: got.append(fn()), daemon=True)
    t.start()
    t.join(seconds)
    return got[0] if got else None


def plain_test():
    print("== a recording as plain text: each line as the terminal left it")
    plain = lambda *chunks: bounded(lambda: fc.plain({"events": [[i, c] for i, c in enumerate(chunks)]}))
    for raw, want, what in (
            ("ab\bc", "ac", "a backspace moves back, and what is typed next overwrites"),
            ("shop> lsit\b \b\b \b\b \bist orders\r\n", "shop> list orders",
             "input typed and corrected at a prompt (each erase echoed as back, space, back)"),
            ("shop> lsit\b\x1b[K\b\x1b[K\b\x1b[Kist\r\n", "shop> list",
             "input corrected by a line editor (back, then erase to the end of the line)"),
            ("\b\babc", "abc", "a backspace at the start of a line has nothing to move over"),
            ("abc\b\b\b\b\b\bxy", "xyc", "a run of backspaces longer than the line stops at its start"),
            ("\b", "", "a line that is only a backspace"),
            ("abc\b", "abc", "a backspace alone erases nothing"),
            ("10%\r20%\r\x1b[KDone\r\n", "Done", "a line a carriage return rewrote, erased first"),
            ("Downloading\rDone", "Doneloading", "a carriage return without an erase overwrites only what is typed"),
            ("total 42.00\r\x1b[2Ktotal 43\r\n", "total 43", "erasing the whole line leaves blanks to write over, and none at its end"),
            ("abcdef\x1b[3D\x1b[1PX", "abcXf", "cursor moves and a deleted character inside a line"),
            ("ab\x1b[5Gcd", "ab  cd", "a jump to a column past the end fills the gap with spaces"),
            ("\x1b[32mgreen\x1b[0m\x1b]0;title\x07 \x1b(Bplain\x1b[?25l", "green plain",
             "colours, a window title and modes are left out"),
            ("a\x07b\x00c\x7fd\x1b", "abcd", "a bell and other control characters are left out"),
            ("a\tb", "a\tb", "a tab is kept"),
            ("one\r\ntwo\b\bo\nthree", "one\ntoo\nthree", "each line stands alone")):
        got = plain(raw)
        check(got == want, "%s (%r -> %r)" % (what, raw, got))
    check(plain("ab", "\b", "c") == "ac", "a backspace that came in a read of its own")
    long = "x" * 100000 + "\b" * 100000 + "y\r\n"
    started = time.time()
    check(plain(long * 2) == "\n".join(["y" + "x" * 99999] * 2) and time.time() - started < 5,
          "a long line with as many backspaces is read in one pass")
    check(plain() == "" and bounded(lambda: fc.plain(None)) == "", "no output is an empty text")


def traced_test():
    print("== a shell with its trace on is refused, so no + lines reach a recording")
    for argv in (["bash", "-xc", "./bin/shop orders export; ./bin/shop orders count"], ["sh", "-x", "export.sh"],
                 ["/bin/bash", "-e", "-x", "-c", "./bin/shop orders export"], ["zsh", "-o", "xtrace", "-c", "true"],
                 ["bash", "-c", "set -x; ./bin/shop orders export"], ["sh", "-c", "set -ex\n./bin/shop orders export"],
                 ["bash", "-c", "true && set -o xtrace && ./bin/shop orders export"]):
        check(fc.traced(argv), "traced: %r" % argv)
    for argv in (["bash", "-c", "./bin/shop orders export"], ["sh", "export.sh", "-x"], ["./bin/shop", "-x"],
                 ["bash", "-c", "./bin/shop --set -x"], ["bash", "--norc", "export.sh"], ["python3", "-x", "a.py"]):
        check(not fc.traced(argv), "not traced: %r" % argv)
    out = TMP / "traced.cast"
    try:
        fc.record(["bash", "-xc", "echo one; echo two"], str(TMP), out, live=None, stdin=None)
        refused = False
    except fc.CastError as e:
        refused = "Record each command on its own" in str(e)
    check(refused and not out.exists(), "recording a traced shell stops before it runs, saying to record each command")


def main():
    try:
        traced_test()
        plain_test()
        hider_test()
        record_test()
        paths_test()
        base_test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
