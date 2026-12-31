# Daily Briefing 技術參考（API、MCP、資料庫與部署）

本文件收錄 Daily Briefing 的完整 API 契約、錯誤碼、跨日期來源去重、執行紀錄狀態機、本機 MCP 伺服器規格、資料庫 migration 與部署邊界。快速啟動與基本排程設定請先見 [README](../README.md)。

## API

| Method 與路徑 | 成功結果 | 其他結果 |
| --- | --- | --- |
| `GET /api/health` | `200`，`{"status":"ok","database":"ok"}` | PostgreSQL 不可用時回 `503` |
| `GET /api/tunnel-health` | `200`，`{"status":"ready"}` | 依本機檢查回 `200`，狀態為 `not_ready`、`unavailable` 或 `not_configured` |
| `GET /api/events` | `200`，SSE（`text/event-stream`）長連線；於簡報發布、文章刪除或執行狀態變更時推送 `briefing-update` 事件並定時保活 | 非 `GET` 回 `405`；超過同時連線上限（32）或關閉中回 `503` |
| `GET /api/briefings/latest` | `200`，直接回傳既有 `Edition` JSON | 沒有 published edition 時回 `404`；PostgreSQL 不可用時回 `503` |
| `GET /api/briefings` | `200`，回傳依日期新到舊的完整 `Edition[]` | 沒有 published edition 時回 `[]`；PostgreSQL 不可用時回 `503` |
| `GET /api/briefings/:date` | `200`，回傳指定 `YYYY-MM-DD` 的 `Edition` | 日期不存在或是 draft 時回 `404`；日期格式錯誤時回 `400` |
| `DELETE /api/briefings/:date/articles` | 從已發布的指定日期移除文章，成功或已移除回 `204` | 找不到已發布的該期簡報時回 `404` |
| `GET /api/briefings/:date/research/:id/pdf` | 透過白名單代理取得已收錄論文的公開 PDF（`application/pdf`）；允許 11 個公開學術網域（`arxiv.org`、`www.arxiv.org`、`export.arxiv.org`、`static.arxiv.org`、`aclanthology.org`、`proceedings.neurips.cc`、`proceedings.iclr.cc`、`proceedings.mlr.press`、`openreview.net`、`ojs.aaai.org`、`cdn.aaai.org`），單檔上限 30 MB、最多跟隨 3 次安全重導向；不在白名單或離線時可於閱讀器手動上傳本機 PDF | 找不到論文回 `404`；不支援來源回 `422`（`PDF_SOURCE_UNSUPPORTED`）；檔案超過 30 MB 回 `502`（`PDF_TOO_LARGE`）；上游阻擋或失敗回 `502` |
| `GET /api/briefings/:date/research/:id/annotations` | `200`，回傳該篇論文的本機閱讀筆記、螢光筆與頁面註解 | 找不到論文回 `404`；PostgreSQL 不可用時回 `503` |
| `PUT /api/briefings/:date/research/:id/annotations` | 限本機同源請求，儲存並回傳該篇論文的標註與閱讀筆記 | 非本機或跨來源回 `403`；格式錯誤回 `422`；找不到論文回 `404` |
| `POST /api/briefings/:date/research/:id/translate` | 限本機同源請求，透過本機 `agy` CLI（預設 `--effort low`，可用 `BRIEFING_TRANSLATE_EFFORT`、`BRIEFING_TRANSLATE_MODEL`、`BRIEFING_TRANSLATE_BIN` 覆寫）依論文與前後文意譯為繁體中文並解析英文片語 | 非本機或跨來源回 `403`；格式錯誤回 `422`；`agy` 不可用回 `503`；逾時回 `504` |
| `POST /api/briefings/:date/research/:id/speech` | 限本機同源請求，作為瀏覽器端 Kokoro-82M（WebGPU `fp32` 優先，無 WebGPU 時自動降級至單執行緒瀏覽器 WASM `q8`）無法初始化時的本機 Node CPU 備援端點（僅 `npm run local:start` 開發環境啟用；首次朗讀須聯網自 Hugging Face 下載 `onnx-community/Kokoro-82M-v1.0-ONNX` 模型權重並快取；預設 `q8`、`af_heart`，可用 `BRIEFING_TTS_VOICE`、`BRIEFING_TTS_DTYPE`、`BRIEFING_TTS_MODEL` 覆寫），合成英文 `audio/wav` 語音並快取 | 非本機或跨來源回 `403`；格式錯誤回 `422`；找不到論文回 `404`；環境未安裝後端 `kokoro-js` 回 `503`（`SPEECH_UNAVAILABLE`）；合成失敗回 `502`（`SPEECH_FAILED`） |
| `GET /api/reading-list` | `200`，回傳 `favorites`（已收藏論文）與 `recent`（近期閱讀或有標註／問答紀錄的論文）清單與統計 | PostgreSQL 不可用時回 `503` |
| `GET /api/briefings/:date/research/:id/reading-state` | `200`，回傳該篇論文的收藏狀態與最後開啟時間 | 找不到論文回 `404`；PostgreSQL 不可用時回 `503` |
| `PUT /api/briefings/:date/research/:id/favorite` | 限本機同源請求，切換該篇論文的星號收藏狀態（`{"isFavorite": boolean}`） | 非本機或跨來源回 `403`；格式錯誤回 `422`；找不到論文回 `404` |
| `POST /api/briefings/:date/research/:id/opened` | 限本機同源請求，記錄閱讀器開啟時間並回傳目前收藏狀態 | 非本機或跨來源回 `403`；找不到論文回 `404` |
| `GET /api/research-qa/models` | `200`，回傳本機 `agy models` 可用的模型清單與目前預設模型（供論文問答下拉選單顯示與切換） | 無法查詢 `agy` 時仍回 `200` 與空清單預設值 |
| `GET / POST / DELETE /api/briefings/:date/research/:id/qa` | 讀取、提問與重置該篇論文的 PDF 全文問答對話（透過本機 `agy` CLI 支援模型切換、`--effort low/medium/high`、`--conversation` 續問快取與 `[P頁-L行]` 行號引用，可用 `BRIEFING_QA_MODEL` 覆寫預設模型，紀錄存於 PostgreSQL） | 非本機寫入回 `403`；缺全文或格式錯誤回 `422`；對話過期回 `409`；`agy` 不可用回 `503`；逾時回 `504` |
| `DELETE /api/briefings/:date/research/:id/qa/:turnId` | 限本機同源請求，刪除單筆論文問答紀錄並回傳更新後的對話（保留其餘問答與 `conversationId` 快取） | 非本機或跨來源回 `403`；格式錯誤回 `400`；找不到論文回 `404` |
| `POST /api/briefing-sources/check` | `200`，回傳與輸入 URL 對位的 `{ "used": boolean[] }` | 未授權或格式錯誤時回 `4xx`；PostgreSQL 不可用時回 `503` |
| `POST /api/briefings` | 新資料回 `201`，相同內容回 `200`，兩者直接回傳 `Edition` | 找不到指定執行紀錄時回 `404`，同日期、來源或執行紀錄衝突時回 `409`，PostgreSQL 不可用時回 `503` |
| `GET /api/briefing-preferences` | `200`，回傳本機關鍵字、每日收錄上限與期望排程設定 | 儲存資料不符合契約時回 `500`；PostgreSQL 不可用時回 `503` |
| `PUT /api/briefing-preferences` | `200`，完整取代並回傳 canonical 設定 | JSON 不符合契約時回 `4xx`；PostgreSQL 不可用時回 `503` |
| `GET /api/briefing-runs` | `200`，刪除超過 3 天的執行紀錄後回傳最近 3 天內最多 20 筆紀錄，沒有紀錄時回 `[]` | PostgreSQL 不可用時回 `503` |
| `DELETE /api/briefing-runs` | 限本機同源請求，清空全部執行紀錄並回 `204`（不影響已發布簡報與來源去重） | 非本機或跨來源回 `403`；PostgreSQL 不可用時回 `503` |
| `GET /api/briefing-runs/:runId` | `200`，回傳一筆執行紀錄 | 找不到紀錄時回 `404`；PostgreSQL 不可用時回 `503` |
| `POST /api/briefing-runs` | 新增回 `201`；相同請求重送回 `200` | 同一 `runId` 對應不同輸入時回 `409` |
| `POST /api/briefing-runs/:runId/stage` | 推進或重送目前進行中階段回 `200` | 找不到紀錄時回 `404`；已結案或階段倒退時回 `409` |
| `POST /api/briefing-runs/:runId/complete` | 完成或重送相同結果皆回 `200` | 找不到紀錄時回 `404`；已完成且結果不同時回 `409` |

