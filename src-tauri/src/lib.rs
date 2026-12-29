// 宣告本桌面應用程式的內部模組（皆依職責拆分以利逐行檢驗與維護）
mod config;
mod docker;
mod job_object;
mod services;
mod tray;

// 引入標準函式庫與 Tauri 核心型別
use std::env;
use std::sync::Arc;
use std::thread;

use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_opener::OpenerExt;

use crate::services::{ServiceRuntime, StartupSnapshot};
use crate::tray::{TrayController, show_and_focus_main_window};

// 固定白名單網址：啟動畫面點「前往下載 Docker Desktop」時僅允許開啟官方頁面
const DOCKER_DOWNLOAD_URL: &str = "https://www.docker.com/products/docker-desktop/";

/// 供 Tauri 管理的全域共用狀態（由 IPC 指令與事件回呼共享）
struct DesktopAppState {
    runtime: Arc<ServiceRuntime>,
    tray: Arc<TrayController>,
}

/// IPC 指令 1：讓啟動畫面（splash/index.html）輪詢目前的背景服務啟動進度
#[tauri::command]
fn get_startup_state(state: State<'_, DesktopAppState>) -> StartupSnapshot {
    state.runtime.snapshot()
}

/// IPC 指令 2：讓使用者在錯誤畫面按下「重新檢查並啟動」後重新執行啟動管線
#[tauri::command]
fn retry_startup(app: AppHandle, state: State<'_, DesktopAppState>) {
    spawn_startup_thread(
        app,
        Arc::clone(&state.runtime),
        Arc::clone(&state.tray),
        false,
    );
}

/// IPC 指令 3：安全開啟官方 Docker Desktop 下載頁（不接受前端傳入任意網址）
#[tauri::command]
fn open_docker_download(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(DOCKER_DOWNLOAD_URL, None::<&str>)
        .map_err(|err| format!("無法開啟瀏覽器：{err}"))
}

/// 在獨立背景執行緒啟動或重啟所有服務，避免阻塞桌面介面主執行緒
fn spawn_startup_thread(
    app: AppHandle,
    runtime: Arc<ServiceRuntime>,
    tray_controller: Arc<TrayController>,
    reload_window_on_ready: bool,
) {
    let resource_dir = app.path().resource_dir().ok();
    thread::spawn(move || {
        runtime.start_or_restart(resource_dir.as_deref(), |snapshot| {
            // 每次狀態變更同步更新系統匣頂部狀態列文字
            tray_controller.update_status(snapshot);
        });

        // 若是由系統匣觸發「重新啟動」，服務恢復就緒後自動把主視窗導回最新本機網址
        if reload_window_on_ready {
            let latest = runtime.snapshot();
            if latest.phase == "ready"
                && let Some(web_url) = latest.web_url
                && let Ok(parsed) = web_url.parse()
                && let Some(window) = app.get_webview_window("main")
            {
                let _ = window.navigate(parsed);
            }
        }
    });
}

/// Tauri v2 應用程式主進入點（由 main.rs 呼叫）
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 檢查是否為 Windows 開機自動啟動模式（此模式啟動時維持隱藏在系統匣不搶焦點）
    let launched_hidden = env::args().any(|arg| arg == "--autostart");
    // 建立背景服務管理器
    let runtime = ServiceRuntime::new();
    let runtime_for_exit = Arc::clone(&runtime);

    // 建置 Tauri 應用程式實例並掛載官方安全外掛
    let app = tauri::Builder::default()
        // 單一實例保護：使用者再次雙擊桌面圖示時直接喚醒既有視窗，不重複開第二份服務
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_and_focus_main_window(app);
        }))
        // 開機自啟外掛：登入自動啟動時會帶上 `--autostart` 參數於背景靜音常駐
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        // 官方安全開啟器外掛（用於瀏覽器開啟本機網址與 Docker 官方下載頁）
        .plugin(tauri_plugin_opener::init())
        // 註冊提供給啟動畫面使用的 3 個最小權限 IPC 指令
        .invoke_handler(tauri::generate_handler![
            get_startup_state,
            retry_startup,
            open_docker_download
        ])
        // 應用程式初始化階段：建立系統匣、管理狀態、視需要隱藏視窗並啟動背景服務
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let runtime_for_tray = Arc::clone(&runtime);

            // 建立系統匣圖示，並綁定「重新啟動背景服務」動作
            let tray_controller = tray::setup_tray(&app_handle, runtime_for_tray, |handle| {
                let state = handle.state::<DesktopAppState>();
                spawn_startup_thread(
                    handle.clone(),
                    Arc::clone(&state.runtime),
                    Arc::clone(&state.tray),
                    true,
                );
            })?;

            // 註冊全域狀態供 IPC 指令與系統匣重啟使用
            app.manage(DesktopAppState {
                runtime: Arc::clone(&runtime),
                tray: Arc::clone(&tray_controller),
            });

            // 若是開機自動啟動，立即隱藏主視窗讓程式安靜常駐在右下角系統匣
            if launched_hidden && let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }

            // 立刻於背景執行緒展開 Docker -> Postgres -> Migration -> API -> MCP 啟動流程
            spawn_startup_thread(app_handle, runtime, tray_controller, false);
            Ok(())
        })
        // 攔截視窗關閉事件：按右上角 X 時改為隱藏到系統匣，確保 MCP 與背景服務不中斷
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("建置 Daily Briefing 桌面應用程式失敗");

    // 啟動事件迴圈；僅在從系統匣點「完全退出」真正離開時停止所有背景 Node 子行程
    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            runtime_for_exit.stop_all();
        }
    });
}
