import { conferenceVenues, isArxivPaperUrl, isConferenceSourceUrl, isConferenceVenue } from './conferences.ts'
import type { ConferenceVenue } from './conferences.ts'
import { maximumBriefingPublishLimit } from './preferences.ts'

export type ResearchCategory = '預印本' | '會議論文' | '研究更新'
export type NewsCategory = 'AI' | '軟體工程' | '科技'

export interface ResearchItem {
  id: string
  title: string
  originalTitle: string
  source: string
  publishedOn: string
  url: string
  category: ResearchCategory
  summary: string
  problem?: string
  method?: string
  finding: string
  limitation: string
  codeUrl?: string
  conference?: {
    venue: ConferenceVenue
    year: number
    arxivUrl?: string
  }
}

export interface NewsItem {
  id: string
  title: string
  source: string
  publishedOn: string
  url: string
  category: NewsCategory
  summary: string
  impact: string
}

export interface Highlight {
  kind: 'research' | 'news'
  id: string
  title: string
  summary: string
}

export type Highlights =
  | [Highlight]
  | [Highlight, Highlight]
  | [Highlight, Highlight, Highlight]

export interface StoredEdition {
  date: string
  title: string
  intro: string
  highlights: Highlights | []
  research: ResearchItem[]
  news: NewsItem[]
}

export interface Edition extends StoredEdition {
  highlights: Highlights
}

const researchCategories = new Set<ResearchCategory>(['預印本', '會議論文', '研究更新'])
const newsCategories = new Set<NewsCategory>(['AI', '軟體工程', '科技'])
export const maximumResearchItems = maximumBriefingPublishLimit * (conferenceVenues.length + 1)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasText(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'string' && value[key].trim().length > 0
}

export function isEditionDate(value: unknown): value is string {
  if (typeof value !== 'string') return false

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

  return year >= 1
    && month >= 1
    && month <= 12
    && day >= 1
    && day <= daysInMonth[month - 1]
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false

  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function isHighlight(value: unknown): value is Highlight {
  if (!isRecord(value)) return false

  return (value.kind === 'research' || value.kind === 'news')
    && hasText(value, 'id')
    && hasText(value, 'title')
    && hasText(value, 'summary')
}

function hasValidConferenceMetadata(item: Record<string, unknown>): boolean {
  const { conference } = item
  if (conference === undefined) return true
  if (!isRecord(conference) || item.category !== '會議論文') return false

  const { venue, year, arxivUrl } = conference
  return isConferenceVenue(venue)
    && typeof year === 'number'
    && Number.isInteger(year)
    && year >= 1900 && year <= 9999
    && isConferenceSourceUrl(item.url, venue)
    && (arxivUrl === undefined || isArxivPaperUrl(arxivUrl))
}

function isResearchItem(value: unknown): value is ResearchItem {
  if (!isRecord(value)) return false

  return [
    'id', 'title', 'originalTitle', 'source', 'summary', 'finding', 'limitation',
  ].every((key) => hasText(value, key))
    && (value.problem === undefined || hasText(value, 'problem'))
    && (value.method === undefined || hasText(value, 'method'))
    && isEditionDate(value.publishedOn)
    && isHttpUrl(value.url)
    && researchCategories.has(value.category as ResearchCategory)
    && (value.codeUrl === undefined || isHttpUrl(value.codeUrl))
    && hasValidConferenceMetadata(value)
}

function isNewsItem(value: unknown): value is NewsItem {
  if (!isRecord(value)) return false

  return ['id', 'title', 'source', 'summary', 'impact'].every((key) => hasText(value, key))
    && isEditionDate(value.publishedOn)
    && isHttpUrl(value.url)
    && newsCategories.has(value.category as NewsCategory)
}

function isStoredEdition(value: unknown): value is StoredEdition {
  if (!isRecord(value)) return false

  return isEditionDate(value.date)
    && hasText(value, 'title')
    && hasText(value, 'intro')
    && Array.isArray(value.highlights)
    && value.highlights.length <= 3
    && value.highlights.every(isHighlight)
    && Array.isArray(value.research)
    && value.research.length <= maximumResearchItems
    && value.research.every(isResearchItem)
    && Array.isArray(value.news)
    && value.news.length <= maximumBriefingPublishLimit
    && value.news.every(isNewsItem)
}

function hasValidRelationships(edition: StoredEdition): boolean {
  const researchCounts = new Map<ConferenceVenue | undefined, number>()
  for (const item of edition.research) {
    const venue = item.conference?.venue
    const count = (researchCounts.get(venue) ?? 0) + 1
    if (count > maximumBriefingPublishLimit) return false
    researchCounts.set(venue, count)
  }

  const researchIds = new Set(edition.research.map((item) => item.id))
  const newsIds = new Set(edition.news.map((item) => item.id))
  const highlightIds = new Set(edition.highlights.map((item) => `${item.kind}:${item.id}`))

  return researchIds.size === edition.research.length
    && newsIds.size === edition.news.length
    && highlightIds.size === edition.highlights.length
    && edition.highlights.every((highlight) => (
      highlight.kind === 'research'
        ? researchIds.has(highlight.id)
        : newsIds.has(highlight.id)
    ))
}

export class InvalidEditionError extends Error {
  constructor() {
    super('The briefing edition does not match the API contract.')
    this.name = 'InvalidEditionError'
  }
}

function projectHighlight(value: Highlight): Highlight {
  const { id, kind, summary, title } = value
  return { id, kind, summary, title }
}

function projectHighlights(value: Highlights | []): Highlights | [] {
  if (value.length === 0) return []
  const first = projectHighlight(value[0])
  if (value.length === 1) return [first]

  const second = projectHighlight(value[1])
  if (value.length === 2) return [first, second]

  return [first, second, projectHighlight(value[2])]
}

function projectResearchItem(value: ResearchItem): ResearchItem {
  const {
    category,
    codeUrl,
    conference,
    finding,
    id,
    limitation,
    method,
    originalTitle,
    problem,
    publishedOn,
    source,
    summary,
    title,
    url,
  } = value

  return {
    category,
    finding,
    id,
    limitation,
    originalTitle,
    publishedOn,
    source,
    summary,
    title,
    url,
    ...(problem === undefined ? {} : { problem }),
    ...(method === undefined ? {} : { method }),
    ...(codeUrl === undefined ? {} : { codeUrl }),
    ...(conference === undefined ? {} : {
      conference: {
        venue: conference.venue,
        year: conference.year,
        ...(conference.arxivUrl === undefined ? {} : { arxivUrl: conference.arxivUrl }),
      },
    }),
  }
}

function projectNewsItem(value: NewsItem): NewsItem {
  const { category, id, impact, publishedOn, source, summary, title, url } = value
  return { category, id, impact, publishedOn, source, summary, title, url }
}

export function parseStoredEdition(value: unknown): StoredEdition {
  if (!isStoredEdition(value)) throw new InvalidEditionError()

  const edition: StoredEdition = {
    date: value.date,
    highlights: projectHighlights(value.highlights),
    intro: value.intro,
    news: value.news.map(projectNewsItem),
    research: value.research.map(projectResearchItem),
    title: value.title,
  }

  if (!hasValidRelationships(edition)) throw new InvalidEditionError()
  return edition
}

export function parseEdition(value: unknown): Edition {
  const edition = parseStoredEdition(value)
  if (edition.highlights.length === 0) throw new InvalidEditionError()
  return { ...edition, highlights: edition.highlights }
}
