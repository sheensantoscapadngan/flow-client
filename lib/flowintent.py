"""Intents: one queue for every request of the person's that has to wait (design.md section 43).

Every action the person takes on a card is an intent {id, kind, args}. Its kind (KINDS) says what it needs:
  records only   written at once (a decision, a mark, a title): never waits, never refused for anything running
  resources      the resources it wants (lib/flowres.py), started at once when they are free, else saved and started
                 by itself once they are, the person's before Flow's own, first come first served
A saved intent is the person's own request, run once: when its resource frees it runs; when it is no longer needed by
then (the test no longer waits on them, the fix was already made) it is said once and dropped (not_needed); when it
fails it stays failed until the person retries. Nothing here retries or re-runs by itself.

Each kind is carried out by the route the app called before intents (`route`: method and path, with `{card}` and
the args' own fields in it, and the args as its body), so an intent and the older route do exactly the same thing.

The queue is the card's `intents.json`, written under `.intents.lock`; the service's owner (lib/flowowner.py) keeps
it. Standard library only."""
import contextlib
import fcntl
import json
import os
import re
import tempfile
import time
import uuid
from pathlib import Path

FILE = "intents.json"
LOCK = ".intents.lock"
STATES = ("saved", "starting", "running", "done", "failed", "cancelled", "not_needed")
OPEN = ("saved", "starting", "running")
# How many finished intents a card keeps (newest), for an answer to a repeated id and the app's reconciliation.
KEEP_DONE = 50
# The most intents that may wait on one card at once.
MAX_SAVED = 100
ID = re.compile(r"^[A-Za-z0-9._:-]{1,80}$")
SCENARIO = re.compile(r"^[A-Z]{1,3}\d{1,4}$")

# What a test pass holds: stable code, the card's app, a tab of the shared browser, the stack profile to read.
TEST = {"code": "read", "app": "drive", "browser": "tab", "profile": "read"}
# What the command behind each Next-panel action holds as it starts (bin/flow: its first `hold`); its later steps take
# what they use as they go. One that holds nothing at first ({}) starts at once and waits inside, said once.
CODE_WRITE = {"code": "write"}
# One of the machine's turns (lib/flowres.py `turn`, design.md section 55): a build, a review and a round each hold one
# from start to end, so one asked for while the machine works on as many cards as it does at a time is saved, with its
# place in line, and started by itself when a turn frees.
TURN = {"turn": "x"}
ACTION_WANTS = {"approve": {"conversation:plan": "turn"}, "run": dict({"conversation:build": "turn"}, **TURN),
                "test": TEST,
                "finish": {"conversation:build": "turn"}, "next": {}, "pr": {"conversation:pr": "turn"},
                "pr-now": {"conversation:pr": "turn"},
                "review": dict(CODE_WRITE, **dict({"conversation:review": "turn"}, **TURN)),
                # Run their code is first a record of the person's say, kept at once whatever runs: a review or
                # round under way then runs the pass itself (bin/flow allow_code), so it never waits behind one.
                "run-code": {},
                "followup": dict({"walkthrough": "x", "conversation:review": "turn"}, **TURN),
                "draft-comments": {"conversation:comments": "turn"}, "post-comments": {"conversation:comments": "turn"},
                "doc": {"walkthrough": "x"}, "merge-check": {"merge-check": "x"},
                "update-base": CODE_WRITE, "update-base-push": dict(CODE_WRITE, post="x"),
                "update-base-undo": CODE_WRITE, "update-base-accept": CODE_WRITE,
                "reopen-plan": {"conversation:plan": "turn"},
                "keep-plan": {"conversation:plan": "turn"}, "revise-plan": {"conversation:plan": "turn"},
                "change-match": {}, "change-undo": CODE_WRITE, "change-here": {}, "change-new-card": {}}


def action_wants(action):
    """What the command behind a Next-panel action holds as it starts."""
    return dict(ACTION_WANTS.get(action) or {})


