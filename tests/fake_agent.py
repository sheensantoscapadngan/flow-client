"""Stand-in for claude, codex, gh, and flow stack, so flow's state machine can be tested without real agents.

Each fake writes valid output files where flow's prompt says to, and counts its calls in
$FAKE_COUNTER_DIR. FAKE_SLEEP delays each agent; FAKE_GATE_FAILS fails the gate N times (FAKE_GATE_FAILS_AT: only its Nth run); FAKE_T2=fail
fails a test scenario; FAKE_FINISH_EDITS=1 makes the finish agent edit code; FAKE_WALK_PARTIAL=1 leaves a walk unfinished;
FAKE_WALK_SLEEP keeps the walk open (with FAKE_WALK_UNTIL_BRIEFS=<n>, until flow has kept n prepared chapters, at most that long); FAKE_UI_PARTIAL=1 leaves one UI shot unjudged; FAKE_GAP=<skill> makes one skill review leave the last
manifest file out of files_reviewed on its first run (on every run with FAKE_GAP_STICKY=1); FAKE_SLOW=<skill> with FAKE_SLOW_SECS makes one skill review slow (with FAKE_SLOW_UNTIL=<file>, until that file exists; FAKE_SLOW=test holds the test pass so, FAKE_SLOW=writing-pass the writing check's pass, FAKE_SLOW=implement the build); FAKE_BARRIER=<n> holds each skill review until n are running and counts barrier-met or barrier-missed; FAKE_PR_BRANCH names the branch
that has a PR, FAKE_PR_AUTHOR its author, and FAKE_THREADS a JSON file of review threads for `gh api graphql`;
FAKE_ADDRESS_PARTIAL=1 decides only the first thread in an address session (=check: only in a fixes check's session); FAKE_AUTOFIX=none makes the
review-fix agent reject every finding without changing code, FAKE_AUTOFIX=bad leaves one finding undecided, and
FAKE_AUTOFIX=applyall applies every finding (by default it defers the first). FAKE_AUTOFIX_DOC=1 makes round 1 also add
docs/guide.md. FAKE_DELTA=new makes reviews of a fix round's fixes raise a new finding per round (up to round
FAKE_DELTA_UNTIL) and repeat the deferred BUG-1 in other words. FAKE_REVIEW_FINDINGS gives the reviews' findings as
JSON, by skill (given_findings); FAKE_AUTOFIX_DEFER names the findings the review-fix agent defers (comma-separated ids).
FAKE_TRIAGE_RAISE raises the first findings at given calc.js lines, FAKE_PR_HEAD makes the PR's head another commit
(FAKE_PR_COMMITS names all the PR's commits, as after a force-push), and
FAKE_REVIEW_FAIL makes GitHub reject a posted review. FAKE_ADDRESS_EDIT=1 makes an address session's fixes edit
calc.js (FAKE_ADDRESS_EDIT=first only in the first session that sees it, tracked in the counter dir).
FAKE_DISCUSS_EDIT=1 makes a discussion of someone else's PR edit calc.js, as when the user asks for the change.
FAKE_GH_API names a JSON file of {"<api path prefix>": answer} that `gh api <path>` answers from (GitHub's listings
for New card's repository picker), before anything else answers it.
FAKE_PRIVATE and FAKE_PRIVATE_SWAPS steer the check for private details before a post (fake_private).
FAKE_PR_TITLE_SAYS and FAKE_PR_SAYS add words to the title and description the PR's writer drafts, FAKE_PR_LINKED_SAYS
to a linked repository's draft for Open the PR now (pr_says); FAKE_PR_CREATE_FAIL=1 makes GitHub refuse a pull request
in a repository that keeps its own (own_pr).
FAKE_REFUSE=<skill> makes Codex refuse that skill review the way OpenAI's cybersecurity filter does.
FAKE_LANE_FAIL=<skill>[,<skill>] makes those skill reviews end with no report, printing FAKE_LANE_FAIL_SAYS on stderr.
FAKE_MALFORMED=<skill> makes that skill review end its report without the JSON block, the first time it runs in a test
(every time with FAKE_MALFORMED_STICKY=1).
FAKE_MERGE_FINDINGS=0 makes the merge check find nothing (by default it raises MRG-1).
FAKE_PLAN_REVIEW=revise_once makes the plan review ask for changes on its first round only (=revise: every round); by
default it approves. FAKE_PLAN_NOEDIT=1 makes a planning session reopened for the review leave plan.md as it was.
FAKE_PLAN_CHANGE=<words> makes a planning turn change the plan's first criterion to those words (changing the plan).
FAKE_FIX_PLAN_ONLY=1 makes a discussion turn make the fixes decided in the app in plan.md (a release note), not code.
A change decided after the build (a point with `change_of`) is made in calc.js and in plan.md's first criterion, citing
the decision. FAKE_DIRECTION=<words> makes the conflict check say a change decided after the build whose words contain
them changes what the change is for.
`chrome` stands in for the agent browser's headless Chrome. Screenshots are real PNGs; FAKE_REAL_MEDIA=1 makes the test
video a real two-second webm (tests/fixtures/stand-in-video.webm). FAKE_TURN_FAIL fails a session turn; FAKE_THREAD_EDIT=1
makes a finding thread's turn edit calc.js, and FAKE_THREAD_REPLY adds its words to a thread turn's reply.
FAKE_THREAD_DECIDE (JSON {choice, why[, about]}, or a thread-decide.json file in the counter dir for the next turn)
makes a thread's turn call its record_decision tool (FAKE_THREAD_PROPOSE its propose_change tool), and
FAKE_CHECK_VERDICT is more of check-decision's verdict (JSON).
FAKE_TURN_TOOLS=1 (or a turn-tools file in the counter dir) makes a turn think and use tools; FAKE_TURN_SLEEP (or a turn-sleep file) keeps a turn running that long (SIGINT ends it); a turn with images records its stream-json input in stream-input.jsonl.
FAKE_TURN_BROWSER=1 makes a turn drive the chat's browser (one Playwright MCP tool call), as a reply Flow carries on with
the browser always does; FAKE_TURN_SAYS adds its words to a turn's reply (not to such a carried-on reply, unless
FAKE_TURN_SAYS_AGAIN), and each turn notes how many findings checks had started by then (turn-confirms). FAKE_CONFIRM_UNTIL=<file>
holds the findings check until that file exists.
FAKE_TEST_SAYS=1 makes the test pass say each result in its own output ("T1 passed."), as a tester that skips the
progress file does. FAKE_TEST_NAMES gives the test pass's scenarios other names, as JSON ({"T1": "empty"}).
FAKE_DOC_ITEMS=1 makes the walkthrough's Worth raising list points and its revised chapter carry Disputed notes.
FAKE_RISKS names a JSON file {md, block}: the walkthrough's Risks part is that table and JSON block, and its prompt is
kept in the counter dir (doc-risk-prompt).
FAKE_UNDERNEATH=1 makes the walkthrough's What changed underneath list a column, a migration, a backfill, a route and a
config variable instead of nothing.
`gemini`, and `codex exec --json` (any step a person put on Codex, not one of its reviews), do the work through the
Claude stand-in and print it as that tool's own events (foreign_agent).
`claude -p --output-format stream-json` (every unattended run: log, result and live) streams as Claude Code does: the
same few actions first (stream_preamble), then the work as in text mode, its words as the final message
(fake_claude_stream). FAKE_CODEX_SAYS=1 makes a Codex review (`codex exec` without --json) say what it does on stderr
as Codex does. A prompt with "- Mode: echo" prints a known message (ECHO; FAKE_ECHO_ERR on stderr first, FAKE_ECHO_EXIT
its exit), so a test can compare a run's output with what text mode printed.
FAKE_REC=<command> makes the test pass record that command with `flow rec` (FAKE_REC_BASE=1: on the base branch too)
and give T2 an exchange that names the recording, with typed text beside it that Flow must not show, and one that
names a recording outside the card folder. A pass that stops (FAKE_TEST_STOP) records it before it stops.
"""
import glob
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time

kind, args = sys.argv[1], sys.argv[2:]
if kind == "codex" and args[:1] == ["--search"]:
    args = args[1:]
elif kind == "codex" and "--search" in args:
    sys.exit("error: unexpected argument '--search' found")
# Like the real claude CLI (2.1.x): a list flag takes every word after it, so a prompt right after its value is read
# as one more value, and no prompt is left.
LIST_FLAGS = {"--disallowedTools", "--allowedTools", "--add-dir", "--mcp-config"}
if kind == "claude" and args and not args[-1].startswith("-"):
    for i, a in enumerate(args[:-1]):
        if a in LIST_FLAGS and i + 2 == len(args) - 1:
            sys.exit('"%s" was read as a value of %s, not as a prompt\nError: Input must be provided either through '
                     'stdin or as a prompt argument when using --print' % (args[-1][:40], a))
prompt = args[-1] if args else ""
if kind == "gemini" and "-p" in args:
    # Gemini CLI reads the instructions on stdin and puts -p's words after them.
    prompt = sys.stdin.read() + "\n\n" + args[args.index("-p") + 1]
elif kind == "agy" and "--input-format" in args:
    # Antigravity takes its message as one line of stream-json; Flow puts a long one in a file it names.
    prompt = json.loads(sys.stdin.readline())["message"]["content"]
    if prompt.startswith("Your instructions are in "):
        prompt = open(prompt[len("Your instructions are in "):].split(". Read all")[0]).read()
elif prompt == "-":
    prompt = sys.stdin.read()
elif prompt.startswith("Read ") and os.path.isfile(prompt.split()[1]):
    prompt = open(prompt.split()[1]).read()


def agy_lines(blocks, sid, model=None):
    """What `agy --output-format stream-json` prints for a run that said and did these content blocks of Claude's."""
    step = lambda n, state, **kw: json.dumps({"event": "step_update", "step_update": dict(  # noqa: E731
        {"conversation_id": sid, "step_index": n, "state": state}, **kw)})
    asks = "request-review" if "--dangerously-skip-permissions" not in args else "always-proceed"
    out, at, said = [json.dumps({"event": "init", "conversation_id": sid, "init": dict(
        {"cwd": os.getcwd(), "tools": [], "permission_mode": asks}, **({"model": model} if model else {}))})], {}, []
    for n, c in enumerate(blocks, 1):
        if c.get("type") == "text":
            said.append(c["text"])
            out.append(step(n, "DONE", step_type="agent_response", text_delta=c["text"]))
        elif c.get("type") == "tool_use":
            at[c["id"]] = n
            out.append(step(n, "ACTIVE", step_type="tool", tool_name="read_file",
                            tool_info={"name": "read_file", "parameters": c.get("input") or {}}))
        elif c.get("type") == "tool_result":
            words = str(c.get("content"))
            out.append(step(at.get(c["tool_use_id"], n), "ERROR" if c.get("is_error") else "DONE", step_type="tool",
                            tool_name="read_file", tool_info=dict({"name": "read_file"}, **(
                                {"error": {"type": "TOOL_ERROR", "message": words}} if c.get("is_error") else {"output": words}))))
    return out + [json.dumps({"event": "result", "result": {"conversation_id": sid, "status": "SUCCESS",
                                                            "response": "\n".join(said), "duration_seconds": 0.01}})]


C = os.environ["FAKE_COUNTER_DIR"]
sleep = float(os.environ.get("FAKE_SLEEP", "0"))


def fake_live():
    """A live session (`claude -p --input-format stream-json --replay-user-messages`, lib/flowsessions.py): stays up
    and takes one message per line on stdin, as Claude Code 2.1 does. Each message is echoed back, then answered by one
    turn of the stand-in (fake_turn, run as a child with the session's arguments: the first message starts the
    session, later ones resume it; a fork copies its session first). A control_request interrupt stops the turn
    running, answered by a control_response and an error_during_execution result. stdin closing ends it.

    For the tests: every start is counted (live-start) with its arguments (live-argv), every message's arrival time
    kept (live-arrivals, seconds since the epoch). A file `live-crash` (before | after | summarising, used once) ends
    the process at the next message before or after its first answer, or the moment it says it is summarising the
    earlier messages (fake_turn's turn-compact, which is then removed: the process that replaces it does not
    summarise); `live-hang` makes it take the next message and say nothing.
    With CLAUDE_CONFIG_DIR set, Claude's own file of the session is written there as Claude Code writes it, so Flow
    can see a session exists (never in the real ~/.claude)."""
    import queue
    import signal
    import threading
    drop = {"--input-format": 1, "--replay-user-messages": 0, "--session-id": 1, "--resume": 1, "--fork-session": 0}
    base, i = [], 0
    while i < len(args):
        if args[i] in drop:
            i += 1 + drop[args[i]]
            continue
        base.append(args[i])
        i += 1
    get = lambda flag: args[args.index(flag) + 1] if flag in args else None  # noqa: E731
    sessions_path = os.path.join(C, "sessions.json")
    if "--fork-session" in args:
        sid = get("--session-id")
        known = json.load(open(sessions_path)) if os.path.exists(sessions_path) else {}
        if get("--resume") in known:
            known[sid] = dict(known[get("--resume")])
            json.dump(known, open(sessions_path, "w"))
        start = ["--resume", sid]
    else:
        sid = get("--session-id") or get("--resume")
        start = ["--session-id", sid] if "--session-id" in args else ["--resume", sid]
    with open(os.path.join(C, "live-argv"), "a") as f:
        f.write(json.dumps(args) + "\n")
    bump("live-start")
    home = os.environ.get("CLAUDE_CONFIG_DIR")
    own = os.path.join(home, "projects", "stand-in", "%s.jsonl" % sid) if home else None
    lines = queue.Queue()

    def read():
        for raw in sys.stdin:
            lines.put(raw)
        lines.put(None)
    threading.Thread(target=read, daemon=True).start()

    def once(name):
        path = os.path.join(C, name)
        if not os.path.exists(path):
            return None
        how = open(path).read().strip()
        os.unlink(path)
        return how or "before"
    while True:
        raw = lines.get()
        if raw is None:
            sys.exit(0)
        try:
            msg = json.loads(raw)
        except ValueError:
            continue
        if msg.get("type") == "control_request":
            continue
        with open(os.path.join(C, "live-arrivals"), "a") as f:
            f.write("%.6f %s\n" % (time.time(), sid))
        crash = once("live-crash")
        if crash == "before":
            os._exit(1)
        stream_out({"type": "user", "session_id": sid, "message": msg.get("message")})
        if once("live-hang"):
            time.sleep(3600)
        content = (msg.get("message") or {}).get("content")
        child = [sys.executable, os.path.abspath(__file__), "claude"] + base + start
        if isinstance(content, list):
            child += ["--input-format", "stream-json"]
            given, text = raw, "\n".join(b.get("text", "") for b in content if b.get("type") == "text")
        else:
            child.append(str(content))
            given, text = None, str(content)
        if own:
            os.makedirs(os.path.dirname(own), exist_ok=True)
            with open(own, "a") as f:
                f.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
        proc = subprocess.Popen(child, stdin=subprocess.PIPE, stdout=subprocess.PIPE, universal_newlines=True)
        if given:
            proc.stdin.write(given)
        proc.stdin.close()
        out = queue.Queue()
        threading.Thread(target=lambda: ([out.put(l) for l in proc.stdout], out.put(None)), daemon=True).start()
        stopped, ended, said = False, False, None
        while not ended:
            try:
                line = out.get(timeout=0.02)
            except queue.Empty:
                line = ""
            if line is None:
                ended = True
            elif line:
                ev = json.loads(line) if line.strip().startswith("{") else None
                if crash == "after" and isinstance(ev, dict) and ev.get("type") in ("assistant", "stream_event"):
                    stream_out(ev)
                    os._exit(1)
                if crash == "summarising" and isinstance(ev, dict) and ev.get("status") == "compacting":
                    # The agent that replaces this one does not summarise.
                    if os.path.exists(os.path.join(C, "turn-compact")):
                        os.unlink(os.path.join(C, "turn-compact"))
                    stream_out(ev)
                    proc.kill()
                    os._exit(1)
                if isinstance(ev, dict) and ev.get("type") == "result":
                    said = ev  # the turn's own result, sent once the turn ends, as the live process's
                    continue
                sys.stdout.write(line)
                sys.stdout.flush()
            try:
                ctl = lines.get_nowait()
            except queue.Empty:
                continue
            if ctl is None:
                proc.kill()
                sys.exit(0)
            c = json.loads(ctl)
            if c.get("type") == "control_request" and (c.get("request") or {}).get("subtype") == "interrupt":
                stopped = True
                stream_out({"type": "control_response", "response": {"subtype": "success",
                                                                     "request_id": c.get("request_id")}})
                proc.send_signal(signal.SIGINT)
            else:
                lines.put(ctl)
        code = proc.wait()
        if own:
            with open(own, "a") as f:
                f.write(json.dumps({"type": "assistant", "message": {"role": "assistant", "content": "answered"}}) + "\n")
        start = ["--resume", sid]
        result = dict(said or {"result": "", "usage": {"input_tokens": 120, "output_tokens": 45}})
        result.update({"type": "result", "session_id": sid,
                       "is_error": not stopped and bool(result.get("is_error") or code)})
        if stopped or "subtype" not in result:
            result["subtype"] = "error_during_execution" if stopped else "success"
        result.setdefault("modelUsage", {"stand-in": {"contextWindow": 1000000}})
        stream_out(result)


if kind == "claude" and args[-2:] == ["--input-format", "stream-json"]:
    # A turn with attached images: the message arrives on stdin as stream-json content blocks. Each one is recorded
    # (an image as its media type, size and first bytes) and its text is the prompt.
    import base64
    blocks = []
    for raw in sys.stdin:
        if raw.strip():
            msg = json.loads(raw)
            for block in msg["message"]["content"]:
                if block["type"] == "image":
                    data = base64.b64decode(block["source"]["data"])
                    block = {"type": "image", "source_type": block["source"]["type"],
                             "media_type": block["source"]["media_type"], "bytes": len(data), "head": data[:8].hex()}
                blocks.append(block)
    with open(os.path.join(C, "stream-input.jsonl"), "a") as f:
        f.write(json.dumps({"args": args, "role": msg["message"]["role"], "type": msg["type"], "content": blocks}) + "\n")
    prompt = "\n".join(b["text"] for b in blocks if b["type"] == "text")
# Models (lib/flowmodels.py). FAKE_MODELS says what the stand-ins offer when asked, as JSON: {"claude": [the entries
# Claude Code answers the Agent SDK's initialize request with: {value, resolvedModel, displayName}], "codex": [the
# catalog `codex debug models` prints: {slug, display_name, visibility, priority, upgrade}]}. Without it neither can be
# asked, as a CLI too old to say. FAKE_MODEL_REJECT names the models (comma-separated) a stand-in refuses in the real
# CLIs' own words; any other model is accepted, and Claude reports the exact model a moving name stands for.
OFFERED = json.loads(os.environ.get("FAKE_MODELS") or "{}")
REJECTED = [m for m in os.environ.get("FAKE_MODEL_REJECT", "").split(",") if m]
ASKED_MODEL = next((args[i + 1] for i, a in enumerate(args[:-1]) if a in ("--model", "-m")), None)
if kind == "claude" and "--safe-mode" in args and "--input-format" in args and "--model" not in args:
    if "claude" not in OFFERED:
        sys.exit("error: unknown option '--safe-mode'")
    sys.stdin.read()
    print(json.dumps({"type": "control_response", "response": {"subtype": "success", "request_id": "flow-models",
                                                               "response": {"models": OFFERED["claude"]}}}))
    sys.exit(0)
if kind == "codex" and args[:2] == ["debug", "models"]:
    if "codex" not in OFFERED:
        sys.exit("error: unrecognized subcommand 'models'")
    print(json.dumps({"models": OFFERED["codex"]}))
    sys.exit(0)
if kind == "claude" and ASKED_MODEL in REJECTED:
    words = "There's an issue with the selected model (%s). It may not exist or you may not have access to it." % ASKED_MODEL
    print(json.dumps({"type": "system", "subtype": "init", "session_id": "stand-in-session", "model": ASKED_MODEL}))
    print(json.dumps({"type": "assistant", "error": "model_not_found", "message": {
        "role": "assistant", "model": "<synthetic>", "content": [{"type": "text", "text": words}]}}))
    print(json.dumps({"type": "result", "subtype": "success", "is_error": True, "api_error_status": 404,
                      "result": words, "modelUsage": {}}))
    sys.exit(1)
if kind == "codex" and ASKED_MODEL in REJECTED:
    words = "The '%s' model is not supported when using Codex with a ChatGPT account." % ASKED_MODEL
    if "--json" in args:
        print(json.dumps({"type": "thread.started", "thread_id": "stand-in-thread"}))
        print(json.dumps({"type": "error", "message": words}))
        print(json.dumps({"type": "turn.failed", "error": {"message": words}}))
    else:
        sys.stderr.write("ERROR: %s\n" % words)
    sys.exit(1)
if kind == "agy" and args[-1:] == ["models"]:
    for slug, name in OFFERED.get("antigravity") or []:
        print("%s\t%s" % (slug, name))
    sys.exit(0 if "antigravity" in OFFERED else "Error: Please sign in to view available models.")
if kind == "agy" and args[:2] == ["login", "--status"]:
    sys.exit(0)
if kind == "agy" and ASKED_MODEL in REJECTED:
    words = "invalid model selection (--model \"%s\" --effort \"\"): model %s is not recognized as a known model or custom " \
            "model in settings\nAvailable models:\n%s" % (ASKED_MODEL, ASKED_MODEL, "  Gemini 4 Neon (High)\n" * 12)
    print(json.dumps({"event": "result", "result": {"conversation_id": "", "status": "ERROR", "error": words}}))
    sys.stderr.write("error: %s\n" % words)
    sys.exit(1)
if kind == "gemini" and ASKED_MODEL in REJECTED:
    print(json.dumps({"type": "init", "session_id": "stand-in-session", "model": ASKED_MODEL}))
    print(json.dumps({"type": "result", "status": "error", "error": {
        "type": "api", "message": "models/%s is not found for API version v1beta" % ASKED_MODEL}}))
    sys.exit(1)
if not os.environ.get("FAKE_AUTH") and (
        "--safe-mode" in args and kind == "claude" or kind in ("codex", "agy", "gemini") and "Reply with the word ok." in prompt):
    # The check of one model (flowmodels.probe): one word asked, one word answered, nothing counted.
    if kind == "claude":
        runs_as = next((m.get("resolvedModel") for m in OFFERED.get("claude") or [] if m.get("value") == ASKED_MODEL),
                       None) or ("%s-stand-in-1" % ASKED_MODEL if ASKED_MODEL in ("opus", "sonnet") else ASKED_MODEL)
        print(json.dumps({"type": "system", "subtype": "init", "session_id": "stand-in-session", "model": runs_as}))
        print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "ok"}))
    elif kind == "codex":
        print(json.dumps({"type": "thread.started", "thread_id": "stand-in-thread"}))
        print(json.dumps({"type": "item.completed", "item": {"id": "item_0", "type": "agent_message", "text": "ok"}}))
        print(json.dumps({"type": "turn.completed", "usage": {}}))
    elif kind == "agy":
        for line in agy_lines([{"type": "text", "text": "ok"}], "stand-in-session", ASKED_MODEL):
            print(line)
    else:
        print(json.dumps({"type": "init", "session_id": "stand-in-session", "model": ASKED_MODEL}))
        print(json.dumps({"type": "result", "status": "success", "stats": {}}))
    sys.exit(0)
# Sign-ins (lib/flowsignin.py): `claude auth status` says signed in, until FAKE_LOGIN_EXPIRES (as Claude Code 2.1 does).
# FAKE_AUTH=claude-warn makes Claude print its warning that the sign-in ends soon (on stderr, as Claude Code does) and
# go on; claude-ended or codex-ended makes that agent end at once on the error its CLI gives once a sign-in has ended;
# claude-signed-out, on the result line a turn ends on when Claude was never signed in on the machine; claude-limit makes
# Claude end at once on its words for a usage limit reached.
AUTH = os.environ.get("FAKE_AUTH", "")
if kind == "claude" and args[:2] == ["auth", "status"]:
    print(json.dumps(dict({"loggedIn": True, "authMethod": "claude.ai"},
                          **({"loginExpiresAt": os.environ["FAKE_LOGIN_EXPIRES"]} if os.environ.get("FAKE_LOGIN_EXPIRES") else {}))))
    sys.exit(0)
