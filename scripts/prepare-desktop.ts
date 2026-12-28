// 桌面版打包前置腳本（語言：TypeScript，Node.js 24 可直接執行 .ts 檔）
// 核心工作：
// 1) 檢查前端 dist/ 是否已編譯完成
// 2) 用 esbuild 把後端三個進入點打包成獨立 .mjs 檔（讓其他電腦免裝 node_modules）
// 3) 把前端 dist/、SQL 遷移檔與 compose.yaml 複製進 src-tauri/resources/
// 4) 下載官方 Node 24 Windows 壓縮檔、檢核 SHA-256，並解壓出 node.exe 作為 sidecar

// 引入 Node.js 內建加密模組：用來計算下載檔的 SHA-256 雜湊值做完整性驗證
import { createHash } from 'node:crypto'
// 引入 Node.js 內建檔案系統模組（同步版）：複製、檢查存在、建立資料夾、讀檔、刪檔、寫檔
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
// 引入路徑模組：跨平台安全組裝與解析資料夾路徑（自動處理 / 與 \）
import path from 'node:path'
// 引入 URL 工具：把 ESM 的 `file:///...` 轉成本機檔案路徑
import { fileURLToPath } from 'node:url'
// 引入壓縮模組：`inflateRawSync` 用來解壓 ZIP 裡的 DEFLATE 原始壓縮資料
import { inflateRawSync } from 'node:zlib'

// 引入 esbuild 打包函式（專案原本的 Vite 已安裝好 esbuild，不需額外加套件）
import { build } from 'esbuild'

// 計算專案根目錄：import.meta.url 是目前這支檔案的 URL，先轉路徑、取資料夾（scripts/），再往上一層（..）
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 前端建置輸出目錄（npm run build 產生）
const distDir = path.join(repoRoot, 'dist')
// Tauri 桌面版根目錄
const tauriDir = path.join(repoRoot, 'src-tauri')
// Tauri 要封裝進安裝檔的資源目錄（已加入 .gitignore）
const resourcesDir = path.join(tauriDir, 'resources')
// Tauri 要封裝的外部二進位檔（sidecar）目錄（已加入 .gitignore）
const binariesDir = path.join(tauriDir, 'binaries')

// 預設下載的 Node 24 版本；`?.` 是可選鏈結（若環境變數是 undefined 就直接回傳 undefined 不會報錯），`||` 提供預設值
const defaultNodeVersion = process.env.DESKTOP_NODE_VERSION?.trim() || 'v24.24.0'
// Tauri sidecar 檔名規範要求的 Windows x64 目標三元組後綴
const windowsTargetTriple = 'x86_64-pc-windows-msvc'
// 解壓後放置可攜式 node.exe 的目標路徑（Tauri 打包時會自動改回 node.exe）
const nodeSidecarPath = path.join(binariesDir, `node-${windowsTargetTriple}.exe`)
// 紀錄已下載的 Node 版本號，重複建置時若版本一致就可跳過重複下載
const nodeVersionStampPath = path.join(binariesDir, '.node-version')

// 注入到打包後 .mjs 檔最上方的相容程式碼（banner）：
// 因為部分底層套件（如 pg）內部仍會呼叫舊式 CommonJS 的 require()，在 ESM 格式裡先用 createRequire 補回 require
const esmRequireBanner =
  "import { createRequire as __bundleCreateRequire } from 'node:module';"
  + ' const require = __bundleCreateRequire(import.meta.url);'

// 【TS 語法】`: void` 表示此函式「不回傳任何值」（只做檢查，沒通過就直接 throw 拋錯）
function assertFrontendBuilt(): void {
  // 組出 dist/index.html 的完整路徑
  const indexHtml = path.join(distDir, 'index.html')
  // 若檔案不存在，代表還沒跑過 npm run build，直接中斷並給出明確提示
  if (!existsSync(indexHtml)) {
    throw new Error('dist/index.html not found. Run `npm run build` before preparing desktop resources.')
  }
}

