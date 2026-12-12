import { request } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BriefingApiClient } from './briefing-api-client.ts'
import { closeMcpHttpServer, createMcpHttpServer } from './http-server.ts'
import { makeEdition } from './test-fixture.ts'

const cleanups: Array<() => Promise<void>> = []
const modernProtocolVersion = '2026-07-28'
const modernEnvelope = {
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'raw-http-test', version: '1.0.0' },
  'io.modelcontextprotocol/protocolVersion': modernProtocolVersion,
}

async function postRpc(baseUrl: string, body: { method: string } & Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/mcp`, {
    body: JSON.stringify(body),
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'Mcp-Method': body.method,
      'Mcp-Protocol-Version': modernProtocolVersion,
    },
    method: 'POST',
  })
  const text = await response.text()
  return {
    body: text === '' ? undefined : JSON.parse(text) as unknown,
    response,
  }
}

async function startServer(apiClient: Partial<BriefingApiClient>, allowedOrigin?: string) {
  const server = createMcpHttpServer({
    allowedOrigin,
    apiClient: {
      checkBriefingSources: vi.fn(),
      checkService: vi.fn(),
      completeBriefingRun: vi.fn(),
      getBriefingPreferences: vi.fn().mockResolvedValue({
        expectedRunTime: '08:00',
        keywords: ['natural language processing'],
        newsPublishLimit: 5,
        researchPublishLimit: 3,
        scheduleTimezone: 'Asia/Taipei',
      }),
      publishBriefing: vi.fn(),
      startBriefingRun: vi.fn(),
      updateBriefingRunStage: vi.fn(),
      ...apiClient,
    },
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  const close = () => closeMcpHttpServer(server)
  cleanups.push(close)
  return { baseUrl: `http://127.0.0.1:${port}`, close, port }
}

