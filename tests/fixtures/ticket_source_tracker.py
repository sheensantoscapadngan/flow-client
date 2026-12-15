"""A second ticket source that exists only in the tests (FLOW_TICKET_SOURCES loads it), so the tests show flow
treats every tracker alike. Its tickets are `tracker:<n>` or https://tracker.test/t/<n>; the key `good-token`
connects, and FAKE_TRACKER_TICKETS (a JSON file) holds the tickets."""
import json
import os
import re

from flowtickets import Source, TicketError


class Tracker(Source):
    name = "tracker"
    title = "Tracker"
    key_help = "https://tracker.test/settings/tokens"
    web_host = "tracker.test"

    def matches(self, text):
        m = re.match(r"^(?:tracker:|https://tracker\.test/t/)(\d+)$", (text or "").strip())
        return "T-%s" % m.group(1) if m else None

    def whoami(self, key):
        if key != "good-token":
            raise TicketError("rejected", "Tracker refused the key")
        return {"name": "Tracker User", "email": None}

    def fetch(self, ref):
        if self.key() != "good-token":
            raise TicketError("rejected", "Tracker refused the key")
        found = json.load(open(os.environ["FAKE_TRACKER_TICKETS"])).get(ref)
        if not found:
            raise TicketError("not_found", "Tracker has no ticket %s" % ref)
        return dict({"source": self.name, "id": ref, "key": ref, "body": "", "url": "https://tracker.test/t/%s"
                     % ref[2:], "branch": None, "state": None, "team": None, "assignee": None, "labels": []}, **found)


SOURCE = Tracker()
