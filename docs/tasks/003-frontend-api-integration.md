# 003：前端 PostgreSQL API 整合

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

讓所有 React 頁面只透過讀取 API 顯示 PostgreSQL 中已發布的簡報，同時保留歷史彙整、日期路由、分類篩選與無障礙操作。

## 範圍

- 新增 `GET /api/briefings`，回傳依日期新到舊的完整 published `Edition[]`。
- 新增 `GET /api/briefings/:date`，只回傳指定日期的 published `Edition`。
- 首頁使用 latest endpoint；研究、新聞與歷史列表使用 collection endpoint；日期頁使用 by-date endpoint。
- 加入載入、空資料、404、錯誤與重試狀態。
- Vite 開發伺服器只把相對 `/api` proxy 至本機 Node API。
- 前端單元與端對端測試使用固定 API fixture；API 整合測試只使用 Testcontainers PostgreSQL。

## 資料與安全邊界

- 讀取 endpoint 不需要寫入 token，但只允許讀取 published 資料。
- 瀏覽器不得取得 `DATABASE_URL` 或 `BRIEFING_INGEST_TOKEN`，也不得加入相關 `VITE_*` 變數。
- API 回應必須經共用 `Edition` runtime parser 驗證；外部文字由 React 正常逸出，不注入 HTML。
- draft、資料庫錯誤與內部欄位不得從讀取回應洩漏。
- 本階段不部署、不操作正式資料庫，也不建立 ChatGPT 排程 connector。

## 驗收條件

- 首頁能顯示最新 published edition。
- 研究與新聞頁能跨版本彙整並依 `id` 去重，不會縮減成只顯示最新一期。
- 歷史列表依日期新到舊顯示，日期頁只取得指定 published edition。
- 空集合、部分內容、未知日期、錯誤與重試皆有自動化測試。
- 非同步載入完成後，`/research#id` 與 `/news#id` 仍會聚焦至指定內容。
- `npm run lint`、`npm run typecheck`、`npm run test`、`npm run build`、`npm run docs:check`、`npx playwright install chromium` 與 `npm run test:e2e` 全部通過。
