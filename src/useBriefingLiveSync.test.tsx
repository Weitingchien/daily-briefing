// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { briefingUpdateEventName } from '../shared/briefing-events'
import type { BriefingRun } from '../shared/briefing-run'
import { App } from './App'
import { editions } from './briefings'
import { useBriefingLiveSync } from './useBriefingLiveSync'

class FakeEventSource {
  static instances: FakeEventSource[] = []

  readonly url: string
  closed = false
  private readonly listeners = new Map<string, Set<EventListener>>()

  constructor(url: string | URL) {
    this.url = url.toString()
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener)
  }

  close(): void {
    this.closed = true
  }

  emit(type: string, data: string): void {
    const event = new MessageEvent(type, { data })
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event)
    }
  }
}

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  })
}

beforeEach(() => {
  FakeEventSource.instances = []
  setDocumentVisibility('visible')
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useBriefingLiveSync', () => {
  it('routes SSE events, enforces focus/visibility cooldown, and cleans up on unmount', () => {
    let currentTime = 100_000
    const onBriefingChanged = vi.fn()
    const onRunsChanged = vi.fn()
    const onWakeRefresh = vi.fn()

    function Harness() {
      useBriefingLiveSync({
        onBriefingChanged,
        onRunsChanged,
        onWakeRefresh,
        minWakeRefreshMs: 30_000,
        now: () => currentTime,
      })
      return null
    }

    const { unmount } = render(<Harness />)

    expect(FakeEventSource.instances).toHaveLength(1)
    const source = FakeEventSource.instances[0]
    expect(source.url).toBe('/api/events')

    // SSE routes briefing and run events independently
    act(() => {
      source.emit(briefingUpdateEventName, JSON.stringify({
        id: 1,
        type: 'briefing-published',
        date: '2026-12-29',
      }))
    })
    expect(onBriefingChanged).toHaveBeenCalledTimes(1)
    expect(onRunsChanged).toHaveBeenCalledTimes(0)

    act(() => {
      source.emit(briefingUpdateEventName, JSON.stringify({
        id: 2,
        type: 'article-deleted',
        date: '2026-12-29',
      }))
      source.emit(briefingUpdateEventName, JSON.stringify({
        id: 3,
        type: 'briefing-run-updated',
        date: '2026-12-29',
      }))
      // Malformed / invalid events are safely ignored
      source.emit(briefingUpdateEventName, 'not-json')
      source.emit(briefingUpdateEventName, JSON.stringify({ id: 4, type: 'unexpected' }))
    })
    expect(onBriefingChanged).toHaveBeenCalledTimes(2)
    expect(onRunsChanged).toHaveBeenCalledTimes(1)

    // Focus within cooldown window does not double-refresh
    currentTime += 10_000
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(onWakeRefresh).toHaveBeenCalledTimes(0)

    // Hidden visibility does not trigger wake refresh even after cooldown
    currentTime += 30_000
    setDocumentVisibility('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(onWakeRefresh).toHaveBeenCalledTimes(0)

    // Returning to visible triggers wake refresh once; immediate focus right after is deduplicated
    setDocumentVisibility('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(onWakeRefresh).toHaveBeenCalledTimes(1)
    expect(onBriefingChanged).toHaveBeenCalledTimes(3)
    expect(onRunsChanged).toHaveBeenCalledTimes(2)

    // Unmount closes SSE and detaches listeners
    unmount()
    expect(source.closed).toBe(true)
    currentTime += 60_000
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(onWakeRefresh).toHaveBeenCalledTimes(1)
  })
})

describe('App live auto-refresh integration', () => {
  it('silently updates the home page on SSE publish without flashing a loading screen', async () => {
    let latestEdition = editions[1]
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const rawUrl = input instanceof Request ? input.url : input.toString()
      const { pathname } = new URL(rawUrl, 'http://example.test')
      if (pathname === '/api/briefings/latest') return jsonResponse(latestEdition)
      if (pathname === '/api/briefings') return jsonResponse([latestEdition])
      return jsonResponse({ error: { code: 'BRIEFING_NOT_FOUND' } }, 404)
    }))

    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)

    expect(await screen.findByText('2026 年 11 月 19 日・星期四')).toBeVisible()
    expect(FakeEventSource.instances).toHaveLength(1)

    // Publish newer edition and broadcast SSE event
    latestEdition = editions[0]
    act(() => {
      FakeEventSource.instances[0].emit(briefingUpdateEventName, JSON.stringify({
        id: 1,
        type: 'briefing-published',
        date: editions[0].date,
      }))
    })

    // Must not flash the loading screen while revalidating
    expect(screen.queryByRole('heading', { name: '正在載入簡報' })).not.toBeInTheDocument()
    expect(await screen.findByText('2026 年 11 月 26 日・星期四')).toBeVisible()
  })

  it('recovers automatically from the empty state when the first briefing is published', async () => {
    let latestEdition: (typeof editions)[number] | null = null
    vi.stubGlobal('fetch', vi.fn(async () => (
      latestEdition
        ? jsonResponse(latestEdition)
        : jsonResponse({ error: { code: 'BRIEFING_NOT_FOUND' } }, 404)
    )))

    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)

    expect(await screen.findByRole('heading', {
      level: 1,
      name: '目前沒有已發布的簡報',
    })).toBeVisible()

    latestEdition = editions[0]
    act(() => {
      FakeEventSource.instances[0].emit(briefingUpdateEventName, JSON.stringify({
        id: 1,
        type: 'briefing-published',
        date: editions[0].date,
      }))
    })

    expect(await screen.findByText('2026 年 11 月 26 日・星期四')).toBeVisible()
  })

  it('preserves displayed content if a silent wake refresh encounters a transient 503 error', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'))

    let latestEdition = editions[1]
    let failNext = false
    let fetchCount = 0

    vi.stubGlobal('fetch', vi.fn(async () => {
      fetchCount += 1
      if (failNext) {
        return jsonResponse({ error: { code: 'DATABASE_UNAVAILABLE' } }, 503)
      }
      return jsonResponse(latestEdition)
    }))

    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)

    expect(await screen.findByText('2026 年 11 月 19 日・星期四')).toBeVisible()
    expect(fetchCount).toBe(1)

    // Advance past 30s cooldown and trigger focus while API temporarily returns 503
    vi.setSystemTime(new Date('2026-12-29T00:00:35Z'))
    failNext = true
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })

    expect(fetchCount).toBe(2)
    expect(screen.getByText('2026 年 11 月 19 日・星期四')).toBeVisible()
    expect(screen.queryByRole('heading', { name: '無法載入簡報' })).not.toBeInTheDocument()

    // Once API recovers and cooldown passes again, waking updates silently
    vi.setSystemTime(new Date('2026-12-29T00:01:10Z'))
    failNext = false
    latestEdition = editions[0]
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(await screen.findByText('2026 年 11 月 26 日・星期四')).toBeVisible()
  })

  it('silently refreshes /status when SSE emits briefing-run-updated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T00:05:00Z'))

    let runs: BriefingRun[] = [
      {
        runId: '00000000-0000-4000-8000-000000000099',
        targetEditionDate: '2026-12-03',
        trigger: 'scheduled',
        startedAt: '2026-12-03T00:00:00.000Z',
        stageUpdatedAt: '2026-12-03T00:02:00.000Z',
        finishedAt: null,
        status: 'running',
        stage: 'collecting_candidates',
        outcome: null,
      },
    ]

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const rawUrl = input instanceof Request ? input.url : input.toString()
      const { pathname } = new URL(rawUrl, 'http://example.test')
      if (pathname === '/api/briefing-runs') return jsonResponse(runs)
      if (pathname === '/api/health') return jsonResponse({ status: 'ok', database: 'ok' })
      if (pathname === '/api/tunnel-health') return jsonResponse({ status: 'not_configured' })
      if (pathname === '/api/briefing-preferences') {
        return jsonResponse({
          expectedRunTime: '08:00',
          keywords: ['AI agents'],
          scheduleTimezone: 'Asia/Taipei',
          researchPublishLimit: 10,
          newsPublishLimit: 10,
        })
      }
      return jsonResponse({ error: { code: 'ROUTE_NOT_FOUND' } }, 404)
    }))

    render(<MemoryRouter initialEntries={['/status']}><App /></MemoryRouter>)

    const today = within(screen.getByRole('region', { name: '今日排程' }))
    expect(await today.findByText('執行中')).toBeVisible()

    runs = [
      {
        ...runs[0],
        stage: 'publishing',
        finishedAt: '2026-12-03T00:03:00.000Z',
        status: 'published',
        outcome: 'published',
      },
    ]

    act(() => {
      FakeEventSource.instances[0].emit(briefingUpdateEventName, JSON.stringify({
        id: 1,
        type: 'briefing-run-updated',
        date: '2026-12-03',
      }))
    })

    expect(await today.findByText('已發布')).toBeVisible()
  })
})
