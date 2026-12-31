# Daily Briefing

以 React 19、Node.js 24、TypeScript、Vite 與 PostgreSQL 製作的本機每日研究與科技新聞簡報網站，內建站內 PDF 論文閱讀器（螢光筆標註、多句快選翻譯、Kokoro-82M 瀏覽器 WebGPU／單執行緒 WASM 語音朗讀、PDF 全文問答與行號定位、星號收藏與近期閱讀）。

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

`npm run local:start` 支援 **macOS、Linux、WSL 與原生 Windows（PowerShell）**。若想先比較三種啟動方式（桌面版／開發版／純 Docker Compose）的功能差異，見 [Daily Briefing 啟用指南](docs/getting-started.md)。

### 事前準備

- **Node.js 24**（依 [.nvmrc](.nvmrc)）與 npm。
- **Docker Desktop**（或 Linux Docker Engine；在 Windows WSL 使用時請開啟該發行版的 WSL integration），用來執行本機 PostgreSQL 18。
- **選用 — Antigravity CLI（`agy`）**：僅在論文閱讀器點擊「翻譯」與「論文問答（PDF）」時需要於本機安裝並登入 `agy`。未安裝 `agy` 時，其餘所有功能（包含 Kokoro-82M 英文語音朗讀，0 LLM token）皆可正常運作。
- **Kokoro-82M 語音朗讀提醒**：優先使用瀏覽器 WebGPU（`fp32`），無 WebGPU 時會於 Web Worker 自動降級為單執行緒瀏覽器 WASM（`q8`，production build 採同源 `.wasm`，無需 COOP／COEP；`npm run local:start` 另附本機 Node CPU 備援）。首次朗讀須聯網自 Hugging Face 下載 `onnx-community/Kokoro-82M-v1.0-ONNX` 模型權重並快取於本機。

### 3 步驟啟動本機環境

#### 1. 切換 Node 版本並安裝相依套件

```bash
# macOS / Linux / WSL
nvm use
npm ci
```

```powershell
# 原生 Windows PowerShell（確認 node -v 為 v24.x）
npm ci
```

#### 2. 建立 `.env` 本機設定檔

專案區分三個環境檔：`.env` 給本機開發（由 [.env.example](.env.example) 複製）、`.env.local` 專供 Vite 前端變數（如 `VITE_HIDDEN_CONFERENCE_VENUES`）、`.env.docker` 給純 Docker Compose（由 [.env.docker.example](.env.docker.example) 複製）。

macOS / Linux / WSL（bash）：

```bash
test -f .env || cp .env.example .env
openssl rand -hex 16   # 用於 POSTGRES_PASSWORD 與 DATABASE_URL
openssl rand -hex 32   # 用於 BRIEFING_INGEST_TOKEN
```

原生 Windows PowerShell（免裝 `openssl`）：

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
node -e "console.log('POSTGRES_PASSWORD=' + require('crypto').randomBytes(16).toString('hex'))"
node -e "console.log('BRIEFING_INGEST_TOKEN=' + require('crypto').randomBytes(32).toString('hex'))"
```

編輯 `.env`，填入上述兩個隨機值（切勿提交 `.env` 到 Git）：將 `POSTGRES_PASSWORD` 與 `DATABASE_URL` 中的 `replace-with-a-local-only-password` 都換成同一個純英數密碼，並將至少 32 字元的隨機值填入 `BRIEFING_INGEST_TOKEN`。

> 選用環境變數（完整列表與預設值見 [.env.example](.env.example)）：可覆寫閱讀器翻譯／問答（`BRIEFING_TRANSLATE_BIN`、`BRIEFING_TRANSLATE_MODEL`、`BRIEFING_TRANSLATE_EFFORT`、`BRIEFING_QA_MODEL`）、開發版 CPU 語音（`BRIEFING_TTS_*`）或連接埠（`API_PORT` 預設 `3000`、`MCP_PORT` 預設 `8787`、`DAILY_BRIEFING_WEB_PORT` 預設 `5173`）。

#### 3. 一鍵啟動全部服務

```bash
npm run local:start
```

這條指令會自動完成：啟動 PostgreSQL → 套用所有尚未執行的資料庫 migration → 啟動 Node API（`3000`）、本機 MCP（`8787`）與 Vite 前端（`5173`）。終端顯示就緒後開啟：

- 網站：<http://127.0.0.1:5173/>
- 本機 MCP Endpoint：`http://127.0.0.1:8787/mcp`

