import { describe, expect, it } from 'vitest'

import { formatMcpErrorForLog } from './logging.ts'

describe('MCP logging', () => {
  it('never includes untrusted error names, messages, or credentials', () => {
    const secret = 'test-ingest-token-0123456789abcdef'
    const error = new Error(`postgresql://user:password@example.test/db Bearer ${secret}`)
    error.name = secret

    const output = formatMcpErrorForLog(error)
    expect(output).toBe('Internal MCP error.')
    expect(output).not.toContain(secret)
    expect(output).not.toContain('password')
  })
})
