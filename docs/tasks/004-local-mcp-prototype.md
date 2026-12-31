# 004：本機 MCP 原型

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

建立只監聽 loopback 的 Streamable HTTP MCP adapter，讓本機 MCP client 能檢查 Daily Briefing API，並透過既有寫入 API 發布完整 `Edition`。MCP 不直接連 PostgreSQL，也不建立第二套資料驗證或寫入規則。

```text
本機 MCP client
  -> http://127.0.0.1:8787/mcp
  -> http://127.0.0.1:3000/api
  -> 本機 PostgreSQL
```

## 工具契約

| 工具 | 輸入 | 結果 |
| --- | --- | --- |
| `check_briefing_service` | 空物件 | API 與資料庫連線可用時回 `ready: true` |
| `check_briefing_sources` | `{ "urls": string[1..40] }` | 回傳 `status: "ok"` 與依輸入對位的 `used` |
| `publish_briefing` | `{ "edition": Edition }` | 回傳 `created`、`unchanged`、`conflict` 或 `duplicate_source` 與日期 |

`check_briefing_sources` 的輸入也是 strict object，只接受一至四十個互不相同的 HTTP(S) URL。成功 structured result 是 `{ "status": "ok", "used": boolean[] }`，順序與長度和輸入一致，不回傳已存在的 URL、edition 日期或內容。Preflight 不會保留來源，發布時 API 仍會在交易內重新檢查。

`publish_briefing` 的輸入 schema 是 strict object：不接受 caller 提供 `status`、token 或未知欄位。MCP 會驗證日期、分類、HTTP(S) URL、一至三筆 highlights、區段最多十筆、唯一 ID 與 highlight reference；既有 API 仍會再做權威驗證。成功寫入一律成為 published；相同內容可安全重送，同日期不同內容或跨日期重複來源絕不覆寫。

工具 annotations 固定如下：

| 工具 | read-only | destructive | idempotent | open-world |
| --- | --- | --- | --- | --- |
| `check_briefing_service` | 是 | 否 | 是 | 否 |
| `check_briefing_sources` | 是 | 否 | 是 | 否 |
| `publish_briefing` | 否 | 否 | 是 | 否 |

`publish_briefing` 會新增資料，因此不是 read-only；它不更新或刪除資料，且相同內容重送不產生額外結果，因此標為 non-destructive、idempotent。Annotations 只是 client 提示，不能取代伺服器驗證。

## 安全與失敗邊界

- MCP 固定監聽 `127.0.0.1`，API origin 也固定由 loopback 與 `API_PORT` 組成；設定不能把 Bearer token 導向外部 host。
- `BRIEFING_INGEST_TOKEN` 只由 MCP process 的 server-side 環境讀取，不是 tool argument，也不得出現在 URL、prompt、fixture、文件內容、日誌或 `VITE_*`。
- MCP protocol 只接受 `/mcp` 的 Streamable HTTP POST；另允許明確授權 Origin 的 CORS OPTIONS preflight，request body 上限為 1 MiB。
- 伺服器在讀取 body 前驗證 loopback Host，避免 DNS rebinding。沒有 `Origin` 的 native client 可連線；瀏覽器 Origin 預設全部拒絕，只有 `MCP_ALLOWED_ORIGIN` 明確指定的單一 loopback origin 可使用，且不回傳 wildcard CORS。
- MCP 到 API 的 request 不跟隨 redirect，並以 `MCP_REQUEST_TIMEOUT_MS` 同時限制 response headers 與 body。
- API 的原始錯誤 body、Edition 全文、token、資料庫 URL、密碼與 stack 不會轉送到 MCP result 或日誌。
- `409 BRIEFING_CONFLICT` 以正常 structured result 回 `conflict`；`409 BRIEFING_SOURCE_CONFLICT` 回 `duplicate_source`。兩者都不設 `isError`，也不揭露既有 edition 或來源內容。
- `401` 映射為 `configuration_error`；`413`／`422` 映射為 `rejected`；timeout、網路失敗、`503` 與無效 API response 映射為 `unavailable`。

