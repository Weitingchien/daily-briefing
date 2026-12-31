// 引入標準函式庫：環境變數、檔案讀寫與路徑解析
use std::collections::HashMap;
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

// 預設本機 API 連接埠（與 server/config.ts 保持一致）
pub const DEFAULT_API_PORT: u16 = 3000;
// 預設本機 MCP 連接埠（與 Antigravity ~/.gemini/config/mcp_config.json 保持一致）
pub const DEFAULT_MCP_PORT: u16 = 8787;
// 預設 PostgreSQL 連接埠（與 compose.yaml 保持一致）
pub const DEFAULT_POSTGRES_PORT: u16 = 5432;
// 系統使用者設定資料夾名稱（位於 %APPDATA%\DailyBriefing）
const APP_DATA_FOLDER: &str = "DailyBriefing";
// 預設 Compose 開發與本機資料庫名稱
const DEFAULT_DB_NAME: &str = "daily_briefing_dev";
const DEFAULT_DB_USER: &str = "daily_briefing";

// 桌面版允許自 `.env` 轉傳給本機 API 子行程的選用環境變數白名單。
// 註：正式打包桌面版（scripts/prepare-desktop.ts）排除 `kokoro-js`，
// 語音朗讀改由瀏覽器 WebGPU／單執行緒 WASM 執行，因此不轉傳 `BRIEFING_TTS_*`。
const API_OPTIONAL_ENV_KEYS: &[&str] = &[
    "BRIEFING_TRANSLATE_MODEL",
    "BRIEFING_TRANSLATE_EFFORT",
    "BRIEFING_QA_MODEL",
    "DAILY_BRIEFING_TUNNEL_PROFILE",
    "DAILY_BRIEFING_TUNNEL_HEALTH_PORT",
];

// 桌面版允許自 `.env` 轉傳給本機 MCP 子行程的選用環境變數白名單。
const MCP_OPTIONAL_ENV_KEYS: &[&str] = &["MCP_ALLOWED_ORIGIN", "MCP_REQUEST_TIMEOUT_MS"];

/// 標示 `.env` 檔案的載入來源，用來決定敏感執行檔路徑（`BRIEFING_TRANSLATE_BIN`）的信任邊界
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvFileSource {
    ExplicitEnvVar,
    Workspace,
    AppData,
}

/// 桌面版執行所需的完整本機設定（所有路徑與憑證皆在本機即時載入，不寫死於安裝檔）
#[derive(Debug, Clone)]
pub struct DesktopConfig {
    // 實際讀取的 `.env` 檔案路徑（供診斷與除錯提示用）
    pub env_file: PathBuf,
    // Docker Compose 設定檔路徑（compose.yaml）
    pub compose_file: PathBuf,
    // SQL 遷移檔目錄路徑（database/migrations）
    pub migrations_dir: PathBuf,
    // 打包後的後端腳本目錄（含 api.mjs、mcp.mjs、migrate.mjs）
    pub server_dir: PathBuf,
    // 打包後的前端靜態資源目錄（dist）
    pub dist_dir: PathBuf,
    // 內附的可攜式 Node 24 執行檔路徑（或系統 node 備援）
    pub node_binary: PathBuf,
    // PostgreSQL 連線密碼（僅傳給 docker compose，不暴露給前端）
    pub postgres_password: String,
    // PostgreSQL 連線字串（僅傳給 migrate 與 api）
    pub database_url: String,
    // 簡報寫入驗證權杖（僅傳給 api 與 mcp，絕不進前端）
    pub ingest_token: String,
    // 本機 API 與網頁介面連接埠（預設 3000）
    pub api_port: u16,
    // 本機 MCP 伺服器連接埠（預設 8787）
    pub mcp_port: u16,
    // 經白名單與信任邊界核對後，轉傳給 API 子行程的選用環境變數
    pub api_optional_env: Vec<(String, String)>,
    // 經白名單核對後，轉傳給 MCP 子行程的選用環境變數
    pub mcp_optional_env: Vec<(String, String)>,
}