按 `Ctrl+C` 會停止 API、MCP 與 Vite；PostgreSQL 會繼續保留於背景，需要停止時再執行 `npm run db:down`（資料會保留在 Docker volume 中）。

#### 首次啟動後灌入第一份範例簡報（選用）

全新資料庫剛啟動時首頁沒有簡報屬正常現象。[docs/examples/briefing-ingest.json](docs/examples/briefing-ingest.json) 內含一篇公開 arXiv 論文（`https://arxiv.org/abs/2501.12948`），寫入後即可立刻體驗完整網站與閱讀器自動抓取 PDF；若處於離線環境或文章來源不在代理白名單內，也可直接在閱讀器上傳本機 PDF。

macOS / Linux / WSL（bash，不留 token 在 shell history）：

```bash
read -rsp 'Ingest token: ' INGEST_TOKEN && printf '\n'
curl --fail-with-body \
  -H "Authorization: Bearer ${INGEST_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data-binary @docs/examples/briefing-ingest.json \
  http://127.0.0.1:3000/api/briefings
unset INGEST_TOKEN
```

原生 Windows PowerShell（不留 token 在指令紀錄）：

```powershell
$secure = Read-Host 'Ingest token' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim()
  Invoke-RestMethod -UseBasicParsing -Method Post -Uri 'http://127.0.0.1:3000/api/briefings' `
    -Headers @{ Authorization = "Bearer $token" } `
    -ContentType 'application/json; charset=utf-8' `
    -InFile 'docs/examples/briefing-ingest.json'
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable token, secure, bstr -ErrorAction SilentlyContinue
}
```

## 每日自動蒐集論文與科技新聞（排程設定）

本專案透過本機 MCP Server（`http://127.0.0.1:8787/mcp`，純 Docker Compose 為 `http://127.0.0.1:8788/mcp`）讓 AI 代理讀取 `/settings` 關鍵字、查重並發布每日簡報。初次啟動時關鍵字為空（未填寫儲存前排程會回報 `no_keywords` 略過），請先至 **本機設定**（`/settings`）填入關注關鍵字與收錄上限並儲存。

### 方式一：Gemini（Antigravity 本機定時排程，推薦／免設 Tunnel）

