#!/usr/bin/python3
"""Which tool runs each of Flow's steps, and the contract every tool's adapter keeps (lib/flowrunners.py):
python3 tests/runners_test.py

Pure: nothing runs a real tool, and nothing outside a temp folder is read or written. RunnerContract is what a new
adapter (another CLI) must pass; NextRunner at the bottom is the skeleton to start one from. tests/run.py
agents_test runs Flow's stages on the Codex and Gemini stand-ins end to end."""
import json
import os
import shutil
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TMP = tempfile.mkdtemp(prefix="flow-runners-")
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowrunners as fr  # noqa: E402

failures = []
DEFAULTS = json.load(open(os.path.join(os.path.dirname(HERE), "config.defaults.json")))


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def pick(settings, label, builtin="claude", **kw):
    c = fr.resolve(dict(DEFAULTS, **settings), label, builtin=builtin, **kw)
    return (c.runner, c["model"], c["effort"])


def roles_test():
    print("== roles: one table, every label in one role")
    check([r["id"] for r in fr.ROLES] == ["default", "build", "testing", "plan_review", "code_review", "writeups"],
          "six roles, in the Models page's order")
    expect = {"plan": "build", "plan-turn": "build", "implement": "build", "autofix": "build", "test": "testing",
              "replay-setup": "testing", "before-pass": "testing", "finish": "build", "plan-review": "plan_review",
              "gate": "code_review", "review-bugs@sdk": "code_review",
              "review-writing": "code_review", "confirm-findings-retry": "code_review", "merge-check@abc": "code_review",
              "doc-check-raise": "code_review", "triage-brief-3": "code_review", "doc-anchor": "writeups",
              "writing-pr": "writeups", "comment-drafts": "writeups", "check-decision-draft": "writeups",
              "check-decision-scenario": "writeups", "check-decision": "default", "discuss-turn": "default",
              "thread-x": "default", "glance-pr": "default", "walk-chapter-2": "default"}
    got = {k: fr.role_of(k) for k in expect}
    check(got == expect, "each step's label is in its role, the longest prefix winning (%s)"
          % {k: v for k, v in got.items() if expect[k] != v})


def back_compat_test():
    print("== resolve: nothing set is Flow as it always ran")
    s = {"codex_model": "gpt-old", "codex_effort": "medium", "codex_fix_effort": "high"}
    check(pick({}, "implement") == ("claude", None, None), "implement on Claude, on the user's default model")
    check(pick({}, "doc-anchor") == ("claude", "sonnet", "xhigh"), "claude_models still picks a stage's model")
    check(pick({}, "plan-review") == ("claude", "fable", None), "the plan review stays on Fable")
    check(pick(s, "review-security", "codex") == ("codex", "gpt-old", "medium"), "Codex reviews keep codex_model and codex_effort")
    check(pick(s, "review-security", "codex", fix_review=True) == ("codex", "gpt-old", "high"),
          "a review of fixes keeps codex_fix_effort")
    check(pick({}, "review-writing") == ("claude", None, None), "a review made for Claude stays on Claude")
    check(pick({}, "plan-turn", legacy_models=False) == ("claude", None, None), "the app's conversations take no claude_models")


