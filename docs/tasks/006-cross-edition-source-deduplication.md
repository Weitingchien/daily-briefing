# 006：跨版本來源去重

> **歷史設計紀錄**：本文件為早期開發階段（001–008）的規格紀錄，僅供了解開發脈絡參考。現行系統架構、API、MCP 工具與操作契約請以 [技術參考](../reference.md) 為準。

## 目標

在既有 published edition 寫入流程加入跨日期的來源硬去重，避免同一篇研究或同一個新聞網址再次發布；同時提供唯讀 preflight，讓 ChatGPT 在建立完整 `Edition` 前先排除已使用的來源。MCP 仍只透過 API 操作，PostgreSQL 是硬去重的權威來源。

```text
ChatGPT
  -> check_briefing_service
  -> check_briefing_sources
  -> 語意去重與內容選擇
  -> publish_briefing
  -> 本機 API
  -> 本機 PostgreSQL
```

## 內容與發布規則

- `highlights` 接受一至三筆；每筆仍須以唯一的 `(kind, id)` 引用同一份 body 中的 research 或 news。
- research 與 news 各最多十筆，沒有最低筆數；不得為了湊滿十筆而重用歷史內容。
- 當天有一筆以上合格的新內容時，可依內容數量選出一至三筆 highlights。
- 當天沒有合格的新內容時，排程應回報 skipped／no new content，不呼叫 `publish_briefing`，也不建立空白或占位 edition。
- API 不負責搜尋內容，也不以 `publishedOn` 強制最近七天或二十四小時等候選視窗；這些新鮮度條件屬於排程 prompt 的選取規則。

## 硬去重與語意去重

硬去重是伺服器與 PostgreSQL 可驗證的保證：

- published edition 中已出現的 canonical source identity 不得在其他日期再次發布。
- arXiv 的相同論文 ID 永久視為同一來源；`v1`、`v2` 等版本尾碼不建立新身分。
- 一般研究與新聞使用保守正規化後的 HTTP(S) URL 作為來源身分。
- 同日期、完全相同內容的重送仍是 `unchanged`，不會被跨日期去重破壞。
- 任一來源重複時拒絕整期寫入；edition 與來源 claim 必須原子完成，不得部分寫入。

語意去重是 ChatGPT 在候選選擇階段的最佳努力：

- 不同網址若報導同一事件，應只保留資訊最完整、最接近原始來源的一則。
- 轉載、改標題、論文的 DOI／會議版本或不同站點鏡像不一定具有相同 canonical URL，不能宣稱由資料庫百分之百辨識。
- 語意判斷不得取代硬去重；`publish_briefing` 仍會在交易內重新檢查來源，以處理 preflight 後的並行寫入。

## URL 與 arXiv 正規化

一般 URL 採保守規則，避免把實際不同的資源錯判為相同：

- 只接受 `http` 或 `https`，將 scheme 與 hostname 轉為小寫，移除預設 port 與 fragment。
- 統一非根路徑的尾斜線。
- 移除 `utm_*`、`fbclid`、`gclid`、`dclid`、`msclkid`、`mc_cid` 與 `mc_eid` 追蹤參數，其他 query pair 保留並排序。
- 保留 `http`／`https`、有無 `www`、path 大小寫與非追蹤 query 的差異。
- 不發出外部 request、不跟隨 redirect，也不根據網頁內容猜測 canonical URL。

arXiv URL 只對官方 `arxiv.org`、`www.arxiv.org` 與 `export.arxiv.org` 的 `/abs/`、`/pdf/` 或 `/html/` 路徑做論文 ID 歸一化；移除 `.pdf` 與尾端 `vN`，新式與舊式 arXiv ID 都必須保持可辨識。其他 host 即使看似 arXiv 鏡像，也只套用一般 URL 規則。

## API 契約

### 來源 preflight

`POST /api/briefing-sources/check` 使用與寫入 API 相同的 Bearer token，request 是 strict object：

```json
{
  "urls": [
    "https://arxiv.org/abs/2601.00001v2",
    "https://example.com/news?id=1&utm_source=daily"
  ]
}
```

- `urls` 必須包含一至四十個互不相同的 HTTP(S) URL，不接受未知欄位。
- 成功回 `200` 與 `{ "used": boolean[] }`；每個 boolean 與輸入 URL 同位置，陣列長度也相同。
- `true` 只表示該 canonical source identity 已被 published edition 使用；回應不包含原 URL、既有 edition 日期或內容。
- preflight 是時間點查詢，不會保留來源；`false` 不保證稍後發布一定成功。
- 無效輸入回 `422 INVALID_BRIEFING_SOURCES`，PostgreSQL 不可用時回 sanitized `503`。

### 發布

