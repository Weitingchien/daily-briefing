# Daily Briefing 啟用指南

本指南協助你依使用情境選擇合適的啟動方式、完成 Antigravity／Gemini 本機排程（推薦）或選用的 ChatGPT ＋ Secure MCP Tunnel 設定，並提供升級、資料庫備份／還原與完全重置指令。

## 選擇啟動方式（3 種模式功能對照）

| 項目 | Windows 桌面版（Tauri v2） | 本機開發版（`npm run local:start`） | 純 Docker Compose（免裝 Node.js 的核心簡報容器版） |
| --- | --- | --- | --- |
| 適用情境 | Windows 日常背景常駐、系統匣開機自啟、免開終端機 | 開發除錯，或 macOS／Linux／WSL／Windows 原生完整功能 | 不想在本機安裝 Node.js 的另一台電腦快速啟動核心簡報 |
| 事前工具 | Docker Desktop（安裝檔內附可攜式 Node 24） | Node.js 24（`npm ci`）＋ Docker Desktop / Engine | 僅需 Docker Desktop / Engine（免裝 Node.js） |
| 網頁網址 | `http://127.0.0.1:3000/` | `http://127.0.0.1:5173/`（可改 `DAILY_BRIEFING_WEB_PORT`） | `http://127.0.0.1:5174/`（可改 `LOCAL_WEB_PORT`） |
| 本機 MCP 端點 | `http://127.0.0.1:8787/mcp` | `http://127.0.0.1:8787/mcp` | `http://127.0.0.1:8788/mcp`（可改 `LOCAL_MCP_PORT`） |
| 環境設定檔 | `%APPDATA%\DailyBriefing\.env`（首次自動產生） | 專案根目錄 `.env`（由 `.env.example` 複製） | 專案根目錄 `.env.docker`（由 `.env.docker.example` 複製） |
| PostgreSQL 資料庫 | `daily_briefing_dev`（與開發版共用 volume） | `daily_briefing_dev`（與桌面版共用 volume） | `daily_briefing_local`（獨立專案與 volume，不衝突） |
| 簡報瀏覽、SSE 與 PDF 代理／標註 | 完整支援 | 完整支援 | 完整支援 |
| 閱讀器 `agy` 翻譯與 PDF 全文問答 | 支援（本機或自動橋接 WSL `agy`） | 支援（需本機安裝登入 `agy`） | **不支援**（容器內無 `agy` CLI） |
| Kokoro-82M 語音朗讀 | 瀏覽器 WebGPU（`fp32`）優先，無 WebGPU 自動降級單執行緒瀏覽器 WASM（`q8`）；無後端 CPU 備援 | 瀏覽器 WebGPU／單執行緒 WASM ＋ **後端 Node CPU 備援** | 瀏覽器 WebGPU／單執行緒 WASM；**容器內預設無後端 CPU 備援** |

> 關於三個環境設定檔的分工：
>
> - `.env`（由 [.env.example](../.env.example) 複製）：本機開發版（`npm run local:start`、`api:*`、`mcp:*`、`db:*`）。
> - `.env.local`：專供 Vite 前端設定使用（例如 `VITE_HIDDEN_CONFERENCE_VENUES=AAAI`）；切勿放入任何密碼或 token。
> - `.env.docker`（由 [.env.docker.example](../.env.docker.example) 複製）：純 Docker Compose（[compose.local.yaml](../compose.local.yaml) 與 [compose.tunnel.yaml](../compose.tunnel.yaml)）。

詳細桌面版安裝、建置與排錯請見 [Windows 桌面應用程式指南](desktop-app.md)。

## 本機開發版（macOS / Linux / WSL / 原生 Windows PowerShell）

`npm run local:start` 原生支援 macOS、Linux、WSL 與原生 Windows PowerShell。請先安裝 Node.js 24（依 [.nvmrc](../.nvmrc)）與 Docker Desktop（或 Docker Engine），並在專案根目錄執行 `npm ci`。

