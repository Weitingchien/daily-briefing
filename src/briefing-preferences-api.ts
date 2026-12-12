import {
  parseBriefingPreferencesResponse,
} from '../shared/preferences'
import type { BriefingPreferences } from '../shared/preferences'
import { BriefingApiError } from './briefing-api'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readErrorCode(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.error)) return undefined
  return typeof value.error.code === 'string' ? value.error.code : undefined
}

async function requestPreferences(
  init: RequestInit,
  signal?: AbortSignal,
): Promise<BriefingPreferences> {
  let response: Response
  try {
    response = await fetch('/api/briefing-preferences', { ...init, signal })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  let body: unknown
  try {
    body = await response.json() as unknown
  } catch {
    throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
  }

  if (!response.ok) {
    throw new BriefingApiError(response.status, readErrorCode(body) ?? 'REQUEST_FAILED')
  }

  try {
    return parseBriefingPreferencesResponse(body)
  } catch {
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export function getBriefingPreferences(signal?: AbortSignal): Promise<BriefingPreferences> {
  return requestPreferences({
    headers: { Accept: 'application/json' },
  }, signal)
}

export function updateBriefingPreferences(
  preferences: BriefingPreferences,
  signal?: AbortSignal,
): Promise<BriefingPreferences> {
  return requestPreferences({
    body: JSON.stringify(preferences),
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    method: 'PUT',
  }, signal)
}
