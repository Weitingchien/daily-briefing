import {
  briefingRunDetails,
  isBriefingRunId,
  isBriefingRunOutcome,
  isBriefingRunStage,
} from '../shared/briefing-run'
import type { BriefingRun } from '../shared/briefing-run'
import { isEditionDate } from '../shared/edition'
import { BriefingApiError, requestJson, requestNoContent } from './briefing-api'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) {
    return false
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp)
    && new Date(timestamp).toISOString().slice(0, 19) === value.slice(0, 19)
}

function invalidResponse(): BriefingApiError {
  return new BriefingApiError(502, 'INVALID_RESPONSE')
}

function parseBriefingRun(value: unknown): BriefingRun {
  if (!isRecord(value) || Object.keys(value).length !== 9) throw invalidResponse()

  const { runId, targetEditionDate, trigger, startedAt, stageUpdatedAt, finishedAt, outcome } = value
  if (
    !isBriefingRunId(runId)
    || !isEditionDate(targetEditionDate)
    || (trigger !== 'scheduled' && trigger !== 'manual')
    || !isBriefingRunStage(value.stage)
    || !isUtcTimestamp(startedAt)
    || (stageUpdatedAt !== null && !isUtcTimestamp(stageUpdatedAt))
    || (finishedAt !== null && !isUtcTimestamp(finishedAt))
    || (outcome !== null && !isBriefingRunOutcome(outcome))
    || (finishedAt === null) !== (outcome === null)
  ) {
    throw invalidResponse()
  }

  const startedMs = Date.parse(startedAt)
  const stageUpdatedMs = stageUpdatedAt === null ? null : Date.parse(stageUpdatedAt)
  const finishedMs = finishedAt === null ? null : Date.parse(finishedAt)
  if (
    (stageUpdatedMs !== null && stageUpdatedMs < startedMs)
    || (finishedMs !== null && (finishedMs < startedMs || (stageUpdatedMs !== null && finishedMs < stageUpdatedMs)))
    || (outcome === null && ((value.stage === 'starting') !== (stageUpdatedAt === null)))
  ) {
    throw invalidResponse()
  }

  const { status, stage } = briefingRunDetails(outcome, value.stage)
  if (value.status !== status || value.stage !== stage) throw invalidResponse()

  return { runId, targetEditionDate, trigger, status, stage, startedAt, stageUpdatedAt, finishedAt, outcome }
}

export async function getBriefingRuns(signal?: AbortSignal): Promise<BriefingRun[]> {
  const value = await requestJson('/api/briefing-runs', signal)
  if (!Array.isArray(value)) throw invalidResponse()
  return value.map(parseBriefingRun)
}

export async function deleteAllBriefingRuns(): Promise<void> {
  await requestNoContent('/api/briefing-runs', {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  })
}

export async function getBriefingHealth(
  signal?: AbortSignal,
): Promise<{ status: 'ok'; database: 'ok' }> {
  const value = await requestJson('/api/health', signal)
  if (!isRecord(value) || value.status !== 'ok' || value.database !== 'ok') throw invalidResponse()
  return { status: value.status, database: value.database }
}

export async function getTunnelHealth(signal?: AbortSignal) {
  const value = await requestJson('/api/tunnel-health', signal)
  if (!isRecord(value)) throw invalidResponse()
  const { status } = value
  if (status === 'ready' || status === 'not_ready' || status === 'unavailable' || status === 'not_configured') {
    return status
  }
  throw invalidResponse()
}
