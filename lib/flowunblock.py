"""Let Flow set it up (app/docs/design.md section 19): a test the pass could not finish by itself (Your step) gets
a chat of its own, the thread `step:<scenario id>` (bin/flow cmd_thread), where Flow says what is missing and what it
would add or run to test it itself, and the person talks it through. When they say go ahead, Flow sets it up for this
card only and tests that one scenario again (`flow test --only <id>`); the result lands on Evidence as any rerun's.

What a turn leaves, in the task folder's unblock/<id>/ (the only folder the chat's agent may write):

  plan.json         Flow's plan, as its last reply gave it: {feasible: yes|partly|no, summary, missing, steps, needs}
  setup.json        what the setup did once the person said go ahead: {ready, summary, why?, undo?, remember?}
  profile/          a change to the repository's stack profile that would make the next card's tests not block on
                    the same thing, file for file as in its stack folder; kept only when the person confirms it
                    (`flow test --remember <id>`), never written there by the agent
  profile-before/   the files --remember replaced, as they were

Everything the setup starts outside the slot is named after the card (prefix: `flow-unblock-<card>`, so the guard
lets the agent stop and remove only its own) and labelled `flow.unblock=<card>`, so Done removes exactly it
(cleanup). It never touches the person's own machine config beyond those containers and clusters, never production
or shared resources, and never reads a secret it was not given.

Flow sets it up by itself (2026-12-17): after a test pass that left tests waiting on the person, Flow starts this same
path on its own, in the background (bin/flow set_up_later, `flow test --set-up-blocked`), for each one whose blocker
is something Flow can build (`buildable`: a mock of an outside service, another client for a protocol, a short script,
seed data, a local container), never for one only the person can do (their device or key, their own account, a
judgement). Its plan is made as any planning turn's; when the plan can be done here and needs nothing from the person
(`auto_go`: feasible "yes", nothing under needs), Flow goes ahead with no go ahead, under the same limits; otherwise
the plan waits for the person's go ahead as before. Once set up it stops (2026-12-19): it never runs the test by
itself, and the person's Test again checks it. One attempt per scenario per test pass (`pass_key`: the last full
pass), a time limit (AUTO_MINUTES), and a setup that fails leaves the person's step as it was. Off with
`"auto_setup": false`. What it did is in

  auto.json         {pass, state, summary?, why?, went_ahead?, at, driver?}: the attempt for this pass. `state` is
                    queued, planning, setting-up, set-up (waiting for the person's Test again), waiting (its plan
                    waits for the person), done (it no longer waits on them), failed or stopped (the person stopped
                    it).
"""
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

import flowpid

KEY = re.compile(r"^step:([A-Z]+\d+)$")
FOLDER = "unblock"
LABEL = "flow.unblock"
FEASIBLE = ("yes", "partly", "no")
SUMMARY_MAX = 600
# The person saying go ahead, in their own words or the app's button ("Go ahead."): an agreement at the start of a
# short message that asks nothing. "Go ahead, but use k3d" is a go ahead with a condition, which the setup follows.
GO = re.compile(r"^\W*(?:(?:ok(?:ay)?|yes|yep|yeah|sure|great|sounds good|perfect|please|alright|right)\b[\s,.!:-]*)*"
                r"(?:go ahead|go for it|do it|set it up|let'?s do it|let'?s go|proceed|go)\b", re.I)


# Flow setting it up by itself: what the attempt file is, how many tests one pass tries, and how long one may take
# (its plan and the setup; it stops once set up, `set-up`, and the person's Test again checks it).
AUTO = "auto.json"
AUTO_MOST = 4
AUTO_MINUTES = 45
AUTO_STATES = ("queued", "planning", "setting-up", "set-up", "waiting", "done", "failed", "stopped")
WORKING = ("queued", "planning", "setting-up")
# What only the person can do, in an older pass's note that does not say `buildable`: a code on their phone, a device
# or key, their own account or inbox, a judgement (as lib/flowscenarios.py PERSON_STEP, without "device" alone, which a
# note about a client Flow lacks may say too).
PERSON = re.compile(
    r"\b(?:phone|sms|text message|authenticator|2fa|two-factor|hardware|security key|yubikey|passkey|physical device"
    r"|device only you|your own|their own|own (?:inbox|account|phone|email|login)|real (?:account|provider|inbox|email)"
    r"|judge|decide|looks right to you)\b", re.I)


