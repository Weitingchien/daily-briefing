// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BriefingRun } from '../shared/briefing-run'
import { StatusPage } from './StatusPage'

const preferences = {
  expectedRunTime: '08:00',
  keywords: ['AI agents'],
  scheduleTimezone: 'Asia/Taipei',
  researchPublishLimit: 10,
  newsPublishLimit: 10,
}

const failedRun: BriefingRun = {
  runId: '00000000-0000-4000-8000-000000000001',
  targetEditionDate: '2026-12-03',
  trigger: 'scheduled',
  startedAt: '2026-12-03T00:00:00.000Z',
  stageUpdatedAt: null,
  finishedAt: '2026-12-03T00:01:00.000Z',
  status: 'failed',
  stage: 'checking_sources',
  outcome: 'source_check_failed',
}

function showPage(runs: BriefingRun[], preferencesAvailable = true, tunnelStatus = 'not_configured') {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/api/briefing-runs') return Response.json(runs)
    if (path === '/api/health') return Response.json({ status: 'ok', database: 'ok' })
    if (path === '/api/tunnel-health') return Response.json({ status: tunnelStatus })
    if (path === '/api/briefing-preferences' && preferencesAvailable) return Response.json(preferences)
    return Response.json({ error: { code: 'DATABASE_UNAVAILABLE' } }, { status: 503 })
  }))
  render(<MemoryRouter><StatusPage /></MemoryRouter>)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('排程狀態', () => {
  it.each([
    ['ready', 'Secure MCP Tunnel 已就緒'],
    ['not_ready', 'Secure MCP Tunnel 尚未就緒'],
    ['unavailable', '無法連到 Secure MCP Tunnel'],
    ['not_configured', '未使用 Secure MCP Tunnel（僅雲端 ChatGPT 排程需要）'],
    ['unrecognized', '無法確認 Secure MCP Tunnel 的狀態。'],
  ])('shows the local tunnel state %s alongside database health', async (status, label) => {
    showPage([], true, status)

    const services = within(screen.getByRole('region', { name: '本機服務' }))
    expect(services.getByText('正在檢查 Secure MCP Tunnel。')).toBeVisible()
    expect(await services.findByText(label)).toBeVisible()
    expect(await services.findByText('API 與 PostgreSQL 可用')).toBeVisible()
  })

  it('shows the recorded failure and its stage for today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T00:10:00Z'))
    showPage([failedRun])

    const today = within(screen.getByRole('region', { name: '今日排程' }))
    expect(await today.findByText('執行失敗')).toBeVisible()
    expect(today.getByText('無法確認候選來源是否已使用。')).toBeVisible()

    const history = within(screen.getByRole('region', { name: '最近執行紀錄' }))
    expect(await history.findByText('檢查重複來源')).toBeVisible()
    expect(history.getByText('2026-12-03 08:01:00')).toBeVisible()
    expect(history.queryByRole('link', { name: '查看簡報' })).not.toBeInTheDocument()
  })

  it('keeps the records visible when local schedule preferences are unavailable', async () => {
    showPage([failedRun], false)

    expect(await screen.findByText('無法讀取本機排程設定。')).toBeVisible()
    const latest = within(screen.getByRole('region', { name: '最近一次排程' }))
    expect(await latest.findByText('執行失敗')).toBeVisible()
    const history = within(screen.getByRole('region', { name: '最近執行紀錄' }))
    expect(await history.findByText('檢查重複來源')).toBeVisible()
  })

  it('shows the useful wait state before the expected time with only a manual run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-02T23:59:00Z'))
    showPage([{
      ...failedRun,
      trigger: 'manual',
      startedAt: '2026-12-02T23:57:00.000Z',
      finishedAt: '2026-12-02T23:58:00.000Z',
    }])

    expect(await screen.findByText('尚未到本機設定的執行時間')).toBeVisible()
    expect(screen.getByText('近期沒有排程回報。')).toBeVisible()
    expect(screen.getByText('手動執行')).toBeVisible()
  })

  it('shows platform-neutral guidance when today schedule is due with no report yet', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T01:00:00Z'))
    showPage([])

    const today = within(screen.getByRole('region', { name: '今日排程' }))
    expect(await today.findByText('尚未收到排程回報')).toBeVisible()
    expect(today.getByText('可在排程介面（Antigravity Automation 或 ChatGPT 已排程）查詢觸發情況，或重新整理以取得最新紀錄。')).toBeVisible()
  })

  it('shows a spinner and tracked stage while a run is actively waiting within 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T00:18:00Z'))
    showPage([{
      runId: '00000000-0000-4000-8000-000000000002',
      targetEditionDate: '2026-12-03',
      trigger: 'scheduled',
      startedAt: '2026-12-03T00:00:00.000Z',
      stageUpdatedAt: '2026-12-03T00:05:00.000Z',
      finishedAt: null,
      status: 'running',
      stage: 'collecting_candidates',
      outcome: null,
    }])

    const today = within(screen.getByRole('region', { name: '今日排程' }))
    expect(await today.findByText('執行中')).toBeVisible()
    expect(today.getByText('目前位於「搜尋候選內容」階段，等待回報。')).toBeVisible()

    const history = within(screen.getByRole('region', { name: '最近執行紀錄' }))
    expect(history.getByText('等待回報')).toBeVisible()
    expect(history.getByText('搜尋候選內容')).toBeVisible()
    expect(history.getByText('2026-12-03 08:05:00')).toBeVisible()
    expect(document.querySelectorAll('.run-spinner').length).toBeGreaterThan(0)
  })

  it('shows a static timeout notice instead of a spinner after more than 15 minutes without updates', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T00:21:00Z'))
    showPage([{
      runId: '00000000-0000-4000-8000-000000000003',
      targetEditionDate: '2026-12-03',
      trigger: 'scheduled',
      startedAt: '2026-12-03T00:00:00.000Z',
      stageUpdatedAt: '2026-12-03T00:05:00.000Z',
      finishedAt: null,
      status: 'running',
      stage: 'collecting_candidates',
      outcome: null,
    }])

    const today = within(screen.getByRole('region', { name: '今日排程' }))
    expect(await today.findByText('逾時未回報')).toBeVisible()
    expect(today.getByText('逾時未回報（可能已中斷），最後階段：搜尋候選內容。')).toBeVisible()

    const history = within(screen.getByRole('region', { name: '最近執行紀錄' }))
    expect(history.getByText('逾時未回報（可能已中斷）')).toBeVisible()
    expect(history.queryByText('等待回報')).not.toBeInTheDocument()
    expect(history.getByText('搜尋候選內容')).toBeVisible()
    expect(document.querySelectorAll('.run-spinner')).toHaveLength(0)
  })

  it('clears all run history when clicking the clear button and disables it when empty', async () => {
    const user = userEvent.setup()
    let storedRuns: BriefingRun[] = [failedRun]
    const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/briefing-runs' && init?.method === 'DELETE') {
        storedRuns = []
        return new Response(null, { status: 204 })
      }
      if (path === '/api/briefing-runs') return Response.json(storedRuns)
      if (path === '/api/health') return Response.json({ status: 'ok', database: 'ok' })
      if (path === '/api/tunnel-health') return Response.json({ status: 'not_configured' })
      if (path === '/api/briefing-preferences') return Response.json(preferences)
      return Response.json({ error: { code: 'DATABASE_UNAVAILABLE' } }, { status: 503 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><StatusPage /></MemoryRouter>)

    const history = within(screen.getByRole('region', { name: '最近執行紀錄' }))
    expect(await history.findByText('檢查重複來源')).toBeVisible()
    const clearButton = history.getByRole('button', { name: '刪除全部紀錄' })
    expect(clearButton).toBeEnabled()

    await user.click(clearButton)
    expect(await history.findByText('目前沒有執行紀錄。')).toBeVisible()
    expect(history.getByText('已刪除全部執行紀錄。')).toBeVisible()
    expect(clearButton).toBeDisabled()
  })

  it('shows an error alert if clearing all runs fails', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/briefing-runs' && init?.method === 'DELETE') {
        return Response.json({ error: { code: 'DATABASE_UNAVAILABLE' } }, { status: 503 })
      }
      if (path === '/api/briefing-runs') return Response.json([failedRun])
      if (path === '/api/health') return Response.json({ status: 'ok', database: 'ok' })
      if (path === '/api/tunnel-health') return Response.json({ status: 'not_configured' })
      if (path === '/api/briefing-preferences') return Response.json(preferences)
      return Response.json({ error: { code: 'DATABASE_UNAVAILABLE' } }, { status: 503 })
    }))
    render(<MemoryRouter><StatusPage /></MemoryRouter>)

    const history = within(screen.getByRole('region', { name: '最近執行紀錄' }))
    await history.findByText('檢查重複來源')
    await user.click(history.getByRole('button', { name: '刪除全部紀錄' }))

    expect(await history.findByRole('alert')).toHaveTextContent('無法刪除執行紀錄，請再試一次。')
    expect(history.getByText('檢查重複來源')).toBeVisible()
  })
})
