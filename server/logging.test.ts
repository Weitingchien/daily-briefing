import { describe, expect, it } from 'vitest'

import { formatErrorForLog } from './logging.ts'

describe('formatErrorForLog', () => {
  it('redacts PostgreSQL URLs, passwords, and bearer tokens', () => {
    const error = new Error(
      'Could not connect to postgresql://daily:secret@example.test/database; '
      + 'password=also-secret; Authorization: Bearer ingest-secret,continued;still-secret',
    )
    const message = formatErrorForLog(error)

    expect(message).toContain('[redacted PostgreSQL URL]')
    expect(message).toContain('password=[redacted]')
    expect(message).toContain('Bearer [redacted]')
    expect(message).not.toContain('secret')
    expect(message).not.toContain('daily')
  })
})
