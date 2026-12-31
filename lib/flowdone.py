"""Done: what a card leaves behind once its work is done (app/docs/design.md section 23, `flow done`).

A card is done when its PRs are merged (by the app's Merge, or by anyone on GitHub, seen at refresh), or when the
person marks it done. A PR closed without merging ends nothing by itself: the card, what runs on it, its stack and its
worktree stay until the person marks it done.

Then flow stops what it runs on the card (lib/flowres.py ended) and, once that has really ended, cleans up in four
steps, each kept in the task folder's done.json as it finishes, so a run that stops halfway (a crash, a closed laptop)
picks up where it was:

  1. record     the card's record is kept in the repository's store (`flow record --save`), and its status is
                kept as status-final.json, which the app shows once the worktree is gone
  2. app        the app's slot is given back (`flow stack teardown`, per repository), and each slot the card's base
                checkouts hold (the Before pass's old app): its containers, networks,
                named volumes and images by exact name, its seeded data, mocks' state, router entries, https domain
                and holder line, what it removes counted inside this step; the browser pane's profile for that slot is the app's
                to clear (`browser`); and what Let Flow set it up started for the card (lib/flowunblock.py cleanup)
  3. scratch    test-run leftovers in the task folder: logs, the browser's output, traces, raw recordings, each
                video once it has a still beside it, the keys and logins the person gave a test pass (given/,
                and their unblocked.json entries), `flow http`'s cookies and saved values, and the card's other chats (their transcripts stay); never the
                record, the walkthrough, chat, decisions, findings or the screenshots
  4. worktrees  each repository's worktree and its local branch, but only one Flow made (under
                <repository>-worktrees/, where Flow puts them), and only with nothing uncommitted and nothing
                unpushed; otherwise it is kept and the card says why, until `--force` ("Delete anyway")

What another card on this machine still uses stays, whatever is asked: a worktree it records, that worktree's branch and
its slot (`in_use`). They go when the last card that uses them ends.

Nothing here prunes (no `git worktree prune`, no `docker * prune`, no filters): every removal names exactly what it
removes. `reopen` takes a card out of Done; its worktrees come back when work starts on it (`restore`). `delete` takes a
card off this machine altogether, at any stage, with the same app and worktree steps (`flow delete`).
"""
import contextlib
import fcntl
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import flowearlier
import flowpid
import flowprogress
import flowreasons
import flowres

FILE = "done.json"
REOPENED = ".done-reopened.json"
SNAPSHOT = "status-final.json"
LOCK = ".done.lock"
EVENT_LOG = "events.jsonl"
STEPS = [("record", "Keeping the record"), ("app", "Removing the stack"), ("scratch", "Removing test files"),
         ("worktrees", "Removing the worktree")]
# Each step's usual length (seconds) before this Mac has timed any (lib/flowprogress.py estimates).
STEP_S = {"record": 20, "app": 40, "scratch": 5, "worktrees": 10}
# Test-run leftovers in a task folder: whole folders, and files by name.
# given/: the keys and logins the person gave a test pass (lib/flowscenarios.py unblock), which outlive no card.
SCRATCH_DIRS = ("logs", "browser-output", "test-results", "playwright-report", "traces", "given", ".http-sessions")
# .http-*: the cookies and values `flow http` kept for the card's requests (lib/flowhttp.py), credentials among them.
SCRATCH_FILES = (".tree-index", ".snapshot-index", ".fix-base-index", ".app-slot.json", ".app-used.json",
                 ".http-cookies.txt", ".http-values.json")
# The card's other chats (lib/flowchats.py CARD_FILE and its lock): they go on Done, their transcripts stay.
CHATS, CHATS_LOCK = "chats.json", ".chats.lock"
VIDEO = (".webm", ".mp4", ".mov")


def forget_logins(d):
    """Takes the logins the person gave, and their sign-ins on this computer, out of the task's unblocked.json once given/ is gone, and what Flow set up by
    itself (lib/flowunblock.py) once it is removed: a reopened card's test pass then waits on the person again instead
    of looking for a key or a setup that is not there."""
    path = d / "unblocked.json"
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return
    if not isinstance(data, dict):
        return
    kept = {k: v for k, v in data.items() if not (isinstance(v, dict) and v.get("kind") in ("login", "sign-in", "details", "setup"))}
    if kept != data:
        path.write_text(json.dumps(kept, indent=2) + "\n")