if kind == "codex" and args[:2] == ["login", "status"]:
    print("Logged in using ChatGPT")
    sys.exit(0)
if kind == "claude" and "claude-warn" in AUTH:
    # Dates a day and four days from now, so the warning is never already past (the test reads the same days).
    import time as _t
    _d = lambda n: _t.strftime("%Y-%m-%d", _t.gmtime(_t.time() + n * 86400))
    sys.stderr.write("Warning: this sign-in ends between %s and %s (in 1 day at the earliest). Renewing it "
                     "does not move those dates. Run claude auth login before then, or use claude setup-token for "
                     "unattended jobs.\n" % (_d(1), _d(4)))
# An unattended `claude -p --output-format stream-json` run (not a chat turn, which streams partial messages too).
STREAM = kind == "claude" and "-p" in args and "stream-json" in args and "--include-partial-messages" not in args
if kind == "claude" and "claude-ended" in AUTH:
    ended = ("Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` "
             "to sign in again.")
    # As Claude Code says it: text mode prints the words; stream-json ends on a result that carries them.
    print(json.dumps({"type": "result", "subtype": "success", "is_error": True, "api_error": "authentication_failed",
                      "result": ended}) if STREAM else ended)
    sys.exit(1)
if kind == "claude" and "claude-limit" in AUTH:
    # The usage limit reached: the run ends at once on Claude Code's own words for it, as claude-ended does.
    limit = "You've hit your limit \u00b7 resets 3pm (UTC)"
    print(json.dumps({"type": "result", "subtype": "success", "is_error": True, "api_error": "rate_limit",
                      "result": limit}, ensure_ascii=False) if STREAM else limit)
    sys.exit(1)
if kind == "claude" and "claude-signed-out" in AUTH:
    # Never signed in on this machine: a stream-json turn ends on a result that says so, as Claude Code 2.1 does.
    print(json.dumps({"type": "result", "subtype": "success", "is_error": True, "api_error": "no_credential",
                      "result": "Not logged in \u00b7 Please run /login"}, ensure_ascii=False))
    sys.exit(1)
if kind == "codex" and "codex-ended" in AUTH:
    sys.stderr.write("Your access token could not be refreshed because your refresh token has expired. Please log out "
                     "and sign in again.\n")
    sys.exit(1)
if sys.argv[1:2] in (["claude"], ["codex"]):
    with open(os.path.join(C, "bg-wait-ceilings"), "a") as f:
        f.write("%s\n" % os.environ.get("CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS", "unset"))
    # What a test pass marks its own agent with (Task.env), and whether this one tests: no other agent may have it.
    with open(os.path.join(C, "test-marks"), "a") as f:
        f.write(json.dumps({"tests": "- Mode: test" in prompt or "- Mode: before" in prompt, "marked": [k for k in (
            "FLOW_TEST_PASS", "FLOW_PASS_PENDING", "FLOW_HTTP_SESSION") if os.environ.get(k)],
            "final": "- Mode: test" in prompt and os.environ.get("FLOW_PASS_PENDING") == "1",
            "who": (re.search(r"skills/([a-z-]+)/SKILL\.md", prompt) or [None, prompt[:80]])[1]}) + "\n")
    # Who read the code, how much of the change it was given, and the code as it was then.
    with open(os.path.join(C, "agents-log"), "a") as f:
        skill = re.search(r"skills/([a-z-]+)/SKILL\.md", prompt)
        f.write(json.dumps({"skill": skill and skill.group(1), "fixer": "- Mode: review-fix" in prompt,
                            "of": "round" if "only the fixes of review-fix round" in prompt
                            else "change" if re.search(r"/fixes-[^/\s]+", prompt) else "whole",
                            "code": open("calc.js").read().splitlines() if os.path.exists("calc.js") else []}) + "\n")


def bump(name):
    # Fakes run in parallel (the walkthrough's checks, the reviews), so a counter update must not race.
    import fcntl
    with open(os.path.join(C, ".bump-lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        p = os.path.join(C, name)
        n = int(open(p).read()) + 1 if os.path.exists(p) else 1
        open(p, "w").write(str(n))
    return n


def barrier():
    """With FAKE_BARRIER=<n>, each review (the gate and every skill review) waits until n of them are running (60 s at
    most): they all meet only if flow had them in flight together, however slowly a loaded Mac starts each one."""
    if not os.environ.get("FAKE_BARRIER"):
        return
    bump("barrier-arrived")
    want, deadline, path = int(os.environ["FAKE_BARRIER"]), time.time() + 60, os.path.join(C, "barrier-arrived")
    while int(open(path).read().strip() or 0) < want and time.time() < deadline:
        time.sleep(0.05)
    bump("barrier-met" if int(open(path).read().strip() or 0) >= want else "barrier-missed")


def after(label):
    m = re.search(re.escape(label) + r"\s*(\S+)", prompt)
    return m.group(1) if m else None


def write(path, title, data):
    blocks = "".join("### %s: %s\n- **Where:** `%s:%s`\n- **Severity:** %s\n- **Problem:** problem for %s.\n- **Fix:** fix for %s.\n\n"
                     % (f["id"], f["title"], f["file"], f["line"], f["severity"], f["id"], f["id"])
                     for f in data.get("findings", []))
    open(path, "w").write("# %s\n\n## Findings\n\n%s```json\n%s\n```\n" % (title, blocks, json.dumps(data)))


# The stand-in plan's criteria, as plan-task writes them: a short name each, and the messages a rule shows as its copy.
PLAN_CRITERIA = [{"id": "A1", "text": "The average of an empty list is 0.", "short": "Empty list average",
                  "copy": [{"when": "No numbers given", "text": "Average: 0"}]},
                 {"id": "A2", "text": "Other averages are unchanged.", "short": "Other averages"}]
# The stand-in plan's scenarios, as plan-task writes them: how to run each, what it expects, the criteria it proves.
PLAN_SCENARIOS = [{"id": "T1", "name": "average", "how": "open the average page with 2 and 4.", "expected": "it shows 3.",
                   "proves": ["A2"]},
                  {"id": "T2", "name": "empty", "how": "open it with no numbers.", "expected": "it shows 0.",
                   "proves": ["A1"]}]


def plan_sections(path):
    """Puts a plan's acceptance criteria and test scenarios in its Markdown, before the JSON block."""
    text = open(path).read()
    open(path, "w").write(text.replace("```json", (
        "## Acceptance criteria\n- The average of an empty list is 0.\n- Other averages are unchanged.\n\n"
        "## Test scenarios\n- **T1: average.** How: open the average page with 2 and 4. Expected: it shows 3. Proves: A2.\n"
        "- **T2: empty.** How: open it with no numbers. Expected: it shows 0. Proves: A1.\n\n```json"), 1))


def git(*a):
    return subprocess.run(["git"] + list(a), capture_output=True, text=True).stdout.strip()


PR_URL = re.compile(r"^https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)")


def own_pr():
    """A PR of a repository other than acme/app, each with its own number, title and description, as GitHub keeps
    them: `pr create` there opens one (#11, #12, ... in the order opened, in $C/gh-prs.json), `pr edit --body-file`
    changes its description, and `pr view` (by number or URL with -R, or the checkout's branch) answers with it.
    None when this call is not about one, so the stand-in answers as it always has (acme/app#42)."""
    def flag(name):
        return args[args.index(name) + 1] if name in args and args.index(name) + 1 < len(args) else None
    if args[:1] != ["pr"] or len(args) < 2 or args[1] not in ("create", "edit", "view"):
        return None
    store = os.path.join(C, "gh-prs.json")
    prs = json.load(open(store)) if os.path.exists(store) else {}
    url = next((a for a in args[2:] if PR_URL.match(a)), None)
    full = PR_URL.match(url).group(1) if url else flag("-R")
    if not full:
        m = re.search(r"github\.com[/:]([\w.-]+/[\w.-]+?)(?:\.git)?/?$", git("remote", "get-url", "origin"))
        full = m.group(1) if m else None
    if not full or full in ("acme/app", "acme/sdk"):
        return None
    if args[1] == "create":
        if os.environ.get("FAKE_PR_CREATE_FAIL"):
            # GitHub refuses the pull request, after the branch was pushed.
            print("pull request create failed: GraphQL: was submitted too quickly (createPullRequest)", file=sys.stderr)
            return 1
        body = open(flag("--body-file")).read() if flag("--body-file") else flag("--body") or ""
        number = 11 + sum(len(v) for v in prs.values())
        prs.setdefault(full, {})[str(number)] = {"title": flag("--title") or "", "body": body, "base": flag("--base") or "main",
                                                 "branch": git("rev-parse", "--abbrev-ref", "HEAD"), "draft": "--draft" in args}
        json.dump(prs, open(store, "w"))
        print("https://github.com/%s/pull/%d" % (full, number))
        return 0
    mine = prs.get(full) or {}
    number = PR_URL.match(url).group(2) if url else next((a for a in args[2:3] if a.isdigit()), None)
    if number is None and args[1] == "view":
        branch = git("rev-parse", "--abbrev-ref", "HEAD")
        number = next((n for n, p in mine.items() if p["branch"] == branch), None)
    if number not in mine:
        return None if not mine else 1
    pr = mine[number]
    if args[1] == "edit":
        if flag("--body-file"):
            pr["body"] = open(flag("--body-file")).read()
            json.dump(prs, open(store, "w"))
        return 0
    view = {"number": int(number), "url": "https://github.com/%s/pull/%s" % (full, number), "title": pr["title"],
            "state": "OPEN", "isDraft": pr["draft"], "body": pr["body"], "author": {"login": "me"}, "labels": [],
            "additions": 12, "deletions": 3, "changedFiles": 2, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN",
            "reviewDecision": "", "latestReviews": [], "reviewRequests": [], "statusCheckRollup": [],
            "headRefName": pr["branch"], "headRefOid": "0" * 40, "baseRefName": pr["base"], "comments": [],
            "updatedAt": "2026-12-12T10:00:00Z", "mergeCommit": None}
    if flag("-q") or flag("--jq"):
        q = flag("-q") or flag("--jq")
        print(view["url"] if "url" in q else view["body"] if q == ".body" else "")
    else:
        print(json.dumps(view))
    return 0


def fake_gh():
    open(os.path.join(C, "gh-calls"), "a").write(" ".join(args) + "\n")
    if args[:1] == ["api"] and os.environ.get("FAKE_GH_API"):
        path = next((a for a in args[1:] if not a.startswith("-")), "")
        answers = json.load(open(os.environ["FAKE_GH_API"]))
        hit = next((k for k in sorted(answers, key=len, reverse=True) if path.startswith(k)), None)
        if hit is not None:
            print(json.dumps(answers[hit]))
            sys.exit(0)
    pr_branch = os.environ.get("FAKE_PR_BRANCH")
    if args[:2] == ["pr", "checkout"]:
        if pr_branch and (args[2].isdigit() or "/pull/" in args[2]):
            subprocess.run(["git", "switch", "-q", pr_branch], check=True)
            sys.exit(0)
        sys.exit(1)
    mine = own_pr()
    if mine is not None:
        sys.exit(mine)
    sdk = "acme/sdk" in git("remote", "get-url", "origin") or ("-R" in args and args[args.index("-R") + 1] == "acme/sdk")
    if args[:2] == ["pr", "view"] and sdk:
        branch = os.environ.get("FAKE_SDK_BRANCH", "sdk-feature")
        if "-R" not in args and git("rev-parse", "--abbrev-ref", "HEAD") != branch:
            sys.exit(1)
        print(json.dumps({"number": 8, "url": "https://github.com/acme/sdk/pull/8", "headRefName": branch,
                          "headRefOid": git("rev-parse", "HEAD") if "-R" not in args else "0" * 40, "baseRefName": "main"}))
        sys.exit(0)
    if args[0] == "api" and any(a.endswith("/pulls/8/files") for a in args):
        for name in git("diff", "--name-only", "main...HEAD").splitlines():
            patch = git("diff", "main...HEAD", "--", name)
            print(json.dumps({"filename": name, "patch": patch[patch.index("@@"):]}))
        sys.exit(0)
    if args[0] == "api" and "--input" in args and any(a.endswith("/pulls/8/reviews") for a in args):
        open(os.path.join(C, "posted-reviews-sdk"), "a").write(open(args[args.index("--input") + 1]).read() + "\n")
        print(json.dumps({"html_url": "https://github.com/acme/sdk/pull/8#pullrequestreview-1"}))
        sys.exit(0)
    if args[:2] == ["pr", "list"]:
        print(json.dumps([{"number": 7, "url": "https://github.com/acme/app/pull/7", "title": "Fix average",
                           "author": {"login": "teammate"}, "updatedAt": "2026-12-11T10:00:00Z", "isDraft": False,
                           "headRefName": pr_branch}] if pr_branch else []))
        sys.exit(0)
    if args[:2] == ["pr", "view"]:
        if not pr_branch or git("rev-parse", "--abbrev-ref", "HEAD") != pr_branch:
            sys.exit(1)
        head = os.environ.get("FAKE_PR_HEAD") or git("rev-parse", "HEAD")
        # The PR's commits: FAKE_PR_COMMITS (comma-separated) when set, as after a force-push; with FAKE_PR_HEAD, the
        # branch's own commits with that head after them (the author pushed); else the head alone.
        commits = os.environ["FAKE_PR_COMMITS"].split(",") if os.environ.get("FAKE_PR_COMMITS") else (
            git("log", "--format=%H", "main..HEAD").split()[::-1] + [head] if os.environ.get("FAKE_PR_HEAD") else [head])
        print(json.dumps({"number": 7, "url": "https://github.com/acme/app/pull/7", "title": "Fix average",
                          "body": "Fixes the average calc." + os.environ.get("FAKE_PR_BODY_EXTRA", ""), "author": {"login": os.environ.get("FAKE_PR_AUTHOR", "teammate")},
                          "baseRefName": "main",
                          "headRefName": pr_branch, "headRefOid": head, "isDraft": False, "state": "OPEN",
                          "commits": [{"oid": c, "messageHeadline": "fix average"} for c in commits],
                          "comments": [{"author": {"login": "lead"}, "body": "Can we keep the old export?"}],
                          "reviews": []}))
        sys.exit(0)
    if args[:2] == ["api", "graphql"] and any("addPullRequestReviewThreadReply" in a for a in args):
        fields = dict(a.split("=", 1) for a in args if "=" in a and a.split("=", 1)[0] in ("thread", "body"))
        if fields["thread"] == os.environ.get("FAKE_POST_FAIL"):
            print("GraphQL: Could not resolve to a node", file=sys.stderr)
            sys.exit(1)
        # Where it was posted from: the worktree of the repository whose PR the thread is on.
        open(os.path.join(C, "posted-replies"), "a").write(json.dumps(dict(fields, worktree=git(
            "rev-parse", "--show-toplevel"))) + "\n")
        print(json.dumps({"data": {"addPullRequestReviewThreadReply": {"comment": {
            "url": "https://github.com/acme/app/pull/7#discussion_r9%s" % fields["thread"].split("_")[-1]}}}}))
        sys.exit(0)
    if args[:2] == ["api", "graphql"]:
        # Each repository's PR has its own threads: FAKE_THREADS_<NAME> (`api` reads FAKE_THREADS_API) when set, and
        # FAKE_THREADS_FAIL=<name> makes reading that one fail.
        repo = next((a.split("=", 1)[1] for a in args if a.startswith("repo=")), "")
        if repo and os.environ.get("FAKE_THREADS_FAIL") == repo:
            print("gh: Could not resolve to a Repository (HTTP 502)", file=sys.stderr)
            sys.exit(1)
        nodes = json.load(open(os.environ.get("FAKE_THREADS_" + repo.upper()) or os.environ["FAKE_THREADS"]))
        print(json.dumps({"data": {"repository": {"pullRequest": {"reviewThreads": {
            "pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": nodes}}}}}))
        sys.exit(0)
    if args[0] == "api" and any(a.endswith("/pulls/7/files") for a in args):
        for name in git("diff", "--name-only", "main...HEAD").splitlines():
            patch = git("diff", "main...HEAD", "--", name)
            print(json.dumps({"filename": name, "patch": patch[patch.index("@@"):]}))
        sys.exit(0)
    if args[0] == "api" and "--input" in args and any(a.endswith("/pulls/7/reviews") for a in args):
        if os.environ.get("FAKE_REVIEW_FAIL"):
            print("gh: Unprocessable Entity (HTTP 422)", file=sys.stderr)
            sys.exit(1)
        payload = open(args[args.index("--input") + 1]).read()
        open(os.path.join(C, "posted-reviews"), "a").write(payload + "\n")
        print(json.dumps({"html_url": "https://github.com/acme/app/pull/7#pullrequestreview-%d" % bump("reviews")}))
        sys.exit(0)
    if args[:2] == ["auth", "token"]:
        print("fake-gh-token")
        sys.exit(0)
    if args[:2] == ["auth", "status"]:
        sys.exit(1 if os.environ.get("FAKE_GH_SIGNED_OUT") else 0)
    if args[:2] == ["api", "user"]:
        print("me")
        sys.exit(0)
    if args[0] == "api" and "--input" not in args and any(
            re.search(r"/(pulls|issues)/\d+/(comments|reviews)$", a) for a in args):
        if os.environ.get("FAKE_PR_COMMENTS_FAIL"):
            print("gh: Not Found (HTTP 404)", file=sys.stderr)
            sys.exit(1)
        kind = next(m.group(2) for a in args for m in [re.search(r"/(pulls|issues)/\d+/(comments|reviews)$", a)] if m)
        where = "issues" if any("/issues/" in a for a in args) else "pulls"
        path = os.environ.get("FAKE_PR_COMMENTS")
        for c in (json.load(open(path)) if path and os.path.exists(path) else []):
            if c.get("where", "pulls") == where and c.get("kind", "comments") == kind:
                print(json.dumps({k: v for k, v in c.items() if k not in ("where", "kind")}))
        sys.exit(0)
    if args[0] == "api" and "--input" not in args and any(re.search(r"^repos/[^/]+/[^/]+/pulls/\d+$", a) for a in args):
        # The PR itself, as `--jq "{author: .user.login, association: .author_association}"` leaves it: a member's
        # unless FAKE_PR_ASSOCIATION says otherwise ("" for a lookup that fails).
        association = os.environ.get("FAKE_PR_ASSOCIATION", "MEMBER")
        if not association:
            print("gh: Not Found (HTTP 404)", file=sys.stderr)
            sys.exit(1)
        print(json.dumps({"author": os.environ.get("FAKE_PR_AUTHOR", "teammate"), "association": association}))
        sys.exit(0)
    if args[0] == "api" and any(re.search(r"^orgs/[^/]+/members/[^/]+$", a) for a in args):
        # Whether a login is a member of the organisation, private members too: only the ones FAKE_ORG_MEMBERS names
        # (comma-separated), as GitHub answers 404 for everyone else.
        login = next(a for a in args if a.startswith("orgs/")).rsplit("/", 1)[1]
        open(os.path.join(C, "gh-org-members"), "a").write(login + "\n")
        if login in os.environ.get("FAKE_ORG_MEMBERS", "").split(","):
            sys.exit(0)
        print("gh: Not Found (HTTP 404)", file=sys.stderr)
        sys.exit(1)
    if args[:2] == ["pr", "create"]:
        print("https://github.com/acme/app/pull/42")
        sys.exit(0)
    if args[:2] == ["pr", "comment"]:
        # A comment posted on the PR (flow pr posting what the person added in the chat): kept with its body.
        body = open(args[args.index("--body-file") + 1]).read() if "--body-file" in args else ""
        open(os.path.join(C, "gh-pr-comments"), "a").write(json.dumps({"url": args[2], "body": body}) + "\n")
        sys.exit(0)
    if args[0] == "api":
        sys.exit(0)
    sys.exit(2)


def fake_flow_stack():
    top = git("rev-parse", "--show-toplevel")
    busy = os.environ.get("FAKE_SLOT_BUSY") == "1"
    # The app cannot start (its container exits): what stops a pass, where every slot in use is only a wait.
    broken = os.environ.get("FAKE_SLOT_BROKEN") == "1"
    built = os.path.join(C, "slot-built")
    no_image = os.environ.get("FAKE_SLOT_NO_IMAGE") == "1" and not os.path.exists(built)
    revived = os.path.join(C, "slot-revived")
    dead = os.environ.get("FAKE_SLOT_DEAD") == "1"
    if args[:1] == ["status"]:
        print(json.dumps({"slot": 1, "ready": not dead or os.path.exists(revived), "checks": []}))
    elif args[:1] == ["up"] and dead:
        open(revived, "w").write(" ".join(args))
    elif args[:1] == ["ls"]:
        print("SLOT  URL                          STATUS     WORKTREE")
        stopped = no_image or broken or os.environ.get("FAKE_SLOT_MISSING") == "1"
        print("1     http://slot1.localhost:8201  %s    %s" % ("stopped" if stopped else "running", "/elsewhere" if busy else top))
    elif args[:1] == ["up"] and no_image:
        if "--build" not in args:
            print("flow stack: image app-backend:latest not found; run: flow stack up --build", file=sys.stderr)
            sys.exit(1)
        open(built, "w").write("built")
    elif args[:1] == ["up"] and busy:
        print("every slot is in use", file=sys.stderr)
        sys.exit(1)
    elif args[:1] == ["up"] and broken:
        print("flow stack: slot 1: the app's container exited", file=sys.stderr)
        sys.exit(1)
    elif args[:1] == ["up"] and os.environ.get("FAKE_SLOT_MISSING") == "1":
        # The backend stops on a package the branch adds, even after flow stack built its image again.
        print("flow stack: slot 1: backend stopped on a missing dependency (Error: Cannot find module "
              "'@acme/widgets'); building its image from this worktree and starting it again, keeping the data\n"
              "flow stack: slot 1 started, but the app is not ready: /api/health answers 502, not 200.\n"
              "Read why with `flow stack logs backend`.\n"
              "backend is missing @acme/widgets, even after its image was built again from this worktree. Its log "
              "says: Error: Cannot find module '@acme/widgets'", file=sys.stderr)
        sys.exit(1)
    elif args[:1] == ["url"]:
        # FAKE_SLOT_API: a stand-in API of the test's own (a replay's setup requests go there).
        print(os.environ.get("FAKE_SLOT_API") or "http://localhost:8201" if "--api" in args
              else "http://slot1.localhost:8201")
    elif args[:1] == ["restart"]:
        open(os.path.join(C, "stack-restarts"), "a").write(" ".join(args[1:]) + "\n")
    elif args[:1] == ["logs"]:
        # What a service that stopped on a missing package printed (Fix it with Flow's opening quotes it).
        print("backend-1  | Error: Cannot find module '@acme/widgets'\nbackend-1  | exited with code 1")


def fake_curl():
    config = sys.stdin.read()
    open(os.path.join(C, "curl-calls"), "a").write(json.dumps({"args": args, "config": config}) + "\n")
    if "missing" in config:
        sys.exit(22)
    open(args[args.index("-o") + 1], "w").write("png")
    sys.stdout.write("image/png")


def fake_pbcopy():
    open(os.path.join(C, "clipboard"), "a").write(sys.stdin.read() + "\n")


def fake_address_findings():
    name = "check-session" if "could not settle" in prompt else "address-findings"
    bump(name)
    open(os.path.join(C, name + "-last-prompt"), "w").write(prompt)
    listing = after("- Findings, in order, each with its problem, why it matters, and the suggested fix:")
    notes = after("- Progress file (create or update it):")
    findings = json.loads(re.findall(r"^```json\n(.*?)\n```", open(listing).read(), re.S | re.M)[-1])["findings"]
    old = json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])["decisions"] if os.path.exists(notes) else []
    todo = [f for f in findings if f["key"] not in {d["key"] for d in old}]
    partial = os.environ.get("FAKE_ADDRESS_PARTIAL")
    if partial == "1" or (partial == "check" and name == "check-session"):
        todo = todo[:1]
    new = [{"key": f["key"], "decision": "skip" if i % 2 else "fix", "status": "applied", "files": ["calc.js"]}
           for i, f in enumerate(todo)]
    address_edit("findings")
    write(notes, "Findings notes", {"address": "findings", "decisions": old + new})


