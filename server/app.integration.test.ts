import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer, request as sendHttpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql'
import pg from 'pg'
import type { Pool as PoolType } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createRequestHandler } from './app.ts'
import { createBriefingEventHub } from './briefing-events.ts'
import type { BriefingEventHub } from './briefing-events.ts'
import { createDatabase } from './database.ts'
import type { Database } from './database.ts'
import type { Edition } from './edition.ts'
import { parseBriefingUpdateEvent } from '../shared/briefing-events.ts'
import type { BriefingPreferences } from '../shared/preferences.ts'
import { runMigrations } from './migrations.ts'
import type { ResearchQaModelCatalog, ResearchQuestionAnswerer } from './research-qa.ts'
import type { ResearchSpeechSynthesizer } from './research-speech.ts'
import type { ResearchQuoteTranslator } from './research-translate.ts'
import { seedTestData } from './test-seed.ts'

const { Pool } = pg
const postgresImage = 'postgres:18-alpine'
const testIngestToken = 'test-ingest-token-0123456789abcdef'
const runCollectionPath = '/api/briefing-runs'
const runInput = {
  runId: '00000000-0000-4000-8000-00000000000a',
  targetEditionDate: '2026-12-01',
  trigger: 'scheduled',
}
const runPath = `${runCollectionPath}/${runInput.runId}`
const stageRunPath = `${runPath}/stage`
const completeRunPath = `${runPath}/complete`

interface RunningServer {
  baseUrl: string
  server: Server
}

let postgres: StartedPostgreSqlContainer | undefined
let pool: PoolType | undefined
let api: RunningServer | undefined
let currentNow: (() => Date) | undefined
let currentFetchPdf: typeof fetch | undefined
let currentTranslateQuote: ResearchQuoteTranslator | undefined
let currentSynthesizeSpeech: ResearchSpeechSynthesizer | undefined
let currentAnswerQuestion: ResearchQuestionAnswerer | undefined
let currentListQaModels: ResearchQaModelCatalog | undefined

interface ServerOptions {
  eventHub?: BriefingEventHub
  fetchPdf?: typeof fetch
  translateResearchQuote?: ResearchQuoteTranslator
  synthesizeResearchSpeech?: ResearchSpeechSynthesizer
  answerResearchQuestion?: ResearchQuestionAnswerer
  listResearchQaModels?: ResearchQaModelCatalog
  ingestToken?: string
  now?: () => Date
  reportError?: (error: unknown) => void
}

interface PostOptions {
  contentType?: string | null
  token?: string | null
}

function makePreferences(
  overrides: Partial<BriefingPreferences> = {},
): BriefingPreferences {
  return {
    expectedRunTime: '08:00',
    keywords: [],
    newsPublishLimit: 10,
    researchPublishLimit: 10,
    scheduleTimezone: 'Asia/Taipei',
    ...overrides,
  }
}

function makeEdition(overrides: Partial<Edition> = {}): Edition {
  return {
    date: '2027-01-01',
    title: '每日摘要測試版',
    intro: '這是只用於 PostgreSQL 整合測試的固定內容。',
    highlights: [
      {
        kind: 'research',
        id: 'test-research',
        title: '測試研究',
        summary: '研究重點摘要。',
      },
      {
        kind: 'news',
        id: 'test-news-one',
        title: '測試新聞一',
        summary: '第一則新聞摘要。',
      },
      {
        kind: 'news',
        id: 'test-news-two',
        title: '測試新聞二',
        summary: '第二則新聞摘要。',
      },
    ],
    research: [
      {
        id: 'test-research',
        title: '測試研究',
        originalTitle: 'Test Research',
        source: 'Test Journal',
        publishedOn: '2026-12-28',
        url: 'https://example.com/research',
        category: '預印本',
        summary: '研究摘要。',
        finding: '研究發現。',
        limitation: '研究限制。',
      },
    ],
    news: [
      {
        id: 'test-news-one',
        title: '測試新聞一',
        source: 'Test News',
        publishedOn: '2026-12-29',
        url: 'https://example.com/news-one',
        category: 'AI',
        summary: '第一則新聞摘要。',
        impact: '第一則新聞影響。',
      },
      {
        id: 'test-news-two',
        title: '測試新聞二',
        source: 'Test News',
        publishedOn: '2026-12-30',
        url: 'https://example.com/news-two',
        category: '科技',
        summary: '第二則新聞摘要。',
        impact: '第二則新聞影響。',
      },
    ],
    ...overrides,
  }
}

function makeConferencePaper(
  venue: 'ACL' | 'EMNLP' | 'NAACL',
  number: number,
  arxivUrl?: string,
): Edition['research'][number] {
  return {
    ...makeEdition().research[0],
    category: '會議論文',
    conference: { venue, year: 2026, ...(arxivUrl ? { arxivUrl } : {}) },
    id: `${venue}-${number}`,
    title: `${venue} 測試論文 ${number}`,
    originalTitle: `${venue} Test Paper ${number}`,
    source: venue,
    url: `https://aclanthology.org/2026.${venue.toLowerCase()}-long.${number}/`,
  }
}

function makeResearchEdition(date: string, research: Edition['research']): Edition {
  const { id, title, summary } = research[0]
  return makeEdition({ date, highlights: [{ kind: 'research', id, title, summary }], news: [], research })
}

async function startServer(
  database: Database,
  options: ServerOptions = {},
): Promise<RunningServer> {
  const server = createServer(createRequestHandler({
    database,
    eventHub: options.eventHub,
    fetchPdf: options.fetchPdf ?? ((input, init) => {
      if (!currentFetchPdf) throw new Error('Unexpected live PDF fetch in integration test.')
      return currentFetchPdf(input, init)
    }),
    translateResearchQuote: options.translateResearchQuote ?? ((item, input) => {
      if (!currentTranslateQuote) throw new Error('Unexpected live translation call in integration test.')
      return currentTranslateQuote(item, input)
    }),
    synthesizeResearchSpeech: options.synthesizeResearchSpeech ?? ((input) => {
      if (!currentSynthesizeSpeech) throw new Error('Unexpected live speech synthesis call in integration test.')
      return currentSynthesizeSpeech(input)
    }),
    answerResearchQuestion: options.answerResearchQuestion ?? ((item, input) => {
      if (!currentAnswerQuestion) throw new Error('Unexpected live QA call in integration test.')
      return currentAnswerQuestion(item, input)
    }),
    listResearchQaModels: options.listResearchQaModels ?? (() => {
      if (currentListQaModels) return currentListQaModels()
      return Promise.resolve({
        defaultModelId: 'gemini-4-neon',
        defaultModelLabel: 'Gemini 4 Neon',
        models: [
          {
            id: 'gemini-4-neon',
            label: 'Gemini 4 Neon',
            variants: { low: 'gemini-4-neon-low', medium: 'gemini-4-neon-medium', high: 'gemini-4-neon-high' },
          },
          {
            id: 'gemini-4-hydrogen',
            label: 'Gemini 4 Hydrogen',
            variants: { low: 'gemini-4-hydrogen-low', high: 'gemini-4-hydrogen-high' },
          },
        ],
      })
    }),
    ingestToken: options.ingestToken ?? testIngestToken,
    now: options.now ?? (() => currentNow?.() ?? new Date()),
    reportError: options.reportError ?? (() => undefined),
  }))

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
  }
}

async function stopServer(server: Server | undefined): Promise<void> {
  if (!server?.listening) return

  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

async function requestJson(
  path: string,
  init?: RequestInit,
): Promise<{ body: unknown; response: Response }> {
  if (!api) throw new Error('API server is not running.')
  const response = await fetch(`${api.baseUrl}${path}`, init)
  return { body: await response.json(), response }
}

async function postEdition(
  body: unknown,
  options: PostOptions = {},
): Promise<{ body: unknown; response: Response }> {
  const headers = new Headers()
  const token = options.token === undefined ? testIngestToken : options.token
  const contentType = options.contentType === undefined ? 'application/json' : options.contentType

  if (token !== null) headers.set('Authorization', `Bearer ${token}`)
  if (contentType !== null) headers.set('Content-Type', contentType)

  return requestJson('/api/briefings', {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers,
    method: 'POST',
  })
}

async function postSourceCheck(
  body: unknown,
  options: PostOptions = {},
): Promise<{ body: unknown; response: Response }> {
  const headers = new Headers()
  const token = options.token === undefined ? testIngestToken : options.token
  const contentType = options.contentType === undefined ? 'application/json' : options.contentType

  if (token !== null) headers.set('Authorization', `Bearer ${token}`)
  if (contentType !== null) headers.set('Content-Type', contentType)

  return requestJson('/api/briefing-sources/check', {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers,
    method: 'POST',
  })
}

async function putPreferences(
  body: unknown,
  contentType = 'application/json',
): Promise<{ body: unknown; response: Response }> {
  return requestJson('/api/briefing-preferences', {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': contentType },
    method: 'PUT',
  })
}

function deleteArticle(date: string, article: unknown, headers: Record<string, string> = {}) {
  if (!api) throw new Error('API server is not running.')
  return fetch(`${api.baseUrl}/api/briefings/${date}/articles`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(article),
  })
}

function postRunJson(path: string, body: unknown, token: string | null = testIngestToken) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (token !== null) headers.set('Authorization', `Bearer ${token}`)
  return requestJson(path, { method: 'POST', headers, body: JSON.stringify(body) })
}

