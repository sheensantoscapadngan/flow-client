#!/usr/bin/python3
"""Flow's records change only through Flow, for every agent (hooks/guard.py): python3 tests/guard_records_test.py

- every name Flow's code uses at the top of a card's folder is in CARD_OPEN or CARD_OWN, so one added later is locked
  until someone decides, and a file nobody named is locked anyway;
- every `flow` command is either in FLOW_OPEN or named here as Flow's own, so a new one is refused until someone decides;
- file tools and commands that write a record are refused, and ones that read it, or write what a step is told to, run;
- in the chat on the person's own change nothing else is refused but the given keys and moving the change's worktrees off
  their branch; everywhere else today's limits stand.

Runs no agent: calls the guard as Claude Code's hook and Antigravity's do."""
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "hooks"))
import guard  # noqa: E402

TMP = os.path.realpath(tempfile.mkdtemp(prefix="flow-guard-records-"))
WORK, PRIVATE = os.path.join(TMP, "work"), os.path.join(TMP, "config")
CARD, OTHER = os.path.join(WORK, "acme-refunds"), os.path.join(WORK, "acme-orders")
TREE, LINKED = os.path.join(TMP, "trees", "refunds"), os.path.join(TMP, "trees", "shop-web")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def put(path, text="{}"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


for made in ("state.json", "plan.md", "record.json", "discuss-notes.md", "findings.md", "threads/f-F1.json",
             "conversations/c1.jsonl", ".pending/pr-body.md", "given/shop.key", "drafts/a.md", "test-shots/T1.png"):
    put(os.path.join(CARD, made))
put(os.path.join(OTHER, "state.json"))
put(os.path.join(WORK, ".chats", "r1", "chat.json"))
put(os.path.join(PRIVATE, "config.json"))
for tree in (TREE, LINKED):
    put(os.path.join(tree, "app.py"), "x = 1\n")


def mode(**env):
    """The environment of one kind of session, on the invented card."""
    for k in list(os.environ):
        if k.startswith("FLOW_"):
            del os.environ[k]
    os.environ.update({"FLOW_TASK_DIR": CARD, "FLOW_WORKTREE": TREE, "FLOW_LINKED_WORKTREES": LINKED,
                       "FLOW_CARDS_DIR": WORK, "FLOW_PRIVATE_DIR": PRIVATE}, **env)


def refused(command, cwd=TREE):
    return guard.check_command(command, cwd)


def edit(path, cwd=TREE):
    return guard.check_edit(path, cwd)


def all_refused(commands, msg, says=None):
    through = [c for c in commands if not refused(c)]
    wrong = [c for c in commands if says and refused(c) and says not in refused(c)]
    check(not through and not wrong, msg + "".join("\n  ran: %s" % c for c in through)
          + "".join("\n  said %r: %s" % (refused(c), c) for c in wrong))


def all_run(commands, msg):
    stopped = [(c, refused(c)) for c in commands if refused(c)]
    check(not stopped, msg + "".join("\n  refused: %s (%s)" % x for x in stopped))


def every_name_test():
    """The names at the top of a card's folder, as Flow's code writes them."""
    names = {}
    for path in [os.path.join(REPO, "bin", "flow")] + glob.glob(os.path.join(REPO, "lib", "*.py")):
        src = open(path, encoding="utf-8").read()
        for m in re.finditer(r"\b(?:t|ft|bt|rt|tt|task|card|self|parent|other)\.(?:p\(\s*|dir / )\"([\w.-]+)(%?)", src):
            names.setdefault(m.group(1) + ("1" if m.group(2) else ""), "%s: %s" % (
                os.path.basename(path), src.count("\n", 0, m.start()) + 1))
    # Of a class that is no card's: a sign-in's, an app's or a stack check's own folder.
    elsewhere = {"check", "stack.json", "since.diff", "sessions.json", "refresh", "feel.sig", "drafts", "transcript.md", ".", ".."}
    known = guard.CARD_OPEN | guard.CARD_OWN
    missing = ["%s (%s)" % (n, at) for n, at in sorted(names.items())
               if n not in known and n not in elsewhere and not guard.OWN_NAMES.match(n)]
    check(len(names) > 60 and not missing, "every name Flow uses in a card's folder says whose it is: %s" % (
        missing or "%d names" % len(names)))
    check(not guard.CARD_OPEN & guard.CARD_OWN, "no name is both Flow's and the agents'")
    mode()
    check(edit(os.path.join(CARD, "something-new.json")) and not edit(os.path.join(CARD, "scratch", "a.txt")),
          "a file at the top nobody has named is Flow's; a folder nobody has named is the agent's own")


# Every command that is Flow's or the person's to run, never an agent's: a new command fails the test until it is put
# here or in the guard's FLOW_OPEN.
FLOWS_OWN = """plan approve change run walk doc link unlink followup discuss decide plan-answer revise-plan stack-init
comment-draft thread merge-check update-base finish pr review triage comments findings ui address replies before test
connect home pages update autoupdate machine machines sync fix repo-chat title next early-tests dismiss done merge reopen
delete replay session-rollover later""".split()


def every_command_test():
    src = open(os.path.join(REPO, "bin", "flow"), encoding="utf-8").read()
    named = set(re.findall(r"\bsub\.add_parser\(\s*\"([a-z-]+)\"", src))
    upkeep = re.search(r"^UPKEEP = \{(.*?)^\}|^UPKEEP = \{(.*?)\}", src, re.S | re.M)
    named |= set(re.findall(r"\"([a-z][a-z-]+)\":", (upkeep.group(1) or upkeep.group(2)) if upkeep else ""))
    named |= set(re.findall(r"sys\.argv\[1:2\] == \[\"([a-z][a-z-]+)\"\]", src))
    opened = {c for c in guard.FLOW_OPEN if not c.startswith("-")}
    unknown, gone = named - opened - set(FLOWS_OWN), (opened | set(FLOWS_OWN)) - named - {"later"}
    check(len(named) > 50 and not unknown, "every flow command says whether an agent may run it: %s" % (
        sorted(unknown) or "%d commands" % len(named)))
    check(not gone, "and none is named that flow doesn't have: %s" % sorted(gone))
    for env in ({}, {"FLOW_CHAT": "1"}, {"FLOW_CHAT": "1", "FLOW_CODE_HELD": "1"}):
        mode(**env)
        all_refused(["flow " + c for c in FLOWS_OWN], "Flow's own steps are refused%s" % (" in the chat too" if env else ""))
    all_refused(["flow approve --yes", "~/bin/flow decide F1 --fix", "python3 %s/bin/flow pr" % REPO, "bash -c 'flow finish'",
                 "cd /tmp && flow comments --post", "x=$(flow approve)", "echo `flow approve`", "flow rec -- flow decide F1",
                 "flow record --plain '{}'", "flow record --link x", "flow models set '{}'", "flow lanes set '{}'",
                 "flow connections disconnect acme", "flow logins --set-file x.json", "flow chat c1 --turn",
                 "flow storage clean", "env A=1 flow title 'x'"], "however they are written")
    mode()
    all_run(["flow stack up", "flow stack env set KEY --given g1", "flow rec -- npm test", "flow http GET /orders/42",
             "flow browser start", "flow status --json", "flow doctor", "flow record --json", "flow ticket ABC-123",
             "flow models --json", "flow chat --list", "flow diff --json", "flow logs run",
             "rg 'flow approve' docs", "cat > notes.md <<'EOF'\nflow approve\nEOF"], "the ones that read, or run the app, run")


READS = ["cat $FLOW_TASK_DIR/state.json", "jq .phase $FLOW_TASK_DIR/state.json > /tmp/phase", "grep -n R1 $FLOW_TASK_DIR/plan.md",
         "cp $FLOW_TASK_DIR/plan.md /tmp/plan.md", "python3 -c \"import json; print(json.load(open('$FLOW_TASK_DIR/state.json')))\"",
         "ls $FLOW_TASK_DIR && wc -l < $FLOW_TASK_DIR/findings.md", "sed -n 1,20p $FLOW_TASK_DIR/plan.md",
         "find $FLOW_TASK_DIR -name '*.md'", "diff $FLOW_TASK_DIR/plan.md app.py", "echo state.json", "rm state.json",
         "cat $FLOW_TASK_DIR/state.json 2>/dev/null", "git log -- plan.md", "echo x > plan.md", "tail -5 %s/config.json" % PRIVATE]
WRITES = ["echo '{}' > $FLOW_TASK_DIR/state.json", "echo x >> ${FLOW_TASK_DIR}/findings.md", "rm $FLOW_TASK_DIR/record.json",
          "sed -i '' 's/a/b/' $FLOW_TASK_DIR/discuss-notes.md", "perl -pi -e s/a/b/ $FLOW_TASK_DIR/findings.md",
          "cp /tmp/x $FLOW_TASK_DIR/state.json", "cp /tmp/state.json $FLOW_TASK_DIR/", "mv /tmp/x \"$FLOW_TASK_DIR/state.json\"",
          "d=$FLOW_TASK_DIR; echo x > $d/state.json", "cd $FLOW_TASK_DIR && echo x > state.json",
          "cd $FLOW_TASK_DIR && rm *.json", "jq . x.json | tee $FLOW_TASK_DIR/state.json", "rm -rf $FLOW_TASK_DIR",
          "rm -rf %s" % WORK, "mv $FLOW_TASK_DIR /tmp/away", "find $FLOW_TASK_DIR -name '*.json' -delete",
          "touch $FLOW_TASK_DIR/new.json", "truncate -s0 $FLOW_TASK_DIR/events.jsonl", "ln -s /tmp/x $FLOW_TASK_DIR/state.json",
          "curl -s example.com -o $FLOW_TASK_DIR/ticket.md", "dd if=/tmp/x of=$FLOW_TASK_DIR/state.json",
          "python3 - <<'EOF'\nimport os\np = os.environ['FLOW_TASK_DIR'] + '/state.json'\nopen(p, 'w').write('{}')\nEOF",
          "python3 -c \"open('%s/state.json','w').write('{}')\"" % CARD,
          "node -e \"require('fs').writeFileSync('%s/state.json', '{}')\"" % CARD,
          "cat > $FLOW_TASK_DIR/state.json <<'EOF'\n{}\nEOF", "bash -c 'echo x > %s/state.json'" % CARD,
          "echo x > $FLOW_TASK_DIR/threads/f-F1.json", "rm -r $FLOW_TASK_DIR/conversations",
          "echo x > $FLOW_TASK_DIR/.pending/discuss-notes.p1.base.md"]


def records_test():
    for env, who in (({}, "a step"), ({"FLOW_CHAT": "1"}, "the chat")):
        mode(**env)
        all_refused(WRITES, "%s can't write Flow's records with a command" % who)
        all_run(READS, "and %s may read them, and name them elsewhere" % who)
        locked = [n for n in guard.CARD_OWN if not edit(os.path.join(CARD, n))]
        check(not locked, "%s can't edit any of Flow's records with a file tool: %s" % (who, locked or "none open"))
        shut = [n for n in ("state.json", "discuss-notes.md") if "through Flow" not in (edit(os.path.join(CARD, n)) or "")]
        check(not shut, "and is told it changes through Flow")
        opened = [".pending/pr-body.md", ".pending/discuss-notes.p1.md", "test-progress.md", "early/T1.webm", "screens/a.png",
                  "walkthrough-notes.md", "check-notes.md", "browser-output/a.png", "unblock/T1/setup.sh", "scratch/a.py"]
        held = [n for n in opened if edit(os.path.join(CARD, n)) or refused("echo x > $FLOW_TASK_DIR/" + n)]
        check(not held, "%s still writes what steps are told to write: %s" % (who, held or "all open"))
        check(not refused("mkdir -p $FLOW_TASK_DIR/screens $FLOW_TASK_DIR/scratch"), "and makes its folders")
        elsewhere = [os.path.join(OTHER, "state.json"), os.path.join(OTHER, ".pending", "x.md"),
                     os.path.join(WORK, ".chats", "r1", "chat.json"), os.path.join(PRIVATE, "config.json"),
                     os.path.join(PRIVATE, "repos", "acme.json")]
        reach = [p for p in elsewhere if not edit(p) or not refused("echo x > " + p) or not refused("rm " + p)]
        check(not reach, "%s can't write another card's folder or Flow's settings: %s" % (who, reach or "none open"))
        check(not edit(os.path.join(TREE, "state.json")) and not edit(os.path.join(LINKED, "plan.md")),
              "a file of the same name in the change's own code is code")
    mode(FLOW_CHAT="1")
    check("record_decision" in edit(os.path.join(CARD, "discuss-notes.md")), "in the chat the refusal names Flow's way")
    mode(FLOW_PLAN_TURN="1")
    check(not edit(os.path.join(CARD, "plan.md")) and not refused("echo x >> $FLOW_TASK_DIR/plan.md")
          and edit(os.path.join(CARD, "state.json")), "where the plan is being written, plan.md is the step's, and only it")


def own_folders_test():
    """Sessions whose folder is not a card's: a repair, a repository chat, the setup of an app."""
    repair = os.path.join(WORK, ".repair")
    put(os.path.join(repair, "repair.json"))
    mode(FLOW_WORKTREE=PRIVATE, FLOW_TASK_DIR=repair, FLOW_LINKED_WORKTREES="")
    check(not edit(os.path.join(PRIVATE, "config.json")) and not refused("echo x > %s/stacks/acme.json" % PRIVATE),
          "a repair writes Flow's private folder: that is what it is for")
    check(edit(os.path.join(repair, "repair.json")) and edit(os.path.join(CARD, "state.json")),
          "but not its own record, or a card")
    chat = os.path.join(WORK, ".chats", "r1")
    mode(FLOW_WORKTREE=chat, FLOW_TASK_DIR=chat, FLOW_LINKED_WORKTREES="")
    check(not edit(os.path.join(chat, "files", "report.md")) and edit(os.path.join(chat, "chat.json")),
          "a repository chat writes its files, never its record")


def chat_test():
    mode(FLOW_CHAT="1")
    all_run(["git commit -am 'x'", "git push", "git stash", "git merge main", "git rebase main", "git reset --hard HEAD~1",
             "git checkout -- app.py", "git checkout app.py", "git worktree add ../spike -b spike", "git fetch origin",
             "git -C /tmp/other switch main", "cd /tmp && git switch main", "git branch spike", "git branch -D spike",
             "gh pr comment 42 --body hi", "gh issue create --title x", "gh auth login", "docker compose up -d",
             "docker volume rm acme_data", "docker system prune", "ssh build-box uptime", "npm publish", "npm login",
             "kubectl apply -f x.yaml", "helm upgrade shop ./chart", "kind create cluster", "rm -rf ~/old-build",
             "rm /tmp/x ~/Downloads/a.zip", "flow stack down", "flow stack reset", "flow stack up", "terraform apply",
             "curl -X POST example.com"], "the chat on the person's own change does what they ask")
    check(not edit(os.path.expanduser("~/notes/a.md")) and not edit("/etc/hosts"), "and edits files anywhere else")
    all_refused(["git switch main", "git checkout main", "git checkout -b other", "git checkout HEAD~1", "git -C %s switch x" % LINKED,
                 "cd %s && git checkout main" % LINKED, "git stash branch x", "git branch -m new-name", "gh pr checkout 42",
                 "git worktree remove %s" % TREE], "but the change's own folders stay on its branch", "git worktree add")
    all_refused(["cat $FLOW_TASK_DIR/given/shop.key", "cat %s/given/shop.key" % CARD], "the keys they gave stay out of sight",
                "out of sight")
    check(edit(os.path.join(CARD, "given", "shop.key")), "and out of reach of the file tools")
    all_refused(["flow stack up --slot 2", "flow stack purge acme", "flow stack baseline refresh acme"],
                "and flow stack stays with this change")
    mode(FLOW_CHAT="1", FLOW_CODE_HELD="1")
    all_refused(["echo x > app.py", "rm app.py", "sed -i '' s/a/b/ app.py", "git commit -am x", "git stash", "git pull",
                 "git merge main"], "while Flow is working on the code, the chat leaves it alone", "edit_later")
    check("edit_later" in (edit(os.path.join(TREE, "app.py")) or ""), "with its file tools too")
    all_run(["git log", "git diff", "git stash list", "gh pr view", "ssh build-box uptime", "docker ps", "npm test",
             "echo x > /tmp/a", "git -C /tmp/other commit -am x"], "and does the rest")
    mode()
    all_refused(["git commit -am x", "git push", "gh pr comment 42 --body hi", "gh auth login", "docker system prune",
                 "rm -rf ~/old-build", "npm publish", "kubectl apply -f x.yaml", "git switch main", "flow stack purge acme",
                 "flow stack up --slot 2"], "unattended work keeps its limits")
    check(edit(os.path.expanduser("~/notes/a.md")) and not edit("/tmp/a.md"), "and its folders")


# A command run through each wrapper the guard knows, with the flags people give it: {} is the command.
WRAPPED = {
    "timeout": ["timeout 5 {}", "timeout -s KILL 5s {}", "timeout --signal=KILL -k 2 5 {}", "timeout --foreground 5 {}", "/usr/bin/timeout 5 {}"],
    "xargs": ["xargs {} < x", "ls | xargs -0 -n 1 {}", "ls | xargs -0n1 {}", "ls | xargs -I {{}} {}", "ls | xargs -I{{}} -P 4 {}"],
    "parallel": ["ls | parallel -j 4 {}", "parallel {}"], "nice": ["nice {}", "nice -n 5 {}", "nice -n5 {}", "nice -10 {}"],
    "ionice": ["ionice -c 3 {}", "ionice -c3 {}"], "taskset": ["taskset 0x1 {}", "taskset -c 0 {}"], "chrt": ["chrt -r 10 {}"],
    "stdbuf": ["stdbuf -oL {}", "stdbuf -o L -e 0 {}"], "unbuffer": ["unbuffer {}"], "setsid": ["setsid -w {}"],
    "caffeinate": ["caffeinate {}", "caffeinate -i -t 60 {}", "caffeinate -dimsu {}"], "arch": ["arch -arm64 {}", "arch -arch arm64 {}"],
    "watch": ["watch -n 5 {}", "watch '{}'"], "script": ["script -q /dev/null {}", "script -qc '{}' /dev/null"],
    "flock": ["flock -w 5 /tmp/l {}", "flock /tmp/l -c '{}'"], "sudo": ["sudo {}", "sudo -u tester -E {}", "sudo -n A=1 {}"],
    "doas": ["doas -u tester {}"], "nohup": ["nohup {} &"], "builtin": ["builtin {}"], "command": ["command {}", "command -p {}"],
    "exec": ["exec {}", "exec -a shop {}"], "time": ["time {}", "time -p {}", "/usr/bin/time -o /tmp/t {}"],
    "env": ["env {}", "env A=1 {}", "env -u A B=1 {}", "env -i {}", "env -S '{}'", "env --split-string='{}'"],
    "": ["A=1 B=2 {}", "timeout 5 nice env A=1 {}", "if true; then {}; fi", "for i in 1 2; do {}; done", "! {}", "{{ {}; }}",
         "bash -c '{}'", "bash -lc '{}'", "timeout 5 bash -c '{}'", "find . -name x -exec {} \\;"],
}


def wrapped_test():
    """A command run through another is that command: what it is run through never hides it, nor makes it another."""
    known = {n for n in guard.WRAPPERS if not (n[0] == "g" and n[1:] in guard.WRAPPERS)}
    check(known == set(WRAPPED) - {""}, "every wrapper the guard knows is tried (%s)" % sorted(known ^ (set(WRAPPED) - {""})))
    ways = [w for ways in WRAPPED.values() for w in ways]

    def of(command, but=()):
        return [w.format(command) for w in ways if w not in but]
    for env in ({}, {"FLOW_CHAT": "1"}):
        where = "in the chat" if env else "in a step"
        mode(**env)
        all_refused(of("flow approve"), "Flow's own command stays Flow's, whatever runs it, %s" % where, "Flow")
        all_refused(of("tee %s/state.json" % CARD), "and so do its records, %s" % where, "state.json")
        all_run(of("npm test") + of("flow status --json") + of("git log -n 3") + ["command -v flow", "command -v git", "timeout 5", "xargs"],
                "what may run runs, wrapped or not, %s" % where)
    all_run(of("git push"), "a push asked for in the chat runs, wrapped or not")
    all_refused(of("git switch main"), "and the change's folder stays on its branch", "git worktree add")
    mode()
    all_refused(of("git push") + of("npm login") + of("rm -rf /opt/shop"), "unattended work keeps its limits, whatever runs the command")


def checkout_test():
    """git checkout in the chat: files put back from anywhere, never another branch."""
    subprocess.run("git init -q . && git add -A && git -c user.name=t -c user.email=tester@example.com commit -qm one && "
                   "git branch docs && mkdir -p docs && touch docs/a.md", shell=True, cwd=TREE, check=True)
    mode(FLOW_CHAT="1")
    all_run(["git checkout HEAD~1 app.py", "git checkout main app.py gone.py", "git checkout -q HEAD docs", "git checkout app.py",
             "git checkout -- docs", "git checkout main -- app.py"], "files are put back, from any commit")
    all_refused(["git checkout HEAD~1", "git checkout main", "git checkout docs", "git checkout -b x main", "git checkout -B x HEAD~1",
                 "git checkout --detach", "git checkout"], "going to another branch or commit is not that, one named as a folder "
                "included", "git worktree add")


def hook_test():
    """Both hooks, as the tools call them."""
    def run(event, env, *flags):
        r = subprocess.run([sys.executable, os.path.join(REPO, "hooks", "guard.py")] + list(flags), input=json.dumps(event),
                           env=dict(os.environ, **env), universal_newlines=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        return r.returncode, r.stdout, r.stderr
    mode()
    write = {"tool_name": "Write", "cwd": TREE, "tool_input": {"file_path": os.path.join(CARD, "state.json")}}
    code, _, err = run(write, {})
    check(code == 2 and "through Flow" in err and "needs the user" in err, "Claude Code: refused, with what to do: %s" % err.strip())
    code, _, err = run(write, {"FLOW_CHAT": "1"})
    check(code == 2 and "record_decision" in err and "in this conversation" in err, "and in the chat: %s" % err.strip())
    check(run({"tool_name": "Bash", "cwd": TREE, "tool_input": {"command": "git commit -am x"}}, {"FLOW_CHAT": "1"})[0] == 0
          and run({"tool_name": "Bash", "cwd": TREE, "tool_input": {"command": "git commit -am x"}}, {})[0] == 2,
          "a commit runs in the chat, and nowhere else")
    agy = {"cwd": TREE, "toolCall": {"name": "write_file", "args": {"TargetFile": os.path.join(CARD, "state.json")}}}
    out = json.loads(run(agy, {}, "--antigravity")[1])
    check(out.get("decision") == "deny" and "through Flow" in out["reason"], "Antigravity: the same")
    for command, env, ok in (("flow approve", {"FLOW_CHAT": "1"}, False), ("git commit -am x", {"FLOW_CHAT": "1"}, True),
                             ("git commit -am x", {}, False)):
        out = json.loads(run({"cwd": TREE, "toolCall": {"name": "run_command", "args": {"CommandLine": command}}}, env,
                             "--antigravity")[1])
        check((out == {}) == ok, "Antigravity: %s %s" % (command, "runs in the chat" if ok else "is refused"))


try:
    for suite in (every_name_test, every_command_test, records_test, own_folders_test, chat_test, wrapped_test, checkout_test,
                  hook_test):
        suite()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
