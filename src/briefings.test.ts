import { describe, expect, it } from 'vitest'

import {
  allNews,
  allResearch,
  collectNews,
  collectResearch,
  editions,
  filterNews,
  filterResearch,
  formatEditionDate,
  formatShortDate,
  getEdition,
  latestEdition,
} from './briefings'

describe('briefing dates', () => {
  it('formats a full edition date in Traditional Chinese', () => {
    expect(formatEditionDate('2026-11-26')).toBe('2026 年 11 月 26 日・星期四')
  })

  it('formats a compact month and day', () => {
    expect(formatShortDate('2026-01-05')).toBe('1 月 5 日')
  })

  it('rejects malformed and impossible dates', () => {
    expect(() => formatEditionDate('2026-02-30')).toThrow(RangeError)
    expect(() => formatShortDate('11/26/2026')).toThrow(RangeError)
  })
})

describe('briefing filters', () => {
  it('returns all items for an empty filter', () => {
    expect(filterResearch()).toBe(allResearch)
    expect(filterResearch(null)).toBe(allResearch)
    expect(filterResearch('')).toBe(allResearch)
    expect(filterNews('   ')).toBe(allNews)
  })

  it('filters known research and news categories', () => {
    expect(filterResearch('預印本').map((item) => item.id)).toEqual([
      'deepseek-r1',
      'llama-3-herd',
    ])
    expect(filterNews('軟體工程').map((item) => item.id)).toEqual([
      'typescript-native',
      'react-19',
    ])
  })

  it('returns an empty list for an unknown category', () => {
    expect(filterResearch('期刊')).toEqual([])
    expect(filterNews('商業')).toEqual([])
  })

  it('collects API editions newest-first and deduplicates repeated stories', () => {
    expect(collectResearch(editions).map((item) => item.id)).toEqual([
      'deepseek-r1',
      'swe-bench',
      'alphafold-3',
      'llama-3-herd',
    ])
    expect(collectNews(editions, '軟體工程').map((item) => item.id)).toEqual([
      'typescript-native',
      'react-19',
    ])

    const latestStory = { ...editions[0].research[0], title: '最新標題' }
    const olderStory = { ...latestStory, title: '較舊標題' }
    expect(collectResearch([
      { ...editions[0], research: [latestStory] },
      { ...editions[1], research: [olderStory] },
    ])[0].title).toBe('最新標題')
  })
})

describe('edition archive', () => {
  it('keeps the latest edition and highlight order deterministic', () => {
    expect(latestEdition).toBe(editions[0])
    expect(latestEdition.date).toBe('2026-11-26')
    expect(latestEdition.highlights.map((item) => item.id)).toEqual([
      'deepseek-r1',
      'typescript-native',
      'openai-responses',
    ])
  })

  it('provides two dated archive editions', () => {
    expect(editions.map((edition) => edition.date)).toEqual([
      '2026-11-26',
      '2026-11-19',
      '2026-11-12',
    ])
    expect(getEdition('2026-11-19')?.research.map((item) => item.id)).toEqual([
      'swe-bench',
      'alphafold-3',
    ])
    expect(getEdition('2026-11-12')?.news.map((item) => item.id)).toEqual([
      'nvidia-blackwell',
      'react-19',
    ])
    expect(getEdition('2026-11-01')).toBeUndefined()
  })

  it('deduplicates stories carried into another edition', () => {
    expect(allResearch).toHaveLength(4)
    expect(allNews).toHaveLength(4)
    expect(allNews.filter((item) => item.id === 'react-19')).toHaveLength(1)
  })
})
