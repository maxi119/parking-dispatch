# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""場站停車調度：多人同步伺服器（只用 Python 標準函式庫）。

    python3 server/app.py                 # http://127.0.0.1:8000
    python3 server/app.py --host 0.0.0.0 --port 8000 --db data/parking.sqlite

對外請經過 nginx 等反向代理提供 HTTPS，見 server/README.md。
"""

import argparse
import json
import mimetypes
import os
import queue
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from store import Conflict, Store  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent  # 專案根目錄（網頁檔案）
STATIC_FILES = {"index.html"}
STATIC_DIRS = {"js", "css", "docs"}
MAX_BODY = 4 * 1024 * 1024
HEARTBEAT = 20  # 秒

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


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
    server_version = "ParkingDispatch/0.2"
    protocol_version = "HTTP/1.1"

    # ---------- 共用 ----------
    def log_message(self, fmt, *args):
        if not self.server.quiet:
            super().log_message(fmt, *args)

    def send_json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            raise ValueError("請求內容大小不符")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    # ---------- 路由 ----------
    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/api/health":
            return self.send_json(200, {"ok": True, "clients": self.server.hub.count()})
        if url.path == "/api/state":
            version, state = self.server.store.get()
            return self.send_json(200, {"version": version, "state": state})
        if url.path == "/api/audit":
            limit = parse_qs(url.query).get("limit", ["50"])[0]
            try:
                return self.send_json(200, {"items": self.server.store.audit(int(limit))})
            except ValueError:
                return self.send_json(400, {"error": "limit 必須是數字"})
        if url.path == "/api/events":
            return self.events()
        if url.path.startswith("/api/"):
            return self.send_json(404, {"error": "沒有這個 API"})
        return self.static(url.path)

    def do_PUT(self):
        url = urlparse(self.path)
        if url.path != "/api/state":
            return self.send_json(404, {"error": "沒有這個 API"})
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
        try:
            version, summary = self.server.store.put(base, state, client)
        except Conflict as c:
            return self.send_json(409, {"version": c.version, "state": c.state})
        self.server.hub.publish("state", {"version": version, "client": client, "summary": summary})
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
        self.end_headers()
        self.wfile.write(body)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, db_path, quiet=False):
        super().__init__(addr, Handler)
        self.store = Store(db_path)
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
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
