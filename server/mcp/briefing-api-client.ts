import { isDeepStrictEqual } from 'node:util'
import type {
  ReadableStreamDefaultReader,
  ReadableStreamReadResult,
} from 'node:stream/web'

import type {
  BriefingRun,
  BriefingRunCompletionOutcome,
  BriefingRunStart,
  BriefingRunUpdatableStage,
} from '../briefing-runs.ts'
import { parseEdition } from '../edition.ts'
import type { Edition } from '../edition.ts'
import { parseBriefingPreferences } from '../../shared/preferences.ts'
import type { BriefingPreferences } from '../../shared/preferences.ts'
import { briefingRunSchema } from './schemas.ts'

export type PublishBriefingResult = 'created' | 'unchanged' | 'conflict' | 'duplicate_source'
export type BriefingRunResult = BriefingRun | 'conflict' | 'missing'
export type BriefingApiErrorCode =
  | 'invalid-briefing'
  | 'invalid-response'
  | 'run-conflict'
  | 'run-not-found'
  | 'timeout'
  | 'unauthorized'
  | 'unavailable'

export class BriefingApiError extends Error {
  readonly code: BriefingApiErrorCode

  constructor(code: BriefingApiErrorCode) {
    super('The local briefing API request failed.')
    this.name = 'BriefingApiError'
    this.code = code
  }
}

export interface BriefingApiClient {
  checkBriefingSources(urls: string[]): Promise<boolean[]>
  checkService(): Promise<void>
  completeBriefingRun(runId: string, outcome: BriefingRunCompletionOutcome): Promise<BriefingRunResult>
  getBriefingPreferences(): Promise<BriefingPreferences>
  publishBriefing(edition: Edition, runId?: string): Promise<PublishBriefingResult>
  startBriefingRun(input: BriefingRunStart): Promise<BriefingRunResult>
  updateBriefingRunStage(runId: string, stage: BriefingRunUpdatableStage): Promise<BriefingRunResult>
}

interface BriefingApiClientOptions {
  apiOrigin: URL
  fetch?: typeof fetch
  ingestToken: string
  timeoutMs: number
}

const maximumResponseBodyBytes = 2 * 1024 * 1024
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function apiErrorCode(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.error)) return null
  return typeof value.error.code === 'string' ? value.error.code : null
}

async function readBodyChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) throw new BriefingApiError('timeout')

  return await new Promise((resolve, reject) => {
    const handleAbort = () => {
      void reader.cancel().catch(() => undefined)
      reject(new BriefingApiError('timeout'))
    }

    signal.addEventListener('abort', handleAbort, { once: true })
    void reader.read().then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', handleAbort)
    })
  })
}

async function readJsonResponse(response: Response, signal: AbortSignal): Promise<unknown> {
  const contentType = response.headers.get('content-type')
  if (contentType?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    void response.body?.cancel().catch(() => undefined)
    throw new BriefingApiError('invalid-response')
  }

  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null) {
    const length = Number(declaredLength)
    if (!Number.isSafeInteger(length) || length < 0 || length > maximumResponseBodyBytes) {
      void response.body?.cancel().catch(() => undefined)
      throw new BriefingApiError('invalid-response')
    }
  }

  if (!response.body) throw new BriefingApiError('invalid-response')

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0

  while (true) {
    const { done, value } = await readBodyChunk(reader, signal)
    if (done) break
    size += value.byteLength
    if (size > maximumResponseBodyBytes) {
      void reader.cancel().catch(() => undefined)
      throw new BriefingApiError('invalid-response')
    }
    chunks.push(value)
  }

  try {
    const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size)
    return JSON.parse(utf8Decoder.decode(bytes)) as unknown
  } catch {
    throw new BriefingApiError('invalid-response')
  }
}

function hasHealthyDatabase(value: unknown): boolean {
  return isRecord(value)
    && Object.keys(value).length === 2
    && value.status === 'ok'
    && value.database === 'ok'
}

function parseUsedSources(value: unknown, expectedLength: number): boolean[] {
  if (
    !isRecord(value)
    || Object.keys(value).length !== 1
    || !Array.isArray(value.used)
    || value.used.length !== expectedLength
    || !value.used.every((used) => typeof used === 'boolean')
  ) {
    throw new BriefingApiError('invalid-response')
  }

  return [...value.used] as boolean[]
}

function parsePreferences(value: unknown): BriefingPreferences {
  try {
    return parseBriefingPreferences(value)
  } catch {
    throw new BriefingApiError('invalid-response')
  }
}

function parseBriefingRunError(status: number, body: unknown): 'conflict' | 'missing' {
  const code = apiErrorCode(body)
  if (status === 409 && code === 'BRIEFING_RUN_CONFLICT') return 'conflict'
  if (status === 404 && code === 'BRIEFING_RUN_NOT_FOUND') return 'missing'
  if (status === 401 && code === 'UNAUTHORIZED') throw new BriefingApiError('unauthorized')
  if (status === 503 && code === 'DATABASE_UNAVAILABLE') throw new BriefingApiError('unavailable')
  throw new BriefingApiError('invalid-response')
}

function parseBriefingRun(body: unknown, runId: string): BriefingRun {
  const run = briefingRunSchema.safeParse(body)
  if (!run.success || run.data.runId.toLowerCase() !== runId.toLowerCase()) {
    throw new BriefingApiError('invalid-response')
  }
  return run.data
}

