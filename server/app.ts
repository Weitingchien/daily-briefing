import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import { TextDecoder } from 'node:util'

import { createBriefingEventHub } from './briefing-events.ts'
import type { BriefingEventHub } from './briefing-events.ts'
import {
  clearBriefingRuns,
  completeBriefingRun,
  getBriefingRun,
  getRecentBriefingRuns,
  isBriefingRunCompletionOutcome,
  isBriefingRunId,
  isBriefingRunUpdatableStage,
  startBriefingRun,
  updateBriefingRunStage,
} from './briefing-runs.ts'
import type { Database } from './database.ts'
import { InvalidEditionError, isEditionDate, parseEditionInput } from './edition.ts'
import type { Edition } from './edition.ts'
import {
  InvalidBriefingPreferencesError,
  parseBriefingPreferences,
} from '../shared/preferences.ts'
import type { BriefingPreferences } from '../shared/preferences.ts'
import {
  InvalidResearchAnnotationsError,
  parseResearchAnnotationsInput,
  parseSynthesizeResearchSpeechRequest,
  parseTranslateResearchQuoteRequest,
} from '../shared/research-annotations.ts'
import type {
  ResearchAnnotationsInput,
  SynthesizeResearchSpeechRequest,
  TranslateResearchQuoteRequest,
} from '../shared/research-annotations.ts'
import {
  checkDatabase,
  deletePublishedArticle,
  getBriefingSourceUsage,
  getBriefingPreferences,
  getLatestPublishedEdition,
  getPublishedEditionByDate,
  getPublishedEditions,
  publishEdition,
  saveBriefingPreferences,
} from './repository.ts'
import {
  getResearchAnnotations,
  saveResearchAnnotations,
} from './research-annotations.ts'
import {
  InvalidResearchQaError,
  parseAskResearchQuestionRequest,
} from '../shared/research-qa.ts'
import type { AskResearchQuestionRequest } from '../shared/research-qa.ts'
import {
  InvalidResearchReadingError,
  parseToggleResearchFavoriteRequest,
} from '../shared/research-reading.ts'
import type { ToggleResearchFavoriteRequest } from '../shared/research-reading.ts'
import { createResearchPdfProxy } from './research-pdf.ts'
import {
  getResearchReadingList,
  getResearchReadingStatus,
  recordResearchOpened,
  setResearchFavorite,
} from './research-reading.ts'
import {
  createQaTurn,
  createResearchQaModelCatalog,
  createResearchQuestionAnswerer,
  deleteResearchQaSession,
  deleteResearchQaTurn,
  getResearchQaSession,
  saveResearchQaSession,
} from './research-qa.ts'
import type { ResearchQaModelCatalog, ResearchQuestionAnswerer } from './research-qa.ts'
import { createResearchSpeechSynthesizer } from './research-speech.ts'
import type { ResearchSpeechSynthesizer } from './research-speech.ts'
import { createResearchQuoteTranslator } from './research-translate.ts'
import type { ResearchQuoteTranslator } from './research-translate.ts'
import { createStaticFileHandler } from './static-files.ts'
import type { StaticFileHandler } from './static-files.ts'
import type { TunnelHealthStatus } from './tunnel-health.ts'

interface ApiDependencies {
  database: Database
  ingestToken: string
  eventHub?: BriefingEventHub
  staticDistDir?: string
  checkTunnelHealth?: () => Promise<TunnelHealthStatus>
  fetchPdf?: typeof fetch
  translateResearchQuote?: ResearchQuoteTranslator
  synthesizeResearchSpeech?: ResearchSpeechSynthesizer
  answerResearchQuestion?: ResearchQuestionAnswerer
  listResearchQaModels?: ResearchQaModelCatalog
  now?: () => Date
  reportError?: (error: unknown) => void
}

const maximumRequestBodyBytes = 1024 * 1024
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

