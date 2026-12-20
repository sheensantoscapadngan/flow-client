#!/usr/bin/env python3
"""Real API exchanges (lib/flowhttp.py, `flow http`): requests to a small invented HTTP server started here, what went
and came back kept exactly, credentials hidden wherever they are (headers, bodies, a value saved from a sign-in), the
size cap that says where Flow cut, a redirect kept as its own answer, the paths Flow refuses, and the exchange a saved
request stands for. The command itself, in a card, is tests/run.py http_cmd_test.

    python3 tests/http_test.py
"""
import json
import os
import shutil
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowhttp as fh  # noqa: E402
import flowscenarios as fs  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="flow-http-tests-"))
failures = []
TOKEN = "flow-test-not-a-real-token-7k2"
PASSWORD = "flow-test-Kd82qx"


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class Shop(BaseHTTPRequestHandler):
    """An invented shop API: a sign-in that answers a token and sets a cookie, an order, a big list, a redirect."""

    def answer(self, status, body, ctype="application/json", extra=()):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        if self.path == "/api/sessions":
            ok = json.loads(body).get("password") == PASSWORD
            self.answer(200 if ok else 401, json.dumps({"data": {"token": TOKEN, "user": "tester@example.com"}})
                        if ok else '{"error": "wrong password"}', extra=[("Set-Cookie", "sid=%s; Path=/" % TOKEN)])
        else:
            self.answer(201, json.dumps({"created": json.loads(body)}))

    def do_GET(self):
        if self.path.startswith("/api/orders/42"):
            if self.headers.get("Authorization") != "Bearer %s" % TOKEN:
                return self.answer(401, '{"error": "sign in"}')
            self.answer(200, json.dumps({"id": 42, "total": "12.50", "cookie_seen": "sid" in (self.headers.get(
                "Cookie") or "")}))
        elif self.path == "/api/orders":
            self.answer(200, json.dumps({"orders": [{"id": i, "note": "x" * 100} for i in range(2000)]}))
        elif self.path == "/old/orders":
            self.answer(301, "", "text/plain", [("Location", "/api/orders")])
        elif self.path == "/logo.png":
            self.answer(200, b"\x89PNG\r\n\x1a\n\x00\x00" + b"\x00" * 64, "image/png")
        else:
            self.answer(404, '{"error": "no such page"}')

    def log_message(self, *a):
        pass


def serve():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Shop)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, "http://127.0.0.1:%d" % server.server_address[1]


def exchange_test(base):
    print("== a request made and kept as it went and came back, credentials hidden")
    cookies = TMP / "card" / fh.COOKIES
    (TMP / "card").mkdir(exist_ok=True)
    got = fh.send("post", base + "/api/sessions", [["Accept", "application/json"]],
                  json.dumps({"email": "tester@example.com", "password": PASSWORD}), cookies=cookies)
    check(got["response"]["status"] == 200 and TOKEN in got["response"]["body"]
          and ["Content-Type", "application/json"] in got["request"]["headers"],
          "the request went with its JSON body and the answer came back whole before hiding")
    token = fh.dig(json.loads(got["response"]["body"]), "data.token")
    kept = fh.hidden(got, [PASSWORD, token])
    fh.save(TMP / "card" / "test-http" / "T1-sign-in.http", kept)
    raw = (TMP / "card" / "test-http" / "T1-sign-in.http").read_text()
    check(TOKEN not in raw and PASSWORD not in raw and '"<hidden>"' in raw and "Set-Cookie" in raw,
          "the password, the token in the body and the cookie are hidden in the file")
    check(oct(os.stat(cookies).st_mode & 0o777) == "0o600", "the card's cookies are this user's alone")
    got = fh.send("GET", base + "/api/orders/42", [["Authorization", "Bearer " + token]], cookies=cookies)
    check(got["response"]["status"] == 200 and '"cookie_seen": true' in got["response"]["body"],
          "a later request of the card uses the token and the cookie the sign-in gave")
    kept = fh.hidden(got, [token])
    check(kept["request"]["headers"][0] == ["Authorization", "<hidden>"] and TOKEN not in json.dumps(kept),
          "the header that carried the token is kept by name, its value hidden")
    request, response = fh.shown(kept)
    check(request.splitlines()[0] == "GET /api/orders/42" and response.startswith("HTTP/1.1 200 OK")
          and '"total": "12.50"' in response and "Date:" not in response and "Content-Type: application/json"
          in response, "the page reads the request line, the status line and the body indented (%r)" % response)
    again = fh.send("GET", base + "/api/orders/42", [["Authorization", "Bearer " + token]], cookies=cookies)
    again["response"]["headers"] = [[k, "Thu, 01 Jan 2026 00:00:00 GMT" if k == "Date" else v]
                                    for k, v in again["response"]["headers"]]
    check(fh.shown(fh.hidden(again, [token])) == (request, response) and "Date" in json.dumps(kept),
          "the file keeps the answer's date as it came, and the page's words never depend on it")


