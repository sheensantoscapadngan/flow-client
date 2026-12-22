"""Real API exchanges of a test (`flow http`, skills/implement-plan Mode: test and Mode: before): Flow makes the request
itself and keeps exactly what went and came back in the card folder (test-http/<name>.http), so the evidence page shows
the request and its answer as they were, never as the tester typed them.

    send(method, url, ...)           makes the request: {request, response | None, error, ms}, as it went and came back
    save(path, exchange, hidden)     writes it, credentials hidden
    shown(exchange)                  the request and the answer as text, as the page's exchange shows them
    exchange(task_dir, rel)          rel path -> the exchange a saved request says (lib/flowscenarios.py exchanges)
    Values                           what earlier requests saved (`--save name=path`) and {{name}} reads, kept privately
    new_session(task_dir)            a pass's own cookies and saved values, none carried over from another pass
    folder_for(before)               where a request is kept: test-http/, or before-http/ in the Before pass

Each pass that sends requests (the Before pass, a test pass, a verify pass) starts a session of its own (bin/flow sets
FLOW_HTTP_SESSION): its cookies and saved values live in .http-sessions/<session>/, so the old app's session cookie or
token never reaches the change's app, and a check that no sign-in is refused is really sent with none. A request with
no session (the person's own `flow http`) uses the card's .http-cookies.txt and .http-values.json. The Before pass's
requests are kept in before-http/ (FLOW_BEFORE_PASS), apart from the test pass's, so a test of the same name never
replaces what the old app answered.

The file (JSON): {"http": 1, "method", "url", "request": {"headers": [[name, value]], "body": text | null,
"cut": bool}, "response": {"status", "reason", "headers": [[name, value]], "body": text, "cut": bool,
"bytes": int} | null, "error": text | null, "ms": int}, the headers as they came. What the page shows of it (shown) leaves
out how the answer travelled (its date, its connection), so the same answer always reads the same.

Credentials never reach the file: a header that carries one (Authorization, Cookie, Set-Cookie, an API key or token
header) is kept by name with <hidden> as its value; every value the person's login file or a saved credential gave
is replaced wherever it appears; and every text goes through hide_secrets (lib/flowscenarios.py), which hides a
token or password field in a body or a query. What is printed for the agent is the same, hidden text: a token is
used through `--save` and {{name}}, never copied.

Stdlib only.
"""
import http.cookiejar
import json
import os
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import flowscenarios

FOLDER = "test-http"
SUFFIX = ".http"
# What earlier requests of the card saved, and its cookies: private files of the card folder, never served (a page
# reads only a page's suffixes, lib/flowhome.py) and never shown.
VALUES = ".http-values.json"
COOKIES = ".http-cookies.txt"
SESSIONS = ".http-sessions"
SESSION = re.compile(r"^[A-Za-z0-9-]{1,64}$")
BEFORE_FOLDER = "before-http"
VERSION = 1
# What a file keeps of a request's or a response's body, and how much of a response Flow reads at all, before it cuts
# it (and says so in the file).
MAX_BODY = 64 * 1024
READ_MAX = 4 * 1024 * 1024
TIMEOUT_S = 60
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
REFERENCE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
# Headers that carry a credential: kept by name, never by value.
SECRET_HEADERS = {"authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key",
                  "x-auth-token", "x-csrf-token", "x-xsrf-token"}
SECRET_NAME = re.compile(r"token|secret|password|passwd|api[-_]?key|apikey|session|cookie|auth|jwt|credential", re.I)
# Response headers the page leaves out: how the bytes travelled, not what the API said. The file keeps them.
TRANSPORT = {"date", "connection", "keep-alive", "transfer-encoding", "server", "x-powered-by", "vary", "etag",
             "via", "age", "content-length"}
HIDDEN = "<hidden>"
TEXT_TYPES = re.compile(r"^(text/|application/(?:[\w.+-]*\+)?(?:json|xml|javascript|x-www-form-urlencoded|graphql)"
                        r"|application/problem\+json)", re.I)


class HttpError(Exception):
    pass


# ------------------------------------------------------------------------------------------------ saved values

