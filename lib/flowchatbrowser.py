"""Whether a turn of a card's chat needs the browser (design.md section 16, "A chat drives the browser").

The engine asks it before a turn to decide whether the agent gets the Playwright MCP (bin/flow chat_browser_note),
and the service asks the same before it starts Flow's browser for the turn (lib/flowapi.py chat_browser_up), so a
turn that goes without the browser never waits for Chrome to open. Cheap: a regular expression on the message and
one small file in the task folder, nothing started."""

import json
import re
import time
from pathlib import Path

# A chat's turns and the browser: what each conversation's last turn did with it, by session id, so the next turn
# gets the browser when this one used it or asked for it. {session: {used, asked}}, `used` the time (now()'s stamp)
# a turn last drove it. Written by bin/flow note_browser_use.
USE_FILE = "browser-use.json"
# What an agent without the browser on its turn ends its reply with when it needs it: Flow then gives it the browser
# and lets it carry on in the same reply (bin/flow run_turn). Matched without regard to case.
ASK = "I need the browser for that."
# How long after a chat last drove the browser its turns keep getting it, whatever they ask.
WARM_MINUTES = 15
# Beside the service's browser state (its agent-browser folder): there while the service opens Chrome for a chat's
# turn in the background (lib/flowapi.py chat_browser_up), so the engine waits for it, at most WAIT_SECS, only on a
# turn that gets the browser (bin/flow service_browser). One older than STALE_SECS is left over and ignored.
STARTING = "starting"
WAIT_SECS = 5
STALE_SECS = 30

# The heuristic for "this message needs the browser": explicit words for it, or a verb of doing or looking at
# something next to a thing only the running app has. A miss costs a moment: the agent says ASK, and Flow gives it
# the browser to carry on.
WORDS = re.compile(r"\b(?:in|on|with|using|through) the (?:browser|app|pane|page|site|ui)\b|\btry (?:it|that|this)"
                   r"\b|\bclick|\bscreenshot|\bbrowser\b|\bplaywright\b|https?://|\blocalhost\b", re.I)
ACT = re.compile(r"\b(?:try|check|open|look at|see|show me|test|reproduce|go to|navigate|visit|sign in|log in|"
                 r"fill|submit|tap|press|scroll|hover)\b", re.I)
THING = re.compile(r"\b(?:app|page|screen|button|form|link|tab|menu|dialog|modal|popup|ui|site|url|field|"
                   r"settings?|login|sign-in|layout)s?\b", re.I)


def use(folder):
    """The task folder's USE_FILE, {} when there is none or it can't be read."""
    try:
        data = json.loads((Path(folder) / USE_FILE).read_text())
    except (OSError, ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def parse_time(stamp):
    """Epoch seconds of one of bin/flow now()'s stamps (local time), or None."""
    try:
        return time.mktime(time.strptime(str(stamp)[:19], "%Y-%m-%dT%H:%M:%S"))
    except (ValueError, OverflowError):
        return None


def ends_with_ask(text):
    """Whether the agent's words end with ASK (any case, the closing period, quotes or emphasis optional)."""
    tail = re.sub(r"[\s*_\"'`.]+$", "", str(text or "")).lower()
    return tail.endswith(ASK.lower().rstrip("."))


def asks(words):
    """Whether the person's message asks for something in the app (WORDS, or ACT with THING)."""
    text = words or ""
    return bool(WORDS.search(text) or (ACT.search(text) and THING.search(text)))


def wanted(folder, words, session_id):
    """Why this turn gets the browser, or None when it starts without it: the message asks for it (`asked`); the
    conversation's last turn said ASK (`earlier`); or it drove the browser within the last WARM_MINUTES (`recent`).
    `session_id` None: a conversation's first turn, which has no earlier turns."""
    if asks(words):
        return "asked"
    seen = use(folder).get(session_id) if session_id else None
    if not isinstance(seen, dict):
        return None
    if seen.get("asked"):
        return "earlier"
    used = parse_time(seen.get("used")) if seen.get("used") else None
    if used and time.time() - used < WARM_MINUTES * 60:
        return "recent"
    return None
