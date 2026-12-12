import type { ResearchItem } from '../shared/edition.ts'
import {
  parseResearchReadingListResponse,
  parseResearchReadingStatus,
} from '../shared/research-reading.ts'
import type {
  ResearchReadingItem,
  ResearchReadingListResponse,
  ResearchReadingStatus,
} from '../shared/research-reading.ts'
import type { Database } from './database.ts'
import { getPublishedEditionByDate, getPublishedEditions } from './repository.ts'

interface ReadingStateRow extends Record<string, unknown> {
  isFavorite: boolean
  favoritedAt: Date | null
  lastOpenedAt: Date | null
}

interface ReadingActivityRow extends Record<string, unknown> {
  editionDate: string
  researchId: string
  isFavorite: boolean
  favoritedAt: Date | null
  lastOpenedAt: Date | null
  hasNotes: boolean
  highlightCount: number
  pageNoteCount: number
  annotationsUpdatedAt: Date | null
  qaCount: number
  qaUpdatedAt: Date | null
}

const maximumRecentItems = 50

function toReadingStatus(row: ReadingStateRow | undefined): ResearchReadingStatus {
  return parseResearchReadingStatus({
    isFavorite: row?.isFavorite ?? false,
    favoritedAt: row?.favoritedAt ? row.favoritedAt.toISOString() : null,
    lastOpenedAt: row?.lastOpenedAt ? row.lastOpenedAt.toISOString() : null,
  })
}

async function hasPublishedResearch(
  database: Database,
  date: string,
  researchId: string,
): Promise<boolean> {
  const edition = await getPublishedEditionByDate(database, date)
  return edition?.research.some((item) => item.id === researchId) ?? false
}

export async function getResearchReadingStatus(
  database: Database,
  date: string,
  researchId: string,
): Promise<ResearchReadingStatus | null> {
  if (!await hasPublishedResearch(database, date, researchId)) return null

  const result = await database.query<ReadingStateRow>(`
    SELECT
      is_favorite AS "isFavorite",
      favorited_at AS "favoritedAt",
      last_opened_at AS "lastOpenedAt"
    FROM research_reading_state
    WHERE edition_date = $1::date AND research_id = $2
  `, [date, researchId])

  return toReadingStatus(result.rows[0])
}

export async function setResearchFavorite(
  database: Database,
  date: string,
  researchId: string,
  isFavorite: boolean,
  now: Date = new Date(),
): Promise<ResearchReadingStatus | null> {
  if (!await hasPublishedResearch(database, date, researchId)) return null

  const timestamp = now.toISOString()
  const result = await database.query<ReadingStateRow>(`
    INSERT INTO research_reading_state (
      edition_date,
      research_id,
      is_favorite,
      favorited_at,
      updated_at
    ) VALUES (
      $1::date,
      $2,
      $3,
      CASE WHEN $3 THEN $4::timestamptz ELSE NULL END,
      $4::timestamptz
    )
    ON CONFLICT (edition_date, research_id) DO UPDATE SET
      is_favorite = EXCLUDED.is_favorite,
      favorited_at = CASE
        WHEN EXCLUDED.is_favorite THEN COALESCE(research_reading_state.favorited_at, $4::timestamptz)
        ELSE NULL
      END,
      updated_at = $4::timestamptz
    RETURNING
      is_favorite AS "isFavorite",
      favorited_at AS "favoritedAt",
      last_opened_at AS "lastOpenedAt"
  `, [date, researchId, isFavorite, timestamp])

  return toReadingStatus(result.rows[0])
}

export async function recordResearchOpened(
  database: Database,
  date: string,
  researchId: string,
  now: Date = new Date(),
): Promise<ResearchReadingStatus | null> {
  if (!await hasPublishedResearch(database, date, researchId)) return null

  const timestamp = now.toISOString()
  const result = await database.query<ReadingStateRow>(`
    INSERT INTO research_reading_state (
      edition_date,
      research_id,
      last_opened_at,
      updated_at
    ) VALUES (
      $1::date,
      $2,
      $3::timestamptz,
      $3::timestamptz
    )
    ON CONFLICT (edition_date, research_id) DO UPDATE SET
      last_opened_at = $3::timestamptz,
      updated_at = $3::timestamptz
    RETURNING
      is_favorite AS "isFavorite",
      favorited_at AS "favoritedAt",
      last_opened_at AS "lastOpenedAt"
  `, [date, researchId, timestamp])

  return toReadingStatus(result.rows[0])
}