def new_session(task_dir):
    """A fresh session for a pass that starts now: every earlier pass's cookies and values go (one pass drives the
    card's app at a time, so none is in use), and the new one starts empty. Returns its name."""
    import shutil
    import uuid
    shutil.rmtree(str(Path(task_dir) / SESSIONS), ignore_errors=True)
    return uuid.uuid4().hex


def session_files(task_dir, session=None):
    """(values file, cookie file) of a pass's session, or the card's own when there is none. A name that is not one
    Flow makes is refused."""
    if not session:
        return Path(task_dir) / VALUES, Path(task_dir) / COOKIES
    if not SESSION.match(session):
        raise HttpError("FLOW_HTTP_SESSION is not a session Flow made")
    d = Path(task_dir) / SESSIONS / session
    d.mkdir(parents=True, exist_ok=True)
    os.chmod(str(d), 0o700)
    return d / "values.json", d / "cookies.txt"


def folder_for(before):
    """Where a request is kept, relative to the card folder: the Before pass's apart from the test pass's."""
    return BEFORE_FOLDER if before else FOLDER


class Values:
    """What `--save name=path` took from earlier answers ({name: value}), and which of them are credentials: kept in
    the card folder (a pass's session's, session_files), readable by this user only, so later requests can name them
    as {{name}}."""

    def __init__(self, task_dir, session=None):
        self.path = session_files(task_dir, session)[0]
        try:
            data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            data = {}
        self.values = data.get("values") if isinstance(data.get("values"), dict) else {}
        self.secret = set(data.get("secret") or []) & set(self.values)

    def put(self, name, value, secret):
        self.values[name] = value
        (self.secret.add if secret else self.secret.discard)(name)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(self.path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"values": self.values, "secret": sorted(self.secret)}, f)
        os.chmod(str(self.path), 0o600)

    def hidden(self):
        return [str(self.values[n]) for n in self.secret if self.values.get(n) not in (None, "")]


def fill(text, saved):
    """`text` with each {{name}} filled in from `saved`; a name nothing saved is an error that says which."""
    def one(m):
        if m.group(1) not in saved or saved[m.group(1)] is None:
            raise HttpError("nothing saved {{%s}} yet: save it from an earlier answer with --save %s=<path>, or use "
                            "{{login_email}} and {{login_password}} for the stack's login" % (m.group(1), m.group(1)))
        v = saved[m.group(1)]
        return v if isinstance(v, str) else json.dumps(v)
    return REFERENCE.sub(one, text)


def dig(value, path):
    for part in path.split("."):
        if isinstance(value, dict) and part in value:
            value = value[part]
        elif isinstance(value, list) and part.isdigit() and int(part) < len(value):
            value = value[int(part)]
        else:
            return None
    return value


# ------------------------------------------------------------------------------------------------ hiding

def hide(text, secrets):
    """`text` with each known secret value replaced, then hide_secrets' own rules."""
    for s in sorted({s for s in secrets if isinstance(s, str) and len(s) >= 4}, key=len, reverse=True):
        text = text.replace(s, HIDDEN)
    return flowscenarios.hide_secrets(text)


def hide_headers(headers, secrets):
    return [[k, HIDDEN if k.lower() in SECRET_HEADERS or SECRET_NAME.search(k) and k.lower() not in (
        "content-type", "accept") else hide(v, secrets)] for k, v in headers]


def hidden(exchange, secrets):
    """The exchange as the file and the agent get it: credentials hidden everywhere."""
    req, resp = exchange["request"], exchange.get("response")
    out = dict(exchange, url=hide(exchange["url"], secrets),
               request=dict(req, headers=hide_headers(req["headers"], secrets),
                            body=hide(req["body"], secrets) if isinstance(req.get("body"), str) else None),
               error=hide(exchange["error"], secrets) if exchange.get("error") else None)
    if resp is not None:
        out["response"] = dict(resp, headers=hide_headers(resp["headers"], secrets), reason=hide(resp["reason"], secrets),
                               body=hide(resp["body"], secrets))
    return out


# ------------------------------------------------------------------------------------------------ the request

