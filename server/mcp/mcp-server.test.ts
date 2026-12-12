import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { conferenceVenues } from '../../shared/conferences.ts'
import { BriefingApiError } from './briefing-api-client.ts'
import type { BriefingApiClient } from './briefing-api-client.ts'
import { createDailyBriefingMcpServer } from './mcp-server.ts'
import { makeEdition } from './test-fixture.ts'

const closeCallbacks: Array<() => Promise<void>> = []
const preferences = {
  expectedRunTime: '08:00',
  keywords: ['natural language processing', 'software engineering'],
  newsPublishLimit: 5,
  researchPublishLimit: 10,
  scheduleTimezone: 'Asia/Taipei',
}
const runStart = {
  runId: '00000000-0000-4000-8000-00000000000a',
  targetEditionDate: '2026-12-01',
  trigger: 'scheduled',
} as const
const runningRun = {
  ...runStart,
  startedAt: '2026-12-01T00:00:00.000Z',
  stageUpdatedAt: null,
  finishedAt: null,
  outcome: null,
  status: 'running',
  stage: 'starting',
} as const

async function connectClient(apiClient: Partial<BriefingApiClient> = {}): Promise<Client> {
  const server = createDailyBriefingMcpServer({
    checkBriefingSources: vi.fn(),
    checkService: vi.fn(),
    completeBriefingRun: vi.fn(),
    getBriefingPreferences: vi.fn().mockResolvedValue(preferences),
    publishBriefing: vi.fn(),
    startBriefingRun: vi.fn(),
    updateBriefingRunStage: vi.fn(),
    ...apiClient,
  })
  const client = new Client({ name: 'daily-briefing-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

  await server.connect(serverTransport)
  await client.connect(clientTransport)
  closeCallbacks.push(async () => {
    await client.close()
    await server.close()
  })
  return client
}

afterEach(async () => {
  for (const close of closeCallbacks.splice(0).reverse()) await close()
})

describe('Daily Briefing MCP tools', () => {
  it('advertises seven bounded tools with accurate annotations', async () => {
    const client = await connectClient()

    expect(client.getServerVersion()).toEqual({
      name: 'daily-briefing-local',
      version: '0.8.0',
    })
    expect(client.getInstructions()).toContain('never overwrites conflicts')
    expect(client.getInstructions()).toContain('Always use get_briefing_preferences')
    expect(client.getInstructions()).toContain('update_briefing_run_stage')
    expect(client.getInstructions()).toContain('do not search or publish')
    expect(client.getInstructions()).toContain('hard per-edition maxima')
    expect(client.getInstructions()).toContain('researchCandidateLimit')

    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).toEqual([
      'get_briefing_preferences',
      'check_briefing_service',
      'check_briefing_sources',
      'publish_briefing',
      'start_briefing_run',
      'update_briefing_run_stage',
      'complete_briefing_run',
    ])
    expect(tools[0].annotations).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    })
    expect(tools[1].annotations).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    })
    expect(tools[2].annotations).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    })
    expect(tools[3].annotations).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    })
    expect(tools[0].inputSchema).toMatchObject({
      additionalProperties: false,
      type: 'object',
    })
    expect(tools[0].outputSchema).toMatchObject({
      additionalProperties: false,
      properties: {
        expectedRunTime: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        scheduleTimezone: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: [
        'configured',
        'expectedRunTime',
        'keywords',
        'newsCandidateLimit',
        'newsPublishLimit',
        'researchCandidateLimit',
        'researchPublishLimit',
        'scheduleTimezone',
        'status',
      ],
      type: 'object',
    })
    expect(tools[2].inputSchema).toMatchObject({
      additionalProperties: false,
      required: ['urls'],
      type: 'object',
    })
    expect(tools[2].outputSchema).toMatchObject({
      additionalProperties: false,
      required: ['status', 'used'],
      type: 'object',
    })
    expect(tools[3].inputSchema).toMatchObject({
      additionalProperties: false,
      properties: { runId: { type: 'string' } },
      required: ['edition'],
      type: 'object',
    })
    expect(tools[3].outputSchema).toMatchObject({
      additionalProperties: false,
      required: ['date', 'status'],
      type: 'object',
    })
    for (const tool of tools.slice(4)) {
      expect(tool.annotations).toEqual({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      })
      expect(tool.inputSchema).toMatchObject({ additionalProperties: false, type: 'object' })
      expect(tool.outputSchema).toMatchObject({ additionalProperties: false, type: 'object' })
    }
  })

  it('records start, stage updates, and completion and keeps the run ID for identical retries', async () => {
    const collectingRun = {
      ...runningRun,
      stage: 'collecting_candidates',
      stageUpdatedAt: '2026-12-01T00:00:30.000Z',
    } as const
    const completedRun = {
      ...collectingRun,
      finishedAt: '2026-12-01T00:01:00.000Z',
      outcome: 'no_new_content',
      status: 'skipped',
      stage: 'collecting_candidates',
    }
    const startBriefingRun = vi.fn().mockResolvedValue(runningRun)
    const updateBriefingRunStage = vi.fn().mockResolvedValue(collectingRun)
    const completeBriefingRun = vi.fn().mockResolvedValue(completedRun)
    const client = await connectClient({ startBriefingRun, updateBriefingRunStage, completeBriefingRun })

    const started = await client.callTool({ name: 'start_briefing_run', arguments: runStart })
    expect(started.isError).not.toBe(true)
    expect(started.structuredContent).toEqual({ status: 'recorded', run: runningRun })
    expect(startBriefingRun).toHaveBeenCalledExactlyOnceWith(runStart)

    const stageInput = { runId: runStart.runId, stage: 'collecting_candidates' }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const updated = await client.callTool({ name: 'update_briefing_run_stage', arguments: stageInput })
      expect(updated.isError).not.toBe(true)
      expect(updated.structuredContent).toEqual({ status: 'recorded', run: collectingRun })
    }
    expect(updateBriefingRunStage.mock.calls).toEqual([
      [stageInput.runId, stageInput.stage],
      [stageInput.runId, stageInput.stage],
    ])

    const input = { runId: runStart.runId, outcome: 'no_new_content' }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const completed = await client.callTool({ name: 'complete_briefing_run', arguments: input })
      expect(completed.isError).not.toBe(true)
      expect(completed.structuredContent).toEqual({ status: 'recorded', run: completedRun })
    }
    expect(completeBriefingRun.mock.calls).toEqual([
      [input.runId, input.outcome],
      [input.runId, input.outcome],
    ])
  })

  it('rejects invalid run inputs before contacting the local API', async () => {
    const startBriefingRun = vi.fn()
    const updateBriefingRunStage = vi.fn()
    const completeBriefingRun = vi.fn()
    const secret = 'test-ingest-token-0123456789abcdef'
    const client = await connectClient({ startBriefingRun, updateBriefingRunStage, completeBriefingRun })

    for (const request of [
      { name: 'start_briefing_run', arguments: { ...runStart, targetEditionDate: '2026-02-29' } },
      { name: 'start_briefing_run', arguments: { ...runStart, token: secret } },
      { name: 'update_briefing_run_stage', arguments: { runId: runStart.runId, stage: 'starting' } },
      { name: 'update_briefing_run_stage', arguments: { runId: runStart.runId, stage: 'unknown' } },
      { name: 'update_briefing_run_stage', arguments: { runId: secret, stage: 'collecting_candidates' } },
      { name: 'complete_briefing_run', arguments: { runId: runStart.runId, outcome: 'published' } },
      { name: 'complete_briefing_run', arguments: { runId: runStart.runId, outcome: 'unchanged' } },
      { name: 'complete_briefing_run', arguments: { runId: secret, outcome: 'no_keywords' } },
    ]) {
      const result = await client.callTool(request)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).not.toContain(secret)
    }
    expect(startBriefingRun).not.toHaveBeenCalled()
    expect(updateBriefingRunStage).not.toHaveBeenCalled()
    expect(completeBriefingRun).not.toHaveBeenCalled()
  })

  it.each([
    ['conflict', 'conflict'],
    ['missing', 'missing'],
    ['unauthorized', 'configuration_error'],
    ['timeout', 'unavailable'],
  ] as const)('maps a %s run error to a safe %s result', async (code, status) => {
    const completeBriefingRun = vi.fn()
    if (code === 'conflict' || code === 'missing') completeBriefingRun.mockResolvedValue(code)
    else {
      const error = new BriefingApiError(code)
      error.message = 'Bearer test-ingest-token-0123456789abcdef'
      completeBriefingRun.mockRejectedValue(error)
    }
    const client = await connectClient({ completeBriefingRun })
    const result = await client.callTool({
      name: 'complete_briefing_run',
      arguments: { runId: runStart.runId, outcome: 'no_keywords' },
    })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toEqual({ status, run: null })
    expect(JSON.stringify(result)).not.toContain('test-ingest-token')
  })

  it('loads configured local preferences before search', async () => {
    const getBriefingPreferences = vi.fn().mockResolvedValue(preferences)
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      getBriefingPreferences,
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: {},
      name: 'get_briefing_preferences',
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      configured: true,
      ...preferences,
      newsCandidateLimit: 10,
      researchCandidateLimit: 20,
      status: 'ok',
    })
    expect(JSON.stringify(result.content)).toContain('natural language processing')
    expect(getBriefingPreferences).toHaveBeenCalledOnce()
  })

  it('returns an unconfigured success when the local keyword list is empty', async () => {
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      getBriefingPreferences: vi.fn().mockResolvedValue({ ...preferences, keywords: [] }),
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: {},
      name: 'get_briefing_preferences',
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      configured: false,
      ...preferences,
      keywords: [],
      newsCandidateLimit: 10,
      researchCandidateLimit: 20,
      status: 'ok',
    })
  })

  it('derives bounded candidate limits and preserves disabled categories', async () => {
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      getBriefingPreferences: vi.fn().mockResolvedValue({
        ...preferences,
        newsPublishLimit: 0,
        researchPublishLimit: 3,
      }),
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: {},
      name: 'get_briefing_preferences',
    })

    expect(result.structuredContent).toMatchObject({
      newsCandidateLimit: 0,
      newsPublishLimit: 0,
      researchCandidateLimit: 8,
      researchPublishLimit: 3,
    })
  })

  it('reports independent publish and candidate limits for enabled conferences', async () => {
    const client = await connectClient({
      getBriefingPreferences: vi.fn().mockResolvedValue({
        ...preferences,
        conferencePublishLimits: { ACL: 10, AAAI: 3, NeurIPS: 0 },
      }),
    })

    const result = await client.callTool({ arguments: {}, name: 'get_briefing_preferences' })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      ...preferences,
      configured: true,
      conferencePublishLimits: { ACL: 10, AAAI: 3 },
      conferenceCandidateLimits: { ACL: 20, AAAI: 6 },
      newsCandidateLimit: 10,
      researchCandidateLimit: 20,
      status: 'ok',
    })
  })

  it('returns safe unavailable preferences without leaking upstream details', async () => {
    const privateKeyword = 'private-keyword-that-must-not-leak'
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      getBriefingPreferences: vi.fn().mockRejectedValue(new Error(privateKeyword)),
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: {},
      name: 'get_briefing_preferences',
    })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toEqual({
      configured: false,
      expectedRunTime: null,
      keywords: [],
      newsCandidateLimit: null,
      newsPublishLimit: null,
      researchCandidateLimit: null,
      researchPublishLimit: null,
      scheduleTimezone: null,
      status: 'unavailable',
    })
    expect(JSON.stringify(result)).not.toContain(privateKeyword)
  })

  it('checks the service and returns structured availability', async () => {
    const checkService = vi.fn().mockResolvedValue(undefined)
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService,
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: {},
      name: 'check_briefing_service',
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ database: 'ok', ready: true })
    expect(checkService).toHaveBeenCalledOnce()
  })

  it('checks source usage without echoing candidate URLs', async () => {
    const urls = [
      'https://example.com/used?private=value',
      'https://example.com/new',
    ]
    const checkBriefingSources = vi.fn().mockResolvedValue([true, false])
    const client = await connectClient({
      checkBriefingSources,
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: { urls },
      name: 'check_briefing_sources',
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ status: 'ok', used: [true, false] })
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'Checked 2 candidate sources; 1 were already used.\n{"status":"ok","used":[true,false]}',
      },
    ])
    expect(JSON.stringify(result)).not.toContain(urls[0])
    expect(JSON.stringify(result)).not.toContain(urls[1])
    expect(checkBriefingSources).toHaveBeenCalledWith(urls)
  })

  it('rejects invalid source-check inputs before calling the API', async () => {
    const secret = 'test-ingest-token-0123456789abcdef'
    const checkBriefingSources = vi.fn()
    const client = await connectClient({
      checkBriefingSources,
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })
    const requests = [
      { urls: [] },
      { urls: ['ftp://example.com/file'] },
      { urls: ['https://example.com/repeated', 'https://example.com/repeated'] },
      { urls: Array.from({ length: 41 }, (_, index) => `https://example.com/${index}`) },
      { urls: ['https://example.com/source'], token: secret },
    ]

    for (const arguments_ of requests) {
      const result = await client.callTool({
        arguments: arguments_,
        name: 'check_briefing_sources',
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).not.toContain(secret)
    }
    expect(checkBriefingSources).not.toHaveBeenCalled()
  })

  it.each([
    ['unauthorized', 'configuration_error'],
    ['timeout', 'unavailable'],
    ['unavailable', 'unavailable'],
    ['invalid-response', 'unavailable'],
  ] as const)('maps a %s source-check error to a safe %s result', async (code, status) => {
    const url = 'https://example.com/private-source'
    const error = new BriefingApiError(code)
    error.message = `Bearer test-ingest-token-0123456789abcdef ${url}`
    const client = await connectClient({
      checkBriefingSources: vi.fn().mockRejectedValue(error),
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })

    const result = await client.callTool({
      arguments: { urls: [url] },
      name: 'check_briefing_sources',
    })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toEqual({ status, used: [] })
    expect(JSON.stringify(result)).not.toContain('test-ingest-token')
    expect(JSON.stringify(result)).not.toContain(url)
  })

  it('publishes a validated edition and returns only the outcome and date', async () => {
    const edition = makeEdition()
    const publishBriefing = vi.fn().mockResolvedValue('created')
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      publishBriefing,
    })

    const result = await client.callTool({
      arguments: { edition },
      name: 'publish_briefing',
    })

    expect(result.structuredContent).toEqual({ date: edition.date, status: 'created' })
    expect(JSON.stringify(result)).not.toContain(edition.intro)
    expect(publishBriefing).toHaveBeenCalledWith(edition, undefined)
  })

  it('passes an optional existing run ID to the publisher', async () => {
    const edition = makeEdition()
    const publishBriefing = vi.fn().mockResolvedValue('created')
    const client = await connectClient({ publishBriefing })
    const result = await client.callTool({
      name: 'publish_briefing',
      arguments: { edition, runId: runStart.runId },
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ date: edition.date, status: 'created' })
    expect(publishBriefing).toHaveBeenCalledExactlyOnceWith(edition, runStart.runId)
  })

  it('accepts a full edition of 110 research items and 10 news items through the MCP tool', async () => {
    const edition = makeEdition()
    const proceedings = {
      NeurIPS: 'https://proceedings.neurips.cc/paper_files/paper/2026/hash/test-',
      ICML: 'https://proceedings.mlr.press/v301/test-',
      ICLR: 'https://openreview.net/forum?id=test-',
      ACL: 'https://aclanthology.org/2026.acl-long.',
      EMNLP: 'https://aclanthology.org/2026.emnlp-main.',
      NAACL: 'https://aclanthology.org/2026.naacl-long.',
      KDD: 'https://dl.acm.org/doi/10.1145/3000000.300000',
      SIGIR: 'https://dl.acm.org/doi/10.1145/4000000.400000',
      WWW: 'https://dl.acm.org/doi/10.1145/5000000.500000',
      AAAI: 'https://ojs.aaai.org/index.php/AAAI/article/view/3000',
    }
    const researchTemplate = {
      ...edition.research[0],
      codeUrl: 'https://example.org/code',
      problem: '測試研究欲解決的問題說明。',
      method: '測試論文提出的方法與架構說明。',
    }
    edition.research = [
      ...Array.from({ length: 10 }, (_, index) => ({
        ...researchTemplate,
        id: `research-${index + 1}`,
        url: `https://example.org/research-${index + 1}`,
      })),
      ...conferenceVenues.flatMap((venue, venueIndex) => Array.from({ length: 10 }, (_, index) => ({
        ...researchTemplate,
        category: '會議論文' as const,
        conference: {
          venue,
          year: 2026,
          arxivUrl: `https://arxiv.org/abs/2611.${10000 + venueIndex * 10 + index}`,
        },
        id: `${venue}-${index}`,
        url: `${proceedings[venue]}${index}`,
      }))),
    ]
    edition.news = Array.from({ length: 10 }, (_, index) => ({
      ...edition.news[0],
      id: `news-${index + 1}`,
      url: `https://example.org/news-${index + 1}`,
    }))
    const publishBriefing = vi.fn().mockResolvedValue('created')
    const client = await connectClient({ publishBriefing })

    const result = await client.callTool({
      name: 'publish_briefing',
      arguments: { edition, runId: runStart.runId },
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ date: edition.date, status: 'created' })
    expect(publishBriefing).toHaveBeenCalledExactlyOnceWith(edition, runStart.runId)
  })

  it('rejects eleven papers for one conference before calling the local API', async () => {
    const edition = makeEdition()
    edition.research.push(...Array.from({ length: 11 }, (_, index) => ({
      ...edition.research[0],
      category: '會議論文' as const,
      conference: { venue: 'ACL' as const, year: 2026 },
      id: `acl-${index}`,
      url: `https://aclanthology.org/2026.acl-long.${index + 1}/`,
    })))
    const publishBriefing = vi.fn()
    const client = await connectClient({ publishBriefing })

    const result = await client.callTool({ name: 'publish_briefing', arguments: { edition } })

    expect(result.isError).toBe(true)
    expect(publishBriefing).not.toHaveBeenCalled()
  })

  it.each([1, 2])('accepts an edition with %s highlights', async (highlightCount) => {
    const edition = makeEdition()
    const input = { ...edition, highlights: edition.highlights.slice(0, highlightCount) }
    const publishBriefing = vi.fn().mockResolvedValue('created')
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      publishBriefing,
    })

    const result = await client.callTool({
      arguments: { edition: input },
      name: 'publish_briefing',
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ date: edition.date, status: 'created' })
    expect(publishBriefing).toHaveBeenCalledWith(input, undefined)
  })

  it('rejects invalid and malicious inputs before calling the API', async () => {
    const publishBriefing = vi.fn()
    const checkService = vi.fn()
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService,
      publishBriefing,
    })
    const edition = makeEdition()
    const secret = 'test-ingest-token-0123456789abcdef'

    const unknownField = await client.callTool({
      arguments: { edition: { ...edition, status: secret } },
      name: 'publish_briefing',
    })
    const missingReference = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          highlights: [
            { ...edition.highlights[0], id: 'missing' },
            edition.highlights[1],
            edition.highlights[2],
          ],
        },
      },
      name: 'publish_briefing',
    })
    const invalidUrl = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          research: [{ ...edition.research[0], url: 'not a URL' }],
        },
      },
      name: 'publish_briefing',
    })
    const invalidDate = await client.callTool({
      arguments: { edition: { ...edition, date: '2026-02-30' } },
      name: 'publish_briefing',
    })
    const invalidRunId = await client.callTool({
      arguments: { edition, runId: secret },
      name: 'publish_briefing',
    })
    const duplicateId = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          research: [edition.research[0], { ...edition.research[0] }],
        },
      },
      name: 'publish_briefing',
    })
    const tooManyNews = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          news: Array.from({ length: 11 }, (_, index) => ({
            ...edition.news[0],
            id: `news-${index}`,
          })),
        },
      },
      name: 'publish_briefing',
    })
    const invalidCategory = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          news: [{ ...edition.news[0], category: 'Other' }],
        },
      },
      name: 'publish_briefing',
    })
    const noHighlights = await client.callTool({
      arguments: { edition: { ...edition, highlights: [] } },
      name: 'publish_briefing',
    })
    const tooManyHighlights = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          highlights: [...edition.highlights, { ...edition.highlights[0], id: 'extra' }],
        },
      },
      name: 'publish_briefing',
    })
    const blankProblem = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          research: [{ ...edition.research[0], problem: '   ' }],
        },
      },
      name: 'publish_briefing',
    })
    const blankMethod = await client.callTool({
      arguments: {
        edition: {
          ...edition,
          research: [{ ...edition.research[0], method: '' }],
        },
      },
      name: 'publish_briefing',
    })
    const checkUnknownArgument = await client.callTool({
      arguments: { token: secret },
      name: 'check_briefing_service',
    })
    const preferencesUnknownArgument = await client.callTool({
      arguments: { token: secret },
      name: 'get_briefing_preferences',
    })

    for (const result of [
      unknownField,
      missingReference,
      invalidUrl,
      invalidDate,
      invalidRunId,
      duplicateId,
      tooManyNews,
      invalidCategory,
      noHighlights,
      tooManyHighlights,
      blankProblem,
      blankMethod,
      checkUnknownArgument,
      preferencesUnknownArgument,
    ]) {
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).not.toContain(secret)
      expect(JSON.stringify(result)).not.toContain(edition.intro)
    }
    expect(publishBriefing).not.toHaveBeenCalled()
    expect(checkService).not.toHaveBeenCalled()
  })

  it.each([
    'unchanged',
    'conflict',
    'duplicate_source',
  ] as const)('returns %s as a normal structured publish outcome', async (outcome) => {
    const edition = makeEdition()
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      publishBriefing: vi.fn().mockResolvedValue(outcome),
    })

    const result = await client.callTool({
      arguments: { edition },
      name: 'publish_briefing',
    })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ date: edition.date, status: outcome })
  })

  it.each([
    ['invalid-briefing', 'rejected'],
    ['run-not-found', 'run_not_found'],
    ['run-conflict', 'run_conflict'],
    ['unauthorized', 'configuration_error'],
    ['timeout', 'unavailable'],
    ['unavailable', 'unavailable'],
    ['invalid-response', 'unavailable'],
  ] as const)('maps the %s API error to a safe %s result', async (code, status) => {
    const edition = makeEdition()
    const error = new BriefingApiError(code)
    error.message = `Bearer test-ingest-token-0123456789abcdef ${edition.intro}`
    const client = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      publishBriefing: vi.fn().mockRejectedValue(error),
    })

    const result = await client.callTool({
      arguments: { edition },
      name: 'publish_briefing',
    })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toEqual({ date: edition.date, status })
    expect(JSON.stringify(result)).not.toContain('test-ingest-token')
    expect(JSON.stringify(result)).not.toContain(edition.intro)
  })

  it('returns unavailable health without exposing the upstream error', async () => {
    const edition = makeEdition()
    const unavailableClient = await connectClient({
      checkBriefingSources: vi.fn(),
      checkService: vi.fn().mockRejectedValue(new Error('postgresql://user:secret@example/db')),
      publishBriefing: vi.fn(),
    })
    const unavailable = await unavailableClient.callTool({
      arguments: {},
      name: 'check_briefing_service',
    })

    expect(unavailable.isError).toBe(true)
    expect(unavailable.structuredContent).toEqual({ database: 'unavailable', ready: false })
    expect(JSON.stringify(unavailable)).not.toContain('secret')
    expect(JSON.stringify(unavailable)).not.toContain(edition.intro)
  })
})
