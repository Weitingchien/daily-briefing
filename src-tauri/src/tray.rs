// 引入標準函式庫與 Tauri 系統匣／選單 API
use std::sync::Arc;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_opener::OpenerExt;

use crate::services::{ServiceRuntime, StartupSnapshot};

// 系統匣選單項目固定識別碼
const MENU_STATUS_ID: &str = "tray_status";
const MENU_SHOW_ID: &str = "tray_show";
const MENU_OPEN_BROWSER_ID: &str = "tray_open_browser";
const MENU_RESTART_ID: &str = "tray_restart";
const MENU_AUTOSTART_ID: &str = "tray_autostart";
const MENU_QUIT_ID: &str = "tray_quit";

/// 系統匣控制器：保存動態狀態文字項目，供背景執行緒即時更新綠燈／啟動中／錯誤狀態
pub struct TrayController {
    status_item: MenuItem<Wry>,
}

impl TrayController {
    /// 依據背景服務最新快照更新系統匣頂部狀態列文字
    pub fn update_status(&self, snapshot: &StartupSnapshot) {
        let label = match snapshot.phase.as_str() {
            "ready" => "狀態：運作中（API + MCP 在線）",
            "error" => "狀態：啟動異常（點此開啟視窗查看）",
            _ => "狀態：背景服務啟動中…",
        };
        let _ = self.status_item.set_text(label);
    }
}

/// 建立 Windows 右下角系統匣圖示與右鍵操作選單
pub fn setup_tray(
    app: &AppHandle,
    runtime: Arc<ServiceRuntime>,
    on_restart: impl Fn(&AppHandle) + Send + Sync + 'static,
) -> tauri::Result<Arc<TrayController>> {
    // 狀態顯示列（僅供閱讀，設為不可點擊）
    let status_item = MenuItem::with_id(
        app,
        MENU_STATUS_ID,
        "狀態：背景服務啟動中…",
        false,
        None::<&str>,
    )?;

    // 常用視窗與瀏覽器控制項目
    let show_item = MenuItem::with_id(app, MENU_SHOW_ID, "顯示 Daily Briefing 視窗", true, None::<&str>)?;
    let open_browser_item = MenuItem::with_id(
        app,
        MENU_OPEN_BROWSER_ID,
        "在預設瀏覽器開啟",
        true,
        None::<&str>,
    )?;
    let restart_item = MenuItem::with_id(
        app,
        MENU_RESTART_ID,
        "重新啟動背景服務",
        true,
        None::<&str>,
    )?;

    // 讀取目前作業系統的「開機自動啟動」勾選狀態
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart_item = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART_ID,
        "開機自動背景啟動",
        true,
        autostart_enabled,
        None::<&str>,
    )?;

    // 完全退出項目（按下才會真正關閉背景 API 與 MCP 服務）
    let quit_item = MenuItem::with_id(
        app,
        MENU_QUIT_ID,
        "完全退出（停止背景服務）",
        true,
        None::<&str>,
    )?;

    // 依視覺分組組裝完整右鍵選單
    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &PredefinedMenuItem::separator(app)?,
            &show_item,
            &open_browser_item,
            &restart_item,
            &PredefinedMenuItem::separator(app)?,
            &autostart_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    // 複製開機自啟項目與背景管理器控制碼給事件回呼閉包使用
    let autostart_handle = autostart_item.clone();
    let restart_callback = Arc::new(on_restart);
    let runtime_for_menu = Arc::clone(&runtime);

    // 建置系統匣圖示並綁定左鍵喚醒與右鍵選單事件
    let mut builder = TrayIconBuilder::with_id("daily-briefing-tray")
        .menu(&menu)
        .tooltip("Daily Briefing（背景執行中）")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            // 左鍵單擊系統匣圖示立即恢復並聚焦主視窗
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            MENU_SHOW_ID => show_and_focus_main_window(app),
            MENU_OPEN_BROWSER_ID => {
                let url = runtime_for_menu.web_url_or_default();
                let _ = app.opener().open_url(url, None::<&str>);
            }
            MENU_RESTART_ID => {
                restart_callback(app);
            }
            MENU_AUTOSTART_ID => {
                // 切換 Windows 開機自動啟動設定，並依實際結果同步勾選框
                let currently_enabled = app.autolaunch().is_enabled().unwrap_or(false);
                let result = if currently_enabled {
                    app.autolaunch().disable()
                } else {
                    app.autolaunch().enable()
                };
                if result.is_ok() {
                    let _ = autostart_handle.set_checked(!currently_enabled);
                }
            }
            MENU_QUIT_ID => {
                // 先停止背景 API／MCP 子行程，再真正結束整個桌面應用程式
                runtime_for_menu.stop_all();
                app.exit(0);
            }
            _ => {}
        });

    // 套用 Tauri 打包的預設應用程式圖示
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;

    Ok(Arc::new(TrayController { status_item }))
}

/// 顯示、取消最小化並將主視窗帶到最前景
pub fn show_and_focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
