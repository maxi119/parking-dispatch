/* Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。 */
/* 執行：node tests/engine.test.js */
"use strict";
const assert = require("assert");
require("../js/depot.js");
require("../js/engine.js");
require("../js/demo.js");
const PD = globalThis.PD;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log("✓ " + name);
}

const depot = PD.buildDepot(PD.DEFAULT_DEPOT);
const T = PD.t2m;

test("場站共 36 個車位（34 + 出口待發 2）", () => {
  assert.strictEqual(depot.order.length, 36);
  assert.deepStrictEqual(depot.zones.E, ["E1", "E2"]);
  assert.strictEqual(depot.zones.B.length, 24);
});

test("B 前排：直出看正前方 A，斜出看 B 前排左右相鄰，都要 E 區淨空", () => {
  const p = depot.slots["B1-05"].exitPaths;
  assert.deepStrictEqual(p[0], { clear: ["A2", "E1", "E2"], cost: 1, via: "直出" });
  assert.deepStrictEqual(p[1], { clear: ["B1-04", "B1-06", "E1", "E2"], cost: 3, via: "斜出" });
});

test("B 後排：要同車道前排淨空", () => {
  const p = depot.slots["B2-05"].exitPaths;
  assert.deepStrictEqual(p[0].clear, ["B1-05", "A2", "E1", "E2"]);
  assert.deepStrictEqual(p[1].clear, ["B1-05", "B1-04", "B1-06", "E1", "E2"]);
});

test("最邊的車道靠牆，不能斜出", () => {
  assert.strictEqual(depot.slots["B1-01"].exitPaths.length, 1);
  assert.strictEqual(depot.slots["B1-12"].exitPaths.length, 1);
});

test("A2 有車、左右空 → 斜出；左邊也有車 → 被 A2 擋", () => {
  let s = PD.exitStatus(depot, { A2: "301" }, "B1-05");
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.via, "斜出");
  s = PD.exitStatus(depot, { A2: "301", "B1-04": "302" }, "B1-05");
  assert.strictEqual(s.ok, false);
  assert.deepStrictEqual(s.blockers, ["A2"]);
});

test("E 區有車會擋住 B 區，不擋 A、C、D", () => {
  assert.strictEqual(PD.exitStatus(depot, { E1: "301" }, "B1-03").ok, false);
  assert.strictEqual(PD.exitStatus(depot, { E1: "301" }, "A1").ok, true);
  assert.strictEqual(PD.exitStatus(depot, { E1: "301" }, "D1").ok, true);
});

test("出口待發單一車道：E2 要等 E1 先開走；C 區互不阻擋", () => {
  assert.strictEqual(PD.exitStatus(depot, { E1: "301" }, "E2").ok, false);
  assert.strictEqual(PD.exitStatus(depot, { E2: "301" }, "E1").ok, true);
  assert.strictEqual(PD.exitStatus(depot, { C1: "301" }, "C2").ok, true);
  assert.strictEqual(PD.exitStatus(depot, { C2: "301" }, "C1").ok, true);
});

test("B 區停滿 → C、D 軟阻擋（慢但不卡）", () => {
  const occ = {};
  depot.zones.B.forEach((id, i) => (occ[id] = "x" + i));
  const s = PD.exitStatus(depot, occ, "C1");
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.soft, true);
});

test("衝突：後排比前排早出", () => {
  const ev = PD.evaluate(depot, { "B1-03": "301", "B2-03": "302" }, { 301: T("08:00"), 302: T("07:00") });
  assert.strictEqual(ev.conflicts, 1);
  assert.strictEqual(ev.byPlate["302"].blockers[0].plate, "301");
  const ok = PD.evaluate(depot, { "B1-03": "301", "B2-03": "302" }, { 301: T("07:00"), 302: T("08:00") });
  assert.strictEqual(ok.conflicts, 0);
});

test("入庫建議：不會建議擋住早出車的位置", () => {
  const occ = { "B2-03": "302" };
  const dm = { 302: T("07:00") };
  const list = PD.suggestCore(depot, occ, "303", T("09:00"), dm, {});
  assert.notStrictEqual(list[0].slot, "B1-03");
  const bad = list.find((x) => x.slot === "B1-03");
  assert.ok(bad.reasons.some((r) => r.t.includes("會擋住 302")));
});

test("洗車中不建議洗車區", () => {
  const list = PD.suggestCore(depot, {}, "301", T("07:00"), {}, { washing: true });
  assert.ok(list.every((x) => depot.slots[x.slot].zoneType !== "wash"));
});

