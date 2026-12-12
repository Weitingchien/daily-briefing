import type {
  Edition,
  NewsItem,
  ResearchItem,
} from '../shared/edition'
import { collectNews, collectResearch } from './briefing-model'

export {
  collectNews,
  collectResearch,
  formatEditionDate,
  formatShortDate,
} from './briefing-model'

export type {
  Edition,
  Highlight,
  NewsCategory,
  NewsItem,
  ResearchCategory,
  ResearchItem,
} from '../shared/edition'

const deepSeekR1: ResearchItem = {
  id: 'deepseek-r1',
  title: 'DeepSeek-R1：用強化學習推進推理能力',
  originalTitle: 'DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning',
  source: 'arXiv',
  publishedOn: '2025-01-22',
  url: 'https://arxiv.org/abs/2501.12948',
  category: '預印本',
  summary: '研究以大規模強化學習培養模型的逐步推理，並公開多個蒸餾版本，讓較小模型也能承接推理能力。',
  finding: '蒸餾後的小型模型在多項數學與程式任務上明顯提升，顯示推理軌跡可有效轉移。',
  limitation: '技術報告仍以基準測試為主；長篇輸出也可能混用語言，真實情境的可靠度仍待驗證。',
  codeUrl: 'https://github.com/deepseek-ai/DeepSeek-R1',
}

const sweBench: ResearchItem = {
  id: 'swe-bench',
  title: 'SWE-bench：用真實 GitHub 問題檢驗程式代理',
  originalTitle: 'SWE-bench: Can Language Models Resolve Real-World GitHub Issues?',
  source: 'ICLR 2024',
  publishedOn: '2023-10-10',
  url: 'https://arxiv.org/abs/2310.06770',
  category: '會議論文',
  summary: '資料集把 issue、程式庫與測試綁在一起，要求模型產生能通過既有測試的修補程式。',
  finding: '即使能閱讀完整 repository，早期最佳模型成功解決的問題比例仍偏低，凸顯軟體維護的長程脈絡難題。',
  limitation: '資料偏向開源 Python 專案，測試通過也不代表修補程式已涵蓋所有產品需求。',
  codeUrl: 'https://github.com/SWE-bench/SWE-bench',
}

const alphaFold3: ResearchItem = {
  id: 'alphafold-3',
  title: 'AlphaFold 3 擴展至蛋白質與分子交互作用',
  originalTitle: 'Accurate structure prediction of biomolecular interactions with AlphaFold 3',
  source: 'Nature',
  publishedOn: '2024-05-08',
  url: 'https://www.nature.com/articles/s41586-024-07487-w',
  category: '研究更新',
  summary: '新版模型以統一架構預測蛋白質、核酸、小分子與離子的結構和交互作用。',
  finding: '在多類分子交互作用基準上，模型相較專用方法呈現更高或相近的準確度。',
  limitation: '模型仍會產生不合理結構，且論文發表時完整訓練程式與權重並未全面開放。',
}

const llama3: ResearchItem = {
  id: 'llama-3-herd',
  title: 'Llama 3 模型家族的訓練與安全設計',
  originalTitle: 'The Llama 3 Herd of Models',
  source: 'arXiv',
  publishedOn: '2024-07-31',
  url: 'https://arxiv.org/abs/2407.21783',
  category: '預印本',
  summary: '技術報告整理資料、規模化訓練、長上下文與安全微調，涵蓋最高 405B 參數的模型。',
  finding: '以高品質資料和後訓練流程，開放權重模型在多項知識、推理與工具使用任務上縮小差距。',
  limitation: '報告中的評估仍以英文與靜態基準為主，部署成本及特定語言表現差異顯著。',
  codeUrl: 'https://github.com/meta-llama/llama3',
}

const typescriptNative: NewsItem = {
  id: 'typescript-native',
  title: 'TypeScript 啟動原生移植，建置速度瞄準 10 倍提升',
  source: 'Microsoft TypeScript Blog',
  publishedOn: '2025-03-11',
  url: 'https://devblogs.microsoft.com/typescript/typescript-native-port/',
  category: '軟體工程',
  summary: 'Microsoft 宣布以 Go 重寫 TypeScript 編譯器與語言服務，計畫逐步提供相容的原生版本。',
  impact: '大型專案可望明顯縮短型別檢查與編輯器啟動時間，但團隊仍需留意移植期間的相容差異。',
}

const openAIResponses: NewsItem = {
  id: 'openai-responses',
  title: 'OpenAI 推出 Responses API 與內建代理工具',
  source: 'OpenAI',
  publishedOn: '2025-03-11',
  url: 'https://openai.com/index/new-tools-for-building-agents/',
  category: 'AI',
  summary: 'Responses API 整合網頁搜尋、檔案搜尋與電腦操作，並搭配 Agents SDK 建立代理工作流。',
  impact: '開發者能用較少的協調程式碼串接模型與工具，同時必須重新檢視權限、稽核和失敗復原。',
}

