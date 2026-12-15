#!/usr/bin/env python3
"""flow's HTTP mock: stands in for a third-party API, or receives webhooks, and records every request.

Runs in a `python:3.12-alpine` container for a stack's `http` mock (lib/flowmocks.py), or anywhere with Python 3.9+:

    PORT=9000 ROUTES=routes.json OPENAPI=openapi.json python3 flowmockhttp.py

- ROUTES: a JSON list of {"method", "path", "status", "body", "headers", "delay_ms"}. `{param}` and `*` match one
  path segment, `**` the rest. A method of "*" (or none) matches any. Later routes win.
- OPENAPI: a JSON OpenAPI 3 or Swagger 2 spec. Each operation answers with its first success response's example,
  or a value made from its schema. The first server URL's path is the prefix.
- DEFAULT_STATUS: the status for a request no route matches: 200 with {} when there are no routes (a webhook
  receiver), else 404.

Control endpoints, under /__flow/:
- GET requests (what it received, oldest first), DELETE requests (forget them);
- GET routes, POST routes (add one route, or a list, at the top: a scenario that needs an error);
- GET health.
"""
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

KEEP = 1000
BODY_LIMIT = 8000
HIDDEN = {"authorization", "cookie", "proxy-authorization", "x-api-key"}


# --------------------------------------------------------------------------------------- routes


def compile_path(path):
    parts = []
    for seg in path.strip("/").split("/"):
        if seg == "**":
            parts.append(".*")
        elif seg == "*" or re.fullmatch(r"\{[^/]+\}", seg):
            parts.append("[^/]+")
        else:
            parts.append(re.sub(r"\\\{[^/]+?\\\}", "[^/]+", re.escape(seg)))
    return re.compile("^/" + "/".join(parts) + "/?$")


class Route:
    def __init__(self, spec, source="routes"):
        if not isinstance(spec, dict) or not isinstance(spec.get("path"), str):
            raise ValueError("a route is an object with a 'path'")
        self.spec = spec
        self.method = str(spec.get("method") or "*").upper()
        self.pattern = compile_path(spec["path"])
        self.source = source

    def matches(self, method, path):
        return self.method in ("*", method) and bool(self.pattern.match(path))


def example_of(schema, spec, depth=0):
    """A small value that fits a JSON schema: its example or default, else one made from its type."""
    if not isinstance(schema, dict) or depth > 6:
        return None
    if "$ref" in schema:
        node = spec
        for part in schema["$ref"].lstrip("#/").split("/"):
            node = node.get(part, {}) if isinstance(node, dict) else {}
        return example_of(node, spec, depth + 1)
    for key in ("example", "default"):
        if key in schema:
            return schema[key]
    if schema.get("enum"):
        return schema["enum"][0]
    for key in ("allOf", "oneOf", "anyOf"):
        if schema.get(key):
            if key == "allOf":
                merged = {}
                for part in schema[key]:
                    v = example_of(part, spec, depth + 1)
                    if isinstance(v, dict):
                        merged.update(v)
                return merged
            return example_of(schema[key][0], spec, depth + 1)
    kind = schema.get("type")
    if isinstance(kind, list):
        kind = next((k for k in kind if k != "null"), "null")
    if kind == "object" or "properties" in schema:
        return {k: example_of(v, spec, depth + 1) for k, v in (schema.get("properties") or {}).items()}
    if kind == "array":
        item = example_of(schema.get("items") or {}, spec, depth + 1)
        return [] if item is None else [item]
    fmt = schema.get("format", "")
    return {"integer": 1, "number": 1.0, "boolean": True, "null": None}.get(kind, {
        "date-time": "2026-01-01T00:00:00Z", "date": "2026-01-01", "email": "user@example.com", "uuid":
            "00000000-0000-4000-8000-000000000000", "uri": "https://example.com"}.get(fmt, "string"))


def openapi_routes(spec):
    """One route per operation in an OpenAPI 3 or Swagger 2 spec."""
    prefix = ""
    servers = spec.get("servers") or []
    if servers and isinstance(servers[0], dict):
        prefix = urlsplit(servers[0].get("url") or "").path.rstrip("/")
    elif spec.get("basePath"):
        prefix = spec["basePath"].rstrip("/")
    routes = []
    for path, ops in (spec.get("paths") or {}).items():
        if not isinstance(ops, dict):
            continue
        for method, op in ops.items():
            if method.lower() not in ("get", "post", "put", "patch", "delete", "head", "options") or \
                    not isinstance(op, dict):
                continue
            responses = op.get("responses") or {}
            codes = sorted(c for c in responses if str(c).startswith("2")) or [c for c in responses if c == "default"]
            code = codes[0] if codes else "200"
            resp = responses.get(code) or {}
            body = None
            content = resp.get("content") or {}
            media = content.get("application/json") or next(iter(content.values()), None) if content else None
            if isinstance(media, dict):
                if "example" in media:
                    body = media["example"]
                elif media.get("examples"):
                    first = next(iter(media["examples"].values()))
                    body = first.get("value") if isinstance(first, dict) else first
                else:
                    body = example_of(media.get("schema") or {}, spec)
            elif resp.get("schema") or resp.get("examples"):
                ex = resp.get("examples") or {}
                body = ex.get("application/json") if "application/json" in ex else example_of(resp.get("schema"), spec)
            status = 200 if code == "default" else int(code)
            routes.append(Route({"method": method.upper(), "path": prefix + path, "status": status, "body": body,
                                 "operation": op.get("operationId")}, "openapi"))
    return routes


