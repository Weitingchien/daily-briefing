// 引入標準函式庫：子行程管理、網路埠偵測、執行緒休眠、時間與同步互斥鎖
use std::env;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

// Windows 隱藏黑視窗旗標
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

use serde::Serialize;

use crate::config::{self, DesktopConfig};
use crate::docker;
use crate::job_object::ChildProcessGuard;

// 等待 API 或 MCP 服務回應健康檢查的最長秒數
const SERVICE_READY_TIMEOUT_SECS: u64 = 30;
// 健康檢查單次 HTTP 請求逾時毫秒數
const HEALTH_HTTP_TIMEOUT_MS: u64 = 1_500;

/// 提供給啟動畫面（splash/index.html）與系統匣顯示的即時啟動狀態快照
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupSnapshot {
    // 階段代碼："starting" | "ready" | "error"
    pub phase: String,
    // 顯示在畫面上的繁體中文主要進度訊息
    pub step_message: String,
    // 補充說明或錯誤細節（絕不包含密碼與 Token）
    pub detail: String,
    // 就緒後主視窗要切換前往的本機網址（例如 http://127.0.0.1:3000/）
    pub web_url: Option<String>,
    // 本機 MCP 伺服器網址（例如 http://127.0.0.1:8787/mcp）
    pub mcp_url: Option<String>,
}

impl Default for StartupSnapshot {
    fn default() -> Self {
        Self {
            phase: "starting".into(),
            step_message: "正在初始化本機環境…".into(),
            detail: "準備檢查 Docker Desktop、資料庫與 MCP 服務。".into(),
            web_url: None,
            mcp_url: None,
        }
    }
}

/// 背景服務管理器：集中保管正在執行的 API／MCP 子行程與啟動進度狀態
pub struct ServiceRuntime {
    // 給啟動畫面與系統匣讀取的即時狀態快照
    status: Mutex<StartupSnapshot>,
    // 受管控的背景子行程集合（API + MCP + Windows Job Object）
    managed: Mutex<ManagedProcesses>,
    // 防止同時觸發兩次啟動流程的鎖旗標
    starting_lock: Mutex<()>,
}

/// 實際持有的子行程控制碼（獨立放在互斥鎖內確保安全關機）
#[derive(Default)]
struct ManagedProcesses {
    api_child: Option<Child>,
    mcp_child: Option<Child>,
    job_guard: Option<ChildProcessGuard>,
    active_web_url: Option<String>,
}