const errors = {
  databaseUnavailable: {
    error: {
      code: 'DATABASE_UNAVAILABLE',
      message: 'Database is unavailable.',
    },
  },
  briefingNotFound: {
    error: {
      code: 'BRIEFING_NOT_FOUND',
      message: 'No published briefing edition was found.',
    },
  },
  briefingConflict: {
    error: {
      code: 'BRIEFING_CONFLICT',
      message: 'A different briefing edition already exists for this date.',
    },
  },
  briefingSourceConflict: {
    error: {
      code: 'BRIEFING_SOURCE_CONFLICT',
      message: 'One or more sources conflict with an existing briefing edition.',
    },
  },
  invalidBriefing: {
    error: {
      code: 'INVALID_BRIEFING',
      message: 'The briefing edition does not match the API contract.',
    },
  },
  invalidArticle: {
    error: {
      code: 'INVALID_ARTICLE',
      message: 'An article kind and ID are required.',
    },
  },
  forbiddenOrigin: {
    error: {
      code: 'FORBIDDEN_ORIGIN',
      message: 'A local same-origin request is required.',
    },
  },
  invalidJson: {
    error: {
      code: 'INVALID_JSON',
      message: 'The request body must contain valid JSON.',
    },
  },
  invalidBriefingDate: {
    error: {
      code: 'INVALID_BRIEFING_DATE',
      message: 'The briefing date must be a valid YYYY-MM-DD date.',
    },
  },
  invalidBriefingSources: {
    error: {
      code: 'INVALID_BRIEFING_SOURCES',
      message: 'The briefing source check does not match the API contract.',
    },
  },
  invalidBriefingPreferences: {
    error: {
      code: 'INVALID_BRIEFING_PREFERENCES',
      message: 'The briefing preferences do not match the API contract.',
    },
  },
  invalidResearchAnnotations: {
    error: {
      code: 'INVALID_RESEARCH_ANNOTATIONS',
      message: 'The research annotations do not match the API contract.',
    },
  },
  pdfSourceUnsupported: {
    error: {
      code: 'PDF_SOURCE_UNSUPPORTED',
      message: 'No direct public PDF URL could be derived for this research item.',
    },
  },
  pdfUpstreamBlocked: {
    error: {
      code: 'PDF_UPSTREAM_BLOCKED',
      message: 'The upstream source blocked direct PDF retrieval.',
    },
  },
  pdfTooLarge: {
    error: {
      code: 'PDF_TOO_LARGE',
      message: 'The upstream PDF exceeds the size limit.',
    },
  },
  pdfFetchFailed: {
    error: {
      code: 'PDF_FETCH_FAILED',
      message: 'Failed to retrieve the research PDF from its upstream source.',
    },
  },
  invalidTranslationRequest: {
    error: {
      code: 'INVALID_TRANSLATION_REQUEST',
      message: 'The translation request does not match the API contract.',
    },
  },
  translationUnavailable: {
    error: {
      code: 'TRANSLATE_UNAVAILABLE',
      message: 'The local agy translation service is unavailable.',
    },
  },
  translationTimeout: {
    error: {
      code: 'TRANSLATE_TIMEOUT',
      message: 'The translation request timed out.',
    },
  },
  translationFailed: {
    error: {
      code: 'TRANSLATE_FAILED',
      message: 'Failed to translate the selected text.',
    },
  },
  invalidSpeechRequest: {
    error: {
      code: 'INVALID_SPEECH_REQUEST',
      message: 'The speech synthesis request does not match the API contract.',
    },
  },
  speechUnavailable: {
    error: {
      code: 'SPEECH_UNAVAILABLE',
      message: 'Backend Kokoro-82M speech synthesis is unavailable in this environment.',
    },
  },
  speechFailed: {
    error: {
      code: 'SPEECH_FAILED',
      message: 'Failed to synthesize speech audio with Kokoro-82M.',
    },
  },
  invalidQaRequest: {
    error: {
      code: 'INVALID_QA_REQUEST',
      message: 'The research Q&A request does not match the API contract.',
    },
  },
  invalidResearchReadingRequest: {
    error: {
      code: 'INVALID_RESEARCH_READING_REQUEST',
      message: 'The research reading request does not match the API contract.',
    },
  },
  qaDocumentRequired: {
    error: {
      code: 'QA_DOCUMENT_REQUIRED',
      message: 'Indexed PDF text is required to start a new paper Q&A conversation.',
    },
  },
  qaSessionExpired: {
    error: {
      code: 'QA_SESSION_EXPIRED',
      message: 'The previous paper Q&A conversation expired and needs the indexed PDF text to restart.',
    },
  },
  qaUnavailable: {
    error: {
      code: 'QA_UNAVAILABLE',
      message: 'The local agy Q&A service is unavailable.',
    },
  },
  qaTimeout: {
    error: {
      code: 'QA_TIMEOUT',
      message: 'The research Q&A request timed out.',
    },
  },
  qaFailed: {
    error: {
      code: 'QA_FAILED',
      message: 'Failed to answer the research question.',
    },
  },
  invalidBriefingRun: {
    error: {
      code: 'INVALID_BRIEFING_RUN',
      message: 'The briefing run ID or input does not match the API contract.',
    },
  },
  briefingRunNotFound: {
    error: {
      code: 'BRIEFING_RUN_NOT_FOUND',
      message: 'No briefing run was found with this ID.',
    },
  },
  briefingRunConflict: {
    error: {
      code: 'BRIEFING_RUN_CONFLICT',
      message: 'This run cannot be started or completed with different data.',
    },
  },
  internal: {
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
    },
  },
  methodNotAllowed: {
    error: {
      code: 'METHOD_NOT_ALLOWED',
      message: 'Method not allowed.',
    },
  },
  payloadTooLarge: {
    error: {
      code: 'PAYLOAD_TOO_LARGE',
      message: 'The request body exceeds the 1 MiB limit.',
    },
  },
  routeNotFound: {
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: 'Route not found.',
    },
  },
  unauthorized: {
    error: {
      code: 'UNAUTHORIZED',
      message: 'A valid bearer token is required.',
    },
  },
  unsupportedMediaType: {
    error: {
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Content-Type must be application/json.',
    },
  },
} as const

class RequestError extends Error {
  readonly body: unknown
  readonly statusCode: number

