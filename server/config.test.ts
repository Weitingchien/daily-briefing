import { describe, expect, it } from 'vitest'

import { readApiConfig } from './config.ts'

const validEnvironment: NodeJS.ProcessEnv = {
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  BRIEFING_INGEST_TOKEN: 'test-ingest-token-0123456789abcdef',
  DATABASE_URL: 'postgresql://daily:test@example.test/database',
}

describe('readApiConfig', () => {
  it('loads a server-side ingestion token with at least 32 characters', () => {
    expect(readApiConfig(validEnvironment)).toEqual({
      briefingIngestToken: validEnvironment.BRIEFING_INGEST_TOKEN,
      databaseUrl: validEnvironment.DATABASE_URL,
      host: '127.0.0.1',
      port: 3000,
    })
  })

  it('rejects a missing or short ingestion token', () => {
    expect(() => readApiConfig({
      ...validEnvironment,
      BRIEFING_INGEST_TOKEN: undefined,
    })).toThrow('BRIEFING_INGEST_TOKEN is required.')

    expect(() => readApiConfig({
      ...validEnvironment,
      BRIEFING_INGEST_TOKEN: 'too-short',
    })).toThrow('BRIEFING_INGEST_TOKEN must be at least 32 characters.')
  })

  it('rejects a non-loopback API host', () => {
    expect(() => readApiConfig({
      ...validEnvironment,
      API_HOST: '0.0.0.0',
    })).toThrow('API_HOST must be 127.0.0.1 for the local-only API.')
  })
})