def cap_test(base):
    print("== an answer past the cap is cut, and says so; other kinds of answer")
    got = fh.send("GET", base + "/api/orders", max_body=4096)
    check(got["response"]["cut"] and len(got["response"]["body"]) <= 4096 and got["response"]["bytes"] > 100000,
          "a big answer keeps its first part, and knows how big it was")
    check("Flow kept the first" in fh.shown(fh.hidden(got, []))[1], "the page says where Flow cut it")
    got = fh.send("GET", base + "/old/orders")
    check(got["response"]["status"] == 301 and ["Location", "/api/orders"] in got["response"]["headers"],
          "a redirect is an answer of its own, never followed")
    got = fh.send("GET", base + "/nowhere")
    check(got["response"]["status"] == 404 and got["error"] is None, "a 404 is an answer, not an error")
    got = fh.send("GET", base + "/logo.png")
    check(got["response"]["body"].startswith("<") and "image/png" in got["response"]["body"],
          "a picture is said by its size and type, never kept as text")
    got = fh.send("GET", "http://127.0.0.1:9/never", timeout=2)
    check(got["response"] is None and got["error"], "no answer at all is kept as an error, in words")
    for bad in ("file:///etc/passwd", "ftp://example.com/x", "/api/orders"):
        try:
            fh.send("GET", bad)
            ok = False
        except fh.HttpError:
            ok = True
        check(ok, "%s is refused: only http and https addresses" % bad)


def paths_test():
    print("== an exchange that names a saved request reads it; anything outside the card is refused")
    card = TMP / "card"
    outside = TMP / "outside.http"
    shutil.copy(str(card / "test-http" / "T1-sign-in.http"), str(outside))
    (card / "test-http" / "link.http").symlink_to(outside)
    (card / "test-http" / "junk.http").write_text("not json")
    for rel in ("../outside.http", str(outside), "test-http/link.http", "test-http/junk.http",
                "test-http/T1-sign-in.json", "~/x.http"):
        check(fh.exchange(card, rel) is None, "%s is not read" % rel)
    x = fh.exchange(card, "test-http/T1-sign-in.http")
    check(x and x["kind"] == "http" and x["status"] == 200 and x["http"]["src"] == "test-http/T1-sign-in.http"
          and x["request"].startswith("POST /api/sessions") and TOKEN not in json.dumps(x),
          "a saved request reads as its exchange: request, answer, status")
    import flowcast
    sc = {"exchanges": [{"kind": "http", "http": "test-http/T1-sign-in.http", "request": "typed by hand",
                         "response": "A REENACTMENT"},
                        {"kind": "http", "http": "../outside.http"},
                        {"kind": "http", "cast": "test-http/T1-sign-in.http"}]}
    shown = fs.exchanges(sc, flowcast.reader(card))
    check(len(shown) == 1 and "typed by hand" not in json.dumps(shown) and "REENACTMENT" not in json.dumps(shown)
          and shown[0]["http"]["status"] == 200,
          "a test's exchange that names the file takes its words from it; the typed text, a path outside the card "
          "and a saved request named as a recording are never shown (%r)" % shown)


def fill_test():
    print("== saved values fill {{name}}; one nothing saved says so")
    v = fh.Values(TMP / "card")
    v.put("token", TOKEN, True)
    v.put("order_id", 42, False)
    again = fh.Values(TMP / "card")
    check(again.values == {"token": TOKEN, "order_id": 42} and again.hidden() == [TOKEN]
          and oct(os.stat(TMP / "card" / fh.VALUES).st_mode & 0o777) == "0o600",
          "values are kept privately, a credential marked so")
    check(fh.fill("/api/orders/{{order_id}}", again.values) == "/api/orders/42", "a saved number fills a path")
    try:
        fh.fill("Bearer {{nope}}", again.values)
        ok = False
    except fh.HttpError as e:
        ok = "nothing saved {{nope}}" in str(e)
    check(ok, "a name nothing saved is an error that names it")


def session_test():
    print("== each pass has its own session: what one saved is gone for the next")
    card = TMP / "card"
    first = fh.new_session(card)
    fh.Values(card, first).put("token", TOKEN, True)
    fh.session_files(card, first)[1].write_text("# cookies of the old app\n")
    check(fh.Values(card, first).values == {"token": TOKEN}, "a pass reads back what it saved")
    second = fh.new_session(card)
    values, cookies = fh.session_files(card, second)
    check(second != first and fh.Values(card, second).values == {} and not cookies.exists()
          and not (card / fh.SESSIONS / first).exists(),
          "the next pass starts with no saved values and no cookies, the earlier pass's gone")
    check(fh.session_files(card) == (card / fh.VALUES, card / fh.COOKIES) and values.parent.parent == card / fh.SESSIONS,
          "a request with no pass (the person's own) keeps the card's files")
    for bad in ("../x", "a/b", "", "x" * 65):
        try:
            fh.session_files(card, bad) if bad else None
            ok = not bad
        except fh.HttpError:
            ok = True
        check(ok, "a session name Flow did not make is refused (%r)" % bad[:10])
    check(fh.folder_for(True) == "before-http" and fh.folder_for(False) == fh.FOLDER
          and fh.next_name(card, "before-http") == "req-1",
          "the Before pass's requests have their own folder")


def main():
    server, base = serve()
    try:
        exchange_test(base)
        cap_test(base)
        paths_test()
        fill_test()
        session_test()
    finally:
        server.shutdown()
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
