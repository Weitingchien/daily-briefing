import { isConferenceVenue } from './conferences.ts'
import type { ConferenceVenue } from './conferences.ts'

export type ConferencePublishLimits = Partial<Record<ConferenceVenue, number>>

export interface BriefingPreferences {
  keywords: string[]
  scheduleTimezone: string
  expectedRunTime: string
  researchPublishLimit: number
  newsPublishLimit: number
  conferencePublishLimits?: ConferencePublishLimits
}

export const maximumBriefingKeywords = 20
export const maximumBriefingKeywordLength = 80
export const maximumBriefingKeywordsLength = 500
export const maximumBriefingPublishLimit = 10

const preferenceKeys = new Set([
  'keywords',
  'scheduleTimezone',
  'expectedRunTime',
  'researchPublishLimit',
  'newsPublishLimit',
])

export class InvalidBriefingPreferencesError extends Error {
  constructor() {
    super('The briefing preferences do not match the API contract.')
    this.name = 'InvalidBriefingPreferencesError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function codePointLength(value: string): number {
  return [...value].length
}

function hasUnsafeKeywordCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint <= 0x1f
      || (codePoint >= 0x7f && codePoint <= 0x9f)
      || codePoint === 0xad
      || codePoint === 0x34f
      || codePoint === 0x61c
      || codePoint === 0x180e
      || (codePoint >= 0xd800 && codePoint <= 0xdfff)
      || (codePoint >= 0x200b && codePoint <= 0x200f)
      || (codePoint >= 0x202a && codePoint <= 0x202e)
      || (codePoint >= 0x2060 && codePoint <= 0x206f)
      || codePoint === 0xfeff
  })
}

function canonicalizeKeyword(value: unknown): string {
  if (typeof value !== 'string' || hasUnsafeKeywordCharacter(value)) {
    throw new InvalidBriefingPreferencesError()
  }

  const keyword = value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  const length = codePointLength(keyword)
  if (length < 1 || length > maximumBriefingKeywordLength) {
    throw new InvalidBriefingPreferencesError()
  }

  return keyword
}

function hasIanaTimezoneSyntax(value: string): boolean {
  if (value !== value.trim() || value.length < 1 || value.length > 100) return false
  if (
    value !== 'UTC'
    && !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)+$/.test(value)
  ) return false

  return true
}

function isIanaTimezone(value: string): boolean {
  if (!hasIanaTimezoneSyntax(value)) return false

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0)
    return true
  } catch {
    return false
  }
}

export function normalizeBriefingKeyword(value: string): string {
  return canonicalizeKeyword(value).toLowerCase()
}

function isPublishLimit(value: unknown): value is number {
  return Number.isInteger(value)
    && (value as number) >= 0
    && (value as number) <= maximumBriefingPublishLimit
}

export function parseConferencePublishLimits(value: unknown): ConferencePublishLimits {
  if (!isRecord(value)) throw new InvalidBriefingPreferencesError()

  const limits: ConferencePublishLimits = {}
  for (const [venue, limit] of Object.entries(value)) {
    if (!isConferenceVenue(venue) || !isPublishLimit(limit)) {
      throw new InvalidBriefingPreferencesError()
    }
    if (limit > 0) limits[venue] = limit
  }
  return limits
}

function parsePreferences(
  value: unknown,
  isValidTimezone: (timezone: string) => boolean,
): BriefingPreferences {
  if (!isRecord(value)) throw new InvalidBriefingPreferencesError()
  const keys = Object.keys(value)
  const hasConferenceLimits = Object.hasOwn(value, 'conferencePublishLimits')
  if (keys.length !== preferenceKeys.size + Number(hasConferenceLimits)
    || !keys.every((key) => preferenceKeys.has(key) || key === 'conferencePublishLimits')) {
    throw new InvalidBriefingPreferencesError()
  }
  const conferencePublishLimits = hasConferenceLimits
    ? parseConferencePublishLimits(value.conferencePublishLimits)
    : undefined
  if (!Array.isArray(value.keywords) || value.keywords.length > maximumBriefingKeywords) {
    throw new InvalidBriefingPreferencesError()
  }
  if (typeof value.scheduleTimezone !== 'string' || !isValidTimezone(value.scheduleTimezone)) {
    throw new InvalidBriefingPreferencesError()
  }
  if (
    typeof value.expectedRunTime !== 'string'
    || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.expectedRunTime)
  ) {
    throw new InvalidBriefingPreferencesError()
  }
  if (
    !isPublishLimit(value.researchPublishLimit)
    || !isPublishLimit(value.newsPublishLimit)
    || (value.researchPublishLimit === 0 && value.newsPublishLimit === 0
      && (!conferencePublishLimits || Object.keys(conferencePublishLimits).length === 0))
  ) {
    throw new InvalidBriefingPreferencesError()
  }

  const keywords = value.keywords.map(canonicalizeKeyword)
  if (keywords.reduce((total, keyword) => total + codePointLength(keyword), 0)
    > maximumBriefingKeywordsLength) {
    throw new InvalidBriefingPreferencesError()
  }

  const normalizedKeywords = keywords.map((keyword) => keyword.toLowerCase())
  if (new Set(normalizedKeywords).size !== normalizedKeywords.length) {
    throw new InvalidBriefingPreferencesError()
  }

  return {
    expectedRunTime: value.expectedRunTime,
    keywords,
    newsPublishLimit: value.newsPublishLimit,
    researchPublishLimit: value.researchPublishLimit,
    scheduleTimezone: value.scheduleTimezone,
    ...(conferencePublishLimits === undefined ? {} : { conferencePublishLimits }),
  }
}

export function parseBriefingPreferences(value: unknown): BriefingPreferences {
  return parsePreferences(value, isIanaTimezone)
}

export function parseBriefingPreferencesResponse(value: unknown): BriefingPreferences {
  return parsePreferences(value, hasIanaTimezoneSyntax)
}