### macOS / Linux / WSL（bash）

1. 從範例建立 `.env`（已有 `.env` 時沿用原檔）：

   ```bash
   test -f .env || cp .env.example .env
   ```

2. 產生本機密碼與寫入 Token，並填入 `.env`（將 `POSTGRES_PASSWORD` 與 `DATABASE_URL` 裡的示範密碼換成同一個純英數密碼，將 64 字元 Token 填入 `BRIEFING_INGEST_TOKEN`）：

   ```bash
   openssl rand -hex 16   # 用於 POSTGRES_PASSWORD 與 DATABASE_URL
   openssl rand -hex 32   # 用於 BRIEFING_INGEST_TOKEN
   ```

3. 一鍵啟動全部服務：

   ```bash
   npm run local:start
   ```

### 原生 Windows（PowerShell）

1. 從範例建立 `.env`（已有 `.env` 時不覆寫）：

   ```powershell
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   ```

2. 直接使用 Node.js 產生隨機密碼與 Token（免安裝 `openssl`），填入 `.env`：

   ```powershell
   node -e "console.log('POSTGRES_PASSWORD=' + require('crypto').randomBytes(16).toString('hex'))"
   node -e "console.log('BRIEFING_INGEST_TOKEN=' + require('crypto').randomBytes(32).toString('hex'))"
   ```

3. 一鍵啟動全部服務：

   ```powershell
   npm run local:start
   ```