def _text(raw, ctype, limit):
    """(body as text, cut): a body that is text kept up to `limit` bytes; anything else said by its size and type."""
    if raw is None:
        return None, False
    if ctype and not TEXT_TYPES.match(ctype) and b"\x00" in raw[:1024]:
        return "<%d bytes of %s>" % (len(raw), ctype.split(";")[0].strip()), False
    cut = len(raw) > limit
    return raw[:limit].decode("utf-8", "ignore" if cut else "replace"), cut


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is an answer of its own: what the API said, kept as it came, never followed."""

    def redirect_request(self, *a, **kw):
        return None


def send(method, url, headers=(), body=None, timeout=TIMEOUT_S, cookies=None, max_body=MAX_BODY, clock=time.monotonic):
    """Makes the request and returns {http, method, url, request: {headers, body, cut}, response: {status, reason,
    headers, body, cut, bytes} | None, error, ms}, credentials not yet hidden (hidden()). A redirect is returned, not
    followed; an answer of 4xx or 5xx is an answer like any other; no answer at all is `error`. `cookies`: the file
    the card's requests share their cookies in."""
    method = method.upper()
    if method not in METHODS:
        raise HttpError("%s is not a method flow http sends (%s)" % (method, ", ".join(METHODS)))
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise HttpError("%s is not an http or https address" % url)
    headers = [[str(k), str(v)] for k, v in headers]
    data = body.encode("utf-8") if isinstance(body, str) else body
    if data is not None and not any(k.lower() == "content-type" for k, _ in headers):
        try:
            json.loads(data.decode("utf-8"))
            headers.append(["Content-Type", "application/json"])
        except (ValueError, UnicodeDecodeError):
            pass
    if not any(k.lower() == "user-agent" for k, _ in headers):
        headers.append(["User-Agent", "flow-http"])
    jar = None
    handlers = [urllib.request.ProxyHandler({}), _NoRedirect()]
    if cookies:
        jar = http.cookiejar.MozillaCookieJar(str(cookies))
        try:
            jar.load(ignore_discard=True, ignore_expires=True)
        except (OSError, http.cookiejar.LoadError):
            pass
        handlers.append(urllib.request.HTTPCookieProcessor(jar))
    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in headers:
        req.add_header(k, v)
    sent_body, sent_cut = _text(data, None, max_body) if data is not None else (None, False)
    out = {"http": VERSION, "method": method, "url": url, "request": {"headers": headers, "body": sent_body,
                                                                      "cut": sent_cut},
           "response": None, "error": None, "ms": 0}
    start = clock()
    resp = None
    try:
        try:
            resp = opener.open(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            resp = e
        raw = resp.read(READ_MAX + 1) if method != "HEAD" else b""
        ctype = resp.headers.get("Content-Type") or ""
        text, cut = _text(raw, ctype, max_body)
        out["response"] = {"status": resp.status if hasattr(resp, "status") else resp.code,
                           "reason": str(getattr(resp, "reason", "") or ""), "headers": [[k, v] for k, v in
                                                                                         resp.headers.items()],
                           "body": text or "", "cut": cut or len(raw) > READ_MAX, "bytes": len(raw)}
    except (urllib.error.URLError, socket.timeout, OSError, ValueError) as e:
        reason = getattr(e, "reason", e)
        out["error"] = "it didn't answer within %d s" % timeout if isinstance(reason, socket.timeout) or \
            isinstance(e, socket.timeout) else "it didn't answer: %s" % reason
    finally:
        if resp is not None:
            try:
                resp.close()
            except OSError:
                pass
    out["ms"] = int(round((clock() - start) * 1000))
    if jar is not None:
        try:
            jar.save(ignore_discard=True, ignore_expires=True)
            os.chmod(str(cookies), 0o600)
        except OSError:
            pass
    return out


def save(path, exchange):
    """Writes an exchange (already hidden) at once: a reader never sees half of one."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(".%s.tmp" % path.name)
    tmp.write_text(json.dumps(exchange, indent=1, ensure_ascii=False) + "\n")
    os.replace(str(tmp), str(path))


# ------------------------------------------------------------------------------------------------ reading back

def read(path):
    """A saved exchange, or None for a file that is not one."""
    try:
        with open(str(path), "rb") as f:
            raw = f.read(READ_MAX + 1)
    except OSError:
        return None
    if len(raw) > READ_MAX:
        return None
    try:
        data = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("http") != VERSION or data.get("method") not in METHODS \
            or not isinstance(data.get("url"), str) or not isinstance(data.get("request"), dict):
        return None
    resp = data.get("response")
    if resp is not None and not (isinstance(resp, dict) and isinstance(resp.get("status"), int)):
        return None
    return data


def _pairs(v):
    return [(str(p[0]), str(p[1])) for p in v or [] if isinstance(p, list) and len(p) == 2]


def _pretty(body, headers):
    """A JSON body indented, so the page reads it; any other body as it came."""
    ctype = next((v for k, v in headers if k.lower() == "content-type"), "")
    if body and ("json" in ctype.lower() or body.lstrip()[:1] in ("{", "[")):
        try:
            return json.dumps(json.loads(body), indent=2, ensure_ascii=False)
        except ValueError:
            return body
    return body


def shown(data):
    """(request, response) as the page's exchange shows them: the method and the path with its query, the headers
    sent and the body; the status line, the headers that say something about the answer (not how it travelled) and
    the body, JSON indented. A body Flow cut ends with a line that says so. Credentials hidden once more."""
    parts = urllib.parse.urlsplit(data["url"])
    req = data["request"]
    path = (parts.path or "/") + ("?" + parts.query if parts.query else "")
    lines = ["%s %s" % (data["method"], path)] + ["%s: %s" % kv for kv in _pairs(req.get("headers"))
                                                 if kv[0].lower() != "user-agent"]
    if isinstance(req.get("body"), str) and req["body"]:
        lines += ["", _pretty(req["body"], _pairs(req.get("headers"))) + ("\n… (Flow kept the first %d KB)"
                                                                          % (MAX_BODY // 1024) if req.get("cut") else "")]
    resp = data.get("response")
    if resp is None:
        answer = "No answer: %s" % (data.get("error") or "it didn't answer")
    else:
        heads = _pairs(resp.get("headers"))
        answer = "\n".join(["HTTP/1.1 %d %s" % (resp["status"], resp.get("reason") or "")] + [
            "%s: %s" % kv for kv in heads if kv[0].lower() not in TRANSPORT])
        body = resp.get("body") if isinstance(resp.get("body"), str) else ""
        if body:
            answer += "\n\n" + _pretty(body, heads)
        if resp.get("cut"):
            answer += "\n… (Flow kept the first %d KB of %d)" % (MAX_BODY // 1024, resp.get("bytes") or 0)
    hide_ = flowscenarios.hide_secrets
    return hide_("\n".join(lines).rstrip()), hide_(answer.rstrip())


def inside(task_dir, rel):
    """The file a saved exchange's task-relative path names, or None when it is not one Flow reads: absolute,
    climbing out of the card folder (a link out of it included), not a .http file, or not there."""
    if not isinstance(rel, str) or not rel.strip() or rel.startswith(("/", "~")) or "\\" in rel \
            or ".." in Path(rel).parts or not rel.endswith(SUFFIX):
        return None
    try:
        root = Path(task_dir).resolve()
        target = (root / rel).resolve()
    except (OSError, RuntimeError):
        return None
    if root not in target.parents or not target.is_file():
        return None
    return target


def facts(data, src):
    resp = data.get("response") or {}
    return {"src": src, "status": resp.get("status") if isinstance(resp.get("status"), int) else None,
            "ms": data.get("ms") if isinstance(data.get("ms"), int) else None,
            "cut": bool(resp.get("cut") or (data.get("request") or {}).get("cut"))}


def exchange(task_dir, rel):
    """The exchange a saved request says, for lib/flowscenarios.py exchanges(): {kind: "http", request, response,
    status?, http: {src, status, ms, cut}}, or None when Flow does not read it (inside(), read())."""
    path = inside(task_dir, rel)
    data = read(path) if path else None
    if not data:
        return None
    request, response = shown(data)
    out = {"kind": "http", "request": request, "response": response, "http": facts(data, rel)}
    if out["http"]["status"] is not None:
        out["status"] = out["http"]["status"]
    return out


def next_name(folder, *roots):
    """req-1, req-2, ...: the first name no saved exchange in `folder` under any of `roots` has (the card folder, and
    the folder a running pass keeps its own in until they join the card)."""
    folders = [Path(r) / folder for r in roots]
    n = 1
    while any((f / ("req-%d%s" % (n, SUFFIX))).exists() for f in folders):
        n += 1
    return "req-%d" % n
