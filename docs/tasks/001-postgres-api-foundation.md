# PostgreSQL／API 第一階段

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

建立可連線 PostgreSQL 的 Node.js TypeScript API，讓前端可以讀取最新一期 Daily Briefing。

## 本次範圍

- 建立 Node.js TypeScript API。
- 新增 `GET /api/health`。
- 建立 PostgreSQL migration。
- 建立 `briefing_editions` 資料表。
- 建立測試 seed。
- 新增 `GET /api/briefings/latest`。
- 加入 API integration tests。
- 更新 README 開發說明。

## 不在本次範圍

- 不部署正式環境。
- 不執行 production migration。
- 不建立每日內容排程。
- 不實作登入或管理後台。
- 不移除現有 `src/briefings.ts`。

## 驗收條件

- API 能從 PostgreSQL 取得最新的 published edition。
- 找不到資料時回傳明確的 404。
- 日期使用 `YYYY-MM-DD` 與 `Asia/Taipei`。
- 測試不得依賴正式資料庫或即時外部服務。
- 現有前端路由與功能不能受到影響。
- 不得將資料庫密碼放進 `VITE_*` 或原始碼。

## 必須執行的檢查

- `npm run lint`
- `npm run typecheck`
- `npm run test`
- `npm run build`
- `npm run docs:check`
- `npm run test:e2e`

## 必須停止並詢問使用者的情況

- 需要刪除或覆蓋資料。
- 需要新增正式環境 secret。
- 需要選擇資料庫 hosting 服務。
- 需要破壞現有 API 或前端資料格式。
- 需求存在兩種以上合理解讀。

## 完成回報

列出：

- 修改的檔案。
- 建立的 API 與 migration。
- 實際執行並通過的檢查。
- 未執行的檢查及原因。
- 尚存風險與下一階段建議。