# --------------------------------------------------------------------------------------- server


class Mock:
    def __init__(self, routes=(), default_status=None):
        self.routes = list(routes)
        self.default_status = default_status
        self.requests = []
        self.lock = threading.Lock()

    def find(self, method, path):
        for route in reversed(self.routes):
            if route.matches(method, path):
                return route
        return None

    def record(self, entry):
        with self.lock:
            self.requests.append(entry)
            del self.requests[:-KEEP]


def make_handler(mock):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            sys.stderr.write("%s %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

        def send(self, status, body=None, headers=None):
            kind = "application/json"
            if body is None:
                data = b"{}" if status < 300 and status != 204 else b""
            elif not isinstance(body, str):
                data = json.dumps(body).encode()
            else:
                data = str(body).encode()
                kind = "text/plain; charset=utf-8"
            self.send_response(status)
            heads = dict({"Content-Type": kind}, **(headers or {}))
            for k, v in heads.items():
                self.send_header(k, str(v))
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def handle_any(self):
            url = urlsplit(self.path)
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b""
            if url.path.startswith("/__flow/"):
                return self.control(url.path[len("/__flow/"):].strip("/"), raw)
            route = mock.find(self.command, url.path)
            if route:
                status, body, headers = int(route.spec.get("status", 200)), route.spec.get("body"), \
                    route.spec.get("headers")
                if route.spec.get("delay_ms"):
                    time.sleep(float(route.spec["delay_ms"]) / 1000)
            else:
                status = mock.default_status or (404 if mock.routes else 200)
                body = {"error": "no route for %s %s in the mock" % (self.command, url.path)} if status >= 400 else {}
                headers = None
            text = raw.decode(errors="replace")
            try:
                parsed = json.loads(text) if text.strip() else None
            except ValueError:
                parsed = None
            mock.record({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "method": self.command,
                         "path": url.path, "query": {k: v if len(v) > 1 else v[0] for k, v in
                                                     parse_qs(url.query, keep_blank_values=True).items()},
                         "headers": {k: ("<hidden>" if k.lower() in HIDDEN else v) for k, v in self.headers.items()},
                         "body": parsed if parsed is not None else text[:BODY_LIMIT],
                         "status": status, "route": route.spec["path"] if route else None})
            self.send(status, body, headers)

        def control(self, what, raw):
            if what == "health":
                return self.send(200, {"ok": True, "routes": len(mock.routes)})
            if what == "requests" and self.command == "GET":
                with mock.lock:
                    return self.send(200, list(mock.requests))
            if what == "requests" and self.command == "DELETE":
                with mock.lock:
                    mock.requests.clear()
                return self.send(200, {"cleared": True})
            if what == "routes" and self.command == "GET":
                return self.send(200, [dict(r.spec, source=r.source) for r in mock.routes])
            if what == "routes" and self.command == "POST":
                try:
                    data = json.loads(raw.decode() or "null")
                    new = [Route(d, "added") for d in (data if isinstance(data, list) else [data])]
                except (ValueError, TypeError) as e:
                    return self.send(400, {"error": str(e)})
                mock.routes.extend(new)
                return self.send(200, {"added": len(new)})
            return self.send(404, {"error": "unknown control endpoint"})

        do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = handle_any

    return Handler


def load(path):
    with open(path) as fh:
        return json.load(fh)


def build(routes_file=None, openapi_file=None, default_status=None):
    routes = []
    if openapi_file:
        routes += openapi_routes(load(openapi_file))
    if routes_file:
        data = load(routes_file)
        routes += [Route(r) for r in (data if isinstance(data, list) else data.get("routes") or [])]
    return Mock(routes, int(default_status) if default_status else None)


def serve(mock, port, host="0.0.0.0"):
    server = ThreadingHTTPServer((host, port), make_handler(mock))
    server.daemon_threads = True
    return server


def main():
    mock = build(os.environ.get("ROUTES"), os.environ.get("OPENAPI"), os.environ.get("DEFAULT_STATUS"))
    port = int(os.environ.get("PORT") or 8080)
    server = serve(mock, port)
    print("flow http mock %s on port %d: %d routes" % (os.environ.get("NAME", ""), port, len(mock.routes)), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