終端顯示就緒後，開啟 [本機開發版網站](http://127.0.0.1:5173/)（MCP 端點位於 `http://127.0.0.1:8787/mcp`）。若 `5173` 已被占用，可在 `.env` 設定 `DAILY_BRIEFING_WEB_PORT=55173`。按 `Ctrl+C` 停止 API、MCP 與 Vite（保留 PostgreSQL）；若要連同資料庫容器一起停止，執行 `npm run db:down`。

### 手動灌入範例簡報（選用）

[docs/examples/briefing-ingest.json](examples/briefing-ingest.json) 內含一篇公開 arXiv 論文，寫入後即可直接在閱讀器測試自動載入 PDF。

macOS / Linux / WSL（bash）：

```bash
read -rsp 'Ingest token: ' INGEST_TOKEN && printf '\n'
curl --fail-with-body \
  -H "Authorization: Bearer ${INGEST_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data-binary @docs/examples/briefing-ingest.json \
  http://127.0.0.1:3000/api/briefings
unset INGEST_TOKEN
```

原生 Windows PowerShell（不留 Token 於指令紀錄）：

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

## 純 Docker Compose（免裝 Node.js 的核心簡報容器版）

此模式適合不想在本機安裝 Node.js 的電腦，提供完整簡報網站、SSE 即時更新、PDF 代理／標註、瀏覽器 WebGPU／單執行緒 WASM 語音朗讀，以及本機直連 MCP（`http://127.0.0.1:8788/mcp`）。它使用獨立資料庫 `daily_briefing_local`，不會與開發版／桌面版的 `daily_briefing_dev` 衝突；但容器內**不含 `agy` CLI（翻譯與全文問答不可用）**，且預設**不啟用後端 CPU 語音備援**。

### 首次設定 `.env.docker`

1. 安裝並啟動 Docker（Windows／macOS 使用 Docker Desktop，Linux 使用 Docker Engine 與 Compose；確認 `docker version` 正常）。 [Docker 安裝指南](https://docs.docker.com/get-docker/)
2. 在專案根目錄從 [.env.docker.example](../.env.docker.example) 複製出 `.env.docker`：

   ```bash
   # macOS / Linux / WSL
   test -f .env.docker || cp .env.docker.example .env.docker
   ```

   ```powershell
   # Windows PowerShell
   if (-not (Test-Path .env.docker)) { Copy-Item .env.docker.example .env.docker }
   ```

3. 編輯 `.env.docker`，將 `LOCAL_POSTGRES_PASSWORD` 與 `LOCAL_BRIEFING_INGEST_TOKEN` 各自換成不同的 32 字元以上隨機字串（`.env.docker` 已被 `.gitignore` 忽略，切勿提交）。

### 啟動容器並打開網站

```bash
docker compose --env-file .env.docker -f compose.local.yaml up -d --build --wait
```

完成後開啟 [Docker Compose 版網站](http://127.0.0.1:5174/)，或開啟 [健康檢查](http://127.0.0.1:5174/api/health) 確認回傳 `ok`。本機 MCP 端點為 `http://127.0.0.1:8788/mcp`（既有 `--env-file .env.local` 指令仍向下相容，但建議改用 `.env.docker` 以避免與 Vite `.env.local` 混淆）。

停止並保留資料時，將指令結尾的 `up -d --build --wait` 改為 `down`：

```bash
docker compose --env-file .env.docker -f compose.local.yaml down
```

## 連接 Antigravity / Gemini（推薦，免設 Tunnel）

本專案推薦直接由本機 Antigravity 搭配 Gemini 與內建網頁搜尋執行每日排程，不需建立雲端 Tunnel。

### 步驟 1：確認本機 Antigravity CLI 狀態

在終端機確認已安裝並登入 `agy`：

```bash
agy --version
agy models
```

> 未安裝 `agy` 時，網站瀏覽、手動寫入簡報、PDF 閱讀與標註、以及瀏覽器 WebGPU／單執行緒 WASM 語音朗讀皆可正常運作；僅閱讀器「翻譯」與「論文問答（PDF）」需要本機 `agy`。

### 步驟 2：設定 `mcp_config.json`

編輯 Antigravity 全域設定檔：

- macOS / Linux / WSL：`~/.gemini/config/mcp_config.json`
- Windows：`%USERPROFILE%\.gemini\config\mcp_config.json`

加入 `daily-briefing-local` 伺服器設定：

```json
{
  "mcpServers": {
    "daily-briefing-local": {
      "url": "http://127.0.0.1:8787/mcp"
    }
  }
}
```

> 若改用純 Docker Compose 模式，請將 `"url"` 改為 `"http://127.0.0.1:8788/mcp"`（或你在 `.env.docker` 自訂的 `LOCAL_MCP_PORT`）。儲存後重新整理 Antigravity MCP 連線。

### 步驟 3：以 `check_briefing_service` 做唯讀驗收

確認 Daily Briefing 服務正在運作後，在 Antigravity 對話中測試唯讀工具：

> 請呼叫 `daily-briefing-local` 的 `check_briefing_service`，確認本機 API 與資料庫可用。只做唯讀檢查。

看到 `"ready": true` 與 `"database": "ok"` 即表示本機 MCP 連線正常。

### 步驟 4：設定關鍵字並建立每日 Automation

1. 開啟網站的 **本機設定**（`/settings`）。全新安裝的關鍵字預設為空，**未填入關鍵字並儲存前，排程一律會以 `no_keywords` 略過**。
2. 填入關注關鍵字、每日收錄上限（可勾選想追蹤的頂會）、期望執行時間與時區，點 **儲存本機設定**。
3. 點 **複製指令**，將內容貼入 Antigravity 的每日 **Automation**（模型選擇 Gemini 並開啟網頁搜尋工具），確認每日觸發時間與時區。
4. 排程執行後，可於網站 **執行狀態**（`/status`）追蹤即時階段與結果。

## 建立 Secure MCP Tunnel

> 僅在使用雲端 **ChatGPT Scheduled Task** 時需要此節設定；使用上方 Antigravity 本機直連模式時請直接略過（`/status` 顯示「未使用 Secure MCP Tunnel（僅雲端 ChatGPT 排程需要）」屬正常狀態）。

Tunnel 讓 ChatGPT 透過本機的 `tunnel-client` 呼叫 Daily Briefing 的 MCP 工具。摘要寫入本機 PostgreSQL，網站再透過 API 讀取。

### 在 OpenAI Platform 建立通道和 Runtime key

1. 開啟 [OpenAI Platform 的 Tunnels](https://platform.openai.com/settings/organization/tunnels)，確認選對 organization，再點 **Create tunnel**。名稱可用 `Daily Briefing Local`。關聯你要使用的 ChatGPT workspace，建立後複製完整的 **Tunnel ID**。建立 Tunnel 需要 `Tunnels Read + Manage`。 [OpenAI Secure MCP Tunnel 指南](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
2. 在同一 organization 的 [API keys](https://platform.openai.com/settings/organization/api-keys) 建立一把 **Restricted** Runtime key，授予 `Tunnels Read + Use`。已有對應的 Tunnel 和 Runtime key 時可沿用。 [OpenAI Tunnel 權限說明](https://github.com/openai/tunnel-client/blob/v0.0.22/docs/permissions.md#creating-keys)
3. 把 Runtime key 存到專案資料夾外的純文字檔 `runtime.key`，檔案只放金鑰本身，並限制為自己可讀（Linux／macOS／WSL 建議目錄 `700`、檔案 `600`）。

### Docker Compose 版接上 Tunnel

在既有的 `.env.docker` 新增下面兩項，換成自己的 Tunnel ID 與金鑰檔**絕對路徑**（Windows 例如 `C:/Users/你的帳號/.config/tunnel-client/runtime.key`，Linux／WSL 例如 `/home/你的帳號/.config/tunnel-client/runtime.key`）：

```dotenv
LOCAL_TUNNEL_ID=replace-with-your-tunnel-id
LOCAL_TUNNEL_RUNTIME_KEY_FILE=/absolute/path/to/runtime.key
```

以包含 [compose.tunnel.yaml](../compose.tunnel.yaml) 的指令同時啟動 Daily Briefing 與 Tunnel（若有舊的主機端 `tunnel-client` 使用同一個 Tunnel ID，請先停止）： [OpenAI tunnel-client Docker 指南](https://github.com/openai/tunnel-client/blob/v0.0.22/docs/deployment/docker.md)

```bash
docker compose --env-file .env.docker -f compose.local.yaml -f compose.tunnel.yaml up -d --build --wait
```

### 本機開發版接上 Tunnel

從 [OpenAI Platform 的 Tunnels](https://platform.openai.com/settings/organization/tunnels) 下載對應平台的 `tunnel-client` 並確認 `tunnel-client --version` 可用。 [OpenAI tunnel-client 安裝指引](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels#set-up-tunnel-client)

建立 profile（若 `MCP_PORT` 有調整請同步修改 URL）：

```bash
tunnel-client init \
  --sample sample_mcp_remote_no_auth \
  --profile daily-briefing-local \
  --tunnel-id 'replace-with-your-tunnel-id' \
  --control-plane-api-key-ref "file:$HOME/.config/tunnel-client/runtime.key" \
  --mcp-server-url http://127.0.0.1:8787/mcp
```

在專案 `.env` 加入 `DAILY_BRIEFING_TUNNEL_PROFILE=daily-briefing-local`，之後執行 `npm run local:start` 即會一併啟動 Tunnel 並等待就緒（最多 30 秒）。若執行檔不在 `PATH` 或 `~/.local/bin/tunnel-client`，可在 `.env` 設定 `DAILY_BRIEFING_TUNNEL_CLIENT`；健康檢查預設埠 `8080` 被占用時，可改設 `DAILY_BRIEFING_TUNNEL_HEALTH_PORT`。

## 連接 ChatGPT 並啟用排程（選用）

保持 Daily Briefing 與 Tunnel 運作，先到網站 **執行狀態**（`/status`）確認顯示 **Secure MCP Tunnel 已就緒**，再於 ChatGPT 完成設定：

1. 在 [ChatGPT 外掛程式](https://chatgpt.com/plugins) 點 **新增 → 新增自訂 MCP 伺服器**，名稱填 `Daily Briefing Local`，連線選 **通道** 並選取你的 Tunnel，身分驗證選 **無需身分驗證**（Tunnel 本身仍受 Runtime key 保護）。 [OpenAI 的 ChatGPT 連接步驟](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels#connect-from-chatgpt)
2. 在新對話中請它呼叫 `check_briefing_service` 確認回傳 `"ready": true` 與 `"database": "ok"`。
3. 前往網站 **本機設定**（`/settings`）填入關鍵字、收錄上限與期望時間並儲存，點擊 **複製指令**，貼到 ChatGPT **已排程** 的「每日興趣摘要」任務中即可。 [ChatGPT 排程說明](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

## 升級、備份與完全重置

### 升級到最新版本

- **本機開發版（`npm run local:start`）**：先按 `Ctrl+C` 停止服務，執行 `git pull && npm ci`，再重新執行 `npm run local:start`（會自動套用新增的 SQL migrations）。
- **純 Docker Compose**：執行 `git pull`，再重跑 `docker compose --env-file .env.docker -f compose.local.yaml up -d --build --wait`（`migrate` 容器會自動套用新 migration）。
- **Windows 桌面版**：重新建置或執行新版安裝檔，啟動時會自動套用資料庫 migration；詳見 [Windows 桌面應用程式指南](desktop-app.md)。
- **同步 MCP 工具定義**：若更新包含新增或異動 MCP 工具，重啟服務後記得於 Antigravity（或 ChatGPT 外掛）重新整理 MCP 連線。

### 資料庫備份與還原

> **切勿將 `.sql` 備份檔提交至 Git**；建議存於專案目錄外。
>
> **Windows PowerShell 5.1 注意**：請勿使用 `docker compose exec ... pg_dump > backup.sql` 或 `<` 重導向，因為 Windows PowerShell 5.1 的 `>` 會以系統編碼／UTF-16LE（含 BOM）轉存而毀損中文與 SQL，且不支援 `<`。請改用下方 `pg_dump -f /tmp/...` ＋ `docker compose cp` 安全寫法。

#### 開發版與桌面版（資料庫 `daily_briefing_dev`，專案 `daily-briefing`）

macOS / Linux / WSL（bash）：

```bash
# 備份（於容器內產出 UTF-8 SQL 後複製到本機）
docker compose -f compose.yaml -p daily-briefing exec -T postgres \
  pg_dump -U daily_briefing -d daily_briefing_dev --clean --if-exists -f /tmp/backup-dev.sql
docker compose -f compose.yaml -p daily-briefing cp postgres:/tmp/backup-dev.sql ./backup-dev.sql
docker compose -f compose.yaml -p daily-briefing exec -T postgres rm -f /tmp/backup-dev.sql

# 還原（先停止 API 與 MCP，僅保留 postgres 運作）
docker compose -f compose.yaml -p daily-briefing cp ./backup-dev.sql postgres:/tmp/backup-dev.sql
docker compose -f compose.yaml -p daily-briefing exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U daily_briefing -d daily_briefing_dev -f /tmp/backup-dev.sql
docker compose -f compose.yaml -p daily-briefing exec -T postgres rm -f /tmp/backup-dev.sql
```

Windows PowerShell（UTF-8 安全版）：

```powershell
# 備份
docker compose -f compose.yaml -p daily-briefing exec -T postgres `
  pg_dump -U daily_briefing -d daily_briefing_dev --clean --if-exists -f /tmp/backup-dev.sql
docker compose -f compose.yaml -p daily-briefing cp postgres:/tmp/backup-dev.sql .\backup-dev.sql
docker compose -f compose.yaml -p daily-briefing exec -T postgres rm -f /tmp/backup-dev.sql

# 還原（先停止 API 與 MCP，僅保留 postgres 運作）
docker compose -f compose.yaml -p daily-briefing cp .\backup-dev.sql postgres:/tmp/backup-dev.sql
docker compose -f compose.yaml -p daily-briefing exec -T postgres `
  psql -v ON_ERROR_STOP=1 -U daily_briefing -d daily_briefing_dev -f /tmp/backup-dev.sql
docker compose -f compose.yaml -p daily-briefing exec -T postgres rm -f /tmp/backup-dev.sql
```

#### 純 Docker Compose 版（資料庫 `daily_briefing_local`）

macOS / Linux / WSL（bash）：

```bash
# 備份
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres \
  pg_dump -U daily_briefing -d daily_briefing_local --clean --if-exists -f /tmp/backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml cp postgres:/tmp/backup-local.sql ./backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres rm -f /tmp/backup-local.sql

# 還原
docker compose --env-file .env.docker -f compose.local.yaml cp ./backup-local.sql postgres:/tmp/backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U daily_briefing -d daily_briefing_local -f /tmp/backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres rm -f /tmp/backup-local.sql
```

Windows PowerShell（UTF-8 安全版）：

```powershell
# 備份
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres `
  pg_dump -U daily_briefing -d daily_briefing_local --clean --if-exists -f /tmp/backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml cp postgres:/tmp/backup-local.sql .\backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres rm -f /tmp/backup-local.sql

# 還原
docker compose --env-file .env.docker -f compose.local.yaml cp .\backup-local.sql postgres:/tmp/backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres `
  psql -v ON_ERROR_STOP=1 -U daily_briefing -d daily_briefing_local -f /tmp/backup-local.sql
docker compose --env-file .env.docker -f compose.local.yaml exec -T postgres rm -f /tmp/backup-local.sql
```

### 完全重置資料庫（不可逆）

> **警告**：加上 `-v` 會永久刪除對應的 PostgreSQL 資料卷，包含所有已發布簡報、收藏、閱讀筆記、問答與設定，**無法復原**。執行前請先完成備份。

```bash
# 重置開發版／桌面版資料庫（daily_briefing_dev）
docker compose -f compose.yaml -p daily-briefing down -v

# 重置純 Docker Compose 資料庫（daily_briefing_local）
docker compose --env-file .env.docker -f compose.local.yaml down -v
```

## 常見問題

| 遇到的情況 | 可以先確認什麼 |
| --- | --- |
| 網站連不上 | 確認 Docker 正在運作，並開啟對應模式的網址：桌面版 `3000`、開發版 `5173`、純 Docker Compose `5174`。 |
| Compose 顯示 `migrate` 為 `Exited (0)` | 代表 migration 已正常完成；此容器為一次性遷移任務。 |
| 排程一直顯示 `no_keywords` | 全新資料庫的關鍵字預設為空，請先到 `/settings` 填入至少一個關鍵字並儲存。 |
| 閱讀器無法翻譯或問答 | 確認非純 Docker Compose 模式，且本機（或 WSL）已安裝並登入 `agy`（執行 `agy --version` 與 `agy models` 驗證）。 |
| 語音朗讀首次等待較久或失敗 | 首次朗讀需聯網自 Hugging Face 下載 `onnx-community/Kokoro-82M-v1.0-ONNX` 模型權重並快取；無 WebGPU 時會自動降級至單執行緒瀏覽器 WASM，合成速度會比 WebGPU 慢。 |
| 開發版與桌面版切換時資料庫密碼失敗 | 兩者共用 `daily_briefing_dev` 資料卷；請依 [Windows 桌面應用程式指南](desktop-app.md) 同步專案 `.env` 與 `%APPDATA%\DailyBriefing\.env` 的密碼。 |
| Tunnel 未就緒或 ChatGPT 無法呼叫 | 先確認是否使用 ChatGPT 雲端排程（Antigravity 本機直連不需要 Tunnel）。於 `/status` 重新整理檢查，或執行 `tunnel-client doctor --profile daily-briefing-local --explain` 診斷。 |

想了解整體系統架構與資料流，請看 [運作流程圖](architecture/daily-briefing-flow.md)。[README](../README.md) 列有各項指令速查與文件導覽。
