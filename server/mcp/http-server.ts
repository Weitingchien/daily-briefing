import { createServer } from 'node:http'
import type { IncomingMessage, RequestListener, Server, ServerResponse } from 'node:http'

import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { McpHttpHandler } from '@modelcontextprotocol/server'

import type { BriefingApiClient } from './briefing-api-client.ts'
import { createDailyBriefingMcpServer } from './mcp-server.ts'

interface McpHttpDependencies {
  allowedOrigin?: string
  apiClient: BriefingApiClient
  reportError?: (error: unknown) => void
}

const maximumMcpRequestBodyBytes = 1024 * 1024
const mcpShutdownGracePeriodMs = 250
const loopbackHosts = new Set(['127.0.0.1', 'localhost'])
const mcpHandlers = new WeakMap<Server, McpHttpHandler>()
const closePromises = new WeakMap<Server, Promise<void>>()

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.statusCode = statusCode
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.end(JSON.stringify(body))
}

function isLoopbackAuthority(authority: string | undefined): boolean {
  if (!authority) return false

  try {
    const url = new URL(`http://${authority}`)
    return url.username === ''
      && url.password === ''
      && url.pathname === '/'
      && url.search === ''
      && url.hash === ''
      && loopbackHosts.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

function isAllowedOrigin(origin: string | undefined, allowedOrigin: string | undefined): boolean {
  if (origin === undefined) return true
  return allowedOrigin !== undefined && origin === allowedOrigin
}

function applyCors(request: IncomingMessage, response: ServerResponse): void {
  const origin = request.headers.origin
  if (!origin) return

  response.setHeader('Access-Control-Allow-Origin', origin)
  response.setHeader('Access-Control-Allow-Headers', [
    'Accept',
    'Content-Type',
    'Last-Event-ID',
    'Mcp-Method',
    'Mcp-Name',
    'Mcp-Protocol-Version',
    'Mcp-Session-Id',
  ].join(', '))
  response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  response.setHeader('Vary', 'Origin')
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: McpHttpDependencies,
  handleMcpRequest: ReturnType<typeof toNodeHandler>,
): Promise<void> {
  if (
    !isLoopbackAuthority(request.headers.host)
    || !isAllowedOrigin(request.headers.origin, dependencies.allowedOrigin)
  ) {
    request.resume()
    sendJson(response, 403, { error: 'Forbidden.' })
    return
  }

  const url = new URL(request.url ?? '/', 'http://localhost')
  if (url.pathname !== '/mcp' || url.search !== '') {
    request.resume()
    sendJson(response, 404, { error: 'Route not found.' })
    return
  }

  applyCors(request, response)

  if (request.method === 'OPTIONS') {
    request.resume()
    response.statusCode = 204
    response.end()
    return
  }

  if (request.method !== 'POST') {
    request.resume()
    response.setHeader('Allow', 'POST, OPTIONS')
    sendJson(response, 405, { error: 'Method not allowed.' })
    return
  }

  try {
    await handleMcpRequest(request, response)
  } catch (error) {
    dependencies.reportError?.(error)
    if (!response.headersSent) {
      sendJson(response, 500, {
        error: { code: -32603, message: 'Internal server error.' },
        id: null,
        jsonrpc: '2.0',
      })
    } else if (!response.writableEnded) {
      response.destroy()
    }
  }
}

function createRequestHandler(
  dependencies: McpHttpDependencies,
  handleMcpRequest: ReturnType<typeof toNodeHandler>,
): RequestListener {
  return (request, response) => {
    void handleRequest(request, response, dependencies, handleMcpRequest).catch((error: unknown) => {
      dependencies.reportError?.(error)
      if (!response.headersSent) {
        sendJson(response, 500, {
          error: { code: -32603, message: 'Internal server error.' },
          id: null,
          jsonrpc: '2.0',
        })
      } else if (!response.writableEnded) {
        response.destroy()
      }
    })
  }
}

export function createMcpHttpServer(dependencies: McpHttpDependencies) {
  const mcpHandler = createMcpHandler(
    () => createDailyBriefingMcpServer(dependencies.apiClient),
    {
      legacy: 'stateless',
      maxRequestBodySize: maximumMcpRequestBodyBytes,
      onerror: dependencies.reportError,
    },
  )
  const handleMcpRequest = toNodeHandler(mcpHandler, {
    maxRequestBodySize: maximumMcpRequestBodyBytes,
    onerror: dependencies.reportError,
  })
  const server = createServer(createRequestHandler(dependencies, handleMcpRequest))
  mcpHandlers.set(server, mcpHandler)
  server.headersTimeout = 5_000
  server.keepAliveTimeout = 5_000
  server.requestTimeout = 15_000
  return server
}

async function closeServer(server: Server): Promise<void> {
  const mcpHandler = mcpHandlers.get(server)
  const closeHttp = new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })

  const [handlerResult] = await Promise.allSettled([
    mcpHandler?.close() ?? Promise.resolve(),
  ])
  server.closeIdleConnections()

  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const closedWithinGrace = await Promise.race([
    closeHttp.then(() => true, () => true),
    new Promise<boolean>((resolve) => {
      graceTimer = setTimeout(() => resolve(false), mcpShutdownGracePeriodMs)
    }),
  ])
  if (graceTimer !== undefined) clearTimeout(graceTimer)
  if (!closedWithinGrace) server.closeAllConnections()

  const [httpResult] = await Promise.allSettled([closeHttp])
  mcpHandlers.delete(server)

  const errors = [handlerResult, httpResult]
    .flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'Failed to close the MCP HTTP server.')
}

export function closeMcpHttpServer(server: Server): Promise<void> {
  const existing = closePromises.get(server)
  if (existing) return existing

  const closing = closeServer(server)
  closePromises.set(server, closing)
  return closing
}