class DoneError(Exception):
    def __init__(self, message, reason=None):
        Exception.__init__(self, message)
        self.reason = reason


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def git(args, cwd, timeout=120):
    try:
        return subprocess.run(["git"] + list(args), cwd=str(cwd), capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(args, 1, "", str(e))


def read_json(path, default=None):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default
    return data if data is not None else default


def write_json(path, data):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(str(tmp), str(path))


def emit(task_dir, kind, **fields):
    """One event in the task's events.jsonl, as bin/flow's emit() writes them (same lock, same seq)."""
    try:
        with open(str(Path(task_dir) / ".events.lock"), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            path = Path(task_dir) / EVENT_LOG
            seq = 1
            if path.exists():
                with open(str(path), "rb") as f:
                    seq += sum(1 for _ in f)
            with open(str(path), "a") as f:
                f.write(json.dumps(dict({"seq": seq, "at": now(), "type": kind}, **fields)) + "\n")
    except OSError:
        pass


def folder_bytes(path):
    path = Path(path)
    if path.is_file() or path.is_symlink():
        try:
            return path.lstat().st_size
        except OSError:
            return 0
    total = 0
    for root, _, files in os.walk(str(path)):
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total


def size_words(n):
    n = float(n or 0)
    for unit in ("bytes", "KB", "MB", "GB", "TB"):
        if n < 1000 or unit == "TB":
            return ("%d %s" % (n, unit)) if unit == "bytes" else ("%.1f %s" % (n, unit)).replace(".0 ", " ")
        n /= 1000.0


def plural(n, one, many=None):
    return "%d %s" % (n, one if n == 1 else (many or one + "s"))


# ------------------------------------------------------------------------------------------------ the card's PRs

def card_prs(task_dir, state):
    """Each of the card's repositories with its PR as last seen: [{name, worktree, branch, primary, url, number,
    repo, state: open|draft|merged|closed|None, head_sha}], its own first (lib/flowmulti.py repos, from the caches
    the service keeps: .pr.json and .prs.json; nothing is asked of GitHub here)."""
    import flowmulti
    d = Path(task_dir)
    state = state or {}
    cached = read_json(d / ".pr.json", {}) or {}
    details = cached.get("details") if isinstance(cached.get("details"), dict) else {}
    looked = cached.get("pr") if isinstance(cached.get("pr"), dict) else {}
    own_url = None
    if state.get("kind") == "review":
        own_url = ((state.get("review") or {}).get("pr") or {}).get("url")
    else:
        st = (state.get("stages") or {}).get("pr") or {}
        own_url = st.get("url") if st.get("status") == "done" else None
    own_url = own_url or details.get("url") or looked.get("url")
    own_state = details.get("state") or ((looked.get("state") or "").lower() or None)
    if own_state == "open" and looked.get("isDraft"):
        own_state = "draft"
    if own_url and details.get("url") not in (None, own_url) and looked.get("url") not in (None, own_url):
        own_state = None
    own = {"url": own_url, "number": details.get("number") or looked.get("number"), "state": own_state,
           "head_sha": details.get("head_sha") or looked.get("headRefOid"), "details": details or None}
    try:
        rows = flowmulti.repos(d, state, pr=own, lookup=False)
    except (OSError, ValueError, subprocess.SubprocessError):
        rows = [{"name": "repo", "worktree": state.get("worktree"), "branch": state.get("branch"), "primary": True,
                 "pr": own}]
    out = []
    for r in rows:
        pr = r.get("pr") or {}
        m = flowmulti.PR_URL.match(pr.get("url") or "")
        out.append({"name": r.get("name"), "worktree": r.get("worktree"), "branch": r.get("branch"),
                    "primary": bool(r.get("primary")), "url": pr.get("url"), "number": pr.get("number"),
                    "repo": "%s/%s" % (m.group(1), m.group(2)) if m else r.get("repo"),
                    "state": pr.get("state"), "head_sha": pr.get("head_sha")})
    return out


def prs_closed(prs):
    """"merged" when every PR the card has is merged, "closed" when they are all merged or closed and one is closed
    without merging, else None (one is open, or the card has no PR)."""
    known = [p for p in prs if p.get("url")]
    if not known or any(p.get("state") not in ("merged", "closed") for p in known):
        return None
    return "merged" if all(p["state"] == "merged" for p in known) else "closed"


def no_pr_yet(prs, state, task_dir=None):
    """Whether one of the card's repositories holds work with no PR: a file not committed, or a commit its base
    branch does not have. The card's merged PRs do not end that work, so nothing ends the card by itself. One linked
    only to be read holds none."""
    import flowbase
    bases = {l.get("worktree"): l.get("base_ref") for l in (state or {}).get("linked") or [] if isinstance(l, dict)}
    own = (state or {}).get("worktree")
    bases[own] = (flowbase.kept(state, own, task_dir) or {}).get("ref")
    for p in prs:
        wt = p.get("worktree")
        if p.get("url") or not wt or not Path(wt).is_dir():
            continue
        if any(pending_work(wt, "HEAD")):
            return True
        ahead = git(["rev-list", "--count", "HEAD", "--not", bases.get(wt) or "origin/HEAD"], wt)
        if ahead.returncode != 0 or ahead.stdout.strip() != "0":
            return True
    return False


# ------------------------------------------------------------------------------------------------ worktrees

def main_of(worktree):
    """The main checkout a worktree belongs to, or None when it cannot be read (it is gone)."""
    r = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], worktree)
    common = r.stdout.strip() if r.returncode == 0 else ""
    return str(Path(common).parent) if common.endswith("/.git") else None


def made_by_flow(worktree, main):
    """Whether Flow made this worktree: it sits in <main>-worktrees/, where Flow puts every worktree it adds (a new
    card, a review, a related PR), and it is not the main checkout itself."""
    if not worktree or not main:
        return False
    wt, mn = Path(worktree), Path(main)
    return wt != mn and wt.parent == mn.parent / ("%s-worktrees" % mn.name)


