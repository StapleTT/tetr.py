"""Run with python app.py and open the printed URL in Firefox."""

import argparse
import json
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit

from match import PROFILES, Match

WEB = Path(__file__).with_name("web")
ASSETS = {
    "/": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/app.css": ("app.css", "text/css"),
}
LIMITS = {
    "pps": (0.2, 8),
    "burst_pps": (0.2, 10),
    "depth": (1, 4),
    "width": (1, 8),
    "latency": (10, 500),
}
OPENINGS = ("Auto", "Quad well", "T-Spin Double", "Flexible")
sessions = {}
match_lock = Lock()


def create(data):
    profile = data.get("profile", "expert")
    if profile not in PROFILES:
        raise ValueError("Unknown profile")
    settings = data.get("settings", {})
    for key, value in settings.items():
        lo, hi = LIMITS.get(key, (0, 1))
        if (
            key not in PROFILES[profile]
            or type(value) not in (int, float)
            or not lo <= value <= hi
        ):
            raise ValueError("Invalid setting: " + key)
        if key in ("depth", "width") and type(value) != int:
            raise ValueError("Depth and width must be whole numbers")
    seed, opening = data.get("seed", 1), data.get("opening", "Auto")
    if type(seed) != int or opening not in OPENINGS:
        raise ValueError("Invalid seed or opening")
    from engine import Rules

    return Match(
        seed,
        profile,
        settings,
        Rules(half_turn=data.get("half_turn") is True),
        opening=opening,
        pressure=data.get("pressure", True) is True,
    )


class Handler(BaseHTTPRequestHandler):
    def send(self, status, body, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def reply(self, data, status=200):
        self.send(
            status, json.dumps(data, separators=(",", ":")).encode(), "application/json"
        )

    def local(self):
        hosts = {
            f"{name}:{self.server.server_port}" for name in ("127.0.0.1", "localhost")
        }
        host = self.headers.get("Host")
        return (
            host in hosts
            and self.headers.get("Origin", "http://" + host) == "http://" + host
        )

    def do_GET(self):
        if not self.local():
            return self.reply({"error": "Local requests only"}, 403)
        if self.path == "/profiles":
            return self.reply(dict(profiles=PROFILES, limits=LIMITS))
        asset = ASSETS.get(urlsplit(self.path).path)
        if asset:
            return self.send(200, (WEB / asset[0]).read_bytes(), asset[1])
        self.reply({"error": "Unknown resource"}, 404)

    def do_POST(self):
        with match_lock:
            self.handle_post()

    def handle_post(self):
        if not self.local() or self.headers.get_content_type() != "application/json":
            return self.reply({"error": "Expected a same-origin JSON request"}, 403)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 8192:
                raise ValueError("Invalid request size")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("Expected an object")
            if self.path == "/new":
                match = create(data)
                token = secrets.token_urlsafe(20)
                for old, (_, last) in list(sessions.items()):
                    if last < time.monotonic() - 7200 or old == data.get("replace"):
                        del sessions[old]
                sessions[token] = match, time.monotonic()
                return self.reply(dict(id=token, state=match.snapshot()))
            token = data.get("id")
            if token not in sessions:
                return self.reply({"error": "Session expired. Start a new match."}, 404)
            match, _ = sessions[token]
            sessions[token] = match, time.monotonic()
            if self.path == "/turn":
                return self.reply(match.turn())
            if self.path == "/input":
                key = data.get("key")
                if key not in (
                    "left",
                    "right",
                    "down",
                    "sonic",
                    "cw",
                    "ccw",
                    "180",
                    "hold",
                    "drop",
                ):
                    raise ValueError("Unknown input")
                ms = data.get("ms", 0)
                if type(ms) != int or not 0 <= ms <= 60000:
                    raise ValueError("Invalid input time")
                return self.reply(match.turn(key, ms))
            if self.path == "/replay":
                return self.reply(match.replay())
            self.reply({"error": "Unknown resource"}, 404)
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            self.reply({"error": str(exc)}, 400)

    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(
            f"Open http://127.0.0.1:{server.server_port} in Firefox. Ctrl+C stops the simulator.",
            flush=True,
        )
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
