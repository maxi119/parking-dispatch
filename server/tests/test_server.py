# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""執行：python3 -m unittest discover -s server/tests -v"""

import http.client
import json
import os
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import auth as auth_mod  # noqa: E402
from app import Server  # noqa: E402
from auth import Auth, AuthError, hash_password, verify_password, yard_allowed  # noqa: E402
from store import Store, summarize  # noqa: E402

PW = "secret-pass-1"


def sample_state(occ=None, **kw):
    s = {"depotCfg": {"id": "main"}, "schedule": [], "occ": occ or {}, "washing": False, "washRes": None, "routes": []}
    s.update(kw)
    return s


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.srv = Server(("127.0.0.1", 0), os.path.join(self.tmp.name, "t.sqlite"), quiet=True)
        for name, role in [("boss", "admin"), ("disp", "dispatcher"), ("yard1", "yard")]:
            self.srv.auth.create_user(name, name.upper(), role, PW)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    def req(self, method, path, body=None, cookie=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        data = json.dumps(body).encode() if body is not None else None
        h = dict(headers or {})
        if data:
            h["Content-Type"] = "application/json"
        if cookie:
            h["Cookie"] = cookie
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        ctype = r.getheader("Content-Type", "")
        self.last_cookie = r.getheader("Set-Cookie")
        return r.status, (json.loads(raw) if "json" in ctype else raw)

    def login(self, user, pw=PW):
        st, body = self.req("POST", "/api/login", {"username": user, "password": pw})
        self.assertEqual(st, 200, body)
        return self.last_cookie.split(";")[0]

    # ---------- 登入 ----------
    def test_requires_login(self):
        for m, p in [("GET", "/api/state"), ("GET", "/api/events"), ("GET", "/api/audit"), ("GET", "/api/me")]:
            self.assertEqual(self.req(m, p)[0], 401, p)
        self.assertEqual(self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state()})[0], 401)
        st, body = self.req("GET", "/api/health")
        self.assertEqual((st, body["needsSetup"]), (200, False))
        self.assertEqual(self.req("GET", "/login.html")[0], 200)  # 登入頁不需登入

    def test_login_cookie_and_logout(self):
        st, body = self.req("POST", "/api/login", {"username": "DISP", "password": PW})  # 帳號不分大小寫
        self.assertEqual(st, 200)
        self.assertIn("HttpOnly", self.last_cookie)
        self.assertIn("SameSite=Strict", self.last_cookie)
        self.assertNotIn("Secure", self.last_cookie)
        cookie = self.last_cookie.split(";")[0]
        st, me = self.req("GET", "/api/me", cookie=cookie)
        self.assertEqual((st, me["user"]["username"], me["roleName"]), (200, "disp", "調度員"))
        self.req("POST", "/api/logout", {}, cookie=cookie)
        self.assertEqual(self.req("GET", "/api/me", cookie=cookie)[0], 401)

    def test_keep_alive_after_early_response(self):
        """同一條連線：先送一個不讀內容就回應的請求（登出、401），下一個請求仍要正確。"""
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"Content-Type": "application/json"}
        for method, path, body in [("POST", "/api/logout", "{}"), ("PUT", "/api/state", '{"x": 1}'),
                                   ("POST", "/api/nothing", "{}")]:
            c.request(method, path, body=body, headers=h)
            c.getresponse().read()
        c.request("POST", "/api/login", body=json.dumps({"username": "disp", "password": PW}), headers=h)
        r = c.getresponse()
        r.read()
        self.assertEqual(r.status, 200)
        c.close()

    def test_secure_cookie_behind_https_proxy(self):
        self.req("POST", "/api/login", {"username": "disp", "password": PW}, headers={"X-Forwarded-Proto": "https"})
        self.assertIn("Secure", self.last_cookie)

    def test_wrong_password_and_lockout(self):
        for _ in range(auth_mod.MAX_FAILS):
            st, body = self.req("POST", "/api/login", {"username": "disp", "password": "wrong-pass"})
            self.assertEqual((st, body["error"]), (401, "帳號或密碼錯誤"))
        st, body = self.req("POST", "/api/login", {"username": "disp", "password": PW})
        self.assertEqual(st, 401)
        self.assertIn("錯誤次數過多", body["error"])
        self.assertEqual(self.req("POST", "/api/login", {"username": "nobody", "password": PW})[0], 401)

    def test_cross_site_request_rejected(self):
        cookie = self.login("disp")
        st, _ = self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state()}, cookie=cookie,
                         headers={"Origin": "https://evil.example"})
        self.assertEqual(st, 403)
        st, _ = self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state()}, cookie=cookie,
                         headers={"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertEqual(st, 200)

    # ---------- 狀態與權限 ----------
    def test_state_roundtrip_conflict_and_audit_user(self):
        cookie = self.login("disp")
        st, body = self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A1": "301"}, now=300), "client": "a"}, cookie=cookie)
        self.assertEqual((st, body["version"]), (200, 1))
        st, body = self.req("GET", "/api/state", cookie=cookie)
        self.assertEqual(body["state"]["occ"], {"A1": "301"})
        self.assertNotIn("now", body["state"])
        st, body = self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A2": "302"})}, cookie=cookie)
        self.assertEqual((st, body["version"]), (409, 1))
        st, body = self.req("GET", "/api/audit", cookie=cookie)
        self.assertEqual((body["items"][0]["username"], body["items"][0]["summary"]), ("disp", "建立場站資料"))

    def test_yard_can_only_report_positions(self):
        d, y = self.login("disp"), self.login("yard1")
        self.req("PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A1": "301"})}, cookie=d)
        st, _ = self.req("PUT", "/api/state", {"baseVersion": 1, "state": sample_state({"B1-01": "301"}, washing=True)}, cookie=y)
        self.assertEqual(st, 200)
        st, body = self.req("PUT", "/api/state", {"baseVersion": 2, "state": sample_state({"B1-01": "301"}, washing=True, schedule=[{"plate": "x"}])}, cookie=y)
        self.assertEqual(st, 403)
        self.assertIn("場站人員", body["error"])
        self.assertEqual(self.req("GET", "/api/users", cookie=y)[0], 403)

    def test_bad_requests(self):
        cookie = self.login("disp")
        self.assertEqual(self.req("PUT", "/api/state", {"state": {}}, cookie=cookie)[0], 400)
        self.assertEqual(self.req("PUT", "/api/state", {"baseVersion": 0, "state": {"occ": 1}}, cookie=cookie)[0], 400)
        self.assertEqual(self.req("GET", "/api/nothing", cookie=cookie)[0], 404)

    # ---------- 帳號管理 ----------
    def test_admin_user_management(self):
        a = self.login("boss")
        st, body = self.req("POST", "/api/users", {"username": "new1", "name": "新人", "role": "yard", "password": "short"}, cookie=a)
        self.assertEqual(st, 400)
        st, body = self.req("POST", "/api/users", {"username": "new1", "name": "新人", "role": "yard", "password": PW}, cookie=a)
        self.assertEqual(st, 200)
        uid = body["user"]["id"]
        self.assertEqual(self.req("POST", "/api/users", {"username": "NEW1", "role": "yard", "password": PW}, cookie=a)[0], 400)

        n = self.login("new1")
        st, body = self.req("PATCH", f"/api/users/{uid}", {"disabled": True}, cookie=a)
        self.assertEqual((st, body["user"]["disabled"]), (200, True))
        self.assertEqual(self.req("GET", "/api/me", cookie=n)[0], 401)  # 停用後立即登出
        self.assertEqual(self.req("POST", "/api/login", {"username": "new1", "password": PW})[0], 401)

        boss_id = next(u["id"] for u in self.req("GET", "/api/users", cookie=a)[1]["items"] if u["username"] == "boss")
        st, body = self.req("PATCH", f"/api/users/{boss_id}", {"role": "dispatcher"}, cookie=a)
        self.assertEqual(st, 400)
        self.assertIn("管理者", body["error"])

        d = self.login("disp")
        self.assertEqual(self.req("POST", "/api/users", {"username": "x2", "role": "admin", "password": PW}, cookie=d)[0], 403)

    def test_password_change_logs_out_other_sessions(self):
        a = self.login("boss")
        d = self.login("disp")
        disp_id = next(u["id"] for u in self.req("GET", "/api/users", cookie=a)[1]["items"] if u["username"] == "disp")
        self.req("PATCH", f"/api/users/{disp_id}", {"password": "another-pass-2"}, cookie=a)
        self.assertEqual(self.req("GET", "/api/me", cookie=d)[0], 401)
        self.login("disp", "another-pass-2")

    # ---------- 其他 ----------
    def test_static_whitelist(self):
        st, body = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn("場站停車調度".encode(), body)
        self.assertEqual(self.req("GET", "/js/engine.js")[0], 200)
        self.assertEqual(self.req("GET", "/help.html")[0], 200)
        for path in ["/server/app.py", "/.git/config", "/js/../server/app.py", "/LICENSE", "/data/parking.sqlite"]:
            self.assertEqual(self.req("GET", path)[0], 404, path)

    def test_events_broadcast(self):
        cookie = self.login("disp")
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.request("GET", "/api/events", headers={"Cookie": cookie})
        r = c.getresponse()
        self.assertEqual(r.getheader("Content-Type").split(";")[0], "text/event-stream")
        self.assertIn(b"event: hello", r.fp.readline() + r.fp.readline())
        r.fp.readline()
        threading.Timer(0.2, lambda: self.req(
            "PUT", "/api/state", {"baseVersion": 0, "state": sample_state({"A1": "301"}), "client": "x"}, cookie=cookie)).start()
        event = r.fp.readline()
        data = json.loads(r.fp.readline().decode()[len("data: "):])
        self.assertEqual(event.strip(), b"event: state")
        self.assertEqual((data["version"], data["client"], data["by"]), (1, "x", "DISP"))
        c.close()