impl DesktopConfig {
    /// 取得本機 Web 介面與 API 的根網址
    pub fn web_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.api_port)
    }

    /// 取得本機 MCP 端點網址
    pub fn mcp_url(&self) -> String {
        format!("http://127.0.0.1:{}/mcp", self.mcp_port)
    }
}

/// 載入桌面版完整設定：依序定位打包資源、可攜式 Node 24 與 `.env` 憑證
pub fn load_desktop_config(resource_dir: Option<&Path>) -> Result<DesktopConfig, String> {
    // 定位內嵌資源根目錄（同時相容正式安裝包與開發模式）
    let resources_root = resolve_resources_root(resource_dir)?;
    let compose_file = resources_root.join("compose.yaml");
    let migrations_dir = resources_root.join("database").join("migrations");
    let server_dir = resources_root.join("server");
    let dist_dir = resources_root.join("dist");

    // 確認所有必要資源皆存在，避免執行到一半才出現晦澀錯誤
    for (label, path) in [
        ("compose.yaml", &compose_file),
        ("database/migrations", &migrations_dir),
        ("server", &server_dir),
        ("dist", &dist_dir),
    ] {
        if !path.exists() {
            return Err(format!(
                "缺少桌面版必要資源（{label}）：{}",
                path.display()
            ));
        }
    }

    // 定位內附的可攜式 Node 24 sidecar（找不到時退回系統 PATH 的 node）
    let node_binary = resolve_node_binary();

    // 決定要使用的 `.env` 檔案與來源：優先環境變數指定 -> 開發目錄既有 `.env` -> `%APPDATA%\DailyBriefing\.env`
    let (env_file, env_source) = resolve_or_initialize_env_file()?;
    let env_raw = fs::read_to_string(&env_file)
        .map_err(|err| format!("無法讀取設定檔 {}：{err}", env_file.display()))?;
    let values = parse_dotenv(&env_raw);

    // 讀取並驗證三個必要憑證欄位
    let postgres_password = require_non_empty(&values, "POSTGRES_PASSWORD", &env_file)?;
    let database_url = require_non_empty(&values, "DATABASE_URL", &env_file)?;
    let ingest_token = require_non_empty(&values, "BRIEFING_INGEST_TOKEN", &env_file)?;

    // 驗證 Token 長度符合後端安全下限（至少 32 字元）
    if ingest_token.len() < 32 {
        return Err("設定檔中的 BRIEFING_INGEST_TOKEN 長度不足 32 字元。".into());
    }

    // 解析選填的自訂連接埠（未指定時沿用預設 3000 與 8787）
    let api_port = parse_port(&values, "API_PORT", DEFAULT_API_PORT)?;
    let mcp_port = parse_port(&values, "MCP_PORT", DEFAULT_MCP_PORT)?;
    if api_port == mcp_port || api_port == DEFAULT_POSTGRES_PORT || mcp_port == DEFAULT_POSTGRES_PORT
    {
        return Err("API_PORT、MCP_PORT 與 PostgreSQL 5432 連接埠不可重複。".into());
    }

    let api_optional_env = collect_api_optional_env(&values, env_source);
    let mcp_optional_env = collect_mcp_optional_env(&values);

    Ok(DesktopConfig {
        env_file,
        compose_file,
        migrations_dir,
        server_dir,
        dist_dir,
        node_binary,
        postgres_password,
        database_url,
        ingest_token,
        api_port,
        mcp_port,
        api_optional_env,
        mcp_optional_env,
    })
}

/// 定位桌面版打包資源根目錄（依序檢查 Tauri resource_dir 與開發時期目錄）
fn resolve_resources_root(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 正式安裝檔環境：Tauri 會把 `resources/**/*` 放在 `<resource_dir>/resources`
    if let Some(dir) = resource_dir {
        candidates.push(dir.join("resources"));
        candidates.push(dir.to_path_buf());
    }

    // 檢查執行檔同層的 resources 目錄
    if let Ok(exe) = env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        candidates.push(exe_dir.join("resources"));
    }

    // 開發環境備援：指向原始碼內的 `src-tauri/resources`
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"));

    // 回傳第一個同時具備 `server/api.mjs` 與 `dist/index.html` 的有效目錄
    candidates
        .into_iter()
        .find(|dir| dir.join("server").join("api.mjs").is_file() && dir.join("dist").join("index.html").is_file())
        .ok_or_else(|| {
            "找不到打包後的前後端資源，請先執行 `npm run build` 與 `node scripts/prepare-desktop.ts`。".into()
        })
}

