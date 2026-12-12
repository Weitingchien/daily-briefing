import { requireEnvironmentVariable } from '../config.ts'

export interface McpConfig {
  allowedOrigin?: string
  apiOrigin: URL
  host: '127.0.0.1'
  ingestToken: string
  port: number
  requestTimeoutMs: number
}

const minimumIngestTokenLength = 32
const loopbackHosts = new Set(['127.0.0.1', 'localhost'])

function readInteger(
  name: string,
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(value ?? fallback)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`)
  }
  return parsed
}

function readAllowedOrigin(value: string | undefined): string | undefined {
  const candidate = value?.trim()
  if (!candidate) return undefined

  try {
    const url = new URL(candidate)
    if (
      (url.protocol === 'http:' || url.protocol === 'https:')
      && url.username === ''
      && url.password === ''
      && url.pathname === '/'
      && url.search === ''
      && url.hash === ''
      && loopbackHosts.has(url.hostname.toLowerCase())
    ) {
      return url.origin
    }
  } catch {
    // The common error below deliberately avoids echoing untrusted configuration.
  }

  throw new Error('MCP_ALLOWED_ORIGIN must be a loopback HTTP(S) origin.')
}

export function readMcpConfig(environment: NodeJS.ProcessEnv = process.env): McpConfig {
  const ingestToken = requireEnvironmentVariable('BRIEFING_INGEST_TOKEN', environment)
  if (ingestToken.length < minimumIngestTokenLength) {
    throw new Error(
      `BRIEFING_INGEST_TOKEN must be at least ${minimumIngestTokenLength} characters.`,
    )
  }

  const apiPort = readInteger('API_PORT', environment.API_PORT, 3000, 1, 65_535)
  const port = readInteger('MCP_PORT', environment.MCP_PORT, 8787, 1, 65_535)
  if (port === apiPort) throw new Error('MCP_PORT must differ from API_PORT.')

  return {
    allowedOrigin: readAllowedOrigin(environment.MCP_ALLOWED_ORIGIN),
    apiOrigin: new URL(`http://127.0.0.1:${apiPort}`),
    host: '127.0.0.1',
    ingestToken,
    port,
    requestTimeoutMs: readInteger(
      'MCP_REQUEST_TIMEOUT_MS',
      environment.MCP_REQUEST_TIMEOUT_MS,
      10_000,
      100,
      120_000,
    ),
  }
}
