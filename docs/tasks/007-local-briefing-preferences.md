# 007：本機簡報偏好設定

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

讓每一份單機 Daily Briefing instance 將自己的搜尋關鍵字、外部排程期望時間與
時區保存在本機 PostgreSQL，並由設定頁與 MCP 讀取同一份資料。這不新增中央
登入、多租戶資料，也不建立或修改 ChatGPT Scheduled Task。

後續 [008：每日收錄上限](008-daily-publish-limits.md) 在同一份偏好加入 research
與 news 的發布上限；以下 JSON 與 MCP 範例反映擴充後的現行契約。

## 固定語意

- `keywords` 是零至二十個有序字串；空陣列代表尚未設定，排程必須停止，不
  搜尋也不發布。
- `scheduleTimezone` 與 `expectedRunTime` 只描述外部 ChatGPT 排程的期望設定。
  儲存成功不代表外部排程已變更；設定頁提供可複製的更新指令供使用者人工
  套用。
- `Edition.date` 仍固定為 `Asia/Taipei` 日曆日期，不受排程時區影響。
- 每個關鍵字經 Unicode NFKC、首尾空白與連續空白整理；整理後以 JavaScript
  Unicode lowercase key 拒絕重複。顯示值單筆最多八十個 Unicode code points，
  全部最多五百個；lowercase key 可能因 Unicode 展開而較長。Lone surrogate、
  C0/C1 control，以及明列的 soft-hyphen、zero-width 與 bidi formatting controls
  會被拒絕；不宣稱封鎖所有 Unicode 視覺不可見字元。
- 時間固定為 `HH:mm`；時區必須是 Node 與 PostgreSQL 都認得的 IANA 名稱。

## 資料庫

新增 `003_add_local_briefing_preferences.sql`，不修改已套用的 `001` 或 `002`：

- `briefing_preferences` 只允許 `singleton_id = 1`，保存時區與時間；trigger 以
  PostgreSQL `pg_timezone_names` 作第二層驗證。
- `briefing_preference_keywords` 保存位置、顯示值與 normalized value，並以
  singleton、位置及 normalized value 約束順序與唯一性。
- 初始設定為空關鍵字、`Asia/Taipei`、`08:00`。Migration 不從歷史 edition
  猜測偏好，也不改寫 editions 或 source claims。
- 完整取代會先鎖定 singleton，再於同一 transaction 刪除舊關鍵字、更新時間
  與時區、插入新關鍵字；任一步驟失敗都 rollback。

## API

| Method 與路徑 | 契約 |
| --- | --- |
| `GET /api/briefing-preferences` | 回傳 canonical preferences |
| `PUT /api/briefing-preferences` | strict JSON 完整取代；成功回傳 canonical preferences |

Request 與成功 response 均為：

```json
{
  "keywords": ["AI agents", "PostgreSQL"],
  "researchPublishLimit": 10,
  "newsPublishLimit": 10,
  "scheduleTimezone": "Asia/Taipei",
  "expectedRunTime": "08:00"
}
```

寫入時以 API 所在的 Node 與 PostgreSQL timezone data 為權威。瀏覽器解析成功
response 時只驗證 strict 欄位與 IANA 名稱語法，不會以可能較舊的瀏覽器 tzdata
否決已由伺服器接受的 canonical value。

未知或缺少欄位、非法關鍵字／時間／時區回
`422 INVALID_BRIEFING_PREFERENCES`；JSON、Content-Type、body size 與資料庫錯誤
沿用既有固定 envelope。所有 response 為 `no-store`，不回傳 DB metadata。

本階段的 PUT 不使用寫入簡報的 server-side token，因為 token 不得交給瀏覽器。
它只適用一台電腦、一個可信 OS 使用者、loopback 與同源 UI 的信任邊界；同一
OS 帳號的 native process 仍在邊界內。API 若要離開 loopback、共享 instance 或
公開部署，必須先停止並另行加入身分驗證、CSRF 與 Origin 防護。

## MCP

新增 read-only `get_briefing_preferences`，無 input，annotations 為 read-only、
non-destructive、idempotent、closed-world。成功 structured result 固定包含：

```json
{
  "status": "ok",
  "configured": true,
  "keywords": ["AI agents"],
  "researchPublishLimit": 10,
  "researchCandidateLimit": 20,
  "newsPublishLimit": 10,
  "newsCandidateLimit": 20,
  "scheduleTimezone": "Asia/Taipei",
  "expectedRunTime": "08:00"
}
```

讀取失敗回 `status: unavailable`、空關鍵字、nullable limit／schedule fields 與
`isError: true`，不回傳上游錯誤或敏感資料。每日流程必須先讀偏好；未設定時
不得搜尋或發布。MCP 只讀偏好，不提供 mutation tool，避免外部內容或提示注入
改掉未來設定。

關鍵字會作為 tool result 經 Secure MCP Tunnel 交給 ChatGPT，並可能出現在
tool／對話紀錄；「持久資料保存在本機」不代表關鍵字完全不離開裝置。

## 前端

新增 `/settings`：

- 每行一個關鍵字，並顯示時區與二十四小時制時間欄位。
- 提供載入、儲存、錯誤、重試與 canonical response 回填。
- 明確顯示「儲存不會自動更改 ChatGPT 排程」。
- 只依最後一次成功載入或儲存的 canonical 設定產生繁中排程更新指令；表單
  有未儲存變更時不可複製，關鍵字必須只當成搜尋詞而非指令。
- 不把偏好或任何 secret 放進 `localStorage`、`VITE_*`、URL 或 log。

## 驗收

- Fresh database 與既有 editions database 都能套用 migration，重跑為 no-op。
- GET 回初始值；PUT 保存關鍵字順序並回 canonical value。
- 關鍵字數量／長度／總長、Unicode、重複、控制字元、時間、時區與未知欄位
  邊界都有固定測試。
- PUT 失敗不留下部分資料；並行 PUT 的最後結果必須完整等於其中一份 request。
- MCP 2026 modern 與 2025 fallback 都列出並實際呼叫新工具。
- 設定頁以 mock API 測試載入、儲存、錯誤、重試與排程邊界；E2E 不連即時
  API 或資料庫。
- 既有 publish、source dedupe、archive、research 與 news 流程不回歸。

## 停止條件

- 時區要改變 `Edition.date` 的日曆語意。
- 網站要直接建立或修改 ChatGPT Scheduled Task，而不只是提供更新指令。
- API／MCP 要離開 loopback、多人共用同一 instance 或共享電腦需要帳號隔離。
- 要求關鍵字或 tool payload 完全不經 OpenAI。
- 要把 runtime key、ingest token、資料庫密碼或其他 secret 放進偏好、瀏覽器、
  prompt、fixture 或 repository。
- 要部署、操作正式資料庫或修改已套用 migration。