class Kind:
    """One kind of intent. `route` is (method, path) of the route that carries it out; `wants(args)` what it holds
    (None: records only); `path_args` the args that go into the path, not the body; `target(args)` what makes two
    of its intents the same request (merged, not queued twice); `revalidate(api, name, args)` a reason code when it
    is no longer needed; `card` False for the machine's own actions; `held(api, name, args, intent, items)` what it
    waits for besides its resources (Held), or None."""

    def __init__(self, name, route, wants=None, path_args=(), target=None, merge=None, revalidate=None,
                 card=True, check=None, body=None, run=None, slow=False, held=None, secret=()):
        self.name = name
        # The args only the person's click carries (a key, a login): dropped once it is carried out (save).
        self.secret = tuple(secret)
        self._held = held
        # The Api method that carries it out instead of its route ((name, args) -> result), and whether that takes
        # long enough (a post to GitHub) to be called in the background.
        self.run = run
        self.slow = slow
        self.route = route
        self._wants = wants
        self.path_args = tuple(path_args)
        self._target = target
        self._merge = merge
        self._revalidate = revalidate
        self.card = card
        self._check = check
        self._body = body

    @property
    def records_only(self):
        return self._wants is None

    def wants(self, args):
        w = self._wants(args) if callable(self._wants) else self._wants
        return dict(w or {})

    def check(self, args):
        args = dict(args or {}) if isinstance(args, dict) else {}
        for k in self.path_args:
            v = args.get(k)
            if not isinstance(v, (str, int)) or not str(v) or "/" in str(v):
                raise ValueError("%s needs %s" % (self.name, k))
        if self._check:
            self._check(args)
        return args

    def target(self, args):
        return self._target(args) if self._target else None

    def merge(self, saved_args, args):
        """The args of a saved intent of this kind with a new one merged in, or None when they stay apart."""
        return self._merge(saved_args, args) if self._merge else None

    def revalidate(self, api, name, args):
        return self._revalidate(api, name, args) if self._revalidate else None

    def held(self, api, name, args, intent, items):
        """What it waits for now besides its resources (Held), or None when only they decide."""
        return self._held(api, name, args, intent, items) if self._held else None

    def request(self, card, args):
        """(method, path, body) of the route that carries it out."""
        method, path = self.route
        fields = dict(args, card=card)
        path = path.format(**{k: _quote(v) for k, v in fields.items() if isinstance(v, (str, int))})
        body = self._body(args) if self._body else {k: v for k, v in args.items() if k not in self.path_args}
        return method, path, body


def _quote(v):
    from urllib.parse import quote
    return quote(str(v), safe="")


# ------------------------------------------------------------------------------------------- the kinds

def _scenarios(args):
    ids = args.get("scenarios")
    if ids is None:
        return None
    if not isinstance(ids, list) or not ids or len(ids) > MAX_SAVED or not all(
            isinstance(i, str) and SCENARIO.match(i) for i in ids):
        raise ValueError("scenarios is a list of scenario ids, such as [\"T3\", \"H1\"]")
    return ids


def _check_scenarios(args):
    _scenarios(args)


def _merge_retest(saved, new):
    """Test again merges into the waiting one: the union of the scenarios; Test everything again takes in the rest."""
    a, b = saved.get("scenarios"), new.get("scenarios")
    if a is None or b is None:
        return dict(saved, scenarios=None)
    return dict(saved, scenarios=list(dict.fromkeys(list(a) + list(b))))


def _merge_show(saved, new):
    return dict(saved, show=list(dict.fromkeys(list(saved.get("show") or []) + list(new.get("show") or []))))


def _merge_replies(saved, new):
    """Replies post per item, several at once: a Post while one waits joins it, the union of the replies by thread
    (the later text wins), pushing first when either asked to."""
    by_key = {}
    for r in list(saved.get("replies") or []) + list(new.get("replies") or []):
        if isinstance(r, dict) and r.get("key"):
            by_key[r["key"]] = r
    out = dict(saved, **new)
    out["replies"] = list(by_key.values())
    if saved.get("push") or new.get("push"):
        out["push"] = True
    return out


def _check_edits(args):
    edits = args.get("edits")
    if not isinstance(edits, list) or not edits or len(edits) > MAX_SAVED or \
            not all(isinstance(e, str) and e.strip() for e in edits):
        raise ValueError("edits is a list of what to change, each as text")


