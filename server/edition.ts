import {
  InvalidEditionError,
  isEditionDate,
  parseEdition,
} from '../shared/edition.ts'
import type { Edition } from '../shared/edition.ts'

export {
  InvalidEditionError,
  isEditionDate,
  parseEdition,
}
export type {
  Edition,
  Highlight,
  Highlights,
  NewsCategory,
  NewsItem,
  ResearchCategory,
  ResearchItem,
} from '../shared/edition.ts'

const editionKeys = new Set(['date', 'title', 'intro', 'highlights', 'research', 'news'])
const highlightKeys = new Set(['kind', 'id', 'title', 'summary'])
const researchItemKeys = new Set([
  'id',
  'title',
  'originalTitle',
  'source',
  'publishedOn',
  'url',
  'category',
  'summary',
  'problem',
  'method',
  'finding',
  'limitation',
  'codeUrl',
  'conference',
])
const conferenceKeys = new Set(['venue', 'year', 'arxivUrl'])
const newsItemKeys = new Set([
  'id',
  'title',
  'source',
  'publishedOn',
  'url',
  'category',
  'summary',
  'impact',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowedKeys.has(key))
}

function hasExactInputKeys(value: unknown): boolean {
  if (!isRecord(value) || !hasOnlyKeys(value, editionKeys)) return false

  return Array.isArray(value.highlights)
    && value.highlights.every((item) => isRecord(item) && hasOnlyKeys(item, highlightKeys))
    && Array.isArray(value.research)
    && value.research.every((item) => (
      isRecord(item) && hasOnlyKeys(item, researchItemKeys)
      && (item.conference === undefined || (isRecord(item.conference) && hasOnlyKeys(item.conference, conferenceKeys)))
    ))
    && Array.isArray(value.news)
    && value.news.every((item) => isRecord(item) && hasOnlyKeys(item, newsItemKeys))
}

export function parseEditionInput(value: unknown): Edition {
  const edition = parseEdition(value)
  if (!hasExactInputKeys(value)) throw new InvalidEditionError()

  return edition
}
