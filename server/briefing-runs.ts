import {
  briefingRunDetails,
  briefingRunRetentionDays,
  briefingRunStageOrder,
} from '../shared/briefing-run.ts'
import type {
  BriefingRun,
  BriefingRunCompletionOutcome,
  BriefingRunOutcome,
  BriefingRunStage,
  BriefingRunStart,
  BriefingRunUpdatableStage,
} from '../shared/briefing-run.ts'
import type { Database } from './database.ts'

export {
  briefingRunCompletionOutcomes,
  briefingRunDetails,
  briefingRunOutcomes,
  briefingRunRetentionDays,
  briefingRunStages,
  briefingRunUpdatableStages,
  isBriefingRunCompletionOutcome,
  isBriefingRunId,
  isBriefingRunStage,
  isBriefingRunUpdatableStage,
} from '../shared/briefing-run.ts'
export type {
  BriefingRun,
  BriefingRunCompletionOutcome,
  BriefingRunOutcome,
  BriefingRunStage,
  BriefingRunStart,
  BriefingRunUpdatableStage,
} from '../shared/briefing-run.ts'

type PublicationOutcome = Extract<BriefingRunOutcome, 'published' | 'unchanged'>

interface BriefingRunRow extends BriefingRunStart, Record<string, unknown> {
  currentStage: BriefingRunStage
  startedAt: Date
  stageUpdatedAt: Date | null
  finishedAt: Date | null
  outcome: BriefingRunOutcome | null
}

const runColumns = `
  run_id AS "runId",
  to_char(target_edition_date, 'YYYY-MM-DD') AS "targetEditionDate",
  trigger_type AS "trigger",
  current_stage AS "currentStage",
  started_at AS "startedAt",
  stage_updated_at AS "stageUpdatedAt",
  finished_at AS "finishedAt",
  outcome
`

function toBriefingRun(row: BriefingRunRow): BriefingRun {
  const { currentStage, ...rest } = row
  return {
    ...rest,
    startedAt: row.startedAt.toISOString(),
    stageUpdatedAt: row.stageUpdatedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    ...briefingRunDetails(row.outcome, currentStage),
  }
}

async function findRun(database: Database, runId: string): Promise<BriefingRunRow | null> {
  const result = await database.query<BriefingRunRow>(`
    SELECT ${runColumns}
    FROM briefing_runs
    WHERE run_id = $1::uuid
  `, [runId])
  return result.rows[0] ?? null
}

const taipeiOffsetMs = 8 * 60 * 60 * 1000
const taipeiDateFormatter = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Taipei',
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function getBriefingRunRetentionCutoff(now: Date = new Date()): Date {
  const parts = Object.fromEntries(
    taipeiDateFormatter.formatToParts(now).map(({ type, value }) => [type, value]),
  )
  const year = Number(parts.year)
  const month = Number(parts.month)
  const day = Number(parts.day)
  return new Date(Date.UTC(year, month - 1, day - (briefingRunRetentionDays - 1)) - taipeiOffsetMs)
}

export async function pruneExpiredBriefingRuns(
  database: Database,
  now: Date = new Date(),
): Promise<Date> {
  const cutoff = getBriefingRunRetentionCutoff(now)
  await database.query(`
    DELETE FROM briefing_runs
    WHERE started_at < $1::timestamptz
  `, [cutoff.toISOString()])
  return cutoff
}

export async function clearBriefingRuns(database: Database): Promise<void> {
  await database.query('DELETE FROM briefing_runs')
}

export async function getBriefingRun(database: Database, runId: string) {
  const row = await findRun(database, runId)
  return row ? toBriefingRun(row) : null
}

export async function getRecentBriefingRuns(database: Database, now: Date = new Date()) {
  const cutoff = await pruneExpiredBriefingRuns(database, now)
  const result = await database.query<BriefingRunRow>(`
    SELECT ${runColumns}
    FROM briefing_runs
    WHERE started_at >= $1::timestamptz
    ORDER BY started_at DESC, run_id DESC
    LIMIT 20
  `, [cutoff.toISOString()])
  return result.rows.map(toBriefingRun)
}

