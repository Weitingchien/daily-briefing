import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BriefingRun } from '../shared/briefing-run'
import {
  deleteAllBriefingRuns,
  getBriefingHealth,
  getBriefingRuns,
  getTunnelHealth,
} from './briefing-run-api'

const running = {
  runId: '2584d57e-6d25-4de6-a6e2-95fb019b6099',
  targetEditionDate: '2026-12-03',
  trigger: 'scheduled',
  status: 'running',
  stage: 'starting',
  startedAt: '2026-12-03T00:00:00.000Z',
  stageUpdatedAt: null,
  finishedAt: null,
  outcome: null,
} satisfies BriefingRun

const collecting = {
  ...running,
  runId: '52708f62-5625-4c0a-92aa-60448b532f7a',
  stage: 'collecting_candidates',
  stageUpdatedAt: '2026-12-03T00:01:00.000Z',
} satisfies BriefingRun

const published = {
  ...running,
  runId: '12962994-c8d2-4016-beb0-08fd519a3c19',
  status: 'published',
  stage: 'publishing',
  stageUpdatedAt: '2026-12-03T00:01:30.000Z',
  finishedAt: '2026-12-03T00:02:00Z',
  outcome: 'unchanged',
} satisfies BriefingRun

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => vi.unstubAllGlobals())

describe('briefing run API client', () => {
  it('uses relative read-only endpoints and passes through the abort signal', async () => {
    const health = { status: 'ok', database: 'ok' }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response([running, collecting, published]))
      .mockResolvedValueOnce(response(health))
      .mockResolvedValueOnce(response({ status: 'ready' }))
    const signal = new AbortController().signal
    vi.stubGlobal('fetch', fetchMock)

    await expect(getBriefingRuns(signal)).resolves.toEqual([running, collecting, published])
    await expect(getBriefingHealth(signal)).resolves.toEqual(health)
    await expect(getTunnelHealth(signal)).resolves.toBe('ready')
    const request = { headers: { Accept: 'application/json' }, signal }
    expect(fetchMock.mock.calls).toEqual([
      ['/api/briefing-runs', request],
      ['/api/health', request],
      ['/api/tunnel-health', request],
    ])
  })

  it('accepts an empty history', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([])))

    await expect(getBriefingRuns()).resolves.toEqual([])
  })

  it.each([
    ['non-array', { runs: [] }],
    ['invalid UUID', [{ ...running, runId: 'not-a-uuid' }]],
    ['invalid target date', [{ ...running, targetEditionDate: '2026-02-29' }]],
    ['invalid timestamp date', [{ ...running, startedAt: '2026-02-29T00:00:00.000Z' }]],
    ['non-UTC timestamp', [{ ...running, startedAt: '2026-12-03T08:00:00+08:00' }]],
    ['invalid outcome', [{ ...running, outcome: 'constructor' }]],
    ['unknown stage', [{ ...running, stage: 'unknown_stage' }]],
    ['starting stage with update timestamp', [{ ...running, stageUpdatedAt: '2026-12-03T00:00:10.000Z' }]],
    ['advanced running stage without update timestamp', [{ ...running, stage: 'collecting_candidates' }]],
    ['inconsistent completed stage', [{ ...published, stage: 'starting' }]],
    ['inconsistent status', [{ ...published, status: 'running' }]],
    ['missing completion time', [{ ...published, finishedAt: null }]],
    ['backwards stage update time', [{ ...collecting, stageUpdatedAt: '2026-12-02T23:59:59.000Z' }]],
    ['backwards completion time', [{ ...published, finishedAt: '2026-12-02T23:59:00Z' }]],
    ['completion earlier than stage update', [{ ...published, finishedAt: '2026-12-03T00:01:00.000Z' }]],
  ] as const)('rejects a run history payload with %s', async (_label, body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(body)))

    await expect(getBriefingRuns()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 502,
    })
  })

  it('preserves the database health error without exposing the upstream message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      error: { code: 'DATABASE_UNAVAILABLE', message: 'private connection details' },
    }, 503)))

    await expect(getBriefingHealth()).rejects.toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
      status: 503,
      message: 'Briefing API request failed with status 503.',
    })
  })

  it('rejects a successful health response with an unknown database status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 'ok', database: null })))

    await expect(getBriefingHealth()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 502,
    })
  })

  it('rejects an unexpected tunnel health status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 'live' })))

    await expect(getTunnelHealth()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 502 })
  })

  it('reports network failures for run history', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('private connection details')))

    await expect(getBriefingRuns()).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 })
  })

  it('clears all briefing runs with DELETE and requires a 204 response', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(response({ ok: true }, 200))
    vi.stubGlobal('fetch', fetchMock)

    await expect(deleteAllBriefingRuns()).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[0]).toEqual([
      '/api/briefing-runs',
      { method: 'DELETE', headers: { Accept: 'application/json' } },
    ])
    await expect(deleteAllBriefingRuns()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 200,
    })
  })
})