impl ServiceRuntime {
    /// 建立新的背景服務管理器實例
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            status: Mutex::new(StartupSnapshot::default()),
            managed: Mutex::new(ManagedProcesses::default()),
            starting_lock: Mutex::new(()),
        })
    }

    /// 讀取目前的啟動進度快照（供 Tauri IPC 與系統匣選單呼叫）
    pub fn snapshot(&self) -> StartupSnapshot {
        self.status
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    /// 取得目前正在服務的本機網址（預設 `http://127.0.0.1:3000/`）
    pub fn web_url_or_default(&self) -> String {
        if let Ok(guard) = self.managed.lock()
            && let Some(url) = &guard.active_web_url
        {
            return url.clone();
        }
        format!("http://127.0.0.1:{}/", config::DEFAULT_API_PORT)
    }

    /// 更新進度快照並同步觸發外部回呼（用來即時刷新系統匣狀態列文字）
    fn set_status<F>(&self, next: StartupSnapshot, on_status_change: &F)
    where
        F: Fn(&StartupSnapshot),
    {
        if let Ok(mut guard) = self.status.lock() {
            *guard = next.clone();
        }
        on_status_change(&next);
    }

    /// 完整啟動流程：載入設定 -> 確認 Docker -> 啟動 Postgres -> 遷移 -> 啟動 API 與 MCP
    pub fn start_or_restart<F>(&self, resource_dir: Option<&Path>, on_status_change: F)
    where
        F: Fn(&StartupSnapshot),
    {
        // 序列化啟動流程，避免快速重複點擊重試按鈕造成競爭
        let Ok(_serial_guard) = self.starting_lock.lock() else {
            return;
        };

        // 先安全停止既有子行程，確保重新啟動時連接埠乾淨釋放
        self.stop_all();

        let update_progress = |message: &str, detail: &str| {
            self.set_status(
                StartupSnapshot {
                    phase: "starting".into(),
                    step_message: message.into(),
                    detail: detail.into(),
                    web_url: None,
                    mcp_url: None,
                },
                &on_status_change,
            );
        };

        // 執行實際啟動步驟；若任一環節失敗則進入 error 狀態並停止半成品子行程
        match self.run_startup_sequence(resource_dir, &update_progress) {
            Ok(cfg) => {
                let web_url = format!("{}/", cfg.web_url());
                if let Ok(mut guard) = self.managed.lock() {
                    guard.active_web_url = Some(web_url.clone());
                }
                self.set_status(
                    StartupSnapshot {
                        phase: "ready".into(),
                        step_message: "所有本機服務已就緒".into(),
                        detail: format!("Web/API：{web_url}  •  MCP：{}", cfg.mcp_url()),
                        web_url: Some(web_url),
                        mcp_url: Some(cfg.mcp_url()),
                    },
                    &on_status_change,
                );
            }
            Err(err) => {
                // 啟動失敗時立即回收已拉起的部分子行程
                self.stop_all();
                self.set_status(
                    StartupSnapshot {
                        phase: "error".into(),
                        step_message: "無法啟動 Daily Briefing 背景服務".into(),
                        detail: err,
                        web_url: None,
                        mcp_url: None,
                    },
                    &on_status_change,
                );
            }
        }
    }

    /// 依序執行所有啟動階段，每一步皆回報清楚的繁體中文狀態
    fn run_startup_sequence<F>(
        &self,
        resource_dir: Option<&Path>,
        on_progress: &F,
    ) -> Result<DesktopConfig, String>
    where
        F: Fn(&str, &str),
    {
        // 階段 1：載入打包資源路徑、可攜式 Node 24 與 `.env` 憑證
        on_progress("正在讀取本機設定與憑證…", "若為首次在新電腦安裝，會自動產生安全隨機密碼。");
        let cfg = config::load_desktop_config(resource_dir)?;

        // 階段 2：確認 Docker Desktop 已啟動（未啟動時自動喚醒並等待就緒）
        docker::ensure_docker_running(|msg, detail| on_progress(msg, detail))?;

        // 階段 3：透過 docker compose 啟動 PostgreSQL 18 容器並等待健康檢查通過
        on_progress("正在啟動 PostgreSQL 資料庫容器…", "首次下載映像檔可能需要數十秒。");
        start_postgres_container(&cfg)?;

        // 階段 4：以可攜式 Node 24 執行資料庫 SQL Migrations
        on_progress("正在確認資料庫結構（Migrations）…", "確保所有資料表為最新版本。");
        run_database_migrations(&cfg)?;

        // 階段 5：確認 API 與 MCP 連接埠未被其他 Daily Briefing 實例或其他本機程式占用
        let api_health_url = format!("{}/api/health", cfg.web_url());
        if check_api_health(&api_health_url) {
            return Err(format!(
                "偵測到連接埠 {} 已有另一個 Daily Briefing 服務正在執行（例如終端機中的 npm run local:start）。請先停止該服務後再點「重新檢查並啟動」。",
                cfg.api_port
            ));
        }
        if !is_loopback_port_available(cfg.api_port) {
            return Err(format!(
                "連接埠 {} 已被本機其他程式占用，請關閉該程式或於 {} 修改 API_PORT 後再重試。",
                cfg.api_port,
                cfg.env_file.display()
            ));
        }
        if check_mcp_health(&cfg.mcp_url()) {
            return Err(format!(
                "偵測到 MCP 連接埠 {} 已有另一個 Daily Briefing MCP 服務正在執行（例如終端機中的 npm run local:start）。請先停止該服務後再點「重新檢查並啟動」。",
                cfg.mcp_port
            ));
        }
        if !is_loopback_port_available(cfg.mcp_port) {
            return Err(format!(
                "連接埠 {} 已被本機其他程式占用，請關閉該程式或於 {} 修改 MCP_PORT 後再重試。",
                cfg.mcp_port,
                cfg.env_file.display()
            ));
        }

        // 建立 Windows Job Object，確保往後啟動的 API 與 MCP 子行程隨主程式生命週期回收
        let job_guard = ChildProcessGuard::new();

        // 階段 6：啟動本機 API + 靜態前端伺服器（127.0.0.1:3000）
        on_progress("正在啟動 Daily Briefing API 與桌面介面…", &cfg.web_url());
        let api_child = spawn_api_server(&cfg)?;
        if let Some(guard) = &job_guard {
            guard.assign(&api_child);
        }

        // 先將 API 子行程與 Job Object 存入控管狀態，確保後面若失敗也能正確回收
        if let Ok(mut guard) = self.managed.lock() {
            guard.job_guard = job_guard;
            guard.api_child = Some(api_child);
        }

        wait_until_ready(
            || check_api_health(&api_health_url),
            || poll_child_exit(&self.managed, true),
            Duration::from_secs(SERVICE_READY_TIMEOUT_SECS),
            "本機 API 伺服器",
            "本機 API 伺服器啟動逾時，請檢查資料庫密碼與設定檔是否一致。",
            &cfg.env_file,
        )?;

        // 階段 7：啟動本機 MCP 伺服器（127.0.0.1:8787/mcp，供 Antigravity 每日排程連線）
        on_progress("正在啟動本機 MCP 伺服器…", &cfg.mcp_url());
        let mcp_child = spawn_mcp_server(&cfg)?;
        if let Ok(mut guard) = self.managed.lock() {
            if let Some(job) = &guard.job_guard {
                job.assign(&mcp_child);
            }
            guard.mcp_child = Some(mcp_child);
        }

        wait_until_ready(
            || check_mcp_health(&cfg.mcp_url()),
            || poll_child_exit(&self.managed, false),
            Duration::from_secs(SERVICE_READY_TIMEOUT_SECS),
            "本機 MCP 伺服器",
            "本機 MCP 伺服器啟動逾時，請重新啟動背景服務。",
            &cfg.env_file,
        )?;

        Ok(cfg)
    }

    /// 優雅停止所有受控管的 Node 背景子行程（保留 PostgreSQL 容器，與 local:start 行為一致）
    pub fn stop_all(&self) {
        if let Ok(mut guard) = self.managed.lock() {
            terminate_child(&mut guard.mcp_child);
            terminate_child(&mut guard.api_child);
            // 釋放 Job Object，由作業系統補刀清理任何殘餘背景程序
            guard.job_guard = None;
        }
    }
}