test("應已出車：出車時間過了還在場內，當作馬上要出車", () => {
  const sc = [{ plate: "301", out: T("05:30"), back: T("09:00") }, { plate: "301", out: T("10:00"), back: T("12:00") }];
  assert.strictEqual(PD.isOverdue(sc, "301", T("06:00")), true);
  assert.strictEqual(PD.depMapAt(sc, ["301"], T("06:00"))["301"], T("06:00"));
  assert.strictEqual(PD.isOverdue(sc, "301", T("09:30")), false);
  assert.strictEqual(PD.depMapAt(sc, ["301"], T("09:30"))["301"], T("10:00"));
});

test("整場重排有給目前停法時，盡量少移車", () => {
  const schedule = PD.demoSchedule(7);
  const plates = PD.platesOf(schedule);
  const dm = PD.depMapAt(schedule, plates, T("04:30"));
  const good = PD.rearrange(depot, plates, dm, {}).occ;
  const again = PD.rearrange(depot, plates, dm, { origin: good });
  assert.strictEqual(again.moved.length, 0);
});

test("時間與 CSV", () => {
  assert.strictEqual(T("6:30"), 390);
  assert.strictEqual(T("0630"), 390);
  assert.strictEqual(PD.m2t(1440 + 390), "翌06:30");
  const r = PD.parseCSV("車號,出車時間,回場時間,備註\n301,06:10,09:40,\n301\t10:30\t\t連班\n302,xx,,");
  assert.strictEqual(r.rows.length, 2);
  assert.strictEqual(r.rows[1].back, null);
  assert.strictEqual(r.errors.length, 1);
  const back = PD.parseCSV(PD.toCSV(r.rows));
  assert.deepStrictEqual(back.rows, r.rows);
});

test("路線：CSV 依標題對欄位，沒標題時預設 車號,出車,回場,路線,備註", () => {
  let r = PD.parseCSV("車號,路線,出車時間,回場時間\n301,路線 2,06:10,09:40");
  assert.deepStrictEqual(r.rows[0], { plate: "301", out: T("06:10"), back: T("09:40"), route: "路線 2", note: "" });
  r = PD.parseCSV("301,06:10,,路線 3,連班");
  assert.deepStrictEqual(r.rows[0], { plate: "301", out: T("06:10"), back: null, route: "路線 3", note: "連班" });
  const csv = PD.toCSV(r.rows);
  assert.ok(csv.startsWith("車號,出車時間,回場時間,路線,備註"));
  assert.deepStrictEqual(PD.parseCSV(csv).rows, r.rows);
});

test("路線：下一個班次", () => {
  const sc = [
    { plate: "301", out: T("06:00"), back: T("09:00"), route: "路線 1" },
    { plate: "301", out: T("10:00"), back: T("12:00"), route: "路線 4" },
  ];
  assert.strictEqual(PD.nextTrip(sc, "301", T("09:30")).route, "路線 4");
  assert.strictEqual(PD.nextTrip(sc, "301", T("13:00")).route, "路線 1"); // 明天第一班
  assert.strictEqual(PD.nextTrip(sc, "301", T("07:00"), true).route, "路線 1"); // 應已出車：正在跑的班次
});

test("範例資料：晚上 36 台全部排進去", () => {
  const schedule = PD.demoSchedule(7);
  const plates = PD.platesOf(schedule);
  assert.strictEqual(plates.length, 36);
  const dm = PD.depMapAt(schedule, plates, T("04:30"));
  const r = PD.rearrange(depot, plates, dm, {});
  assert.strictEqual(r.unplaced.length, 0);
  assert.strictEqual(Object.keys(r.occ).length, 36);
  const ev = PD.evaluate(depot, r.occ, dm);
  console.log(`   班次 ${schedule.length}，整場重排後：衝突 ${ev.conflicts}、移車 ${ev.moves}、斜出 ${ev.slow}、軟阻擋 ${ev.soft}`);
  assert.strictEqual(ev.conflicts, 0);

  const sim = PD.simulate(depot, { occ: r.occ, schedule, washing: false, washRes: null }, T("04:30"));
  const s = sim.sum;
  console.log(`   模擬一天：出車 ${s.departures}、回場 ${s.arrivals}、衝突 ${s.conflicts}、移車 ${s.moves}、斜出 ${s.slow}、無位 ${s.overflow}`);
  console.log(`   可洗車時段：${sim.washWindows.map((w) => PD.m2t(w.from) + "–" + PD.m2t(w.to)).join("、") || "無"}`);
  assert.strictEqual(s.overflow, 0);
  assert.strictEqual(Object.keys(sim.finalOcc).length, 36);
});