/// 定位內附的可攜式 Node 24 執行檔（正式安裝時位於主程式旁邊的 `node.exe`）
fn resolve_node_binary() -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        // Tauri externalBin 正式打包後會去掉目標三元組後綴，變成同目錄下的 `node.exe`
        candidates.push(exe_dir.join("node.exe"));
        candidates.push(exe_dir.join("node-x86_64-pc-windows-msvc.exe"));
        candidates.push(exe_dir.join("node"));
    }

    // 開發模式（cargo tauri dev）下的 sidecar 路徑
    let manifest_bins = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
    candidates.push(manifest_bins.join("node-x86_64-pc-windows-msvc.exe"));
    candidates.push(manifest_bins.join("node.exe"));

    // 優先使用內附可攜式 Node；若尚未準備則退回系統 PATH 的 `node`
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("node"))
}

/// 決定 `.env` 來源：保留本機既有開發資料庫，全新電腦則於 `%APPDATA%\DailyBriefing\` 自動初始化
fn resolve_or_initialize_env_file() -> Result<(PathBuf, EnvFileSource), String> {
    // 優先 1：使用者透過環境變數明確指定的 `.env` 檔案路徑
    if let Ok(explicit) = env::var("DAILY_BRIEFING_ENV_FILE") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.is_file() {
                return Ok((path, EnvFileSource::ExplicitEnvVar));
            }
            return Err(format!("環境變數 DAILY_BRIEFING_ENV_FILE 指向的檔案不存在：{}", path.display()));
        }
    }

    // 優先 2：若目前在開發專案資料夾內啟動且已有 `.env` 與 `compose.yaml`，直接沿用既有資料
    if let Some(workspace_env) = detect_workspace_env() {
        return Ok((workspace_env, EnvFileSource::Workspace));
    }

    // 優先 3：標準使用者設定目錄 `%APPDATA%\DailyBriefing\.env`（全新電腦自動建立隨機憑證）
    let data_dir = default_app_data_dir()?;
    let env_path = ensure_env_file_in_dir(&data_dir)?;
    Ok((env_path, EnvFileSource::AppData))
}

/// 依白名單擷取非空選用環境變數
fn collect_whitelisted_env(
    values: &HashMap<String, String>,
    keys: &[&str],
) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for &key in keys {
        if let Some(value) = values.get(key).map(|v| v.trim()).filter(|v| !v.is_empty()) {
            pairs.push((key.to_string(), value.to_string()));
        }
    }
    pairs
}

/// 嚴格 AND 安全邊界：僅接受受信任來源（AppData / ExplicitEnvVar）且無控制字元之既有絕對路徑檔
pub fn is_valid_translate_bin(val: &str, env_source: EnvFileSource) -> bool {
    let trusted_source = matches!(
        env_source,
        EnvFileSource::AppData | EnvFileSource::ExplicitEnvVar
    );
    trusted_source
        && !val.is_empty()
        && !val.chars().any(char::is_control)
        && Path::new(val).is_absolute()
        && Path::new(val).is_file()
}

/// 整理可安全轉傳給本機 API 子行程的選用環境變數（含 `BRIEFING_TRANSLATE_BIN` 嚴格 AND 檢查）
pub fn collect_api_optional_env(
    values: &HashMap<String, String>,
    env_source: EnvFileSource,
) -> Vec<(String, String)> {
    let mut pairs = collect_whitelisted_env(values, API_OPTIONAL_ENV_KEYS);
    if let Some(raw_bin) = values.get("BRIEFING_TRANSLATE_BIN").map(|v| v.trim())
        && is_valid_translate_bin(raw_bin, env_source)
    {
        pairs.push(("BRIEFING_TRANSLATE_BIN".to_string(), raw_bin.to_string()));
    }
    pairs
}

