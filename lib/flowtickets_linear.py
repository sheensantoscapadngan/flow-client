"""Linear as a ticket source: its GraphQL API with a personal API key (see flowtickets.py for the interface).
FLOW_LINEAR_API points it at another endpoint, which the tests use for a stand-in server."""
import json
import os
import re
import urllib.error
import urllib.request

from flowtickets import FETCHED, Source, TicketError

KEY = re.compile(r"^([A-Z][A-Z0-9]{0,9}-\d+)$")
URL = re.compile(r"^https?://linear\.app/[^/\s]+/issue/([A-Za-z][A-Za-z0-9]{0,9}-\d+)(?:[/?#]\S*)?$")

FIELDS = """id identifier title description url branchName priority priorityLabel updatedAt
    state { name type color }
    team { name }
    assignee { name avatarUrl }
    labels { nodes { name color } }"""
ISSUE = """query Issue($id: String!) {
  issue(id: $id) {
    %s
  }
}""" % FIELDS
# Open means any state that is not done: Linear's state types are triage, backlog, unstarted, started, completed and
# canceled.
MINE = """query Mine($first: Int!) {
  viewer {
    assignedIssues(first: $first, orderBy: updatedAt, filter: {state: {type: {nin: ["completed", "canceled"]}}}) {
      nodes {
        %s
      }
    }
  }
}""" % FIELDS
VIEWER = "query { viewer { name email } }"


class Linear(Source):
    name = "linear"
    title = "Linear"
    key_help = "https://linear.app/settings/account/security"
    web_host = "linear.app"

    def endpoint(self):
        return os.environ.get("FLOW_LINEAR_API") or "https://api.linear.app/graphql"

    def matches(self, text):
        text = (text or "").strip()
        m = KEY.match(text) or URL.match(text)
        return m.group(1).upper() if m else None

    def query(self, key, query, variables=None):
        """The `data` of one GraphQL request. The key goes only in the Authorization header."""
        req = urllib.request.Request(self.endpoint(), method="POST",
                                     data=json.dumps({"query": query, "variables": variables or {}}).encode(),
                                     headers={"Content-Type": "application/json", "Authorization": key,
                                              "User-Agent": "flow"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                payload = json.loads(r.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise TicketError("rejected", "Linear refused the key (HTTP %d)" % e.code)
            try:
                payload = json.loads(e.read().decode() or "{}")
            except ValueError:
                raise TicketError("unreachable", "Linear answered HTTP %d" % e.code)
        except (OSError, ValueError) as e:
            raise TicketError("unreachable", "Linear could not be reached: %s" % getattr(e, "reason", e))
        errors = payload.get("errors") or []
        for err in errors:
            ext = err.get("extensions") or {}
            kind = " ".join(str(ext.get(k) or "") for k in ("code", "type")).lower()
            if "authentication" in kind or "forbidden" in kind:
                raise TicketError("rejected", "Linear refused the key")
            if "not found" in str(err.get("message", "")).lower() or "could not find" in str(ext.get("userPresentableMessage", "")).lower():
                raise TicketError("not_found", "Linear has no such issue")
        if errors and not payload.get("data"):
            raise TicketError("unreachable", "Linear answered with an error: %s" % str(errors[0].get("message"))[:200])
        return payload.get("data") or {}

    def whoami(self, key):
        viewer = self.query(key, VIEWER).get("viewer")
        if not viewer:
            raise TicketError("rejected", "Linear refused the key")
        return {"name": viewer.get("name"), "email": viewer.get("email")}

    def fetch(self, ref):
        return {k: v for k, v in self.details(ref).items() if k in FETCHED}

    def details(self, ref):
        issue = self.query(self.key(), ISSUE, {"id": ref}).get("issue")
        if not issue:
            raise TicketError("not_found", "Linear has no issue %s" % ref)
        return self.ticket(issue, ref)

    def mine(self, limit=20):
        found = self.query(self.key(), MINE, {"first": max(1, min(int(limit), 100))})
        nodes = (((found.get("viewer") or {}).get("assignedIssues") or {}).get("nodes")) or []
        tickets = [self.ticket(n) for n in nodes if isinstance(n, dict)]
        return sorted(tickets, key=lambda t: t["updated"] or "", reverse=True)

    def ticket(self, issue, ref=None):
        """An issue as details() gives it (see flowtickets.py)."""
        part = lambda field, key="name": (issue.get(field) or {}).get(key) or None  # noqa: E731
        labels = [n for n in ((issue.get("labels") or {}).get("nodes") or []) if isinstance(n, dict) and n.get("name")]
        priority = issue.get("priority")
        priority = int(priority) if isinstance(priority, (int, float)) and not isinstance(priority, bool) else None
        return {"source": self.name, "id": issue.get("id"), "key": issue.get("identifier") or ref,
                "title": issue.get("title") or "", "body": issue.get("description") or "", "url": issue.get("url"),
                "branch": issue.get("branchName") or None, "state": part("state"), "team": part("team"),
                "assignee": part("assignee"), "labels": [n["name"] for n in labels],
                "state_type": part("state", "type"), "state_color": part("state", "color"),
                "assignee_avatar": part("assignee", "avatarUrl"), "priority": priority,
                "priority_label": (issue.get("priorityLabel") or None) if priority else None,
                "label_colors": {n["name"]: n.get("color") or None for n in labels},
                "updated": issue.get("updatedAt") or None}


SOURCE = Linear()