test("依班表產生停車配置：全部排入、時間在第一班前", () => {
  const schedule = PD.demoSchedule(11).map((r) => Object.assign({}, r, { plate: "K" + r.plate }));
  const r = PD.layoutFromSchedule(depot, schedule, {});
  const first = Math.min(...schedule.map((x) => x.out));
  assert.ok(r.t < first && r.t >= first - 35 && r.t % 5 === 0);
  assert.strictEqual(r.unplaced.length, 0);
  assert.deepStrictEqual(Object.values(r.occ).sort(), PD.platesOf(schedule));
  assert.strictEqual(r.ev.conflicts, 0);
  // 車比車位多：列出排不進去的車
  const more = schedule.concat([{ plate: "K999", out: T("07:00"), back: T("08:00"), route: "", note: "" }]);
  const r2 = PD.layoutFromSchedule(depot, more, {});
  assert.strictEqual(r2.unplaced.length, 1);
  assert.strictEqual(Object.keys(r2.occ).length, 36);
});

test("停開與轉班：送廠的車班次轉給別台", () => {
  const sc = [
    { plate: "312", out: T("06:00"), back: T("09:00"), route: "路線 1", note: "" },
    { plate: "312", out: T("13:00"), back: T("15:00"), route: "路線 2", note: "" },
    { plate: "330", out: T("08:00"), back: T("10:00"), route: "路線 3", note: "" },
  ];
  // 10:00 之後的班轉給 330：只轉 13:00 那班，沒有重疊
  let r = PD.transferTrips(sc, "312", "330", T("10:00"), "rest");
  assert.strictEqual(r.moved.length, 1);
  assert.strictEqual(r.overlaps.length, 0);
  assert.strictEqual(r.rows[1].plate, "330");
  assert.strictEqual(r.rows[1].from, "312");
  assert.strictEqual(sc[1].plate, "312"); // 原本的不變
  assert.strictEqual(PD.nextDep(r.rows, "330", T("10:30")), T("13:00"));
  // 全部轉：06:00–09:00 和 330 的 08:00–10:00 重疊
  r = PD.transferTrips(sc, "312", "330", T("10:00"), "all");
  assert.strictEqual(r.moved.length, 2);
  assert.strictEqual(r.overlaps.length, 1);
  // 停開：引擎當成沒有班次，排到最深處
  const off = PD.setTripsOff(sc, "312", 0, "all", true);
  assert.strictEqual(off.count, 2);
  assert.strictEqual(PD.nextDep(off.rows, "312", T("05:00")), Infinity);
  assert.ok(!PD.toCSV(off.rows).includes("312"));
  const sim = PD.simulate(depot, { occ: { "B1-01": "312", "C1": "330" }, schedule: off.rows, washing: false, washRes: null }, T("05:00"));
  assert.strictEqual(sim.sum.departures, 1); // 只有 330
  // 恢復
  const on = PD.setTripsOff(off.rows, "312", 0, "all", false);
  assert.strictEqual(on.count, 2);
  assert.strictEqual(PD.nextDep(on.rows, "312", T("05:00")), T("06:00"));
  // 產生配置時排除送廠的車
  const lay = PD.layoutFromSchedule(depot, sc, { exclude: ["312"] });
  assert.deepStrictEqual(Object.values(lay.occ), ["330"]);
});

test("跨午夜回場：回場早於出車視為隔天，模擬算到最晚回場", () => {
  const r = PD.parseCSV("301,22:30,00:40,路線 1\n302,06:10,09:00,路線 2");
  assert.strictEqual(r.rows[0].back, T("24:40"));
  assert.strictEqual(PD.m2t(r.rows[0].back), "翌00:40");
  assert.strictEqual(PD.dayEnd(r.rows), T("24:40"));
  assert.strictEqual(PD.dayEnd([{ plate: "1", out: 60, back: 120 }]), 1440);
  assert.strictEqual(PD.dayStart(r.rows), T("05:40"));
  assert.strictEqual(PD.dayStart(r.rows, ["302"]), T("22:00"));
  const sim = PD.simulate(depot, { occ: { "C1": "301" }, schedule: r.rows, washing: false, washRes: null }, T("22:00"));
  assert.strictEqual(sim.tEnd, T("24:40"));
  assert.strictEqual(sim.sum.arrivals, 1); // 翌 00:40 回場有算進去
  assert.ok(Object.values(sim.finalOcc).includes("301"));
  // 半夜之後，下一班是隔天的 22:30
  assert.strictEqual(PD.nextDep(r.rows, "301", T("24:40")), T("22:30") + 1440);
});