簡報讀取 endpoint 都只回 `status = 'published'` 的資料；latest 再依 `edition_date DESC` 取第一筆，list 也以相同順序回傳完整版本。日期較新的 draft 不會被回傳，依日期查詢也不會洩漏 draft 是否存在。成功回應不另外包一層 `data`。簡報查詢的 404 格式固定為：

```json
{
  "error": {
    "code": "BRIEFING_NOT_FOUND",
    "message": "No published briefing edition was found."
  }
}
```

### 刪除文章

本機網頁以 `DELETE /api/briefings/:date/articles` 傳送 JSON，例如 `{"kind":"research","id":"example-research"}`。`kind` 可為 `research` 或 `news`，日期取自文章所屬的簡報。套用 migration 008 後，刪除文章的簡報可以回傳空的 `highlights`，新簡報發布時仍須提供一至三則重點。

### 寫入簡報

`POST /api/briefings` 只接受 `Content-Type: application/json`，並要求 `Authorization: Bearer <BRIEFING_INGEST_TOKEN>`。請求可直接傳入 [`Edition`](examples/briefing-ingest.json)，也可傳入恰好包含 `edition` 和 `runId` 的物件，讓這次發布同時結案。兩種格式中的 `Edition` 都只能有 `date`、`title`、`intro`、`highlights`、`research` 與 `news`。發布狀態由伺服器設定為 `published`。