class UnblockError(Exception):
    pass


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def scenario_of(key):
    """The scenario id a thread key names (`step:T2` -> T2), else None."""
    m = KEY.match(key or "")
    return m.group(1) if m else None


def folder(task_dir, sid):
    return Path(task_dir) / FOLDER / sid


def slug(text):
    s = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")[:24].rstrip("-")
    return s or "card"


def prefix(task_name):
    """What every container or cluster the setup starts is named with: lowercase, short enough for a kind cluster."""
    return "flow-unblock-%s" % slug(task_name)


def test_prefix(task_name):
    """What a container a card's test pass starts itself is named with (hooks/guard.py holds it to that, and lets it
    stop and remove exactly those): removed when the pass ends or is stopped, and by Done (cleanup)."""
    return "flow-test-%s" % slug(task_name)


def remove_named(name_prefix, run=None, timeout=30):
    """Removes every container named `<name_prefix>-…`. Best effort; returns the names removed."""
    run = run or (lambda args: subprocess.run(args, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                                              timeout=timeout))
    try:
        r = run(["docker", "ps", "-a", "--filter", "name=^%s-" % name_prefix, "--format", "{{.Names}}"])
    except (OSError, subprocess.SubprocessError):
        return []
    gone = []
    for name in (r.stdout or "").split() if r.returncode == 0 else []:
        if not name.startswith(name_prefix + "-"):
            continue
        try:
            if run(["docker", "rm", "-f", "-v", name]).returncode == 0:
                gone.append(name)
        except (OSError, subprocess.SubprocessError):
            pass
    return gone


def go_ahead(words):
    """Whether the person's message says go ahead (and asks nothing)."""
    text = " ".join(str(words or "").split())
    return bool(text) and len(text) <= 300 and "?" not in text and bool(GO.match(text))


def read_json(path):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def line(value, most=SUMMARY_MAX):
    text = " ".join(str(value or "").split())
    return text if len(text) <= most else text[:most - 1].rstrip() + "…"


def lines(values, most=12):
    return [line(v, 300) for v in (values if isinstance(values, list) else []) if line(v, 300)][:most]


def read_plan(task_dir, sid):
    """Flow's plan as its last reply wrote it, cleaned: {feasible, summary, missing, steps, needs}; None without one."""
    data = read_json(folder(task_dir, sid) / "plan.json")
    if not data:
        return None
    feasible = str(data.get("feasible") or "").lower()
    return {"feasible": feasible if feasible in FEASIBLE else None, "summary": line(data.get("summary")) or None,
            "missing": line(data.get("missing")) or None, "steps": lines(data.get("steps")),
            "needs": lines(data.get("needs"))}


def read_setup(task_dir, sid):
    """What the setup did: {ready, summary, why, undo, remember}; None when it wrote nothing."""
    data = read_json(folder(task_dir, sid) / "setup.json")
    if not data:
        return None
    return {"ready": data.get("ready") is True, "summary": line(data.get("summary")) or None,
            "why": line(data.get("why")) or None, "undo": line(data.get("undo")) or None,
            "remember": line(data.get("remember")) or None}


def proposal_files(task_dir, sid):
    """The files of the proposed stack profile change, relative to the stack folder, sorted."""
    root = folder(task_dir, sid) / "profile"
    if not root.is_dir():
        return []
    return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and not p.is_symlink())


def proposal(task_dir, sid):
    """{summary, files} when the setup proposes keeping it for the repository; else None."""
    setup = read_setup(task_dir, sid)
    files = proposal_files(task_dir, sid)
    if not setup or not setup.get("ready") or not setup.get("remember") or not files:
        return None
    return {"summary": setup["remember"], "files": files}


