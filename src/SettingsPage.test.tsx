// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from './App'

const initialPreferences = {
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

function openSettings() {
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>)
}

beforeEach(() => {
  vi.stubEnv('VITE_HIDDEN_CONFERENCE_VENUES', '')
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
  vi.unstubAllEnvs()
})

describe('local briefing settings', () => {
  it('loads, saves, and replaces the form with the canonical API response', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockResolvedValueOnce(response({
        expectedRunTime: '09:30',
        keywords: ['AI agents', '軟體工程'],
        newsPublishLimit: 3,
        researchPublishLimit: 4,
        scheduleTimezone: 'Asia/Tokyo',
      }))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    expect(screen.getByRole('status')).toHaveTextContent('正在載入本機設定')
    expect(await screen.findByRole('heading', { level: 1, name: '本機設定' })).toBeVisible()

    const keywords = screen.getByRole('textbox', { name: '關鍵字' })
    await user.clear(keywords)
    await user.type(keywords, ' AI agents \n\n軟體工程 ')
    await user.clear(screen.getByRole('combobox', { name: '時區' }))
    await user.type(screen.getByRole('combobox', { name: '時區' }), 'Asia/Tokyo')
    await user.clear(screen.getByRole('spinbutton', { name: '研究摘要（最多）' }))
    await user.type(screen.getByRole('spinbutton', { name: '研究摘要（最多）' }), '4')
    await user.clear(screen.getByRole('spinbutton', { name: '科技新聞（最多）' }))
    await user.type(screen.getByRole('spinbutton', { name: '科技新聞（最多）' }), '3')
    await user.clear(screen.getByLabelText('期望執行時間'))
    await user.type(screen.getByLabelText('期望執行時間'), '09:30')
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    expect(keywords).toHaveValue('AI agents\n軟體工程')
    const [, request] = fetchMock.mock.calls[1]
    expect(JSON.parse(request.body)).toEqual({
      expectedRunTime: '09:30',
      keywords: ['AI agents', '軟體工程'],
      newsPublishLimit: 3,
      researchPublishLimit: 4,
      scheduleTimezone: 'Asia/Tokyo',
    })
  })

  it('explains the schedule boundary and copies a Traditional Chinese update instruction', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(initialPreferences)))
    openSettings()

    expect(await screen.findByText('儲存不會自動更改外部排程')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'AAAI' })).toBeEnabled()
    expect(screen.getByText(/實際觸發時間仍由外部排程（Antigravity Automation 或 ChatGPT Scheduled Task）管理/)).toBeVisible()
    expect(screen.getByText(/去重或沒有合適候選時，實際收錄可以更少，不會使用舊內容補滿/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '複製指令' }))

    const { value: instruction } = screen.getByLabelText('每日排程指令（適用 Antigravity / ChatGPT）') as HTMLTextAreaElement
    expect(writeText).toHaveBeenCalledWith(instruction)
    expect(instruction).toContain('請建立或更新名為「每日興趣摘要」的每日排程，將下列步驟用於之後的每日執行。')
    expect(instruction).toContain('每天 08:00（Asia/Taipei）執行。')
    expect(instruction).toMatch(/start_briefing_run[\s\S]+update_briefing_run_stage[\s\S]+get_briefing_preferences[\s\S]+check_briefing_service[\s\S]+check_briefing_sources[\s\S]+publish_briefing/)
    expect(instruction).toContain('collecting_candidates')
    expect(instruction).toContain('回傳 status: "recorded" 且 run.status: "running"')
    expect(instruction).toContain('搜尋成功但無候選時，以 no_new_content 結案。有候選時，使用 check_briefing_sources')
    expect(instruction).toContain('每批檢查 1–40 個互不重複的 URL')
    expect(instruction).toContain('conferenceCandidateLimits')
    expect(instruction).toContain('ICLR https://proceedings.iclr.cc/')
    expect(instruction).toContain('conference: { venue, year, arxivUrl? }')
    expect(instruction).toContain('problem（解決問題）')
    expect(instruction).toContain('method（提出方法）')
    expect(instruction).toContain('呼叫 publish_briefing 時同時傳入 edition 和原 runId')
    expect(instruction).toContain('created 或 unchanged 都已由服務結案')
    expect(instruction).toContain('complete_briefing_run，只傳入原 runId 與對應 outcome')
    expect(instruction).toContain('最多用完全相同的參數重送一次')
    expect(instruction).toContain('發布結果未知')
    for (const outcome of [
      'preferences_unavailable', 'no_keywords', 'service_unavailable', 'search_failed',
      'source_check_failed', 'no_new_content', 'publish_failed',
    ]) {
      expect(instruction).toContain(outcome)
    }
    for (const keyword of initialPreferences.keywords) {
      expect(instruction).not.toContain(keyword)
    }
    expect(await screen.findByText('已複製到剪貼簿。')).toBeVisible()
  })

  it('only copies the last saved canonical preferences', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockResolvedValueOnce(response({
        ...initialPreferences,
        expectedRunTime: '09:30',
        researchPublishLimit: 4,
      }))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const time = await screen.findByLabelText('期望執行時間')
    const researchLimit = screen.getByRole('spinbutton', { name: '研究摘要（最多）' })
    await user.click(screen.getByRole('button', { name: '複製指令' }))
    expect(await screen.findByText('已複製到剪貼簿。')).toBeVisible()

    await user.clear(time)
    await user.type(time, '09:30')
    await user.clear(researchLimit)
    await user.type(researchLimit, '4')

    expect(screen.queryByText('已複製到剪貼簿。')).not.toBeInTheDocument()
    expect(screen.getByText('請先儲存變更，再複製排程指令。')).toBeVisible()
    expect(screen.getByRole('button', { name: '複製指令' })).toBeDisabled()
    expect((screen.getByLabelText('每日排程指令（適用 Antigravity / ChatGPT）') as HTMLTextAreaElement).value)
      .toContain('每天 08:00（Asia/Taipei）執行。')
    expect((screen.getByLabelText('每日排程指令（適用 Antigravity / ChatGPT）') as HTMLTextAreaElement).value)
      .toContain('conferencePublishLimits 為各會議獨立的硬上限')

    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    expect(screen.getByRole('button', { name: '複製指令' })).toBeEnabled()
    expect((screen.getByLabelText('每日排程指令（適用 Antigravity / ChatGPT）') as HTMLTextAreaElement).value)
      .toContain('每天 09:30（Asia/Taipei）執行。')
    expect((screen.getByLabelText('每日排程指令（適用 Antigravity / ChatGPT）') as HTMLTextAreaElement).value)
      .toContain('researchCandidateLimit 與 newsCandidateLimit')
  })

  it('locks editable fields while a save request is in flight', async () => {
    const user = userEvent.setup()
    let resolveSave: ((value: Response) => void) | undefined
    const pendingSave = new Promise<Response>((resolve) => {
      resolveSave = resolve
    })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockReturnValueOnce(pendingSave)
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const keywords = await screen.findByRole('textbox', { name: '關鍵字' })
    await user.type(keywords, '\nPostgreSQL')
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(keywords).toBeDisabled()
    expect(screen.getByRole('spinbutton', { name: '研究摘要（最多）' })).toBeDisabled()
    expect(screen.getByRole('spinbutton', { name: '科技新聞（最多）' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'ACL' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: '時區' })).toBeDisabled()
    expect(screen.getByLabelText('期望執行時間')).toBeDisabled()
    expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()

    resolveSave?.(response({
      ...initialPreferences,
      keywords: [...initialPreferences.keywords, 'PostgreSQL'],
    }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    expect(keywords).toBeEnabled()
  })

  it('allows an empty keyword list', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockResolvedValueOnce(response({ ...initialPreferences, keywords: [] }))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const keywords = await screen.findByRole('textbox', { name: '關鍵字' })
    await user.clear(keywords)
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    const [, request] = fetchMock.mock.calls[1]
    expect(JSON.parse(request.body).keywords).toEqual([])
  })

  it('accepts zero for one publish limit but rejects two zero limits', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockResolvedValueOnce(response({
        ...initialPreferences,
        newsPublishLimit: 2,
        researchPublishLimit: 0,
      }))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const researchLimit = await screen.findByRole('spinbutton', { name: '研究摘要（最多）' })
    const newsLimit = screen.getByRole('spinbutton', { name: '科技新聞（最多）' })
    expect(researchLimit).toHaveAttribute('min', '0')
    expect(researchLimit).toHaveAttribute('max', '10')
    expect(newsLimit).toHaveAttribute('min', '0')
    expect(newsLimit).toHaveAttribute('max', '10')

    await user.clear(researchLimit)
    await user.type(researchLimit, '0')
    await user.clear(newsLimit)
    await user.type(newsLimit, '0')

    expect(screen.getByRole('alert')).toHaveTextContent('至少一種內容的每日收錄上限必須大於 0。')
    expect(researchLimit).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await user.clear(newsLimit)
    await user.type(newsLimit, '2')
    expect(screen.queryByText('至少一種內容的每日收錄上限必須大於 0。')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    const [, request] = fetchMock.mock.calls[1]
    expect(JSON.parse(request.body)).toMatchObject({
      newsPublishLimit: 2,
      researchPublishLimit: 0,
    })
  })

  it('saves independent conference limits and allows conferences as the only enabled sources', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockResolvedValueOnce(response({
        ...initialPreferences,
        newsPublishLimit: 0,
        researchPublishLimit: 0,
        conferencePublishLimits: { ACL: 10, ICML: 4 },
      }))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const acl = await screen.findByRole('checkbox', { name: 'ACL' })
    const icml = screen.getByRole('checkbox', { name: 'ICML' })
    const aclLimit = screen.getByRole('spinbutton', { name: 'ACL 每日收錄上限' })
    const icmlLimit = screen.getByRole('spinbutton', { name: 'ICML 每日收錄上限' })
    expect(aclLimit).toBeDisabled()
    await user.click(acl)
    await user.click(icml)
    expect(aclLimit).toHaveValue(10)
    expect(icmlLimit).toHaveValue(10)
    await user.clear(icmlLimit)
    await user.type(icmlLimit, '11')
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await user.clear(icmlLimit)
    await user.type(icmlLimit, '4')
    const researchLimit = screen.getByRole('spinbutton', { name: '研究摘要（最多）' })
    const newsLimit = screen.getByRole('spinbutton', { name: '科技新聞（最多）' })
    await user.clear(researchLimit)
    await user.type(researchLimit, '0')
    await user.clear(newsLimit)
    await user.type(newsLimit, '0')
    expect(screen.getByRole('button', { name: '複製指令' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    expect(aclLimit).toHaveValue(10)
    expect(icmlLimit).toHaveValue(4)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      researchPublishLimit: 0,
      newsPublishLimit: 0,
      conferencePublishLimits: { ACL: 10, ICML: 4 },
    })
  })

  it('explicitly clears a saved conference limit when its last selection is unchecked', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ ...initialPreferences, conferencePublishLimits: { KDD: 5 } }))
      .mockResolvedValueOnce(response(initialPreferences))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const kdd = await screen.findByRole('checkbox', { name: 'KDD' })
    expect(kdd).toBeChecked()
    expect(screen.getByRole('spinbutton', { name: 'KDD 每日收錄上限' })).toHaveValue(5)
    await user.click(kdd)
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    expect(kdd).not.toBeChecked()
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ conferencePublishLimits: {} })
  })

  it('hides locally excluded venues only after their saved limits are cleared', async () => {
    vi.stubEnv('VITE_HIDDEN_CONFERENCE_VENUES', 'AAAI, EMNLP')
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ ...initialPreferences, conferencePublishLimits: { AAAI: 5, ACL: 3 } }))
      .mockResolvedValueOnce(response({ ...initialPreferences, conferencePublishLimits: { ACL: 3 } }))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    const aaai = await screen.findByRole('checkbox', { name: 'AAAI' })
    const instruction = screen.getByLabelText('每日排程指令（適用 Antigravity / ChatGPT）') as HTMLTextAreaElement
    expect(aaai).toBeChecked()
    expect(instruction.value).toContain('AAAI')
    expect(screen.queryByRole('checkbox', { name: 'EMNLP' })).not.toBeInTheDocument()
    expect(instruction.value).not.toContain('EMNLP')
    await user.click(aaai)
    expect(aaai).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByText('本機設定已儲存。')).toBeVisible()
    expect(screen.queryByRole('checkbox', { name: 'AAAI' })).not.toBeInTheDocument()
    expect(instruction.value).not.toContain('AAAI')
    expect(screen.getByRole('checkbox', { name: 'ICLR' })).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: 'ACL' })).toBeChecked()
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).conferencePublishLimits).toEqual({ ACL: 3 })
  })

  it('retries a failed initial load', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ error: { code: 'DATABASE_UNAVAILABLE' } }, 503))
      .mockResolvedValueOnce(response(initialPreferences))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    expect(await screen.findByRole('alert')).toHaveTextContent('無法載入本機設定')
    await user.click(screen.getByRole('button', { name: '重試' }))

    expect(await screen.findByRole('heading', { level: 1, name: '本機設定' })).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('shows a controlled error when saving fails', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(initialPreferences))
      .mockResolvedValueOnce(response({ error: { code: 'INVALID_BRIEFING_PREFERENCES' } }, 422))
    vi.stubGlobal('fetch', fetchMock)
    openSettings()

    await screen.findByRole('heading', { level: 1, name: '本機設定' })
    await user.click(screen.getByRole('button', { name: '儲存本機設定' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('無法儲存設定')
  })
})
