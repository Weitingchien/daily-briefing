import { describe, expect, it } from 'vitest'

import { readMcpConfig } from './config.ts'

const token = 'test-ingest-token-0123456789abcdef'

describe('readMcpConfig', () => {
  it('builds a fixed loopback configuration without needing database credentials', () => {
    expect(readMcpConfig({
      API_PORT: '3100',
      BRIEFING_INGEST_TOKEN: token,
      MCP_PORT: '8788',
      MCP_REQUEST_TIMEOUT_MS: '2500',
    })).toEqual({
      allowedOrigin: undefined,
      apiOrigin: new URL('http://127.0.0.1:3100'),
      host: '127.0.0.1',
      ingestToken: token,
      port: 8788,
      requestTimeoutMs: 2500,
    })
  })

  it('only allows an explicitly configured loopback browser origin', () => {
    expect(readMcpConfig({
      BRIEFING_INGEST_TOKEN: token,
      MCP_ALLOWED_ORIGIN: 'http://localhost:6274/',
    }).allowedOrigin).toBe('http://localhost:6274')

    expect(() => readMcpConfig({
      BRIEFING_INGEST_TOKEN: token,
      MCP_ALLOWED_ORIGIN: 'https://attacker.example',
    })).toThrow('MCP_ALLOWED_ORIGIN must be a loopback HTTP(S) origin.')
  })

  it('uses safe local defaults', () => {
    const config = readMcpConfig({ BRIEFING_INGEST_TOKEN: token })

    expect(config.apiOrigin.href).toBe('http://127.0.0.1:3000/')
    expect(config.host).toBe('127.0.0.1')
    expect(config.port).toBe(8787)
    expect(config.requestTimeoutMs).toBe(10_000)
  })

  it('rejects unsafe or ambiguous configuration', () => {
    expect(() => readMcpConfig({ BRIEFING_INGEST_TOKEN: 'short' }))
      .toThrow('BRIEFING_INGEST_TOKEN must be at least 32 characters.')
    expect(() => readMcpConfig({
      API_PORT: '3000',
      BRIEFING_INGEST_TOKEN: token,
      MCP_PORT: '3000',
    })).toThrow('MCP_PORT must differ from API_PORT.')
    expect(() => readMcpConfig({
      BRIEFING_INGEST_TOKEN: token,
      MCP_PORT: '0',
    })).toThrow('MCP_PORT must be an integer between 1 and 65535.')
    expect(() => readMcpConfig({
      BRIEFING_INGEST_TOKEN: token,
      MCP_REQUEST_TIMEOUT_MS: '99',
    })).toThrow('MCP_REQUEST_TIMEOUT_MS must be an integer between 100 and 120000.')
  })
})