async function resolvesWithin<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${milliseconds} ms.`)), milliseconds)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('MCP Streamable HTTP server', () => {
  it('supports MCP 2026 discovery and tool listing', async () => {
    const { baseUrl } = await startServer({
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })

    const discovery = await postRpc(baseUrl, {
      id: 1,
      jsonrpc: '2.0',
      method: 'server/discover',
      params: { _meta: modernEnvelope },
    })
    expect(discovery.response.status, JSON.stringify(discovery.body)).toBe(200)
    expect(discovery.body).toMatchObject({
      id: 1,
      jsonrpc: '2.0',
      result: {
        capabilities: { tools: {} },
        resultType: 'complete',
        supportedVersions: [modernProtocolVersion],
      },
    })

    const tools = await postRpc(baseUrl, {
      id: 2,
      jsonrpc: '2.0',
      method: 'tools/list',
      params: { _meta: modernEnvelope },
    })
    expect(tools.response.status, JSON.stringify(tools.body)).toBe(200)
    expect(tools.body).toMatchObject({
      id: 2,
      jsonrpc: '2.0',
      result: {
        tools: [
          { name: 'get_briefing_preferences' },
          { name: 'check_briefing_service' },
          { name: 'check_briefing_sources' },
          { name: 'publish_briefing' },
          { name: 'start_briefing_run' },
          { name: 'update_briefing_run_stage' },
          { name: 'complete_briefing_run' },
        ],
      },
    })
  })

  it('initializes and calls tools over the real stateless transport', async () => {
    const checkBriefingSources = vi.fn().mockResolvedValue([true, false])
    const publishBriefing = vi.fn()
      .mockResolvedValueOnce('created')
      .mockResolvedValueOnce('conflict')
    const { baseUrl } = await startServer({
      checkBriefingSources,
      checkService: vi.fn(),
      publishBriefing,
    })
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`))
    const client = new Client(
      { name: 'http-test', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } },
    )
    cleanups.push(async () => client.close())

    await client.connect(transport)
    expect(client.getProtocolEra()).toBe('modern')
    expect(client.getDiscoverResult()?.supportedVersions).toContain(modernProtocolVersion)
    expect((await client.listTools()).tools).toHaveLength(7)

    const preferencesResult = await client.callTool({
      arguments: {},
      name: 'get_briefing_preferences',
    })
    expect(preferencesResult.structuredContent).toEqual({
      configured: true,
      expectedRunTime: '08:00',
      keywords: ['natural language processing'],
      newsCandidateLimit: 10,
      newsPublishLimit: 5,
      researchCandidateLimit: 8,
      researchPublishLimit: 3,
      scheduleTimezone: 'Asia/Taipei',
      status: 'ok',
    })
    expect(preferencesResult.isError).not.toBe(true)

    const sources = await client.callTool({
      arguments: {
        urls: ['https://example.com/used', 'https://example.com/new'],
      },
      name: 'check_briefing_sources',
    })
    expect(sources.structuredContent).toEqual({ status: 'ok', used: [true, false] })
    expect(sources.isError).not.toBe(true)

    const edition = makeEdition()
    const result = await client.callTool({
      arguments: { edition },
      name: 'publish_briefing',
    })
    expect(result.structuredContent).toEqual({ date: edition.date, status: 'created' })
    expect(result.isError).not.toBe(true)

    const conflict = await client.callTool({
      arguments: { edition },
      name: 'publish_briefing',
    })
    expect(conflict.structuredContent).toEqual({ date: edition.date, status: 'conflict' })
    expect(conflict.isError).not.toBe(true)
    expect(publishBriefing).toHaveBeenCalledTimes(2)
    expect(publishBriefing).toHaveBeenNthCalledWith(1, edition, undefined)
    expect(publishBriefing).toHaveBeenNthCalledWith(2, edition, undefined)
    expect(checkBriefingSources).toHaveBeenCalledOnce()
  })

  it('keeps the 2025 initialize fallback available', async () => {
    const checkBriefingSources = vi.fn().mockResolvedValue([false])
    const checkService = vi.fn().mockResolvedValue(undefined)
    const { baseUrl } = await startServer({
      checkBriefingSources,
      checkService,
      publishBriefing: vi.fn(),
    })
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`))
    const client = new Client({ name: 'legacy-http-test', version: '1.0.0' })
    cleanups.push(async () => client.close())

    await client.connect(transport)
    expect(client.getProtocolEra()).toBe('legacy')
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
      'get_briefing_preferences',
      'check_briefing_service',
      'check_briefing_sources',
      'publish_briefing',
      'start_briefing_run',
      'update_briefing_run_stage',
      'complete_briefing_run',
    ])

    const preferencesResult = await client.callTool({
      arguments: {},
      name: 'get_briefing_preferences',
    })
    expect(preferencesResult.structuredContent).toEqual({
      configured: true,
      expectedRunTime: '08:00',
      keywords: ['natural language processing'],
      newsCandidateLimit: 10,
      newsPublishLimit: 5,
      researchCandidateLimit: 8,
      researchPublishLimit: 3,
      scheduleTimezone: 'Asia/Taipei',
      status: 'ok',
    })

    const result = await client.callTool({
      arguments: {},
      name: 'check_briefing_service',
    })
    expect(result.structuredContent).toEqual({ database: 'ok', ready: true })
    expect(checkService).toHaveBeenCalledOnce()

    const sources = await client.callTool({
      arguments: { urls: ['https://example.com/new'] },
      name: 'check_briefing_sources',
    })
    expect(sources.structuredContent).toEqual({ status: 'ok', used: [false] })
    expect(checkBriefingSources).toHaveBeenCalledOnce()
  })

  it('closes an active modern subscription without waiting for keep-alive timeout', async () => {
    const { baseUrl, close } = await startServer({
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`))
    const client = new Client(
      { name: 'subscription-http-test', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } },
    )
    cleanups.push(async () => client.close())

    await client.connect(transport)
    const subscription = await client.listen({ toolsListChanged: true })
    expect(subscription.honoredFilter).toEqual({ toolsListChanged: true })

    await resolvesWithin(close(), 1_500)
    expect(await subscription.closed).toBe('graceful')
  })

  it('rejects untrusted Host and Origin headers before protocol handling', async () => {
    const { baseUrl, port } = await startServer({
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })

    const badOrigin = await fetch(`${baseUrl}/mcp`, {
      body: '{}',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://attacker.example',
      },
      method: 'POST',
    })
    expect(badOrigin.status).toBe(403)

    const unconfiguredLoopbackOrigin = await fetch(`${baseUrl}/mcp`, {
      body: '{}',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:6274',
      },
      method: 'POST',
    })
    expect(unconfiguredLoopbackOrigin.status).toBe(403)

    const badHostStatus = await new Promise<number>((resolve, reject) => {
      const outgoing = request({
        headers: {
          'Content-Type': 'application/json',
          Host: 'attacker.example',
        },
        host: '127.0.0.1',
        method: 'POST',
        path: '/mcp',
        port,
      }, (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      })
      outgoing.once('error', reject)
      outgoing.end('{}')
    })
    expect(badHostStatus).toBe(403)
  })

  it('supports local preflight without using a wildcard origin', async () => {
    const { baseUrl } = await startServer({
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    }, 'http://localhost:6274')

    const response = await fetch(`${baseUrl}/mcp`, {
      headers: { Origin: 'http://localhost:6274' },
      method: 'OPTIONS',
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:6274')
    expect(response.headers.get('access-control-allow-origin')).not.toBe('*')
    expect(response.headers.get('access-control-allow-headers')).toContain('Mcp-Method')
    expect(response.headers.get('access-control-allow-headers')).toContain('Mcp-Name')
  })

  it('limits routes, methods, content types, and request body size', async () => {
    const { baseUrl } = await startServer({
      checkService: vi.fn(),
      publishBriefing: vi.fn(),
    })

    expect((await fetch(`${baseUrl}/unknown`)).status).toBe(404)
    const getResponse = await fetch(`${baseUrl}/mcp`)
    expect(getResponse.status).toBe(405)
    expect(getResponse.headers.get('allow')).toBe('POST, OPTIONS')

    const wrongType = await fetch(`${baseUrl}/mcp`, {
      body: '{}',
      headers: { Accept: 'application/json, text/event-stream' },
      method: 'POST',
    })
    expect(wrongType.status).toBe(415)

    const oversized = await fetch(`${baseUrl}/mcp`, {
      body: JSON.stringify({ value: 'x'.repeat(1024 * 1024) }),
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(oversized.status).toBe(413)
  })
})
