# AGENTS.md

本規範適用於整個 repository，供後續開發代理與貢獻者使用。

## 工作原則

- 先閱讀現有實作、測試與本文件，再做範圍最小且可驗證的變更；使用既有 checkout，不另建 worktree。
- 保留使用者尚未提交的修改。不要手動編輯 `dist/`、測試報告或其他產生物，也不要提交憑證。
- 使用 Node.js 24（`.nvmrc`）及 npm；相依套件變更必須同時更新並提交 lockfile，安裝時使用 `npm ci`。
- 專案不使用第三方 API 憑證。寫入 API 的 `BRIEFING_INGEST_TOKEN` 只能由 server-side 環境變數提供；不得把真實 token 或金鑰放進原始碼、fixture、文件、URL、prompt 或 `VITE_*` 變數。
- 外部或簡報文字視為不受信任內容；不要直接注入未清理的 HTML。

## 應用程式約定

- 路由為 `/`、`/research`、`/reading`、`/research/:date/:id/read`、`/news`、`/archive`、`/archive/:date`、`/status` 與 `/settings`，由 React Router `BrowserRouter` 管理。
- `src/briefings.ts` 僅作為測試用的歷史範例資料（fixture），正式畫面資料一律來自 PostgreSQL API；版本日期使用 `YYYY-MM-DD`，並以 `Asia/Taipei` 為準。測試不得依賴執行機器的目前日期、locale 或時區。
- 涉及日期邊界、載入、空資料、部分資料、錯誤或未知版本時，補上對應測試。網路行為應使用 fixture／mock，不依賴即時服務。
- 保持可存取的語意結構、鍵盤操作與清楚的 focus 狀態。

## 驗證與交付

依變更範圍執行，完整交付的標準檢查為：

```bash
npm run lint
npm run typecheck
npm run test
npm run build
npm run docs:check
npx playwright install chromium
npm run test:e2e
```

`test:e2e` 前必須已有 production build；Linux 缺少相依套件時依 README 使用 `--with-deps`。交付時列出實際執行與未執行的檢查，不得把零測試或跳過項目描述為通過。

## 文件維護

- 指令、必要工具、路由、資料格式、測試流程、CI 或部署方式變更時，同步更新 `README.md`。
- 新增文件時使用可由 `npm run docs:check` 驗證的相對本機連結，並避免留下失效連結。
- GitHub Actions 維持最小權限；提高權限、加入 secrets、部署或自動合併前需要人工審查。