def roles_resolve_test():
    print("== resolve: roles, the default, and Flow's mix")
    a = {"agents": {"default": {"runner": "claude", "model": "claude-opus-5-5", "effort": "high"},
                    "build": {"runner": "codex", "model": "gpt-x"},
                    "writeups": {"runner": "claude", "model": "claude-sonnet-5-5"}}}
    check(pick(a, "implement") == ("codex", "gpt-x", None), "a role set to Codex runs its steps there, its own model")
    check(pick(a, "plan-review") == ("claude", "claude-opus-5-5", "high"), "an unset role is the same as Default")
    check(pick(a, "doc-anchor") == ("claude", "claude-sonnet-5-5", "xhigh"),
          "a role's model wins, and what it leaves out comes from claude_models")
    check(pick(a, "review-security", "codex")[0] == "codex" and pick(a, "review-bugs")[0] == "claude",
          "Code review unset keeps Flow's mix: each review on the tool it was made for")
    b = dict(a, agents=dict(a["agents"], code_review={"runner": "gemini"}))
    check(pick(b, "review-security", "codex")[0] == "gemini" and pick(b, "review-bugs")[0] == "gemini"
          and pick(b, "confirm-findings")[0] == "gemini", "Code review set: every review and the confirmation on it")
    c = dict(a, agents=dict(a["agents"], stages={"review-writing": {"runner": "claude", "model": "claude-haiku-5-5"}},
                            code_review={"runner": "codex"}))
    check(pick(c, "review-writing") == ("claude", "claude-haiku-5-5", None) and pick(c, "review-impact", "codex")[0] == "codex",
          "a stage override wins over its role")
    check(pick({"agent_tools": ["claude"]}, "review-security", "codex") == ("claude", None, None),
          "someone with only Claude gets every review on Claude")
    check(all(pick({"agent_tools": ["codex"]}, x, b)[0] == "codex" for x, b in
              (("implement", "claude"), ("plan-review", "claude"), ("review-security", "codex"), ("doc-anchor", "claude"))),
          "someone with only Codex gets everything on Codex")
    check(pick({"agent_tools": ["claude", "gemini"]}, "review-security", "codex")[0] == "gemini"
          and pick({"agent_tools": ["claude", "gemini"]}, "implement")[0] == "claude",
          "Claude and Gemini: Claude builds, Gemini is the second opinion")
    check(pick({"agents": {"build": {"runner": "nope"}}}, "implement")[0] == "claude", "a setting Flow doesn't know is unset")
    fb = fr.fallback({"agent_tools": ["codex", "claude"]}, "plan", ("terminal",))
    check(fb.runner == "claude", "a step that needs a terminal session falls back to Claude")


def view_test():
    print("== view: the Models page")
    status = {"claude": {"installed": True, "signed_in": True}, "codex": {"installed": True, "signed_in": True},
              "gemini": {"installed": False, "signed_in": False}}
    v = fr.view(dict(DEFAULTS), status)
    rows = {r["id"]: r for r in v["roles"]}
    check(rows["plan_review"]["recommended"] == {"runner": "claude", "model": "claude-fable-5-2", "effort": None}
          and rows["writeups"]["recommended"]["model"] == "claude-sonnet-5-5"
          and rows["code_review"]["recommended"]["runner"] == "codex",
          "Use recommended: the strongest model for plan review, a lighter one for write-ups, a second tool for reviews")
    only_codex = fr.view(dict(DEFAULTS, agent_tools=["codex"]), dict(status, claude={"installed": False, "signed_in": False}))
    r = {x["id"]: x for x in only_codex["roles"]}
    check(r["code_review"]["recommended"] == {"runner": "codex", "model": None, "effort": None}
          and r["build"]["recommended"]["model"] is None, "with only Codex set up, recommendations take Codex's own default model")
    check(rows["build"]["warnings"]["codex"] and not rows["build"]["warnings"]["claude"]
          and any("Terminal" in w for w in rows["build"]["warnings"]["codex"]),
          "Building on Codex warns that terminal sessions stay on Claude, and on its sandbox")
    try:
        fr.apply_patch({}, {"build": {"runner": "gemini", "effort": "high"}})
        ok = False
    except ValueError:
        ok = True
    check(ok and fr.apply_patch({"build": {"runner": "codex"}}, {"build": None}) == {}, "patches are checked; null clears")