export function createBriefingApiClient(options: BriefingApiClientOptions): BriefingApiClient {
  const fetchJson = async (
    pathname: string,
    init: RequestInit,
  ): Promise<{ body: unknown; response: Response }> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs)

    try {
      const response = await (options.fetch ?? fetch)(new URL(pathname, options.apiOrigin), {
        ...init,
        redirect: 'error',
        signal: controller.signal,
      })
      return { body: await readJsonResponse(response, controller.signal), response }
    } catch (error) {
      const timedOut = controller.signal.aborted
      controller.abort()
      if (error instanceof BriefingApiError) throw error
      throw new BriefingApiError(timedOut ? 'timeout' : 'unavailable')
    } finally {
      clearTimeout(timeout)
    }
  }

  const postJson = (pathname: string, data: unknown) => fetchJson(pathname, {
    body: JSON.stringify(data),
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${options.ingestToken}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })

  return {
    async checkBriefingSources(urls: string[]): Promise<boolean[]> {
      const { body, response } = await postJson('/api/briefing-sources/check', { urls })

      if (response.status === 200) return parseUsedSources(body, urls.length)

      const code = apiErrorCode(body)
      if (response.status === 401 && code === 'UNAUTHORIZED') {
        throw new BriefingApiError('unauthorized')
      }
      if (response.status === 503 && code === 'DATABASE_UNAVAILABLE') {
        throw new BriefingApiError('unavailable')
      }
      throw new BriefingApiError('invalid-response')
    },

    async checkService(): Promise<void> {
      const { body, response } = await fetchJson('/api/health', {
        headers: { Accept: 'application/json' },
        method: 'GET',
      })

      if (response.status === 503) throw new BriefingApiError('unavailable')
      if (response.status !== 200 || !hasHealthyDatabase(body)) {
        throw new BriefingApiError('invalid-response')
      }
    },

    async completeBriefingRun(runId: string, outcome: BriefingRunCompletionOutcome) {
      const { body, response } = await postJson(
        `/api/briefing-runs/${encodeURIComponent(runId)}/complete`,
        { outcome },
      )
      if (response.status !== 200) return parseBriefingRunError(response.status, body)

      const run = parseBriefingRun(body, runId)
      if (run.outcome !== outcome) throw new BriefingApiError('invalid-response')
      return run
    },

    async getBriefingPreferences(): Promise<BriefingPreferences> {
      const { body, response } = await fetchJson('/api/briefing-preferences', {
        headers: { Accept: 'application/json' },
        method: 'GET',
      })

      if (response.status === 200) return parsePreferences(body)

      const code = apiErrorCode(body)
      if (response.status === 503 && code === 'DATABASE_UNAVAILABLE') {
        throw new BriefingApiError('unavailable')
      }
      throw new BriefingApiError('invalid-response')
    },

    async publishBriefing(edition: Edition, runId?: string): Promise<PublishBriefingResult> {
      const { body, response } = await postJson(
        '/api/briefings',
        runId === undefined ? edition : { edition, runId },
      )

      if (response.status === 200 || response.status === 201) {
        let returnedEdition: Edition
        try {
          returnedEdition = parseEdition(body)
        } catch {
          throw new BriefingApiError('invalid-response')
        }

        if (!isDeepStrictEqual(returnedEdition, edition)) {
          throw new BriefingApiError('invalid-response')
        }
        return response.status === 201 ? 'created' : 'unchanged'
      }

      const code = apiErrorCode(body)
      if (response.status === 409 && code === 'BRIEFING_CONFLICT') return 'conflict'
      if (response.status === 409 && code === 'BRIEFING_SOURCE_CONFLICT') {
        return 'duplicate_source'
      }
      if (response.status === 404 && code === 'BRIEFING_RUN_NOT_FOUND') {
        throw new BriefingApiError('run-not-found')
      }
      if (response.status === 409 && code === 'BRIEFING_RUN_CONFLICT') {
        throw new BriefingApiError('run-conflict')
      }
      if (response.status === 401 && code === 'UNAUTHORIZED') {
        throw new BriefingApiError('unauthorized')
      }
      if (
        (response.status === 413 && code === 'PAYLOAD_TOO_LARGE')
        || (response.status === 422 && code === 'INVALID_BRIEFING')
      ) {
        throw new BriefingApiError('invalid-briefing')
      }
      if (response.status === 503 && code === 'DATABASE_UNAVAILABLE') {
        throw new BriefingApiError('unavailable')
      }
      throw new BriefingApiError('invalid-response')
    },

    async startBriefingRun(input: BriefingRunStart) {
      const { body, response } = await postJson('/api/briefing-runs', input)
      if (response.status !== 200 && response.status !== 201) {
        return parseBriefingRunError(response.status, body)
      }

      const run = parseBriefingRun(body, input.runId)
      if (run.targetEditionDate !== input.targetEditionDate || run.trigger !== input.trigger) {
        throw new BriefingApiError('invalid-response')
      }
      return run
    },

    async updateBriefingRunStage(runId: string, stage: BriefingRunUpdatableStage) {
      const { body, response } = await postJson(
        `/api/briefing-runs/${encodeURIComponent(runId)}/stage`,
        { stage },
      )
      if (response.status !== 200) return parseBriefingRunError(response.status, body)

      const run = parseBriefingRun(body, runId)
      if (run.status !== 'running' || run.stage !== stage) {
        throw new BriefingApiError('invalid-response')
      }
      return run
    },
  }
}
