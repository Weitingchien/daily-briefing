import {
  InvalidResearchAnnotationsError,
  parseHighlightTranslation,
  parseResearchAnnotations,
} from '../shared/research-annotations'
import type {
  HighlightTranslation,
  ResearchAnnotations,
  ResearchAnnotationsInput,
  SynthesizeResearchSpeechRequest,
  TranslateResearchQuoteRequest,
} from '../shared/research-annotations'
import {
  InvalidResearchQaError,
  parseResearchQaModelsResponse,
  parseResearchQaSession,
} from '../shared/research-qa'
import type {
  AskResearchQuestionRequest,
  ResearchQaModelsResponse,
  ResearchQaSession,
} from '../shared/research-qa'
import {
  InvalidResearchReadingError,
  parseResearchReadingListResponse,
  parseResearchReadingStatus,
} from '../shared/research-reading'
import type {
  ResearchReadingListResponse,
  ResearchReadingStatus,
} from '../shared/research-reading'
import { BriefingApiError, requestJson } from './briefing-api'

function researchBasePath(date: string, researchId: string): string {
  return `/api/briefings/${encodeURIComponent(date)}/research/${encodeURIComponent(researchId)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readErrorCode(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.error)) return undefined
  return typeof value.error.code === 'string' ? value.error.code : undefined
}

function parseApiAnnotations(value: unknown): ResearchAnnotations {
  try {
    return parseResearchAnnotations(value)
  } catch (error) {
    if (!(error instanceof InvalidResearchAnnotationsError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function getResearchAnnotations(
  date: string,
  researchId: string,
  signal?: AbortSignal,
): Promise<ResearchAnnotations> {
  const value = await requestJson(`${researchBasePath(date, researchId)}/annotations`, signal)
  return parseApiAnnotations(value)
}

export async function saveResearchAnnotations(
  date: string,
  researchId: string,
  input: ResearchAnnotationsInput,
): Promise<ResearchAnnotations> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/annotations`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    })
  } catch {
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
  return parseApiAnnotations(body)
}

export async function fetchResearchPdfBytes(
  date: string,
  researchId: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/pdf`, {
      headers: { Accept: 'application/pdf, application/json' },
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  if (!response.ok) {
    let code = 'PDF_FETCH_FAILED'
    try {
      const body = await response.json() as unknown
      code = readErrorCode(body) ?? code
    } catch {
      // Keep default failure code when upstream returned non-JSON.
    }
    throw new BriefingApiError(response.status, code)
  }

  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength < 5) {
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
  return bytes
}

export async function translateResearchQuote(
  date: string,
  researchId: string,
  input: TranslateResearchQuoteRequest,
): Promise<HighlightTranslation> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/translate`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    })
  } catch {
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  let body: unknown
  try {
    body = await response.json() as unknown
  } catch {
    throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
  }

  if (!response.ok) {
    throw new BriefingApiError(response.status, readErrorCode(body) ?? 'TRANSLATE_FAILED')
  }

  try {
    return parseHighlightTranslation(body)
  } catch (error) {
    if (!(error instanceof InvalidResearchAnnotationsError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function synthesizeResearchSpeech(
  date: string,
  researchId: string,
  input: SynthesizeResearchSpeechRequest,
  signal?: AbortSignal,
): Promise<Blob> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/speech`, {
      method: 'POST',
      headers: {
        Accept: 'audio/wav, application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  if (!response.ok) {
    let code = 'SPEECH_FAILED'
    try {
      const body = await response.json() as unknown
      code = readErrorCode(body) ?? code
    } catch {
      // Keep default failure code when upstream returned non-JSON.
    }
    throw new BriefingApiError(response.status, code)
  }

  const blob = await response.blob()
  if (blob.size < 44) {
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
  return blob
}

function parseApiQaSession(value: unknown): ResearchQaSession {
  try {
    return parseResearchQaSession(value)
  } catch (error) {
    if (!(error instanceof InvalidResearchQaError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function getResearchQaModels(
  signal?: AbortSignal,
): Promise<ResearchQaModelsResponse> {
  const value = await requestJson('/api/research-qa/models', signal)
  try {
    return parseResearchQaModelsResponse(value)
  } catch (error) {
    if (!(error instanceof InvalidResearchQaError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function getResearchQaSession(
  date: string,
  researchId: string,
  signal?: AbortSignal,
): Promise<ResearchQaSession> {
  const value = await requestJson(`${researchBasePath(date, researchId)}/qa`, signal)
  return parseApiQaSession(value)
}

export async function askResearchQuestion(
  date: string,
  researchId: string,
  input: AskResearchQuestionRequest,
): Promise<ResearchQaSession> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/qa`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    })
  } catch {
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  let body: unknown
  try {
    body = await response.json() as unknown
  } catch {
    throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
  }

  if (!response.ok) {
    throw new BriefingApiError(response.status, readErrorCode(body) ?? 'QA_FAILED')
  }

  return parseApiQaSession(body)
}

export async function deleteResearchQaTurn(
  date: string,
  researchId: string,
  turnId: string,
): Promise<ResearchQaSession> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/qa/${encodeURIComponent(turnId)}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  let body: unknown
  try {
    body = await response.json() as unknown
  } catch {
    throw new BriefingApiError(response.status, 'INVALID_RESPONSE')
  }

  if (!response.ok) {
    throw new BriefingApiError(response.status, readErrorCode(body) ?? 'QA_DELETE_FAILED')
  }

  return parseApiQaSession(body)
}

export async function resetResearchQaSession(
  date: string,
  researchId: string,
): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/qa`, {
      method: 'DELETE',
    })
  } catch {
    throw new BriefingApiError(0, 'NETWORK_ERROR')
  }

  if (!response.ok && response.status !== 204) {
    let code = 'QA_RESET_FAILED'
    try {
      const body = await response.json() as unknown
      code = readErrorCode(body) ?? code
    } catch {
      // Keep default failure code.
    }
    throw new BriefingApiError(response.status, code)
  }
}

function parseApiReadingStatus(value: unknown): ResearchReadingStatus {
  try {
    return parseResearchReadingStatus(value)
  } catch (error) {
    if (!(error instanceof InvalidResearchReadingError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function getResearchReadingList(
  signal?: AbortSignal,
): Promise<ResearchReadingListResponse> {
  const value = await requestJson('/api/reading-list', signal)
  try {
    return parseResearchReadingListResponse(value)
  } catch (error) {
    if (!(error instanceof InvalidResearchReadingError)) throw error
    throw new BriefingApiError(502, 'INVALID_RESPONSE')
  }
}

export async function recordResearchOpened(
  date: string,
  researchId: string,
  signal?: AbortSignal,
): Promise<ResearchReadingStatus> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/opened`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      signal,
    })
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
  return parseApiReadingStatus(body)
}

export async function setResearchFavorite(
  date: string,
  researchId: string,
  isFavorite: boolean,
): Promise<ResearchReadingStatus> {
  let response: Response
  try {
    response = await fetch(`${researchBasePath(date, researchId)}/favorite`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isFavorite }),
    })
  } catch {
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
  return parseApiReadingStatus(body)
}