const react19: NewsItem = {
  id: 'react-19',
  title: 'React 19 正式版加入 Actions 與 Server Components 支援',
  source: 'React Blog',
  publishedOn: '2024-12-05',
  url: 'https://react.dev/blog/2024/12/05/react-19',
  category: '軟體工程',
  summary: 'React 19 將 Actions、表單狀態、use API 與新的伺服器端能力帶入穩定版本。',
  impact: '應用可簡化非同步表單與樂觀更新，但升級前仍應檢查棄用項目及框架對 Server Components 的支援。',
}

const nvidiaBlackwell: NewsItem = {
  id: 'nvidia-blackwell',
  title: 'NVIDIA 發表 Blackwell AI 運算平台',
  source: 'NVIDIA Newsroom',
  publishedOn: '2024-03-18',
  url: 'https://nvidianews.nvidia.com/news/blackwell-ai-computing-platform',
  category: '科技',
  summary: 'Blackwell GPU 平台鎖定大規模生成式 AI 訓練與推論，並以新互連和 Transformer 引擎提高效率。',
  impact: '企業部署大型模型的吞吐與能源效率可望改善，但供應、機房整合和總持有成本仍是關鍵。',
}

export const editions: Edition[] = [
  {
    date: '2026-11-26',
    title: '推理模型落地，開發工具轉向原生效能',
    intro: '本期聚焦可蒸餾的推理能力、TypeScript 原生移植，以及更完整的 AI 代理開發介面。',
    highlights: [
      {
        kind: 'research',
        id: 'deepseek-r1',
        title: deepSeekR1.title,
        summary: '強化學習形成的推理軌跡，能透過蒸餾轉移到更小的模型。',
      },
      {
        kind: 'news',
        id: 'typescript-native',
        title: typescriptNative.title,
        summary: 'Go 原生移植讓大型 TypeScript 專案迎來顯著的效能改善空間。',
      },
      {
        kind: 'news',
        id: 'openai-responses',
        title: openAIResponses.title,
        summary: '單一 API 整合模型與常用工具，代理應用的安全邊界也更值得關注。',
      },
    ],
    research: [deepSeekR1],
    news: [typescriptNative, openAIResponses],
  },
  {
    date: '2026-11-19',
    title: '從程式代理評測到分子結構預測',
    intro: '本期回看兩項能改變產品評估方式的研究，並整理 React 19 的應用升級重點。',
    highlights: [
      {
        kind: 'research',
        id: 'swe-bench',
        title: sweBench.title,
        summary: '真實 issue 與測試讓程式代理的能力差距更容易被量化。',
      },
      {
        kind: 'research',
        id: 'alphafold-3',
        title: alphaFold3.title,
        summary: '單一模型開始覆蓋更廣泛的生物分子交互作用。',
      },
      {
        kind: 'news',
        id: 'react-19',
        title: react19.title,
        summary: 'Actions 與新 hook 改寫非同步表單和狀態處理方式。',
      },
    ],
    research: [sweBench, alphaFold3],
    news: [react19],
  },
  {
    date: '2026-11-12',
    title: '開放模型擴張，AI 基礎設施同步升級',
    intro: '本期整理 Llama 3 模型家族與 Blackwell 平台，也延續追蹤 React 19 的工程影響。',
    highlights: [
      {
        kind: 'research',
        id: 'llama-3-herd',
        title: llama3.title,
        summary: '405B 模型揭示開放權重路線在資料與後訓練上的規模。',
      },
      {
        kind: 'news',
        id: 'nvidia-blackwell',
        title: nvidiaBlackwell.title,
        summary: '新一代平台把大型生成式 AI 的運算與能源效率列為核心。',
      },
      {
        kind: 'news',
        id: 'react-19',
        title: react19.title,
        summary: '穩定版發布後，團隊可開始規劃相容性驗證與漸進升級。',
      },
    ],
    research: [llama3],
    news: [nvidiaBlackwell, react19],
  },
]

export const latestEdition = editions[0]

export function getEdition(date: string): Edition | undefined {
  return editions.find((edition) => edition.date === date)
}

export const allResearch = collectResearch(editions)

export const allNews = collectNews(editions)

export function filterResearch(category?: string | null): ResearchItem[] {
  if (!category?.trim()) return allResearch

  return allResearch.filter((item) => item.category === category)
}

export function filterNews(category?: string | null): NewsItem[] {
  if (!category?.trim()) return allNews

  return allNews.filter((item) => item.category === category)
}
