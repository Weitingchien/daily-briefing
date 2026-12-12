import { lockBriefingRunForPublication, recordBriefingRunPublication } from './briefing-runs.ts'
import type { Database } from './database.ts'
import { parseStoredEdition } from '../shared/edition.ts'
import type { Edition, Highlight, StoredEdition } from '../shared/edition.ts'
import type { ConferenceVenue } from '../shared/conferences.ts'
import {
  normalizeBriefingKeyword,
  parseBriefingPreferences,
  parseConferencePublishLimits,
} from '../shared/preferences.ts'
import type { BriefingPreferences } from '../shared/preferences.ts'

interface EditionRow extends Record<string, unknown> {
  date: unknown
  title: unknown
  intro: unknown
  highlights: unknown
  research: unknown
  news: unknown
}

interface MatchRow extends Record<string, unknown> {
  matches: boolean
}

interface SourceUsageRow extends Record<string, unknown> {
  used: boolean
}

interface ConferencePublishLimitsRow extends Record<string, unknown> {
  conferencePublishLimits: unknown
}

interface BriefingPreferencesRow extends ConferencePublishLimitsRow {
  expectedRunTime: unknown
  keywords: unknown
  newsPublishLimit: unknown
  researchPublishLimit: unknown
  scheduleTimezone: unknown
}

interface PublishLimitsRow extends ConferencePublishLimitsRow {
  newsPublishLimit: number
  researchPublishLimit: number
}

interface InsertedRow extends Record<string, unknown> {
  inserted: number
}

interface ExistsRow extends Record<string, unknown> {
  exists: boolean
}

interface SingletonRow extends Record<string, unknown> {
  singletonId: number
}

export type PublishEditionResult =
  | 'created'
  | 'unchanged'
  | 'conflict'
  | 'source-conflict'
  | 'limit-exceeded'
  | 'run-not-found'
  | 'run-conflict'
export type SaveBriefingPreferencesResult =
  | { preferences: BriefingPreferences }
  | 'invalid-timezone'
  | 'missing'

const sourceConflictConstraints = new Set([
  'briefing_source_claims_arxiv_id_key',
  'briefing_source_claims_normalized_url_key',
])

const latestPublishedEditionQuery = `
  SELECT
    to_char(edition_date, 'YYYY-MM-DD') AS date,
    title,
    intro,
    highlights,
    research,
    news
  FROM briefing_editions
  WHERE status = 'published'
  ORDER BY edition_date DESC
  LIMIT 1
`

const publishedEditionColumns = `
  to_char(edition_date, 'YYYY-MM-DD') AS date,
  title,
  intro,
  highlights,
  research,
  news
`

function parseEditionRow(row: EditionRow): StoredEdition {
  return parseStoredEdition({
    date: row.date,
    title: row.title,
    intro: row.intro,
    highlights: row.highlights,
    research: row.research,
    news: row.news,
  })
}

function isSourceConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false

  const failure = error as { code?: unknown; constraint?: unknown }
  return failure.code === '23505'
    && typeof failure.constraint === 'string'
    && sourceConflictConstraints.has(failure.constraint)
}

export async function checkDatabase(database: Database): Promise<void> {
  await database.query('SELECT 1 AS value')
}

export async function getLatestPublishedEdition(database: Database): Promise<StoredEdition | null> {
  const result = await database.query<EditionRow>(latestPublishedEditionQuery)
  const row = result.rows[0]

  if (!row) return null

  return parseEditionRow(row)
}

export async function getPublishedEditions(database: Database): Promise<StoredEdition[]> {
  const result = await database.query<EditionRow>(`
    SELECT ${publishedEditionColumns}
    FROM briefing_editions
    WHERE status = 'published'
    ORDER BY edition_date DESC
  `)

  return result.rows.map(parseEditionRow)
}

export async function getPublishedEditionByDate(
  database: Database,
  date: string,
): Promise<StoredEdition | null> {
  const result = await database.query<EditionRow>(`
    SELECT ${publishedEditionColumns}
    FROM briefing_editions
    WHERE status = 'published' AND edition_date = $1::date
    LIMIT 1
  `, [date])

  const row = result.rows[0]
  return row ? parseEditionRow(row) : null
}

