# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""場站停車調度：多人同步伺服器（只用 Python 標準函式庫）。

    python3 server/manage.py adduser admin --role admin   # 第一次：建立管理者
    python3 server/app.py                                 # http://127.0.0.1:8000
    python3 server/app.py --host 127.0.0.1 --port 8000 --db data/parking.sqlite

對外請經過 nginx 等反向代理提供 HTTPS，見 server/README.md。
"""

import argparse
import json
import mimetypes
import os
import queue
import sys
import threading
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from auth import ROLES, SESSION_TTL, Auth, AuthError, yard_allowed  # noqa: E402
from store import Conflict, Store  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent  # 專案根目錄（網頁檔案）
STATIC_FILES = {"index.html", "login.html", "users.html", "help.html"}
STATIC_DIRS = {"js", "css", "docs"}
MAX_BODY = 4 * 1024 * 1024
HEARTBEAT = 20  # 秒
COOKIE = "pd_session"
PUBLIC_API = {"/api/health", "/api/login", "/api/logout"}

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


class Forbidden(Exception):
    pass


class Hub:
    """SSE 訂閱者：每個連線一個佇列，有更新時廣播。"""

    def __init__(self):
        self.lock = threading.Lock()
        self.subs = set()

    def subscribe(self):
        q = queue.Queue(maxsize=100)
        with self.lock:
            self.subs.add(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            self.subs.discard(q)

    def publish(self, event, data):
        with self.lock:
            subs = list(self.subs)
        for q in subs:
            try:
                q.put_nowait((event, data))
            except queue.Full:
                pass

    def count(self):
        with self.lock:
            return len(self.subs)


class Handler(BaseHTTPRequestHandler):
    server_version = "ParkingDispatch/0.3"
    protocol_version = "HTTP/1.1"

    # ---------- 共用 ----------
    def log_message(self, fmt, *args):
        if not self.server.quiet:
            super().log_message(fmt, *args)

    def send_json(self, status, obj, cookie=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def load_body(self):
        """一律先把請求內容讀完：提早回應（401、404 等）時若留在連線上，
        瀏覽器重用同一條連線的下一個請求會被讀錯。"""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if length < 0 or length > MAX_BODY:
            self.close_connection = True
            self.send_json(413, {"error": "請求內容大小不符"})
            return False
        self._body = self.rfile.read(length) if length else b""
        return True

    def read_json(self):
        if not self._body:
            raise ValueError("請求內容是空的")
        data = json.loads(self._body.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("請求內容必須是物件")
        return data

    def token(self):
        c = SimpleCookie()
        try:
            c.load(self.headers.get("Cookie") or "")
        except Exception:  # 格式錯誤的 cookie 當作沒登入
            return None
        m = c.get(COOKIE)
        return m.value if m else None

    def is_https(self):
        return (self.headers.get("X-Forwarded-Proto") or "").lower() == "https"

    def session_cookie(self, token, max_age):
        secure = "; Secure" if self.is_https() else ""
        return f"{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"

    def same_origin(self):
        """修改資料的請求必須來自同一個網站（防跨站請求偽造）。"""
        origin = self.headers.get("Origin")
        if not origin:
            return True  # 非瀏覽器工具或同站的舊瀏覽器
        return urlparse(origin).netloc == (self.headers.get("Host") or "")

    def user_or_401(self, roles=None):
        user = self.server.auth.session_user(self.token())
        if not user:
            self.send_json(401, {"error": "請先登入"})
            return None
        if roles and user["role"] not in roles:
            self.send_json(403, {"error": "沒有權限"})
            return None
        return user

    # ---------- 路由 ----------
    def do_GET(self):
        url = urlparse(self.path)
        p = url.path
        if p == "/api/health":
            return self.send_json(200, {"ok": True, "clients": self.server.hub.count(), "needsSetup": self.server.auth.count_users() == 0})
        if not p.startswith("/api/"):
            return self.static(p)
        user = self.user_or_401()
        if not user:
            return
        if p == "/api/me":
            return self.send_json(200, {"user": user, "roleName": ROLES[user["role"]], "roles": ROLES})
        if p == "/api/state":
            version, state = self.server.store.get()
            return self.send_json(200, {"version": version, "state": state})
        if p == "/api/events":
            return self.events()
        if p == "/api/audit":
            try:
                limit = int(parse_qs(url.query).get("limit", ["50"])[0])
            except ValueError:
                return self.send_json(400, {"error": "limit 必須是數字"})
            return self.send_json(200, {"items": self.server.store.audit(limit)})
        if p == "/api/users":
            if user["role"] != "admin":
                return self.send_json(403, {"error": "只有管理者可以管理帳號"})
            return self.send_json(200, {"items": self.server.auth.list_users(), "roles": ROLES})
        return self.send_json(404, {"error": "沒有這個 API"})

    def do_POST(self):
        p = urlparse(self.path).path
        if not self.load_body():
            return
        if not self.same_origin():
            return self.send_json(403, {"error": "來源不符"})
        if p == "/api/login":
            try:
                data = self.read_json()
                token, user = self.server.auth.login(str(data.get("username", "")), str(data.get("password", "")))
            except (ValueError, json.JSONDecodeError) as e:
                return self.send_json(400, {"error": f"格式錯誤：{e}"})
            except AuthError as e:
                return self.send_json(401, {"error": str(e)})
            return self.send_json(200, {"user": user}, cookie=self.session_cookie(token, SESSION_TTL))
        if p == "/api/logout":
            self.server.auth.logout(self.token())
            return self.send_json(200, {"ok": True}, cookie=self.session_cookie("", 0))
        if p == "/api/users":
            if not self.user_or_401({"admin"}):
                return
            try:
                d = self.read_json()
                u = self.server.auth.create_user(d.get("username"), d.get("name"), d.get("role"), d.get("password"))
            except (ValueError, json.JSONDecodeError) as e:
                return self.send_json(400, {"error": f"格式錯誤：{e}"})
            except AuthError as e:
                return self.send_json(400, {"error": str(e)})
            return self.send_json(200, {"user": u})
        return self.send_json(404, {"error": "沒有這個 API"})

    def do_PATCH(self):
        p = urlparse(self.path).path
        if not self.load_body():
            return
        if not self.same_origin():
            return self.send_json(403, {"error": "來源不符"})
        if not p.startswith("/api/users/"):
            return self.send_json(404, {"error": "沒有這個 API"})
        if not self.user_or_401({"admin"}):
            return
        try:
            uid = int(p.rsplit("/", 1)[1])
            d = self.read_json()
            u = self.server.auth.update_user(
                uid, name=d.get("name"), role=d.get("role"), password=d.get("password"),
                disabled=d.get("disabled") if isinstance(d.get("disabled"), bool) else None,
            )
        except (ValueError, json.JSONDecodeError) as e:
            return self.send_json(400, {"error": f"格式錯誤：{e}"})
        except AuthError as e:
            return self.send_json(400, {"error": str(e)})
        return self.send_json(200, {"user": u})

    def do_PUT(self):
        p = urlparse(self.path).path
        if not self.load_body():
            return
        if not self.same_origin():
            return self.send_json(403, {"error": "來源不符"})
        if p != "/api/state":
            return self.send_json(404, {"error": "沒有這個 API"})
        user = self.user_or_401()
        if not user:
            return
        try:
            data = self.read_json()
            base = int(data["baseVersion"])
            state = data["state"]
            if not isinstance(state, dict) or not isinstance(state.get("occ"), dict):
                raise ValueError("state 格式不正確")
            state.pop("now", None)  # 各人的「現在時間」不同步
            client = str(data.get("client") or "")
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as e:
            return self.send_json(400, {"error": f"格式錯誤：{e}"})

        def check(old, new):
            if user["role"] == "yard" and not yard_allowed(old, new):
                raise Forbidden("場站人員只能回報停車位置與洗車狀態")

        try:
            version, summary = self.server.store.put(base, state, client, user["username"], check)
        except Conflict as c:
            return self.send_json(409, {"version": c.version, "state": c.state})
        except Forbidden as e:
            return self.send_json(403, {"error": str(e)})
        self.server.hub.publish("state", {"version": version, "client": client, "summary": summary, "by": user["name"]})
        return self.send_json(200, {"version": version, "summary": summary})

    # ---------- SSE ----------
    def events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")  # nginx 不要緩衝
        self.end_headers()
        self.close_connection = True
        q = self.server.hub.subscribe()
        try:
            version, _ = self.server.store.get()
            self.sse("hello", {"version": version})
            while not self.server.stopping.is_set():
                try:
                    event, data = q.get(timeout=HEARTBEAT)
                    self.sse(event, data)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            self.server.hub.unsubscribe(q)

    def sse(self, event, data):
        msg = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
        self.wfile.write(msg.encode("utf-8"))
        self.wfile.flush()

    # ---------- 靜態檔案（白名單） ----------
    def static(self, path):
        rel = path.lstrip("/") or "index.html"
        target = (ROOT / rel).resolve()
        try:
            parts = target.relative_to(ROOT).parts  # 以解析後的實際路徑判斷，擋掉 ../ 跳脫
        except ValueError:
            parts = ()
        allowed = (len(parts) == 1 and parts[0] in STATIC_FILES) or (len(parts) > 1 and parts[0] in STATIC_DIRS)
        if not allowed or not target.is_file():
            return self.send_json(404, {"error": "找不到檔案"})
        body = target.read_bytes()
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, db_path, quiet=False):
        super().__init__(addr, Handler)
        self.store = Store(db_path)
        self.auth = Auth(self.store)
        self.hub = Hub()
        self.quiet = quiet
        self.stopping = threading.Event()

    def server_close(self):
        self.stopping.set()
        super().server_close()
        self.store.close()


def main(argv=None):
    p = argparse.ArgumentParser(description="場站停車調度：多人同步伺服器")
    p.add_argument("--host", default="127.0.0.1", help="預設只聽本機；對外請用反向代理")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--db", default=str(ROOT / "data" / "parking.sqlite"))
    p.add_argument("--quiet", action="store_true", help="不印每個請求")
    args = p.parse_args(argv)
    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    srv = Server((args.host, args.port), args.db, quiet=args.quiet)
    print(f"場站停車調度伺服器：http://{args.host}:{srv.server_address[1]}/  資料庫：{args.db}", flush=True)
    if srv.auth.count_users() == 0:
        print("⚠ 尚未建立任何帳號，請執行：python3 server/manage.py adduser admin --role admin", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
