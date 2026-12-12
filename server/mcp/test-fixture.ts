import type { Edition } from '../edition.ts'

export function makeEdition(): Edition {
  return {
    date: '2026-11-29',
    highlights: [
      {
        id: 'research-1',
        kind: 'research',
        summary: '研究重點。',
        title: '研究標題',
      },
      {
        id: 'news-1',
        kind: 'news',
        summary: 'AI 新聞重點。',
        title: 'AI 新聞',
      },
      {
        id: 'news-2',
        kind: 'news',
        summary: '工程新聞重點。',
        title: '工程新聞',
      },
    ],
    intro: '本期摘要。',
    news: [
      {
        category: 'AI',
        id: 'news-1',
        impact: '影響說明。',
        publishedOn: '2026-11-28',
        source: 'Example News',
        summary: 'AI 新聞摘要。',
        title: 'AI 新聞',
        url: 'https://example.com/news-1',
      },
      {
        category: '軟體工程',
        id: 'news-2',
        impact: '工程影響說明。',
        publishedOn: '2026-11-28',
        source: 'Example Engineering',
        summary: '工程新聞摘要。',
        title: '工程新聞',
        url: 'https://example.com/news-2',
      },
    ],
    research: [{
      category: '預印本',
      finding: '研究發現。',
      id: 'research-1',
      limitation: '研究限制。',
      originalTitle: 'Research title',
      publishedOn: '2026-11-28',
      source: 'Example Research',
      summary: '研究摘要。',
      title: '研究標題',
      url: 'https://example.com/research-1',
    }],
    title: '每日興趣摘要',
  }
}
