import { describe, expect, it, vi } from 'vitest'

import { BriefingApiError, createBriefingApiClient } from './briefing-api-client.ts'
import { makeEdition } from './test-fixture.ts'

const ingestToken = 'test-ingest-token-0123456789abcdef'
const preferences = {
  expectedRunTime: '08:00',
  keywords: ['natural language processing', 'software engineering'],
  newsPublishLimit: 5,
  researchPublishLimit: 5,
  scheduleTimezone: 'Asia/Taipei',
}
const runStart = {
  runId: '00000000-0000-4000-8000-00000000000a',
  targetEditionDate: '2026-12-01',
  trigger: 'manual',
} as const
const startedRun = {
  ...runStart,
  startedAt: '2026-12-01T00:00:00.000Z',
  stageUpdatedAt: null,
  finishedAt: null,
  outcome: null,
  status: 'running',
  stage: 'starting',
}
const collectingRun = {
  ...startedRun,
  stage: 'collecting_candidates',
  stageUpdatedAt: '2026-12-01T00:00:30.000Z',
}
const completedRun = {
  ...startedRun,
  stageUpdatedAt: '2026-12-01T00:00:30.000Z',
  finishedAt: '2026-12-01T00:01:00.000Z',
  outcome: 'no_keywords',
  status: 'skipped',
  stage: 'loading_preferences',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    status,
  })
}

function createClient(fetchMock: typeof fetch, timeoutMs = 1000) {
  return createBriefingApiClient({
    apiOrigin: new URL('http://127.0.0.1:3000'),
    fetch: fetchMock,
    ingestToken,
    timeoutMs,
  })
}

