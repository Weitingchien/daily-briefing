# Daily Briefing

以 React 19、Node.js 24、TypeScript、Vite 與 PostgreSQL 製作的本機每日研究與科技新聞簡報網站，內建站內 PDF 論文閱讀器（螢光筆標註、多句快選翻譯、Kokoro-82M 語音朗讀、PDF 全文問答與行號定位、星號收藏與近期閱讀）。

每日論文與科技新聞蒐集預設使用 **Gemini（透過 Antigravity 本機定時排程直連本機 MCP，免設 Tunnel）**，亦相容選用的 ChatGPT 排程＋Secure MCP Tunnel。專案本身不需要第三方 API 金鑰；所有內容日期統一以 `Asia/Taipei` 的 `YYYY-MM-DD` 為準。

## 頁面一覽

| 路徑 | 功能 |
| --- | --- |
| `/` | 今日簡報首頁（當期重點、AI／NLP 研究、頂會論文與科技新聞） |
| `/research` | 研究摘要列表，支援分類、頂會與中英文標題搜尋，及星號收藏 |
| `/reading` | 近期閱讀與收藏管理，分為「已收藏論文」與「近期閱讀紀錄」兩區並顯示筆記／問答統計 |
| `/research/:date/:id/read` | 站內論文 PDF 閱讀器（安全代理／本機上傳、單句與多句快選、翻譯、Kokoro 語音、全文問答、頁面註解、閱讀筆記與 Markdown／PDF 匯出） |
| `/news` | 科技新聞摘要 |
| `/archive`、`/archive/:date` | 歷史簡報列表與指定日期檢視 |
| `/status` | 本機服務健康狀態與最近 3 天排程執行紀錄（即時追蹤執行階段） |
| `/settings` | 本機關鍵字、各頂會收錄上限與期望排程時間 |

> **即時自動更新（SSE ＋ 視窗喚醒靜默刷新）**：無論在瀏覽器或 Windows 桌面版視窗中，只要每日排程發布新簡報、執行階段推進或刪除文章，後端會透過 `GET /api/events`（Server-Sent Events）即時推播通知，搭配從系統匣／背景切回視窗時的靜默重新整理（30 秒冷卻節流、不閃爍載入畫面），讓 `/`、`/research`、`/news`、`/archive`、`/archive/:date` 與 `/status` 自動呈現最新內容；站內 PDF 閱讀器（`/research/:date/:id/read`）則保持不被打斷。

## 快速啟動（`npm run local:start`）

### 事前準備

- **Node.js 24**（依 [.nvmrc](.nvmrc)）與 npm。
- **Docker Desktop**（Linux containers；在 Windows WSL 使用時請開啟該發行版的 WSL integration），用來執行本機 PostgreSQL 18。
- **選用 — Antigravity CLI（`agy`）**：僅在論文閱讀器點擊「翻譯」與「論文問答（PDF）」時需要於本機安裝並登入 `agy`。未安裝 `agy` 時，其餘所有功能（包含瀏覽器 WebGPU / 本機 CPU 的 Kokoro-82M 英文語音朗讀，0 LLM token）皆可正常運作。

### 3 步驟啟動本機環境

在 WSL（或 Linux／macOS）終端機進入專案目錄：

#### 1. 切換 Node 版本並安裝相依套件

```bash
nvm use
npm ci
```

#### 2. 建立 `.env` 本機設定檔

```bash
test -f .env || cp .env.example .env
```

編輯 `.env`，填入兩個隨機值（不要提交 `.env` 到 Git）：

- **資料庫密碼**：用 `openssl rand -hex 16` 產生一組純英數密碼（避免 `#`、`?`、`@`、`%` 等 URL 特殊字元），將 `POSTGRES_PASSWORD` 與 `DATABASE_URL` 中的 `replace-with-a-local-only-password` 都換成同一個密碼。
- **寫入 Token**：用 `openssl rand -hex 32` 產生至少 32 字元的隨機字串，填入 `BRIEFING_INGEST_TOKEN`。

