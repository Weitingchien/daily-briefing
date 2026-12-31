# 005：Secure MCP Tunnel 相容性

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

讓經人工建立的 OpenAI Secure MCP Tunnel 能把 ChatGPT 的 MCP 請求安全轉送到既有 loopback endpoint，同時維持 API、PostgreSQL listener 與憑證只存在本機。MCP request、tool input 與 result 仍會經 OpenAI Tunnel 傳輸。

```text
ChatGPT
  -> OpenAI Secure MCP Tunnel
  -> 本機 tunnel-client
  -> http://127.0.0.1:8787/mcp
  -> http://127.0.0.1:3000/api
  -> 本機 PostgreSQL
```

Tunnel client 只建立出站連線；MCP 與 API 不改綁公開介面，也不在 repository 保存 tunnel ID、runtime key、profile 或任何憑證。Tunnel 是傳輸路徑，不是資料不離開本機或使用者授權的保證。

## 協定相容性

- 本次 Tunnel 測試實際觀察到 MCP 2.0 HTTP（protocol version `2026-07-28`）先呼叫 `server/discover`，每次 request 帶 `Mcp-Protocol-Version`、`Mcp-Method` 與 `_meta` envelope；工具呼叫另帶與 body 一致的 `Mcp-Name`。這不表示所有 ChatGPT client 都只使用此流程。
- MCP server 使用 v2 server handler 處理 MCP 2.0 每次 request 的流程，並保留以 `initialize` 協商的 2025 Streamable HTTP stateless fallback，避免破壞 MCP Inspector 等既有 client。
- `/mcp` 仍只接受 POST；受控瀏覽器 preflight 仍可使用 OPTIONS。
- Host、Origin、1 MiB body 上限、固定工具 schema、錯誤消毒與 API timeout 不因 Tunnel 而放寬。

## 憑證與信任邊界

- Runtime key 只供 tunnel-client 向 OpenAI Tunnel 驗證身分，必須存放在 repository 外，檔案權限只允許目前使用者讀取。
- `BRIEFING_INGEST_TOKEN` 仍只由本機 API 與 MCP process 的 server-side 環境讀取；Tunnel、ChatGPT 與 tool arguments 都不取得 token。
- 選擇「無需身分驗證」表示 MCP server 沒有第二層 OAuth 或使用者身分驗證。Runtime key 只驗證 `tunnel-client` 到 OpenAI control plane；實際可見性與使用權由 Tunnel 的 organization／workspace 關聯、Platform Tunnel 權限及 ChatGPT workspace 控制共同決定。
- 建立或編輯 Tunnel 需要 `Tunnels Read + Manage`；執行 `tunnel-client` 或在 ChatGPT 選取 Tunnel 需要 `Tunnels Read + Use`。Tunnel 必須關聯正確的 Platform organization 與目標 ChatGPT workspace；ChatGPT workspace 仍須允許自訂 MCP，且可能受 Lockdown 等安全政策限制。
- MCP request、tool input 與 result 會經 Tunnel 傳送給已連線的 OpenAI 產品；不得把秘密放進 tool payload。
- 建立 ChatGPT 外掛程式會產生持續性授權；只應連到自己管理、了解其工具行為的 MCP server。

## 測試與驗收

- raw HTTP 測試驗證 `server/discover` 與 `tools/list` 在 `2026-07-28` 回 200，並列出 `check_briefing_service`、`check_briefing_sources` 與 `publish_briefing`。
- MCP v2 client 端到端測試確認協商結果為 modern，且能列出與呼叫工具。
- 2025 client 端到端測試確認 `initialize` fallback 仍能列出並呼叫相同工具。
- 既有 strict input、結果映射、敏感資訊消毒、Host／Origin 與 body limit 測試全部保持通過。
- 手動 smoke test 應先執行 tunnel-client doctor，再啟動 tunnel；ChatGPT 建立外掛程式時，Tunnel log 的 `server/discover` 與後續工具探索不得再出現 target HTTP 400。
- 建立後先呼叫 read-only 的 `check_briefing_service`，再確認 read-only 的 `check_briefing_sources`；在未確認工具 schema、來源去重結果與權限前，不呼叫 `publish_briefing`。

截至 2026-11-30，ChatGPT 自訂 MCP 外掛程式建立、工具探索、從 ChatGPT 呼叫 `check_briefing_service` 與 `publish_briefing`、一次性排程寫入，以及透過 API 讀回 PostgreSQL 內容都已完成人工驗收。這可把目前的本機 Tunnel 串接標記為完成，但不代表跨日期去重改動已經部署，也不代表已建立或授權長期每日排程。跨日期來源檢查與 `duplicate_source` 契約見 [006：跨版本來源去重](006-cross-edition-source-deduplication.md)。

後續狀態：2026-12-01，使用者已另行確認並在 ChatGPT 外部介面更新既有
「每日興趣摘要」，設定為每天 08:00（`Asia/Taipei`）使用新的搜尋、去重與
發布流程。這仍是需要本機服務常駐的 Tunnel 流程，不是部署；完整現況見
[端到端運作流程](../architecture/daily-briefing-flow.md)。

## 不在本階段範圍

- 不部署、不改成公開 endpoint、不操作正式資料庫。
- 不把 runtime key、tunnel profile 或 ChatGPT 授權資料加入 repository 或 CI。
- 不自動建立、刪除或輪替 Tunnel，也不修改組織權限或付費設定。
- 一次性排程 smoke test 不自動授權長期排程呼叫 `publish_briefing`；正式每日排程的工具權限與失敗處理需另行審查。
- 不支援覆寫、修訂或刪除同日期 edition。

若下一步需要長期 hosting、正式 PostgreSQL、TLS、production secrets、公開網路入口，或建立／修改長期自動排程寫入，必須先停止並取得人工確認。