function latestTimestamp(candidates: ReadonlyArray<Date | null | undefined>): string | null {
  let latest: Date | null = null
  for (const candidate of candidates) {
    if (!candidate) continue
    if (!latest || candidate.getTime() > latest.getTime()) {
      latest = candidate
    }
  }
  return latest ? latest.toISOString() : null
}

function compareDescIso(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return b.localeCompare(a)
}

export async function getResearchReadingList(
  database: Database,
): Promise<ResearchReadingListResponse> {
  const [editions, activityResult] = await Promise.all([
    getPublishedEditions(database),
    database.query<ReadingActivityRow>(`
      WITH tracked AS (
        SELECT edition_date, research_id FROM research_reading_state
        UNION
        SELECT edition_date, research_id FROM research_annotations
        UNION
        SELECT edition_date, research_id FROM research_qa_sessions
      )
      SELECT
        to_char(t.edition_date, 'YYYY-MM-DD') AS "editionDate",
        t.research_id AS "researchId",
        COALESCE(s.is_favorite, false) AS "isFavorite",
        s.favorited_at AS "favoritedAt",
        s.last_opened_at AS "lastOpenedAt",
        COALESCE(btrim(a.notes) <> '', false) AS "hasNotes",
        COALESCE(jsonb_array_length(a.highlights), 0)::integer AS "highlightCount",
        COALESCE(jsonb_array_length(a.page_notes), 0)::integer AS "pageNoteCount",
        a.updated_at AS "annotationsUpdatedAt",
        COALESCE(jsonb_array_length(q.messages), 0)::integer AS "qaCount",
        q.updated_at AS "qaUpdatedAt"
      FROM tracked t
      LEFT JOIN research_reading_state s
        ON s.edition_date = t.edition_date AND s.research_id = t.research_id
      LEFT JOIN research_annotations a
        ON a.edition_date = t.edition_date AND a.research_id = t.research_id
      LEFT JOIN research_qa_sessions q
        ON q.edition_date = t.edition_date AND q.research_id = t.research_id
    `),
  ])

  const researchByKey = new Map<string, ResearchItem>()
  for (const edition of editions) {
    for (const item of edition.research) {
      researchByKey.set(`${edition.date}:${item.id}`, item)
    }
  }

  const favorites: ResearchReadingItem[] = []
  const recent: ResearchReadingItem[] = []

  for (const row of activityResult.rows) {
    const item = researchByKey.get(`${row.editionDate}:${row.researchId}`)
    if (!item) continue

    const hasAnnotationActivity = row.hasNotes || row.highlightCount > 0 || row.pageNoteCount > 0
    const hasQaActivity = row.qaCount > 0
    const lastReadAt = latestTimestamp([
      row.lastOpenedAt,
      hasAnnotationActivity ? row.annotationsUpdatedAt : null,
      hasQaActivity ? row.qaUpdatedAt : null,
    ])

    const entry: ResearchReadingItem = {
      editionDate: row.editionDate,
      researchId: item.id,
      title: item.title,
      originalTitle: item.originalTitle,
      category: item.category,
      source: item.source,
      publishedOn: item.publishedOn,
      url: item.url,
      ...(item.conference ? { conference: item.conference } : {}),
      ...(item.codeUrl ? { codeUrl: item.codeUrl } : {}),
      isFavorite: row.isFavorite,
      favoritedAt: row.favoritedAt ? row.favoritedAt.toISOString() : null,
      lastReadAt,
      hasNotes: row.hasNotes,
      highlightCount: row.highlightCount,
      pageNoteCount: row.pageNoteCount,
      qaCount: row.qaCount,
    }

    if (entry.isFavorite) {
      favorites.push(entry)
    }
    if (entry.lastReadAt !== null) {
      recent.push(entry)
    }
  }

  favorites.sort((a, b) => (
    compareDescIso(a.favoritedAt, b.favoritedAt)
    || compareDescIso(a.lastReadAt, b.lastReadAt)
    || b.editionDate.localeCompare(a.editionDate)
  ))

  recent.sort((a, b) => (
    compareDescIso(a.lastReadAt, b.lastReadAt)
    || b.editionDate.localeCompare(a.editionDate)
  ))

  return parseResearchReadingListResponse({
    favorites,
    recent: recent.slice(0, maximumRecentItems),
  })
}
