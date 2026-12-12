import type { StoredEdition, NewsItem, ResearchItem } from '../shared/edition'

export function collectEditionArticles<T extends { id: string }>(
  editions: StoredEdition[],
  select: (edition: StoredEdition) => T[],
): { item: T; date: string }[] {
  const seen = new Set<string>()
  const articles: { item: T; date: string }[] = []
  for (const edition of editions) {
    for (const item of select(edition)) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      articles.push({ date: edition.date, item })
    }
  }
  return articles
}

export function collectResearch(
  source: StoredEdition[],
  category?: string | null,
): ResearchItem[] {
  const items = collectEditionArticles(source, (edition) => edition.research).map(({ item }) => item)
  if (!category?.trim()) return items

  return items.filter((item) => item.category === category)
}

export function collectNews(
  source: StoredEdition[],
  category?: string | null,
): NewsItem[] {
  const items = collectEditionArticles(source, (edition) => edition.news).map(({ item }) => item)
  if (!category?.trim()) return items

  return items.filter((item) => item.category === category)
}

const isoDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/

function parseIsoDate(value: string): { year: number; month: number; day: number; weekday: number } {
  const match = isoDatePattern.exec(value)
  if (!match) throw new RangeError(`Invalid ISO date: ${value}`)

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(0)
  parsed.setUTCFullYear(year, month - 1, day)
  parsed.setUTCHours(0, 0, 0, 0)

  if (
    parsed.getUTCFullYear() !== year
    || parsed.getUTCMonth() !== month - 1
    || parsed.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid ISO date: ${value}`)
  }

  return { year, month, day, weekday: parsed.getUTCDay() }
}

export function formatEditionDate(date: string): string {
  const { year, month, day, weekday } = parseIsoDate(date)
  const weekdayLabel = ['日', '一', '二', '三', '四', '五', '六'][weekday]

  return `${year} 年 ${month} 月 ${day} 日・星期${weekdayLabel}`
}

export function formatShortDate(date: string): string {
  const { month, day } = parseIsoDate(date)
  return `${month} 月 ${day} 日`
}
