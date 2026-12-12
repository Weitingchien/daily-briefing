import {
  emptyResearchAnnotations,
  parseResearchAnnotations,
} from '../shared/research-annotations.ts'
import type {
  ResearchAnnotations,
  ResearchAnnotationsInput,
} from '../shared/research-annotations.ts'
import type { Database } from './database.ts'
import { getPublishedEditionByDate } from './repository.ts'

interface ResearchAnnotationRow extends Record<string, unknown> {
  notes: string
  highlights: unknown
  pageNotes: unknown
  updatedAt: Date
}

function toResearchAnnotations(row: ResearchAnnotationRow): ResearchAnnotations {
  return parseResearchAnnotations({
    notes: row.notes,
    highlights: row.highlights,
    pageNotes: row.pageNotes,
    updatedAt: row.updatedAt.toISOString(),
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

export async function getResearchAnnotations(
  database: Database,
  date: string,
  researchId: string,
): Promise<ResearchAnnotations | null> {
  if (!await hasPublishedResearch(database, date, researchId)) return null

  const result = await database.query<ResearchAnnotationRow>(`
    SELECT
      notes,
      highlights,
      page_notes AS "pageNotes",
      updated_at AS "updatedAt"
    FROM research_annotations
    WHERE edition_date = $1::date AND research_id = $2
  `, [date, researchId])

  const row = result.rows[0]
  return row ? toResearchAnnotations(row) : emptyResearchAnnotations()
}

export async function saveResearchAnnotations(
  database: Database,
  date: string,
  researchId: string,
  input: ResearchAnnotationsInput,
): Promise<ResearchAnnotations | null> {
  if (!await hasPublishedResearch(database, date, researchId)) return null

  const result = await database.query<ResearchAnnotationRow>(`
    INSERT INTO research_annotations (
      edition_date,
      research_id,
      notes,
      highlights,
      page_notes,
      updated_at
    ) VALUES (
      $1::date,
      $2,
      $3,
      $4::jsonb,
      $5::jsonb,
      clock_timestamp()
    )
    ON CONFLICT (edition_date, research_id) DO UPDATE SET
      notes = EXCLUDED.notes,
      highlights = EXCLUDED.highlights,
      page_notes = EXCLUDED.page_notes,
      updated_at = clock_timestamp()
    RETURNING
      notes,
      highlights,
      page_notes AS "pageNotes",
      updated_at AS "updatedAt"
  `, [
    date,
    researchId,
    input.notes,
    JSON.stringify(input.highlights),
    JSON.stringify(input.pageNotes),
  ])

  const row = result.rows[0]
  if (!row) throw new Error('The research annotations upsert did not produce a row.')
  return toResearchAnnotations(row)
}
