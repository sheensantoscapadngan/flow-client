"""`flow home`: the page a machine's flow serves on its own loopback, for `flow connect`'s browser window.

It lists the machine's worktrees with their slots and flow tasks, the shared browser and mail inbox, and serves
each task's pages, screenshots and test videos straight from its folder. It binds 127.0.0.1 only: you reach it
through `flow connect`'s SSH proxy, never from the network.
"""
import html
import json
import mimetypes
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Only what a task's pages read; the rest of a task folder (state, logs, prompts) stays private. A terminal recording
# (`flow rec`, test-casts/*.cast) had its credentials hidden as it was written.
PAGE_SUFFIXES = {".html", ".md", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".webm", ".cast"}
PAGE_NAMES = ("test-report.html",)
# The one data file a page reads as it is: the card's record of proof (lib/flowproof.py), for the logins and values
# its tests used, which the pass's own report (a served .md) held before it. Only at the top of the task's folder.
PAGE_DATA = ("test-record.json",)
BASE_CHECKOUT = "base-checkout"


def task_entries(work_dir, alive):
    """Every task folder with its title, pages, test result, and whether a flow process holds it now.
    `alive(task_dir)` returns the live lock's command, or None."""
    tasks = []
    for state_file in Path(work_dir).glob("*/state.json"):
        d = state_file.parent
        try:
            state = json.loads(state_file.read_text())
        except (OSError, ValueError):
            continue
        pr = (state.get("review") or {}).get("pr") or {}
        test = (state.get("stages") or {}).get("test") or {}
        videos = d / "test-videos"
        tasks.append({
            "name": d.name,
            "kind": state.get("kind") or "build",
            "title": pr.get("title") or state.get("ticket") or state.get("branch") or d.name,
            "pr_url": pr.get("url"),
            "worktree": state.get("worktree") or "",
            "pages": [n for n in PAGE_NAMES if (d / n).is_file()],
            "videos": len([p for p in videos.glob("*") if p.suffix in (".mp4", ".webm")]) if videos.is_dir() else 0,
            "failed": (test.get("failed") or []) if test.get("status") == "done" else [],
            "tested": test.get("status") == "done" and not test.get("skipped"),
            "running": alive(d),
            "modified": state_file.stat().st_mtime,
        })
    return tasks


def group_by_worktree(tasks, slots):
    """One entry per worktree that has a task or a slot, the most recently active first."""
    groups = {}
    for slot in slots:
        if slot.get("worktree"):
            groups.setdefault(slot["worktree"], {"worktree": slot["worktree"], "slot": None, "tasks": []})["slot"] = slot
    for t in tasks:
        groups.setdefault(t["worktree"], {"worktree": t["worktree"], "slot": None, "tasks": []})["tasks"].append(t)
    for g in groups.values():
        g["tasks"].sort(key=lambda t: (not t["running"], -t["modified"]))
        g["active"] = max([t["modified"] for t in g["tasks"]] + [0]) + (1e10 if any(t["running"] for t in g["tasks"]) else 0)
    return sorted(groups.values(), key=lambda g: (not (g["slot"] or {}).get("running"), -g["active"]))


def esc(text):
    return html.escape(str(text), quote=True)


def web_url(url):
    """Whether `url` is an http(s) address: a link the page may show, never javascript: or another scheme."""
    return isinstance(url, str) and re.match(r"^https?://", url.strip(), re.I) is not None


