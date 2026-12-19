# 與市面上場站調度系統的比較

> 2026-12-19 整理。競品資料來自各廠商公開的網頁、新聞稿和型錄，沒有實際試用，細節以廠商說明為準。

---

## 1. 一句話定位

> **給傳統客運、遊覽車場站用的停車調度工具：不用裝定位設備，開瀏覽器就能用，依下一班出車時間排車位，事先找出會被擋的車。**

國外的大型系統多半是整套營運平台的一個模組，要搭配車機、定位設備和排班系統一起導入。本系統專做「車停哪格才不會擋」這一件事，適合沒有這些設備的中小型場站。

---

## 2. 市面上有哪些系統

| 類型 | 代表產品 | 主要客戶 | 特點 |
|---|---|---|---|
| 大型營運平台的場站模組 | IVU.suite（IVU.vehicle）、INIT MOBILE-DMS、PSI PSItraffic/DMS、Trapeze Yard Management、ISR Transit、Hitachi SmartYard | 歐美大城市的公車、電車業者 | 自動分配車位，搭配車上定位、場站天線，車位顯示在車機或入口看板；和排班、行車監控整合 |
| 電動巴士場站與充電 | Vector vCharM.DMS（80 台以下車隊）、Capte Depot | 導入電動巴士的業者 | 車位分配和充電排程一起規劃，看電量、充電樁 |
| 排班與營運平台 | Optibus、RapidData | 公車業者的排班、派車部門 | 重點是人員、車輛派班；公開資料沒有提到分配實體車位（RapidData 有車位管理，但以人員排班為主） |
| 現場追蹤 | ETA Yard Management | 公車業者 | 共用畫面看每台車停在哪；車開出地理圍欄時自動清空車位 |
| 台灣本地 | 查不到專做場站停車排位的產品 | — | 常見的是車隊管理（GPS 動態）和排班系統；場站停車多半靠調度員經驗、白板和 LINE |

---

## 3. 功能比較

✓ 有　△ 部分　✗ 沒有　? 公開資料沒有提到

| 功能 | 本系統 | 大型平台的場站模組 | 電動巴士場站 | 排班平台 | 人工（白板、LINE） |
|---|:-:|:-:|:-:|:-:|:-:|
| 依下一班出車時間建議車位 | ✓ | ✓ | ✓ | ? | 靠經驗 |
| 前後堆疊、單一車道的擋車檢查 | ✓ | △（以車道先進先出為主） | ? | ✗ | 靠經驗 |
| 斜出、繞路出車（多條出車路線、各有成本） | ✓ | ? | ? | ✗ | 靠經驗 |
| 每個建議寫出理由 | ✓ | ? | ? | ✗ | — |
| 晚間整場重排，盡量少移車 | ✓ | △ | ? | ✗ | 靠經驗 |
| 照時刻表模擬一整天、時間軸回放 | ✓ | ? | △（充電模擬） | △（排班模擬） | ✗ |
| 回場車位表，列印或貼到 LINE | ✓ | △（顯示在車機、看板） | △ | ✗ | 手寫 |
| 洗車區、休班車的安排 | ✓ | △（維修、保養車位） | ? | ✗ | 靠經驗 |
| 送廠、維修、停駛，班次轉給別台 | ✓ | ✓ | ✓ | ✓ | 手動 |
| 平日、週六、週日、假日時刻表自動切換 | ✓ | ✓ | ✓ | ✓ | 手動 |
| 盤點：逐格核對現場 | ✓ | 用定位自動做 | 用定位自動做 | ✗ | 巡場 |
| 自動定位（GPS、場站天線） | ✗ | ✓ | ✓ | △ | ✗ |
| 車機顯示車位 | ✗ | ✓ | ✓ | ✗ | ✗ |
| 電動車充電排程 | ✗ | △ | ✓ | △ | ✗ |
| 人員排班 | ✗ | ✓ | ? | ✓ | 另外處理 |
| 多人同時操作 | 第二階段 | ✓ | ✓ | ✓ | LINE 群 |
| 多場站 | 第三階段 | ✓ | ✓ | ✓ | — |
| 要另外裝的設備 | 不用 | 車機、天線、伺服器 | 車機、充電樁介接 | 不用 | 不用 |
| 導入時間（估計） | 數天到兩週 | 數月以上的專案 | 數週到數月 | 數週到數月 | — |

---

## 4. 本系統的特色

1. **照台灣場站的實際格局設計。** 前後堆疊、單一車道、A 區擋 B 區前排、要斜出才出得去，這些擋車關係可以照現場設定。國外系統的公開資料，多以歐洲的車道式場站（同一條車道先進先出）為主。
2. **不用裝任何設備。** 不需要定位天線、車機或伺服器，開瀏覽器就能用；第一階段可以離線使用。沒有定位設備時，用「盤點模式」和「動態修正」讓系統跟上現場。
3. **建議看得懂。** 每個建議車位都寫出理由，例如「比隔壁那台晚出車」「停洗車區，預約洗車前會開走」，調度員可以判斷要不要照做。
4. **事先找出問題。** 照時刻表模擬一整天，列出哪個時間點、哪台車會被擋，可以用時間軸回放。不用等到出車時才發現。
5. **配合現場的溝通習慣。** 停車配置圖和回場車位表可以直接貼到 LINE 群，也可以列印貼在出入口。一台車一天回場多次，每次都有預定和備用車位。
6. **照顧在地營運細節。** 凌晨 4 點換日、半夜回場、連班不回站、休班車停洗車區、平日／週六／週日／假日時刻表，都已內建。
7. **小、快、便宜。** 專做停車調度，導入只要設定場站和匯入時刻表，不用和其他系統整合。

