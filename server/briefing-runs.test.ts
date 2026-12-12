import { describe, expect, it } from 'vitest'

import { getBriefingRunRetentionCutoff } from './briefing-runs.ts'

describe('briefing run 3-day retention cutoff', () => {
  it('starts at Taipei midnight two calendar days before the current Taipei date', () => {
    // 2026-12-07 16:13:33 Asia/Taipei -> retains 12/05, 12/06, 12/07 (cutoff 2026-12-05 00:00:00+08:00)
    expect(getBriefingRunRetentionCutoff(new Date('2026-12-07T08:13:33.000Z')).toISOString())
      .toBe('2026-12-04T16:00:00.000Z')
  })

  it('rolls over cleanly across Taipei midnight', () => {
    // 2026-12-06 23:59:59.999 Asia/Taipei -> cutoff 2026-12-04 00:00:00+08:00
    expect(getBriefingRunRetentionCutoff(new Date('2026-12-06T15:59:59.999Z')).toISOString())
      .toBe('2026-12-03T16:00:00.000Z')
    // 2026-12-07 00:00:00.000 Asia/Taipei -> cutoff 2026-12-05 00:00:00+08:00
    expect(getBriefingRunRetentionCutoff(new Date('2026-12-06T16:00:00.000Z')).toISOString())
      .toBe('2026-12-04T16:00:00.000Z')
  })

  it('handles month, year, and leap-year boundaries', () => {
    // 2027-01-01 Asia/Taipei -> cutoff 2026-12-30 00:00:00+08:00
    expect(getBriefingRunRetentionCutoff(new Date('2027-01-01T00:00:00.000Z')).toISOString())
      .toBe('2026-12-29T16:00:00.000Z')
    // 2028-03-01 Asia/Taipei (leap year) -> cutoff 2028-02-28 00:00:00+08:00
    expect(getBriefingRunRetentionCutoff(new Date('2028-03-01T00:00:00.000Z')).toISOString())
      .toBe('2028-02-27T16:00:00.000Z')
  })
})