def render(data):
    """The home page. `data`: host, generated, shared [{label, url, note}], groups (group_by_worktree)."""
    def task_row(t):
        # Relative, so a page key at the start of the path (/k/<key>/) carries over.
        links = " ".join('<a href="tasks/%s/%s">%s</a>' % (esc(t["name"]), esc(p), "Walkthrough" if p.startswith("walk")
                                                                             else "Test report") for p in t["pages"])
        bits = []
        if t["running"]:
            bits.append('<span class="badge live">running: %s</span>' % esc(t["running"]))
        if t["failed"]:
            bits.append('<span class="badge fail">failing: %s</span>' % esc(", ".join(t["failed"])))
        elif t["tested"]:
            bits.append('<span class="badge pass">tests pass</span>')
        if t["videos"]:
            bits.append('<span class="muted">%d video%s</span>' % (t["videos"], "" if t["videos"] == 1 else "s"))
        pr = ' <a class="muted" href="%s">PR</a>' % esc(t["pr_url"]) if web_url(t["pr_url"]) else ""
        return ('<li><div class="task"><span class="kind">%s</span> <strong>%s</strong>%s</div>'
                '<div class="links">%s %s</div></li>' % (esc(t["kind"]), esc(t["title"]), pr,
                                                           links or '<span class="muted">no page yet</span>', " ".join(bits)))

    def group(g):
        slot = g["slot"]
        if slot and slot.get("running"):
            head = '<a class="slot" href="%s">%s slot %s: open the app</a>' % (esc(slot["url"]), esc(slot["stack"]), slot["number"])
        elif slot:
            head = '<span class="muted">%s slot %s, stopped</span>' % (esc(slot["stack"]), slot["number"])
        else:
            head = '<span class="muted">no slot</span>'
        tasks = "".join(task_row(t) for t in g["tasks"]) or '<li class="muted">no flow tasks</li>'
        name = os.path.basename(g["worktree"].rstrip("/")) or g["worktree"]
        return ('<section><h2 title="%s">%s</h2><div>%s</div><ul>%s</ul></section>'
                % (esc(g["worktree"]), esc(name), head, tasks))

    logins = "".join(
        '<li>Sign in to %s slots as <code>%s</code> <button data-copy="%s">Copy email</button> '
        '<button data-password="%s">Copy password</button></li>' % (esc(l["stack"]), esc(l["email"]), esc(l["email"]),
                                                                     esc(l["stack"]))
        for l in data.get("logins", []))
    shared = "".join('<li><a href="%s">%s</a> <span class="muted">%s</span></li>' % (esc(s["url"]), esc(s["label"]),
                                                                                  esc(s.get("note", "")))
                     for s in data["shared"])
    groups = "".join(group(g) for g in data["groups"]) or '<p class="muted">No worktrees with a slot or a flow task yet.</p>'
    return """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>flow: %(host)s</title>
<style>
:root { --bg: #fff; --fg: #1f2328; --muted: #656d76; --border: #d0d7de; --panel: #f6f8fa; --link: #0969da;
  --pass: #1a7f37; --fail: #cf222e; --live: #9a6700; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --muted: #8d96a0; --border: #30363d;
  --panel: #161b22; --link: #4493f8; --pass: #3fb950; --fail: #f85149; --live: #d29922; } }
body { background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  margin: 0 auto; max-width: 960px; padding: 24px 16px; }
a { color: var(--link); text-decoration: none; } a:hover { text-decoration: underline; }
h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 0 0 4px; }
.muted { color: var(--muted); } .meta { color: var(--muted); font-size: 13px; margin-bottom: 20px; }
section, .shared { border: 1px solid var(--border); border-radius: 8px; padding: 12px 16px; margin: 12px 0; }
.shared { background: var(--panel); } ul { margin: 8px 0 0; padding-left: 18px; } li { margin: 6px 0; }
.slot { font-weight: 600; } .kind { font-size: 12px; color: var(--muted); text-transform: uppercase; }
.links { font-size: 14px; display: flex; gap: 10px; flex-wrap: wrap; align-items: baseline; }
.badge { font-size: 12px; border: 1px solid currentColor; border-radius: 10px; padding: 0 8px; }
.pass { color: var(--pass); } .fail { color: var(--fail); } .live { color: var(--live); }
button { font: inherit; font-size: 13px; color: var(--fg); background: var(--bg); border: 1px solid var(--border);
  border-radius: 6px; padding: 1px 8px; cursor: pointer; } code { font-size: 13px; }
</style></head><body>
<h1>flow on %(host)s</h1>
<div class="meta">Everything in this window runs on %(host)s. Updated %(generated)s; reload for the latest.</div>
<div class="shared"><strong>On this machine</strong><ul>%(logins)s%(shared)s</ul></div>
%(groups)s
<script>
// The password is fetched only on a click and goes straight to the clipboard. The custom header makes any other
// site open in this window fail the request, since the server answers no CORS preflight.
const done = (b, text) => { const was = b.textContent; b.textContent = text; setTimeout(() => b.textContent = was, 1500); };
document.querySelectorAll("button[data-copy]").forEach(b => b.onclick = () =>
  navigator.clipboard.writeText(b.dataset.copy).then(() => done(b, "Copied")));
document.querySelectorAll("button[data-password]").forEach(b => b.onclick = async () => {
  const r = await fetch("login/" + encodeURIComponent(b.dataset.password) + "/password",
                        { method: "POST", headers: { "X-Flow-Home": "1" } });
  if (!r.ok) return done(b, "Not available");
  await navigator.clipboard.writeText(await r.text());
  done(b, "Copied");
});
</script>
</body></html>""" % {"host": esc(data["host"]), "generated": esc(data["generated"]), "shared": shared, "groups": groups,
                     "logins": logins}


