// Windows 作業系統 Job Object 封裝：確保主程式退出或異常崩潰時，所有背景子行程一併終止不留殭屍行程
use std::process::Child;

/// 跨平台子行程群組守護者（Windows 使用 Win32 Job Object，其餘平台為安全空實作）
pub struct ChildProcessGuard {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// Win32 HANDLE 可安全跨執行緒移交所有權（搭配外層 Mutex 同步存取）
#[cfg(windows)]
unsafe impl Send for ChildProcessGuard {}

impl ChildProcessGuard {
    /// 建立新的子行程群組，並設定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 自動清理旗標
    #[cfg(windows)]
    pub fn new() -> Option<Self> {
        use std::mem::{size_of, zeroed};
        use std::ptr::null_mut;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };

        // 呼叫 Win32 API 建立匿名 Job Object
        let handle = unsafe { CreateJobObjectW(null_mut(), null_mut()) };
        if handle.is_null() {
            return None;
        }

        // 設定當此 Job Object 關閉（包含主程式結束或崩潰）時，由作業系統自動終止所有關聯子行程
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };

        if ok == 0 {
            unsafe { CloseHandle(handle) };
            return None;
        }

        Some(Self { handle })
    }

    /// 非 Windows 平台的空實作（維持相同 API 介面）
    #[cfg(not(windows))]
    pub fn new() -> Option<Self> {
        Some(Self {})
    }

    /// 將剛啟動的子行程加入此 Job Object 控管範圍
    #[cfg(windows)]
    pub fn assign(&self, child: &Child) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;

        let process_handle = child.as_raw_handle();
        unsafe {
            AssignProcessToJobObject(self.handle, process_handle);
        }
    }

    /// 非 Windows 平台的空實作
    #[cfg(not(windows))]
    pub fn assign(&self, _child: &Child) {}
}

#[cfg(windows)]
impl Drop for ChildProcessGuard {
    /// 釋放 Job Object 控制碼：作業系統會立刻回收所有仍存活的背景子行程
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.handle);
        }
    }
}
