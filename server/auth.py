# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""帳號、密碼雜湊、登入 session、權限。只用標準函式庫。"""

import hashlib
import hmac
import re
import secrets
import threading
import time

ROLES = {
    "admin": "管理者",
    "dispatcher": "調度員",
    "yard": "場站人員",
}
SESSION_TTL = 12 * 3600          # 12 小時沒有操作就登出
MAX_FAILS = 5                    # 連續輸錯幾次鎖定
LOCK_SECONDS = 10 * 60
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{2,32}$")
MIN_PASSWORD = 8

# scrypt 參數：約 16 MB 記憶體
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 14, 8, 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    username   TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name       TEXT NOT NULL,
    role       TEXT NOT NULL,
    pw_hash    TEXT NOT NULL,
    disabled   INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    expires_at REAL NOT NULL
);
"""


class AuthError(Exception):
    pass


def hash_password(password):
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=32)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${dk.hex()}"


def verify_password(password, stored):
    try:
        algo, n, r, p, salt, dk = stored.split("$")
        if algo != "scrypt":
            return False
        test = hashlib.scrypt(password.encode("utf-8"), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p), dklen=len(dk) // 2)
        return hmac.compare_digest(test.hex(), dk)
    except (ValueError, TypeError):
        return False


def _token_hash(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _row_to_user(row):
    if not row:
        return None
    return {"id": row[0], "username": row[1], "name": row[2], "role": row[3], "disabled": bool(row[4])}


class Auth:
    """與 Store 共用同一個 SQLite 連線與鎖。"""

    def __init__(self, store):
        self.db = store.db
        self.lock = store.lock
        with self.lock:
            self.db.executescript(SCHEMA)
            self.db.commit()
        self.fail_lock = threading.Lock()
        self.fails = {}  # username -> [次數, 最後失敗時間]
        self._dummy = hash_password(secrets.token_hex(8))  # 帳號不存在時也做一次雜湊，避免從時間差猜帳號

    # ---------- 帳號 ----------
    def count_users(self):
        with self.lock:
            return self.db.execute("SELECT COUNT(*) FROM users").fetchone()[0]

    def list_users(self):
        with self.lock:
            rows = self.db.execute("SELECT id, username, name, role, disabled FROM users ORDER BY id").fetchall()
        return [_row_to_user(r) for r in rows]

    def get_user(self, user_id):
        with self.lock:
            row = self.db.execute("SELECT id, username, name, role, disabled FROM users WHERE id = ?", (user_id,)).fetchone()
        return _row_to_user(row)

    def create_user(self, username, name, role, password):
        username = (username or "").strip()
        if not USERNAME_RE.match(username):
            raise AuthError("帳號只能用英數字和 _ . -，長度 2～32")
        if role not in ROLES:
            raise AuthError("角色不正確")
        check_password(password)
        name = (name or "").strip() or username
        with self.lock:
            if self.db.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                raise AuthError("帳號已存在")
            cur = self.db.execute(
                "INSERT INTO users (username, name, role, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                (username, name[:40], role, hash_password(password), time.time()),
            )
            self.db.commit()
            uid = cur.lastrowid
        return self.get_user(uid)

    def update_user(self, user_id, name=None, role=None, password=None, disabled=None):
        user = self.get_user(user_id)
        if not user:
            raise AuthError("找不到帳號")
        if role is not None and role not in ROLES:
            raise AuthError("角色不正確")
        if password is not None:
            check_password(password)  # 先檢查，避免改到一半才失敗
        losing_admin = user["role"] == "admin" and not user["disabled"] and (
            (role is not None and role != "admin") or disabled is True
        )
        with self.lock:
            if losing_admin:
                n = self.db.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0").fetchone()[0]
                if n <= 1:
                    raise AuthError("至少要保留一位可用的管理者")
            if name is not None:
                self.db.execute("UPDATE users SET name = ? WHERE id = ?", ((name.strip() or user["username"])[:40], user_id))
            if role is not None:
                self.db.execute("UPDATE users SET role = ? WHERE id = ?", (role, user_id))
            if password is not None:
                self.db.execute("UPDATE users SET pw_hash = ? WHERE id = ?", (hash_password(password), user_id))
                self.db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))  # 改密碼後其他登入失效
            if disabled is not None:
                self.db.execute("UPDATE users SET disabled = ? WHERE id = ?", (1 if disabled else 0, user_id))
                if disabled:
                    self.db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            self.db.commit()
        return self.get_user(user_id)

    # ---------- 登入 ----------
    def login(self, username, password):
        """成功回傳 (token, user)；失敗丟出 AuthError。"""
        key = (username or "").strip().lower()
        now = time.time()
        with self.fail_lock:
            n, last = self.fails.get(key, (0, 0))
            if n >= MAX_FAILS and now - last < LOCK_SECONDS:
                wait = int((LOCK_SECONDS - (now - last)) / 60) + 1
                raise AuthError(f"密碼錯誤次數過多，請 {wait} 分鐘後再試")
        with self.lock:
            row = self.db.execute(
                "SELECT id, username, name, role, disabled, pw_hash FROM users WHERE username = ?", (key,)
            ).fetchone()
        ok = verify_password(password or "", row[5] if row else self._dummy)
        if not row or not ok or row[4]:
            with self.fail_lock:
                n, last = self.fails.get(key, (0, 0))
                if now - last >= LOCK_SECONDS:
                    n = 0
                self.fails[key] = (n + 1, now)
            raise AuthError("帳號或密碼錯誤" if not (row and ok) else "帳號已停用")
        with self.fail_lock:
            self.fails.pop(key, None)
        token = secrets.token_urlsafe(32)
        with self.lock:
            self.db.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
            self.db.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
                (_token_hash(token), row[0], now + SESSION_TTL),
            )
            self.db.commit()
        return token, _row_to_user(row)

    def session_user(self, token):
        """有效的 session 回傳使用者，並延長期限；否則回傳 None。"""
        if not token:
            return None
        th, now = _token_hash(token), time.time()
        with self.lock:
            row = self.db.execute(
                "SELECT u.id, u.username, u.name, u.role, u.disabled, s.expires_at FROM sessions s "
                "JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?", (th,)
            ).fetchone()
            if not row or row[5] < now or row[4]:
                return None
            if row[5] - now < SESSION_TTL - 300:  # 最多每 5 分鐘更新一次期限
                self.db.execute("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", (now + SESSION_TTL, th))
                self.db.commit()
        return _row_to_user(row)

    def logout(self, token):
        if not token:
            return
        with self.lock:
            self.db.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))
            self.db.commit()


def check_password(password):
    if not isinstance(password, str) or len(password) < MIN_PASSWORD:
        raise AuthError(f"密碼至少 {MIN_PASSWORD} 個字元")


def yard_allowed(old, new):
    """場站人員只能改停車位置（occ）與洗車狀態（washing）。"""
    if old is None:
        return False
    keys = (set(old) | set(new)) - {"occ", "washing", "now"}
    return all(_same(old.get(k), new.get(k)) for k in keys)


def _same(a, b):
    """新版前端會補上空的欄位（例如 vehicles: {}），和舊資料沒有這個欄位視為相同。"""
    empty = (None, {}, [])
    return a == b or (a in empty and b in empty)