/// 整理可安全轉傳給本機 MCP 子行程的選用環境變數
pub fn collect_mcp_optional_env(values: &HashMap<String, String>) -> Vec<(String, String)> {
    collect_whitelisted_env(values, MCP_OPTIONAL_ENV_KEYS)
}

/// 決定是否將 `.env` 選用變數注入子行程：非空 OS 變數優先，空字串／全空白 OS 變數不覆蓋 `.env`
pub fn should_apply_dotenv_optional_var(os_value: Option<&OsStr>) -> bool {
    os_value.is_none_or(|v| v.to_string_lossy().trim().is_empty())
}

/// 檢查目前工作目錄或上層資料夾是否為已有 `.env` 的 Daily Briefing 專案目錄
fn detect_workspace_env() -> Option<PathBuf> {
    let mut current = env::current_dir().ok()?;
    for _ in 0..4 {
        let env_candidate = current.join(".env");
        let compose_candidate = current.join("compose.yaml");
        if env_candidate.is_file() && compose_candidate.is_file() {
            return Some(env_candidate);
        }
        if !current.pop() {
            break;
        }
    }
    None
}

/// 取得使用者專屬的應用程式設定目錄（Windows：`%APPDATA%\DailyBriefing`）
fn default_app_data_dir() -> Result<PathBuf, String> {
    if let Some(appdata) = env::var_os("APPDATA") {
        return Ok(PathBuf::from(appdata).join(APP_DATA_FOLDER));
    }
    if let Some(home) = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME")) {
        return Ok(PathBuf::from(home).join(".config").join(APP_DATA_FOLDER));
    }
    Err("無法取得作業系統使用者設定目錄（APPDATA / HOME）。".into())
}

/// 確保目標目錄存在 `.env`；若為首次在新電腦啟動，使用 CSPRNG 自動產生安全隨機憑證
pub fn ensure_env_file_in_dir(data_dir: &Path) -> Result<PathBuf, String> {
    // 自動建立設定資料夾（例如 %APPDATA%\DailyBriefing）
    fs::create_dir_all(data_dir)
        .map_err(|err| format!("無法建立設定目錄 {}：{err}", data_dir.display()))?;

    let env_path = data_dir.join(".env");
    // 若設定檔已存在就直接沿用，不覆寫既有密碼與資料
    if env_path.is_file() {
        return Ok(env_path);
    }

    // 首次在全新電腦啟動：用作業系統密碼學安全亂數生成獨立密碼與 64 字元 Token
    let postgres_password = generate_random_hex(16)?;
    let ingest_token = generate_random_hex(32)?;
    let database_url = format!(
        "postgresql://{DEFAULT_DB_USER}:{postgres_password}@127.0.0.1:{DEFAULT_POSTGRES_PORT}/{DEFAULT_DB_NAME}"
    );

    // 組裝標準 `.env` 內容（只存在本機使用者目錄，絕不出現在安裝檔或 Git 中）
    let contents = format!(
        "# Daily Briefing 桌面版自動產生的本機設定檔（請勿分享或上傳至公開網路）\n\
         POSTGRES_PASSWORD={postgres_password}\n\
         DATABASE_URL={database_url}\n\
         BRIEFING_INGEST_TOKEN={ingest_token}\n\
         API_PORT={DEFAULT_API_PORT}\n\
         MCP_PORT={DEFAULT_MCP_PORT}\n"
    );

    fs::write(&env_path, contents)
        .map_err(|err| format!("無法寫入本機設定檔 {}：{err}", env_path.display()))?;
    Ok(env_path)
}

/// 透過作業系統 CSPRNG（`getrandom`）產生指定位元組數的小寫十六進位隨機字串
pub fn generate_random_hex(byte_len: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; byte_len];
    getrandom::getrandom(&mut bytes).map_err(|err| format!("無法產生密碼學安全亂數：{err}"))?;
    let mut hex = String::with_capacity(byte_len * 2);
    for byte in bytes {
        hex.push_str(&format!("{byte:02x}"));
    }
    Ok(hex)
}