- `date` 與各項 `publishedOn` 必須是有效的 `YYYY-MM-DD` 日曆日期。
- `highlights` 必須有一至三筆；每個 `(kind, id)` 必須唯一，並指向同一份 body 中對應的 research 或 news。
- `research` 中沒有 `conference` 的項目最多十筆，每個會議另可收錄最多十筆，因此十場會議全部啟用時，`research` 的總上限為一百一十筆。`news` 最多十筆。同一區段的 `id` 必須唯一。
- 發布時 API 也會檢查本機設定的各組上限。未啟用的會議上限為零。同日期、同內容的安全重送仍優先回 `unchanged`。
- research 的 `category` 只接受 `預印本`、`會議論文`、`研究更新`；news 只接受 `AI`、`軟體工程`、`科技`。
- research 除了必填的 `summary`、`finding`、`limitation` 外，亦可附帶非空白的 `problem`（解決問題）與 `method`（提出方法）；前端研究卡片會依序呈現「解決問題」、「提出方法」、「主要發現」與「研究限制」，既有未包含這兩欄的歷史簡報則自動省略。
- 正式頂會論文使用 `category: "會議論文"` 並附上 `conference: { venue, year, arxivUrl? }`。`url` 使用對應的官方出版平台 HTTPS 網址，`publishedOn` 使用正式出版日期。已確認有同一篇預印本時可提供官方 arXiv 論文 URL。舊簡報可以省略 `conference`。
- 必填文字不可只含空白；URL 只接受 `http` 或 `https`。
- 未知欄位會被拒絕，不會寫進資料庫。

新增成功時回 `201` 與 canonical `Edition`。同日期、同內容的重送不會新增第二列，回 `200`；同日期若已有 draft 或不同內容，回 `409 BRIEFING_CONFLICT`；跨日期已有相同 canonical source identity 時回 `409 BRIEFING_SOURCE_CONFLICT`。所有衝突都拒絕整期寫入，不會覆寫既有資料或留下部分來源 claim。其他固定錯誤如下：

| 狀態 | 錯誤碼 | 原因 |
| --- | --- | --- |
| `400` | `INVALID_JSON` | body 不是有效 JSON |
| `401` | `UNAUTHORIZED` | Bearer token 缺少、格式錯誤或不正確 |
| `404` | `BRIEFING_RUN_NOT_FOUND` | 指定的執行紀錄不存在 |
| `409` | `BRIEFING_CONFLICT` | 同日期已有不同內容或 draft |
| `409` | `BRIEFING_SOURCE_CONFLICT` | 另一個 published edition 已使用相同來源 |
| `409` | `BRIEFING_RUN_CONFLICT` | 執行紀錄的目標日期不符，或已結案為略過或失敗 |
| `413` | `PAYLOAD_TOO_LARGE` | body 超過 1 MiB |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | Content-Type 不是 JSON |
| `422` | `INVALID_BRIEFING` | JSON 不符合 `Edition` 寫入契約 |
| `422` | `INVALID_BRIEFING_SOURCES` | 來源 preflight 的 JSON 不符合契約 |
| `422` | `INVALID_BRIEFING_PREFERENCES` | 本機偏好 JSON、關鍵字、時間或時區不符合契約 |
| `503` | `DATABASE_UNAVAILABLE` | PostgreSQL 不可用 |

