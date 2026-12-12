# Daily Briefing 啟用指南

第一次設定完成後，每次只需一條指令就能啟動網站、資料庫和已設定的 Tunnel。若要讓 ChatGPT 每天將摘要寫進這台電腦，還需在 ChatGPT 建立或更新排程。

| 你想做什麼 | 從哪裡開始 |
| --- | --- |
| 在新電腦使用 Daily Briefing | [Docker Compose 一鍵啟動](#docker-compose-一鍵啟動) |
| 讓 ChatGPT 把摘要寫入本機 | [建立 Secure MCP Tunnel](#建立-secure-mcp-tunnel) |
| 沿用已有的 WSL 開發資料庫 | [WSL 一鍵啟動](#wsl-一鍵啟動) |

## Docker Compose 一鍵啟動

### 第一次設定

1. 安裝並啟動 Docker。Windows 和 macOS 可使用 Docker Desktop，Linux 可使用 Docker Engine 與 Compose。若要在 WSL 下操作，先在 Docker Desktop 啟用該發行版的 WSL integration。執行 `docker version` 時，應看得到 Client 和 Server 資訊。 [Docker 安裝指南](https://docs.docker.com/get-docker/)
2. 下載或解壓 Daily Briefing 專案，在終端進入包含 [compose.local.yaml](../compose.local.yaml) 的資料夾。
3. 在這個資料夾建立名為 `.env.local` 的純文字檔。下方兩個值各自換成不同的隨機字串。可用密碼管理器產生 32 個以上的英數字元。Windows 儲存時確認檔名沒有多出 `.txt`。

   ```dotenv
   LOCAL_POSTGRES_PASSWORD=replace-with-a-random-password
   LOCAL_BRIEFING_INGEST_TOKEN=replace-with-a-different-random-string
   ```

### 啟動並打開網站

```bash
docker compose --env-file .env.local -f compose.local.yaml up -d --build --wait
```

第一次會下載基底映像、建置網站並套用資料庫 migration。完成後開啟 [本機網站](http://127.0.0.1:5174/)。瀏覽器可用 [健康檢查](http://127.0.0.1:5174/api/health) 確認 API 和資料庫都回報 `ok`。

第一次看到空的頁面是正常的。這個版本使用獨立的 PostgreSQL 資料庫，先前 WSL 開發版的簡報和設定仍保留在原資料庫。

## 建立 Secure MCP Tunnel

Tunnel 讓 ChatGPT 透過本機的 `tunnel-client` 呼叫 Daily Briefing 的 MCP 工具。摘要寫入本機 PostgreSQL，網站再透過 API 讀取。只想開啟網站時，可以直接使用上一節的指令。

### 在 OpenAI Platform 建立通道和 Runtime key

1. 開啟 [OpenAI Platform 的 Tunnels](https://platform.openai.com/settings/organization/tunnels)，確認選對 organization，再點 **Create tunnel**。名稱可用 `Daily Briefing Local`。關聯你要使用的 ChatGPT workspace，建立後複製完整的 **Tunnel ID**。建立 Tunnel 需要 `Tunnels Read + Manage`。 [OpenAI Secure MCP Tunnel 指南](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
2. 在同一 organization 的 [API keys](https://platform.openai.com/settings/organization/api-keys) 建立一把 **Restricted** Runtime key，授予 `Tunnels Read + Use`。已有對應的 Tunnel 和 Runtime key 時可沿用。 [OpenAI Tunnel 權限說明](https://github.com/openai/tunnel-client/blob/v0.0.22/docs/permissions.md#creating-keys)
3. 把 Runtime key 存到專案資料夾外的純文字檔 `runtime.key`，檔案只放金鑰本身，並限制為自己可讀。在 WSL 或 Linux 可放在家目錄下的 `.config/tunnel-client/`，將目錄權限設為 `700`，檔案權限設為 `600`。

Tunnel ID 用來選擇通道，Runtime key 由 `tunnel-client` 讀取以驗證身分。連接時只在 ChatGPT 的通道欄位使用 Tunnel ID。Runtime key 保存在本機金鑰檔。

### Docker Compose 版接上 Tunnel

在既有的 `.env.local` 新增下面兩項，把值換成你自己的 Tunnel ID 和金鑰檔**絕對路徑**。路徑要符合你執行 Docker Compose 的環境，例如 Windows 用 `C:/Users/你的帳號/.config/tunnel-client/runtime.key`，WSL 用 `/home/你的帳號/.config/tunnel-client/runtime.key`。金鑰檔由 Docker 唯讀掛載。

```dotenv
LOCAL_TUNNEL_ID=replace-with-your-tunnel-id
LOCAL_TUNNEL_RUNTIME_KEY_FILE=/absolute/path/to/runtime.key
```

從這次開始，用下面這條指令同時啟動 Daily Briefing 和 Tunnel。Docker 會下載官方 `tunnel-client` 映像並等候就緒。若有舊的主機端 `tunnel-client` 在用同一個 Tunnel ID，先停止那個程序。 [OpenAI tunnel-client Docker 指南](https://github.com/openai/tunnel-client/blob/v0.0.22/docs/deployment/docker.md)

```bash
docker compose --env-file .env.local -f compose.local.yaml -f compose.tunnel.yaml up -d --build --wait
```

### WSL 開發版接上 Tunnel

先完成 [WSL 一鍵啟動](#wsl-一鍵啟動) 的第一次設定。從 [OpenAI Platform 的 Tunnels](https://platform.openai.com/settings/organization/tunnels) 下載 Linux 版 `tunnel-client`，並依官方指引安裝。在 WSL 執行 `tunnel-client --version` 確認可用。 [OpenAI tunnel-client 安裝指引](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels#set-up-tunnel-client)

如果還沒有 profile，可用下列範例建立。換成自己的 Tunnel ID，並確認金鑰檔位置正確。如果 `MCP_PORT` 有調整，網址也要使用相同的連接埠。

```bash
tunnel-client init \
  --sample sample_mcp_remote_no_auth \
  --profile daily-briefing-local \
  --tunnel-id 'replace-with-your-tunnel-id' \
  --control-plane-api-key-ref "file:$HOME/.config/tunnel-client/runtime.key" \
  --mcp-server-url http://127.0.0.1:8787/mcp
```

在專案的 `.env` 加入 `DAILY_BRIEFING_TUNNEL_PROFILE=daily-briefing-local`。沿用既有 profile 時，填入既有名稱。之後執行 `npm run local:start` 就會一起啟動 Tunnel 並等候就緒，最多 30 秒。

若執行檔未加入 `PATH`，啟動器也會查找 `~/.local/bin/tunnel-client`，或使用 `.env` 裡的 `DAILY_BRIEFING_TUNNEL_CLIENT` 完整路徑。健康檢查預設使用本機 `8080`。若已被占用，可在 `.env` 設定 `DAILY_BRIEFING_TUNNEL_HEALTH_PORT` 為另一個空閒的連接埠。

## 連接 ChatGPT 並驗收

保持 Daily Briefing 與 Tunnel 運作，再到 ChatGPT 完成一次設定。

先到網站的「排程狀態」（`/status`），確認「本機服務」卡片顯示 **Secure MCP Tunnel 已就緒**。如果 WSL 啟動時等候逾時，只要 tunnel-client 程序仍在運作，終端會顯示警告，網站也會繼續運作。按「重新整理」可重新檢查。完成以下步驟後，即可確認 ChatGPT 外掛也能透過 Tunnel 呼叫本機。

1. 在 [ChatGPT 外掛程式](https://chatgpt.com/plugins) 點 **新增 → 新增自訂 MCP 伺服器**。
2. 名稱可填 `Daily Briefing Local`。連線選 **通道**，選取已建立的 Tunnel，或貼上 **Tunnel ID**。本機的 `127.0.0.1` 網址是 `tunnel-client` 的轉送目標。
3. 此專案的本機 MCP 未實作 OAuth，在受信任的通道上選 **無需身分驗證**。這個選項適用於 MCP 這一層，Tunnel 仍使用 Runtime key 連線。確認通道資訊，閱讀提示後再建立並連接外掛。 [OpenAI 的 ChatGPT 連接步驟](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels#connect-from-chatgpt)
4. 開啟新對話並選用剛連接的外掛，輸入下面這段話進行唯讀測試。

   > 請呼叫 Daily Briefing Local 的 `check_briefing_service`，確認本機資料庫可用。只檢查連線。

   回傳 `"database": "ok"` 和 `"ready": true`，表示 ChatGPT 已能經 Tunnel 連到本機服務。

## 啟用每日排程

1. 開啟 Daily Briefing 的 **本機設定**（`/settings`），設定關鍵字、每日收錄上限、期望執行時間和時區後儲存。想收錄頂會正式論文時，在「每日收錄上限」勾選要追蹤的會議，並為每場各填 1 至 10 篇。
2. 到 ChatGPT 的 **已排程** 開啟「每日興趣摘要」。如果是第一次使用，先新增一個名為「每日興趣摘要」的每日排程。
3. 回到 **本機設定** 點 **複製指令**，貼到這個排程的聊天室。確認 ChatGPT 顯示的頻率、時間與時區，並確認此排程可以使用 Daily Briefing 外掛。 [ChatGPT 排程說明](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)
4. 等排程跑完後，在本機網站的 **排程狀態**（`/status`）查看結果，發布成功的簡報會出現在首頁與歷史簡報。若 ChatGPT 要求核准寫入，請在排程聊天室檢查等待中的操作。

排程執行時，請讓電腦保持開機，並維持 Docker、Daily Briefing 和 Tunnel 運作。本機設定頁儲存的是期望的時間，實際觸發時間以 ChatGPT 顯示的排程為準。

已安裝的專案若要啟用頂會收錄，先重啟本機服務，讓一鍵啟動套用 migration。
接著重新整理 ChatGPT 外掛的工具，儲存會議設定並重新複製排程指令。

## WSL 一鍵啟動

此方式適合沿用目前的開發環境。在 WSL 安裝 Node.js 24，啟用 Docker Desktop 的 WSL integration，並在專案目錄執行 `npm ci`。

第一次使用時，從 [.env.example](../.env.example) 建立 `.env`。已經有 `.env` 時沿用原檔。

```bash
test -f .env || cp .env.example .env
```

將 `POSTGRES_PASSWORD` 和 `DATABASE_URL` 裡的示範密碼一起換成同一個本機密碼。資料庫維持 `127.0.0.1:5432` 的 `daily_briefing_dev`，使用者維持 `daily_briefing`。把另一個至少 32 字元的隨機值填入 `BRIEFING_INGEST_TOKEN`。已初始化的資料庫須沿用它目前的密碼。

之後在 WSL 專案目錄用下面這一條指令啟動。

```bash
npm run local:start
```

等終端顯示就緒，開啟 [WSL 版網站](http://127.0.0.1:5173/)。終端需保持開啟。若 `5173` 已被占用，可在 `.env` 設定 `DAILY_BRIEFING_WEB_PORT=55173`，再開啟 <http://127.0.0.1:55173/>。

## 停止服務並保留資料

- **Docker Compose**　使用同一組 `--env-file` 和 `-f` 參數，將指令結尾的 `up -d --build --wait` 改成 `down`。
- **WSL**　在啟動終端按 `Ctrl+C`。若也要停止背景的 PostgreSQL，再執行 `npm run db:down`。

這兩種停止方式都會保留各自的 PostgreSQL 資料卷。

## 常見問題

| 遇到的情況 | 可以先確認什麼 |
| --- | --- |
| 網站連不上 | 確認 Docker 正在運作，並開啟你所選版本的網址。Docker Compose 預設是 `5174`，WSL 預設是 `5173`。 |
| Compose 顯示 `migrate` 為 `Exited (0)` | 代表 migration 已正常完成。這個容器負責一次性的資料庫更新。 |
| ChatGPT 選不到通道 | 確認 Tunnel 已關聯目前的 ChatGPT workspace，並檢查帳號有 `Tunnels Read + Use` 及新增自訂 MCP 外掛的權限。 |
| Tunnel 未就緒或無法連到 Tunnel | 在 `/status` 看「本機服務」並重新整理。若仍無法使用，檢查啟動終端的訊息、Tunnel profile 和健康檢查埠。WSL 可用 `tunnel-client doctor --profile daily-briefing-local --explain` 檢查，名稱改成自己的 profile。 |
| Tunnel 已就緒，ChatGPT 仍無法呼叫工具 | 檢查外掛所選的通道和權限，然後在 ChatGPT 重試唯讀的 `check_briefing_service`。 |
| 網站一直顯示舊摘要 | 到 `/status` 查看最近執行，並在 ChatGPT 的「已排程」確認任務有觸發、外掛可用且寫入沒有等待核准。 |

想了解資料如何從 ChatGPT 到網站，可看 [運作流程圖](architecture/daily-briefing-flow.md)。[README](../README.md) 列有各項指令及開發設定。