def address_edit(what):
    how = os.environ.get("FAKE_ADDRESS_EDIT")
    if not how or (how == "first" and os.path.exists(os.path.join(C, "address-edited"))):
        return
    open(os.path.join(C, "address-edited"), "w").write("1")
    open(os.path.join(after("- Worktree:"), "calc.js"), "a").write("// addressed %s\n" % what)


def fake_address():
    if "Findings mode" in prompt:
        return fake_address_findings()
    bump("address")
    open(os.path.join(C, "address-last-prompt"), "w").write(prompt)
    time.sleep(float(os.environ.get("FAKE_ADDRESS_SLEEP", "0")))
    comments = after("- Threads, with every comment, the code they were written on, and screenshot paths:")
    notes, replies = after("- Progress file (create or update it):"), after("- Reply drafts (create or update it):")
    threads = json.loads(re.findall(r"```json\n(.*?)\n```", open(comments).read(), re.S)[-1])["threads"]
    old = json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])["decisions"] if os.path.exists(notes) else []
    done = {d["key"] for d in old}
    todo = [th for th in threads if th["key"] not in done]
    if os.environ.get("FAKE_ADDRESS_PARTIAL") == "1":
        todo = todo[:1]
    new = [{"key": th["key"], "thread": th["id"], "url": th["url"], "decision": "fix", "status": "applied",
            "files": ["calc.js"]} for th in todo]
    address_edit("comments")
    write(notes, "Address notes", {"address": "comments", "decisions": old + new})
    drafted = json.loads(re.findall(r"```json\n(.*?)\n```", open(replies).read(), re.S)[-1])["replies"] if os.path.exists(replies) else []
    write(replies, "Replies", {"replies": drafted + [{"key": d["key"], "url": d["url"], "text": "Done. Fixed %s." % d["key"]} for d in new]})


def fake_ui_review():
    bump("ui")
    open(os.path.join(C, "ui-last-prompt"), "w").write(prompt)
    open(os.path.join(C, "ui-last-args"), "w").write(" ".join(args[:-1]))
    screens, notes, feedback = (after(label) for label in (
        "- Screenshots folder:", "- Captions and progress (create or update it):", "- Feedback file (create or update it):"))
    shots = []
    for i, tag in enumerate(("new", "changed"), 1):
        path = os.path.join(screens, "%02d-form-%s.jpg" % (i, tag))
        open(path, "w").write("jpg")
        shots.append({"id": "%02d" % i, "file": path, "tag": tag, "stubbed": False, "status": "judged"})
    if os.environ.get("FAKE_UI_PARTIAL") == "1":
        shots[1]["status"] = "pending"
    complete = all(s["status"] == "judged" for s in shots)
    open(notes, "w").write("# Screens\n\n```json\n%s\n```\n" % json.dumps(
        {"screens": "ui-review", "capture_complete": True, "complete": complete, "shots": shots}))
    open(feedback, "w").write("# UI feedback\n\n## %s\n%s\n\nThe label is unclear.\n"
                              % (os.path.basename(shots[0]["file"]), shots[0]["file"]))


# FAKE_DOC_ITEMS: Worth raising's points, and the Disputed notes a revised chapter keeps.
DOC_RAISE = """- **Breaks existing clients:** the average of no numbers was NaN and is now 0.
  Ask: do callers check for NaN?
  `calc.js:2`
- **Changes what people rely on:** the page shows 0 for an empty list. Ask: is 0 what people expect? `calc.js:2`

Nothing else here needs the author.
"""
DOC_DISPUTES = ["> **Disputed:** Codex says the average still returns NaN. Claude: it returns 0 now, `calc.js:2`.",
                "The average page calls it on every load.",
                "> **Disputed:** Codex says nothing calls it. Claude: the page does, `calc.js:1`."]

PART_DATA = {
    "surface": {"part": "surface", "summary": "1 changed screen", "inventory": [
        {"id": "I1", "surface": "Average page", "kind": "screen", "change": "changed", "what": "shows 0 for no numbers",
         "why": "empty lists returned NaN", "who": "everyone", "public": False}],
        "screens": [{"id": "S1", "journey": "Someone averages numbers", "screen": "Average page", "change": "changed",
                     "what": "shows 0 for an empty list", "states": ["default", "empty"], "criteria": ["A1"],
                     "scenarios": ["T1"]}],
        "contracts": [{"id": "C1", "kind": "cli", "change": "changed", "method": None, "path": "calc average",
                       "request": "calc average", "response": "0", "errors": [], "who": "anyone", "fields_by_role": [],
                       "sibling": None, "before": {"request": "calc average", "response": "NaN", "errors": []}}],
        "existing_users": [], "outputs": []},
    "rules": {"part": "rules", "rules": [
        {"id": "R1", "kind": "default", "change": "changed", "statement": "The average of no numbers is 0.",
         "before": "NaN", "after": "0", "evidence": {"scenarios": ["T2"], "refs": ["calc.js:1"]}, "criteria": ["A1"]}]},
    "feel": {"part": "feel", "states": [{"id": "FS1", "state": "empty", "where": "Average page", "shows": "0", "scenario": "T2", "criteria": ["A1"]}],
        "copy": [{"id": "FC1", "where": "Average page", "text": "Average: 0"}]},
    # Nothing underneath changes by default; FAKE_UNDERNEATH=1 writes UNDERNEATH instead.
    "underneath": {"part": "underneath", "summary": "Nothing underneath changes", "schema": [], "migrations": [],
                   "backfills": [], "json_keys": [], "routes": [], "also": []},
    "flows": {"part": "flows", "journeys": [
        {"id": "J1", "title": "Averaging no numbers", "statement": "An empty list averages to 0.", "before": "NaN",
         "after": "0", "criteria": ["A1"]}],
        "decisions": [{"id": "DC1", "choice": "Return 0", "instead_of": "Throw an error", "why": "callers show it",
                       "precedent": "sum() returns 0", "about": ["J1"]}]},
}

UNDERNEATH = {"part": "underneath", "summary": "1 new column and 1 migration; 1 changed route", "schema": [
    {"id": "D1", "object": "column", "name": "averages.empty_value", "change": "new", "before": None,
     "after": "numeric not null default 0", "criteria": ["A1"]}],
    "migrations": [{"id": "M1", "name": "0042_empty_average.sql", "reversible": True,
                    "down": "drops averages.empty_value", "criteria": ["A1"]}],
    "backfills": [{"id": "B1", "what": "sets empty_value on every average", "rows": "every average, about 1k",
                   "locks": False, "criteria": []}],
    "json_keys": [], "routes": [{"id": "P1", "method": "GET", "path": "/api/average", "change": "changed",
                                 "what": "0 instead of NaN for an empty list", "contract": "C1", "sibling": None}],
    "also": [{"id": "X1", "area": "config", "name": "AVERAGE_EMPTY", "change": "new", "what": "defaults to 0",
              "criteria": []}]}


def mcp_call(config, server, tool, arguments):
    """One call of a tool on an MCP server named in a --mcp-config file: started, initialized, called, closed. Returns
    the tool's text."""
    spec = (json.loads(config) if config.lstrip().startswith("{") else json.load(open(config)))["mcpServers"][server]
    proc = subprocess.Popen([spec["command"]] + list(spec.get("args") or []), stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, text=True)
    sent = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}]
    out, _ = proc.communicate("".join(json.dumps(m) + "\n" for m in sent), timeout=30)
    replies = {r.get("id"): r for r in (json.loads(x) for x in out.splitlines() if x.strip())}
    return "".join(c.get("text", "") for c in ((replies.get(2) or {}).get("result") or {}).get("content") or [])


def fake_turn():
    """One turn of a session the desktop app holds (`claude -p ... --include-partial-messages`): answers in
    stream-json and does what the terminal session's stand-in does. Sessions are remembered by id in the counter dir,
    since a resumed turn's prompt is only the user's message."""
    sid = args[args.index("--session-id") + 1] if "--session-id" in args else args[args.index("--resume") + 1]
    path = os.path.join(C, "sessions.json")
    sessions = json.load(open(path)) if os.path.exists(path) else {}
    if "--session-id" in args:
        # A chat's first turn may open with its folder of files (bin/flow run_turn `files`), before its own opening.
        opening = prompt.split("\n\n", 1)[-1] if prompt.startswith("Files for the user to look at:") else prompt
        kind = ("chat" if opening.startswith("A chat on this change")
                else "repochat" if opening.startswith(("Repository chat:", "Chat: the user opened a chat"))
                else "plan" if "plan-task/SKILL.md" in prompt
                else "thread" if "Finding thread" in prompt or "Findings pass" in prompt or "Review comments pass" in prompt or "Walkthrough thread" in prompt or "Record thread" in prompt or "Passage thread" in prompt or "Review thread" in prompt or "Step thread" in prompt or "Plan review thread" in prompt
                else "discuss" if "discuss-change/SKILL.md" in prompt or opening.startswith("The review's main chat")
                else "stack" if "stack-init/SKILL.md" in prompt
                else "cardfix" if "Fix it with Flow: the card" in prompt
                else "other")
        sessions[sid] = {"kind": kind, "task": os.environ.get("FLOW_TASK_DIR"),
                         "notes": after("- Notes file (create or update it):"),
                         "settings": after("- Write its settings to")}
    info = sessions.get(sid)
    if not info:
        print("No conversation found with session ID: %s" % sid, file=sys.stderr)
        sys.exit(1)
    m = re.search(r"\bQ1\s*[:=]\s*(\w+)", prompt)
    if m:
        info["answer"] = m.group(1)
    # Each turn that may rewrite the notes has its own copy (bin/flow kept_notes_line): this turn writes that one.
    m = re.search(r"The notes file for this reply is (\S+?) \(each reply has its own copy", prompt)
    if m:
        info["notes"] = m.group(1)
    json.dump(sessions, open(path, "w"))
    kind, task = info["kind"], info["task"]
    n = bump("%s-turn" % kind)
    open(os.path.join(C, "%s-turn-prompts" % kind), "a").write(json.dumps({"resume": "--resume" in args, "prompt": prompt}) + "\n")
    # How many checks of the findings had started by the time this turn's agent did (bin/flow turn_findings).
    started = os.path.join(C, "confirm-findings")
    open(os.path.join(C, "turn-confirms"), "a").write("%s\n" % (open(started).read().strip() if os.path.exists(started)
                                                                 else "0"))
    # A turn held back for as long as <kind>-turn-hold is there (planning that has not answered yet), and one that
    # fails while <kind>-turn-fail is.
    held = 0
    while os.path.exists(os.path.join(C, "%s-turn-hold" % kind)) and held < 120:
        time.sleep(0.1)
        held += 0.1
    if os.environ.get("FAKE_TURN_FAIL") or os.path.exists(os.path.join(C, "%s-turn-fail" % kind)):
        print("API error", file=sys.stderr)
        sys.exit(1)
    open(os.path.join(C, "%s-turn-args" % kind), "w").write(" ".join(args[:-1]))
    reply = "Turn %d of the %s conversation." % (n, kind)
    turn_sleep = os.environ.get("FAKE_TURN_SLEEP") or (open(os.path.join(C, "turn-sleep")).read().strip()
                                                       if os.path.exists(os.path.join(C, "turn-sleep")) else "")
    if turn_sleep:
        # A long turn the app stops: Ctrl+C (SIGINT) ends it the way claude does, with nothing more said.
        import signal

        def interrupted(*_):
            bump("turn-interrupted")
            sys.exit(130)
        signal.signal(signal.SIGINT, interrupted)
        print(json.dumps({"type": "system", "subtype": "init", "session_id": sid, "model": "stand-in"}), flush=True)
        print(json.dumps({"type": "stream_event", "session_id": sid, "event": {"type": "content_block_delta",
                          "delta": {"type": "text_delta", "text": "Working"}}}), flush=True)
        open(os.path.join(C, "turn-started"), "w").write(sid)
        time.sleep(float(turn_sleep))
    if kind == "stack":
        # The stack-init session may edit only the private folder; the second turn writes the profile there.
        open(os.path.join(C, "stack-turn-env"), "w").write(json.dumps(
            {k: os.environ.get(k) for k in ("FLOW_WORKTREE", "FLOW_TASK_DIR", "FLOW_STACK_SETUP")}))
        # Its steps go to the app the way the skill reports them: `flow stack progress` (lib/flowstack.py).
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "lib"))
        import flowstack
        progress = lambda *a: flowstack.main(["progress"] + list(a), None, None, C, C)
        progress("Reading the repository")
        if os.path.exists(os.path.join(C, "stack-builds")):
            # A build in `flow stack up`: flow words the agent's build step with its estimate (report_step) while
            # the turn runs, and the turn's stream passes that on before the agent says anything more.
            progress("Building the app image")
            flowstack.report_step("Building the app image, about 3 min")
            time.sleep(1.5)
        # A marker file makes the first turn write the profile, repo.json included (a first setup on a new repo).
        first = os.path.exists(os.path.join(C, "stack-writes-first"))
        if (n >= 2 or first) and info.get("settings"):
            progress("Writing the profile")
            os.makedirs(os.path.join(info["settings"], "stack"), exist_ok=True)
            if first:
                open(os.path.join(info["settings"], "repo.json"), "w").write("{}\n")
            json.dump({"web_port_base": 8300, "database": {}, "checkout_markers": []},
                      open(os.path.join(info["settings"], "stack", "stack.json"), "w"))
            reply += " The stack profile is written."
            progress("It runs", "--ready")
        else:
            progress("Where is the env file?", "--ask")
    if kind == "cardfix":
        # Fix it with Flow on a card (bin/flow CardRepair): where it runs and what the guard holds it to. The first turn
        # changes the stack profile in the private folder (what Undo puts back) and says the stop is fixed.
        open(os.path.join(C, "cardfix-turn-env"), "w").write(json.dumps(dict(
            {k: os.environ.get(k) for k in ("FLOW_WORKTREE", "FLOW_TASK_DIR", "FLOW_LINKED_WORKTREES", "FLOW_REPAIR_SLOT",
                                            "FLOW_SLOT_PROJECT")}, cwd=os.getcwd())))
        fixed_at = re.search(r"to (\S+/fixed\.json):", prompt)
        if fixed_at:
            profile = os.path.join(os.environ["FLOW_WORKTREE"], "repos", "repo", "stack", "stack.json")
            data = json.load(open(profile))
            data["rebuilt_by_repair"] = True
            json.dump(data, open(profile, "w"))
            json.dump({"summary": "Rebuilt the app's image, data kept."}, open(fixed_at.group(1), "w"))
            reply += " Rebuilt the app; it starts now."
    if kind == "thread" and os.environ.get("FAKE_THREAD_EDIT"):
        open("calc.js", "a").write("thread edit\n")
    if kind == "thread" and os.environ.get("FAKE_THREAD_REPLY"):
        reply += "\n\n" + os.environ["FAKE_THREAD_REPLY"]
    # A file in the counter dir does it for the next turn only (a live session's agent keeps the env it started with).
    decided = os.environ.get("FAKE_THREAD_DECIDE")
    if kind == "thread" and os.path.exists(os.path.join(C, "thread-decide.json")):
        decided = open(os.path.join(C, "thread-decide.json")).read()
        os.unlink(os.path.join(C, "thread-decide.json"))
    if kind == "thread" and decided and "--mcp-config" in args:
        # The person chose in the thread: the agent records it through the turn's record_decision tool (bin/flow
        # thread_tool), as a real agent would, by calling the MCP server Flow gave it. What the tool said is kept
        # (thread-decide-said), a refusal included.
        said = mcp_call(args[args.index("--mcp-config") + 1], "decide", "record_decision", json.loads(decided))
        bump("thread-decide")
        open(os.path.join(C, "thread-decide-said"), "a").write(said + "\n")
        reply += "\n\n" + said
    proposed = os.environ.get("FAKE_THREAD_PROPOSE")
    if kind == "thread" and proposed and "--mcp-config" in args:
        # The person asked for a change to what the thread is about: the agent hands it to Flow with the turn's
        # propose_change tool (bin/flow thread_tool). What the tool said is kept, a refusal included.
        said = mcp_call(args[args.index("--mcp-config") + 1], "decide", "propose_change", json.loads(proposed))
        open(os.path.join(C, "thread-propose-said"), "a").write(said + "\n")
    # A chat on the change calls the tools Flow gave it (bin/flow chat_asking), as a real agent would: FAKE_CHAT_CALLS is
    # [[tool, arguments], ...], or chat-calls.json in the counter dir for the next turn only. What each said is kept.
    called = os.environ.get("FAKE_CHAT_CALLS")
    if kind in ("chat", "discuss", "plan") and os.path.exists(os.path.join(C, "chat-calls.json")):
        called = open(os.path.join(C, "chat-calls.json")).read()
        os.unlink(os.path.join(C, "chat-calls.json"))
    if kind in ("chat", "discuss", "plan") and called:
        given = [args[i + 1] for i, a in enumerate(args) if a == "--mcp-config" and '"decide"' in args[i + 1]]
        for tool, arguments in json.loads(called) if given else []:
            open(os.path.join(C, "chat-said"), "a").write(
                json.dumps([tool, mcp_call(given[0], "decide", tool, arguments)]) + "\n")
    # FAKE_CHAT_POINT: the turn writes this point into its notes, as an agent that decides by writing would.
    point = os.environ.get("FAKE_CHAT_POINT")
    notes_at = re.search(r"The notes file for this reply is (\S+?\.md) ", prompt)
    if kind in ("chat", "discuss") and point and notes_at:
        text = open(notes_at.group(1)).read() if os.path.exists(notes_at.group(1)) else ""
        found = re.search(r"```json\n(.*?)\n```", text, re.S)
        notes = json.loads(found.group(1)) if found else {"discuss": "notes", "points": []}
        notes["points"].append(json.loads(point))
        open(notes_at.group(1), "w").write("# Notes\n\n```json\n%s\n```\n" % json.dumps(notes))
    # A blocked test's own chat (Let Flow set it up): a turn writes Flow's plan; the go ahead "sets it up" (a marker in
    # its folder) and says how it went (FAKE_SETUP=fail: not ready; =edit: it edits the change's code too), and may
    # propose keeping it for the repository (FAKE_SETUP_REMEMBER=1). FAKE_PLAN: fields of the plan to say instead (JSON,
    # `{"feasible": "partly"}`); a turn Flow started by itself (its plan line) records its prompt in auto-plan-prompt.
    plan_at = re.search(r"write the plan as it stands then to (\S+?/plan\.json)", prompt)
    if kind == "thread" and plan_at:
        json.dump(dict({"feasible": "yes", "summary": "A payments-worker container beside the app", "missing":
                        "The stack runs no payments-worker", "steps": ["Start payments-worker", "Point the app at it"],
                        "needs": []}, **json.loads(os.environ.get("FAKE_PLAN") or "{}")), open(plan_at.group(1), "w"))
    if kind == "thread" and "Flow opened this chat by itself" in prompt:
        open(os.path.join(C, "auto-plan-prompt"), "w").write(prompt)
    setup_at = re.search(r"When you finish, write (\S+?/setup\.json)", prompt)
    if kind == "thread" and setup_at:
        folder = os.path.dirname(setup_at.group(1))
        open(os.path.join(C, "setup-turn-env"), "w").write(json.dumps(
            {k: os.environ.get(k) for k in ("FLOW_UNBLOCK", "FLOW_EDIT_ONLY", "FLOW_TASK_DIR")}))
        open(os.path.join(folder, "payments-worker.started"), "w").write("set up\n")
        how = os.environ.get("FAKE_SETUP", "ready")
        if how == "edit":
            open("calc.js", "a").write("setup edit\n")
        if os.environ.get("FAKE_SETUP_REMEMBER"):
            os.makedirs(os.path.join(folder, "profile"), exist_ok=True)
            json.dump({"web_port_base": 8100, "services_added": ["payments-worker"]},
                      open(os.path.join(folder, "profile", "stack.json"), "w"))
        json.dump({"ready": how != "fail", "summary": "payments-worker runs beside the app",
                   "why": "the payments-worker image would not start" if how == "fail" else None,
                   "undo": "docker rm -f the payments-worker container",
                   "remember": "Run payments-worker in every slot" if os.environ.get("FAKE_SETUP_REMEMBER") else None},
                  open(setup_at.group(1), "w"))
        reply += " Set up payments-worker."
    if kind in ("chat", "repochat", "discuss", "other"):
        open(os.path.join(C, "%s-turn-cwd" % kind), "w").write(json.dumps(
            dict({k: os.environ.get(k) for k in ("FLOW_WORKTREE", "FLOW_TASK_DIR", "FLOW_EDIT_ONLY",
                                                     "FLOW_CHAT", "FLOW_CODE_HELD", "FLOW_PLAN_TURN")}, cwd=os.getcwd())))
    if kind == "chat" and (os.environ.get("FAKE_CHAT_EDIT") or os.path.exists(os.path.join(C, "chat-edit"))):
        # A chat on the change that edits (after approval): its change, and its point in the discussion's notes.
        open("calc.js", "a").write("chat edit %d\n" % n)
        if info.get("notes"):
            notes = info["notes"]
            points = json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])["points"] \
                if os.path.exists(notes) else []
            points.append({"id": "D%d" % (len(points) + 1), "decision": "change", "status": "applied",
                           "file": "calc.js", "line": 2, "note": "from a chat", "summary": "chat edit in calc.js"})
            open(notes, "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes",
                                                                                     "points": points}))
    if kind == "chat" and os.environ.get("FAKE_FIX_PLAN_ONLY") and info.get("notes") and os.path.exists(info["notes"]):
        # A chat that may edit makes the fixes decided in the app, each a paragraph in the plan's release note.
        notes = info["notes"]
        points = json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])["points"]
        for point in points:
            if point.get("decision") == "change" and point.get("status") == "pending":
                open(os.path.join(task, "plan.md"), "a").write("made %s\n" % point.get("id"))
                point.update({"status": "applied", "summary": "made in plan.md"})
        open(notes, "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": points}))
    if kind == "plan":
        # FAKE_PLAN_CHANGE: the conversation changes the plan's first criterion to these words (a replan).
        criteria = [dict(PLAN_CRITERIA[0], text=os.environ["FAKE_PLAN_CHANGE"])] + PLAN_CRITERIA[1:] \
            if os.environ.get("FAKE_PLAN_CHANGE") else PLAN_CRITERIA
        # Earlier rounds' answers to the plan review stay in the plan, as the revise prompt asks.
        try:
            had = json.loads(re.findall(r"```json\n(.*?)\n```", open(os.path.join(task, "plan.md")).read(),
                                        re.S)[-1]).get("plan_review_responses")
        except (OSError, IndexError, ValueError, AttributeError):
            had = None
        write(os.path.join(task, "plan.md"), "Plan", dict({
            "plan": "plan", "acceptance_criteria": criteria,
            "open_decisions": [{"id": "Q1", "question": "Round?", "recommended": "round half up", "kind": "behaviour",
                                                "answer": info.get("answer") or os.environ.get("FAKE_PLAN_ANSWER")}],
            "test_scenarios": PLAN_SCENARIOS}, **({"plan_review_responses": had} if had else {})))
        plan_sections(os.path.join(task, "plan.md"))
        if "plan-review.md" in prompt and not os.environ.get("FAKE_PLAN_NOEDIT"):
            with open(os.path.join(task, "plan.md"), "a") as f:
                f.write("\n## Plan review responses\n- **PLAN-1:** changed: round %d\n" % bump("plan-revision"))
        reply += " Q1 is %s." % ("answered" if info.get("answer") or os.environ.get("FAKE_PLAN_ANSWER") else "open")
    elif kind == "discuss" and info.get("notes"):
        notes = info["notes"]
        points = json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])["points"] \
            if os.path.exists(notes) else []
        for point in points:
            if point.get("decision") == "change" and point.get("status") == "pending" and point.get("change_of"):
                # A change decided after the build: the code follows it, and plan.md's first criterion is brought in
                # line, citing the decision, as discuss-change's "A change decided after the build" asks.
                open("calc.js", "a").write("made %s\n" % point.get("id"))
                plan_path = os.path.join(task, "plan.md")
                text = open(plan_path).read()
                data = json.loads(re.findall(r"```json\n(.*?)\n```", text, re.S)[-1])
                first = data["acceptance_criteria"][0]
                if "(decision %s)" % point["change_of"] not in first["text"]:
                    first["text"] = "%s %s (decision %s)" % (first["text"], point.get("summary") or "",
                                                              point["change_of"])
                blocks = list(re.finditer(r"```json\n(.*?)\n```", text, re.S))
                last = blocks[-1]
                open(plan_path, "w").write(text[:last.start()] + "```json\n%s\n```" % json.dumps(data)
                                           + text[last.end():])
                point.update({"status": "applied", "summary": "made in calc.js; plan.md A1 cites %s"
                              % point["change_of"]})
            elif point.get("decision") == "change" and point.get("status") == "pending":
                # FAKE_FIX_PLAN_ONLY: the fix is a paragraph in the plan's release note, and no code changes.
                open(os.path.join(task, "plan.md") if os.environ.get("FAKE_FIX_PLAN_ONLY") else "calc.js", "a").write(
                    "made %s\n" % point.get("id"))
                point.update({"status": "applied", "summary": "made in calc.js"})
        if "make the decided changes" in prompt.lower() or not points:
            open("calc.js", "a").write("discussed change %d\n" % n)
            points.append({"id": "D%d" % (len(points) + 1), "decision": "change", "status": "applied", "file": "calc.js",
                           "line": 2, "note": "name this better", "summary": "renamed in calc.js"})
        open(notes, "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": points}))
    print(json.dumps({"type": "system", "subtype": "init", "session_id": sid, "model": "stand-in"}))
    fake_compact(sid)
    if os.environ.get("FAKE_TURN_TOOLS") or os.path.exists(os.path.join(C, "turn-tools")):
        for line in TOOL_EVENTS:
            print(json.dumps(dict(line, session_id=sid)))
    # A reply Flow carries on with the browser (bin/flow run_turn browser_later) drives it, and says the ask again only
    # with FAKE_TURN_SAYS_AGAIN.
    carried = prompt.startswith("You have the browser now")
    if os.environ.get("FAKE_TURN_BROWSER") or carried:
        # The turn drives the chat's browser (the Playwright MCP's tool, as Claude names it).
        print(json.dumps({"type": "assistant", "session_id": sid, "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": "toolu_b1", "name": "mcp__browser__browser_navigate",
             "input": {"url": "http://localhost:8201/orders/42"}}]}}))
    reply += ("\n\n" + os.environ["FAKE_TURN_SAYS"]) if os.environ.get("FAKE_TURN_SAYS") and (
        not carried or os.environ.get("FAKE_TURN_SAYS_AGAIN")) else ""
    print(json.dumps({"type": "stream_event", "session_id": sid, "event": {"type": "content_block_delta",
                      "delta": {"type": "text_delta", "text": reply[:10]}}}))
    # FAKE_TURN_CONTEXT: how large the session's context is (its last request's input). Flow has no limit on it: the
    # tests report a large one to see that nothing moves the conversation.
    size = os.environ.get("FAKE_TURN_CONTEXT") or (open(os.path.join(C, "turn-context")).read().strip()
                                                    if os.path.exists(os.path.join(C, "turn-context")) else "")
    print(json.dumps({"type": "assistant", "session_id": sid, "message": dict({"role": "assistant", "content": [
        {"type": "text", "text": reply}]}, **({"usage": {"input_tokens": int(size)}} if size else {}))}))
    print(json.dumps({"type": "result", "subtype": "success", "session_id": sid, "result": reply, "duration_ms": 10,
                      "duration_api_ms": 8, "num_turns": 1, "total_cost_usd": 0.0123,
                      "usage": {"input_tokens": 120, "output_tokens": 45, "cache_read_input_tokens": 30}}))