describe('briefing API client', () => {
  it('starts a run and reads back the existing terminal result on replay', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(startedRun, 201))
      .mockResolvedValueOnce(jsonResponse(completedRun))
    const client = createClient(fetchMock)
    const input = { ...runStart, runId: runStart.runId.toUpperCase() }

    await expect(client.startBriefingRun(input)).resolves.toEqual(startedRun)
    await expect(client.startBriefingRun(input)).resolves.toEqual(completedRun)
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toBe('http://127.0.0.1:3000/api/briefing-runs')
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${ingestToken}`)
      expect(JSON.parse(String(init?.body))).toEqual(input)
    }
  })

  it('completes a run with a server-side token and a bounded outcome', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(completedRun))

    await expect(createClient(fetchMock).completeBriefingRun(runStart.runId, 'no_keywords'))
      .resolves.toEqual(completedRun)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`http://127.0.0.1:3000/api/briefing-runs/${runStart.runId}/complete`)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${ingestToken}`)
    expect(JSON.parse(String(init?.body))).toEqual({ outcome: 'no_keywords' })
  })

  it('updates an active run stage with a server-side token', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(collectingRun))

    await expect(createClient(fetchMock).updateBriefingRunStage(runStart.runId, 'collecting_candidates'))
      .resolves.toEqual(collectingRun)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`http://127.0.0.1:3000/api/briefing-runs/${runStart.runId}/stage`)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${ingestToken}`)
    expect(JSON.parse(String(init?.body))).toEqual({ stage: 'collecting_candidates' })
  })

  it.each(['published', 'unchanged'])('accepts the saved %s outcome on start replay', async (outcome) => {
    const run = { ...completedRun, outcome, status: 'published', stage: 'publishing' }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(run))

    await expect(createClient(fetchMock).startBriefingRun(runStart)).resolves.toEqual(run)
  })

  it('rejects uncorrelated and inconsistent run responses', async () => {
    for (const body of [
      { ...startedRun, runId: '00000000-0000-4000-8000-00000000000b' },
      { ...startedRun, targetEditionDate: '2026-12-02' },
      { ...startedRun, trigger: 'scheduled' },
      { ...startedRun, stage: 'publishing' },
      { ...startedRun, stageUpdatedAt: '2026-12-01T00:00:10.000Z' },
      { ...startedRun, extra: ingestToken },
    ]) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(body))
      await expect(createClient(fetchMock).startBriefingRun(runStart))
        .rejects.toMatchObject({ code: 'invalid-response' })
    }

    const mismatchedStage = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(collectingRun))
    await expect(createClient(mismatchedStage).updateBriefingRunStage(runStart.runId, 'checking_sources'))
      .rejects.toMatchObject({ code: 'invalid-response' })

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(completedRun))
    await expect(createClient(fetchMock).completeBriefingRun(runStart.runId, 'no_new_content'))
      .rejects.toMatchObject({ code: 'invalid-response' })
  })

  it.each([
    [409, 'BRIEFING_RUN_CONFLICT', 'conflict'],
    [404, 'BRIEFING_RUN_NOT_FOUND', 'missing'],
  ] as const)('maps the %s %s run response to a safe result', async (status, code, result) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      error: { code, message: ingestToken },
    }, status))
    await expect(createClient(fetchMock).completeBriefingRun(runStart.runId, 'no_keywords'))
      .resolves.toBe(result)
  })

  it('checks health without sending the ingestion token', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ database: 'ok', status: 'ok' }))

    await expect(createClient(fetchMock).checkService()).resolves.toBeUndefined()

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:3000/api/health')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(new Headers(init?.headers).has('Authorization')).toBe(false)
  })

  it('loads strict local preferences without sending the ingestion token', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(preferences))

    await expect(createClient(fetchMock).getBriefingPreferences()).resolves.toEqual(preferences)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:3000/api/briefing-preferences')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(new Headers(init?.headers).has('Authorization')).toBe(false)
  })

  it('loads preferences with independent conference limits', async () => {
    const withConferences = {
      ...preferences,
      newsPublishLimit: 0,
      researchPublishLimit: 0,
      conferencePublishLimits: { ICLR: 10, EMNLP: 4 },
    }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(withConferences))

    await expect(createClient(fetchMock).getBriefingPreferences()).resolves.toEqual(withConferences)
  })

  it('rejects malformed or extended preference responses', async () => {
    for (const body of [
      { ...preferences, extra: true },
      { ...preferences, keywords: 'private keyword' },
      { ...preferences, expectedRunTime: '8:00' },
      { ...preferences, newsPublishLimit: 11 },
      { ...preferences, researchPublishLimit: -1 },
      { ...preferences, newsPublishLimit: 0, researchPublishLimit: 0 },
      { ...preferences, scheduleTimezone: 'not/a-zone' },
      { ...preferences, conferencePublishLimits: { Unknown: 10 } },
      { ...preferences, conferencePublishLimits: { ICLR: 11 } },
    ]) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(body))
      await expect(createClient(fetchMock).getBriefingPreferences())
        .rejects.toMatchObject({ code: 'invalid-response' })
    }
  })

  it('maps preference API failures without exposing upstream details', async () => {
    const privateKeyword = 'private-keyword-that-must-not-leak'
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      error: { code: 'DATABASE_UNAVAILABLE', message: privateKeyword },
    }, 503))

    const error = await createClient(fetchMock).getBriefingPreferences()
      .catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(BriefingApiError)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(String(error)).not.toContain(privateKeyword)
  })

  it('checks candidate sources with server-side authorization and preserves input order', async () => {
    const urls = ['https://example.com/used', 'https://example.com/new']
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ used: [true, false] }))

    await expect(createClient(fetchMock).checkBriefingSources(urls))
      .resolves.toEqual([true, false])

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:3000/api/briefing-sources/check')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${ingestToken}`)
    expect(JSON.parse(String(init?.body))).toEqual({ urls })
  })

  it.each([
    [201, 'created'],
    [200, 'unchanged'],
  ] as const)('maps a %s response to %s', async (status, expected) => {
    const edition = makeEdition()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(edition, status))

    await expect(createClient(fetchMock).publishBriefing(edition)).resolves.toBe(expected)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:3000/api/briefings')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${ingestToken}`)
    expect(JSON.parse(String(init?.body))).toEqual(edition)
  })

  it.each([
    ['BRIEFING_CONFLICT', 'conflict'],
    ['BRIEFING_SOURCE_CONFLICT', 'duplicate_source'],
  ] as const)('maps %s without exposing upstream details', async (code, expected) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      error: { code, message: `private ${ingestToken}` },
    }, 409))

    await expect(createClient(fetchMock).publishBriefing(makeEdition())).resolves.toBe(expected)
  })

  it.each([
    [201, 'created'],
    [200, 'unchanged'],
  ] as const)('sends a run ID with publication and maps %s to %s', async (status, expected) => {
    const edition = makeEdition()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(edition, status))

    await expect(createClient(fetchMock).publishBriefing(edition, runStart.runId)).resolves.toBe(expected)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:3000/api/briefings')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${ingestToken}`)
    expect(JSON.parse(String(init?.body))).toEqual({ edition, runId: runStart.runId })
  })

  it.each([
    [404, 'BRIEFING_RUN_NOT_FOUND', 'run-not-found'],
    [409, 'BRIEFING_RUN_CONFLICT', 'run-conflict'],
  ] as const)('maps a %s %s publication failure to %s', async (status, code, expected) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      error: { code, message: ingestToken },
    }, status))

    const error = await createClient(fetchMock).publishBriefing(makeEdition(), runStart.runId)
      .catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: expected })
    expect(String(error)).not.toContain(ingestToken)
  })

  it('rejects malformed source-check responses', async () => {
    for (const body of [
      { used: [true] },
      { used: [true, 'false'] },
      { used: [true, false], extra: true },
      { used: 'not-an-array' },
    ]) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(body))
      await expect(createClient(fetchMock).checkBriefingSources([
        'https://example.com/one',
        'https://example.com/two',
      ])).rejects.toMatchObject({ code: 'invalid-response' })
    }
  })

  it.each([
    [401, 'UNAUTHORIZED', 'unauthorized'],
    [503, 'DATABASE_UNAVAILABLE', 'unavailable'],
  ] as const)(
    'maps a sanitized %s source-check error',
    async (status, upstreamCode, expectedCode) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
        error: { code: upstreamCode, message: `secret ${ingestToken}` },
      }, status))

      const error = await createClient(fetchMock)
        .checkBriefingSources(['https://example.com/source'])
        .catch((reason: unknown) => reason)

      expect(error).toBeInstanceOf(BriefingApiError)
      expect(error).toMatchObject({ code: expectedCode })
      expect(String(error)).not.toContain(ingestToken)
    },
  )

  it.each([
    [401, 'UNAUTHORIZED', 'unauthorized'],
    [413, 'PAYLOAD_TOO_LARGE', 'invalid-briefing'],
    [422, 'INVALID_BRIEFING', 'invalid-briefing'],
    [503, 'DATABASE_UNAVAILABLE', 'unavailable'],
  ] as const)('maps a sanitized %s API error', async (status, upstreamCode, expectedCode) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      error: { code: upstreamCode, message: `secret ${ingestToken}` },
    }, status))

    const error = await createClient(fetchMock).publishBriefing(makeEdition()).catch(
      (reason: unknown) => reason,
    )

    expect(error).toBeInstanceOf(BriefingApiError)
    expect(error).toMatchObject({ code: expectedCode })
    expect(String(error)).not.toContain(ingestToken)
  })

  it('rejects malformed or mismatched successful responses', async () => {
    const wrongEdition = { ...makeEdition(), date: '2026-11-30' }
    const mismatched = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(wrongEdition, 201))
    await expect(createClient(mismatched).publishBriefing(makeEdition()))
      .rejects.toMatchObject({ code: 'invalid-response' })

    const nonJson = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 }))
    await expect(createClient(nonJson).checkService())
      .rejects.toMatchObject({ code: 'invalid-response' })

    const malformedJson = vi.fn<typeof fetch>().mockResolvedValue(new Response('{', {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    }))
    await expect(createClient(malformedJson).checkService())
      .rejects.toMatchObject({ code: 'invalid-response' })
  })

  it('maps health failures and rejects oversized API responses', async () => {
    const unavailable = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      error: { code: 'DATABASE_UNAVAILABLE' },
    }, 503))
    await expect(createClient(unavailable).checkService())
      .rejects.toMatchObject({ code: 'unavailable' })

    const cancel = vi.fn()
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      new ReadableStream<Uint8Array>({ cancel, start: () => undefined }),
      {
        headers: {
          'Content-Length': String(2 * 1024 * 1024 + 1),
          'Content-Type': 'application/json',
        },
        status: 200,
      },
    ))
    await expect(createClient(oversized).checkService())
      .rejects.toMatchObject({ code: 'invalid-response' })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('times out a stalled request and clears it without retrying', async () => {
    const fetchMock = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))

    await expect(createClient(fetchMock, 10).checkService())
      .rejects.toMatchObject({ code: 'timeout' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the timeout active while reading the response body', async () => {
    const body = new ReadableStream<Uint8Array>({ start: () => undefined })
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    }))

    await expect(createClient(fetchMock, 10).checkService())
      .rejects.toMatchObject({ code: 'timeout' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('treats redirects and network errors as unavailable without retrying', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('redirect blocked'))

    await expect(createClient(fetchMock).publishBriefing(makeEdition()))
      .rejects.toMatchObject({ code: 'unavailable' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
