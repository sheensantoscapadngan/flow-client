"""Tickets from the trackers a user connects. Each tracker is a source behind one interface, and nothing outside a
source's own module knows which trackers exist: flow and the service only ask the registry.

A source has a `name` ("linear"), a `title` for people ("Linear"), and:
  matches(text)       the ref this text names in that tracker (a key or a URL), or None
  fetch(ref)          the ticket, normalised: {source, id, key, title, body, url, branch, state, team, assignee,
                      labels}; `branch` is the tracker's own branch name for it, or None; `assignee` a name and
                      `labels` names; `body` the full description (Markdown)
  whoami(key)         the account a key belongs to ({name, email}), which is how connecting checks a key
  details(ref)        what the cards show: fetch()'s fields plus state_type (triage, backlog, unstarted, started,
                      completed, canceled), state_color, assignee_avatar (URL), priority (0 none, 1 urgent .. 4 low),
                      priority_label (null when there is none), label_colors ({label: colour}) and updated (ISO
                      time), each null when the tracker does not say; a tracker without it gives fetch()'s
  mine(limit)         the open tickets assigned to the connected account, most recently updated first, each as
                      details() gives it; a tracker without it gives []
and from this base: connected(), account(), connect(key), disconnect().

Credentials live in the private folder, one file per source (connections/<name>.json, mode 600). They are never
printed, logged, put in a URL or passed in argv: they reach a tracker only in a request header.
"""
import importlib.util
import json
import os
import re
from pathlib import Path
from urllib.parse import unquote

PROBLEMS = {
    "not_connected": "is not connected",
    "rejected": "refused the key",
    "not_found": "has no such ticket",
    "unreachable": "could not be reached",
}


# What fetch() gives, and so what `flow ticket --json` and a task's ticket.md are made from.
FETCHED = ("source", "id", "key", "title", "body", "url", "branch", "state", "team", "assignee", "labels")
DETAILS = ("state_type", "state_color", "assignee_avatar", "priority", "priority_label", "label_colors", "updated")


def complete(ticket):
    """The ticket with every details() field, null (or no label colours) where its source did not give one."""
    out = {k: None for k in DETAILS}
    out["label_colors"] = {}
    out.update(ticket)
    return out


class TicketError(Exception):
    """A ticket or connection problem, with `reason` (not_connected, rejected, not_found, unreachable, no_source) and
    the `source` it came from, when one recognised the ticket."""

    def __init__(self, reason, message, source=None):
        Exception.__init__(self, message)
        self.reason = reason
        self.source = source


def config_dir():
    return Path(os.path.expanduser(os.environ.get("FLOW_CONFIG_DIR", "~/.config/flow")))


class Source:
    name = ""
    title = ""
    # Where a person finds or makes the key, for the app's Connect form; the only host the app opens tickets on.
    key_help = None
    web_host = None

    # ---- what each tracker implements

    def matches(self, text):
        raise NotImplementedError

    def fetch(self, ref):
        raise NotImplementedError

    def whoami(self, key):
        raise NotImplementedError

    def details(self, ref):
        return complete(self.fetch(ref))

    def mine(self, limit=20):
        return []

    # ---- credentials, the same for every tracker

    def credentials_file(self):
        return config_dir() / "connections" / ("%s.json" % self.name)

    def credentials(self):
        try:
            data = json.loads(self.credentials_file().read_text())
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) and isinstance(data.get("key"), str) and data["key"] else None

    def key(self):
        creds = self.credentials()
        if not creds:
            raise TicketError("not_connected", "%s is not connected; connect it with `flow connections connect %s`"
                              % (self.title, self.name), self.name)
        return creds["key"]

    def connected(self):
        return self.credentials() is not None

    def account(self):
        creds = self.credentials()
        return creds.get("account") if creds else None

    def connect(self, key):
        """Checks the key with the tracker, then stores it with the account it belongs to (mode 600)."""
        key = (key or "").strip()
        if not key:
            raise TicketError("rejected", "the key is empty")
        account = self.whoami(key)
        path = self.credentials_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(str(path.parent), 0o700)
        tmp = path.with_name(path.name + ".tmp")
        fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"key": key, "account": account}, f)
        os.chmod(str(tmp), 0o600)
        os.replace(str(tmp), str(path))
        return account

    def disconnect(self):
        try:
            self.credentials_file().unlink()
            return True
        except FileNotFoundError:
            return False

    def describe(self):
        """What the app and `flow connections` show for this source."""
        return {"source": self.name, "title": self.title, "connected": self.connected(), "account": self.account(),
                "key_help": self.key_help, "web_host": self.web_host}


def load_file(path):
    spec = importlib.util.spec_from_file_location("flowtickets_extra_%d" % abs(hash(path)), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.SOURCE


def sources():
    """Every source, Linear first. FLOW_TICKET_SOURCES adds sources from Python files (each defines SOURCE)."""
    import flowtickets_linear
    found = [flowtickets_linear.SOURCE]
    for path in (os.environ.get("FLOW_TICKET_SOURCES") or "").split(os.pathsep):
        if path:
            found.append(load_file(path))
    return found


def source(name):
    for s in sources():
        if s.name == name:
            return s
    raise TicketError("no_source", "flow has no ticket source called %s" % name)


def find(text):
    """(source, ref) for the text, preferring a connected source when several recognise it; (None, None) if none."""
    text = (text or "").strip()
    hits = [(s, s.matches(text)) for s in sources()]
    hits = [(s, ref) for s, ref in hits if ref]
    if not hits:
        return None, None
    return next(((s, ref) for s, ref in hits if s.connected()), hits[0])


def fetch(text):
    s, ref = find(text)
    if not s:
        raise TicketError("no_source", "%r is not a ticket any ticket source recognises" % text)
    s.key()
    return s.fetch(ref)


def details(text):
    """details() of the ticket the text names, from the source that recognises it."""
    s, ref = find(text)
    if not s:
        raise TicketError("no_source", "%r is not a ticket any ticket source recognises" % text)
    s.key()
    return s.details(ref)


def mine(limit=20):
    """The open tickets assigned to you in every connected source, most recently updated first. A source that fails
    is named in `errors` and the others still answer."""
    tickets, errors, connected = [], [], []
    for s in sources():
        if not s.connected():
            continue
        connected.append(s.name)
        try:
            tickets += [dict(complete(t), source=s.name) for t in s.mine(limit) or []]
        except TicketError as e:
            errors.append({"source": s.name, "reason": e.reason, "message": str(e)})
    tickets.sort(key=lambda t: t.get("updated") or "", reverse=True)
    return {"tickets": tickets[:max(0, limit)], "connected": connected, "errors": errors}


def slug(text, limit=40):
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:limit].rstrip("-")


