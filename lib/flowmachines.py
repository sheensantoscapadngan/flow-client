"""The machines flow can run work on, where a new card should run, and the cards waiting for room (design.md
section 13). Standard library only.

The registry is this machine plus every other machine flow knows: the hosts `flow sync` has synced with, the ones
`flow machine add` set up, and machine.json's "machines" list. For each, over one shared SSH connection:

  {id: "local" | host, host: null | host, name, this, source: this | sync | added | settings,
   reachable, latency_ms, error, flow: {commit, bundled, dirty, ...} | null, flow_problem: missing | failed | null,
   doctor: {ok, failing} | null, capacity: `flow capacity --json` | null, checked}

Placement (`place`): a card runs on one machine, with all of its repositories. A machine is eligible when it is
reachable, its flow has the routes this one's app uses (flowops.API_LEVEL; another commit is fine) and its doctor is
green. What it lacks follows the card there (design.md section 13, "repos, settings and stack data follow"): a
repository it has no checkout of is cloned there, and a stack whose data is not there gets this machine's, sent
before the card is made (`flow machine prepare`); each machine's `follow` says what would be. It has room when each
repository's slots are not all in use and its headroom is above 0. The eligible machines with room come first, by
score (headroom, plus WARM_BONUS when every stack it needs has a fresh baseline, less FOLLOW_COST when something has
to follow it there, less THIS_MAC_COST for this Mac), then the fastest connection. When no eligible machine has room,
the card waits in the queue.

Every other machine is kept on this computer's Flow (`update_plan`, `Updates`): flow home updates one whose Flow is
older once nothing runs there, never one on a newer Flow, one machine at a time, and a card for a machine being updated
waits for it.
"""
import calendar
import contextlib
import fcntl
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import flowlink
import flowreasons

LOCAL = "local"
CONNECT_TIMEOUT = 5
REACH_TIMEOUT = 15
PROBE_TIMEOUT = 120
WARM_BONUS = 15
# A machine that has to clone a repository or be sent a stack's data first starts the card later.
FOLLOW_COST = 10
# This Mac is also where the person works, and their own apps slow down with every card run there: another machine
# with about as much room gets the card first. This Mac still takes it when it has clearly more room.
THIS_MAC_COST = 20
SEP = "@@flow-machines@@"
# A non-login SSH session leaves out flow's and Homebrew's folders (as bin/flow's REMOTE_PATH says). ~/flow/bin is
# where the app's Set up and `flow machine update` put Flow: `flow` is found there when ~/bin/flow (install.sh's link)
# is missing.
REMOTE_PATH = 'PATH="$HOME/bin:$HOME/flow/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH; '
# Printed instead of the version when there is no flow there at all.
NO_FLOW = "@@flow-machines-no-flow@@"
# Flow's own SSH key (~/.ssh/flow_ed25519): the app's Add a machine puts it on a machine it signed in to with a
# password, so the person never sets up SSH by hand. The keys ssh tries by itself, which naming one on the command
# line would stop it trying.
FLOW_KEY = "flow_ed25519"
DEFAULT_KEYS = ("id_rsa", "id_ecdsa", "id_ecdsa_sk", "id_ed25519", "id_ed25519_sk", "id_xmss", "id_dsa")

# This machine in what Flow says: "this Mac", or "this computer" where Flow runs on Linux.
HERE = "this Mac" if sys.platform == "darwin" else "this computer"


def identity_options(ssh_dir):
    """`ssh` options for Flow's key, once there is one: the default keys that exist, then Flow's. Also accepts a
    machine's host key the first time it is seen (and only then), so a new machine needs no ssh by hand first."""
    ssh_dir = Path(ssh_dir)
    opts = ["-o", "StrictHostKeyChecking=accept-new"]
    if not (ssh_dir / FLOW_KEY).is_file():
        return opts
    for name in DEFAULT_KEYS + (FLOW_KEY,):
        if (ssh_dir / name).is_file():
            opts += ["-i", str(ssh_dir / name)]
    return opts



class PlaceError(Exception):
    def __init__(self, message, code=409, reason=None):
        Exception.__init__(self, message)
        self.code = code
        self.reason = reason


class StartCancelled(Exception):
    """A card start taken back (Cancel) while it waited for its machine's Flow update (Updates.card_start)."""


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def quote(text):
    return "'" + text.replace("'", "'\"'\"'") + "'"


def remote_command(command):
    """The one argument ssh runs on the other machine: `command` with flow on PATH."""
    return "sh -c %s" % quote(REMOTE_PATH + command)


# --------------------------------------------------------------------------------------- which machines

def added_file(state_dir):
    return Path(state_dir) / "machines.json"


def added_hosts(state_dir):
    try:
        data = json.loads(added_file(state_dir).read_text())
    except (OSError, ValueError):
        return []
    return [h for h in data.get("hosts") or [] if isinstance(h, str)] if isinstance(data, dict) else []


def remember(state_dir, host):
    """Keeps a machine `flow machine add` set up in the registry, whether or not the private folder was sent."""
    hosts = added_hosts(state_dir)
    if host not in hosts:
        path = added_file(state_dir)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"hosts": hosts + [host]}, indent=1) + "\n")