def pending_work(where, rev, heads=()):
    """(files not committed, commits not pushed) of a worktree (`where`, at `rev`), or of a branch through its main
    checkout when the worktree is gone (files then 0). A commit counts as pushed when a remote branch has it or it is
    one of `heads` (the PR's head as GitHub has it, which a squash merge or a deleted branch leaves no remote branch
    for)."""
    dirty = 0
    if rev == "HEAD":
        r = git(["status", "--porcelain", "--untracked-files=normal"], where)
        dirty = len([l for l in r.stdout.splitlines() if l.strip()]) if r.returncode == 0 else 0
    known = [h for h in heads if h and git(["cat-file", "-e", "%s^{commit}" % h], where).returncode == 0]
    r = git(["rev-list", "--count", rev, "--not", "--remotes"] + known, where)
    unpushed = int(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip().isdigit() else 0
    return dirty, unpushed


def repo_pending(r):
    """pending_work() of one of the card's repositories as the cleanup has it ({worktree, main, branch, pr_head}): its
    worktree when it is there, else its local branch through the main checkout; (0, 0) when neither is."""
    wt, main, heads = r.get("worktree"), r.get("main"), [r.get("pr_head")]
    if wt and Path(wt).is_dir():
        return pending_work(wt, "HEAD", heads)
    if main and r.get("branch") and \
            git(["rev-parse", "--verify", "-q", "refs/heads/%s" % r["branch"]], main).returncode == 0:
        return pending_work(main, "refs/heads/%s" % r["branch"], heads)
    return 0, 0


def kept_words(dirty, unpushed):
    parts = ([plural(dirty, "file") + " not committed"] if dirty else []) + \
        ([plural(unpushed, "commit") + " not pushed"] if unpushed else [])
    return " and ".join(parts)


# ------------------------------------------------------------------------------------------------ shared worktrees

def reached(rec, step):
    """Whether a card's cleanup (its done.json) got as far as `step`, finished or not: its work has ended by then, so it
    no longer uses what that step removes."""
    if not isinstance(rec, dict):
        return False
    names = [name for name, _ in STEPS]
    at = (rec.get("step") or {}).get("name")
    return bool(rec.get("finished")) or step in (rec.get("steps") or []) or \
        (at in names and names.index(at) >= names.index(step))


def in_use(task_dir, state, worktrees, step):
    """{worktree (resolved): the title of another card that uses it} for those of `worktrees` another card on this
    machine records, as its own or as a linked one, and has not let go of: its own cleanup has not reached `step`. So of
    two cards that share a worktree and end together, the last to get there removes it. The card's own other task
    folders (`siblings`) are not another card."""
    import flowtickets
    d = Path(task_dir)
    wanted = {os.path.realpath(wt) for wt in worktrees if wt}
    own = set(siblings(d, state)) | {d}
    out = {}
    for f in sorted(d.parent.glob("*/state.json")) if wanted else []:
        other = read_json(f) if f.parent not in own else None
        if not isinstance(other, dict):
            continue
        links = [l.get("worktree") for l in other.get("linked") or [] if isinstance(l, dict)]
        shared = {os.path.realpath(wt) for wt in [other.get("worktree")] + links if wt} & wanted - set(out)
        if shared and not reached(load(f.parent), step):
            title = flowtickets.card_title(other, f.parent) or other.get("ticket") or other.get("branch") or f.parent.name
            out.update({wt: title for wt in shared})
    return out


def let_go(task_dir, state, rec):
    """Whether a finished cleanup kept a worktree for another card that no longer uses it, and it is still there: that
    card was unlinked from it, or kept it for work not pushed. The cleanup looks at it again then."""
    if not isinstance(rec, dict) or not rec.get("finished"):
        return False
    kept = [r["worktree"] for r in rec.get("repos") or [] if r.get("used_by") and Path(r["worktree"]).is_dir()]
    return bool(kept) and len(in_use(task_dir, state, kept, "worktrees")) < len(kept)


def as_now(repos):
    """A cleanup's repositories, with a worktree it kept for another card as gone once that card's end removed it."""
    return [dict(r, worktree_state="gone", kept_why=None, used_by=None)
            if r.get("used_by") and not Path(r["worktree"]).is_dir() else r for r in repos or []]


# ------------------------------------------------------------------------------------------------ done.json

def load(task_dir):
    return read_json(Path(task_dir) / FILE)


# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
alive = flowpid.alive


def view(task_dir):
    """What the card shows of its cleanup, or None before one: {state: running|done|failed, why: merged|closed|
    marked, step: {n, of, label} while it runs (n 0: what ran on the card is being stopped, before the first step), line
    (what was removed and the space freed), kept (why a worktree stays, in one line) or None, can_force,
    worktree_removed, freed, browser: [{stack, slot}] (the browser profiles the app still has to clear), finished,
    error}."""
    rec = load(task_dir)
    if not isinstance(rec, dict):
        return None
    running = not rec.get("finished") and alive(rec.get("pid"))
    state = "done" if rec.get("finished") else "running" if running else "failed"
    step = rec.get("step") if running else None
    repos = as_now(rec.get("repos"))
    kept = [r for r in repos if r.get("worktree_state") == "kept"]
    # One another card uses is not this card's to delete: "Delete anyway" is about the others.
    own = [r for r in kept if not r.get("used_by")]
    removed_wt = [r for r in repos if r.get("worktree_state") in ("removed", "gone")]
    line = None
    if rec.get("finished"):
        parts = []
        if [r for r in repos if r.get("worktree_state") == "removed"]:
            parts.append("the worktree" if len(removed_wt) == 1 else "the worktrees")
        if [r for r in repos if r.get("branch_deleted")]:
            parts.append("its branch" if sum(1 for r in repos if r.get("branch_deleted")) == 1 else "its branches")
        if [a for a in rec.get("app") or [] if a.get("slot")]:
            parts.append("its stack and data")
        if (rec.get("scratch") or {}).get("files"):
            parts.append("test files")
        if parts:
            said = parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]
            line = "Removed %s" % said + (" · %s freed" % size_words(rec["freed"]) if rec.get("freed") else "")
        else:
            line = "Nothing was left to remove"
    kept_line = None
    if kept:
        many = len(repos) > 1
        kept_line = "; ".join("Kept %s: %s" % ("the %s worktree" % r.get("name") if many else "the worktree",
                                                 r.get("kept_why")) for r in kept)
    return {"state": state, "why": rec.get("why"), "step": step, "line": line, "kept": kept_line,
            "can_force": bool(own) and not [r for r in own if not r.get("made")],
            "worktree_removed": bool(removed_wt) and not kept, "freed": rec.get("freed") or 0,
            "browser": [b for b in rec.get("browser") or [] if not b.get("cleared")],
            "finished": rec.get("finished"), "error": rec.get("error") if state == "failed" or rec.get("error") else None}