test("實際時間換算營運日：00:00–03:59 算前一天的「翌」，04:00 換日", () => {
  assert.strictEqual(PD.operatingMinute(T("15:30")), T("15:30"));
  assert.strictEqual(PD.operatingMinute(T("00:05")), T("24:05"));
  assert.strictEqual(PD.operatingMinute(T("03:59")), T("27:59"));
  assert.strictEqual(PD.operatingMinute(T("04:00")), T("04:00"));
  assert.strictEqual(PD.opDateOf(new Date(2026, 11, 20, 2, 30)), "2026-12-19"); // 半夜 02:30 還是 19 日的營運日
  assert.strictEqual(PD.opDateOf(new Date(2026, 11, 20, 4, 0)), "2026-12-20");
});

test("移動影響：列出變成會被擋、不再被擋的車", () => {
  const before = { "B1-01": "301", "B2-01": "302" }; // 302 在後排
  const dm = { "301": T("06:00"), "302": T("07:00"), "303": T("06:30") };
  // 303 停到 C1：沒有影響
  let r = PD.moveImpact(depot, before, Object.assign({}, before, { "C1": "303" }), dm);
  assert.strictEqual(r.items.length, 0);
  // 302 改成 05:30 出車：被前排 301 擋住；把 301 移到 C1 後解除
  const dm2 = Object.assign({}, dm, { "302": T("05:30") });
  r = PD.moveImpact(depot, before, { "C1": "301", "B2-01": "302" }, dm2);
  assert.deepStrictEqual(r.items.map((x) => [x.plate, x.kind]), [["302", "unblocked"]]);
  assert.strictEqual(r.before.conflicts, 1);
  assert.strictEqual(r.after.conflicts, 0);
  // 反過來：301 停回前排，302 變成會被擋，並列出擋住的車
  r = PD.moveImpact(depot, { "C1": "301", "B2-01": "302" }, before, dm2);
  assert.strictEqual(r.items[0].kind, "blocked");
  assert.strictEqual(r.items[0].blockers[0].plate, "301");
  // 預約洗車 10:00 開始，07:00 才出車的車停進洗車區 → 提醒
  const wid = depot.washSlots[0];
  r = PD.moveImpact(depot, {}, { [wid]: "303" }, { "303": T("11:00") }, { washRes: { from: T("10:00"), to: T("11:00") }, now: T("08:00") });
  assert.strictEqual(r.items[0].kind, "wash");
});

test("換日時間 04:00：00:30 出車算前一天的「翌」", () => {
  const r = PD.parseCSV("306,05:30,08:00\n306,23:00,23:50\n306,00:30,02:00\n307,03:59,04:30");
  assert.deepStrictEqual(r.rows.map((x) => [PD.m2t(x.out), PD.m2t(x.back)]),
    [["05:30", "08:00"], ["23:00", "23:50"], ["翌00:30", "翌02:00"], ["翌03:59", "翌04:30"]]);
  assert.strictEqual(PD.dayStart(r.rows.filter((x) => x.plate === "306")), T("05:00"));
  // 匯出再匯入不變
  const key = (rows) => rows.map((x) => [x.plate, x.out, x.back].join("|")).sort();
  assert.deepStrictEqual(key(PD.parseCSV(PD.toCSV(r.rows)).rows), key(r.rows));
});

test("連班：兩筆（第一筆回場空白）、兩筆（第二筆只填回場）、一筆不回站", () => {
  // 第一筆回場空白、第二筆有出有回：照原樣
  let r = PD.parseCSV("301,06:00,,路線 1,連班不回站\n301,09:00,12:00,路線 2");
  assert.strictEqual(r.rows.length, 2);
  let sim = PD.simulate(depot, { occ: { "C1": "301" }, schedule: r.rows, washing: false, washRes: null }, T("05:00"));
  assert.strictEqual(sim.sum.departures, 1);
  assert.strictEqual(sim.sum.arrivals, 1);
  assert.deepStrictEqual(PD.scheduleIssues(r.rows), { noReturn: [], overlaps: [] }); // 連班那筆不算重疊
  // 第二筆只填回場：接到前一筆
  r = PD.parseCSV("302,06:00,,路線 1,連班\n303,07:00,08:00\n302,,12:00,路線 2,回站\n302,14:00,,\n302,,01:30");
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.rows.filter((x) => x.plate === "302").map((x) => [PD.m2t(x.out), PD.m2t(x.back)]),
    [["06:00", "12:00"], ["14:00", "翌01:30"]]);
  // 找不到可以接的班次
  r = PD.parseCSV("304,06:00,09:00\n304,,12:00");
  assert.strictEqual(r.errors.length, 1);
  // 一筆、回場空白、後面沒有班次：出場維修，不回站 → 列出提醒
  r = PD.parseCSV("305,06:00,,,出場維修\n306,06:00,08:00");
  const is = PD.scheduleIssues(r.rows);
  assert.deepStrictEqual(is.noReturn.map((x) => x.plate), ["305"]);
  sim = PD.simulate(depot, { occ: { "C1": "305" }, schedule: r.rows, washing: false, washRes: null }, T("05:00"));
  assert.ok(!Object.values(sim.finalOcc).includes("305"));
});