def branch_name(ticket):
    """The tracker's own branch name for the ticket, else <key>-<title slug>."""
    named = ticket.get("branch")
    if isinstance(named, str) and re.match(r"^(?!-)(?!.*\.\.)(?!.*//)[A-Za-z0-9._/-]{1,100}(?<![./])$", named):
        return named
    return "-".join(p for p in (slug(ticket.get("key"), 20), slug(ticket.get("title"))) if p) or "ticket"


def summary(ticket):
    """What a task records of its ticket, and what `flow status --json` gives as `ticket`."""
    return {k: ticket.get(k) for k in ("source", "key", "title", "url", "state")}


TITLE_CHARS = 60
CARD_TITLE_MAX = 120  # a title the user gives a card (`flow title`)


def card_title(state, folder=None):
    """A card's short name: the one it was given (`flow title`); else its ticket's title; else, on a review card, its
    PR's title; else, for a card started from notes, the plan's title once there is
    one, or the notes' first sentence cut to about TITLE_CHARS characters (notes that are only a link, the link's own
    title); else, for a ticket link that was not read, a title from the link (link_title); else None, and the caller
    names it by its ticket key or branch. The notes stay whole in the task's `request`."""
    if isinstance(state.get("title"), str) and state["title"].strip():
        return state["title"].strip()
    info = state.get("ticket_info") or {}
    if info.get("title"):
        return info["title"]
    pr = (state.get("review") or {}).get("pr") or {}
    if isinstance(pr, dict) and isinstance(pr.get("title"), str) and pr["title"].strip():
        return pr["title"].strip()
    if folder is not None:
        try:
            text = (Path(folder) / "plan.md").read_text()
        except OSError:
            text = ""
        m = re.search(r"^# +(?:Plan: *)?(.+)$", text, re.M)
        # A heading that only says "Plan" names nothing.
        if m and not re.fullmatch(r"(the )?plan", m.group(1).strip(), re.I):
            return m.group(1).strip()
    request = (state.get("request") or "").strip()
    if request:
        # Notes that are only a link read as the link's title, not the whole URL.
        return (None if re.search(r"\s", request) else link_title(request)) or short_title(request)
    return link_title(state.get("ticket"))


TICKET_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9]+-\d+$")


def link_title(ref):
    """A short title for a ticket link whose ticket was not read (its source not connected, or the fetch failed), from
    the link itself, never the whole URL: ".../issue/ABC-123/close-the-remaining-gaps" is "Close the remaining gaps
    (ABC-123)", ".../browse/ABC-123" is "ABC-123". None for anything that is not a link."""
    m = re.match(r"^https?://[^/\s]+(/[^?#\s]*)", (ref or "").strip())
    if not m:
        return None
    parts = [unquote(p) for p in m.group(1).split("/") if p]
    key = next((p.upper() for p in reversed(parts) if TICKET_KEY.match(p)), None)
    last = parts[-1] if parts else ""
    if last.isdigit() and len(parts) >= 4:
        return "%s/%s#%s" % (parts[-4], parts[-3], last)  # an issue tracker's own link: acme/app/issues/42
    if not last or TICKET_KEY.match(last) or last.isdigit():
        return key or (" ".join(parts[-2:]) if parts else None)
    words = " ".join(re.split(r"[-_+\s]+", last)).strip()
    words = words[:1].upper() + words[1:]
    return "%s (%s)" % (short_title(words), key) if key else short_title(words)


def short_title(text, limit=TITLE_CHARS):
    """The first sentence of `text`, on one line and without its full stop, cut at a word to about `limit` characters."""
    first = re.split(r"(?<=[.!?])\s|\n", text.strip(), maxsplit=1)[0].strip().rstrip(".")
    if len(first) <= limit:
        return first
    cut = first[:limit + 1].rsplit(None, 1)[0] if " " in first[:limit + 1] else first[:limit]
    return cut.rstrip(" ,;:-") + "\u2026"


def markdown(ticket, title):
    """ticket.md: the ticket as the planning session reads it."""
    lines = ["# %s: %s" % (ticket.get("key"), ticket.get("title")), "",
             "- Source: %s" % title, "- URL: %s" % ticket.get("url")]
    for label, field in (("State", "state"), ("Priority", "priority_label"), ("Team", "team"),
                         ("Assignee", "assignee")):
        if ticket.get(field):
            lines.append("- %s: %s" % (label, ticket[field]))
    if ticket.get("labels"):
        lines.append("- Labels: %s" % ", ".join(ticket["labels"]))
    body = (ticket.get("body") or "").strip()
    lines += ["", "## Description", "", body or "(no description)"]
    return "\n".join(lines) + "\n"