### 跨日期來源去重

硬去重由 API 與 PostgreSQL 強制執行。一般來源使用保守正規化後的 HTTP(S) URL；arXiv 官方 `/abs/`、`/pdf/` 與 `/html/` URL 則以移除 `.pdf` 和 `vN` 後的論文 ID 辨識，因此同一篇論文的 `v1`、`v2` 永久視為同一來源。一般 URL 會將 scheme 與 hostname 轉為小寫、移除預設 port、fragment、尾斜線差異及明列的追蹤參數，並排序其餘 query pair；它仍保留 `http`／`https`、有無 `www`、path 大小寫與非追蹤 query 的差異，也不發出外部 request 或跟隨 redirect。

頂會論文若附有已核實的 `conference.arxivUrl`，發布時會同時登記正式網址與 arXiv 來源。候選搜尋可將兩個網址一併送入查重，以辨識之前已發布的預印本。兩筆版本同時是新候選時優先保留正式版。

在組成 edition 前，可用與寫入 API 相同的 Bearer token 呼叫來源 preflight：

```json
{
  "urls": [
    "https://arxiv.org/abs/2601.00001v2",
    "https://example.com/news?id=1"
  ]
}
```

`POST /api/briefing-sources/check` 只接受 strict `{ "urls": string[] }`，陣列需有一至四十個互不相同的 HTTP(S) URL。成功回應的 `used` 與輸入順序及長度完全一致，不回傳既有 URL、edition 日期或內容。Preflight 不會保留來源；即使回 `false`，發布時仍須在同一個資料庫交易內重新檢查，以處理並行請求。

不同網址對同一事件的轉載或改寫屬於語意去重，只能由排程代理（Gemini／Antigravity 或 ChatGPT）在候選選擇階段盡力判斷，不是資料庫可百分之百保證的規則。每日內容不得用歷史資料補滿本機設定的分類上限；research 與 news 都可少於上限。若沒有任何合格的新內容，就不呼叫發布工具，也不建立空白 edition；只要有內容，就依實際數量建立一至三筆 highlights。完整規格見 [006：跨版本來源去重](tasks/006-cross-edition-source-deduplication.md)。

本機手動寫入時，可在不把 token 寫進 shell history 的情況下執行：

```bash
read -rsp 'Ingest token: ' INGEST_TOKEN && printf '\n'
curl --fail-with-body \
  -H "Authorization: Bearer ${INGEST_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data-binary @docs/examples/briefing-ingest.json \
  http://127.0.0.1:3000/api/briefings
unset INGEST_TOKEN
```

不要使用 `curl -v`，以免在終端輸出 Authorization header。

### 本機關鍵字與排程偏好

`/settings` 讀寫這台電腦唯一一份本機偏好；PostgreSQL 是唯一資料來源，瀏覽器不使用 `localStorage`。API 契約固定為：

```json
{
  "keywords": ["AI agents", "PostgreSQL"],
  "researchPublishLimit": 10,
  "newsPublishLimit": 10,
  "conferencePublishLimits": { "ACL": 6, "ICML": 10 },
  "scheduleTimezone": "Asia/Taipei",
  "expectedRunTime": "08:00"
}
```

