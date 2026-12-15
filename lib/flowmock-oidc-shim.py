"""The oidc mock's front door: forwards every request to mock-oauth2-server unchanged, and adds the two things it lacks.

- The implicit flow (`response_type=id_token` or `id_token token`, as express-openid-connect asks by default): the
  authorize request goes on as the code flow, and when the provider redirects back with a code, the shim redeems it
  at the token endpoint and hands the app the ID token the way it asked for it: a form posted to its callback
  (`response_mode=form_post`) or the URL fragment.
- Auth0's own logout, `/v2/logout?returnTo=...`: a redirect to `returnTo`, since the provider keeps no session.

Run by the oidc recipe (lib/flowmocks.py) as `python3 -u flowmock-oidc-shim.py`, with PORT (where it listens) and
UPSTREAM (the provider, http://<name>-provider:<port>). Each call it handles itself is logged as `flow-oidc <call>
<url>`, without codes or tokens, for `flow stack mocks`.
"""
import html
import http.client
import http.server
import json
import os
import socketserver
import sys
import threading
import urllib.parse

UPSTREAM = urllib.parse.urlsplit(os.environ.get("UPSTREAM", "http://127.0.0.1:8080"))
IMPLICIT = {"id_token", "id_token token", "token id_token"}
# Implicit requests on their way through the code flow, by their `state`: what the app asked for.
PENDING = {}
LOCK = threading.Lock()


def log(call, url):
    print("flow-oidc %s %s" % (call, url.split("?")[0]), flush=True)


def upstream(method, path, body=None, headers=None):
    conn = http.client.HTTPConnection(UPSTREAM.hostname, UPSTREAM.port or 80, timeout=30)
    conn.request(method, path, body=body, headers=headers or {})
    r = conn.getresponse()
    data = r.read()
    conn.close()
    return r.status, r.getheaders(), data


def implicit_answer(asked, code, host):
    """Redeems the provider's code and returns (status, headers, body) handing the app its tokens as it asked."""
    issuer_path = asked["path"].rsplit("/authorize", 1)[0]
    form = urllib.parse.urlencode({"grant_type": "authorization_code", "code": code,
                                   "redirect_uri": asked["redirect_uri"], "client_id": asked["client_id"] or "flow",
                                   "client_secret": "flow"})
    status, _, data = upstream("POST", issuer_path + "/token", form.encode(),
                               {"Host": host, "Content-Type": "application/x-www-form-urlencoded"})
    try:
        tokens = json.loads(data)
    except ValueError:
        tokens = {}
    if status != 200 or "id_token" not in tokens:
        out = {"error": "server_error", "error_description": "the mock provider did not issue an ID token"}
    else:
        out = {"id_token": tokens["id_token"]}
        if "token" in asked["response_type"].split():
            out.update({k: tokens[k] for k in ("access_token", "token_type", "expires_in") if k in tokens})
    if asked["state"] is not None:
        out["state"] = asked["state"]
    if asked["response_mode"] == "form_post":
        fields = "".join('<input type="hidden" name="%s" value="%s">' % (html.escape(k), html.escape(str(v)))
                         for k, v in out.items())
        page = ('<!doctype html><html><body onload="document.forms[0].submit()"><form method="post" action="%s">%s'
                '<noscript><button>Continue</button></noscript></form></body></html>'
                % (html.escape(asked["redirect_uri"]), fields))
        return 200, [("Content-Type", "text/html; charset=utf-8")], page.encode()
    back = asked["redirect_uri"]
    if asked["response_mode"] == "query":
        back += "&" if "?" in back else "?"
    else:
        back += "#"
    return 302, [("Location", back + urllib.parse.urlencode(out))], b""


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, status, headers, body):
        self.send_response(status)
        skip = {"transfer-encoding", "connection", "content-length"}
        for k, v in headers:
            if k.lower() not in skip:
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def handle_any(self):
        try:
            self.forward()
        except OSError:
            # The provider (a JVM) is still starting, or stopped.
            self.send(502, [("Content-Type", "text/plain")], b"The mock identity provider is not answering yet.\n")

    def forward(self):
        url = urllib.parse.urlsplit(self.path)
        query = urllib.parse.parse_qs(url.query, keep_blank_values=True)
        one = lambda k: (query.get(k) or [None])[0]  # noqa: E731
        if url.path.endswith("/v2/logout"):
            log("logout", self.path)
            back = one("returnTo") or one("post_logout_redirect_uri")
            return self.send(302, [("Location", back)], b"") if back else self.send(
                200, [("Content-Type", "text/plain")], b"Signed out.\n")
        path = self.path
        if url.path.endswith("/authorize") and " ".join(sorted((one("response_type") or "").split())) in {
                " ".join(sorted(t.split())) for t in IMPLICIT}:
            log("implicit authorize", self.path)
            state = one("state") or ""
            with LOCK:
                PENDING[state] = {"path": url.path, "response_type": one("response_type"), "state": one("state"),
                                  "response_mode": one("response_mode") or "fragment",
                                  "redirect_uri": one("redirect_uri") or "", "client_id": one("client_id")}
            query["response_type"] = ["code"]
            query["response_mode"] = ["query"]
            # An ID token is always for `openid`; the provider refuses a request without a scope.
            query.setdefault("scope", ["openid"])
            path = url.path + "?" + urllib.parse.urlencode(query, doseq=True)
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        headers = {k: v for k, v in self.headers.items() if k.lower() not in ("connection", "accept-encoding")}
        status, out_headers, data = upstream(self.command, path, body, headers)
        location = next((v for k, v in out_headers if k.lower() == "location"), "")
        if status in (301, 302, 303) and "code=" in location:
            back = urllib.parse.parse_qs(urllib.parse.urlsplit(location).query)
            with LOCK:
                asked = PENDING.pop((back.get("state") or [""])[0], None)
            if asked:
                log("implicit token", asked["redirect_uri"])
                return self.send(*implicit_answer(asked, back["code"][0], self.headers.get("Host", "")))
        if url.path.endswith("/.well-known/openid-configuration") and status == 200:
            try:
                doc = json.loads(data)
                doc["response_types_supported"] = sorted(set(doc.get("response_types_supported") or ["code"])
                                                         | {"id_token", "id_token token"})
                doc["response_modes_supported"] = sorted(set(doc.get("response_modes_supported") or ["query"])
                                                         | {"query", "fragment", "form_post"})
                data = json.dumps(doc).encode()
            except ValueError:
                pass
        return self.send(status, out_headers, data)

    do_GET = do_POST = do_PUT = do_DELETE = do_HEAD = do_OPTIONS = handle_any


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    print("flow-oidc listening on %d, provider at %s" % (port, UPSTREAM.geturl()), flush=True)
    sys.stdout.flush()
    Server(("0.0.0.0", port), Handler).serve_forever()
