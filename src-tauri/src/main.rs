// 在 Windows Release 建置中隱藏黑色主控台視窗（開發除錯時保留以利檢視日誌）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// 程式主進入點：直接委派給 lib.rs 的 Tauri 桌面應用程式啟動函式
fn main() {
    daily_briefing_desktop_lib::run();
}