def fake_compact(sid):
    """FAKE_TURN_COMPACT (or a turn-compact file in the counter dir): in this reply the tool summarises the session's
    earlier messages by itself, in the events Claude Code 2.1 sends when run the way Flow runs it. "ok": before the
    reply's first words; "failed": an attempt that fails within milliseconds, the reply going on; "mid": after the
    reply's first words. A number after the word is how many seconds the summarising takes (SIGINT ends it, as Stop
    does). The start (`compacting`) and the end (`compact_result`) are `status` events; only a summary that worked is
    followed by the mark that the earlier messages were replaced (`compact_boundary`) and the summary itself, as a
    message of the tool's own."""
    how = os.environ.get("FAKE_TURN_COMPACT") or (open(os.path.join(C, "turn-compact")).read().strip()
                                                  if os.path.exists(os.path.join(C, "turn-compact")) else "")
    if not how:
        return
    word, _, secs = how.partition(" ")
    say = lambda ev: print(json.dumps(dict(ev, session_id=sid)), flush=True)  # noqa: E731
    bump("turn-compact-said")
    say({"type": "system", "subtype": "status", "status": "requesting"})
    if word == "mid":
        say({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": "Looking."}]}})
        say({"type": "system", "subtype": "status", "status": "requesting"})
    say({"type": "system", "subtype": "status", "status": "compacting", "compact_output_chars": 0})
    if word == "failed":
        say({"type": "system", "subtype": "status", "status": None, "compact_result": "failed",
             "compact_error": "too_few_groups"})
        return
    if secs:
        import signal
        signal.signal(signal.SIGINT, lambda *_: sys.exit(130))
        time.sleep(float(secs))
    say({"type": "system", "subtype": "status", "status": None, "compact_result": "success"})
    say({"type": "system", "subtype": "compact_boundary", "compact_metadata": {
        "trigger": "auto", "pre_tokens": 150000, "post_tokens": 12000}})
    say({"type": "user", "isSynthetic": True, "message": {"role": "user", "content": [{"type": "text", "text": (
        "This session is being continued from a previous conversation that ran out of context. The summary below "
        "covers the earlier portion of the conversation.")}]}})


# FAKE_TURN_TOOLS=1: a turn that thinks, then reads a file and runs a command that fails, as claude reports them.
TOOL_EVENTS = [
    {"type": "stream_event", "event": {"type": "content_block_delta", "index": 0,
                                       "delta": {"type": "thinking_delta", "thinking": "Let me look at calc.js"}}},
    {"type": "assistant", "message": {"role": "assistant", "content": [
        {"type": "thinking", "thinking": "Let me look at calc.js first.", "signature": "sig"}]}},
    {"type": "stream_event", "event": {"type": "content_block_start", "index": 1, "content_block": {
        "type": "tool_use", "id": "toolu_1", "name": "Read", "input": {}}}},
    {"type": "stream_event", "event": {"type": "content_block_delta", "index": 1, "delta": {
        "type": "input_json_delta", "partial_json": "{\"file_path\": \"calc.js\"}"}}},
    {"type": "assistant", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "toolu_1", "name": "Read", "input": {"file_path": "calc.js"}}]}},
    {"type": "user", "message": {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "toolu_1", "content": "orig\n", "is_error": False}]}},
    {"type": "assistant", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "toolu_2", "name": "Bash", "input": {"command": "npm test", "description": "Run tests"}}]}},
    {"type": "user", "message": {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "toolu_2", "content": "npm: command not found", "is_error": True}]}},
]


def fake_draft():
    """skills/draft-record: FAKE_DRAFT says what the conversation settled - nothing (unset), a decision from the
    person's newest turn, one that supersedes the card's newest decision (the hint's words as its quote), one quoting
    words the person never said, evidence for the item, or a finding."""
    bump("draft-record")
    open(os.path.join(C, "draft-record-args"), "w").write(" ".join(args[:-1]))
    given = json.load(open(re.search(r"The conversation and the card: (\S+?)\. ", prompt).group(1)))
    open(os.path.join(C, "draft-record-given.json"), "w").write(json.dumps(given))
    want = os.environ.get("FAKE_DRAFT")
    said = [t for t in given["turns"] if t.get("person")]
    last = said[-1] if said else {"turn": None, "person": given.get("said") or ""}
    about = [b["id"] for b in given["behaviours"]][:1]
    days = re.search(r"(\d+) days", (given.get("hint") or "") + " " + last["person"])
    decision = {"kind": "decision", "question": "How long a download link lasts",
                "chosen": "Links expire after %s days" % (days.group(1) if days else 7),
                "why": "downloads are shared outside the org", "alternatives": ["Links never expire"], "about": about,
                "settles": "rules", "supersedes": None, "quote": last["person"], "turn": last["turn"]}
    proposals = []
    if want == "decision":
        proposals = [decision]
    elif want == "reworded":
        # The same decision in other words, and one that adds to it (answered_once_test).
        proposals = [dict(decision, chosen="Links expire %s days after they are sent" % (days.group(1) if days else 7)),
                     dict(decision, chosen="Links expire after 7 days, and admins can renew a link once")]
    elif want == "supersede":
        quote = given.get("hint") or last["person"]
        proposals = [dict(decision, supersedes=given["decisions"][-1]["id"] if given["decisions"] else None,
                          quote=quote, turn=None if given.get("hint") else last["turn"])]
    elif want == "invented":
        proposals = [dict(decision, quote="Make every link last forever")]
    elif want == "evidence":
        proposals = [{"kind": "evidence", "about": about, "shows": "The link email says it expires in 7 days",
                      "source": (given.get("item") or {}).get("source"), "holds": True}]
    elif want == "pull_request":
        proposals = [{"kind": "pull_request", "where": "description",
                      "body": "Links now expire after 7 days. Thanks @sam and @ghost for the idea.",
                      "why": "a caveat for reviewers"}, {"kind": "pull_request", "where": "nowhere", "body": " "}]
    elif want == "plan_change":
        proposals = [{"kind": "plan_change", "summary": "Drop the v2 half and keep v1 only", "quote": last["person"],
                      "turn": last["turn"]}]
    elif want == "finding":
        proposals = [{"kind": "finding", "title": "Links never expire", "detail": "A forwarded link works for ever.",
                      "where": "share.js", "severity": "high", "quote": last["person"], "turn": last["turn"]}]
    print("Drafted.\n\n```json\n%s\n```" % json.dumps({"proposals": proposals}))


def fake_draft_build():
    """skills/draft-build: the list of changes a repository chat settled, from its turns and the list as it stands.

    Scripted by files in the counter folder: `draft-build-answer.json` is answered as it is (a test's exact list);
    `draft-build-fail` fails the pass; `draft-build-hold` holds it back for as long as the file is there (a pass that
    overlaps a start). Otherwise, in propose mode: the offered changes stay as they are; a list in Flow's newest
    reply after a line "Changes to build:" ("1. Title: one line", with "(after N)" for one that waits) adds each
    change the list does not have yet; "build it" in a turn settles the one change the stand-in always knew; and
    "start 1 and 2" in the newest message marks those rows as asked for. In brief mode it drafts that one change,
    with the newest message in its notes, or nothing when a started change already has its title."""
    bump("draft-build")
    given = json.load(open(re.search(r"The conversation and the repositories: (\S+?)\. ", prompt).group(1)))
    open(os.path.join(C, "draft-build-given.json"), "w").write(json.dumps(given))
    open(os.path.join(C, "draft-build-args"), "w").write(" ".join(args[:-1]))
    hold, waited = os.path.join(C, "draft-build-hold"), 0
    while os.path.exists(hold) and waited < 120:
        time.sleep(0.1)
        waited += 0.1
    if os.path.exists(os.path.join(C, "draft-build-fail")):
        print("API error", file=sys.stderr)
        sys.exit(1)
    scripted = os.path.join(C, "draft-build-answer.json")
    if os.path.exists(scripted):
        print("Drafted.\n\n```json\n%s\n```" % open(scripted).read())
        return
    said = [t["person"] for t in given["turns"]]
    have = given.get("changes") or []
    names = [r["name"] for r in given["repos"]]
    known = "Average of an empty list is 0"
    if given["mode"] == "brief":
        started = any(c["title"] == known for c in have if c["state"] in ("starting", "started"))
        draft = None if started else {"title": known, "line": "An empty list averages to 0.", "repos": names[:1],
                                      "notes": "Make average return 0 for an empty list.\n\nDecided:\n- " + said[-1]}
        print("Drafted.\n\n```json\n%s\n```" % json.dumps({"draft": draft}))
        return
    offered = [dict(c) for c in have if c["state"] == "offered"]
    titles = {c["title"] for c in have}
    listed = re.search(r"Changes to build:\n((?:\d+\. .+\n?)+)", given["turns"][-1]["flow"] + "\n")
    fresh = []
    for n, row in enumerate(re.findall(r"\d+\. (.+)", listed.group(1)) if listed else [], 1):
        waits = re.search(r"\s*\(after (\d+)\)\s*$", row)
        title, _, line = (row[:waits.start()] if waits else row).partition(": ")
        if title not in titles:
            fresh.append({"id": "new-%d" % n, "title": title, "line": line, "repos": names[:1],
                          "notes": "%s\n\nDecided:\n- as listed in the chat." % (line or title),
                          "after": "new-%s" % waits.group(1) if waits else None,
                          "waits": "After change %s" % waits.group(1) if waits else None})
    if any("build it" in x.lower() for x in said) and known not in titles and not listed:
        fresh.append({"id": "new-0", "title": known, "line": "An empty list averages to 0.", "repos": names[:1],
                      "notes": "Make average return 0 for an empty list.\n\nDecided:\n- " + said[-1]})
    out = offered + fresh
    asked = re.match(r"start ([\d, and]+)$", said[-1].strip().lower())
    for n in [int(x) for x in re.findall(r"\d+", asked.group(1))] if asked else []:
        if 0 < n <= len(out):
            out[n - 1]["start"] = True
    # The one change the person set aside comes back once they ask for it.
    again = next((dict(c) for c in have if c["state"] == "aside"), None)
    if again and "build it now" in said[-1].lower():
        out.append(again)
    print("Drafted.\n\n```json\n%s\n```" % json.dumps({"changes": out, "dropped": []}))


def fake_scenario():
    """skills/draft-scenario: the person's words as a scenario (or, asked for a check, as one check); FAKE_SCENARIO=bad
    answers a scenario with no checks, which flow refuses."""
    show = re.search(r"The rows and the card's tests: (\S+?)\. ", prompt)
    if show:
        fake_show_plan(json.load(open(show.group(1))))
        return
    bump("draft-scenario")
    given = json.load(open(re.search(r"Their words and the card: (\S+?)\. ", prompt).group(1)))
    open(os.path.join(C, "draft-scenario-given.json"), "w").write(json.dumps(given))
    words = given["words"]
    if given["asks_for"] == "check":
        print("Drafted.\n\n```json\n%s\n```" % json.dumps({"check": {"what": words[0].upper() + words[1:]}}))
        return
    about = [b["id"] for b in given["behaviours"]][:1] + ["Z9"]
    scenario = {"name": words[0].upper() + words[1:], "via": "suite" if given["suite"] else "ui",
                "steps": ["Open the average page", "Enter %s" % words, "Save"],
                "checks": [] if os.environ.get("FAKE_SCENARIO") == "bad" else [{"what": "It is accepted"}, "No error shows"],
                "proves": about, "decisions": [d["id"] for d in given["decisions"]][:1] + ["nope:Q9"]}
    if given.get("correcting"):
        scenario["name"] = given["correcting"]["name"] + " (" + words + ")"
    print("Drafted.\n\n```json\n%s\n```" % json.dumps({"scenario": scenario}))


def fake_show_plan(given):
    """skills/draft-scenario, "Showing behaviours working": the plan for a show run's rows. FAKE_SHOW_PLAN gives the
    answer as JSON (`{"plan": [...]}`), or `fail` for an answer with no plan; by default one new test shows every row."""
    bump("show-plan")
    open(os.path.join(C, "show-plan-given.json"), "w").write(json.dumps(given))
    how = os.environ.get("FAKE_SHOW_PLAN")
    if how == "fail":
        print("I could not plan these.")
        return
    if how:
        print("Planned.\n\n```json\n%s\n```" % how)
        return
    rows = [r["id"] for r in given["rows"]]
    first = given["rows"][0]["statement"] if given["rows"] else "it"
    print("Planned.\n\n```json\n%s\n```" % json.dumps({"plan": [{"how": "new", "rows": rows, "scenario": {
        "name": "Shows that " + first[0].lower() + first[1:], "via": "ui", "steps": ["Open the average page", "Look"],
        "checks": [{"what": first}], "proves": rows, "decisions": []}}]}))


def added_scenarios():
    """The scenarios the person added, as the test prompt lists them, each run: FAKE_ADDED_FAIL names the ids that
    fail (their first check fails)."""
    found = re.search(r"^- Scenarios the person added [^\n]*\n((?:  - \{.*\}\n?)+)", prompt, re.M)
    out = []
    for line in (found.group(1).splitlines() if found else []):
        s = json.loads(line.strip()[2:])
        failed = s["id"] in os.environ.get("FAKE_ADDED_FAIL", "").split(",")
        out.append({"id": s["id"], "name": s["name"], "via": s["via"], "did": "; ".join(s["steps"]),
                    "expected": s["checks"][0]["what"], "actual": "refused" if failed else "accepted",
                    "result": "fail" if failed else "pass", "added_by": "you", "proves": s["proves"],
                    "decisions": s["decisions"], "screenshots": [], "steps": [{"name": x, "ms": 100} for x in s["steps"]],
                    "states_seen": ["success"],
                    "checks": [{"what": c["what"], "result": "fail" if failed and n == 0 else "pass"}
                               for n, c in enumerate(s["checks"])],
                    "mocks": [{"service": "payments", "method": "POST", "path": "/v1/charges", "status": 201}]})
    return out


def record_cli(scenarios, cwd=None):
    """FAKE_REC: T2 runs a command through `flow rec` (and on the base branch, with FAKE_REC_BASE), as the skill asks, in
    `cwd` (a pass with no stack: the copy of the code Flow made for it), and names the recording in its exchange; the typed text beside it is a reenactment Flow ignores."""
    import shlex
    flow = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bin", "flow")
    command = shlex.split(os.environ["FAKE_REC"])
    runs = [["--as", "T2-run"]] + ([["--base", "--as", "T2-run"]] if os.environ.get("FAKE_REC_BASE") else [])
    for extra in runs:
        r = subprocess.run([flow, "rec"] + extra + ["--"] + command, capture_output=True, text=True, cwd=cwd,
                           stdin=subprocess.DEVNULL)
        with open(os.path.join(C, "rec-runs"), "a") as f:
            f.write(json.dumps({"args": extra, "code": r.returncode, "out": r.stdout, "err": r.stderr}) + "\n")
    for sc in scenarios:
        if sc["id"] == "T2":
            sc["via"] = "cli"
            sc["exchanges"] = [{"kind": "cli", "cast": "test-casts/T2-run.cast", "request": "typed by hand",
                                "response": "A REENACTMENT", "status": 0},
                               {"kind": "cli", "cast": "../elsewhere/T2-run.cast", "request": "typed by hand"}]
            sc["checks"] = [{"id": "c1", "what": "the export says the orders' total", "result": "pass",
                             "seen": "The export said how many orders there were and their total", "exchange": 0},
                            {"id": "c2", "what": "nothing from outside the card is shown", "result": "pass",
                             "seen": "Only the card's own recording was shown", "exchange": 1}]


def browser_stream():
    """FAKE_TEST_STREAM: the tester's browser work as Claude streams it (a recorded stream: its browser calls and their
    results, Flow's reporting calls, the video copies), which Flow records its browser tests from."""
    for line in open(os.environ["FAKE_TEST_STREAM"]).read().splitlines():
        if json.loads(line).get("type") in ("assistant", "user"):
            print(line)
    sys.stdout.flush()


def flow_http(name, *request):
    """`flow http` as the skill asks for every API check: Flow makes the request and keeps the exchange."""
    flow = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bin", "flow")
    r = subprocess.run([flow, "http", "--as", name] + list(request), capture_output=True, text=True,
                       stdin=subprocess.DEVNULL)
    with open(os.path.join(C, "http-runs"), "a") as f:
        f.write(json.dumps({"name": name, "code": r.returncode, "out": r.stdout, "err": r.stderr}) + "\n")
    return r


def fake_before():
    """The Before pass's run on the old app (FAKE_BEFORE's checks): a `ui` one takes its screenshot, an `api` one sends
    GET /api/orders/42 through `flow http`; FAKE_BEFORE_SLOW waits for that file to exist first (60 s at most)."""
    bump("before-pass")
    open(os.path.join(C, "before-last-prompt"), "w").write(prompt)
    until = os.environ.get("FAKE_BEFORE_SLOW")
    deadline = time.time() + 60
    while until and not os.path.exists(until) and time.time() < deadline:
        time.sleep(0.1)
    plan = json.load(open(after("- The checks to see on the old app (chosen from the change, nothing else):")))
    shots, out = after("- Screenshots folder:"), []
    for b in plan["befores"]:
        seen = dict(b, seen="On the old app, %s" % b.get("what", "it held"))
        if b.get("via") == "api":
            # Named as `flow http` says it kept it (the Before pass's requests go to before-http/).
            r = flow_http("%s-order" % b["id"], "GET", "/api/orders/42")
            kept = re.search(r"kept (\S+\.http)", r.stderr)
            seen["exchange"] = {"kind": "http", "http": kept.group(1) if kept else "?"}
        else:
            open(os.path.join(shots, "%s-1-total.png" % b["id"]), "wb").write(png_bytes(rgb=(200, 80, 80)))
            seen["shot"] = "before-shots/%s-1-total.png" % b["id"]
        out.append(seen)
    open(after("- Write before-report.md to:"), "w").write(
        "# Before\n\n%s\n\n```json\n%s\n```\n" % ("\n".join("- %s: %s" % (b["id"], b["seen"]) for b in out),
                                                    json.dumps({"report": "before", "befores": out})))


def fake_early():
    """The first tests, beside the reviews (lib/flowearly.py): each scenario passes with a screenshot and a video, or as
    FAKE_EARLY says ({"T2": "fail"}); FAKE_EARLY_UNTIL holds it until that file exists (120 s at most), told to Flow's
    channel as its first scenario under way; FAKE_EARLY=stops writes no report."""
    n = bump("test-early")
    open(os.path.join(C, "test-early-prompt"), "w").write(prompt)
    ids = re.search(r"^- Only these scenarios: ([A-Z0-9, ]+)\.", prompt, re.M).group(1).split(", ")
    folder = os.path.dirname(after("- Write test-report.md to:"))
    spec = json.load(open(os.path.join(folder, "reporting.json")))
    told = lambda **sc: open(spec["file"], "w").write(json.dumps({"pass": spec["pass"], "scenarios": sc}))  # noqa: E731
    told(**{ids[0]: {"name": "average", "result": None}})
    open(re.search(r"^- Progress file \([^\n]*\): (\S+)$", prompt, re.M).group(1), "w").write("signed in as flow-test\n")
    if os.environ.get("FAKE_EARLY_UNTIL"):
        open(os.path.join(C, "early-agent"), "w").write(str(os.getpid()))
        deadline = time.time() + 120
        while not os.path.exists(os.environ["FAKE_EARLY_UNTIL"]) and time.time() < deadline:
            time.sleep(0.05)
    how = os.environ.get("FAKE_EARLY") or "{}"
    if how == "stops":
        return
    how, scenarios = json.loads(how), []
    for i in ids:
        shot = "test-shots/%s-1-end.png" % i
        open(os.path.join(folder, shot), "wb").write(png_bytes(rgb=(80, 120, 200)))
        open(os.path.join(folder, "test-videos", "%s.webm" % i), "w").write("webm early")
        result = how.get(i, "pass")
        scenarios.append({"id": i, "name": {"T1": "average", "T2": "empty"}.get(i, i), "result": result, "via": "ui",
                          "actual": "early look %d" % n, "screenshots": [shot], "steps": [], "states_seen": [],
                          "checks": [{"id": "c1", "what": "it shows", "result": result, "seen": "Seen early", "shot": shot}]})
    flow_http("early-order", "GET", "/api/orders/42") if os.environ.get("FAKE_TEST_HTTP") else None
    write(after("- Write test-report.md to:"), "Tests", {"report": "test-report", "scenarios": scenarios, "logins": [
        {"where": "Sign-in", "user": "early@example.com", "password": "flow-test-1", "made_by": ids[0]}]})