def _merge_edits(saved, new):
    """Edits asked for in one chat while the code is taken wait as one request, made in one turn."""
    return dict(saved, edits=list(dict.fromkeys(saved["edits"] + new["edits"])))


def _not_waiting(api, name, args):
    """A step the person was asked for that no longer waits on them (a pass since ran it, or it was marked)."""
    try:
        return api.step_moot(name, args.get("case") or args.get("scenario"))
    except Exception:  # noqa: BLE001 - a report being written is read as still waiting
        return None


def _posted_already(api, name, args):
    try:
        return api.replies_moot(name, args)
    except Exception:  # noqa: BLE001 - what was posted not readable now: the post goes ahead and says itself
        return None


def _pr_open(api, name, args):
    try:
        if api.pr_is_open(name):
            return "not_needed.pr_open", {}
    except Exception:  # noqa: BLE001
        return None
    return None


class Held:
    """What a request waits for that is not one of its resources: `waits` ({res, behind, what}, as a resource wait
    says it) while it waits; `first` (kind, args), a request of the person's to start before it, the step its click
    does first (an owed check before a post); `fail` a reason code when it can no longer go."""

    def __init__(self, waits=None, first=None, fail=None):
        self.waits = waits
        self.first = first
        self.fail = fail


# The requests that check the edits (Done discussing, on the discussion or on a chat).
CHECKS = ("check.edits", "chat.card_done")


def _post_held(api, name, args, intent, items):
    """What a Post of replies waits for besides GitHub (bin/flow post_wait): an edit to the code in progress, a check
    of the fixes or Flow's round on the comments running, a fix the replies describe not made yet; never a chat turn
    that only answers, nor a test pass. Edits owed their check: the check is started first (the one Done discussing
    runs), and the post goes once it settled them; if it ended and they are still owed, the post fails, said where
    it was clicked."""
    try:
        w = api.post_waits(name, args)
    except Exception:  # noqa: BLE001 - not readable now: the post's own command checks again, and waits there
        return None
    if not w:
        return None
    code = w.get("code")
    if code == "wait.entry":
        return Held(waits={"res": "entry", "behind": w.get("behind"), "what": w.get("what") or {}})
    if code == "wait.fixes":
        return Held(waits={"res": "fixes", "behind": None, "what": None, "n": w.get("n")})
    if code != "wait.check":
        return None
    waits = {"res": "check", "behind": None, "what": {"code": "running.fixes.check"}}
    if any(i.get("kind") in CHECKS and i.get("state") in OPEN for i in items):
        return Held(waits=waits)
    if intent.get("checked"):
        return Held(fail="failed.check_unsettled")
    return Held(waits=waits, first=("check.edits", {}))


def _running_now(api, name, commands):
    """The first entry on the card holding something for one of `commands` (`flow comments` drafting), or None."""
    import flowres
    try:
        folder = api.task_dir(name)
    except Exception:  # noqa: BLE001 - a card being deleted: nothing runs on it
        return None
    return next((h for h in flowres.holders(folder, waiting=False) if flowres.command_of(h) in commands), None)


def _behind(h):
    return Held(waits={"res": "entry", "behind": h.get("id"), "what": h.get("what") or {}})


def _together_held(api, name, args, intent, items):
    """Comment on all clear defects (`together`: the decisions' ids) posts their comments as one review once every
    one is drafted (shared/review.ts togetherReady): it waits while Flow drafts them (another `flow comments`; nothing
    else on the PR holds it), or while one is still to draft or to draft again, read from the card's status as its
    owner built it since the click (Owner.due_view: built after the decisions the click made, and since what runs
    last changed)."""
    ids = args.get("together")
    if not ids:
        return None
    h = _running_now(api, name, ("comments",))
    if h:
        return _behind(h)
    s = api.owner.due_view(name, since=(intent.get("created_ns") or 0) / 1e9)
    if s is None:
        return Held(waits={"res": "entry", "behind": None, "what": {"code": "running.comments"}})
    comments = s.get("comments") or {}
    stale = {i for d in comments.get("drafts") or [] if isinstance(d, dict) and d.get("stale") and not d.get("posted")
             for i in d.get("ids") or []}
    # One not decided yet (the click's decisions on their way, or one undone since) is waited for; one decided
    # otherwise since (dropped) leaves the set.
    decided = {d.get("id") for d in (s.get("triage") or {}).get("decisions") or [] if isinstance(d, dict)}
    if set(ids) - decided or set(ids) & (set(comments.get("to_draft") or []) | stale):
        return Held(waits={"res": "entry", "behind": None, "what": {"code": "running.comments"}})
    return None


