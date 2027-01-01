#!/usr/bin/python3
"""Stand-in for `flow stack` (FLOW_STACK_BIN) that runs a real little web app per slot, so the desktop app's browser
pane and lib/flowpreview.py can be tested without Docker.

State lives in $FAKE_STACK_DIR: `slots.json` (slot -> worktree, pid, port) and `ready.json` (worktree -> when `up` last
waited for its app and saw it ready, which `ls --json` gives as `ready`, as flow stack's does). Files there steer it:
  no-setup   no repository has a stack profile (a worktree with a .fake-no-stack file has none either)
  fail       `up` fails after starting, with this file's text as the reason
  slots      how many slots (default 3)
  delay      seconds each step takes (default 0.2)
  down-fail  `down` fails, with this file's text as the reason
  reloads    "false": the profile says code changes need a restart
  web_apps   comma-separated names: the profile's several web apps, the first at the slot's URL
  home       a path: the profile's `home`, the page the browser pane opens first
  pages      JSON: a running slot's `pages` (flow stack's Stack.pages), with {slot} filled in each url
  kind       the profile's `kind` (web, cli, service, agent, job); unset, `ls --json` leaves it out, as before
It writes `events.jsonl` there: each app it starts, with the worktrees whose apps were running once it had started
({"ev": "up", "slot", "worktree", "running": [...], "data": "baseline" | "kept", "wiped": whose data a baseline start
replaced, or null}), and each it stops ({"ev": "down"}). Each slot keeps whose data it holds (`data`): the worktree that
last started it from the baseline. `up` takes --slot N [--if-free] and --prefer-slot N as flow stack's does, and
chooses its slot as flow stack's does (lib/flowstack.py choose_slot): the worktree's own, the preferred one, one
nobody holds, and only then one another worktree holds, stopped longest ago first (`down` notes when: `stopped`).
Slot N serves http://slotN.localhost:<port>, port = $FAKE_STACK_PORT (default 18300) + N. Pages: / (links to a
settings page, a page that opens in a new window, a mailto: link, an outside page), /settings/members, /help, and
/outside/<path> which redirects to `http://127.0.0.1:<port>/signed-in` as an outside sign-in would; and an API,
/api/orders/42, whose answer names the branch the slot runs (so the app before a change answers differently).
"""
import json
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

D = Path(os.environ.get("FAKE_STACK_DIR") or (Path(os.environ.get("FAKE_COUNTER_DIR", "/tmp")) / "stack"))
BASE = int(os.environ.get("FAKE_STACK_PORT", "18300"))


def flag(name, default=None):
    p = D / name
    return p.read_text().strip() if p.exists() else default


def slots():
    return int(flag("slots", "3"))


def load():
    try:
        return {int(k): v for k, v in json.loads((D / "slots.json").read_text()).items()}
    except (OSError, ValueError):
        return {}


def save(rows):
    D.mkdir(parents=True, exist_ok=True)
    tmp = D / "slots.json.tmp"
    tmp.write_text(json.dumps({str(k): v for k, v in rows.items()}))
    os.replace(str(tmp), str(D / "slots.json"))