def name_befores(scenarios, shots):
    """FAKE_TEST_BEFORE ({"T1": "B1", ...}): the check that repeats each before names it; an API scenario sends its
    request through `flow http` (FAKE_TEST_HTTP)."""
    links = json.loads(os.environ.get("FAKE_TEST_BEFORE") or "{}")
    for sc in scenarios:
        bid = links.get(sc["id"])
        if not bid:
            continue
        if os.environ.get("FAKE_TEST_HTTP") and sc["id"] == "T2":
            flow_http("T2-order", "GET", "/api/orders/42")
            sc.update(via="api", exchanges=[{"kind": "http", "http": "test-http/T2-order.http",
                                             "request": "typed by hand", "response": "A REENACTMENT"}])
            sc["checks"] = [{"id": "c1", "what": "the order answers", "result": "pass", "seen": "The order answered",
                             "exchange": 0, "before": bid},
                            {"id": "c2", "what": "a before nobody saw", "result": "pass", "seen": "It held",
                             "exchange": 0, "before": "B9"}]
        else:
            sc["checks"] = [{"id": "c1", "what": "the total shows", "result": "pass", "seen": "The total showed",
                             "shot": "test-shots/T1-1-end.png", "before": bid}]


def add_checks(scenarios):
    """The checks the person added to scenarios, each passing, in its scenario's `checks`."""
    found = re.search(r"^- Checks the person added to scenarios [^\n]*\n((?:  - \{.*\n?)+)", prompt, re.M)
    for line in (found.group(1).splitlines() if found else []):
        c = json.loads(line.strip()[2:])
        for sc in scenarios:
            if sc["id"] == c["of"]:
                # In its own words, as a real pass does: the id copied back is what says which check it is.
                sc.setdefault("checks", []).append({"what": "Checked: %s" % c["what"], "added": c["added"],
                                                    "result": "pass"})


ECHO = ("Done: the total now adds the tax.\n\nCaf\u00e9 \u2713 \u2014 every order on /orders/42 is counted.\n"
        "```json\n{\"ok\": true}\n```")


def fake_echo():
    """A step whose output is known (tests/run.py activity_stream_test): ECHO on stdout, FAKE_ECHO_ERR's words on
    stderr first, and FAKE_ECHO_EXIT as its exit."""
    if os.environ.get("FAKE_ECHO_ERR"):
        sys.stderr.write(os.environ["FAKE_ECHO_ERR"] + "\n")
        sys.stderr.flush()
    print(ECHO)
    if int(os.environ.get("FAKE_ECHO_EXIT") or 0):
        sys.exit(int(os.environ["FAKE_ECHO_EXIT"]))


def plan_review_says():
    """The plan review's final message, counted and kept as any step's."""
    n = bump("plan-review")
    open(os.path.join(C, "plan-review-prompt"), "w").write(prompt)
    open(os.path.join(C, "plan-review-args"), "w").write(" ".join(args[:-1]))
    mode = os.environ.get("FAKE_PLAN_REVIEW", "")
    revise = mode == "revise" or (mode == "revise_once" and n == 1)
    findings = [{"id": "PLAN-1", "severity": "high", "status": "open" if revise else "resolved",
                 "title": "misses the empty list", "problem": "...", "consequence": "...", "suggestion": "..."}] \
        if mode else []
    # FAKE_PLAN_FINDINGS: the review's findings as given (JSON), such as ones `answered_by` what the change settled.
    if os.environ.get("FAKE_PLAN_FINDINGS"):
        findings = json.loads(os.environ["FAKE_PLAN_FINDINGS"])
    return "# Plan review\n\n```json\n%s\n```" % json.dumps(
        {"review": "plan-review", "round": n, "verdict": "revise" if revise else "approve", "findings": findings})


# What the stand-in for the private details check takes for an email address and a phone number.
PRIVATE_EMAIL = re.compile(r"[\w.+-]+@(?!example\.(?:com|org|net)\b)[\w-]+(?:\.[\w-]+)+")
PRIVATE_PHONE = re.compile(r"\+\d[\d ()-]{8,}\d")


def pr_says():
    """What a test has the PR's writer put in its draft: FAKE_PR_TITLE_SAYS after the title, FAKE_PR_SAYS after the
    description (a private detail the check before posting should find)."""
    title, body = os.environ.get("FAKE_PR_TITLE_SAYS", ""), os.environ.get("FAKE_PR_SAYS", "")
    return (" " + title if title else "", "\n" + body if body else "")


def fake_private():
    """The check for private details before a post (bin/flow private_checked): by default it names every email
    address outside the example domains (to user@example.com) and every phone number written with a leading plus (to
    555-0100) in the texts it was given. FAKE_PRIVATE_SWAPS (a JSON list of {find, replace, kind}) is its fixed answer
    instead; FAKE_PRIVATE=fail makes it fail, =hang keeps it running (its pid is kept in private-pid), =junk answers
    without JSON, =nolist answers JSON with no list. What it was given is kept (private-given.jsonl, private-prompt),
    and each run is counted (private-details)."""
    bump("private-details")
    open(os.path.join(C, "private-prompt"), "w").write(prompt)
    given = json.load(open(re.search(r"The texts: (\S+?)\. ", prompt).group(1)))
    open(os.path.join(C, "private-given.jsonl"), "a").write(json.dumps([x["text"] for x in given["texts"]]) + "\n")
    how = os.environ.get("FAKE_PRIVATE")
    if how == "fail":
        sys.exit(1)
    if how == "hang":
        open(os.path.join(C, "private-pid"), "w").write(str(os.getpid()))
        time.sleep(600)
        return
    if how == "junk":
        print("I read the texts and they look fine to me.")
        return
    if how == "nolist":
        print("Checked.\n\n```json\n%s\n```" % json.dumps({"swaps": "none"}))
        return
    if os.environ.get("FAKE_PRIVATE_SWAPS"):
        swaps = json.loads(os.environ["FAKE_PRIVATE_SWAPS"])
    else:
        said = "\n".join(x["text"] for x in given["texts"])
        swaps = [{"find": m, "replace": "user@example.com", "kind": "contact"} for m in sorted(set(PRIVATE_EMAIL.findall(said)))] \
            + [{"find": m, "replace": "555-0100", "kind": "contact"} for m in sorted(set(PRIVATE_PHONE.findall(said)))]
    print("Checked.\n\n```json\n%s\n```" % json.dumps({"swaps": swaps}))


