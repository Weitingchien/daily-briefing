import {
  InvalidEditionError,
  parseStoredEdition,
} from '../shared/edition'
import type { Highlight, StoredEdition } from '../shared/edition'

export class BriefingApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(status: number, code: string) {
    super(`Briefing API request failed with status ${status}.`)
    this.name = 'BriefingApiError'
    this.code = code
    this.status = status
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readErrorCode(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.error)) return undefined
  return typeof value.error.code === 'string' ? value.error.code : undefined
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json() as unknown
  } catch {
    throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
  }
}

async function request(path: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  if (!response.ok) {
    const body = await readJson(response)
    throw new BriefingApiError(response.status, readErrorCode(body) ?? 'REQUEST_FAILED')
  }
  return response
}

export async function requestNoContent(path: string, init: RequestInit): Promise<void> {
  const response = await request(path, init)
  if (response.status !== 204) throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
}

export async function requestJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await request(path, { headers: { Accept: 'application/json' }, signal })
  return readJson(response)
}

function parseApiEdition(value: unknown): StoredEdition {
  try {
    return parseStoredEdition(value)
  } catch (error) {
    if (!(error instanceof InvalidEditionError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function getLatestEdition(signal?: AbortSignal): Promise<StoredEdition> {
  return parseApiEdition(await requestJson('/api/briefings/latest', signal))
}

export async function listEditions(signal?: AbortSignal): Promise<StoredEdition[]> {
  const value = await requestJson('/api/briefings', signal)
  if (!Array.isArray(value)) throw new BriefingApiError(502, 'INVALID_RESPONSE')

  return value.map(parseApiEdition)
}

export async function getEditionByDate(date: string, signal?: AbortSignal): Promise<StoredEdition> {
  const value = await requestJson(`/api/briefings/${encodeURIComponent(date)}`, signal)
  return parseApiEdition(value)
}

export async function deleteArticle(date: string, kind: Highlight['kind'], id: string): Promise<void> {
  const response = await request(`/api/briefings/${encodeURIComponent(date)}/articles`, {
    method: 'DELETE',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, id }),
  })
  if (response.status !== 204) throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
}
