// 引入標準函式庫：環境變數、路徑處理、外部指令執行、執行緒休眠與計時器
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

// Windows 隱藏子行程黑視窗旗標（CREATE_NO_WINDOW）
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// 等待 Docker Desktop 啟動就緒的最長秒數
const DOCKER_READY_TIMEOUT_SECS: u64 = 120;
// 每次輪詢 Docker 引擎狀態的間隔秒數
const DOCKER_POLL_INTERVAL_SECS: u64 = 2;

/// 檢查 Docker 引擎是否已經在背景就緒並可接受指令
pub fn is_docker_ready() -> bool {
    let mut cmd = Command::new("docker");
    cmd.args(["info", "--format", "{{.ServerVersion}}"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    // 在 Windows 上避免閃出黑色命令提示字元視窗
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    // 只要指令成功結束（退出碼 0）即代表 Docker 引擎已可連線
    cmd.status().is_ok_and(|status| status.success())
}

/// 確保 Docker Desktop 正在執行；若尚未開啟則自動啟動並輪詢等待就緒
pub fn ensure_docker_running<F>(mut on_progress: F) -> Result<(), String>
where
    F: FnMut(&str, &str),
{
    on_progress("正在檢查 Docker 引擎狀態…", "確認本機 PostgreSQL 容器執行環境。");

    // 若 Docker 已經就緒，直接略過啟動流程（毫秒級返回）
    if is_docker_ready() {
        return Ok(());
    }

    // 依序搜尋本機 Docker Desktop 執行檔位置
    let Some(desktop_exe) = find_docker_desktop_exe() else {
        return Err(
            "找不到已安裝的 Docker Desktop。請先安裝並開啟 Docker Desktop，再點擊「重新檢查並啟動」。"
                .into(),
        );
    };

    on_progress(
        "正在自動啟動 Docker Desktop…",
        "首次喚醒 Docker 引擎通常需要 15～45 秒，請稍候。",
    );

    // 以背景獨立程序啟動 Docker Desktop（不等待它關閉）
    Command::new(&desktop_exe)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| format!("無法啟動 Docker Desktop（{}）：{err}", desktop_exe.display()))?;

    // 持續輪詢直到 Docker 引擎就緒或達到 120 秒逾時
    let started_at = Instant::now();
    let deadline = Duration::from_secs(DOCKER_READY_TIMEOUT_SECS);
    while started_at.elapsed() < deadline {
        if is_docker_ready() {
            return Ok(());
        }
        let elapsed = started_at.elapsed().as_secs();
        on_progress(
            "正在等待 Docker Desktop 引擎就緒…",
            &format!("已等待 {elapsed} 秒（最長等待 {DOCKER_READY_TIMEOUT_SECS} 秒）。"),
        );
        thread::sleep(Duration::from_secs(DOCKER_POLL_INTERVAL_SECS));
    }

    Err(
        "Docker Desktop 啟動逾時（超過 120 秒仍未就緒）。請檢查 Docker Desktop 視窗是否有錯誤提示後再重試。"
            .into(),
    )
}

/// 自動搜尋 Windows 上常見的 Docker Desktop 安裝路徑（相容全域與個人使用者安裝）
pub fn find_docker_desktop_exe() -> Option<PathBuf> {
    let mut candidates = default_docker_desktop_candidates(
        env::var_os("ProgramFiles").map(PathBuf::from).as_deref(),
        env::var_os("LOCALAPPDATA").map(PathBuf::from).as_deref(),
    );

    // 額外從 PATH 裡的 `docker.exe` 向上反推安裝目錄（相容自訂安裝路徑）
    if let Some(from_cli) = find_docker_desktop_from_path() {
        candidates.push(from_cli);
    }

    candidates.into_iter().find(|path| path.is_file())
}

/// 組合 Windows 上常見的 Docker Desktop 候選路徑清單（純函式，方便單元測試）
pub fn default_docker_desktop_candidates(
    program_files: Option<&Path>,
    local_app_data: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    // 系統全域安裝預設路徑（例如 C:\Program Files\Docker\Docker\Docker Desktop.exe）
    if let Some(pf) = program_files {
        candidates.push(pf.join("Docker").join("Docker").join("Docker Desktop.exe"));
    }
    // 個人使用者安裝預設路徑（例如 %LOCALAPPDATA%\Programs\DockerDesktop\Docker Desktop.exe）
    if let Some(local) = local_app_data {
        candidates.push(
            local
                .join("Programs")
                .join("DockerDesktop")
                .join("Docker Desktop.exe"),
        );
        candidates.push(local.join("Docker").join("Docker Desktop.exe"));
    }
    candidates
}

/// 從系統 PATH 找到 `docker.exe` 後，往上回溯最多 3 層尋找 `Docker Desktop.exe`
fn find_docker_desktop_from_path() -> Option<PathBuf> {
    let raw_path = env::var_os("PATH")?;
    for dir in env::split_paths(&raw_path) {
        let docker_exe = dir.join("docker.exe");
        if !docker_exe.is_file() {
            continue;
        }
        let mut ancestor = dir.as_path();
        for _ in 0..3 {
            let desktop_exe = ancestor.join("Docker Desktop.exe");
            if desktop_exe.is_file() {
                return Some(desktop_exe);
            }
            ancestor = ancestor.parent()?;
        }
    }
    None
}

// ========================= 單元測試 =========================
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_both_system_and_per_user_docker_desktop_candidates() {
        let list = default_docker_desktop_candidates(
            Some(Path::new(r"C:\Program Files")),
            Some(Path::new(r"C:\Users\demo\AppData\Local")),
        );
        assert!(list.iter().any(|p| p.ends_with(r"Docker\Docker\Docker Desktop.exe")));
        assert!(
            list.iter()
                .any(|p| p.ends_with(r"Programs\DockerDesktop\Docker Desktop.exe"))
        );
    }
}
