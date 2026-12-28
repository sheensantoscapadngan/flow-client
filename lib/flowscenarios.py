"""The test cases a person adds to a card in plain words ("a name with an emoji should be accepted"), and the checks
they add to a scenario that is already there ("also check that no request is sent").

Claude drafts each one (skills/draft-scenario, `flow test --add`) into a scenario with steps, checks and what it is
about; the person keeps it in one click (`flow test --keep H1`) or corrects it in a line (`flow test --add "..."
--correct H1`). Kept ones live in the card's folder (scenarios.added.json), run with every later test pass under
their own ids (H1, H2, ...: H for human-written; T and X are the pass's own, U the walkthrough's rows), and count as
evidence like the others. A check added to a scenario (T2+1, T2+2, ...: its scenario's id and a number) is checked
whenever that scenario runs.

The file: {"scenarios": [{id, name, via, steps, checks: [{what}], proves, decisions, asked, status, added_by,
created, kept?}], "checks": [{id, of, what, asked, status, added_by?, created, kept?}]}; status is "draft" until kept.
The same file holds the tests and checks Flow writes itself to show a behaviour working (bin/flow show_scenarios):
those are kept with `added_by` "flow" (added_by() also knows an older one by its words), the person's "you".
"""
import json
import os
import re
import time
from pathlib import Path

FILE = "scenarios.added.json"
VIA = ("ui", "api", "cli", "suite")
SCENARIO_ID = re.compile(r"^H\d+$")
CHECK_ID = re.compile(r"^[THX]\d+\+\d+$")
# A line of the test pass's progress file that records a scenario's result. The skill asks for "- H1: fail, the name
# was refused", but a pass writes it in many shapes, and a line missed is a scenario that looks still running (the
# progress line stuck at "9 of 12"). What may come before the id: indentation, a heading's #, a list's bullet or
# number ("10."), a checkbox, a table's |, a mark (✓ ✅ ❌), emphasis (** __ `) and a word naming it ("Scenario T3").
PROGRESS_LEAD = re.compile(r"^(?:\s+|#+|>|\||\d{1,3}[.)](?=\s)|\[[ xX✓✔-]?\]|(?:scenario|case|check|test)\b|[^\w\s])*", re.I)
# The id: a scenario's (T3, H1, X2), or one of its checks' (T3+1), which counts for the scenario.
PROGRESS_ID = re.compile(r"([THX]\d+)(\+\d+)?(?![\w+])", re.I)
# A result as a pass writes it: the four words (in any case, with their -ed and -s forms) and the marks for them.
PROGRESS_RESULT = re.compile(
    r"(?<![\w-])(?:(pass(?:ed|es)?|✅|✓|✔️?|☑️?)|(fail(?:ed|s|ure)?|❌|✗|✘)|(needs?[- _]you)|(untestable|not testable))(?![\w-])",
    re.I)
RESULT_WORDS = ("pass", "fail", "needs-you", "untestable")
# Between the id and a result that follows it at once ("T3: pass", "| T3 | pass", "**T3** — pass").
PROGRESS_SEP = re.compile(r"[\s:*_`|.,()\[\]>=~\-–—]*")
# A line under a heading that names the scenario above it, giving its result ("Result: pass", "**Status:** failed").
# A note in brackets right after the id says something of the scenario ("X3 (new): ...", "X4 [added later in the
# pass]"): it is neither its name nor its result. Brackets whose words start with a result are the result ("T3 (pass)",
# "T3 (all passed)").
PROGRESS_NOTE = re.compile(r"[\s:*_`]*(?:\(([^()]*)\)|\[([^\[\]]*)\])")
PROGRESS_FILLER = re.compile(r"\s*(?:(?:all|both|have|has|now|also)\s+){0,2}", re.I)
PROGRESS_LABEL = re.compile(r"(?:result|status|outcome|verdict)\b[\s:*_`|=\-–—]*", re.I)
ANSI_CODE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
# A step a test pass left for the person (`needs-you`) that is Flow's own to do with its copy of the app: its note
# names something the change's own stack does (reset its slot, seed data, make an account, start on a fresh instance)
# and nothing only a person can (a code on their phone, a hardware key, their own account or inbox, a judgement).
# The card offers Let Flow do it, and the rerun the person starts does it (step_lines) instead of asking again; Flow
# never reruns it unasked. Kept in step with app/src/shared/step.ts (flowCanDo), which shows it that way on the card.
SELF_STEP = re.compile(
    r"\bflow stack (?:reset|restart|up)\b|\breset (?:the|its|this|your) (?:slot|stack|data(?:base)?|instance)\b"
    r"|\b(?:without|no|needs?|may not|not allowed to|can't|cannot) (?:a )?(?:slot )?reset\b"
    r"|\bseed(?:ed)? (?:the )?(?:data|database)\b"
    r"|\bcreate (?:an? |the |another )?(?:account|user|organi[sz]ation|org|admin)\b", re.I)
PERSON_STEP = re.compile(
    r"\b(?:phone|sms|text message|authenticator|2fa|two-factor|hardware|security key|yubikey|passkey|device"
    r"|your own|their own|own (?:inbox|account|phone|email|login)|real (?:account|provider|inbox|email)|judge|decide"
    r"|looks right to you)\b", re.I)
# What the person did so a waiting step can run (POST /api/tasks/<task>/scenarios/<id>/unblock): {id: {kind, at,
# file?}}. `stand-in`: Flow may use a mock for what the step needed (an inbox, a third-party service); `login`: the
# person gave a key or login, kept in given/<id> (owner only). The agent never sees it: `flow stack env set <NAME>
# --given <id>` puts it in the slot's environment, hidden, and the prompt names neither the value nor the file. `flow
# pr` refuses to push a change that carries one (given_in); Done removes given/ and these entries. `setup`: Flow set up
# what the scenario lacked by itself, in the scenario's own chat (lib/flowunblock.py, Let Flow set it up), with
# `summary` saying what; never through the unblock route, and gone on Done with what it set up.
UNBLOCKED = "unblocked.json"
UNBLOCK_KINDS = ("stand-in", "login", "sign-in", "details")
SETUP = "setup"


class ScenarioError(Exception):
    pass


# An older report's note saying the person asked to skip a scenario (newer ones record `by: "you"`).
SKIPPED_BY_YOU = re.compile(r"\b(?:you|the (?:user|person))\b[^.]{0,40}\b(?:asked|said|chose|decided|wanted)\b[^.]{0,20}"
                            r"\bskip|\bskipped\b[^.]{0,30}\b(?:by you|at (?:your|the user's|the person's) request)", re.I)


def person_skipped(sc):
    """Whether the person said to skip this scenario: `by: "you"`, or an older report's note that says so."""
    return sc.get("by") == "you" or bool(SKIPPED_BY_YOU.search(str(sc.get("note") or "")))


EXCHANGES_MAX = 4
EXCHANGE_TEXT_MAX = 3000
# A credential in what a test sent or got back: kept by name, never by value.
SECRET_HEADER = re.compile(r"(?im)^((?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)"
                           r"[ \t]*:[ \t]*(?:(?:bearer|basic|token)[ \t]+)?)(?![ \t<]|(?i:bearer|basic|token)[ \t]+<)[^\r\n]+")
SECRET_PARAM = re.compile(r"(?i)((?:password|passwd|secret|token|api_key|apikey|access_key|client_secret)"
                          r"[\"']?[ \t]*[:=][ \t]*[\"']?)(?![ \t\"'<])[^\s\"'&,}]+")
BEARER = re.compile(r"(?i)\b(bearer[ \t]+)(?!<)[A-Za-z0-9._~+/=-]{8,}")


def hide_secrets(text):
    """`text` with credentials replaced by <hidden>: auth and cookie headers, bearer tokens, password and token fields."""
    text = BEARER.sub(lambda m: m.group(1) + "<hidden>", text)
    text = SECRET_HEADER.sub(lambda m: m.group(1) + "<hidden>", text)
    return SECRET_PARAM.sub(lambda m: m.group(1) + "<hidden>", text)


def _exchange(x, casts):
    """One exchange as the app shows it, or None. One that names a recording (`cast`, written by `flow rec`) is what
    the recording says (lib/flowcast.py reader): the command, what it printed, its exit code, and the recording itself;
    one that names a saved request (`http`, written by `flow http`) is the request and the answer as they went and came
    back (lib/flowhttp.py); what the tester typed beside either is never shown. Without `casts` (the reader of the card's recordings), or when the
    recording is not one Flow reads, it is left out."""
    if not isinstance(x, dict):
        return None
    if "cast" in x or "http" in x:
        # A recording (`cast`) or a request Flow made and saved (`http`, `flow http`, lib/flowhttp.py): its file is the
        # truth. A `cast` key that names a saved request (or the other way round) is not read.
        ref = x.get("cast") if "cast" in x else x.get("http")
        if not isinstance(ref, str) or ref.endswith(".http") != ("http" in x and "cast" not in x):
            return None
        got = casts(ref) if casts is not None else None
        return dict(got) if isinstance(got, dict) and isinstance(got.get("request"), str) else None
    if not isinstance(x.get("request"), str) or not x["request"].strip():
        return None
    item = {"kind": "cli" if x.get("kind") == "cli" else "http", "request": hide_secrets(x["request"].strip("\n")),
            "response": hide_secrets(x["response"].strip("\n")) if isinstance(x.get("response"), str) else ""}
    if isinstance(x.get("status"), int) and not isinstance(x.get("status"), bool):
        item["status"] = x["status"]
    return item


def exchanges(sc, casts=None):
    """A scenario's `exchanges` as the app shows them: what an API or command-line test sent and what came back, as
    {kind, request, response, status?, cast?}, at most four, each part cut to a few kilobytes, credentials hidden. A test
    no one can watch in a browser still shows what it did. `casts` reads the card's recordings (_exchange)."""
    out = []
    raw = (sc.get("exchanges") if isinstance(sc, dict) else None) or []
    for x in raw if isinstance(raw, list) else []:
        item = _exchange(x, casts)
        if item is None:
            continue
        cut = lambda v: v if len(v) <= EXCHANGE_TEXT_MAX else v[:EXCHANGE_TEXT_MAX - 1].rstrip() + "\n…"  # noqa: E731
        item["request"], item["response"] = cut(item["request"].strip("\n")), cut(item["response"].strip("\n"))
        out.append(item)
        if len(out) == EXCHANGES_MAX:
            break
    return out


