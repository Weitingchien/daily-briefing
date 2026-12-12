import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createRequestHandler } from './app.ts'
import {
  createTunnelHealthCheck,
  probeTunnelReadiness,
  readTunnelHealthPort,
} from './tunnel-health.ts'
import type { TunnelHealthStatus } from './tunnel-health.ts'

afterEach(() => vi.unstubAllGlobals())

describe('Secure MCP Tunnel readiness', () => {
  it('uses the default port for a manual tunnel and permits a numeric override', () => {
    expect(readTunnelHealthPort()).toBe(8080)
    expect(readTunnelHealthPort(' 8082 ')).toBe(8082)
    expect(() => readTunnelHealthPort('8082/other')).toThrow('DAILY_BRIEFING_TUNNEL_HEALTH_PORT')
    expect(() => readTunnelHealthPort('65536')).toThrow('DAILY_BRIEFING_TUNNEL_HEALTH_PORT')
  })

  it.each(['ready\n', 'ready (mcp startup probe timed out: fixture)\n'])(
    'recognizes the tunnel readiness response %j without forwarding its content',
    async (body) => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(body))
      vi.stubGlobal('fetch', fetchMock)

      expect(await createTunnelHealthCheck({})()).toBe('ready')
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:8080/readyz', {
        redirect: 'error', signal: expect.any(AbortSignal),
      })
    },
  )

  it('reports not ready when readiness is gated and the client responds to liveness', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('oauth discovery pending\n', { status: 503 }))
      .mockResolvedValueOnce(new Response('live\n'))
    vi.stubGlobal('fetch', fetchMock)

    expect(await probeTunnelReadiness(8082)).toBe('not_ready')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:8082/readyz', 'http://127.0.0.1:8082/healthz',
    ])
  })

  it('ignores unrelated web responses on the default health port', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html></html>', {
      headers: { 'content-type': 'text/html' },
    })))

    expect(await createTunnelHealthCheck({})()).toBe('not_configured')
  })

  it('cancels oversized probe bodies without buffering the rest of the response', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('ready ('))
        controller.enqueue(new Uint8Array(1024))
      },
      cancel,
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, {
      headers: { 'content-type': 'text/plain' },
    })))

    expect(await probeTunnelReadiness(8082)).toBe('unavailable')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('ignores a readiness 503 when the service does not identify as the live tunnel', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('OK')))

    expect(await probeTunnelReadiness(8082)).toBe('unavailable')
  })

  it('distinguishes a configured unreachable tunnel from an undetected optional one', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('connection refused'))
    vi.stubGlobal('fetch', fetchMock)

    expect(await createTunnelHealthCheck({})()).toBe('not_configured')
    expect(await createTunnelHealthCheck({ DAILY_BRIEFING_TUNNEL_PROFILE: 'fixture' })()).toBe('unavailable')
    expect(await createTunnelHealthCheck({ DAILY_BRIEFING_TUNNEL_HEALTH_PORT: '8082' })()).toBe('unavailable')
    expect(fetchMock).toHaveBeenLastCalledWith('http://127.0.0.1:8082/readyz', expect.anything())
  })

  it('does not probe an invalid port or fail API construction for invalid diagnostics settings', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    expect(await createTunnelHealthCheck({ DAILY_BRIEFING_TUNNEL_HEALTH_PORT: 'not-a-port' })()).toBe('unavailable')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

it('serves only the tunnel status from the read-only API regardless of database availability', async () => {
  const query = vi.fn().mockRejectedValue(new Error('database unavailable'))
  const checkTunnelHealth = vi.fn<() => Promise<TunnelHealthStatus>>().mockResolvedValue('not_ready')
  const server = createServer(createRequestHandler({
    checkTunnelHealth,
    database: { query, transaction: vi.fn() },
    ingestToken: 'test-ingest-token-0123456789abcdef',
  }))

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { port } = server.address() as AddressInfo
    const url = `http://127.0.0.1:${port}/api/tunnel-health`
    const response = await fetch(url)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ status: 'not_ready' })

    const rejected = await fetch(url, { method: 'POST' })
    expect(rejected.status).toBe(405)
    expect(rejected.headers.get('allow')).toBe('GET')
    await rejected.body?.cancel()
    expect(checkTunnelHealth).toHaveBeenCalledTimes(1)
    expect(query).not.toHaveBeenCalled()
  } finally {
    const closed = once(server, 'close')
    server.close()
    await closed
  }
})
