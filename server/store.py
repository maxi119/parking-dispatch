# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""SQLite 儲存：場站狀態（含版本號）與操作紀錄。只用標準函式庫。"""

import json
import sqlite3
import threading
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS state (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    version    INTEGER NOT NULL,
    body       TEXT,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    ts      REAL NOT NULL,
    version INTEGER NOT NULL,
    client  TEXT,
    summary TEXT NOT NULL,
    username TEXT
);
"""


class Conflict(Exception):
    """送來的 baseVersion 不是最新版。"""

    def __init__(self, version, state):
        super().__init__("version conflict")
        self.version = version
        self.state = state


class Store:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        cols = [r[1] for r in self.db.execute("PRAGMA table_info(audit)")]
        if "username" not in cols:  # M1 建立的資料庫
            self.db.execute("ALTER TABLE audit ADD COLUMN username TEXT")
        if self.db.execute("SELECT 1 FROM state WHERE id = 1").fetchone() is None:
            self.db.execute("INSERT INTO state (id, version, body, updated_at) VALUES (1, 0, NULL, ?)", (time.time(),))
        self.db.commit()

    def get(self):
        with self.lock:
            version, body = self.db.execute("SELECT version, body FROM state WHERE id = 1").fetchone()
        return version, (json.loads(body) if body else None)

    def put(self, base_version, state, client="", username="", check=None):
        """版本相符才寫入；回傳 (新版本, 操作摘要)。不相符丟出 Conflict。
        check(old, new)：寫入前的權限檢查，在同一把鎖內執行，可丟出例外拒絕寫入。"""
        with self.lock:
            version, body = self.db.execute("SELECT version, body FROM state WHERE id = 1").fetchone()
            old = json.loads(body) if body else None
            if base_version != version:
                raise Conflict(version, old)
            if check:
                check(old, state)
            new_version = version + 1
            summary = summarize(old, state)
            now = time.time()
            self.db.execute(
                "UPDATE state SET version = ?, body = ?, updated_at = ? WHERE id = 1",
                (new_version, json.dumps(state, ensure_ascii=False), now),
            )
            self.db.execute(
                "INSERT INTO audit (ts, version, client, summary, username) VALUES (?, ?, ?, ?, ?)",
                (now, new_version, client[:64], summary, username),
            )
            self.db.commit()
        return new_version, summary

    def audit(self, limit=50):
        limit = max(1, min(int(limit), 500))
        with self.lock:
            rows = self.db.execute(
                "SELECT ts, version, client, summary, username FROM audit ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [{"ts": r[0], "version": r[1], "client": r[2], "summary": r[3], "username": r[4]} for r in rows]

    def backup(self, dest_path):
        """線上備份到另一個檔案（不影響使用中的服務）。"""
        with self.lock:
            dest = sqlite3.connect(dest_path)
            try:
                self.db.backup(dest)
            finally:
                dest.close()

    def close(self):
        self.db.close()


def summarize(old, new):
    """比對新舊狀態，產生人看得懂的操作摘要。"""
    if old is None:
        return "建立場站資料"
    parts = []
    o_occ = {v: k for k, v in (old.get("occ") or {}).items() if v}
    n_occ = {v: k for k, v in (new.get("occ") or {}).items() if v}
    for plate in sorted(set(o_occ) | set(n_occ)):
        a, b = o_occ.get(plate), n_occ.get(plate)
        if a == b:
            continue
        if a is None:
            parts.append(f"{plate} 停入 {b}")
        elif b is None:
            parts.append(f"{plate} 出場（{a}）")
        else:
            parts.append(f"{plate} {a} → {b}")
    if len(parts) > 6:
        parts = parts[:6] + [f"等共 {len(parts)} 筆車位變動"]
    if bool(old.get("washing")) != bool(new.get("washing")):
        parts.append("開始洗車" if new.get("washing") else "洗車結束")
    if old.get("washRes") != new.get("washRes"):
        parts.append("修改預約洗車")
    ov, nv = old.get("vehicles") or {}, new.get("vehicles") or {}
    status_name = {"off": "停駛", "repair": "場內維修", "shop": "送廠"}
    for plate in sorted(set(ov) | set(nv)):
        o, n = (ov.get(plate) or {}).get("status"), (nv.get(plate) or {}).get("status")
        if o != n:
            parts.append(f"{plate} {status_name.get(n, n)}" if n else f"{plate} 恢復正常")
    if old.get("schedule") != new.get("schedule"):
        parts.append(f"更新時刻表（{len(new.get('schedule') or [])} 班次）")
    if old.get("routes") != new.get("routes"):
        parts.append("修改路線")
    if old.get("depotCfg") != new.get("depotCfg"):
        parts.append("修改場站設定")
    if old.get("plan") != new.get("plan"):
        plan = new.get("plan")
        parts.append(f"產生回場車位表（{len(plan.get('rows') or [])} 次回場）" if plan else "清除回場車位表")
    return "；".join(parts) or "其他修改"
