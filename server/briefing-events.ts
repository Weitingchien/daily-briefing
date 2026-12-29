import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  briefingUpdateEventName,
  type BriefingUpdateEvent,
  type BriefingUpdatePayload,
} from '../shared/briefing-events.ts'

export interface BriefingEventHubOptions {
  heartbeatIntervalMs?: number
  maxClients?: number
  retryMs?: number
}

export interface BriefingEventHub {
  handleStream(request: IncomingMessage, response: ServerResponse): void
  broadcast(payload: BriefingUpdatePayload): number
  clientCount(): number
  closeAll(): void
}

const defaultHeartbeatIntervalMs = 25_000
const defaultMaxClients = 32
const defaultRetryMs = 3_000

export function createBriefingEventHub(options: BriefingEventHubOptions = {}): BriefingEventHub {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? defaultHeartbeatIntervalMs
  const maxClients = options.maxClients ?? defaultMaxClients
  const retryMs = options.retryMs ?? defaultRetryMs

  const clients = new Set<ServerResponse>()
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let nextEventId = 0
  let closed = false

  function stopHeartbeatIfIdle(): void {
    if (clients.size === 0 && heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  function removeClient(response: ServerResponse): void {
    if (clients.delete(response)) {
      stopHeartbeatIfIdle()
    }
  }

  function writeToClient(response: ServerResponse, chunk: string): boolean {
    if (response.destroyed || response.writableEnded) {
      removeClient(response)
      return false
    }
    try {
      response.write(chunk)
      return true
    } catch {
      removeClient(response)
      return false
    }
  }

  function ensureHeartbeat(): void {
    if (heartbeatTimer !== null || heartbeatIntervalMs <= 0) return
    heartbeatTimer = setInterval(() => {
      for (const client of Array.from(clients)) {
        writeToClient(client, ': ping\n\n')
      }
    }, heartbeatIntervalMs)
    heartbeatTimer.unref()
  }

  function handleStream(request: IncomingMessage, response: ServerResponse): void {
    request.resume()

    if (closed || clients.size >= maxClients) {
      const payload = JSON.stringify({
        error: {
          code: 'EVENT_STREAM_UNAVAILABLE',
          message: 'Event stream is unavailable.',
        },
      })
      response.writeHead(503, {
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(payload),
        'Content-Type': 'application/json; charset=utf-8',
      })
      response.end(payload)
      return
    }

    response.writeHead(200, {
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    response.flushHeaders()

    const cleanup = (): void => {
      removeClient(response)
      response.off('close', cleanup)
      response.off('error', cleanup)
    }

    response.once('close', cleanup)
    response.once('error', cleanup)

    clients.add(response)
    if (!writeToClient(response, `retry: ${retryMs}\n: connected\n\n`)) {
      cleanup()
      return
    }
    ensureHeartbeat()
  }

  function broadcast(payload: BriefingUpdatePayload): number {
    nextEventId += 1
    if (closed || clients.size === 0) return 0

    const event: BriefingUpdateEvent = {
      id: nextEventId,
      type: payload.type,
      ...(payload.date !== undefined ? { date: payload.date } : {}),
    }
    const frame = `id: ${event.id}\nevent: ${briefingUpdateEventName}\ndata: ${JSON.stringify(event)}\n\n`

    let delivered = 0
    for (const client of Array.from(clients)) {
      if (writeToClient(client, frame)) {
        delivered += 1
      }
    }
    return delivered
  }

  function clientCount(): number {
    return clients.size
  }

  function closeAll(): void {
    closed = true
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    for (const client of Array.from(clients)) {
      clients.delete(client)
      if (!client.destroyed && !client.writableEnded) {
        client.end()
      }
    }
  }

  return {
    handleStream,
    broadcast,
    clientCount,
    closeAll,
  }
}
