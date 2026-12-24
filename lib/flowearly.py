"""The first tests (app/docs/design.md section 51): the main few of the plan's tests, run beside the reviews once the
simplicity check lets the build stand, so the person sees the change working, or not, before the fixes and the test pass
at the end. Every build whose app can run has them; there is nothing to set.

They are a command of their own (bin/flow cmd_early_tests), started by the build and never a thread in it: a test pass
marks the card it holds (its slot, its session), and every agent the build starts meanwhile would take those marks as
its own. They keep a record of their own too, as the Before pass does (lib/flowbefore.py): the card's `test` stage says
the build is tested, so nothing here touches it, and the test pass at the end always runs. It builds on what they saw
only where not one file changed since (bin/flow early_standing).

    main_few(criteria, scenarios)     which tests: at most MOST, the ones that prove the most of what the change is for
    status(task_dir), set_status(...) how they stand; waiting or running only while their process lives
    running(task_dir)                 held by that process while it lives (a lock the kernel frees when it ends)
    results(task_dir)                 what is known of each: what the tester told Flow so far, then its report and media
    board(view)                       what a card's tile carries of them, once they are in
    join(task_dir, pending, report, ids)   adds their results and media to the final pass's report
    spare(slots)                      whether starting the app leaves another change a slot

In the card folder: early-status.json and early-reported.json (files, so the card is read again as they change), and
early/, their report and media, laid out as the test pass's .pending/ is.

Stdlib only.
"""
import contextlib
import fcntl
import json
import os
import re
import shutil
from pathlib import Path

FOLDER = "early"
STATUS = "early-status.json"
REPORTED = "early-reported.json"
LOCK = ".early-tests.lock"
REPORT = "test-report.md"
PROGRESS = "test-progress.md"
SPEC = "reporting.json"
CAPTURE = "capture.jsonl"
REPLAYS = "test-replays"
MEDIA = ("test-shots", "test-videos", "test-casts", "test-http")

# How many tests at most, how long they may take from their turn on (the app's start included), and how long the build
# waits for them once its reviews are done. The two times can be set for the tests of Flow itself.
MOST = 3
LIMIT_S = float(os.environ.get("FLOW_EARLY_LIMIT_S") or 900)
GRACE_S = float(os.environ.get("FLOW_EARLY_GRACE_S") or 180)
# How long a stop may take: they stop the app they started before they end.
STOP_S = 45
UNDER_WAY = ("waiting", "running")
# Why they gave no results, which the card says in its own words (app/src/shared/early.ts).
WHYS = ("app", "slot", "tool", "busy", "reviews_done", "time", "stopped", "error")
# The plan's four questions, the ones a person sees first.
QUESTIONS = ("behaves", "looks", "feels", "rules")


def main_few(criteria, scenarios, most=MOST):
    """The ids of the plan's tests to run first: for each thing the change is for, in the order a person meets them (how
    it behaves, looks, feels, then its rules), the test that proves it and the most else not proven yet. The plan's own
    order where it does not say what its tests prove."""
    scenarios = [s for s in scenarios or [] if isinstance(s, dict) and s.get("id")]
    order = {q: n for n, q in enumerate(QUESTIONS)}
    wanted = [str(c["id"]) for c in sorted((c for c in criteria or [] if isinstance(c, dict) and c.get("id")),
                                           key=lambda c: order.get(c.get("question"), 0))]
    proves = {str(s["id"]): {str(p) for p in s.get("proves") or [] if str(p) in wanted}
              if isinstance(s.get("proves"), list) else set() for s in scenarios}
    if not any(proves.values()):
        return [str(s["id"]) for s in scenarios][:most]
    chosen, left = [], set(wanted)
    for c in wanted:
        if len(chosen) == most:
            break
        if c not in left:
            continue
        able = [i for i in proves if c in proves[i] and i not in chosen]
        if able:
            best = max(able, key=lambda i: len(proves[i] & left))  # the first of equals, in the plan's order
            chosen.append(best)
            left -= proves[best]
    return [i for i in proves if i in chosen]