def fake_claude():
    task = os.environ.get("FLOW_TASK_DIR")
    if "--include-partial-messages" in args:
        fake_turn()
        return
    if "- Mode: echo" in prompt:
        fake_echo()
        return
    if "- Mode: replay setup" in prompt:
        fake_replay_setup()
        return
    if "Mode: review setup" in prompt:
        bump("setup")
        state = json.load(open(re.search(r"\(most likely first\): (\S+?)\.\s", prompt).group(1)))
        sdk = [c["path"] for c in state["candidates"] if c.get("repo") == "acme/sdk"]
        print("I'll link the SDK worktree.\n```json\n%s\n```" % json.dumps(
            {"reply": "Linking the SDK worktree.", "link": sdk[:1], "unlink": [], "no_test": None, "light": None, "focus": None}))
        return
    if "-p" in args and "skills/draft-scenario/SKILL.md" in prompt:
        fake_scenario()
        return
    if "-p" in args and "skills/draft-record/SKILL.md" in prompt:
        fake_draft()
        return
    if "-p" in args and "skills/draft-build/SKILL.md" in prompt:
        fake_draft_build()
        return
    if "-p" in args and "skills/plain-words/SKILL.md" in prompt:
        # What each test saw in plain words (flow record --plain): nothing unless FAKE_PLAIN=1, which says each one
        # plainly; FAKE_PLAIN=fail fails the pass.
        bump("plain-words")
        given = json.load(open(re.search(r"The tests: (\S+?)\. ", prompt).group(1)))
        open(os.path.join(C, "plain-words-given.json"), "w").write(json.dumps(given))
        if os.environ.get("FAKE_PLAIN") == "fail":
            sys.exit(1)
        out = [{"id": s["id"], "seen": "The sync fetched new orders twice and set its next run for an hour later."}
               for s in given["scenarios"]] if os.environ.get("FAKE_PLAIN") == "1" else []
        # FAKE_CAPTIONS: the evidence page's captions to answer with, as JSON ({"captions": [...], "headline": ...}).
        print("Said plainly.\n\n```json\n%s\n```" % json.dumps(dict(json.loads(os.environ.get("FAKE_CAPTIONS") or "{}"),
                                                                     seen=out)))
        return
    if "-p" in args and "skills/explain-failure/SKILL.md" in prompt:
        # The write-up of failing tests (flow findings --explain-tests): nothing unless FAKE_EXPLAIN=1, which explains
        # each failure; FAKE_EXPLAIN=fail fails the pass.
        bump("explain-failure")
        given = json.load(open(re.search(r"The failures and the change: (\S+?)\. ", prompt).group(1)))
        open(os.path.join(C, "explain-failure-given.json"), "w").write(json.dumps(given))
        if os.environ.get("FAKE_EXPLAIN") == "fail":
            sys.exit(1)
        out = [{"id": f["id"], "title": "%s %s fails end to end" % (f["id"], f.get("name") or "a case"),
                "failure_scenario": "A member who tries %s sees an error." % (f.get("name") or "it"),
                "who": "every member", "cause": "The handler never checks the empty case.", "file": "calc.js",
                "line": 2, "fix": "Return 0 for an empty list.", "reach": "everyday", "reach_why": "any empty list",
                "impact": "moderate", "impact_why": "the page shows an error", "kind": "defect"}
               for f in given["failures"]] if os.environ.get("FAKE_EXPLAIN") == "1" else []
        print("Explained.\n\n```json\n%s\n```" % json.dumps({"explanations": out}))
        return
    # ---- Decisions shown by what needs attention (0.5.1): the stand-ins for the second look and the same-decision pass.
    if "-p" in args and "skills/second-look/SKILL.md" in prompt:
        # skills/second-look: one verdict per choice given (`The choices: <file>. `). By default a behaviour choice is
        # one someone would see and a build choice is not; FAKE_SECOND_LOOK is a JSON map of a choice's id to the
        # fields its verdict says instead, and FAKE_SECOND_LOOK=fail makes the pass fail.
        bump("second-look")
        if os.environ.get("FAKE_SECOND_LOOK") == "fail":
            sys.exit(1)
        given = json.load(open(re.search(r"The choices: (\S+?)\. ", prompt).group(1)))
        open(os.path.join(C, "second-look-given.json"), "w").write(json.dumps(given))
        want = json.loads(os.environ.get("FAKE_SECOND_LOOK") or "{}")
        print("Judged.\n\n```json\n%s\n```" % json.dumps({"choices": [dict({
            "id": c["id"], "sees": c.get("kind") == "behaviour", "costly": False, "contested": False,
            "effect": "Someone using the shop would get %s, not %s." % (c.get("choice"), c.get("instead"))},
            **want.get(c["id"], {})) for c in given.get("choices") or []]}))
        return
    if "-p" in args and "skills/same-finding/SKILL.md" in prompt and "The decisions: " in prompt:
        # skills/same-finding, decisions mode: one answer per pair given (`The decisions: <file>. `). FAKE_SAME_DECISION
        # is a JSON map of "a|b" (a shell pattern, for a finding's key: "risk:RK1|BUG-1@*") to `decision` or
        # `disagree`; every other pair is `different`.
        import fnmatch
        bump("same-decision")
        given = json.load(open(re.search(r"The decisions: (\S+?)\. ", prompt).group(1)))
        open(os.path.join(C, "same-decision-given.json"), "w").write(json.dumps(given))
        want = json.loads(os.environ.get("FAKE_SAME_DECISION") or "{}")
        said = lambda p: next((v for k, v in want.items() if fnmatch.fnmatchcase("%s|%s" % (p["a"], p["b"]), k)),
                              None)
        print("Compared.\n\n```json\n%s\n```" % json.dumps({"pairs": [
            dict({"a": p["a"], "b": p["b"], "same": said(p) or "different"},
                 **({"why": "Both settle where the order search runs."} if said(p) else {}))
            for p in given.get("pairs") or []]}))
        return
    if "-p" in args and "skills/same-finding/SKILL.md" in prompt and "The failures: " in prompt:
        # The fold pass's problems mode (flow record --plain): FAKE_SAME_PROBLEM is a JSON list of groups of member
        # keys; nothing is folded without it.
        bump("same-problem")
        given = json.load(open(re.search(r"The failures: (\S+?)\. ", prompt).group(1)))
        open(os.path.join(C, "same-problem-given.json"), "w").write(json.dumps(given))
        groups = json.loads(os.environ.get("FAKE_SAME_PROBLEM") or "[]")
        print("Grouped.\n\n```json\n%s\n```" % json.dumps({"groups": groups}))
        return
    if "-p" in args and "skills/same-finding/SKILL.md" in prompt:
        # The check of later findings against earlier ones (flow findings --same-as): FAKE_SAME_AS is a JSON map of a
        # later finding's id to the earlier finding's id it restates; nothing restates anything without it.
        bump("same-finding")
        given = json.load(open(re.search(r"The findings: (\S+?)\. ", prompt).group(1)))
        open(os.path.join(C, "same-finding-given.json"), "w").write(json.dumps(given))
        want = json.loads(os.environ.get("FAKE_SAME_AS") or "{}")
        ids = lambda key: key.split(":", 1)[-1].split("@")[0]
        matches = []
        for x in given["later"]:
            to = [k for k in x["compare_with"] if ids(k) == want.get(ids(x["key"]))]
            matches.append({"key": x["key"], "same_as": to[0] if to else None})
        print("Matched.\n\n```json\n%s\n```" % json.dumps({"matches": matches}))
        return
    if "-p" in args and "skills/private-details/SKILL.md" in prompt:
        fake_private()
        return
    if "-p" in args and "skills/same-meaning/SKILL.md" in prompt:
        # The read marks' meaning check (flow record --meaning): words that are the same once case, punctuation and
        # "code" are left out mean the same; anything else changed. FAKE_MEANING=fail makes the pass fail.
        bump("same-meaning")
        if os.environ.get("FAKE_MEANING") == "fail":
            sys.exit(1)
        given = json.load(open(re.search(r"The pairs: (\S+?)\. ", prompt).group(1)))
        flat = lambda w: re.sub(r"\bcode\b|[^a-z0-9]+", "", json.dumps(w, sort_keys=True).lower())
        # A walkthrough choice against its earlier answer (kind choice): titles under half alike (lib/flowcarry.py
        # similarity) are another item; a title whose numbers moved changed; else the same meaning.
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "lib"))
        import flowcarry

        def choice(p):
            was, now = p["then"].get("words") or "", p["now"].get("words") or ""
            if flowcarry.similarity(was, now) < 0.5:
                return {"id": p["id"], "same": False, "other": True}
            if re.findall(r"\d+", was) != re.findall(r"\d+", now):
                return {"id": p["id"], "same": False, "change": "Says something new: " + now[:40]}
            return {"id": p["id"], "same": True}
        print("Checked.\n\n```json\n%s\n```" % json.dumps({"verdicts": [
            choice(p) if p.get("kind") == "choice" else
            {"id": p["id"], "same": True} if flat(p["then"]) == flat(p["now"]) else
            {"id": p["id"], "same": False, "change": "Says something new: " + (p["now"].get("words") or "")[:40]}
            for p in given["pairs"]]}))
        return
    if "-p" in args and ("skills/check-decision/SKILL.md" in prompt or "skills/link-behaviours/SKILL.md" in prompt):
        # The record's cheap passes (tests/record_test.py answers them with its own stand-in): nothing conflicts or
        # links here.
        bump("record-pass")
        verdict = {"verdict": "clear", "conflicts": []}
        # FAKE_DIRECTION: a change decided after the build changes what the change is for (check-decision's "A change
        # of direction"), when its words contain this.
        given = re.search(r"What to compare it with: (\S+?)\. ", prompt)
        if os.environ.get("FAKE_DIRECTION") and given and "link-behaviours" not in prompt:
            d = json.load(open(given.group(1))).get("decision") or {}
            if d.get("after_build") and os.environ["FAKE_DIRECTION"].lower() in (d.get("chosen") or "").lower():
                verdict["direction"] = "This change averages numbers; this makes it a different change."
        # A change after the build that the code already does (FAKE_ALREADY: words it contains), and one about how
        # it's built (words with "background job" or "move it into"): check-decision's "A change after the build".
        if given and "link-behaviours" not in prompt:
            d = json.load(open(given.group(1))).get("decision") or {}
            words = (d.get("chosen") or "").lower()
            if d.get("after_build"):
                verdict["kind"] = "build" if re.search(r"background job|move it into", words) else "behaviour"
                if os.environ.get("FAKE_ALREADY") and os.environ["FAKE_ALREADY"].lower() in words:
                    verdict["already"] = "The numbers are already averaged that way."
        # FAKE_CHECK_VERDICT: more of the verdict (JSON), for a check that says the decision replaces or closes one.
        if given and "link-behaviours" not in prompt and os.environ.get("FAKE_CHECK_VERDICT"):
            verdict.update(json.loads(os.environ["FAKE_CHECK_VERDICT"]))
            open(os.path.join(C, "check-input"), "w").write(open(given.group(1)).read())
        print("```json\n%s\n```" % json.dumps({"links": []} if "link-behaviours" in prompt else verdict))
        return
    if "discuss-change/SKILL.md" in prompt:
        bump("discuss")
        open(os.path.join(C, "discuss-prompt"), "w").write(prompt)
        point = {"id": "D1", "file": "calc.js", "line": 2, "note": "name this better"}
        points = [point]
        if "someone else's PR" in prompt:
            point["decision"] = "comment"
            if os.environ.get("FAKE_DISCUSS_EDIT"):
                open("calc.js", "a").write("reviewer edit\n")
                points.append({"id": "D2", "decision": "change", "status": "applied", "file": "calc.js", "line": 11,
                               "note": "the user asked for the fix", "summary": "fixed the name in calc.js"})
        else:
            point.update({"decision": "change", "status": "applied", "summary": "renamed in calc.js"})
            open("calc.js", "a").write("discussed change\n")
            points += [{"id": "D%d" % n, "decision": "change", "status": "applied", "finding": key, "file": "calc.js",
                        "line": 2, "note": "walk fix", "summary": "made in calc.js"}
                       for n, key in enumerate(sorted(set(re.findall(r"\bwalk:[A-Z]+-\d+", prompt))), 2)]
        open(after("- Notes file (create or update it):"), "w").write(
            "# Discussion\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": points}))
        return
    if "--resume" in args and "The user is here now" in prompt:
        bump("test-handoff")
        open(os.path.join(C, "test-handoff-args"), "w").write(" ".join(args[:-1]))
        # A report of only the scenarios that waited, as asked: the others keep their results in the card's record.
        out = re.search(r"only these scenarios to (\S+?): every other", prompt).group(1)
        waited = re.search(r"are waiting on them: ([^.]+)\.", prompt).group(1).split(", ")
        names = {"T1": "average", "T2": "empty"}
        write(out, "Tests", {"report": "test-report", "scenarios": [
            {"id": i, "name": names.get(i, i), "result": "pass"} for i in waited]})
        return
    if "-p" in args and "skills/review-plan/SKILL.md" in prompt:
        print(plan_review_says())
        return
    if "-p" in args and "address-comments/SKILL.md" in prompt and "Brief mode" in prompt:
        bump("address-brief")
        open(os.path.join(C, "address-brief-prompts"), "a").write(re.search(r"(?:thread|finding) (\d+/\d+)", prompt).group(1) + "\n")
        if os.environ.get("FAKE_SLOW") == "address-brief" and os.environ.get("FAKE_SLOW_UNTIL"):
            # Held until the test says so (the file exists), FAKE_SLOW_SECS at most: a round still drafting. Says it
            # started (<until>.started), so the test acts while it runs.
            open(os.environ["FAKE_SLOW_UNTIL"] + ".started", "a").write("%d\n" % os.getpid())
            deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "120"))
            while not os.path.exists(os.environ["FAKE_SLOW_UNTIL"]) and time.time() < deadline:
                time.sleep(0.1)
        # Ends with the proposal the app reads: a fix for an odd thread, a reply for an even one, and a reply that
        # keeps the code when the person's correction says so.
        key = re.search(r"\(key `([^`]+)`", prompt).group(1)
        n = int(re.search(r"_(\d+)-", key).group(1)) if re.search(r"_(\d+)-", key) else 1
        hint = re.search(r'corrects it, in their words: "(.*?)"\. Write the thread again', prompt, re.S)
        if hint:
            open(os.path.join(C, "address-redraft-prompts"), "a").write(prompt + "\n---\n")
        # Push back: the person's reason, checked against the code (it does not hold when it says "never").
        pushed = re.search(r'Push back mode: .*?Their reason, in their words: "(.*?)"\. Follow', prompt, re.S)
        if pushed:
            open(os.path.join(C, "address-push-back-prompts"), "a").write(prompt + "\n---\n")
        fix = n % 2 == 1 and not hint and not pushed
        proposal = {"action": "fix" if fix else "reply", "about": "What thread %d asks about the average" % n,
                    "right": fix, "evidence": "calc.js:%d %s." % (n, "divides by the list's length" if fix else
                                                                  "matches the old export"),
                    "change": "The average of an empty list is 0." if fix else "",
                    "reply": "Done. The average of an empty list is 0." if fix else
                    "Kept it as is: %s." % (hint.group(1) if hint else pushed.group(1) if pushed
                                            else "it matches the old export"),
                    "same_as": None}
        if pushed:
            holds = "never" not in pushed.group(1)
            proposal["push_back"] = {"reason": pushed.group(1), "holds": holds,
                                     "objection": None if holds else "calc.js:2 still reaches this with an empty list."}
        if n == 6:
            # The same ask as thread 1, on another line; its draft @-mentions the reviewer, which flow takes out.
            proposal.update(same_as="PRRT_1-100", reply="Done, @lead. Same fix as on line 1.")
        if n == 8:
            # A thread whose fix would go against a decision: it waits on the person, with why.
            proposal["needs_you"] = "Goes against your decision to keep the old export"
        if "What a fix must not go against" in prompt:
            open(os.path.join(C, "address-brief-against"), "a").write(prompt.split("What a fix must not go against", 1)[1] + "\n")
        open(re.search(r"with the Write tool to (\S+)\.", prompt).group(1), "w").write(
            "prepared thread\n\n```json\n%s\n```\n" % json.dumps(proposal))
        return
    if "-p" in args and "Mode: comment revision" in prompt:
        bump("comment-revise")
        drafts = json.load(open(re.search(r"numbered as the user sees them: (\S+?)\.\s", prompt).group(1)))
        ask = prompt.split("The user's request: ", 1)[1].strip()
        target = int(ask.split(":")[0]) if ask.split(":")[0].isdigit() else None
        comments = [{"ids": c["ids"], "file": c.get("file"), "line": c.get("line"),
                     "body": "Shorter: %s" % c["body"] if c["number"] == target else c["body"]} for c in drafts]
        print("```json\n%s\n```" % json.dumps({"comments": comments}))
        return
    if "-p" in args and "Revise the wording of " in prompt:
        # The writing check's one pass (skills/writing-rules.md): a plan or PR draft comes back with its first flagged
        # sentence marked as reworded; findings come back with the first one's fields reworded, the old text kept
        # and a sentence added, so the other checks on that text still hold.
        bump("writing-pass")
        open(os.path.join(C, "writing-pass-prompts"), "a").write(prompt + "\n---\n")
        if os.environ.get("FAKE_SLOW") == "writing-pass" and os.environ.get("FAKE_SLOW_UNTIL"):
            # Held until the test says so (the file exists), FAKE_SLOW_SECS at most: a pass still running.
            deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "120"))
            while not os.path.exists(os.environ["FAKE_SLOW_UNTIL"]) and time.time() < deadline:
                time.sleep(0.1)
        whole = re.search(r"Revise the wording of the (?:plan|PR draft) (\S+) by", prompt)
        behaviours = re.search(r"Revise the wording of the plan's behaviours \(its acceptance criteria\) in (\S+) by",
                               prompt)
        if behaviours:
            # The plan's flagged criteria: the first one comes back as a sentence, the rest as they were.
            text = open(behaviours.group(1)).read()
            data = json.loads(re.findall(r"```json\n(.*?)\n```", text, re.S)[-1])
            first = (data.get("acceptance_criteria") or [{}])[0]
            print("Reworded.\n\n<part>\n%s\n</part>" % json.dumps(
                [{"id": first.get("id"), "text": "A person on the page sees what happens next. Reworded."}]))
        elif whole:
            print("Reworded.\n\n<part>\n%s</part>" % open(whole.group(1)).read())
        else:
            given = json.loads(re.search(r"```json\n(.*?)\n```", prompt, re.S).group(1))
            first = sorted(given)[0]
            print("```json\n%s\n```" % json.dumps({"wording": {first: {k: "%s Reworded." % v for k, v in
                                                                       given[first].items()}}}))
        return
    if "-p" in args and "Mode: comment drafts" in prompt:
        bump("comment-drafts")
        open(os.path.join(C, "comment-drafts-prompt"), "w").write(prompt)
        decisions = json.load(open(re.search(r"The decisions to draft are in (\S+)\.", prompt).group(1)))
        open(os.path.join(C, "comment-drafts-decisions"), "w").write(json.dumps(decisions))
        # What the user said in their conversations about these findings, when flow gives it (kept for the test).
        talk = re.search(r"in their conversations \(each one's own thread, and the card's chat\): (\S+)\.", prompt)
        open(os.path.join(C, "comment-drafts-conversations"), "w").write(open(talk.group(1)).read() if talk else "")
        existing = json.load(open(re.search(r"already have on the PR, the user's and others' \(\d+\): (\S+)\.", prompt).group(1)))
        # A decision counts as already raised when one of the user's PR comments names its ID.
        seen = {d["id"]: c["url"] for d in decisions for c in existing if d["id"] in c["body"]}
        comments = [{"ids": [d["id"]], "file": d.get("file"), "line": d.get("line"), "body": "Draft for %s." % d["id"]}
                    for d in decisions if d["id"] not in seen]
        already = [{"ids": [i], "url": u, "why": "same point"} for i, u in seen.items()]
        print("Drafts\n\n```json\n%s\n```" % json.dumps({"comments": comments, "already_posted": already}))
        return
    # A review-fix prompt names the skills of the reviews behind its findings; it is still the fixer.
    if "-p" in args and "- Mode: review-fix" not in prompt and ("skills/review-writing/SKILL.md" in prompt or "skills/confirm-findings/SKILL.md" in prompt
                         or "a review lane the person added" in prompt or "second bug review" in prompt or OPEN_BUG_REVIEW in prompt
                         or LENS_REVIEW.search(prompt)
                         or "skills/review-cross-repo/SKILL.md" in prompt or "skills/review-merge/SKILL.md" in prompt
                         or "skills/%s/SKILL.md" % os.environ.get("FAKE_REFUSE") in prompt
                         or "skills/walkthrough-doc/SKILL.md" in prompt
                         or ("skills/triage-findings/SKILL.md" in prompt and "Brief mode" in prompt)
                         or ("skills/walk-review/SKILL.md" in prompt and "Brief mode" in prompt)):
        if "skills/triage-findings/SKILL.md" in prompt:
            bump("triage-brief-on-claude")
        if "skills/walk-review/SKILL.md" in prompt:
            bump("walk-brief-on-claude")
        if "skills/walkthrough-doc/SKILL.md" in prompt:
            bump("doc-on-claude")
        out = os.path.join(C, "claude-out-%d-%d" % (os.getpid(), time.time() * 1000))
        fake_exec(out)
        sys.stdout.write(open(out).read())
        os.remove(out)
        return
    if "-p" not in args and "address-comments/SKILL.md" in prompt:
        fake_address()
        return
    if "-p" not in args and "triage-findings/SKILL.md" in prompt:
        bump("triage-on-claude")
        fake_session()
        return
    if "-p" not in args and "walk-review/SKILL.md" in prompt:
        bump("walk-on-claude")
        fake_session()
        return
    if "-p" not in args and "ui-review/SKILL.md" in prompt:
        fake_ui_review()
        return
    if "-p" not in args:
        open(os.path.join(C, "plan-prompt"), "w").write(("RESUME " if "--resume" in args else "") + prompt)
        bump("plan")
        write(os.path.join(task, "plan.md"), "Plan", {
            "plan": "plan", "acceptance_criteria": PLAN_CRITERIA,
            "open_decisions": [{"id": "Q1", "question": "Round?", "recommended": "round half up", "kind": "behaviour",
                                                "options": ["round half up", "truncate"],
                                                "answer": os.environ.get("FAKE_PLAN_ANSWER")}],
            "test_scenarios": PLAN_SCENARIOS,
            "linked_worktrees": [p for p in os.environ.get("FAKE_PLAN_LINK", "").split(os.pathsep) if p]})
        plan_sections(os.path.join(task, "plan.md"))
        if os.environ.get("FAKE_PLAN_QUESTIONS"):
            # A plan grouped by the four questions: the intended answer to each, and each criterion's and scenario's.
            plan_md = os.path.join(task, "plan.md")
            text = open(plan_md).read()
            data = json.loads(re.findall(r"```json\n(.*?)\n```", text, re.S)[-1])
            data.update({"intended": {"behaves": "An empty list averages to 0.", "looks": "Unchanged.",
                                      "feels": "Unchanged.", "rules": "The average of no numbers is 0, not NaN."},
                         "acceptance_criteria": [
                             {"id": "A1", "text": "The average of an empty list is 0.", "question": "rules"},
                             {"id": "A2", "text": "Other averages are unchanged.", "question": "behaves"}],
                         "test_scenarios": [{"id": "T1", "name": "average", "question": "behaves", "proves": ["A2"]},
                                            {"id": "T2", "name": "empty", "question": "rules", "proves": ["A1"]}]})
            open(plan_md, "w").write(text[:text.rindex("```json")] + "```json\n%s\n```\n" % json.dumps(data))
        if "plan-review.md" in prompt and not os.environ.get("FAKE_PLAN_NOEDIT"):
            with open(os.path.join(task, "plan.md"), "a") as f:
                f.write("\n## Plan review responses\n- **PLAN-1:** changed: round %d\n" % bump("plan-revision"))
        return
    if "bug review" in prompt:
        # The bug review on Claude Code, through its code-review skill: the report goes to the file it names.
        bug_review(re.search(r"to (\S+review-bugs(?:@\S+)?\.md)", prompt).group(1))
        return
    if "- Mode: resolve-conflicts" in prompt:
        fake_resolve()
        return
    if "- Mode: before, choosing" in prompt:
        # The Before pass's choice (skills/implement-plan Mode: before): FAKE_BEFORE, as JSON (a list of checks); unset,
        # the change alters nothing that exists.
        bump("before-choose")
        open(os.path.join(C, "before-choose-prompt"), "w").write(prompt)
        if os.environ.get("FAKE_CHOOSE_STARTS_APP"):
            # The person clicks Try it while the checks are chosen: the change's app starts in that worktree.
            subprocess.run([os.environ["FLOW_STACK_BIN"], "up", "--keep-data"],
                           cwd=os.environ["FAKE_CHOOSE_STARTS_APP"], capture_output=True)
        chosen = json.loads(os.environ.get("FAKE_BEFORE") or "[]")
        print("Chose.\n\n```json\n%s\n```" % json.dumps({"befores": chosen,
                                                         "none": None if chosen else "the change only adds a page"}))
        return
    if "- Mode: before" in prompt:
        fake_before()
        return
    if "- Mode: test" in prompt and "A first look at the change" in prompt:
        fake_early()
        return
    if "- Mode: test" in prompt:
        bump("test")
        if os.environ.get("FAKE_SLOW") == "test" and os.environ.get("FAKE_SLOW_UNTIL"):
            # The test pass held running until the test says so, FAKE_SLOW_SECS at most.
            deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "120"))
            while not os.path.exists(os.environ["FAKE_SLOW_UNTIL"]) and time.time() < deadline:
                time.sleep(0.1)
        open(os.path.join(C, "test-last-prompt"), "w").write(prompt)
        open(os.path.join(C, "test-last-args"), "w").write(" ".join(args[:-1]))
        suite = re.search(r"flow copied the worktree as it is now \(without \.git\) to (\S+): install", prompt)
        if suite:
            # No stack: the project's own tests, mapped to the scenarios they cover, and the run as one item.
            src = suite.group(1)
            open(os.path.join(C, "test-suite-copy"), "w").write("\n".join(sorted(
                os.path.relpath(os.path.join(d, f), src) for d, dirs, files in os.walk(src) for f in files)))
            scenarios = [
                {"id": "T1", "name": "average", "result": "pass", "via": "suite", "did": "pytest tests/test_calc.py",
                 "expected": "the average", "actual": "2 passed", "screenshots": [], "steps": [], "states_seen": []},
                {"id": "T2", "name": "empty", "result": "untestable", "via": "", "did": "", "expected": "",
                 "actual": "", "note": "no test covers it, and there is no app to run", "screenshots": []},
                {"id": "X1", "name": "the project's tests", "result": "pass", "via": "suite", "did": "pytest",
                 "expected": "every test passes", "actual": "12 passed", "screenshots": [], "steps": [],
                 "states_seen": []}]
            if os.environ.get("FAKE_TEST_STREAM"):
                browser_stream()
            if os.environ.get("FAKE_REC"):
                record_cli(scenarios, src)
            if os.environ.get("FAKE_SUITE_PAGE_T1"):
                # T1 is about a page: seen in the browser, with nothing to start first.
                scenarios[0].update({"via": "ui", "actual": "the page shows the average", "did": "opened the page"})
                scenarios[0]["checks"] = [{"id": "c1", "what": "the page shows the average", "result": "pass",
                                           "seen": "The page showed the average of the numbers"}]
            if os.environ.get("FAKE_SUITE_PAGE"):
                # T2 is about a page the project serves itself: seen in the browser, with how to start its server.
                scenarios[1].update({"via": "ui", "result": "pass", "actual": "the page says so",
                                     "needs": os.environ["FAKE_SUITE_PAGE"]})
            write(after("- Write test-report.md to:"), "Tests", {"report": "test-report", "scenarios": scenarios,
                                                                  "has_app": bool(os.environ.get("FAKE_HAS_APP"))})
            return
        shots = after("- Screenshots folder:")
        # A pass inside a command (run_test's `narrow`) leaves out the tests whose replay broke: no run, no media, no result for them
        # (FAKE_IGNORE_LEAVE: a tester that runs them anyway, which Flow then drops).
        left = re.search(r"^- Leave out these scenarios: ([A-Z0-9, ]+)\.", prompt, re.M)
        left = [] if not left or os.environ.get("FAKE_IGNORE_LEAVE") else left.group(1).split(", ")
        if left:
            open(os.path.join(C, "test-left-out"), "w").write(", ".join(left))
        if os.environ.get("FAKE_TEST_STOP"):
            if os.environ.get("FAKE_TEST_SAYS"):
                print(json.dumps({"type": "assistant", "message": {"role": "assistant", "content": [
                    {"type": "text", "text": "Now testing T1.\nT1 passed: the average shows."}]}}))
                sys.stdout.flush()
            open(os.path.join(shots, "T1-0-setup.png"), "w").write("png")
            if os.environ.get("FAKE_REC"):
                record_cli([])  # what it recorded before it stopped
            open(re.search(r"^- Progress file \([^\n]*\): (\S+)$", prompt, re.M).group(1), "w").write("set up flow-test-fixture\n")
            return
        if shots and "T1" not in left:
            open(os.path.join(shots, "T1-1-end.png"), "wb").write(png_bytes())
            if os.environ.get("FAKE_BEFORE_SHOTS"):
                open(os.path.join(shots, "T1-1-before-default.png"), "wb").write(png_bytes())
        # FAKE_NO_VIDEO=1: a pass that records no video of T1.
        videos = None if os.environ.get("FAKE_NO_VIDEO") else after("- Videos folder:")
        if videos and os.environ.get("FAKE_REAL_MEDIA") and "T1" not in left:
            # A real two-second recording, for an app's evidence view; ffmpeg, when installed, cuts it to an mp4.
            shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "stand-in-video.webm"), os.path.join(videos, "T1.webm"))
        elif videos and "T1" not in left:
            # Not a real recording: flow cannot cut it, so it keeps it as recorded.
            open(os.path.join(videos, "T1.webm"), "w").write("webm")
        only = re.search(r"^- Only these scenarios: ([A-Z0-9, ]+)\.", prompt, re.M)
        keep = lambda scenarios: [s for s in scenarios if (not only or s["id"] in only.group(1).split(", "))
                                  and s["id"] not in left]
        if only:
            open(os.path.join(C, "test-only"), "w").write(only.group(1))
        scenarios = keep([
            {"id": "T1", "name": "average", "result": "pass", "via": "ui", "did": "opened the average page",
             "expected": "the average", "actual": "the average",
             "screenshots": ["test-shots/T1-1-end.png", "test-shots/never-taken.png"],
             "steps": [{"name": "open the average page", "ms": 820}, {"name": "show the average", "ms": 2410}],
             "states_seen": ["loading", "success"]},
            {"id": "T2", "name": "empty", "result": os.environ.get("FAKE_T2", "pass"), "note": os.environ.get("FAKE_T2_NOTE", "returned NaN"),
             "file": "calc.js", "line": 2, "steps": [{"name": "open it with no numbers", "ms": None}],
             "states_seen": ["empty"]}])
        # FAKE_MORE_TESTS: more scenarios the pass runs, as a JSON list (`[{"id": "T3", "name": "banner", ...}]`).
        scenarios += keep(json.loads(os.environ.get("FAKE_MORE_TESTS") or "[]"))
        # FAKE_TEST_NAMES: other names for the scenarios, as JSON (`{"T1": "empty"}`): a pass that numbered them anew.
        for sc in scenarios:
            sc["name"] = json.loads(os.environ.get("FAKE_TEST_NAMES") or "{}").get(sc["id"], sc["name"])
        # FAKE_T2_FIELDS: more fields for T2, as JSON (`{"proves": ["A1"], "by": "you"}`).
        for sc in scenarios:
            if sc["id"] == "T2":
                sc.update(json.loads(os.environ.get("FAKE_T2_FIELDS") or "{}"))
        # FAKE_PARTS: the changed parts each scenario went through, as JSON (`{"T1": ["web/page.js::render"]}`).
        for sc in scenarios:
            if sc["id"] in json.loads(os.environ.get("FAKE_PARTS") or "{}"):
                sc["parts"] = json.loads(os.environ["FAKE_PARTS"])[sc["id"]]
        scenarios += keep(added_scenarios())
        if os.environ.get("FAKE_REC"):
            record_cli(scenarios)
        add_checks(scenarios)
        name_befores(scenarios, shots)
        if os.environ.get("FAKE_BEFORE_SHOTS") and scenarios and scenarios[0]["id"] == "T1":
            # The same state on the base commit, and one that was never taken.
            scenarios[0]["before_screenshots"] = ["test-shots/T1-1-before-default.png", "test-shots/never-taken-before.png"]
        # A card across repositories: each scenario names the apps it exercised, by the names the prompt gives.
        names = re.search(r"give each scenario `apps`: .*?by these names \(([^)]*)\)", prompt)
        if names:
            apps = [a.strip() for a in names.group(1).split(",") if a.strip()]
            for n, sc in enumerate(scenarios):
                sc["apps"] = apps if n == 0 else apps[:1]
        if os.environ.get("FAKE_TEST_SAYS"):
            # A tester that gives its results only in its own output, never in the progress file.
            print(json.dumps({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": (
                "Reusing the setup from the progress file.\n" + "\n".join(
                    "Now testing %s.\n%s %s." % (s["id"], s["id"], "passed" if s["result"] == "pass" else "failed")
                    for s in scenarios))}]}}))
            sys.stdout.flush()
        if os.environ.get("FLOW_CACHE_DIR"):
            # Who says they use Flow's browser while the pass runs (lib/flowplay.py claim).
            users = os.path.join(os.environ["FLOW_CACHE_DIR"], "agent-browser", "users")
            open(os.path.join(C, "browser-users"), "w").write(
                json.dumps(sorted(os.listdir(users)) if os.path.isdir(users) else []))
        if os.environ.get("FAKE_TEST_STREAM"):
            browser_stream()
        # The logins and values the pass used, beside the scenarios (JSON object of the extra keys).
        extras = json.loads(os.environ.get("FAKE_TEST_EXTRAS") or "{}")
        if "- Only what the changes could affect" in prompt:
            # A pass after a finished one on older code: it reruns what FAKE_RERUN names (default: all it would run),
            # writes its choice in the progress file first, and keeps the others with a reason.
            every = re.search(r"Every scenario: ([A-Z0-9, ]+)\.", prompt).group(1).split(", ")
            pick = os.environ.get("FAKE_RERUN")
            rerun = [s["id"] for s in scenarios] if pick is None else [i for i in pick.split(",") if i]
            kept = [i for i in every if i not in rerun]
            progress = re.search(r"write your choice in the progress file \((\S+)\)", prompt).group(1)
            with open(progress, "a") as f:
                f.write("\n## This pass\n- Rerunning: %s\n%s" % (", ".join(rerun), "".join(
                    "- Keeping %s: the changed file is not on its path\n" % i for i in kept)))
                f.write("".join("- %s: %s\n" % (s["id"], s["result"]) for s in scenarios if s["id"] in rerun))
            extras["kept"] = [{"id": i, "why": "the changed file is not on its path"} for i in kept
                              if i not in os.environ.get("FAKE_KEPT_UNSAID", "").split(",")]
            scenarios = [s for s in scenarios if s["id"] in rerun]
        write(after("- Write test-report.md to:"), "Tests", dict({"report": "test-report", "scenarios": scenarios},
                                                                 **extras))
        return
    if "- Mode: review-fix" in prompt:
        bump("autofix")
        open(os.path.join(C, "autofix-last-prompt"), "w").write(prompt)
        ids = [f["id"] for f in json.load(open(after("decide (JSON, with each one's confirmation verdict and evidence):")))]
        how = os.environ.get("FAKE_AUTOFIX", "")
        if how == "none":
            report = {"applied": [], "deferred": [], "rejected": [{"id": i, "reason": "not real"} for i in ids]}
        else:
            if how != "bad":
                open(os.path.join(after("- Worktree:"), "calc.js"), "a").write("// review fix\n")
                if os.environ.get("FAKE_AUTOFIX_LINKED"):
                    open(os.path.join(os.environ["FAKE_AUTOFIX_LINKED"], "client.py"), "a").write("# review fix\n")
            if os.environ.get("FAKE_AUTOFIX_DOC") and "(round 1 of" in prompt:
                os.makedirs(os.path.join(after("- Worktree:"), "docs"), exist_ok=True)
                open(os.path.join(after("- Worktree:"), "docs", "guide.md"), "w").write("Set the limit to 10.\n")
            keep = ids[:-1] if how == "bad" else ids
            # FAKE_AUTOFIX_DEFER: the findings it defers to the person, by id (comma-separated).
            defer = [i for i in keep if i in os.environ["FAKE_AUTOFIX_DEFER"].split(",")] \
                if os.environ.get("FAKE_AUTOFIX_DEFER") else [] if how == "applyall" else keep[:1]
            outside = keep[1:2] if how == "oos" else []
            report = {"applied": [{"id": i, "summary": "fixed"} for i in keep if i not in defer + outside],
                      "deferred": [{"id": i, "reason": "scope"} for i in defer],
                      "out_of_scope": [{"id": i, "reason": "predates the change"} for i in outside], "rejected": []}
        write(after("Write autofix-report.md to:"), "Review fixes", dict(report, report="review-fix"))
        return
    if "- Mode: open the PR now" in prompt:
        # Open the PR now's description (skills/raise-pr, "Opening the PR early"), from what exists; FAKE_PR_NOW_FAIL=1
        # writes nothing, as a writer that failed.
        bump("pr-now")
        open(os.path.join(C, "pr-now-last-prompt"), "w").write(prompt)
        if not os.environ.get("FAKE_PR_NOW_FAIL"):
            open(after("Write the PR draft to:"), "w").write(
                "# feat(orders): export orders as CSV%s\n\n## Context\nAdds a CSV export of the orders list.%s\n" % pr_says())
            for name, path in re.findall(r"Write the PR draft for the linked repository (\S+) to: (\S+) ", prompt):
                if os.environ.get("FAKE_PR_LINKED_SAYS"):
                    open(path, "w").write("# feat(%s): the client side\n\n## Context\n%s\n"
                                          % (name, os.environ["FAKE_PR_LINKED_SAYS"]))
        return
    if "Mode: verify" in prompt:
        bump("finish")
        open(os.path.join(C, "finish-last-prompt"), "w").write(prompt)
        if os.environ.get("FAKE_FINISH_EDITS"):
            open(os.path.join(after("- Worktree:"), "calc.js"), "a").write("// edited by finish\n")
        failing = [x for x in os.environ.get("FAKE_FINISH_FAILING", "").split(",") if x]
        write(after("Write finish-report.md to:"), "Finish", {"report": "finish",
              "verification": [{"command": "true", "result": "pass"}], "status": "fail" if failing else "pass"})
        # It reruns the scenarios FAKE_FINISH_RERUN names (default: T1 and T2), each as the card's record has it with
        # its new result, and reports only those.
        record = after("- The card's test record (every scenario and its last result):")
        before = {x["id"]: x for x in (json.load(open(record)).get("scenarios") or [])} if os.path.exists(record) else {}
        scenarios = [dict(before.get(i, {"id": i}), result="pass")
                     for i in os.environ.get("FAKE_FINISH_RERUN", "T1,T2").split(",") if i]
        names = re.search(r"give each scenario `apps`: .*?by these names \(([^)]*)\)", prompt)
        if names:
            # A card across repositories: the scenarios it reran, each with the apps it exercised.
            apps = [a.strip() for a in names.group(1).split(",") if a.strip()]
            scenarios = [dict(x, apps=apps if n == 0 else apps[:1]) for n, x in enumerate(scenarios)]
        write(after("- Write test-report.md, holding only the scenarios you reran, to:"), "Tests", {"report": "test-report", "scenarios": scenarios + [
            {"id": x, "name": "parallel run", "file": "tests/Makefile", "line": 66, "result": "fail"} for x in failing]})
        open(after("Write the PR draft to:"), "w").write("# fix(calc): correct average%s\n\n## Context\nx%s\n" % pr_says())
        for name, path in re.findall(r"Write the PR draft for the linked repository (\S+) to: (\S+) ", prompt):
            open(path, "w").write("# feat(%s): the client side\n\n## Context\ny\n" % name)
        return
    n = bump("implement")
    if os.environ.get("FAKE_SLOW") == "implement" and os.environ.get("FAKE_SLOW_UNTIL"):
        # Held being written until the test says so (the file exists), FAKE_SLOW_SECS at most.
        deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "120"))
        while not os.path.exists(os.environ["FAKE_SLOW_UNTIL"]) and time.time() < deadline:
            time.sleep(0.2)
    open(os.path.join(C, "implement-last-prompt"), "w").write(prompt)
    if os.environ.get("FAKE_IMPLEMENT_SEES_BEFORE"):
        # Whether the Before pass's agent starts while the code is being written (30 s at most).
        deadline = time.time() + 30
        while not os.path.exists(os.path.join(C, "before-pass")) and time.time() < deadline:
            time.sleep(0.1)
        open(os.path.join(C, "implement-saw-before"), "w").write(str(os.path.exists(os.path.join(C, "before-pass"))))
    mode = re.search(r"- Mode: (\S+)", prompt).group(1)
    open(os.path.join(C, "modes"), "a").write(mode + "\n")
    time.sleep(sleep)
    wt = after("- Worktree:")
    open(os.path.join(wt, "calc.js"), "a").write("// implement attempt %d (%s)\n" % (n, mode))
    open(os.path.join(wt, "new.js"), "w").write("module.exports = %d;\n" % n)
    for linked_wt in re.findall(r"Linked repository \S+, part of this change \(plan and implement[^)]*\): worktree (\S+),", prompt):
        open(os.path.join(linked_wt, "client.py"), "a").write("# the other side (%s)\n" % mode)
    # FAKE_DEVIATIONS: what the build chose without the person, as JSON ([{"summary", "reason", "expect"}]); a list of
    # such lists is one for each time it is written, the last for the rest.
    chose = json.loads(os.environ.get("FAKE_DEVIATIONS") or "[]")
    if chose and isinstance(chose[0], list):
        chose = chose[min(n, len(chose)) - 1]
    write(after("- Write deviations.md to:"), "Deviations", {"report": "deviations", "deviations": chose, "blocked": False})