def task_file(work_dir, url_path, logs=False):
    """The task file a `/tasks/<task>/<path>` URL names, or None: only page files, only inside that task's folder.

    `logs`: a turn's log in the task's logs/ folder too, for the app's Show log on a failed turn (its /api/ route asks
    for a token); the public page never serves logs."""
    m = re.match(r"^/tasks/([^/]+)/(.+)$", url_path)
    if not m:
        return None
    root = Path(work_dir).resolve()
    task = (root / m.group(1)).resolve()
    if task.parent != root or not (task / "state.json").is_file():
        return None
    target = (task / m.group(2)).resolve()
    log = logs and target.suffix.lower() == ".log" and target.parent == task / "logs"
    data = target.parent == task and target.name in PAGE_DATA
    if task not in target.parents or (target.suffix.lower() not in PAGE_SUFFIXES and not log and not data) \
            or not target.is_file():
        return None
    # The base branch's checkout `flow rec --base` runs in (lib/flowcast.py) is the repository's code, not a page's.
    if target.relative_to(task).parts[0] == BASE_CHECKOUT:
        return None
    return target


def chat_file(work_dir, task, cid, rel):
    """A file in a chat's own folder (lib/flowchats.py): a card's chat when `task` is given (its id c1, c2, ... or
    main), else the repository chat `cid`. None for anything outside that folder, a link out of it included."""
    import flowchats
    root = Path(work_dir).resolve()
    try:
        if task is not None:
            d = (root / task).resolve()
            if d.parent != root or not (d / "state.json").is_file():
                return None
            folder = flowchats.card_files(d, cid)
        else:
            folder = flowchats.repo_files(root, cid)
    except flowchats.ChatError:
        return None
    return flowchats.chat_file(folder, rel)


def chat_picture(work_dir, cid, name):
    """A picture sent in the repository chat `cid`, by the id its message names it by (lib/flowattach.py). None for
    anything else: another kind of file, a path, another chat's."""
    import flowattach
    import flowchats
    try:
        folder = flowchats.repo_folder(Path(work_dir).resolve(), cid) / flowattach.FOLDER
    except flowchats.ChatError:
        return None
    target = None if "/" in (name or "") else flowchats.chat_file(folder, name)
    return target if target and flowattach.info(target)["kind"] == "image" else None


def byte_range(header, size):
    """(start, end) for a `Range: bytes=a-b` header the file can satisfy, or None; video seeking needs it."""
    m = re.match(r"^bytes=(\d*)-(\d*)$", header or "")
    if not m or (not m.group(1) and not m.group(2)):
        return None
    if m.group(1):
        start, end = int(m.group(1)), int(m.group(2)) if m.group(2) else size - 1
    else:
        start, end = max(0, size - int(m.group(2))), size - 1
    return (start, min(end, size - 1)) if start <= end and start < size else None