def browser_cleared(task_dir, stack, slot):
    """The app cleared the browser pane's profile for a slot this card gave back."""
    path = Path(task_dir) / FILE
    with open(str(Path(task_dir) / LOCK), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        rec = load(task_dir) or {}
        for b in rec.get("browser") or []:
            if b.get("stack") == stack and str(b.get("slot")) == str(slot):
                b["cleared"] = now()
        if rec:
            write_json(path, rec)
    return view(task_dir)


# ------------------------------------------------------------------------------------------------ the cleanup

@contextlib.contextmanager
def card_ended(task_dir, said, **grace):
    """What runs on the card stopped, and kept from starting, for the block (lib/flowres.py ended), as a cleanup and a
    delete need it. Each command stopped is noted as stopped on purpose first, so none reads as having failed or as
    interrupted. A DoneError when something would not stop, or when this command was started from the card's own work."""
    what = {"code": "running.other"}
    try:
        with flowres.ended(task_dir, what, command="done", said=said, note=flowprogress.note_stop, **grace) as claim:
            yield claim
    except flowres.StillRunning as e:
        failed = DoneError(flowreasons.would_not_stop(e.codes), "still_running")
        failed.pids = e.pids
        raise failed
    except flowres.Inside:
        raise DoneError("This was started from the card's own chat, which it has to stop. Mark it done in Flow, or run "
                        "it in another terminal.", "inside")


class Cleanup:
    """`flow done`: one run of the four steps for a task folder. `flow_cmd` runs flow (`flow record --save`, `flow
    status --json`); `stack_cmd(*args)` the `flow stack` command line; `put(line)` gets each NDJSON line."""

    def __init__(self, task_dir, flow_cmd, stack_cmd, put=lambda line: None, env=None):
        self.d = Path(task_dir)
        self.flow_cmd = list(flow_cmd)
        self.stack_cmd = stack_cmd
        self.put = put
        self.env = dict(env or os.environ, FLOW_APP_TASK=self.d.name)
        self.rec = None
        self.progress = None
        self.repo = None
        self.held = False

    def emit_progress(self, ev):
        self.put(dict(ev, type="flow", event="progress"))

    def save(self):
        write_json(self.d / FILE, self.rec)

    def step(self, n):
        name, label = STEPS[n - 1]
        self.rec["step"] = {"n": n, "of": len(STEPS), "label": label, "name": name}
        self.save()
        # The shape every long command's progress has (lib/flowprogress.py): on the stream, and in the task's
        # progress.json for its header and tile. A run picking up after a crash starts at the step it left.
        if self.progress is None:
            self.progress = flowprogress.Progress(
                "done", [(k, words, STEP_S[k]) for k, words in STEPS], emit=self.emit_progress if n == 1 else None,
                repo=self.repo, path=self.d / flowprogress.FILE)
            self.progress.emit = self.emit_progress
        self.progress.step(n)

    def stopping(self, codes, posting):
        """What ran on the card is being stopped (lib/flowres.py ended): said on the stream and in done.json, before
        the first step."""
        label = flowreasons.stopping(codes, posting)
        if self.rec is not None and self.rec.get("started"):
            self.rec["step"] = {"n": 0, "of": len(STEPS), "label": label, "name": "stop"}
            self.save()
        self.put({"type": "flow", "event": "stopping", "label": label})

    def follow(self, lock, poll=0.2):
        """Waits for the cleanup another run of this command does now (the service saw the merge as the person clicked),
        saying its steps as they go, and takes its lock once it ended."""
        last = None
        while True:
            try:
                return fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                step = (load(self.d) or {}).get("step") or {}
            if step != last and step.get("label"):
                last = step
                self.put({"type": "flow", "event": "stopping", "label": step["label"]} if not step.get("n") else
                         {"type": "flow", "event": "progress", "command": "done", "state": "running",
                          "step": step["n"], "of": step["of"], "label": step["label"]})
            time.sleep(poll)

    def run(self, why=None, force=False, ended=card_ended):
        """The cleanup, once what runs on the card has ended (`ended`, held until the cleanup is over)."""
        state = read_json(self.d / "state.json")
        if not isinstance(state, dict):
            raise DoneError("there is no task in %s" % self.d, "no_task")
        with open(str(self.d / LOCK), "w") as lock:
            self.follow(lock)
            if not (self.d / "state.json").is_file():
                raise DoneError("there is no task in %s" % self.d, "no_task")  # deleted meanwhile
            prs = card_prs(self.d, state)
            rec = load(self.d) or {}
            again = let_go(self.d, state, rec)
            if rec.get("finished") and not force and not again:
                self.rec = rec
                return view(self.d)
            pr_state = prs_closed(prs)
            self.rec = dict(rec, why=why or rec.get("why") or pr_state or "marked", pr_state=pr_state,
                            # What "Delete anyway" was said to holds until that run is over, not for a later look.
                            force=bool(force or (rec.get("force") and not rec.get("finished"))),
                            started=rec.get("started") or now(),
                            finished=None, pid=os.getpid(), error=None, still=None, steps=rec.get("steps") or [],
                            # Requests made before this are taken back (lib/flowowner.py drain).
                            ended_ns=time.time_ns())
            if force or again:
                redo = ("app", "worktrees") if again else ("worktrees",)
                self.rec["steps"] = [s for s in self.rec["steps"] if s not in redo]
            self.rec["repos"] = rec.get("repos") or []
            self.save()
            emit(self.d, "done", status="start", why=self.rec["why"], force=bool(force))
            try:
                with ended(self.d, self.stopping):
                    # Read once its work has ended: what that wrote last (a commit, a stage) is the card's too.
                    state = read_json(self.d / "state.json") or state
                    self.rec["repos"] = self.repos(state, card_prs(self.d, state), self.rec["repos"])
                    self.repo = next((Path(r["main"]).name for r in self.rec["repos"]
                                      if r.get("primary") and r.get("main")), None)
                    for n, (name, _) in enumerate(STEPS, 1):
                        if name in self.rec["steps"]:
                            continue
                        self.step(n)
                        getattr(self, "step_" + name)(state)
                        self.rec["steps"].append(name)
                        self.save()
            except Exception as e:  # the step that failed is said; a rerun picks up from it
                said = isinstance(e, DoneError) and e.reason in ("still_running", "inside")
                self.rec["error"] = str(e) if said else "%s: %s" % ((self.rec.get("step") or {}).get("label", "Cleanup"), e)
                # What would not stop: cleaned up after by itself once it is gone (auto_due).
                self.rec["still"] = getattr(e, "pids", None)
                self.rec["pid"] = None
                self.save()
                emit(self.d, "done", status="failed", error=self.rec["error"])
                if self.progress:
                    self.progress.end("failed")
                raise DoneError(self.rec["error"], "failed")
            self.rec.update(finished=now(), step=None, pid=None)
            self.rec["freed"] = sum(r.get("freed") or 0 for r in self.rec["repos"]) + \
                sum(a.get("freed") or 0 for a in self.rec.get("app") or []) + (self.rec.get("scratch") or {}).get("freed", 0)
            self.save()
            if self.progress:
                self.progress.end("done")
            out = view(self.d)
            emit(self.d, "done", status="done", line=out.get("line"), kept=out.get("kept"))
            return out

    def repos(self, state, prs, before):
        """The card's repositories as the cleanup works through them; what an earlier run learned (the main
        checkout, the head, what it did) is kept, since a worktree it removed can no longer be read."""
        was = {r.get("worktree"): r for r in before}
        out = []
        for p in prs:
            wt = p.get("worktree")
            if not wt:
                continue
            r = dict(was.get(wt) or {}, name=p.get("name"), worktree=wt, primary=p.get("primary"),
                     pr_head=p.get("head_sha") or (was.get(wt) or {}).get("pr_head"), pr=p.get("url"))
            if Path(wt).is_dir():
                main = main_of(wt)
                head = git(["rev-parse", "HEAD"], wt).stdout.strip()
                branch = git(["symbolic-ref", "--short", "-q", "HEAD"], wt).stdout.strip()
                r.update(main=main or r.get("main"), head=head or r.get("head"),
                         branch=branch or r.get("branch") or None, detached=not branch)
            r.setdefault("branch", p.get("branch"))
            r["made"] = made_by_flow(wt, r.get("main"))
            out.append(r)
        return out

    @contextlib.contextmanager
    def alone(self):
        """The card's worktrees held while it looks who else uses them and removes them, so two cards that share one and
        end together do that one after the other: the last one sees the first has let go. The folder itself is the lock
        (the nearest one above it when it is gone); several are taken in one order, so no two cards wait on each other."""
        if self.held:
            yield
            return
        folders = {}
        try:
            for r in self.rec["repos"]:
                where, fd = Path(r["worktree"]), None
                while fd is None:
                    try:
                        fd = os.open(str(where), os.O_RDONLY)
                    except (FileNotFoundError, NotADirectoryError):
                        where = where.parent
                st = os.fstat(fd)
                if folders.setdefault((st.st_dev, st.st_ino), fd) != fd:
                    os.close(fd)
            for _, fd in sorted(folders.items()):
                fcntl.flock(fd, fcntl.LOCK_EX)
            self.held = True
            yield
        finally:
            self.held = False
            for fd in folders.values():
                os.close(fd)

    def used(self, state, step):
        return in_use(self.d, state, [r["worktree"] for r in self.rec["repos"]], step)

    # -- 1: the record, and the status the app shows once the worktree is gone
    def step_record(self, state):
        own = next((r for r in self.rec["repos"] if r.get("primary")), None)
        wt = own and own.get("worktree")
        if not wt or not Path(wt).is_dir():
            return
        try:
            r = subprocess.run(self.flow_cmd + ["record", "--save"], cwd=wt, env=self.env, capture_output=True,
                               text=True, timeout=600, stdin=subprocess.DEVNULL)
            self.rec["record"] = "kept" if r.returncode == 0 else "not kept: %s" % (
                (r.stderr or r.stdout).strip().splitlines() or ["flow record failed"])[-1][:300]
        except (OSError, subprocess.TimeoutExpired) as e:
            self.rec["record"] = "not kept: %s" % e
        try:
            r = subprocess.run(self.flow_cmd + ["status", "--json"], cwd=wt, env=self.env, capture_output=True,
                               text=True, timeout=300, stdin=subprocess.DEVNULL)
            status = json.loads(r.stdout) if r.returncode == 0 else None
        except (OSError, ValueError, subprocess.TimeoutExpired):
            status = None
        if isinstance(status, dict) and status.get("task"):
            import flowmulti
            try:
                status["repos"] = flowmulti.repos(self.d, state, pr=status.get("pr"), lookup=False)
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
            write_json(self.d / SNAPSHOT, status)

    # -- 2: the app's slot, in each repository with a stack
    def step_app(self, state):
        done = {a.get("worktree") for a in self.rec.get("app") or []}
        with self.alone():
            used = self.used(state, "app")
            for r in self.rec["repos"]:
                main = r.get("main")
                if not main or not Path(main).is_dir():
                    continue
                # The worktree's slot, unless another card uses it (a slot is held by its worktree, so they share it),
                # then each slot one of the card's base checkouts holds (the Before pass's old app, lib/flowbefore.py):
                # their data is the card's, and a holder line left behind would name a folder that is about to go.
                own = [] if os.path.realpath(r["worktree"]) in used else [r["worktree"]]
                for holder in own + self.checkout_holders(main):
                    if holder not in done and self.teardown(r, main, holder) is not None:
                        done.add(holder)
        # What Let Flow set it up started outside the slot (lib/flowunblock.py): its containers and clusters, by the
        # card's label and name. Best effort; a run that stops halfway removes the rest on its next go.
        if (self.d / "unblock").is_dir():
            import flowunblock
            gone = flowunblock.cleanup(self.d.name)
            if gone["containers"] or gone["clusters"]:
                self.rec["unblock"] = gone
                self.save()
        # What a test pass started itself (named `flow-test-<card>-…`, hooks/guard.py) and a pass cut short left.
        if ((state or {}).get("stages") or {}).get("test"):
            import flowunblock
            left = flowunblock.remove_named(flowunblock.test_prefix(self.d.name))
            if left:
                self.rec["test_containers"] = left
                self.save()

    def checkout_holders(self, main):
        """The holders of the slots the card's base checkouts hold in this repository's stack (`flow stack ls
        --holders --json`, which reads the holder file without Docker), there or gone."""
        import flowbefore
        try:
            r = subprocess.run(self.stack_cmd("ls", "--holders", "--json"), cwd=main, env=self.env,
                               capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
            slots = json.loads(r.stdout).get("slots") if r.returncode == 0 else []
        except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
            slots = []
        return [x["worktree"] for x in flowbefore.card_slots(slots or [], None, self.d)["old"]]

    def teardown(self, r, main, holder):
        """Gives back the slot `holder` holds (`flow stack teardown`); its item, or None when the repository has no
        stack."""
        # `flow stack teardown` removes what the slot made, by exact name, resuming from its own plan after a
        # crash; its progress lines go out as they come, its result is the last line.
        errs = tempfile.TemporaryFile(mode="w+")
        try:
            p = subprocess.Popen(self.stack_cmd("teardown", "--holder", holder, "--json"), cwd=main,
                                 env=self.env, stdout=subprocess.PIPE, stderr=errs, text=True,
                                 stdin=subprocess.DEVNULL)
        except OSError as e:
            raise DoneError("could not give back the app's slot in %s: %s" % (r.get("name"), e))
        last = ""
        for line in p.stdout:
            line = line.strip()
            if not line:
                continue
            last = line
            try:
                said = json.loads(line)
            except ValueError:
                continue
            # The stack's own steps count inside "Removing the stack" (3 of 5 containers), not as a second
            # command in the stream.
            if isinstance(said, dict) and said.get("event") == "progress":
                count = said.get("count") or {}
                if self.progress and count.get("of"):
                    self.progress.count(count.get("done") or 0, count["of"], count.get("unit") or "")
                if self.progress and said.get("label"):
                    self.progress.output()
        p.wait()
        errs.seek(0)
        err = errs.read()
        errs.close()
        said = (err or last).strip()
        if p.returncode != 0:
            if "no stack profile" in said:
                return None
            raise DoneError("could not give back the app's slot in %s: %s" % (
                r.get("name"), (said.splitlines() or ["flow stack teardown failed"])[-1][:300]))
        try:
            got = json.loads(last)
        except ValueError:
            got = {}
        if not isinstance(got, dict) or got.get("event") == "progress":
            got = {}
        item = {"worktree": holder, "stack": got.get("stack"), "slot": got.get("slot"),
                "volumes": got.get("volumes") or [], "freed": got.get("freed") or 0}
        self.rec.setdefault("app", []).append(item)
        if item["slot"]:
            self.rec.setdefault("browser", []).append({"stack": item["stack"], "slot": item["slot"],
                                                       "cleared": None})
        self.save()
        return item

    # -- 3: test-run leftovers in the task folder
    def step_scratch(self, state):
        files, freed = 0, 0

        def drop(path):
            nonlocal files, freed
            size = folder_bytes(path)
            try:
                if path.is_dir() and not path.is_symlink():
                    shutil.rmtree(str(path))
                else:
                    path.unlink()
            except OSError:
                return
            files += 1
            freed += size
        for name in SCRATCH_DIRS:
            if (self.d / name).is_dir():
                drop(self.d / name)
        for name in SCRATCH_FILES:
            if (self.d / name).exists():
                drop(self.d / name)
        forget_logins(self.d)
        # The card's other chats go with its work (lib/flowchats.py); their transcripts stay in conversations/, as
        # the main chat's do, and the status the app shows from now on lists none.
        for name in (CHATS, CHATS_LOCK):
            if (self.d / name).exists():
                drop(self.d / name)
        snapshot = read_json(self.d / SNAPSHOT)
        if isinstance(snapshot, dict) and snapshot.get("chats"):
            write_json(self.d / SNAPSHOT, dict(snapshot, chats=[]))
        for path in self.d.rglob("*"):
            if not path.is_file():
                continue
            if path.suffix == ".zip" and "trace" in path.name.lower():
                drop(path)
            elif path.suffix in (".tmp",):
                drop(path)
        # Of an earlier run's evidence (lib/flowearlier.py), the recordings go too; its pictures stay, as the card's do.
        for path in sorted((self.d / flowearlier.FOLDER).glob("*/video-*")):
            drop(path)
        videos = self.d / "test-videos"
        if videos.is_dir():
            for video in sorted(videos.iterdir()):
                if video.suffix not in VIDEO or not video.is_file():
                    continue
                still = video.with_suffix(".jpg")
                if not still.is_file():
                    poster(video)
                if still.is_file():
                    drop(video)
        self.rec["scratch"] = {"files": files, "freed": freed}

    # -- 4: the worktrees and their branches
    def step_worktrees(self, state):
        # The base branch's checkouts `flow rec --base` ran in (lib/flowcast.py): Flow's own, with nothing of the
        # person's in them, so they always go, from their repository's worktree list too.
        import flowcast
        flowcast.drop_base_checkouts(self.d)
        with self.alone():
            used = self.used(state, "worktrees")
            for r in self.rec["repos"]:
                self.remove_worktree(r, used.get(os.path.realpath(r["worktree"])))
                self.save()
            # Forgotten only with the step over (run saves both at once): one cut short here still knows what
            # "Delete anyway" left out.
            for r in self.rec["repos"]:
                if os.path.realpath(r["worktree"]) not in used:
                    r.pop("used_by", None)

    def remove_worktree(self, r, user):
        """Removes one repository's worktree and its local branch, or says why they stay (`kept_why`). `user`: the title
        of another card that still uses it."""
        # "Delete anyway" was said to the work the card named: never to a worktree it left out as another card's.
        force = self.rec.get("force") and not r.get("used_by")
        if r.get("worktree_state") in ("removed", "gone") and not (r.get("branch") and not r.get("branch_deleted")
                                                                   and r.get("made")):
            return
        wt, main = r["worktree"], r.get("main")
        if not r.get("made"):
            r.update(worktree_state="kept", kept_why="Flow didn't make it, so it stays")
            return
        if user:
            r.update(worktree_state="kept", kept_why="another card still uses it: %s" % user, used_by=user)
            return
        if not main or not Path(main).is_dir():
            r.update(worktree_state="kept", kept_why="its repository's main checkout is gone")
            return
        here = Path(wt).is_dir()
        dirty, unpushed = repo_pending(r)
        if (dirty or unpushed) and not force:
            r.update(worktree_state="kept", kept_why=kept_words(dirty, unpushed), dirty=dirty, unpushed=unpushed)
            return
        if here:
            size = folder_bytes(wt)
            g = git(["worktree", "remove"] + (["--force", "--force"] if force or dirty else []) + [wt], main,
                    timeout=600)
            if g.returncode != 0 and Path(wt).is_dir():
                raise DoneError("git worktree remove %s failed: %s" % (wt, (g.stderr or g.stdout).strip()[-300:]))
            r.update(worktree_state="removed", freed=(r.get("freed") or 0) + size, kept_why=None)
        else:
            r.update(worktree_state=r.get("worktree_state") if r.get("worktree_state") == "removed" else "gone",
                     kept_why=None)
        branch = r.get("branch")
        if branch and git(["rev-parse", "--verify", "-q", "refs/heads/%s" % branch], main).returncode == 0:
            if git(["branch", "-D", branch], main).returncode == 0:
                r["branch_deleted"] = True
        elif branch:
            r["branch_deleted"] = r.get("branch_deleted") or False


def poster(video):
    """A still beside a video (`<name>.jpg`), as bin/flow's video_poster makes one; nothing when ffmpeg can't."""
    try:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-vf",
                        "thumbnail=100,scale='min(640,iw)':-2", "-frames:v", "1", str(video.with_suffix(".jpg"))],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=300)
    except (subprocess.SubprocessError, OSError):
        pass


