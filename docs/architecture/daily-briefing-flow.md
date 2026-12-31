# Daily Briefing 端到端運作流程

本文件集中說明 Daily Briefing 從每日排程代理（預設本機直連 **Antigravity／Gemini**，亦相容選用的 **ChatGPT ＋ Secure MCP Tunnel**）、本機 MCP 與 API、PostgreSQL、SSE 即時推播，到前端與站內 PDF 閱讀器的完整運作路徑。各端點細節與錯誤碼以 [技術參考](../reference.md) 為準；早期開發階段規格存檔於 [001–008 歷史任務索引](../tasks/README.md)。

## 系統全貌

```mermaid
flowchart LR
  subgraph agyDirect["本機排程（推薦，無需 Tunnel）"]
    agySchedule["Antigravity Automation / Gemini"]
    agyMcp["本機 MCP client<br>daily-briefing-local"]
    agySchedule --> agyMcp
  end

  subgraph cloudOptional["雲端排程（選用）"]
    chatgpt["ChatGPT Scheduled Task"]
    tunnel["OpenAI Secure MCP Tunnel"]
    tunnelClient["本機 tunnel-client（出站連線）"]
    chatgpt --> tunnel --> tunnelClient
  end

  subgraph localServices["本機服務（桌面版 / local:start / Docker Compose）"]
    mcp["MCP adapter 0.8.0<br>127.0.0.1:8787/mcp 或 8788/mcp"]
    api["Node API<br>127.0.0.1:3000"]
    sse["SSE 事件串流<br>GET /api/events"]
    db[("PostgreSQL 18<br>daily_briefing_dev 或 daily_briefing_local")]
    mcp -->|"執行紀錄 / 偏好 / 健康 / 來源 / 發布"| api
    api <-->|"查詢 / 交易 / Migrations 001-012"| db
    api --> sse
  end

  subgraph readerIntegrations["站內 PDF 閱讀器本機整合"]
    pdfProxy["公開學術白名單 PDF 代理<br>11 個網域 / 30 MB 上限"]
    agyCli["本機或 WSL agy CLI<br>多句意譯與全文問答（桌面版 / 開發版）"]
    ttsCpu["後端 Node CPU Kokoro-82M 備援<br>僅 local:start 開發版"]
    api --- pdfProxy
    api --- agyCli
    api --- ttsCpu
  end

  subgraph frontend["前端入口（WebView2 / 瀏覽器）"]
    ui["React 19 SPA<br>首頁 / 研究 / 近期閱讀 / 閱讀器 / 新聞 / 歷史 / 狀態 / 設定"]
    worker["瀏覽器 Kokoro-82M Worker<br>WebGPU fp32 優先，自動降級單執行緒 WASM q8"]
    ui <-->|"同源 /api"| api
    sse -.->|"briefing-update 靜默刷新"| ui
    ui --- worker
  end

  agyMcp -->|"Streamable HTTP"| mcp
  tunnelClient -->|"Streamable HTTP"| mcp

  classDef directNode fill:#EAF7EE,stroke:#3D8B5A,color:#203729,stroke-width:1.5px;
  classDef cloudNode fill:#F3E8FF,stroke:#8B5CF6,color:#2E2340,stroke-width:1.5px;
  classDef localNode fill:#FFF9ED,stroke:#C58B35,color:#30281E,stroke-width:1.5px;
  classDef readNode fill:#EAF3FF,stroke:#4B77BE,color:#1F3048,stroke-width:1.5px;
  classDef integNode fill:#FFF3E8,stroke:#D97757,color:#2D2522,stroke-width:1.5px;

  class agySchedule,agyMcp directNode;
  class chatgpt,tunnel,tunnelClient cloudNode;
  class mcp,api,sse,db localNode;
  class ui,worker readNode;
  class pdfProxy,agyCli,ttsCpu integNode;
```

這套架構涵蓋四條主要資料流：