test("重複資料：同車同出車時間只留最後一筆；時間重疊列出提醒", () => {
  const rows = PD.parseCSV("304,06:00,09:00,路線 1\n305,07:00,08:00\n304,06:00,09:30,路線 2").rows;
  const d = PD.dedupeSchedule(rows);
  assert.strictEqual(d.removed, 1);
  assert.deepStrictEqual(d.rows.map((x) => [x.plate, x.back, x.route]), [["305", T("08:00"), ""], ["304", T("09:30"), "路線 2"]]);
  const ov = PD.scheduleIssues(PD.parseCSV("305,06:00,09:00\n305,08:00,10:00\n306,06:00,07:00\n306,07:00,08:00").rows).overlaps;
  assert.deepStrictEqual(ov.map(([a, b]) => [a.plate, PD.m2t(a.out), PD.m2t(b.out)]), [["305", "06:00", "08:00"]]); // 剛好接上不算
});

test("平日、週六、週日、假日：依日期選時刻表，缺的往下找", () => {
  const hol = new Set(["2026-10-10"]);
  assert.strictEqual(PD.dayTypeOf(new Date(2026, 11, 18), hol), "weekday"); // 週五
  assert.strictEqual(PD.dayTypeOf(new Date(2026, 11, 19), hol), "sat");
  assert.strictEqual(PD.dayTypeOf(new Date(2026, 11, 20), hol), "sun");
  assert.strictEqual(PD.dayTypeOf(new Date(2026, 9, 10), hol), "holiday"); // 國慶日（週六）算假日
  const sc = [{ plate: "1", out: 360, back: 400 }];
  const saves = { 平日版: { dayType: "weekday", schedule: sc }, 週日版: { dayType: "sun", schedule: sc }, 其他: { schedule: sc } };
  assert.strictEqual(PD.pickSave(saves, "weekday"), "平日版");
  assert.strictEqual(PD.pickSave(saves, "sat"), "平日版"); // 沒有週六版 → 平日版
  assert.strictEqual(PD.pickSave(saves, "holiday"), "週日版"); // 沒有假日版 → 週日版
  saves.假日版 = { dayType: "holiday", schedule: sc };
  assert.strictEqual(PD.pickSave(saves, "holiday"), "假日版");
  assert.strictEqual(PD.pickSave({ 其他: { schedule: sc } }, "weekday"), null);
});

test("下午出車率高：洗車區可以清空，預約洗車不影響出車", () => {
  for (const seed of [7, 11, 99]) {
    const schedule = PD.demoSchedule(seed);
    const plates = PD.platesOf(schedule);
    const occ = PD.rearrange(depot, plates, PD.depMapAt(schedule, plates, T("04:30")), {}).occ;
    const st = { occ, schedule, washing: false, washRes: null };
    const normal = depot.order.filter((id) => depot.slots[id].zoneType !== "wash");
    for (let t = T("12:00"); t <= T("17:00"); t += 30) {
      const o = PD.simulate(depot, st, T("04:30"), t).finalOcc;
      const inside = Object.keys(o).length;
      assert.ok(36 - inside >= depot.washSlots.length, `seed ${seed} ${PD.m2t(t)} 外出 ${36 - inside} 台`);
      const inWash = depot.washSlots.filter((id) => o[id]).length;
      assert.ok(inWash <= normal.filter((id) => !o[id]).length, `seed ${seed} ${PD.m2t(t)} 洗車區清不空`);
    }
    // 預約 13:00–15:00：開始時洗車區清得空、預約中不會有車停進去、不增加衝突
    const base = PD.simulate(depot, st, T("04:30"));
    const s2 = PD.simulate(depot, Object.assign({}, st, { washRes: { from: T("13:00"), to: T("15:00") } }), T("04:30"));
    assert.strictEqual(s2.log.filter((e) => e.type === "move" && e.lv === "bad").length, 0);
    assert.strictEqual(s2.log.filter((e) => e.type === "back" && e.t >= T("13:00") && e.t < T("15:00") && depot.slots[e.slot].zoneType === "wash").length, 0);
    assert.strictEqual(s2.sum.conflicts, base.sum.conflicts);
    assert.strictEqual(s2.sum.overflow, 0);
  }
});