def fake_resolve():
    """Resolves the conflicts flow update-base stopped on: each side's lines kept, the branch's first. FAKE_RESOLVE says
    how it goes otherwise: markers (left in), delete (the file removed, with nothing said about it), fail (the agent
    exits 1), gone (the file removed, with why, and listed for the person: what the base branch deleted stays
    deleted), gone-unsaid (removed, with no reason given), flag (resolved, and marked for the person to look at).
    FAKE_SLOW=resolve-conflicts with FAKE_SLOW_UNTIL holds it until that file exists."""
    n = bump("resolve-conflicts")
    open(os.path.join(C, "resolve-conflicts-last-prompt"), "w").write(prompt)
    open(os.path.join(C, "resolve-conflicts-context"), "w").write(open(after("- Conflicts file:")).read())
    how = os.environ.get("FAKE_RESOLVE", "")
    if os.environ.get("FAKE_SLOW") == "resolve-conflicts" and os.environ.get("FAKE_SLOW_UNTIL"):
        deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "120"))
        while not os.path.exists(os.environ["FAKE_SLOW_UNTIL"]) and time.time() < deadline:
            time.sleep(0.1)
    if how == "fail":
        sys.exit(1)
    wt = re.search(r"- Repository: \S+, worktree (\S+)", prompt).group(1)
    files = [f.strip() for f in after_line("- Conflicted files:").split(",") if f.strip()]
    for f in files:
        path = os.path.join(wt, f)
        if how in ("delete", "gone", "gone-unsaid"):
            os.remove(path)
            continue
        if how == "markers" or not os.path.exists(path):
            continue
        text = open(path).read()
        text = re.sub(r"<<<<<<< [^\n]*\n(.*?)(?:\|\|\|\|\|\|\| [^\n]*\n.*?)?=======\n(.*?)>>>>>>> [^\n]*\n",
                      lambda m: m.group(1) + "".join(l for l in m.group(2).splitlines(True) if l not in m.group(1)),
                      text, flags=re.S)
        open(path, "w").write(text)
    kept = {"gone": "Deleted: the base branch removed this page, and the change's line lives in calc.js.",
            "gone-unsaid": "", "delete": ""}.get(how, "Both lines, the change's first.")
    look = {"gone": "Deleted with the page the base branch removed; its line is in calc.js.",
            "flag": "The two lines could not both be first; the change's is."}.get(how)
    write(after("Write conflicts-report.md to:"), "Conflicts", {"report": "conflicts", "files": [
        {"file": f, "branch": "The change adds its own line.", "base": "The base branch adds a line of its own.",
         "kept": kept} for f in files], "look_at": [{"file": f, "why": look} for f in files] if look else [],
        "checks": [], "round": n})


def after_line(label):
    m = re.search(re.escape(label) + r"\s*([^\n]*)", prompt)
    return m.group(1) if m else ""


def codex_says(cwd):
    """With FAKE_CODEX_SAYS=1, what `codex exec` without --json prints on stderr as it works (Codex CLI 0.17x): its
    banner, the prompt's first line, a message, a command with its result, and its token count."""
    if os.environ.get("FAKE_CODEX_SAYS") != "1":
        return
    sys.stderr.write("OpenAI Codex v0.0.0-stand-in\n--------\nworkdir: %s\nmodel: stand-in\nsandbox: read-only\n"
                     "--------\nuser\n%s\n\ncodex\nI'll read calc.js first.\nexec\n/bin/zsh -lc 'cat calc.js' in %s\n"
                     " succeeded in 3ms:\norig\n\nexec\n/bin/zsh -lc 'npm test' in %s\n exited 1 in 40ms:\nfailed\n\n"
                     "codex\nThe review is written.\ntokens used\n1,234\n"
                     % (cwd, prompt.strip().split("\n", 1)[0][:80], cwd, cwd))
    sys.stderr.flush()


SMALL_JOBS = {"check-decision", "draft-build", "draft-record", "draft-scenario", "explain-failure", "glance-pr",
              "link-behaviours", "plain-words", "private-details", "same-finding", "same-meaning", "second-look"}


def fake_codex():
    if args[0] == "exec" and "--json" in args:
        foreign_agent("codex")
    elif args[0] == "exec":
        codex_says(args[args.index("-C") + 1] if "-C" in args else os.getcwd())
        if "- Mode: echo" in prompt:
            # A review whose final message is known: saved with -o, and printed, as Codex does.
            open(args[args.index("-o") + 1], "w").write(ECHO + "\n")
            print(ECHO)
            return
        used = re.search(r"skills/([a-z-]+)/SKILL\.md", prompt)
        if used.group(1) in SMALL_JOBS if used else "Change only the flagged sentences" in prompt:
            # The small jobs (and a wording fix, which has no skill of its own) say the same on any tool: answered as
            # the Claude stand-in does.
            said, code = as_claude(["-p", "--output-format", "text", prompt])
            open(args[args.index("-o") + 1], "w").write(said)
            sys.exit(code)
        fake_exec(args[args.index("-o") + 1])
    else:
        fake_session()


def as_claude(claude_args):
    """Runs this stand-in's Claude side in-process on these arguments and returns what it printed (and its exit)."""
    import contextlib
    import io
    global args
    saved, args = args, claude_args
    buf = io.StringIO()
    code = 0
    try:
        with contextlib.redirect_stdout(buf):
            fake_claude()
    except SystemExit as e:
        code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
        if isinstance(e.code, str):
            buf.write(e.code + "\n")
    finally:
        args = saved
    return buf.getvalue(), code


def as_claude_exec(tmp):
    """The review stand-in (fake_exec) writing to a scratch file: its text, and its exit (a refusal exits)."""
    try:
        fake_exec(tmp)
        code = 0
    except SystemExit as e:
        code = e.code if isinstance(e.code, int) else 1
        if isinstance(e.code, str):
            return e.code, code
    text = open(tmp).read() if os.path.exists(tmp) else ""
    if os.path.exists(tmp):
        os.remove(tmp)
    return text, code


def gemini_servers():
    """The MCP servers this Gemini run was given: the ones in its home's settings (lib/flowrunners.py run_gemini)."""
    home = os.environ.get("GEMINI_CLI_HOME") or os.path.expanduser("~")
    try:
        return json.load(open(os.path.join(home, ".gemini", "settings.json"))).get("mcpServers") or {}
    except (OSError, ValueError):
        return {}


def agy_servers():
    """The MCP servers this Antigravity run was given, in the folder Flow added for it (lib/flowrunners.py run_antigravity)."""
    try:
        return json.load(open(os.path.join(args[args.index("--add-dir") + 1], ".agents", "mcp_config.json"))).get("mcpServers") or {}
    except (OSError, ValueError):
        return {}


def foreign_agent(tool):
    """Antigravity (`agy --input-format stream-json`), Codex (`codex exec --json`, `exec resume`/`fork`) or Gemini (`gemini --output-format stream-json`) running
    one of Flow's steps: the Claude stand-in does the work, and what it said comes out in that tool's own event
    format. A conversation's turns (no "unattended" in the first prompt) answer as Claude's turns do. Its own session
    ids map to the Claude stand-in's in $C/<tool>-threads.json; each run's arguments go to $C/<tool>-agent-args."""
    import uuid
    path = os.path.join(C, "%s-threads.json" % tool)
    # Reviews run at the same time and share this file: one reads and adds to it at a time.
    lock = open(path + ".lock", "w")
    fcntl.flock(lock, fcntl.LOCK_EX)
    threads = json.load(open(path)) if os.path.exists(path) else {}
    native = None
    if tool == "codex" and args[1] in ("resume", "fork"):
        native = args[-2]
    elif tool == "gemini" and "--resume" in args:
        native = args[args.index("--resume") + 1]
    elif tool == "agy" and "--conversation" in args:
        native = args[args.index("--conversation") + 1]
    if native and native not in threads:
        print(json.dumps({"type": "error", "message": "no session %s" % native}))
        sys.exit(1)
    fork = tool == "codex" and args[1] == "fork"
    entry = threads.get(native) or {"sid": str(uuid.uuid4()),
                                    "turn": "unattended" not in prompt and "Mode: " not in prompt.split("\n", 1)[0]}
    thread = native if native and not fork else str(uuid.uuid4())
    threads[thread] = entry
    with open(path, "w") as f:
        json.dump(threads, f)
    lock.close()
    n = bump("%s-agent" % tool)
    with open(os.path.join(C, "%s-agent-args" % tool), "a") as f:
        f.write(json.dumps({"n": n, "args": args, "mcp": gemini_servers() if tool == "gemini" else agy_servers() if tool == "agy" else None,
                            "prompt": prompt[:400]}) + "\n")
    start = ["--resume", entry["sid"]] if native else ["--session-id", entry["sid"]]
    review = LENS_REVIEW.search(prompt)
    mode = re.search(r"- Mode: (\S+)", prompt)
    with open(os.path.join(C, "%s-agent-steps" % tool), "a") as f:
        f.write("%s\n" % (mode.group(1) if mode else review.group(1) if review else
                          "second-bug-review" if "second bug review" in prompt else "bug-review" if OPEN_BUG_REVIEW in prompt
                          else "turn" if entry["turn"] else "other"))
    lane = "a review lane the person added" in prompt or "second bug review" in prompt or OPEN_BUG_REVIEW in prompt
    if not entry["turn"] and (review or lane) and "- Mode: review-fix" not in prompt:
        # A review whose report is its final message: the review stand-in writes its report, and that is the message.
        tmp = os.path.join(C, "%s-review-%d-%d" % (tool, os.getpid(), n))
        out, code = as_claude_exec(tmp)
        events = [{"type": "assistant", "message": {"content": [{"type": "text", "text": out}]}}] if out else []
    elif entry["turn"]:
        out, code = as_claude(["-p"] + start + ["--output-format", "stream-json", "--verbose",
                                                "--include-partial-messages", prompt])
        events = [json.loads(l) for l in out.splitlines() if l.strip().startswith("{")]
    else:
        out, code = as_claude(["-p"] + start + ["--output-format", "text", prompt])
        events = [{"type": "assistant", "message": {"content": [{"type": "text", "text": out}]}}] if out.strip() else []
    if code:
        if tool == "codex":
            print(json.dumps({"type": "thread.started", "thread_id": thread}))
            print(json.dumps({"type": "turn.failed", "error": {"message": out.strip() or "failed"}}))
        elif tool == "agy":
            print(json.dumps({"event": "result", "result": {"status": "ERROR", "error": out.strip() or "failed"}}))
        else:
            print(json.dumps({"type": "result", "status": "error", "error": {"message": out.strip() or "failed"}}))
        sys.stderr.write(out)
        sys.exit(code)
    last = ""
    if tool == "agy":
        for line in agy_lines([c for ev in events if ev.get("type") in ("assistant", "user")
                               for c in (ev.get("message") or {}).get("content") or []], thread):
            print(line)
        return
    if tool == "codex":
        print(json.dumps({"type": "thread.started", "thread_id": thread}))
        print(json.dumps({"type": "turn.started"}))
    else:
        print(json.dumps({"type": "init", "session_id": thread, "model": "stand-in"}))
    for ev in events:
        for c in (ev.get("message") or {}).get("content") or [] if ev.get("type") in ("assistant", "user") else []:
            if c.get("type") == "text":
                last = c["text"]
                print(json.dumps({"type": "item.completed", "item": {"id": "m%d" % n, "type": "agent_message",
                                                                    "text": c["text"]}}) if tool == "codex" else
                      json.dumps({"type": "message", "role": "assistant", "content": c["text"], "delta": True}))
            elif c.get("type") == "tool_use":
                print(json.dumps({"type": "item.started", "item": {"id": c["id"], "type": "command_execution",
                                                                  "command": json.dumps(c.get("input"))}})
                      if tool == "codex" else json.dumps({"type": "tool_use", "tool_name": "read_file", "tool_id": c["id"],
                                                          "parameters": c.get("input") or {}}))
            elif c.get("type") == "tool_result":
                print(json.dumps({"type": "item.completed", "item": {"id": c["tool_use_id"], "type": "command_execution",
                                                                    "aggregated_output": str(c.get("content")),
                                                                    "exit_code": 1 if c.get("is_error") else 0}})
                      if tool == "codex" else json.dumps({"type": "tool_result", "tool_id": c["tool_use_id"],
                                                          "status": "error" if c.get("is_error") else "success",
                                                          "output": str(c.get("content"))}))
    if tool == "codex":
        print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 1, "output_tokens": 1}}))
        if "-o" in args:
            open(args[args.index("-o") + 1], "w").write(last)
    else:
        print(json.dumps({"type": "result", "status": "success", "stats": {"duration_ms": 10}}))


def fake_agy():
    if "--version" in args:
        print("0.0.0")
        return
    foreign_agent("agy")


def fake_gemini():
    if "--version" in args:
        print("0.0.0-stand-in")
        return
    foreign_agent("gemini")


DELTA = re.search(r"Scope: only the fixes of review-fix round (\d+)", prompt)


def delta_findings(skill, prefix):
    """In a review of one fix round's fixes (FAKE_DELTA=new): review-robustness finds one new problem per round
    while the round is below FAKE_DELTA_UNTIL, and review-bugs rephrases its first-round finding."""
    rnd = int(DELTA.group(1))
    bump("delta-" + skill)
    open(os.path.join(C, "delta-%s-prompt" % skill), "w").write(prompt)
    if os.environ.get("FAKE_DELTA") != "new":
        return []
    if skill == "review-bugs":
        return [{"id": "BUG-1", "file": "calc.js", "line": 2, "severity": "high", "title": "off-by-one error"}]
    if skill == "review-robustness" and rnd < int(os.environ.get("FAKE_DELTA_UNTIL", "99")):
        return [{"id": "ROB-1", "file": "calc.js", "line": 3, "severity": "medium",
                 "title": "fix stops halfway in round %d" % rnd}]
    return []


def given_findings(skill, default):
    """FAKE_REVIEW_FINDINGS: a JSON map of a review's findings as given, by skill ("review-bugs-codex" for the second
    bug review, "delta:<skill>" in a review of a fix round's fixes, "*" for any other review), else `default`."""
    given = json.loads(os.environ.get("FAKE_REVIEW_FINDINGS") or "{}")
    key = ("delta:" if DELTA else "") + skill
    return given[key] if key in given else given["*"] if "*" in given and not DELTA else default


def linked_scope():
    """The linked repository a per-repository review run covers, or "" for this worktree's run (or no scope)."""
    m = re.search(r"- Your scope: the linked repository (\S+?):", prompt)
    return m.group(1) if m else ""


def bug_review(out):
    """The bug review (review-bugs) writing its report to out: through the skill on Claude Code, or as the final
    message of the open review on another tool (bin/flow bugs_prompt final=)."""
    bump("review-bugs")
    barrier()
    scope = linked_scope()
    open(os.path.join(C, "review-bugs-last-prompt"), "w").write(prompt)
    if scope:
        open(os.path.join(C, "review-bugs-%s-cwd" % scope), "w").write(os.getcwd())
        open(os.path.join(C, "review-bugs-%s-prompt" % scope), "w").write(prompt)
    time.sleep(sleep)
    write(out, "Bugs", {"review": "review-bugs", "findings": given_findings("review-bugs", delta_findings(
        "review-bugs", "BUG") if DELTA else [
        {"id": "BUG-1", "file": scope + ":client.py" if scope else "calc.js", "line": 2, "severity": "high",
         "title": "off by one"}])})


# The reviews whose report is their final message on any tool (each lane on Code review's tool).
LENS_REVIEW = re.compile(r"skills/(review-(?:security|conventions|impact|usability|robustness|maintainability|"
                         r"integration)|simplicity-gate)/SKILL\.md")
# The bug review as an open review whose report is the final message (bin/flow bugs_prompt final=, any tool but
# Claude Code's skill).
OPEN_BUG_REVIEW = "This stage is the bug review, an open review"


