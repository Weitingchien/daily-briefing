# Windows 桌面應用程式指南（Tauri v2）

本文件說明 `Daily Briefing` 位於 [src-tauri](../src-tauri) 的 **Tauri v2（Rust）Windows 桌面應用程式** 架構、打包流程、本機憑證初始化原則與常見排錯方式。

## 設計目標與運作流程

桌面版將現有的 React 前端、Node.js 24 API、本機 MCP 伺服器與 PostgreSQL 18 整合進單一原生視窗與 Windows 系統匣（System Tray）：

1. **啟動進度畫面**：開啟程式時先顯示 [src-tauri/splash/index.html](../src-tauri/splash/index.html)，由背景 Rust 執行緒依序啟動服務並回報即時進度。
2. **自動喚醒 Docker Desktop**：若本機 Docker 引擎尚未啟動，自動搜尋常見安裝路徑（`%ProgramFiles%\Docker\Docker\`、`%LOCALAPPDATA%\Programs\DockerDesktop\` 與 `PATH` 鄰近路徑）喚醒 Docker Desktop 並輪詢等待就緒（最長 120 秒）。
3. **啟動資料庫與後端服務**：依序執行 `docker compose up -d --wait postgres` → 以內附可攜式 Node 24 執行 `migrate.mjs` → 啟動 `api.mjs`（同時提供 `/api/*` 與編譯後靜態前端，預設 `http://127.0.0.1:3000`）→ 啟動 `mcp.mjs`（預設 `http://127.0.0.1:8787/mcp`）。
4. **系統匣常駐與優雅關機**：
   - 按視窗右上角 `X` 會隱藏視窗到 Windows 右下角系統匣，背景 API 與 MCP 保持在線（確保每日排程可隨時寫入）。
   - 右鍵系統匣可切換「開機自動背景啟動」（登入時以 `--autostart` 靜音常駐）、在預設瀏覽器開啟、重啟背景服務或「完全退出」。
   - 內建單一實例保護與 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），防止重複開機或異常結束後殘留占用連接埠的子行程。

## `src-tauri/` 模組結構

| 檔案 | 職責 |
| --- | --- |
| [src-tauri/src/main.rs](../src-tauri/src/main.rs) / [src-tauri/src/lib.rs](../src-tauri/src/lib.rs) | 應用程式進入點、單一實例、開機自啟、視窗關閉攔截與最小權限 IPC 指令 |
| [src-tauri/src/config.rs](../src-tauri/src/config.rs) | 資源與可攜式 Node 24 定位、`.env` 解析與首次啟動 CSPRNG 憑證自動初始化 |
| [src-tauri/src/docker.rs](../src-tauri/src/docker.rs) | Docker 引擎檢查、多路徑偵測 `Docker Desktop.exe` 與啟動輪詢 |
| [src-tauri/src/services.rs](../src-tauri/src/services.rs) | PostgreSQL、Migration、API 與 MCP 子行程管理、HTTP 健康探測與優雅關機 |
| [src-tauri/src/job_object.rs](../src-tauri/src/job_object.rs) | Windows Win32 Job Object 封裝，確保主程式離開時回收背景 Node 子行程 |
| [src-tauri/src/tray.rs](../src-tauri/src/tray.rs) | 系統匣圖示、動態服務狀態列與右鍵操作選單 |
| [src-tauri/capabilities/default.json](../src-tauri/capabilities/default.json) | Tauri v2 最小權限白名單設定 |

## 打包流程與 Node 24 Sidecar

建置桌面安裝檔分為兩階段，由 [scripts/build-desktop.ps1](../scripts/build-desktop.ps1) 一鍵串接：

1. **準備資源（[scripts/prepare-desktop.ts](../scripts/prepare-desktop.ts)）**：
   - 確認 `dist/index.html` 已透過 `npm run build` 產生。
   - 以 `esbuild` 將三個後端進入點（[server/index.ts](../server/index.ts)、[server/mcp/index.ts](../server/mcp/index.ts)、[server/scripts/migrate.ts](../server/scripts/migrate.ts)）打包為獨立 `.mjs` 檔放進 `src-tauri/resources/server/`（排除選用的伺服器端原生 `.node` 語音套件；桌面版 WebView2 直接使用瀏覽器端 WebGPU／WASM Kokoro-82M）。
   - 複製 `dist/`、`database/migrations/` 與 [compose.yaml](../compose.yaml) 至 `src-tauri/resources/`。
   - 從 `nodejs.org` 下載指定版本的官方 Windows x64 Node 24 壓縮檔，驗證官方 `SHASUMS256.txt` 的 SHA-256 後抽出 `node.exe` 放至 `src-tauri/binaries/node-x86_64-pc-windows-msvc.exe`（已列入 [.gitignore](../.gitignore)，不進入 Git）。
2. **Tauri v2 封裝（`cargo tauri build`）**：
   - 編譯 Windows Release 執行檔並封裝為 `.exe`（NSIS）與 `.msi` 安裝檔，輸出於 `src-tauri/target/release/bundle/`。

### 建置與 Rust 驗證指令

```powershell
# 1. 安裝 Tauri v2 CLI（首次需要）
cargo install tauri-cli --version "^2" --locked

# 2. 執行 Rust 單元測試與靜態檢查
Set-Location src-tauri
cargo test
cargo clippy --all-targets -- -D warnings

# 3. 回到專案根目錄一鍵建置桌面安裝檔
Set-Location ..
powershell -ExecutionPolicy Bypass -File scripts/build-desktop.ps1
```

若僅調整 Rust 程式碼而前端未變動，可加上 `-SkipFrontendBuild` 跳過前端建置加速重編。

## 本機憑證與資料庫銜接原則

安裝檔與原始碼中**絕不包含任何 `.env`、資料庫密碼或 `BRIEFING_INGEST_TOKEN`**。啟動時設定檔尋找順序如下：

1. 環境變數 `DAILY_BRIEFING_ENV_FILE`（選用覆寫）。
2. 若在開發專案目錄下啟動（同時存在 `compose.yaml` 與 `.env`），直接沿用專案 `.env`。
3. 預設使用 `%APPDATA%\DailyBriefing\.env`：
   - **全新電腦首次啟動**：自動以作業系統密碼學安全亂數（`getrandom`）生成獨立的 32 碼十六進位 `POSTGRES_PASSWORD` 與 64 碼 `BRIEFING_INGEST_TOKEN` 寫入本機設定檔。
   - **既有開發電腦沿用舊資料庫**：安裝完成後，先將既有專案 `.env` 複製到 `%APPDATA%\DailyBriefing\.env`，即可無縫連上原本的 PostgreSQL 資料卷，保留所有已收錄論文、收藏與閱讀筆記。

## Windows 原生與 WSL `agy` 橋接

桌面版後端於 Windows 原生執行，在呼叫論文翻譯與論文問答（PDF）時，[server/research-translate.ts](../server/research-translate.ts) 會依序尋找：

1. 明確指定的 `BRIEFING_TRANSLATE_BIN` 或 Windows `PATH` 中的原生 `agy.exe`／`agy.cmd`。
2. 若本機無 Windows 原生 `agy`，自動偵測 WSL 內的 `agy` 並透過 `wsl.exe --cd /tmp -- <path>` 透明橋接。
3. 若目標電腦完全未安裝 `agy`，翻譯與問答會回傳友善提示，其餘功能（每日簡報、PDF 閱讀與標註、Kokoro-82M 語音朗讀、MCP 排程）皆不受影響。

## 常見排錯

- **提示連接埠 3000 或 8787 已被占用**：請先停止原本在終端機執行的 `npm run local:start`，再於啟動畫面點擊「重新檢查並啟動」。
- **他機首次執行安裝檔出現 Windows SmartScreen 藍色提醒**：未套用商業程式碼簽章憑證的安裝檔皆會出現此提醒，點擊「其他資訊 → 仍要執行」即可正常安裝。
- **資料庫遷移顯示密碼驗證失敗**：通常發生在曾於本機建過舊 PostgreSQL volume、但 `%APPDATA%\DailyBriefing\.env` 產生了不同密碼時；將原 `.env` 複製至 `%APPDATA%\DailyBriefing\.env` 後重啟即可。