def _check_together(args):
    ids = args.get("together")
    if ids is not None and (not isinstance(ids, list) or not ids or len(ids) > MAX_SAVED
                            or not all(isinstance(i, str) and ID.match(i) for i in ids)):
        raise ValueError("together is a list of decision ids")


KINDS = {}


def kind(name, route, **kw):
    KINDS[name] = Kind(name, route, **kw)


# Next-panel starts: `flow <action>` in the card's worktree.
NEXT_ACTIONS = ("approve", "run", "test", "finish", "next", "pr", "pr-now", "review", "draft-comments",
                "post-comments", "followup", "run-code", "doc", "merge-check", "update-base", "update-base-push",
                "update-base-undo", "update-base-accept", "reopen-plan", "keep-plan", "change-match", "change-undo",
                "change-here", "change-new-card", "revise-plan")
for _a in NEXT_ACTIONS:
    kind("start." + _a, ("POST", "/api/tasks/{card}/actions/" + _a),
         wants=(lambda a: lambda args: action_wants(a))(_a), target=(lambda a: lambda args: a)(_a),
         merge=lambda saved, new: saved, revalidate=_pr_open if _a == "pr-now" else None)
# Stop (every entry the person may stop) and taking back a saved intent are the owner's own (lib/flowowner.py).
kind("stop", ("POST", "/api/tasks/{card}/actions/stop"))
kind("intent.cancel", ("DELETE", "/api/tasks/{card}/intents/{intent}"), path_args=("intent",))

# Test again (scenarios, or all of them) and Show it working.
kind("test.again", ("POST", "/api/tasks/{card}/retest"), wants=TEST, target=lambda a: "test", merge=_merge_retest,
     check=_check_scenarios, run="retest_now", revalidate=lambda api, name, a: api.retest_moot(name, a))
kind("test.show", ("POST", "/api/tasks/{card}/actions/test"), wants=TEST, target=lambda a: "show",
     merge=_merge_show, run="show_now")

# Records: written at once.
kind("decide", ("POST", "/api/tasks/{card}/decisions"))
kind("plan.answer", ("POST", "/api/tasks/{card}/plan-review/answers"))
kind("record.decision", ("POST", "/api/decisions"), body=lambda a: a)
kind("record.evidence", ("POST", "/api/evidence"), body=lambda a: a)
# Keep it / Fine as is: a choice made without the person, kept as it is (app/docs/shapes-decisions.md).
kind("decision.keep", ("POST", "/api/decisions/keep"), body=lambda a: a)
kind("address.decide", ("POST", "/api/tasks/{card}/address/threads/{key}"), path_args=("key",))
kind("address.undo", ("POST", "/api/tasks/{card}/address/threads/{key}/undo"), path_args=("key",))
kind("draft.edit", ("PUT", "/api/tasks/{card}/comments/{n}"), path_args=("n",))
kind("finding.picture.drop", ("DELETE", "/api/tasks/{card}/comment-drafts/{point}/pictures/{picture}"),
     path_args=("point", "picture"))