def remember(task_dir, sid, stack_dir):
    """Keeps the proposed profile change: each proposed file goes into the repository's stack folder, the one it
    replaces kept in profile-before/ first. A stack.json that is not JSON, a path out of the folder, or no proposal is
    refused, and nothing is written. Returns {files, backup}."""
    if not stack_dir or not Path(stack_dir).is_dir():
        raise UnblockError("this repository has no stack profile to add it to; set one up first")
    prop = proposal(task_dir, sid)
    if not prop:
        raise UnblockError("Flow proposed no change to the stack profile for %s" % sid)
    src, before = folder(task_dir, sid) / "profile", folder(task_dir, sid) / "profile-before"
    dest = Path(stack_dir).resolve()
    for rel in prop["files"]:
        target = (dest / rel).resolve()
        if dest not in target.parents:
            raise UnblockError("%s is outside the stack folder" % rel)
        if Path(rel).name == "stack.json":
            try:
                json.loads((src / rel).read_text())
            except ValueError as e:
                raise UnblockError("the proposed %s is not valid JSON (%s)" % (rel, e))
    for rel in prop["files"]:
        target = dest / rel
        if target.is_file():
            keep = before / rel
            keep.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(str(target), str(keep))
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(str(src / rel), str(target))
    data = read_json(folder(task_dir, sid) / "setup.json") or {}
    data["remembered"] = now()
    (folder(task_dir, sid) / "setup.json").write_text(json.dumps(data, indent=1) + "\n")
    return {"files": prop["files"], "backup": str(before)}


def cleanup(task_name, run=None, which=shutil.which):
    """Removes what a card's setups started outside its slot: the containers labelled with the card, and the kind
    or k3d clusters named with its prefix. Best effort, by exact name; returns {containers, clusters}."""
    run = run or (lambda args: subprocess.run(args, capture_output=True, text=True, stdin=subprocess.DEVNULL))
    gone = {"containers": [], "clusters": []}

    def out(args):
        try:
            r = run(args)
        except OSError:
            return None
        return r.stdout if r.returncode == 0 else None
    names = out(["docker", "ps", "-a", "--filter", "label=%s=%s" % (LABEL, task_name), "--format", "{{.Names}}"])
    for name in (names or "").split():
        if out(["docker", "rm", "-f", "-v", name]) is not None:
            gone["containers"].append(name)
    mine = prefix(task_name)
    for tool, listing, delete in (("kind", ["kind", "get", "clusters"], lambda n: ["kind", "delete", "cluster", "--name", n]),
                                  ("k3d", ["k3d", "cluster", "list", "--no-headers"],
                                   lambda n: ["k3d", "cluster", "delete", n])):
        if not which(tool):
            continue
        for row in (out(listing) or "").splitlines():
            name = row.split()[0] if row.split() else ""
            if name.startswith(mine) and out(delete(name)) is not None:
                gone["clusters"].append(name)
    return gone


# ------------------------------------------------------------------------------------- Flow sets it up by itself

def buildable(sc):
    """Whether what a waiting test lacks is something Flow can build itself: the pass says so (`buildable`, true or
    false); an older pass's note that names only what the person has (their phone, a key, their own account, a
    judgement) is not. A test the person chose to leave untested never is."""
    if not isinstance(sc, dict) or sc.get("by") == "you":
        return False
    if isinstance(sc.get("buildable"), bool):
        return sc["buildable"]
    return not PERSON.search(str(sc.get("note") or ""))


def auto_go(plan):
    """Whether Flow goes ahead with its plan by itself: it can be done here (feasible "yes") and needs nothing from the
    person. Partly or no, or anything the plan lists under needs (their account, device, secret, money, or a call
    only they should make), waits for their go ahead."""
    return bool(plan) and plan.get("feasible") == "yes" and not plan.get("needs")


def waits_why(plan):
    """Why a plan waits for the person's go ahead, in a line."""
    if not plan:
        return "Flow couldn't work out a plan"
    if plan.get("feasible") == "no":
        return "Flow can't set it up here"
    if plan.get("needs"):
        return "it needs %s from you" % "; ".join(n[:1].lower() + n[1:] for n in plan["needs"])
    return "it can set up only part of it"