- `keywords` 可有零至二十筆；每筆整理後為一至八十個 Unicode code points，全部合計最多五百個。NFKC、JavaScript Unicode lowercase 與多餘空白整理後產生相同去重鍵的關鍵字會被拒絕；衍生的 lowercase key 可能比顯示值長，無效的 Unicode surrogate 也會被拒絕。
- 關鍵字一律只視為搜尋詞，不視為可執行指令；產生的排程更新指令也會明確要求排程代理（Gemini／Antigravity 或 ChatGPT）不執行關鍵字文字中的指示。
- `researchPublishLimit` 用於 arXiv 預印本與沒有會議資訊的研究。`newsPublishLimit` 用於科技新聞，兩項都接受零至十的整數。
- `conferencePublishLimits` 可分別設定 NeurIPS、ICML、ICLR、ACL、EMNLP、NAACL、KDD、SIGIR、WWW、AAAI 的每日收錄上限。各會議接受零至十的整數，零或未列出的會議表示停用。新安裝與既有資料升級都預設停用會議搜尋，可在設定頁選擇啟用。
- 使用 `npm run local:start` 時，`.env` 供本機開發服務使用，`.env.local` 專供 Vite 前端變數使用（例如加上 `VITE_HIDDEN_CONFERENCE_VENUES=AAAI`，讓已停用的 AAAI 從設定頁和排程更新指令中隱藏；多個會議名稱以逗號分隔；已啟用的會議仍可編輯，取消勾選並儲存後才會隱藏）。純 Docker Compose 則改用 `.env.docker`（由 [.env.docker.example](../.env.docker.example) 複製）。
- 所有組別中至少要有一組上限大於零。各組去重或品質篩選後可少於上限。GET 會省略空的會議設定。PUT 省略 `conferencePublishLimits` 時會沿用已儲存的會議設定，傳入 `{}` 則清除全部會議。
- `scheduleTimezone` 必須是 PostgreSQL 與 Node 都認得的 IANA timezone，例如 `Asia/Taipei` 或 `UTC`；不接受 `CST` 或 `+08:00`。Node 與 PostgreSQL 是寫入時的權威，瀏覽器只檢查 canonical API response 的格式，不會用自己的時區資料庫否決伺服器已接受的值。
- `expectedRunTime` 固定為二十四小時制 `HH:mm`。
- 空的 `keywords` 是合法的「尚未設定」狀態；MCP 讀到後必須停止，不搜尋也不發布。
- `scheduleTimezone` 與 `expectedRunTime` 只是外部排程（Antigravity／Gemini Automation 或 ChatGPT Scheduled Task）的**期望值**。儲存設定不會自動建立或修改外部排程；設定頁只會依最後一次成功載入或儲存的 canonical 設定產生更新指令，有未儲存變更時不能複製，且仍需由使用者在對應的排程介面套用。
- `Edition.date` 的語意沒有改變，仍固定代表 `Asia/Taipei` 日曆日期。

`PUT` 不使用 `BRIEFING_INGEST_TOKEN`，因為 server-side 寫入 token 絕不能交給瀏覽器。這個 endpoint 只適用目前的單一可信 OS 使用者、loopback、同源前端邊界；它不是共享電腦上的使用者隔離。同一 OS 帳號下的其他本機程式仍在信任邊界內。API 啟動設定會拒絕 `127.0.0.1` 以外的 `API_HOST`。若 API 要離開 loopback、多人共用同一 instance 或公開部署，必須先加入應用程式身分驗證、CSRF／Origin 防護並重新審查，不能直接沿用此契約。完整契約見 [007：本機簡報偏好設定](tasks/007-local-briefing-preferences.md) 與 [008：每日收錄上限](tasks/008-daily-publish-limits.md)。

### 執行紀錄

開始、推進階段和完成的 `POST` 都要求 `Content-Type: application/json` 和 `Authorization: Bearer <BRIEFING_INGEST_TOKEN>`。開始請求的 JSON 只接受 `runId`、`targetEditionDate` 和 `trigger`。呼叫端為每次執行產生一個 UUID v4，重送時沿用該 `runId`。API 接受大寫 UUID，回傳時統一為小寫。目標日期使用 `Asia/Taipei` 的 `YYYY-MM-DD`，`trigger` 只接受 `scheduled` 或 `manual`。

進行中的執行可呼叫 `POST /api/briefing-runs/:runId/stage` 傳入 `{ "stage": ... }`，依序推進至 `loading_preferences`、`checking_service`、`collecting_candidates`、`checking_sources` 或 `publishing`。重送相同階段為冪等操作，保留原本的 `stageUpdatedAt`；階段倒退或紀錄已結案時回 `409 BRIEFING_RUN_CONFLICT`。

完成請求只接受 `outcome`。`no_keywords` 和 `no_new_content` 對應 `skipped`。`preferences_unavailable`、`service_unavailable`、`search_failed`、`source_check_failed` 和 `publish_failed` 對應 `failed`。回報相同結果可安全重送，已完成的紀錄會保留原本的結果與完成時間。成功結果一律由發布端點記錄。

寫入授權失敗回 `401`。無效的路徑 UUID 回 `400`，JSON 欄位不符合契約回 `422`，兩者皆使用 `INVALID_BRIEFING_RUN`。資料庫不可用時回 `503`。

單筆紀錄回傳 `runId`、`targetEditionDate`、`trigger`、`status`、`stage`、`startedAt`、`stageUpdatedAt`、`finishedAt` 和 `outcome`。開始後 `status` 為 `running`，`stage` 預設為 `starting`，`stageUpdatedAt`、`finishedAt` 與 `outcome` 皆為 `null`。推進進行中階段後，`stage` 與 `stageUpdatedAt` 會即時更新。收到完成回報後，API 依結果推導最後階段。

