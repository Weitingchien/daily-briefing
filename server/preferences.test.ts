import { describe, expect, it } from 'vitest'

import {
  InvalidBriefingPreferencesError,
  parseBriefingPreferences,
} from '../shared/preferences.ts'

function makePreferences(overrides: Record<string, unknown> = {}) {
  return {
    expectedRunTime: '08:00',
    keywords: ['AI agents', 'PostgreSQL'],
    newsPublishLimit: 10,
    researchPublishLimit: 10,
    scheduleTimezone: 'Asia/Taipei',
    ...overrides,
  }
}

describe('briefing preferences contract', () => {
  it('accepts an unconfigured preference set and schedule boundary times', () => {
    expect(parseBriefingPreferences(makePreferences({
      expectedRunTime: '00:00',
      keywords: [],
      newsPublishLimit: 10,
      researchPublishLimit: 10,
      scheduleTimezone: 'UTC',
    }))).toEqual({
      expectedRunTime: '00:00',
      keywords: [],
      newsPublishLimit: 10,
      researchPublishLimit: 10,
      scheduleTimezone: 'UTC',
    })

    expect(parseBriefingPreferences(makePreferences({ expectedRunTime: '23:59' })))
      .toEqual(makePreferences({ expectedRunTime: '23:59' }))
  })

  it('canonicalizes Unicode and whitespace without changing keyword order', () => {
    expect(parseBriefingPreferences(makePreferences({
      keywords: ['  ＡＩ   agents  ', 'PostgreSQL'],
    })).keywords).toEqual(['AI agents', 'PostgreSQL'])

    const expandingKeyword = 'İ'.repeat(80)
    expect(parseBriefingPreferences(makePreferences({
      keywords: [expandingKeyword],
    })).keywords).toEqual([expandingKeyword])
  })

  it('accepts inclusive Unicode count, length, and total-length boundaries', () => {
    const twentyKeywords = Array.from({ length: 20 }, (_, index) => `topic-${index}`)
    expect(parseBriefingPreferences(makePreferences({
      keywords: twentyKeywords,
    })).keywords).toEqual(twentyKeywords)

    const fiveHundredCodePoints = [
      ...Array.from({ length: 6 }, (_, index) => `${index}${'x'.repeat(79)}`),
      'y'.repeat(20),
    ]
    expect(parseBriefingPreferences(makePreferences({
      keywords: fiveHundredCodePoints,
    })).keywords).toEqual(fiveHundredCodePoints)

    const astralKeyword = '😀'.repeat(80)
    expect(parseBriefingPreferences(makePreferences({
      keywords: [astralKeyword],
    })).keywords).toEqual([astralKeyword])
  })

  it('rejects a missing required field', () => {
    const missing = makePreferences()
    Reflect.deleteProperty(missing, 'expectedRunTime')
    expect(() => parseBriefingPreferences(missing))
      .toThrow(InvalidBriefingPreferencesError)
  })

  it('accepts independent conference limits with the other publishing groups disabled', () => {
    const input = makePreferences({
      conferencePublishLimits: { ACL: 10, ICLR: 1, WWW: 0 },
      researchPublishLimit: 0,
      newsPublishLimit: 0,
    })
    expect(parseBriefingPreferences(input)).toEqual({
      ...input,
      conferencePublishLimits: { ACL: 10, ICLR: 1 },
    })
  })

  it.each([
    { keywords: ['AI', 'ａｉ'] },
    { keywords: [''] },
    { keywords: ['unsafe\nkeyword'] },
    { keywords: ['\ud800'] },
    { keywords: ['\ud800', '�'] },
    { keywords: ['unsafe\u202einvisible'] },
    { keywords: ['unsafe\u2061invisible'] },
    { keywords: Array.from({ length: 21 }, (_, index) => `keyword-${index}`) },
    { keywords: ['x'.repeat(81)] },
    { keywords: Array.from({ length: 7 }, (_, index) => `${index}${'x'.repeat(79)}`) },
    { keywords: [
      ...Array.from({ length: 6 }, (_, index) => `${index}${'x'.repeat(79)}`),
      'y'.repeat(21),
    ] },
    { expectedRunTime: '9:00' },
    { expectedRunTime: '24:00' },
    { expectedRunTime: '08:00:00' },
    { researchPublishLimit: -1 },
    { researchPublishLimit: 11 },
    { researchPublishLimit: 1.5 },
    { newsPublishLimit: -1 },
    { newsPublishLimit: 11 },
    { newsPublishLimit: 1.5 },
    { researchPublishLimit: 0, newsPublishLimit: 0 },
    { researchPublishLimit: 0, newsPublishLimit: 0, conferencePublishLimits: { ACL: 0 } },
    { conferencePublishLimits: { ACL: 11 } },
    { conferencePublishLimits: { Other: 1 } },
    { conferencePublishLimits: { AAAI: '10' } },
    { conferencePublishLimits: [] },
    { scheduleTimezone: 'CST' },
    { scheduleTimezone: '+08:00' },
    { scheduleTimezone: 'Not/A_Timezone' },
    { extra: true },
  ])('rejects invalid preferences %#', (override) => {
    expect(() => parseBriefingPreferences(makePreferences(override)))
      .toThrow(InvalidBriefingPreferencesError)
  })
})
