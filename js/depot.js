/* Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。 */
/* 場站設定與阻擋圖建構（見 PLAN.md 第 3、6 節） */
(function (root) {
  "use strict";
  const PD = (root.PD = root.PD || {});

  PD.clone = (o) => JSON.parse(JSON.stringify(o));

  /* 第一個場站：總站（依 park.jpg 草圖） */
  PD.DEFAULT_DEPOT = {
    id: "main",
    name: "總站",
    version: 3, // 預設配置有改時加 1，舊存檔開啟時會自動更新成新配置

    softFullRatio: 0.9, // 區塊占用率達此比例視為「停滿」，造成軟阻擋
    entrance: { x: 8, y: 228, label: "出入口（單一車道）" },
    zones: [
      {
        id: "E", name: "出口待發", type: "staging", kind: "row", depth: 1,
        slots: ["E1", "E2"], blocks: ["B"], // 擋住 B 區進出路徑
        queue: true, // 單一車道前後排：E1 靠出口先出，E2 要等 E1 開走
        layout: { x: 36, y: 211, w: 120, h: 34, dir: "right", gap: 6 },
      },
      {
        id: "A", name: "A 區", type: "normal", kind: "row", depth: 2,
        slots: ["A1", "A2", "A3"],
        layout: { x: 200, y: 110, w: 152, h: 42, dir: "right", gap: 0 },
      },
      {
        id: "B", name: "B 區", type: "normal", kind: "lanes", lanes: 12, depth: 2,
        frontRow: {
          blockedBy: { A1: [1, 2, 3, 4], A2: [5, 6, 7, 8], A3: [9, 10, 11, 12] },
          sideExit: { cost: 3, edge: false }, // 正前方有車、B 前排左右相鄰都空：偏 3 次斜出
        },
        layout: { x: 200, y: 300, laneW: 38, slotH: 88, gap: 6 },
      },
      {
        id: "C", name: "C 區", type: "normal", kind: "row", depth: 3,
        slots: ["C1", "C2"], softBlockedBy: ["B"],
        layout: { x: 730, y: 30, w: 40, h: 120, dir: "right", gap: 6 }, // 左右並排
      },
      {
        id: "D", name: "D 洗車區", type: "wash", kind: "row", depth: 3,
        slots: ["D1", "D2", "D3", "D4", "D5"], softBlockedBy: ["B"],
        layout: { x: 850, y: 300, w: 130, h: 34, dir: "down", gap: 6 },
      },
    ],
  };

  const pad = (n) => String(n).padStart(2, "0");

  /* 把設定檔展開成「車位 + 出口路徑」的阻擋圖 */
  PD.buildDepot = function (cfg) {
    const slots = {}, zones = {}, order = [];
    const zoneById = {};
    for (const z of cfg.zones) zoneById[z.id] = z;

    const add = (z, s) => {
      s.zone = z.id;
      s.zoneType = z.type || "normal";
      s.softBlockedBy = z.softBlockedBy || [];
      slots[s.id] = s;
      zones[z.id].push(s.id);
      order.push(s.id);
    };

    for (const z of cfg.zones) {
      zones[z.id] = [];
      const L = z.layout || {};
      if (z.kind === "lanes") {
        const fr = z.frontRow || {};
        const by = fr.blockedBy || {};
        const frontOf = (k) => Object.keys(by).find((a) => by[a].includes(k));
        for (let d = 1; d <= z.depth; d++) {
          for (let k = 1; k <= z.lanes; k++) {
            const id = `${z.id}${d}-${pad(k)}`;
            const sameLane = [];
            for (let j = 1; j < d; j++) sameLane.push(`${z.id}${j}-${pad(k)}`);
            const a = frontOf(k);
            const paths = [{ clear: sameLane.concat(a ? [a] : []), cost: 1, via: "直出" }];
            const se = fr.sideExit;
            if (se && a) {
              const nb = [k - 1, k + 1].filter((x) => x >= 1 && x <= z.lanes);
              if (nb.length === 2 || (se.edge && nb.length)) {
                paths.push({
                  clear: sameLane.concat(nb.map((x) => `${z.id}1-${pad(x)}`)),
                  cost: se.cost || 3,
                  via: "斜出",
                });
              }
            }
            add(z, {
              id, lane: k, row: d,
              x: L.x + (k - 1) * L.laneW, y: L.y + (d - 1) * (L.slotH + L.gap),
              w: L.laneW - 4, h: L.slotH,
              depth: (z.depthBase || 2) + d,
              exitPaths: paths,
            });
          }
        }
      } else {
        const down = L.dir === "down";
        z.slots.forEach((id, i) => {
          const off = i * ((down ? L.h : L.w) + (L.gap || 0));
          add(z, {
            id,
            x: L.x + (down ? 0 : off), y: L.y + (down ? off : 0), w: L.w, h: L.h,
            depth: z.depth != null ? z.depth : 2,
            exitPaths: [{ clear: z.queue ? z.slots.slice(0, i) : [], cost: 1, via: "直出" }],
          });
        });
      }
    }

    /* 「blocks」：某區塊的車位擋住另一區塊所有車位的每一條出口路徑 */
    for (const z of cfg.zones) {
      for (const target of z.blocks || []) {
        for (const id of zones[target] || []) {
          for (const p of slots[id].exitPaths) p.clear = p.clear.concat(zones[z.id]);
        }
      }
    }

    return {
      cfg, slots, zones, order, zoneById,
      name: cfg.name || cfg.id,
      softFullRatio: cfg.softFullRatio != null ? cfg.softFullRatio : 0.9,
      washSlots: order.filter((id) => slots[id].zoneType === "wash"),
    };
  };
})(typeof window !== "undefined" ? window : globalThis);