export async function deletePublishedArticle(
  database: Database,
  date: string,
  kind: Highlight['kind'],
  id: string,
): Promise<'deleted' | 'missing-edition'> {
  const itemsColumn = kind === 'research' ? 'research' : 'news'
  return database.transaction(async (transaction) => {
    const edition = await transaction.query(`
      SELECT 1 FROM briefing_editions
      WHERE edition_date = $1::date AND status = 'published'
      FOR UPDATE
    `, [date])
    if (!edition.rows.length) return 'missing-edition'

    await transaction.query(`
      UPDATE briefing_editions
      SET has_removed_articles = true,
          ${itemsColumn} = jsonb_path_query_array(
            ${itemsColumn}, '$[*] ? (@.id != $id)', jsonb_build_object('id', $2::text)
          ),
          highlights = jsonb_path_query_array(
            highlights, '$[*] ? (@.kind != $kind || @.id != $id)',
            jsonb_build_object('id', $2::text, 'kind', $3::text)
          )
      WHERE edition_date = $1::date
        AND ${itemsColumn} @> jsonb_build_array(jsonb_build_object('id', $2::text))
    `, [date, id, kind])
    return 'deleted'
  })
}

export async function getBriefingSourceUsage(
  database: Database,
  urls: readonly string[],
): Promise<boolean[]> {
  const result = await database.query<SourceUsageRow>(`
    SELECT EXISTS (
      SELECT 1
      FROM briefing_source_claims AS claim
      WHERE claim.normalized_url = briefing_normalize_source_url(candidate.url)
        OR (
          briefing_extract_arxiv_id(candidate.url) IS NOT NULL
          AND claim.arxiv_id = briefing_extract_arxiv_id(candidate.url)
        )
    ) AS used
    FROM unnest($1::text[]) WITH ORDINALITY AS candidate(url, position)
    ORDER BY candidate.position
  `, [urls])

  return result.rows.map(({ used }) => used)
}

export async function getBriefingPreferences(
  database: Database,
): Promise<BriefingPreferences | null> {
  const result = await database.query<BriefingPreferencesRow>(`
    SELECT
      coalesce(
        array_agg(keyword.keyword ORDER BY keyword.position)
          FILTER (WHERE keyword.position IS NOT NULL),
        ARRAY[]::text[]
      ) AS keywords,
      preference.schedule_timezone AS "scheduleTimezone",
      to_char(preference.expected_run_time, 'HH24:MI') AS "expectedRunTime",
      preference.research_publish_limit AS "researchPublishLimit",
      preference.news_publish_limit AS "newsPublishLimit",
      NULLIF(preference.conference_publish_limits, '{}'::jsonb) AS "conferencePublishLimits"
    FROM briefing_preferences AS preference
    LEFT JOIN briefing_preference_keywords AS keyword
      ON keyword.singleton_id = preference.singleton_id
    WHERE preference.singleton_id = 1
    GROUP BY
      preference.singleton_id,
      preference.schedule_timezone,
      preference.expected_run_time,
      preference.research_publish_limit,
      preference.news_publish_limit,
      preference.conference_publish_limits
  `)

  const row = result.rows[0]
  if (!row) return null

  return parseBriefingPreferences({
    expectedRunTime: row.expectedRunTime,
    keywords: row.keywords,
    newsPublishLimit: row.newsPublishLimit,
    researchPublishLimit: row.researchPublishLimit,
    scheduleTimezone: row.scheduleTimezone,
    ...(row.conferencePublishLimits === null ? {} : { conferencePublishLimits: row.conferencePublishLimits }),
  })
}

export async function saveBriefingPreferences(
  database: Database,
  preferences: BriefingPreferences,
): Promise<SaveBriefingPreferencesResult> {
  const { conferencePublishLimits, ...basePreferences } = preferences
  return database.transaction(async (transaction) => {
    const singleton = await transaction.query<SingletonRow>(`
      SELECT singleton_id AS "singletonId"
      FROM briefing_preferences
      WHERE singleton_id = 1
      FOR UPDATE
    `)
    if (!singleton.rows[0]) return 'missing'

    const timezone = await transaction.query<ExistsRow>(`
      SELECT EXISTS (
        SELECT 1
        FROM pg_timezone_names
        WHERE name = $1
      ) AS exists
    `, [preferences.scheduleTimezone])
    if (!timezone.rows[0]?.exists) return 'invalid-timezone'

    await transaction.query(`
      DELETE FROM briefing_preference_keywords
      WHERE singleton_id = 1
    `)

    const updated = await transaction.query<ConferencePublishLimitsRow>(`
      UPDATE briefing_preferences
      SET
        schedule_timezone = $1,
        expected_run_time = $2::time(0),
        research_publish_limit = $3,
        news_publish_limit = $4,
        conference_publish_limits = COALESCE($5::jsonb, conference_publish_limits)
      WHERE singleton_id = 1
      RETURNING NULLIF(conference_publish_limits, '{}'::jsonb) AS "conferencePublishLimits"
    `, [
      preferences.scheduleTimezone,
      preferences.expectedRunTime,
      preferences.researchPublishLimit,
      preferences.newsPublishLimit,
      conferencePublishLimits === undefined ? null : JSON.stringify(conferencePublishLimits),
    ])
    const row = updated.rows[0]
    if (!row) throw new Error('The briefing preferences update did not produce a row.')

    await transaction.query(`
      INSERT INTO briefing_preference_keywords (
        singleton_id,
        position,
        keyword,
        normalized_keyword
      )
      SELECT
        1,
        candidate.position,
        candidate.keyword,
        candidate.normalized_keyword
      FROM unnest($1::text[], $2::text[]) WITH ORDINALITY
        AS candidate(keyword, normalized_keyword, position)
    `, [
      preferences.keywords,
      preferences.keywords.map(normalizeBriefingKeyword),
    ])

    return {
      preferences: {
        ...basePreferences,
        ...(row.conferencePublishLimits === null ? {} : {
          conferencePublishLimits: parseConferencePublishLimits(row.conferencePublishLimits),
        }),
      },
    }
  })
}

