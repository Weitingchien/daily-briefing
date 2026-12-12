# Daily Briefing 端到端運作流程

本文件集中說明目前 Daily Briefing 從 ChatGPT 每日排程、Secure MCP
Tunnel、本機 MCP 與 API、PostgreSQL，到 React 前端顯示的完整路徑。
各階段的細部契約仍以 [技術參考](../reference.md) 與
[001–008 任務文件](../tasks/001-postgres-api-foundation.md)為準。

截至 2026-12-01，既有「每日興趣摘要」已由使用者在 ChatGPT 中更新並啟用，
執行時間為每天 08:00（`Asia/Taipei`）。排程本身是 ChatGPT 外部設定，不在
repository 內；本機電腦與下列服務必須保持運作，排程才能完成寫入。
以下流程適用於透過 `/settings` 產生的新版排程指令。套用指令前，請先在
本機開發資料庫執行 migration 007，重啟 API 與 MCP，再重新整理外掛工具。

## 系統全貌

```mermaid
flowchart LR
  subgraph cloud["ChatGPT 雲端"]
    schedule["每日興趣摘要<br/>08:00 Asia/Taipei"]
    run["記錄開始<br/>start_briefing_run"]
    preferences["讀取本機偏好<br/>get_briefing_preferences"]
    search["依關鍵字搜尋候選<br/>arXiv、已啟用頂會正式論文及新聞"]
    curate["排除語意重複<br/>組成 Edition"]
    plugin["Daily Briefing Local<br/>MCP 工具"]
    schedule --> run --> preferences --> search --> curate --> plugin
  end

  subgraph bridge["安全轉送"]
    tunnel["OpenAI Secure MCP Tunnel"]
    tunnelClient["本機 tunnel-client<br/>只建立出站連線"]
    tunnel --> tunnelClient
  end

  subgraph local["本機 WSL／Docker Desktop"]
    mcp["MCP adapter<br/>127.0.0.1:8787/mcp"]
    api["Node API<br/>127.0.0.1:3000"]
    database[("PostgreSQL 18<br/>127.0.0.1:5432")]
    volume[("Docker named volume<br/>daily_briefing_pgdata")]
    tunnelClient --> mcp
    mcp -->|"執行紀錄／偏好／健康／來源／發布"| api
    api <-->|"查詢／交易"| database
    database --- volume
  end

  subgraph reader["前端讀取"]
    browser["瀏覽器"]
    vite["React + Vite<br/>localhost:5173"]
    browser <-->|"頁面"| vite
    settings["/settings<br/>關鍵字、收錄上限與期望排程設定"]
    vite <-->|"同源 /api"| api
    vite --- settings
  end

  plugin --> tunnel

  classDef cloudNode fill:#FFF3E8,stroke:#D97757,color:#2D2522,stroke-width:1.5px;
  classDef bridgeNode fill:#F3E8FF,stroke:#8B5CF6,color:#2E2340,stroke-width:1.5px;
  classDef localNode fill:#FFF9ED,stroke:#C58B35,color:#30281E,stroke-width:1.5px;
  classDef dataNode fill:#EAF7EE,stroke:#3D8B5A,color:#203729,stroke-width:1.5px;
  classDef readNode fill:#EAF3FF,stroke:#4B77BE,color:#1F3048,stroke-width:1.5px;

  class schedule,run,preferences,search,curate,plugin cloudNode;
  class tunnel,tunnelClient bridgeNode;
  class mcp,api localNode;
  class database,volume dataNode;
  class browser,vite,settings readNode;
```

這張圖涵蓋三條應用路徑：

- **寫入路徑**：ChatGPT 排程經 Tunnel 呼叫 MCP，再由 MCP 呼叫 API；MCP
  不直接連 PostgreSQL。
- **讀取路徑**：瀏覽器經 Vite 的同源 `/api` proxy 讀取 API；瀏覽器不經
  Tunnel，也不持有寫入 token 或資料庫密碼。
- **偏好路徑**：設定頁透過同源 API 把這台電腦的關鍵字、每日分類收錄上限、
  期望時間與排程時區存進 PostgreSQL；MCP 每次執行搜尋前讀取同一份資料。

Secure MCP Tunnel 不會把本機的 `8787` port 公開成一般網址。`tunnel-client`
從本機主動建立出站連線，但 MCP request、tool input 與 result 仍會經 OpenAI
Tunnel 傳輸。

## 每日排程的決策流程