class UnitTest(unittest.TestCase):
    def test_password_hash(self):
        h = hash_password(PW)
        self.assertTrue(h.startswith("scrypt$"))
        self.assertTrue(verify_password(PW, h))
        self.assertFalse(verify_password("nope-nope", h))
        self.assertFalse(verify_password(PW, "garbage"))
        self.assertNotEqual(hash_password(PW), h)  # 每次鹽不同

    def test_yard_allowed(self):
        old = sample_state({"A1": "301"})
        self.assertTrue(yard_allowed(old, sample_state({"B1-01": "301"}, washing=True)))
        self.assertFalse(yard_allowed(old, sample_state({"A1": "301"}, routes=[{"name": "x"}])))
        # 新版前端補上的空欄位，和舊資料沒有這個欄位視為相同；有內容就不行
        self.assertTrue(yard_allowed(old, dict(old, vehicles={})))
        self.assertFalse(yard_allowed(old, dict(old, vehicles={"305": {"status": "shop"}})))
        self.assertFalse(yard_allowed(None, old))

    def test_summarize(self):
        old = sample_state({"A1": "301", "B1-01": "302"})
        new = sample_state({"A1": "301", "C1": "303"}, washing=True)
        self.assertEqual(summarize(old, new), "302 出場（B1-01）；303 停入 C1；開始洗車")
        v1 = dict(new, vehicles={"305": {"status": "shop", "since": 300}})
        self.assertEqual(summarize(new, v1), "305 送廠")
        self.assertEqual(summarize(v1, new), "305 恢復正常")
        p1 = dict(new, plan={"rows": [{"plate": "301", "slot": "B1-01"}, {"plate": "301", "slot": "C1"}]})
        self.assertEqual(summarize(new, p1), "產生回場車位表（2 次回場）")
        self.assertEqual(summarize(p1, dict(p1, plan=None)), "清除回場車位表")

    def test_store_backup_and_old_db_migration(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "a.sqlite")
            s = Store(path)
            s.put(0, sample_state({"A1": "301"}), username="u")
            s.backup(os.path.join(d, "b.sqlite"))
            s.close()
            b = Store(os.path.join(d, "b.sqlite"))
            self.assertEqual(b.get()[1]["occ"], {"A1": "301"})
            b.close()

    def test_user_rules(self):
        with tempfile.TemporaryDirectory() as d:
            s = Store(os.path.join(d, "a.sqlite"))
            a = Auth(s)
            with self.assertRaises(AuthError):
                a.create_user("bad name!", "", "admin", PW)
            with self.assertRaises(AuthError):
                a.create_user("ok", "", "superuser", PW)
            u = a.create_user("ok", "", "admin", PW)
            with self.assertRaises(AuthError):
                a.update_user(u["id"], disabled=True)  # 最後一位管理者
            with self.assertRaises(AuthError):
                a.update_user(u["id"], name="改名", password="short")
            self.assertEqual(a.get_user(u["id"])["name"], "ok")  # 密碼不合格時名稱也沒被改
            s.close()


if __name__ == "__main__":
    unittest.main()
