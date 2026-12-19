# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""執行：python3 -m unittest discover -s server/tests -v"""

import http.client
import json
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from app import Server  # noqa: E402
from store import Store, summarize  # noqa: E402


def sample_state(occ=None, **kw):
    s = {"depotCfg": {"id": "main"}, "schedule": [], "occ": occ or {}, "washing": False, "washRes": None, "routes": []}
    s.update(kw)
    return s


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.srv = Server(("127.0.0.1", 0), os.path.join(self.tmp.name, "t.sqlite"), quiet=True)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    def req(self, method, path, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        data = json.dumps(body).encode() if body is not None else None
        c.request(method, path, body=data, headers={"Content-Type": "application/json"} if data else {})
        r = c.getresponse()
        raw = r.read()
        c.close()
        ctype = r.getheader("Content-Type", "")
        return r.status, (json.loads(raw) if "json" in ctype else raw)

    def test_state_roundtrip_and_conflict(self):
        st, body = self.req("GET", "/api/state")
        self.assertEqual((st, body["version"], body["state"]), (200, 0, None))

        st, body = self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A1": "301"}, now=300), "client": "a"})
        self.assertEqual((st, body["version"]), (200, 1))

        st, body = self.req("GET", "/api/state")
        self.assertEqual(body["state"]["occ"], {"A1": "301"})
        self.assertNotIn("now", body["state"])  # 現在時間不同步

        # 另一人根據舊版修改 → 409，拿到最新狀態
        st, body = self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A2": "302"}), "client": "b"})
        self.assertEqual(st, 409)
        self.assertEqual((body["version"], body["state"]["occ"]), (1, {"A1": "301"}))

    def test_bad_requests(self):
        self.assertEqual(self.req("PUT", "/api/state", {"state": {}})[0], 400)
        self.assertEqual(self.req("PUT", "/api/state", {"baseVersion": 0, "state": {"occ": 1}})[0], 400)
        self.assertEqual(self.req("GET", "/api/nothing")[0], 404)

    def test_audit(self):
        self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A1": "301"}), "client": "a"})
        self.req("PUT", "/api/state", {"baseVersion": 1, "state": sample_state({"B1-02": "301", "A2": "302"}), "client": "a"})
        st, body = self.req("GET", "/api/audit?limit=10")
        self.assertEqual(st, 200)
        self.assertEqual(body["items"][0]["summary"], "301 A1 → B1-02；302 停入 A2")
        self.assertEqual(body["items"][1]["summary"], "建立場站資料")

    def test_static_whitelist(self):
        st, body = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn("場站停車調度".encode(), body)
        self.assertEqual(self.req("GET", "/js/engine.js")[0], 200)
        for path in ["/server/app.py", "/.git/config", "/js/../server/app.py", "/LICENSE", "/data/parking.sqlite"]:
            self.assertEqual(self.req("GET", path)[0], 404, path)

    def test_events_broadcast(self):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.request("GET", "/api/events")
        r = c.getresponse()
        self.assertEqual(r.getheader("Content-Type").split(";")[0], "text/event-stream")
        hello = r.fp.readline() + r.fp.readline()
        self.assertIn(b"event: hello", hello)
        r.fp.readline()  # 空行

        threading.Timer(0.2, lambda: self.req(
            "PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A1": "301"}), "client": "x"})).start()
        event = r.fp.readline()
        data = json.loads(r.fp.readline().decode()[len("data: "):])
        self.assertEqual(event.strip(), b"event: state")
        self.assertEqual((data["version"], data["client"], data["summary"]), (1, "x", "建立場站資料"))
        c.close()


class StoreTest(unittest.TestCase):
    def test_summarize(self):
        old = sample_state({"A1": "301", "B1-01": "302"})
        new = sample_state({"A1": "301", "C1": "303"}, washing=True)
        self.assertEqual(summarize(old, new), "302 出場（B1-01）；303 停入 C1；開始洗車")

    def test_backup(self):
        with tempfile.TemporaryDirectory() as d:
            s = Store(os.path.join(d, "a.sqlite"))
            s.put(0, sample_state({"A1": "301"}))
            s.backup(os.path.join(d, "b.sqlite"))
            s.close()
            b = Store(os.path.join(d, "b.sqlite"))
            self.assertEqual(b.get()[1]["occ"], {"A1": "301"})
            b.close()


if __name__ == "__main__":
    unittest.main()
