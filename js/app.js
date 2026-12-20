/* Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。 */
/* 畫面與操作 */
(function () {
  "use strict";
  const PD = window.PD;
  const $ = (s) => document.querySelector(s);
  const KEY = "pd.current";
  const SAVES = "pd.saves";
  const NS = "http://www.w3.org/2000/svg";

  const COLOR = {
    text: "#111827", muted: "#64748b",
    empty: "#f1f5f9", emptyS: "#cbd5e1",
    staging: "#f5f3ff", stagingS: "#a78bfa",
    wash: "#eff6ff", washS: "#93c5fd", washing: "#bfdbfe",
    ok: "#dcfce7", okS: "#16a34a",
    slow: "#fef3c7", slowS: "#d97706",
    bad: "#fee2e2", badS: "#dc2626",
    sel: "#0ea5e9",
  };

  let S; // 存檔的狀態
  let depot;
  const ui = { tab: "arrive", selected: null, moveMode: false, suggestion: null, hoverSlot: null, arrPlate: "", arrTime: null };
  let undoStack = [];
  let sim = null;
  let replay = null; // { idx, entry, after }：after = 顯示事件「之後」的狀態（出車的車已離開）
  let anim = null;   // 動畫中的車：{ hideSlot, path, plate, lv, p }
  const play = { on: false, speed: 2, raf: 0, timer: 0 };

  /* ---------- 狀態 ---------- */
  function freshState() {
    const st = {
      depotCfg: PD.clone(PD.DEFAULT_DEPOT),
      schedule: PD.demoSchedule(7),
      occ: {}, now: PD.t2m("04:30"), washing: false, washRes: null,
      routes: PD.clone(PD.DEFAULT_ROUTES),
      vehicles: {},
    };
    depot = PD.buildDepot(st.depotCfg);
    const plates = PD.platesOf(st.schedule);
    st.occ = PD.rearrange(depot, plates, PD.depMapAt(st.schedule, plates, st.now), {}).occ;
    st.demo = true; // 範例資料：時間停在清晨，手動時間
    localStorage.setItem("pd.clock", "manual");
    return st;
  }
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        S = JSON.parse(raw);
        upgradeDepot(S);
        depot = PD.buildDepot(S.depotCfg);
        return;
      }
    } catch (e) { console.warn(e); }
    S = freshState();
  }
  /* 總站的預設配置更新時，舊存檔換成新配置（車位編號不變，停車狀態保留） */
  function upgradeDepot(st) {
    if (!st.routes) st.routes = PD.clone(PD.DEFAULT_ROUTES);
    if (!st.vehicles) st.vehicles = {};
    const cfg = st.depotCfg, def = PD.DEFAULT_DEPOT;
    if (cfg && cfg.id === def.id && (cfg.version || 1) < def.version) {
      st.depotCfg = PD.clone(def);
      return true;
    }
    return false;
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { console.warn(e); }
    if (window.PDSync) window.PDSync.onLocalChange(S);
  }
  function pushUndo() {
    undoStack.push(JSON.stringify({ occ: S.occ, now: S.now, washing: S.washing, schedule: S.schedule, vehicles: S.vehicles, plan: S.plan || null, depotCfg: S.depotCfg }));
    if (undoStack.length > 30) undoStack.shift();
  }
  function invalidate() { stopPlay(); sim = null; replay = null; ui.impact = null; }

  const slotOf = (plate) => Object.keys(S.occ).find((id) => S.occ[id] === plate);
  const inDepot = () => new Set(Object.values(S.occ).filter(Boolean));
  const allPlates = () => {
    const set = new Set(PD.platesOf(S.schedule));
    inDepot().forEach((p) => set.add(p));
    return [...set].sort();
  };
  /* 車輛狀態：沒有記錄＝正常 */
  const VSTAT = {
    off: { name: "停駛", short: "停駛", inside: true },
    repair: { name: "場內維修", short: "維修", inside: true },
    shop: { name: "送廠", short: "送廠", inside: false },
  };
  const vehStatus = (plate) => (S.vehicles && S.vehicles[plate] ? S.vehicles[plate].status : null);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function currentView() {
    let occ = replay ? replay.entry.snap : S.occ;
    if (replay && replay.after && replay.entry.type === "out" && replay.entry.slot) {
      occ = Object.assign({}, occ);
      delete occ[replay.entry.slot];
    }
    const t = replay ? replay.entry.t : S.now;
    const plates = Object.values(occ).filter(Boolean);
    const dm = PD.depMapAt(S.schedule, plates, t, tomorrowSchedule());
    const overdue = new Set(plates.filter((p) => PD.isOverdue(S.schedule, p, t)));
    const route = {};
    for (const p of plates) { const tr = PD.nextTrip(S.schedule, p, t, true, tomorrowSchedule()); route[p] = tr && tr.route ? tr.route : ""; }
    return { occ, t, dm, overdue, route, ev: PD.evaluate(depot, occ, dm) };
  }

  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (el.hidden = true), Math.max(2600, msg.length * 90));
  }

  /* ---------- 繪圖 ---------- */
  function el(tag, attrs, parent, text) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  function slotStyle(s, plate, r, view) {
    if (!plate) {
      if (s.zoneType === "wash") return S.washing && !replay ? [COLOR.washing, COLOR.washS, ""] : [COLOR.wash, COLOR.washS, "4 3"];
      if (s.zoneType === "staging") return [COLOR.staging, COLOR.stagingS, "4 3"];
      return [COLOR.empty, COLOR.emptyS, "4 3"];
    }
    if (!r || !isFinite(r.dep)) return ["#fff", COLOR.muted, ""];
    if (!r.ok) return [COLOR.bad, COLOR.badS, ""];
    if (r.cost > 1) return [COLOR.slow, COLOR.slowS, ""];
    if (r.soft) return [COLOR.ok, COLOR.slowS, "5 3"];
    return [COLOR.ok, COLOR.okS, ""];
  }

  function drawMap(svg, view, opts) {
    opts = opts || {};
    svg.innerHTML = "";
    const font = "Noto Sans TC, Microsoft JhengHei, sans-serif";
    el("rect", { x: 0, y: 0, width: 1000, height: 520, fill: "#ffffff" }, svg);

    /* 通道與出入口 */
    el("rect", { x: 0, y: 160, width: 830, height: 132, fill: "#f8fafc" }, svg);
    const ent = depot.cfg.entrance;
    if (ent) {
      el("path", { d: `M ${ent.x + 26} ${ent.y - 8} l -18 8 l 18 8`, fill: "none", stroke: COLOR.muted, "stroke-width": 2 }, svg);
      el("text", { x: ent.x, y: ent.y + 34, "font-size": 12, fill: COLOR.muted, "font-family": font }, svg, ent.label || "出入口");
    }

    /* 區塊標籤 */
    for (const z of depot.cfg.zones) {
      const ids = depot.zones[z.id];
      if (!ids.length) continue;
      const xs = ids.map((id) => depot.slots[id].x), ys = ids.map((id) => depot.slots[id].y);
      let label = z.name || z.id;
      if (z.type === "wash" && S.washing && !replay) label += "（洗車中）";
      el("text", { x: Math.min(...xs), y: Math.min(...ys) - 6, "font-size": 13, "font-weight": 700, fill: "#334155", "font-family": font }, svg, label);
    }

    const sel = !opts.plain && ui.selected ? view.ev.byPlate[ui.selected] : null;
    const sugRank = {};
    if (!opts.plain && ui.suggestion && !replay) ui.suggestion.list.slice(0, 3).forEach((x, i) => (sugRank[x.slot] = i + 1));
    const hl = new Set(!opts.plain && replay && replay.entry.hl ? replay.entry.hl : []);
    const replaySlot = !opts.plain && replay ? replay.entry.slot : null;

    const hide = !opts.plain && anim ? anim.hideSlot : null;
    for (const id of depot.order) {
      const s = depot.slots[id];
      const plate = id === hide ? null : view.occ[id];
      const r = plate ? view.ev.byPlate[plate] : null;
      const [fill, stroke, dash] = slotStyle(s, plate, r, view);
      const g = el("g", { class: "slot", "data-slot": id }, svg);
      let sw = 1.5, st = stroke;
      if (sel && sel.slot === id) { st = COLOR.sel; sw = 3.5; }
      if (sugRank[id]) { st = COLOR.sel; sw = ui.hoverSlot === id ? 4 : 2.5; }
      if (hl.has(id)) { st = COLOR.badS; sw = 3.5; }
      if (replaySlot === id) { st = COLOR.sel; sw = 3.5; }
      if (!opts.plain && ui.inv && ui.inv.slot === id) { st = COLOR.sel; sw = 4; }
      el("rect", { x: s.x, y: s.y, width: s.w, height: s.h, rx: 4, fill, stroke: st, "stroke-width": sw, "stroke-dasharray": dash }, g);
      const rc = plate && view.route ? routeColor(view.route[plate]) : null;
      if (rc) {
        el("rect", { x: s.x + 3, y: s.y + 3, width: s.w - 6, height: 6, rx: 2, fill: rc }, g);
        el("title", {}, g, `${plate}　下一班：${view.route[plate]}`);
      }

      const cx = s.x + s.w / 2, narrow = s.w < 60;
      if (plate) {
        const late = view.overdue && view.overdue.has(plate);
        const vs = vehStatus(plate);
        const dep = vs ? VSTAT[vs].short : late ? (narrow ? "逾時" : "應已出車") : r && isFinite(r.dep) ? PD.m2t(r.dep) : "休班";
        const depColor = vs ? COLOR.slowS : late ? COLOR.badS : COLOR.muted;
        if (narrow) {
          el("text", { x: cx, y: s.y + s.h / 2 - 4, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: COLOR.text, "font-family": font }, g, plate);
          el("text", { x: cx, y: s.y + s.h / 2 + 12, "text-anchor": "middle", "font-size": 9.5, fill: depColor, "font-weight": late ? 700 : 400, "font-family": font }, g, dep);
        } else {
          el("text", { x: cx, y: s.y + s.h / 2 + 5, "text-anchor": "middle", "font-size": 13, fill: COLOR.text, "font-family": font }, g)
            .innerHTML = `<tspan font-weight="700">${esc(plate)}</tspan><tspan fill="${depColor}" font-size="11">  → ${esc(dep)}</tspan>`;
        }
      } else {
        el("text", { x: cx, y: s.y + (narrow ? s.h - 6 : s.h / 2 + 4), "text-anchor": "middle", "font-size": narrow ? 9 : 11, fill: "#94a3b8", "font-family": font }, g,
          narrow ? id.replace(/^B\d-/, "") : id);
      }
      if (!opts.plain && ui.inv && ui.inv.done[id]) {
        el("circle", { cx: s.x + 8, cy: s.y + 8, r: 6.5, fill: COLOR.okS }, g);
        el("text", { x: s.x + 8, y: s.y + 11.5, "text-anchor": "middle", "font-size": 10, "font-weight": 700, fill: "#fff", "font-family": font }, g, "✓");
      }
      if (sugRank[id]) {
        el("circle", { cx: s.x + s.w - 2, cy: s.y + 2, r: 9, fill: COLOR.sel }, g);
        el("text", { x: s.x + s.w - 2, y: s.y + 6, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: "#fff", "font-family": font }, g, sugRank[id]);
      }
    }

    /* B 區排別標示 */
    const b = depot.zones.B;
    if (b && b.length) {
      const f = depot.slots[b[0]];
      el("text", { x: f.x - 8, y: f.y + f.h / 2, "text-anchor": "end", "font-size": 11, fill: COLOR.muted, "font-family": font }, svg, "前排");
      const back = b.find((id) => depot.slots[id].row === 2);
      if (back) {
        const k = depot.slots[back];
        el("text", { x: k.x - 8, y: k.y + k.h / 2, "text-anchor": "end", "font-size": 11, fill: COLOR.muted, "font-family": font }, svg, "後排");
      }
    }

    /* 被誰擋：畫線 */
    if (sel && sel.blockers.length) {
      const t = depot.slots[sel.slot];
      for (const bl of sel.blockers) {
        const f = depot.slots[bl.slot];
        el("line", {
          x1: f.x + f.w / 2, y1: f.y + f.h / 2, x2: t.x + t.w / 2, y2: t.y + t.h / 2,
          stroke: COLOR.badS, "stroke-width": 2.5, "stroke-dasharray": "6 4",
        }, svg);
      }
    }
    if (!opts.plain && anim) drawMovingCar(svg, anim, font);
    if (opts.title) {
      el("text", { x: 990, y: 508, "text-anchor": "end", "font-size": 12, fill: COLOR.muted, "font-family": font }, svg, opts.title);
    }
  }

  /* ---------- 標頭 ---------- */
  function renderHeader(view) {
    $("#depot-name").textContent = depot.name;
    $("#now").value = PD.m2t(S.now % 1440);
    $("#now-day").hidden = S.now < 1440;
    const real = clockMode() === "real";
    const cb = $("#btn-clock");
    cb.className = "clock-mode " + (real ? "live" : "manual");
    cb.textContent = real ? (autoOn() ? "● 實際時間・自動" : "● 實際時間") : "手動時間 → 改回實際時間";
    cb.title = real ? `時鐘跟著電腦時間${autoOn() ? "，出車、回場照時刻表自動更新（「動態」分頁可關閉、修正）" : ""}；調整時間或推進會改成手動` : "目前是手動時間（練習、模擬用）";
    const bn = $("#banner");
    bn.hidden = !(S.demo && !real);
    if (!bn.hidden) bn.innerHTML = `這是<b>範例資料</b>，時間停在清晨 ${PD.m2t(S.now)}（手動時間）。按時鐘旁的「改回實際時間」會照時刻表自動推進到現在；要用自己的資料，請到「時刻表」匯入班表。`;
    const total = depot.order.length;
    const used = Object.values(S.occ).filter(Boolean).length;
    const ev = view.ev;
    $("#stats").innerHTML =
      `<span>場內 <b>${used}</b> / ${total}</span>` +
      `<span class="${ev.conflicts ? "bad" : ""}">衝突 <b>${ev.conflicts}</b></span>` +
      `<span class="${ev.moves ? "bad" : ""}">需移車 <b>${ev.moves}</b></span>` +
      `<span class="${ev.slow ? "warn" : ""}">斜出 <b>${ev.slow}</b></span>` +
      (view.overdue.size ? `<span class="bad">應已出車 <b>${view.overdue.size}</b></span>` : "") +
      (S.washing ? `<span class="warn">洗車中</span>` : "");
    $("#btn-undo").disabled = !undoStack.length;

    renderTimeline();
  }

  /* ---------- 選取的車 ---------- */
  function renderSelection(view) {
    const box = $("#selection");
    renderSelectionBody(box, view);
    if (ui.impact && !replay && !ui.inv) {
      box.insertAdjacentHTML("afterbegin", impactHtml());
      $("#im-close").onclick = () => { ui.impact = null; render(); };
    }
  }
  function renderSelectionBody(box, view) {
    if (!replay && ui.inv) { renderInventory(box); return; }
    if (replay || !ui.selected || !slotOf(ui.selected)) {
      if (!replay && ui.selected && !slotOf(ui.selected)) ui.selected = null;
      box.innerHTML = replay ? "" : `<div class="hint-bar"><span class="muted">點車選取；<b>拖曳</b>車輛到空位＝移動，拖到另一台車＝對調。</span>
        <button id="inv-on" title="依現場逐格輸入車號，把系統改成和現場一樣">盤點模式</button></div>`;
      const b = $("#inv-on");
      if (b) b.onclick = () => startInventory();
      return;
    }
    const r = view.ev.byPlate[ui.selected];
    let status;
    const vs = vehStatus(ui.selected);
    if (vs) status = `<span style="color:${COLOR.slowS}">${VSTAT[vs].name}中，不排班</span>`;
    else if (!isFinite(r.dep)) status = `${PD.tripsOf(S.schedule, ui.selected).length ? "今天的班跑完了，明天休班" : "今天休班（時刻表沒有班次）"}${depot.slots[r.slot].zoneType === "wash" ? "，停洗車區不影響其他車" : "，建議停洗車區"}`;
    else if (!r.ok) status = `<span style="color:${COLOR.badS}">出車時會被 ${r.blockers.map((b) => `${esc(b.plate)}（${b.slot}）`).join("、")} 擋住，需移車 ${r.blockers.length} 次</span>`;
    else if (r.cost > 1) status = `<span style="color:${COLOR.slowS}">出車要${r.via}（來回 ${r.cost} 次）</span>`;
    else status = `<span style="color:${COLOR.okS}">直出</span>`;
    if (r.soft) status += `　<span style="color:${COLOR.slowS}">B 區快滿，進出較慢</span>`;
    box.innerHTML = `<div class="card">
      <b style="font-size:16px">${esc(ui.selected)}</b>
      <span>車位 <b>${r.slot}</b></span>
      <span>下次出車 <b>${PD.m2t(r.dep)}</b>${view.route[ui.selected] ? ` ${routeChip(view.route[ui.selected])}` : ""}</span>
      <span>${status}</span>
      <span class="row" style="margin:0">
        <button id="sel-move" class="${ui.moveMode ? "primary" : ""}" title="之後點空位＝移過去，點另一台車＝對調">${ui.moveMode ? "點空位或另一台車…" : "移動／對調"}</button>
        <button id="sel-out">出場</button>
        <button id="sel-veh">車輛狀態</button>
        <button id="sel-close">取消選取</button>
      </span></div>`;
    $("#sel-move").onclick = () => { ui.moveMode = !ui.moveMode; render(); };
    $("#sel-out").onclick = () => {
      pushUndo();
      const before = Object.assign({}, S.occ);
      delete S.occ[r.slot];
      toast(`${ui.selected} 已出場`);
      const title = `${ui.selected} 出場（${r.slot}）`;
      ui.selected = null; ui.moveMode = false;
      invalidate();
      recordImpact(title, before);
      render();
    };
    $("#sel-veh").onclick = () => { ui.tab = "schedule"; ui.vehPlate = ui.selected; ui.vehStatus = vehStatus(ui.selected) || "repair"; ui.vehOpen = true; render(); };
    $("#sel-close").onclick = () => { ui.selected = null; ui.moveMode = false; render(); };
  }

  function onSlotClick(id) {
    if (replay) return;
    const plate = S.occ[id];
    const s = depot.slots[id];
    if (!plate && s.zoneType === "wash" && S.washing) { toast("洗車中，洗車區不能停車"); return; }
    if (ui.inv) { ui.inv.slot = id; render(); return; }
    // 已選一台車：點空位＝直接移過去；在「移動／對調」模式點另一台車＝對調
    if (ui.selected && slotOf(ui.selected) && !ui.suggestion && (!plate || ui.moveMode) && plate !== ui.selected) {
      moveOrSwap(ui.selected, id);
      return;
    }
    if (!plate && ui.suggestion) { park(ui.suggestion.plate, id); return; }
    if (plate) { ui.selected = ui.selected === plate ? null : plate; ui.moveMode = false; }
    else ui.selected = null;
    render();
  }

  /* 這次變動的影響：存起來顯示在地圖下方，直到下一次變動或關閉 */
  function recordImpact(title, before) {
    const plates = [...new Set([...Object.values(before), ...Object.values(S.occ)].filter(Boolean))];
    const dm = PD.depMapAt(S.schedule, plates, S.now, tomorrowSchedule());
    ui.impact = Object.assign({ title }, PD.moveImpact(depot, before, S.occ, dm, { washRes: S.washRes, now: S.now }));
  }
  function impactHtml() {
    const im = ui.impact;
    const text = (x) => {
      const who = `<b>${esc(x.plate)}</b>（${x.slot}，${PD.m2t(x.dep)} 出車）`;
      if (x.kind === "blocked") return [COLOR.badS, `${who} 會被 ${x.blockers.map((b) => `${esc(b.plate)}（${b.slot}）`).join("、")} 擋住`];
      if (x.kind === "wash") return [COLOR.badS, `${who} 停在洗車區，預約洗車 ${PD.m2t(x.from)} 前要移走`];
      if (x.kind === "slow") return [COLOR.slowS, `${who} 出車要${x.via || "斜出"}`];
      if (x.kind === "unblocked") return [COLOR.okS, `${who} 不會再被擋`];
      return [COLOR.okS, `${who} 可以直出了`];
    };
    const list = im.items.length
      ? im.items.slice(0, 8).map((x) => { const [c, t] = text(x); return `<li style="color:${c}">${t}</li>`; }).join("") + (im.items.length > 8 ? `<li class="muted">還有 ${im.items.length - 8} 台</li>` : "")
      : `<li style="color:${COLOR.okS}">OK，沒有影響其他車出車</li>`;
    const d = im.after.conflicts - im.before.conflicts;
    const sum = d ? `<span style="color:${d > 0 ? COLOR.badS : COLOR.okS}">會被擋 ${im.before.conflicts} → ${im.after.conflicts} 台</span>` : "";
    return `<div class="card impact"><b>${esc(im.title)}</b> ${sum}
      <button id="im-close" class="link" title="關閉">✕</button><ul>${list}</ul></div>`;
  }

  /* 移動或對調：目標空位就移過去，有車就兩台對調 */
  function moveOrSwap(plate, target) {
    const from = slotOf(plate);
    if (!from || from === target) return false;
    const other = S.occ[target] || null;
    const washBlocked = (id) => S.washing && depot.slots[id].zoneType === "wash";
    if (washBlocked(target) || (other && washBlocked(from))) { toast("洗車中，洗車區不能停車"); return false; }
    pushUndo();
    const before = Object.assign({}, S.occ);
    S.occ[target] = plate;
    if (other) S.occ[from] = other; else delete S.occ[from];
    ui.selected = plate; ui.moveMode = false;
    invalidate();
    const title = other ? `${plate} 和 ${other} 對調（${from} ⇄ ${target}）` : `${plate} 從 ${from} 移到 ${target}`;
    recordImpact(title, before);
    render();
    toast(title + "。不對可按「復原」");
    return true;
  }

  /* ---------- 盤點模式：依現場逐格輸入車號 ---------- */
  function startInventory() {
    ui.inv = { slot: depot.order[0], done: {}, changed: 0 };
    ui.selected = null; ui.moveMode = false; ui.suggestion = null;
    render();
  }
  function renderInventory(box) {
    const inv = ui.inv, id = inv.slot, cur = S.occ[id] || "";
    const total = depot.order.length, done = Object.keys(inv.done).length;
    box.innerHTML = `<div class="card inv-card"><b>盤點中</b>
      <span>車位 <b style="font-size:16px">${id}</b>　系統記錄：<b>${cur ? esc(cur) : "空"}</b></span>
      <label>現場是 <input id="inv-plate" list="inv-plates" size="7" value="${esc(cur)}" placeholder="空位留白"></label>
      <datalist id="inv-plates">${allPlates().map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <span class="row" style="margin:0">
        <button id="inv-ok" class="primary" title="Enter">確定，下一格</button>
        <button id="inv-prev">上一格</button>
        <button id="inv-end">結束盤點</button>
      </span>
      <span class="muted">已盤點 ${done}/${total} 格、改了 ${inv.changed} 格。也可以直接點地圖上的車位跳過去。</span></div>`;
    const inp = $("#inv-plate");
    inp.focus(); inp.select();
    inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); inventoryApply(inp.value); } };
    $("#inv-ok").onclick = () => inventoryApply(inp.value);
    $("#inv-prev").onclick = () => { inventoryStep(-1); render(); };
    $("#inv-end").onclick = () => {
      const n = inv.changed, d = Object.keys(inv.done).length;
      ui.inv = null; render();
      toast(`盤點結束：確認 ${d} 格，改了 ${n} 格`);
    };
  }
  function inventoryStep(dir) {
    const i = depot.order.indexOf(ui.inv.slot);
    ui.inv.slot = depot.order[(i + dir + depot.order.length) % depot.order.length];
  }
  function inventoryApply(value) {
    const inv = ui.inv, id = inv.slot, v = value.trim(), cur = S.occ[id] || "";
    let msg = "";
    if (v !== cur) {
      if (v && S.washing && depot.slots[id].zoneType === "wash") { toast("洗車中，洗車區不能停車；要先在「洗車區」結束洗車"); return; }
      pushUndo();
      const elsewhere = v ? slotOf(v) : null;
      if (v) S.occ[id] = v; else delete S.occ[id];
      if (elsewhere) {
        // 這台車系統記在別格：兩格對調，盤點到那格時再確認
        if (cur) S.occ[elsewhere] = cur; else delete S.occ[elsewhere];
        delete inv.done[elsewhere];
        msg = `${v} 原本記在 ${elsewhere}，已對調${cur ? `（${elsewhere} 改為 ${cur}，盤點到那格時再確認）` : ""}`;
      } else if (v) {
        msg = `${id} 改為 ${v}${cur ? `，${cur} 改為不在場內` : ""}`;
      } else {
        msg = `${id} 改為空位，${cur} 改為不在場內`;
      }
      if (v && !PD.platesOf(S.schedule).includes(v)) msg += `；時刻表沒有 ${v}`;
      inv.changed++;
      invalidate();
    }
    inv.done[id] = true;
    const last = depot.order.indexOf(id) === depot.order.length - 1;
    if (last) {
      const missing = depot.order.filter((x) => !inv.done[x]);
      msg = (msg ? msg + "。" : "") + (missing.length ? `到最後一格了，還有 ${missing.length} 格沒盤點：${missing.join("、")}` : "全部車位都盤點完了，可以按「結束盤點」");
    } else inventoryStep(1);
    render();
    if (msg) toast(msg);
  }

  function park(plate, slot) {
    pushUndo();
    const before = Object.assign({}, S.occ);
    const t = ui.arrTime != null ? ui.arrTime : S.now;
    const old = slotOf(plate);
    if (old) delete S.occ[old];
    S.occ[slot] = plate;
    if (t > S.now) S.now = t;
    toast(`${plate} 停入 ${slot}${vehStatus(plate) === "shop" ? "。送廠回來了嗎？到「時刻表 → 車輛狀態」按「恢復正常」" : ""}`);
    ui.suggestion = null; ui.arrPlate = ""; ui.arrTime = null; ui.selected = plate;
    invalidate();
    recordImpact(`${plate} 停入 ${slot}`, before);
    render();
  }

  /* ---------- 分頁 ---------- */
  const tabs = {};

  /* ---------- 動態：自動照時刻表的紀錄與修正 ---------- */
  tabs.auto = function (p) {
    const real = clockMode() === "real", on = autoOn();
    const label = { out: "出場", back: "回場", move: "移車" };
    let h = `<h3>動態</h3>
      <div class="card"><label><input type="checkbox" id="au-on" ${on ? "checked" : ""}> 自動照時刻表更新</label>
        <div class="muted">${real ? "" : "<b>目前是手動時間，不會自動更新。</b>"}出車時間到，車自動出場；回場時間到，自動停進第一建議車位。和現場不同時，在下面修正，或直接在地圖上拖曳。</div></div>`;
    if (!autoLog.length) h += `<div class="muted">還沒有自動處理的紀錄（只保留這次開啟頁面之後的）。</div>`;
    else h += `<ul class="auto-log">${autoLog.map((e, i) => {
      const color = e.lv === "bad" ? COLOR.badS : e.lv === "warn" ? COLOR.slowS : COLOR.text;
      const inside = slotOf(e.plate);
      let btn = "";
      if (e.type === "out" && !inside) btn = `<button data-au-notout="${i}" title="放回 ${e.slot}">還沒出車</button>`;
      if (e.type === "back" && inside) btn = `<button data-au-notback="${i}">還沒回場</button><button data-au-else="${i}">停在別處</button>`;
      return `<li><span class="t">${PD.m2t(e.t)}</span><b>${label[e.type] || ""}</b> <span style="color:${color}">${esc(e.msg)}</span>${btn ? `<div class="row">${btn}</div>` : ""}</li>`;
    }).join("")}</ul>`;
    p.innerHTML = h;
    $("#au-on").onchange = (e) => {
      localStorage.setItem(AUTO_KEY, e.target.checked ? "on" : "off");
      render();
      toast(e.target.checked ? "已開啟自動照時刻表（從現在開始）" : "已關閉自動照時刻表，出車、回場要手動記錄");
    };
    p.querySelectorAll("[data-au-notout]").forEach((b) => (b.onclick = () => {
      const e = autoLog[+b.dataset.auNotout];
      if (slotOf(e.plate)) return;
      const before = Object.assign({}, S.occ);
      let slot = e.slot && !S.occ[e.slot] ? e.slot : null;
      if (!slot) { const r = PD.suggest(depot, stx(), e.plate, S.now); slot = r.list.length ? r.list[0].slot : null; }
      if (!slot) { toast("沒有空位可以放回"); return; }
      pushUndo();
      S.occ[slot] = e.plate;
      invalidate();
      recordImpact(`${e.plate} 還沒出車，放回 ${slot}`, before);
      render();
      toast(`${e.plate} 放回 ${slot}，標成「應已出車」；開走時到「衝突」分頁按「已出場」`);
    }));
    p.querySelectorAll("[data-au-notback]").forEach((b) => (b.onclick = () => {
      const e = autoLog[+b.dataset.auNotback], sl = slotOf(e.plate);
      if (!sl) return;
      const before = Object.assign({}, S.occ);
      pushUndo();
      delete S.occ[sl];
      invalidate();
      recordImpact(`${e.plate} 還沒回場（移出 ${sl}）`, before);
      render();
      toast(`${e.plate} 改為還沒回場；回來時用「入庫建議」`);
    }));
    p.querySelectorAll("[data-au-else]").forEach((b) => (b.onclick = () => {
      const e = autoLog[+b.dataset.auElse];
      ui.selected = e.plate; ui.moveMode = true;
      render();
      toast(`${e.plate} 已選取：點它實際停的車位（有車會對調），或直接拖曳`);
    }));
  };

  tabs.arrive = function (p, view) {
    const inside = inDepot();
    const outside = allPlates().filter((x) => !inside.has(x));
    const soon = S.schedule
      .filter((r) => r.back != null && !r.off && !inside.has(r.plate) && r.back >= S.now && r.back <= S.now + 30)
      .sort((a, b) => a.back - b.back);
    /* 晚回：回場時間已過（3 小時內）、還沒進場，也還沒到下一班出車（連班不回站的不算） */
    const late = S.schedule
      .filter((r) => r.back != null && !r.off && !inside.has(r.plate) && !vehStatus(r.plate) && r.back < S.now && r.back >= S.now - 180 &&
        !S.schedule.some((x) => x.plate === r.plate && !x.off && x.out >= r.back && x.out <= S.now))
      .sort((a, b) => a.back - b.back);
    const empties = depot.order.filter((id) => !S.occ[id] && !(S.washing && depot.slots[id].zoneType === "wash")).length;
    let h = `<h3>車輛回場</h3>
      <div class="row"><label>車號 <input id="arr-plate" list="plates-out" size="8" value="${esc(ui.arrPlate)}"></label>
      <datalist id="plates-out">${outside.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <label>時間 <input type="time" id="arr-time" step="300" value="${PD.m2t((ui.arrTime != null ? ui.arrTime : S.now) % 1440)}"></label>
      <button id="arr-go" class="primary">建議車位</button></div>
      <div class="muted">空位 ${empties} 個。可停：${outside.length} 台不在場內。</div>`;
    if (soon.length) {
      h += `<div class="row"><span class="muted">30 分鐘內回場：</span><span class="chips">${soon
        .map((r) => { const pr = PD.planRowFor(S.plan, r.plate, r.back); return `<button data-soon="${esc(r.plate)}" data-t="${r.back}">${esc(r.plate)} ${PD.m2t(r.back)}${pr && pr.slot ? " → " + pr.slot : ""}</button>`; }).join("")}</span></div>`;
    }
    if (late.length) {
      h += `<div class="row"><span class="muted late-label">晚回：</span><span class="chips">${late
        .map((r) => { const pr = PD.planRowFor(S.plan, r.plate, S.now); return `<button class="late" data-soon="${esc(r.plate)}" data-t="${S.now}" title="應 ${PD.m2t(r.back)} 回場，按下以現在時間查建議車位">${esc(r.plate)} 晚 ${S.now - r.back} 分${pr && pr.slot ? " → " + pr.slot : ""}</button>`; }).join("")}</span></div>`;
    }
    const sg = ui.suggestion;
    if (sg) {
      h += `<h3 style="margin-top:14px">${esc(sg.plate)} 的建議車位</h3>
        <div class="muted">下次出車 ${PD.m2t(sg.dep)}${sg.route ? " " + routeChip(sg.route) : ""}。點卡片在圖上標出位置；也可以直接點圖上的空位停入。</div>`;
      if (sg.planned && sg.planned.slot) h += `<div class="plan-note">${planNote(sg)}</div>`;
      if (!sg.list.length) h += `<div class="card" style="color:${COLOR.badS}">沒有空位</div>`;
      sg.list.slice(0, 3).forEach((x, i) => {
        h += `<div class="card ${ui.hoverSlot === x.slot ? "hl" : ""}" data-hover="${x.slot}">
          <div class="sug-head"><span><span class="rank">${i + 1}</span><b>${x.slot}</b>
          <span class="muted">（${esc(depot.zoneById[depot.slots[x.slot].zone].name)}，分數 ${x.score}，越低越好）</span></span>
          <button class="primary" data-park="${x.slot}">停入</button></div>
          <ul class="reasons">${x.reasons.map((r) => `<li class="${r.lv}">${esc(r.t)}</li>`).join("")}</ul></div>`;
      });
      if (sg.list.length > 3) {
        h += `<details><summary class="muted">其他車位（${sg.list.length - 3}）</summary><table><tr><th>車位</th><th>分數</th><th>說明</th><th></th></tr>${sg.list
          .slice(3)
          .map((x) => `<tr><td>${x.slot}</td><td>${x.score}</td><td>${esc(x.reasons.map((r) => r.t).join("；"))}</td><td><button data-park="${x.slot}">停入</button></td></tr>`)
          .join("")}</table></details>`;
      }
      h += `<div class="row"><button id="arr-cancel">取消</button></div>`;
    }
    p.innerHTML = h;

    $("#arr-plate").oninput = (e) => (ui.arrPlate = e.target.value.trim());
    $("#arr-time").onchange = (e) => (ui.arrTime = PD.t2m(e.target.value));
    $("#arr-go").onclick = () => {
      const plate = $("#arr-plate").value.trim();
      if (!plate) { toast("請輸入車號"); return; }
      if (slotOf(plate)) { toast(`${plate} 已經在 ${slotOf(plate)}，會改成移位建議`); }
      ui.arrPlate = plate;
      const t = PD.t2m($("#arr-time").value);
      ui.arrTime = t != null ? t : S.now;
      const occ = Object.assign({}, S.occ);
      const old = slotOf(plate);
      if (old) delete occ[old];
      ui.suggestion = PD.suggest(depot, stx({ occ }), plate, ui.arrTime);
      const nt = PD.nextTrip(S.schedule, plate, ui.arrTime, false, tomorrowSchedule());
      ui.suggestion.route = nt && nt.route ? nt.route : "";
      ui.selected = null;
      render();
    };
    p.querySelectorAll("[data-soon]").forEach((b) => (b.onclick = () => {
      ui.arrPlate = b.dataset.soon; ui.arrTime = +b.dataset.t;
      render(); $("#arr-go").click();
    }));
    p.querySelectorAll("[data-park]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); park(ui.suggestion.plate, b.dataset.park); }));
    p.querySelectorAll("[data-hover]").forEach((c) => {
      c.onmouseenter = () => { ui.hoverSlot = c.dataset.hover; renderMapOnly(); };
      c.onmouseleave = () => { ui.hoverSlot = null; renderMapOnly(); };
    });
    const cancel = $("#arr-cancel");
    if (cancel) cancel.onclick = () => { ui.suggestion = null; render(); };
  };

  /* ---------- 回場車位表：前一晚（或早上）照時刻表排好每一次回場停哪格 ---------- */
  const scheduleSig = (rows) => {
    let h = 0;
    for (const r of rows) {
      if (r.off) continue;
      const str = `${r.plate}|${r.out}|${r.back};`;
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    }
    return String(h);
  };
  const planStale = () => !!(S.plan && S.plan.sig !== scheduleSig(S.schedule));
  /* 入庫建議上方的說明：預定車位能不能用 */
  function planNote(sg) {
    const pr = sg.planned, slot = pr.slot;
    const who = S.occ[slot];
    const nth = pr.of > 1 ? `（今天第 ${pr.n} 次回場）` : "";
    const alt = sg.list[0] && sg.list[0].slot === pr.alt ? "（備用車位）" : "";
    if (who && who !== sg.plate) return `回場車位表預定 <b>${slot}</b>${nth}，已被 ${esc(who)} 占用，改建議 ${sg.list[0] ? `<b>${sg.list[0].slot}</b>${alt}` : "其他車位"}`;
    if (sg.list[0] && sg.list[0].slot === slot) return `照回場車位表停 <b>${slot}</b>${nth}`;
    const it = sg.list.find((x) => x.slot === slot);
    const why = it ? it.reasons.filter((r) => r.lv === "bad" || r.lv === "warn").map((r) => r.t).join("；") : "";
    if (!it) return `回場車位表預定 <b>${slot}</b>${nth}，現在不能停（洗車中）${sg.list[0] ? `，改建議 <b>${sg.list[0].slot}</b>` : ""}`;
    return `回場車位表預定 <b>${slot}</b>${nth}，現在${why ? "：" + esc(why) : "不是最好的位置"}，改建議 <b>${sg.list[0].slot}</b>${alt}`;
  }
  function planRowStatus(r) {
    if (r.out > S.now) return { t: "", cls: "" };
    const cur = PD.planRowFor(S.plan, r.plate, S.now);
    if (cur !== r) return { t: "已過", cls: "muted" };
    const at = slotOf(r.plate);
    if (at) return at === r.slot ? { t: "✓ 已停", cls: "ok" } : { t: `停 ${at}（已改）`, cls: "warn" };
    // 回場後又出車（例如連班不回站的下一班）：不是晚回
    const again = S.schedule.some((x) => x.plate === r.plate && !x.off && x.out >= r.back && x.out <= S.now);
    return r.back <= S.now && !again ? { t: "還沒回場", cls: "warn" } : { t: "出車中", cls: "muted" };
  }
  function makePlan(wholeDay) {
    if (!S.schedule.length) { toast("時刻表是空的，請先匯入"); return; }
    const shop = Object.keys(S.vehicles).filter((p) => vehStatus(p) === "shop");
    const t0 = wholeDay ? PD.dayStart(S.schedule, shop) : S.now;
    const r = PD.makeReturnPlan(depot, stx(), t0);
    pushUndo();
    S.plan = { made: new Date().toISOString(), t0, sig: scheduleSig(S.schedule), name: S.scheduleName || "", rows: r.rows };
    invalidate(); render();
    const multi = new Set(r.rows.filter((x) => x.of > 1).map((x) => x.plate)).size;
    toast(`已產生回場車位表：${r.rows.length} 次回場${multi ? `（${multi} 台一天回場多次）` : ""}；模擬被擋 ${r.sum.conflicts} 次、沒車位 ${r.sum.overflow} 次`);
  }
  function planText() {
    const pl = S.plan;
    const lines = [`【回場車位表】${pl.name ? pl.name + "　" : ""}${PD.m2t(pl.t0)} 起`, "預定車位被占用時停備用車位，或問調度", ""];
    for (const r of pl.rows) {
      lines.push(`${PD.m2t(r.back)} ${r.plate}${r.of > 1 ? `（第${r.n}次）` : ""} → ${r.slot || "沒有空位，問調度"}${r.alt ? `（備用 ${r.alt}）` : ""}`);
    }
    return lines.join("\n");
  }
  function printPlan() {
    const pl = S.plan;
    const byPlate = {};
    for (const r of pl.rows) (byPlate[r.plate] = byPlate[r.plate] || []).push(r);
    const rowsHtml = pl.rows.map((r) => `<tr><td>${PD.m2t(r.back)}</td><td><b>${esc(r.plate)}</b>${r.of > 1 ? ` <small>第${r.n}次</small>` : ""}</td><td class="big">${r.slot || "問調度"}</td><td>${r.alt || ""}</td></tr>`).join("");
    const plates = Object.keys(byPlate).sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }));
    const plateHtml = plates.map((p) => `<tr><td><b>${esc(p)}</b></td><td>${byPlate[p].map((r) => `${PD.m2t(r.back)} → <b>${r.slot || "問調度"}</b>${r.alt ? `（備用 ${r.alt}）` : ""}`).join("<br>")}</td></tr>`).join("");
    const w = window.open("", "_blank");
    if (!w) { toast("瀏覽器擋住了新視窗，請允許彈出視窗"); return; }
    w.document.write(`<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>回場車位表</title><style>
      body{font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;margin:16px;color:#111}
      h1{font-size:20px;margin:0 0 4px} p{margin:0 0 10px;font-size:13px;color:#444}
      .cols{display:flex;gap:24px;align-items:flex-start} table{border-collapse:collapse;font-size:14px}
      th,td{border:1px solid #999;padding:3px 8px;text-align:left} th{background:#eee} .big{font-size:16px;font-weight:bold}
      h2{font-size:15px;margin:0 0 4px} @media print{.cols{gap:12px}}
    </style></head><body>
      <h1>回場車位表${pl.name ? "　" + esc(pl.name) : ""}</h1>
      <p>${PD.m2t(pl.t0)} 起，共 ${pl.rows.length} 次回場。預定車位被占用時停備用車位，或問調度。</p>
      <div class="cols"><div><h2>依時間</h2><table><tr><th>回場</th><th>車號</th><th>預定</th><th>備用</th></tr>${rowsHtml}</table></div>
      <div><h2>依車號</h2><table><tr><th>車號</th><th>回場 → 車位</th></tr>${plateHtml}</table></div></div>
      <script>window.onload=function(){window.print()}<\/script></body></html>`);
    w.document.close();
  }
  tabs.plan = function (p) {
    const pl = S.plan;
    let h = `<h3>回場車位表</h3>
      <div class="muted">照時刻表模擬，事先排好每一次回場停哪格，給駕駛出車前參考（一台車回場幾次就列幾次）。實際回場時，入庫建議會優先用預定車位；被占用或會擋車時才改別格。</div>
      <div class="row"><button id="pl-day" class="primary" title="從第一班出車前開始，以目前場內的停法當早上的狀態">產生整天的（從 ${PD.m2t(PD.dayStart(S.schedule))} 起）</button>
      <button id="pl-now" title="從現在的停車狀態和時間開始">從現在 ${PD.m2t(S.now)} 起</button></div>
      <div class="muted">建議晚上「新的一天」和「整場重排」之後產生，再列印或分享到 LINE 群。</div>`;
    if (!pl) {
      h += `<div class="card">還沒有產生回場車位表。</div>`;
    } else {
      const made = new Date(pl.made);
      h += `<div class="card">${made.getMonth() + 1}/${made.getDate()} ${PD.m2t(made.getHours() * 60 + made.getMinutes())} 產生${pl.name ? `，時刻表「${esc(pl.name)}」` : ""}，${PD.m2t(pl.t0)} 起共 ${pl.rows.length} 次回場
        ${planStale() ? `<div class="warn-text">時刻表產生後有修改，建議重新產生</div>` : ""}
        <div class="row"><button id="pl-print">列印</button><button id="pl-copy">複製文字（貼到 LINE）</button><button id="pl-clear">清除</button></div></div>
        <div class="scroll"><table class="plan"><tr><th>回場</th><th>車號</th><th>預定</th><th>備用</th><th>現況</th></tr>${pl.rows.map((r) => {
          const st = planRowStatus(r);
          return `<tr><td>${PD.m2t(r.back)}</td><td>${esc(r.plate)}${r.of > 1 ? ` <span class="muted">第${r.n}次</span>` : ""}</td><td><b>${r.slot || "沒有空位"}</b></td><td>${r.alt || ""}</td><td class="${st.cls}">${esc(st.t)}</td></tr>`;
        }).join("")}</table></div>`;
    }
    p.innerHTML = h;
    $("#pl-day").onclick = () => makePlan(true);
    $("#pl-now").onclick = () => makePlan(false);
    if (!pl) return;
    $("#pl-print").onclick = printPlan;
    $("#pl-copy").onclick = () => navigator.clipboard.writeText(planText()).then(() => toast("已複製，可以貼到 LINE 群"), () => toast("無法複製"));
    $("#pl-clear").onclick = (e) => {
      const b = e.target;
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "確定清除？"; return; }
      pushUndo(); S.plan = null; invalidate(); render(); toast("已清除回場車位表");
    };
  };

  tabs.conflicts = function (p, view) {
    const rows = Object.values(view.ev.byPlate)
      .filter((r) => isFinite(r.dep) && (!r.ok || r.cost > 1 || r.soft))
      .sort((a, b) => a.dep - b.dep);
    let h = `<h3>出車檢查（${replay ? "回放時間 " + PD.m2t(view.t) : "現在 " + PD.m2t(S.now)}）</h3>
      ${view.overdue.size ? `<div class="card" style="color:${COLOR.badS}">應已出車但還在場內：已經開走的按一下確認。
        <div class="chips" style="margin-top:6px">${[...view.overdue].sort().map((pl) => `<button data-gone="${esc(pl)}" title="${esc(pl)} 已出場（${slotOf(pl)}）">${esc(pl)} 已出場</button>`).join("")}</div>
        <div class="muted">還沒開走的不用按，系統會把它當成馬上要出車。</div></div>` : ""}
      <div class="muted">依每台車的下一班出車時間，檢查會不會被擋。</div>
      <div class="summary"><div class="${view.ev.conflicts ? "bad" : ""}">會被擋<b>${view.ev.conflicts}</b></div>
      <div class="${view.ev.moves ? "bad" : ""}">需移車<b>${view.ev.moves}</b></div>
      <div class="${view.ev.slow ? "warn" : ""}">斜出<b>${view.ev.slow}</b></div></div>`;
    if (!rows.length) h += `<div class="card" style="color:${COLOR.okS}">目前沒有問題，所有車都能直出。</div>`;
    else {
      h += `<table><tr><th>出車</th><th>車號</th><th>車位</th><th>狀況</th></tr>${rows
        .map((r) => {
          const lv = !r.ok ? "bad" : r.cost > 1 ? "warn" : "warn";
          const msg = !r.ok
            ? `被 ${r.blockers.map((b) => b.plate).join("、")} 擋住，移車 ${r.blockers.length} 次`
            : r.cost > 1 ? `要${r.via}` : "B 區滿，較慢";
          return `<tr class="click ${ui.selected === r.plate ? "sel" : ""}" data-plate="${esc(r.plate)}"><td class="lv-${lv}"> ${PD.m2t(r.dep)}</td><td>${esc(r.plate)}</td><td>${r.slot}</td><td>${esc(msg)}</td></tr>`;
        }).join("")}</table>`;
    }
    if (!replay) h += `<div class="row" style="margin-top:12px"><button id="cf-rearrange" class="primary">整場重排</button><span class="muted">依下一班出車時間重排，會列出要移動的車</span></div>`;
    p.innerHTML = h;
    p.querySelectorAll("[data-plate]").forEach((tr) => (tr.onclick = () => { if (!replay) { ui.selected = tr.dataset.plate; render(); } }));
    const b = $("#cf-rearrange");
    if (b) b.onclick = rearrange;
    p.querySelectorAll("[data-gone]").forEach((btn) => (btn.onclick = () => {
      const pl = btn.dataset.gone, sl = slotOf(pl);
      if (!sl) return;
      pushUndo();
      delete S.occ[sl];
      if (ui.selected === pl) ui.selected = null;
      invalidate(); render();
      toast(`${pl} 已出場（${sl}）`);
    }));
  };

  tabs.sim = function (p) {
    let h = `<h3>模擬出車</h3>
      <div class="muted">從目前的停車狀態和時間開始，依時刻表快轉到 ${PD.m2t(PD.dayEnd(S.schedule))}：車輛出車時檢查會不會被擋，回場時自動選建議車位。</div>
      <div class="row"><button id="sim-run" class="primary">從 ${PD.m2t(S.now)} 模擬到 ${PD.m2t(PD.dayEnd(S.schedule))}</button>${sim ? `<button id="sim-apply">把模擬結束的停法套用到現況</button>` : ""}</div>`;
    if (sim) {
      const s = sim.sum;
      h += `<div class="summary">
        <div>出車<b>${s.departures}</b></div><div>回場<b>${s.arrivals}</b></div>
        <div class="${s.conflicts ? "bad" : ""}">被擋<b>${s.conflicts}</b></div>
        <div class="${s.moves ? "bad" : ""}">移車<b>${s.moves + s.washMoves}</b></div>
        <div class="${s.slow ? "warn" : ""}">斜出<b>${s.slow}</b></div>
        <div class="${s.overflow ? "bad" : ""}">沒車位<b>${s.overflow}</b></div></div>
        <div class="card"><b>收班後（隔天早上出車）</b>：會被擋 ${sim.night.before.conflicts} 台、需移車 ${sim.night.before.moves} 次、斜出 ${sim.night.before.slow}
          ${sim.night.occ ? `<br>→ 晚上整場重排（移動 ${sim.night.moved} 台）後：會被擋 ${sim.night.after.conflicts} 台、需移車 ${sim.night.after.moves} 次、斜出 ${sim.night.after.slow}
          <div class="row"><button id="sim-night">套用收班後的重排結果</button></div>` : ""}</div>
        <div class="muted">可洗車時段（至少 ${depot.washSlots.length} 台在外、30 分鐘以上）：${sim.idleInWash && sim.idleInWash.length ? `無（休班車停在洗車區，今天不洗車）` : sim.washWindows.map((w) => PD.m2t(w.from) + "–" + PD.m2t(w.to)).join("、") || "無"}</div>
        <div class="row"><label><input type="checkbox" id="sim-only" ${ui.simOnly ? "checked" : ""}> 只看有問題的</label><span class="muted">點一列可以回放當時的停車狀況；勾選時，播放也只停在有問題的事件</span></div>
        <div class="scroll"><table><tr><th>時間</th><th>事件</th></tr>${sim.log
          .map((e, i) => (ui.simOnly && e.lv === "ok" ? "" :
            `<tr class="click ${replay && replay.idx === i ? "sel" : ""}" data-i="${i}"><td class="lv-${e.lv}"> ${PD.m2t(e.t)}</td><td>${esc(e.msg)}${e.reasons && e.lv !== "ok" ? `<div class="muted">${esc(e.reasons.join("；"))}</div>` : ""}</td></tr>`))
          .join("")}</table></div>`;
    }
    const rt = PD.reserveTries(depot, {});
    const rtOpts = [[-1, "不預留"], [0, "預留：把稍後回場的車算進去（預設）"], [3, "預留＋推演前 3 個車位"], [6, "預留＋推演前 6 個車位"], [10, "預留＋推演前 10 個車位"]];
    if (!rtOpts.some((o) => o[0] === rt)) rtOpts.push([rt, `預留＋推演前 ${rt} 個車位`]);
    h += `<details class="card" ${ui.rsOpen ? "open" : ""} id="rs-box"><summary><b>預留車位設定</b> <span class="muted">（目前：${esc(rtOpts.find((o) => o[0] === rt)[1])}）</span></summary>
      <div class="muted">車回場時，替稍後才回來、明天卻比較早出的車留外側車位，晚上要移的車會少一些。推演的車位越多算得越久，也可能為了晚上好排而讓白天變差，請用實際時刻表比較後再決定。</div>
      <div class="row"><label>設定 <select id="rs-tries">${rtOpts.map((o) => `<option value="${o[0]}" ${o[0] === rt ? "selected" : ""}>${esc(o[1])}</option>`).join("")}</select></label>
      <button id="rs-compare">用目前的時刻表比較各設定</button></div>
      ${ui.rsCompare ? `<table><tr><th>設定</th><th>白天被擋</th><th>斜出</th><th>沒車位</th><th>收班後重排要移</th><th>計算時間</th></tr>${ui.rsCompare.map((r) =>
        `<tr class="${r.k === rt ? "sel" : ""}"><td>${esc(r.name)}</td><td>${r.conflicts}</td><td>${r.slow}</td><td>${r.overflow}</td><td>${r.moved == null ? "排不下" : r.moved + " 台"}</td><td>${(r.ms / 1000).toFixed(1)} 秒</td></tr>`).join("")}</table>
        <div class="muted">從 ${PD.m2t(ui.rsCompare.t0)} 模擬到收班，再依明天的時刻表試算整場重排。</div>` : ""}
    </details>`;
    p.innerHTML = h;
    $("#rs-box").ontoggle = (e) => (ui.rsOpen = e.target.open);
    $("#rs-tries").onchange = (e) => {
      pushUndo();
      S.depotCfg.reserveTries = +e.target.value;
      depot = PD.buildDepot(S.depotCfg);
      invalidate(); render();
      toast(`預留車位改為：${rtOpts.find((o) => o[0] === +e.target.value)[1]}`);
    };
    $("#rs-compare").onclick = () => {
      toast("比較中，約需數秒…");
      setTimeout(() => {
        const rows = [];
        for (const [k, name] of rtOpts) {
          const t0 = performance.now();
          const r = PD.simulate(depot, stx({ reserveTries: k }), S.now);
          rows.push({ k, name, conflicts: r.sum.conflicts, slow: r.sum.slow, overflow: r.sum.overflow, moved: r.night.occ ? r.night.moved : null, ms: performance.now() - t0 });
        }
        rows.t0 = S.now;
        ui.rsCompare = rows; ui.rsOpen = true;
        render();
      }, 30);
    };
    $("#sim-run").onclick = () => {
      stopPlay();
      sim = PD.simulate(depot, stx(), S.now);
      replay = null;
      render();
      toast(`模擬完成，可用地圖上方的時間軸播放：被擋 ${sim.sum.conflicts} 次、移車 ${sim.sum.moves + sim.sum.washMoves} 次`);
    };
    const ap = $("#sim-apply");
    if (ap) ap.onclick = () => {
      pushUndo();
      S.occ = Object.assign({}, sim.finalOcc);
      setManualTime(sim.tEnd);
      invalidate(); render();
      toast(`已套用模擬結束時的停法（時間 ${PD.m2t(sim.tEnd)}）`);
    };
    const nb = $("#sim-night");
    if (nb) nb.onclick = () => {
      pushUndo();
      S.occ = Object.assign({}, sim.night.occ);
      setManualTime(sim.tEnd);
      invalidate(); render();
      toast(`已套用收班後的重排停法（時間 ${PD.m2t(sim.tEnd)}），可以分享到 LINE 群`);
    };
    const only = $("#sim-only");
    if (only) only.onchange = (e) => { ui.simOnly = e.target.checked; render(); };
    p.querySelectorAll("[data-i]").forEach((tr) => (tr.onclick = () => {
      stopPlay();
      showStep(+tr.dataset.i);
    }));
  };

  tabs.schedule = function (p) {
    const plates = PD.platesOf(S.schedule);
    const f = ui.routeFilter || "";
    const rows = S.schedule
      .filter((r) => !f || (r.route || "") === f)
      .sort((a, b) => a.plate.localeCompare(b.plate) || a.out - b.out);
    const count = (name) => S.schedule.filter((r) => (r.route || "") === name).length;
    const noRoute = count("");
    const tm = (m) => (m == null ? "" : PD.m2t(m % 1440));
    const abn = Object.keys(S.vehicles).filter(vehStatus).sort();
    // 送廠、維修、停駛的車，時刻表上還有沒處理的班次（例如剛匯入新班表）
    const pending = abn.map((pl) => ({ pl, n: S.schedule.filter((r) => r.plate === pl && !r.off && r.out >= S.now).length })).filter((x) => x.n);
    const normalPlates = allPlates().filter((x) => !vehStatus(x));
    const issues = PD.scheduleIssues(S.schedule);
    const overlapSet = new Set(issues.overlaps.flat());
    const noRetSet = new Set(issues.noReturn);
    const issueBox = issues.noReturn.length || issues.overlaps.length ? `<div class="card">
      ${issues.noReturn.length ? `<div><b>出車後不回站</b>（沒有回場時間、後面也沒有班次，例如出場維修）：${issues.noReturn.map((r) => `${esc(r.plate)}（${PD.m2t(r.out)} 出車）`).join("、")}</div>` : ""}
      ${issues.overlaps.length ? `<div style="color:${COLOR.badS}"><b>時間重疊</b>（前一班還沒回場，下一班就要出車，請修正）：${issues.overlaps
        .map(([a, b]) => `${esc(a.plate)} ${PD.m2t(a.out)}–${PD.m2t(a.back)} 和 ${PD.m2t(b.out)}`).join("、")}</div>` : ""}</div>` : "";
    const vp = ui.vehPlate || "";
    let edBox = "";
    if (typeof ui.editRow === "number" && !S.schedule[ui.editRow]) ui.editRow = null;
    if (ui.editRow != null) {
      const isNew = ui.editRow === "new";
      const r = isNew ? { plate: "", out: null, back: null, route: "", note: "" } : S.schedule[ui.editRow];
      edBox = `<div class="card hl"><b>${isNew ? "新增班次" : "編輯班次"}</b>
        <div class="row"><label>車號 <input id="ed-plate" list="plates-all" size="6" value="${esc(r.plate)}"></label>
          <label>出車 <input type="time" id="ed-out" step="300" value="${tm(r.out)}"></label>
          <label>回場 <input type="time" id="ed-back" step="300" value="${tm(r.back)}"></label></div>
        <div class="row"><label>路線 <select id="ed-route"><option value="">（未填）</option>${S.routes
          .map((x) => `<option ${x.name === r.route ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
          <label>備註 <input id="ed-note" size="12" value="${esc(r.note || "")}"></label>
          <label><input type="checkbox" id="ed-off" ${r.off ? "checked" : ""}> 停開</label></div>
        <div class="muted">回場空白＝連班或不回站；回場早於出車＝隔天回場；00:00–03:59 算前一天半夜。</div>
        <div class="row"><button id="ed-save" class="primary">儲存</button>${isNew ? "" : `<button id="ed-del" class="danger">刪除這班</button>`}<button id="ed-cancel">取消</button></div>
        <datalist id="plates-all">${allPlates().map((x) => `<option value="${esc(x)}">`).join("")}</datalist></div>`;
    }
    const saves = getSaves();
    const saveNames = Object.keys(saves).filter((n) => saves[n].schedule && saves[n].schedule.length).sort();
    const nd = nextOpDate(), ndType = PD.dayTypeOf(nd, getHolidays()), ndPick = PD.pickSave(saves, ndType);
    const ndBox = ui.newDay ? `<div class="card hl"><b>開始新的一天</b>（${nd.getMonth() + 1}/${nd.getDate()} ${PD.DAY_TYPES[ndType]}）
      <div class="row"><label>時刻表 <select id="nd-src"><option value="">沿用目前的時刻表（含今天的修改）</option>${saveNames
        .map((n) => `<option value="${esc(n)}" ${n === ndPick ? "selected" : ""}>存檔：${esc(n)}${saves[n].dayType ? "【" + PD.DAY_TYPES[saves[n].dayType] + "】" : ""}（${saves[n].schedule.length} 班）</option>`).join("")}</select></label></div>
      ${ndPick ? "" : `<div class="muted">還沒有標示${PD.DAY_TYPES[ndType]}要用哪份時刻表，可以在「存檔」分頁設定。</div>`}
      <label><input type="checkbox" id="nd-wash" ${S.washRes ? "checked" : "disabled"}> 清除今天的預約洗車</label>
      <div class="muted">停車位置不變，時間會設在新時刻表第一班出車前。送廠、維修中的車維持原狀態。平日版、假日版可以先在「存檔」分頁存好。</div>
      <div class="row"><button id="nd-go" class="primary">開始</button><button id="nd-cancel">取消</button></div></div>` : "";
    p.innerHTML = `${ndBox}<h3>出車時刻表</h3>
      <div class="muted">${S.scheduleName ? `目前用「${esc(S.scheduleName)}」。` : ""}${plates.length} 台車、${S.schedule.length} 班次。00:00–03:59 的時間算前一天半夜（翌）。格式：車號,出車時間,回場時間,路線,備註；回場空白代表連班不回站。有標題列時依標題對欄位，順序可以不同。</div>
      ${ui.offerGen ? `<div class="card hl"><b>時刻表已更新。</b>要依新時刻表重新產生停車配置嗎？會清空場內，把時刻表上的 ${plates.length} 台車全部排進車位（收班後全部回場的狀態）。
        <div class="row"><button id="sc-gen2" class="primary">產生停車配置</button><button id="sc-nogen">先不用</button></div></div>` : ""}
      <div class="row">
        <button id="sc-import">匯入 CSV 檔</button>
        <button id="sc-export">匯出 CSV</button>
        <button id="sc-demo">產生範例資料</button>
        <button id="sc-gen" title="清空場內，依時刻表把全部車輛排進車位">依班表產生停車配置</button>
        <button id="sc-add">新增班次</button>
      </div>
      ${pending.map((x) => `<div class="card" style="color:${COLOR.slowS}"><b>${esc(x.pl)}</b> ${VSTAT[vehStatus(x.pl)].name}中，時刻表還有 ${x.n} 班要出車。
        <div class="row"><button data-poff="${esc(x.pl)}">這些班次停開</button><button data-pto="${esc(x.pl)}">轉給別台…</button></div></div>`).join("")}
      <details ${ui.vehOpen ? "open" : ""} id="veh-box"><summary>車輛狀態：送廠、維修、停駛${abn.length ? `（${abn.length} 台）` : ""}</summary>
        ${abn.length ? `<table><tr><th>車號</th><th>狀態</th><th>從</th><th></th></tr>${abn
          .map((pl) => {
            const back = S.schedule.filter((r) => r.from === pl && !r.off && r.out >= S.now).length;
            return `<tr><td>${esc(pl)}</td><td>${VSTAT[vehStatus(pl)].name}</td><td class="muted">${PD.m2t(S.vehicles[pl].since)}</td>
              <td><button data-vok="${esc(pl)}">恢復正常</button>${back ? ` <button data-vback="${esc(pl)}" title="把轉給別台、還沒出車的班次收回">恢復並收回 ${back} 班</button>` : ""}</td></tr>`;
          }).join("")}</table>` : `<div class="muted">所有車輛正常。</div>`}
        <div class="row"><label>車號 <select id="vh-plate"><option value=""></option>${allPlates()
          .map((x) => `<option value="${esc(x)}" ${x === vp ? "selected" : ""}>${esc(x)}${vehStatus(x) ? "（" + VSTAT[vehStatus(x)].name + "）" : ""}</option>`).join("")}</select></label>
          <label>改為 <select id="vh-status">${Object.keys(VSTAT).map((k) => `<option value="${k}" ${k === ui.vehStatus ? "selected" : ""}>${VSTAT[k].name}</option>`).join("")}</select></label></div>
        <div class="row"><label>它的班次 <select id="vh-to"><option value="">停開（不轉給別台）</option>${normalPlates
          .filter((x) => x !== vp).map((x) => `<option ${x === ui.vehTo ? "selected" : ""} value="${esc(x)}">轉給 ${esc(x)}</option>`).join("")}</select></label>
          <select id="vh-scope"><option value="rest">${PD.m2t(S.now)} 之後的班次</option><option value="all" ${ui.vehScope === "all" ? "selected" : ""}>全部班次</option></select></div>
        <div id="vh-preview" class="muted"></div>
        <div class="row"><button id="vh-apply" class="primary">套用</button></div>
      </details>
      ${edBox}
      ${issueBox}
      <details><summary>從 Excel 貼上</summary>
        <textarea id="sc-paste" rows="6" placeholder="車號	出車時間	回場時間	路線	備註&#10;301	06:10	09:40	路線 1"></textarea>
        <div class="row"><button id="sc-apply" class="primary">取代時刻表</button><button id="sc-append">加到時刻表後面</button></div>
      </details>
      <details ${ui.routeEdit ? "open" : ""} id="rt-box"><summary>路線（${S.routes.length} 條）：名稱與顏色</summary>
        <table><tr><th>顏色</th><th>名稱</th><th>班次</th></tr>${S.routes
          .map((r, i) => `<tr><td><input type="color" data-rc="${i}" value="${r.color}"></td>
            <td><input data-rn="${i}" value="${esc(r.name)}" size="10"></td><td>${count(r.name)}</td></tr>`).join("")}</table>
        <div class="row"><button id="rt-add">新增路線</button><span class="muted">改名稱時，時刻表裡的路線會一起改</span></div>
      </details>
      <div class="row"><label>篩選路線 <select id="sc-filter"><option value="">全部</option>${S.routes
        .map((r) => `<option value="${esc(r.name)}" ${f === r.name ? "selected" : ""}>${esc(r.name)}（${count(r.name)}）</option>`).join("")}
        ${noRoute ? `<option value="" disabled>未填路線 ${noRoute} 班</option>` : ""}</select></label></div>
      <div class="muted">點一列可以修改或刪除。</div>
      <div class="scroll" style="margin-top:4px"><table class="sched"><tr><th>車號</th><th>出車</th><th>回場</th><th>路線</th><th>備註</th><th>狀態</th></tr>${rows
        .map((r) => {
          const state = r.off ? "停開" : overlapSet.has(r) ? "時間重疊" : noRetSet.has(r) ? "不回站" : r.out <= S.now && (r.back == null || r.back > S.now) ? "出車中" : r.out > S.now ? "" : "已完成";
          const idx = S.schedule.indexOf(r);
          return `<tr data-ed="${idx}" class="${r.off ? "off" : ""} ${overlapSet.has(r) ? "bad" : ""} ${ui.editRow === idx ? "editing" : ""}"><td>${esc(r.plate)}</td><td>${PD.m2t(r.out)}</td><td>${r.back == null ? "—" : PD.m2t(r.back)}</td><td>${r.route ? routeChip(r.route) : ""}</td><td>${esc(r.note || "")}</td><td class="muted">${state}</td></tr>`;
        }).join("")}</table></div>`;
    $("#sc-import").onclick = () => $("#file-csv").click();
    $("#sc-export").onclick = () => download("時刻表.csv", "\uFEFF" + PD.toCSV(S.schedule), "text/csv");
    $("#sc-demo").onclick = () => {
      S.schedule = PD.demoSchedule(Math.floor(Math.random() * 1e6));
      ensureRoutes();
      ui.offerGen = true;
      invalidate(); render(); toast("已產生新的範例時刻表");
    };
    $("#sc-gen").onclick = generateLayout;
    $("#sc-add").onclick = () => { ui.editRow = "new"; render(); };
    if (ui.newDay) {
      $("#nd-cancel").onclick = () => { ui.newDay = false; render(); };
      $("#nd-go").onclick = () => startNewDay($("#nd-src").value, $("#nd-wash").checked);
    }
    p.querySelectorAll("[data-ed]").forEach((tr) => (tr.onclick = () => { ui.editRow = +tr.dataset.ed; render(); }));
    if (ui.editRow != null) {
      $("#ed-cancel").onclick = () => { ui.editRow = null; render(); };
      $("#ed-save").onclick = () => saveRow(ui.editRow);
      const del = $("#ed-del");
      if (del) del.onclick = () => {
        pushUndo();
        const r = S.schedule.splice(ui.editRow, 1)[0];
        ui.editRow = null; invalidate(); render();
        toast(`已刪除 ${r.plate} ${PD.m2t(r.out)} 的班次`);
      };
    }
    // 車輛狀態
    $("#veh-box").ontoggle = (e) => (ui.vehOpen = e.target.open);
    const vhRead = () => ({ plate: $("#vh-plate").value, status: $("#vh-status").value, to: $("#vh-to").value, scope: $("#vh-scope").value });
    const vhPreview = () => {
      const v = vhRead();
      ui.vehStatus = v.status; ui.vehTo = v.to; ui.vehScope = v.scope;
      const box = $("#vh-preview");
      if (!v.plate) { box.textContent = "選一台車。"; return; }
      const trips = S.schedule.filter((r) => r.plate === v.plate && !r.off && r.out != null && (v.scope === "all" || r.out >= S.now));
      let h = `${esc(v.plate)} 有 ${trips.length} 班${trips.length ? "（" + trips.map((r) => PD.m2t(r.out)).join("、") + "）" : ""}`;
      h += v.to ? ` 會轉給 ${esc(v.to)}。` : trips.length ? " 會停開。" : "。";
      if (v.to) {
        const ov = PD.transferTrips(S.schedule, v.plate, v.to, S.now, v.scope).overlaps;
        if (ov.length) h += `<br><span style="color:${COLOR.badS}">注意：和 ${esc(v.to)} 原有的班次時間重疊：${ov
          .map((o) => `${PD.m2t(o.trip.out)} 對 ${PD.m2t(o.with.out)}–${o.with.back == null ? "不回站" : PD.m2t(o.with.back)}`).join("、")}</span>`;
      }
      if (!VSTAT[v.status].inside && slotOf(v.plate)) h += `<br>${esc(v.plate)} 會從 ${slotOf(v.plate)} 出場。`;
      box.innerHTML = h;
    };
    $("#vh-plate").onchange = () => { ui.vehPlate = $("#vh-plate").value; render(); };
    ["#vh-status", "#vh-to", "#vh-scope"].forEach((q) => ($(q).onchange = vhPreview));
    vhPreview();
    $("#vh-apply").onclick = () => { const v = vhRead(); setVehicle(v.plate, v.status, v.to, v.scope); };
    p.querySelectorAll("[data-vok]").forEach((b) => (b.onclick = () => restoreVehicle(b.dataset.vok, false)));
    p.querySelectorAll("[data-vback]").forEach((b) => (b.onclick = () => restoreVehicle(b.dataset.vback, true)));
    p.querySelectorAll("[data-poff]").forEach((b) => (b.onclick = () => {
      pushUndo();
      const r = PD.setTripsOff(S.schedule, b.dataset.poff, S.now, "rest", true);
      S.schedule = r.rows; invalidate(); render(); toast(`${b.dataset.poff} 的 ${r.count} 班已停開`);
    }));
    p.querySelectorAll("[data-pto]").forEach((b) => (b.onclick = () => {
      // 表單預選這台車、沿用目前狀態，只要選轉給哪台
      const pl = b.dataset.pto;
      Object.assign(ui, { vehOpen: true, vehPlate: pl, vehStatus: vehStatus(pl), vehScope: "rest", vehTo: "" });
      render();
      toast(`請在「車輛狀態」選要轉給哪台車，再按「套用」`);
    }));
    if (ui.offerGen) {
      $("#sc-gen2").onclick = generateLayout;
      $("#sc-nogen").onclick = () => { ui.offerGen = false; render(); };
    }
    const apply = (append) => {
      const r = PD.parseCSV($("#sc-paste").value);
      if (!r.rows.length) { toast("沒有讀到資料"); return; }
      setSchedule(append ? S.schedule.concat(r.rows) : r.rows, r.errors);
    };
    $("#sc-apply").onclick = () => apply(false);
    $("#sc-append").onclick = () => apply(true);
    $("#sc-filter").onchange = (e) => { ui.routeFilter = e.target.value; render(); };
    $("#rt-box").ontoggle = (e) => (ui.routeEdit = e.target.open);
    p.querySelectorAll("[data-rc]").forEach((inp) => (inp.onchange = () => {
      S.routes[+inp.dataset.rc].color = inp.value; render();
    }));
    p.querySelectorAll("[data-rn]").forEach((inp) => (inp.onchange = () => {
      const r = S.routes[+inp.dataset.rn], name = inp.value.trim();
      if (!name || S.routes.some((x) => x !== r && x.name === name)) { toast("名稱不能空白或重複"); render(); return; }
      S.schedule.forEach((row) => { if (row.route === r.name) row.route = name; });
      if (ui.routeFilter === r.name) ui.routeFilter = name;
      r.name = name; invalidate(); render();
    }));
    $("#rt-add").onclick = () => {
      let k = S.routes.length + 1;
      while (S.routes.some((x) => x.name === "路線 " + k)) k++;
      S.routes.push({ name: "路線 " + k, color: PD.ROUTE_COLORS[S.routes.length % PD.ROUTE_COLORS.length] });
      ui.routeEdit = true; render();
    };
  };

  /* ---------- 時鐘：預設跟著電腦時間，也可以手動調整 ----------
     模式存在這台電腦（不跟著規劃檔、不同步給其他人） */
  const CLOCK_KEY = "pd.clock";
  const clockMode = () => (localStorage.getItem(CLOCK_KEY) === "manual" ? "manual" : "real");
  /* 電腦時間換算成營運日的分鐘數：過午夜、第一班出車前算「翌」，到第一班出車前 30 分才換成新的一天 */
  function realNow(prev) {
    const d = new Date();
    const m = d.getHours() * 60 + d.getMinutes();
    return PD.operatingMinute(m);
  }
  /* 自動照時刻表：實際時間模式下，出車時間到就出場、回場時間到就停進第一建議車位；
     現場不同時再手動修正（「動態」分頁）。設定存在這台電腦 */
  const AUTO_KEY = "pd.auto";
  // 多人模式：場站人員不自動處理（由調度員那邊處理，再同步過來），避免多台同時寫入
  const autoOn = () => localStorage.getItem(AUTO_KEY) !== "off" && !document.body.classList.contains("role-yard");
  let autoLog = []; // 最近自動處理的事件（新的在前）
  /* 從 from 推進到 to，照時刻表處理出車、回場、預約洗車。回傳處理的事件 */
  function autoCatchUp(from, to) {
    if (!autoOn() || to <= from) return [];
    const ranges = [[from, to]];
    const events = [];
    let undone = false;
    for (const [a, b] of ranges) {
      if (b <= a) continue;
      const r = PD.simulate(depot, stx(), a + 1, b);
      const ev = r.log.filter((e) => e.type === "out" || e.type === "back" || e.type === "move");
      const changed = ev.length || !!r.washing !== !!S.washing;
      if (!changed) continue;
      if (!undone) { pushUndo(); undone = true; }
      S.occ = r.finalOcc;
      S.washing = r.washing;
      events.push(...ev);
    }
    if (events.length) {
      autoLog = events.map((e) => ({ t: e.t, type: e.type, plate: e.plate, slot: e.slot, from: e.from, lv: e.lv, msg: e.msg })).reverse().concat(autoLog).slice(0, 80);
      invalidate();
    }
    return events;
  }
  function autoToast(events) {
    if (!events.length) return;
    const n = (k) => events.filter((e) => e.type === k).length;
    const bad = events.filter((e) => e.lv === "bad").length;
    toast(`自動照時刻表（到 ${PD.m2t(S.now)}）：出場 ${n("out")} 台、回場 ${n("back")} 台${n("move") ? `、洗車移車 ${n("move")} 台` : ""}${bad ? `，${bad} 件要注意` : ""}。和現場不同請到「動態」修正`);
  }
  function setManualTime(t) {
    if (clockMode() !== "manual") { localStorage.setItem(CLOCK_KEY, "manual"); toast("已改成手動時間；要回到實際時間請按時鐘旁的「改回實際時間」"); }
    S.now = t;
  }
  /* 時鐘從 S.now 走到 t：照時刻表補做出車回場；換了一天（過了換日時間）就換成當天該用的時刻表 */
  function advanceClock(t) {
    const from = S.now, res = { events: [], newDay: false, switched: null };
    // 營運日日期存在這台電腦（不跟著規劃檔、不同步），電腦關機過夜也認得出換了一天
    const today = PD.opDateOf(new Date()), last = localStorage.getItem("pd.opdate");
    localStorage.setItem("pd.opdate", today);
    if (last && last !== today) {
      res.newDay = true;
      res.events = autoCatchUp(from, Math.max(from, PD.dayEnd(S.schedule))); // 前一天剩下的（半夜回場）
      res.switched = switchDaySchedule(new Date());
      res.events = res.events.concat(autoCatchUp(-1, t));
    } else if (t > from) res.events = autoCatchUp(from, t);
    S.now = t;
    return res;
  }
  function clockToast(res, fallback) {
    if (res.newDay) {
      const d = new Date();
      toast(`新的營運日（${d.getMonth() + 1}/${d.getDate()} ${PD.DAY_TYPES[PD.dayTypeOf(d, getHolidays())]}）：${res.switched ? `換成「${res.switched}」時刻表` : "沿用目前的時刻表（沒有標示這一天要用的存檔）"}${res.events.length ? `；自動出場、回場 ${res.events.length} 筆` : ""}`);
    } else if (res.events.length) autoToast(res.events);
    else if (fallback) toast(fallback);
  }
  function useRealClock() {
    localStorage.setItem(CLOCK_KEY, "real");
    invalidate();
    const res = advanceClock(realNow(S.now));
    render();
    clockToast(res, `已改回實際時間 ${PD.m2t(S.now)}`);
  }
  function tickClock() {
    if (clockMode() !== "real" || play.on || anim) return;
    const t = realNow(S.now);
    if (t === S.now) return;
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.id !== "now") return; // 正在輸入，下一輪再更新
    const res = advanceClock(t);
    render();
    clockToast(res);
  }

  /* ---------- 國定假日、依日期選時刻表 ---------- */
  const HOLI_KEY = "pd.holidays";
  function getHolidays() {
    return new Set((localStorage.getItem(HOLI_KEY) || "").split(/\s+/).filter(Boolean));
  }
  /* 依日期換成該用的時刻表（存檔標示的平日、週六、週日、假日版）；沒有標示就不換，回傳存檔名稱 */
  function switchDaySchedule(date) {
    if (document.body.classList.contains("role-yard")) return null; // 多人模式：由調度員端換，再同步過來
    const name = PD.pickSave(getSaves(), PD.dayTypeOf(date, getHolidays()));
    if (S.plan) S.plan = null; // 換日：前一天的回場車位表不能再用
    if (!name) return null;
    const rows = scheduleFromSave(name);
    if (!rows || !rows.length) return null;
    pushUndo();
    S.schedule = rows;
    S.scheduleName = name;
    delete S.demo;
    ensureRoutes();
    invalidate();
    return name;
  }
  /* 明天的時刻表：依明天是平日、週六、週日或假日，取存檔裡標示的那份（一週更新一次）。
     車輛回場時就能判斷明天休班，直接停洗車區。沒有標示就回傳 null（假設明天和今天一樣）。
     送廠、維修、停駛中的車當成明天也不出車 */
  let tomorrowCache = { key: "", rows: null };
  function tomorrowSchedule() {
    const today = PD.opDateOf(new Date());
    const savesRaw = localStorage.getItem(SAVES) || "";
    const key = today + "|" + savesRaw.length + "|" + (localStorage.getItem(HOLI_KEY) || "") + "|" + JSON.stringify(S.vehicles || {});
    if (tomorrowCache.key === key) return tomorrowCache.rows;
    const [y, m, d] = today.split("-").map(Number);
    const date = new Date(y, m - 1, d + 1);
    const saves = getSaves();
    const name = PD.pickSave(saves, PD.dayTypeOf(date, getHolidays()));
    const rows = name ? saves[name].schedule.filter((r) => !r.off && !vehStatus(r.plate)) : null;
    tomorrowCache = { key, rows };
    return rows;
  }
  /* 給引擎用的狀態：多帶明天的時刻表 */
  const stx = (extra) => Object.assign({}, S, { tomorrow: tomorrowSchedule() }, extra || {});

  /* 「新的一天」要準備的是哪一天：中午以後按就是明天，之前是今天 */
  function nextOpDate() {
    const d = new Date();
    if (d.getHours() >= 12) d.setDate(d.getDate() + 1);
    return d;
  }

  /* ---------- 換日、只載入存檔的時刻表 ---------- */
  function scheduleFromSave(name) {
    const sv = getSaves()[name];
    if (!sv || !sv.schedule) return null;
    for (const r of sv.routes || []) if (!S.routes.some((x) => x.name === r.name)) S.routes.push(PD.clone(r));
    return PD.clone(sv.schedule).map((r) => { const n = Object.assign({}, r); delete n.off; delete n.from; return n; });
  }
  function startNewDay(src, clearWash) {
    const rows = src ? scheduleFromSave(src) : S.schedule;
    if (!rows || !rows.length) { toast("這份時刻表是空的"); return; }
    pushUndo();
    S.schedule = rows;
    S.plan = null;
    if (src) S.scheduleName = src;
    delete S.demo;
    ensureRoutes();
    const shop = Object.keys(S.vehicles).filter((p) => vehStatus(p) === "shop");
    S.now = clockMode() === "real" ? realNow(S.now) : PD.dayStart(S.schedule, shop);
    if (clearWash) S.washRes = null;
    ui.newDay = false; ui.editRow = null; ui.selected = null; ui.suggestion = null;
    invalidate(); render();
    const inside = inDepot();
    const outside = PD.platesOf(S.schedule).filter((p) => !inside.has(p) && !shop.includes(p));
    const ev = currentView().ev;
    const msg = [`新的一天：${src ? `「${src}」` : "沿用目前的"}時刻表 ${S.schedule.length} 班，${clockMode() === "real" ? "實際時間" : "時間"} ${PD.m2t(S.now)}`];
    if (outside.length) msg.push(`還沒回場 ${outside.length} 台：${outside.join("、")}`);
    msg.push(ev.conflicts ? `早上會被擋 ${ev.conflicts} 台，建議按「整場重排」` : "早上出車都不會被擋");
    toast(msg.join("；"));
  }
  function loadScheduleOnly(name) {
    const rows = scheduleFromSave(name);
    if (!rows) { toast("這個存檔沒有時刻表"); return; }
    pushUndo();
    S.schedule = rows;
    S.scheduleName = name;
    S.plan = null;
    delete S.demo;
    ensureRoutes();
    ui.editRow = null;
    invalidate(); render();
    toast(`已載入「${name}」的時刻表（${rows.length} 班），停車位置不變`);
  }

  /* ---------- 時刻表單筆編輯 ---------- */
  function saveRow(idx) {
    const plate = $("#ed-plate").value.trim();
    const out = PD.opTime(PD.t2m($("#ed-out").value));
    let back = $("#ed-back").value ? PD.opTime(PD.t2m($("#ed-back").value)) : null;
    if (!plate) { toast("請填車號"); return; }
    if (out == null) { toast("請填出車時間"); return; }
    if (back != null && back <= out) back += 1440; // 隔天回場
    const old = idx === "new" ? {} : S.schedule[idx];
    if (S.schedule.some((r) => r !== old && r.plate === plate && r.out === out)) { toast(`${plate} 已經有 ${PD.m2t(out)} 出車的班次`); return; }
    const row = Object.assign({}, old, { plate, out, back, route: $("#ed-route").value, note: $("#ed-note").value.trim() });
    if ($("#ed-off").checked) row.off = true; else delete row.off;
    if (old.plate && old.plate !== plate) delete row.from;
    pushUndo();
    if (idx === "new") S.schedule.push(row); else S.schedule[idx] = row;
    ensureRoutes();
    ui.editRow = null; invalidate(); render();
    const warn = S.schedule.filter((r) => r !== row && r.plate === plate && !r.off && !row.off && PD.tripsOverlap(r, row));
    toast(`已儲存 ${plate} ${PD.m2t(out)}${warn.length ? `；注意：和 ${plate} 其他 ${warn.length} 班時間重疊` : ""}`);
  }

  /* ---------- 車輛狀態：送廠、維修、停駛 ---------- */
  function setVehicle(plate, status, to, scope) {
    if (!plate) { toast("請選車號"); return; }
    if (to === plate) { toast("不能轉給自己"); return; }
    pushUndo();
    const msg = [];
    if (to) {
      const r = PD.transferTrips(S.schedule, plate, to, S.now, scope);
      S.schedule = r.rows;
      msg.push(`${r.moved.length} 班轉給 ${to}`);
      const n = new Set(r.overlaps.map((o) => o.trip)).size;
      if (n) msg.push(`注意：${n} 班和 ${to} 原有班次時間重疊，請到時刻表調整`);
    } else {
      const r = PD.setTripsOff(S.schedule, plate, S.now, scope, true);
      S.schedule = r.rows;
      if (r.count) msg.push(`${r.count} 班停開`);
    }
    if (vehStatus(plate) !== status) S.vehicles[plate] = { status, since: S.now };
    if (!VSTAT[status].inside) {
      const sl = slotOf(plate);
      if (sl) { delete S.occ[sl]; msg.push(`已從 ${sl} 出場`); }
    }
    ui.vehPlate = ""; ui.vehTo = ""; ui.selected = null;
    invalidate(); render();
    toast(`${plate} ${VSTAT[status].name}${msg.length ? "：" + msg.join("；") : ""}`);
  }
  function restoreVehicle(plate, takeBack) {
    pushUndo();
    const r = PD.setTripsOff(S.schedule, plate, S.now, "rest", false);
    S.schedule = r.rows;
    let back = 0;
    if (takeBack) {
      S.schedule = S.schedule.map((x) => {
        if (x.from !== plate || x.off || x.out < S.now) return x;
        back++;
        const n = Object.assign({}, x, { plate, note: (x.note || "").split("；").filter((s) => s !== `代 ${plate}`).join("；") });
        delete n.from;
        return n;
      });
    }
    delete S.vehicles[plate];
    invalidate(); render();
    const parts = [];
    if (r.count) parts.push(`${r.count} 班恢復出車`);
    if (back) parts.push(`收回 ${back} 班`);
    toast(`${plate} 恢復正常${parts.length ? "：" + parts.join("、") : ""}${slotOf(plate) ? "" : "（還不在場內，回場時用「入庫建議」）"}`);
  }

  /* 時刻表裡出現、但路線清單沒有的名稱，自動加進清單 */
  function ensureRoutes() {
    const names = new Set(S.routes.map((r) => r.name));
    for (const row of S.schedule) {
      if (row.route && !names.has(row.route)) {
        S.routes.push({ name: row.route, color: PD.ROUTE_COLORS[S.routes.length % PD.ROUTE_COLORS.length] });
        names.add(row.route);
      }
    }
  }
  function routeColor(name) {
    const r = name && S.routes.find((x) => x.name === name);
    return r ? r.color : null;
  }
  function routeChip(name) {
    const c = routeColor(name) || "#94a3b8";
    return `<span class="route-chip" style="border-color:${c};color:${c}"><i style="background:${c}"></i>${esc(name)}</span>`;
  }

  function setSchedule(rows, errors) {
    const d = PD.dedupeSchedule(rows);
    rows = d.rows;
    S.schedule = rows;
    S.plan = null;
    delete S.scheduleName;
    delete S.demo;
    ensureRoutes();
    ui.editRow = null;
    ui.offerGen = rows.length > 0;
    invalidate(); render();
    const is = PD.scheduleIssues(rows);
    const parts = [`已匯入 ${rows.length} 班次`];
    if (d.removed) parts.push(`刪掉重複 ${d.removed} 筆`);
    if (errors && errors.length) parts.push(`${errors.length} 行看不懂：${errors.slice(0, 2).join("；")}${errors.length > 2 ? "…（見主控台）" : ""}`);
    if (is.noReturn.length) parts.push(`${is.noReturn.length} 台出車後不回站`);
    if (is.overlaps.length) parts.push(`${is.overlaps.length} 組時間重疊`);
    toast(parts.join("；") + (is.noReturn.length || is.overlaps.length ? "（見時刻表）" : ""));
    if (errors && errors.length) console.warn(errors.join("\n"));
  }

  tabs.wash = function (p) {
    const inWash = depot.washSlots.filter((id) => S.occ[id]);
    const idleWash = inWash.filter((id) => !PD.tripsOf(S.schedule, S.occ[id]).length);
    const wr = S.washRes;
    p.innerHTML = `<h3>洗車區</h3>
      ${idleWash.length ? `<div class="card" style="color:${COLOR.slowS}"><b>今天有 ${idleWash.length} 台休班車停在洗車區</b>：${idleWash.map((id) => `${esc(S.occ[id])}（${id}）`).join("、")}。
        休班車停這裡不影響其他車出入，今天就不安排洗車；真的要洗，先按下面「自動移到其他車位」。</div>` : ""}
      <div class="card">目前狀態：<b>${S.washing ? "洗車中（不能停車）" : "可停車"}</b>
        <div class="row"><button id="w-toggle" class="primary">${S.washing ? "洗車結束，開放停車" : "開始洗車"}</button></div></div>
      ${inWash.length ? `<div class="card"><b>洗車區有 ${inWash.length} 台車</b>：${inWash.map((id) => `${esc(S.occ[id])}（${id}）`).join("、")}
        <div class="row"><button id="w-clear">自動移到其他車位</button></div></div>` : ""}
      <h3>預約洗車時段</h3>
      <div class="muted">設定後，入庫建議只會把預約開始前會開走的車排進洗車區；模擬時會在開始時間移車。</div>
      <div class="row"><input type="time" id="w-from" step="300" value="${wr ? PD.m2t(wr.from) : ""}"> 到
        <input type="time" id="w-to" step="300" value="${wr ? PD.m2t(wr.to) : ""}">
        <button id="w-set">設定</button><button id="w-unset" ${wr ? "" : "disabled"}>清除</button></div>
      <h3>可以洗車的時段</h3>
      <div class="muted">晚上全部回場時洗車區一定要停車。洗車要排在至少 ${depot.washSlots.length} 台車在外面的時段。</div>
      <div class="row"><button id="w-calc">依時刻表計算</button></div>
      <div id="w-result">${sim ? (sim.idleInWash && sim.idleInWash.length ? `無（休班車 ${sim.idleInWash.map(esc).join("、")} 停在洗車區，今天不洗車）` : sim.washWindows.map((w) => PD.m2t(w.from) + "–" + PD.m2t(w.to)).join("、") || "無") : ""}</div>`;
    $("#w-toggle").onclick = () => {
      pushUndo();
      S.washing = !S.washing;
      invalidate(); render();
      if (S.washing && depot.washSlots.some((id) => S.occ[id])) toast("洗車區還有車，請移走");
    };
    const c = $("#w-clear");
    if (c) c.onclick = () => {
      pushUndo();
      const plates = depot.washSlots.filter((id) => S.occ[id]).map((id) => { const p = S.occ[id]; delete S.occ[id]; return p; });
      const moved = [];
      for (const plate of plates) {
        const r = PD.suggest(depot, stx({ washing: true }), plate, S.now);
        if (r.list.length) { S.occ[r.list[0].slot] = plate; moved.push(`${plate}→${r.list[0].slot}`); }
        else toast(`${plate} 沒有空位可移`);
      }
      invalidate(); render();
      if (moved.length) toast("已移動：" + moved.join("、"));
    };
    $("#w-set").onclick = () => {
      const f = PD.t2m($("#w-from").value), t = PD.t2m($("#w-to").value);
      if (f == null || t == null || t <= f) { toast("請填寫正確的開始和結束時間"); return; }
      S.washRes = { from: f, to: t }; invalidate(); render(); toast("已設定預約洗車");
    };
    $("#w-unset").onclick = () => { S.washRes = null; invalidate(); render(); };
    $("#w-calc").onclick = () => {
      sim = PD.simulate(depot, stx(), S.now);
      render();
    };
  };

  tabs.saves = function (p) {
    const saves = getSaves();
    const names = Object.keys(saves).sort();
    p.innerHTML = `<h3>儲存規劃</h3>
      <div class="muted">存下目前的停車配置、時刻表、場站設定，之後可以重複使用（例如平日版、假日版）。存在這台電腦的瀏覽器裡。</div>
      <div class="row"><input id="sv-name" placeholder="名稱，例如：平日版" size="16"><button id="sv-save" class="primary">儲存</button></div>
      ${names.length ? `<table><tr><th>名稱</th><th>儲存時間</th><th></th></tr>${names
        .map((n) => `<tr><td>${esc(n)}</td><td class="muted">${esc(saves[n].savedAt || "")}</td><td>
          <select data-dt="${esc(n)}" title="哪一種日子用這份時刻表（換日時自動換）"><option value="">用於…</option>${Object.keys(PD.DAY_TYPES)
            .map((k) => `<option value="${k}" ${saves[n].dayType === k ? "selected" : ""}>${PD.DAY_TYPES[k]}</option>`).join("")}</select>
          <button data-load="${esc(n)}" title="時刻表、停車位置、場站設定全部換成存檔">全部載入</button>
          <button data-sched="${esc(n)}" title="只換時刻表，停車位置不變">只載入時刻表</button> <button class="danger" data-del="${esc(n)}">刪除</button></td></tr>`).join("")}</table>` : `<div class="muted">還沒有存檔。</div>`}
      <h3 style="margin-top:16px">平日、週六、週日、假日</h3>
      <div class="muted">在上面每份存檔選「用於」平日、週六、週日或假日。實際時間模式下，過了換日時間（04:00）會自動換成當天的時刻表；沒有週六、週日版就用平日版，沒有假日版就用週日版。</div>
      <label>國定假日（一行一個日期，例如 2027-01-01）<textarea id="sv-holi" rows="4" placeholder="2027-01-01">${[...getHolidays()].sort().join("\n")}</textarea></label>
      <div class="row"><button id="sv-holi-save">儲存假日</button><span class="muted">今天是 ${PD.DAY_TYPES[PD.dayTypeOf(new Date(), getHolidays())]}${(() => { const n = PD.pickSave(saves, PD.dayTypeOf(new Date(), getHolidays())); return n ? `，用「${esc(n)}」` : "，還沒有指定時刻表"; })()}</span></div>
      <h3 style="margin-top:16px">檔案</h3>
      <div class="muted">匯出成檔案可以備份，或給另一台電腦使用。</div>
      <div class="row"><button id="sv-export">匯出目前規劃</button><button id="sv-import">匯入規劃檔</button></div>
      <h3 style="margin-top:16px">重設</h3>
      <div class="row"><button id="sv-reset" class="danger">清除現況，回到範例資料</button></div>`;
    $("#sv-save").onclick = () => {
      const n = $("#sv-name").value.trim();
      if (!n) { toast("請輸入名稱"); return; }
      const all = getSaves();
      all[n] = Object.assign(PD.clone(S), { savedAt: new Date().toLocaleString("zh-TW") });
      localStorage.setItem(SAVES, JSON.stringify(all));
      render(); toast(`已儲存「${n}」`);
    };
    p.querySelectorAll("[data-load]").forEach((b) => (b.onclick = () => {
      pushUndo();
      applyState(getSaves()[b.dataset.load]);
      toast(`已載入「${b.dataset.load}」`);
    }));
    p.querySelectorAll("[data-sched]").forEach((b) => (b.onclick = () => loadScheduleOnly(b.dataset.sched)));
    p.querySelectorAll("[data-dt]").forEach((sel) => (sel.onchange = () => {
      const all = getSaves();
      if (!all[sel.dataset.dt]) return;
      if (sel.value) all[sel.dataset.dt].dayType = sel.value; else delete all[sel.dataset.dt].dayType;
      localStorage.setItem(SAVES, JSON.stringify(all));
      render();
      toast(sel.value ? `「${sel.dataset.dt}」用於${PD.DAY_TYPES[sel.value]}` : `「${sel.dataset.dt}」不指定日子`);
    }));
    $("#sv-holi-save").onclick = () => {
      const bad = [], days = [];
      for (const x of $("#sv-holi").value.split(/[\s,，]+/).filter(Boolean)) {
        const m = x.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
        if (m) days.push(`${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`); else bad.push(x);
      }
      localStorage.setItem(HOLI_KEY, [...new Set(days)].sort().join("\n"));
      render();
      toast(`已儲存 ${new Set(days).size} 個假日${bad.length ? `；看不懂：${bad.join("、")}` : ""}`);
    };
    p.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => {
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "確定刪除？"; return; }
      const all = getSaves(); delete all[b.dataset.del];
      localStorage.setItem(SAVES, JSON.stringify(all)); render();
    }));
    $("#sv-export").onclick = () => download(`停車規劃-${PD.m2t(S.now).replace(":", "")}.json`, JSON.stringify(S, null, 2), "application/json");
    $("#sv-import").onclick = () => $("#file-json").click();
    $("#sv-reset").onclick = (e) => {
      const b = e.target;
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "確定清除？（存檔不受影響）"; return; }
      pushUndo(); S = freshState(); invalidate(); ui.suggestion = null; ui.selected = null; render(); toast("已回到範例資料");
    };
  };

  tabs.depot = function (p) {
    p.innerHTML = `<h3>場站設定</h3>
      <div class="muted">其他站點可以複製這份設定修改。主要欄位：
        <ul style="margin:4px 0;padding-left:18px">
          <li><code>kind: "row"</code> 一排獨立車位；<code>"lanes"</code> 多條前後堆疊的車道</li>
          <li><code>frontRow.blockedBy</code> 哪個車位擋住哪幾條車道的前排</li>
          <li><code>sideExit</code> 斜出：前排左右相鄰都空時可出，<code>cost</code> 為來回次數</li>
          <li><code>queue: true</code> 單一車道前後排，前面的車先出</li>
          <li><code>blocks</code> 這區有車時擋住哪些區；<code>softBlockedBy</code> 哪區停滿時會變慢</li>
          <li><code>type</code>：normal 一般、wash 洗車區、staging 出口待發</li>
          <li><code>layout</code> 圖上的位置與大小</li>
        </ul></div>
      <textarea id="dp-json" rows="22">${esc(JSON.stringify(S.depotCfg, null, 2))}</textarea>
      <div class="row"><button id="dp-apply" class="primary">套用</button><button id="dp-default">還原預設（總站）</button></div>`;
    const apply = (cfg) => {
      try {
        const d = PD.buildDepot(cfg);
        pushUndo();
        S.depotCfg = cfg; depot = d;
        for (const id of Object.keys(S.occ)) if (!d.slots[id]) delete S.occ[id];
        invalidate(); render(); toast("已套用場站設定");
      } catch (e) { toast("設定有誤：" + e.message); }
    };
    $("#dp-apply").onclick = () => {
      let cfg;
      try { cfg = JSON.parse($("#dp-json").value); } catch (e) { toast("JSON 格式錯誤：" + e.message); return; }
      apply(cfg);
    };
    $("#dp-default").onclick = () => apply(PD.clone(PD.DEFAULT_DEPOT));
  };

  function getSaves() {
    try { return JSON.parse(localStorage.getItem(SAVES) || "{}"); } catch (e) { return {}; }
  }
  function applyState(st) {
    S = PD.clone(st);
    delete S.savedAt;
    upgradeDepot(S);
    depot = PD.buildDepot(S.depotCfg);
    ui.suggestion = null; ui.selected = null;
    invalidate(); render();
  }
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- 依班表產生停車配置（收班後全部回場） ---------- */
  function generateLayout() {
    if (!S.schedule.length) { toast("時刻表是空的，請先匯入"); return; }
    const shop = Object.keys(S.vehicles).filter((p) => vehStatus(p) === "shop");
    const r = PD.layoutFromSchedule(depot, S.schedule, { washRes: S.washRes, exclude: shop });
    const placed = new Set(Object.values(r.occ).filter(Boolean));
    const dropped = [...inDepot()].filter((p) => !placed.has(p) && !r.plates.includes(p));
    pushUndo();
    S.occ = r.occ;
    const real = clockMode() === "real";
    if (!real) S.now = r.t;
    const wasWashing = S.washing;
    S.washing = false;
    ui.offerGen = false; ui.selected = null; ui.suggestion = null;
    invalidate(); render();
    const msg = [`已依時刻表排入 ${placed.size} 台（依 ${PD.m2t(r.t)} 第一班出車前的狀態排）${real ? "，時鐘維持實際時間" : `，時間設為 ${PD.m2t(r.t)}`}`];
    if (r.unplaced.length) msg.push(`車位不夠，${r.unplaced.length} 台排不進去：${r.unplaced.join("、")}`);
    else msg.push(`被擋 ${r.ev.conflicts} 台、斜出 ${r.ev.slow} 台`);
    if (dropped.length) msg.push(`時刻表沒有的 ${dropped.length} 台已移出場內`);
    if (wasWashing) msg.push("洗車狀態已關閉");
    toast(msg.join("；") + "。不滿意可按「復原」");
  }

  /* ---------- 整場重排 ---------- */
  function rearrange() {
    const plates = [...inDepot()];
    const dm = PD.depMapAt(S.schedule, plates, S.now, tomorrowSchedule());
    const opts = { washing: S.washing, washRes: S.washRes, origin: Object.assign({}, S.occ) };
    const before = PD.evaluate(depot, S.occ, dm);
    const beforeCost = PD.totalCost(depot, S.occ, dm, opts);
    const r = PD.rearrange(depot, plates, dm, opts);
    if (r.unplaced.length || r.cost >= beforeCost || !r.moved.length) {
      toast(r.unplaced.length ? `有 ${r.unplaced.length} 台排不進去，維持原狀` : "目前的停法已經是最好的，不用移動");
      return;
    }
    const moved = r.moved;
    pushUndo();
    S.occ = r.occ;
    invalidate();
    ui.selected = null;
    const after = PD.evaluate(depot, S.occ, dm);
    render();
    toast(`已重排：移動 ${moved.length} 台；需移車 ${before.moves}→${after.moves}、斜出 ${before.slow}→${after.slow}。不滿意可按「復原」`);
  }

  /* ---------- 分享 ---------- */
  function shareText(view) {
    const occ = view.occ, ev = view.ev;
    const fmt = (id) => {
      const p = occ[id];
      if (!p) return `${id.replace(/^B\d-/, "")} 空`;
      const r = ev.byPlate[p];
      const rt = view.route[p] ? " " + view.route[p] : "";
      return `${id.replace(/^B\d-/, "")} ${p}(${r && isFinite(r.dep) ? PD.m2t(r.dep) : "—"}${rt})`;
    };
    const lines = [`【${depot.name} 停車配置】${PD.m2t(view.t)}${S.washing ? "（洗車中）" : ""}`];
    for (const z of depot.cfg.zones) {
      const ids = depot.zones[z.id];
      if (z.kind === "lanes") {
        for (let d = 1; d <= z.depth; d++) {
          const row = ids.filter((id) => depot.slots[id].row === d);
          lines.push(`${z.name}${d === 1 ? "前排" : d === 2 ? "後排" : "第" + d + "排"}：${row.map(fmt).join("、")}`);
        }
      } else lines.push(`${z.name}：${ids.map(fmt).join("、")}`);
    }
    const probs = Object.values(ev.byPlate).filter((r) => isFinite(r.dep) && (!r.ok || r.cost > 1)).sort((a, b) => a.dep - b.dep);
    if (probs.length) {
      lines.push("", "⚠ 需注意：");
      for (const r of probs) {
        lines.push(!r.ok
          ? `・${PD.m2t(r.dep)} ${r.plate} 被 ${r.blockers.map((b) => b.plate).join("、")} 擋住（需移車 ${r.blockers.length} 次）`
          : `・${PD.m2t(r.dep)} ${r.plate} 需斜出`);
      }
    } else lines.push("", "✅ 所有車都能直出");
    return lines.join("\n");
  }

  function openShare() {
    const view = currentView();
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("xmlns", NS);
    svg.setAttribute("viewBox", "0 0 1000 520");
    svg.setAttribute("width", "2000");
    svg.setAttribute("height", "1040");
    drawMap(svg, view, { plain: true, title: `${depot.name}　${PD.m2t(view.t)}` });
    const data = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const head = 90;
      const cv = document.createElement("canvas");
      cv.width = 2000; cv.height = 1040 + head;
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = "#111827";
      ctx.font = "bold 44px 'Noto Sans TC','Microsoft JhengHei',sans-serif";
      ctx.fillText(`${depot.name} 停車配置　${PD.m2t(view.t)}${S.washing ? "（洗車中）" : ""}`, 40, 60);
      ctx.font = "30px 'Noto Sans TC','Microsoft JhengHei',sans-serif";
      ctx.fillStyle = view.ev.conflicts ? "#dc2626" : "#16a34a";
      ctx.textAlign = "right";
      ctx.fillText(view.ev.conflicts ? `⚠ 會被擋 ${view.ev.conflicts} 台` : "✅ 全部可直出", 1960, 60);
      ctx.drawImage(img, 0, head);
      ctx.textAlign = "left";
      ctx.fillStyle = "#94a3b8";
      ctx.font = "22px 'Noto Sans TC','Microsoft JhengHei',sans-serif";
      ctx.fillText("© 2026 maxi119 場站停車調度", 40, cv.height - 18);
      cv.toBlob((blob) => {
        shareBlob = blob;
        $("#share-img").src = URL.createObjectURL(blob);
      });
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(data);
    $("#share-text").value = shareText(view);
    $("#modal").hidden = false;
  }
  let shareBlob = null;

  /* ---------- 時間軸與動畫 ---------- */
  function slotCenter(id) {
    const s = depot.slots[id];
    return { x: s.x + s.w / 2, y: s.y + s.h / 2 };
  }
  function aislePoint(id) {
    const ent = depot.cfg.entrance || { x: 8, y: 228 };
    const c = slotCenter(id);
    return { x: Math.max(40, Math.min(820, c.x)), y: ent.y };
  }
  function exitPoint() {
    const ent = depot.cfg.entrance || { x: 8, y: 228 };
    return { x: ent.x + 4, y: ent.y };
  }
  /* 沿通道走的路線：車位 → 通道 → 出入口（回場反過來；移車是車位 → 通道 → 車位） */
  function routeOf(e) {
    if (!e.slot || !depot.slots[e.slot]) return null;
    if (e.type === "out") return [slotCenter(e.slot), aislePoint(e.slot), exitPoint()];
    if (e.type === "back") return [exitPoint(), aislePoint(e.slot), slotCenter(e.slot)];
    if (e.type === "move" && e.from && depot.slots[e.from]) return [slotCenter(e.from), aislePoint(e.from), aislePoint(e.slot), slotCenter(e.slot)];
    return null;
  }
  function pointOn(path, p) {
    const seg = [];
    let total = 0;
    for (let i = 1; i < path.length; i++) {
      const d = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      seg.push(d); total += d;
    }
    let dist = total * p;
    for (let i = 0; i < seg.length; i++) {
      if (dist <= seg[i] || i === seg.length - 1) {
        const k = seg[i] ? Math.min(1, dist / seg[i]) : 1;
        const a = path[i], b = path[i + 1];
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
      dist -= seg[i];
    }
    return path[path.length - 1];
  }
  function drawMovingCar(svg, a, font) {
    const ease = a.p < 0.5 ? 2 * a.p * a.p : 1 - Math.pow(-2 * a.p + 2, 2) / 2;
    const pt = pointOn(a.path, ease);
    const fill = a.lv === "bad" ? COLOR.bad : a.lv === "warn" ? COLOR.slow : COLOR.ok;
    const stroke = a.lv === "bad" ? COLOR.badS : a.lv === "warn" ? COLOR.slowS : COLOR.okS;
    el("polyline", { points: a.path.map((q) => `${q.x},${q.y}`).join(" "), fill: "none", stroke: COLOR.sel, "stroke-width": 2, "stroke-dasharray": "3 5", opacity: 0.6 }, svg);
    const g = el("g", {}, svg);
    el("rect", { x: pt.x - 22, y: pt.y - 12, width: 44, height: 24, rx: 6, fill, stroke, "stroke-width": 2.5 }, g);
    el("text", { x: pt.x, y: pt.y + 4.5, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: COLOR.text, "font-family": font }, g, a.plate);
  }

  function stopPlay() {
    play.on = false;
    cancelAnimationFrame(play.raf);
    clearTimeout(play.timer);
    if (anim) { anim = null; if (replay) replay.after = true; }
  }
  function showStep(i) {
    if (!sim || !sim.log.length) return;
    i = Math.max(0, Math.min(sim.log.length - 1, i));
    replay = { idx: i, entry: sim.log[i], after: false };
    ui.selected = null;
    render();
  }
  function nextIndex(from) {
    for (let i = from + 1; i < sim.log.length; i++) if (!(ui.simOnly && sim.log[i].lv === "ok")) return i;
    return -1;
  }
  /* 播放一步：有路線的事件畫出車輛移動，結束後接下一步 */
  function animateStep(i) {
    if (!sim) return;
    const e = sim.log[i];
    replay = { idx: i, entry: e, after: false };
    ui.selected = null;
    const path = routeOf(e);
    const done = () => {
      anim = null;
      replay.after = true;
      render();
      if (!play.on) return;
      const n = nextIndex(i);
      if (n < 0) { play.on = false; render(); toast("播放完畢"); return; }
      play.timer = setTimeout(() => animateStep(n), 120 / play.speed);
    };
    if (!path) {
      render();
      play.timer = setTimeout(done, 500 / play.speed);
      return;
    }
    anim = { hideSlot: e.slot, path, plate: e.plate, lv: e.lv, p: 0 };
    render();
    const dur = 1000 / play.speed, start = performance.now();
    const frame = (now) => {
      if (!anim) return;
      anim.p = Math.min(1, (now - start) / dur);
      renderMapOnly();
      if (anim.p < 1) play.raf = requestAnimationFrame(frame);
      else done();
    };
    play.raf = requestAnimationFrame(frame);
  }

  function renderTimeline() {
    const bar = $("#replay-bar");
    if (!sim || !sim.log.length) { bar.hidden = true; return; }
    bar.hidden = false;
    const n = sim.log.length, idx = replay ? replay.idx : -1;
    const e = replay ? replay.entry : null;
    const t0 = sim.t0, t1 = sim.tEnd, total = depot.order.length;
    const X = (t) => 10 + ((t - t0) / (t1 - t0)) * 980;
    const Y = (c) => 40 - (c / total) * 34;

    /* 場內車數的階梯線 */
    let c = Object.keys(sim.startOcc).length;
    let d = `M ${X(t0)} ${Y(c)}`;
    for (const x of sim.log) {
      const after = Object.keys(x.snap).length - (x.type === "out" ? 1 : 0);
      if (after !== c) { d += ` H ${X(x.t)} V ${Y(after)}`; c = after; }
    }
    d += ` H ${X(t1)}`;
    let ticks = "";
    for (let h = Math.ceil(t0 / 120) * 2; h * 60 <= t1; h += 2) {
      const x = X(h * 60);
      ticks += `<line x1="${x}" y1="4" x2="${x}" y2="40" stroke="#e2e8f0"/><text x="${x}" y="51" font-size="10" fill="#64748b" text-anchor="middle">${String(h).padStart(2, "0")}:00</text>`;
    }
    const marks = sim.log.map((x) => x.lv === "ok" ? "" :
      `<circle cx="${X(x.t)}" cy="4" r="3" fill="${x.lv === "bad" ? COLOR.badS : COLOR.slowS}"/>`).join("");
    const cur = e ? `<line x1="${X(e.t)}" y1="0" x2="${X(e.t)}" y2="42" stroke="${COLOR.sel}" stroke-width="2.5"/>` : "";

    bar.innerHTML = `
      <div class="tl-row">
        <button id="tl-prev" title="上一步">⏮</button>
        <button id="tl-play" class="primary">${play.on ? "⏸ 暫停" : "▶ 播放"}</button>
        <button id="tl-next" title="下一步（含動畫）">⏭</button>
        <select id="tl-speed" title="播放速度">${[1, 2, 4, 8].map((v) => `<option value="${v}" ${play.speed === v ? "selected" : ""}>${v} 倍速</option>`).join("")}</select>
        <b class="tl-time">${e ? PD.m2t(e.t) : PD.m2t(t0)}</b>
        <span class="tl-msg lv-${e ? e.lv : "ok"}">${e ? esc(e.msg) : `模擬從 ${PD.m2t(t0)} 開始，按「播放」看整天的變化`}</span>
        ${replay ? `<button id="tl-exit">返回現況</button>` : ""}
      </div>
      <svg id="tl-chart" viewBox="0 0 1000 54" aria-label="場內車數時間軸">
        <text x="0" y="51" font-size="9" fill="#64748b">場內車數</text>
        ${ticks}
        <path d="${d}" fill="none" stroke="#0f766e" stroke-width="2"/>
        ${marks}${cur}
      </svg>
      <input type="range" id="tl-range" min="0" max="${n - 1}" value="${Math.max(0, idx)}">`;

    $("#tl-play").onclick = () => {
      if (play.on) { stopPlay(); render(); return; }
      play.on = true;
      const startAt = idx < 0 || idx >= n - 1 ? nextIndex(-1) : nextIndex(idx);
      if (startAt < 0) { play.on = false; return; }
      animateStep(startAt);
    };
    $("#tl-prev").onclick = () => { stopPlay(); showStep(idx - 1); };
    $("#tl-next").onclick = () => {
      stopPlay();
      const ni = nextIndex(idx);
      if (ni >= 0) animateStep(ni);
    };
    $("#tl-speed").onchange = (ev) => (play.speed = +ev.target.value);
    $("#tl-range").oninput = (ev) => { stopPlay(); showStep(+ev.target.value); };
    $("#tl-chart").onclick = (ev) => {
      const r = ev.currentTarget.getBoundingClientRect();
      const t = t0 + ((ev.clientX - r.left) / r.width * 1000 - 10) / 980 * (t1 - t0);
      let best = 0;
      sim.log.forEach((x, i) => { if (Math.abs(x.t - t) < Math.abs(sim.log[best].t - t)) best = i; });
      stopPlay(); showStep(best);
    };
    const ex = $("#tl-exit");
    if (ex) ex.onclick = () => { stopPlay(); replay = null; render(); };
  }

  /* ---------- 主繪製 ---------- */
  function renderMapOnly() {
    drawMap($("#map"), currentView());
  }
  function render() {
    save();
    const view = currentView();
    renderHeader(view);
    drawMap($("#map"), view);
    renderSelection(view);
    $("#route-legend").innerHTML = S.routes.length
      ? `<span class="muted">車位上方色帶＝下一班路線：</span>` + S.routes.map((r) => routeChip(r.name)).join("") : "";
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === ui.tab));
    // 「衝突」分頁的紅點：會被擋的車＋應已出車還在場內的車
    const cfN = view.ev.conflicts + (view.overdue ? view.overdue.size : 0);
    const cfTab = document.querySelector('.tabs [data-tab="conflicts"]');
    cfTab.innerHTML = "衝突" + (cfN ? `<span class="tab-dot">${cfN}</span>` : "");
    cfTab.title = cfN ? `會被擋 ${view.ev.conflicts} 台${view.overdue && view.overdue.size ? `、應已出車 ${view.overdue.size} 台` : ""}` : "";
    const panel = $("#panel");
    const sc0 = panel.querySelector(".scroll");
    const keep = { p: panel.scrollTop, s: sc0 ? sc0.scrollTop : 0 };
    tabs[ui.tab](panel, view);
    panel.scrollTop = keep.p;
    const sc = panel.querySelector(".scroll");
    if (sc) {
      sc.scrollTop = keep.s;
      const row = sc.querySelector("tr.sel");
      if (row && play.on && (row.offsetTop < sc.scrollTop || row.offsetTop > sc.scrollTop + sc.clientHeight - 40)) {
        sc.scrollTop = row.offsetTop - sc.clientHeight / 2;
      }
    }
  }

  /* ---------- 事件 ---------- */
  function bind() {
    let drag = null, suppressClick = false;
    const svg = $("#map");
    svg.addEventListener("click", (e) => {
      if (suppressClick) { suppressClick = false; return; }
      const g = e.target.closest(".slot");
      if (g) onSlotClick(g.dataset.slot);
    });
    /* 拖曳車輛：放到空位＝移動，放到另一台車＝對調 */
    svg.addEventListener("pointerdown", (e) => {
      if (replay || anim || ui.inv || e.button !== 0) return;
      const g = e.target.closest(".slot");
      const id = g && g.dataset.slot;
      if (!id || !S.occ[id]) return;
      drag = { id, plate: S.occ[id], x0: e.clientX, y0: e.clientY, ghost: null };
    });
    const svgPoint = (e) => {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      return pt.matrixTransform(svg.getScreenCTM().inverse());
    };
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (!drag.ghost) {
        if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
        const ns = "http://www.w3.org/2000/svg";
        const g = document.createElementNS(ns, "g");
        g.setAttribute("pointer-events", "none");
        g.innerHTML = `<rect x="-34" y="-15" width="68" height="30" rx="5" fill="#0ea5e9" opacity="0.85"/>
          <text x="0" y="5" text-anchor="middle" font-size="14" font-weight="700" fill="#fff">${esc(drag.plate)}</text>`;
        svg.appendChild(g);
        drag.ghost = g;
        ui.selected = drag.plate;
      }
      const p = svgPoint(e);
      drag.ghost.setAttribute("transform", `translate(${p.x},${p.y})`);
    });
    window.addEventListener("pointerup", (e) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.ghost) return; // 沒有拖動，當成一般點擊
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
      d.ghost.remove();
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const g = hit && hit.closest && hit.closest("#map .slot");
      if (!g || g.dataset.slot === d.id || !moveOrSwap(d.plate, g.dataset.slot)) render();
    });
    document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { ui.tab = b.dataset.tab; render(); }));
    $("#now").onchange = (e) => {
      const t = PD.t2m(e.target.value);
      if (t != null) { setManualTime(t); invalidate(); render(); }
    };
    document.querySelectorAll("[data-step]").forEach((b) => (b.onclick = () => {
      setManualTime(Math.max(0, Math.min(PD.dayEnd(S.schedule), S.now + +b.dataset.step)));
      invalidate(); render();
    }));
    $("#btn-advance").onclick = () => {
      const to = Math.min(PD.dayEnd(S.schedule), S.now + 30);
      if (to <= S.now) return;
      const r = PD.simulate(depot, stx(), S.now + 1, to);
      pushUndo();
      if (clockMode() === "real") localStorage.setItem(CLOCK_KEY, "manual");
      S.occ = r.finalOcc;
      S.now = to;
      invalidate(); render();
      const outs = r.log.filter((e) => e.type === "out").length, backs = r.log.filter((e) => e.type === "back").length;
      const bad = r.log.filter((e) => e.lv === "bad").length;
      toast(`推進到 ${PD.m2t(to)}：出車 ${outs} 台、回場 ${backs} 台${bad ? `，${bad} 件要注意（見「模擬出車」）` : ""}`);
    };
    $("#btn-rearrange").onclick = rearrange;
    $("#btn-clock").onclick = () => { if (clockMode() === "manual") useRealClock(); };
    $("#btn-newday").onclick = () => { ui.tab = "schedule"; ui.newDay = true; ui.editRow = null; render(); };
    $("#btn-undo").onclick = () => {
      const u = undoStack.pop();
      if (!u) return;
      const keepNow = clockMode() === "real" ? S.now : null; // 實際時間不倒退，免得自動處理重做一次
      Object.assign(S, JSON.parse(u));
      if (keepNow != null) S.now = keepNow;
      depot = PD.buildDepot(S.depotCfg);
      ui.editRow = null; ui.impact = null;
      invalidate(); render(); toast("已復原");
    };
    $("#btn-share").onclick = openShare;
    $("#share-close").onclick = () => ($("#modal").hidden = true);
    $("#modal").onclick = (e) => { if (e.target.id === "modal") $("#modal").hidden = true; };
    $("#share-download").onclick = () => {
      if (!shareBlob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(shareBlob);
      a.download = `停車配置-${PD.m2t(currentView().t).replace(":", "")}.png`;
      a.click();
    };
    $("#share-copyimg").onclick = async () => {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": shareBlob })]);
        toast("已複製圖片，可以直接貼到 LINE");
      } catch (e) { toast("這個瀏覽器不能直接複製圖片，請改用「下載圖片」"); }
    };
    $("#share-copytext").onclick = async () => {
      try { await navigator.clipboard.writeText($("#share-text").value); toast("已複製文字"); }
      catch (e) { $("#share-text").select(); document.execCommand("copy"); toast("已複製文字"); }
    };
    $("#file-csv").onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      f.text().then((txt) => {
        const r = PD.parseCSV(txt);
        if (!r.rows.length) { toast("檔案裡沒有讀到班次"); return; }
        setSchedule(r.rows, r.errors);
      });
      e.target.value = "";
    };
    $("#file-json").onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      f.text().then((txt) => {
        try {
          const st = JSON.parse(txt);
          if (!st.depotCfg || !st.schedule || !st.occ) throw new Error("不是規劃檔");
          pushUndo(); applyState(st); toast("已匯入規劃");
        } catch (err) { toast("匯入失敗：" + err.message); }
      });
      e.target.value = "";
    };
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("#modal").hidden) $("#modal").hidden = true;
        else if (ui.inv) { ui.inv = null; render(); }
        else if (ui.impact) { ui.impact = null; render(); }
        else { stopPlay(); ui.selected = null; ui.moveMode = false; ui.suggestion = null; replay = null; render(); }
      }
    });
  }

  /* 給 js/sync.js（多人同步）使用的介面 */
  window.PDApp = {
    getState: () => S,
    /* 套用伺服器傳來的狀態；保留自己的「現在時間」與畫面操作 */
    applyRemote(st) {
      const now = S.now;
      S = PD.clone(st);
      S.now = now;
      upgradeDepot(S);
      depot = PD.buildDepot(S.depotCfg);
      if (ui.selected && !slotOf(ui.selected)) { ui.selected = null; ui.moveMode = false; }
      if (ui.suggestion && slotOf(ui.suggestion.plate)) ui.suggestion = null;
      ui.editRow = null;
      ui.impact = null; ui.newDay = false;
      undoStack = [];
      invalidate();
      render();
    },
    toast,
  };

  load();
  bind();
  let bootRes = null;
  if (clockMode() === "real") bootRes = advanceClock(realNow(S.now));
  render();
  if (bootRes) clockToast(bootRes);
  setInterval(tickClock, 15000);
})();
