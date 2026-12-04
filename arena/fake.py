"""A local fake server that speaks both APIs (decisions + chat/completions), for `arena demo` and the tests.
It answers by keyword overlap, so its scores mean nothing: it only proves the pipeline works without keys."""
import json
import random
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def guess(text, options):
    words = set(re.findall(r"\w+", text.lower()))
    return max(options, key=lambda k: len(words & set(re.findall(r"\w+", (k + " " + options[k]).lower()))))


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
        slow = "slow" in body["model"]
        time.sleep(random.uniform(0.4, 0.9) if slow else random.uniform(0.03, 0.08))
        if self.path.endswith("/decisions"):
            name, q = next(iter(body["questions"].items()))
            pick = guess(body["state"], q["criteria"])
            a = {"type": "choice", "choice": pick} if q["type"] == "choice" else {"type": "noul", "noul": 0.9 if pick == "true" else 0.1}
            out = {"model": body["model"], "answers": {name: a}, "usage": {"input_tokens": 120, "output_tokens": 1}}
        else:
            user = body["messages"][-1]["content"]
            opts = dict(re.findall(r"^- (\S+): (.*)$", user, re.M))
            out = {"choices": [{"message": {"content": json.dumps({"answer": guess(user.split("Options:")[0], opts)})}}],
                   "usage": {"prompt_tokens": 180, "completion_tokens": 12}}
        data = json.dumps(out).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


def start():
    """Start on a free port in a background thread; returns (server, base_url)."""
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_port}/"
