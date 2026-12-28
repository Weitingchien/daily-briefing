# Daily Briefing Windows 桌面版一鍵建置腳本（語言：Windows PowerShell，副檔名 .ps1）
# 用途：自動串接「前端建置 -> 後端打包與 Node 24 下載 -> Windows 原生 Tauri v2 封裝安裝檔」

# param(...) 定義這支腳本可接收的命令列選項（類似 bash 的 --flag）
# [switch] 代表「開關型參數」：有帶入時為 $true，沒帶入時預設為 $false
param(
  # 加上 -SkipFrontendBuild 時，跳過前端建置與後端資源打包，直接重跑 Tauri 編譯
  [switch]$SkipFrontendBuild,
  # 加上 -DebugBuild 時，只編譯除錯版執行檔（不花時間封裝 .exe / .msi 安裝檔）
  [switch]$DebugBuild
)

# 內建設定變數：只要任何 PowerShell 指令出錯就立刻中止腳本（相當於 bash 的 set -e）
$ErrorActionPreference = 'Stop'

# $PSScriptRoot 是內建變數，代表「這支 .ps1 腳本所在的資料夾」（d:\GithubRepo\daily-briefing\scripts）
# Join-Path 串接 '..' 回到上一層，Resolve-Path 轉成乾淨的絕對路徑（d:\GithubRepo\daily-briefing）
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

# $env: 開頭代表「作業系統環境變數」
# 把 Rust 的 Cargo 工具目錄（%USERPROFILE%\.cargo\bin）暫時加到 PATH 最前面，確保找得到 cargo-tauri
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"

# Get-Command 用來檢查指令是否存在（相當於 Linux 的 command -v）
# -ErrorAction SilentlyContinue 表示找不到時先不要噴紅字，交給 if (-not ...) 自己處理
if (-not (Get-Command cargo-tauri -ErrorAction SilentlyContinue)) {
  # throw 會拋出錯誤並直接中止腳本，提示使用者安裝 Tauri v2 CLI
  throw '找不到 cargo-tauri。請先執行：cargo install tauri-cli --version "^2" --locked'
}

# 如果沒有傳入 -SkipFrontendBuild，就執行「建置前端 + 打包後端資源 + 下載驗證 Node 24」
if (-not $SkipFrontendBuild) {
  # Test-Path 檢查檔案或資料夾是否存在（回傳 $true 或 $false）
  # 這裡檢查 node_modules 裡有沒有 Windows 版 esbuild，判斷套件是在 Windows 裝的還是在 WSL 裝的
  $hasWinEsbuild = Test-Path (Join-Path $RepoRoot 'node_modules\@esbuild\win32-x64')

  if ($hasWinEsbuild) {
    # Write-Host 用來把進度文字印在終端機畫面上（相當於 echo）
    Write-Host '[desktop] 使用 Windows 本機 Node 建置前端並打包後端資源...'

    # Push-Location 切換目前工作目錄到專案根目錄，並把原本目錄存起來（像 bash 的 pushd）
    Push-Location $RepoRoot
    # try { ... } finally { ... } 保證不管中間成功或失敗，最後一定會執行 Pop-Location 切回原目錄
    try {
      # 執行 package.json 的 build（tsc 型別檢查 + vite 前端正式建置）
      npm run build
      # $LASTEXITCODE 是上一個外部程式的退出碼（0 代表成功）；-ne 是「不等於」（not equal）
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

      # 執行打包腳本：把後端編成 api.mjs/mcp.mjs/migrate.mjs，並下載驗證官方 Node 24 sidecar
      node scripts/prepare-desktop.ts
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
      # Pop-Location 切回剛剛 Push-Location 前的原始目錄（像 bash 的 popd）
      Pop-Location
    }
  } else {
    # 找不到 Windows 版 esbuild，代表 node_modules 是在 WSL Ubuntu 裡透過 npm ci 安裝的
    Write-Host '[desktop] 偵測到 node_modules 位於 WSL 環境，透過 WSL Node 24 建置前端並打包後端資源...'

    # 把 Windows 路徑（例如 D:\GithubRepo\daily-briefing）轉成 WSL 路徑（/mnt/d/GithubRepo/daily-briefing）：
    # 1. Substring(0, 1).ToLowerInvariant() 取出磁碟機代號並轉小寫（D -> d）
    # 2. Substring(2) 去掉前面的 "D:"，並用 -replace '\\', '/' 把所有反斜線換成正斜線
    $wslRepo = '/mnt/' + $RepoRoot.Substring(0, 1).ToLowerInvariant() + ($RepoRoot.Substring(2) -replace '\\', '/')

    # 組合要交給 WSL bash 執行的指令字串：
    # 註：在 PowerShell 雙引號內，反引號（`）是跳脫字元：`" 代表字面雙引號、`$ 代表字面 $（不要讓 PowerShell 提前展開，留給 WSL bash 展開）
    # 內容依序為：載入 nvm 以啟用 Node 24 -> 切換到專案目錄 -> 執行 npm run build 與 prepare-desktop.ts
    $bashCmd = "export NVM_DIR=`"`$HOME/.nvm`"; [ -s `"`$NVM_DIR/nvm.sh`" ] && . `"`$NVM_DIR/nvm.sh`"; cd '$wslRepo' && npm run build && node scripts/prepare-desktop.ts"

    # 透過 wsl.exe 呼叫 WSL 的 bash 執行上述指令
    wsl.exe -e bash -lc $bashCmd
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
}

# 進入第二階段：回到 Windows 原生環境，用 Rust + Tauri v2 編譯執行檔並封裝安裝包
Write-Host '[desktop] 使用 Windows 原生 Tauri v2 編譯並封裝桌面應用程式...'
Push-Location $RepoRoot
try {
  if ($DebugBuild) {
    # 除錯模式：編譯快、不產生 NSIS / MSI 安裝檔
    cargo tauri build --debug --no-bundle
  } else {
    # 正式發行模式：啟用 Release 最佳化，並打包出 .exe（NSIS）與 .msi 安裝檔
    cargo tauri build
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}

# 全部步驟都以退出碼 0 成功結束，印出安裝檔產出路徑
Write-Host '[desktop] 建置完成！安裝檔位於 src-tauri\target\release\bundle\'
