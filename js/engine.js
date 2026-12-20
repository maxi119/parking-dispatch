/* Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。 */
/* 調度引擎：出車檢查、衝突評估、入庫建議、整場重排、模擬（見 PLAN.md 第 3、4 節） */
(function (root) {
  "use strict";
  const PD = (root.PD = root.PD || {});

  PD.WEIGHTS = { conflict: 100, move: 50, slow: 10, soft: 3, staging: 30, wash: 6, idleWash: 30, washRes: 60, depth: 4, relocate: 20, planned: 8 };

  /* ---------- 時間 ---------- */
  PD.t2m = function (s) {
    if (s == null) return null;
    s = String(s).trim();
    if (!s) return null;
    const m = s.match(/^(\d{1,2})[:：]?(\d{2})$/);
    if (!m || +m[1] > 47 || +m[2] > 59) return null;
    return +m[1] * 60 + +m[2];
  };
  PD.m2t = function (m) {
    if (m == null || !isFinite(m)) return "—";
    const day = Math.floor(m / 1440);
    const r = ((m % 1440) + 1440) % 1440;
    const s = String(Math.floor(r / 60)).padStart(2, "0") + ":" + String(r % 60).padStart(2, "0");
    return day > 0 ? "翌" + s : s;
  };

  /* ---------- 時刻表 ---------- */
  /* 換日時間：早於 04:00 的時間算前一個營運日的「翌」（例如 00:30 出車＝翌 00:30） */
  PD.DAY_CUTOFF = 240;
  PD.opTime = (m) => (m != null && m < PD.DAY_CUTOFF ? m + 1440 : m);
  PD.platesOf = (schedule) => [...new Set(schedule.map((r) => r.plate))].sort();
  /* off: true 的班次是停開（車輛停駛、維修、送廠且沒有轉給別台），引擎一律略過 */
  PD.tripsOf = (schedule, plate) =>
    schedule.filter((r) => r.plate === plate && r.out != null && !r.off).sort((a, b) => a.out - b.out);

  /* 一天的結束：24:00，或最晚回場（半夜才回場的車）時間 */
  PD.dayEnd = (schedule) => Math.max(1440, ...schedule.filter((r) => !r.off && r.back != null).map((r) => r.back));
  /* 一天的開始：第一班出車前 30 分（不早於 00:00，取 5 分整） */
  PD.dayStart = function (schedule, exclude) {
    const ex = new Set(exclude || []);
    const outs = schedule.filter((r) => !r.off && r.out != null && !ex.has(r.plate)).map((r) => r.out);
    const first = outs.length ? Math.min(...outs) : PD.t2m("05:00");
    return Math.max(0, Math.floor((first - 30) / 5) * 5);
  };

  /* 時鐘時間（0–1439）換算成營運日分鐘：00:00–03:59 算前一個營運日的「翌」 */
  PD.operatingMinute = (m) => (m < PD.DAY_CUTOFF ? m + 1440 : m);
  /* 營運日的日期：04:00 以前算前一天 */
  PD.opDateOf = (d) => PD.ymd(new Date(d.getTime() - PD.DAY_CUTOFF * 60000));

  /* 兩個班次時間重疊（回場空白＝連班不回站，視為到當天結束） */
  const tripEnd = (r) => (r.back != null ? r.back : 1440);
  PD.tripsOverlap = (a, b) => a.out < tripEnd(b) && b.out < tripEnd(a);

  /* 班次轉給另一台車：scope "rest" 只轉時間 t 之後出車的班次，"all" 全部轉。
     回傳新的時刻表（不改原本的）、轉了幾班、和對方原有班次重疊的地方 */
  PD.transferTrips = function (schedule, from, to, t, scope) {
    const moved = [], overlaps = [];
    const own = schedule.filter((r) => r.plate === to && !r.off);
    const rows = schedule.map((r) => {
      if (r.plate !== from || r.off || r.out == null || (scope === "rest" && r.out < t)) return r;
      const n = Object.assign({}, r, { plate: to, from, note: [r.note, `代 ${from}`].filter(Boolean).join("；") });
      moved.push(n);
      for (const o of own) if (PD.tripsOverlap(n, o)) overlaps.push({ trip: n, with: o });
      return n;
    });
    return { rows, moved, overlaps };
  };
  /* 停開或恢復某台車的班次（不轉給別台時用） */
  PD.setTripsOff = function (schedule, plate, t, scope, off) {
    let count = 0;
    const rows = schedule.map((r) => {
      if (r.plate !== plate || !!r.off === off || r.out == null || (scope === "rest" && r.out < t)) return r;
      count++;
      const n = Object.assign({}, r);
      if (off) n.off = true; else delete n.off;
      return n;
    });
    return { rows, count };
  };

  /* 在時間 t 停在場內的車，下一次出車時間；今天沒有了就看明天第一班。
     tomorrow：明天的時刻表（平日、週六、週日、假日版）。有給的話照它判斷，明天沒有班次＝休班（Infinity）；
     沒給就假設明天和今天一樣 */
  PD.nextDep = function (schedule, plate, t, tomorrow) {
    const trips = PD.tripsOf(schedule, plate);
    for (const r of trips) if (r.out >= t) return r.out;
    if (tomorrow) {
      const tt = PD.tripsOf(tomorrow, plate);
      return tt.length ? tt[0].out + 1440 : Infinity;
    }
    if (!trips.length) return Infinity;
    return trips[0].out + 1440;
  };
  /* 停在場內、但依時刻表此刻應該在外面跑的車（出車時間已過還沒開走） */
  PD.isOverdue = function (schedule, plate, t) {
    const trips = PD.tripsOf(schedule, plate);
    let last = null;
    for (const r of trips) if (r.out < t) last = r;
    return !!last && (last.back == null || last.back > t);
  };
  /* 場內車輛的下一次出車時間；應已出車的車當作「現在就要出車」 */
  PD.depMapAt = function (schedule, plates, t, tomorrow) {
    const m = {};
    for (const p of plates) m[p] = PD.isOverdue(schedule, p, t) ? t : PD.nextDep(schedule, p, t, tomorrow);
    return m;
  };

  /* 路線：預設 5 條，名稱與顏色可在「時刻表」分頁修改 */
  PD.DEFAULT_ROUTES = [
    { name: "路線 1", color: "#2563eb" },
    { name: "路線 2", color: "#c026d3" },
    { name: "路線 3", color: "#0891b2" },
    { name: "路線 4", color: "#7c3aed" },
    { name: "路線 5", color: "#475569" },
  ];
  PD.ROUTE_COLORS = ["#2563eb", "#c026d3", "#0891b2", "#7c3aed", "#475569", "#be185d", "#0369a1", "#4d7c0f"];

  /* 下一個要出車的班次（含路線）；應已出車的車回傳正在跑的班次 */
  PD.nextTrip = function (schedule, plate, t, overdueAsCurrent, tomorrow) {
    const trips = PD.tripsOf(schedule, plate);
    if (overdueAsCurrent && trips.length && PD.isOverdue(schedule, plate, t)) {
      let last = null;
      for (const r of trips) if (r.out < t) last = r;
      return last;
    }
    for (const r of trips) if (r.out >= t) return r;
    if (tomorrow) return PD.tripsOf(tomorrow, plate)[0] || null;
    return trips[0] || null;
  };

  /* CSV／Excel 貼上：有標題列時依標題對欄位，沒有時預設「車號,出車,回場,路線,備註」 */
  PD.parseCSV = function (text) {
    const rows = [], errors = [], returns = [];
    const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
    let col = { plate: 0, out: 1, back: 2, route: 3, note: 4 };
    let seenData = false;
    lines.forEach((line, i) => {
      if (!line.trim() || line.trim().startsWith("#")) return;
      const cells = line.split(line.includes("\t") ? "\t" : ",").map((c) => c.trim().replace(/^"|"$/g, ""));
      if (!seenData && PD.t2m(cells[1]) == null && cells.some((c) => /車號|車輛|出車/.test(c))) {
        const find = (re) => cells.findIndex((c) => re.test(c));
        col = { plate: find(/車號|車輛/), out: find(/出車|出發/), back: find(/回場|回站|回庫/), route: find(/路線/), note: find(/備註|說明/) };
        if (col.plate < 0) col.plate = 0;
        if (col.out < 0) col.out = 1;
        return;
      }
      const get = (k) => (col[k] >= 0 ? cells[col[k]] || "" : "");
      const plate = get("plate");
      if (!plate) return;
      const out = PD.opTime(PD.t2m(get("out")));
      let back = PD.opTime(PD.t2m(get("back")));
      if (back != null && out != null && back <= out) back += 1440; // 回場早於出車＝隔天（半夜）回場
      if (out == null && !get("out") && back != null) {
        // 連班的回場那一筆：只填回場時間，接到同一台車前一筆沒有回場時間的班次
        returns.push({ plate, back, line: i + 1, upto: rows.length });
        seenData = true;
        return;
      }
      if (out == null) {
        if (!seenData && errors.length === 0 && rows.length === 0) return; // 無法辨識的標題列
        errors.push(`第 ${i + 1} 行：出車時間「${get("out")}」看不懂`);
        return;
      }
      seenData = true;
      if (get("back") && back == null) errors.push(`第 ${i + 1} 行：回場時間「${get("back")}」看不懂，當作不回站`);
      rows.push({ plate, out, back, route: get("route"), note: get("note") });
    });
    for (const r of returns) {
      // 接到檔案裡在它前面、最近一筆同車號且沒有回場時間的班次；回場早於出車就當成隔天
      const fits = (x) => (r.back > x.out ? r.back : r.back + 1440);
      const best = rows.slice(0, r.upto).reverse().find((x) => x.plate === r.plate && x.back == null) || null;
      if (best) best.back = fits(best);
      else errors.push(`第 ${r.line} 行：${r.plate} 只有回場時間，找不到前一筆沒有回場時間的班次`);
    }
    return { rows, errors };
  };

  /* 重複的班次：同一台車、同一個出車時間只留最後一筆（後面貼上的資料比較新） */
  PD.dedupeSchedule = function (rows) {
    const last = new Map();
    rows.forEach((r, i) => last.set(r.plate + "|" + r.out, i));
    const out = rows.filter((r, i) => last.get(r.plate + "|" + r.out) === i);
    return { rows: out, removed: rows.length - out.length };
  };

  /* 時刻表要注意的地方：
     noReturn：出車後沒有回場時間、後面也沒有班次（例如出場維修，當天不回站）
     overlaps：同一台車前一班還沒回場，下一班就要出車（連班不回站的那筆不算） */
  PD.scheduleIssues = function (schedule) {
    const noReturn = [], overlaps = [];
    const byPlate = {};
    for (const r of schedule) if (!r.off && r.out != null) (byPlate[r.plate] = byPlate[r.plate] || []).push(r);
    for (const p of Object.keys(byPlate).sort()) {
      const trips = byPlate[p].sort((a, b) => a.out - b.out);
      trips.forEach((a, i) => {
        const b = trips[i + 1];
        if (a.back == null && !b) noReturn.push(a);
        if (b && (b.out === a.out || (a.back != null && b.out < a.back))) overlaps.push([a, b]);
      });
    }
    return { noReturn, overlaps };
  };

  /* ---------- 平日、週六、週日、假日的時刻表 ---------- */
  PD.DAY_TYPES = { weekday: "平日", sat: "週六", sun: "週日", holiday: "假日" };
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  PD.ymd = ymd;
  /* holidays：國定假日的日期（YYYY-MM-DD） */
  PD.dayTypeOf = function (date, holidays) {
    if (holidays && holidays.has && holidays.has(ymd(date))) return "holiday";
    const w = date.getDay();
    return w === 6 ? "sat" : w === 0 ? "sun" : "weekday";
  };
  /* 沒有對應的時刻表時往下找：假日→週日→平日；週六→平日；週日→平日 */
  PD.dayTypeChain = (type) => ({ holiday: ["holiday", "sun", "weekday"], sat: ["sat", "weekday"], sun: ["sun", "weekday"] }[type] || ["weekday"]);
  /* saves：{名稱: {dayType, schedule}}。回傳該用的存檔名稱，沒有就 null */
  PD.pickSave = function (saves, type) {
    for (const t of PD.dayTypeChain(type)) {
      const n = Object.keys(saves).sort().find((k) => saves[k].dayType === t && saves[k].schedule && saves[k].schedule.length);
      if (n) return n;
    }
    return null;
  };
  PD.toCSV = function (schedule) {
    const t = (m) => (m == null ? "" : PD.m2t(m).replace("翌", ""));
    const lines = ["車號,出車時間,回場時間,路線,備註"];
    schedule
      .filter((r) => !r.off)
      .sort((a, b) => a.plate.localeCompare(b.plate) || a.out - b.out)
      .forEach((r) => lines.push([r.plate, t(r.out), t(r.back), r.route || "", r.note || ""].join(",")));
    return lines.join("\n");
  };

  /* ---------- 出車檢查（AND-OR 出口路徑，取成本最低的通路） ---------- */
  PD.zoneRatio = function (depot, occ, z) {
    const ids = depot.zones[z] || [];
    return ids.length ? ids.filter((id) => occ[id]).length / ids.length : 0;
  };
  PD.exitStatus = function (depot, occ, slotId) {
    const s = depot.slots[slotId];
    let best = null, least = null;
    for (const p of s.exitPaths) {
      const blockers = p.clear.filter((id) => occ[id]);
      if (!blockers.length) {
        if (!best || p.cost < best.cost) best = { ok: true, cost: p.cost, via: p.via, blockers: [] };
      } else if (
        !least ||
        blockers.length < least.blockers.length ||
        (blockers.length === least.blockers.length && p.cost < least.cost)
      ) {
        least = { ok: false, cost: p.cost, via: p.via, blockers };
      }
    }
    const res = best || least || { ok: true, cost: 1, via: "直出", blockers: [] };
    res.soft = s.softBlockedBy.some((z) => PD.zoneRatio(depot, occ, z) >= depot.softFullRatio);
    return res;
  };

  /* ---------- 依出車順序評估整場（拓撲順序檢查） ---------- */
  PD.evaluate = function (depot, occ, depMap) {
    const cars = Object.keys(occ)
      .filter((id) => occ[id])
      .map((id) => ({ slot: id, plate: occ[id], dep: depMap[occ[id]] != null ? depMap[occ[id]] : Infinity, depth: depot.slots[id].depth }));
    cars.sort((a, b) => (a.dep === b.dep ? a.depth - b.depth : a.dep - b.dep));
    const o = Object.assign({}, occ);
    const byPlate = {};
    let conflicts = 0, moves = 0, slow = 0, soft = 0;
    for (const c of cars) {
      const st = PD.exitStatus(depot, o, c.slot);
      byPlate[c.plate] = {
        slot: c.slot, plate: c.plate, dep: c.dep,
        ok: st.ok, via: st.via, cost: st.cost, soft: st.soft,
        blockers: st.blockers.map((id) => ({ slot: id, plate: o[id] })),
      };
      if (isFinite(c.dep)) {
        if (!st.ok) { conflicts++; moves += st.blockers.length; }
        else if (st.cost > 1) slow++;
        if (st.soft) soft++;
      }
      delete o[c.slot];
    }
    return { byPlate, conflicts, moves, slow, soft };
  };

  PD.totalCost = function (depot, occ, depMap, opts) {
    const W = PD.WEIGHTS;
    const ev = PD.evaluate(depot, occ, depMap);
    let c = ev.conflicts * W.conflict + ev.moves * W.move + ev.slow * W.slow + ev.soft * W.soft;
    for (const id of Object.keys(occ)) {
      if (!occ[id]) continue;
      if (opts && opts.origin && opts.origin[id] !== occ[id]) c += opts.moveCost != null ? opts.moveCost : W.relocate;
      const s = depot.slots[id];
      if (s.zoneType === "staging") c += W.staging;
      if (s.zoneType === "wash") {
        // 休班（今天沒有班次）的車停洗車區：不影響其他車出入；有預約洗車時就不鼓勵
        if (!isFinite(depMap[occ[id]]) && !(opts && opts.washRes)) c -= W.idleWash;
        else c += W.wash;
        if (opts && opts.washing) c += 1000;
        if (opts && opts.washRes && depMap[occ[id]] > opts.washRes.from) c += W.washRes;
      }
    }
    return c;
  };

  /* ---------- 入庫建議 ---------- */
  PD.suggestCore = function (depot, occ, plate, dep, depMap, opts) {
    opts = opts || {};
    const W = PD.WEIGHTS;
    const base = PD.evaluate(depot, occ, depMap);
    const dm = Object.assign({}, depMap, { [plate]: dep });
    const refDeps = (opts.refDeps || Object.values(occ).filter(Boolean).map((p) => dm[p]).concat([dep])).filter(isFinite);
    const frac = refDeps.length > 1 ? refDeps.filter((d) => d < dep).length / (refDeps.length - 1) : 0.5;
    const desired = 2 + frac * 2; // 早出 → 淺（A 區），晚出 → 深（B 後排）
    const out = [];

    for (const id of depot.order) {
      if (occ[id]) continue;
      const s = depot.slots[id];
      if (s.zoneType === "wash" && opts.washing) continue;
      const occ2 = Object.assign({}, occ, { [id]: plate });
      const ev = PD.evaluate(depot, occ2, dm);
      const me = ev.byPlate[plate];
      const reasons = [];
      let score =
        (ev.conflicts - base.conflicts) * W.conflict +
        (ev.moves - base.moves) * W.move +
        (ev.slow - base.slow) * W.slow +
        Math.max(0, ev.soft - base.soft) * W.soft;

      if (!me.ok) reasons.push({ lv: "bad", t: `出車時（${PD.m2t(dep)}）會被 ${me.blockers.map((b) => b.plate).join("、")} 擋住` });
      else if (me.cost > 1) reasons.push({ lv: "warn", t: `出車要${me.via}（來回 ${me.cost} 次）` });

      let harm = false;
      for (const r of Object.values(ev.byPlate)) {
        if (r.plate === plate || !isFinite(r.dep)) continue;
        const b = base.byPlate[r.plate];
        if (!r.ok && r.blockers.some((x) => x.plate === plate)) {
          reasons.push({ lv: "bad", t: `會擋住 ${r.plate}（${PD.m2t(r.dep)} 出車）` });
          harm = true;
        } else if (r.ok && r.cost > 1 && b && b.ok && b.cost === 1) {
          reasons.push({ lv: "warn", t: `${r.plate} 出車要改成斜出` });
          harm = true;
        }
      }
      if (s.zoneType === "staging") {
        score += W.staging;
        reasons.push({ lv: "warn", t: "出口待發位：會擋住 B 區進出，必須比 B 區的車都早出" });
      }
      const idle = !isFinite(dep); // 休班：今天沒有班次
      const washResOn = opts.washRes && dep > opts.washRes.from && (opts.now || 0) < opts.washRes.to;
      if (s.zoneType === "wash") {
        if (idle && !washResOn) {
          score -= W.idleWash;
          reasons.push({ lv: "ok", t: "休班車停洗車區：不影響其他車出入（今天就不能洗車）" });
        } else {
          score += W.wash;
          if (washResOn) {
            score += W.washRes;
            reasons.push({ lv: "bad", t: `預約洗車 ${PD.m2t(opts.washRes.from)} 前不會開走，到時要移車` });
          } else reasons.push({ lv: "info", t: "停在洗車區（洗車前要清空）" });
        }
      }
      if (me.ok && me.soft) reasons.push({ lv: "warn", t: "B 區快滿，進出比較慢" });
      if (s.zoneType !== "staging" && !(idle && s.zoneType === "wash")) score += Math.abs(s.depth - desired) * W.depth;
      if (me.ok && me.cost === 1 && !harm) reasons.unshift({ lv: "ok", t: "不擋別台、不被擋，直出" });
      if (opts.planned === id) {
        score -= W.planned;
        reasons.unshift({ lv: "ok", t: "回場車位表的預定車位" });
      } else if (opts.plannedAlt === id) {
        score -= W.planned / 2;
        reasons.unshift({ lv: "ok", t: "回場車位表的備用車位" });
      }

      out.push({ slot: id, score: Math.round(score * 10) / 10, reasons, me });
    }
    out.sort((a, b) => a.score - b.score || depot.slots[b.slot].depth - depot.slots[a.slot].depth);
    return out;
  };

  PD.suggest = function (depot, st, plate, t) {
    const plates = Object.values(st.occ).filter(Boolean);
    const dm = PD.depMapAt(st.schedule, plates, t, st.tomorrow);
    const dep = PD.nextDep(st.schedule, plate, t, st.tomorrow);
    const planned = PD.planRowFor(st.plan, plate, t);
    const sopts = { washing: st.washing, washRes: st.washRes, now: t, planned: planned && planned.slot, plannedAlt: planned && planned.alt };
    const list = PD.reserveList(depot, st.occ, plate, dep, dm, sopts, { schedule: st.schedule, tomorrow: st.tomorrow, t, until: Math.min(dep, PD.dayEnd(st.schedule)), tries: PD.reserveTries(depot, st) });
    return { plate, dep, list, planned };
  };

  /* ---------- 回場車位表 ----------
     一台車一天可以回場多次：每一筆對應一個班次（用該班的出車時間 out 區分）。
     t 時刻回場的車，對應「出車時間 ≤ t 的最後一班」，晚回也找得到。 */
  PD.planRowFor = function (plan, plate, t) {
    if (!plan || !plan.rows) return null;
    let best = null;
    for (const r of plan.rows) {
      if (r.plate !== plate || r.out == null || r.out > t) continue;
      if (!best || r.out > best.out) best = r;
    }
    return best;
  };

  /* 從 t0 模擬到收班，記下每一次回場的預定車位與備用車位（模擬本身不參考舊的車位表） */
  PD.makeReturnPlan = function (depot, st, t0) {
    const sim = PD.simulate(depot, Object.assign({}, st, { plan: null }), t0);
    const rows = [];
    for (const e of sim.log) {
      if (e.type !== "back") continue;
      rows.push({ plate: e.plate, out: e.out, back: e.t, slot: e.slot || null, alt: e.alt || null });
    }
    const n = {}, total = {};
    for (const r of rows) total[r.plate] = (total[r.plate] || 0) + 1;
    for (const r of rows) { n[r.plate] = (n[r.plate] || 0) + 1; r.n = n[r.plate]; r.of = total[r.plate]; }
    return { t0, tEnd: sim.tEnd, rows, sum: sim.sum };
  };

  /* ---------- 整場重排：貪婪放置 + 交換的局部搜尋 ---------- */
  PD.arrangeAll = function (depot, plates, depMap, opts) {
    opts = opts || {};
    const key = (p) => (isFinite(depMap[p]) ? depMap[p] : 1e9);
    const order = plates.slice().sort((a, b) => key(b) - key(a)); // 最晚出車的先放
    const refDeps = plates.map((p) => depMap[p]);
    const occ = {}, unplaced = [];
    for (const p of order) {
      const list = PD.suggestCore(depot, occ, p, depMap[p], depMap, Object.assign({}, opts, { refDeps }));
      if (list.length) occ[list[0].slot] = p;
      else unplaced.push(p);
    }
    return { occ, unplaced };
  };

  PD.improve = function (depot, occ, depMap, opts) {
    opts = opts || {};
    occ = Object.assign({}, occ);
    const ids = depot.order.filter((id) => !(opts.washing && depot.slots[id].zoneType === "wash"));
    let cur = PD.totalCost(depot, occ, depMap, opts);
    let rounds = 0;
    for (; rounds < 8; rounds++) {
      let improved = false;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = occ[ids[i]], b = occ[ids[j]];
          if (!a && !b) continue;
          const set = (id, v) => (v ? (occ[id] = v) : delete occ[id]);
          set(ids[i], b); set(ids[j], a);
          const c = PD.totalCost(depot, occ, depMap, opts);
          if (c < cur - 1e-9) { cur = c; improved = true; }
          else { set(ids[i], a); set(ids[j], b); }
        }
      }
      if (!improved) break;
    }
    return { occ, cost: cur, rounds };
  };

  /* opts.origin：目前的停法。有給的話，每移動一台車也算成本，盡量少移車 */
  PD.rearrange = function (depot, plates, depMap, opts) {
    opts = opts || {};
    const r = PD.arrangeAll(depot, plates, depMap, opts);
    let best = Object.assign(PD.improve(depot, r.occ, depMap, opts), { unplaced: r.unplaced });
    if (opts.origin) {
      const fromHere = PD.improve(depot, opts.origin, depMap, opts);
      if (!r.unplaced.length) best.cost = PD.totalCost(depot, best.occ, depMap, opts);
      if (r.unplaced.length || fromHere.cost <= best.cost) best = Object.assign(fromHere, { unplaced: [] });
    }
    const origin = opts.origin || {};
    const slotIn = (occ, p) => Object.keys(occ).find((id) => occ[id] === p);
    const moved = plates.filter((p) => slotIn(best.occ, p) !== slotIn(origin, p));
    return { occ: best.occ, unplaced: best.unplaced, cost: best.cost, moved };
  };

  /* 依班表產生「收班後全部回場」的停車配置：
     班表上的車全部排進場內，依當天第一班出車時間決定停法；
     時鐘設在第一班出車前 30 分（不早於 00:00，取 5 分整） */
  PD.layoutFromSchedule = function (depot, schedule, opts) {
    opts = opts || {};
    const ex = new Set(opts.exclude || []);
    const plates = PD.platesOf(schedule).filter((p) => !ex.has(p));
    const t = PD.dayStart(schedule, opts.exclude);
    const dm = {};
    for (const p of plates) dm[p] = PD.nextDep(schedule, p, t);
    const r = PD.rearrange(depot, plates, dm, { washing: false, washRes: opts.washRes || null });
    return { occ: r.occ, unplaced: r.unplaced, plates, t, cost: r.cost, ev: PD.evaluate(depot, r.occ, dm) };
  };

  /* 一次移動（或對調、停入、出場）前後的差別：哪些車變成會被擋、不再被擋、要斜出、可以直出，
     以及停進洗車區但預約洗車開始前不會開走的車。只列有變化的車。 */
  PD.moveImpact = function (depot, before, after, depMap, opts) {
    opts = opts || {};
    const a = PD.evaluate(depot, before, depMap), b = PD.evaluate(depot, after, depMap);
    const items = [];
    for (const p of Object.keys(b.byPlate)) {
      const rb = b.byPlate[p], ra = a.byPlate[p];
      if (!isFinite(rb.dep)) continue; // 停駛、維修等不出車的車
      const base = { plate: p, slot: rb.slot, dep: rb.dep };
      if (!rb.ok && (!ra || ra.ok)) items.push(Object.assign(base, { kind: "blocked", blockers: rb.blockers }));
      else if (rb.ok && ra && !ra.ok) items.push(Object.assign(base, { kind: "unblocked" }));
      else if (rb.ok && rb.cost > 1 && (!ra || (ra.ok && ra.cost <= 1))) items.push(Object.assign(base, { kind: "slow", via: rb.via }));
      else if (rb.ok && rb.cost <= 1 && ra && ra.ok && ra.cost > 1) items.push(Object.assign(base, { kind: "fast" }));
    }
    const wr = opts.washRes;
    if (wr && opts.now != null && opts.now < wr.to) {
      for (const id of depot.washSlots) {
        const p = after[id];
        if (p && before[id] !== p && depMap[p] > wr.from) items.push({ plate: p, slot: id, dep: depMap[p], kind: "wash", from: wr.from });
      }
    }
    const order = { blocked: 0, wash: 1, slow: 2, unblocked: 3, fast: 4 };
    items.sort((x, y) => order[x.kind] - order[y.kind] || x.dep - y.dep);
    return { items, before: { conflicts: a.conflicts, slow: a.slow }, after: { conflicts: b.conflicts, slow: b.slow } };
  };

  /* 預留車位用：t 之後、until 之前會回場的車（不在場內），以及它們回場後的下一班出車 */
  PD.ghostsAt = function (schedule, occ, plate, t, until, tomorrow) {
    const inside = new Set(Object.values(occ).filter(Boolean));
    const seen = new Set(), out = [];
    const rows = schedule.filter((r) => !r.off && r.back != null && r.back > t && r.back <= until && r.plate !== plate && !inside.has(r.plate)).sort((a, b) => a.back - b.back);
    for (const r of rows) {
      if (seen.has(r.plate)) continue;
      seen.add(r.plate);
      out.push({ plate: r.plate, back: r.back, dep: PD.nextDep(schedule, r.plate, r.back, tomorrow) });
    }
    return out;
  };

  /* 預留車位的設定：-1 不預留；0 只把稍後回場的車算進「停裡面或外面」的判斷（預設）；
     N > 0 另外試前 N 個候選車位，推演稍後回場的車會停哪，選結果最好的。
     存在場站設定 reserveTries；st.reserveTries 可以暫時覆蓋（比較設定時用） */
  PD.reserveTries = function (depot, st) {
    if (st && st.reserveTries != null) return st.reserveTries;
    const v = depot.cfg && depot.cfg.reserveTries;
    return v != null ? v : 0;
  };
  PD.reserveList = function (depot, occ, plate, dep, dm, sopts, ctx) {
    const tries = ctx.tries;
    if (tries < 0 || !ctx.schedule) return PD.suggestCore(depot, occ, plate, dep, dm, sopts);
    const g = PD.ghostsAt(ctx.schedule, occ, plate, ctx.t, ctx.until, ctx.tomorrow);
    if (!g.length) return PD.suggestCore(depot, occ, plate, dep, dm, sopts);
    const refDeps = Object.values(occ).filter(Boolean).map((p) => dm[p]).concat(g.map((x) => x.dep), [dep]).filter(isFinite);
    const opts = Object.assign({}, sopts, { refDeps });
    const list = PD.suggestCore(depot, occ, plate, dep, dm, opts);
    if (!tries || list.length < 2) return list;
    let best = null;
    for (const c of list.slice(0, tries)) {
      const o2 = Object.assign({}, occ, { [c.slot]: plate });
      const dm2 = Object.assign({}, dm, { [plate]: dep });
      const go = Object.assign({}, opts, { planned: null, plannedAlt: null });
      for (const x of g) {
        dm2[x.plate] = x.dep;
        const l2 = PD.suggestCore(depot, o2, x.plate, x.dep, dm2, go);
        if (l2.length) o2[l2[0].slot] = x.plate;
      }
      const ev = PD.evaluate(depot, o2, dm2);
      const cost = ev.conflicts * PD.WEIGHTS.conflict + ev.moves * PD.WEIGHTS.move + ev.slow * PD.WEIGHTS.slow + c.score;
      if (!best || cost < best.cost) best = { cost, c };
    }
    if (best.c !== list[0]) best.c.reasons.unshift({ lv: "info", t: "預留車位：考慮稍後回場的車，這格比較好" });
    return [best.c].concat(list.filter((x) => x !== best.c));
  };

  /* ---------- 模擬：依時刻表快轉 ---------- */
  PD.simulate = function (depot, st, t0, tEnd) {
    tEnd = tEnd != null ? tEnd : PD.dayEnd(st.schedule);
    const occ = Object.assign({}, st.occ);
    let washing = !!st.washing;
    const events = [];
    for (const r of st.schedule) {
      if (r.off) continue;
      if (r.out != null && r.out >= t0 && r.out <= tEnd) events.push({ t: r.out, k: 1, type: "out", plate: r.plate, route: r.route || "" });
      if (r.back != null && r.back >= t0 && r.back <= tEnd) events.push({ t: r.back, k: 2, type: "back", plate: r.plate, out: r.out });
    }
    if (st.washRes) {
      if (st.washRes.from >= t0) events.push({ t: st.washRes.from, k: 0, type: "washStart" });
      if (st.washRes.to >= t0) events.push({ t: st.washRes.to, k: 3, type: "washEnd" });
    }
    events.sort((a, b) => a.t - b.t || a.k - b.k);

    const all = new Set(st.schedule.map((r) => r.plate));
    Object.values(occ).forEach((p) => p && all.add(p));
    const slotOf = (p) => Object.keys(occ).find((id) => occ[id] === p);
    const inCount = () => Object.values(occ).filter(Boolean).length;
    const log = [];
    const sum = { departures: 0, arrivals: 0, conflicts: 0, moves: 0, slow: 0, overflow: 0, washMoves: 0 };
    // 洗車區有休班車（今天、或今天跑完明天休班）＝不能洗車
    const idleWashAt = (t) => depot.washSlots.some((id) => occ[id] && !isFinite(PD.nextDep(st.schedule, occ[id], t, st.tomorrow)));
    const timeline = [{ t: t0, out: all.size - inCount(), idle: idleWashAt(t0) }];
    const push = (e, lv, msg, extra) =>
      log.push(Object.assign({ t: e.t, type: e.type, plate: e.plate, lv, msg, snap: Object.assign({}, occ) }, extra || {}));
    const placeBest = (plate, t) => {
      const plates = Object.values(occ).filter(Boolean);
      const dm = PD.depMapAt(st.schedule, plates, t, st.tomorrow);
      const dep = PD.nextDep(st.schedule, plate, t, st.tomorrow);
      const planned = PD.planRowFor(st.plan, plate, t);
      const sopts = { washing, washRes: st.washRes, now: t, planned: planned && planned.slot, plannedAlt: planned && planned.alt };
      const list = PD.reserveList(depot, occ, plate, dep, dm, sopts, { schedule: st.schedule, tomorrow: st.tomorrow, t, until: Math.min(dep, tEnd), tries: PD.reserveTries(depot, st) });
      if (!list.length) return null;
      occ[list[0].slot] = plate;
      const alt = list.slice(1).find((x) => !x.reasons.some((r) => r.lv === "bad")); // 備用車位：不擋車、不被擋
      return { best: list[0], alt: alt ? alt.slot : null, dep };
    };
    const lvOf = (reasons) =>
      reasons.some((r) => r.lv === "bad") ? "bad" : reasons.some((r) => r.lv === "warn") ? "warn" : "ok";

    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (e.type === "out") {
        /* 同一時間出車：前面（淺）的車先出，避免假衝突 */
        let j = i;
        while (j + 1 < events.length && events[j + 1].type === "out" && events[j + 1].t === e.t) j++;
        if (j > i) {
          const depthOf = (ev) => { const s = slotOf(ev.plate); return s ? depot.slots[s].depth : 99; };
          const group = events.slice(i, j + 1).sort((a, b) => depthOf(a) - depthOf(b));
          events.splice(i, group.length, ...group);
          if (events[i] !== e) { i--; continue; }
        }
        const slot = slotOf(e.plate);
        if (!slot) continue; // 不在場內（連班不回站）
        const s = PD.exitStatus(depot, occ, slot);
        sum.departures++;
        if (!s.ok) {
          sum.conflicts++;
          sum.moves += s.blockers.length;
          push(e, "bad", `${e.plate} 從 ${slot} 出車${e.route ? "（" + e.route + "）" : ""}，被 ${s.blockers.map((id) => occ[id]).join("、")} 擋住，需移車 ${s.blockers.length} 次`, { slot, hl: s.blockers });
        } else if (s.cost > 1) {
          sum.slow++;
          push(e, "warn", `${e.plate} 從 ${slot} ${s.via}（來回 ${s.cost} 次）`, { slot });
        } else {
          push(e, "ok", `${e.plate} 從 ${slot} 出車${e.route ? "（" + e.route + "）" : ""}`, { slot });
        }
        delete occ[slot];
      } else if (e.type === "back") {
        if (slotOf(e.plate)) continue;
        sum.arrivals++;
        const r = placeBest(e.plate, e.t);
        if (!r) { sum.overflow++; push(e, "bad", `${e.plate} 回場，沒有空位`, { out: e.out }); continue; }
        const nt = PD.nextTrip(st.schedule, e.plate, e.t, false, st.tomorrow);
        push(e, lvOf(r.best.reasons), `${e.plate} 回場 → ${r.best.slot}（${isFinite(r.dep) ? `下次出車 ${PD.m2t(r.dep)}${nt && nt.route ? " " + nt.route : ""}` : "明天休班"}）`, {
          slot: r.best.slot, alt: r.alt, out: e.out, reasons: r.best.reasons.map((x) => x.t),
        });
      } else if (e.type === "washStart") {
        washing = true;
        const inWash = depot.washSlots.filter((id) => occ[id]);
        push(e, inWash.length ? "warn" : "ok", inWash.length ? `開始洗車，洗車區有 ${inWash.length} 台要移走` : "開始洗車，洗車區已淨空");
        for (const id of inWash) {
          const plate = occ[id];
          delete occ[id];
          const r = placeBest(plate, e.t);
          sum.washMoves++;
          if (!r) { occ[id] = plate; push({ t: e.t, type: "move", plate }, "bad", `${plate} 沒有空位可移，洗車區無法清空`); }
          else push({ t: e.t, type: "move", plate }, lvOf(r.best.reasons), `${plate} 從 ${id} 移到 ${r.best.slot}`, { slot: r.best.slot, from: id });
        }
      } else if (e.type === "washEnd") {
        washing = false;
        push(e, "ok", "洗車結束，洗車區可停車");
      }
      timeline.push({ t: e.t, out: all.size - inCount(), idle: idleWashAt(e.t) });
    }

    /* 可洗車時段：在外面的車 ≥ 洗車區車位數，且持續 30 分鐘以上。
       休班的車停在洗車區時，當天就不安排洗車 */
    const need = depot.washSlots.length;
    const washWindows = [];
    const idleInWash = depot.washSlots.map((id) => st.occ[id]).filter((p) => p && !PD.tripsOf(st.schedule, p).length);
    let start = null;
    for (let i = 0; i < timeline.length; i++) {
      const okNow = timeline[i].out >= need && !timeline[i].idle;
      if (okNow && start == null) start = timeline[i].t;
      if (!okNow && start != null) {
        if (timeline[i].t - start >= 30) washWindows.push({ from: start, to: timeline[i].t });
        start = null;
      }
    }
    if (start != null && tEnd - start >= 30) washWindows.push({ from: start, to: tEnd });

    /* 收班後：依隔天出車檢查，並試算整場重排的效果 */
    const plates = Object.values(occ).filter(Boolean);
    const dmEnd = PD.depMapAt(st.schedule, plates, tEnd, st.tomorrow);
    const night = PD.evaluate(depot, occ, dmEnd);
    const re = PD.rearrange(depot, plates, dmEnd, { washing, washRes: null, origin: occ });
    const reEv = PD.evaluate(depot, re.occ, dmEnd);
    const night2 = {
      before: { conflicts: night.conflicts, moves: night.moves, slow: night.slow },
      after: { conflicts: reEv.conflicts, moves: reEv.moves, slow: reEv.slow },
      occ: re.unplaced.length ? null : re.occ,
      moved: re.unplaced.length ? 0 : re.moved.length,
    };

    return { t0, tEnd, washing, startOcc: Object.assign({}, st.occ), log, sum, washWindows, idleInWash, finalOcc: occ, night: night2 };
  };
})(typeof window !== "undefined" ? window : globalThis);
