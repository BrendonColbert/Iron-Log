#!/usr/bin/env python3
"""Iron Log server: serves the web app and stores its data. Standard library only.

    python3 server.py set-password      choose the login password (signs out all devices)
    python3 server.py                   run on http://127.0.0.1:8080

It listens on this machine only by default. Put an HTTPS front end such as
`tailscale serve` in front of it; see README.md.
"""
import argparse
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import threading
import time
from datetime import date
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

PUBLIC = Path(__file__).resolve().parent / "public"
MAX_BODY = 32 * 1024 * 1024
SESSION_SECONDS = 180 * 24 * 3600
BACKUPS_KEPT = 30
MAX_FAILURES = 8          # wrong passwords before a pause
FAILURE_PAUSE = 60        # seconds
MIN_PASSWORD = 10
COOKIE = "iron_log_session"
MIME = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm",
    ".png": "image/png", ".webmanifest": "application/manifest+json",
}
CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; "
    "connect-src 'self' https://world.openfoodfacts.org https://api.github.com "
    "https://gist.githubusercontent.com; "
    "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
)


def write_atomic(path, text):
    """Replace a file so that a power cut leaves either the old or the new one."""
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    dir_fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)


def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def hash_password(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)


class Store:
    """The data document. `rev` goes up by one on each save, so a device holding
    an old copy is told about it instead of overwriting newer data."""

    def __init__(self, folder):
        self.path = folder / "data.json"
        self.backups = folder / "backups"
        self.backups.mkdir(mode=0o700, exist_ok=True)
        self.lock = threading.Lock()
        self.doc = read_json(self.path, {"rev": 0, "data": None})

    def get(self):
        with self.lock:
            return self.doc

    def put(self, rev, data):
        with self.lock:
            if rev != self.doc["rev"]:
                return False, self.doc
            self._backup()
            doc = {"rev": rev + 1, "data": data}
            write_atomic(self.path, json.dumps(doc, separators=(",", ":")))
            self.doc = doc
            return True, doc

    def _backup(self):
        """Keep the state from before each day's first change."""
        target = self.backups / f"{date.today().isoformat()}.json"
        if self.doc["data"] is None or target.exists():
            return
        write_atomic(target, json.dumps(self.doc, separators=(",", ":")))
        for old in sorted(self.backups.glob("????-??-??.json"))[:-BACKUPS_KEPT]:
            old.unlink()


class Auth:
    def __init__(self, folder):
        self.path = folder / "auth.json"
        self.sessions_path = folder / "sessions.json"
        self.lock = threading.Lock()
        self.failures = 0
        self.paused_until = 0.0
        self.sessions = read_json(self.sessions_path, {})

    def configured(self):
        return self.path.exists()

    def set_password(self, password):
        salt = secrets.token_bytes(16)
        write_atomic(self.path, json.dumps(
            {"salt": salt.hex(), "hash": hash_password(password, salt).hex()}))
        self.sessions = {}
        write_atomic(self.sessions_path, "{}")

    def login(self, password):
        """Returns a session token, None if wrong, or False while paused."""
        with self.lock:
            if time.monotonic() < self.paused_until:
                return False
            saved = read_json(self.path, None)
            ok = saved is not None and hmac.compare_digest(
                hash_password(password, bytes.fromhex(saved["salt"])), bytes.fromhex(saved["hash"]))
            if not ok:
                self.failures += 1
                if self.failures >= MAX_FAILURES:
                    self.failures = 0
                    self.paused_until = time.monotonic() + FAILURE_PAUSE
                return None
            self.failures = 0
            token = secrets.token_urlsafe(32)
            now = time.time()
            self.sessions = {k: exp for k, exp in self.sessions.items() if exp > now}
            self.sessions[self._key(token)] = now + SESSION_SECONDS
            self._save_sessions()
            return token

    def valid(self, token):
        with self.lock:
            return bool(token) and self.sessions.get(self._key(token), 0) > time.time()

    def logout(self, token):
        with self.lock:
            if token and self.sessions.pop(self._key(token), None):
                self._save_sessions()

    def _save_sessions(self):
        write_atomic(self.sessions_path, json.dumps(self.sessions))

    @staticmethod
    def _key(token):
        # Only hashes are stored, so a leaked backup can't be used to sign in.
        return hashlib.sha256(token.encode()).hexdigest()


