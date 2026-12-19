/* Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。 */
/* 範例時刻表產生器（固定亂數種子，每次結果相同） */
(function (root) {
  "use strict";
  const PD = (root.PD = root.PD || {});

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 36 台車，早上 05:30–09:00 第一班，每台 2–4 班，部分連班不回站，晚上全部回場 */
  PD.demoSchedule = function (seed, count) {
    const rnd = mulberry32(seed || 7);
    const R = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const r5 = (m) => Math.round(m / 5) * 5;
    const rows = [];
    for (let i = 1; i <= (count || 36); i++) {
      const plate = String(300 + i);
      const main = "路線 " + (((i - 1) % 5) + 1); // 每台車大多跑固定路線
      let out = r5(R(330, 540));
      for (let n = 1; ; n++) {
        const back = Math.min(r5(out + R(80, 220)), 1380);
        const last = n >= 4 || back >= R(1020, 1200);
        const chain = !last && rnd() < 0.25;
        const route = rnd() < 0.15 ? "路線 " + R(1, 5) : main;
        rows.push({ plate, out, back: chain ? null : back, route, note: chain ? "連班不回站" : "" });
        if (last) break;
        out = chain ? back + 10 : r5(back + R(30, 180));
      }
    }
    return rows;
  };
})(typeof window !== "undefined" ? window : globalThis);