async function postChunkedJson(
  chunks: Array<Buffer | string>,
  endRequest = true,
): Promise<{ body: unknown; statusCode: number }> {
  if (!api) throw new Error('API server is not running.')
  const { baseUrl } = api

  return new Promise((resolve, reject) => {
    let timeout: NodeJS.Timeout | undefined
    const request = sendHttpRequest(`${baseUrl}/api/briefings`, {
      headers: {
        Authorization: `Bearer ${testIngestToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    }, (response) => {
      const responseChunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => responseChunks.push(chunk))
      response.once('error', reject)
      response.once('end', () => {
        if (timeout) clearTimeout(timeout)
        if (!endRequest) request.end()

        try {
          resolve({
            body: JSON.parse(Buffer.concat(responseChunks).toString('utf8')) as unknown,
            statusCode: response.statusCode ?? 0,
          })
        } catch (error) {
          reject(error)
        }
      })
    })

    request.once('error', (error) => {
      if (timeout) clearTimeout(timeout)
      reject(error)
    })
    for (const chunk of chunks) request.write(chunk)
    if (endRequest) request.end()
    else {
      timeout = setTimeout(() => {
        request.destroy()
        reject(new Error('The server did not reject the oversized stream in time.'))
      }, 5_000)
    }
  })
}

beforeAll(async () => {
  postgres = await new PostgreSqlContainer(postgresImage)
    .withDatabase('daily_briefing_test')
    .start()

  pool = new Pool({ connectionString: postgres.getConnectionUri() })
  await runMigrations(pool)
  api = await startServer(createDatabase(pool))
}, 180_000)

beforeEach(async () => {
  if (!pool) throw new Error('Test database is not running.')
  currentNow = undefined
  currentFetchPdf = undefined
  currentTranslateQuote = undefined
  currentSynthesizeSpeech = undefined
  currentAnswerQuestion = undefined
  currentListQaModels = undefined
  await pool.query('TRUNCATE TABLE research_reading_state, research_qa_sessions, research_annotations, briefing_source_claims, briefing_editions, briefing_runs')
  await pool.query('DELETE FROM briefing_preference_keywords')
  await pool.query(`
    UPDATE briefing_preferences
    SET
      schedule_timezone = 'Asia/Taipei',
      expected_run_time = TIME '08:00',
      research_publish_limit = 10,
      news_publish_limit = 10,
      conference_publish_limits = '{}'::jsonb
    WHERE singleton_id = 1
  `)
  await seedTestData(pool)
})

afterAll(async () => {
  try {
    await stopServer(api?.server)
  } finally {
    try {
      await pool?.end()
    } finally {
      await postgres?.stop()
    }
  }
}, 60_000)

describe('Daily Briefing API with PostgreSQL', () => {
  it('reports database readiness', async () => {
    const { body, response } = await requestJson('/api/health')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(body).toEqual({ status: 'ok', database: 'ok' })
  })

  it('deletes only the selected date, kind, and article and keeps its source claim', async () => {
    if (!api) throw new Error('API server is not running.')
    const edition = makeEdition()
    const id = '研究 / ?#%'
    const research = { ...edition.research[0], id }
    const news = { ...edition.news[0], id }
    edition.research = [research]
    edition.news = [news]
    edition.highlights = [{ kind: 'research', id, title: research.title, summary: research.summary }]
    const other = makeResearchEdition('2027-01-02', [{ ...research, url: 'https://example.com/other' }])
    expect((await postEdition(edition)).response.status).toBe(201)
    expect((await postEdition(other)).response.status).toBe(201)

    const article = { kind: 'research', id }
    const result = await deleteArticle(edition.date, article, { Origin: api.baseUrl })
    expect(result.status).toBe(204)
    expect(await result.text()).toBe('')
    expect((await deleteArticle(edition.date, article)).status).toBe(204)
    expect((await requestJson(`/api/briefings/${edition.date}`)).body).toEqual({
      ...edition, highlights: [], research: [],
    })
    expect((await requestJson(`/api/briefings/${other.date}`)).body).toEqual(other)
    expect((await postSourceCheck({ urls: [research.url] })).body).toEqual({ used: [true] })
  })

  it('keeps an empty edition and its published run when two articles are deleted concurrently', async () => {
    const edition = makeEdition({ date: runInput.targetEditionDate, research: [] })
    edition.highlights = [{ kind: 'news', id: edition.news[0].id, title: 'Test', summary: 'Test summary' }]
    expect((await postRunJson(runCollectionPath, runInput)).response.status).toBe(201)
    expect((await postEdition({ edition, runId: runInput.runId })).response.status).toBe(201)

    const results = await Promise.all(edition.news.map(({ id }) => deleteArticle(edition.date, { kind: 'news', id })))
    expect(results.map((response) => response.status)).toEqual([204, 204])
    const empty = { ...edition, highlights: [], news: [] }
    expect((await requestJson(`/api/briefings/${edition.date}`)).body).toEqual(empty)
    expect((await requestJson('/api/briefings/latest')).body).toEqual(empty)
    expect((await requestJson('/api/briefings')).body).toContainEqual(empty)
    expect((await requestJson(runPath)).body).toMatchObject({ outcome: 'published' })
    expect((await postEdition(edition)).response.status).toBe(409)
  })

  it('restricts article deletion to local requests and valid published-edition targets', async () => {
    if (!api) throw new Error('API server is not running.')
    const edition = makeEdition()
    const path = `/api/briefings/${edition.date}/articles`
    const article = { kind: 'news', id: edition.news[0].id }
    expect((await postEdition(edition)).response.status).toBe(201)
    for (const origin of ['https://example.com', 'http://localhost:5174', 'null']) {
      expect((await deleteArticle(edition.date, article, { Origin: origin })).status).toBe(403)
    }
    const apiUrl = api.baseUrl
    const deniedHost = await new Promise<number | undefined>((resolve, reject) => {
      const request = sendHttpRequest(`${apiUrl}${path}`, {
        method: 'DELETE', headers: { Host: 'example.com', 'Content-Type': 'application/json' },
      }, (response) => {
        response.resume()
        resolve(response.statusCode)
      })
      request.on('error', reject)
      request.end(JSON.stringify(article))
    })
    expect(deniedHost).toBe(403)

    expect((await requestJson(path)).response.headers.get('allow')).toBe('DELETE')
    expect((await deleteArticle('2027-02-29', article)).status).toBe(400)
    expect((await deleteArticle('2026-12-03', article)).status).toBe(404)
    expect((await deleteArticle('2099-01-01', article)).status).toBe(404)
    expect((await deleteArticle(edition.date, article, { 'Content-Type': 'text/plain' })).status).toBe(415)
    for (const invalid of [[], { ...article, id: ' ' }, { ...article, kind: 'other' }, { ...article, url: 'extra' }]) {
      expect((await deleteArticle(edition.date, invalid)).status).toBe(422)
    }
    expect((await requestJson(`/api/briefings/${edition.date}`)).body).toEqual(edition)
  })

  it('reports empty run history and does not create a run when completing an unknown ID', async () => {
    const missing = await requestJson(runPath)
    expect(missing.response.status).toBe(404)
    expect(missing.body).toMatchObject({ error: { code: 'BRIEFING_RUN_NOT_FOUND' } })

    const complete = await postRunJson(completeRunPath, { outcome: 'no_keywords' })
    expect(complete.response.status).toBe(404)
    expect(complete.body).toEqual(missing.body)

    const stage = await postRunJson(stageRunPath, { stage: 'loading_preferences' })
    expect(stage.response.status).toBe(404)
    expect(stage.body).toEqual(missing.body)

    const list = await requestJson(runCollectionPath)
    expect(list.response.status).toBe(200)
    expect(list.response.headers.get('cache-control')).toBe('no-store')
    expect(list.body).toEqual([])
  })

  it('requires write authorization and validates run requests without storing invalid data', async () => {
    for (const [path, body] of [
      [runCollectionPath, runInput],
      [stageRunPath, { stage: 'loading_preferences' }],
      [completeRunPath, { outcome: 'no_keywords' }],
    ] as const) {
      expect((await postRunJson(path, body, null)).response.status).toBe(401)
      expect((await postRunJson(path, body, 'incorrect')).response.status).toBe(401)
    }

    for (const body of [
      { ...runInput, runId: '00000000-0000-3000-8000-000000000001' },
      { ...runInput, targetEditionDate: '2026-02-29' },
      { ...runInput, trigger: 'automatic' },
      { ...runInput, status: 'running' },
      { runId: runInput.runId, trigger: runInput.trigger },
    ]) {
      const result = await postRunJson(runCollectionPath, body)
      expect(result.response.status).toBe(422)
      expect(result.body).toMatchObject({ error: { code: 'INVALID_BRIEFING_RUN' } })
    }

    const invalidPath = await requestJson(`${runCollectionPath}/invalid-uuid`)
    expect(invalidPath.response.status).toBe(400)
    expect(invalidPath.body).toMatchObject({ error: { code: 'INVALID_BRIEFING_RUN' } })
    expect((await requestJson(runCollectionPath)).body).toEqual([])

    expect((await postRunJson(runCollectionPath, runInput)).response.status).toBe(201)
    for (const invalidStage of [
      { stage: 'starting' },
      { stage: 'unknown_stage' },
      { stage: 'collecting_candidates', extra: true },
    ]) {
      const result = await postRunJson(stageRunPath, invalidStage)
      expect(result.response.status).toBe(422)
      expect(result.body).toMatchObject({ error: { code: 'INVALID_BRIEFING_RUN' } })
    }
    for (const invalidOutcome of [
      { outcome: 'published' },
      { outcome: 'unchanged' },
      { outcome: 'no_keywords', message: 'Test-only arbitrary error detail' },
    ]) {
      const result = await postRunJson(completeRunPath, invalidOutcome)
      expect(result.response.status).toBe(422)
      expect(result.body).toMatchObject({ error: { code: 'INVALID_BRIEFING_RUN' } })
    }
    expect((await requestJson(runPath)).body).toMatchObject({ status: 'running', outcome: null })
  })

  it('creates one run for concurrent retries and keeps its completed result on start replay', async () => {
    const starts = await Promise.all([
      postRunJson(runCollectionPath, runInput),
      postRunJson(runCollectionPath, { ...runInput, runId: runInput.runId.toUpperCase() }),
    ])
    expect(starts.map(({ response }) => response.status).sort()).toEqual([200, 201])
    const [first, second] = starts
    expect(first.body).toEqual(second.body)
    expect(first.body).toEqual({
      ...runInput,
      status: 'running',
      stage: 'starting',
      startedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
      stageUpdatedAt: null,
      finishedAt: null,
      outcome: null,
    })

    const wrongTrigger = await postRunJson(runCollectionPath, { ...runInput, trigger: 'manual' })
    expect(wrongTrigger.response.status).toBe(409)
    expect(wrongTrigger.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })

    const collecting = await postRunJson(stageRunPath, { stage: 'collecting_candidates' })
    expect(collecting.response.status).toBe(200)
    expect(collecting.body).toEqual({
      ...(first.body as Record<string, unknown>),
      stage: 'collecting_candidates',
      stageUpdatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
    })

    const repeatStage = await postRunJson(stageRunPath, { stage: 'collecting_candidates' })
    expect(repeatStage.response.status).toBe(200)
    expect(repeatStage.body).toEqual(collecting.body)

    const backwardStage = await postRunJson(stageRunPath, { stage: 'loading_preferences' })
    expect(backwardStage.response.status).toBe(409)
    expect(backwardStage.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })

    const completed = await postRunJson(completeRunPath, { outcome: 'no_new_content' })
    expect(completed.response.status).toBe(200)
    expect(completed.body).toEqual({
      ...(collecting.body as Record<string, unknown>),
      status: 'skipped',
      stage: 'collecting_candidates',
      finishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
      outcome: 'no_new_content',
    })

    const afterCompleted = await postRunJson(stageRunPath, { stage: 'publishing' })
    expect(afterCompleted.response.status).toBe(409)
    expect(afterCompleted.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })

    const replay = await postRunJson(runCollectionPath, runInput)
    expect(replay.response.status).toBe(200)
    expect(replay.body).toEqual(completed.body)
    const detail = await requestJson(runPath)
    expect(detail.response.status).toBe(200)
    expect(detail.body).toEqual(completed.body)
    expect((await requestJson(runCollectionPath)).body).toEqual([completed.body])
  })

  it('allows one immutable terminal outcome when different failures arrive concurrently', async () => {
    expect((await postRunJson(runCollectionPath, runInput)).response.status).toBe(201)
    const outcomes = [
      { outcome: 'search_failed', stage: 'collecting_candidates' },
      { outcome: 'source_check_failed', stage: 'checking_sources' },
    ] as const
    const results = await Promise.all(outcomes.map(({ outcome }) => postRunJson(completeRunPath, { outcome })))
    expect(results.map(({ response }) => response.status).sort()).toEqual([200, 409])

    const winningIndex = results.findIndex(({ response }) => response.status === 200)
    const winner = results[winningIndex]
    expect(winner.body).toMatchObject({ status: 'failed', ...outcomes[winningIndex] })
    expect(results[1 - winningIndex].body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })

    const retry = await postRunJson(completeRunPath, { outcome: outcomes[winningIndex].outcome })
    expect(retry.response.status).toBe(200)
    expect(retry.body).toEqual(winner.body)
    expect((await requestJson(runPath)).body).toEqual(winner.body)
  })

  it('caps run history to 20 entries and returns the most recently started runs first', async () => {
    if (!pool) throw new Error('Test database is not running.')
    currentNow = () => new Date('2026-12-01T12:00:00.000Z')
    const started: unknown[] = []
    for (let number = 1; number <= 21; number += 1) {
      const runId = `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
      const result = await postRunJson(runCollectionPath, {
        ...runInput,
        runId,
      })
      expect(result.response.status).toBe(201)
      const startedAt = `2026-12-01T00:00:${String(number).padStart(2, '0')}.000Z`
      await pool.query('UPDATE briefing_runs SET started_at = $2 WHERE run_id = $1', [runId, startedAt])
      started.push({ ...(result.body as Record<string, unknown>), startedAt })
    }

    const list = await requestJson(runCollectionPath)
    expect(list.response.status).toBe(200)
    expect(list.body).toEqual(started.slice(1).reverse())
  })

  it('prunes briefing runs older than 3 Taipei calendar days while preserving published editions', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const expiredId = '00000000-0000-4000-8000-000000000101'
    const boundaryId = '00000000-0000-4000-8000-000000000102'
    const todayId = '00000000-0000-4000-8000-000000000103'
    const edition = makeEdition({ date: '2026-12-04' })

    currentNow = () => new Date('2026-12-04T15:00:00.000Z')
    expect((await postRunJson(runCollectionPath, {
      runId: expiredId,
      targetEditionDate: edition.date,
      trigger: 'scheduled',
    })).response.status).toBe(201)
    expect((await postEdition({ edition, runId: expiredId })).response.status).toBe(201)

    expect((await postRunJson(runCollectionPath, {
      runId: boundaryId,
      targetEditionDate: '2026-12-05',
      trigger: 'scheduled',
    })).response.status).toBe(201)
    expect((await postRunJson(runCollectionPath, {
      runId: todayId,
      targetEditionDate: '2026-12-07',
      trigger: 'manual',
    })).response.status).toBe(201)

    await pool.query(
      'UPDATE briefing_runs SET started_at = $2, finished_at = $2 WHERE run_id = $1',
      [expiredId, '2026-12-04T15:59:59.999Z'],
    )
    await pool.query(
      'UPDATE briefing_runs SET started_at = $2 WHERE run_id = $1',
      [boundaryId, '2026-12-04T16:00:00.000Z'],
    )
    await pool.query(
      'UPDATE briefing_runs SET started_at = $2 WHERE run_id = $1',
      [todayId, '2026-12-07T00:00:00.000Z'],
    )

    // Taipei time is 2026-12-07 16:00:00; 3-day window starts at 2026-12-05 00:00:00+08:00 (2026-12-04T16:00:00Z).
    currentNow = () => new Date('2026-12-07T08:00:00.000Z')
    const list = await requestJson(runCollectionPath)
    expect(list.response.status).toBe(200)
    expect((list.body as Array<{ runId: string }>).map(({ runId }) => runId)).toEqual([todayId, boundaryId])
    expect((await requestJson(`${runCollectionPath}/${expiredId}`)).response.status).toBe(404)

    // Published edition and source claims remain untouched after the expired run is deleted.
    const savedEdition = await requestJson(`/api/briefings/${edition.date}`)
    expect(savedEdition.response.status).toBe(200)
    expect(savedEdition.body).toEqual(edition)
    const claims = await pool.query(
      'SELECT count(*)::integer AS count FROM briefing_source_claims WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(claims.rows).toEqual([{ count: 3 }])

    // Starting a new run also prunes runs that have aged past 3 Taipei calendar days.
    currentNow = () => new Date('2026-12-08T00:00:00.000Z')
    const nextRunId = '00000000-0000-4000-8000-000000000104'
    expect((await postRunJson(runCollectionPath, {
      runId: nextRunId,
      targetEditionDate: '2026-12-08',
      trigger: 'scheduled',
    })).response.status).toBe(201)
    expect((await requestJson(`${runCollectionPath}/${boundaryId}`)).response.status).toBe(404)
    expect((await requestJson(`${runCollectionPath}/${todayId}`)).response.status).toBe(200)
  })

  it('clears all briefing runs for local requests without deleting published editions or source claims', async () => {
    if (!api || !pool) throw new Error('Test server or database is not running.')
    const edition = makeEdition({ date: '2026-12-07' })
    currentNow = () => new Date('2026-12-07T08:00:00.000Z')
    expect((await postRunJson(runCollectionPath, {
      ...runInput,
      targetEditionDate: edition.date,
    })).response.status).toBe(201)
    expect((await postEdition({ edition, runId: runInput.runId })).response.status).toBe(201)

    const crossOrigin = await fetch(`${api.baseUrl}${runCollectionPath}`, {
      method: 'DELETE',
      headers: { Origin: 'https://evil.example' },
    })
    expect(crossOrigin.status).toBe(403)
    expect(await crossOrigin.json()).toMatchObject({ error: { code: 'FORBIDDEN_ORIGIN' } })
    expect((await requestJson(runCollectionPath)).body).toHaveLength(1)

    const cleared = await fetch(`${api.baseUrl}${runCollectionPath}`, { method: 'DELETE' })
    expect(cleared.status).toBe(204)
    expect(cleared.headers.get('cache-control')).toBe('no-store')
    expect((await requestJson(runCollectionPath)).body).toEqual([])

    // Idempotent when already empty, and published edition + claims remain intact.
    expect((await fetch(`${api.baseUrl}${runCollectionPath}`, { method: 'DELETE' })).status).toBe(204)
    expect((await requestJson(`/api/briefings/${edition.date}`)).body).toEqual(edition)
    const claims = await pool.query(
      'SELECT count(*)::integer AS count FROM briefing_source_claims WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(claims.rows).toEqual([{ count: 3 }])
  })

  it('enforces the database run outcome and completion-time constraints', async () => {
    if (!pool) throw new Error('Test database is not running.')
    expect((await postRunJson(runCollectionPath, runInput)).response.status).toBe(201)

    for (const update of [
      "outcome = 'no_keywords'",
      'finished_at = started_at',
      "outcome = 'arbitrary', finished_at = started_at",
      "outcome = 'no_keywords', finished_at = started_at - INTERVAL '1 second'",
      "current_stage = 'arbitrary'",
      "stage_updated_at = started_at - INTERVAL '1 second'",
    ]) {
      await expect(pool.query(`UPDATE briefing_runs SET ${update} WHERE run_id = $1`, [runInput.runId]))
        .rejects.toMatchObject({ code: '23514' })
    }

    await expect(pool.query(`
      UPDATE briefing_runs SET outcome = 'published', finished_at = started_at WHERE run_id = $1
    `, [runInput.runId])).rejects.toMatchObject({ code: '23503' })

    const complete = await postRunJson(completeRunPath, { outcome: 'no_keywords' })
    expect(complete.response.status).toBe(200)
    expect(complete.body).toMatchObject({
      outcome: 'no_keywords',
      stage: 'loading_preferences',
      status: 'skipped',
    })
  })

  it('reads and replaces local briefing preferences canonically', async () => {
    const initial = await requestJson('/api/briefing-preferences')
    expect(initial.response.status).toBe(200)
    expect(initial.response.headers.get('cache-control')).toBe('no-store')
    expect(initial.body).toEqual({
      expectedRunTime: '08:00',
      keywords: [],
      newsPublishLimit: 10,
      researchPublishLimit: 10,
      scheduleTimezone: 'Asia/Taipei',
    })

    const input = makePreferences({
      expectedRunTime: '07:30',
      keywords: ['  ＡＩ   agents  ', 'PostgreSQL'],
      newsPublishLimit: 4,
      researchPublishLimit: 6,
      scheduleTimezone: 'Europe/London',
    })
    const saved = await putPreferences(input)
    const expected: BriefingPreferences = {
      expectedRunTime: '07:30',
      keywords: ['AI agents', 'PostgreSQL'],
      newsPublishLimit: 4,
      researchPublishLimit: 6,
      scheduleTimezone: 'Europe/London',
    }

    expect(saved.response.status).toBe(200)
    expect(saved.body).toEqual(expected)
    expect((await requestJson('/api/briefing-preferences')).body).toEqual(expected)

    if (!pool) throw new Error('Test database is not running.')
    const stored = await pool.query(`
      SELECT keyword, normalized_keyword
      FROM briefing_preference_keywords
      ORDER BY position
    `)
    expect(stored.rows).toEqual([
      { keyword: 'AI agents', normalized_keyword: 'ai agents' },
      { keyword: 'PostgreSQL', normalized_keyword: 'postgresql' },
    ])
  })

  it('stores a bounded display keyword whose lowercase key expands', async () => {
    const keyword = 'İ'.repeat(80)
    const normalizedKeyword = keyword.toLowerCase()
    expect([...normalizedKeyword]).toHaveLength(160)

    const saved = await putPreferences(makePreferences({
      keywords: [keyword],
    }))

    expect(saved.response.status).toBe(200)
    expect(saved.body).toMatchObject({ keywords: [keyword] })

    if (!pool) throw new Error('Test database is not running.')
    const stored = await pool.query(`
      SELECT keyword, normalized_keyword
      FROM briefing_preference_keywords
    `)
    expect(stored.rows).toEqual([{
      keyword,
      normalized_keyword: normalizedKeyword,
    }])
  })

  it('stores conference limits, preserves them on a legacy save, and clears them explicitly', async () => {
    const input = makePreferences({
      researchPublishLimit: 0,
      newsPublishLimit: 0,
      conferencePublishLimits: { ACL: 10, NeurIPS: 0, WWW: 4 },
    })
    const conferencePublishLimits = { ACL: 10, WWW: 4 }
    const saved = await putPreferences(input)
    expect(saved.response.status).toBe(200)
    expect(saved.body).toEqual({ ...input, conferencePublishLimits })
    expect((await requestJson('/api/briefing-preferences')).body).toEqual(saved.body)

    const legacyUpdate = makePreferences({ keywords: ['retrieval'] })
    expect((await putPreferences(legacyUpdate)).body).toEqual({ ...legacyUpdate, conferencePublishLimits })
    expect((await requestJson('/api/briefing-preferences')).body).toEqual({ ...legacyUpdate, conferencePublishLimits })

    expect((await putPreferences({ ...legacyUpdate, conferencePublishLimits: {} })).body).toEqual(legacyUpdate)
    expect((await requestJson('/api/briefing-preferences')).body).toEqual(legacyUpdate)
  })

  it('rejects invalid preferences without partially changing stored values', async () => {
    const original = makePreferences({
      keywords: ['PostgreSQL'],
    })
    expect((await putPreferences(original)).response.status).toBe(200)

    for (const invalid of [
      { ...original, expectedRunTime: '24:00' },
      { ...original, keywords: ['AI', 'ａｉ'] },
      { ...original, keywords: ['\ud800'] },
      { ...original, keywords: Array.from({ length: 21 }, (_, index) => `topic-${index}`) },
      { ...original, researchPublishLimit: -1 },
      { ...original, researchPublishLimit: 11 },
      { ...original, newsPublishLimit: 1.5 },
      { ...original, researchPublishLimit: 0, newsPublishLimit: 0 },
      { ...original, conferencePublishLimits: { ACL: 11 } },
      { ...original, conferencePublishLimits: { Other: 10 } },
      { ...original, scheduleTimezone: 'CST' },
      { ...original, scheduleTimezone: 'Not/A_Timezone' },
      { ...original, extra: true },
    ]) {
      const result = await putPreferences(invalid)
      expect(result.response.status).toBe(422)
      expect(result.body).toMatchObject({
        error: { code: 'INVALID_BRIEFING_PREFERENCES' },
      })
      expect((await requestJson('/api/briefing-preferences')).body).toEqual(original)
    }

    const unsupported = await putPreferences(original, 'text/plain')
    expect(unsupported.response.status).toBe(415)

    const invalidJson = await putPreferences('{', 'application/json')
    expect(invalidJson.response.status).toBe(400)
    expect(invalidJson.body).toMatchObject({ error: { code: 'INVALID_JSON' } })
  })

  it('rolls back a preference replacement when a database write fails midway', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const original = makePreferences({
      keywords: ['original-one', 'original-two'],
    })
    expect((await putPreferences(original)).response.status).toBe(200)

    await pool.query(`
      CREATE FUNCTION reject_preference_keyword_for_test()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.keyword = 'trigger-rollback' THEN
          RAISE EXCEPTION 'Synthetic preference insert failure.';
        END IF;
        RETURN NEW;
      END;
      $$
    `)
    await pool.query(`
      CREATE TRIGGER reject_preference_keyword_for_test
      BEFORE INSERT ON briefing_preference_keywords
      FOR EACH ROW
      EXECUTE FUNCTION reject_preference_keyword_for_test()
    `)

    try {
      const failed = await putPreferences(makePreferences({
        expectedRunTime: '19:45',
        keywords: ['trigger-rollback'],
        newsPublishLimit: 3,
        researchPublishLimit: 7,
        scheduleTimezone: 'Europe/London',
      }))
      expect(failed.response.status).toBe(503)
      expect(failed.body).toMatchObject({ error: { code: 'DATABASE_UNAVAILABLE' } })
      expect((await requestJson('/api/briefing-preferences')).body).toEqual(original)
    } finally {
      await pool.query(`
        DROP TRIGGER IF EXISTS reject_preference_keyword_for_test
        ON briefing_preference_keywords
      `)
      await pool.query('DROP FUNCTION IF EXISTS reject_preference_keyword_for_test()')
    }
  })

  it('fails closed when the preference singleton is missing', async () => {
    if (!pool) throw new Error('Test database is not running.')
    await pool.query('DELETE FROM briefing_preferences WHERE singleton_id = 1')

    try {
      const read = await requestJson('/api/briefing-preferences')
      expect(read.response.status).toBe(500)
      expect(read.body).toMatchObject({ error: { code: 'INTERNAL_SERVER_ERROR' } })

      const write = await putPreferences(makePreferences())
      expect(write.response.status).toBe(500)
      expect(write.body).toMatchObject({ error: { code: 'INTERNAL_SERVER_ERROR' } })
    } finally {
      await pool.query(`
        INSERT INTO briefing_preferences (
          singleton_id, schedule_timezone, expected_run_time
        ) VALUES (1, 'Asia/Taipei', TIME '08:00')
      `)
    }
  })

  it('serializes concurrent preference replacements without mixing keyword sets', async () => {
    const first = makePreferences({
      expectedRunTime: '06:15',
      keywords: ['first-one', 'first-two'],
      newsPublishLimit: 2,
      researchPublishLimit: 3,
      scheduleTimezone: 'Asia/Tokyo',
    })
    const second = makePreferences({
      expectedRunTime: '19:45',
      keywords: ['second-one', 'second-two', 'second-three'],
      newsPublishLimit: 4,
      researchPublishLimit: 5,
      scheduleTimezone: 'America/New_York',
    })

    const results = await Promise.all([putPreferences(first), putPreferences(second)])
    expect(results.map(({ response }) => response.status)).toEqual([200, 200])
    expect([first, second]).toContainEqual(
      (await requestJson('/api/briefing-preferences')).body,
    )
  })

  it('publishes a valid edition and stores a server-owned published status', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()

    const { body, response } = await postEdition(edition)

    expect(response.status).toBe(201)
    expect(body).toEqual(edition)

    const stored = await pool.query(
      'SELECT status FROM briefing_editions WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(stored.rows).toEqual([{ status: 'published' }])

    const latest = await requestJson('/api/briefings/latest')
    expect(latest.response.status).toBe(200)
    expect(latest.body).toEqual(edition)
  })

  it('publishes a run once and preserves the recorded outcome across concurrent and later retries', async () => {
    const edition = makeEdition()
    const input = { edition, runId: runInput.runId }
    expect((await postRunJson(runCollectionPath, { ...runInput, targetEditionDate: edition.date }))
      .response.status).toBe(201)

    const results = await Promise.all([postEdition(input), postEdition(input)])
    expect(results.map(({ response }) => response.status).sort()).toEqual([200, 201])
    for (const result of results) expect(result.body).toEqual(edition)
    expect((await requestJson(`/api/briefings/${edition.date}`)).body).toEqual(edition)

    const recorded = await requestJson(runPath)
    expect(recorded.body).toMatchObject({
      status: 'published',
      outcome: 'published',
      stage: 'publishing',
      finishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
    })

    expect((await postEdition(input)).response.status).toBe(200)
    const changed = await postEdition({ ...input, edition: { ...edition, title: '不同的測試標題' } })
    expect(changed.response.status).toBe(409)
    expect(changed.body).toMatchObject({ error: { code: 'BRIEFING_CONFLICT' } })
    expect((await requestJson(runPath)).body).toEqual(recorded.body)
  })

  it('closes a running run when the same edition was already published', async () => {
    const edition = makeEdition()
    expect((await postEdition(edition)).response.status).toBe(201)
    expect((await postRunJson(runCollectionPath, { ...runInput, targetEditionDate: edition.date }))
      .response.status).toBe(201)

    const result = await postEdition({ edition, runId: runInput.runId })
    expect(result.response.status).toBe(200)
    expect(result.body).toEqual(edition)
    expect((await requestJson(runPath)).body).toMatchObject({
      status: 'published',
      outcome: 'unchanged',
      stage: 'publishing',
      finishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
    })
  })

  it('keeps the edition and run consistent when publishing races a skip report', async () => {
    const edition = makeEdition()
    expect((await postRunJson(runCollectionPath, { ...runInput, targetEditionDate: edition.date }))
      .response.status).toBe(201)

    const [published, skipped] = await Promise.all([
      postEdition({ edition, runId: runInput.runId }),
      postRunJson(completeRunPath, { outcome: 'no_new_content' }),
    ])
    const run = await requestJson(runPath)
    const stored = await requestJson(`/api/briefings/${edition.date}`)

    if (published.response.status === 201) {
      expect(skipped.response.status).toBe(409)
      expect(skipped.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })
      expect(run.body).toMatchObject({ status: 'published', outcome: 'published' })
      expect(stored.response.status).toBe(200)
      expect(stored.body).toEqual(edition)
    } else {
      expect(published.response.status).toBe(409)
      expect(published.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })
      expect(skipped.response.status).toBe(200)
      expect(run.body).toMatchObject({ status: 'skipped', outcome: 'no_new_content' })
      expect(stored.response.status).toBe(404)
    }
  })

  it('rejects missing, wrong-date and completed non-published runs before publishing', async () => {
    const edition = makeEdition()
    const input = { edition, runId: runInput.runId }

    const missing = await postEdition(input)
    expect(missing.response.status).toBe(404)
    expect(missing.body).toMatchObject({ error: { code: 'BRIEFING_RUN_NOT_FOUND' } })

    expect((await postRunJson(runCollectionPath, runInput)).response.status).toBe(201)
    const wrongDate = await postEdition(input)
    expect(wrongDate.response.status).toBe(409)
    expect(wrongDate.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })
    expect((await requestJson(runPath)).body).toMatchObject({ status: 'running' })

    for (const [runId, outcome, status] of [
      ['00000000-0000-4000-8000-00000000000b', 'no_new_content', 'skipped'],
      ['00000000-0000-4000-8000-00000000000c', 'search_failed', 'failed'],
    ]) {
      expect((await postRunJson(runCollectionPath, {
        ...runInput, runId, targetEditionDate: edition.date,
      })).response.status).toBe(201)
      const path = `${runCollectionPath}/${runId}`
      const completed = await postRunJson(`${path}/complete`, { outcome })
      expect(completed.response.status).toBe(200)
      expect(completed.body).toMatchObject({ status, outcome })

      const rejected = await postEdition({ edition, runId })
      expect(rejected.response.status).toBe(409)
      expect(rejected.body).toMatchObject({ error: { code: 'BRIEFING_RUN_CONFLICT' } })
      expect((await requestJson(path)).body).toEqual(completed.body)
    }
    expect((await requestJson(`/api/briefings/${edition.date}`)).response.status).toBe(404)
  })

  it('rejects invalid linked publication payloads and keeps the run open', async () => {
    const edition = makeEdition()
    const input = { edition, runId: runInput.runId }
    expect((await postRunJson(runCollectionPath, { ...runInput, targetEditionDate: edition.date }))
      .response.status).toBe(201)

    expect((await postEdition(input, { token: null })).response.status).toBe(401)
    for (const invalid of [
      { edition },
      { ...input, runId: 'invalid-uuid' },
      { ...input, status: 'published' },
      { ...input, edition: { ...edition, status: 'published' } },
    ]) {
      expect((await postEdition(invalid)).response.status).toBe(422)
    }
    expect((await requestJson(`/api/briefings/${edition.date}`)).response.status).toBe(404)
    expect((await requestJson(runPath)).body).toMatchObject({ status: 'running', outcome: null })
  })

  it('rolls back the edition and source claims if the linked run update fails', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()
    const input = { edition, runId: runInput.runId }
    const started = await postRunJson(runCollectionPath, { ...runInput, targetEditionDate: edition.date })
    expect(started.response.status).toBe(201)

    await pool.query(`
      CREATE FUNCTION reject_run_publication_for_test() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.outcome = 'published' AND (
          SELECT count(*) FROM briefing_source_claims WHERE edition_date = NEW.target_edition_date
        ) = 3 THEN
          RAISE EXCEPTION 'test-only publication finalization failure';
        END IF;
        RETURN NEW;
      END;
      $$;
    `)
    try {
      await pool.query(`
        CREATE TRIGGER reject_run_publication_for_test AFTER UPDATE ON briefing_runs
        FOR EACH ROW EXECUTE FUNCTION reject_run_publication_for_test()
      `)
      const failed = await postEdition(input)
      expect(failed.response.status).toBe(503)
      expect(failed.body).toMatchObject({ error: { code: 'DATABASE_UNAVAILABLE' } })
      expect((await requestJson(`/api/briefings/${edition.date}`)).response.status).toBe(404)
      const claims = await pool.query('SELECT 1 FROM briefing_source_claims WHERE edition_date = $1', [edition.date])
      expect(claims.rows).toEqual([])
      expect((await requestJson(runPath)).body).toEqual(started.body)
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS reject_run_publication_for_test ON briefing_runs')
      await pool.query('DROP FUNCTION reject_run_publication_for_test()')
    }

    expect((await postEdition(input)).response.status).toBe(201)
    expect((await requestJson(runPath)).body).toMatchObject({
      status: 'published',
      outcome: 'published',
    })
  })

  it('enforces the configured daily publish limits without partial writes', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const preferences = makePreferences({
      newsPublishLimit: 1,
      researchPublishLimit: 0,
    })
    expect((await putPreferences(preferences)).response.status).toBe(200)

    const edition = makeEdition({ date: '2027-03-01' })
    const rejected = await postEdition(edition)
    expect(rejected.response.status).toBe(422)
    expect(rejected.body).toEqual({
      error: {
        code: 'INVALID_BRIEFING',
        message: 'The briefing edition does not match the API contract.',
      },
    })

    const rejectedRows = await pool.query(`
      SELECT
        (SELECT count(*)::integer FROM briefing_editions
          WHERE edition_date = DATE '2027-03-01') AS editions,
        (SELECT count(*)::integer FROM briefing_source_claims
          WHERE edition_date = DATE '2027-03-01') AS claims
    `)
    expect(rejectedRows.rows).toEqual([{ claims: 0, editions: 0 }])

    const news = edition.news[0]
    const newsHighlight = edition.highlights.find(
      (highlight) => highlight.kind === 'news' && highlight.id === news?.id,
    )
    if (!news || !newsHighlight) throw new Error('The publish-limit fixture is incomplete.')
    const accepted: Edition = {
      ...edition,
      date: '2027-03-02',
      highlights: [newsHighlight],
      news: [news],
      research: [],
    }
    const created = await postEdition(accepted)
    expect(created.response.status).toBe(201)
    expect(created.body).toEqual(accepted)
  })

  it('keeps an identical retry successful after publish limits are lowered', async () => {
    const edition = makeEdition({ date: '2027-03-03' })
    expect((await postEdition(edition)).response.status).toBe(201)
    expect((await putPreferences(makePreferences({
      newsPublishLimit: 1,
      researchPublishLimit: 0,
    }))).response.status).toBe(200)

    const retried = await postEdition(edition)
    expect(retried.response.status).toBe(200)
    expect(retried.body).toEqual(edition)
  })

  it('enforces each conference limit independently of other venues and research', async () => {
    expect((await putPreferences(makePreferences({
      researchPublishLimit: 0,
      newsPublishLimit: 0,
      conferencePublishLimits: { ACL: 6, EMNLP: 6 },
    }))).response.status).toBe(200)

    const aclPapers = Array.from({ length: 6 }, (_, index) => makeConferencePaper('ACL', index + 1))
    const emnlpPapers = Array.from({ length: 6 }, (_, index) => makeConferencePaper('EMNLP', index + 1))
    const date = '2027-03-01'
    const validEdition = makeResearchEdition(date, [...aclPapers, ...emnlpPapers])

    const unexpectedItems = [makeConferencePaper('ACL', 7), makeConferencePaper('NAACL', 1), makeEdition().research[0]]
    for (const unexpectedItem of unexpectedItems) {
      const rejected = await postEdition(makeResearchEdition(date, [unexpectedItem, ...aclPapers, ...emnlpPapers.slice(1)]))
      expect(rejected.response.status).toBe(422)
      expect((await requestJson(`/api/briefings/${date}`)).response.status).toBe(404)
    }

    expect((await postEdition(validEdition)).response.status).toBe(201)
    expect((await requestJson(`/api/briefings/${date}`)).body).toEqual(validEdition)
  })

  it.each(['preprint', 'conference'] as const)('claims the shared arXiv source when %s is published first', async (first) => {
    expect((await putPreferences(makePreferences({ conferencePublishLimits: { ACL: 10 } }))).response.status).toBe(200)

    const arxivUrl = 'https://arxiv.org/abs/2601.09991'
    const preprint = { ...makeEdition().research[0], url: 'https://arxiv.org/pdf/2601.09991v2' }
    const conference = makeConferencePaper('ACL', 1, arxivUrl)
    const papers = first === 'preprint' ? [preprint, conference] : [conference, preprint]
    const published = makeResearchEdition('2027-03-01', [papers[0]])
    const duplicate = makeResearchEdition('2027-03-02', [papers[1]])

    expect((await postEdition(published)).response.status).toBe(201)
    const claims = await postSourceCheck({ urls: [arxivUrl, conference.url] })
    expect(claims.body).toEqual({ used: first === 'preprint' ? [true, false] : [true, true] })
    const result = await postEdition(duplicate)
    expect(result.response.status).toBe(409)
    expect(result.body).toMatchObject({ error: { code: 'BRIEFING_SOURCE_CONFLICT' } })
    expect((await requestJson(`/api/briefings/${duplicate.date}`)).response.status).toBe(404)
  })

  it('serializes publishing with a concurrent publish-limit update', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const client = await pool.connect()
    let publish: ReturnType<typeof postEdition> | undefined

    try {
      await client.query('BEGIN')
      await client.query(`
        SELECT singleton_id
        FROM briefing_preferences
        WHERE singleton_id = 1
        FOR UPDATE
      `)
      await client.query(`
        UPDATE briefing_preferences
        SET research_publish_limit = 0, news_publish_limit = 1
        WHERE singleton_id = 1
      `)

      publish = postEdition(makeEdition({ date: '2027-03-04' }))
      let waitingForPreferenceLock = false
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const lock = await pool.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1
            FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND query LIKE '%FROM briefing_preferences%FOR SHARE%'
          ) AS waiting
        `)
        if (lock.rows[0]?.waiting) {
          waitingForPreferenceLock = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(waitingForPreferenceLock).toBe(true)

      await client.query('COMMIT')
      const result = await publish
      expect(result.response.status).toBe(422)
      expect(result.body).toMatchObject({ error: { code: 'INVALID_BRIEFING' } })

      const stored = await pool.query(`
        SELECT count(*)::integer AS count
        FROM briefing_editions
        WHERE edition_date = DATE '2027-03-04'
      `)
      expect(stored.rows).toEqual([{ count: 0 }])
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      await publish?.catch(() => undefined)
      client.release()
    }
  })

  it('accepts editions with one to three highlights without padding them', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const base = makeEdition()

    for (const count of [1, 2, 3] as const) {
      const edition: Edition = {
        ...base,
        date: `2027-01-0${count}`,
        highlights: base.highlights.slice(0, count) as Edition['highlights'],
        news: base.news.map((item) => ({
          ...item,
          url: `${item.url}?highlight-count=${count}`,
        })),
        research: base.research.map((item) => ({
          ...item,
          url: `${item.url}?highlight-count=${count}`,
        })),
      }

      const { body, response } = await postEdition(edition)
      expect(response.status).toBe(201)
      expect(body).toEqual(edition)
    }

    const stored = await pool.query(`
      SELECT edition_date, jsonb_array_length(highlights) AS highlight_count
      FROM briefing_editions
      WHERE edition_date BETWEEN DATE '2027-01-01' AND DATE '2027-01-03'
      ORDER BY edition_date
    `)
    expect(stored.rows.map(({ highlight_count: count }) => count)).toEqual([1, 2, 3])
  })

  it('rejects editions with zero or four highlights at both API and database boundaries', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()
    const invalidHighlights = [
      [],
      [...edition.highlights, edition.highlights[0]],
    ]

    for (const [index, highlights] of invalidHighlights.entries()) {
      const { body, response } = await postEdition({
        ...edition,
        date: `2027-02-0${index + 1}`,
        highlights,
      })
      expect(response.status).toBe(422)
      expect(body).toMatchObject({ error: { code: 'INVALID_BRIEFING' } })
    }

    await expect(pool.query(`
      INSERT INTO briefing_editions
      SELECT DATE '2027-02-03', 'published', title, intro, '[]'::jsonb, research, news
      FROM briefing_editions
      WHERE edition_date = DATE '2026-11-26'
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      INSERT INTO briefing_editions
      SELECT
        DATE '2027-02-04',
        'published',
        title,
        intro,
        highlights || jsonb_build_array(highlights -> 0),
        research,
        news
      FROM briefing_editions
      WHERE edition_date = DATE '2026-11-26'
    `)).rejects.toMatchObject({ code: '23514' })
  })

  it('treats an identical retry as successful without creating another row', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()

    const created = await postEdition(edition)
    const retried = await postEdition(edition)

    expect(created.response.status).toBe(201)
    expect(retried.response.status).toBe(200)
    expect(retried.body).toEqual(edition)

    const stored = await pool.query(
      'SELECT count(*)::integer AS count FROM briefing_editions WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(stored.rows).toEqual([{ count: 1 }])
  })

  it('returns 409 for different content on the same date without overwriting it', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()
    const changedEdition = makeEdition({ title: '不可覆寫的更改' })

    expect((await postEdition(edition)).response.status).toBe(201)
    const conflict = await postEdition(changedEdition)

    expect(conflict.response.status).toBe(409)
    expect(conflict.body).toEqual({
      error: {
        code: 'BRIEFING_CONFLICT',
        message: 'A different briefing edition already exists for this date.',
      },
    })

    const stored = await pool.query(
      'SELECT status, title FROM briefing_editions WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(stored.rows).toEqual([{ status: 'published', title: edition.title }])

    const draftConflict = await postEdition(makeEdition({ date: '2026-12-03' }))
    expect(draftConflict.response.status).toBe(409)

    const storedDraft = await pool.query(
      'SELECT status, title FROM briefing_editions WHERE edition_date = DATE \'2026-12-03\'',
    )
    expect(storedDraft.rows).toEqual([{
      status: 'draft',
      title: '尚未發布的測試簡報',
    }])
  })

  it('handles concurrent identical retries without duplicate rows', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()

    const responses = await Promise.all([
      postEdition(edition),
      postEdition(edition),
    ])

    expect(responses.map(({ response }) => response.status).sort()).toEqual([200, 201])
    const stored = await pool.query(
      'SELECT count(*)::integer AS count FROM briefing_editions WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(stored.rows).toEqual([{ count: 1 }])
  })

  it('handles concurrent conflicting writes without overwriting the winner', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const first = makeEdition({ title: '並行版本一' })
    const second = makeEdition({ title: '並行版本二' })

    const responses = await Promise.all([
      postEdition(first),
      postEdition(second),
    ])

    expect(responses.map(({ response }) => response.status).sort()).toEqual([201, 409])
    const stored = await pool.query(
      `
        SELECT count(*)::integer AS count, min(title) AS title
        FROM briefing_editions
        WHERE edition_date = $1::date
      `,
      [first.date],
    )
    expect(stored.rows[0]?.count).toBe(1)
    expect([first.title, second.title]).toContain(stored.rows[0]?.title)
  })

  it('rejects a cross-date source conflict without partially storing the edition', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const first = makeEdition()
    const second = makeEdition({
      date: '2027-01-02',
      news: makeEdition().news.map((item, index) => ({
        ...item,
        url: `https://example.com/new-news-${index}`,
      })),
    })

    expect((await postEdition(first)).response.status).toBe(201)
    const conflict = await postEdition(second)

    expect(conflict.response.status).toBe(409)
    expect(conflict.body).toEqual({
      error: {
        code: 'BRIEFING_SOURCE_CONFLICT',
        message: 'One or more sources conflict with an existing briefing edition.',
      },
    })

    const stored = await pool.query(`
      SELECT
        (SELECT count(*)::integer FROM briefing_editions
          WHERE edition_date = DATE '2027-01-02') AS editions,
        (SELECT count(*)::integer FROM briefing_source_claims
          WHERE edition_date = DATE '2027-01-02') AS claims
    `)
    expect(stored.rows).toEqual([{ editions: 0, claims: 0 }])
  })

  it('keeps a linked run open after a source conflict rolls back publishing', async () => {
    const first = makeEdition()
    const second = { ...first, date: '2027-01-02' }
    expect((await postEdition(first)).response.status).toBe(201)
    expect((await postRunJson(runCollectionPath, { ...runInput, targetEditionDate: second.date }))
      .response.status).toBe(201)

    const conflict = await postEdition({ edition: second, runId: runInput.runId })
    expect(conflict.response.status).toBe(409)
    expect(conflict.body).toMatchObject({ error: { code: 'BRIEFING_SOURCE_CONFLICT' } })
    expect((await requestJson(`/api/briefings/${second.date}`)).response.status).toBe(404)
    expect((await requestJson(runPath)).body).toMatchObject({
      status: 'running',
      outcome: null,
      finishedAt: null,
    })
  })

  it('normalizes ordinary source URLs conservatively before enforcing uniqueness', async () => {
    const first = makeEdition({
      research: [{
        ...makeEdition().research[0],
        url: 'https://Example.com:443/articles/source/?b=2&utm_source=test&a=1#section',
      }],
    })
    const second = makeEdition({
      date: '2027-01-02',
      news: makeEdition().news.map((item, index) => ({
        ...item,
        url: `https://example.com/ordinary-news-${index}`,
      })),
      research: [{
        ...makeEdition().research[0],
        url: 'https://example.com/articles/source?a=1&b=2',
      }],
    })

    expect((await postEdition(first)).response.status).toBe(201)
    expect((await postEdition(second)).body).toMatchObject({
      error: { code: 'BRIEFING_SOURCE_CONFLICT' },
    })

    const distinctScheme = await postSourceCheck({
      urls: ['http://example.com/articles/source?a=1&b=2'],
    })
    const distinctHost = await postSourceCheck({
      urls: ['https://www.example.com/articles/source?a=1&b=2'],
    })
    expect(distinctScheme.body).toEqual({ used: [false] })
    expect(distinctHost.body).toEqual({ used: [false] })
  })

  it('treats arXiv hosts, abs/pdf paths, and versions as one source', async () => {
    const first = makeEdition({
      research: [{
        ...makeEdition().research[0],
        url: 'https://arxiv.org/abs/2601.12345v1',
      }],
    })
    const second = makeEdition({
      date: '2027-01-02',
      news: makeEdition().news.map((item, index) => ({
        ...item,
        url: `https://example.com/arxiv-news-${index}`,
      })),
      research: [{
        ...makeEdition().research[0],
        url: 'https://export.arxiv.org/pdf/2601.12345v8.pdf?download=1',
      }],
    })

    expect((await postEdition(first)).response.status).toBe(201)
    const conflict = await postEdition(second)
    expect(conflict.response.status).toBe(409)
    expect(conflict.body).toMatchObject({ error: { code: 'BRIEFING_SOURCE_CONFLICT' } })

    const preflight = await postSourceCheck({
      urls: [
        'https://www.arxiv.org/html/2601.12345v3',
        'https://arxiv.org/pdf/2601.12345.pdf',
      ],
    })
    expect(preflight.body).toEqual({ used: [true, true] })
  })

  it('allows only one of two concurrent dates to claim the same sources', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const first = makeEdition({ date: '2027-01-01' })
    const second = makeEdition({ date: '2027-01-02' })

    const responses = await Promise.all([postEdition(first), postEdition(second)])
    expect(responses.map(({ response }) => response.status).sort()).toEqual([201, 409])

    const stored = await pool.query(`
      SELECT
        (SELECT count(*)::integer FROM briefing_editions
          WHERE edition_date IN (DATE '2027-01-01', DATE '2027-01-02')) AS editions,
        (SELECT count(*)::integer FROM briefing_source_claims
          WHERE edition_date IN (DATE '2027-01-01', DATE '2027-01-02')) AS claims
    `)
    expect(stored.rows).toEqual([{ editions: 1, claims: 3 }])
  })

  it('requires a valid bearer token before accepting an edition', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()

    const responses = [
      await postEdition(edition, { token: null }),
      await postEdition(edition, { token: 'incorrect-ingest-token-0123456789' }),
      await requestJson('/api/briefings', {
        body: JSON.stringify(edition),
        headers: {
          Authorization: `Basic ${testIngestToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
      }),
      await requestJson(`/api/briefings?token=${testIngestToken}`, {
        body: JSON.stringify(edition),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    ]

    for (const { body, response } of responses) {
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer')
      expect(body).toEqual({
        error: {
          code: 'UNAUTHORIZED',
          message: 'A valid bearer token is required.',
        },
      })
    }

    const stored = await pool.query(
      'SELECT count(*)::integer AS count FROM briefing_editions WHERE edition_date = $1::date',
      [edition.date],
    )
    expect(stored.rows).toEqual([{ count: 0 }])
  })

  it('checks source usage in request order without exposing stored source data', async () => {
    const urls = [
      'https://export.arxiv.org/pdf/2501.12948v9.pdf?download=1',
      'https://devblogs.microsoft.com:443/typescript/typescript-native-port/?utm_source=test#top',
      'https://example.com/not-used',
      'http://devblogs.microsoft.com/typescript/typescript-native-port/',
      'https://www.openai.com/index/new-tools-for-building-agents/',
    ]

    const { body, response } = await postSourceCheck({ urls })

    expect(response.status).toBe(200)
    expect(body).toEqual({ used: [true, true, false, false, false] })
    expect(JSON.stringify(body)).not.toContain('arxiv')
    expect(JSON.stringify(body)).not.toContain('2026-')
  })

  it('requires authentication and a strict source-check payload', async () => {
    for (const options of [
      { token: null },
      { token: 'incorrect-ingest-token-0123456789' },
    ] as const) {
      const { body, response } = await postSourceCheck({
        urls: ['https://example.com/source'],
      }, options)
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer')
      expect(body).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
    }

    const invalidPayloads: unknown[] = [
      {},
      { urls: [] },
      { urls: Array.from({ length: 41 }, (_, index) => `https://example.com/${index}`) },
      { urls: 'https://example.com/source' },
      { urls: ['ftp://example.com/source'] },
      { urls: ['https://example.com/source', 'https://example.com/source'] },
      { urls: ['https://example.com/source'], extra: true },
    ]

    for (const payload of invalidPayloads) {
      const { body, response } = await postSourceCheck(payload)
      expect(response.status).toBe(422)
      expect(body).toEqual({
        error: {
          code: 'INVALID_BRIEFING_SOURCES',
          message: 'The briefing source check does not match the API contract.',
        },
      })
    }
  })

  it('rejects invalid briefing payloads without writing any data', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const edition = makeEdition()
    const tooManyResearchItems = Array.from({ length: 11 }, (_, index) => ({
      ...edition.research[0],
      id: index === 0 ? 'test-research' : `test-research-${index}`,
    }))
    const invalidPayloads: unknown[] = [
      makeEdition({ date: '2027-02-30' }),
      {
        ...edition,
        highlights: [
          { ...edition.highlights[0], id: 'missing-research' },
          edition.highlights[1],
          edition.highlights[2],
        ],
      },
      { ...edition, research: tooManyResearchItems },
      { ...edition, news: [edition.news[0], edition.news[0], edition.news[1]] },
      { ...edition, research: [{ ...edition.research[0], internalNotes: 'private' }] },
      { ...edition, title: '   ' },
      {
        ...edition,
        news: [{ ...edition.news[0], url: 'javascript:alert(1)' }, edition.news[1]],
      },
      { ...edition, research: [{ ...edition.research[0], category: 'invalid' }] },
      {
        ...edition,
        highlights: [edition.highlights[0], edition.highlights[0], edition.highlights[2]],
      },
      { ...edition, status: 'draft' },
    ]

    for (const payload of invalidPayloads) {
      const { body, response } = await postEdition(payload)
      expect(response.status).toBe(422)
      expect(body).toEqual({
        error: {
          code: 'INVALID_BRIEFING',
          message: 'The briefing edition does not match the API contract.',
        },
      })
    }

    const stored = await pool.query(
      `
        SELECT count(*)::integer AS count
        FROM briefing_editions
        WHERE edition_date >= DATE '2027-01-01'
      `,
    )
    expect(stored.rows).toEqual([{ count: 0 }])
  })

  it('rejects malformed JSON, unsupported media types, and oversized bodies', async () => {
    if (!pool) throw new Error('Test database is not running.')

    const malformed = await postEdition('{')
    expect(malformed.response.status).toBe(400)
    expect(malformed.body).toMatchObject({ error: { code: 'INVALID_JSON' } })

    const serializedEdition = Buffer.from(JSON.stringify(makeEdition()))
    const serializedTitle = Buffer.from(makeEdition().title)
    const titleOffset = serializedEdition.indexOf(serializedTitle)
    if (titleOffset < 0) throw new Error('Test title was not found in the serialized edition.')

    const invalidUtf8 = await postChunkedJson([
      serializedEdition.subarray(0, titleOffset),
      Buffer.from([0xc3, 0x28]),
      serializedEdition.subarray(titleOffset + serializedTitle.byteLength),
    ])
    expect(invalidUtf8.statusCode).toBe(400)
    expect(invalidUtf8.body).toMatchObject({ error: { code: 'INVALID_JSON' } })

    const unsupported = await postEdition(makeEdition(), { contentType: 'text/plain' })
    expect(unsupported.response.status).toBe(415)
    expect(unsupported.body).toMatchObject({ error: { code: 'UNSUPPORTED_MEDIA_TYPE' } })

    const oversized = await postEdition(makeEdition({ intro: 'x'.repeat(1024 * 1024) }))
    expect(oversized.response.status).toBe(413)
    expect(oversized.body).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } })

    const chunkedOversized = await postChunkedJson([
      '{"value":"',
      'x'.repeat(1024 * 1024),
      '"}',
    ], false)
    expect(chunkedOversized.statusCode).toBe(413)
    expect(chunkedOversized.body).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } })

    const stored = await pool.query(
      'SELECT count(*)::integer AS count FROM briefing_editions WHERE edition_date = $1::date',
      [makeEdition().date],
    )
    expect(stored.rows).toEqual([{ count: 0 }])
    expect((await requestJson('/api/health')).response.status).toBe(200)
  })

  it('advertises the allowed method for briefing routes', async () => {
    const collection = await requestJson('/api/briefings', { method: 'PUT' })
    expect(collection.response.status).toBe(405)
    expect(collection.response.headers.get('allow')).toBe('GET, POST')
    expect(collection.body).toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } })

    const latest = await requestJson('/api/briefings/latest', { method: 'POST' })
    expect(latest.response.status).toBe(405)
    expect(latest.response.headers.get('allow')).toBe('GET')
    expect(latest.body).toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } })

    const dated = await requestJson('/api/briefings/2026-11-26', { method: 'POST' })
    expect(dated.response.status).toBe(405)
    expect(dated.response.headers.get('allow')).toBe('GET')

    const sourceCheck = await requestJson('/api/briefing-sources/check', { method: 'GET' })
    expect(sourceCheck.response.status).toBe(405)
    expect(sourceCheck.response.headers.get('allow')).toBe('POST')

    const preferences = await requestJson('/api/briefing-preferences', { method: 'POST' })
    expect(preferences.response.status).toBe(405)
    expect(preferences.response.headers.get('allow')).toBe('GET, PUT')

    for (const [path, allow] of [
      [runCollectionPath, 'GET, POST, DELETE'],
      [runPath, 'GET'],
      [stageRunPath, 'POST'],
      [completeRunPath, 'POST'],
    ]) {
      const run = await requestJson(path, { method: 'PUT' })
      expect(run.response.status).toBe(405)
      expect(run.response.headers.get('allow')).toBe(allow)
    }
  })

  it('lists every published edition newest first and excludes drafts', async () => {
    const { body, response } = await requestJson('/api/briefings')
    const editions = body as Edition[]

    expect(response.status).toBe(200)
    expect(editions.map(({ date }) => date)).toEqual(['2026-11-26', '2026-11-19'])
    expect(editions.map(({ title }) => title)).not.toContain('尚未發布的測試簡報')
    expect(editions[0]).toMatchObject({
      date: '2026-11-26',
      research: [{ id: 'deepseek-r1' }],
    })
  })

  it('returns a published edition by date without exposing drafts', async () => {
    const published = await requestJson('/api/briefings/2026-11-19')
    expect(published.response.status).toBe(200)
    expect(published.body).toMatchObject({
      date: '2026-11-19',
      title: '較早的測試簡報',
    })

    const draft = await requestJson('/api/briefings/2026-12-03')
    const unknown = await requestJson('/api/briefings/2020-01-01')
    expect(draft.response.status).toBe(404)
    expect(unknown.response.status).toBe(404)
    expect(draft.body).toEqual(unknown.body)
  })

  it('rejects malformed or impossible edition dates before querying PostgreSQL', async () => {
    for (const date of ['not-a-date', '2026-02-30']) {
      const { body, response } = await requestJson(`/api/briefings/${date}`)
      expect(response.status).toBe(400)
      expect(body).toMatchObject({ error: { code: 'INVALID_BRIEFING_DATE' } })
    }
  })

  it('returns the newest published edition and ignores a newer draft', async () => {
    const { body, response } = await requestJson('/api/briefings/latest')

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      date: '2026-11-26',
      title: '推理模型落地，開發工具轉向原生效能',
      highlights: [
        { id: 'deepseek-r1', kind: 'research' },
        { id: 'typescript-native', kind: 'news' },
        { id: 'openai-responses', kind: 'news' },
      ],
      research: [{ id: 'deepseek-r1', publishedOn: '2025-01-22' }],
      news: [
        { id: 'typescript-native', publishedOn: '2025-03-11' },
        { id: 'openai-responses', publishedOn: '2025-03-11' },
      ],
    })
    expect(Object.keys(body as Record<string, unknown>).sort()).toEqual([
      'date', 'highlights', 'intro', 'news', 'research', 'title',
    ])
  })

  it('returns a clear 404 for an empty table or draft-only data', async () => {
    if (!pool) throw new Error('Test database is not running.')
    await pool.query('DELETE FROM briefing_source_claims')
    await pool.query("DELETE FROM briefing_editions WHERE status = 'published'")

    const draftOnly = await requestJson('/api/briefings/latest')
    expect(draftOnly.response.status).toBe(404)
    expect(draftOnly.body).toEqual({
      error: {
        code: 'BRIEFING_NOT_FOUND',
        message: 'No published briefing edition was found.',
      },
    })

    const draftOnlyList = await requestJson('/api/briefings')
    expect(draftOnlyList.response.status).toBe(200)
    expect(draftOnlyList.body).toEqual([])

    await pool.query('TRUNCATE TABLE research_reading_state, research_qa_sessions, research_annotations, briefing_source_claims, briefing_editions, briefing_runs')
    const empty = await requestJson('/api/briefings/latest')
    expect(empty.response.status).toBe(404)

    const health = await requestJson('/api/health')
    expect(health.response.status).toBe(200)
  })

  it('applies migrations once and records their checksum', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await expect(runMigrations(pool)).resolves.toEqual([])
    const result = await pool.query('SELECT version, name, checksum FROM schema_migrations')

    expect(result.rows).toHaveLength(12)
    expect(result.rows).toEqual([
      expect.objectContaining({
        version: '001',
        name: '001_create_briefing_editions.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '002',
        name: '002_add_briefing_source_claims.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '003',
        name: '003_add_local_briefing_preferences.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '004',
        name: '004_add_briefing_publish_limits.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '005',
        name: '005_create_briefing_runs.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '006',
        name: '006_link_briefing_run_publication.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '007',
        name: '007_add_conference_publish_limits.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '008',
        name: '008_remove_article_highlight_minimum.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '009',
        name: '009_add_briefing_run_stage_tracking.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '010',
        name: '010_create_research_annotations.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '011',
        name: '011_create_research_qa.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.objectContaining({
        version: '012',
        name: '012_create_research_reading_state.sql',
        checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ])
  })

  it('stores, reads, validates, and origin-guards research annotations in PostgreSQL', async () => {
    if (!api) throw new Error('API server is not running.')
    const annotationsPath = '/api/briefings/2026-11-26/research/deepseek-r1/annotations'

    const initial = await requestJson(annotationsPath)
    expect(initial.response.status).toBe(200)
    expect(initial.body).toEqual({
      notes: '',
      highlights: [],
      pageNotes: [],
      updatedAt: null,
    })

    const payload = {
      notes: '這篇論文的 RL 訓練配方非常清楚。',
      highlights: [
        {
          id: 'hl-1',
          page: 1,
          color: 'yellow',
          quote: 'DeepSeek-R1-Zero',
          comment: '重點段落',
          rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.03 }],
        },
      ],
      pageNotes: [
        {
          id: 'note-1',
          page: 2,
          x: 0.5,
          y: 0.6,
          text: '對照表格 2 數據',
        },
      ],
    }

    const crossOrigin = await fetch(`${api.baseUrl}${annotationsPath}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify(payload),
    })
    expect(crossOrigin.status).toBe(403)

    const invalid = await requestJson(annotationsPath, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, pageNotes: [{ id: 'n', page: 1, x: 2, y: 0.5, text: 'bad' }] }),
    })
    expect(invalid.response.status).toBe(422)
    expect(invalid.body).toMatchObject({ error: { code: 'INVALID_RESEARCH_ANNOTATIONS' } })

    const saved = await requestJson(annotationsPath, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    expect(saved.response.status).toBe(200)
    expect(saved.body).toEqual({
      ...payload,
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
    })

    const reloaded = await requestJson(annotationsPath)
    expect(reloaded.response.status).toBe(200)
    expect(reloaded.body).toEqual(saved.body)

    const missing = await requestJson('/api/briefings/2026-11-26/research/missing-id/annotations')
    expect(missing.response.status).toBe(404)
  })

  it('proxies allowlisted research PDFs and reports upstream errors cleanly', async () => {
    if (!api) throw new Error('API server is not running.')
    const samplePdf = new Uint8Array(Buffer.from('%PDF-1.4\n%%EOF'))
    const requestedUrls: string[] = []
    currentFetchPdf = (input) => {
      requestedUrls.push(String(input))
      return Promise.resolve(new Response(samplePdf, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      }))
    }

    const ok = await fetch(`${api.baseUrl}/api/briefings/2026-11-26/research/deepseek-r1/pdf`)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('application/pdf')
    expect(Buffer.from(await ok.arrayBuffer()).equals(Buffer.from(samplePdf))).toBe(true)
    expect(requestedUrls).toEqual(['https://arxiv.org/pdf/2501.12948.pdf'])

    // Unsupported domain on a newly published edition returns 422 without hitting fetchPdf.
    const unsupportedEdition = makeEdition({
      date: '2027-04-01',
      research: [{
        ...makeEdition().research[0],
        id: 'paywalled-paper',
        url: 'https://dl.acm.org/doi/10.1145/1234567.1234568',
      }],
      highlights: [{
        kind: 'research',
        id: 'paywalled-paper',
        title: '測試',
        summary: '摘要',
      }],
    })
    expect((await postEdition(unsupportedEdition)).response.status).toBe(201)
    const unsupported = await requestJson('/api/briefings/2027-04-01/research/paywalled-paper/pdf')
    expect(unsupported.response.status).toBe(422)
    expect(unsupported.body).toMatchObject({ error: { code: 'PDF_SOURCE_UNSUPPORTED' } })

    const missing = await requestJson('/api/briefings/2026-11-26/research/unknown-id/pdf')
    expect(missing.response.status).toBe(404)
  })

  it('translates highlighted research quotes with paper context and origin protection', async () => {
    if (!api) throw new Error('API server is not running.')
    const translatePath = '/api/briefings/2026-11-26/research/deepseek-r1/translate'
    const captured: Array<{ originalTitle: string; quote: string; contextBefore?: string }> = []

    currentTranslateQuote = async (item, input) => {
      captured.push({
        originalTitle: item.originalTitle,
        quote: input.quote,
        contextBefore: input.contextBefore,
      })
      return {
        kind: 'ok',
        translation: {
          targetLanguage: 'zh-TW',
          translatedText: '純強化學習就能促使模型自發形成推理行為。',
          phrases: [
            {
              phrase: 'gives rise to',
              meaning: '促使、引發',
              note: '在論文語境中表達因果衍生關係。',
            },
          ],
          translatedAt: '2026-12-08T10:00:00.000Z',
        },
      }
    }

    const crossOrigin = await fetch(`${api.baseUrl}${translatePath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ quote: 'Pure RL gives rise to reasoning.' }),
    })
    expect(crossOrigin.status).toBe(403)

    const invalid = await requestJson(translatePath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quote: '   ' }),
    })
    expect(invalid.response.status).toBe(422)
    expect(invalid.body).toMatchObject({ error: { code: 'INVALID_TRANSLATION_REQUEST' } })

    const translated = await requestJson(translatePath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quote: 'Pure RL gives rise to reasoning.',
        contextBefore: 'We evaluate reinforcement learning without SFT.',
        targetLanguage: 'zh-TW',
      }),
    })
    expect(translated.response.status).toBe(200)
    expect(translated.body).toEqual({
      targetLanguage: 'zh-TW',
      translatedText: '純強化學習就能促使模型自發形成推理行為。',
      phrases: [
        {
          phrase: 'gives rise to',
          meaning: '促使、引發',
          note: '在論文語境中表達因果衍生關係。',
        },
      ],
      translatedAt: '2026-12-08T10:00:00.000Z',
    })
    expect(captured).toEqual([
      {
        originalTitle: 'DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning',
        quote: 'Pure RL gives rise to reasoning.',
        contextBefore: 'We evaluate reinforcement learning without SFT.',
      },
    ])

    // Verify translation can be persisted inside research_annotations via PUT/GET.
    const annotationsPath = '/api/briefings/2026-11-26/research/deepseek-r1/annotations'
    const saved = await requestJson(annotationsPath, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        notes: '',
        highlights: [
          {
            id: 'hl-translated',
            page: 1,
            color: 'yellow',
            quote: 'Pure RL gives rise to reasoning.',
            comment: '',
            rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.03 }],
            translation: translated.body,
          },
        ],
        pageNotes: [],
      }),
    })
    expect(saved.response.status).toBe(200)
    const reloaded = await requestJson(annotationsPath)
    expect(reloaded.response.status).toBe(200)
    expect(reloaded.body).toMatchObject({
      highlights: [
        expect.objectContaining({
          id: 'hl-translated',
          translation: translated.body,
        }),
      ],
    })
  })

  it('synthesizes research highlight speech audio with local origin protection', async () => {
    if (!api) throw new Error('API server is not running.')
    const speechPath = '/api/briefings/2026-11-26/research/deepseek-r1/speech'
    const wavBytes = new Uint8Array(64)
    wavBytes.set(Buffer.from('RIFF'), 0)
    wavBytes.set(Buffer.from('WAVE'), 8)

    const capturedTexts: string[] = []
    currentSynthesizeSpeech = async (input) => {
      capturedTexts.push(input.text)
      return { kind: 'ok', audio: wavBytes, contentType: 'audio/wav' }
    }

    const crossOrigin = await fetch(`${api.baseUrl}${speechPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ text: 'Pure RL gives rise to reasoning.' }),
    })
    expect(crossOrigin.status).toBe(403)

    const invalid = await requestJson(speechPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    })
    expect(invalid.response.status).toBe(422)
    expect(invalid.body).toMatchObject({ error: { code: 'INVALID_SPEECH_REQUEST' } })

    const ok = await fetch(`${api.baseUrl}${speechPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Pure RL gives rise to reasoning.' }),
    })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('audio/wav')
    expect(Buffer.from(await ok.arrayBuffer()).equals(Buffer.from(wavBytes))).toBe(true)
    expect(capturedTexts).toEqual(['Pure RL gives rise to reasoning.'])

    const missing = await requestJson('/api/briefings/2026-11-26/research/missing-id/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Pure RL gives rise to reasoning.' }),
    })
    expect(missing.response.status).toBe(404)

    currentSynthesizeSpeech = async () => ({
      kind: 'unavailable',
      reason: 'kokoro-js missing',
    })
    const unavailable = await requestJson(speechPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Pure RL gives rise to reasoning.' }),
    })
    expect(unavailable.response.status).toBe(503)
    expect(unavailable.body).toMatchObject({ error: { code: 'SPEECH_UNAVAILABLE' } })

    currentSynthesizeSpeech = async () => ({
      kind: 'failed',
      reason: 'inference error',
    })
    const failed = await requestJson(speechPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Pure RL gives rise to reasoning.' }),
    })
    expect(failed.response.status).toBe(502)
    expect(failed.body).toMatchObject({ error: { code: 'SPEECH_FAILED' } })
  })

  it('persists multi-turn research Q&A sessions, supports model and effort levels, and resets cleanly', async () => {
    if (!api) throw new Error('API server is not running.')
    const modelsRes = await requestJson('/api/research-qa/models')
    expect(modelsRes.response.status).toBe(200)
    expect(modelsRes.body).toMatchObject({
      defaultModelId: 'gemini-4-neon',
      defaultModelLabel: 'Gemini 4 Neon',
      models: expect.arrayContaining([
        expect.objectContaining({ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }),
      ]),
    })

    const qaPath = '/api/briefings/2026-11-26/research/deepseek-r1/qa'
    const calls: Array<{ question: string; effort: string; model?: string; conversationId?: string | null; hasDoc: boolean }> = []

    currentAnswerQuestion = async (_item, input) => {
      calls.push({
        question: input.question,
        effort: input.effort,
        model: input.model,
        conversationId: input.conversationId,
        hasDoc: Boolean(input.documentText),
      })
      return {
        kind: 'ok',
        conversationId: input.conversationId ?? 'agy-conv-001',
        model: input.model === 'gemini-4-hydrogen' ? 'Gemini 4 Hydrogen' : 'Gemini 4 Neon',
        answer: input.conversationId ? '追問回答 [1]。' : '首次回答 [1]。',
        citations: [
          {
            index: 1,
            page: 1,
            lineStart: 1,
            lineEnd: 2,
            quote: 'Pure RL induces reasoning.',
            explanation: '原文第 1 頁第 1–2 行說明純強化學習引發推理。',
          },
        ],
      }
    }

    const empty = await requestJson(qaPath)
    expect(empty.response.status).toBe(200)
    expect(empty.body).toEqual({
      conversationId: null,
      indexedPages: 0,
      indexedLines: 0,
      skippedReferences: false,
      messages: [],
      updatedAt: null,
    })

    const crossOrigin = await fetch(`${api.baseUrl}${qaPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ question: 'Hi', documentText: '[P1-L1] Test' }),
    })
    expect(crossOrigin.status).toBe(403)

    const missingDoc = await requestJson(qaPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '這篇做什麼？', effort: 'low' }),
    })
    expect(missingDoc.response.status).toBe(422)
    expect(missingDoc.body).toMatchObject({ error: { code: 'QA_DOCUMENT_REQUIRED' } })

    const turn1 = await requestJson(qaPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '這篇核心貢獻是什麼？',
        effort: 'medium',
        model: 'gemini-4-hydrogen',
        documentText: '[P1-L1] Pure RL induces reasoning.',
        indexedPages: 1,
        indexedLines: 1,
        skippedReferences: true,
      }),
    })
    expect(turn1.response.status).toBe(200)
    expect(turn1.body).toMatchObject({
      conversationId: 'agy-conv-001',
      indexedPages: 1,
      indexedLines: 1,
      skippedReferences: true,
      messages: [
        expect.objectContaining({
          question: '這篇核心貢獻是什麼？',
          answer: '首次回答 [1]。',
          effort: 'medium',
          model: 'Gemini 4 Hydrogen',
        }),
      ],
    })

    // Follow-up does not need documentText and reuses agy-conv-001 with new effort.
    const turn2 = await requestJson(qaPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '再補充細節',
        effort: 'high',
      }),
    })
    expect(turn2.response.status).toBe(200)
    expect(calls).toEqual([
      { question: '這篇核心貢獻是什麼？', effort: 'medium', model: 'gemini-4-hydrogen', conversationId: null, hasDoc: true },
      { question: '再補充細節', effort: 'high', model: undefined, conversationId: 'agy-conv-001', hasDoc: false },
    ])

    // Delete a single Q&A turn while keeping the remaining turn and conversationId.
    const storedBeforeDelete = turn2.body as { messages: Array<{ id: string; question: string }> }
    const firstTurnId = storedBeforeDelete.messages[0]?.id
    expect(firstTurnId).toBeTruthy()
    const crossOriginDelete = await fetch(`${api.baseUrl}${qaPath}/${firstTurnId}`, {
      method: 'DELETE',
      headers: { Origin: 'https://evil.example' },
    })
    expect(crossOriginDelete.status).toBe(403)

    const deletedOne = await requestJson(`${qaPath}/${firstTurnId}`, { method: 'DELETE' })
    expect(deletedOne.response.status).toBe(200)
    expect(deletedOne.body).toMatchObject({
      conversationId: 'agy-conv-001',
      messages: [expect.objectContaining({ question: '再補充細節' })],
    })

    const reset = await fetch(`${api.baseUrl}${qaPath}`, { method: 'DELETE' })
    expect(reset.status).toBe(204)

    const afterReset = await requestJson(qaPath)
    expect(afterReset.body).toMatchObject({ conversationId: null, messages: [] })
  })

  it('tracks opened papers, toggles star favorites, and aggregates /api/reading-list with annotation & QA counts', async () => {
    if (!api) throw new Error('API server is not running.')
    const basePath = '/api/briefings/2026-11-26/research/deepseek-r1'

    const initialList = await requestJson('/api/reading-list')
    expect(initialList.response.status).toBe(200)
    expect(initialList.body).toEqual({ favorites: [], recent: [] })

    const initialState = await requestJson(`${basePath}/reading-state`)
    expect(initialState.response.status).toBe(200)
    expect(initialState.body).toEqual({ isFavorite: false, favoritedAt: null, lastOpenedAt: null })

    // Cross-origin writes are rejected with 403.
    const crossOriginFav = await fetch(`${api.baseUrl}${basePath}/favorite`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ isFavorite: true }),
    })
    expect(crossOriginFav.status).toBe(403)

    const invalidFav = await requestJson(`${basePath}/favorite`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: 'yes' }),
    })
    expect(invalidFav.response.status).toBe(422)

    currentNow = () => new Date('2026-12-11T04:00:00.000Z')
    const opened = await requestJson(`${basePath}/opened`, { method: 'POST' })
    expect(opened.response.status).toBe(200)
    expect(opened.body).toEqual({
      isFavorite: false,
      favoritedAt: null,
      lastOpenedAt: '2026-12-11T04:00:00.000Z',
    })

    // Save 1 highlight + reading notes so stats reflect in /api/reading-list.
    const savedAnnotations = await requestJson(`${basePath}/annotations`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        notes: '重要實驗筆記',
        highlights: [
          {
            id: 'hl-reading-1',
            page: 1,
            color: 'yellow',
            quote: 'DeepSeek-R1-Zero',
            comment: '',
            rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.02 }],
          },
        ],
        pageNotes: [],
      }),
    })
    expect(savedAnnotations.response.status).toBe(200)

    currentNow = () => new Date('2026-12-11T04:05:00.000Z')
    const favorited = await requestJson(`${basePath}/favorite`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: true }),
    })
    expect(favorited.response.status).toBe(200)
    expect(favorited.body).toEqual({
      isFavorite: true,
      favoritedAt: '2026-12-11T04:05:00.000Z',
      lastOpenedAt: '2026-12-11T04:00:00.000Z',
    })

    const list = await requestJson('/api/reading-list')
    expect(list.response.status).toBe(200)
    expect(list.body).toMatchObject({
      favorites: [
        expect.objectContaining({
          editionDate: '2026-11-26',
          researchId: 'deepseek-r1',
          isFavorite: true,
          favoritedAt: '2026-12-11T04:05:00.000Z',
          hasNotes: true,
          highlightCount: 1,
          pageNoteCount: 0,
          qaCount: 0,
        }),
      ],
      recent: [
        expect.objectContaining({
          editionDate: '2026-11-26',
          researchId: 'deepseek-r1',
          isFavorite: true,
          highlightCount: 1,
        }),
      ],
    })

    // Unfavoriting removes it from favorites while keeping it in recent history.
    const unfavorited = await requestJson(`${basePath}/favorite`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: false }),
    })
    expect(unfavorited.response.status).toBe(200)
    expect(unfavorited.body).toEqual({
      isFavorite: false,
      favoritedAt: null,
      lastOpenedAt: '2026-12-11T04:00:00.000Z',
    })

    const afterUnfavorite = await requestJson('/api/reading-list')
    expect(afterUnfavorite.body).toMatchObject({
      favorites: [],
      recent: [expect.objectContaining({ researchId: 'deepseek-r1', isFavorite: false })],
    })
  })

  it('rejects migration history that is missing from the checkout', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await pool.query(`
      INSERT INTO schema_migrations (version, name, checksum)
      VALUES ('999', '999_missing.sql', repeat('0', 64))
    `)

    try {
      await expect(runMigrations(pool)).rejects.toThrow(
        'Applied migration 999 has no matching file.',
      )
    } finally {
      await pool.query("DELETE FROM schema_migrations WHERE version = '999'")
    }
  })

  it('rolls back source-claim migration when published history already has duplicates', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const client = await pool.connect()
    const schema = 'duplicate_source_migration_test'
    const firstMigration = await readFile(
      new URL('../database/migrations/001_create_briefing_editions.sql', import.meta.url),
      'utf8',
    )
    const secondMigration = await readFile(
      new URL('../database/migrations/002_add_briefing_source_claims.sql', import.meta.url),
      'utf8',
    )

    try {
      await client.query(`CREATE SCHEMA ${schema}`)
      await client.query(`SET search_path TO ${schema}, pg_catalog`)
      await client.query(firstMigration)
      await client.query(`
        INSERT INTO briefing_editions (
          edition_date, status, title, intro, highlights, research, news
        ) VALUES
          (
            DATE '2027-01-01', 'published', 'First', 'First',
            '[
              {"kind":"research","id":"first","title":"First","summary":"First"},
              {"kind":"news","id":"first-news","title":"First news","summary":"First"},
              {"kind":"news","id":"first-more","title":"First more","summary":"First"}
            ]',
            '[{"id":"first","url":"https://example.com/shared"}]',
            '[]'
          ),
          (
            DATE '2027-01-02', 'published', 'Second', 'Second',
            '[
              {"kind":"research","id":"second","title":"Second","summary":"Second"},
              {"kind":"news","id":"second-news","title":"Second news","summary":"Second"},
              {"kind":"news","id":"second-more","title":"Second more","summary":"Second"}
            ]',
            '[{"id":"second","url":"https://example.com/shared"}]',
            '[]'
          )
      `)

      await client.query('BEGIN')
      await expect(client.query(secondMigration)).rejects.toMatchObject({ code: '23505' })
      await client.query('ROLLBACK')

      const result = await client.query(
        `SELECT to_regclass('${schema}.briefing_source_claims') AS claims_table`,
      )
      expect(result.rows).toEqual([{ claims_table: null }])
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      await client.query('RESET search_path').catch(() => undefined)
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined)
      client.release()
    }
  })

  it('adds local preferences and publish limits without changing existing data', async () => {
    if (!pool) throw new Error('Test database is not running.')
    const client = await pool.connect()
    const schema = 'existing_data_preferences_migration_test'
    const firstMigration = await readFile(
      new URL('../database/migrations/001_create_briefing_editions.sql', import.meta.url),
      'utf8',
    )
    const secondMigration = await readFile(
      new URL('../database/migrations/002_add_briefing_source_claims.sql', import.meta.url),
      'utf8',
    )
    const thirdMigration = await readFile(
      new URL('../database/migrations/003_add_local_briefing_preferences.sql', import.meta.url),
      'utf8',
    )
    const fourthMigration = await readFile(
      new URL('../database/migrations/004_add_briefing_publish_limits.sql', import.meta.url),
      'utf8',
    )
    const conferenceMigration = await readFile(
      new URL('../database/migrations/007_add_conference_publish_limits.sql', import.meta.url),
      'utf8',
    )

    try {
      await client.query(`CREATE SCHEMA ${schema}`)
      await client.query(`SET search_path TO ${schema}, pg_catalog`)
      await client.query(firstMigration)
      await client.query(`
        INSERT INTO briefing_editions (
          edition_date, status, title, intro, highlights, research, news
        ) VALUES (
          DATE '2027-01-01',
          'published',
          'Existing edition',
          'Existing intro',
          '[
            {"kind":"research","id":"existing-research","title":"Research","summary":"One"},
            {"kind":"news","id":"existing-news","title":"News","summary":"Two"},
            {"kind":"news","id":"existing-more","title":"More","summary":"Three"}
          ]',
          '[{"id":"existing-research","url":"https://example.com/existing"}]',
          '[]'
        )
      `)
      await client.query(secondMigration)

      const editionsBefore = await client.query(`
        SELECT
          to_char(edition_date, 'YYYY-MM-DD') AS edition_date,
          status,
          title,
          intro,
          highlights,
          research,
          news
        FROM briefing_editions
        ORDER BY edition_date
      `)
      const claimsBefore = await client.query(`
        SELECT edition_date, item_kind, item_id, normalized_url, arxiv_id
        FROM briefing_source_claims
        ORDER BY item_kind, item_id
      `)

      await client.query(thirdMigration)
      await client.query(`
        UPDATE briefing_preferences
        SET schedule_timezone = 'Europe/London', expected_run_time = TIME '07:30'
        WHERE singleton_id = 1
      `)
      await client.query(`
        INSERT INTO briefing_preference_keywords (
          singleton_id, position, keyword, normalized_keyword
        ) VALUES (1, 1, 'PostgreSQL', 'postgresql')
      `)
      await client.query(fourthMigration)
      await client.query(conferenceMigration)

      const editionsAfter = await client.query(`
        SELECT
          to_char(edition_date, 'YYYY-MM-DD') AS edition_date,
          status,
          title,
          intro,
          highlights,
          research,
          news
        FROM briefing_editions
        ORDER BY edition_date
      `)
      const claimsAfter = await client.query(`
        SELECT edition_date, item_kind, item_id, normalized_url, arxiv_id
        FROM briefing_source_claims
        ORDER BY item_kind, item_id
      `)
      expect(editionsAfter.rows).toEqual(editionsBefore.rows)
      expect(claimsAfter.rows).toEqual(claimsBefore.rows)
      await expect(client.query(`
        SELECT
          schedule_timezone,
          to_char(expected_run_time, 'HH24:MI') AS expected_run_time,
          research_publish_limit,
          news_publish_limit,
          conference_publish_limits
        FROM briefing_preferences
      `)).resolves.toMatchObject({
        rows: [{
          conference_publish_limits: {},
          expected_run_time: '07:30',
          news_publish_limit: 10,
          research_publish_limit: 10,
          schedule_timezone: 'Europe/London',
        }],
      })
      await expect(client.query(`
        SELECT position, keyword, normalized_keyword
        FROM briefing_preference_keywords
        ORDER BY position
      `)).resolves.toMatchObject({
        rows: [{ keyword: 'PostgreSQL', normalized_keyword: 'postgresql', position: 1 }],
      })
    } finally {
      await client.query('RESET search_path').catch(() => undefined)
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined)
      client.release()
    }
  })

  it('enforces publication status, date range, uniqueness, and highlight shape', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await expect(pool.query(`
      INSERT INTO briefing_editions
      SELECT DATE '2027-01-01', 'archived', title, intro, highlights, research, news
      FROM briefing_editions
      LIMIT 1
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      INSERT INTO briefing_editions
      SELECT DATE '2027-01-02', 'draft', title, intro, '[]'::jsonb, research, news
      FROM briefing_editions
      LIMIT 1
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      INSERT INTO briefing_editions
      SELECT * FROM briefing_editions WHERE edition_date = DATE '2026-11-26'
    `)).rejects.toMatchObject({ code: '23505' })

    await expect(pool.query(`
      INSERT INTO briefing_editions
      SELECT DATE 'infinity', 'published', title, intro, highlights, research, news
      FROM briefing_editions
      LIMIT 1
    `)).rejects.toMatchObject({ code: '23514' })
  })

  it('enforces the singleton, timezone, and keyword preference constraints', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await expect(pool.query(`
      INSERT INTO briefing_preferences (
        singleton_id, schedule_timezone, expected_run_time
      ) VALUES (2, 'Asia/Taipei', TIME '08:00')
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      UPDATE briefing_preferences
      SET schedule_timezone = 'Not/A_Timezone'
      WHERE singleton_id = 1
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      UPDATE briefing_preferences
      SET expected_run_time = TIME '08:00:30'
      WHERE singleton_id = 1
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      UPDATE briefing_preferences
      SET expected_run_time = TIME '24:00'
      WHERE singleton_id = 1
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      UPDATE briefing_preferences
      SET research_publish_limit = 11
      WHERE singleton_id = 1
    `)).rejects.toMatchObject({ code: '23514' })

    await expect(pool.query(`
      UPDATE briefing_preferences
      SET research_publish_limit = 0, news_publish_limit = 0
      WHERE singleton_id = 1
    `)).rejects.toMatchObject({ code: '23514' })

    for (const limits of ['{"ACL":11}', '{"Other":1}', '[]']) {
      await expect(pool.query(`
        UPDATE briefing_preferences
        SET conference_publish_limits = $1::jsonb
        WHERE singleton_id = 1
      `, [limits])).rejects.toMatchObject({ code: '23514' })
    }

    await pool.query(`
      INSERT INTO briefing_preference_keywords (
        singleton_id, position, keyword, normalized_keyword
      ) VALUES (1, 1, 'AI', 'ai')
    `)
    await expect(pool.query(`
      INSERT INTO briefing_preference_keywords (
        singleton_id, position, keyword, normalized_keyword
      ) VALUES (1, 2, 'ai', 'ai')
    `)).rejects.toMatchObject({ code: '23505' })
  })

  it('projects stored JSON onto the public Edition contract', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await pool.query(`
      UPDATE briefing_editions
      SET
        highlights = jsonb_set(highlights, '{0,internalNotes}', '"private"'::jsonb),
        research = jsonb_set(research, '{0,internalNotes}', '"private"'::jsonb)
      WHERE edition_date = DATE '2026-11-26'
    `)

    const { body, response } = await requestJson('/api/briefings/latest')
    const edition = body as {
      highlights: Array<Record<string, unknown>>
      research: Array<Record<string, unknown>>
    }

    expect(response.status).toBe(200)
    expect(edition.highlights[0]).not.toHaveProperty('internalNotes')
    expect(edition.research[0]).not.toHaveProperty('internalNotes')

    const list = await requestJson('/api/briefings')
    const listedEdition = (list.body as Edition[])[0]
    expect(list.response.status).toBe(200)
    expect(listedEdition.highlights[0]).not.toHaveProperty('internalNotes')

    const dated = await requestJson('/api/briefings/2026-11-26')
    const datedEdition = dated.body as Edition
    expect(dated.response.status).toBe(200)
    expect(datedEdition.research[0]).not.toHaveProperty('internalNotes')
  })

  it('does not expose malformed stored content', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await pool.query(`
      INSERT INTO briefing_editions (
        edition_date, status, title, intro, highlights, research, news
      ) VALUES (
        DATE '2027-01-01',
        'published',
        'Invalid fixture',
        'Invalid fixture',
        '[{}, {}, {}]'::jsonb,
        '[]'::jsonb,
        '[]'::jsonb
      )
    `)

    for (const path of [
      '/api/briefings/latest',
      '/api/briefings',
      '/api/briefings/2027-01-01',
    ]) {
      const { body, response } = await requestJson(path)
      expect(response.status).toBe(500)
      expect(body).toEqual({
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected error occurred.',
        },
      })
    }
  })

  it('does not expose stored editions with invalid content relationships', async () => {
    if (!pool) throw new Error('Test database is not running.')

    await pool.query(`
      UPDATE briefing_editions
      SET highlights = jsonb_set(highlights, '{0,id}', '"missing-research"'::jsonb)
      WHERE edition_date = DATE '2026-11-26'
    `)

    for (const path of [
      '/api/briefings/latest',
      '/api/briefings',
      '/api/briefings/2026-11-26',
    ]) {
      const { body, response } = await requestJson(path)
      expect(response.status).toBe(500)
      expect(body).toMatchObject({ error: { code: 'INTERNAL_SERVER_ERROR' } })
    }
  })

  it('returns sanitized 503 errors when the database is unavailable', async () => {
    const sensitiveMessage = 'postgresql://user:secret@example.test/database'
    let queryCount = 0
    const failingDatabase: Database = {
      query: () => {
        queryCount += 1
        return Promise.reject(new Error(sensitiveMessage))
      },
      transaction: () => {
        queryCount += 1
        return Promise.reject(new Error(sensitiveMessage))
      },
    }
    const unavailableApi = await startServer(failingDatabase)

    try {
      const unauthorized = await fetch(`${unavailableApi.baseUrl}/api/briefings`, {
        body: JSON.stringify(makeEdition()),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      expect(unauthorized.status).toBe(401)
      expect(queryCount).toBe(0)

      const unauthorizedSourceCheck = await fetch(
        `${unavailableApi.baseUrl}/api/briefing-sources/check`,
        {
          body: JSON.stringify({ urls: ['https://example.com/source'] }),
          headers: { 'Content-Type': 'application/json' },
          method: 'POST',
        },
      )
      expect(unauthorizedSourceCheck.status).toBe(401)
      expect(queryCount).toBe(0)

      const invalidDate = await fetch(`${unavailableApi.baseUrl}/api/briefings/2026-02-30`)
      expect(invalidDate.status).toBe(400)
      expect(queryCount).toBe(0)

      const publishResponse = await fetch(`${unavailableApi.baseUrl}/api/briefings`, {
        body: JSON.stringify(makeEdition()),
        headers: {
          Authorization: `Bearer ${testIngestToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
      })
      const publishBody = await publishResponse.text()
      expect(publishResponse.status).toBe(503)
      expect(publishBody).toContain('DATABASE_UNAVAILABLE')
      expect(publishBody).not.toContain(sensitiveMessage)
      expect(publishBody).not.toContain('secret')
      expect(publishBody).not.toContain(testIngestToken)

      const sourceCheckResponse = await fetch(
        `${unavailableApi.baseUrl}/api/briefing-sources/check`,
        {
          body: JSON.stringify({ urls: ['https://example.com/source'] }),
          headers: {
            Authorization: `Bearer ${testIngestToken}`,
            'Content-Type': 'application/json',
          },
          method: 'POST',
        },
      )
      const sourceCheckBody = await sourceCheckResponse.text()
      expect(sourceCheckResponse.status).toBe(503)
      expect(sourceCheckBody).toContain('DATABASE_UNAVAILABLE')
      expect(sourceCheckBody).not.toContain(sensitiveMessage)
      expect(sourceCheckBody).not.toContain(testIngestToken)

      const savePreferencesResponse = await fetch(
        `${unavailableApi.baseUrl}/api/briefing-preferences`,
        {
          body: JSON.stringify(makePreferences({
            keywords: ['private topic'],
          })),
          headers: { 'Content-Type': 'application/json' },
          method: 'PUT',
        },
      )
      const savePreferencesBody = await savePreferencesResponse.text()
      expect(savePreferencesResponse.status).toBe(503)
      expect(savePreferencesBody).toContain('DATABASE_UNAVAILABLE')
      expect(savePreferencesBody).not.toContain('private topic')
      expect(savePreferencesBody).not.toContain(sensitiveMessage)

      for (const [path, payload] of [
        [runCollectionPath, runInput],
        [stageRunPath, { stage: 'collecting_candidates' }],
        [completeRunPath, { outcome: 'no_keywords' }],
      ] as const) {
        const response = await fetch(`${unavailableApi.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${testIngestToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        })
        const body = await response.text()

        expect(response.status).toBe(503)
        expect(body).toContain('DATABASE_UNAVAILABLE')
        expect(body).not.toContain(sensitiveMessage)
        expect(body).not.toContain(testIngestToken)
      }

      const clearRunsResponse = await fetch(`${unavailableApi.baseUrl}${runCollectionPath}`, {
        method: 'DELETE',
      })
      const clearRunsBody = await clearRunsResponse.text()
      expect(clearRunsResponse.status).toBe(503)
      expect(clearRunsBody).toContain('DATABASE_UNAVAILABLE')
      expect(clearRunsBody).not.toContain(sensitiveMessage)
      expect(clearRunsBody).not.toContain('secret')

      for (const path of [
        '/api/health',
        '/api/briefings/latest',
        '/api/briefings',
        '/api/briefings/2026-11-26',
        '/api/briefing-preferences',
        runCollectionPath,
        runPath,
      ]) {
        const response = await fetch(`${unavailableApi.baseUrl}${path}`)
        const body = await response.text()

        expect(response.status).toBe(503)
        expect(body).toContain('DATABASE_UNAVAILABLE')
        expect(body).not.toContain(sensitiveMessage)
        expect(body).not.toContain('secret')
      }
    } finally {
      await stopServer(unavailableApi.server)
    }
  })

  it('broadcasts SSE updates over GET /api/events when runs start, editions publish, and articles delete', async () => {
    const eventHub = createBriefingEventHub({ heartbeatIntervalMs: 0 })
    const liveApi = await startServer(createDatabase(pool!), { eventHub })
    const controller = new AbortController()

    try {
      const streamResponse = await fetch(`${liveApi.baseUrl}/api/events`, {
        signal: controller.signal,
      })
      expect(streamResponse.status).toBe(200)
      expect(streamResponse.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')

      const reader = streamResponse.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      async function nextSseFrame(): Promise<string> {
        while (!buffer.includes('\n\n')) {
          const { done, value } = await reader.read()
          if (done || !value) break
          buffer += decoder.decode(value, { stream: true })
        }
        const boundary = buffer.indexOf('\n\n')
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        return frame
      }

      const greeting = await nextSseFrame()
      expect(greeting).toContain(': connected')

      const startRunRes = await fetch(`${liveApi.baseUrl}${runCollectionPath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${testIngestToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          runId: '00000000-0000-4000-8000-0000000000e1',
          targetEditionDate: '2027-02-02',
          trigger: 'manual',
        }),
      })
      expect(startRunRes.status).toBe(201)

      const runStartedFrame = await nextSseFrame()
      const runStartedData = runStartedFrame.split('\n').find((line) => line.startsWith('data: '))!
      expect(parseBriefingUpdateEvent(runStartedData.slice('data: '.length))).toEqual({
        id: 1,
        type: 'briefing-run-updated',
        date: '2027-02-02',
      })

      const edition = makeEdition({ date: '2027-02-02' })
      const publishRes = await fetch(`${liveApi.baseUrl}/api/briefings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${testIngestToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          edition,
          runId: '00000000-0000-4000-8000-0000000000e1',
        }),
      })
      expect(publishRes.status).toBe(201)

      const publishedFrame = await nextSseFrame()
      const publishedData = publishedFrame.split('\n').find((line) => line.startsWith('data: '))!
      expect(parseBriefingUpdateEvent(publishedData.slice('data: '.length))).toEqual({
        id: 2,
        type: 'briefing-published',
        date: '2027-02-02',
      })

      const runPublishedFrame = await nextSseFrame()
      const runPublishedData = runPublishedFrame.split('\n').find((line) => line.startsWith('data: '))!
      expect(parseBriefingUpdateEvent(runPublishedData.slice('data: '.length))).toEqual({
        id: 3,
        type: 'briefing-run-updated',
        date: '2027-02-02',
      })

      const deleteRes = await fetch(`${liveApi.baseUrl}/api/briefings/2027-02-02/articles`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'news', id: 'test-news-one' }),
      })
      expect(deleteRes.status).toBe(204)

      const deletedFrame = await nextSseFrame()
      const deletedData = deletedFrame.split('\n').find((line) => line.startsWith('data: '))!
      expect(parseBriefingUpdateEvent(deletedData.slice('data: '.length))).toEqual({
        id: 4,
        type: 'article-deleted',
        date: '2027-02-02',
      })

      controller.abort()
      await reader.cancel().catch(() => undefined)
    } finally {
      eventHub.closeAll()
      await stopServer(liveApi.server)
    }
  })
})