---

## 5. 本系統沒有的（要誠實說明）

| 項目 | 說明 | 替代做法 |
|---|---|---|
| 自動定位 | 不知道車實際停在哪，要靠人回報 | 自動照時刻表加上動態修正、盤點模式；第二階段的手機版讓場站人員回報 |
| 車機、入口看板顯示車位 | 不能直接傳到車上 | 回場車位表列印或貼 LINE；入口看板、LINE 自動推播列在後續規劃 |
| 電動車充電排程 | 不考慮電量和充電樁 | 目前場站以柴油車為主；之後有需要再加 |
| 人員排班 | 只管車停哪，不管司機 | 沿用現有的排班方式 |
| 和其他系統介接 | 時刻表要匯入 CSV 或從 Excel 貼上 | 第三階段規劃介接排班系統 |
| 保證數學上最佳 | 用經驗法則加局部搜尋，不保證最佳 | 實務上一秒內算出不會被擋、移車最少的排法；見 PLAN.md 4.1 |

---

## 6. 適合誰

- 中小型客運、遊覽車業者，一個場站約 20 到 80 台車。
- 場站是前後堆疊或單一車道，常常要移車。
- 沒有車上定位或場站天線，停車靠調度員經驗、白板和 LINE。
- 想先低成本試用，看得到效果再擴充。

**比較不適合：** 已經導入整套國外營運平台的大型業者（場站模組通常已包含），或主要需求是電動車充電排程的業者。

---

## 7. 被問到「國外不是有現成的嗎？」可以這樣回

> 國外的系統很完整，但多半是整套平台的一部分，要裝車機和定位設備，導入是幾個月以上的專案，價格也是大型業者的規模。它們的設計也以歐洲的車道式場站為主。
> 我們專做台灣傳統場站的停車調度：照你們現場的擋車關係設定，不用裝設備，開瀏覽器就能用，幾天內就能用你們的時刻表跑模擬。之後有需要，再加手機回報、LINE 推播和報表。

---

## 8. 資料來源

- IVU.suite 場站管理：[IVU 車隊與場站管理](https://www.ivu.com/en/solutions/highlights/electric-mobility/edms)、[regiobus 圖形化停車調度](https://www.ivu.com/en/all-news/details/regiobus-potsdam-mittelmark-enhances-its-depot-management-system-to-include-graphical-parking-dispatch)、[BVB 巴塞爾](https://www.ivu.com/en/all-news/details/ivusuite-ensures-intelligent-depot-management-at-basler-verkehrs-betriebe-bvb)
- INIT MOBILE-DMS：[Smart Solutions for Yard Management](https://www.initse.com/enus/news-resources/blog-podcast/smart-solutions-for-yard-management/)、[Leipzig 案例](https://www.initse.com/ende/news-resources/knowledge-database/articles/2014/initiative03-leipzig/)
- PSI PSItraffic/DMS：[產品頁](https://psi.de/en/solutions/products/psitrafficdms)、[DMS Bus 型錄](https://www.psi.de/fileadmin/downloads/en/resources/download_center/EN_Flyer_DMS_Bus.pdf)
- Trapeze：[Yard Management 解決方案說明](https://go.trapezegroup.com/rs/430-MBX-989/images/Trapeze_SolutionGuide-YardManagement.pdf)
- ISR Transit：[Depot & Garage Management](https://isrtransit.com/depot-garage-management/)、[RTL 案例新聞](https://www.masstransitmag.com/home/press-release/11185767/isr-transit-isr-transit-and-ubisense-implement-north-americas-first-fully-automated-real-time-transit-yard-solution)
- Hitachi：[SmartYard](https://www.hitachimms.com/products/smartyard/)
- Vector：[vCharM.DMS](https://www.vector.com/en/product/vcharm-dms/)
- Capte：[Depot](https://www.capte.co/products-services/software/depot)
- ETA：[Yard Management](https://etatransit.com/resources/blog/stop-hunting-for-buses-start-running-your-yard/)
- RapidData：[Depot Management](https://www.rapiddata.com/solutions/depot-management)
- Optibus：[Depot Vehicle Allocation 說明](https://help.optibus.com/en/articles/477139-depot-vehicle-allocation-preference)、[Operations 模組新聞](https://route-one.net/suppliers/optibus-debuts-operations-module-to-mitigate-depot-challenges/)
- 學術：[Dispatching Buses in Parking Depots（Transportation Science, 2001）](https://pubsonline.informs.org/doi/10.1287/trsc.35.3.322.10151)
- 台灣：[公車總站的角色（聯合新聞網）](https://udn.com/news/story/7324/9147629)、[公路車輛調度問題之研究：以新竹客運為例](https://ir.lib.nycu.edu.tw/handle/11536/60115)

**限制：** 競品功能來自廠商的行銷資料，沒有實際試用；表中「?」表示公開資料沒有提到，不代表一定沒有。價格都沒有公開；表中競品的導入時間是依系統規模推估，不是廠商公布的數字。台灣本地的場站停車排位產品，用網路搜尋沒有找到，可能有未公開或客製的系統。

---

© 2026 maxi119 版權所有，保留一切權利。詳見 [LICENSE](LICENSE)。