test("休班的車（今天沒有班次）排進洗車區，當天沒有洗車時段", () => {
  const schedule = PD.demoSchedule(7);
  const plates = PD.platesOf(schedule).concat(["901", "902"]); // 901、902 今天休班
  // 入庫建議：休班車第一名是洗車區
  const r = PD.suggest(depot, { occ: {}, schedule, washing: false, washRes: null }, "901", T("20:00"));
  assert.strictEqual(depot.slots[r.list[0].slot].zoneType, "wash");
  assert.ok(r.list[0].reasons.some((x) => x.t.includes("休班")));
  // 整場重排：36 台裡 2 台休班 → 休班車在洗車區、不增加衝突（擠掉 2 台有班的車，36 格剛好）
  const all = plates.filter((p) => p !== "335" && p !== "336");
  const dm = PD.depMapAt(schedule, all, T("04:30"));
  const lay = PD.rearrange(depot, all, dm, {});
  assert.strictEqual(lay.unplaced.length, 0);
  const slotOf = (p) => Object.keys(lay.occ).find((id) => lay.occ[id] === p);
  assert.strictEqual(depot.slots[slotOf("901")].zoneType, "wash");
  assert.strictEqual(depot.slots[slotOf("902")].zoneType, "wash");
  assert.strictEqual(PD.evaluate(depot, lay.occ, dm).conflicts, 0);
  // 模擬：休班車在洗車區 → 沒有洗車時段
  const sim = PD.simulate(depot, { occ: lay.occ, schedule, washing: false, washRes: null }, T("04:30"));
  assert.deepStrictEqual(sim.idleInWash.sort(), ["901", "902"]);
  assert.strictEqual(sim.washWindows.length, 0);
  assert.strictEqual(sim.sum.conflicts, 0);
  // 有預約洗車時，休班車不建議停洗車區
  const r2 = PD.suggest(depot, { occ: {}, schedule, washing: false, washRes: { from: T("13:00"), to: T("15:00") } }, "901", T("10:00"));
  assert.notStrictEqual(depot.slots[r2.list[0].slot].zoneType, "wash");
  // 停駛（班次停開）也算休班
  const off = PD.setTripsOff(schedule, "301", 0, "all", true).rows;
  const r3 = PD.suggest(depot, { occ: {}, schedule: off, washing: false, washRes: null }, "301", T("20:00"));
  assert.strictEqual(depot.slots[r3.list[0].slot].zoneType, "wash");
});

test("回場時就看明天的時刻表：明天休班的車回場直接停洗車區", () => {
  const today = [
    { plate: "301", out: T("06:00"), back: T("09:00") }, { plate: "301", out: T("13:00"), back: T("17:00") },
    { plate: "302", out: T("06:30"), back: T("16:00") },
  ];
  const tomorrow = [{ plate: "302", out: T("07:00"), back: T("10:00") }]; // 301 明天休班
  assert.strictEqual(PD.nextDep(today, "301", T("10:00"), tomorrow), T("13:00")); // 今天還有班
  assert.strictEqual(PD.nextDep(today, "301", T("18:00"), tomorrow), Infinity); // 今天跑完、明天休班
  assert.strictEqual(PD.nextDep(today, "302", T("18:00"), tomorrow), T("07:00") + 1440);
  assert.strictEqual(PD.nextDep(today, "301", T("18:00")), T("06:00") + 1440); // 沒給明天：假設和今天一樣
  assert.strictEqual(PD.nextTrip(today, "301", T("18:00"), false, tomorrow), null);
  const sim = PD.simulate(depot, { occ: { "C1": "301", "C2": "302" }, schedule: today, tomorrow, washing: false, washRes: null }, T("05:00"));
  const back301 = sim.log.filter((e) => e.type === "back" && e.plate === "301").pop();
  assert.strictEqual(depot.slots[back301.slot].zoneType, "wash");
  assert.ok(back301.msg.includes("明天休班"));
  const back302 = sim.log.find((e) => e.type === "back" && e.plate === "302");
  assert.notStrictEqual(depot.slots[back302.slot].zoneType, "wash");
  // 36 台：下午最早收班的車明天休班 → 它回場停進洗車區後，就不算可洗車時段
  const sc = PD.demoSchedule(7);
  const plates = PD.platesOf(sc);
  const lastBack = (p) => Math.max(...sc.filter((r) => r.plate === p && r.back != null).map((r) => r.back));
  const early = plates.filter((p) => lastBack(p) >= T("13:00")).sort((a, b) => lastBack(a) - lastBack(b))[0];
  const occ = PD.rearrange(depot, plates, PD.depMapAt(sc, plates, T("04:30")), {}).occ;
  const base = PD.simulate(depot, { occ, schedule: sc, washing: false, washRes: null }, T("04:30"));
  const s2 = PD.simulate(depot, { occ, schedule: sc, tomorrow: sc.filter((r) => r.plate !== early), washing: false, washRes: null }, T("04:30"));
  const parked = s2.log.filter((e) => e.type === "back" && e.plate === early).pop();
  assert.strictEqual(depot.slots[parked.slot].zoneType, "wash");
  assert.ok(base.washWindows.some((w) => w.to > parked.t)); // 原本之後還能洗
  assert.ok(s2.washWindows.every((w) => w.to <= parked.t), `${early} ${PD.m2t(parked.t)} 停洗車區，時段：${s2.washWindows.map((w) => PD.m2t(w.from) + "–" + PD.m2t(w.to))}`);
});