kind("step.mark", ("POST", "/api/tasks/{card}/scenarios/{case}/mark"), path_args=("case",))
kind("step.remember", ("POST", "/api/tasks/{card}/scenarios/{case}/remember"), path_args=("case",))
kind("case.keep", ("POST", "/api/tasks/{card}/scenarios/{case}/keep"), path_args=("case",))
kind("case.remove", ("POST", "/api/tasks/{card}/scenarios/{case}/remove"), path_args=("case",))
kind("chat.new", ("POST", "/api/tasks/{card}/chats"))
kind("chat.rename", ("POST", "/api/tasks/{card}/chats/{chat}/rename"), path_args=("chat",))
kind("chat.close", ("POST", "/api/tasks/{card}/chats/{chat}/close"), path_args=("chat",))
kind("chat.reopen", ("POST", "/api/tasks/{card}/chats/{chat}/reopen"), path_args=("chat",))
kind("chat.stop", ("POST", "/api/tasks/{card}/sessions/{session}/stop"), path_args=("session",))
kind("chat.card_stop", ("POST", "/api/tasks/{card}/chats/{chat}/stop"), path_args=("chat",))
kind("pr.addition", ("POST", "/api/tasks/{card}/pr-additions"))
kind("pr.addition.drop", ("DELETE", "/api/tasks/{card}/pr-additions/{item}"), path_args=("item",))
kind("card.title", ("POST", "/api/tasks/{card}/title"))
# Build next: the card goes first among the ones waiting for a turn on its machine (lib/flowres.py first_in_line).
kind("line.first", ("POST", "/api/tasks/{card}/line/first"))
kind("stop.dismiss", ("POST", "/api/tasks/{card}/stops/{code}/dismiss"), path_args=("code",))
kind("read.mark", ("POST", "/api/tasks/{card}/read"))
kind("try.run", ("POST", "/api/tasks/{card}/try"))
kind("try.stop", ("POST", "/api/tasks/{card}/try/stop"))
kind("replay.stop", ("POST", "/api/tasks/{card}/replay/stop"))
kind("delete", ("POST", "/api/tasks/{card}/delete"))
kind("inbox.hide", ("POST", "/api/reviews/inbox/{owner}/{repo}/{pr}/hide"), path_args=("owner", "repo", "pr"),
     card=False)
kind("inbox.start", ("POST", "/api/reviews/inbox/{owner}/{repo}/{pr}/start"), path_args=("owner", "repo", "pr"),
     card=False)
kind("inbox.cancel", ("DELETE", "/api/reviews/inbox/{owner}/{repo}/{pr}/start"), path_args=("owner", "repo", "pr"),
     card=False)
kind("card.create", ("POST", "/api/cards"), card=False, body=lambda a: a)

# Work that holds resources.
kind("go_ahead", ("POST", "/api/tasks/{card}/threads/{thread}/turn"), path_args=("thread",),
     wants=lambda a: {"conversation:thread-" + str(a.get("thread")).replace(":", "-"): "turn", "app": "restart"},
     target=lambda a: "go_ahead:" + str(a.get("thread")), merge=lambda saved, new: saved,
     revalidate=lambda api, name, a: _not_waiting(api, name, {"case": str(a.get("thread")).split(":", 1)[-1]})
     if str(a.get("thread")).startswith("step:") else None)
kind("step.unblock", ("POST", "/api/tasks/{card}/scenarios/{case}/unblock"), path_args=("case",), wants=TEST,
     target=lambda a: "unblock:" + str(a.get("case")), merge=lambda saved, new: new, revalidate=_not_waiting,
     secret=("value",))
kind("fix.make", ("POST", "/api/tasks/{card}/fix"), wants={"code": "write", "conversation:discuss": "turn"},
     target=lambda a: "fix", merge=lambda saved, new: dict(saved, keys=list(dict.fromkeys(
         list(saved.get("keys") or ([saved["key"]] if saved.get("key") else [])) +
         list(new.get("keys") or ([new["key"]] if new.get("key") else []))))))
kind("post.replies", ("POST", "/api/tasks/{card}/address/post"), wants={"post": "x"}, target=lambda a: "replies",
     merge=_merge_replies, slow=True, revalidate=_posted_already, held=_post_held)
# Comment on all clear defects (`together`: the decisions' ids) is saved at the click and goes up once they are all
# drafted (_together_held); each comment's own Post (`drafts`) goes at once.
kind("post.comments", ("POST", "/api/tasks/{card}/comments/post"), wants={"post": "x"},
     target=lambda a: "together" if a.get("together") else "comments", merge=lambda saved, new: new, slow=True,
     check=_check_together, held=_together_held)