// 【TS 語法】`async function ...(): Promise<void>`：
// async 函式一律回傳 Promise；`<void>` 是泛型參數，表示這個非同步任務完成後不回傳額外資料
async function bundleBackendScripts(): Promise<void> {
  // 打包後的後端 .mjs 輸出目錄（src-tauri/resources/server/）
  const outDir = path.join(resourcesDir, 'server')
  // 遞迴建立目錄（若已存在則不報錯）
  mkdirSync(outDir, { recursive: true })

  // 【TS 語法】`Array<{ input: string; output: string }>` 是型別標註：
  // 宣告 entries 是一個陣列，裡面每個元素都必須是包含字串屬性 `input` 和 `output` 的物件（寫錯屬性名或型別會立刻報錯）
  const entries: Array<{ input: string; output: string }> = [
    // 本機 HTTP API（含靜態前端托管）
    { input: path.join(repoRoot, 'server', 'index.ts'), output: path.join(outDir, 'api.mjs') },
    // 本機 MCP 伺服器（給 Antigravity 每日排程連線）
    { input: path.join(repoRoot, 'server', 'mcp', 'index.ts'), output: path.join(outDir, 'mcp.mjs') },
    // 資料庫結構遷移腳本
    { input: path.join(repoRoot, 'server', 'scripts', 'migrate.ts'), output: path.join(outDir, 'migrate.mjs') },
  ]

  // 逐一用 esbuild 將三個 TypeScript 進入點與其 JS 相依套件打包成單一 .mjs 檔
  for (const entry of entries) {
    // await 等待非同步打包完成再處理下一個
    await build({
      // 打包起點檔案
      entryPoints: [entry.input],
      // 產出的單一檔案路徑
      outfile: entry.output,
      // true 表示把所有 import 進來的模組（例如 pg、zod、MCP SDK）一起收進單一檔案
      bundle: true,
      // 目標執行環境是 Node.js（保留 node:http、node:fs 等內建模組不打包）
      platform: 'node',
      // 輸出為現代 ES Module（.mjs）格式
      format: 'esm',
      // 依 Node 24 語法能力輸出（不做多餘的舊語法降級）
      target: 'node24',
      // 排除含原生 C++ `.node` 二進位檔的選用伺服器端語音套件（桌面版已在瀏覽器端使用 WebGPU Kokoro-82M）
      external: ['kokoro-js', 'onnxruntime-node', 'sharp'],
      // 不產生 sourcemap 以縮小桌面安裝檔體積
      sourcemap: false,
      // 移除冗長授權註解以縮小體積
      legalComments: 'none',
      // 在每個產出的 .mjs 最前面插入 createRequire 相容補丁
      banner: { js: esmRequireBanner },
    })
  }
}

// 複製前端靜態檔、SQL 遷移檔與 docker compose 設定到 Tauri 資源目錄
function copyStaticResources(): void {
  // 定義三個複製目標路徑
  const targetDist = path.join(resourcesDir, 'dist')
  const targetMigrations = path.join(resourcesDir, 'database', 'migrations')
  const targetCompose = path.join(resourcesDir, 'compose.yaml')

  // 先清除舊的 dist 與 migrations，避免殘留上一次建置被刪掉的舊檔案
  rmSync(targetDist, { recursive: true, force: true })
  rmSync(targetMigrations, { recursive: true, force: true })

  // 遞迴複製最新的前端編譯檔、SQL 遷移檔與 compose.yaml
  cpSync(distDir, targetDist, { recursive: true })
  cpSync(path.join(repoRoot, 'database', 'migrations'), targetMigrations, { recursive: true })
  cpSync(path.join(repoRoot, 'compose.yaml'), targetCompose)
}