> 選用環境變數：若需覆寫閱讀器翻譯或問答的模型／執行檔，可在 `.env` 加入 `BRIEFING_TRANSLATE_BIN`、`BRIEFING_TRANSLATE_MODEL`、`BRIEFING_TRANSLATE_EFFORT`（預設 `low`）或 `BRIEFING_QA_MODEL`；若埠號被占用，可調整 `API_PORT`（預設 `3000`）、`MCP_PORT`（預設 `8787`）或 `DAILY_BRIEFING_WEB_PORT`（預設 `5173`）。

#### 3. 一鍵啟動全部服務

```bash
npm run local:start
```

這條指令會自動完成：啟動 PostgreSQL → 套用所有尚未執行的資料庫 migration → 啟動 Node API（`3000`）、本機 MCP（`8787`）與 Vite 前端（`5173`）。終端顯示就緒後開啟：

- 網站：<http://127.0.0.1:5173/>
- 本機 MCP Endpoint：`http://127.0.0.1:8787/mcp`

按 `Ctrl+C` 會停止 API、MCP 與 Vite；PostgreSQL 會繼續保留於背景，需要停止時再執行 `npm run db:down`（資料會保留在 Docker volume 中）。

#### 首次啟動後灌入第一份範例簡報（選用）

全新資料庫剛啟動時首頁沒有簡報屬正常現象。若想立刻體驗完整網站與 PDF 閱讀器，可用以下指令將 [docs/examples/briefing-ingest.json](docs/examples/briefing-ingest.json) 寫入本機 API（不留 token 在 shell history）：

```bash
read -rsp 'Ingest token: ' INGEST_TOKEN && printf '\n'
curl --fail-with-body \
  -H "Authorization: Bearer ${INGEST_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data-binary @docs/examples/briefing-ingest.json \
  http://127.0.0.1:3000/api/briefings
unset INGEST_TOKEN
```

## 每日自動蒐集論文與科技新聞（排程設定）

本專案透過本機 MCP Server（`http://127.0.0.1:8787/mcp`）讓 AI 代理讀取 `/settings` 關鍵字、查重並發布每日簡報。先至網站的 **本機設定**（`/settings`）填入你的關注關鍵字與收錄上限並儲存。

### 方式一：Gemini（Antigravity 本機定時排程，推薦／免設 Tunnel）

這是本專案目前日常使用的做法，**不需要**設定任何雲端通道或第三方金鑰：

1. 保持 `npm run local:start` 運作（或讓 PostgreSQL、API、MCP 在背景執行）。
2. 在 Antigravity 設定本機 MCP Server `daily-briefing-local`，使用 Streamable HTTP 連線至 `http://127.0.0.1:8787/mcp`。
3. 建立每日定時 **Automation**（模型選擇 Gemini，搭配內建網頁搜尋工具），讓它每日依序呼叫 `start_briefing_run` → `get_briefing_preferences` → `check_briefing_service` → 搜尋近 7 天論文與近 24 小時科技新聞 → `check_briefing_sources` 查重 → `publish_briefing` 發布（若無新內容則呼叫 `complete_briefing_run`）。
4. 更新後端程式碼或 MCP 欄位後，重啟 `npm run local:start` 並在 Antigravity 重新整理 MCP 連線即可同步最新工具定義。

### 方式二（選用）：ChatGPT 排程搭配 Secure MCP Tunnel

