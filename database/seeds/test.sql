INSERT INTO briefing_editions (
  edition_date,
  status,
  title,
  intro,
  highlights,
  research,
  news
)
VALUES
  (
    '2026-11-19',
    'published',
    '較早的測試簡報',
    '確認 API 會依版本日期選擇最新一期。',
    $$[
      {"kind":"research","id":"older-research","title":"較早研究","summary":"較早研究摘要。"},
      {"kind":"news","id":"older-news","title":"較早新聞","summary":"較早新聞摘要。"},
      {"kind":"news","id":"older-tools","title":"較早工具新聞","summary":"較早工具摘要。"}
    ]$$::jsonb,
    $$[
      {
        "id":"older-research",
        "title":"較早研究",
        "originalTitle":"Older Research Fixture",
        "source":"Test Journal",
        "publishedOn":"2026-11-18",
        "url":"https://example.com/older-research",
        "category":"研究更新",
        "summary":"較早研究摘要。",
        "finding":"較早研究發現。",
        "limitation":"僅供測試。"
      }
    ]$$::jsonb,
    $$[
      {
        "id":"older-news",
        "title":"較早新聞",
        "source":"Test News",
        "publishedOn":"2026-11-18",
        "url":"https://example.com/older-news",
        "category":"科技",
        "summary":"較早新聞摘要。",
        "impact":"較早新聞影響。"
      },
      {
        "id":"older-tools",
        "title":"較早工具新聞",
        "source":"Test Tools News",
        "publishedOn":"2026-11-18",
        "url":"https://example.com/older-tools",
        "category":"軟體工程",
        "summary":"較早工具摘要。",
        "impact":"較早工具影響。"
      }
    ]$$::jsonb
  ),
  (
    '2026-11-26',
    'published',
    '推理模型落地，開發工具轉向原生效能',
    '本期聚焦可蒸餾的推理能力、TypeScript 原生移植，以及更完整的 AI 代理開發介面。',
    $$[
      {"kind":"research","id":"deepseek-r1","title":"DeepSeek-R1：用強化學習推進推理能力","summary":"強化學習形成的推理軌跡，能透過蒸餾轉移到更小的模型。"},
      {"kind":"news","id":"typescript-native","title":"TypeScript 啟動原生移植，建置速度瞄準 10 倍提升","summary":"Go 原生移植讓大型 TypeScript 專案迎來顯著的效能改善空間。"},
      {"kind":"news","id":"openai-responses","title":"OpenAI 推出 Responses API 與內建代理工具","summary":"單一 API 整合模型與常用工具，代理應用的安全邊界也更值得關注。"}
    ]$$::jsonb,
    $$[
      {
        "id":"deepseek-r1",
        "title":"DeepSeek-R1：用強化學習推進推理能力",
        "originalTitle":"DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning",
        "source":"arXiv",
        "publishedOn":"2025-01-22",
        "url":"https://arxiv.org/abs/2501.12948",
        "category":"預印本",
        "summary":"研究以大規模強化學習培養模型的逐步推理。",
        "finding":"蒸餾後的小型模型在多項任務上明顯提升。",
        "limitation":"真實情境的可靠度仍待驗證。",
        "codeUrl":"https://github.com/deepseek-ai/DeepSeek-R1"
      }
    ]$$::jsonb,
    $$[
      {
        "id":"typescript-native",
        "title":"TypeScript 啟動原生移植，建置速度瞄準 10 倍提升",
        "source":"Microsoft TypeScript Blog",
        "publishedOn":"2025-03-11",
        "url":"https://devblogs.microsoft.com/typescript/typescript-native-port/",
        "category":"軟體工程",
        "summary":"Microsoft 宣布以 Go 重寫 TypeScript 編譯器與語言服務。",
        "impact":"大型專案可望明顯縮短型別檢查與編輯器啟動時間。"
      },
      {
        "id":"openai-responses",
        "title":"OpenAI 推出 Responses API 與內建代理工具",
        "source":"OpenAI",
        "publishedOn":"2025-03-11",
        "url":"https://openai.com/index/new-tools-for-building-agents/",
        "category":"AI",
        "summary":"Responses API 整合網頁搜尋、檔案搜尋與電腦操作。",
        "impact":"開發者能用較少的協調程式碼串接模型與工具。"
      }
    ]$$::jsonb
  ),
  (
    '2026-12-03',
    'draft',
    '尚未發布的測試簡報',
    '日期較新，但 draft 不得由 latest API 回傳。',
    $$[
      {"kind":"research","id":"draft-research","title":"草稿研究","summary":"草稿內容。"},
      {"kind":"news","id":"draft-news","title":"草稿新聞","summary":"草稿內容。"},
      {"kind":"news","id":"draft-tools","title":"草稿工具","summary":"草稿內容。"}
    ]$$::jsonb,
    '[]'::jsonb,
    '[]'::jsonb
  );