kind("address.redraft", ("POST", "/api/tasks/{card}/address/threads/{key}/redraft"), path_args=("key",),
     wants={"conversation:address-prepare": "turn"}, target=lambda a: "redraft:" + str(a.get("key")),
     merge=lambda saved, new: new, slow=True)
# Push back: the person disagrees with the reviewer; the reply is drafted in their words and their reason checked.
kind("address.push_back", ("POST", "/api/tasks/{card}/address/threads/{key}/push-back"), path_args=("key",),
     wants={"conversation:address-prepare": "turn"}, target=lambda a: "push_back:" + str(a.get("key")),
     merge=lambda saved, new: new, slow=True)
kind("check.edits", ("POST", "/api/tasks/{card}/sessions/discuss/done"), wants={"code": "read"},
     target=lambda a: "check", merge=lambda saved, new: saved)
kind("chat.send", ("POST", "/api/tasks/{card}/sessions/{session}/turn"), path_args=("session",),
     wants=lambda a: {"conversation:" + str(a.get("session")): "turn"})
kind("chat.card_send", ("POST", "/api/tasks/{card}/chats/{chat}/turn"), path_args=("chat",),
     wants=lambda a: dict({"conversation:chat-" + str(a.get("chat")): "turn"},
                          **({"code": "write"} if a.get("edit") else {})))
# An edit the person asked a chat for while Flow was working on the code (bin/flow edits_kept): made in that chat once the
# code is free. `chat`: discuss, the main one, or a side chat's id.
kind("chat.edit", ("POST", "/api/tasks/{card}/chats/{chat}/edits"), path_args=("chat",),
     wants=lambda a: {"conversation:" + ("" if a.get("chat") == "discuss" else "chat-") + str(a.get("chat")): "turn",
                      "code": "write"},
     target=lambda a: "edits:" + str(a.get("chat")), merge=_merge_edits, check=_check_edits)
kind("chat.card_done", ("POST", "/api/tasks/{card}/chats/{chat}/done"), path_args=("chat",),
     wants={"code": "read"}, target=lambda a: "check", merge=lambda saved, new: saved)
kind("case.draft", ("POST", "/api/tasks/{card}/scenarios/draft"), wants={"conversation:case-draft": "turn"}, slow=True)
kind("replay.start", ("POST", "/api/tasks/{card}/replay"), wants={"browser": "whole", "app": "drive"},
     target=lambda a: "replay", merge=lambda saved, new: new)
kind("repair.send", ("POST", "/api/tasks/{card}/sessions/repair/turn"),
     wants={"conversation:repair": "turn", "app": "restart"})
# Mark done and Merge never wait for what runs on the card: they stop it themselves (lib/flowres.py ended).
kind("done.mark", ("POST", "/api/tasks/{card}/done"), wants={}, target=lambda a: "done",
     merge=lambda saved, new: new, slow=True)
kind("done.merge", ("POST", "/api/tasks/{card}/merge"), wants={}, target=lambda a: "done",
     merge=lambda saved, new: new, slow=True)
kind("done.reopen", ("POST", "/api/tasks/{card}/reopen"))


# ------------------------------------------------------------------------------------------- due work

class Due:
    """Work Flow starts by itself once it is due (design.md section 43): never a page's effect nor a status read's
    side effect, but the card's owner (lib/flowowner.py check_due), from each status it builds, whoever looks.
    `due(status)` is the key of the set of work due now, or None; the request that starts it is `kind` with `args`, by
    `by`, under an id derived from the key (id_of), so each set starts exactly once: asking again with the same id
    answers what it did, intents.json keeps it across restarts, and one that failed or was stopped waits for the
    person's own Draft again or Try again instead of starting over and over. What it waits for besides its resources
    is its kind's `held` (Kind.held), as for the person's own request."""

    def __init__(self, name, kind_name, due, args=None, by="you"):
        self.name = name
        self.kind = kind_name
        self._due = due
        self.args = dict(args or {})
        self.by = by

    def key(self, status):
        """The key of the set of work due on a card with this status, or None."""
        if not isinstance(status, dict) or not isinstance(status.get("task"), dict) or _ended(status):
            return None
        try:
            return self._due(status) or None
        except (AttributeError, KeyError, TypeError, ValueError):
            return None

    def id_of(self, key):
        import hashlib
        return "due-%s-%s" % (self.name, hashlib.sha1(key.encode()).hexdigest()[:16])