若希望由雲端 ChatGPT Scheduled Task 寫入本機，需額外設定 OpenAI Secure MCP Tunnel 轉發至本機 MCP，完整步驟見 [Daily Briefing 啟用指南](docs/getting-started.md#建立-secure-mcp-tunnel)。

## Windows 桌面應用程式（Tauri v2，背景常駐）

本專案內建位於 [src-tauri](src-tauri) 的 **Tauri v2（Rust）Windows 桌面版**，可產出 `.exe`（NSIS）與 `.msi` 安裝檔供本機或其他 Windows 電腦使用：

- **免終端機、背景常駐**：啟動後自動檢查並喚醒 Docker Desktop、啟動 PostgreSQL 18、套用 migration、啟動本機 API／靜態前端（`http://127.0.0.1:3000`）與 MCP（`http://127.0.0.1:8787/mcp`）。按視窗右上角 `X` 會縮到右下角系統匣繼續在背景執行；點系統匣「完全退出」才會停止背景服務，並支援開機自動背景啟動。
- **其他電腦免裝 Node.js／WSL**：建置時會透過 [scripts/prepare-desktop.ts](scripts/prepare-desktop.ts) 打包後端腳本並下載經官方 SHA-256 驗證的可攜式 Node 24（sidecar）。新電腦安裝後只需已安裝 Docker Desktop，首次啟動會在 `%APPDATA%\DailyBriefing\.env` 自動以作業系統密碼學安全亂數生成獨立資料庫密碼與 `BRIEFING_INGEST_TOKEN`（安裝檔內不含任何憑證）。
- **既有開發資料無縫銜接**：若在本機專案目錄下啟動（或將既有 `.env` 放至 `%APPDATA%\DailyBriefing\.env`），會直接沿用既有的 PostgreSQL 資料與所有收藏筆記。

### 建置 Windows 桌面安裝檔

需先在 Windows 安裝 Rust 工具鏈（MSVC）與 Tauri v2 CLI：

```powershell
cargo install tauri-cli --version "^2" --locked
```

在 Windows PowerShell 執行一鍵建置（自動處理前端建置、後端打包、Node 24 sidecar 下載與驗證、Tauri 封裝）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-desktop.ps1
```

產出的安裝檔位於 `src-tauri/target/release/bundle/`（未購買商業程式碼簽章憑證時，其他電腦首次執行安裝檔會看到 Windows SmartScreen 提醒，點「其他資訊 → 仍要執行」即可）。

## 其他啟動方式

- **純 Docker Compose（不需在本機裝 Node.js，適合另一台電腦）**：建立 `.env.local`（填入 `LOCAL_POSTGRES_PASSWORD` 與 `LOCAL_BRIEFING_INGEST_TOKEN`）後執行：

  ```bash
  docker compose --env-file .env.local -f compose.local.yaml up -d --build --wait
  ```

  啟動後開啟 `http://127.0.0.1:5174/`（MCP 位於 `http://127.0.0.1:8788/mcp`）。詳細說明見 [Daily Briefing 啟用指南](docs/getting-started.md)。

- **分開啟動各服務（除錯用）**：依序執行 `npm run db:up`、`npm run db:migrate`，再於不同終端執行 `npm run api:dev`、`npm run dev` 與 `npm run mcp:dev`。

## 測試與驗證

執行完整 `npm run test` 時需保持 Docker Desktop 開啟（整合測試會透過 Testcontainers 建立一次性 PostgreSQL 18，不影響開發資料庫）：

```bash
npm run lint
npm run typecheck
npm run test
npm run build
npm run docs:check
npx playwright install chromium   # Linux 缺系統相依時改用 --with-deps
npm run test:e2e
```

常用指令速查：

| 指令 | 用途 |
| --- | --- |
| `npm run local:start` | 一鍵啟動 PostgreSQL、套用 migration、啟動 API、MCP 與 Vite |
| `npm run db:up` / `npm run db:down` | 啟動或停止本機 PostgreSQL（保留資料 volume） |
| `npm run db:migrate` | 手動套用尚未執行的資料庫 migration |
| `npm run lint` / `npm run typecheck` | 執行 ESLint 與 TypeScript 型別檢查 |
| `npm run test` / `npm run test:mcp` | 執行全套 Vitest（含 Postgres 整合測試）或免 Docker 的 MCP 測試 |
| `npm run build` / `npm run test:e2e` | 建立前端正式產物並執行 Playwright 端對端測試 |
| `npm run desktop:prepare` | 打包桌面版後端資源並下載驗證可攜式 Node 24 sidecar |
| `npm run docs:check` | 檢查 Markdown 格式與本機相對連結 |

## 進階文件導覽

- [技術參考（API 契約、錯誤碼、MCP 規格、Migration 001–012 與安全邊界）](docs/reference.md)
- [Windows 桌面應用程式指南（Tauri v2 架構、打包流程、憑證原則與排錯）](docs/desktop-app.md)
- [Daily Briefing 啟用指南（純 Docker Compose 與 Secure MCP Tunnel 教學）](docs/getting-started.md)
- [端到端運作流程與流程圖](docs/architecture/daily-briefing-flow.md)
- [開發與代理協作規範](AGENTS.md)
- [GitHub Actions CI 工作流程](.github/workflows/ci.yml)