def _kept_exchanges(sc, casts=None):
    """The indexes in a scenario's own `exchanges` list of the ones exchanges() keeps, in its order."""
    raw = (sc.get("exchanges") if isinstance(sc, dict) else None) or []
    kept = [i for i, x in enumerate(raw) if _exchange(x, casts) is not None] if isinstance(raw, list) else []
    return kept[:EXCHANGES_MAX]


# A case's id within its scenario: c1, c2, ... (c0 is the one Flow makes for a scenario that lists no checks).
CASE_ID = re.compile(r"^c\d{1,3}$")
CASE_TEXT = 600
CASE_RESULTS = ("pass", "fail")


def _index(value, size):
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value < size else None


def cases(sc, poster=None, casts=None):
    """A test scenario's cases, each one thing it checked and the picture that shows it: [{id, what, result?, seen,
    actual, input, shot, exchange, step, before?}]. `before`: the Before pass's check this one repeats on the new code,
    as the check names it (`before: "B1"`; a scenario with no checks names it on itself). From its `checks`, as the test pass wrote them (implement-plan's
    test-report.md): `shot` only when it is one of the scenario's own screenshots, `exchange` an index into
    exchanges() and `step` into its `steps` only when in range; anything else is dropped, never guessed. A check
    with no id, or one another check already took, gets the first free one. `result` is left out while a check is
    open for the person's step. A scenario that lists no checks (an older report, a suite) is one case, `c0`, from
    its expected and seen outcomes and its result, with its first screenshot as its frame, else `poster` (the
    video's first frame, task-relative). `casts` reads the card's recordings, as exchanges() does."""
    if not isinstance(sc, dict):
        return []
    shots = [p for p in sc.get("screenshots") or [] if isinstance(p, str)] \
        if isinstance(sc.get("screenshots"), list) else []
    kept = _kept_exchanges(sc, casts)
    steps = sc.get("steps") if isinstance(sc.get("steps"), list) else []
    checks = [c for c in sc.get("checks") or [] if isinstance(c, dict) and _text(c.get("what"))] \
        if isinstance(sc.get("checks"), list) else []
    text = lambda v: _text(v, CASE_TEXT) or None  # noqa: E731
    if not checks:
        result = sc.get("result") if sc.get("result") in CASE_RESULTS else None
        case = {"id": "c0", "what": text(sc.get("expected")) or text(sc.get("name")) or "",
                "seen": text(sc.get("seen")) or text(sc.get("actual")), "actual": text(sc.get("actual")),
                "input": None, "shot": shots[0] if shots else poster, "exchange": 0 if kept else None, "step": None}
        case.update(_before_of(sc))
        return [dict(case, result=result) if result else case]
    taken = {c["id"] for c in checks if isinstance(c.get("id"), str) and CASE_ID.match(c["id"])}
    used, out = set(), []
    for c in checks:
        cid = c.get("id") if isinstance(c.get("id"), str) and CASE_ID.match(c["id"]) and c["id"] not in used else None
        if cid is None:
            n = 1
            while "c%d" % n in taken or "c%d" % n in used:
                n += 1
            cid = "c%d" % n
        used.add(cid)
        exchange = _index(c.get("exchange"), len((sc.get("exchanges") or []) if isinstance(sc.get("exchanges"), list)
                                                 else []))
        case = {"id": cid, "what": _text(c.get("what"), CASE_TEXT), "seen": text(c.get("seen")),
                "actual": text(c.get("actual")), "input": text(c.get("input")),
                "shot": c["shot"] if isinstance(c.get("shot"), str) and c["shot"] in shots else None,
                "exchange": kept.index(exchange) if exchange in kept else None,
                "step": _index(c.get("step"), len(steps))}
        case.update(_before_of(c))
        out.append(dict(case, result=c["result"]) if c.get("result") in CASE_RESULTS else case)
    return out


BEFORE_ID = re.compile(r"^B\d{1,4}$")


def _before_of(x):
    """{"before": id, "before_pass": run} when a check (or a scenario with no checks) names the before it repeats (the
    Before pass's id, lib/flowbefore.py), else {}: the link is the tester's, written on the check, never guessed from
    words; `before_pass` is the run of the pass Flow stamped it with (bin/flow stamp_before_links), or None."""
    b = x.get("before") if isinstance(x, dict) else None
    if not (isinstance(b, str) and BEFORE_ID.match(b)):
        return {}
    run = x.get("before_pass")
    return {"before": b, "before_pass": run if isinstance(run, str) and run else None}


def scenario_facts(sc):
    """What a test scenario says about itself, beside its cases, as the report gives it: `kind` ("change": what the
    change does, or "existing": behaviour it must keep), `main` (true on the one scenario that is the change's main
    path end to end), `parts` (the keys of the changed parts its path was aimed at, changed_parts) and `on_base`
    (how it went on the base branch, when the pass ran it there too: "pass" makes a failure a regression). Anything
    malformed is left out."""
    if not isinstance(sc, dict):
        return {}
    out = {}
    if sc.get("kind") in SCENARIO_KINDS:
        out["kind"] = sc["kind"]
    if sc.get("main") is True:
        out["main"] = True
    if isinstance(sc.get("parts"), list):
        out["parts"] = list(dict.fromkeys(p.strip() for p in sc["parts"] if isinstance(p, str) and p.strip()))
    if sc.get("on_base") in CASE_RESULTS:
        out["on_base"] = sc["on_base"]
    return out


def your_step(sc):
    """Whether a scenario of a test pass waits on the person: `needs-you`, or `untestable` on one that proves a
    behaviour (an older pass gave up on it, and a blocked test is never a dead end: it becomes their step), unless the
    person said to skip it."""
    if not isinstance(sc, dict):
        return False
    if sc.get("result") == "needs-you":
        return True
    return sc.get("result") == "untestable" and bool(sc.get("proves")) and not person_skipped(sc)


# What a waiting test's real check asks of the person (skills/implement-plan `asks`, `stand_in`): a sign-in they do on
# this computer with the service's own command, what to use there (a project, a bucket, whatever the test names), a
# secret. Written by a model and shown as a command to run, so only a plain one-line command is ever kept: nothing a
# shell would read as more than words.
SIGN_IN_COMMAND = re.compile(r"^[A-Za-z0-9][\w@%+=:,./ -]{1,199}$")
DETAIL_ID = re.compile(r"^[a-z][a-z0-9_-]{0,39}$")
DETAILS_MAX = 6
DETAIL_TEXT = 200
# A detail named as a secret is one, whatever the pass called it: its value never goes in the clear.
SECRET_LABEL = re.compile(r"\b(?:password|passphrase|secret|token|private key|api key|access key|credentials?)\b", re.I)


