# 早期開發階段規格索引（001–008）

> **歷史設計紀錄**：本目錄保存 Daily Briefing 早期開發階段（001–008）的功能規格與設計決策紀錄，僅供了解系統演進脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 文件清單

| 編號 | 規格文件 | 摘要 |
| --- | --- | --- |
| 001 | [PostgreSQL／API 第一階段](001-postgres-api-foundation.md) | 建立 PostgreSQL 資料表、遷移機制與基礎讀取 API |
| 002 | [Briefing 寫入 API](002-briefing-ingestion-api.md) | 建立具 `BRIEFING_INGEST_TOKEN` 驗證與冪等保護的 `POST /api/briefings` 寫入契約 |
| 003 | [003：前端 PostgreSQL API 整合](003-frontend-api-integration.md) | 將所有 React 頁面改由本機 PostgreSQL 讀取 API 載入已發布簡報 |
| 004 | [004：本機 MCP 原型](004-local-mcp-prototype.md) | 建立 loopback Streamable HTTP MCP 伺服器原型與早期核心工具契約 |
| 005 | [005：Secure MCP Tunnel 相容性](005-secure-mcp-tunnel.md) | 定義 OpenAI Secure MCP Tunnel 協定相容性、憑證與信任邊界 |
| 006 | [006：跨版本來源去重](006-cross-edition-source-deduplication.md) | 加入跨日期來源硬去重與 `check_briefing_sources` 預檢流程 |
| 007 | [007：本機簡報偏好設定](007-local-briefing-preferences.md) | 於本機 PostgreSQL 保存搜尋關鍵字與排程期望設定，供 `/settings` 與 MCP 共用 |
| 008 | [008：每日收錄上限](008-daily-publish-limits.md) | 在本機簡報偏好中加入研究與科技新聞的每日收錄上限 |

## 現行文件入口

- 現行 API、資料庫、MCP 工具與環境變數契約：[技術參考](../reference.md)
- 系統架構與運作流程：[系統流程](../architecture/daily-briefing-flow.md)
- 安裝與啟用指南：[開始使用](../getting-started.md)