/// 呼叫 `docker compose up -d --wait postgres` 啟動資料庫容器
fn start_postgres_container(cfg: &DesktopConfig) -> Result<(), String> {
    let mut cmd = Command::new("docker");
    cmd.args([
        "compose",
        "-f",
        &cfg.compose_file.to_string_lossy(),
        "-p",
        "daily-briefing",
        "up",
        "-d",
        "--wait",
        "--wait-timeout",
        "90",
        "postgres",
    ])
    // 僅傳入 PostgreSQL 啟動所需的密碼，不外洩其他金鑰
    .env("POSTGRES_PASSWORD", &cfg.postgres_password)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|err| format!("無法執行 docker compose 啟動資料庫：{err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let hint = summarize_stderr(&stderr);
        return Err(format!("啟動 PostgreSQL 容器失敗：{hint}"));
    }
    Ok(())
}

/// 執行打包後的 `migrate.mjs` 完成資料庫結構遷移
fn run_database_migrations(cfg: &DesktopConfig) -> Result<(), String> {
    let migrate_script = cfg.server_dir.join("migrate.mjs");
    let mut cmd = Command::new(&cfg.node_binary);
    cmd.arg(&migrate_script)
        .env("DATABASE_URL", &cfg.database_url)
        .env("MIGRATIONS_DIR", &cfg.migrations_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|err| format!("無法執行資料庫遷移腳本（{}）：{err}", cfg.node_binary.display()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let hint = summarize_stderr(&stderr);
        return Err(format!(
            "資料庫遷移失敗（若你的本機已有舊資料庫，請確認 {} 中的密碼與既有容器一致）：{hint}",
            cfg.env_file.display()
        ));
    }
    Ok(())
}

/// 在背景啟動打包後的 `api.mjs`（同時提供 `/api/*` 與編譯好的 React 靜態前端）
fn spawn_api_server(cfg: &DesktopConfig) -> Result<Child, String> {
    let api_script = cfg.server_dir.join("api.mjs");
    let mut cmd = Command::new(&cfg.node_binary);
    cmd.arg(&api_script)
        .env("API_HOST", "127.0.0.1")
        .env("API_PORT", cfg.api_port.to_string())
        .env("DATABASE_URL", &cfg.database_url)
        .env("BRIEFING_INGEST_TOKEN", &cfg.ingest_token)
        .env("STATIC_DIST_DIR", &cfg.dist_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    for (key, value) in &cfg.api_optional_env {
        if config::should_apply_dotenv_optional_var(env::var_os(key).as_deref()) {
            cmd.env(key, value);
        }
    }

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.spawn()
        .map_err(|err| format!("無法啟動本機 API 伺服器：{err}"))
}

/// 在背景啟動打包後的 `mcp.mjs`（監聽 `127.0.0.1:8787/mcp` 供排程呼叫）
fn spawn_mcp_server(cfg: &DesktopConfig) -> Result<Child, String> {
    let mcp_script = cfg.server_dir.join("mcp.mjs");
    let mut cmd = Command::new(&cfg.node_binary);
    cmd.arg(&mcp_script)
        .env("API_PORT", cfg.api_port.to_string())
        .env("MCP_PORT", cfg.mcp_port.to_string())
        .env("BRIEFING_INGEST_TOKEN", &cfg.ingest_token)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    for (key, value) in &cfg.mcp_optional_env {
        if config::should_apply_dotenv_optional_var(env::var_os(key).as_deref()) {
            cmd.env(key, value);
        }
    }

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.spawn()
        .map_err(|err| format!("無法啟動本機 MCP 伺服器：{err}"))
}

/// 雙重偵測 `127.0.0.1:<port>` 是否空閒：
/// 1) 先透過 `TcpStream::connect_timeout`（200ms）攔截已監聽 `0.0.0.0:<port>` 或 `127.0.0.1:<port>` 的程式
/// 2) 再以 `TcpListener::bind` 檢查是否可實際綁定
pub fn is_loopback_port_available(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
        return false;
    }
    TcpListener::bind(addr).is_ok()
}

/// 非阻塞檢查受控子行程是否已提早退出
fn poll_child_exit(managed: &Mutex<ManagedProcesses>, is_api: bool) -> Option<ExitStatus> {
    let mut guard = managed.lock().ok()?;
    let child = if is_api {
        guard.api_child.as_mut()?
    } else {
        guard.mcp_child.as_mut()?
    };
    child.try_wait().ok().flatten()
}

/// 輪詢本機 API 健康端點：必須回傳 HTTP 200 且 JSON 內 `status == "ok"` 與 `database == "ok"`
pub fn check_api_health(url: &str) -> bool {
    let Ok(response) = ureq::get(url)
        .timeout(Duration::from_millis(HEALTH_HTTP_TIMEOUT_MS))
        .call()
    else {
        return false;
    };
    if response.status() != 200 {
        return false;
    }
    let Ok(raw_body) = response.into_string() else {
        return false;
    };
    let Ok(body) = serde_json::from_str::<serde_json::Value>(&raw_body) else {
        return false;
    };
    body.get("status").and_then(serde_json::Value::as_str) == Some("ok")
        && body.get("database").and_then(serde_json::Value::as_str) == Some("ok")
}

/// 輪詢本機 MCP 端點：比照 local-start.ts，GET `/mcp` 回傳 HTTP 405 且 Allow 含 POST 代表就緒
pub fn check_mcp_health(url: &str) -> bool {
    match ureq::get(url)
        .timeout(Duration::from_millis(HEALTH_HTTP_TIMEOUT_MS))
        .call()
    {
        Err(ureq::Error::Status(405, response)) => response
            .header("allow")
            .is_some_and(|allow| allow.contains("POST")),
        _ => false,
    }
}

/// 通用輪詢等待函式：每 300ms 檢查一次健康狀態；若子行程提早退出則立刻中止等待並回報退出碼
fn wait_until_ready<F, C>(
    check: F,
    mut check_child_exited: C,
    timeout: Duration,
    service_label: &str,
    timeout_message: &str,
    env_file: &Path,
) -> Result<(), String>
where
    F: Fn() -> bool,
    C: FnMut() -> Option<ExitStatus>,
{
    let started = Instant::now();
    while started.elapsed() < timeout {
        if check() {
            return Ok(());
        }
        if let Some(status) = check_child_exited() {
            let code_text = status
                .code()
                .map(|c| c.to_string())
                .unwrap_or_else(|| "未知".to_string());
            return Err(format!(
                "{service_label}在就緒前異常結束（退出碼：{code_text}）。請檢查 {} 中的資料庫密碼與設定，或確認連接埠未被其他程式占用。",
                env_file.display()
            ));
        }
        thread::sleep(Duration::from_millis(300));
    }
    Err(timeout_message.to_string())
}

/// 安全終止單一子行程並等待其退出以釋放系統資源
fn terminate_child(slot: &mut Option<Child>) {
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// 截取錯誤輸出最後幾行作為提示（限制長度並避免輸出過長雜訊）
fn summarize_stderr(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let tail = lines
        .iter()
        .rev()
        .take(3)
        .rev()
        .copied()
        .collect::<Vec<_>>()
        .join(" | ");
    if tail.is_empty() {
        "指令回傳非零狀態碼。".into()
    } else {
        tail.chars().take(240).collect()
    }
}

// ========================= 單元測試 =========================
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};

    // 測試輔助函式：完整讀完 HTTP 請求標頭再回寫，避免 Windows 提前關閉連線觸發 TCP RST
    fn drain_request_headers(stream: &TcpStream) {
        let mut reader = BufReader::new(stream.try_clone().expect("應可複製測試串流"));
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                break;
            }
        }
    }

    #[test]
    fn verifies_api_and_mcp_health_probes_against_local_mock_sockets() {
        // 測試 API 健康檢查：回傳 status=ok & database=ok
        let api_listener = TcpListener::bind("127.0.0.1:0").expect("應可綁定測試埠");
        let api_addr = api_listener.local_addr().expect("應可取得位址");
        let api_thread = thread::spawn(move || {
            let (mut stream, _) = api_listener.accept().expect("應收到 API 健康請求");
            drain_request_headers(&stream);
            let body = r#"{"status":"ok","database":"ok"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(resp.as_bytes()).expect("應可寫回 200");
            stream.flush().expect("應可刷出回應");
        });
        assert!(check_api_health(&format!("http://{api_addr}/api/health")));
        api_thread.join().expect("API 模擬執行緒應結束");

        // 測試 MCP 健康檢查：回傳 HTTP 405 且標頭包含 Allow: POST
        let mcp_listener = TcpListener::bind("127.0.0.1:0").expect("應可綁定測試埠");
        let mcp_addr = mcp_listener.local_addr().expect("應可取得位址");
        let mcp_thread = thread::spawn(move || {
            let (mut stream, _) = mcp_listener.accept().expect("應收到 MCP 健康請求");
            drain_request_headers(&stream);
            let resp = "HTTP/1.1 405 Method Not Allowed\r\nAllow: POST\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
            stream.write_all(resp.as_bytes()).expect("應可寫回 405");
            stream.flush().expect("應可刷出回應");
        });
        assert!(check_mcp_health(&format!("http://{mcp_addr}/mcp")));
        mcp_thread.join().expect("MCP 模擬執行緒應結束");
    }

    #[test]
    fn detects_loopback_and_wildcard_port_occupancy_and_free_ports() {
        // 0.0.0.0 監聽器應被 connect_timeout 偵測為不可用
        let wildcard_listener = TcpListener::bind("0.0.0.0:0").expect("應可綁定 0.0.0.0 測試埠");
        let wildcard_port = wildcard_listener.local_addr().expect("應可取得位址").port();
        assert!(!is_loopback_port_available(wildcard_port));
        drop(wildcard_listener);

        // 127.0.0.1 非 Daily Briefing 監聽器應判定為不可用
        let loopback_listener = TcpListener::bind("127.0.0.1:0").expect("應可綁定 127.0.0.1 測試埠");
        let loopback_port = loopback_listener.local_addr().expect("應可取得位址").port();
        assert!(!is_loopback_port_available(loopback_port));

        // 釋放後應判定為可用
        drop(loopback_listener);
        assert!(is_loopback_port_available(loopback_port));
    }

    #[test]
    fn aborts_wait_immediately_when_child_process_exits_early() {
        let mut child = if cfg!(windows) {
            let mut cmd = Command::new("cmd");
            cmd.args(["/C", "exit", "7"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            cmd.spawn().expect("應可啟動提早退出的 Windows 測試子行程")
        } else {
            Command::new("sh")
                .args(["-c", "exit 7"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("應可啟動提早退出的測試子行程")
        };

        let started = Instant::now();
        let result = wait_until_ready(
            || false,
            || child.try_wait().ok().flatten(),
            Duration::from_secs(10),
            "本機 API 伺服器",
            "啟動逾時",
            Path::new("C:\\Users\\demo\\AppData\\Roaming\\DailyBriefing\\.env"),
        );

        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_secs(2),
            "子行程早退應於 2 秒內立即中止等待，實際耗時：{elapsed:?}"
        );
        let err = result.expect_err("提早退出的子行程應回傳錯誤");
        assert!(err.contains("退出碼：7"), "錯誤訊息應包含退出碼：{err}");
    }
}