- **寫入路徑（本機直連或雲端 Tunnel）**：排程代理呼叫本機 MCP adapter（`127.0.0.1:8787/mcp`，純 Docker Compose 為 `127.0.0.1:8788/mcp`），再由 MCP 攜帶 `BRIEFING_INGEST_TOKEN` 呼叫 Node API；MCP 不直接連線 PostgreSQL。
- **讀取與即時更新路徑**：前端透過同源 `/api`（Vite proxy、Tauri 內建靜態伺服器或 Nginx gateway）讀取已發布簡報、近期閱讀清單與執行狀態，並透過 `GET /api/events`（SSE）與視窗喚醒靜默刷新即時更新畫面；瀏覽器不持有寫入 token 或資料庫密碼。
- **偏好設定路徑**：`/settings` 透過同源 API 把關鍵字、每日分類與各頂會收錄上限、期望時間與時區寫入 PostgreSQL；排程代理每次執行前讀取同一份資料。
- **站內 PDF 閱讀器路徑**：閱讀器經白名單代理（或本機上傳）載入 PDF，筆記／螢光筆／收藏／問答歷史保存於 PostgreSQL；翻譯與全文問答呼叫本機（或 WSL）`agy` CLI；語音朗讀優先在瀏覽器 Web Worker 使用 WebGPU（`fp32`），無 WebGPU 時自動降級至單執行緒瀏覽器 WASM（`q8`），僅 `npm run local:start` 另提供後端 Node CPU 備援。

## 每日排程的決策流程

```mermaid
flowchart TD
  start(["每日排程觸發（Antigravity Automation 或 ChatGPT）"])
  run["產生 UUID v4 與台北當日日期<br>呼叫 start_briefing_run"]
  ready{"已確認 status=recorded<br>且 run.status=running？"}
  stagePref["update_briefing_run_stage<br>loading_preferences"]
  preferences["呼叫 get_briefing_preferences"]
  loaded{"偏好可讀取且<br>至少一個關鍵字？"}
  stageSvc["update_briefing_run_stage<br>checking_service"]
  health["呼叫 check_briefing_service"]
  healthy{"API 與 PostgreSQL<br>是否可用？"}
  stageCollect["update_briefing_run_stage<br>collecting_candidates"]
  gather["依關鍵字與派生候選上限搜尋<br>arXiv、已啟用頂會與新聞"]
  candidates{"有候選網址？"}
  stageSources["update_briefing_run_stage<br>checking_sources"]
  preflight["每批最多 40 個網址<br>呼叫 check_briefing_sources"]
  filter["移除已使用來源並做語意去重<br>套用本機發布上限"]
  remains{"仍有合格的新內容？"}
  stagePub["update_briefing_run_stage<br>publishing"]
  edition["組成 Edition（1-3 筆 highlights）<br>呼叫 publish_briefing（帶原 runId）"]
  outcome{"發布結果"}
  write["同一交易寫入 edition、來源與結案<br>並廣播 SSE briefing-published"]
  unchanged["unchanged<br>既有簡報可用並確認結案"]
  complete["呼叫 complete_briefing_run<br>記錄略過或已確認的失敗"]
  unknown["回報發布結果未知並保留 runId"]
  stopped["停止本次執行並回報"]

  start --> run --> ready
  ready -->|"未確認開始或已結案"| stopped
  ready -->|"是"| stagePref --> preferences --> loaded
  loaded -->|"否"| complete
  loaded -->|"是"| stageSvc --> health --> healthy
  healthy -->|"否"| complete
  healthy -->|"是"| stageCollect --> gather --> candidates
  gather -->|"搜尋失敗"| complete
  candidates -->|"沒有候選"| complete
  candidates -->|"是"| stageSources --> preflight --> filter --> remains
  preflight -->|"來源檢查失敗"| complete
  remains -->|"否"| complete
  remains -->|"是"| stagePub --> edition --> outcome
  outcome -->|"created"| write
  outcome -->|"unchanged"| unchanged
  outcome -->|"明確失敗或衝突"| complete
  outcome -->|"逾時重送仍無法確認"| unknown

  classDef action fill:#FFF3E8,stroke:#D97757,color:#2D2522,stroke-width:1.5px;
  classDef decision fill:#FFF8D9,stroke:#B58A22,color:#3B311A,stroke-width:1.5px;
  classDef success fill:#EAF7EE,stroke:#3D8B5A,color:#203729,stroke-width:1.5px;
  classDef neutral fill:#EAF3FF,stroke:#4B77BE,color:#1F3048,stroke-width:1.5px;
  classDef stopNode fill:#FDECEC,stroke:#C45555,color:#482020,stroke-width:1.5px;

  class start,run,stagePref,preferences,stageSvc,health,stageCollect,gather,stageSources,preflight,filter,stagePub,edition action;
  class ready,loaded,healthy,candidates,remains,outcome decision;
  class write success;
  class unchanged,complete neutral;
  class unknown,stopped stopNode;
```