def forget(state_dir, host):
    hosts = added_hosts(state_dir)
    if host in hosts:
        added_file(state_dir).write_text(json.dumps({"hosts": [h for h in hosts if h != host]}, indent=1) + "\n")
        return True
    return False


HOST = re.compile(r"^(?!-)[A-Za-z0-9_.@:\[\]-]{1,200}$")


def valid_host(host):
    # The whole string: `$` alone also matches before a newline at the end.
    return isinstance(host, str) and bool(HOST.fullmatch(host))


def hosts(sync_hosts, state_dir, settings):
    """[(host, source)] in a stable order: synced, then added, then machine.json's "machines"."""
    out, seen = [], set()
    listed = settings.get("machines") if isinstance(settings.get("machines"), list) else []
    for source, found in (("sync", sync_hosts), ("added", added_hosts(state_dir)), ("settings", listed)):
        for h in found:
            if valid_host(h) and h not in seen:
                seen.add(h)
                out.append((h, source))
    return out


# --------------------------------------------------------------------------------------- probing

def last_line(text):
    lines = [l for l in (text or "").strip().splitlines() if l.strip()]
    return lines[-1][:300] if lines else ""


def ssh_said(text, host=None, wait=None):
    """Why an ssh call failed, from what it printed: remote access's own line when it is there (ssh adds lines of its
    own after it, so the last line is not the reason), else the last line. ssh hides that line on a shared connection
    that persists (flowlink.py says how), which is every call built from bin/flow's ssh_shared. So with `host`, the
    machine the failed call was to, remote access is asked why before ssh's last line stands (flowlink.why, given
    `wait` seconds or its own limit). Name the host only for a call in which ssh itself failed, and once for that
    failure. Nothing is run for a machine that is not on remote access."""
    return flowlink.line(text) or (flowlink.why(host, wait) if host is not None else None) or last_line(text)


def probe_command():
    """What the probe runs there: flow's version, then `flow capacity --json`, or NO_FLOW when there is no flow."""
    return ("command -v flow >/dev/null 2>&1 || { echo %s; exit 0; }; FLOW_NO_UPDATE_NOTICE=1; "
            "export FLOW_NO_UPDATE_NOTICE; flow version --json; echo %s; flow capacity --json" % (NO_FLOW, SEP))


