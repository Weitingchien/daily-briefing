# Windows 桌面應用程式指南（Tauri v2）

本文件說明 `Daily Briefing` 位於 [src-tauri](../src-tauri) 的 **Tauri v2（Rust）Windows 桌面應用程式** 架構、打包流程、環境變數白名單與信任邊界、本機憑證初始化原則與常見排錯方式。

## 設計目標與運作流程

桌面版將現有的 React 前端、Node.js 24 API、本機 MCP 伺服器與 PostgreSQL 18 整合進單一原生視窗與 Windows 系統匣（System Tray）：

1. **啟動進度畫面**：開啟程式時先顯示 [src-tauri/splash/index.html](../src-tauri/splash/index.html)，由背景 Rust 執行緒依序啟動服務並回報即時進度。
2. **自動喚醒 Docker Desktop**：若本機 Docker 引擎尚未啟動，自動搜尋常見安裝路徑（`%ProgramFiles%\Docker\Docker\`、`%LOCALAPPDATA%\Programs\DockerDesktop\` 與 `PATH` 鄰近路徑）喚醒 Docker Desktop 並輪詢等待就緒（最長 120 秒）。
3. **連接埠衝突與早退即時偵測**：啟動 API／MCP 前先以健康檢查辨識是否已有另一個 Daily Briefing 服務，再以 `TcpStream::connect_timeout`（200ms）＋ `TcpListener::bind` 雙重偵測 `0.0.0.0` 與 `127.0.0.1` 的連接埠占用，毫秒內回報錯誤；啟動輪詢期間若子行程提早退出，亦會透過 `try_wait()` 立即中止等待並回報退出碼。
4. **啟動資料庫與後端服務**：依序執行 `docker compose up -d --wait postgres` → 以內附可攜式 Node 24 執行 `migrate.mjs` → 啟動 `api.mjs`（同時提供 `/api/*` 與編譯後靜態前端，預設 `http://127.0.0.1:3000`）→ 啟動 `mcp.mjs`（預設 `http://127.0.0.1:8787/mcp`）。
5. **系統匣常駐與優雅關機**：
   - 按視窗右上角 `X` 會隱藏視窗到 Windows 右下角系統匣，背景 API 與 MCP 保持在線（確保每日排程可隨時寫入）。
   - 右鍵系統匣可切換「開機自動背景啟動」（登入時以 `--autostart` 靜音常駐）、在預設瀏覽器開啟、重啟背景服務或「完全退出」。
   - 內建單一實例保護與 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），防止重複開機或異常結束後殘留占用連接埠的子行程。

## `src-tauri/` 模組結構

| 檔案 | 職責 |
| --- | --- |
| [src-tauri/src/main.rs](../src-tauri/src/main.rs) / [src-tauri/src/lib.rs](../src-tauri/src/lib.rs) | 應用程式進入點、單一實例、開機自啟、視窗關閉攔截與最小權限 IPC 指令 |
| [src-tauri/src/config.rs](../src-tauri/src/config.rs) | 資源與可攜式 Node 24 定位、`.env` 解析、白名單與 `BRIEFING_TRANSLATE_BIN` 安全邊界、首次啟動 CSPRNG 憑證自動初始化 |
| [src-tauri/src/docker.rs](../src-tauri/src/docker.rs) | Docker 引擎檢查、多路徑偵測 `Docker Desktop.exe` 與啟動輪詢 |
| [src-tauri/src/services.rs](../src-tauri/src/services.rs) | PostgreSQL、Migration、API 與 MCP 子行程管理、雙重埠號占用偵測、早退即時中止、HTTP 健康探測與優雅關機 |
| [src-tauri/src/job_object.rs](../src-tauri/src/job_object.rs) | Windows Win32 Job Object 封裝，確保主程式離開時回收背景 Node 子行程 |
| [src-tauri/src/tray.rs](../src-tauri/src/tray.rs) | 系統匣圖示、動態服務狀態列與右鍵操作選單 |
| [src-tauri/capabilities/default.json](../src-tauri/capabilities/default.json) | Tauri v2 最小權限白名單設定 |

## 打包流程、建置前提與 Node 24 Sidecar

### 建置前提清單

在 Windows 建置桌面安裝檔前，需先準備下列工具與條件：

1. **Node.js 24**（依 [.nvmrc](../.nvmrc)）並於專案根目錄先執行 `npm ci`（`scripts/build-desktop.ps1` 支援 Windows 原生 `node_modules` 或透過 WSL 安裝的 Linux `node_modules`，但若尚未 `npm ci` 會直接中止提示）。
2. **Rust `>= 1.85.0`**（`src-tauri/Cargo.toml` 使用 `edition = "2024"`；版本不足時請執行 `rustup update stable`）。
3. **Visual Studio C++ Build Tools（MSVC）**（勾選「使用 C++ 的桌面開發」工作負載）。
4. **Microsoft Edge WebView2 Runtime**（Windows 11 內建，Windows 10 請確認已安裝）。
5. **Tauri v2 CLI**：`cargo install tauri-cli --version "^2" --locked`。
6. **首次建置需聯網**：會自 `nodejs.org` 下載並以官方 `SHASUMS256.txt` 驗證可攜式 Node 24 sidecar（版本可由 `DESKTOP_NODE_VERSION` 覆寫，預設 `v24.24.0`），並由 Tauri 取得 NSIS／WiX 封裝工具。

### 兩階段封裝流程

建置桌面安裝檔分為兩階段，由 [scripts/build-desktop.ps1](../scripts/build-desktop.ps1) 一鍵串接：

1. **準備資源（[scripts/prepare-desktop.ts](../scripts/prepare-desktop.ts)）**：
   - 確認 `dist/index.html` 已透過 `npm run build` 產生。
   - 以 `esbuild` 將三個後端進入點（[server/index.ts](../server/index.ts)、[server/mcp/index.ts](../server/mcp/index.ts)、[server/scripts/migrate.ts](../server/scripts/migrate.ts)）打包為獨立 `.mjs` 檔放進 `src-tauri/resources/server/`（刻意排除伺服器端原生 `kokoro-js`／`.node` 語音套件；桌面版 WebView2 透過瀏覽器端 WebGPU `fp32` 優先，無 WebGPU 時自動降級至單執行緒瀏覽器 WASM `q8` 執行 Kokoro-82M 朗讀，直接載入同源 `/assets/ort-wasm-simd-threaded.jsep-*.wasm`，無需 COOP／COEP）。
   - 首次朗讀需聯網自 Hugging Face 下載 `onnx-community/Kokoro-82M-v1.0-ONNX` 模型權重並由瀏覽器快取；單執行緒 WASM 推論速度會較 WebGPU 慢。
   - 複製 `dist/`、`database/migrations/` 與 [compose.yaml](../compose.yaml) 至 `src-tauri/resources/`。
   - 從 `nodejs.org` 下載指定版本的官方 Windows x64 Node 24 壓縮檔，驗證官方 `SHASUMS256.txt` 的 SHA-256 後抽出 `node.exe` 放至 `src-tauri/binaries/node-x86_64-pc-windows-msvc.exe`（已列入 [.gitignore](../.gitignore)，不進入 Git）。
2. **Tauri v2 封裝（`cargo tauri build`）**：
   - 編譯 Windows Release 執行檔並封裝為 `.exe`（NSIS）與 `.msi` 安裝檔，輸出於 `src-tauri/target/release/bundle/`。

### 建置與 Rust 驗證指令

```powershell
# 1. 安裝或更新必要工具（首次需要）
rustup update stable
cargo install tauri-cli --version "^2" --locked

# 2. 確認已使用 Node.js 24 安裝相依套件
npm ci

# 3. 執行 Rust 單元測試與靜態檢查（需先完成一次資源準備）
Set-Location src-tauri
cargo test
cargo clippy --all-targets -- -D warnings

# 4. 回到專案根目錄一鍵建置桌面安裝檔
Set-Location ..
powershell -ExecutionPolicy Bypass -File scripts/build-desktop.ps1
```

若僅調整 Rust 程式碼而前端未變動，可加上 `-SkipFrontendBuild` 跳過前端建置加速重編；若僅需快速驗證編譯不產出安裝檔，可加上 `-DebugBuild`。

## 本機憑證、環境變數白名單與資料庫銜接原則

安裝檔與原始碼中**絕不包含任何 `.env`、資料庫密碼或 `BRIEFING_INGEST_TOKEN`**。啟動時設定檔尋找順序如下：

1. 環境變數 `DAILY_BRIEFING_ENV_FILE`（選用覆寫，視為受信任來源 `ExplicitEnvVar`）。
2. 若在開發專案目錄下啟動（同時存在 `compose.yaml` 與 `.env`），直接沿用專案 `.env`（來源為 `Workspace`）。
3. 預設使用 `%APPDATA%\DailyBriefing\.env`（受信任來源 `AppData`）：
   - **全新電腦首次啟動**：自動以作業系統密碼學安全亂數（`getrandom`）生成獨立的 32 碼十六進位 `POSTGRES_PASSWORD` 與 64 碼 `BRIEFING_INGEST_TOKEN` 寫入本機設定檔。

### 桌面版支援的 `.env` 選用環境變數

桌面版僅轉傳明確白名單內的選用變數；非空的作業系統環境變數優先於 `.env`，但空字串或全空白的作業系統變數不會覆蓋 `.env`：

- **轉傳給 API 子行程**：`BRIEFING_TRANSLATE_MODEL`、`BRIEFING_TRANSLATE_EFFORT`、`BRIEFING_QA_MODEL`、`DAILY_BRIEFING_TUNNEL_PROFILE`、`DAILY_BRIEFING_TUNNEL_HEALTH_PORT`。
  - 注意：設定 `DAILY_BRIEFING_TUNNEL_*` 僅供 `/status` 監測外部啟動的 `tunnel-client` 健康狀態，桌面版**不會**自動拉起 `tunnel-client`。
- **轉傳給 MCP 子行程**：`MCP_ALLOWED_ORIGIN`、`MCP_REQUEST_TIMEOUT_MS`。
- **`BRIEFING_TRANSLATE_BIN`（嚴格安全邊界）**：僅當 `.env` 來自受信任來源（`%APPDATA%\DailyBriefing\.env` 或明確設定 `DAILY_BRIEFING_ENV_FILE`）**且**值不含控制字元、為既有之絕對路徑檔案時才轉傳；為防止不可信專案夾夾帶惡意執行檔，自動偵測的 `Workspace` `.env` 中的 `BRIEFING_TRANSLATE_BIN` 一律忽略。
- **`BRIEFING_TTS_*`**：正式打包版刻意排除伺服器端 `kokoro-js`，因此後端 CPU 語音備援未啟用（`POST /api/.../speech` 回 `503 SPEECH_UNAVAILABLE`），`BRIEFING_TTS_*` 於正式桌面版不生效；桌面版朗讀一律使用瀏覽器 WebGPU 或單執行緒 WASM。

### 開發版與桌面版雙向 `.env` 密碼同步

桌面版與 `npm run local:start` 共用同一個 Docker Compose 專案名（`daily-briefing`）與資料卷（`daily_briefing_pgdata`／`daily_briefing_dev`）。若兩端 `.env` 的 `POSTGRES_PASSWORD` 不一致，較晚啟動的一方會在資料庫遷移階段驗證失敗：

- **先用開發版（`npm run local:start`）→ 後改用桌面版**：將專案根目錄的 `.env` 複製到 `%APPDATA%\DailyBriefing\.env`，即可沿用所有已收錄論文、收藏與閱讀筆記。
- **先裝桌面版 → 後改跑開發版（`npm run local:start`）**：將 `%APPDATA%\DailyBriefing\.env` 複製到專案根目錄的 `.env`（或將專案 `.env` 中的 `POSTGRES_PASSWORD` 與 `DATABASE_URL` 密碼對齊 `%APPDATA%\DailyBriefing\.env`）。
- **尚未累積重要資料、只想重建空庫**：先停止服務，執行 `docker compose -f compose.yaml -p daily-briefing down -v`（不可逆，會清除資料卷），再重新啟動目標版本。

## Windows 原生與 WSL `agy` 橋接

桌面版後端於 Windows 原生執行，在呼叫論文翻譯與論文問答（PDF）時，[server/research-translate.ts](../server/research-translate.ts) 與 [server/research-qa.ts](../server/research-qa.ts) 會依序尋找：

1. 明確指定的 `BRIEFING_TRANSLATE_BIN`（須符合上述信任邊界）或 Windows `PATH` 中的原生 `agy.exe`／`agy.cmd`。
2. 若本機無 Windows 原生 `agy`，自動偵測 WSL 內的 `agy` 並透過 `wsl.exe --cd /tmp -- <path>` 透明橋接；論文問答模型清單也會於本機未設定預設模型時自動讀取 WSL 內的 `$HOME/.gemini/antigravity-cli/settings.json`。
3. 若目標電腦完全未安裝 `agy`，翻譯與問答會回傳友善跨平台提示，其餘功能（每日簡報、PDF 閱讀與標註、Kokoro-82M 瀏覽器 WebGPU／單執行緒 WASM 語音朗讀、MCP 排程）皆不受影響。

## 常見排錯

- **提示連接埠已有另一個 Daily Briefing 服務執行**：請先停止終端機中的 `npm run local:start`（或其他 Daily Briefing 實例），再於啟動畫面點擊「重新檢查並啟動」。
- **提示連接埠 3000 或 8787 已被本機其他程式占用**：桌面版會在毫秒內偵測（包含監聽 `0.0.0.0` 或 `127.0.0.1` 的其他程式）。請關閉占用該連接埠的程式，或在 `%APPDATA%\DailyBriefing\.env` 修改 `API_PORT`／`MCP_PORT`（並同步調整 Antigravity 的 `mcp_config.json`）後重試。
- **提示本機 API／MCP 伺服器在就緒前異常結束（含退出碼）**：通常為 `.env` 密碼與既有 PostgreSQL 資料卷不符、Token 長度不足 32 字元或設定值格式錯誤；請依上方「雙向 `.env` 密碼同步」檢查 `%APPDATA%\DailyBriefing\.env`。
- **他機首次執行安裝檔出現 Windows SmartScreen 藍色提醒**：未套用商業程式碼簽章憑證的安裝檔皆會出現此提醒，點擊「其他資訊 → 仍要執行」即可正常安裝。
- **瀏覽器無法朗讀或顯示 `SPEECH_UNAVAILABLE`**：請確認首次朗讀時可連上 Hugging Face 下載模型權重，且瀏覽器啟用 WebGPU 或 WebAssembly；若需後端 CPU 備援請改用本機開發版 `npm run local:start`。