test("回場車位表：一台車一天回場多次，各次都有預定車位", () => {
  const sc = PD.demoSchedule(7);
  const plates = PD.platesOf(sc);
  const occ = PD.rearrange(depot, plates, PD.depMapAt(sc, plates, T("04:30")), {}).occ;
  const st = { occ, schedule: sc, washing: false, washRes: null };
  const plan = PD.makeReturnPlan(depot, st, T("04:30"));
  const multi = plates.find((p) => plan.rows.filter((r) => r.plate === p).length >= 2);
  assert.ok(multi, "範例資料應有一天回場多次的車");
  const mine = plan.rows.filter((r) => r.plate === multi);
  assert.deepStrictEqual(mine.map((r) => r.n), mine.map((_, i) => i + 1));
  assert.ok(mine.every((r) => r.of === mine.length && r.slot && r.out < r.back));
  // 每一次回場找得到自己那一筆；晚回 40 分鐘也一樣；出車前沒有
  for (const r of mine) {
    assert.strictEqual(PD.planRowFor(plan, multi, r.back), r);
    assert.strictEqual(PD.planRowFor(plan, multi, r.back + 40), r);
  }
  assert.strictEqual(PD.planRowFor(plan, multi, mine[0].out - 1), null);
  // 照時刻表跑：每次回場都停在預定車位
  const sim = PD.simulate(depot, Object.assign({}, st, { plan }), T("04:30"));
  const backs = sim.log.filter((e) => e.type === "back");
  assert.strictEqual(backs.length, plan.rows.length);
  backs.forEach((e, i) => assert.strictEqual(e.slot, plan.rows[i].slot, `${e.plate} ${PD.m2t(e.t)}`));
  assert.ok(plan.rows.every((r) => r.alt !== r.slot));
  assert.ok(plan.rows.filter((r) => r.alt).length >= plan.rows.length * 0.8, "大部分回場都有備用車位");
});

test("回場車位表：預定車位優先，被占用時改建議別格", () => {
  const sc = PD.demoSchedule(7);
  const plates = PD.platesOf(sc);
  const occ0 = PD.rearrange(depot, plates, PD.depMapAt(sc, plates, T("04:30")), {}).occ;
  const plan = PD.makeReturnPlan(depot, { occ: occ0, schedule: sc, washing: false, washRes: null }, T("04:30"));
  const sim = PD.simulate(depot, { occ: occ0, schedule: sc, washing: false, washRes: null, plan }, T("04:30"));
  const e = sim.log.find((x) => x.type === "back" && x.t >= T("12:00"));
  const occ = Object.assign({}, e.snap); // 回場那一刻的場內狀態（扣掉這台）
  delete occ[e.slot];
  const st = { occ, schedule: sc, washing: false, washRes: null, plan };
  const sg = PD.suggest(depot, st, e.plate, e.t);
  assert.strictEqual(sg.planned.slot, e.slot);
  assert.strictEqual(sg.list[0].slot, e.slot);
  assert.ok(sg.list[0].reasons.some((r) => r.t.includes("預定車位")));
  // 別台先停進預定車位
  const other = Object.assign({}, occ, { [e.slot]: "X99" });
  const sg2 = PD.suggest(depot, Object.assign({}, st, { occ: other }), e.plate, e.t);
  assert.strictEqual(sg2.planned.slot, e.slot);
  assert.notStrictEqual(sg2.list[0].slot, e.slot);
  assert.ok(!sg2.list.some((x) => x.slot === e.slot));
  const row = PD.planRowFor(plan, e.plate, e.t);
  if (row.alt && !occ[row.alt]) {
    assert.strictEqual(sg2.list[0].slot, row.alt, "預定車位被占用時，優先建議備用車位");
  }
  // 沒有車位表時照常建議
  assert.strictEqual(PD.suggest(depot, Object.assign({}, st, { plan: null }), e.plate, e.t).planned, null);
});

