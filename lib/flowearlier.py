"""What an earlier run of a test left that its last run didn't replace (app/docs/design.md section 19, "Nothing is
deleted until something replaces it").

All the card shows of a test is of the run whose result it shows (bin/flow land_test_media). When a test runs again,
its new video, pictures and recorded steps take the old ones' place. A run that made none of a kind (a session in a
terminal records no steps, a run that stopped at a sign-in may take no video) would leave the test with nothing there:
the earlier run's are put here first, on a shelf of the test's own, and leave it only once a later run made that kind.

The shelf is a folder no other reader looks in, so what is on it is never read as the last run's, and never counts as
proof of its result. The card shows it as what it is, with the day it is from (bin/flow test_view `earlier`), and a
replay can play its steps (lib/flowplay.py recording's caller).

    test-earlier/<ID>/earlier.json   {"earlier": 1, "id", "video"?: {"file", "poster"?, "at"},
                                      "shots"?: {"files": [...], "at"}, "steps"?: {"file", "at"}}
    test-earlier/<ID>/<the files it names>

`at` is when the run the files are from ended. Each kind may be of another run: a shelf keeps the last one there was."""
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

import flowreplay
import flowscenarios

VERSION = 1
FOLDER = "test-earlier"
NAMED = "earlier.json"
KINDS = ("video", "shots", "steps")
ID = re.compile(r"^[A-Za-z0-9_-]+$")


def shelf(task_dir, sid):
    return Path(task_dir) / FOLDER / str(sid)


def _files(entry):
    """The file names a kind's entry holds."""
    if not isinstance(entry, dict):
        return []
    names = entry.get("files") if isinstance(entry.get("files"), list) else [entry.get("file"), entry.get("poster")]
    return [n for n in names if isinstance(n, str) and n and "/" not in n and n not in (".", "..", NAMED)]


def read(task_dir, sid):
    """The shelf of test `sid` as it is on disk: {kind: its entry}, only what names files that are there."""
    if not ID.match(str(sid)):
        return {}
    folder = shelf(task_dir, sid)
    try:
        data = json.loads((folder / NAMED).read_text())
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or data.get("earlier") != VERSION:
        return {}
    out = {}
    for kind in KINDS:
        entry = data.get(kind)
        names = [n for n in _files(entry) if (folder / n).is_file()]
        if not names or not isinstance(entry.get("at"), str):
            continue
        if kind == "shots":
            out[kind] = {"files": names, "at": entry["at"]}
        elif entry.get("file") in names:
            out[kind] = {k: v for k, v in entry.items() if k == "at" or v in names}
    return out


def _write(task_dir, sid, kinds):
    """Makes the shelf hold `kinds` and no other file; one that holds nothing goes."""
    folder = shelf(task_dir, sid)
    if not kinds:
        shutil.rmtree(str(folder), ignore_errors=True)
        return
    folder.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".earlier-", dir=str(folder))
    with os.fdopen(fd, "w") as f:
        json.dump(dict({"earlier": VERSION, "id": str(sid)}, **kinds), f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, str(folder / NAMED))
    held = {NAMED} | {n for entry in kinds.values() for n in _files(entry)}
    for f in folder.iterdir():
        if f.name not in held:
            shutil.rmtree(str(f)) if f.is_dir() else f.unlink()


def keep(task_dir, sid, at, video=None, shots=(), steps=None, made=()):
    """Puts what test `sid`'s last run left on its shelf, before a new run's results take its place: `video` (with the
    poster beside it), `shots` and `steps` (a recording, lib/flowreplay.py load's), the paths relative to the card. `at`
    is when that run ended. `made`: the kinds the new run made itself, which leave the shelf instead. A kind neither run
    has stays as the shelf has it, from the last run that had one."""
    if not ID.match(str(sid)):
        return
    root, folder = Path(task_dir), shelf(task_dir, sid)
    kinds = {k: v for k, v in read(task_dir, sid).items() if k not in made}

    def take(rel, name):
        folder.mkdir(parents=True, exist_ok=True)
        # A new name first: the shelf's own list still names the files of the run before until it is written.
        shutil.copy2(str(root / rel), str(folder / name))
        return name

    # Files are told apart by the run they are from, so a run's never overwrite an earlier run's half way.
    run = re.sub(r"[^0-9]", "", str(at))[:14] or "0"
    if video and "video" not in made and (root / video).is_file():
        ext, poster = Path(video).suffix, Path(video).with_suffix(".jpg")
        kinds["video"] = dict({"file": take(video, "video-%s%s" % (run, ext)), "at": str(at)},
                              **({"poster": take(poster, "video-%s.jpg" % run)} if (root / poster).is_file() else {}))
    shots = [p for p in shots if isinstance(p, str) and (root / p).is_file()]
    if shots and "shots" not in made:
        kinds["shots"] = {"files": [take(p, "shot-%s-%d%s" % (run, n, Path(p).suffix)) for n, p in enumerate(shots, 1)],
                          "at": str(at)}
    if steps and "steps" not in made and steps.get("replayable"):
        folder.mkdir(parents=True, exist_ok=True)
        name = "steps-%s.json" % run
        (folder / name).write_text(json.dumps(steps, indent=1, ensure_ascii=False) + "\n")
        kinds["steps"] = {"file": name, "at": str(at)}
    _write(task_dir, sid, kinds)


def drop(task_dir, sid, *kinds):
    """Takes these kinds off a test's shelf, all of them when none is named: a later run made its own, or the id now
    means another test."""
    if ID.match(str(sid)) and shelf(task_dir, sid).is_dir():
        _write(task_dir, sid, {k: v for k, v in read(task_dir, sid).items() if kinds and k not in kinds})


def keep_only(task_dir, ids):
    """Removes the shelf of every test the card's record no longer has."""
    root, ids = Path(task_dir) / FOLDER, {str(i) for i in ids}
    for f in root.iterdir() if root.is_dir() else []:
        if f.name not in ids:
            shutil.rmtree(str(f)) if f.is_dir() else f.unlink()


def _of(task_dir, sid, reg):
    """A test's shelf, without what is from before its id meant this test (lib/flowscenarios.py media_holds)."""
    entry = ((reg or {}).get("items") or {}).get(str(sid))
    return {k: v for k, v in read(task_dir, sid).items()
            if entry is None or flowscenarios.media_holds(entry, v["at"])}


def shown(task_dir, sid, reg=None, video=False, shots=False):
    """What the card shows of a test's earlier runs, the newest first: [{at, video?, screenshots?}], the paths relative
    to the card. Only what the last run has none of: `video` and `shots` say what it has."""
    got, runs = _of(task_dir, sid, reg), {}
    path = lambda n: "%s/%s/%s" % (FOLDER, sid, n)  # noqa: E731
    if "video" in got and not video:
        runs.setdefault(got["video"]["at"], {})["video"] = path(got["video"]["file"])
    if "shots" in got and not shots:
        runs.setdefault(got["shots"]["at"], {})["screenshots"] = [path(n) for n in got["shots"]["files"]]
    return [dict({"at": at}, **runs[at]) for at in sorted(runs, reverse=True)]


def steps(task_dir, sid, reg=None):
    """The recording on a test's shelf, for a replay of an earlier run: lib/flowreplay.py load's, with `earlier` (when
    that run ended), or None."""
    got = _of(task_dir, sid, reg).get("steps")
    rec = flowreplay.load(shelf(task_dir, sid) / got["file"]) if got else None
    return dict(rec, earlier=got["at"]) if rec and rec["replayable"] and rec["id"] == str(sid) else None