// 從記憶體中的 ZIP 檔案（zipBuffer）精準抽出結尾符合 suffix（例如 '/node.exe'）的單一檔案
// 優點：完全只用 Node.js 內建 API，在 Windows 和 Linux/WSL 都不用依賴外部 unzip 指令
// 【TS 語法】`(zipBuffer: Buffer, suffix: string): Buffer`：
// 限制第一個參數必為二進位 Buffer、第二個必為字串，函式最終也必回傳一個 Buffer
function extractEntryFromZip(zipBuffer: Buffer, suffix: string): Buffer {
  // ZIP 檔尾有「中央目錄結束紀錄（EOCD）」，最多位於尾端 65,557 bytes 內（65_557 的底線是數字千分位視覺分隔符）
  const minEocdOffset = Math.max(0, zipBuffer.length - 65_557)
  // `let` 宣告可重新賦值的變數（與 `const` 不可變相對）；預設 -1 代表尚未找到
  let eocdOffset = -1
  // 從檔案倒數第 22 byte 往前掃描，尋找 ZIP EOCD 的固定簽章 0x06054b50（"PK\x05\x06"）
  for (let offset = zipBuffer.length - 22; offset >= minEocdOffset; offset -= 1) {
    // readUInt32LE：以小端序（Little-Endian）讀取 4 bytes 無號整數
    if (zipBuffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset
      break
    }
  }
  // 若找不到簽章，代表下載到的不是合法 ZIP 檔
  if (eocdOffset < 0) {
    throw new Error('Downloaded Node archive is not a valid ZIP file (missing EOCD).')
  }

  // 依 ZIP 規範，從 EOCD 偏移 +12 讀出「中央目錄總大小」、+16 讀出「中央目錄起始位置」
  const centralDirSize = zipBuffer.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  // cursor 作為掃描中央目錄每筆檔案條目的游標位置
  let cursor = centralDirOffset
  // 中央目錄的結束邊界
  const centralDirEnd = centralDirOffset + centralDirSize

  // 逐筆掃描 ZIP 內的檔案清單
  while (cursor < centralDirEnd) {
    // 驗證每筆中央目錄條目開頭的固定簽章 0x02014b50（"PK\x01\x02"）
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Corrupted ZIP central directory entry.')
    }
    // 讀取這筆檔案的壓縮方式（0=無壓縮、8=DEFLATE）、壓縮後大小、解壓後原始大小
    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10)
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20)
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24)
    // 讀取檔名長度、額外欄位長度、註解長度（用來算出檔名範圍與跳到下一筆條目）
    const fileNameLength = zipBuffer.readUInt16LE(cursor + 28)
    const extraLength = zipBuffer.readUInt16LE(cursor + 30)
    const commentLength = zipBuffer.readUInt16LE(cursor + 32)
    // 讀取這個檔案本體（Local File Header）在 ZIP 裡的起始偏移位置
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42)
    // 從偏移 +46 切出檔名字節並解碼為 UTF-8 字串
    const fileName = zipBuffer.subarray(cursor + 46, cursor + 46 + fileNameLength).toString('utf8')

    // 若這筆檔案名稱以目標後綴結尾（例如 "node-v24.24.0-win-x64/node.exe" 符合 "/node.exe"）
    if (fileName.endsWith(suffix)) {
      // 驗證本地檔案標頭簽章 0x04034b50（"PK\x03\x04"）
      if (zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error(`Invalid local file header for ${fileName}.`)
      }
      // 計算實際壓縮資料的起點（固定 30 bytes 標頭 + 檔名長度 + 額外欄位長度）
      const localNameLength = zipBuffer.readUInt16LE(localHeaderOffset + 26)
      const localExtraLength = zipBuffer.readUInt16LE(localHeaderOffset + 28)
      const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength
      // 切出壓縮後的原始資料區段（零複製視圖）
      const compressedData = zipBuffer.subarray(dataStart, dataStart + compressedSize)

      // 【TS 語法】`let output: Buffer` 先宣告變數型別為 Buffer，稍後在 if/else 分支賦值（TS 會檢查所有路徑都有賦值）
      let output: Buffer
      if (compressionMethod === 0) {
        // 0 = 未壓縮（STORE），直接複製出獨立 Buffer
        output = Buffer.from(compressedData)
      } else if (compressionMethod === 8) {
        // 8 = 標準 DEFLATE 壓縮，用 Node 內建 zlib 同步解壓還原
        output = inflateRawSync(compressedData)
      } else {
        throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${fileName}.`)
      }

      // 雙重確認解壓出來的位元組長度與 ZIP 標頭記載的原始大小完全相符
      if (output.length !== uncompressedSize) {
        throw new Error(`Extracted ${fileName} size mismatch (${output.length} != ${uncompressedSize}).`)
      }
      // 回傳還原後的 node.exe 二進位內容
      return output
    }

    // 不是目標檔案，游標往前移動到下一筆中央目錄條目
    cursor += 46 + fileNameLength + extraLength + commentLength
  }

  // 掃完整份 ZIP 都沒找到目標檔案時拋出錯誤
  throw new Error(`Entry ending with "${suffix}" was not found in the Node ZIP archive.`)
}

// 下載指定版本的官方 Node Windows 壓縮檔、驗證 SHA-256 並取出 node.exe
// 【TS 語法】`version: string` 限制參數必須是字串，回傳型別為非同步 `Promise<void>`
async function ensureNodeSidecar(version: string): Promise<void> {
  // 確保 src-tauri/binaries/ 目錄存在
  mkdirSync(binariesDir, { recursive: true })

  // 三元運算子（條件 ? 成立值 : 不成立值）：讀取版本標記檔內容，不存在則為空字串
  const existingStamp = existsSync(nodeVersionStampPath)
    ? readFileSync(nodeVersionStampPath, 'utf8').trim()
    : ''
  // 若已存在同版本的 node.exe sidecar 就直接沿用，省去重複下載 ~30MB
  if (existingStamp === version && existsSync(nodeSidecarPath)) {
    console.log(`[desktop] Portable Node ${version} sidecar already prepared.`)
    return
  }

  // 使用反引號模板字串（`${...}`）組出官方檔名與下載根網址
  const archiveName = `node-${version}-win-x64.zip`
  const baseUrl = `https://nodejs.org/dist/${version}`
  console.log(`[desktop] Fetching official SHA-256 checksums for Node ${version}...`)

  // 向 nodejs.org 下載該版本的官方 SHA-256 校驗總表
  const sumsResponse = await fetch(`${baseUrl}/SHASUMS256.txt`)
  if (!sumsResponse.ok) {
    throw new Error(`Failed to fetch Node SHASUMS256.txt (HTTP ${sumsResponse.status}).`)
  }
  const sumsText = await sumsResponse.text()
  // 將文字依換行拆成陣列，找出結尾對應目標 zip 檔名的那一列
  // `(line) => ...` 是箭頭函式（TS 會自動推斷 line 型別為 string）
  const checksumLine = sumsText
    .split(/\r?\n/)
    .find((line) => line.trim().endsWith(`  ${archiveName}`))
  // 從該列切出最前面的 64 碼 SHA-256 雜湊值並轉小寫（連續使用 `?.` 防止找不到時拋出 TypeError）
  const expectedSha256 = checksumLine?.trim().split(/\s+/)[0]?.toLowerCase()
  // 用正規表達式確認確實是 64 碼合法十六進位字串
  if (!expectedSha256 || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new Error(`Could not find SHA-256 checksum for ${archiveName}.`)
  }

  // 下載官方 Node 24 Windows x64 壓縮檔
  console.log(`[desktop] Downloading ${archiveName} from nodejs.org...`)
  const zipResponse = await fetch(`${baseUrl}/${archiveName}`)
  if (!zipResponse.ok) {
    throw new Error(`Failed to download ${archiveName} (HTTP ${zipResponse.status}).`)
  }
  // 把 HTTP 回應的二進位陣列（ArrayBuffer）轉為 Node.js Buffer
  const zipBuffer = Buffer.from(await zipResponse.arrayBuffer())
  // 計算剛下載檔案的實際 SHA-256 雜湊值
  const actualSha256 = createHash('sha256').update(zipBuffer).digest('hex')
  // 比對官方雜湊值，若不符（下載損毀或遭竄改）立即中止不解壓
  if (actualSha256 !== expectedSha256) {
    throw new Error(`SHA-256 mismatch for ${archiveName}: expected ${expectedSha256}, got ${actualSha256}.`)
  }

  console.log(`[desktop] Verified SHA-256 (${actualSha256.slice(0, 12)}...). Extracting node.exe...`)
  // 驗證通過後，只從 ZIP 中抽出單一執行檔 node.exe
  const nodeExe = extractEntryFromZip(zipBuffer, '/node.exe')
  // 寫入 src-tauri/binaries/node-x86_64-pc-windows-msvc.exe
  writeFileSync(nodeSidecarPath, nodeExe)
  // 寫入版本標記檔供下次建置快取判斷
  writeFileSync(nodeVersionStampPath, `${version}\n`, 'utf8')
  console.log(`[desktop] Sidecar ready: ${path.relative(repoRoot, nodeSidecarPath)} (${(nodeExe.length / 1024 / 1024).toFixed(1)} MB)`)
}

// 主執行流程：依序確認前端 -> 打包後端 -> 複製資源 -> 準備可攜式 Node 24
async function main(): Promise<void> {
  // 檢查命令列參數是否帶入 `--skip-node`（需要時可跳過 Node 下載）
  const skipNode = process.argv.includes('--skip-node')
  // 步驟 1：確認 dist/index.html 存在 (檢查前端有沒有編譯好)
  assertFrontendBuilt()
  // 確保資源根目錄存在
  mkdirSync(resourcesDir, { recursive: true }) // # recursive 會在上層資料夾不存在時，也會自動一路補建，並且資料夾已經存在時不會報錯

  // 步驟 2：打包後端 api.mjs、mcp.mjs、migrate.mjs
  console.log('[desktop] Bundling backend scripts (api.mjs, mcp.mjs, migrate.mjs)...')
  await bundleBackendScripts()

  // 步驟 3：複製前端、SQL 遷移檔與 compose.yaml
  console.log('[desktop] Copying built frontend, SQL migrations, and compose.yaml...')
  copyStaticResources()

  // 步驟 4：下載並檢核官方 Node 24 sidecar
  if (!skipNode) {
    await ensureNodeSidecar(defaultNodeVersion)
  }

  console.log('[desktop] Desktop resources prepared successfully.')
}

// 執行主函式並統一攔截任何未處理的錯誤：
// 【TS 語法】`error: unknown` 是 TypeScript 嚴格模式的安全寫法：
// 在 JS 裡任何東西都可能被 throw（不一定是 Error 物件），所以先標記為 unknown（未知型別），
// 再透過 `error instanceof Error` 做「型別縮小（Type Narrowing）」，通過後 TS 才允許安全讀取 `error.message`
main().catch((error: unknown) => {
  console.error(`[desktop] ${error instanceof Error ? error.message : String(error)}`)
  // 設定非 0 退出碼，通知外層建置腳本（如 build-desktop.ps1）此步驟已失敗
  process.exitCode = 1
})