class RunnerContract:
    """What every adapter keeps. `sample`: lines its CLI prints for one run that says "done", started session
    "S1", ran one command, then ended; `refusal`: a line it prints when its provider refuses the content."""

    def __init__(self, runner, sample, refusal=None):
        self.r, self.sample, self.refusal = runner, sample, refusal

    def run(self):
        r = self.r
        name = r.name
        check(r.name in fr.RUNNERS and r.title and r.env.startswith("FLOW_") and set(r.caps) <= set(fr.CAPS),
              "%s: named, titled, its binary overridable, its capabilities from CAPS" % name)
        out = os.path.join(TMP, "%s-out.md" % name)
        for mode in ("log", "result", "live", "turn"):
            run = fr.Run("do it", TMP, model="m1", mode=mode, out_file=out, session="flow-sid",
                         writable=[TMP + "/task"], scratch=TMP, mcp={"browser": {"command": "npx", "args": ["x"]}}
                         if r.can("browser") else None)
            cmd = r.command(run)
            check(isinstance(cmd.argv, list) and cmd.argv and all(isinstance(a, str) for a in cmd.argv)
                  and ("m1" in cmd.argv or "m1" in " ".join(cmd.argv)) and isinstance(cmd.env, dict),
                  "%s %s: an argv of strings, with the model" % (name, mode))
            prompt_in = "do it" in cmd.argv or (cmd.stdin or "").startswith("do it")
            check(prompt_in, "%s %s: the prompt goes in, on argv or stdin" % (name, mode))
            if mode in ("live", "turn"):
                check(cmd.events, "%s %s: its output is events Flow can follow" % (name, mode))
        if r.can("resume"):
            cmd = r.command(fr.Run("again", TMP, mode="turn", resume="S1"))
            check("S1" in cmd.argv, "%s: resuming names the session" % name)
        state, evs = {}, []
        for line in self.sample:
            evs += r.events(line, state)
        kinds = [e["type"] for e in evs]
        check(kinds[0] == "system" and evs[0]["session_id"] == "S1" and kinds[-1] == "result"
              and evs[-1]["subtype"] == "success" and evs[-1]["result"] == "done"
              and any(e["type"] == "assistant" and any(c.get("type") == "tool_use" for c in e["message"]["content"])
                      for e in evs)
              and any(e["type"] == "user" for e in evs),
              "%s: its output becomes Flow's events: the session, a tool call and its result, the answer" % name)
        check(r.session("\n".join(self.sample)) == "S1", "%s: the session id is found in what it printed" % name)
        check(fr.final_text(name, self.sample) == "done", "%s: the final message is found in what it printed" % name)
        if self.refusal:
            check(r.refused(self.refusal) and not r.refused("all fine"), "%s: a refusal is told from anything else" % name)


CLAUDE_SAMPLE = [json.dumps(x) for x in (
    {"type": "system", "subtype": "init", "session_id": "S1"},
    {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "ls"}}]}},
    {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "a"}]}},
    {"type": "assistant", "message": {"content": [{"type": "text", "text": "done"}]}},
    {"type": "result", "subtype": "success", "session_id": "S1", "result": "done"})]
CODEX_SAMPLE = [json.dumps(x) for x in (
    {"type": "thread.started", "thread_id": "S1"}, {"type": "turn.started"},
    {"type": "item.started", "item": {"id": "c1", "type": "command_execution", "command": "ls", "status": "in_progress"}},
    {"type": "item.completed", "item": {"id": "c1", "type": "command_execution", "command": "ls",
                                        "aggregated_output": "a\n", "exit_code": 0, "status": "completed"}},
    {"type": "item.completed", "item": {"id": "m1", "type": "agent_message", "text": "done"}},
    {"type": "turn.completed", "usage": {"input_tokens": 1}})]
GEMINI_SAMPLE = [json.dumps(x) for x in (
    {"type": "init", "session_id": "S1", "model": "gemini-x"},
    {"type": "tool_use", "tool_name": "run_shell_command", "tool_id": "c1", "parameters": {"command": "ls"}},
    {"type": "tool_result", "tool_id": "c1", "status": "success", "output": "a"},
    {"type": "message", "role": "assistant", "content": "do", "delta": True},
    {"type": "message", "role": "assistant", "content": "ne", "delta": True},
    {"type": "result", "status": "success", "stats": {"duration_ms": 5}})]