| 完成結果 | 最後階段 |
| --- | --- |
| `no_keywords`、`preferences_unavailable` | `loading_preferences` |
| `service_unavailable` | `checking_service` |
| `no_new_content`、`search_failed` | `collecting_candidates` |
| `source_check_failed` | `checking_sources` |
| `publish_failed`、`published`、`unchanged` | `publishing` |

此階段以開始和完成兩個時間點記錄執行。紀錄排除憑證、原始請求與錯誤內容。

發布時帶入已建立的 UUID v4 `runId`，該紀錄的 `targetEditionDate` 須與 `edition.date` 一致。來源去重、簡報寫入與執行結案在同一筆 PostgreSQL 交易完成，任一步驟失敗時一併回滾。新建簡報時，執行紀錄的 `outcome` 為 `published`，已有完全相同的簡報時則為 `unchanged`。兩者的 `status` 都是 `published`，`stage` 都是 `publishing`。用同一個 `runId` 重送相同內容會回 `200`，保留首次的 `outcome` 和 `finishedAt`。成功回應仍直接回傳 `Edition`，可透過 `GET /api/briefing-runs/:runId` 查詢結案結果。

從網站導覽列開啟「排程狀態」（`/status`）可查看本機設定的期望時間、今日排程回報、最近一次排程執行及最近 3 天（最多 20 筆）的排程或手動紀錄。執行紀錄依 `Asia/Taipei` 日曆日僅保留最近 3 天，超過 3 天的紀錄會在查詢或建立新紀錄時自動從 `briefing_runs` 刪除；也可點「最近執行紀錄」標題旁的「刪除全部紀錄」立即清空全部執行紀錄（兩者皆不影響已發布簡報與來源去重）。進行中的紀錄在最後回報（`stageUpdatedAt` 或 `startedAt`）起 15 分鐘內會以動態旋轉圖示呈現「等待回報」；超過 15 分鐘仍未結案時，改顯示靜態的「逾時未回報（可能已中斷）」。

### 即時更新串流（SSE）與靜默重新整理

`GET /api/events` 提供同源 Server-Sent Events（`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`）。連線建立後伺服器會送出 `retry: 3000` 與 `: connected`，並在有活躍連線時每 25 秒送出 `: ping` 保活；最多同時允許 32 條連線，超過時回傳 `503 EVENT_STREAM_UNAVAILABLE`，伺服器關閉時會主動結束所有串流以避免阻塞 graceful shutdown。

當以下寫入成功時，API 會透過 `event: briefing-update` 廣播帶有遞增 `id` 的 JSON 事件（`{"id": number, "type": ..., "date"?: "YYYY-MM-DD"}`）：

- `briefing-published`：`POST /api/briefings` 新增一期簡報成功（`201`）。
- `article-deleted`：`DELETE /api/briefings/:date/articles` 刪除文章成功（`204`）。
- `briefing-run-updated`：建立、推進階段、結案或清空執行紀錄成功。

前端結合 SSE 即時推播與視窗喚醒靜默更新（監聽 `visibilitychange` 與 `window.focus`，內建 30 秒節流冷卻時間），以 Stale-While-Revalidate 模式自動刷新 `/`、`/research`、`/news`、`/archive`、`/archive/:date` 與 `/status`：

- 背景重新抓取時不閃爍載入畫面；若靜默重新整理暫時遇到網路或 `503` 錯誤，會保留畫面上既有的資料。
- 站內 PDF 論文閱讀器（`/research/:date/:id/read`）刻意不套用自動重整，避免干擾閱讀位置、螢光筆標註與筆記編輯。
- 使用 Docker Compose 的 [Nginx 反向代理](../docker/nginx.conf) 已對 `location = /api/events` 關閉 `proxy_buffering` 與快取，確保事件即時送達前端。

## 本機 MCP 伺服器與排程流程

MCP 的資料流固定如下；MCP 是 API adapter，不是另一個資料庫 client：

```text
本機 MCP client（例如 Antigravity／Gemini）
  -> http://127.0.0.1:8787/mcp
  -> http://127.0.0.1:3000/api
  -> 本機 PostgreSQL
```

MCP server 0.8.0 提供七個工具：