/// 解析簡易 `.env` 格式（支援 `#` 註解、空行與單／雙引號包覆的值）
pub fn parse_dotenv(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        // 略過空行與 `#` 註解行
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        // 以第一個 `=` 拆出鍵名與數值
        let Some((raw_key, raw_value)) = trimmed.split_once('=') else {
            continue;
        };
        let key = raw_key.trim().strip_prefix("export ").unwrap_or(raw_key.trim()).trim();
        if key.is_empty() {
            continue;
        }
        let mut value = raw_value.trim();
        // 剝除成對的雙引號或單引號
        if value.len() >= 2
            && ((value.starts_with('"') && value.ends_with('"'))
                || (value.starts_with('\'') && value.ends_with('\'')))
        {
            value = &value[1..value.len() - 1];
        }
        map.insert(key.to_string(), value.to_string());
    }
    map
}

/// 從解析後的設定表取出必填且非空的字串值
fn require_non_empty(
    values: &HashMap<String, String>,
    key: &str,
    env_file: &Path,
) -> Result<String, String> {
    values
        .get(key)
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("設定檔 {} 缺少必要欄位：{key}", env_file.display()))
}

/// 從設定表解析連接埠數字，未填時使用預設值
fn parse_port(values: &HashMap<String, String>, key: &str, default_port: u16) -> Result<u16, String> {
    let Some(raw) = values.get(key).map(|v| v.trim()).filter(|v| !v.is_empty()) else {
        return Ok(default_port);
    };
    let port: u16 = raw
        .parse()
        .map_err(|_| format!("設定欄位 {key} 不是合法的連接埠數字（1~65535）。"))?;
    if port == 0 {
        return Err(format!("設定欄位 {key} 不可為 0。"));
    }
    Ok(port)
}