def _words(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def asks(sc):
    """What the real check of a test asks of the person, cleaned: {service?, sign_in?, secret?, details: [{id, label}]},
    or None when the pass named none of a sign-in, a secret and a detail."""
    raw = sc.get("asks") if isinstance(sc, dict) else None
    if not isinstance(raw, dict):
        return None
    out = {"service": _words(raw.get("service"), 60), "sign_in": _words(raw.get("sign_in"), 200),
           "secret": _words(raw.get("secret"), 80)}
    if not SIGN_IN_COMMAND.match(out["sign_in"]):
        out["sign_in"] = ""
    details = {}
    for d in raw.get("details") if isinstance(raw.get("details"), list) else []:
        d = d if isinstance(d, dict) else {}
        label, did = _words(d.get("label"), 80), str(d.get("id") or "")
        if not label or not DETAIL_ID.match(did):
            continue
        if SECRET_LABEL.search(label):
            out["secret"] = out["secret"] or label
        elif len(details) < DETAILS_MAX:
            details.setdefault(did, {"id": did, "label": label})
    if not (out["sign_in"] or out["secret"] or details):
        return None
    return dict({k: v for k, v in out.items() if v}, details=list(details.values()))


def stand_in(sc):
    """What stood in for the real thing in a test that passed with it while its real check waits on the person ("Acme
    Cloud"), or None."""
    name = _words(sc.get("stand_in"), 60) if isinstance(sc, dict) else ""
    return name if name and your_step(sc) and any(
        isinstance(c, dict) and c.get("result") == "pass" for c in sc.get("checks") or []) else None


def settled(sc):
    """A test's result as it counts: one that passed only with a stand-in, or whose real check asks for something, is
    not proven, so it waits on the person's step whatever the pass called it. Not one the person settled."""
    if sc.get("result") == "pass" and sc.get("by") != "you" and (_words(sc.get("stand_in"), 60) or asks(sc)):
        return dict(sc, result="needs-you")
    return sc


def self_doable(scenario):
    """Whether a scenario waiting on the person (their step) waits on something Flow can do itself."""
    if not your_step(scenario):
        return False
    note = str(scenario.get("note") or "")
    return bool(SELF_STEP.search(note)) and not PERSON_STEP.search(note)


def unblocked(task_dir):
    try:
        data = json.loads((Path(task_dir) / UNBLOCKED).read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def given_details(sc, details):
    """The answers to what test `sc` asks for (asks `details`): [{id, label, value}], each on one line. Only what it
    asked for is kept; one that names nothing takes what to use in the person's own line (`use`)."""
    said = details if isinstance(details, dict) else {}
    out = []
    for d in (asks(sc) or {"details": [{"id": "use", "label": "What to use"}]}).get("details") or []:
        value = _words(said.get(d["id"]), DETAIL_TEXT)
        if value:
            out.append(dict(d, value=value))
    return out


def unblock(task_dir, sid, kind, value=None, summary=None, details=(), service=None):
    """Records what the person did so scenario `sid` can run (a stand-in allowed, a key or login given, or signed in on
    this computer), for the next test pass that runs it (step_lines). A given value goes to given/<sid>, readable by the
    owner only; `details` (given_details) are the names it asked for, never a secret. `setup` with `summary` is Flow's
    own setup for it (lib/flowunblock.py); it is never one of the kinds a person sends."""
    if kind not in UNBLOCK_KINDS and not (kind == SETUP and str(summary or "").strip()):
        raise ScenarioError("kind is one of %s" % ", ".join(UNBLOCK_KINDS))
    entry = {"kind": kind, "at": now()}
    if kind == SETUP:
        entry["summary"] = " ".join(str(summary).split())[:600]
    if details:
        entry["details"] = [dict(d) for d in details]
    if service:
        entry["service"] = service
    if kind == "details" and not details:
        raise ScenarioError("say what Flow should use")
    if kind == "login" or (kind == "sign-in" and value):
        value = str(value or "").strip()
        if not value or len(value) > 4000:
            raise ScenarioError("give the key or login Flow should use")
        folder = Path(task_dir) / "given"
        folder.mkdir(mode=0o700, exist_ok=True)
        path = folder / sid
        fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(value + "\n")
        entry["file"] = str(path)
    data = unblocked(task_dir)
    data[sid] = entry
    tmp = Path(task_dir) / (UNBLOCKED + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    os.replace(str(tmp), str(Path(task_dir) / UNBLOCKED))
    return entry


def given_parts(value):
    """The parts of a key or login the person gave that would give it away: each piece of 8 or more characters with a
    digit or a symbol in it, or of 16 or more, that is not an email address or a URL."""
    words = [w for w in value.split() if not re.match(r"^[a-z][a-z0-9+.-]*://", w, re.I)]
    pieces = {p.strip(",;\"'()[]{}<>") for w in words for p in re.split(r"[=:]", w)}
    return sorted(p for p in pieces if len(p) >= 8 and (len(p) >= 16 or re.search(r"[^A-Za-z]", p))
                  and not re.match(r"^[^@\s]+@[^@\s]+\.[A-Za-z]+$", p))


def given_in(task_dir, text):
    """The scenarios whose given key or login (given/<id>) shows in `text`: a PR or its commits must never carry one."""
    folder = Path(task_dir) / "given"
    found = []
    for f in sorted(folder.iterdir()) if folder.is_dir() else []:
        try:
            parts = given_parts(f.read_text())
        except (OSError, UnicodeDecodeError):
            continue
        if any(p in text for p in parts):
            found.append(f.name)
    return found


def step_lines(task_dir, last, only):
    """The test pass's lines for the scenarios it reruns (`only`) that the last pass (its scenarios, `last`) left
    waiting on the person: the steps Flow can do itself, to do this time, and what the person did for the others. A
    pass of every scenario is told of their sign-ins and names alone, so a check they made possible is not faked
    again."""
    given = unblocked(task_dir)
    if not only:
        only = [i for i, g in given.items() if isinstance(g, dict) and g.get("kind") in ("sign-in", "details")]
        last = [s for s in last or [] if str(s.get("id")) in only]
        only = [str(s.get("id")) for s in last]
        if not only:
            return []
    waiting = {str(s.get("id")): s for s in last or [] if your_step(s) and str(s.get("id")) in only}
    own = [(i, s) for i, s in waiting.items() if self_doable(s) and i not in given]
    lines = []
    if own:
        lines.append("- Steps the last pass left for the person that Flow can do itself. Do them yourself this time and "
                     "run each scenario for real; when one needs a fresh slot, run `flow stack reset` from this "
                     "worktree (its own slot only). Never mark one `needs-you` again for that step:")
        lines += ["  - %s: %s" % (i, " ".join(str(s.get("note") or "").split())[:600]) for i, s in own]
    done = [(i, given[i]) for i in only if isinstance(given.get(i), dict)]
    if done:
        lines.append("- What the person did so these scenarios can run (each waited on it before). Run each for real:")
        for i, g in done:
            was = " ".join(str((waiting.get(i) or {}).get("note") or "").split())[:400]
            secret = ("which Flow keeps and never shows you: put it in the slot's environment under the variable the "
                      "app reads with `flow stack env set <NAME> --given %s` from the worktree (a value of several "
                      "lines sets <NAME>_1, <NAME>_2, ...; run it again after a `flow stack reset`). Never look for, "
                      "print or copy the value itself" % i)
            if g.get("kind") == "login":
                what = "they gave the key or login it needed, " + secret
            elif g.get("kind") == "sign-in":
                service = g.get("service") or "the service it needs"
                what = ("they signed in to %s on this computer for this check, so its own command-line tool works as "
                        "them. Use that tool, never the stand-in, and only for this check. Never sign in or out, "
                        "switch account, change the tool's settings, or read, print or copy its credentials; touch "
                        "nothing there the check does not need, and remove what you made. If it is not signed in "
                        "after all, leave the scenario `needs-you` and say so in its note" % service)
                what += "%s, %s" % (". They also gave a secret it needed", secret) if g.get("file") else ""
            elif g.get("kind") == "details":
                what = "they said what to use for it"
            elif g.get("kind") == SETUP:
                what = ("Flow set up what it lacked, for this change only, in the scenario's own chat: %s. Use what "
                        "it set up (its notes are in %s), do not set it up again, and say in its note what stood in "
                        "for what" % (g.get("summary") or "see its notes",
                                      Path(task_dir) / "unblock" / i / "setup.json"))
            else:
                what = ("use a stand-in for what it needed: the stack's own mock (`flow stack mocks --json`) or one "
                        "you add (`flow stack mocks add`), and say in its note what the stand-in replaced")
            named = [d for d in g.get("details") or [] if isinstance(d, dict) and d.get("value")]
            if named:
                what += ". Use exactly what they named: %s" % "; ".join("%s: %s" % (d.get("label"), d["value"]) for d in named)
            lines.append("  - %s: %s.%s" % (i, what, " It waited on: %s" % was if was else ""))
    return lines


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def load(task_dir):
    try:
        data = json.loads((Path(task_dir) / FILE).read_text())
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    return {"scenarios": [s for s in data.get("scenarios") or [] if isinstance(s, dict) and s.get("id")],
            "checks": [c for c in data.get("checks") or [] if isinstance(c, dict) and c.get("id")]}


def save(task_dir, data):
    path = Path(task_dir) / FILE
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(str(tmp), str(path))


def next_id(items, prefix):
    used = [int(i["id"][len(prefix):]) for i in items if str(i.get("id", "")).startswith(prefix)
            and str(i["id"])[len(prefix):].isdigit()]
    return "%s%d" % (prefix, max(used + [0]) + 1)


def _text(value, limit=300):
    return " ".join(str(value).split())[:limit] if value is not None else ""


def _ids(value):
    return [str(v).strip() for v in value if isinstance(v, (str, int)) and str(v).strip()] \
        if isinstance(value, list) else []


def draft_input(words, check_of=None, correct=None, report=(), added=None, behaviours=(), criteria=(), decisions=(),
                kind="build", suite=False):
    """What the draft pass reads: the person's words, what they are adding to (a scenario, for a check; the draft
    they are correcting), and the card's scenarios, behaviours, acceptance criteria and decisions to link it to."""
    words = _text(words, 600)
    if not words:
        raise ScenarioError("say in a few words what to try")
    added = added or {"scenarios": [], "checks": []}
    given = {"words": words, "card_kind": kind, "suite": bool(suite), "asks_for": "check" if check_of else "scenario",
             "scenarios": [{k: sc.get(k) for k in ("id", "name", "did", "expected", "via", "result")
                            if sc.get(k) not in (None, "")} for sc in report if isinstance(sc, dict)]
             + [{"id": s["id"], "name": s.get("name"), "via": s.get("via"), "steps": s.get("steps")}
                for s in added["scenarios"] if s.get("status") == "kept"],
             "behaviours": [dict({"id": b.get("id"), "statement": b.get("statement")},
                                 **({"where": b["where"]} if b.get("where") else {}))
                            for b in behaviours if isinstance(b, dict) and b.get("id")],
             "criteria": [{"id": c.get("id"), "text": c.get("text")} for c in criteria if isinstance(c, dict) and c.get("id")],
             "decisions": [{"id": d.get("id"), "question": d.get("question"), "chosen": d.get("chosen")}
                           for d in decisions if isinstance(d, dict) and d.get("id")]}
    if check_of:
        known = {str(s.get("id")) for s in given["scenarios"]}
        if check_of not in known:
            raise ScenarioError("there is no scenario %s on this card to add a check to (%s)"
                                % (check_of, ", ".join(sorted(known)) or "none yet"))
        given["of"] = next(s for s in given["scenarios"] if str(s.get("id")) == check_of)
    if correct:
        was = find(added, correct)
        if not was:
            raise ScenarioError("there is no added case %s to correct" % correct)
        given["correcting"] = {k: v for k, v in was.items() if k not in ("status", "created", "kept", "added_by")}
        if CHECK_ID.match(correct):
            given["asks_for"] = "check"
            given["of"] = next((s for s in given["scenarios"] if str(s.get("id")) == was.get("of")), {"id": was.get("of")})
    return given


def parse(obj, given):
    """The draft pass's answer as the case to store: for a scenario {name, via, steps, checks, proves, decisions},
    for a check {what}. Links to ids the card does not have are dropped."""
    if not isinstance(obj, dict):
        raise ScenarioError("the answer is not a JSON object")
    if given.get("asks_for") == "check":
        c = obj.get("check") if isinstance(obj.get("check"), dict) else obj
        what = _text(c.get("what"))
        if not what:
            raise ScenarioError("the check says nothing to check")
        return {"what": what}
    s = obj.get("scenario") if isinstance(obj.get("scenario"), dict) else obj
    name = _text(s.get("name"), 120)
    steps = [_text(x, 200) for x in s.get("steps") or [] if _text(x, 200)] if isinstance(s.get("steps"), list) else []
    checks = [{"what": _text(c.get("what") if isinstance(c, dict) else c)} for c in s.get("checks") or []
              if _text(c.get("what") if isinstance(c, dict) else c)] if isinstance(s.get("checks"), list) else []
    if not name or not steps or not checks:
        raise ScenarioError("a scenario needs a name, its steps and at least one check")
    links = {str(x.get("id")) for x in given.get("behaviours", []) + given.get("criteria", [])}
    decided = {str(d.get("id")) for d in given.get("decisions", [])}
    via = s.get("via") if s.get("via") in VIA else ("suite" if given.get("suite") else "ui")
    return {"name": name, "via": via, "steps": steps[:12], "checks": checks[:8],
            "proves": [p for p in _ids(s.get("proves")) if p in links],
            # A decision id may name one of its expectations ("plan:Q1/E2").
            "decisions": [d for d in _ids(s.get("decisions")) if d.split("/E")[0] in decided]}


def find(data, case_id):
    return next((x for x in data["scenarios"] + data["checks"] if x.get("id") == case_id), None)


def store_draft(task_dir, drafted, given, check_of=None, correct=None):
    """Keeps the drafted case as a draft (a correction replaces the draft it corrects, under the same id) and
    returns it."""
    data = load(task_dir)
    words = given["words"]
    if correct:
        was = find(data, correct)
        item = dict(was, **drafted)
        item.update({"status": "draft", "corrections": (was.get("corrections") or []) + [words]})
        item.pop("kept", None)
        key = "checks" if CHECK_ID.match(correct) else "scenarios"
        data[key] = [item if x.get("id") == correct else x for x in data[key]]
    elif check_of:
        item = dict(drafted, id=next_id(data["checks"], check_of + "+"), of=check_of, asked=words, status="draft",
                    added_by="you", created=now())
        data["checks"].append(item)
    else:
        item = dict(drafted, id=next_id(data["scenarios"], "H"), asked=words, status="draft", added_by="you",
                    created=now())
        data["scenarios"].append(item)
    save(task_dir, data)
    return item


def keep(task_dir, case_id, by=None):
    """Keeps a drafted case. `by` is who added it: "flow" for a test Flow wrote itself to show a behaviour working
    (bin/flow show_scenarios); left out, it stays as drafted (the person's words: "you")."""
    data = load(task_dir)
    item = find(data, case_id)
    if not item:
        raise ScenarioError("there is no added case %s on this card" % case_id)
    item.update({"status": "kept", "kept": now()})
    if by:
        item["added_by"] = by
    save(task_dir, data)
    return item


# The words Flow drafts a test from when it shows a behaviour working (bin/flow show_scenarios): a case kept before
# `added_by` said "flow" is Flow's when it was asked in these words, which a person would not type.
FLOW_ASKED = re.compile(r"^Show in the running app\b")


def added_by(item):
    """Who added a case: "flow" (a test Flow wrote itself to show a behaviour working) or "you" (the person's words).
    An older Flow test kept as "you" is Flow's when its words are the ones Flow writes (FLOW_ASKED)."""
    if not isinstance(item, dict):
        return "you"
    if item.get("added_by") == "flow" or FLOW_ASKED.match(str(item.get("asked") or "")):
        return "flow"
    return "you"


def remove(task_dir, case_id):
    """Takes an added case off the card; a scenario's own checks go with it."""
    data = load(task_dir)
    item = find(data, case_id)
    if not item:
        raise ScenarioError("there is no added case %s on this card" % case_id)
    data["scenarios"] = [s for s in data["scenarios"] if s.get("id") != case_id]
    data["checks"] = [c for c in data["checks"] if c.get("id") != case_id and c.get("of") != case_id]
    save(task_dir, data)
    return item


def kept(task_dir):
    """The kept scenarios and checks: what every test pass runs from now on."""
    data = load(task_dir)
    return ([s for s in data["scenarios"] if s.get("status") == "kept"],
            [c for c in data["checks"] if c.get("status") == "kept"])


def prompt_lines(task_dir, only=None, suite=False, command=False):
    """The test pass's lines for the cases the person added: each kept scenario to run under its own id, and each
    kept check to add to its scenario's `checks`. `suite`: there is no app to run; `command`: nor tests, only the
    project's own command."""
    scenarios, checks = kept(task_dir)
    if only:
        scenarios = [s for s in scenarios if s["id"] in only]
        checks = [c for c in checks if c.get("of") in only]
    lines = []
    if scenarios:
        lines.append("- Scenarios the person added (run each one too, under its own id, with these steps and checks; "
                     "report each check in its `checks` with its own result, keep `added_by` \"you\", and copy its "
                     "`proves` and `decisions`)%s:" % (
                         ". With no app to run, run the project's own command in the copy for each"
                         if command else
                         ". With no app to run, write each as a small test in the suite copy and run it there"
                         if suite else ""))
        for s in scenarios:
            lines.append("  - %s" % json.dumps({k: s.get(k) for k in ("id", "name", "via", "steps", "checks", "proves",
                                                                         "decisions")}))
    if checks:
        lines.append("- Checks the person added to scenarios (check each whenever its scenario runs `of`, and report "
                     "it in that scenario's `checks` with its own result and its `added` id copied, whatever words "
                     "you report it in):")
        for c in checks:
            lines.append("  - %s" % json.dumps({"of": c.get("of"), "added": c.get("id"), "what": c.get("what")}))
    return lines


def _same_words(v):
    return " ".join(str(v or "").split()).lower()


def check_reported(check, scenario):
    """Whether a pass reported a kept check (`check`, an item of kept()[1]) on its scenario (a report's scenario):
    by the id the pass was asked to copy (`added`), or, from a pass that did not copy it, in the same words."""
    reported_checks = [c for c in (scenario or {}).get("checks") or [] if isinstance(c, dict)]
    return any(c.get("added") == check.get("id") for c in reported_checks) or \
        any(_same_words(c.get("what")) == _same_words(check.get("what")) for c in reported_checks)


def view(task_dir):
    """The added cases as status shows them: drafts and kept ones, newest last, each with who added it (`added_by`,
    "you" or "flow")."""
    data = load(task_dir)
    shown = ("id", "name", "via", "steps", "checks", "proves", "decisions", "asked", "status", "created", "kept",
             "corrections", "of", "what")
    return {key: [dict({k: x[k] for k in shown if x.get(k) not in (None, "", [])}, added_by=added_by(x))
                  for x in data[key]] for key in ("scenarios", "checks")}


# ------------------------------------------------------------------------------------- what the tester reported

# The test pass's structured channel (lib/flowtestmcp.py): the tester calls scenario_started and scenario_result, and
# this file, in the task folder, says exactly where the pass is. What the tester writes in the progress file and says
# in its own output is read only when it never called them this pass (an older engine, another tool).
REPORTED = "test-reported.json"
REPORTED_SPEC = "test-reported.spec.json"


def reported(path, token):
    """This pass's reports so far from the structured channel's file (`path`), or None when the tester has reported
    nothing this pass (no file, an earlier pass's, nothing in it yet). `token` names the pass (bin/flow run_test)."""
    if not token:
        return None
    try:
        state = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(state, dict) or state.get("pass") != token:
        return None
    if not isinstance(state.get("scenarios"), dict):
        state["scenarios"] = {}
    if not state["scenarios"] and not isinstance(state.get("chosen"), dict):
        return None
    return state


def results_said(said):
    """{id: result} that the structured reports give."""
    return {str(i).upper(): sc["result"] for i, sc in ((said or {}).get("scenarios") or {}).items()
            if isinstance(sc, dict) and sc.get("result") in RESULT_WORDS}


def this_pass(path, since=None, said=None):
    """{id: result} this pass has so far, for status's `running.progress`: what the tester reported (reported), over
    what this pass's part of the progress file gives (never an earlier pass's lines: they read as "4 of 4 done" while
    a retest is still setting up)."""
    done = progress_of(_this_pass(path, since))
    done.update(results_said(said))
    return done


def counted(path, expected, since=None, output=None, said=None):
    """How far a running pass is, for its progress line ("3 of 8 scenarios"): the scenarios it has to report that have
    a result, from what the tester reported (`said`, reported()) and its progress file. A file last written before
    `since` (the pass's start) counts none yet; then, or while the file has no result for this pass, the results the
    tester's own output gives (`output`, its log: heard)."""
    if not expected:
        return None
    done = progress_of(_this_pass(path, since))
    if not done and output and not said:
        done = progress_of(heard(output, [i for i in expected]))
    done.update(results_said(said))
    return sum(1 for i in expected if str(i).upper() in done), len(expected), "scenarios"


def tried(path, expected, since=None, running=True, output=None, began=None, said=None, names=None):
    """What a running pass is doing, for its progress panel: {unit: "scenarios", now, listed, items: [{id, name,
    state}]}, `listed` when the pass has a list of scenarios to work through (`expected`).
    `expected` is [(id, name)], the scenarios it has to report (the plan's and the person's cases; none on a PR under
    review, whose pass picks its own); the progress file adds the others it names, with the name it gives them. A
    scenario's state is its result so far (pass, fail, needs-you, untestable), `trying` for the one being tried, else
    `waiting`. `now` is setup (no scenario started yet: the pass is setting up the app and its data), trying, report
    (every scenario it has to report has a result: it writes the report), or done (`running` false: the pass ended).
    A file last written before `since` (the pass's start) counts as none yet. Only what is below the file's last
    `- Rerunning:` line is this pass's, when it has one (a rerun reuses the earlier pass's file).
    `said` is what the tester reported through Flow's tools this pass (reported()): exact, so it decides each
    scenario's state and the one being tried; the file only adds what it never reported.
    `output` is the tester's log: while neither has a result for this pass, what the tester said in its own output
    stands in for them (heard). With none, a pass that has run SETUP_S since `began` and still writes output is past
    its setup: `now` is trying, with no scenario named. `names` ({id: name}) names any other scenario the pass
    reports (one a review's earlier pass named), so no item is a bare id when Flow knows its name."""
    text = _this_pass(path, since)
    busy = False
    if output and expected and not said and not progress_of(text):
        words = heard(output, [i for i, _ in expected])
        text = "\n".join(x for x in (text, words) if x)
        busy = writing(output, began)
    return _tried(text, expected, running, busy, said, names)


def _this_pass(path, since=None):
    """The part of a progress file that is this pass's: all of it, or what is below its last `- Rerunning:` line; ""
    when it was last written before `since`."""
    text = _since(path, since)
    ids, _, rest = chosen(text)
    return text if ids is None else rest


# ------------------------------------------------------------------------------------------------ the tester's output

# A tester that reports its results only in its own output, never in the progress file, leaves the card on "Setting
# up" for the whole pass. Its log (logs/test-<time>.log, written as text from its stream: bin/flow pump_stream) is
# the stand-in: conservative patterns over its own words only, never a tool it called or what came back.
TEST_LOG = re.compile(r"^test-\d{8}-\d{6}\.log$")
# Each read takes at most this much of what the log gained since the last (the rest on the next).
OUTPUT_READ = 4 * 1024 * 1024
# A line of the log that is not the tester's own words: a tool it called ("* Bash: ..."; a bullet naming a scenario,
# "* T3: pass", is its words), or what came back ("  -> ...", and the lines under it).
NOT_SAID = re.compile(r"^(?:\* (?![THX]\d+\b)\S+: |  -> |     )", re.I)
# Scenario ids one after another: "T2, T7 and T9", "T3/T4".
SAID_IDS = re.compile(r"(?<![\w+\-])([THX]\d+(?:\s*(?:,|/|&|\band\b)\s*[THX]\d+)*)(?![\w+])", re.I)
SAID_FILLER = re.compile(r"(?:(?:all|both|have|has|now|also)\s+){0,2}", re.I)
# A result named after ids anywhere in a sentence: past tense only ("so T3 passed", "T3 and T4 both failed").
SAID_PAST = re.compile(r"\s+(?:(?:all|both|have|has|also|now)\s+){0,2}(?:(passed)|(failed))(?![\w-])", re.I)
# ... unless the sentence only wonders ("check whether T3 passed").
SAID_IF = re.compile(r"\b(?:if|whether|unless|until|once|when|why|how)\s+$", re.I)
# Starting on a scenario: "Now testing T5", "Moving on to T5", "Next: scenario T5".
SAID_START = re.compile(r"(?<![\w-])(?:test(?:ing)?|try(?:ing)?|run(?:ning)?|start(?:ing)?(?: on| with)?|moving on to|"
                        r"on to|next(?: is| up)?:?)\s+(?:scenario\s+|case\s+)?([THX]\d+)(?![\w+])", re.I)
# The progress a log has been read to: {path: [offset, in its output yet, [(id, result or None)]]}.
_HEARD = {}


def _said(line):
    """[(id, result or None)] that one line of the tester's own words gives: its results ("T3 passed", "- T3: fail",
    "T2, T7, T9 passed"), else a scenario it starts on ("Now testing T5"), with None."""
    line = ANSI_CODE.sub("", line).rstrip()
    if not line.strip() or NOT_SAID.match(line):
        return []
    lead = PROGRESS_LEAD.match(line).group(0)
    rest = line[len(lead):]
    m = SAID_IDS.match(rest)
    if m:
        after = rest[m.end():]
        at = SAID_FILLER.match(after, PROGRESS_SEP.match(after).end()).end()
        found = PROGRESS_RESULT.match(after, at)
        if found:
            return [(i.upper(), _result(found)) for i, _ in PROGRESS_ID.findall(m.group(1))]
    out = []
    for m in SAID_IDS.finditer(line):
        past = SAID_PAST.match(line, m.end())
        if past and not SAID_IF.search(line, 0, m.start()):
            out += [(i.upper(), "pass" if past.group(1) else "fail") for i, _ in PROGRESS_ID.findall(m.group(1))]
    if out:
        return out
    m = SAID_START.search(line)
    if m:
        return [(m.group(1).upper(), None)]
    m = PROGRESS_ID.match(rest)
    if "#" in lead and m and not m.group(2):  # a heading for it: "## T5 Export members"
        return [(m.group(1).upper(), None)]
    return []


def heard(log, ids):
    """What the tester's own output (`log`) says of the scenarios `ids`, as the lines a progress file would have:
    "- T3: pass" for each result it gives, "- T5" when it starts on one, in the order it says them; "" when it says
    nothing. Read as the log grows, each part once."""
    if not log:
        return ""
    key = str(log)
    try:
        size = os.path.getsize(key)
    except OSError:
        return ""
    seen = _HEARD.get(key)
    if not seen or size < seen[0]:
        seen = _HEARD[key] = [0, False, []]
    if size > seen[0]:
        try:
            with open(key, "rb") as f:
                f.seek(seen[0])
                chunk = f.read(min(size - seen[0], OUTPUT_READ))
        except OSError:
            chunk = b""
        whole = chunk.rfind(b"\n") + 1  # a line still being written waits for the next read
        if not whole and len(chunk) >= OUTPUT_READ:
            whole = len(chunk)
        seen[0] += whole
        for line in chunk[:whole].decode("utf-8", "replace").splitlines():
            if not seen[1]:
                # The prompt comes first, and names the scenarios too: only what follows "--- output ---" is said.
                seen[1] = line.strip() == "--- output ---"
                continue
            seen[2] += _said(line)
    want = {str(i).upper() for i in ids}
    return "\n".join("- %s: %s" % (i, r) if r else "- %s" % i for i, r in seen[2] if i in want)


# How long a tester usually takes to set up the app and its data: a pass still writing output after this long is
# trying its scenarios, though it has named none yet.
SETUP_S = 600
# Output within this long counts as still coming (lib/flowprogress.py STALL_S).
QUIET_S = 300


def writing(log, began, now=None):
    """Whether the tester is past its setup and still at work: its pass began SETUP_S ago or more and its log was
    written in the last QUIET_S."""
    now = time.time() if now is None else now
    try:
        written = os.path.getmtime(str(log))
    except (OSError, TypeError):
        return False
    return bool(began) and now - began >= SETUP_S and now - written < QUIET_S


def test_log(logs, since=None):
    """The newest test pass's log in a task's logs folder (one written since `since`), or None."""
    best, path = 0, None
    try:
        for e in os.scandir(str(logs)):
            if TEST_LOG.match(e.name):
                m = e.stat().st_mtime
                if m > best and (not since or m >= since):
                    best, path = m, e.path
    except OSError:
        pass
    return path


def _since(path, since=None):
    """A progress file's text, or "" when there is none or it was last written before `since`."""
    try:
        if not since or Path(path).stat().st_mtime >= since:
            return Path(path).read_text(errors="replace")
    except OSError:
        pass
    return ""


def _stamp(epoch):
    """An epoch time as progress.json writes times: local, with its offset ("2026-12-18T18:44:23+08:00")."""
    z = time.strftime("%z", time.localtime(epoch))
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(epoch)) + (z[:3] + ":" + z[3:] if len(z) == 5 else "")


def _tried(text, expected, running=True, busy=False, said=None, known=None):
    results = progress_of(text)
    named, last = _outline(text)
    order = list(dict.fromkeys(str(i).upper() for i, _ in expected))
    names = {str(i).upper(): _plain(n) for i, n in expected if n}
    started = {}
    reports = (said or {}).get("scenarios") or {}
    if reports:
        # What the tester reported is exact: its results win, and the one it says it is on is the one being tried
        # (none between two scenarios), never a guess from the file's last line.
        for sid in list((said or {}).get("order") or []) + [i for i in reports if i not in (said or {}).get("order", [])]:
            sc = reports.get(sid)
            if not isinstance(sc, dict):
                continue
            sid = str(sid).upper()
            if sc.get("result") in RESULT_WORDS:
                results[sid] = sc["result"]
            if sc.get("name") and not named.get(sid):
                named[sid] = _plain(sc["name"])
            elif sid not in named:
                named[sid] = None
            if isinstance(sc.get("started"), (int, float)):
                started[sid] = sc["started"]
        cur = str((said or {}).get("current") or "").upper() or None
        if cur and not (reports.get(cur) or {}).get("result"):
            results.pop(cur, None)  # started again after a result the file has: it is being tried now
        else:
            cur = None
    for sid in list(named) + list(results):
        if sid not in order:
            order.append(sid)
        if not names.get(sid) and named.get(sid):
            names[sid] = named[sid]
    for sid in order:
        if not names.get(sid) and (known or {}).get(sid):
            names[sid] = _plain(known[sid])
    left = [i for i in order if i not in results]
    if not running:
        now = "done"
    elif not named and not results:
        # Nothing said of any scenario, but still at work long past a usual setup (tried's `busy`): it is trying them.
        now = "trying" if busy else "setup"
    elif expected and not left:
        now = "report"
    else:
        now = "trying"
    current = None
    if now == "trying" and reports:
        current = cur
    elif now == "trying" and (named or results):
        current = last if last and last not in results else (left[0] if expected and left else None)
    items = []
    for i in order[:60]:
        item = {"id": i, "name": names.get(i), "state": results.get(i) or ("trying" if i == current else "waiting")}
        if i == current and i in started:
            item["started"] = _stamp(started[i])
        items.append(item)
    return {"unit": "scenarios", "now": now, "listed": bool(expected), "items": items}


# A test pass that follows a finished pass on older code reruns only the scenarios the changes since could affect
# (bin/flow retest_scope, the implement-plan skill's test mode). Before its first scenario it writes its choice in the
# progress file it reuses: "- Rerunning: T3, T7, X2", then one "- Keeping T1: <why>" per scenario it keeps. What the
# file says above that line is the earlier pass's; this pass's results are below it.
RERUNNING = re.compile(r"^[\s>*_`#\-]*rerunning\b[\s*_`]*:?(.*)$", re.I)
KEEPING = re.compile(r"^[\s>*_`#\-]*keeping\b[\s*_`]*([THX]\d+)\b[\s*_`]*[:,\-–—]?\s*(.*)$", re.I)


def chosen(text):
    """A scoped pass's choice in its progress file's text: (the ids it reruns, {kept id: why}, the text below the
    choice, where this pass's results are), or (None, {}, "") before it has chosen. The last choice counts."""
    lines = ANSI_CODE.sub("", text or "").splitlines()
    at = next((i for i in range(len(lines) - 1, -1, -1) if RERUNNING.match(lines[i])), None)
    if at is None:
        return None, {}, ""
    ids = [m.group(1).upper() for m in PROGRESS_ID.finditer(RERUNNING.match(lines[at]).group(1)) if not m.group(2)]
    kept = {}
    for line in lines[at + 1:]:
        m = KEEPING.match(line)
        if m:
            kept[m.group(1).upper()] = m.group(2).strip().rstrip(".") or None
    return list(dict.fromkeys(ids)), kept, "\n".join(lines[at + 1:])


def retest_progress(path, named, since=None, running=True, said=None):
    """How far a pass that reruns only what the changes could affect is: ((done, of, "scenarios") or None, detail).
    `named` is [(id, name)] for every scenario the card has. The detail is tried()'s, over the scenarios it chose to
    rerun, with `retest`: {of: how many scenarios there are, rerun: how many of them it reruns, or None while it is
    still choosing}. Both are counted from one set, the card's scenarios and any the pass chose besides (one it adds
    for something no scenario covers yet), so it never reruns more than there are. Its choice and results come from
    what the tester reported (`said`: scenarios_chosen, scenario_result), else from its progress file."""
    ids, _, rest = chosen(_since(path, since))
    picked = (said or {}).get("chosen")
    if isinstance(picked, dict) and isinstance(picked.get("rerun"), list):
        ids = list(dict.fromkeys(str(i).upper() for i in picked["rerun"]))
    names = dict((str(i).upper(), n) for i, n in named)
    if ids is None:
        return None, {"unit": "scenarios", "now": "setup" if running else "done", "listed": False, "items": [],
                      "retest": {"of": len(names), "rerun": None}}
    detail = _tried(rest, [(i, names.get(i)) for i in ids], running, said=said)
    # Only the chosen ones: a scenario the pass mentions below its choice is not one more to rerun.
    detail["items"] = [x for x in detail["items"] if x["id"] in ids]
    detail["retest"] = {"of": len(set(names) | set(ids)), "rerun": len(ids)}
    done = progress_of(rest)
    done.update(results_said(said))
    return (sum(1 for i in ids if i in done), len(ids), "scenarios") if ids else None, detail


# What makes the changes since the last pass too broad to pick scenarios from: then every scenario runs again.
DEPENDENCY_FILES = {"package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml",
                    "bun.lockb", "requirements.txt", "pipfile", "pipfile.lock", "poetry.lock", "pyproject.toml", "uv.lock",
                    "setup.py", "setup.cfg", "go.mod", "go.sum", "cargo.toml", "cargo.lock", "gemfile", "gemfile.lock",
                    "composer.json", "composer.lock", "mix.exs", "mix.lock", "pom.xml", "build.gradle",
                    "build.gradle.kts", "gradle.lockfile", "packages.lock.json", "podfile.lock"}
DEPENDENCY_NAME = re.compile(r"^requirements[\w.-]*\.(?:txt|in)$|\.csproj$", re.I)
MIGRATION = re.compile(r"(?:^|/)(?:migrations?|migrate|alembic|flyway|liquibase)/|\.sql$|(?:^|/)schema\.(?:prisma|rb)$"
                       r"|(?:^|/)db/schema", re.I)
CONFIG = re.compile(r"(?:^|/)(?:config|configs|conf|settings)(?:/|\.[\w]+$)|(?:^|/)\.env[\w.-]*$"
                    r"|(?:^|/)(?:docker-)?compose[\w.-]*\.ya?ml$|(?:^|/)Dockerfile[\w.-]*$|(?:^|/)[\w.-]+\.config\.[cm]?[jt]s$"
                    r"|(?:^|/)tsconfig[\w.-]*\.json$|(?:^|/)(?:helm|k8s|kubernetes|deploy|infra)/", re.I)
SHARED = re.compile(r"(?:^|/)(?:shared|common|core|utils?|middlewares?)/", re.I)
# Docs and the repository's own tests never make a change broad: the app does not run them.
NOT_CODE = re.compile(r"\.(?:md|mdx|rst|txt|adoc)$|(?:^|/)(?:docs?|tests?|spec|__tests__|e2e)/|(?:^|/)[^/]*[._-]"
                      r"(?:test|spec)\.[\w]+$|(?:^|/)test_[^/]+$|(?:^|/)(?:LICENSE|CHANGELOG|README)[^/]*$", re.I)
# More code files than this changed since the last pass: too many to pick scenarios from with confidence.
BROAD_FILES = 25


def broad_change(files):
    """Why the changed files (paths in the repository) are too broad to rerun only some scenarios, in a few plain
    words ("dependencies changed (package-lock.json)"), or None when they can be scoped. Dependencies and lockfiles,
    migrations, configuration and shared code reach every scenario; so do more than BROAD_FILES code files."""
    code = [f for f in files if not NOT_CODE.search(f)]
    name = lambda f: f.rsplit("/", 1)[-1]  # noqa: E731
    for among, test, words in ((files, lambda f: name(f).lower() in DEPENDENCY_FILES or DEPENDENCY_NAME.search(name(f)),
                                "dependencies changed"),
                               (code, MIGRATION.search, "a database migration changed"),
                               (code, CONFIG.search, "configuration changed"),
                               (code, SHARED.search, "shared code changed")):
        hit = next((f for f in among if test(f)), None)
        if hit:
            return "%s (%s)" % (words, name(hit))
    if len(code) > BROAD_FILES:
        return "%d files changed, too many to pick from" % len(code)
    return None


# What ends a name a progress file gives after a scenario's id: a colon, a table's next cell, an arrow, a dash
# between spaces, a bracket.
NAME_END = re.compile(r"\s*(?:[:|→\[(]|=>|\s[-–—]\s)")
# A path on this machine, which a name the agent wrote may hold and the app never shows.
LOCAL_PATH = re.compile(r"(?:~|/(?:Users|home|private|tmp|var|opt|Volumes|root))/\S*")


def _after_id(rest, m):
    """What a progress line says of a scenario after its id (`m`, PROGRESS_ID's match in `rest`), past a note in
    brackets (PROGRESS_NOTE)."""
    after = rest[m.end():]
    note = PROGRESS_NOTE.match(after)
    if not note:
        return after
    words = note.group(1) if note.group(1) is not None else note.group(2)
    return after if PROGRESS_RESULT.match(words, PROGRESS_FILLER.match(words).end()) else after[note.end():]


def _plain(name):
    name = LOCAL_PATH.sub("", ANSI_CODE.sub("", str(name or ""))).strip(" \t*_`#.,;:-–—")
    return re.sub(r"\s+", " ", name)[:80] or None


def _outline(text):
    """The scenarios a progress file names, in the order it first names them, each with the name its line gives
    ("## T3 Sign up with an email", "| T3 | Sign up |"), or None ("- T3: pass, ..."), and the last one it named."""
    named, last = {}, None
    for line in ANSI_CODE.sub("", text).splitlines():
        lead = PROGRESS_LEAD.match(line).group(0)
        rest = line[len(lead):]
        m = PROGRESS_ID.match(rest)
        if not m or m.group(2):
            continue
        sid, after = m.group(1).upper(), _after_id(rest, m)
        last = sid
        start = PROGRESS_SEP.match(after).end()
        name = None
        if not PROGRESS_RESULT.match(after, PROGRESS_FILLER.match(after, start).end()):
            words = after[start:]
            end = NAME_END.search(words)
            name = _plain(words[:end.start()] if end else words)
        if not named.get(sid):
            named[sid] = name
    return named, last


def progress(path):
    """The results a running pass has recorded so far in its progress file: {scenario id: result}."""
    try:
        text = Path(path).read_text(errors="replace")
    except OSError:
        return {}
    return progress_of(text)


def _result(m):
    """pass, fail, needs-you or untestable, from a PROGRESS_RESULT match."""
    return next(RESULT_WORDS[i] for i in range(4) if m.group(i + 1))


def progress_of(text):
    """{scenario id: result} from a progress file's text: each line that starts with an id and gives its result, or a
    line starting with an id alone (a heading) followed by a line that gives it ("Result: pass"). A scenario's own
    line wins over its checks' (T3+1); a later line wins over an earlier one."""
    own, checks = {}, {}
    waiting = None  # an id whose line gave no result yet: the lines under it may
    for line in ANSI_CODE.sub("", text).splitlines():
        lead = PROGRESS_LEAD.match(line).group(0)
        rest = line[len(lead):]
        m = PROGRESS_ID.match(rest)
        if m:
            sid, into = m.group(1).upper(), (checks if m.group(2) else own)
            after = _after_id(rest, m)
            # The result right after the id is the one meant ("T3: fail, it passes nothing"); else the line's last
            # ("T10 invalid email fails validation → pass"); else a mark before the id ("- ✅ T3 Export").
            first = PROGRESS_RESULT.match(after, PROGRESS_SEP.match(after).end())
            found = first or (list(PROGRESS_RESULT.finditer(after)) or [None])[-1] or PROGRESS_RESULT.search(lead)
            if found:
                into[sid] = _result(found)
                waiting = None
            else:
                waiting = (sid, into)
            continue
        if waiting is None:
            continue
        if lead.lstrip().startswith("#"):  # another heading: the scenario above said nothing
            waiting = None
            continue
        # "Result: pass", or a line that is the result ("**PASS**", "✅ Passed", "✅"); never a mention in a sentence.
        label = PROGRESS_LABEL.match(rest)
        found = PROGRESS_RESULT.match(rest, label.end()) if label else (
            PROGRESS_RESULT.match(rest) or (PROGRESS_RESULT.search(lead) if not rest.strip() else None))
        if found:
            sid, into = waiting
            into[sid] = _result(found)
            waiting = None
    return dict(checks, **own)


# ------------------------------------------------------------------------------------------- scenario identity

# A scenario's id (T3, X2, H1) is a place in one test pass's list, and a pass that runs every scenario again may number
# them anew. Everything that names a scenario by its id (a walkthrough item's `scenarios`, a Feel row's `scenario`, a
# finding's confirmation, a show-plan link, a kept result) was made against the scenario that id meant then. The
# registry (scenarios.json in the task folder) says what each id means now, and since when:
#   {"v": 1, "next": {"T": 10, "X": 9}, "items": {"T3": {"name", "did", "via", "kind", "since", "epoch", "retired",
#    "fixed"?, "seeded"?}}}
# Written after each accepted test report (record()). An id the report gives to another scenario than the registry's
# (neither the same name nor alike words: lib/flowcarry.py tier b) starts a new epoch: `since` moves to that report's
# time and `epoch` counts up. A link counts only when it was made after its scenario's current `since` (link_holds),
# so an item never shows another test's picture; it loses the link instead. Ids the card owns outright never change
# meaning (`fixed`): the plan's own scenarios and the person's (H1, ...).
# A card from before the registry gets one seeded from its report, with `since` the report's time and `seeded`: a link
# made before that is of unknown age, and holds only when its words are about that scenario (trusted_link).
REGISTRY = "scenarios.json"
OWN_ID = re.compile(r"^([A-Z]{1,3})(\d{1,4})$")
PERSON_ID = re.compile(r"^H\d+$")
REGISTRY_TEXT = 300
REPORT_BLOCK = re.compile(r"^```json[^\n]*\n(.*?)\n```", re.S | re.M)
# What a scenario tests: what the change does, or existing behaviour the change must keep.
SCENARIO_KINDS = ("change", "existing")


def report_scenarios(path):
    """The scenarios of a test report (its last JSON block), or [] when there is none."""
    try:
        blocks = REPORT_BLOCK.findall(Path(path).read_text())
        data = json.loads(blocks[-1]) if blocks else {}
    except (OSError, ValueError):
        return []
    found = data.get("scenarios") if isinstance(data, dict) else None
    return [s for s in found if isinstance(s, dict) and s.get("id")] if isinstance(found, list) else []


def when(value):
    """A time as seconds since the epoch, from what Flow writes: a number, an ISO time with or without its offset
    ("2026-12-19T09:30:00", "2026-12-19T09:30:00+08:00", "...Z"), or the walkthrough's "2026-12-19 09:30". None for
    anything else."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    import datetime
    text = str(value or "").strip().replace("Z", "+00:00")
    if not text:
        return None
    try:
        dt = datetime.datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is not None:
        return dt.timestamp()
    return time.mktime(dt.timetuple()) + dt.microsecond / 1e6


def _entry(sc, at, epoch=1, seeded=False, fixed=False):
    out = {"name": _text(sc.get("name"), REGISTRY_TEXT), "did": _text(sc.get("did"), REGISTRY_TEXT),
           "via": sc.get("via") if sc.get("via") in VIA + ("command",) else None,
           "kind": sc.get("kind") if sc.get("kind") in SCENARIO_KINDS else None,
           "since": at, "epoch": epoch, "retired": False}
    if seeded:
        out["seeded"] = True
    if fixed:
        out["fixed"] = True
    return out


def ran(sc):
    """Whether a reported scenario ran at all: a skipped pass's stand-in ("not run") has no identity to keep."""
    return not (sc.get("result") == "untestable" and _text(sc.get("did")) in ("", "not run")
                and _text(sc.get("actual")) in ("", "not run"))


def _next(items):
    out = {}
    for sid in items:
        m = OWN_ID.match(sid)
        if m:
            out[m.group(1)] = max(out.get(m.group(1), 1), int(m.group(2)) + 1)
    return out


def _stamp_of(path):
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(Path(path).stat().st_mtime))
    except OSError:
        return None


def registry(task_dir):
    """What each scenario id of the card means now: {"v", "next", "items": {id: entry}}, each entry with its `id`.
    Read from scenarios.json; a card from before it gets one seeded in memory from its record of tests (`seeded`
    entries, `since` the last report's time), written only when the next report is accepted. Never fails: {} items
    without a result."""
    try:
        data = json.loads((Path(task_dir) / REGISTRY).read_text())
    except (OSError, ValueError):
        data = None
    if isinstance(data, dict) and isinstance(data.get("items"), dict):
        items = {str(k): dict(v, id=str(k)) for k, v in data["items"].items() if isinstance(v, dict)}
        return {"v": 1, "next": _next(items), "items": items}
    import flowproof
    kept = Path(task_dir) / flowproof.RECORD
    at = _stamp_of(kept if kept.exists() else Path(task_dir) / "test-report.md")
    items = {}
    for sc in flowproof.scenarios(task_dir):
        sid = str(sc["id"])
        if OWN_ID.match(sid) and ran(sc):
            items[sid] = dict(_entry(sc, at, seeded=True, fixed=bool(PERSON_ID.match(sid))), id=sid)
    return {"v": 1, "next": _next(items), "items": items}


def same_scenario(entry, sc):
    """Whether a reported scenario is the one a registry entry is: the same name, or, reworded, names alike enough for
    a match further along (lib/flowcarry.py tier b's far bar) and alike with what each did (its near bar). Strict on
    purpose: scenarios of one change share its words ("order", "search"), and calling two of them the same would
    show one's picture under the other's rows, where calling them different only drops a link."""
    import flowcarry as fc
    name, was = _text(sc.get("name"), REGISTRY_TEXT), entry.get("name") or ""
    if fc.same_words(was) and fc.same_words(was) == fc.same_words(name):
        return True
    whole = lambda x, did: "%s. %s" % (x, did or "")  # noqa: E731
    return fc.similarity(was, name) >= fc.SIMILAR_FAR and fc.similarity(
        whole(was, entry.get("did")), whole(name, _text(sc.get("did"), REGISTRY_TEXT))) >= fc.SIMILAR_NEAR


def record(task_dir, scenarios, at=None, fixed=(), full=False, before=None, began=None):
    """Keeps what each id of an accepted test report means (`scenarios`, its list) in scenarios.json, and returns the
    ids whose meaning changed: [{"id", "was", "now", "epoch"}]. `at` is when the report was accepted (now); `fixed`,
    the ids the card owns outright (the plan's scenarios; the person's H ids always are). `full`: the pass ran every
    scenario, so an id it no longer reports is retired (never given to another scenario). `before` is the registry
    as it was before this report replaced the last one (registry(), read then, seeded from the last report on a card
    from before the registry); else it is read now. `began`: when the pass that wrote it started, kept on an id that
    takes another meaning, since a recording named after it is of that meaning from then (media_holds)."""
    reg = before if isinstance(before, dict) else registry(task_dir)
    items = {k: {f: v for f, v in e.items() if f != "id"} for k, e in (reg.get("items") or {}).items()}
    at = at or now()
    fixed = {str(i) for i in fixed or ()}
    changed, seen = [], set()
    for sc in scenarios or []:
        sid = str(sc.get("id") or "") if isinstance(sc, dict) else ""
        if not OWN_ID.match(sid) or not ran(sc) or sid in seen:
            continue
        seen.add(sid)
        owned = sid in fixed or bool(PERSON_ID.match(sid))
        was = items.get(sid)
        if was is None:
            items[sid] = _entry(sc, at, fixed=owned)
            continue
        if owned or same_scenario(was, sc):
            # The same scenario, perhaps reworded: its latest words, its identity as it was.
            kept = _entry(sc, was.get("since"), epoch=was.get("epoch") or 1, seeded=bool(was.get("seeded")),
                          fixed=owned or bool(was.get("fixed")))
            kept["kind"] = kept["kind"] or was.get("kind")
            items[sid] = kept
            continue
        items[sid] = dict(_entry(sc, at, epoch=int(was.get("epoch") or 1) + 1), **({"began": began} if began else {}))
        changed.append({"id": sid, "was": was.get("name") or "", "now": items[sid]["name"],
                        "epoch": items[sid]["epoch"]})
    if full:
        for sid, e in items.items():
            if sid not in seen:
                e["retired"] = True
    data = {"v": 1, "next": _next(items), "items": items}
    path = Path(task_dir) / REGISTRY
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(str(tmp), str(path))
    return changed


def corpus(reg, report=()):
    """{id: what the scenario is about}: its name and what it did from the registry, with its checks' words from the
    report when given, for the word check (trusted_link)."""
    checks = {str(sc.get("id")): " ".join(str(c.get("what") or "") for c in sc.get("checks") or []
                                         if isinstance(c, dict)) for sc in report or () if isinstance(sc, dict)}
    return {sid: ". ".join(x for x in (e.get("name"), e.get("did"), checks.get(sid)) if x)
            for sid, e in ((reg or {}).get("items") or {}).items() if not e.get("retired")}


def trusted_link(text, sid, about):
    """Whether an item's words (`text`) are about scenario `sid` more than any other: it is among the scenarios
    whose name, what it did and its checks (`about`, corpus()) share the item's rarest words (lib/flowrecord.py
    rare_matches)."""
    if not text or sid not in (about or {}):
        return False
    import flowrecord
    return sid in flowrecord.rare_matches(str(text), list(about), about)


def link_holds(scenario, made_at, text=None, about=None):
    """Whether a link to `scenario` (its registry entry, registry()["items"][id]) made at `made_at` (a time when()
    reads; None when not known) still names the scenario it was made against: the card owns the id outright
    (`fixed`), the id has had this one meaning all along (epoch 1: a walkthrough written while the first pass ran links
    its tests before they are accepted), or the link was made at or after the scenario's current `since`. A link from
    before a seeded entry's `since` (a card from before the registry, whose earlier meanings are not known) holds only
    when the item's words (`text`) are about that scenario (trusted_link, over `about`, corpus()). Anything else is a
    link to an earlier scenario under the same id: drop it, and the item shows no test rather than another test's
    picture."""
    if not isinstance(scenario, dict):
        return False
    if scenario.get("fixed") or (not scenario.get("seeded") and int(scenario.get("epoch") or 1) <= 1):
        return True
    since, made = when(scenario.get("since")), when(made_at)
    if since is None or (made is not None and made >= since):
        return True
    return bool(scenario.get("seeded")) and trusted_link(text, scenario.get("id"), about)


def media_holds(scenario, made_at):
    """Whether a recording or picture named after a scenario's id (test-videos/T3.mp4), made at `made_at`, is of the
    scenario the id means now: made once the pass that gave the id its meaning had started (`began`), or the id has
    had one meaning all along."""
    if not isinstance(scenario, dict) or scenario.get("fixed") or int(scenario.get("epoch") or 1) <= 1:
        return True
    began, made = when(scenario.get("began") or scenario.get("since")), when(made_at)
    return began is None or (made is not None and made >= began)


def video(task_dir, scenario_id, reg=None):
    """The scenario's test video relative to the task folder (test-videos/<ID>.mp4 once cut, else the .webm as
    recorded), or None. With the card's registry `reg`, a video made before the id took its current meaning is
    another test's, and is not this one's (media_holds)."""
    if not isinstance(scenario_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", scenario_id):
        return None
    for ext in (".mp4", ".webm"):
        path = Path(task_dir) / "test-videos" / (scenario_id + ext)
        if path.is_file():
            entry = (reg or {}).get("items", {}).get(scenario_id)
            if entry is not None and not media_holds(entry, path.stat().st_mtime):
                return None
            return "test-videos/%s%s" % (scenario_id, ext)
    return None


def holding(reg, ids, made_at, text=None, report=(), unknown=False):
    """The ids among `ids` whose link, made at `made_at` by an item saying `text`, still holds (link_holds), in order,
    each once. Ids not in the registry are dropped too (no test pass reported them), unless `unknown` keeps them."""
    items = (reg or {}).get("items") or {}
    about = None
    out = []
    for sid in ids or ():
        sid = str(sid)
        entry = items.get(sid)
        if sid in out or (entry is None and not unknown):
            continue
        if entry is None:
            out.append(sid)
            continue
        if entry.get("seeded") and not entry.get("fixed") and about is None:
            about = corpus(reg, report)
        if link_holds(entry, made_at, text, about):
            out.append(sid)
    return out


# The words of a walkthrough item that say what it is about, for the word check of a link from before the registry.
ITEM_WORDS = ("title", "statement", "situation", "after", "what", "step", "state", "where", "shows", "text", "name",
              "screen", "journey", "surface")


def item_text(item):
    """What a walkthrough item says, in one line (ITEM_WORDS), for trusted_link."""
    return ". ".join(str(item[k]) for k in ITEM_WORDS if isinstance(item.get(k), str) and item[k].strip())


def checked_block(block, reg, made_at, report=()):
    """A walkthrough part's JSON block (or any of its items) with every link to a test scenario that no longer holds
    taken out (holding: made at `made_at`, the part's `written`): an item's `scenarios`, a rule's
    `evidence.scenarios`, and a wait's or state's `scenario` (then null). Ids the registry does not know stay: no
    pass has given them a meaning to lose. Changes the block in place and returns it."""
    def walk(x):
        if isinstance(x, list):
            for v in x:
                walk(v)
            return
        if not isinstance(x, dict):
            return
        text = item_text(x)
        if isinstance(x.get("scenarios"), list):
            x["scenarios"] = holding(reg, x["scenarios"], made_at, text, report, unknown=True)
        ev = x.get("evidence")
        if isinstance(ev, dict) and isinstance(ev.get("scenarios"), list):
            ev["scenarios"] = holding(reg, ev["scenarios"], made_at, text, report, unknown=True)
        if isinstance(x.get("scenario"), (str, int)) and str(x["scenario"]).strip() \
                and not holding(reg, [x["scenario"]], made_at, text, report, unknown=True):
            x["scenario"] = None
        for k, v in x.items():
            if k != "evidence" and isinstance(v, (list, dict)):
                walk(v)
    walk(block)
    return block


def registry_lines(task_dir):
    """The test pass's lines that keep each scenario's id: the scenarios the card has, each under its id, and the next
    free ids. Empty before the first pass."""
    reg = registry(task_dir)
    items = reg["items"]
    if not items:
        return []
    order = sorted(items, key=lambda i: (OWN_ID.match(i).group(1), int(OWN_ID.match(i).group(2))))
    free = ", ".join("%s%d" % (p, n) for p, n in sorted(reg["next"].items()) if p != "H")
    lines = ["- Scenario ids. These scenarios exist on this card, each under its id. A scenario that tests the same "
             "thing keeps its id on every pass, however you word it now; a new one takes the next free id of its "
             "letter (%s, then on); an id is never given to another scenario, a retired one included:" % free]
    for sid in order:
        e = items[sid]
        lines.append("  - %s: %s%s" % (sid, e.get("name") or "(no name)", " (retired)" if e.get("retired") else ""))
    return lines


# ------------------------------------------------------------------------------------------------ changed parts

# What a test pass aims at: the parts of the code the change touched, each a function (or a file, where git names no
# function), from the hunk headers of `git diff -U0 <base>` ("@@ -85,3 +85,4 @@ function searchOrders"). The pass is
# asked to take every part on at least one scenario's path and to say which parts each scenario went through
# (`parts`). That is its claim, "aimed", never measured. Kept in the task folder (PARTS) for the record to read.
PARTS = "changed-parts.json"
PARTS_MAX = 60
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@ ?(.*)$")
FUNCTION_NAME = (
    re.compile(r"\b(?:function\*?|def|func|fn|sub|class|interface|struct|enum|trait|module|impl)\s+(?:\([^)]*\)\s*)?"
               r"([A-Za-z_$][\w$]*)"),
    re.compile(r"([A-Za-z_$][\w$.]*)\s*[:=]\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)"),
    re.compile(r"^\s*(?:(?:public|private|protected|internal|static|async|export|default|override|final|virtual|"
               r"abstract|const|unsafe|pub(?:\([^)]*\))?)\s+)*(?:[\w<>\[\],.?*&]+\s+)?([A-Za-z_$][\w$]*)\s*\("))
CONTROL = frozenset(("if", "for", "while", "switch", "catch", "return", "else", "do", "try", "with", "elif", "when"))


def function_name(header):
    """The name of the function a hunk header's context line names ("export async function searchOrders(q) {" is
    searchOrders), else None."""
    text = str(header or "").strip()
    for pattern in FUNCTION_NAME:
        m = pattern.search(text)
        if m and m.group(1) not in CONTROL:
            return m.group(1)
    return None


def diff_parts(diff, skip=()):
    """The changed parts in the text of `git diff -U0`: [{key, file, function, lines: [[first, last], ...]}], in the
    diff's order, one per function (key "<file>::<function>") or per file where git names none (key "<file>"). Files
    in `skip` (generated files, tests and docs: the manifest's) and deleted files are left out; so are hunks that only
    remove lines at the top of a file. At most PARTS_MAX, the rest of a file's parts folded into the file."""
    parts, order, path = {}, [], None
    skip = set(skip or ())
    for line in str(diff or "").splitlines():
        if line.startswith("diff --git "):
            path = None
        elif line.startswith("+++ "):
            name = line[4:].strip()
            path = None if name == "/dev/null" else re.sub(r"^b/", "", name)
            if path in skip:
                path = None
        elif path and line.startswith("@@"):
            m = HUNK.match(line)
            if not m:
                continue
            first, count = int(m.group(1)), int(m.group(2)) if m.group(2) is not None else 1
            if count == 0 and first == 0:
                continue
            span = [first, first + count - 1] if count else [first, first]
            name = function_name(m.group(3))
            key = "%s::%s" % (path, name) if name else path
            if key not in parts:
                parts[key] = {"key": key, "file": path, "function": name, "lines": []}
                order.append(key)
            parts[key]["lines"].append(span)
    out = [parts[k] for k in order]
    if len(out) > PARTS_MAX:
        folded = {}
        for p in out:
            f = folded.setdefault(p["file"], {"key": p["file"], "file": p["file"], "function": None, "lines": []})
            f["lines"] += p["lines"]
        out = list(folded.values())[:PARTS_MAX]
    return out


def changed_parts(worktree, base, skip=(), paths=()):
    """The changed parts of the worktree's code since `base` (diff_parts over `git diff -U0 <base>`), or [] when git
    cannot say. `paths` narrows the diff to those paths."""
    import subprocess
    try:
        diff = subprocess.run(["git", "diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", str(base), "--"]
                              + list(paths), cwd=str(worktree), capture_output=True, text=True, errors="replace",
                              timeout=60)
    except (OSError, subprocess.SubprocessError):
        return []
    return diff_parts(diff.stdout, skip) if diff.returncode == 0 else []


def save_parts(task_dir, parts, code=None):
    """Keeps the parts a test pass was aimed at (PARTS), with the code they were read from."""
    path = Path(task_dir) / PARTS
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps({"v": 1, "at": now(), "code": code, "parts": parts}, indent=1) + "\n")
    os.replace(str(tmp), str(path))


def parts_of(task_dir):
    """The changed parts the last test pass was aimed at, as save_parts kept them: {"at", "code", "parts"}, or None
    before any. Reads a file only."""
    try:
        data = json.loads((Path(task_dir) / PARTS).read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("parts"), list):
        return None
    return {"at": data.get("at"), "code": data.get("code"),
            "parts": [p for p in data["parts"] if isinstance(p, dict) and isinstance(p.get("key"), str)]}


def parts_lines(parts):
    """The test pass's lines that aim it at the changed parts: each part by its key, where it is, and what to do."""
    if not parts:
        return []
    where = lambda p: "%s lines %s" % (p["file"], ", ".join(  # noqa: E731
        "%d" % a if a == b else "%d-%d" % (a, b) for a, b in p["lines"][:6]))
    return ["- The changed parts of the code, each a function, or a file where git names none: take every part on "
            "at least one scenario's path, the way a user or client reaches it, adding a scenario where none does "
            "(the next free id), and give each scenario `parts`, the keys of the parts its path went through. A "
            "part no scenario can reach stays out of every `parts`; say in the report why:"] + [
        "  - %s (%s)" % (p["key"], where(p)) for p in parts]
