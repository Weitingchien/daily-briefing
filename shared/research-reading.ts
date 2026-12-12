import { isConferenceVenue } from './conferences.ts'
import type { ConferenceVenue } from './conferences.ts'
import { isEditionDate } from './edition.ts'

export interface ResearchReadingStatus {
  isFavorite: boolean
  favoritedAt: string | null
  lastOpenedAt: string | null
}

export interface ResearchReadingItem {
  editionDate: string
  researchId: string
  title: string
  originalTitle: string
  category: string
  source: string
  publishedOn: string
  url: string
  conference?: {
    venue: ConferenceVenue
    year: number
    arxivUrl?: string
  }
  codeUrl?: string
  isFavorite: boolean
  favoritedAt: string | null
  lastReadAt: string | null
  hasNotes: boolean
  highlightCount: number
  pageNoteCount: number
  qaCount: number
}

export interface ResearchReadingListResponse {
  favorites: ResearchReadingItem[]
  recent: ResearchReadingItem[]
}

export interface ToggleResearchFavoriteRequest {
  isFavorite: boolean
}

export class InvalidResearchReadingError extends Error {
  constructor() {
    super('The research reading payload does not match the API contract.')
    this.name = 'InvalidResearchReadingError'
  }
}

const statusAllowedKeys = new Set(['isFavorite', 'favoritedAt', 'lastOpenedAt'])
const listAllowedKeys = new Set(['favorites', 'recent'])
const favoriteRequestAllowedKeys = new Set(['isFavorite'])
const itemAllowedKeys = new Set([
  'editionDate',
  'researchId',
  'title',
  'originalTitle',
  'category',
  'source',
  'publishedOn',
  'url',
  'conference',
  'codeUrl',
  'isFavorite',
  'favoritedAt',
  'lastReadAt',
  'hasNotes',
  'highlightCount',
  'pageNoteCount',
  'qaCount',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown, maxLength = 2_000): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && value.length <= maxLength
    && !value.includes('\0')
    && !/\p{Surrogate}/u.test(value)
}

function isNonNegativeInt(value: unknown, max = 100_000): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) {
    return false
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19)
}

function isHttpUrl(value: unknown): value is string {
  if (!isNonEmptyString(value, 2_000)) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function parseResearchReadingStatus(value: unknown): ResearchReadingStatus {
  if (!isRecord(value)) throw new InvalidResearchReadingError()
  const keys = Object.keys(value)
  if (keys.length !== 3 || keys.some((key) => !statusAllowedKeys.has(key))) {
    throw new InvalidResearchReadingError()
  }
  const { isFavorite, favoritedAt, lastOpenedAt } = value
  if (
    typeof isFavorite !== 'boolean'
    || (favoritedAt !== null && !isUtcTimestamp(favoritedAt))
    || (lastOpenedAt !== null && !isUtcTimestamp(lastOpenedAt))
  ) {
    throw new InvalidResearchReadingError()
  }
  return { isFavorite, favoritedAt, lastOpenedAt }
}

export function parseToggleResearchFavoriteRequest(value: unknown): ToggleResearchFavoriteRequest {
  if (!isRecord(value)) throw new InvalidResearchReadingError()
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys.some((key) => !favoriteRequestAllowedKeys.has(key))) {
    throw new InvalidResearchReadingError()
  }
  if (typeof value.isFavorite !== 'boolean') {
    throw new InvalidResearchReadingError()
  }
  return { isFavorite: value.isFavorite }
}

export function parseResearchReadingItem(value: unknown): ResearchReadingItem {
  if (!isRecord(value)) throw new InvalidResearchReadingError()
  const keys = Object.keys(value)
  if (keys.some((key) => !itemAllowedKeys.has(key))) {
    throw new InvalidResearchReadingError()
  }

  const {
    editionDate,
    researchId,
    title,
    originalTitle,
    category,
    source,
    publishedOn,
    url,
    conference,
    codeUrl,
    isFavorite,
    favoritedAt,
    lastReadAt,
    hasNotes,
    highlightCount,
    pageNoteCount,
    qaCount,
  } = value

  if (
    !isEditionDate(editionDate)
    || !isNonEmptyString(researchId, 160)
    || !isNonEmptyString(title, 500)
    || !isNonEmptyString(originalTitle, 500)
    || !isNonEmptyString(category, 80)
    || !isNonEmptyString(source, 160)
    || !isEditionDate(publishedOn)
    || !isHttpUrl(url)
    || (codeUrl !== undefined && !isHttpUrl(codeUrl))
    || typeof isFavorite !== 'boolean'
    || (favoritedAt !== null && !isUtcTimestamp(favoritedAt))
    || (lastReadAt !== null && !isUtcTimestamp(lastReadAt))
    || typeof hasNotes !== 'boolean'
    || !isNonNegativeInt(highlightCount)
    || !isNonNegativeInt(pageNoteCount)
    || !isNonNegativeInt(qaCount)
  ) {
    throw new InvalidResearchReadingError()
  }

  let parsedConference: ResearchReadingItem['conference']
  if (conference !== undefined) {
    if (!isRecord(conference)) throw new InvalidResearchReadingError()
    const { venue, year, arxivUrl } = conference
    if (
      !isConferenceVenue(venue)
      || typeof year !== 'number' || !Number.isInteger(year) || year < 1950 || year > 2100
      || (arxivUrl !== undefined && !isHttpUrl(arxivUrl))
    ) {
      throw new InvalidResearchReadingError()
    }
    parsedConference = {
      venue,
      year,
      ...(arxivUrl !== undefined ? { arxivUrl } : {}),
    }
  }

  return {
    editionDate,
    researchId: researchId.trim(),
    title: title.trim(),
    originalTitle: originalTitle.trim(),
    category: category.trim(),
    source: source.trim(),
    publishedOn,
    url,
    ...(parsedConference ? { conference: parsedConference } : {}),
    ...(codeUrl !== undefined ? { codeUrl } : {}),
    isFavorite,
    favoritedAt,
    lastReadAt,
    hasNotes,
    highlightCount,
    pageNoteCount,
    qaCount,
  }
}

export function parseResearchReadingListResponse(value: unknown): ResearchReadingListResponse {
  if (!isRecord(value)) throw new InvalidResearchReadingError()
  const keys = Object.keys(value)
  if (keys.length !== 2 || keys.some((key) => !listAllowedKeys.has(key))) {
    throw new InvalidResearchReadingError()
  }
  const { favorites, recent } = value
  if (!Array.isArray(favorites) || !Array.isArray(recent) || favorites.length > 500 || recent.length > 500) {
    throw new InvalidResearchReadingError()
  }
  return {
    favorites: favorites.map(parseResearchReadingItem),
    recent: recent.map(parseResearchReadingItem),
  }
}

export function emptyResearchReadingList(): ResearchReadingListResponse {
  return { favorites: [], recent: [] }
}