`check_briefing_service` 沿用 API health check 的 `SELECT 1`，只能證明 API 與 PostgreSQL 連線可用，不宣稱 migration 或資料表完整。`check_briefing_sources` 若遇到授權設定錯誤或服務不可用，分別回 `configuration_error` 或 `unavailable`、空的 `used`，並設 `isError: true`。

排程應先檢查服務，再以 `check_briefing_sources` 排除硬重複，接著由 ChatGPT 對不同網址的同事件做最佳努力語意去重，最後才呼叫 `publish_briefing`。research 與 news 各可少於十筆，不得拿舊內容補足；零筆新內容時不呼叫發布工具，一筆以上則建立一至三筆 highlights。

## 測試隔離

MCP protocol tests 使用 SDK in-memory transport；HTTP tests 使用隨機 loopback port 與注入的 fake API client；API bridge tests 使用 mock fetch。HTTP tests 同時覆蓋 MCP 2.0 HTTP（protocol version `2026-07-28`）的 `server/discover` 與每次 request 的 envelope，以及以 `initialize` 協商的 2025 Streamable HTTP 流程。這些測試不讀 `.env`、不啟動 Compose、不連 `127.0.0.1:3000`，也不接觸任何資料庫。可在 Docker 關閉時單獨執行：

```bash
npm run test:mcp
```

Repository 的完整 `npm run test` 仍包含既有 Testcontainers PostgreSQL integration tests，因此完整檢查時 Docker Desktop 必須運作。

## 不在本階段範圍

- 本原型階段不負責把 MCP 加入 ChatGPT 外掛程式畫面；後續人工 Tunnel 驗收結果記錄在 [005：Secure MCP Tunnel 相容性](005-secure-mcp-tunnel.md)。
- 不建立 tunnel、OAuth、公開 HTTPS endpoint、非 loopback bind 或 rate limiting。
- 不部署、不操作正式資料庫，也不新增 production secret。
- 不支援覆寫、修訂或刪除同日期 edition。

Loopback URL 無法由 ChatGPT 雲端排程直接存取。Secure MCP Tunnel 與 ChatGPT 連接已在後續取得人工確認；這不授權改綁非 loopback、加入其他 MCP authentication、建立長期自動排程、部署或操作正式資料庫，這些行為仍必須先停止並取得人工確認。

後續狀態：2026-12-01，使用者已另行確認並在 ChatGPT 外部介面更新既有
每日排程。這不改變本原型的 loopback 與本機常駐邊界；目前完整現況見
[端到端運作流程](../architecture/daily-briefing-flow.md)。

## 驗收條件

- MCP v2 client 能透過真正的 Streamable HTTP 完成 MCP 2.0 `2026-07-28` discovery、列出目前四個工具並呼叫工具；2025 client 仍可透過 `initialize` 流程使用相同工具。後續新增的 `get_briefing_preferences` 契約見 [007：本機簡報偏好設定](007-local-briefing-preferences.md)。
- raw HTTP regression 以字面上的 `server/discover`、`Mcp-Protocol-Version`、`Mcp-Method` 與每次 request 的 `_meta` envelope 驗證協定，不只依賴 SDK client 自我驗證。
- strict schema、跨欄位關係與 unknown fields 在呼叫 API 前即被拒絕。
- source preflight、created、unchanged、conflict、duplicate_source、驗證失敗、授權失敗、timeout、網路與無效 response 都有固定、安全的結果。
- Host、Origin、route、method、content type 與 1 MiB body 上限都有自動化測試。
- MCP 測試不需要 Docker 或即時 API；完整 repository 檢查仍依 [AGENTS.md](../../AGENTS.md) 執行。

跨日期來源 identity、API preflight 與 PostgreSQL 原子去重的完整契約見 [006：跨版本來源去重](006-cross-edition-source-deduplication.md)。