def adapters_test():
    print("== adapters: Claude Code, Codex and Gemini CLI keep the contract")
    RunnerContract(fr.runner("claude"), CLAUDE_SAMPLE).run()
    RunnerContract(fr.runner("codex"), CODEX_SAMPLE, "ERROR: This content was flagged for possible cybersecurity risk").run()
    RunnerContract(fr.runner("gemini"), GEMINI_SAMPLE, "Response was blocked due to SAFETY").run()
    claude = fr.runner("claude")
    cmd = claude.command(fr.Run("p", TMP, model="opus", effort="high", mode="result", session="s", guard="/g.json",
                                extra=["--disallowedTools", "Edit"]))
    check(cmd.argv[1:] == ["-p", "--model", "opus", "--effort", "high", "--session-id", "s", "--disallowedTools", "Edit",
                           "--dangerously-skip-permissions", "--settings", "/g.json", "--output-format", "stream-json",
                           "--verbose", "p"]
          and cmd.stdout_result and cmd.watch == "text",
          "Claude's command is the one Flow always ran, streaming: Flow saves its final message from the stream")
    for mode in ("log", "result"):
        cmd = claude.command(fr.Run("p", TMP, mode=mode, session="s"))
        check(cmd.argv[-4:] == ["--output-format", "stream-json", "--verbose", "p"] and cmd.watch == "text"
              and not cmd.events, "Claude in %s mode streams, and Flow writes what text mode printed" % mode)
    check(claude.command(fr.Run("p", TMP, mode="live", session="s")).watch is None
          and claude.command(fr.Run("p", TMP, mode="turn", session="s")).watch is None,
          "a live run and a chat turn are followed as they always were")
    live = claude.command(fr.Run("p", TMP, mode="live", session="s"))
    check(live.argv[-1] == "p" and "--input-format" not in live.argv and live.stdin is None,
          "a live run still takes its prompt on argv: the kept turns' stdin form is theirs alone")
    kept = claude.command(fr.Run("p", TMP, mode="kept", resume="old", session="new", fork=True))
    check(kept.argv[-7:] == ["--output-format", "stream-json", "--verbose", "--include-partial-messages",
                             "--input-format", "stream-json", "--replay-user-messages"]
          and kept.argv[kept.argv.index("--resume"):kept.argv.index("--resume") + 5]
          == ["--resume", "old", "--fork-session", "--session-id", "new"]
          and json.loads(kept.stdin)["message"]["content"] == "p",
          "a kept turn: the message on stdin as stream-json, a fork continuing a copy under the new id")
    codex_cmds = {m: fr.runner("codex").command(fr.Run("p", TMP, mode=m, out_file="/o.md", session=None if m == "result" else "x"))
                  for m in ("log", "result", "live")}
    check(codex_cmds["log"].watch == "events" and codex_cmds["result"].watch == "stderr"
          and codex_cmds["live"].watch is None and "--json" not in codex_cmds["result"].argv,
          "Codex: a --json run is followed through its events, a review (no --json) through what it says on stderr")
    check([fr.runner("gemini").command(fr.Run("p", TMP, mode=m, out_file="/o.md", scratch=TMP)).watch
           for m in ("log", "result", "live", "turn")] == ["events", "events", None, None],
          "Gemini's stream is followed in log and result modes")
    codex = fr.runner("codex")
    cmd = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md", web=True, effort="high"))
    check(cmd.argv[1:] == ["--search", "exec", "-c", 'model_reasoning_effort="high"', "-C", TMP, "-s", "workspace-write",
                           "--ignore-rules", "-o", "/o.md", "-"] and cmd.stdin == "p",
          "a Codex review is the command Flow always ran")
    cmd = codex.command(fr.Run("p", TMP, mode="log", read_only=True, mcp={"browser": {"command": "npx", "args": ["a b"]}}))
    check('sandbox_mode="read-only"' in cmd.argv and 'mcp_servers.browser.args=["a b"]' in cmd.argv
          and not any("writable_roots" in a for a in cmd.argv), "read-only Codex gets no writable folders; MCP servers by -c")
    cmd = claude.command(fr.Run("p", TMP, mode="result", session="s", guard="/g.json", allow=["Read", "Edit(//t/o.md)"],
                                add_dirs=["/w", "/t"]))
    check(cmd.argv[1:] == ["-p", "--session-id", "s", "--permission-mode", "dontAsk", "--allowedTools",
                           "Read,Edit(//t/o.md)", "--add-dir", "/w", "--add-dir", "/t", "--settings", "/g.json",
                           "--output-format", "stream-json", "--verbose", "p"],
          "a step given its tools runs under Claude's permission rules (dontAsk), never skipping them (%r)" % cmd.argv)
    home = os.path.join(TMP, "codex-home")
    os.makedirs(home, exist_ok=True)
    open(os.path.join(home, "config.toml"), "w").write(
        'model = "gpt-own"\nmodel_reasoning_effort = "medium" # mine\n[projects."/r"]\nmodel = "not-this"\n')
    os.environ["CODEX_HOME"] = home
    try:
        cmd = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md", untrusted=True))
        plain = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md"))
        chat = codex.command(fr.Run("p", TMP, mode="turn", resume="r1", untrusted=True))
        own = codex.command(fr.Run("p", TMP, mode="result", out_file="/o.md", model="m", effort="low", untrusted=True))
    finally:
        del os.environ["CODEX_HOME"]
    check("--ignore-user-config" in cmd.argv and "--ignore-user-config" in chat.argv
          and "--ignore-user-config" not in plain.argv,
          "Codex in someone else's code loads no config.toml, where its trust in the repository lives")
    check(cmd.argv[cmd.argv.index("-m") + 1] == "gpt-own" and 'model_reasoning_effort="medium"' in cmd.argv
          and "-m" not in plain.argv and own.argv[own.argv.index("-m") + 1] == "m"
          and 'model_reasoning_effort="low"' in own.argv,
          "it keeps the person's own model and effort from that file, unless the step names its own (%r)" % cmd.argv)
    gem = fr.runner("gemini")
    cmd = gem.command(fr.Run("p", TMP, mode="result", out_file="/o.md", scratch=TMP, images=["/i.png"],
                             mcp={"browser": {"command": "npx", "args": []}}))
    settings = cmd.env.get("GEMINI_CLI_SYSTEM_SETTINGS_PATH")
    check(cmd.argv[2:4] == ["capture", "gemini"] and "@/i.png" in cmd.stdin and settings
          and json.load(open(settings)) == {"mcpServers": {"browser": {"command": "npx", "args": []}}},
          "Gemini's final message is captured from its stream; images go as @paths, MCP through its settings file")