export async function lockBriefingRunForPublication(database: Database, runId: string) {
  const result = await database.query<Pick<BriefingRunRow, 'targetEditionDate' | 'outcome'>>(`
    SELECT to_char(target_edition_date, 'YYYY-MM-DD') AS "targetEditionDate", outcome
    FROM briefing_runs
    WHERE run_id = $1::uuid
    FOR UPDATE
  `, [runId])
  return result.rows[0] ?? null
}

export async function startBriefingRun(
  database: Database,
  input: BriefingRunStart,
  now: Date = new Date(),
) {
  const inserted = await database.query<BriefingRunRow>(`
    INSERT INTO briefing_runs (run_id, target_edition_date, trigger_type)
    VALUES ($1::uuid, $2::date, $3)
    ON CONFLICT (run_id) DO NOTHING
    RETURNING ${runColumns}
  `, [input.runId, input.targetEditionDate, input.trigger])
  if (inserted.rows[0]) {
    await pruneExpiredBriefingRuns(database, now)
    return { kind: 'created', run: toBriefingRun(inserted.rows[0]) } as const
  }

  // A separate statement can see a concurrent insert that just committed.
  const existing = await findRun(database, input.runId)
  if (!existing) throw new Error('The conflicting briefing run was not found.')
  if (existing.targetEditionDate !== input.targetEditionDate || existing.trigger !== input.trigger) {
    return { kind: 'conflict' } as const
  }
  return { kind: 'unchanged', run: toBriefingRun(existing) } as const
}

async function finishRunningBriefing(
  database: Database,
  runId: string,
  outcome: BriefingRunOutcome,
) {
  const { stage } = briefingRunDetails(outcome)
  const completed = await database.query<BriefingRunRow>(`
    UPDATE briefing_runs
    SET
      outcome = $2,
      current_stage = $3,
      finished_at = greatest(started_at, COALESCE(stage_updated_at, started_at), clock_timestamp())
    WHERE run_id = $1::uuid AND finished_at IS NULL
    RETURNING ${runColumns}
  `, [runId, outcome, stage])
  return completed.rows[0] ?? null
}

export async function updateBriefingRunStage(
  database: Database,
  runId: string,
  stage: BriefingRunUpdatableStage,
) {
  return database.transaction(async (transaction) => {
    const result = await transaction.query<BriefingRunRow>(`
      SELECT ${runColumns}
      FROM briefing_runs
      WHERE run_id = $1::uuid
      FOR UPDATE
    `, [runId])
    const existing = result.rows[0]
    if (!existing) return { kind: 'missing' } as const
    if (existing.finishedAt !== null) return { kind: 'conflict' } as const

    const currentOrder = briefingRunStageOrder(existing.currentStage)
    const nextOrder = briefingRunStageOrder(stage)
    if (nextOrder < currentOrder) return { kind: 'conflict' } as const
    if (nextOrder === currentOrder) return { kind: 'updated', run: toBriefingRun(existing) } as const

    const updated = await transaction.query<BriefingRunRow>(`
      UPDATE briefing_runs
      SET
        current_stage = $2,
        stage_updated_at = greatest(started_at, COALESCE(stage_updated_at, started_at), clock_timestamp())
      WHERE run_id = $1::uuid
      RETURNING ${runColumns}
    `, [runId, stage])
    const row = updated.rows[0]
    if (!row) throw new Error('The locked briefing run stage could not be updated.')
    return { kind: 'updated', run: toBriefingRun(row) } as const
  })
}

export async function recordBriefingRunPublication(
  database: Database,
  runId: string,
  outcome: PublicationOutcome,
): Promise<void> {
  const completed = await finishRunningBriefing(database, runId, outcome)
  if (!completed) throw new Error('The locked briefing run could not be completed.')
}

export async function completeBriefingRun(
  database: Database,
  runId: string,
  outcome: BriefingRunCompletionOutcome,
) {
  const completed = await finishRunningBriefing(database, runId, outcome)
  if (completed) return { kind: 'completed', run: toBriefingRun(completed) } as const

  const existing = await findRun(database, runId)
  if (!existing) return { kind: 'missing' } as const
  if (existing.outcome !== outcome) return { kind: 'conflict' } as const
  return { kind: 'completed', run: toBriefingRun(existing) } as const
}