# ------------------------------------------------------------------------------------------------ reopening

def reopen(task_dir):
    """Takes a card out of Done: done.json is kept aside (.done-reopened.json, with the PR state at the time, so the
    service does not clean it up again for the same merge or close). A merged card stays done: its work is in the
    base branch, and a follow-up is a new card. Answers {reopened, restore: [worktrees to make again]}."""
    d = Path(task_dir)
    rec = load(d)
    if not isinstance(rec, dict):
        return {"reopened": False, "restore": []}
    state = read_json(d / "state.json", {}) or {}
    if prs_closed(card_prs(d, state)) == "merged":
        raise DoneError("its PR is merged, so the work is in the base branch; start a new card for more", "merged")
    with open(str(d / LOCK), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise DoneError("this card's cleanup is running; reopen it when it is done", "busy")
        rec = dict(rec, reopened=now(), pr_state_at_reopen=prs_closed(card_prs(d, state)))
        write_json(d / REOPENED, rec)
        (d / FILE).unlink()
    emit(d, "done", status="reopened")
    return {"reopened": True, "restore": [r["worktree"] for r in as_now(rec.get("repos")) if not Path(r["worktree"]).is_dir()
                                          and r.get("worktree_state") in ("removed", "gone")]}


def needs_restore(task_dir):
    """Whether a reopened card still waits for its worktrees (they come back when work starts on it)."""
    rec = read_json(Path(task_dir) / REOPENED)
    return isinstance(rec, dict) and any(not Path(r.get("worktree") or "").is_dir() and r.get("made")
                                         for r in rec.get("repos") or [])


def restore(task_dir):
    """Makes a reopened card's worktrees again, each on its branch at the commit it was at (fetched from the remote
    when the local copy is gone: the branch, else GitHub's pull/<n>/head). Answers the worktrees made."""
    d = Path(task_dir)
    rec = read_json(d / REOPENED)
    made = []
    for r in (rec or {}).get("repos") or []:
        wt, main, head, branch = r.get("worktree"), r.get("main"), r.get("head"), r.get("branch")
        if not wt or Path(wt).is_dir() or not r.get("made") or not main or not Path(main).is_dir() or not head:
            continue
        if git(["cat-file", "-e", "%s^{commit}" % head], main).returncode != 0:
            number = re.search(r"/pull/(\d+)", r.get("pr") or "")
            for ref in ([branch] if branch else []) + (["pull/%s/head" % number.group(1)] if number else []):
                if git(["fetch", "--quiet", "origin", ref], main, timeout=600).returncode == 0 and \
                        git(["cat-file", "-e", "%s^{commit}" % head], main).returncode == 0:
                    break
            else:
                raise DoneError("could not get %s back: commit %s is not here or on the remote" % (wt, head[:12]),
                                "lost")
        has_branch = branch and git(["rev-parse", "--verify", "-q", "refs/heads/%s" % branch], main).returncode == 0
        if r.get("detached") or not branch:
            args = ["worktree", "add", "--quiet", "--detach", wt, head]
        elif has_branch:
            args = ["worktree", "add", "--quiet", wt, branch]
        else:
            args = ["worktree", "add", "--quiet", "-b", branch, wt, head]
        g = git(args, main, timeout=600)
        if g.returncode != 0:
            raise DoneError("git worktree add %s failed: %s" % (wt, (g.stderr or g.stdout).strip()[-300:]))
        made.append(wt)
    if made:
        emit(d, "done", status="restored", worktrees=made)
    return made


def auto_due(task_dir, state):
    """The PR state a refresh should clean the card up for by itself, or None. "merged": every PR the card has is
    merged, and none of its repositories holds work with no PR yet. One closed without merging is the person's to
    end (Mark done), whatever became of the others: its work landed nowhere, and stopping what runs on the card and
    removing its worktree cannot be taken back, where one click can always follow. So "closed" only for a cleanup that
    was started and cut short (a crash, a closed laptop).

    A finished one is due again, for what ended it then, once no other card uses a worktree it kept for one (let_go).

    None too when a cleanup has finished or runs, when one failed (the card says why; the person tries again), unless
    it failed on work that would not stop and that is gone now, and when the card was reopened since for this same
    state."""
    d = Path(task_dir)
    rec = load(d)
    if let_go(d, state, rec):
        return rec.get("why") or "marked"
    prs = card_prs(d, state)
    closed = prs_closed(prs)
    if not closed:
        return None
    begun = isinstance(rec, dict)
    if begun and (rec.get("finished") or alive(rec.get("pid"))):
        return None
    again = read_json(d / REOPENED)
    if isinstance(again, dict) and again.get("pr_state_at_reopen") == closed:
        return None
    if begun and rec.get("error") and (not rec.get("still") or any(alive(p) for p in rec["still"])):
        return None
    if not begun and (closed != "merged" or no_pr_yet(prs, state, d)):
        return None
    return closed


def ended_ns(task_dir):
    """When the card's work was last ended by a cleanup (time_ns), or None: a request made before it is not carried
    out after it (lib/flowowner.py)."""
    rec = load(task_dir)
    return rec.get("ended_ns") if isinstance(rec, dict) else None


# ------------------------------------------------------------------------------------------------ deleting a card

# `flow delete` (design.md section 23): the card goes from this machine, whatever stage it is at. What it ran is
# stopped first, as for a cleanup (card_ended), then its app's slot is given back and its worktrees and local branches
# are removed as the cleanup removes them (only the ones Flow made), its record leaves the repository's store, and its
# task folder goes, with its chats. Nothing is asked of GitHub: its PR, and its branch there, stay as they are. Work not
# committed or not pushed is never lost without `force`, and what another card still uses (in_use) stays with it.
DELETE_STEPS = [("app", "Removing the stack", 40), ("worktrees", "Removing the worktree", 10),
                ("card", "Removing the card", 2)]
# The other task folders Flow keeps for the same card: a review's later rounds and the change's address and fixes tasks.
SIBLING_KINDS = ("review", "address", "fixes")


def siblings(task_dir, state):
    """The other task folders of this card, beside it in the work folder: a review's later rounds
    (`review-<branch>-since-<sha>`), and the `flow address` and fixes tasks of a change, each of the same kind or one of
    SIBLING_KINDS, on the same worktree and branch. They go with it, or the card would come back as one of them."""
    d = Path(task_dir)
    wt, branch = state.get("worktree"), state.get("branch")
    if not wt or not branch:
        return []
    out = []
    for f in sorted(d.parent.glob("*/state.json")):
        if f.parent == d:
            continue
        other = read_json(f)
        if isinstance(other, dict) and other.get("worktree") == wt and other.get("branch") == branch \
                and (other.get("kind") or "build") in SIBLING_KINDS:
            out.append(f.parent)
    return out


def delete_repos(task_dir, state):
    """The card's repositories as the cleanup works through them (Cleanup.repos), with what an earlier cleanup or a
    reopen learned about a worktree that is gone, each with the title of another card that still uses its worktree
    (`used_by`) or None."""
    d = Path(task_dir)
    before = [r for rec in (load(d), read_json(d / REOPENED)) if isinstance(rec, dict) for r in rec.get("repos") or []]
    repos = Cleanup(d, [], None).repos(state, card_prs(d, state), before)
    used = in_use(d, state, [r["worktree"] for r in repos], "worktrees")
    for r in repos:
        r["used_by"] = used.get(os.path.realpath(r["worktree"])) if r["made"] else None
    return repos


def pending_words(repos):
    """Work deleting would lose, in one line ("2 commits not pushed", or per repository when there are several), or
    None. Only a worktree that goes counts: one Flow didn't make, or another card uses, stays."""
    many = len(repos) > 1
    parts = []
    for r in repos:
        if not r.get("made") or r.get("used_by"):
            continue
        words = kept_words(*repo_pending(r))
        if words:
            parts.append("%s: %s" % (r.get("name"), words) if many else words)
    return "; ".join(parts) or None


def delete_check(task_dir):
    """What deleting the card removes, for its confirm: {task, kind, repos: [{name, worktree, branch, made, used_by
    (the title of another card that still uses it, so it stays), here, dirty, unpushed}], pending (pending_words),
    kept: [the worktrees Flow didn't make, which stay], prs: [its PRs still open on GitHub, which stay open], also:
    [the other task folders that go with it]}."""
    d = Path(task_dir)
    state = read_json(d / "state.json")
    if not isinstance(state, dict):
        raise DoneError("there is no task in %s" % d, "no_task")
    repos = delete_repos(d, state)
    rows = []
    for r in repos:
        dirty, unpushed = repo_pending(r) if r.get("made") else (0, 0)
        rows.append({"name": r.get("name"), "worktree": r.get("worktree"), "branch": r.get("branch"),
                     "made": bool(r.get("made")), "used_by": r.get("used_by"),
                     "here": bool(r.get("worktree") and Path(r["worktree"]).is_dir()),
                     "dirty": dirty, "unpushed": unpushed})
    return {"task": d.name, "kind": state.get("kind") or "build", "repos": rows, "pending": pending_words(repos),
            "kept": [r["worktree"] for r in rows if r["here"] and not r["made"]],
            "prs": [p["url"] for p in card_prs(d, state) if p.get("url") and p.get("state") in ("open", "draft", None)],
            "also": [s.name for s in siblings(d, state)]}


def delete(task_dir, flow_cmd, stack_cmd, force=False, put=lambda line: None, stores=(), env=None, ended=card_ended):
    """Deletes the card from this machine (see DELETE_STEPS above), once its cleanup, when one runs, and what runs on it
    have ended (`ended`). Refused, with nothing stopped, without `force` when a worktree Flow made has work not committed
    or not pushed ("unpushed", looked at again once the work has ended). Nothing is removed until the stack is given
    back, so a failure there leaves the card as it was. Answers {deleted, also, removed: [worktrees], kept: [why a
    worktree stays], browser: [{stack, slot}] (the browser profiles the app still has to clear), records: [stores it
    left], freed}."""
    d = Path(task_dir)
    state = read_json(d / "state.json")
    if not isinstance(state, dict):
        raise DoneError("there is no task in %s" % d, "no_task")
    with open(str(d / LOCK), "w") as lock:
        c = Cleanup(d, flow_cmd, stack_cmd, put, env=env)
        c.follow(lock)
        if not (d / "state.json").is_file():
            raise DoneError("there is no task in %s" % d, "no_task")  # deleted meanwhile

        def refuse_loss():
            pending = None if force else pending_words(delete_repos(d, state))
            if pending:
                raise DoneError("its worktree has %s; delete it anyway to lose that work" % pending, "unpushed")

        refuse_loss()
        c.save = lambda: None  # nothing is written to a folder about to go: a delete that fails leaves no done.json
        with ended(d, c.stopping):
            # Looked at again now that its work has ended: that may have committed something since.
            refuse_loss()
            state = read_json(d / "state.json") or state
            c.rec = {"repos": delete_repos(d, state), "force": True, "app": [], "browser": []}
            c.repo = next((Path(r["main"]).name for r in c.rec["repos"] if r.get("primary") and r.get("main")), None)
            c.progress = flowprogress.Progress("delete", DELETE_STEPS, emit=c.emit_progress, repo=c.repo)
            # Until its folder is gone: another card that shares a worktree and ends now finds it either here or gone.
            with c.alone():
                try:
                    c.step_app(state)
                    c.progress.step(2)
                    c.step_worktrees(state)
                    c.progress.step(3)
                except Exception as e:  # the card stays, saying why; deleting again picks up what is left
                    c.progress.end("failed")
                    if c.progress.n == 1:
                        # A card holding no slot never gets here (teardown reads only the slot list then); one that does
                        # needs Docker to remove its containers and volumes.
                        raise DoneError("Flow couldn't remove its app's stack (%s). Start Docker, then delete again."
                                        % str(e).rstrip("."), "stack")
                    raise DoneError("%s: %s" % (DELETE_STEPS[c.progress.n - 1][1], e), "failed")
                also = siblings(d, state)
                records = []
                import flowrecord
                for name in [d.name] + [s.name for s in also]:
                    for store in stores:
                        if flowrecord.forget_card(store, name):
                            records.append(str(store))
                for folder in also + [d]:
                    shutil.rmtree(str(folder), ignore_errors=True)
            c.progress.end("done")
    repos = c.rec["repos"]
    return {"deleted": d.name, "also": [s.name for s in also],
            "removed": [r["worktree"] for r in repos if r.get("worktree_state") == "removed"],
            "kept": ["%s: %s" % (r["worktree"], r.get("kept_why")) for r in repos if r.get("worktree_state") == "kept"],
            "browser": [{"stack": b["stack"], "slot": b["slot"]} for b in c.rec.get("browser") or []],
            "records": records, "freed": sum(r.get("freed") or 0 for r in repos) +
            sum(a.get("freed") or 0 for a in c.rec.get("app") or [])}