```mermaid
flowchart TD
  start(["ChatGPT 外部排程觸發"])
  run["建立 UUID v4<br/>以台北當日日期開始執行紀錄"]
  ready{"已確認紀錄為 running？"}
  preferences["呼叫 get_briefing_preferences"]
  loaded{"偏好可讀取且<br/>至少一個關鍵字？"}
  health["呼叫 check_briefing_service"]
  healthy{"API 與 PostgreSQL<br/>是否可用？"}
  gather["依派生候選上限搜尋<br/>去重後套用本機發布上限"]
  candidates{"有候選網址？"}
  preflight["每批最多 40 個網址<br/>check_briefing_sources"]
  filter["移除已使用來源<br/>再做最佳努力的語意去重"]
  remains{"仍有合格的新內容？"}
  edition["建立 Edition<br/>1–3 個 highlights"]
  publish["用相同 runId 呼叫 publish_briefing<br/>結果不明時最多重送一次原請求"]
  outcome{"發布結果"}
  write["同一交易寫入 edition、來源與結案"]
  visible["成為 published<br/>前端與 archive 可讀取"]
  unchanged["unchanged<br/>既有簡報可用，確認執行結案"]
  complete["用相同 runId 呼叫 complete_briefing_run<br/>記錄略過或已確認的失敗"]
  unknown["回報結果未知"]
  stopped["停止本次執行並回報"]

  start --> run --> ready
  ready -->|"未確認開始或已結案"| stopped
  ready -->|"是"| preferences --> loaded
  loaded -->|"否"| complete
  loaded -->|"是"| health --> healthy
  healthy -->|"否"| complete
  healthy -->|"是"| gather --> candidates
  gather -->|"搜尋失敗"| complete
  candidates -->|"沒有候選"| complete
  candidates -->|"是"| preflight --> filter --> remains
  preflight -->|"來源檢查失敗"| complete
  remains -->|"否"| complete
  remains -->|"是"| edition --> publish --> outcome
  outcome -->|"created"| write --> visible
  outcome -->|"unchanged"| unchanged
  outcome -->|"明確的發布失敗"| complete
  outcome -->|"仍無法確認發布結果"| unknown

  classDef action fill:#FFF3E8,stroke:#D97757,color:#2D2522,stroke-width:1.5px;
  classDef decision fill:#FFF8D9,stroke:#B58A22,color:#3B311A,stroke-width:1.5px;
  classDef success fill:#EAF7EE,stroke:#3D8B5A,color:#203729,stroke-width:1.5px;
  classDef neutral fill:#EAF3FF,stroke:#4B77BE,color:#1F3048,stroke-width:1.5px;
  classDef stopNode fill:#FDECEC,stroke:#C45555,color:#482020,stroke-width:1.5px;

  class start,run,preferences,health,gather,preflight,filter,edition,publish action;
  class ready,loaded,healthy,candidates,remains,outcome decision;
  class write,visible success;
  class unchanged,complete neutral;
  class unknown,stopped stopNode;
```

重要邊界：

- API 與 PostgreSQL 才是硬去重的權威來源。Preflight 只提供當下查詢結果，
  不會預留來源；發布時仍會在資料庫交易內重新檢查。
- ChatGPT 排程搜尋近 7 天的 arXiv 預印本與已啟用會議的正式主會議論文，以及
  近 24 小時的科技新聞。搜尋流程依官方論文集核實會議與正式出版日期。
- 不同網址但實際指向同一事件的情況，只能由 ChatGPT 做最佳努力的語意
  去重，不能宣稱百分之百不重複。
- 當天沒有合格的新內容時，不拿舊資料補數量，也不建立空白資料。
- 一般研究、科技新聞與每個啟用的會議各有整期發布上限。
  上限為零或未啟用的組別直接略過。
- 本機儲存的時間與時區是外部排程的期望值，不會由 API 或 MCP 自動修改
  ChatGPT Scheduled Task；實際觸發時間仍以 ChatGPT 中的排程設定為準。
- `Edition.date` 始終是 `Asia/Taipei` 日曆日期，不隨期望排程時區改變。
- `created` 新增簡報與來源並結案，`unchanged` 確認相同簡報已存在並確認結案。
  日期或來源衝突時回報失敗並停止。重送用原本的 runId、日期及內容。