`POST /api/briefings` 保持既有授權與 strict `Edition` 契約，並在同一個資料庫交易內建立 edition 與來源 claims：

- 新增成功回 `201`；同日期、同內容重送回 `200`。
- 同日期已有不同內容或 draft 時回 `409 BRIEFING_CONFLICT`。
- 跨日期來源已被使用時回 `409 BRIEFING_SOURCE_CONFLICT`。
- 衝突回應不得揭露既有 edition、URL、來源 claim 或其他敏感內容。

## MCP 工具契約

| 工具 | 輸入 | 結果 |
| --- | --- | --- |
| `check_briefing_service` | 空物件 | API 與資料庫可用時回 `ready: true` |
| `check_briefing_sources` | `{ "urls": string[1..40] }` | 成功回 `status: "ok"` 與對位的 `used`；設定或服務失敗回固定錯誤狀態 |
| `publish_briefing` | `{ "edition": Edition }` | 回 `created`、`unchanged`、`conflict` 或 `duplicate_source` 與日期 |

`check_briefing_sources` 是 read-only、non-destructive、idempotent、closed-world。成功 structured result 是 `{ "status": "ok", "used": boolean[] }`；`configuration_error` 或 `unavailable` 使用空的 `used` 並設 `isError: true`。`publish_briefing` 遇到 `BRIEFING_SOURCE_CONFLICT` 時以非 error 的 `duplicate_source` structured result 回報，不洩漏哪一期曾使用該來源。

## 資料庫與 migration

`002_add_briefing_source_claims.sql` 建立 `briefing_source_claims`，以 canonical source identity 的唯一約束提供跨日期與並行安全性。Migration 會為既有 published editions 回填 claims；如果歷史資料已包含 canonical 重複來源，唯一約束會讓 migration 完整 rollback。Migration 不會自動挑選保留哪一筆，也不會刪除或改寫 edition；必須停止、人工檢查並決定處理方式後再重新執行。成功套用後不得再新增相同來源。

相同來源的並行發布只能有一個成功。失敗的交易不得留下 edition 或孤立 claim；draft 不屬於已發布來源，不應單獨占用跨日期 claim。

## 建議排程流程

1. 呼叫 `check_briefing_service`；服務不可用時停止並回報。
2. 依排程 prompt 搜尋最新候選，不使用過去摘要補足數量。
3. 將候選 URL 分批傳給 `check_briefing_sources`，移除 `used: true` 的來源。
4. 對剩餘候選做同事件、轉載與高度相似內容的語意去重。
5. research 與 news 各保留最多十筆；若總數為零則跳過發布。
6. 依實際內容選一至三筆 highlights，呼叫 `publish_briefing`。
7. `duplicate_source` 或 `conflict` 都停止該次發布並回報，不以相同 payload 盲目重試。

## 驗收條件

- 一、二、三筆 highlights 都可通過 API 與 MCP；零筆及四筆會在寫入前被拒絕。
- research 與 news 各可少於十筆，超過十筆仍被拒絕。
- 一般 URL 的明定正規化變形會命中同一 claim；保留差異的 URL 不會被過度合併。
- arXiv `/abs/`、`/pdf/`、`/html/`、`.pdf` 與不同 `vN` 變形會命中相同論文 ID。
- preflight 的輸出順序與長度固定，且不回傳既有內容；未授權 request 不查詢資料庫。
- 同一期內的重複來源、跨日期重複來源及並行競爭都不會產生部分寫入。
- identical retry 仍為 `unchanged`；日期衝突與來源衝突有不同且穩定的結果。
- MCP 2.0 discovery 與 2025 fallback 都列出目前四個工具，並驗證 annotations、strict schema 與所有結果映射；偏好工具的契約見 [007：本機簡報偏好設定](007-local-briefing-preferences.md)。
- Testcontainers migration／integration tests、MCP isolated tests 與 repository 標準檢查全部通過。

## 不在本階段範圍與停止條件

- 不宣稱語意去重能百分之百辨識不同網址下的同一事件。
- 不自動建立或修改 ChatGPT 的正式每日排程；目前授權只涵蓋本機去重能力與測試。
- 不部署、不操作正式 PostgreSQL、不加入 production secrets，也不把 API 或 MCP 改綁公開介面。
- 若下一步要建立長期自動排程、改變 Tunnel／外掛程式授權、選擇 hosting、TLS 或正式資料庫，必須先停止並取得人工確認。

後續狀態：上述長期排程停止條件已在 2026-12-01 取得使用者另行確認，使用者
並已在 ChatGPT 外部介面更新既有每日排程。Repository 本身仍不建立或管理
該排程，也未因此獲得部署、正式資料庫或其他 secret 操作權限；完整現況見
[端到端運作流程](../architecture/daily-briefing-flow.md)。