這是本專案預設推薦的做法，**不需要**設定任何雲端通道或第三方金鑰（完整步驟見 [Daily Briefing 啟用指南](docs/getting-started.md#連接-antigravity--gemini推薦免設-tunnel)）：

1. 確認本機已安裝並登入 Antigravity CLI（`agy --version`、`agy models`），並保持 Daily Briefing 服務運作。
2. 於 `~/.gemini/config/mcp_config.json`（Windows 為 `%USERPROFILE%\.gemini\config\mcp_config.json`）加入本機 MCP Server：

   ```json
   {
     "mcpServers": {
       "daily-briefing-local": {
         "url": "http://127.0.0.1:8787/mcp"
       }
     }
   }
   ```

3. 在 Antigravity 以唯讀工具 `check_briefing_service` 確認回傳 `"ready": true` 與 `"database": "ok"`。
4. 在網站 `/settings` 儲存關鍵字與收錄上限後點 **複製指令**，貼入 Antigravity 的每日 **Automation**（模型選擇 Gemini 並開啟網頁搜尋工具）。

### 方式二（選用）：ChatGPT 排程搭配 Secure MCP Tunnel

若希望由雲端 ChatGPT Scheduled Task 寫入本機，需額外設定 OpenAI Secure MCP Tunnel 轉發至本機 MCP，完整步驟見 [Daily Briefing 啟用指南](docs/getting-started.md#建立-secure-mcp-tunnel)。

## Windows 桌面應用程式（Tauri v2，背景常駐）

本專案內建位於 [src-tauri](src-tauri) 的 **Tauri v2（Rust）Windows 桌面版**，可產出 `.exe`（NSIS）與 `.msi` 安裝檔供本機或其他 Windows 電腦使用：

- **免終端機、背景常駐**：啟動後自動檢查並喚醒 Docker Desktop、即時偵測埠號占用與早退、啟動 PostgreSQL 18、套用 migration、啟動本機 API／靜態前端（`http://127.0.0.1:3000`）與 MCP（`http://127.0.0.1:8787/mcp`）。按視窗右上角 `X` 會縮到右下角系統匣繼續在背景執行；點系統匣「完全退出」才會停止背景服務，並支援開機自動背景啟動。
- **其他電腦免裝 Node.js／WSL**：建置時會透過 [scripts/prepare-desktop.ts](scripts/prepare-desktop.ts) 打包後端腳本並下載經官方 SHA-256 驗證的可攜式 Node 24（sidecar）。新電腦安裝後只需已安裝 Docker Desktop，首次啟動會在 `%APPDATA%\DailyBriefing\.env` 自動以作業系統密碼學安全亂數生成獨立資料庫密碼與 `BRIEFING_INGEST_TOKEN`（安裝檔內不含任何憑證）。
- **既有開發資料雙向銜接**：桌面版與 `npm run local:start` 共用 `daily_briefing_dev` 資料卷；若先在其中一端建立資料庫，只要將該端 `.env` 同步複製到另一端（專案 `.env` ⇄ `%APPDATA%\DailyBriefing\.env`），即可無縫共用所有簡報、收藏與閱讀筆記。

### 建置 Windows 桌面安裝檔

建置前提：

- **Node.js 24** 且已先執行 `npm ci`
- **Rust `>= 1.85.0`**（`rustup update stable`）與 **Visual Studio C++ Build Tools（MSVC）**
- **WebView2 Runtime** 與 **Tauri v2 CLI**（`cargo install tauri-cli --version "^2" --locked`）
- 首次建置需聯網下載官方 Node 24 sidecar 與 NSIS／WiX 封裝工具

在 Windows PowerShell 執行一鍵建置（自動檢查 Rust 版本、偵測 Windows 或 WSL `node_modules`、處理前端建置、後端打包、Node 24 sidecar 下載與驗證、Tauri 封裝）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-desktop.ps1
```

產出的安裝檔位於 `src-tauri/target/release/bundle/`（未購買商業程式碼簽章憑證時，其他電腦首次執行安裝檔會看到 Windows SmartScreen 提醒，點「其他資訊 → 仍要執行」即可）。詳細排錯與桌面版支援的 `.env` 白名單見 [Windows 桌面應用程式指南](docs/desktop-app.md)。

## 其他啟動方式

- **純 Docker Compose（免裝 Node.js 的核心簡報容器版）**：從 [.env.docker.example](.env.docker.example) 複製建立 `.env.docker`（填入 `LOCAL_POSTGRES_PASSWORD` 與 `LOCAL_BRIEFING_INGEST_TOKEN`）後執行：

  ```bash
  docker compose --env-file .env.docker -f compose.local.yaml up -d --build --wait
  ```

  啟動後開啟 `http://127.0.0.1:5174/`，本機直連 MCP 位於 `http://127.0.0.1:8788/mcp`（使用獨立資料庫 `daily_briefing_local`，支援瀏覽器 WebGPU／單執行緒 WASM 語音，但容器內無 `agy` 翻譯／問答且無後端 CPU 語音備援）。詳細說明、升級與備份見 [Daily Briefing 啟用指南](docs/getting-started.md)。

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
- [Windows 桌面應用程式指南（Tauri v2 架構、打包流程、憑證白名單與排錯）](docs/desktop-app.md)
- [Daily Briefing 啟用指南（三種模式對照、Antigravity、Docker Compose、Secure MCP Tunnel 與升級備份）](docs/getting-started.md)
- [升級、備份與完全重置資料庫](docs/getting-started.md#升級備份與完全重置)
- [端到端運作流程與流程圖](docs/architecture/daily-briefing-flow.md)
- [早期開發階段規格索引（001–008 歷史紀錄）](docs/tasks/README.md)
- [開發與代理協作規範](AGENTS.md)
- [GitHub Actions CI 工作流程](.github/workflows/ci.yml)
