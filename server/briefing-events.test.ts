import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { TextDecoder } from 'node:util'

import { describe, expect, it } from 'vitest'

import {
  briefingUpdateEventName,
  parseBriefingUpdateEvent,
} from '../shared/briefing-events.ts'
import { createRequestHandler } from './app.ts'
import { createBriefingEventHub } from './briefing-events.ts'
import type { Database } from './database.ts'

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
): Promise<string> {
  const { done, value } = await reader.read()
  if (done || !value) return ''
  return decoder.decode(value, { stream: true })
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  predicate: (accumulated: string) => boolean,
  initial = '',
): Promise<string> {
  let buffer = initial
  while (!predicate(buffer)) {
    const chunk = await readChunk(reader, decoder)
    if (!chunk) break
    buffer += chunk
  }
  return buffer
}

async function waitForCount(
  readCount: () => number,
  expected: number,
): Promise<void> {
  const deadline = Date.now() + 2_000
  while (readCount() !== expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(readCount()).toBe(expected)
}

describe('parseBriefingUpdateEvent', () => {
  it('parses valid briefing update payloads with or without date', () => {
    expect(parseBriefingUpdateEvent(JSON.stringify({
      id: 1,
      type: 'briefing-published',
      date: '2026-12-29',
    }))).toEqual({
      id: 1,
      type: 'briefing-published',
      date: '2026-12-29',
    })

    expect(parseBriefingUpdateEvent(JSON.stringify({
      id: 2,
      type: 'briefing-run-updated',
    }))).toEqual({
      id: 2,
      type: 'briefing-run-updated',
    })
  })

  it('rejects malformed or untrusted payloads', () => {
    expect(parseBriefingUpdateEvent('not-json')).toBeNull()
    expect(parseBriefingUpdateEvent('null')).toBeNull()
    expect(parseBriefingUpdateEvent(JSON.stringify({ id: 0, type: 'briefing-published' }))).toBeNull()
    expect(parseBriefingUpdateEvent(JSON.stringify({ id: 1, type: 'unknown-event' }))).toBeNull()
    expect(parseBriefingUpdateEvent(JSON.stringify({
      id: 1,
      type: 'article-deleted',
      date: 123,
    }))).toBeNull()
  })
})

describe('createBriefingEventHub', () => {
  it('streams SSE headers, initial connected frame, broadcasts events, and cleans up disconnects', async () => {
    const hub = createBriefingEventHub({ heartbeatIntervalMs: 0, retryMs: 2_500 })
    const server = createServer((req, res) => hub.handleStream(req, res))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo

    const controller = new AbortController()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/events`, {
        signal: controller.signal,
      })

      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
      expect(response.headers.get('cache-control')).toBe('no-cache, no-transform')
      expect(response.headers.get('x-accel-buffering')).toBe('no')
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')

      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      const greeting = await readUntil(reader, decoder, (text) => text.includes(': connected\n\n'))
      expect(greeting).toContain('retry: 2500\n')
      expect(greeting).toContain(': connected\n\n')
      expect(hub.clientCount()).toBe(1)

      const delivered = hub.broadcast({ type: 'briefing-published', date: '2026-12-29' })
      expect(delivered).toBe(1)

      const frame = await readUntil(reader, decoder, (text) => text.includes('\n\n'))
      expect(frame).toContain('id: 1\n')
      expect(frame).toContain(`event: ${briefingUpdateEventName}\n`)
      const dataLine = frame.split('\n').find((line) => line.startsWith('data: '))
      expect(dataLine).toBeDefined()
      expect(parseBriefingUpdateEvent(dataLine!.slice('data: '.length))).toEqual({
        id: 1,
        type: 'briefing-published',
        date: '2026-12-29',
      })

      controller.abort()
      await reader.cancel().catch(() => undefined)
      await waitForCount(() => hub.clientCount(), 0)
    } finally {
      hub.closeAll()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('enforces maxClients limit, emits heartbeats, and ends streams on closeAll', async () => {
    const hub = createBriefingEventHub({ heartbeatIntervalMs: 30, maxClients: 1 })
    const server = createServer((req, res) => hub.handleStream(req, res))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo

    try {
      const first = await fetch(`http://127.0.0.1:${port}/api/events`)
      expect(first.status).toBe(200)
      const reader = first.body!.getReader()
      const decoder = new TextDecoder()

      const initial = await readUntil(reader, decoder, (text) => text.includes(': connected\n\n'))
      expect(initial).toContain(': connected\n\n')

      const overflow = await fetch(`http://127.0.0.1:${port}/api/events`)
      expect(overflow.status).toBe(503)
      expect(await overflow.json()).toEqual({
        error: {
          code: 'EVENT_STREAM_UNAVAILABLE',
          message: 'Event stream is unavailable.',
        },
      })

      const withPing = await readUntil(reader, decoder, (text) => text.includes(': ping\n\n'))
      expect(withPing).toContain(': ping\n\n')

      hub.closeAll()
      expect(hub.clientCount()).toBe(0)
      const endChunk = await reader.read()
      expect(endChunk.done).toBe(true)
    } finally {
      hub.closeAll()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('/api/events request handler wiring', () => {
  it('rejects non-GET methods with 405 and broadcasts when briefing runs are cleared', async () => {
    const hub = createBriefingEventHub({ heartbeatIntervalMs: 0 })
    const stubDatabase: Database = {
      query: async () => ({ rows: [], rowCount: 0 }),
      transaction: async (callback) => callback(stubDatabase),
    }
    const server = createServer(createRequestHandler({
      database: stubDatabase,
      eventHub: hub,
      ingestToken: 'unit-test-token-placeholder-00000000',
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}`

    const controller = new AbortController()
    try {
      const postRes = await fetch(`${baseUrl}/api/events`, { method: 'POST' })
      expect(postRes.status).toBe(405)
      expect(postRes.headers.get('allow')).toBe('GET')

      const streamRes = await fetch(`${baseUrl}/api/events`, { signal: controller.signal })
      expect(streamRes.status).toBe(200)
      const reader = streamRes.body!.getReader()
      const decoder = new TextDecoder()
      await readUntil(reader, decoder, (text) => text.includes(': connected\n\n'))

      const clearRes = await fetch(`${baseUrl}/api/briefing-runs`, { method: 'DELETE' })
      expect(clearRes.status).toBe(204)

      const eventFrame = await readUntil(reader, decoder, (text) => text.includes('data: '))
      const dataLine = eventFrame.split('\n').find((line) => line.startsWith('data: '))
      expect(parseBriefingUpdateEvent(dataLine!.slice('data: '.length))).toEqual({
        id: 1,
        type: 'briefing-run-updated',
      })

      controller.abort()
      await reader.cancel().catch(() => undefined)
      await waitForCount(() => hub.clientCount(), 0)
    } finally {
      hub.closeAll()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