def make_handler(work_dir, page_data, health, password_for=None, api=None, token=None):
    """`api` (a flowapi.Api) serves /api/ for the desktop app; without it /api/ is not found.

    Every request must name this machine in its Host (127.0.0.1 or localhost), so a website whose domain is rebound
    to 127.0.0.1 reaches nothing. /health needs only that. /api/ needs the bearer token as well. The pages (the home
    page, task files, the login password) take the bearer token or a page key (flowapi.page_key, signed with the
    token) at the start of the path: /k/<key>/tasks/... . A key in the path carries over to every relative link of the
    page, so no cookie is needed; a cookie would also reach every other server on localhost, whatever its port. A key
    given as ?k= (the link `flow home url` prints) is swapped for one in the path that lasts a day's reading.
    `token` defaults to the API's."""
    from urllib.parse import parse_qs, unquote, urlencode, urlsplit
    import flowapi
    import flowreasons
    token = token if token is not None else (api.token if api else "")

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def common_headers(self):
            self.send_header("Cache-Control", "no-store")
            # A task's .md or .log is shown as text, never sniffed into a page; and no other page frames these.
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            # A page key in the URL never leaves in a Referer.
            self.send_header("Referrer-Policy", "no-referrer")

        def redirect(self, location):
            self.send_response(302)
            self.send_header("Location", location)
            self.send_header("Content-Length", "0")
            self.common_headers()
            self.end_headers()

        def send(self, code, body, ctype="text/html; charset=utf-8"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.common_headers()
            self.end_headers()
            self.wfile.write(body)

        def host_ok(self):
            """Answers 403 and returns False when the Host is not this machine."""
            if flowapi.loopback_host(self.headers):
                return True
            self.send_json(403, {"error": "the Host is not this machine; open flow home at 127.0.0.1 or localhost",
                                 "reason": "wrong_host"})
            return False

        def page_path(self):
            """The page a signed-in request asks for (its path without the /k/<key> prefix), or None once it has been
            answered: 401 without the token or a valid key, or a redirect that puts a ?k= key into the path."""
            if not self.host_ok():
                return None
            url = urlsplit(self.path)
            keyed = re.match(r"^/k/([^/]+)(/.*)?$", url.path)
            if keyed:
                if flowapi.page_key_ok(token, keyed.group(1)):
                    if keyed.group(2) is None:  # relative links need the trailing slash
                        self.redirect(url.path + "/" + ("?" + url.query if url.query else ""))
                        return None
                    return keyed.group(2)
            elif token and flowapi.bearer_ok(self.headers, token):
                return url.path
            else:
                query = parse_qs(url.query)
                key = (query.pop("k", None) or [""])[0]
                if key and flowapi.page_key_ok(token, key):
                    rest = urlencode(query, doseq=True)
                    self.redirect("/k/%s%s%s" % (flowapi.page_key(token, flowapi.PAGE_SESSION_TTL), url.path,
                                                 "?" + rest if rest else ""))
                    return None
            self.send(401, b"This page needs a key. Run `flow home url` on this Mac and open the link it prints.",
                      "text/plain; charset=utf-8")
            return None

        def send_json(self, code, obj):
            self.send(code, json.dumps(obj).encode(), "application/json")

        def body_length(self):
            """The request's Content-Length, or None after answering 400 when it is not a number of bytes (a negative
            one would read until the client hangs up, past every size limit)."""
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = -1
            if length >= 0:
                return length
            self.send_json(400, {"error": "Content-Length must be a number of bytes"})
            self.close_connection = True
            return None

        def handle_api(self, method):
            """Returns True when the request was an /api/ request (answered here)."""
            url = urlsplit(self.path)
            if not (url.path == "/api" or url.path.startswith("/api/")):
                return False
            if not self.host_ok():
                return True
            if api is None:
                self.send(404, b"Not found")
                return True
            if not api.allowed(self.headers):
                self.send_json(401, {"error": "missing or wrong token", "reason": "no_token"})
                return True
            if method == "GET" and url.path == "/api/record/media":
                q = parse_qs(url.query)
                target = api.record_media(*((q.get(k) or [None])[0] for k in ("repo", "card", "path")))
                if not target:
                    self.send_json(404, {"error": "no such media in the record"})
                    return True
                self.serve_file(target)
                return True
            m = re.match(r"^/api/(?:tasks/([^/]+)/chats/([^/]+)|chats/([^/]+))/files/(.+)$", url.path)
            if method == "GET" and m:
                # A chat's own files (design.md section 37): only from that chat's folder, any kind of file.
                target = chat_file(work_dir, m.group(1), m.group(2) or m.group(3), unquote(m.group(4)))
                if not target:
                    self.send_json(404, {"error": "no such file"})
                    return True
                self.serve_file(target)
                return True
            m = re.match(r"^/api/chats/([^/]+)/attachments/([^/]+)$", url.path)
            if method == "GET" and m:
                target = chat_picture(work_dir, unquote(m.group(1)), unquote(m.group(2)))
                if not target:
                    self.send_json(404, {"error": "no such picture"})
                    return True
                self.serve_file(target)
                return True
            m = re.match(r"^/api/tasks/([^/]+)/files/(.+)$", url.path)
            if method == "GET" and m:
                target = task_file(work_dir, "/tasks/%s/%s" % (m.group(1), m.group(2)), logs=True)
                if not target:
                    self.send_json(404, {"error": "no such file"})
                    return True
                self.serve_file(target)
                return True
            body = None
            if method == "POST" and re.match(r"^/api/(?:tasks/[^/]+/|machine/repair/|chats/[^/]+/)?attachments$",
                                             url.path):
                # An attachment comes as raw bytes, its name in X-Filename (URL-encoded when it is not ASCII).
                length = self.body_length()
                if length is None:
                    return True
                if length > flowapi.UPLOAD_MAX:
                    self.send_json(413, {"error": "the file is %.1f MB; flow attaches up to %d MB"
                                         % (length / 2 ** 20, flowapi.UPLOAD_MAX // 2 ** 20), "reason": "too_large"})
                    self.close_connection = True
                    return True
                body = {"raw": self.rfile.read(length) if length else b"",
                        "filename": unquote(self.headers.get("X-Filename") or ""),
                        "any_kind": self.headers.get("X-Flow-Any-Kind") == "1"}
            elif method in ("POST", "PUT"):
                length = self.body_length()
                if length is None:
                    return True
                if length > flowapi.UPLOAD_MAX:
                    self.send_json(413, {"error": "the request is too large", "reason": "too_large"})
                    self.close_connection = True
                    return True
                raw = self.rfile.read(length) if length else b""
                try:
                    body = json.loads(raw.decode() or "{}")
                except ValueError:
                    self.send_json(400, {"error": "the body must be JSON"})
                    return True
            try:
                if self.headers.get("X-Flow-Intents") == "1":
                    # An app that knows intents: its requests are answered as intents (lib/flowintent.py).
                    code, obj = api.route(method, url.path, parse_qs(url.query), body, intents=True)
                else:
                    code, obj = api.route(method, url.path, parse_qs(url.query), body)
            except flowreasons.Refusal as e:
                code, obj = 422, {"error": str(e), "reason": e.code, "fields": e.fields}
            except flowapi.ApiError as e:
                code, obj = e.code, {"error": str(e)}
                if e.reason:
                    obj["reason"] = e.reason
                if e.source:
                    obj["source"] = e.source
                if e.fields is not None:
                    obj["fields"] = e.fields
            except Exception as e:  # an unexpected error is still an answer the app can show
                code, obj = 500, {"error": "%s: %s" % (type(e).__name__, e)}
            if hasattr(obj, "__next__"):
                self.send_response(code)
                self.send_header("Content-Type", "application/x-ndjson")
                self.common_headers()
                self.end_headers()
                try:
                    for line in obj:
                        self.wfile.write((json.dumps(line) + "\n").encode())
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass
                finally:
                    # A stream that never ends by itself (GET /api/feed) lets go of what it listened to now.
                    if hasattr(obj, "close"):
                        obj.close()
                self.close_connection = True
                return True
            self.send_json(code, obj)
            return True

        def do_PUT(self):
            if not self.handle_api("PUT") and self.host_ok():
                self.send(404, b"Not found")

        def do_DELETE(self):
            if not self.handle_api("DELETE") and self.host_ok():
                self.send(404, b"Not found")

        def do_POST(self):
            if self.handle_api("POST"):
                return
            path = self.page_path()
            if path is None:
                return
            m = re.match(r"^/login/([A-Za-z0-9_-]+)/password$", path)
            password = password_for(m.group(1)) if m and password_for and self.headers.get("X-Flow-Home") == "1" else None
            if not password:
                return self.send(404, b"Not found")
            self.send(200, password.encode(), "text/plain; charset=utf-8")

        def do_GET(self):
            if self.handle_api("GET"):
                return
            path = self.path.split("?", 1)[0]
            if path == "/health":
                if self.host_ok():
                    self.send(200, json.dumps(health).encode(), "application/json")
                return
            path = self.page_path()
            if path is None:
                return
            if path in ("/", "/index.html"):
                return self.send(200, render(page_data()).encode())
            target = task_file(work_dir, path)
            if not target:
                return self.send(404, b"Not found")
            self.serve_file(target)

        def serve_file(self, target):
            ctype = ("text/plain; charset=utf-8" if target.suffix in (".md", ".log", ".cast")
                     else mimetypes.guess_type(target.name)[0] or "application/octet-stream")
            size = target.stat().st_size
            span = byte_range(self.headers.get("Range"), size)
            with open(str(target), "rb") as f:
                if span:
                    f.seek(span[0])
                    body = f.read(span[1] - span[0] + 1)
                    self.send_response(206)
                    self.send_header("Content-Range", "bytes %d-%d/%d" % (span[0], span[1], size))
                else:
                    body = f.read()
                    self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Accept-Ranges", "bytes")
            self.common_headers()
            self.end_headers()
            self.wfile.write(body)

    return Handler


def serve(port, work_dir, page_data, version, password_for=None, api=None):
    """Serves the home page on 127.0.0.1:`port` until killed. /health says it is flow's, which version of flow it
    runs, and its pid, so `flow home start` can replace one left running from before an update. `api` adds /api/."""
    health = {"flow_home": True, "version": version, "pid": os.getpid(), "api": api is not None}
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(work_dir, page_data, health, password_for, api))
    server.daemon_threads = True
    try:
        server.serve_forever()
    finally:
        # The live agents end cleanly (killed, they end anyway: their input closes with this process).
        if api is not None:
            api.live_close()
