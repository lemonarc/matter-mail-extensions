"""A stand-in for Matter Mail's local server, for testing the plugin's bridge: /mcp with bearer keys, and the
/pair connection requests described in openai/APP-SPEC.md. Test-only controls live under /control.

Usage: python3 -I fake-matter-mail.py <port>
"""

import http.server
import json
import secrets
import sys
import threading
import time

lock = threading.Lock()
state = {
    "keys": set(),
    "requests": {},  # id -> {"code", "created", "status", "key"}
    "mode": "approve",  # approve | deny | never | old
    "delay": 0.3,  # seconds before the "user" answers
    "log": [],
}


class Handler(http.server.BaseHTTPRequestHandler):
    def send_json(self, status, body, headers=()):
        out = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(out)

    def empty(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"null")

    def do_GET(self):
        if self.path.startswith("/pair/") and state["mode"] != "old":
            request_id = self.path[len("/pair/"):]
            with lock:
                request = state["requests"].get(request_id)
                if request is None:
                    return self.empty(404)
                if request["status"] == "pending" and state["mode"] != "never" and time.time() - request["created"] >= state["delay"]:
                    if state["mode"] == "approve":
                        request["status"] = "approved"
                        request["key"] = secrets.token_urlsafe(32)
                        state["keys"].add(request["key"])
                    else:
                        request["status"] = "denied"
                if request["status"] == "approved":
                    # The key is handed over once; then the request is forgotten.
                    del state["requests"][request_id]
                    return self.send_json(200, {"status": "approved", "key": request["key"]})
                if request["status"] == "denied":
                    del state["requests"][request_id]
                return self.send_json(200, {"status": request["status"]})
        if self.path == "/control":
            with lock:
                return self.send_json(200, {"keys": len(state["keys"]), "pending": len(state["requests"]), "log": state["log"]})
        self.empty(404)

    def do_POST(self):
        if self.path == "/control":
            change = self.body()
            with lock:
                if change.get("revoke"):
                    state["keys"].clear()
                for name in ("mode", "delay"):
                    if name in change:
                        state[name] = change[name]
                if change.get("clear"):
                    state["requests"].clear()
                    state["log"].clear()
            return self.send_json(200, {"ok": True})

        if self.path == "/pair":
            if state["mode"] == "old":
                return self.empty(404)
            if self.headers.get("Origin"):
                return self.empty(403)
            if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
                return self.empty(415)
            request = self.body()
            with lock:
                state["log"].append({"pair": request})
                if any(r["status"] == "pending" for r in state["requests"].values()):
                    return self.send_json(429, {"error": "busy"})
                request_id = secrets.token_urlsafe(24)
                code = f"{secrets.randbelow(10000):04d}"
                state["requests"][request_id] = {"code": code, "created": time.time(), "status": "pending", "key": None}
            return self.send_json(202, {"request": request_id, "code": code, "expiresIn": 120})

        if self.path != "/mcp":
            return self.empty(404)
        auth = self.headers.get("Authorization") or ""
        message = self.body()
        with lock:
            ok = auth.startswith("Bearer ") and auth[len("Bearer "):] in state["keys"]
            state["log"].append({"mcp": message.get("method") if isinstance(message, dict) else "batch", "auth": ok})
        if not ok:
            return self.send_json(401, {"jsonrpc": "2.0", "id": None, "error": {"code": -32001, "message": "Unauthorized"}}, [("WWW-Authenticate", "Bearer")])
        if "id" not in message:
            return self.empty(202)
        method = message.get("method")
        if method == "initialize":
            result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "Matter Mail", "version": "fake"}}
        elif method == "tools/list":
            result = {"tools": [
                {"name": "list_inbox", "description": "List the inbox", "inputSchema": {"type": "object", "properties": {}}},
                {"name": "get_thread", "description": "Read a thread", "inputSchema": {"type": "object", "properties": {}}},
            ]}
        elif method == "tools/call":
            result = {"content": [{"type": "text", "text": f"called {message['params']['name']}"}], "isError": False}
        else:
            return self.send_json(400, {"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32601, "message": f"Method not found: {method}"}})
        self.send_json(200, {"jsonrpc": "2.0", "id": message["id"], "result": result})

    def log_message(self, *args):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