def probe_remote(host, ssh, source="sync"):
    """One machine's entry: a fast check over the shared connection (which also opens it), then its version and
    `flow capacity --json` in one more call. `ssh` is the argv before the host (`ssh` and its shared-connection
    options). `flow_problem` says why a machine that answers gives no report, for the app's own words: "missing" (no
    flow there) or "failed" (flow there did not answer)."""
    entry = {"id": host, "host": host, "name": host, "this": False, "source": source, "reachable": False,
             "latency_ms": None, "error": None, "flow": None, "flow_problem": None, "doctor": None, "capacity": None,
             "checked": now()}
    quick = list(ssh) + ["-o", "BatchMode=yes", "-o", "ConnectTimeout=%d" % CONNECT_TIMEOUT]
    started = time.time()
    try:
        r = subprocess.run(quick + [host, "true"], capture_output=True, text=True, timeout=REACH_TIMEOUT,
                           stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as e:
        entry["error"] = "ssh did not answer: %s" % e
        return entry
    if r.returncode != 0:
        entry["error"] = ssh_said(r.stderr, host) or "ssh exited %d" % r.returncode
        return entry
    entry.update(reachable=True, latency_ms=int(round((time.time() - started) * 1000)))
    try:
        r = subprocess.run(quick + [host, remote_command(probe_command())],
                           capture_output=True, text=True, timeout=PROBE_TIMEOUT, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as e:
        entry.update(error="flow did not answer: %s" % e, flow_problem="failed")
        return entry
    if r.returncode == 255 and SEP not in r.stdout and NO_FLOW not in r.stdout:
        # ssh itself failed this time (the connection dropped): that is not reaching it, whatever flow there is.
        entry.update(reachable=False, error=ssh_said(r.stderr, host) or "ssh exited 255")
        return entry
    if NO_FLOW in r.stdout:
        entry.update(error="flow is not installed there; run `flow machine add %s`" % host, flow_problem="missing")
        return entry
    version, _, report = r.stdout.partition(SEP)
    try:
        entry["flow"] = json.loads(version.strip().splitlines()[-1]) if version.strip() else None
    except ValueError:
        entry["flow"] = None
    try:
        entry["capacity"] = json.loads(report)
    except ValueError:
        entry.update(flow_problem="failed", error="flow %s there: %s" % (
            "did not answer" if entry["flow"] is None else "capacity failed", last_line(r.stderr) or "no report"))
        return entry
    cap = entry["capacity"]
    # Named by what the person typed (the ssh host they know it by), never by its own hostname, which on a cloud
    # server is "ip-10-0-1-23" and in a container its id; that is kept beside it.
    entry["hostname"] = cap.get("host") or None
    entry["doctor"] = cap.get("doctor")
    return entry


def local_entry(capacity, version):
    """This machine's entry, from its own report (no SSH)."""
    return {"id": LOCAL, "host": None, "name": (capacity or {}).get("host") or socket.gethostname(), "this": True,
            "source": "this", "reachable": True, "latency_ms": 0, "error": None, "flow": version,
            "doctor": (capacity or {}).get("doctor"), "capacity": capacity, "checked": now()}


def registry(local, remotes, ssh_for):
    """{machines: [this machine, then each other machine]}, probing the others at once. `local()` gives this
    machine's entry; `remotes` is [(host, source)]; `ssh_for(host)` the ssh argv before the host."""
    found = {}

    def one(host, source):
        try:
            found[host] = probe_remote(host, ssh_for(host), source)
        except Exception as e:  # one machine never hides the others
            # A machine remote access refused to connect to (flowlink.LinkError, or the engine's own error made from
            # it) says so in its `line`, which the app words.
            said = getattr(e, "line", None)
            found[host] = {"id": host, "host": host, "name": host, "this": False, "source": source,
                           "reachable": False, "latency_ms": None,
                           "error": said if said and isinstance(said, str) else "%s: %s" % (type(e).__name__, e),
                           "flow": None, "doctor": None, "capacity": None, "checked": now()}
    threads = [threading.Thread(target=one, args=pair, daemon=True) for pair in remotes]
    for t in threads:
        t.start()
    here = local()
    for t in threads:
        t.join(PROBE_TIMEOUT + REACH_TIMEOUT + 5)
    return {"machines": [here] + [found.get(h) or {"id": h, "host": h, "name": h, "this": False, "source": s,
                                                   "reachable": False, "latency_ms": None, "error": "timed out",
                                                   "flow": None, "doctor": None, "capacity": None, "checked": now()}
                                  for h, s in remotes], "checked": now()}


# --------------------------------------------------------------------------------------- placement

def repo_name(repo):
    """The name a repository has in the private folder (repos/<name>) and in `flow capacity`: owner/name, a URL
    or a path, down to its last part in lower case."""
    text = str(repo or "").strip().rstrip("/")
    text = re.sub(r"\.git$", "", text)
    return re.split(r"[/:]", text)[-1].lower() if text else ""


def slot_text(row):
    if row.get("in_use") is None:
        return "%s: slots in use unknown" % row["repo"]
    return "%d of %d slots in use" % (row["in_use"], row["total"])


def judge(machine, names, present_anywhere, local_only=None, here=(), api=0, data_here=()):
    """{id, name, this, eligible, room, score, reason, why_not, warm, slots, latency_ms, follow} for one machine.
    `api` is the route level this machine's flow needs another to have (its own flowops.API_LEVEL); `data_here` the
    repositories whose stack data this machine has to send. `follow` is {clone: [names], data: [names]}: the
    repositories cloned there when the card is made, and the stacks whose data is sent there first. `terminal`, on a
    machine whose doctor fails because Flow isn't linked into its terminal: the `flow` the terminal finds there.
    `updating`, on one whose Flow is being updated (its `update`, Updates): no room until that ends."""
    cap = machine.get("capacity") or {}
    out = {"id": machine["id"], "name": machine.get("name"), "this": machine.get("this", False), "eligible": False,
           "room": False, "score": 0, "reason": None, "why_not": None, "warm": False, "slots": [],
           "latency_ms": machine.get("latency_ms"), "headroom": cap.get("headroom"), "follow": {"clone": [], "data": []}}
    label = HERE if machine.get("this") else machine.get("name") or machine["id"]
    if local_only and not machine.get("this"):
        out["why_not"] = local_only
        return out
    if not machine.get("reachable"):
        out["why_not"] = "not reachable: %s" % (machine.get("error") or "no answer")
        return out
    if not machine.get("capacity"):
        out["why_not"] = machine.get("error") or "flow capacity did not answer"
        return out
    update = machine.get("update") or {}
    updating = update.get("state") in IN_FLIGHT
    if not machine.get("this") and not updating and ((machine.get("flow") or {}).get("api") or 0) < api:
        out["why_not"] = "flow on %s is too old for this app; run `flow machine update %s`" % (label, machine["id"])
        return out
    doctor = machine.get("doctor") or cap.get("doctor")
    if doctor is not None and not doctor.get("ok"):
        out["why_not"] = "flow doctor fails on %s: %s" % (label, ", ".join(doctor.get("failing") or ["doctor"]))
        if "terminal" in doctor:
            out["terminal"] = doctor["terminal"]
        return out
    if updating:
        # Its Flow is being updated (Updates): no room until that ends, so a card waits for it in the queue.
        out.update(eligible=True, updating=True, reason="updating its Flow%s" % (
            " to %s" % update["to"] if update.get("to") else ""))
        return out
    rows = {r.get("repo"): r for r in cap.get("repos") or []}
    slots = {r.get("repo"): r for r in cap.get("slots") or []}
    stacks = []
    # What it lacks follows the card: a repository with no checkout there is cloned when the card is made, and a
    # stack whose data is missing there gets this machine's first. A repository no machine has yet costs none more.
    follow = out["follow"]
    follow["clone"] = [n for n in names if n in present_anywhere and not (rows.get(n) or {}).get("present")
                       and not (machine.get("this") and n in here)]
    for name in names:
        row = rows.get(name) or {}
        if not machine.get("this") and name in data_here and row.get("stack_data") in (None, "missing"):
            follow["data"].append(name)
        if name in slots:
            stacks.append((slots[name], row.get("stack_data")))
    out["eligible"] = True
    out["slots"] = [{"repo": s["repo"], "in_use": s.get("in_use"), "total": s.get("total")} for s, _ in stacks]
    full = [s for s, _ in stacks if s.get("in_use") is not None and s["in_use"] >= s.get("total", 0)]
    headroom = cap.get("headroom") or 0
    out["warm"] = bool(stacks) and all(data == "fresh" for _, data in stacks)
    # Each stack's slots by its repository when there are several (an unknown count names it already).
    texts = [slot_text(s) if len(stacks) == 1 or s.get("in_use") is None else "%s: %s" % (s["repo"], slot_text(s))
             for s, _ in stacks]
    if full:
        out["reason"] = "all %d %s slots in use" % (full[0].get("total", 0), full[0]["repo"])
    elif headroom <= 0:
        out["reason"] = cap.get("reason") or "no headroom"
    else:
        out["room"] = True
        out["score"] = headroom + (WARM_BONUS if out["warm"] else 0) - \
            (FOLLOW_COST if follow["clone"] or follow["data"] else 0) - (THIS_MAC_COST if machine.get("this") else 0)
        out["reason"] = "; ".join(texts) if texts else cap.get("reason") or "headroom %d" % headroom
    return out


def place(machines, repos, local_only=None, local_repos=()):
    """Where a card with these repositories runs: {repos, choice, queued, reason, machines: [ranked]}.

    `local_only` is the reason a card can only run here (attachments or a checkout only this machine has), and
    `local_repos` the names this machine has as checkouts the card names by path. `choice` is the best machine's id,
    or None; `queued` is true when some machine could run it but none has room."""
    names = []
    for r in repos or []:
        n = repo_name(r)
        if n and n not in names:
            names.append(n)
    present_anywhere = set()
    for m in machines:
        for row in (m.get("capacity") or {}).get("repos") or []:
            if row.get("present"):
                present_anywhere.add(row.get("repo"))
    here = {repo_name(r) for r in local_repos}
    present_anywhere |= here
    this = next((m for m in machines if m.get("this")), {})
    api = (this.get("flow") or {}).get("api") or 0
    data_here = {r.get("repo") for r in (this.get("capacity") or {}).get("repos") or []
                 if r.get("stack_data") in ("fresh", "stale")}
    judged = [judge(m, names, present_anywhere, local_only, here, api, data_here) for m in machines]
    order = sorted(judged, key=lambda j: (not j["room"], not j["eligible"], -j["score"],
                                          j["latency_ms"] if j["latency_ms"] is not None else 10 ** 9))
    best = order[0] if order and order[0]["room"] else None
    eligible = [j for j in order if j["eligible"]]
    if best:
        label = HERE if best["this"] else best["name"]
        reason = "%s, %s" % (label, best["reason"])
    elif eligible:
        reason = "No machine has room: %s" % "; ".join(
            "%s (%s)" % (HERE if j["this"] else j["name"], j["reason"]) for j in eligible)
    else:
        reason = "No machine can run it: %s" % "; ".join(
            "%s (%s)" % (HERE if j["this"] else j["name"], j["why_not"]) for j in order)
    return {"repos": names, "choice": best["id"] if best else None, "queued": bool(eligible) and not best,
            "reason": reason, "machines": order}


def card_repos(body, github_of):
    """(repos for placement, local_only reason or None, names checked out here by path) of a New card body."""
    body = body or {}
    raw = body.get("repos")
    items = raw if isinstance(raw, list) else [{"repo": body.get("repo"), "github": body.get("github")}]
    repos, local_only, local = [], None, []
    for item in items:
        if isinstance(item, str):
            item = {"repo": item} if os.path.isabs(item) else {"github": item}
        if not isinstance(item, dict):
            continue
        if item.get("github"):
            repos.append(item["github"])
        elif item.get("repo"):
            gh = github_of(item["repo"])
            repos.append(gh or item["repo"])
            local.append(gh or item["repo"])
            if not gh:
                local_only = "%s is a checkout with no GitHub origin, so only %s has it" % (item["repo"], HERE)
    if body.get("attachments"):
        local_only = "the card's attachments are on %s" % HERE
    return repos, local_only, local


def for_remote(body, github_of):
    """The New card body another machine's service takes: checkouts named by path become owner/name there, and the
    placement field goes."""
    out = {k: v for k, v in (body or {}).items() if k != "machine"}

    def remote_item(item):
        if isinstance(item, str):
            item = {"repo": item} if os.path.isabs(item) else {"github": item}
        if isinstance(item, dict) and item.get("repo"):
            gh = github_of(item["repo"])
            if not gh:
                raise PlaceError("%s has no GitHub origin, so it can only run on %s" % (item["repo"], HERE), 409,
                                 "local_only")
            item = dict({k: v for k, v in item.items() if k != "repo"}, github=gh)
        return item
    if isinstance(out.get("repos"), list):
        out["repos"] = [remote_item(i) for i in out["repos"]]
    elif out.get("repo"):
        out.update(remote_item({"repo": out.pop("repo")}))
    if out.get("attachments"):
        raise PlaceError("the card's attachments are on %s, so it runs here" % HERE, 409, "local_only")
    return out


# --------------------------------------------------------------------------------------- the queue

class Queue:
    """Cards waiting for room, oldest first, in one JSON file: {cards: [{id, body, repos, reason, queued_at,
    state: queued | starting | started | failed | cancelled, machine, task, error, started_at, on}]}. `on`: the
    machine the person chose for it, which is being updated; it starts there once that ends (Updates)."""

    def __init__(self, path):
        self.path = Path(path)

    def _locked(self, change):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(str(self.path) + ".lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                data = json.loads(self.path.read_text())
            except (OSError, ValueError):
                data = {}
            cards = [c for c in data.get("cards") or [] if isinstance(c, dict)] if isinstance(data, dict) else []
            result = change(cards)
            tmp = self.path.with_name(self.path.name + ".tmp")
            tmp.write_text(json.dumps({"cards": cards}, indent=1) + "\n")
            os.replace(str(tmp), str(self.path))
            return result

    def cards(self):
        try:
            data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return []
        return [c for c in data.get("cards") or [] if isinstance(c, dict)] if isinstance(data, dict) else []

    def waiting(self):
        return [c for c in self.cards() if c.get("state") == "queued"]

    def add(self, body, repos, reason, on=None):
        def change(cards):
            numbers = [int(m.group(1)) for m in (re.match(r"Q(\d+)$", str(c.get("id"))) for c in cards) if m]
            entry = {"id": "Q%d" % (max(numbers or [0]) + 1), "body": body, "repos": repos, "reason": reason,
                     "queued_at": now(), "state": "queued", "machine": None, "task": None, "error": None, "on": on}
            cards.append(entry)
            return dict(entry, position=sum(1 for c in cards if c.get("state") == "queued"))
        return self._locked(change)

    def update(self, qid, **fields):
        def change(cards):
            for c in cards:
                if c.get("id") == qid:
                    c.update(fields)
                    return dict(c)
            return None
        return self._locked(change)

    def claim(self, qid):
        """Marks a queued card as starting; None when it is no longer queued (cancelled, or another check took it)."""
        def change(cards):
            for c in cards:
                if c.get("id") == qid and c.get("state") == "queued":
                    c.update(state="starting", started_at=now())
                    return dict(c)
            return None
        return self._locked(change)

    def cancel(self, qid):
        """Takes a waiting card out of the queue, or clears one that failed to start. Refused with a reason the app words
        (lib/flowreasons.json), never the queue's id: one that already started (failed.queue_started: its card is
        stopped or deleted instead), or one no longer in the queue (failed.queue_gone)."""
        def refused(code, status):
            return PlaceError(flowreasons.terminal(code), status, code)

        def change(cards):
            for c in cards:
                if c.get("id") == qid:
                    if c.get("state") in ("starting", "started"):
                        raise refused("failed.queue_started", 409)
                    if c.get("state") not in ("queued", "failed"):
                        raise refused("failed.queue_gone", 409)
                    c["state"] = "cancelled"
                    return dict(c)
            raise refused("failed.queue_gone", 404)
        return self._locked(change)


def public(entry):
    """A queue entry as the API shows it: the card's words and repositories, not its whole body."""
    body = entry.get("body") or {}
    out = {k: entry.get(k) for k in ("id", "state", "reason", "repos", "queued_at", "started_at", "machine", "task",
                                     "error", "on")}
    out.update(ticket=body.get("ticket"), notes=(body.get("notes") or body.get("description") or "")[:200])
    return out


# --------------------------------------------------------------------------------------- every machine on this Flow

# A try that failed waits this long before a check tries again (Try now goes at once): about the next check when the
# machine could not be reached, longer for anything else, which is likelier to fail the same way again.
RETRY_UNREACHABLE = 60
RETRY_FAILED = 600
# A machine's `update` while a run is updating it (Updates): asking which Flow it runs and what runs there, then
# putting this Flow there.
IN_FLIGHT = ("checking", "updating")
# A machine's `update` that flow home is still to act on by itself (Updates.pending): its update waits for the cards
# running there, for the machine to answer, or for the next try after one that failed, or it runs now.
TO_COME = ("waiting", "away", "failed") + IN_FLIGHT


def keeps_current(here):
    """Whether this computer's Flow keeps the other machines on itself: the Flow app's copy does. A checkout follows its
    branch, and so do the machines it set up (`flow machine add` turns their `flow autoupdate` on), so with a checkout
    no machine's Flow is changed by itself: Update now is the person's (one with no Flow yet is still given it)."""
    return bool(here and here.get("bundled") and here.get("commit"))


def flow_label(version):
    """How a person names a Flow: the app version it came with ("0.5.8"), else its commit's first seven."""
    v = version or {}
    return v.get("app_version") or str(v.get("commit") or "")[:7] or None


def compare_versions(a, b):
    """-1, 0 or 1 for two app versions ("0.5.8" against "0.5.10"), number by number; None when either isn't one."""
    def parts(v):
        return [int(p) for p in v.split(".")] if isinstance(v, str) and re.match(r"^\d+(\.\d+)*$", v) else None
    x, y = parts(a), parts(b)
    if x is None or y is None:
        return None
    n = max(len(x), len(y))
    x, y = x + [0] * (n - len(x)), y + [0] * (n - len(y))
    return (x > y) - (x < y)


def relation(here, there):
    """Where another machine's Flow stands against this one's: "same", "behind" (older: it gets this one), "ahead"
    (newer: another computer put it there, and it is never taken back), "diverged" (neither came first), or None when
    what is known can't tell. `here` is flowops.version's answer; `there` what the machine says of its Flow: its `flow
    version`, or what `flow machine update` reads there (bin/flow FLOW_THERE), whose `ancestry` says where its clone's
    commit stands against ours in the history of the repository both came from."""
    ours, theirs = (here or {}).get("commit"), (there or {}).get("commit")
    if not ours or not theirs:
        return None
    if ours == theirs:
        return "same"
    order = compare_versions(there.get("app_version"), here.get("app_version"))
    if order:
        return "behind" if order < 0 else "ahead"
    return there.get("ancestry") if there.get("ancestry") in ("behind", "ahead", "diverged") else None


def probed_at(machine):
    """When the registry's entry for a machine was read (its `checked`), in seconds since the epoch; 0 when unknown."""
    try:
        return calendar.timegm(time.strptime(machine.get("checked") or "", "%Y-%m-%dT%H:%M:%SZ"))
    except (TypeError, ValueError):
        return 0


def running_cards(machine):
    """The cards running on a machine, from its report (flowcapacity.running: a row per running stage of a card)."""
    rows = (machine.get("capacity") or {}).get("running")
    return sorted({r.get("task") for r in rows if isinstance(r, dict) and r.get("task")}) if isinstance(rows, list) else []


def update_plan(here, machine, last=None, now=None):
    """Whether flow home updates another machine's Flow now, and to what: the one place that decides (design.md section
    13, "Every machine on this Mac's Flow"). {state, to, go, cards?}, or None for this machine and for one whose Flow
    there is nothing to say about (not reached, and not known to need this Flow; or Flow there doesn't answer, which
    Set up and Repair are for).

    `here` is this computer's Flow (flowops.version), `machine` the registry's entry, `last` what the last update there
    found (Updates keeps it: {at, here, there, relation, updated?, running?, error?, reason?}). The states:
      current  the same Flow as here
      newer    a newer Flow, which another computer put there: left as it is, never taken back
      other    not known to be older (they diverged, or the update could not tell), or this Flow is a checkout
               (whose machines follow its branch by themselves): left to Update now
      waiting  older, with cards running there: updated once they finish, never under them (`cards`: how many)
      away     it needs this Flow and could not be reached: tried again at the next check
      failed   the last update failed: tried again a while later
      due      older (from the app's copy here), or with no Flow yet (from any Flow here), and nothing running
               there: `go`, flow home updates it now
    A clone at another commit than ours is due too while what it is to ours isn't known: the update asks its git first
    (`flow machine update --auto`) and leaves it as it is when it is not older; `last` then says so."""
    if machine.get("this"):
        return None
    now = time.time() if now is None else now
    to, auto, last = flow_label(here), keeps_current(here), last or {}

    def plan(state, **fields):
        return dict({"state": state, "to": to, "go": state == "due"}, **fields)
    if not machine.get("reachable"):
        wanted = last.get("relation") in ("behind", "missing") or last.get("reason") == "unreachable"
        return plan("away") if auto and wanted and not last.get("updated") else None
    flow = machine.get("flow") or {}
    missing = machine.get("flow_problem") == "missing"
    if not missing and not flow.get("commit"):
        return None
    # What the last update found holds while the machine runs the Flow it found there, and this one is the same.
    theirs = None if missing else flow.get("commit")
    known = last if "there" in last and last.get("there") == theirs and last.get("here") == here.get("commit") else {}
    rel = "missing" if missing else relation(here, flow) or known.get("relation")
    if rel == "same" or (known.get("updated") and probed_at(machine) <= known.get("at", 0)):
        # (updated: what was read of it before the update ended still shows the Flow it replaced.)
        return plan("current")
    if rel == "ahead":
        return plan("newer")
    if not auto and not missing:
        return plan("other")
    if rel not in ("behind", "missing", None):
        return plan("other")
    cards = running_cards(machine)
    if cards and rel == "behind":
        return plan("waiting", cards=len(cards))
    if last.get("error"):
        wait = RETRY_UNREACHABLE if last.get("reason") == "unreachable" else RETRY_FAILED
        if now - (last.get("at") or 0) < wait:
            return plan("away" if last.get("reason") == "unreachable" else "failed")
    return plan("due")


class Run:
    """One update of a machine's Flow (`flow machine update <host> --json`) as it goes: its lines, kept so whoever asks
    while it runs follows the same one from its start, and its end (its machine_updated line)."""

    def __init__(self, host, to):
        self.host, self.to = host, to
        self.lines, self.end, self.done = [], None, False
        self._cond = threading.Condition()

    def add(self, line):
        with self._cond:
            self.lines.append(line)
            if isinstance(line, dict) and line.get("event") == "machine_updated":
                self.end = line
            self._cond.notify_all()

    def finish(self):
        with self._cond:
            self.done = True
            self._cond.notify_all()

    def state(self):
        """"updating" once Flow is being put there; "checking" while it is asked which Flow it runs and what runs there."""
        with self._cond:
            return "updating" if any(isinstance(l, dict) and l.get("event") == "machine_step" for l in self.lines) \
                else "checking"

    def follow(self):
        """Its lines from the first, as they come, until it ends."""
        i = 0
        while True:
            with self._cond:
                while i >= len(self.lines) and not self.done:
                    self._cond.wait()
                batch, i, done = self.lines[i:], len(self.lines), self.done
            for line in batch:
                yield line
            if done:
                return

    def wait(self, timeout=None):
        with self._cond:
            return self._cond.wait_for(lambda: self.done, timeout)


# How often a start waiting for a machine's Flow update looks whether it was taken back (Updates.card_start).
CANCEL_CHECK = 0.5


class Updates:
    """flow home's updates of the other machines' Flow (design.md section 13, "Every machine on this Mac's Flow"). Each
    read of the machines (the registry: as the service starts, the app's look every minute, before a card is placed,
    and the service's own read while one is still to be updated, `pending`) decides per machine with update_plan, and
    starts `flow machine update <host> --auto` for each one that is due. One run per machine at a time: Update now or
    Try now while one runs follows that one. A card being made on a machine waits for the run there to end and holds a
    new one off until it is made (card_start).

    `start(host, flags)` runs `flow machine update <host> --json` with those flags and returns its lines; `ended(host,
    end)` hears of each run's end (its machine_updated line, or one made up for a run that ended without it)."""

    def __init__(self, start, ended=None, clock=time.time):
        self._start, self._ended, self._clock = start, ended, clock
        self._lock = threading.Lock()
        self._runs = {}
        self._last = {}
        self._starting = {}
        self._here = {}
        self._pending = set()

    def shown(self, data):
        """The registry `data` with each other machine's `update` as it is now, the ones that are due started first.
        `data` itself is left as it is (it is the service's cached answer)."""
        machines = (data or {}).get("machines") or []
        here = next((m.get("flow") for m in machines if m.get("this")), None) or {}
        with self._lock:
            self._here = here
        shown = [m if m.get("this") else dict(m, update=self.state(here, m)) for m in machines]
        with self._lock:
            self._pending = {m.get("id") for m in shown if (m.get("update") or {}).get("state") in TO_COME}
        return dict(data or {}, machines=shown)

    def pending(self):
        """The machines whose Flow is still to be updated by itself, as the last read found them (TO_COME): each one
        goes on only at a read of the machines, so flow home reads them again on its own while any is left
        (lib/flowapi.py Api.watch_machines), and none waits for someone to look."""
        with self._lock:
            return sorted(self._pending)

    def state(self, here, machine):
        """One machine's `update`: the run updating it now, else update_plan's (a due one started here)."""
        host = machine.get("id")
        with self._lock:
            run = self._runs.get(host)
            run = None if run is None or run.done else run
            last, starting = self._last.get(host), self._starting.get(host, 0)
        if run is None:
            plan = update_plan(here, machine, last, self._clock())
            if plan is None:
                return None
            if plan["go"] and starting:
                # A card is being made there: it runs first, and the update waits for it as for any running card.
                plan = dict(plan, state="waiting", go=False, cards=len(running_cards(machine)) + starting)
            if not plan["go"]:
                return {k: v for k, v in plan.items() if k != "go"}
            run = self.run(host, auto=True)
        return {"state": run.state(), "to": run.to}

    def run(self, host, force=False, auto=False):
        """The run updating `host`: the one in flight, or a new one: `--auto` for Flow's own and Try now (only onto a
        newer Flow, never under running cards), plain for Update now, `--force` for Update anyway."""
        with self._lock:
            run = self._runs.get(host)
            if run is not None and not run.done:
                return run
            run = self._runs[host] = Run(host, flow_label(self._here))
        flags = ["--force"] if force else ["--auto"] if auto else []
        threading.Thread(target=self._go, args=(run, flags), daemon=True, name="flow-machine-update").start()
        return run

    def busy(self, host):
        """The run updating `host` now, or None."""
        with self._lock:
            run = self._runs.get(host)
        return run if run is not None and not run.done else None

    @contextlib.contextmanager
    def card_start(self, host, waiting=None, cancelled=None):
        """While a card is being made on `host`: it first waits for a run updating it to end, so it is made on the new
        Flow, and no run of Flow's own starts there until it is made. Waiting is never silent: `waiting(run)` hears of
        each run it waits for, so the start can say so, and `cancelled()`, asked while it waits, takes it back with
        StartCancelled before anything is made there."""
        told = None
        while True:
            with self._lock:
                run = self._runs.get(host)
                if run is None or run.done:
                    if cancelled is not None and cancelled():
                        raise StartCancelled()
                    self._starting[host] = self._starting.get(host, 0) + 1
                    break
            if waiting is not None and run is not told:
                waiting(run)
                told = run
            while not run.wait(CANCEL_CHECK if cancelled is not None else None):
                if cancelled():
                    raise StartCancelled()
        try:
            yield
        finally:
            with self._lock:
                self._starting[host] -= 1
                if not self._starting[host]:
                    del self._starting[host]

    def _go(self, run, flags):
        try:
            for line in self._start(run.host, flags):
                run.add(line)
        except Exception as e:  # noqa: BLE001 - a run that could not go on ends as one that failed
            run.add({"type": "flow", "event": "exit", "code": 1, "error": "%s: %s" % (type(e).__name__, e)})
        end = run.end
        if end is None:
            exit_line = next((l for l in reversed(run.lines) if isinstance(l, dict) and l.get("event") == "exit"), {})
            end = {"type": "flow", "event": "machine_updated", "host": run.host, "ok": False,
                   "error": last_line(exit_line.get("error")) or "it ended with exit %s" % exit_line.get("code")}
        with self._lock:
            self._last[run.host] = self._found(end)
        run.finish()
        if self._ended is not None:
            self._ended(run.host, end)

    def _found(self, end):
        """What a run's end says for the next decision (update_plan's `last`)."""
        found = {"at": self._clock(), "here": (self._here or {}).get("commit"), "there": end.get("there"),
                 "relation": end.get("relation") or ("unknown" if end.get("skipped") else None)}
        if end.get("ok") and not end.get("skipped"):
            found["updated"] = True
        elif end.get("running"):
            found["running"] = list(end["running"])
        elif not end.get("ok"):
            found.update(error=end.get("error") or "it did not finish", reason=end.get("reason"))
        return found


# --------------------------------------------------------------------------------------- the record across machines

RECORD_WAIT = 15


def keyed(answer, host):
    """A machine's record answer as this machine names its cards: each card (`card`, `task`) as `<host>:<card>` and
    each entity's `uid` (`<card>/<id>`) on that name too, as the app's merged Record names them (homes.ts)."""
    if isinstance(answer, list):
        return [keyed(x, host) for x in answer]
    if not isinstance(answer, dict):
        return answer
    out = {}
    for k, v in answer.items():
        if isinstance(v, str) and v and (k in ("card", "task") or (k == "uid" and "/" in v)):
            out[k] = "%s:%s" % (host, v)
        else:
            out[k] = keyed(v, host)
    return out


def ask_machines(hosts, ask, wait=None):
    """{host: (answer, None) | (None, why)} for `ask(host, seconds)` on every host at once, each given `wait`
    seconds (RECORD_WAIT, or $FLOW_RECORD_WAIT for tests)."""
    if wait is None:
        try:
            wait = float(os.environ.get("FLOW_RECORD_WAIT") or RECORD_WAIT)
        except ValueError:
            wait = RECORD_WAIT
    out = {}

    def one(host):
        try:
            out[host] = (ask(host, wait), None)
        except subprocess.TimeoutExpired:
            out[host] = (None, "did not answer in %d s" % wait)
        except Exception as e:  # noqa: BLE001 - any failure is that machine not answering
            out[host] = (None, last_line(str(e)) or e.__class__.__name__)
    threads = [threading.Thread(target=one, args=(h,)) for h in hosts]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    return {h: out.get(h, (None, "no answer")) for h in hosts}


def merge_record(mine, theirs):
    """`flow record [--recent] --json` from this machine and the others' GET /api/record[/recent] ({host: answer}) as
    one answer, in the engine's orders (the app's homes.ts mergeRecord does the same): cards in progress first, then
    newest; hits by score, then newest; the feed's conflicts first, then newest."""
    others = [keyed(a, h) for h, a in theirs.items() if isinstance(a, dict)]
    if not others:
        return mine
    every = [mine] + others
    out = dict(mine)

    def joined(k):
        return [x for a in every for x in (a.get(k) or []) if isinstance(x, dict)]
    if "cards" in mine:
        cards = sorted(joined("cards"), key=lambda c: str(c.get("saved") or ""), reverse=True)
        out["cards"] = sorted(cards, key=lambda c: not c.get("live"))
    if "hits" in mine:
        hits = sorted(joined("hits"), key=lambda x: str(x.get("at") or ""), reverse=True)
        out["hits"] = sorted(hits, key=lambda x: -(x.get("score") or 0))
    if "items" in mine:
        items = sorted(joined("items"), key=lambda x: str(x.get("at") or ""), reverse=True)
        out["items"] = sorted(items, key=lambda x: x.get("kind") != "conflict")
        out["more"] = any(a.get("more") for a in every)
    return out
