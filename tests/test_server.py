"""Run with: python3 -m unittest discover tests"""
import http.client
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server as srv

DATA = {"exercises": [], "entries": [], "nutrition": {}}


class ServerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        srv.Auth(self.dir).set_password("correct horse")
        self.start()

    def start(self):
        self.s = srv.Server(("127.0.0.1", 0), self.dir)
        self.s.RequestHandlerClass = type("Quiet", (srv.Handler,), {"log_message": lambda *a: None})
        threading.Thread(target=self.s.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.addCleanup(self.s.server_close)
        self.addCleanup(self.s.shutdown)

    def req(self, method, path, body=None, cookie=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.s.server_address[1], timeout=5)
        h = {"Content-Type": "application/json", **(headers or {})}
        if cookie:
            h["Cookie"] = cookie
        c.request(method, path, None if body is None else json.dumps(body), h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        r.json = json.loads(raw) if r.headers.get_content_type() == "application/json" and raw else None
        return r

    def login(self, **kw):
        r = self.req("POST", "/api/login", {"password": "correct horse"}, **kw)
        self.assertEqual(r.status, 200)
        return r.headers["Set-Cookie"].split(";")[0], r.headers["Set-Cookie"]

    def test_data_needs_login(self):
        self.assertEqual(self.req("GET", "/api/data").status, 401)
        self.assertEqual(self.req("PUT", "/api/data", {"rev": 0, "data": DATA}).status, 401)
        self.assertEqual(self.req("GET", "/api/data", cookie=srv.COOKIE + "=nope").status, 401)

    def test_cookie_flags(self):
        self.assertNotIn("Secure", self.login()[1])
        flags = self.login(headers={"X-Forwarded-Proto": "https"})[1]
        for f in ("Secure", "HttpOnly", "SameSite=Strict"):
            self.assertIn(f, flags)

    def test_save_conflict_and_persistence(self):
        c, _ = self.login()
        self.assertEqual(self.req("GET", "/api/data", cookie=c).json, {"rev": 0, "data": None})
        self.assertEqual(self.req("PUT", "/api/data", {"rev": 0, "data": DATA}, c).json, {"rev": 1})
        r = self.req("PUT", "/api/data", {"rev": 0, "data": DATA}, c)
        self.assertEqual((r.status, r.json), (409, {"rev": 1, "data": DATA}))
        self.assertTrue(self.req("GET", "/api/data?rev=1", cookie=c).json["unchanged"])
        self.start()   # a restart keeps the data and the session
        self.assertEqual(self.req("GET", "/api/data", cookie=c).json, {"rev": 1, "data": DATA})
        self.req("PUT", "/api/data", {"rev": 1, "data": DATA}, c)
        self.assertEqual(len(list((self.dir / "backups").glob("*.json"))), 1)

    def test_rejects_bad_input(self):
        c, _ = self.login()
        for body in ({"rev": 0, "data": None}, {"rev": True, "data": DATA}, {"data": DATA}, []):
            self.assertEqual(self.req("PUT", "/api/data", body, c).status, 400)
        self.assertEqual(self.req("PUT", "/api/data", {}, c, {"Content-Type": "text/plain"}).status, 415)

    def test_logout_and_password_change(self):
        c, _ = self.login()
        self.assertEqual(self.req("POST", "/api/logout", {}, c).status, 200)
        self.assertEqual(self.req("GET", "/api/data", cookie=c).status, 401)
        c, _ = self.login()
        srv.Auth(self.dir).set_password("another password")
        self.start()
        self.assertEqual(self.req("GET", "/api/data", cookie=c).status, 401)

    def test_login_pause(self):
        for _ in range(srv.MAX_FAILURES):
            self.assertEqual(self.req("POST", "/api/login", {"password": "x"}).status, 401)
        self.assertEqual(self.req("POST", "/api/login", {"password": "correct horse"}).status, 429)

    def test_static(self):
        r = self.req("GET", "/")
        self.assertEqual(r.status, 200)
        self.assertEqual(self.req("GET", "/", headers={"If-None-Match": r.headers["ETag"]}).status, 304)
        for p in ("/../server.py", "/%2e%2e/server.py", "//etc/passwd", "/lib", "/%00", "/nope"):
            self.assertEqual(self.req("GET", p).status, 404, p)


if __name__ == "__main__":
    unittest.main()