def port_open(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def running(row):
    if not row or not row.get("pid"):
        return False
    try:
        os.kill(row["pid"], 0)
    except OSError:
        return False
    return True


def ready_times():
    try:
        return json.loads((D / "ready.json").read_text())
    except (OSError, ValueError):
        return {}


def note_ready(root):
    """As flow stack notes it (lib/flowstack.py note_ready): when it last saw this worktree's app ready."""
    tmp = D / ("ready.json.tmp%d" % os.getpid())
    tmp.write_text(json.dumps(dict(ready_times(), **{root: time.time()})))
    os.replace(str(tmp), str(D / "ready.json"))


def say(msg):
    print("flow stack: %s" % msg, file=sys.stderr, flush=True)


def url(n, api=False):
    return "http://localhost:%d" % (BASE + n) if api else "http://slot%d.localhost:%d" % (n, BASE + n)


def serve(n, worktree):
    log = open(str(D / ("slot%d.log" % n)), "a")
    proc = subprocess.Popen([sys.executable, os.path.abspath(__file__), "--serve", str(BASE + n), worktree, str(n)],
                            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    for _ in range(100):
        if port_open(BASE + n):
            break
        time.sleep(0.05)
    return proc.pid


def kill(row):
    if running(row):
        try:
            os.killpg(row["pid"], signal.SIGTERM)
        except OSError:
            os.kill(row["pid"], signal.SIGTERM)
        for _ in range(50):
            if not running(row):
                break
            time.sleep(0.05)


def event(**fields):
    with open(str(D / "events.jsonl"), "a") as f:
        f.write(json.dumps(dict(fields, t=time.time())) + "\n")


def top(path):
    r = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=path, capture_output=True, text=True)
    return r.stdout.strip() or None


def main(argv):
    if argv[:1] == ["--serve"]:
        return run_server(int(argv[1]), argv[2], int(argv[3]))
    cmd, rest = (argv[0] if argv else "help"), argv[1:]
    path, slot, prefer, args = os.getcwd(), None, None, []
    i = 0
    while i < len(rest):
        if rest[i] in ("--path", "--slot", "--prefer-slot") and i + 1 < len(rest):
            if rest[i] == "--path":
                path = rest[i + 1]
            elif rest[i] == "--slot":
                slot = int(rest[i + 1])
            else:
                prefer = int(rest[i + 1])
            i += 2
            continue
        args.append(rest[i])
        i += 1
    D.mkdir(parents=True, exist_ok=True)
    with open(str(D / "calls.log"), "a") as f:
        f.write(json.dumps({"argv": argv, "cwd": os.getcwd()}) + "\n")
    root = top(path)
    if flag("no-setup") is not None or (root and os.path.exists(os.path.join(root, ".fake-no-stack"))):
        say("this repository has no stack profile (repos/<name>/stack/stack.json in flow's private folder)")
        return 1
    rows = load()
    delay = float(flag("delay", "0.2"))
    if cmd == "ls":
        listed = [{"number": n, "url": url(n), "api": url(n, True), "running": running(rows.get(n)),
                   "tunnel_down": False, "worktree": (rows.get(n) or {}).get("worktree"), "gone": False}
                  for n in range(1, slots() + 1)]
        names = [w for w in flag("web_apps", "").split(",") if w]
        for r in listed if names else ():
            r["web_apps"] = [{"name": w, "url": r["url"] if i == 0 else r["url"].replace("//", "//%s." % w, 1),
                              "main": i == 0} for i, w in enumerate(names)]
        for r in listed if flag("home", "") else ():
            r["home"] = r["url"] + flag("home", "")
        for r in listed if flag("pages", "") else ():
            if r["running"]:
                r["pages"] = json.loads(flag("pages").replace("{slot}", str(r["number"])))
        if "--json" in args:
            out = {"stack": "acme", "reloads": flag("reloads", "true") != "false", "slots": listed,
                   "ready": ready_times()}
            if flag("kind", ""):
                out.update(kind=flag("kind", ""), try_commands=["acme --help", "acme list"])
            print(json.dumps(out))
        else:
            print("%-5s %-34s %-10s %s" % ("SLOT", "URL", "STATUS", "WORKTREE"))
            for r in listed:
                print("%-5s %-34s %-10s %s" % (r["number"], r["url"], "running" if r["running"] else "stopped",
                                               r["worktree"] or "-"))
        return 0
    if not root:
        say("not inside a git repository: %s" % path)
        return 1
    mine = next((n for n, r in sorted(rows.items()) if r.get("worktree") == root), None)
    if cmd == "up":
        if slot is not None and "--if-free" in args and running(rows.get(slot)) and rows[slot]["worktree"] != root:
            say("slot %d is running %s; it is not free" % (slot, rows[slot]["worktree"]))
            return 1
        if slot is None:
            if mine and (not running(rows[mine]) or rows[mine]["worktree"] == root):
                slot = mine
            elif prefer and not running(rows.get(prefer)):
                slot = prefer
            else:
                idle = [n for n in range(1, slots() + 1) if not running(rows.get(n))]
                free = [n for n in idle if not (rows.get(n) or {}).get("worktree")]
                held = [] if free else sorted(idle, key=lambda n: (os.path.isdir(rows[n]["worktree"]),
                                                                   rows[n].get("stopped") or 0, n))
                slot = (free + held + [None])[0]
        if slot is None:
            say("all %d slots are running:\n%s\nStop one (flow stack down --slot N) or take one over "
                "(flow stack up --slot N)." % (slots(), "\n".join("  slot %d: %s" % (n, (rows.get(n) or {}).get("worktree"))
                                                               for n in range(1, slots() + 1))))
            return 1
        row = rows.get(slot)
        if running(row) and row["worktree"] == root:
            say("slot %d is already running this worktree" % slot)
            if "--no-wait" not in args:
                note_ready(root)
            print(url(slot))
            return 0
        if running(row):
            say("slot %d: taking over from %s" % (slot, row["worktree"]))
            kill(row)
            event(ev="down", slot=slot, worktree=row["worktree"])
        if "--build" in args:
            say("building the images")
            time.sleep(delay)
        elif flag("build-about") is not None:
            # An image built from its Dockerfile, with how long the last build of it took (flow stack's build_image).
            say("Building the app image, about %s min: flow-acme-app:deps-1 from %s" % (flag("build-about"), root))
            time.sleep(delay)
        if "--keep-data" not in args:
            say("slot %d: restoring data from the baseline" % slot)
            time.sleep(delay)
        say("slot %d: starting the app" % slot)
        time.sleep(delay)
        fail = flag("fail")
        if fail is not None:
            print("Error response from daemon: something broke", flush=True)
            say(fail or "the app's container exited")
            return 1
        was = (load().get(slot) or {}).get("data")
        keep = "--keep-data" in args
        rows = {n: r for n, r in load().items() if r.get("worktree") != root or n == slot}
        rows[slot] = {"worktree": root, "pid": serve(slot, root), "port": BASE + slot, "data": was if keep else root}
        save(rows)
        event(ev="up", slot=slot, worktree=root, data="kept" if keep else "baseline", wiped=None if keep else was,
              running=[r["worktree"] for n, r in sorted(load().items()) if n != slot and running(r)])
        if "--no-wait" not in args:
            say("waiting for the app (migrations and first-time bundling can take a few minutes)")
            time.sleep(delay)
            note_ready(root)
        print(url(slot))
        return 0
    target = slot or mine
    if not target:
        say("this worktree has no slot yet; run: flow stack up")
        return 1
    if cmd == "down":
        if flag("down-fail") is not None:
            say(flag("down-fail") or "could not stop the slot")
            return 1
        was_running = running(rows.get(target))
        kill(rows.get(target))
        event(ev="down", slot=target, worktree=(rows.get(target) or {}).get("worktree"))
        if was_running:
            rows[target]["stopped"] = time.time()
        if "--release" in args and rows.get(target):
            rows[target]["worktree"] = None
        if rows.get(target):
            save(rows)
        return 0
    if cmd == "reset":
        event(ev="reset", slot=target, worktree=(rows.get(target) or {}).get("worktree"))
        return 0
    if cmd == "restart":
        kill(rows.get(target))
        rows[target] = dict(rows.get(target) or {"worktree": root}, pid=serve(target, rows[target]["worktree"]))
        save(rows)
        return 0
    if cmd == "url":
        print(url(target, "--api" in args))
        return 0
    if cmd == "mocks":
        # What the slot's mocks received: $FAKE_STACK_DIR/mocks.json (a list, as `flow stack mocks --json` has it).
        nums = [a for a in args if a.isdigit()]
        n = int(nums[0]) if nums else target
        if flag("mocks-fail") is not None:
            say(flag("mocks-fail"))
            return 1
        found = json.loads(flag("mocks.json", "[]")) if running(rows.get(n)) else []
        print(json.dumps({"stack": "acme", "slot": n, "mocks": found}))
        return 0
    if cmd == "logs":
        p = D / ("slot%d.log" % target)
        print(p.read_text() if p.exists() else "")
        return 0
    say("unknown command %s" % cmd)
    return 2


# ------------------------------------------------------------------------------------------------ the slot's app

PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>%(title)s</title>
<style>body{font:15px -apple-system,system-ui,sans-serif;margin:0;background:#f6f6f4;color:#1d1d1f}
header{background:#1f2430;color:#fff;padding:14px 24px;display:flex;gap:18px;align-items:center}
header b{margin-right:12px}header a{color:#cfd3dc;text-decoration:none}main{padding:28px 24px;max-width:760px}
.card{background:#fff;border:1px solid #e6e6e3;border-radius:10px;padding:18px 20px;margin-bottom:14px}
code{background:#f0f0ee;padding:2px 6px;border-radius:5px}a{color:#2b59c3}</style></head>
<body><header><b>Acme</b><a href="/">Home</a><a href="/settings/members">Members</a>
<a href="/help" target="_blank" id="help">Help</a></header><main>%(body)s</main></body></html>"""


def run_server(port, worktree, n):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    def branch():
        r = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=worktree, capture_output=True, text=True)
        return r.stdout.strip() or "?"

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            sys.stdout.write("%s %s\n" % (self.command, self.path))
            sys.stdout.flush()

        def page(self, title, body, code=200):
            data = (PAGE % {"title": title, "body": body}).encode()
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            p = self.path.split("?")[0]
            if p == "/":
                self.page("Acme", "<h1>Projects</h1><div class=card>Running <code>%s</code> in slot %d.</div>"
                          "<div class=card><a href='/settings/members' id=members>Manage members</a> · "
                          "<a href='/help' target='_blank' id=newtab>Open help in a new window</a> · "
                          "<a href='mailto:help@example.com' id=mail>Email support</a> · "
                          "<a href='/outside/login' id=signin>Sign in with Example</a></div>" % (branch(), n))
            elif p == "/settings/members":
                self.page("Members", "<h1>Members</h1><div class=card><table><tr><td>Ada Byron</td>"
                          "<td>ada@example.com</td></tr><tr><td>Grace Hopper</td><td>grace@example.com</td></tr>"
                          "</table></div><button id=export onclick=\"this.textContent='Exported'\">Export as CSV</button>")
            elif p == "/api/orders/42":
                data = json.dumps({"id": 42, "total": "40.00", "app": branch()}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            elif p == "/help":
                self.page("Help", "<h1>Help</h1><div class=card>Ask in #support.</div>")
            elif p.startswith("/outside/"):
                self.send_response(302)
                self.send_header("Location", "http://127.0.0.1:%d/signed-in" % port)
                self.end_headers()
            elif p == "/signed-in":
                self.page("Signed in", "<h1>Signed in</h1><div class=card>Back to <a href='http://slot%d.localhost:%d/'>"
                          "Acme</a>.</div>" % (n, port))
            else:
                self.page("Not found", "<h1>Not found</h1>", 404)

    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
