# 多人同步伺服器：開發與部署

只用 Python 3 標準函式庫，**不需安裝任何套件**。目標版本 Python 3.10 以上。

## 開發（WSL）

```sh
cd /mnt/c/Users/User/Documents/GitHub/parking-dispatch
python3 server/manage.py adduser admin --role admin --name 系統管理者   # 第一次：建立管理者
python3 server/app.py                 # http://127.0.0.1:8000/
```

帳號管理指令：

```sh
python3 server/manage.py list                 # 列出帳號
python3 server/manage.py adduser wang --role dispatcher --name 王小明
python3 server/manage.py passwd admin         # 忘記密碼時重設（也會解除停用）
```

角色：`admin` 管理者、`dispatcher` 調度員、`yard` 場站人員。登入後管理者也可以在網頁的「帳號管理」新增與管理帳號。

Windows 的瀏覽器直接開 `http://127.0.0.1:8000/`。開兩個分頁可以測試多人同步。

| 參數 | 預設 | 說明 |
|---|---|---|
| `--host` | `127.0.0.1` | 只聽本機。對外請用反向代理，不要直接改成 `0.0.0.0` 對外開放 |
| `--port` | `8000` | |
| `--db` | `data/parking.sqlite` | 資料庫檔案，不進版本控制 |
| `--quiet` | | 不印每個請求 |

測試：

```sh
python3 -m unittest discover -s server/tests -v
node tests/engine.test.js        # 前端調度引擎（需要 Node.js，開發機才需要）
```

第一次啟動時伺服器沒有資料，第一位登入的管理者或調度員，會把自己瀏覽器裡的資料上傳成共用資料。

## 部署（Linux 主機）

以下假設程式放在 `/opt/parking-dispatch`，以 `parking` 使用者執行。

### 1. systemd 服務

`/etc/systemd/system/parking-dispatch.service`：

```ini
[Unit]
Description=Parking dispatch server
After=network.target

[Service]
User=parking
WorkingDirectory=/opt/parking-dispatch
ExecStart=/usr/bin/python3 server/app.py --host 127.0.0.1 --port 8000 --db /var/lib/parking-dispatch/parking.sqlite --quiet
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo mkdir -p /var/lib/parking-dispatch && sudo chown parking /var/lib/parking-dispatch
sudo systemctl daemon-reload
sudo systemctl enable --now parking-dispatch
```

### 2. nginx 反向代理（HTTPS）

即時同步用 Server-Sent Events，`/api/events` 必須關閉緩衝、拉長逾時：

```nginx
server {
    listen 443 ssl;
    server_name parking.example.com;           # 換成實際網域
    # ssl_certificate / ssl_certificate_key：可用 certbot 申請免費憑證

    # 伺服器用 Host 檢查請求來源、用 X-Forwarded-Proto 決定 cookie 是否加 Secure
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;

    location /api/events {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        client_max_body_size 4m;
    }
}
```

> 對外開放前請確認：已透過 HTTPS 存取、已建立管理者並停用不需要的帳號、伺服器只聽 `127.0.0.1`（由 nginx 轉發）。

### 3. 每日備份

服務執行中也可以備份。`crontab -e`（以 `parking` 使用者）：

```cron
30 2 * * * cd /opt/parking-dispatch && python3 server/backup.py --db /var/lib/parking-dispatch/parking.sqlite --dir /var/backups/parking-dispatch --keep 30
```

還原：停止服務，把備份檔複製回 `parking.sqlite`，再啟動服務。

## 檔案

| 檔案 | 內容 |
|---|---|
| `app.py` | HTTP 伺服器：狀態 API、SSE、靜態檔案（白名單） |
| `store.py` | SQLite：狀態與版本號、操作紀錄、操作摘要 |
| `auth.py` | 帳號、密碼雜湊、登入 session、權限 |
| `manage.py` | 帳號管理指令 |
| `backup.py` | 備份腳本 |
| `tests/` | 單元測試 |

API 與同步模型見 [PHASE2.md](../PHASE2.md)。

---

© 2026 maxi119 版權所有，保留一切權利。詳見 [LICENSE](../LICENSE)。
