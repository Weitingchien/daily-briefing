// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  getEditionByDate,
  getLatestEdition,
  listEditions,
} from './briefing-api'
import { editions } from './briefings'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('briefing API client', () => {
  it('uses relative read endpoints without credentials', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(editions[0]))
      .mockResolvedValueOnce(response(editions))
      .mockResolvedValueOnce(response(editions[1]))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getLatestEdition()).resolves.toEqual(editions[0])
    await expect(listEditions()).resolves.toEqual(editions)
    await expect(getEditionByDate('2026-11-19')).resolves.toEqual(editions[1])

    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/briefings/latest',
      '/api/briefings',
      '/api/briefings/2026-11-19',
    ])
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.headers).toEqual({ Accept: 'application/json' })
      expect(init).not.toHaveProperty('body')
    }
  })

  it('preserves a sanitized API status and code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      error: { code: 'BRIEFING_NOT_FOUND', message: 'not copied to the UI' },
    }, 404)))

    await expect(getLatestEdition()).rejects.toMatchObject({
      code: 'BRIEFING_NOT_FOUND',
      status: 404,
    })
  })

  it('rejects malformed successful responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ editions: [] })))

    await expect(listEditions()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      status: 502,
    })
  })

  it('turns network failures into a controlled error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection details')))

    await expect(getLatestEdition()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 0,
    })
  })
})
