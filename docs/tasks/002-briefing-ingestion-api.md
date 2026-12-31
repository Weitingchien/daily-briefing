# Briefing 寫入 API

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

建立本機、具驗證與授權的寫入 endpoint，讓後續 ChatGPT 排程整合能把結構化 `Edition` 保存到 PostgreSQL。通過驗證的內容直接成為 published edition。

## 本階段範圍

- 新增 `POST /api/briefings`。
- 使用 server-side `BRIEFING_INGEST_TOKEN` Bearer 驗證。
- 嚴格驗證完整 `Edition`，由伺服器強制寫入 `published`。
- 同日期、同內容的重送為冪等成功，不建立重複資料。
- 同日期、不同內容或既有 draft 回 `409`，不得覆寫。
- 使用真正的暫時 PostgreSQL 進行 integration tests。
- 更新本機設定、API 契約與安全操作文件。

## 不在本階段範圍

- 不修改前端資料來源。
- 不建立 ChatGPT connector、plugin、MCP 或排程工具。
- 不對外開放本機 API。
- 不部署、不選擇 hosting、不操作 production migration 或正式資料庫。
- 不建立同日期內容的覆寫、修訂或刪除流程。

## 寫入契約

- 只接受 `Content-Type: application/json` 與正確的 Bearer token。
- body 只能包含既有 `Edition` 欄位，不接受 caller 提供 `status` 或未知欄位。
- `highlights` 接受一至三筆，且必須引用同一份 body 的 research 或 news。
- research 與 news 各最多十筆；區段 id 與 highlight reference 必須一致且唯一。
- URL 只接受 HTTP(S)，日期使用有效的 `YYYY-MM-DD` 日曆日期。
- request body 上限為 1 MiB；任何驗證失敗都不得部分寫入。
- 新增回 `201`，相同內容重送回 `200`，內容衝突回 `409`。
- 錯誤回應不得洩漏 token、body、資料庫 URL、密碼、SQL 或 stack trace。

## 驗收條件

- 缺少、錯誤或格式不正確的 token 回 `401`，且不查詢或寫入資料庫。
- 有效 Edition 建立後，資料庫狀態為 `published`，latest endpoint 能讀回相同內容。
- 相同 request 重送只保留一列；並行相同 request 也不產生重複資料。
- 同日期不同內容及既有 draft 都回 `409`，原資料保持不變。
- 無效 JSON、media type、超限 body、未知欄位、零筆或超過三筆 highlights、懸空 highlight、重複 id 與超過十筆資料都會被拒絕。
- PostgreSQL 不可用時回 sanitized `503`。
- integration tests 只使用 Testcontainers 建立的暫時 PostgreSQL，不讀 `.env`，也不連 Compose 或正式資料庫。
- 完成 repository 規定的 lint、typecheck、test、build、docs 與 Playwright 檢查。

## 停止條件

後續已在人工確認後選擇需要桌面常駐的本機 MCP 與 Secure MCP Tunnel 路徑；本階段沒有因此改成公開 API 或操作正式資料庫。跨日期來源去重與 preflight 的後續契約見 [006：跨版本來源去重](006-cross-edition-source-deduplication.md)。若要改用 hosted API、建立長期自動排程、加入正式 secrets 或操作正式資料庫，仍必須先停止並取得人工確認。