test("換時刻表（週五→週六→週日→週一）：回場時看明天的時刻表，晚上要移的車較少", () => {
  // 同一批 36 台：平日全出，週六 28 台、週日 22 台出車（其餘休班），時間各不相同
  const rnd = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const dayOf = (seed, active) => {
    const all = PD.demoSchedule(seed, 36), r = rnd(seed * 13 + 1);
    const keep = new Set(PD.platesOf(all).map((p) => [r(), p]).sort((a, b) => a[0] - b[0]).slice(0, active).map((x) => x[1]));
    return all.filter((x) => keep.has(x.plate));
  };
  const night = (occ, today, tomorrow, look) => {
    const sim = PD.simulate(depot, { occ, schedule: today, tomorrow: look ? tomorrow : null, washing: false, washRes: null }, PD.dayStart(today));
    const plates = Object.values(sim.finalOcc).filter(Boolean);
    const t1 = PD.dayStart(tomorrow), dm = {};
    for (const p of plates) dm[p] = PD.nextDep(tomorrow, p, t1);
    const re = PD.rearrange(depot, plates, dm, { washing: false, washRes: null, origin: sim.finalOcc });
    return { day: sim.sum, moved: re.moved.length, after: PD.evaluate(depot, re.occ, dm).conflicts, occ: re.occ };
  };
  const W = dayOf(7, 36), S = dayOf(101, 28), U = dayOf(211, 22), M = dayOf(307, 36);
  const res = {};
  for (const look of [false, true]) {
    const fs = night(PD.layoutFromSchedule(depot, W).occ, W, S, look);
    const su = night(fs.occ, S, U, look);
    const um = night(su.occ, U, M, look);
    res[look] = [fs, su, um];
    for (const x of res[look]) {
      assert.strictEqual(x.after, 0, "晚上重排後，隔天早上不會被擋");
      assert.strictEqual(x.day.overflow, 0);
    }
  }
  const sum = (arr) => arr.reduce((a, x) => a + x.moved, 0);
  console.log(`   晚上要移的車（週五→六、六→日、日→一）：不看明天 ${res[false].map((x) => x.moved).join("、")}；看明天 ${res[true].map((x) => x.moved).join("、")}`);
  assert.ok(sum(res[true]) < sum(res[false]), "看明天的時刻表，三晚合計要移的車比較少");
});

test("預留車位：考慮稍後回場的車，收班後要移的車較少；設定可以調整", () => {
  const sum = { "-1": 0, "0": 0, "3": 0 };
  for (const seed of [7, 11, 99, 23]) {
    const sc = PD.demoSchedule(seed);
    const occ = PD.layoutFromSchedule(depot, sc).occ;
    for (const k of [-1, 0, 3]) {
      const sim = PD.simulate(depot, { occ, schedule: sc, washing: false, washRes: null, reserveTries: k }, PD.dayStart(sc));
      assert.strictEqual(sim.sum.conflicts, 0);
      assert.strictEqual(sim.sum.overflow, 0);
      sum[k] += sim.night.moved;
    }
  }
  console.log(`   4 組班表收班後要移的車合計：不預留 ${sum["-1"]}、預留（預設）${sum["0"]}、推演前 3 格 ${sum["3"]}`);
  assert.ok(sum["0"] < sum["-1"]);
  // 設定存在場站設定；st.reserveTries 可以暫時覆蓋
  assert.strictEqual(PD.reserveTries(depot, {}), 0);
  const d2 = PD.buildDepot(Object.assign({}, PD.DEFAULT_DEPOT, { reserveTries: 6 }));
  assert.strictEqual(PD.reserveTries(d2, {}), 6);
  assert.strictEqual(PD.reserveTries(d2, { reserveTries: -1 }), -1);
});

console.log(`\n全部 ${passed} 項通過`);