- 略過或失敗用 [執行紀錄的結果代碼](../reference.md#執行紀錄) 結案。
  發布結果經一次重送仍無法確認時，回報結果未知，由執行紀錄或簡報 API 查證。

## 前端讀取流程

```mermaid
flowchart LR
  route{"瀏覽器路由"}
  latest["/ → GET /api/briefings/latest"]
  list["/research、/news、/archive<br/>→ GET /api/briefings"]
  dated["/archive/:date<br/>→ GET /api/briefings/:date"]
  status["/status<br/>→ GET /api/briefing-runs、/api/briefing-preferences、/api/health"]
  settings["/settings<br/>→ GET／PUT /api/briefing-preferences"]
  proxy["Vite 同源 /api proxy"]
  api["Node API<br/>簡報查詢只回已發布版本"]
  db[("PostgreSQL")]
  render["React 顯示<br/>載入／空資料／錯誤／內容"]

  route --> latest --> proxy
  route --> list --> proxy
  route --> dated --> proxy
  route --> status --> proxy
  route --> settings --> proxy
  proxy --> api --> db --> api --> render

  classDef routeNode fill:#F3E8FF,stroke:#8B5CF6,color:#2E2340,stroke-width:1.5px;
  classDef requestNode fill:#EAF3FF,stroke:#4B77BE,color:#1F3048,stroke-width:1.5px;
  classDef serviceNode fill:#FFF3E8,stroke:#D97757,color:#2D2522,stroke-width:1.5px;
  classDef dataNode fill:#EAF7EE,stroke:#3D8B5A,color:#203729,stroke-width:1.5px;

  class route routeNode;
  class latest,list,dated,status,settings,proxy,render requestNode;
  class api serviceNode;
  class db dataNode;
```

開發環境由 Vite 把瀏覽器的相對 `/api` 請求轉送至 `127.0.0.1:3000`。
未來若部署，production host 也必須提供同源 `/api` 或設定反向代理；目前
尚未部署，API、MCP 與 PostgreSQL 都只監聽 loopback。

`/status` 顯示本機觀測到的執行結果。頁面依偏好設定的排程時區判斷排程紀錄是否
在當天開始，並使用紀錄裡的 `Asia/Taipei` 簡報日期建立前往歷史簡報的連結。
期望時間已到但仍無當日紀錄時，顯示「尚未收到排程回報」。排程是否在 ChatGPT
端觸發、Tunnel 是否可用，仍需查各自的服務。

## 資料如何保存與累積

| 儲存位置 | 內容 | 成長方式 |
| --- | --- | --- |
| `briefing_editions` | 每日標題、intro、1–3 個 highlights、research 與 news JSONB | 每個成功 `created` 的日期最多一列 |
| `briefing_source_claims` | 每個 research／news 的 canonical URL 與可選 arXiv ID | 正式會議論文可同時登記已核實的 arXiv 版本 |
| `briefing_preferences` | 唯一一筆分類發布上限、期望時間與 IANA 排程時區 | 完整取代，不會隨日期累積 |
| `briefing_preference_keywords` | 這台電腦的零至二十個有序關鍵字 | 儲存設定時於同一 transaction 完整取代 |
| `briefing_runs` | 每次執行的 UUID、目標日期、階段、時間與結果 | 每次執行新增一筆，重送同一 UUID 沿用原紀錄；依 `Asia/Taipei` 日曆日自動清理超過 3 天的舊紀錄 |
| `daily_briefing_pgdata` | PostgreSQL 資料檔、索引與必要的資料庫檔案 | `npm run db:down` 後仍保留 |

已發布的 `briefing_editions` 與 `briefing_source_claims` 沒有自動清理工作，歷史 edition 會供 `/archive`、
`/research` 與 `/news` 使用；來源 claims 也必須保留，才能繼續避免跨日期
重複。`briefing_runs` 則僅保留最近 3 天（台灣日曆日），刪除過期執行紀錄不會影響已發布簡報與來源去重。不要把 `docker compose down -v` 當成一般停止指令，因為 `-v` 會刪除
整個 named volume。

## 服務與信任邊界

| 元件 | 所在位置 | 持有的敏感設定 | 主要責任 |
| --- | --- | --- | --- |
| ChatGPT 排程 | OpenAI 雲端 | 不持有本機 token | 搜尋、語意判斷、決定何時呼叫工具 |
| Secure MCP Tunnel | OpenAI 與本機間 | Tunnel 關聯與權限 | 將經核准的 MCP 請求轉送至本機 |
| `tunnel-client` | 本機 | Repository 外的 runtime key | 建立出站 Tunnel 連線 |
| MCP adapter | 本機 `127.0.0.1:8787` | `BRIEFING_INGEST_TOKEN` | 驗證 MCP schema，將工具呼叫轉為 API request |
| Node API | 本機 `127.0.0.1:3000` | 寫入 token、`DATABASE_URL` | 權威驗證、讀取與交易式寫入 |
| PostgreSQL | Docker `127.0.0.1:5432` | 資料庫密碼 | 保存 editions、claims、執行紀錄與 migration 狀態 |
| React 前端 | 瀏覽器／Vite | 無 | 讀取已發布簡報、執行紀錄與健康狀態，並同源讀寫本機偏好 |

Runtime key、資料庫密碼與真實 `BRIEFING_INGEST_TOKEN` 都不得進入原始碼、
文件、prompt、MCP tool input、URL、fixture 或任何 `VITE_*` 變數。

## 每日自動執行的必要條件

下列任一項停止，排程就無法完成本機寫入：

1. 本機電腦與網路保持可用。
2. Docker Desktop 與 PostgreSQL container 正常運作。
3. Node API 正在 `127.0.0.1:3000` 監聽。
4. MCP adapter 正在 `127.0.0.1:8787/mcp` 監聽。
5. `tunnel-client` 使用正確 profile 保持連線。
6. ChatGPT 的 Daily Briefing Local 外掛程式保持連接，且每日排程仍為啟用。

這套架構是「雲端排程連回本機服務」，不是常駐雲端部署。如果希望電腦關機後
仍可執行，必須另行設計 hosting、TLS、正式 PostgreSQL、secret 管理、備份與
migration 流程，並在操作正式環境前重新人工審查。