def read_auto(task_dir, sid):
    data = read_json(folder(task_dir, sid) / AUTO)
    return data if data and data.get("state") in AUTO_STATES else None


def write_auto(task_dir, sid, **fields):
    """Updates this test's attempt (auto.json): the fields given, and when."""
    path = folder(task_dir, sid) / AUTO
    data = read_json(path) or {}
    data.update({k: v for k, v in fields.items()}, at=now())
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.%d.tmp" % os.getpid())
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(str(tmp), str(path))
    return data


def tried(task_dir, sid, pass_key):
    """Whether Flow already tried to set this test up by itself for this pass."""
    rec = read_auto(task_dir, sid)
    return bool(rec) and rec.get("pass") == pass_key


def candidates(scenarios, task_dir, pass_key, waiting, most=AUTO_MOST):
    """The ids of the waiting tests Flow tries to set up by itself after this pass: `waiting(sc)` (the person's
    step), what they lack is buildable, and not tried for this pass yet; at most `most`."""
    out = []
    for sc in scenarios or []:
        sid = str(sc.get("id") or "") if isinstance(sc, dict) else ""
        if KEY.match("step:" + sid) and waiting(sc) and buildable(sc) and not tried(task_dir, sid, pass_key):
            out.append(sid)
    return out[:most]


# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
alive = flowpid.alive


def auto_view(task_dir, sid, pass_key, working):
    """What the app shows of Flow setting this test up by itself, for this pass: {state, summary, why, went_ahead, at},
    or None. `working`: whether the test's chat is running a turn now. An attempt that says it is working while
    nothing runs it stopped before it finished; a queued one whose runner is gone is not shown. Reads only."""
    rec = read_auto(task_dir, sid)
    if not rec or rec.get("pass") != pass_key:
        return None
    state, why = rec["state"], rec.get("why")
    if state == "queued" and not alive(rec.get("driver")):
        return None
    if state in WORKING[1:] and not working:
        state, why = "failed", why or "it stopped before it finished"
    return {"state": state, "summary": line(rec.get("summary")) or None, "why": line(why) or None,
            "went_ahead": bool(rec.get("went_ahead")), "at": rec.get("at")}


def setting_up(status):
    """The tests the card's step stop lists that Flow is setting up by itself now (status `self_setup`), from a status
    the engine already built. The app's Next panel counts them the same way (app/src/shared/unblock.ts settingUp)."""
    stop = next((n for n in status.get("needs_you") or []
                 if isinstance(n, dict) and n.get("code") == "test_needs_you"), None)
    if not stop:
        return []
    by_id = {str(sc.get("id")): sc for sc in (status.get("test") or {}).get("scenarios") or [] if isinstance(sc, dict)}
    return [sid for sid in stop.get("scenarios") or []
            if ((by_id.get(str(sid)) or {}).get("self_setup") or {}).get("state") in WORKING]


def board_stops(status):
    """The card's stops as the board counts them: the step stop goes while Flow is setting up every test it lists, as
    nothing is asked of the person until an attempt ends."""
    busy = set(setting_up(status))
    return [n for n in status.get("needs_you") or []
            if not (isinstance(n, dict) and n.get("code") == "test_needs_you" and busy
                    and set(n.get("scenarios") or []) <= busy)]


def set_setting(config_dir, on, key="auto_setup"):
    """Turns Flow setting blocked tests up by itself on or off for this machine (machine.json `auto_setup`), or another
    on-or-off setting of its (`key`), keeping the file's other settings. Returns the setting."""
    return set_value(config_dir, key, bool(on))


def set_value(config_dir, key, value):
    """Sets one of this machine's settings (machine.json `key`) to `value`, keeping the file's other settings.
    Returns the setting."""
    path = Path(config_dir) / "machine.json"
    data = read_json(path) if path.exists() else {}
    if data is None:
        raise UnblockError("%s is not a JSON object; fix it first (flow fix)" % path)
    data[key] = value
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.%d.tmp" % os.getpid())
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    os.chmod(str(tmp), 0o600)
    os.replace(str(tmp), str(path))
    return {key: value}
