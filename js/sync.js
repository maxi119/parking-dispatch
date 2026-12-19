/* Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。 */
/* 多人同步：網頁由 server/app.py 提供時自動啟用；直接開檔案時維持單機模式（見 PHASE2.md 第 3 節） */
(function () {
  "use strict";
  const app = window.PDApp;
  if (!app || !/^https?:$/.test(location.protocol)) return;

  const client = Math.random().toString(36).slice(2, 10);
  const badge = document.getElementById("sync-status");
  let version = null;     // 伺服器版本號
  let lastJSON = null;    // 最後一次與伺服器一致的狀態（不含「現在時間」）
  let enabled = false;
  let timer = 0, retry = 0, inflight = false, pending = false;

  const strip = (st) => {
    const o = Object.assign({}, st);
    delete o.now;
    return JSON.stringify(o);
  };

  function setBadge(on, text) {
    if (!badge) return;
    badge.hidden = false;
    badge.className = "sync-status " + (on ? "on" : "off");
    badge.textContent = on ? "● 多人同步中" : "● " + text;
  }

  window.PDSync = {
    onLocalChange(st) {
      if (!enabled || strip(st) === lastJSON) return;
      clearTimeout(timer);
      timer = setTimeout(push, 250);
    },
  };

  async function push() {
    if (inflight) { pending = true; return; }
    const j = strip(app.getState());
    if (j === lastJSON) return;
    inflight = true;
    clearTimeout(retry);
    try {
      const r = await fetch("/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseVersion: version, state: JSON.parse(j), client }),
      });
      const body = await r.json();
      if (r.ok) {
        version = body.version;
        lastJSON = j;
        setBadge(true);
      } else if (r.status === 409) {
        adopt(body.version, body.state);
        app.toast("其他人剛更新了資料，已載入最新狀態，請再操作一次");
      } else {
        setBadge(false, "同步失敗");
        app.toast("同步失敗：" + (body.error || r.status));
      }
    } catch (e) {
      setBadge(false, "離線，變更暫存在本機");
      retry = setTimeout(push, 5000);
    } finally {
      inflight = false;
      if (pending) { pending = false; push(); }
    }
  }

  function adopt(v, st) {
    version = v;
    if (!st) return;
    lastJSON = strip(st);
    app.applyRemote(st);
  }

  async function refresh() {
    const r = await fetch("/api/state", { cache: "no-store" });
    const b = await r.json();
    if (b.version === version) return false;
    if (b.state) adopt(b.version, b.state);
    else version = b.version;
    return true;
  }

  function connect() {
    const es = new EventSource("/api/events");
    es.addEventListener("hello", (e) => {
      setBadge(true);
      if (JSON.parse(e.data).version !== version) refresh(); // 斷線重連後補上錯過的更新
    });
    es.addEventListener("state", (e) => {
      const d = JSON.parse(e.data);
      if (d.client === client || d.version <= version) return;
      refresh().then((changed) => { if (changed) app.toast("其他人更新：" + d.summary); });
    });
    es.onerror = () => setBadge(false, "連線中斷，重新連線中…");
  }

  async function init() {
    try {
      const h = await fetch("/api/health", { cache: "no-store" });
      if (!h.ok || !(await h.json()).ok) return; // 不是我們的伺服器：維持單機模式
    } catch (e) {
      return;
    }
    const r = await fetch("/api/state", { cache: "no-store" });
    const b = await r.json();
    enabled = true;
    if (b.state) {
      adopt(b.version, b.state);
    } else {
      version = b.version; // 伺服器還沒有資料：用這台電腦的資料建立
      await push();
      app.toast("伺服器還沒有資料，已用這台電腦的資料建立共用資料");
    }
    connect();
  }

  init();
})();