  constructor(statusCode: number, body: unknown) {
    super(`Request failed with status ${statusCode}.`)
    this.name = 'RequestError'
    this.body = body
    this.statusCode = statusCode
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.statusCode = statusCode
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.end(JSON.stringify(body))
}

function digestToken(token: string): Buffer {
  return createHash('sha256').update(token).digest()
}

function hasValidBearerToken(request: IncomingMessage, expectedDigest: Buffer): boolean {
  const authorization = request.headers.authorization
  if (typeof authorization !== 'string') return false

  const match = /^Bearer ([^\s]+)$/i.exec(authorization)
  if (!match) return false

  return timingSafeEqual(digestToken(match[1]), expectedDigest)
}

function isJsonRequest(request: IncomingMessage): boolean {
  const contentType = request.headers['content-type']
  if (typeof contentType !== 'string') return false

  return contentType.split(';', 1)[0].trim().toLowerCase() === 'application/json'
}

function isLocalWrite(request: IncomingMessage): boolean {
  const host = request.headers.host?.toLowerCase()
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host)) return false

  const origin = request.headers.origin
  return origin === undefined || origin === `http://${host}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false

  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function parseBriefingSourceCheckInput(value: unknown): string[] | null {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.urls)) {
    return null
  }

  const urls = value.urls
  if (urls.length < 1 || urls.length > 40 || !urls.every(isHttpUrl)) return null
  if (new Set(urls).size !== urls.length) return null

  return urls
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  if (!isJsonRequest(request)) {
    request.resume()
    throw new RequestError(415, errors.unsupportedMediaType)
  }

  const contentLength = request.headers['content-length']
  if (contentLength !== undefined && Number(contentLength) > maximumRequestBodyBytes) {
    request.resume()
    throw new RequestError(413, errors.payloadTooLarge)
  }

  const chunks: Buffer[] = []
  let bodySize = 0
  let tooLarge = false

  await new Promise<void>((resolve, reject) => {
    request.on('data', (chunk: Buffer | string) => {
      if (tooLarge) return

      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bodySize += buffer.byteLength

      if (bodySize > maximumRequestBodyBytes) {
        tooLarge = true
        chunks.length = 0
        reject(new RequestError(413, errors.payloadTooLarge))
        return
      }

      chunks.push(buffer)
    })
    request.once('end', resolve)
    request.once('error', reject)
    request.resume()
  })

  try {
    return JSON.parse(utf8Decoder.decode(Buffer.concat(chunks))) as unknown
  } catch {
    throw new RequestError(400, errors.invalidJson)
  }
}

async function handleHealth(response: ServerResponse, dependencies: ApiDependencies): Promise<void> {
  try {
    await checkDatabase(dependencies.database)
    sendJson(response, 200, { status: 'ok', database: 'ok' })
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, 503, errors.databaseUnavailable)
  }
}

async function handleLatest(response: ServerResponse, dependencies: ApiDependencies): Promise<void> {
  try {
    const edition = await getLatestPublishedEdition(dependencies.database)

    if (!edition) {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }

    sendJson(response, 200, edition)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handlePublishedEditions(
  response: ServerResponse,
  dependencies: ApiDependencies,
): Promise<void> {
  try {
    sendJson(response, 200, await getPublishedEditions(dependencies.database))
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handlePublishedEditionByDate(
  response: ServerResponse,
  dependencies: ApiDependencies,
  date: string,
): Promise<void> {
  if (!isEditionDate(date)) {
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }

  try {
    const edition = await getPublishedEditionByDate(dependencies.database, date)
    sendJson(response, edition ? 200 : 404, edition ?? errors.briefingNotFound)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handleDeleteArticle(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  eventHub: BriefingEventHub,
  date: string,
): Promise<void> {
  if (request.method !== 'DELETE') {
    request.resume()
    response.setHeader('Allow', 'DELETE')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  if (!isLocalWrite(request)) {
    request.resume()
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }
  if (!isEditionDate(date)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }

  try {
    const input = await readJsonBody(request)
    if (!isRecord(input) || Object.keys(input).length !== 2
      || (input.kind !== 'research' && input.kind !== 'news')
      || typeof input.id !== 'string' || !input.id.trim()
      || input.id.includes('\0') || /\p{Surrogate}/u.test(input.id)) {
      sendJson(response, 422, errors.invalidArticle)
      return
    }

    const result = await deletePublishedArticle(dependencies.database, date, input.kind, input.id)
    if (result === 'missing-edition') {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }
    eventHub.broadcast({ type: 'article-deleted', date })
    response.writeHead(204, { 'Cache-Control': 'no-store' })
    response.end()
  } catch (error) {
    if (error instanceof RequestError) {
      sendJson(response, error.statusCode, error.body)
      return
    }
    dependencies.reportError?.(error)
    sendJson(response, 503, errors.databaseUnavailable)
  }
}

async function handleBriefingSourceCheck(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  expectedTokenDigest: Buffer,
): Promise<void> {
  if (!hasValidBearerToken(request, expectedTokenDigest)) {
    request.resume()
    response.setHeader('WWW-Authenticate', 'Bearer')
    sendJson(response, 401, errors.unauthorized)
    return
  }

  let input: unknown
  try {
    input = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  const urls = parseBriefingSourceCheckInput(input)
  if (!urls) {
    sendJson(response, 422, errors.invalidBriefingSources)
    return
  }

  try {
    sendJson(response, 200, {
      used: await getBriefingSourceUsage(dependencies.database, urls),
    })
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, 503, errors.databaseUnavailable)
  }
}

async function handleGetBriefingPreferences(
  response: ServerResponse,
  dependencies: ApiDependencies,
): Promise<void> {
  try {
    const preferences = await getBriefingPreferences(dependencies.database)
    if (!preferences) {
      dependencies.reportError?.(new Error('The briefing preferences singleton is missing.'))
      sendJson(response, 500, errors.internal)
      return
    }

    sendJson(response, 200, preferences)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidBriefingPreferencesError ? 500 : 503, (
      error instanceof InvalidBriefingPreferencesError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handleSaveBriefingPreferences(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
): Promise<void> {
  let input: unknown
  try {
    input = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let preferences: BriefingPreferences
  try {
    preferences = parseBriefingPreferences(input)
  } catch (error) {
    if (!(error instanceof InvalidBriefingPreferencesError)) throw error
    sendJson(response, 422, errors.invalidBriefingPreferences)
    return
  }

  try {
    const result = await saveBriefingPreferences(dependencies.database, preferences)
    if (result === 'invalid-timezone') {
      sendJson(response, 422, errors.invalidBriefingPreferences)
      return
    }
    if (result === 'missing') {
      dependencies.reportError?.(new Error('The briefing preferences singleton is missing.'))
      sendJson(response, 500, errors.internal)
      return
    }

    sendJson(response, 200, result.preferences)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, 503, errors.databaseUnavailable)
  }
}

async function handlePublish(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  eventHub: BriefingEventHub,
  expectedTokenDigest: Buffer,
): Promise<void> {
  if (!hasValidBearerToken(request, expectedTokenDigest)) {
    request.resume()
    response.setHeader('WWW-Authenticate', 'Bearer')
    sendJson(response, 401, errors.unauthorized)
    return
  }

  let input: unknown
  try {
    input = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let runId: string | undefined
  if (isRecord(input) && (Object.hasOwn(input, 'edition') || Object.hasOwn(input, 'runId'))) {
    if (Object.keys(input).length !== 2 || !Object.hasOwn(input, 'edition') || !isBriefingRunId(input.runId)) {
      sendJson(response, 422, errors.invalidBriefing)
      return
    }
    runId = input.runId
    input = input.edition
  }

  let edition: Edition
  try {
    edition = parseEditionInput(input)
  } catch (error) {
    if (!(error instanceof InvalidEditionError)) throw error
    sendJson(response, 422, errors.invalidBriefing)
    return
  }

  try {
    const result = await publishEdition(dependencies.database, edition, runId)

    if (result === 'run-not-found') {
      sendJson(response, 404, errors.briefingRunNotFound)
      return
    }
    if (result === 'run-conflict') {
      sendJson(response, 409, errors.briefingRunConflict)
      return
    }

    if (result === 'source-conflict') {
      sendJson(response, 409, errors.briefingSourceConflict)
      return
    }

    if (result === 'conflict') {
      sendJson(response, 409, errors.briefingConflict)
      return
    }

    if (result === 'limit-exceeded') {
      sendJson(response, 422, errors.invalidBriefing)
      return
    }

    if (result === 'created') {
      eventHub.broadcast({ type: 'briefing-published', date: edition.date })
    }
    if (runId !== undefined) {
      eventHub.broadcast({ type: 'briefing-run-updated', date: edition.date })
    }

    sendJson(response, result === 'created' ? 201 : 200, edition)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, 503, errors.databaseUnavailable)
  }
}

async function handleBriefingRuns(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  eventHub: BriefingEventHub,
  expectedTokenDigest: Buffer,
  runId: string | undefined,
  action: 'complete' | 'stage' | undefined,
): Promise<void> {
  const allowedMethods = action ? ['POST'] : runId ? ['GET'] : ['GET', 'POST', 'DELETE']
  if (!allowedMethods.includes(request.method ?? '')) {
    request.resume()
    response.setHeader('Allow', allowedMethods.join(', '))
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }

  if (request.method === 'DELETE') {
    request.resume()
    if (!isLocalWrite(request)) {
      sendJson(response, 403, errors.forbiddenOrigin)
      return
    }
    try {
      await clearBriefingRuns(dependencies.database)
      eventHub.broadcast({ type: 'briefing-run-updated' })
      response.writeHead(204, { 'Cache-Control': 'no-store' })
      response.end()
    } catch (error) {
      dependencies.reportError?.(error)
      sendJson(response, 503, errors.databaseUnavailable)
    }
    return
  }

  if (request.method === 'POST' && !hasValidBearerToken(request, expectedTokenDigest)) {
    request.resume()
    response.setHeader('WWW-Authenticate', 'Bearer')
    sendJson(response, 401, errors.unauthorized)
    return
  }

  if (runId !== undefined && !isBriefingRunId(runId)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingRun)
    return
  }

  const { database } = dependencies
  const currentTime = dependencies.now?.() ?? new Date()
  try {
    if (request.method === 'GET') {
      request.resume()
      if (runId === undefined) {
        sendJson(response, 200, await getRecentBriefingRuns(database, currentTime))
        return
      }

      const run = await getBriefingRun(database, runId)
      sendJson(response, run ? 200 : 404, run ?? errors.briefingRunNotFound)
      return
    }

    const input = await readJsonBody(request)
    if (runId !== undefined && action === 'stage') {
      if (!isRecord(input) || Object.keys(input).length !== 1 || !isBriefingRunUpdatableStage(input.stage)) {
        sendJson(response, 422, errors.invalidBriefingRun)
        return
      }

      const result = await updateBriefingRunStage(database, runId, input.stage)
      if (result.kind === 'missing') sendJson(response, 404, errors.briefingRunNotFound)
      else if (result.kind === 'conflict') sendJson(response, 409, errors.briefingRunConflict)
      else {
        eventHub.broadcast({ type: 'briefing-run-updated', date: result.run.targetEditionDate })
        sendJson(response, 200, result.run)
      }
      return
    }

    if (runId !== undefined && action === 'complete') {
      if (!isRecord(input) || Object.keys(input).length !== 1 || !isBriefingRunCompletionOutcome(input.outcome)) {
        sendJson(response, 422, errors.invalidBriefingRun)
        return
      }

      const result = await completeBriefingRun(database, runId, input.outcome)
      if (result.kind === 'missing') sendJson(response, 404, errors.briefingRunNotFound)
      else if (result.kind === 'conflict') sendJson(response, 409, errors.briefingRunConflict)
      else {
        eventHub.broadcast({ type: 'briefing-run-updated', date: result.run.targetEditionDate })
        sendJson(response, 200, result.run)
      }
      return
    }

    if (
      !isRecord(input)
      || Object.keys(input).length !== 3
      || !isBriefingRunId(input.runId)
      || !isEditionDate(input.targetEditionDate)
      || (input.trigger !== 'scheduled' && input.trigger !== 'manual')
    ) {
      sendJson(response, 422, errors.invalidBriefingRun)
      return
    }

    const result = await startBriefingRun(database, {
      runId: input.runId,
      targetEditionDate: input.targetEditionDate,
      trigger: input.trigger,
    }, currentTime)
    if (result.kind === 'conflict') sendJson(response, 409, errors.briefingRunConflict)
    else {
      if (result.kind === 'created') {
        eventHub.broadcast({ type: 'briefing-run-updated', date: result.run.targetEditionDate })
      }
      sendJson(response, result.kind === 'created' ? 201 : 200, result.run)
    }
  } catch (error) {
    if (error instanceof RequestError) {
      sendJson(response, error.statusCode, error.body)
      return
    }
    dependencies.reportError?.(error)
    sendJson(response, 503, errors.databaseUnavailable)
  }
}

function decodePathSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment)
    return decoded.trim().length > 0 && !decoded.includes('\0') ? decoded : null
  } catch {
    return null
  }
}

async function handleResearchPdf(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  fetchResearchPdf: ReturnType<typeof createResearchPdfProxy>,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'GET') {
    request.resume()
    response.setHeader('Allow', 'GET')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  request.resume()
  if (!isEditionDate(date)) {
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    sendJson(response, 400, errors.invalidArticle)
    return
  }

  try {
    const edition = await getPublishedEditionByDate(dependencies.database, date)
    const item = edition?.research.find((candidate) => candidate.id === researchId)
    if (!item) {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }

    const result = await fetchResearchPdf(item)
    if (result.kind === 'unsupported') {
      sendJson(response, 422, errors.pdfSourceUnsupported)
      return
    }
    if (result.kind === 'blocked') {
      sendJson(response, 502, errors.pdfUpstreamBlocked)
      return
    }
    if (result.kind === 'too-large') {
      sendJson(response, 502, errors.pdfTooLarge)
      return
    }
    if (result.kind === 'failed') {
      sendJson(response, 502, errors.pdfFetchFailed)
      return
    }

    response.writeHead(200, {
      'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': 'inline',
      'Content-Length': String(result.data.byteLength),
      'Content-Type': 'application/pdf',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(result.data)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handleResearchAnnotations(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'PUT') {
    request.resume()
    response.setHeader('Allow', 'GET, PUT')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  if (!isEditionDate(date)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    request.resume()
    sendJson(response, 400, errors.invalidArticle)
    return
  }

  if (request.method === 'GET') {
    request.resume()
    try {
      const annotations = await getResearchAnnotations(dependencies.database, date, researchId)
      sendJson(response, annotations ? 200 : 404, annotations ?? errors.briefingNotFound)
    } catch (error) {
      dependencies.reportError?.(error)
      sendJson(response, error instanceof InvalidResearchAnnotationsError || error instanceof InvalidEditionError ? 500 : 503, (
        error instanceof InvalidResearchAnnotationsError || error instanceof InvalidEditionError
          ? errors.internal
          : errors.databaseUnavailable
      ))
    }
    return
  }

  if (!isLocalWrite(request)) {
    request.resume()
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  let body: unknown
  try {
    body = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let input: ResearchAnnotationsInput
  try {
    input = parseResearchAnnotationsInput(body)
  } catch (error) {
    if (!(error instanceof InvalidResearchAnnotationsError)) throw error
    sendJson(response, 422, errors.invalidResearchAnnotations)
    return
  }

  try {
    const saved = await saveResearchAnnotations(dependencies.database, date, researchId, input)
    sendJson(response, saved ? 200 : 404, saved ?? errors.briefingNotFound)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handleResearchTranslate(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  translateQuote: ResearchQuoteTranslator,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'POST') {
    request.resume()
    response.setHeader('Allow', 'POST')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  if (!isEditionDate(date)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    request.resume()
    sendJson(response, 400, errors.invalidArticle)
    return
  }
  if (!isLocalWrite(request)) {
    request.resume()
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  let body: unknown
  try {
    body = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let input: TranslateResearchQuoteRequest
  try {
    input = parseTranslateResearchQuoteRequest(body)
  } catch (error) {
    if (!(error instanceof InvalidResearchAnnotationsError)) throw error
    sendJson(response, 422, errors.invalidTranslationRequest)
    return
  }

  try {
    const edition = await getPublishedEditionByDate(dependencies.database, date)
    const item = edition?.research.find((candidate) => candidate.id === researchId)
    if (!item) {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }

    const result = await translateQuote(item, input)
    if (result.kind === 'unavailable') {
      sendJson(response, 503, errors.translationUnavailable)
      return
    }
    if (result.kind === 'timeout') {
      sendJson(response, 504, errors.translationTimeout)
      return
    }
    if (result.kind === 'failed') {
      sendJson(response, 502, errors.translationFailed)
      return
    }

    sendJson(response, 200, result.translation)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handleResearchSpeech(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  synthesizeSpeech: ResearchSpeechSynthesizer,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'POST') {
    request.resume()
    response.setHeader('Allow', 'POST')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  if (!isEditionDate(date)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    request.resume()
    sendJson(response, 400, errors.invalidArticle)
    return
  }
  if (!isLocalWrite(request)) {
    request.resume()
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  let body: unknown
  try {
    body = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let input: SynthesizeResearchSpeechRequest
  try {
    input = parseSynthesizeResearchSpeechRequest(body)
  } catch (error) {
    if (!(error instanceof InvalidResearchAnnotationsError)) throw error
    sendJson(response, 422, errors.invalidSpeechRequest)
    return
  }

  try {
    const edition = await getPublishedEditionByDate(dependencies.database, date)
    const item = edition?.research.find((candidate) => candidate.id === researchId)
    if (!item) {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }

    const result = await synthesizeSpeech(input)
    if (result.kind === 'unavailable') {
      sendJson(response, 503, errors.speechUnavailable)
      return
    }
    if (result.kind !== 'ok') {
      sendJson(response, 502, errors.speechFailed)
      return
    }

    response.writeHead(200, {
      'Cache-Control': 'private, max-age=3600',
      'Content-Length': String(result.audio.byteLength),
      'Content-Type': result.contentType,
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(result.audio)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
    ))
  }
}

async function handleResearchQa(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  answerQuestion: ResearchQuestionAnswerer,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'POST' && request.method !== 'DELETE') {
    request.resume()
    response.setHeader('Allow', 'GET, POST, DELETE')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  if (!isEditionDate(date)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    request.resume()
    sendJson(response, 400, errors.invalidArticle)
    return
  }

  if (request.method === 'GET') {
    request.resume()
    try {
      const session = await getResearchQaSession(dependencies.database, date, researchId)
      sendJson(response, session ? 200 : 404, session ?? errors.briefingNotFound)
    } catch (error) {
      dependencies.reportError?.(error)
      sendJson(response, error instanceof InvalidResearchQaError || error instanceof InvalidEditionError ? 500 : 503, (
        error instanceof InvalidResearchQaError || error instanceof InvalidEditionError
          ? errors.internal
          : errors.databaseUnavailable
      ))
    }
    return
  }

  if (!isLocalWrite(request)) {
    request.resume()
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  if (request.method === 'DELETE') {
    request.resume()
    try {
      const deleted = await deleteResearchQaSession(dependencies.database, date, researchId)
      if (!deleted) {
        sendJson(response, 404, errors.briefingNotFound)
        return
      }
      response.writeHead(204)
      response.end()
    } catch (error) {
      dependencies.reportError?.(error)
      sendJson(response, error instanceof InvalidEditionError ? 500 : 503, (
        error instanceof InvalidEditionError ? errors.internal : errors.databaseUnavailable
      ))
    }
    return
  }

  let body: unknown
  try {
    body = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let input: AskResearchQuestionRequest
  try {
    input = parseAskResearchQuestionRequest(body)
  } catch (error) {
    if (!(error instanceof InvalidResearchQaError)) throw error
    sendJson(response, 422, errors.invalidQaRequest)
    return
  }

  try {
    const edition = await getPublishedEditionByDate(dependencies.database, date)
    const item = edition?.research.find((candidate) => candidate.id === researchId)
    if (!item) {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }

    const existing = await getResearchQaSession(dependencies.database, date, researchId)
    if (!existing) {
      sendJson(response, 404, errors.briefingNotFound)
      return
    }

    const shouldReset = Boolean(input.resetConversation)
    const activeConversationId = shouldReset ? null : existing.conversationId
    const effort = input.effort ?? 'low'

    if (!activeConversationId && !input.documentText) {
      sendJson(response, 422, errors.qaDocumentRequired)
      return
    }

    let result = await answerQuestion(item, {
      question: input.question,
      effort,
      ...(input.model ? { model: input.model } : {}),
      conversationId: activeConversationId,
      documentText: activeConversationId ? undefined : input.documentText,
    })

    if (result.kind === 'session-expired') {
      if (input.documentText) {
        result = await answerQuestion(item, {
          question: input.question,
          effort,
          ...(input.model ? { model: input.model } : {}),
          conversationId: null,
          documentText: input.documentText,
        })
      } else {
        await saveResearchQaSession(dependencies.database, date, researchId, {
          ...existing,
          conversationId: null,
        })
        sendJson(response, 409, errors.qaSessionExpired)
        return
      }
    }

    if (result.kind === 'unavailable') {
      sendJson(response, 503, errors.qaUnavailable)
      return
    }
    if (result.kind === 'timeout') {
      sendJson(response, 504, errors.qaTimeout)
      return
    }
    if (result.kind !== 'ok') {
      sendJson(response, 502, errors.qaFailed)
      return
    }

    const turn = createQaTurn({
      question: input.question,
      answer: result.answer,
      citations: result.citations,
      effort,
      ...(result.model ? { model: result.model } : {}),
      now: dependencies.now?.() ?? new Date(),
    })

    const nextMessages = [...(shouldReset ? [] : existing.messages), turn].slice(-100)
    const saved = await saveResearchQaSession(dependencies.database, date, researchId, {
      conversationId: result.conversationId,
      indexedPages: input.indexedPages ?? existing.indexedPages,
      indexedLines: input.indexedLines ?? existing.indexedLines,
      skippedReferences: input.skippedReferences ?? existing.skippedReferences,
      messages: nextMessages,
    })

    sendJson(response, 200, saved ?? existing)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidResearchQaError || error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidResearchQaError || error instanceof InvalidEditionError
        ? errors.internal
        : errors.databaseUnavailable
    ))
  }
}

async function handleDeleteResearchQaTurn(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  date: string,
  encodedId: string,
  encodedTurnId: string,
): Promise<void> {
  if (request.method !== 'DELETE') {
    request.resume()
    response.setHeader('Allow', 'DELETE')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  request.resume()
  if (!isEditionDate(date)) {
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  const turnId = decodePathSegment(encodedTurnId)
  if (!researchId || !turnId || turnId.length > 80) {
    sendJson(response, 400, errors.invalidQaRequest)
    return
  }
  if (!isLocalWrite(request)) {
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  try {
    const updated = await deleteResearchQaTurn(dependencies.database, date, researchId, turnId)
    sendJson(response, updated ? 200 : 404, updated ?? errors.briefingNotFound)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidResearchQaError || error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidResearchQaError || error instanceof InvalidEditionError
        ? errors.internal
        : errors.databaseUnavailable
    ))
  }
}

async function handleResearchReadingList(
  response: ServerResponse,
  dependencies: ApiDependencies,
): Promise<void> {
  try {
    const list = await getResearchReadingList(dependencies.database)
    sendJson(response, 200, list)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError
        ? errors.internal
        : errors.databaseUnavailable
    ))
  }
}

async function handleResearchReadingState(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'GET') {
    request.resume()
    response.setHeader('Allow', 'GET')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  request.resume()
  if (!isEditionDate(date)) {
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    sendJson(response, 400, errors.invalidArticle)
    return
  }

  try {
    const status = await getResearchReadingStatus(dependencies.database, date, researchId)
    sendJson(response, status ? 200 : 404, status ?? errors.briefingNotFound)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError
        ? errors.internal
        : errors.databaseUnavailable
    ))
  }
}

async function handleResearchFavorite(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'PUT') {
    request.resume()
    response.setHeader('Allow', 'PUT')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  if (!isEditionDate(date)) {
    request.resume()
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    request.resume()
    sendJson(response, 400, errors.invalidArticle)
    return
  }
  if (!isLocalWrite(request)) {
    request.resume()
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  let body: unknown
  try {
    body = await readJsonBody(request)
  } catch (error) {
    if (!(error instanceof RequestError)) throw error
    sendJson(response, error.statusCode, error.body)
    return
  }

  let input: ToggleResearchFavoriteRequest
  try {
    input = parseToggleResearchFavoriteRequest(body)
  } catch (error) {
    if (!(error instanceof InvalidResearchReadingError)) throw error
    sendJson(response, 422, errors.invalidResearchReadingRequest)
    return
  }

  try {
    const status = await setResearchFavorite(
      dependencies.database,
      date,
      researchId,
      input.isFavorite,
      dependencies.now?.() ?? new Date(),
    )
    sendJson(response, status ? 200 : 404, status ?? errors.briefingNotFound)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError
        ? errors.internal
        : errors.databaseUnavailable
    ))
  }
}

async function handleResearchOpened(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  date: string,
  encodedId: string,
): Promise<void> {
  if (request.method !== 'POST') {
    request.resume()
    response.setHeader('Allow', 'POST')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }
  request.resume()
  if (!isEditionDate(date)) {
    sendJson(response, 400, errors.invalidBriefingDate)
    return
  }
  const researchId = decodePathSegment(encodedId)
  if (!researchId) {
    sendJson(response, 400, errors.invalidArticle)
    return
  }
  if (!isLocalWrite(request)) {
    sendJson(response, 403, errors.forbiddenOrigin)
    return
  }

  try {
    const status = await recordResearchOpened(
      dependencies.database,
      date,
      researchId,
      dependencies.now?.() ?? new Date(),
    )
    sendJson(response, status ? 200 : 404, status ?? errors.briefingNotFound)
  } catch (error) {
    dependencies.reportError?.(error)
    sendJson(response, error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError ? 500 : 503, (
      error instanceof InvalidResearchReadingError || error instanceof InvalidEditionError
        ? errors.internal
        : errors.databaseUnavailable
    ))
  }
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: ApiDependencies,
  expectedTokenDigest: Buffer,
  fetchResearchPdf: ReturnType<typeof createResearchPdfProxy>,
  translateQuote: ResearchQuoteTranslator,
  synthesizeSpeech: ResearchSpeechSynthesizer,
  answerQuestion: ResearchQuestionAnswerer,
  listQaModels: ResearchQaModelCatalog,
  eventHub: BriefingEventHub,
  staticFileHandler?: StaticFileHandler,
): Promise<void> {
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
  const researchPdfMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/pdf$/.exec(pathname)
  if (researchPdfMatch) {
    await handleResearchPdf(
      request,
      response,
      dependencies,
      fetchResearchPdf,
      researchPdfMatch[1],
      researchPdfMatch[2],
    )
    return
  }
  const researchAnnotationsMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/annotations$/.exec(pathname)
  if (researchAnnotationsMatch) {
    await handleResearchAnnotations(
      request,
      response,
      dependencies,
      researchAnnotationsMatch[1],
      researchAnnotationsMatch[2],
    )
    return
  }
  const researchTranslateMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/translate$/.exec(pathname)
  if (researchTranslateMatch) {
    await handleResearchTranslate(
      request,
      response,
      dependencies,
      translateQuote,
      researchTranslateMatch[1],
      researchTranslateMatch[2],
    )
    return
  }
  const researchSpeechMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/speech$/.exec(pathname)
  if (researchSpeechMatch) {
    await handleResearchSpeech(
      request,
      response,
      dependencies,
      synthesizeSpeech,
      researchSpeechMatch[1],
      researchSpeechMatch[2],
    )
    return
  }
  const researchQaTurnMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/qa\/([^/]+)$/.exec(pathname)
  if (researchQaTurnMatch) {
    await handleDeleteResearchQaTurn(
      request,
      response,
      dependencies,
      researchQaTurnMatch[1],
      researchQaTurnMatch[2],
      researchQaTurnMatch[3],
    )
    return
  }
  const researchQaMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/qa$/.exec(pathname)
  if (researchQaMatch) {
    await handleResearchQa(
      request,
      response,
      dependencies,
      answerQuestion,
      researchQaMatch[1],
      researchQaMatch[2],
    )
    return
  }
  const researchReadingStateMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/reading-state$/.exec(pathname)
  if (researchReadingStateMatch) {
    await handleResearchReadingState(
      request,
      response,
      dependencies,
      researchReadingStateMatch[1],
      researchReadingStateMatch[2],
    )
    return
  }
  const researchFavoriteMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/favorite$/.exec(pathname)
  if (researchFavoriteMatch) {
    await handleResearchFavorite(
      request,
      response,
      dependencies,
      researchFavoriteMatch[1],
      researchFavoriteMatch[2],
    )
    return
  }
  const researchOpenedMatch = /^\/api\/briefings\/([^/]+)\/research\/([^/]+)\/opened$/.exec(pathname)
  if (researchOpenedMatch) {
    await handleResearchOpened(
      request,
      response,
      dependencies,
      researchOpenedMatch[1],
      researchOpenedMatch[2],
    )
    return
  }
  const articleMatch = /^\/api\/briefings\/([^/]+)\/articles$/.exec(pathname)
  if (articleMatch) {
    await handleDeleteArticle(request, response, dependencies, eventHub, articleMatch[1])
    return
  }
  const briefingRunMatch = /^\/api\/briefing-runs(?:\/([^/]+)(?:\/(complete|stage))?)?$/.exec(pathname)
  const editionDateMatch = /^\/api\/briefings\/([^/]+)$/.exec(pathname)
  const isSourceCheckRoute = pathname === '/api/briefing-sources/check'
  const isPreferencesRoute = pathname === '/api/briefing-preferences'
  const isGetRoute = pathname === '/api/health'
    || pathname === '/api/tunnel-health'
    || pathname === '/api/events'
    || pathname === '/api/research-qa/models'
    || pathname === '/api/reading-list'
    || pathname === '/api/briefings/latest'
    || editionDateMatch !== null

  if (isGetRoute && request.method !== 'GET') {
    request.resume()
    response.setHeader('Allow', 'GET')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }

  if (pathname === '/api/briefings' && request.method !== 'GET' && request.method !== 'POST') {
    request.resume()
    response.setHeader('Allow', 'GET, POST')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }

  if (isSourceCheckRoute && request.method !== 'POST') {
    request.resume()
    response.setHeader('Allow', 'POST')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }

  if (isPreferencesRoute && request.method !== 'GET' && request.method !== 'PUT') {
    request.resume()
    response.setHeader('Allow', 'GET, PUT')
    sendJson(response, 405, errors.methodNotAllowed)
    return
  }

  if (pathname === '/api/health') {
    request.resume()
    await handleHealth(response, dependencies)
    return
  }

  if (pathname === '/api/tunnel-health') {
    request.resume()
    const status = await dependencies.checkTunnelHealth?.() ?? 'not_configured'
    sendJson(response, 200, { status })
    return
  }

  if (pathname === '/api/events') {
    eventHub.handleStream(request, response)
    return
  }

  if (pathname === '/api/research-qa/models') {
    request.resume()
    const models = await listQaModels()
    sendJson(response, 200, models)
    return
  }

  if (pathname === '/api/reading-list') {
    request.resume()
    await handleResearchReadingList(response, dependencies)
    return
  }

  if (pathname === '/api/briefings/latest') {
    request.resume()
    await handleLatest(response, dependencies)
    return
  }

  if (pathname === '/api/briefings') {
    if (request.method === 'GET') {
      request.resume()
      await handlePublishedEditions(response, dependencies)
      return
    }

    await handlePublish(request, response, dependencies, eventHub, expectedTokenDigest)
    return
  }

  if (isSourceCheckRoute) {
    await handleBriefingSourceCheck(request, response, dependencies, expectedTokenDigest)
    return
  }

  if (briefingRunMatch) {
    await handleBriefingRuns(
      request,
      response,
      dependencies,
      eventHub,
      expectedTokenDigest,
      briefingRunMatch[1],
      briefingRunMatch[2] as 'complete' | 'stage' | undefined,
    )
    return
  }

  if (isPreferencesRoute) {
    if (request.method === 'GET') {
      request.resume()
      await handleGetBriefingPreferences(response, dependencies)
      return
    }

    await handleSaveBriefingPreferences(request, response, dependencies)
    return
  }

  if (editionDateMatch) {
    request.resume()
    await handlePublishedEditionByDate(response, dependencies, editionDateMatch[1])
    return
  }

  if (staticFileHandler && !pathname.startsWith('/api/') && pathname !== '/api') {
    request.resume()
    await staticFileHandler(request, response, pathname)
    return
  }

  request.resume()
  sendJson(response, 404, errors.routeNotFound)
}

export function createRequestHandler(dependencies: ApiDependencies): RequestListener {
  const expectedTokenDigest = digestToken(dependencies.ingestToken)
  const fetchResearchPdf = createResearchPdfProxy({ fetch: dependencies.fetchPdf })
  const translateQuote = dependencies.translateResearchQuote
    ?? createResearchQuoteTranslator({ now: dependencies.now })
  const synthesizeSpeech = dependencies.synthesizeResearchSpeech
    ?? createResearchSpeechSynthesizer()
  const listQaModels = dependencies.listResearchQaModels
    ?? createResearchQaModelCatalog()
  const answerQuestion = dependencies.answerResearchQuestion
    ?? createResearchQuestionAnswerer({ listModels: listQaModels })
  const eventHub = dependencies.eventHub ?? createBriefingEventHub()
  const staticFileHandler = dependencies.staticDistDir
    ? createStaticFileHandler(dependencies.staticDistDir)
    : undefined

  return (request, response) => {
    void handleRequest(
      request,
      response,
      dependencies,
      expectedTokenDigest,
      fetchResearchPdf,
      translateQuote,
      synthesizeSpeech,
      answerQuestion,
      listQaModels,
      eventHub,
      staticFileHandler,
    ).catch((error: unknown) => {
      dependencies.reportError?.(error)

      if (!response.headersSent) sendJson(response, 500, errors.internal)
      else response.destroy()
    })
  }
}