function fitsPublishLimits(edition: Edition, limits: PublishLimitsRow): boolean {
  if (edition.news.length > limits.newsPublishLimit) return false

  const conferenceLimits = parseConferencePublishLimits(limits.conferencePublishLimits)
  const researchCounts = new Map<ConferenceVenue | undefined, number>()
  for (const item of edition.research) {
    const venue = item.conference?.venue
    const count = (researchCounts.get(venue) ?? 0) + 1
    const maximum = venue === undefined ? limits.researchPublishLimit : conferenceLimits[venue] ?? 0
    if (count > maximum) return false
    researchCounts.set(venue, count)
  }
  return true
}

export async function publishEdition(
  database: Database,
  edition: Edition,
  runId?: string,
): Promise<PublishEditionResult> {
  const values = [
    edition.date,
    edition.title,
    edition.intro,
    JSON.stringify(edition.highlights),
    JSON.stringify(edition.research),
    JSON.stringify(edition.news),
  ] as const

  const findExisting = (queryDatabase: Database) => queryDatabase.query<MatchRow>(`
    SELECT (
      status = 'published'
      AND title = $2
      AND intro = $3
      AND highlights = $4::jsonb
      AND research = $5::jsonb
      AND news = $6::jsonb
    ) AS matches
    FROM briefing_editions
    WHERE edition_date = $1::date
  `, values)

  const writeEdition = async (transaction: Database) => {
    const existingBeforeInsert = await findExisting(transaction)
    if (existingBeforeInsert.rows[0]) {
      return existingBeforeInsert.rows[0].matches ? 'unchanged' : 'conflict'
    }

    const preferences = await transaction.query<PublishLimitsRow>(`
      SELECT
        research_publish_limit AS "researchPublishLimit",
        news_publish_limit AS "newsPublishLimit",
        conference_publish_limits AS "conferencePublishLimits"
      FROM briefing_preferences
      WHERE singleton_id = 1
      FOR SHARE
    `)
    const limits = preferences.rows[0]
    if (!limits) {
      throw new Error('The briefing preferences singleton is missing.')
    }
    if (!fitsPublishLimits(edition, limits)) return 'limit-exceeded'

    const inserted = await transaction.query<InsertedRow>(`
      INSERT INTO briefing_editions (
        edition_date,
        status,
        title,
        intro,
        highlights,
        research,
        news
      ) VALUES (
        $1::date,
        'published',
        $2,
        $3,
        $4::jsonb,
        $5::jsonb,
        $6::jsonb
      )
      ON CONFLICT (edition_date) DO NOTHING
      RETURNING 1 AS inserted
    `, values)
    if (inserted.rows[0]) return 'created'

    const existing = await findExisting(transaction)
    if (!existing.rows[0]) {
      throw new Error('The briefing edition insert did not produce a row.')
    }

    return existing.rows[0].matches ? 'unchanged' : 'conflict'
  }

  try {
    return await database.transaction(async (transaction) => {
      if (runId === undefined) return writeEdition(transaction)

      const run = await lockBriefingRunForPublication(transaction, runId)
      if (!run) return 'run-not-found'
      if (run.targetEditionDate !== edition.date) return 'run-conflict'
      if (run.outcome !== null) {
        if (run.outcome !== 'published' && run.outcome !== 'unchanged') return 'run-conflict'
        const existing = await findExisting(transaction)
        return existing.rows[0]?.matches ? 'unchanged' : 'conflict'
      }

      const result = await writeEdition(transaction)
      if (result === 'created' || result === 'unchanged') {
        await recordBriefingRunPublication(transaction, runId, result === 'created' ? 'published' : result)
      }
      return result
    })
  } catch (error) {
    if (isSourceConflict(error)) return 'source-conflict'
    throw error
  }
}