def fake_exec(out):
    """An unattended review-side step (gate, review, confirmation, or prefetched brief) writing its final message to out."""
    task = after("- Task folder:")
    if OPEN_BUG_REVIEW in prompt:
        bug_review(out)
        return
    if "second bug review" in prompt:
        bump("review-bugs-codex")
        barrier()
        scope = linked_scope()
        open(os.path.join(C, "review-bugs-codex-last-prompt"), "w").write(prompt)
        if DELTA:
            bump("delta-review-bugs-codex")
            open(os.path.join(C, "delta-review-bugs-codex-prompt"), "w").write(prompt)
        write(out, "Open review", {"review": "review-bugs-codex", "findings": given_findings("review-bugs-codex", [] if DELTA else [
            {"id": "CDX-1", "file": scope + ":client.py" if scope else "calc.js", "line": 2, "severity": "medium",
             "title": "an empty input is treated as a final answer"}])})
        return
    if "a review lane the person added" in prompt:
        # A lane of the person's own (bin/flow bugs_prompt lane=): one finding, with the prefix it was given.
        name = re.search(r'called "([^"]+)"', prompt).group(1)
        prefix = re.search(r"with ID prefix (LN[A-Z]+)", prompt).group(1)
        bump("review-lane")
        open(os.path.join(C, "review-lane-last-prompt"), "w").write(prompt)
        write(out, "Review lane: %s" % name, {"review": "lane", "findings": [] if DELTA else [
            {"id": prefix + "-1", "file": "calc.js", "line": 1, "severity": "medium",
             "title": "the new code misses what the %s lane looks for" % name}]})
        return
    skill = re.search(r"skills/([a-z-]+)/SKILL\.md", prompt).group(1)
    if skill == "review-plan":
        # A checker other than Claude Code reviewing the plan: the same words, as its final message.
        open(out, "w").write(plan_review_says() + "\n")
        return
    if skill == "review-merge":
        bump(skill)
        open(os.path.join(C, "review-merge-last-prompt"), "w").write(prompt)
        merge = re.search(r"Check the merge `(\w+)`", prompt).group(1)
        found = [] if os.environ.get("FAKE_MERGE_FINDINGS") == "0" else [
            {"id": "MRG-1", "file": "docs.md", "line": 1, "severity": "high",
             "title": "the docs still describe the old rule the base branch replaced"}]
        write(out, "Merge check", {"review": "review-merge", "merge": merge, "findings": found})
        return
    if skill == "confirm-findings":
        bump(skill)
        open(os.path.join(C, "confirm-findings-last-prompt"), "w").write(prompt)
        if os.environ.get("FAKE_CONFIRM_FAIL"):
            sys.exit(1)
        if os.environ.get("FAKE_CONFIRM_UNTIL"):
            # A check still running: held until the test says so (the file exists), FAKE_SLOW_SECS at most.
            deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "60"))
            while not os.path.exists(os.environ["FAKE_CONFIRM_UNTIL"]) and time.time() < deadline:
                time.sleep(0.1)
        source = after("Check every candidate in")
        candidates = json.load(open(source))
        verdicts = json.loads(os.environ.get("FAKE_CONFIRM_VERDICTS", "{}"))
        checks = [{"id": f["id"], "verdict": verdicts.get(f["id"], "valid"),
                   "evidence": "checked caller validation at calc.js:2"} for f in candidates]
        unlabeled = os.environ.get("FAKE_CONFIRM_KIND") == "none"
        kinds = {} if unlabeled else json.loads(os.environ.get("FAKE_CONFIRM_KIND", "{}"))
        fixes = "\"Findings about fixes\" section applies" in prompt
        for c in checks:
            if not unlabeled:
                c["kind"] = kinds.get(c["id"], "defect")
            if fixes and c["verdict"] == "valid" and not os.environ.get("FAKE_CONFIRM_NO_RAISE"):
                c["raise_on_fix"] = "breaks_working: the fix changed what calc.js:2 returns"
            c.update(json.loads(os.environ.get("FAKE_CONFIRM_FOLD", "{}")).get(c["id"], {}))
        # A plan review finding given with the earlier finding an answer was offered from: the same one, unless
        # FAKE_CONFIRM_SAME says otherwise for its id (false: another finding; null: the pass says nothing).
        same = json.loads(os.environ.get("FAKE_CONFIRM_SAME", "{}"))
        for c, f in zip(checks, candidates):
            if isinstance(f.get("earlier"), dict) and same.get(f["id"], True) is not None:
                c["same_as_earlier"] = same.get(f["id"], True)
        if os.environ.get("FAKE_CONFIRM_MISSING") and "-retry" not in source:
            checks = checks[:-1]
        write(out, "Finding confirmation", {"confirmation": "findings", "checks": checks})
        return
    if "Brief mode" in prompt and skill == "triage-findings":
        bump("triage-brief")
        open(os.path.join(C, "triage-brief-prompts"), "a").write(re.search(r"finding (\S+) \((\d+/\d+) in triage order\)", prompt).group(0) + "\n")
        open(out, "w").write("prepared check\n")
        return
    if "Brief mode" in prompt:
        bump("walk-brief")
        m = re.search(r"chapter (\d+/\d+) of the walk, (G\d+)", prompt)
        open(os.path.join(C, "brief-prompts"), "a").write(m.group(0) + "\n")
        open(out, "w").write("chapter %s\n" % m.group(2))
        return
    if skill == "walkthrough-doc" and "Part: follow-up assessment" in prompt:
        bump("followup-assess")
        open(os.path.join(C, "followup-assess-prompt"), "w").write(prompt)
        ledger = json.load(open(re.search(r"ledger\): (\S+?)\.\s", prompt).group(1)))
        diff = open(re.search(r"own changes only: (\S+?)\.\s", prompt).group(1)).read()
        points = [{"id": p["id"], "status": "addressed", "what_changed": "Fixed as asked.", "reason": "The code now does it.",
                   "refs": ["calc.js:1"], "parts": ["G1"] if "calc.js" in diff else []} for p in ledger["points"][:1]]
        open(out, "w").write(json.dumps({"points": points, "other_changes": [
            {"summary": "Renamed a helper.", "concern": "", "refs": []}]}) + "\n")
        return
    if skill == "walkthrough-doc" and "Part: check the follow-up assessment" in prompt:
        bump("followup-check")
        issues = [{"kind": "wrong", "claim": "D1 addressed", "evidence": "calc.js:1", "fix": "partly"}] \
            if os.environ.get("FAKE_FU_ISSUES") else []
        open(out, "w").write(json.dumps({"check": "doc", "claims_checked": 2, "issues": issues}) + "\n")
        return
    if skill == "walkthrough-doc" and "Part: revise the follow-up assessment" in prompt:
        bump("followup-revise")
        path = re.search(r"The assessment: (\S+?)\.\s", prompt).group(1)
        data = json.loads(open(path).read())
        for v in data["points"][:1]:
            v["status"] = "partly"
        open(out, "w").write(json.dumps(data) + "\n")
        return
    if skill == "walkthrough-doc" and "Part: update " in prompt:
        key = re.search(r"Part: update (\S+),", prompt).group(1)
        bump("doc-update")
        open(os.path.join(C, "doc-update-keys"), "a").write(key + "\n")
        seen = json.loads(open(re.search(r"The follow-up assessment for this round: (\S+?)\.\s", prompt).group(1)).read())
        open(os.path.join(C, "doc-update-seen"), "a").write("%s %s\n" % (key, seen["points"][0]["status"]))
        edits = {"edits": []}
        if key == "G1":
            edits = {"edits": [{"op": "replace", "find": "Chapter G1 explains", "reason": "The fix for D1.", "points": ["D1"],
                                "text": "Chapter G1 explains `calc.js:1`, now with the fix."},
                               {"op": "replace", "find": "no such text anywhere", "text": "x", "reason": "stale"}]}
        open(out, "w").write("Updating %s.\n\n```json\n%s\n```\n" % (key, json.dumps(edits)))
        return
    if skill == "walkthrough-doc" and "Part: refresh " in prompt:
        # The light refresh of a part carried from the last version: one line about what changed, as an edit.
        key = re.search(r"Part: refresh (\S+),", prompt).group(1)
        bump("doc-refresh")
        open(os.path.join(C, "doc-refresh-keys"), "a").write(key + "\n")
        current = open(re.search(r"The part: (\S+?)\.\s", prompt).group(1)).read()
        edits = {"edits": [{"op": "insert_after", "find": current.strip().split("\n")[0][:30],
                            "text": "Refreshed for the new commit.", "reason": "The code changed.", "points": []}]}
        open(out, "w").write("```json\n%s\n```\n" % json.dumps(edits))
        return
    if skill == "walkthrough-doc" and "as edits, following the skill's Revision section" in prompt:
        bump("doc-revise")
        current = open(re.search(r"The part as it is: (\S+?)\.\s", prompt).group(1)).read()
        claim = "A claim kept for the reader (not confirmed in the code)."
        edits = [] if claim in current else [{"op": "insert_after", "find": current.strip().split("\n")[0][:30],
                                              "text": claim, "reason": "Codex could not confirm it.", "points": []}]
        open(out, "w").write(json.dumps({"edits": edits}) + "\n")
        return
    if skill == "walkthrough-doc" and "Part: check " in prompt:
        key = re.search(r"Part: check (\S+),", prompt).group(1)
        bump("doc-check")
        open(os.path.join(C, "doc-check-keys"), "a").write(key + (" scoped" if "Follow-up round check" in prompt else "") + "\n")
        open(os.path.join(C, "doc-check-args"), "a").write(" ".join(sys.argv[2:-1]) + "\n")
        issues = [{"kind": "unsupported", "claim": "explains", "evidence": "none found", "fix": "drop it"}] if key == "G1" else []
        open(out, "w").write("```json\n%s\n```\n" % json.dumps({"check": "doc", "part": key, "claims_checked": 3, "issues": issues}))
        return
    if skill == "walkthrough-doc" and "Part: revise " in prompt:
        bump("doc-revise")
        key = re.search(r"Part: revise (\S+),", prompt).group(1)
        current = open(re.search(r"The part as written: (\S+?)\.\s", prompt).group(1)).read().strip()
        claim = "A claim kept for the reader (not confirmed in the code)."
        body = current if claim in current else current + "\n\n" + claim
        if os.environ.get("FAKE_DOC_ITEMS") and DOC_DISPUTES[0] not in body:
            body += "\n\n" + "\n\n".join(DOC_DISPUTES)
        open(out, "w").write("Codex's check holds up, so %s is rewritten below.\n\n<part>\n%s\n</part>\n" % (key, body))
        return
    if skill == "walkthrough-doc" and "Part: anchor" in prompt:
        bump("doc-anchor")
        open(os.path.join(C, "doc-anchor-prompt"), "w").write(prompt)
        # A test sets the answer in its counter folder (anchor.json), since the service's agents share one env.
        given = os.path.join(C, "anchor.json")
        found = json.load(open(given)) if os.path.exists(given) else {"file": "calc.js", "line": 2, "why": "the changed line"}
        open(out, "w").write("```json\n%s\n```\n" % json.dumps(found))
        return
    if skill == "walkthrough-doc" and re.search(r"Part: the (overview|manual tests|illustrations)\b", prompt):
        # Parts Flow no longer writes (0.5.3): counted, so a test can say none is ever asked for.
        bump("doc-gone")
        open(out, "w").write("<part>\nNothing.\n</part>\n")
        return
    # ---- Decisions shown by what needs attention (0.5.1): How it works is given what the person already decided. Its
    # prompt is kept (doc-flows-prompt); with FAKE_DOC_SETTLES (`settles` or `against`) its Decisions row names the
    # first decision it was given in that field.
    if skill == "walkthrough-doc" and "Part: the flows section," in prompt:
        open(os.path.join(C, "doc-flows-prompt"), "w").write(prompt)
        named = re.search(r"each under its id: ([\w:#-]+) ", prompt)
        if os.environ.get("FAKE_DOC_SETTLES") and named:
            bump("doc-flows")
            block = json.loads(json.dumps(PART_DATA["flows"]))
            block["decisions"][0][os.environ["FAKE_DOC_SETTLES"]] = named.group(1)
            open(out, "w").write("<part>\n### About flows\n\nThe flows section.\n\n```json\n%s\n```\n</part>\n"
                                 % json.dumps(block))
            return
    if skill == "walkthrough-doc":
        section = re.search(r"Part: the (\w+) section,", prompt)
        part = "outline" if "Part: the outline" in prompt else section.group(1) if section else "chapter"
        bump("doc-" + part)
        if part == "chapter" and os.environ.get("FAKE_DOC_FAIL"):
            sys.exit(1)
        if part == os.environ.get("FAKE_DOC_SLOW"):
            # A writer that takes its time, for a test that needs the walkthrough still being written.
            open(os.path.join(C, "doc-slow-started"), "w").write(str(os.getpid()))
            time.sleep(float(os.environ.get("FAKE_SLOW_SECS", "60")))
        if part == "outline":
            manifest = json.loads(re.findall(r"```json\n(.*?)\n```", open(os.path.join(task, "manifest.md")).read(), re.S)[-1])
            paths = [f["path"] for f in manifest["files"]]
            # FAKE_DOC_GROUPS=file: a chapter per file, for a test that changes one file and not the others.
            groups = ([{"id": "G%d" % i, "title": "About %s" % p, "files": [p]} for i, p in enumerate(paths, 1)]
                      if os.environ.get("FAKE_DOC_GROUPS") == "file" else
                      [{"id": "G1", "title": "The change", "files": paths}])
            open(out, "w").write("Writing the outline now.\n\n<part>\n# Walk outline\n\nThe story of the change.\n\n"
                                 "1. **G1: The change**: all of it.\n\n```json\n%s\n```\n</part>\n"
                                 % json.dumps({"outline": "walk", "groups": groups}))
        elif part in ("surface", "flows", "rules", "underneath", "feel", "risk", "raise"):
            if part == "feel":
                open(os.path.join(C, "doc-feel-prompt"), "w").write(prompt)
                # What the card's commands hold while it is written (lib/flowres.py).
                held, card = {}, re.search(r"(/\S+)/test-record\.json", prompt)
                for f in glob.glob(os.path.join(card.group(1), ".res", "holders", "*.json")) if card else []:
                    held.update(json.load(open(f)).get("holds") or {})
                json.dump(held, open(os.path.join(C, "doc-feel-holds"), "w"))
            # Each section ends with the JSON block the skill gives it.
            block = UNDERNEATH if part == "underneath" and os.environ.get("FAKE_UNDERNEATH") else PART_DATA.get(part)
            if part == "raise" and os.environ.get("FAKE_DOC_ITEMS"):
                open(out, "w").write("<part>\n%s</part>\n" % DOC_RAISE)
                return
            if part == "risk" and os.environ.get("FAKE_RISKS"):
                # A test's Risks part: the table and the block in the file FAKE_RISKS names; the prompt is kept.
                open(os.path.join(C, "doc-risk-prompt"), "w").write(prompt)
                given = json.load(open(os.environ["FAKE_RISKS"]))
                open(out, "w").write("<part>\n%s\n```json\n%s\n```\n</part>\n" % (given["md"], json.dumps(given["block"])))
                return
            open(out, "w").write("<part>\n### About %s\n\nThe %s section.\n%s</part>\n" % (
                part, part, "\n```json\n%s\n```\n" % json.dumps(block) if block else ""))
        else:
            gid = (re.search(r"chapter \d+ of \d+, (G\d+)", prompt) or re.search(r"chapter (G\d+)", prompt)).group(1)
            open(out, "w").write("Writing chapter %s now; I've read the code.\n\n<part>\nChapter %s explains `calc.js:1`.\n</part>\n\nDone." % (gid, gid))
        return
    n = bump(skill)
    barrier()
    if skill == os.environ.get("FAKE_SLOW") and os.environ.get("FAKE_SLOW_UNTIL"):
        # Slow until the test says so (the file exists), FAKE_SLOW_SECS at most: a test that needs this review still
        # running does not depend on how fast the Mac is.
        deadline = time.time() + float(os.environ.get("FAKE_SLOW_SECS", "120"))
        while not os.path.exists(os.environ["FAKE_SLOW_UNTIL"]) and time.time() < deadline:
            time.sleep(0.1)
    else:
        time.sleep(float(os.environ.get("FAKE_SLOW_SECS", "0")) if skill == os.environ.get("FAKE_SLOW") else sleep)
    prefix = {"simplicity-gate": "SIM", "review-security": "SEC", "review-conventions": "CON", "review-impact": "IMP", "review-usability": "UX",
              "review-robustness": "ROB", "review-maintainability": "QUA", "review-integration": "INT", "review-writing": "WRT",
              "review-cross-repo": "XR"}[skill]
    if skill in os.environ.get("FAKE_LANE_FAIL", "").split(","):
        sys.exit(os.environ.get("FAKE_LANE_FAIL_SAYS") or "something went wrong")
    if kind == "codex" and skill == os.environ.get("FAKE_REFUSE"):
        sys.exit("ERROR: This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.")
    if skill == "review-writing":
        open(os.path.join(C, "writing-prompt"), "w").write(prompt)
    scope, scoped = linked_scope(), "- Your scope:" in prompt
    if scoped:
        open(os.path.join(C, "scoped-%s" % (scope or "main")), "a").write(skill + "\n")
    if skill == "review-cross-repo":
        open(os.path.join(C, "cross-repo-prompt"), "w").write(prompt)
    data = {"review": skill, "findings": [{"id": prefix + "-1", "file": scope + ":client.py" if scope else "calc.js",
                                           "line": 1, "severity": "low", "title": "x"}]}
    if skill == "simplicity-gate":
        failing = n <= int(os.environ.get("FAKE_GATE_FAILS", "0")) or str(n) == os.environ.get("FAKE_GATE_FAILS_AT")
        data = {"review": skill, "verdict": "fail" if failing else "pass", "findings": [
            {"id": "SIM-1", "file": "new.js", "line": 1, "severity": "medium", "title": "reimplements helper"}] if failing else []}
    if skill == "review-impact":
        data["suites"] = [{"command": "true", "why": "x"}]
    if skill == "review-integration":
        open(os.path.join(C, "integration-prompt"), "a").write(prompt + "\n=====\n")
        if "none matched" in prompt:
            data["findings"] = []
    if DELTA:
        data["findings"] = delta_findings(skill, prefix)
    if skill != "simplicity-gate":
        data["findings"] = given_findings(skill, data["findings"])
    manifest =json.loads(re.findall(r"```json\n(.*?)\n```", open(os.path.join(task, "manifest.md")).read(), re.S)[-1])
    files = [f["path"] for f in manifest["files"]]
    if scoped:
        files = [f for f in files if f.startswith(scope + ":")] if scope else [f for f in files if ":" not in f]
    if skill == os.environ.get("FAKE_GAP") and (os.environ.get("FAKE_GAP_STICKY") or "left these manifest files out" not in prompt):
        files = files[:-1]
    if "left these manifest files out" in prompt:
        open(os.path.join(C, "gap-prompt"), "w").write(prompt)
    data["files_reviewed"] = [{"path": f, "note": "checked"} for f in files]
    if skill == "review-cross-repo":
        # The seam ledger (skills/review-cross-repo): one place each side, one that agrees and one that does not.
        # A place in each repository (this worktree's first, then each linked one's), and a seam for every pair.
        first = {}
        for f in files:
            first.setdefault(f.split(":")[0] if ":" in f else "", f)
        places = list(first.values()) or ["calc.js"]
        if len(places) < 2:
            places.append("cli:client.py")
        pairs = [(a, b) for i, a in enumerate(places) for b in places[i + 1:]]
        # Each seam in one plain sentence naming both sides, and the mismatch's finding saying what disagrees, as the
        # skill asks; a place without a prefix is this worktree's repository ("core" in the live harness).
        name = lambda place: place.split(":")[0] if place.count(":") else "core"  # noqa: E731
        ledger = "## Seam ledger\n\n" + "".join(
            "- `%s:1` and `%s:1`: What %s sends to start a sign-in is what %s accepts: **OK**\n"
            % (a, b, name(b), name(a)) for a, b in pairs) + (
            "- `%s:2` <-> `%s:1`: How long a sign-in code lasts, as %s sends it and %s reads it: **Mismatch: XR-1**\n\n"
            % (pairs[0] + (name(pairs[0][0]), name(pairs[0][1]))))
        data["findings"][0]["title"] = "Sign-in codes last minutes on %s; %s reads `expires_in` as seconds" % (
            name(pairs[0][0]), name(pairs[0][1]))
        write(out, "Review", data)
        text = open(out).read()
        open(out, "w").write(text.replace("## Findings", ledger + "## Findings", 1))
        return
    marker = os.path.join(C, "malformed-" + skill)
    if skill == os.environ.get("FAKE_MALFORMED") and (os.environ.get("FAKE_MALFORMED_STICKY") or not os.path.exists(marker)):
        open(marker, "w").close()
        open(out, "w").write("# Review\n\n## Findings\n\n### %s-1: x\n- **Where:** `calc.js:1`\n" % prefix)
        return
    write(out, "Review", data)


def fake_session():
    """An interactive walk or triage session."""
    task = after("- Task folder:")
    if "triage-findings/SKILL.md" in prompt:
        bump("triage")
        open(os.path.join(C, "triage-last-prompt"), "w").write(prompt)
        time.sleep(float(os.environ.get("FAKE_TRIAGE_SLEEP", "0")))
        notes = after("- Progress file (create or update it):")
        ids = re.findall(r"^### ([A-Z]+-\d+) ", open(os.path.join(task, "findings.md")).read(), re.M)
        if os.environ.get("FAKE_TRIAGE_PARTIAL") == "1":
            ids = ids[:1]
        decisions = [{"id": i, "decision": "comment" if n == 0 else "drop", "file": "calc.js", "line": 2,
                      "note": "real problem", "reason": "false positive", "verdict": "valid"} for n, i in enumerate(ids)]
        # FAKE_TRIAGE_RAISE="2,12,0": the first findings are raised at those calc.js lines; 0 means no file.
        for n, line in enumerate(int(x) for x in os.environ.get("FAKE_TRIAGE_RAISE", "").split(",") if x):
            decisions[n].update(decision="ask" if n == 1 else "comment", file="calc.js" if line else None,
                                line=line or None)
        write(notes, "Triage", {"triage": "triage", "complete": not os.environ.get("FAKE_TRIAGE_PARTIAL"), "decisions": decisions})
        return
    bump("walk")
    open(os.path.join(C, "walk-last-prompt"), "w").write(prompt)
    notes = after("- Progress file (create or update it):")
    manifest = json.loads(re.findall(r"```json\n(.*?)\n```", open(os.path.join(task, "manifest.md")).read(), re.S)[-1])
    files = [f["path"] for f in manifest["files"]]
    outline = after("Outline file for this version of the code:").rstrip(".")
    if not os.path.exists(outline):
        groups = [{"id": "G%d" % i, "title": "chapter %d" % i, "files": [f]} for i, f in enumerate(files, 1)]
        write(outline, "Walk outline", {"outline": "walk", "groups": groups})
    until = os.environ.get("FAKE_WALK_UNTIL_BRIEFS")
    if until:
        # Open until flow has kept that many prepared chapters (FAKE_WALK_SLEEP at most), however slowly a loaded Mac
        # writes them, then a moment more, in which one beyond those (started with them) would be kept too.
        deadline = time.time() + float(os.environ.get("FAKE_WALK_SLEEP", "120"))
        kept = lambda: len(glob.glob(os.path.join(task, "walk-briefs", "*", "*.md")))
        while kept() < int(until) and time.time() < deadline:
            time.sleep(0.1)
        time.sleep(1.5)
    else:
        time.sleep(float(os.environ.get("FAKE_WALK_SLEEP", "0")))
    ids = []
    for f in glob.glob(os.path.join(task, "review-*.md")):
        if not re.search(r"\.\d+\.md$", f):
            ids += [x["id"] for x in json.loads(re.findall(r"```json\n(.*?)\n```", open(f).read(), re.S)[-1])["findings"]]
    open(os.path.join(C, "walk-prompts"), "a").write(("RESUME" if "already in progress" in prompt else "NEW") + "\n")
    if "Mode: review" in prompt:
        ids = re.findall(r"^### ([A-Z]+-\d+) ", open(os.path.join(task, "findings.md")).read(), re.M)
        decisions = [{"id": i, "decision": "raise" if n == 0 else "skip", "file": "calc.js", "line": 2,
                      "note": "loop bound reads past the end", "reason": "fine"} for n, i in enumerate(sorted(ids))]
        write(notes, "Walkthrough notes", {"walk": "walkthrough", "complete": True, "files_covered": files, "decisions": decisions})
        return
    partial = os.environ.get("FAKE_WALK_PARTIAL") == "1"
    write(notes, "Walkthrough notes", {"walk": "walkthrough", "complete": not partial,
          "files_covered": files[:1] if partial else files,
          "decisions": [] if partial else [{"id": i, "decision": "fix", "instruction": "do it"} for i in ids]})


def png_bytes(width=64, height=40, rgb=(56, 189, 248)):
    """A real PNG of one colour, so a screenshot opens in an image viewer."""
    import struct
    import zlib

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    rows = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def fake_chrome():
    """A headless Chrome's debugging port: answers /json/version until it is stopped."""
    from http.server import BaseHTTPRequestHandler, HTTPServer
    port = int(next(a.split("=", 1)[1] for a in args if a.startswith("--remote-debugging-port=")))
    open(os.path.join(C, "chrome-args"), "w").write(json.dumps(args))
    bump("chrome")
    # A chrome-slow file in the counter dir: Chrome takes that many seconds to open its debugging port.
    slow = os.path.join(C, "chrome-slow")
    if os.path.exists(slow):
        time.sleep(float(open(slow).read().strip() or 0))

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps({"Browser": "StandIn/1.0", "webSocketDebuggerUrl": "ws://127.0.0.1:%d/devtools/browser/x"
                               % port}).encode()
            self.send_response(200 if self.path == "/json/version" else 404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass
    HTTPServer(("127.0.0.1", port), Handler).serve_forever()


def stream_out(ev):
    print(json.dumps(ev, ensure_ascii=False))
    sys.stdout.flush()


def stream_preamble():
    """What a real run streams before its work, the same every time: the session, its words, a plan, a file read,
    an edit, and a command with its description (each tool call followed by its result)."""
    sid = args[args.index("--session-id") + 1] if "--session-id" in args else "stand-in-session"
    say = lambda blocks: stream_out({"type": "assistant", "session_id": sid,  # noqa: E731
                                     "message": {"role": "assistant", "content": blocks}})
    done = lambda tid, text="ok": stream_out({"type": "user", "session_id": sid, "message": {  # noqa: E731
        "role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": text}]}})
    stream_out({"type": "system", "subtype": "init", "session_id": sid, "model": "stand-in", "cwd": os.getcwd()})
    say([{"type": "text", "text": "I'll look at the code first. Then I'll make the change."}])
    say([{"type": "tool_use", "id": "toolu_plan", "name": "TodoWrite", "input": {"todos": [
        {"content": "Read the code", "activeForm": "Reading the code", "status": "completed"},
        {"content": "Check the change", "activeForm": "Checking the change", "status": "in_progress"}]}}])
    done("toolu_plan")
    say([{"type": "tool_use", "id": "toolu_read", "name": "Read",
          "input": {"file_path": os.path.join(os.getcwd(), "calc.js")}}])
    done("toolu_read", "function average(xs) {}")
    say([{"type": "tool_use", "id": "toolu_edit", "name": "Edit",
          "input": {"file_path": os.path.join(os.getcwd(), "calc.js"), "old_string": "a", "new_string": "a"}}])
    done("toolu_edit")
    say([{"type": "tool_use", "id": "toolu_bash", "name": "Bash",
          "input": {"command": "git status --short", "description": "Check what changed"}}])
    done("toolu_bash", "")
    return sid


def fake_claude_stream():
    """`claude -p --output-format stream-json --verbose` (every unattended run, and the test pass): the preamble, then
    the same work the stand-in does in text mode, its words coming out as the stream's final message. What it printed
    as events already (a test pass saying its results) goes out as it is; an exit carries over, its words on stderr."""
    import contextlib
    import io
    import traceback
    real = sys.stdout

    class Split(io.TextIOBase):
        """The stand-in's stdout: an event line goes out at once (a test pass saying its results while it runs),
        anything else is its final message."""

        def __init__(self):
            self.part, self.plain = "", []

        def writable(self):
            return True

        def write(self, s):
            self.part += s
            while "\n" in self.part:
                line, self.part = self.part.split("\n", 1)
                self.line(line + "\n")
            return len(s)

        def line(self, line):
            try:
                ev = json.loads(line)
            except ValueError:
                ev = None
            if isinstance(ev, dict) and ev.get("type") in ("system", "assistant", "user", "result", "stream_event"):
                real.write(line)
                real.flush()
            else:
                self.plain.append(line)

    sid = stream_preamble()
    split, code, crashed = Split(), 0, None
    try:
        with contextlib.redirect_stdout(split):
            fake_claude()
    except SystemExit as e:
        if isinstance(e.code, str):
            sys.stderr.write(e.code + "\n")
        code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
    except Exception:  # noqa: BLE001 - as a crash in text mode: its traceback on stderr, exit 1
        crashed, code = traceback.format_exc(), 1
    if split.part:
        split.line(split.part)
    text = "".join(split.plain)
    final = text[:-1] if text.endswith("\n") else text
    if final.strip():
        stream_out({"type": "assistant", "session_id": sid, "message": {"role": "assistant", "content": [
            {"type": "text", "text": final}]}})
    stream_out({"type": "result", "subtype": "success", "is_error": bool(code), "session_id": sid, "result": final,
                "duration_ms": 10, "num_turns": 1})
    if crashed:
        sys.stderr.write(crashed)
    sys.exit(code)


def fake_player():
    """The replay's player (lib/flowplay.js) without a browser: it reads the plan Flow wrote, keeps a copy for the test
    (player-plan.json), and reports what FAKE_PLAYER says: every step played (default), `break:N` (step N can't be
    done), `signin` (the lead-in fails), `error`, or `hang:N` (it stops after saying step N and waits to be stopped;
    its pid in player-pid)."""
    plan = json.load(open(args[0]))
    json.dump(plan, open(os.path.join(C, "player-plan.json"), "w"))
    bump("player")
    out = lambda **o: (print(json.dumps(o)), sys.stdout.flush())  # noqa: E731
    how = os.environ.get("FAKE_PLAYER", "done")
    out(ev="ready")
    if how == "error":
        out(ev="error", reason="Flow’s browser didn’t answer")
        return
    out(ev="tab", target="TAB-1")
    out(ev="lead_in")
    if how == "signin":
        out(ev="broke", phase="lead_in", reason="no Sign in button on the page")
        return
    out(ev="started")
    steps = plan["steps"]
    for n, step in enumerate(steps, 1):
        out(ev="step", n=n, of=len(steps), name=step["name"])
        if how == "break:%d" % n:
            out(ev="broke", phase="step", n=n, name=step["name"], reason="no Save button on the page")
            return
        if how == "hang:%d" % n:
            open(os.path.join(C, "player-pid"), "w").write(str(os.getpid()))
            time.sleep(600)
    out(ev="done")


def fake_replay_setup():
    """The agent that sets a test up for a replay (bin/flow replay_agent_setup): writes its answer as FAKE_REPLAY_AGENT
    says (ready by default, `fail` with a reason, `none` for no answer at all) and keeps the prompt it was given."""
    bump("replay-setup")
    open(os.path.join(C, "replay-setup-prompt.txt"), "w").write(prompt)
    answer = re.search(r"write (\S+) with JSON", prompt).group(1)
    how = os.environ.get("FAKE_REPLAY_AGENT", "ready")
    if how == "ready":
        json.dump({"ready": True}, open(answer, "w"))
    elif how == "fail":
        json.dump({"ready": False, "why": "No team could be made: the app says the plan is full."}, open(answer, "w"))
    print("Set up.")


def told_to_write():
    """Fails the run when the prompt tells the agent to write a file the guard keeps for Flow (hooks/guard.py): a real
    agent is refused there, and a stand-in writes it all the same, so no test would see it."""
    card = os.environ.get("FLOW_TASK_DIR")
    if not card:
        return
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "hooks"))
    import guard
    for path in re.findall(r"(?m)^(?:- |When you are done, |When you finish, |Every turn, )*[Ww]rite (?:[^\n/]{0,80} )?"
                           r"(/[^\s,;:()]+\.(?:md|json))", prompt):
        why = guard.kept_by_flow(path, card)
        if why:
            sys.exit("fake agent: the prompt says to write %s, which the guard refuses (%s)" % (path, why))


if kind in ("claude", "codex", "agy", "gemini"):
    told_to_write()
{"gh": fake_gh, "claude": fake_live if "--replay-user-messages" in args else fake_claude_stream if STREAM else fake_claude, "chrome": fake_chrome, "codex": fake_codex, "agy": fake_agy, "gemini": fake_gemini, "flow-stack": fake_flow_stack, "curl": fake_curl,
 "pbcopy": fake_pbcopy, "player": fake_player}[kind]()