# ------------------------------------------------------------------------------------------------ how they stand

@contextlib.contextmanager
def running(task_dir):
    """Held for as long as their process lives: a flock, which the kernel frees however it ends. Yields False when
    another holds it."""
    with open(str(Path(task_dir) / LOCK), "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True


def alive(task_dir):
    try:
        fd = os.open(str(Path(task_dir) / LOCK), os.O_RDONLY)
    except OSError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return True
    finally:
        os.close(fd)
    return False


def _json(path):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def status(task_dir):
    """How the first tests stand: {status: waiting | running | done | skipped | failed | stopped, why (WHYS), tests:
    [{id, name}], tree, diff, asked, started, finished}, or {}. Under way with no process behind them (it was killed),
    they read stopped."""
    data = _json(Path(task_dir) / STATUS)
    if data.get("status") in UNDER_WAY and not alive(task_dir):
        data = dict(data, status="stopped", why=data.get("why") or "stopped")
    return data


def set_status(task_dir, **fields):
    """Updates how they stand, written whole. The build and their own process both write it."""
    folder = Path(task_dir)
    with open(str(folder / (STATUS + ".lock")), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = dict(_json(folder / STATUS), **fields)
        tmp = folder / (STATUS + ".tmp")
        tmp.write_text(json.dumps(data, indent=1) + "\n")
        os.replace(str(tmp), str(folder / STATUS))
    return data


def clear(task_dir):
    """Forgets them: before new ones start, and once the final pass's results are the card's."""
    folder = Path(task_dir)
    for name in (STATUS, REPORTED):
        with contextlib.suppress(OSError):
            (folder / name).unlink()
    shutil.rmtree(str(folder / FOLDER), ignore_errors=True)


def spare(slots):
    """Whether the app can start and still leave a slot to another change that needs one: never the last free slot while
    another change's app runs."""
    slots = [s for s in slots or [] if isinstance(s, dict)]
    idle = [s for s in slots if not s.get("running")]
    return bool(idle) and (len(idle) > 1 or not any(s.get("running") for s in slots))


# ------------------------------------------------------------------------------------------------ what they saw

def report(task_dir):
    """Their report's JSON block, or {}."""
    try:
        text = (Path(task_dir) / FOLDER / REPORT).read_text()
    except OSError:
        return {}
    blocks = re.findall(r"^```json[^\n]*\n(.*?)\n```", text, re.S | re.M)
    try:
        data = json.loads(blocks[-1]) if blocks else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def scenarios(task_dir):
    return [s for s in report(task_dir).get("scenarios") or [] if isinstance(s, dict) and s.get("id")]


def _media(value):
    """The media paths a test's result names (`test-shots/T1-1-form.png`), wherever in it they are."""
    if isinstance(value, dict):
        return [p for v in value.values() for p in _media(v)]
    if isinstance(value, list):
        return [p for v in value for p in _media(v)]
    return [value] if isinstance(value, str) and value.split("/", 1)[0] in MEDIA and "/" in value else []


def _there(folder, rel):
    """Whether a media path is a file inside its own folder."""
    root = (Path(folder) / rel.split("/", 1)[0]).resolve()
    target = (Path(folder) / rel).resolve()
    return root in target.parents and target.is_file()


def _told(task_dir):
    got = _json(Path(task_dir) / REPORTED).get("scenarios")
    return got if isinstance(got, dict) else {}


def results(task_dir):
    """The first tests as the card shows them: [{id, name, result: pass | fail | needs-you | untestable | None (not
    known yet), trying, saw, shots, video}], a test's media as paths in the card folder. From the report once there is
    one, from what the tester told Flow until then."""
    folder = Path(task_dir) / FOLDER
    by_id, told, out = {str(s["id"]): s for s in scenarios(task_dir)}, _told(task_dir), []
    for x in status(task_dir).get("tests") or []:
        sc, live = by_id.get(x["id"]), told.get(x["id"])
        live = live if isinstance(live, dict) else {}
        if sc is None:
            result = live.get("result")
            out.append({"id": x["id"], "name": x.get("name"), "result": result, "trying": bool(live) and not result,
                        "saw": live.get("summary"), "shots": [], "video": None})
            continue
        failed = next((c for c in sc.get("checks") or [] if isinstance(c, dict) and c.get("result") == "fail"), None)
        # Its one line to the person, as the card showed it while they ran; the report's own words are for the record.
        said = live.get("summary") if live.get("result") == sc.get("result") else None
        shots = [p for p in dict.fromkeys(sc.get("screenshots") or []) if isinstance(p, str) and _media(p) and _there(folder, p)]
        video = "test-videos/%s.webm" % x["id"]
        out.append({"id": x["id"], "name": sc.get("name") or x.get("name"), "result": sc.get("result"), "trying": False,
                    "saw": said or (failed or {}).get("seen") or sc.get("actual") or sc.get("note"),
                    "shots": ["%s/%s" % (FOLDER, p) for p in shots],
                    "video": "%s/%s" % (FOLDER, video) if _there(folder, video) else None})
    return out


def board(view):
    """What a card's tile carries of them, from the status's `early` (bin/flow early_view): {at, worked, failed} once
    they are in and showed something, else None."""
    view = view if isinstance(view, dict) else {}
    got = [x.get("result") for x in view.get("tests") or [] if isinstance(x, dict)]
    worked, failed = got.count("pass"), got.count("fail")
    if view.get("status") != "done" or not view.get("finished") or not (worked or failed):
        return None
    return {"at": view["finished"], "worked": worked, "failed": failed}


# ------------------------------------------------------------------------------------------------ joining the final pass

def _renamed(value, names):
    if isinstance(value, dict):
        return {k: _renamed(v, names) for k, v in value.items()}
    if isinstance(value, list):
        return [_renamed(v, names) for v in value]
    return names.get(value, value) if isinstance(value, str) else value


def join(task_dir, pending, data, ids):
    """Adds the tests `ids` of the first pass to the final one's report (`data`, changed in place), with the logins and
    values it lists and copies of their media in `pending`, where the final pass's own are. One the final pass reported
    itself stays its own, and a file of a name it used too comes in under another. Returns the ids added."""
    src, pending, mine = Path(task_dir) / FOLDER, Path(pending), report(task_dir)
    has = {str(s.get("id")) for s in data.get("scenarios") or [] if isinstance(s, dict)}
    add = [s for s in scenarios(task_dir) if str(s["id"]) in ids and str(s["id"]) not in has]
    names = {}
    for sc in add:
        files = _media(sc) + ["test-videos/%s.webm" % sc["id"]]
        for rel in dict.fromkeys(files + [p[:-len(".cast")] + ".base.cast" for p in files if p.endswith(".cast")]):
            if rel in names or not _there(src, rel):
                continue
            to = rel
            if (pending / rel).exists() and not rel.startswith("test-videos/"):
                to = "%s/early-%s" % tuple(rel.split("/", 1))
            (pending / to).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(str(src / rel), str(pending / to))
            names[rel] = to
    data["scenarios"] = (data.get("scenarios") or []) + [_renamed(sc, names) for sc in add]
    for key in ("logins", "values"):
        more = [x for x in mine.get(key) or [] if x not in (data.get(key) or [])] if isinstance(mine.get(key), list) else []
        if add and more:
            data[key] = (data.get(key) or []) + more
    return [str(s["id"]) for s in add]


def replays_to(task_dir, folder, ids):
    """Puts the steps recorded of the tests `ids` where the card keeps every test's (lib/flowreplay.py FOLDER)."""
    for i in ids:
        src = Path(task_dir) / FOLDER / REPLAYS / ("%s.json" % i)
        if src.is_file():
            Path(folder).mkdir(parents=True, exist_ok=True)
            shutil.copyfile(str(src), str(Path(folder) / src.name))
