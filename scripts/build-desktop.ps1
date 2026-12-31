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

# $PSScriptRoot 是內建變數，代表「這支 .ps1 腳本所在的資料夾」（例如 C:\path\to\daily-briefing\scripts）
# Join-Path 串接 '..' 回到上一層，Resolve-Path 轉成乾淨的絕對路徑（例如 C:\path\to\daily-briefing）
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

# $env: 開頭代表「作業系統環境變數」
# 把 Rust 的 Cargo 工具目錄（%USERPROFILE%\.cargo\bin）暫時加到 PATH 最前面，確保找得到 rustc 與 cargo-tauri
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"

# 檢查 Rust 編譯器版本（src-tauri/Cargo.toml 使用 edition = "2024"，需要 Rust 1.85.0 以上）
if (-not (Get-Command rustc -ErrorAction SilentlyContinue)) {
  throw '找不到 rustc。請先安裝 Rust 1.85.0 以上版本（https://rustup.rs/），並重新開啟終端機。'
}
$rustcVersionOutput = (& rustc --version 2>&1 | Out-String).Trim()
if ($rustcVersionOutput -notmatch 'rustc\s+(\d+)\.(\d+)\.(\d+)') {
  throw "無法解析 rustc 版本輸出：$rustcVersionOutput。請確認已安裝 Rust 1.85.0 以上版本。"
}
$rustcVersion = [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])"
if ($rustcVersion -lt [version]'1.85.0') {
  throw "偵測到 Rust 版本為 $rustcVersion，但本專案需要 1.85.0 以上版本。請先執行：rustup update stable"
}

# Get-Command 用來檢查指令是否存在（相當於 Linux 的 command -v）
# -ErrorAction SilentlyContinue 表示找不到時先不要噴紅字，交給 if (-not ...) 自己處理
if (-not (Get-Command cargo-tauri -ErrorAction SilentlyContinue)) {
  # throw 會拋出錯誤並直接中止腳本，提示使用者安裝 Tauri v2 CLI
  throw '找不到 cargo-tauri。請先執行：cargo install tauri-cli --version "^2" --locked'
}

# 如果沒有傳入 -SkipFrontendBuild，就執行「建置前端 + 打包後端資源 + 下載驗證 Node 24」
if (-not $SkipFrontendBuild) {
  $nodeModulesDir = Join-Path $RepoRoot 'node_modules'
  if (-not (Test-Path $nodeModulesDir)) {
    throw '找不到 node_modules。請先使用 Node.js 24 執行 npm ci 安裝相依套件後，再重新執行此腳本。'
  }

  # 依平台版 @esbuild 精準判斷 node_modules 是在 Windows 還是 Linux／WSL 安裝
  $hasWinEsbuild = (Test-Path (Join-Path $nodeModulesDir '@esbuild\win32-x64')) -or (Test-Path (Join-Path $nodeModulesDir '@esbuild\win32-arm64'))
  $hasLinuxEsbuild = (Test-Path (Join-Path $nodeModulesDir '@esbuild\linux-x64')) -or (Test-Path (Join-Path $nodeModulesDir '@esbuild\linux-arm64'))

  if ($hasWinEsbuild) {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
      throw '偵測到 Windows 版 node_modules，但找不到 Windows 本機 node 指令。請先安裝 Node.js 24 並加入 PATH。'
    }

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
  } elseif ($hasLinuxEsbuild) {
    if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
      throw '偵測到 Linux 版 node_modules，但找不到 wsl.exe。請安裝 WSL，或改在 Windows 本機使用 Node.js 24 重新執行 npm ci。'
    }

    # node_modules 是在 WSL Linux 環境透過 npm ci 安裝的（例如 /mnt/c/path/to/daily-briefing）
    Write-Host '[desktop] 偵測到 Linux 版 node_modules，透過 WSL Node 24 建置前端並打包後端資源...'

    # 使用 wsl.exe --cd 直接切換工作目錄，且 $bashScript 不含雙引號，
    # 避免 Windows PowerShell 5.1 剝除內嵌雙引號導致含空白或單引號的路徑執行失敗
    $bashScript = 'export NVM_DIR=$HOME/.nvm; if [[ -s $NVM_DIR/nvm.sh ]]; then source $NVM_DIR/nvm.sh; fi; npm run build && node scripts/prepare-desktop.ts'
    wsl.exe --cd $RepoRoot -e bash -lc $bashScript
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } else {
    throw 'node_modules 缺少對應平台的 @esbuild 套件，或安裝狀態不完整。請先使用 Node.js 24 重新執行 npm ci。'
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