def _ended(s):
    """In Done: cleaned up after, or every PR it has merged (shared/done.ts isDone). One closed without merging is as
    live as before until the person marks it done."""
    if s.get("done"):
        return True
    prs = [s.get("pr")] + [r.get("pr") for r in s.get("repos") or [] if isinstance(r, dict)]
    states = {p["url"]: str(p.get("state") or "").upper() for p in prs if isinstance(p, dict) and p.get("url")}
    return bool(states) and set(states.values()) == {"MERGED"}


def _drafts_due(s):
    """A review's comments to draft (shared/review.ts draftsDueKey): the findings decided as comments with no draft
    yet, and the drafts not posted whose decision or thread changed since they were written (each by its
    `stale_key`, so one that goes stale again is drafted again), once every finding is decided (or, once the review is
    up, nothing new waits to be decided). Whatever else happens on the PR (a review or a follow-up round running, the
    author pushing again): what was decided is drafted; only another `flow comments` holds it (its conversation)."""
    if (s["task"].get("kind") or "build") != "review":
        return None
    comments, followup = s.get("comments") or {}, s.get("followup") or {}
    posted = bool(comments.get("posted")) or any(d.get("posted") for d in comments.get("drafts") or [])
    if posted and followup.get("undecided") or not posted and not (s.get("triage") or {}).get("complete"):
        return None
    stale = ["#%s:%s" % (d.get("n"), d.get("stale_key") or "") for d in comments.get("drafts") or []
             if isinstance(d, dict) and d.get("stale") and not d.get("posted")]
    return " ".join(list(comments.get("to_draft") or []) + stale)


def _fixes_due(s):
    """A change's decided fixes to make (bin/flow fixes_due): every finding that needs the person decided and a fix
    waiting, from any path (a finding's button or its own thread, a decision recorded after the build). Keyed by the
    fixes waiting, so a fix decided later starts the fixes again."""
    if (s["task"].get("kind") or "build") != "build" or not (s.get("findings") or {}).get("fixes_due"):
        return None
    points = (s.get("discuss") or {}).get("points") or []
    return " ".join(sorted(str(p.get("id")) for p in points if isinstance(p, dict) and p.get("decision") == "change"
                           and p.get("status") == "pending"))


def _build_due(s):
    """A change's build asked for and left waiting for one of the machine's turns (bin/flow run_or_wait_in_line: the
    plan approved while the machine worked on as many cards as it does at a time), while building is still its next
    step. Keyed by when it was asked, so each ask starts once; the request it starts waits for its turn as the
    person's own Build does, and the owner takes the ask away as it starts or is taken out of the line."""
    if (s["task"].get("kind") or "build") != "build" or (s.get("next") or {}).get("action") != "run":
        return None
    asked = (s.get("line") or {}).get("asked")
    return "build:%d" % asked if isinstance(asked, int) else None


def _plan_build_due(s):
    """The build the person asked for with Build on a plan the plan review then asked changes of (bin/flow
    keep_build_ask), once nothing waits on them: every finding answered and the plan revised with the answers, every
    question answered, so that approving is the card's next step again (design.md section 56); or the review's round
    asks only what Flow answered itself (plan_review_answers `flow_due`: findings that change no behavior), which
    approving revises the plan for. `flow approve` is started for them, which has the plan reviewed where it is not
    yet and goes on to the build. Keyed by the plan the ask stands for, so each plan starts once: one that failed or
    was stopped waits for the person's own Build."""
    plan = s.get("plan") or {}
    if (s["task"].get("kind") or "build") != "build":
        return None
    if (s.get("next") or {}).get("action") != "approve" and not (plan.get("review") or {}).get("flow_due"):
        return None
    asked = plan.get("build_asked")
    return "plan:%s" % asked if isinstance(asked, str) and asked else None


DUE = [Due("draft", "start.draft-comments", _drafts_due),
       Due("fixes", "fix.make", _fixes_due),
       Due("build", "start.run", _build_due),
       Due("plan-build", "start.approve", _plan_build_due)]


