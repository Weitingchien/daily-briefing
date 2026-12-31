# 008：每日收錄上限

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

讓單機使用者在 `/settings` 分別設定每期最多收錄多少筆研究摘要與科技新聞，
並讓 API、MCP 與排程更新指令使用同一份 PostgreSQL 設定。這是發布上限，
不是必須湊滿的數量，也不是可保證精確筆數的網頁爬蟲設定。

## 固定語意

- `researchPublishLimit` 與 `newsPublishLimit` 都必須是零至十的整數。
- 兩者不可同時為零；若要暫停排程，使用既有的空關鍵字狀態。
- `0` 表示該期不收錄該類內容。其他數字表示整份 edition 的分類上限，
  不是每個關鍵字各自的上限。
- 去重、來源品質或新鮮度不足時可以少於設定值，不使用歷史資料或低品質
  內容補滿。兩類都沒有合格新內容時不建立空白 edition。
- `highlights` 維持依實際內容選出一至三筆，不增加 highlights 數量設定。
- 既有 edition 不受設定變更影響；同日期、同內容重送仍回 `unchanged`。

## 資料庫與 API

新增 `004_add_briefing_publish_limits.sql`，不修改已套用的 `001` 至 `003`。
Migration 在 singleton `briefing_preferences` 加入兩個 `smallint NOT NULL` 欄位，
預設皆為十，以保留升級前的行為，並以 constraint 驗證範圍與至少一項大於零。

`GET` 與 `PUT /api/briefing-preferences` 的 canonical 契約新增：

```json
{
  "keywords": ["AI agents", "PostgreSQL"],
  "researchPublishLimit": 10,
  "newsPublishLimit": 10,
  "scheduleTimezone": "Asia/Taipei",
  "expectedRunTime": "08:00"
}
```

偏好仍以完整取代及單一 transaction 儲存。新 edition 若超過目前分類上限，
API 回既有的 `422 INVALID_BRIEFING`，不寫入 edition 或 source claims。判斷同日
既有內容的 `unchanged`／`conflict` 優先於上限檢查，避免發布後調低設定破壞
安全重送。偏好更新與新一期發布須以資料庫鎖定避免讀到混合設定。

## MCP 與候選數量

`get_briefing_preferences` 成功結果回傳兩個發布上限，並由 MCP 派生唯讀的候選
上限：

```text
publishLimit = 0  -> candidateLimit = 0
publishLimit > 0  -> min(20, max(publishLimit * 2, publishLimit + 5))
```

因此每類最多檢查二十個候選，兩類合計最多四十個，符合
`check_briefing_sources` 的既有 input 上限。候選上限不是使用者設定，也不保證
外部搜尋一定取得相同筆數；它只提供足夠的去重與品質篩選空間。

排程必須依分類候選上限搜尋，經硬去重與語意去重後，再分別截取至發布上限。
若某分類上限為零就略過該分類，且不得以另一分類超額補足。

## 前端

在關鍵字與排程偏好之間新增「每日收錄上限」區塊：

- 「研究摘要（最多）」與「科技新聞（最多）」各接受零至十。
- 說明這是整份簡報的發布上限、結果可能較少，且不會用舊內容補滿。
- 兩者同時為零時在送出前顯示可存取的行內錯誤。
- 儲存期間停用欄位；只有最後一次 canonical 設定可產生排程更新指令。

## 驗收

- Fresh database 與已套用 `001` 至 `003` 的資料庫均能套用 migration；既有
  editions、claims、關鍵字、時間與時區不變，初始上限為十加十。
- API 接受 `0 + N`、`N + 0` 與十的邊界，拒絕 `0 + 0`、負數、小數、超過十、
  缺欄位與未知欄位。
- 新 edition 超過任一上限時完整拒絕；符合上限時成功；降低上限後的相同內容
  重送仍為 `unchanged`。
- 偏好更新與發布並行時只使用其中一份完整設定，不留下部分資料。
- MCP 2026 modern 與 2025 fallback 都回傳發布與候選上限；服務錯誤不洩漏
  偏好或憑證。
- 設定頁涵蓋載入、儲存、非法組合、canonical 回填、dirty copy gate 與排程
  指令；E2E 使用 mock API，不依賴即時資料庫或 ChatGPT。
- 既有來源去重、archive、research、news 與 highlights 行為不回歸。

## 非目標與停止條件

- 不建立本機 crawler，也不保證搜尋到精確數量。
- 不由網站建立、修改或立即執行 ChatGPT Scheduled Task。
- 不改變 `Edition.date`、分類、每類十筆硬上限或 highlights 契約。
- 不部署、不操作正式資料庫，也不把任何 secret 放入設定、MCP payload、
  瀏覽器或文件。