class NextRunner(fr.Runner):
    """The skeleton of a fourth adapter: fill in command, events and session for the CLI, set its capabilities
    honestly, add its sign-in errors to lib/flowsignin.py AUTH_FAILURES, put it in fr.RUNNERS and fr.TOOLS, and
    give RunnerContract a sample of what it prints."""
    name, title, env, binary = "next", "Next CLI", "FLOW_NEXT_BIN", "next"
    caps = frozenset({"stream"})

    def command(self, run):
        return fr.Command([self.bin(), "--model", run.model or "", "--json"], stdin=run.prompt, events=True)

    def events(self, line, state):
        ev = json.loads(line)
        if ev.get("start"):
            state["session"] = ev["start"]
            return [{"type": "system", "subtype": "init", "session_id": ev["start"]}]
        if ev.get("call"):
            return [{"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "c", "name": "Bash",
                                                                   "input": {"command": ev["call"]}}]}},
                    {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "c", "content": ""}]}}]
        state["last"] = ev.get("say", "")
        return [{"type": "assistant", "message": {"content": [{"type": "text", "text": ev.get("say", "")}]}},
                {"type": "result", "subtype": "success", "result": ev.get("say", "")}]

    def session(self, text):
        return json.loads(text.splitlines()[0]).get("start")


def skeleton_test():
    print("== the next adapter: the skeleton passes the same contract")
    fr.RUNNERS["next"] = NextRunner()
    try:
        RunnerContract(fr.RUNNERS["next"], [json.dumps({"start": "S1"}), json.dumps({"call": "ls"}),
                                            json.dumps({"say": "done"})]).run()
    finally:
        fr.RUNNERS.pop("next")