重要邊界：

- API 與 PostgreSQL 才是硬去重的權威來源。`check_briefing_sources` 預檢不會保留來源，發布時仍會在資料庫交易內重新檢查。
- `update_briefing_run_stage` 讓 `/status` 即時顯示目前階段；單次階段回報暫時失敗不中斷主流程，仍須完成後續步驟或結案。
- 當天沒有合格的新內容時，不拿舊資料補數量，也不建立空白簡報。
- 本機儲存的期望時間與時區不會自動修改外部排程（Antigravity Automation 或 ChatGPT Scheduled Task）；實際觸發時間以對應排程平台設定為準。
- `Edition.date` 始終是 `Asia/Taipei` 日曆日期，不隨期望排程時區改變。
- 略過或失敗皆使用 [執行紀錄的結果代碼](../reference.md#執行紀錄) 結案。

## 前端讀取與互動流程

```mermaid
flowchart LR
  route{"React Router 路由"}
  home["/ -> GET /api/briefings/latest"]
  collections["/research、/news、/archive<br>-> GET /api/briefings"]
  dated["/archive/:date -> GET /api/briefings/:date"]
  reading["/reading -> GET /api/reading-list"]
  reader["/research/:date/:id/read<br>-> PDF / annotations / translate / speech / qa / reading-state"]
  status["/status -> GET /api/briefing-runs、preferences、health、tunnel-health"]
  settings["/settings -> GET / PUT /api/briefing-preferences"]
  gateway["同源 /api 入口<br>Vite proxy / Node static / Nginx"]
  api["Node API + SSE /api/events"]
  db[("PostgreSQL 18")]
  render["React 顯示<br>載入 / 空資料 / 錯誤 / 靜默更新"]

  route --> home --> gateway
  route --> collections --> gateway
  route --> dated --> gateway
  route --> reading --> gateway
  route --> reader --> gateway
  route --> status --> gateway
  route --> settings --> gateway
  gateway --> api --> db --> api --> render

  classDef routeNode fill:#F3E8FF,stroke:#8B5CF6,color:#2E2340,stroke-width:1.5px;
  classDef requestNode fill:#EAF3FF,stroke:#4B77BE,color:#1F3048,stroke-width:1.5px;
  classDef serviceNode fill:#FFF3E8,stroke:#D97757,color:#2D2522,stroke-width:1.5px;
  classDef dataNode fill:#EAF7EE,stroke:#3D8B5A,color:#203729,stroke-width:1.5px;

  class route routeNode;
  class home,collections,dated,reading,reader,status,settings,gateway,render requestNode;
  class api serviceNode;
  class db dataNode;
```

- 開發模式由 Vite 將相對 `/api` 轉送至 `127.0.0.1:3000`；桌面版由 `api.mjs` 同埠提供靜態前端與 `/api`；純 Docker Compose 由 Nginx gateway 轉送 `/api` 與 `/api/events`（關閉 buffering）。
- `/`、`/research`、`/news`、`/archive`、`/archive/:date` 與 `/status` 訂閱 `GET /api/events` 並搭配視窗喚醒靜默刷新；站內 PDF 閱讀器（`/research/:date/:id/read`）不套用自動重整以避免干擾閱讀。
- `/status` 依偏好設定的排程時區判斷今日排程是否到期，並顯示最近 3 天（最多 20 筆）的執行與階段紀錄。

## 資料如何保存與累積

目前資料庫共包含 migrations `001`–`012`，由 `schema_migrations` 追蹤已套用版本與 SHA-256 checksum：

| 儲存位置 | 內容 | 成長方式 |
| --- | --- | --- |
| `schema_migrations` | 已套用之 SQL migration 版本號與 SHA-256 校驗值 | 每次升級新增 migration 時遞增 |
| `briefing_editions` | 每日標題、intro、highlights、research 與 news JSONB（migration 008 起允許刪除文章後保留空 highlights） | 每個成功 `created` 的日期最多一列 |
| `briefing_source_claims` | 每個 research／news 的 canonical URL 與可選 arXiv ID | 正式會議論文可同時登記已核實的 arXiv 版本 |
| `briefing_preferences` | 唯一一筆分類與各頂會發布上限、期望時間與 IANA 排程時區 | 完整取代，不隨日期累積 |
| `briefing_preference_keywords` | 零至二十個有序關鍵字 | 儲存設定時於同一 transaction 完整取代 |
| `briefing_runs` | 每次執行的 UUID、目標日期、階段（`current_stage`／`stage_updated_at`）、時間與結果 | 每次執行新增一筆；依 `Asia/Taipei` 日曆日自動清理超過 3 天的舊紀錄 |
| `research_annotations` | 每篇論文的 Markdown 閱讀筆記、螢光筆（含翻譯與片語解析）與頁面註解（migration 010） | 每篇已標註論文一列，儲存時更新 |
| `research_qa_sessions` | 每篇論文的 PDF 全文問答對話、`conversationId` 與行號引用紀錄（migration 011） | 每篇已提問論文一列，可單筆刪除或重置 |
| `research_reading_state` | 每篇論文的星號收藏狀態、收藏時間與最後開啟閱讀時間（migration 012） | 每篇已開啟或收藏的論文一列 |
| `daily_briefing_pgdata` | PostgreSQL 資料檔與索引（開發版／桌面版用 `daily_briefing_dev`；純 Docker Compose 用獨立專案之 `daily_briefing_local`） | 一般停止（`down`）時保留；`down -v` 才會清空 |

已發布的 `briefing_editions`、`briefing_source_claims` 與閱讀標註資料皆不會自動清理。請勿將 `docker compose down -v` 當成一般停止指令。

## 服務與信任邊界

| 元件 | 所在位置 | 持有的敏感設定 | 主要責任 |
| --- | --- | --- | --- |
| Antigravity / Gemini 排程（推薦） | 本機 | 不持有寫入 token | 搜尋、語意去重、直連本機 MCP |
| ChatGPT 排程與 Secure MCP Tunnel（選用） | OpenAI 雲端＋本機 `tunnel-client` | Repository 外的 runtime key | 僅雲端排程需要，轉送核准的 MCP 請求 |
| MCP adapter | 本機 `127.0.0.1:8787`（Compose 為 `8788`） | `BRIEFING_INGEST_TOKEN` | 驗證 MCP schema，將工具呼叫轉為 API request |
| Node API | 本機 `127.0.0.1:3000` | 寫入 token、`DATABASE_URL` | 權威驗證、交易式寫入、PDF 代理、SSE 與閱讀器整合 |
| PostgreSQL 18 | 本機 Docker `127.0.0.1:5432` | `POSTGRES_PASSWORD` | 保存簡報、去重來源、偏好、執行紀錄與閱讀資料 |
| React 前端 | 瀏覽器／桌面版 WebView2 | 無 | 讀取已發布簡報與狀態、同源讀寫本機偏好／標註，並在 Worker 執行 Kokoro WebGPU／WASM 語音 |

Runtime key、資料庫密碼與真實 `BRIEFING_INGEST_TOKEN` 都不得進入原始碼、文件、prompt、MCP tool input、URL、fixture 或任何 `VITE_*` 變數。

## 每日自動執行的必要條件

### 共通基礎條件

1. 本機電腦與網路保持可用，且已在 `/settings` 填寫至少一個關鍵字並儲存。
2. Docker Desktop（或 Docker Engine）與 PostgreSQL 容器正常運作。
3. Node API（`127.0.0.1:3000`）與 MCP adapter（`127.0.0.1:8787/mcp`，純 Docker Compose 為 `127.0.0.1:8788/mcp`）正常監聽。

### 本機直連模式（Antigravity／Gemini，推薦，無需 Tunnel）

1. Antigravity 已設定本機 MCP `daily-briefing-local`（`~/.gemini/config/mcp_config.json`）並通過 `check_briefing_service` 檢查。
2. Antigravity Automation 每日排程已啟用並可正常使用網頁搜尋工具。

### 雲端 Tunnel 模式（ChatGPT Scheduled Task，選用）

1. 本機 `tunnel-client`（或 `compose.tunnel.yaml`）使用正確 profile／runtime key 保持出站連線，且 `/status` 顯示 Tunnel 已就緒。
2. ChatGPT 的 Daily Briefing Local 外掛保持連接，且對應的 Scheduled Task 已啟用。

這套架構定位為單機本機應用（含選用雲端排程回連），並非公開多租戶雲端部署。若希望電腦關機後仍可執行，需另行設計 hosting、TLS、身分驗證、正式 PostgreSQL、密鑰管理與備份策略並重新人工審查。