def kinds_json():
    """Every kind, as the app's inventory test reads it (lib/flowintent_kinds.json): {kind: {records_only, card}}."""
    return {k: {"records_only": v.records_only, "card": v.card} for k, v in sorted(KINDS.items())}


# ------------------------------------------------------------------------------------------- the queue

def new_id():
    return "c-" + uuid.uuid4().hex[:16]


@contextlib.contextmanager
def locked(card_dir):
    Path(card_dir).mkdir(parents=True, exist_ok=True)
    with open(str(Path(card_dir) / LOCK), "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def load(card_dir):
    """The card's intents, oldest first."""
    try:
        data = json.loads((Path(card_dir) / FILE).read_text())
    except (OSError, ValueError):
        return []
    items = data.get("intents") if isinstance(data, dict) else data
    return [i for i in items or [] if isinstance(i, dict) and i.get("id") and i.get("kind")]


def _kept(intent):
    """An intent as its file keeps it: one that is settled no longer holds what was secret in it."""
    kind, args = KINDS.get(intent.get("kind")), intent.get("args")
    if not kind or not isinstance(args, dict) or intent.get("state") not in ("done", "cancelled", "not_needed"):
        return intent
    return dict(intent, args={k: v for k, v in args.items() if k not in kind.secret})


def save(card_dir, items):
    """Writes the card's intents whole (a temp file renamed over it), keeping every open one and the newest
    finished ones."""
    items = list(items)
    done = [i for i in items if i.get("state") not in OPEN]
    keep = {id(i) for i in done[-KEEP_DONE:]}
    items = [i for i in items if i.get("state") in OPEN or id(i) in keep]
    path = Path(card_dir) / FILE
    if not items:
        try:
            path.unlink()
        except OSError:
            pass
        return
    fd, tmp = tempfile.mkstemp(prefix=".intents-", suffix=".json", dir=str(card_dir))
    with os.fdopen(fd, "w") as f:
        json.dump({"intents": [_kept(i) for i in items]}, f, indent=1)
    os.replace(tmp, str(path))


def public(i):
    """An intent as the app sees it."""
    return {k: i.get(k) for k in ("id", "kind", "args", "by", "from", "created", "state", "waits", "reason", "entry",
                                  "result", "merged") if i.get(k) is not None}


def make(kind_name, args, by="you", source="app", intent_id=None):
    return {"id": intent_id or new_id(), "kind": kind_name, "args": args, "by": by, "from": source,
            "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "created_ns": time.time_ns(),
            "state": "saved"}


def order(items):
    """The saved intents in the order they start: the person's before Flow's own, then first come first served."""
    saved = [i for i in items if i.get("state") == "saved"]
    return sorted(saved, key=lambda i: (0 if i.get("by", "you") == "you" else 1, i.get("created_ns") or 0))


def merge_into(items, intent):
    """The saved intent a new one of the same kind and target merges into (its args changed in place), or None."""
    k = KINDS[intent["kind"]]
    target = k.target(intent["args"])
    if target is None:
        return None
    for i in items:
        if i.get("state") == "saved" and i.get("kind") == intent["kind"] and k.target(i.get("args") or {}) == target:
            merged = k.merge(i.get("args") or {}, intent["args"])
            if merged is not None:
                i["args"] = merged
                return i
    return None


def migrate_show_queue(card_dir):
    """The old show-queue.json (Show it working and Test again saved while the card was busy) as intents, once;
    the file is removed."""
    path = Path(card_dir) / "show-queue.json"
    try:
        raw = json.loads(path.read_text())
    except (OSError, ValueError):
        return []
    out = []
    if isinstance(raw, dict):
        if raw.get("all") is True:
            out.append(make("test.again", {}, source="app"))
        elif [i for i in raw.get("retest") or [] if isinstance(i, str)]:
            out.append(make("test.again", {"scenarios": [i for i in raw["retest"] if isinstance(i, str)]}))
        if [i for i in raw.get("show") or [] if isinstance(i, str)]:
            out.append(make("test.show", {"show": [i for i in raw["show"] if isinstance(i, str)]}))
    try:
        path.unlink()
    except OSError:
        pass
    return out
