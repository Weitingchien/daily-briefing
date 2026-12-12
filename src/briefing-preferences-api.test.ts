// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  getBriefingPreferences,
  updateBriefingPreferences,
} from './briefing-preferences-api'

const preferences = {
  expectedRunTime: '08:00',
  keywords: ['自然語言處理', 'AI agents'],
  newsPublishLimit: 10,
  researchPublishLimit: 10,
  scheduleTimezone: 'Asia/Taipei',
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('briefing preferences API client', () => {
  it('loads preferences from the relative endpoint without credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(preferences))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getBriefingPreferences()).resolves.toEqual(preferences)
    expect(fetchMock).toHaveBeenCalledWith('/api/briefing-preferences', {
      headers: { Accept: 'application/json' },
      signal: undefined,
    })
  })

  it('sends JSON and uses the canonical server response after an update', async () => {
    const canonical = { ...preferences, keywords: ['AI agents'] }
    const fetchMock = vi.fn().mockResolvedValue(response(canonical))
    vi.stubGlobal('fetch', fetchMock)

    await expect(updateBriefingPreferences({
      ...preferences,
      keywords: [' AI agents '],
    })).resolves.toEqual(canonical)

    expect(fetchMock).toHaveBeenCalledWith('/api/briefing-preferences', {
      body: JSON.stringify({ ...preferences, keywords: [' AI agents '] }),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      method: 'PUT',
      signal: undefined,
    })
  })

  it('preserves a sanitized API status and code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      error: { code: 'INVALID_BRIEFING_PREFERENCES', message: 'not shown directly' },
    }, 422)))

    await expect(updateBriefingPreferences(preferences)).rejects.toMatchObject({
      code: 'INVALID_BRIEFING_PREFERENCES',
      status: 422,
    })
  })

  it('rejects malformed successful responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      ...preferences,
      extra: true,
    })))

    await expect(getBriefingPreferences()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 502,
    })
  })

  it('does not second-guess the server timezone database', async () => {
    const serverCanonical = {
      ...preferences,
      scheduleTimezone: 'Future/Valid_Zone',
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(serverCanonical)))

    await expect(getBriefingPreferences()).resolves.toEqual(serverCanonical)
  })

  it('turns network failures into a controlled error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection details')))

    await expect(getBriefingPreferences()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 0,
    })
  })
})