// ========================= 單元測試 =========================
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dotenv_comments_quotes_and_export_prefix() {
        let raw = "\n# 註解\nAPP_NAME=\"Daily Briefing\"\nexport API_PORT='3010'\nSAMPLE_MODE=local\n";
        let parsed = parse_dotenv(raw);
        assert_eq!(parsed.get("APP_NAME").map(String::as_str), Some("Daily Briefing"));
        assert_eq!(parsed.get("API_PORT").map(String::as_str), Some("3010"));
        assert_eq!(parsed.get("SAMPLE_MODE").map(String::as_str), Some("local"));
    }

    #[test]
    fn generates_unique_high_entropy_hex_secrets() {
        let a = generate_random_hex(32).expect("應可產生 32 bytes 隨機值");
        let b = generate_random_hex(32).expect("應可產生第二組隨機值");
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert_ne!(a, b);
    }

    #[test]
    fn auto_initializes_env_file_once_without_overwriting_existing() {
        let temp_dir = env::temp_dir().join("daily_briefing_desktop_config_test");
        let _ = fs::remove_dir_all(&temp_dir);

        // 首次建立應自動填入隨機密碼與 64 字元 Token
        let first_path = ensure_env_file_in_dir(&temp_dir).expect("首次初始化應成功");
        let first_raw = fs::read_to_string(&first_path).expect("應可讀取建立的 .env");
        let first_map = parse_dotenv(&first_raw);
        assert_eq!(first_map.get("BRIEFING_INGEST_TOKEN").map(String::len), Some(64));
        assert!(first_map.get("DATABASE_URL").is_some_and(|u| u.starts_with("postgresql://daily_briefing:")));

        // 第二次呼叫應保留原本設定，不覆寫密碼
        let second_path = ensure_env_file_in_dir(&temp_dir).expect("重複呼叫應成功");
        let second_raw = fs::read_to_string(&second_path).expect("應可再次讀取 .env");
        assert_eq!(first_raw, second_raw);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn collects_whitelisted_api_and_mcp_optional_env_and_drops_unknown_keys() {
        let raw = "\
BRIEFING_TRANSLATE_MODEL=gemini-4-neon
BRIEFING_TRANSLATE_EFFORT=medium
BRIEFING_QA_MODEL=gemini-4-hydrogen
DAILY_BRIEFING_TUNNEL_PROFILE=daily-briefing-local
DAILY_BRIEFING_TUNNEL_HEALTH_PORT=8082
BRIEFING_TTS_VOICE=bf_emma
MCP_ALLOWED_ORIGIN=http://localhost:6274
MCP_REQUEST_TIMEOUT_MS=15000
UNRELATED_SECRET=must-not-forward
";
        let values = parse_dotenv(raw);

        let api_env = collect_api_optional_env(&values, EnvFileSource::AppData);
        assert_eq!(
            api_env,
            vec![
                ("BRIEFING_TRANSLATE_MODEL".to_string(), "gemini-4-neon".to_string()),
                ("BRIEFING_TRANSLATE_EFFORT".to_string(), "medium".to_string()),
                ("BRIEFING_QA_MODEL".to_string(), "gemini-4-hydrogen".to_string()),
                ("DAILY_BRIEFING_TUNNEL_PROFILE".to_string(), "daily-briefing-local".to_string()),
                ("DAILY_BRIEFING_TUNNEL_HEALTH_PORT".to_string(), "8082".to_string()),
            ]
        );

        let mcp_env = collect_mcp_optional_env(&values);
        assert_eq!(
            mcp_env,
            vec![
                ("MCP_ALLOWED_ORIGIN".to_string(), "http://localhost:6274".to_string()),
                ("MCP_REQUEST_TIMEOUT_MS".to_string(), "15000".to_string()),
            ]
        );
    }

    #[test]
    fn enforces_strict_and_security_boundary_for_briefing_translate_bin() {
        let temp_dir = env::temp_dir().join("daily_briefing_translate_bin_test");
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).expect("應可建立測試目錄");

        let fake_bin = temp_dir.join("agy.exe");
        fs::write(&fake_bin, b"stub").expect("應可建立測試執行檔");
        let abs_bin = fake_bin.to_string_lossy().to_string();

        let mut values = HashMap::new();
        values.insert("BRIEFING_TRANSLATE_BIN".to_string(), abs_bin.clone());

        // 受信任來源 + 既有絕對路徑檔 -> 允許
        assert!(is_valid_translate_bin(&abs_bin, EnvFileSource::AppData));
        assert!(is_valid_translate_bin(&abs_bin, EnvFileSource::ExplicitEnvVar));
        assert_eq!(
            collect_api_optional_env(&values, EnvFileSource::AppData),
            vec![("BRIEFING_TRANSLATE_BIN".to_string(), abs_bin.clone())]
        );
        assert_eq!(
            collect_api_optional_env(&values, EnvFileSource::ExplicitEnvVar),
            vec![("BRIEFING_TRANSLATE_BIN".to_string(), abs_bin.clone())]
        );

        // Workspace 來源即使指向既有絕對路徑檔也必須拒絕
        assert!(!is_valid_translate_bin(&abs_bin, EnvFileSource::Workspace));
        assert!(collect_api_optional_env(&values, EnvFileSource::Workspace).is_empty());

        // 相對路徑、不存在路徑、目錄、含控制字元 -> 一律拒絕
        assert!(!is_valid_translate_bin("relative/agy.exe", EnvFileSource::AppData));
        assert!(!is_valid_translate_bin(
            &temp_dir.join("missing.exe").to_string_lossy(),
            EnvFileSource::AppData
        ));
        assert!(!is_valid_translate_bin(
            &temp_dir.to_string_lossy(),
            EnvFileSource::AppData
        ));
        assert!(!is_valid_translate_bin(
            &format!("{abs_bin}\n"),
            EnvFileSource::AppData
        ));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn prefers_non_empty_os_env_over_dotenv_without_clobbering_on_empty_string() {
        assert!(should_apply_dotenv_optional_var(None));
        assert!(should_apply_dotenv_optional_var(Some(OsStr::new(""))));
        assert!(should_apply_dotenv_optional_var(Some(OsStr::new("   "))));
        assert!(!should_apply_dotenv_optional_var(Some(OsStr::new("gemini-4-neon"))));
    }
}