class BadRequest(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def valid_data(d):
    return (isinstance(d, dict) and isinstance(d.get("exercises"), list)
            and isinstance(d.get("entries"), list) and isinstance(d.get("nutrition"), dict))


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "IronLog"
    sys_version = ""
    timeout = 60

    # ── Responses ──
    def reply(self, status, body=b"", ctype="application/json", headers=()):
        if not isinstance(body, bytes):
            body = json.dumps(body, separators=(",", ":")).encode()
        self.send_response(status)
        if status != 304:
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
        headers = dict(headers)
        headers.setdefault("Cache-Control", "no-store")
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", CSP)
        self.end_headers()
        if self.command != "HEAD" and status != 304:
            self.wfile.write(body)

    def fail(self, status, message):
        self.close_connection = True     # the request body may be unread
        self.reply(status, {"error": message}, headers={"Connection": "close"})

    # ── Requests ──
    def token(self):
        try:
            c = SimpleCookie(self.headers.get("Cookie", "")).get(COOKIE)
        except CookieError:
            return None
        return c.value if c else None

    def cookie(self, value, max_age):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return f"{COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}"

    def json_body(self):
        # Requiring JSON means other sites can't post here from a plain form.
        if self.headers.get_content_type() != "application/json":
            raise BadRequest(415, "Expected JSON")
        length = self.headers.get("Content-Length", "")
        if not length.isdigit():
            raise BadRequest(411, "Length required")
        if int(length) > MAX_BODY:
            raise BadRequest(413, "Too large")
        try:
            body = json.loads(self.rfile.read(int(length)))
        except (ValueError, RecursionError):
            raise BadRequest(400, "Invalid JSON")
        if not isinstance(body, dict):
            raise BadRequest(400, "Invalid JSON")
        return body

    def route(self):
        url = urlsplit(self.path)
        try:
            if url.path.startswith("/api/"):
                self.api(self.command, url)
            elif self.command in ("GET", "HEAD"):
                self.static(unquote(url.path))
            else:
                self.fail(405, "Method not allowed")
        except BadRequest as e:
            self.fail(e.status, str(e))
        except (ConnectionError, TimeoutError):
            self.close_connection = True

    do_GET = do_HEAD = do_POST = do_PUT = route

    def api(self, method, url):
        auth, store = self.server.auth, self.server.store
        if (method, url.path) == ("POST", "/api/login"):
            password = self.json_body().get("password")
            if not isinstance(password, str) or len(password) > 1024:
                raise BadRequest(400, "Password required")
            token = auth.login(password)
            if token is False:
                return self.reply(429, {"error": "Too many attempts. Wait a minute and try again."})
            if token is None:
                return self.reply(401, {"error": "Wrong password."})
            return self.reply(200, {}, headers={"Set-Cookie": self.cookie(token, SESSION_SECONDS)})

        if not auth.valid(self.token()):
            return self.fail(401, "Sign in required")

        if (method, url.path) == ("POST", "/api/logout"):
            self.json_body()
            auth.logout(self.token())
            return self.reply(200, {}, headers={"Set-Cookie": self.cookie("", 0)})
        if url.path == "/api/data" and method == "GET":
            doc = store.get()
            if parse_qs(url.query).get("rev") == [str(doc["rev"])]:
                return self.reply(200, {"rev": doc["rev"], "unchanged": True})
            return self.reply(200, doc)
        if url.path == "/api/data" and method == "PUT":
            body = self.json_body()
            if type(body.get("rev")) is not int or not valid_data(body.get("data")):
                raise BadRequest(400, "Invalid data")
            ok, doc = store.put(body["rev"], body["data"])
            return self.reply(200, {"rev": doc["rev"]}) if ok else self.reply(409, doc)
        self.fail(404, "Not found")

    def static(self, path):
        path = "index.html" if path == "/" else path.lstrip("/")
        if "\0" in path:
            return self.fail(404, "Not found")
        file = (PUBLIC / path).resolve()
        if PUBLIC not in file.parents or file.suffix not in MIME or not file.is_file():
            return self.fail(404, "Not found")
        st = file.stat()
        headers = {"ETag": f'"{st.st_mtime_ns:x}-{st.st_size:x}"', "Cache-Control": "no-cache"}
        if self.headers.get("If-None-Match") == headers["ETag"]:
            return self.reply(304, headers=headers)
        self.reply(200, file.read_bytes(), MIME[file.suffix], headers)

    def log_message(self, fmt, *args):
        # Successful requests aren't worth the wear on an SD card.
        if len(args) > 1 and re.match(r"[45]\d\d", str(args[1])):
            super().log_message(fmt, *args)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, folder):
        self.store = Store(folder)
        self.auth = Auth(folder)
        super().__init__(address, Handler)


def main():
    ap = argparse.ArgumentParser(description="Iron Log server")
    ap.add_argument("command", nargs="?", choices=["run", "set-password"], default="run")
    ap.add_argument("--data", type=Path, default=Path(os.environ.get("IRON_LOG_DATA", "data")),
                    help="folder for your data (default: ./data)")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()
    args.data.mkdir(mode=0o700, parents=True, exist_ok=True)

    if args.command == "set-password":
        password = getpass.getpass(f"New password (at least {MIN_PASSWORD} characters): ")
        if len(password) < MIN_PASSWORD:
            sys.exit("Too short. Nothing was changed.")
        if getpass.getpass("Again: ") != password:
            sys.exit("They don't match. Nothing was changed.")
        Auth(args.data).set_password(password)
        print("Password set. If the server is running, restart it to sign out all devices.")
        return

    server = Server((args.host, args.port), args.data)
    if not server.auth.configured():
        sys.exit("No password yet. Run: python3 server.py set-password")
    print(f"Iron Log on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