def root_env_test():
    print("== root on Linux: the environment Claude needs to run unattended there")
    check(fr.root_env("linux", 0) == {"IS_SANDBOX": "1"} and fr.runs_as_root("linux", 0),
          "root on Linux: IS_SANDBOX is exactly \"1\"")
    check(fr.root_env("linux", 1000) == {} and fr.root_env("darwin", 0) == {} and fr.root_env("darwin", 501) == {}
          and not fr.runs_as_root("darwin", 0), "a regular user, or a Mac even as root: nothing")


def testing_role_test():
    print("== the Testing role")
    check(fr.role_of("doc-testing") == "writeups" and fr.role_of("check-decision-scenario-show") == "writeups"
          and fr.role_of("thread-step-3-test") == "default" and fr.role_of("before-1@api") == "testing",
          "only the test pass, the Before pass and replay setup are Testing's")
    check("test" not in fr.role("build")["stages"] and "replay-setup" not in fr.role("writeups")["stages"],
          "Building no longer has the test pass, nor Write-ups the replay setup")
    t = fr.role("testing")
    check(t["recommend"]["claude"] == {"model": "claude-opus-5-5", "effort": "medium"} and "medium" in t["tip"]
          and t["needs"] == fr.role("build")["needs"] == ["terminal", "browser"],
          "recommended: Opus at medium effort, with why; it needs what the test pass needs (the browser, and Terminal "
          "for an interactive pass)")


def existing_machine_test():
    print("== an existing machine: Testing unset runs what ran before the split")

    def chosen_for(settings, label):
        c = fr.resolve(dict(DEFAULTS, **settings), label)
        return (c.runner, c["model"], c["effort"], c["source"])
    plain = {"agents": {"build": {"runner": "claude"}}}
    check(chosen_for(plain, "test") == ("claude", None, None, "follows"),
          "Building set to Claude alone: the test pass runs as Building does, no effort added")
    chosen = {"agents": {"build": {"runner": "codex", "model": "gpt-x", "effort": "xhigh"},
                         "writeups": {"runner": "claude", "model": "claude-sonnet-5-5"}}}
    check(chosen_for(chosen, "test") == ("codex", "gpt-x", "xhigh", "follows")
          and chosen_for(chosen, "before-pass") == ("codex", "gpt-x", "xhigh", "follows"),
          "Building with a model and effort: the test pass and the Before pass keep them")
    check(chosen_for(chosen, "replay-setup") == ("claude", "claude-sonnet-5-5", None, "follows"),
          "replay setup keeps Write-ups' choice, where it ran before")
    check(chosen_for({}, "test") == ("claude", None, None, "flow") and chosen_for({"agents": {"default": {
        "runner": "claude", "model": "m"}}}, "test") == ("claude", "m", None, "default"),
          "nothing chosen: the test pass runs as it always did")
    own = {"agents": dict(chosen["agents"], testing={"runner": "claude", "model": "claude-opus-5-5", "effort": "medium"})}
    check(chosen_for(own, "test") == ("claude", "claude-opus-5-5", "medium", "role")
          and chosen_for(own, "replay-setup")[3] == "role", "Testing set: every testing step runs on it")
    status = {"claude": {"installed": True, "signed_in": True}, "codex": {"installed": True, "signed_in": True}}
    row = {r["id"]: r for r in fr.view(dict(DEFAULTS, **plain), status)["roles"]}["testing"]
    check(row["set"] is None and row["effective"]["runner"] == "claude" and row["effective"]["effort"] is None
          and row["recommended"] == {"runner": "claude", "model": "claude-opus-5-5", "effort": "medium"},
          "the Models page shows what runs, and offers medium only as Use recommended")
    check(fr.apply_patch(plain["agents"], {"testing": row["recommended"]}) == {
        "build": {"runner": "claude"}, "testing": {"runner": "claude", "model": "claude-opus-5-5", "effort": "medium"}},
          "Use recommended sets Testing alone")


try:
    for suite in (roles_test, back_compat_test, roles_resolve_test, view_test, adapters_test, skeleton_test, root_env_test,
                  testing_role_test, existing_machine_test):
        suite()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