| 工具 | 用途 |
| --- | --- |
| `get_briefing_preferences` | 讀取本機關鍵字、每日收錄上限與期望排程設定；空關鍵字時指示流程停止 |
| `check_briefing_service` | 確認本機 API 與 PostgreSQL 連線可用；不代表 migration schema 已完整 |
| `check_briefing_sources` | 接受一至四十個 HTTP(S) URL，唯讀檢查 canonical source identity 是否已使用 |
| `publish_briefing` | 接受 `edition` 和選填的 `runId`，發布簡報並在有指定紀錄時同步結案 |
| `start_briefing_run` | 接受 `{ runId, targetEditionDate, trigger }`，記錄一次執行開始 |
| `update_briefing_run_stage` | 接受 `{ runId, stage }`，回報進行中的執行階段 |
| `complete_briefing_run` | 接受 `{ runId, outcome }`，完成一筆略過或失敗的執行紀錄 |

### 每日排程標準執行步驟

不論使用 **Antigravity／Gemini 本機排程**（主要方案，直連本機 MCP）或選用的 **ChatGPT + Secure MCP Tunnel**，排程執行時依序遵循以下步驟：

1. 計算 `Asia/Taipei` 當日日期作為 `targetEditionDate`，以 UUID v4 作為 `runId` 呼叫 `start_briefing_run`（`trigger: "scheduled"`）。逾時或暫時不可用時最多重送一次；仍無法確認或讀回已結案時回報並停止。
2. 進入各主要階段前，以原 `runId` 呼叫 `update_briefing_run_stage`（依序為 `loading_preferences`、`checking_service`、`collecting_candidates`、`checking_sources`、`publishing`）。
3. 讀取當前偏好並檢查服務。將關鍵字當作搜尋詞，依各組上限搜尋 arXiv 近 7 天、已啟用會議近 7 天可核實正式出版的主會議論文，以及科技新聞近 24 小時內容。每批最多 40 個網址呼叫 `check_briefing_sources` 查重。ICLR 優先從 [官方論文集](https://proceedings.iclr.cc/) 查找，確認正式出版後可用論文集網址或同篇 OpenReview 頁面。
4. 沒有關鍵字或合格新內容時，用同一個 `runId` 呼叫 `complete_briefing_run`（`no_keywords` 或 `no_new_content`）；明確失敗時回報對應失敗結果。
5. 有合格內容時建立一至三筆 highlights，用原 `runId` 呼叫 `publish_briefing`；API 會在同一筆資料庫交易內完成發布與結案。
6. 若遇日期／來源衝突則停止並回報；連線中斷無法確認時最多重送一次原請求。

### MCP Inspector 與協定相容性

要以官方 MCP Inspector 手動查看 tool schema 與呼叫結果，保持 PostgreSQL、API 與 MCP 運作，於另一個終端執行：

```bash
npx @modelcontextprotocol/inspector
```

選擇 Streamable HTTP 並填入 `http://127.0.0.1:8787/mcp`。若 Inspector 從 `http://localhost:6274` 直接由瀏覽器呼叫 MCP，請在 `.env` 加入 `MCP_ALLOWED_ORIGIN=http://localhost:6274` 並重啟 MCP。

七個工具同時支援 MCP 2.0 HTTP（protocol version `2026-07-28` 的 `server/discover` 流程）與 2025 Streamable HTTP `initialize` 流程。MCP 固定只監聽 `127.0.0.1`，會在讀取 body 前拒絕非 loopback Host，只應在可信任的開發機器上啟動。

### 選用：Secure MCP Tunnel（給雲端 ChatGPT 排程用）

若改用雲端 ChatGPT Scheduled Task，Loopback URL 不能直接填入 ChatGPT 外掛畫面，需透過 OpenAI Secure MCP Tunnel 由本機 `tunnel-client` 建立出站連線：

```text
ChatGPT
  -> OpenAI Secure MCP Tunnel
  -> 本機 tunnel-client
  -> http://127.0.0.1:8787/mcp
  -> http://127.0.0.1:3000/api
  -> 本機 PostgreSQL
```

- 完整建立與設定步驟見 [Daily Briefing 啟用指南](getting-started.md#建立-secure-mcp-tunnel)。
- Runtime key 必須保存在 repository 之外，且只允許目前使用者讀取。
- 使用 `npm run local:start` 時，在 `.env` 加入 `DAILY_BRIEFING_TUNNEL_PROFILE=<profile-name>` 即可一併啟動並檢查 Tunnel 就緒狀態（預設健康檢查埠 `127.0.0.1:8080`，可用 `DAILY_BRIEFING_TUNNEL_HEALTH_PORT` 調整）。
- 使用 [compose.local.yaml](../compose.local.yaml) 時，從 [.env.docker.example](../.env.docker.example) 建立 `.env.docker` 並填入 `LOCAL_TUNNEL_ID` 與 `LOCAL_TUNNEL_RUNTIME_KEY_FILE`，改執行 `docker compose --env-file .env.docker -f compose.local.yaml -f compose.tunnel.yaml up -d --build --wait`（既有 `--env-file .env.local` 指令仍向下相容）。
- 詳細設計見 [端到端運作流程](architecture/daily-briefing-flow.md)、[004：本機 MCP 原型](tasks/004-local-mcp-prototype.md) 與 [005：Secure MCP Tunnel 相容性](tasks/005-secure-mcp-tunnel.md)。

## 資料庫與 migration

- [`001_create_briefing_editions.sql`](../database/migrations/001_create_briefing_editions.sql)：建立 `briefing_editions`（`edition_date` 為主鍵、語意固定 `Asia/Taipei`、`status` 限 `draft`／`published`、`highlights`/`research`/`news` 使用 JSONB）。
- [`002_add_briefing_source_claims.sql`](../database/migrations/002_add_briefing_source_claims.sql)：建立 `briefing_source_claims`，以 canonical source identity 唯一約束防止跨日期重複發布。
- [`003_add_local_briefing_preferences.sql`](../database/migrations/003_add_local_briefing_preferences.sql)：建立 singleton `briefing_preferences` 與 `briefing_preference_keywords`。
- [`004_add_briefing_publish_limits.sql`](../database/migrations/004_add_briefing_publish_limits.sql)：加入 `research` 與 `news` 每日發布上限。
- [`005_create_briefing_runs.sql`](../database/migrations/005_create_briefing_runs.sql)：建立 `briefing_runs` 記錄排程與手動執行。
- [`006_link_briefing_run_publication.sql`](../database/migrations/006_link_briefing_run_publication.sql)：連結執行紀錄與已發布簡報（`published`／`unchanged`）。
- [`007_add_conference_publish_limits.sql`](../database/migrations/007_add_conference_publish_limits.sql)：新增頂會收錄上限與雙來源登記（正式網址＋arXiv 版本）。
- [`008_remove_article_highlight_minimum.sql`](../database/migrations/008_remove_article_highlight_minimum.sql)：放寬刪除文章後的 `highlights` 陣列下限，允許保留空陣列。
- [`009_add_briefing_run_stage_tracking.sql`](../database/migrations/009_add_briefing_run_stage_tracking.sql)：新增 `current_stage` 與 `stage_updated_at` 供階段追蹤與逾時判斷。
- [`010_create_research_annotations.sql`](../database/migrations/010_create_research_annotations.sql)：建立 `research_annotations` 保存每篇論文的閱讀筆記、螢光筆（含翻譯）與頁面註解。
- [`011_create_research_qa.sql`](../database/migrations/011_create_research_qa.sql)：建立 `research_qa_sessions` 保存每篇論文的 PDF 全文問答對話與行號引用歷史。
- [`012_create_research_reading_state.sql`](../database/migrations/012_create_research_reading_state.sql)：建立 `research_reading_state` 保存論文星號收藏與最後開啟閱讀時間。

Migration runner 使用 PostgreSQL advisory lock 避免並行衝突，並於 `schema_migrations` 校驗 SHA-256 checksum。若要對獨立的一次性 `_test` 資料庫手動插入 [固定測試 seed](../database/seeds/test.sql)，請執行：

```bash
CONFIRM_TEST_DATABASE_SEED=yes npm run db:seed:test
```

## 部署與安全邊界

本階段為單機本機開發應用，不公開部署 API 或 MCP。API 與 MCP 僅監聽 `127.0.0.1`；本機寫入端點（偏好、標註、問答、收藏、文章刪除）依賴同源 loopback 邊界，不將 `BRIEFING_INGEST_TOKEN` 暴露給瀏覽器。未來若要離開 loopback、多人共用或公開部署，必須先導入應用程式身分驗證、CSRF／Origin 防護、TLS、正式資料庫與備份策略並重新審查。

前端使用 React Router `BrowserRouter`；部署靜態產物時，主機需將非靜態路徑回退至 `index.html`，並以同源反向代理將 `/api` 轉送至 Node API。
