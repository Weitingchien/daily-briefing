// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { editions } from './briefings'
import { ResearchReaderPage } from './ResearchReaderPage'

const fakePdfDoc = {
  numPages: 1,
  destroy: vi.fn().mockResolvedValue(undefined),
  getPage: vi.fn().mockResolvedValue({
    getViewport: () => ({ width: 595, height: 842, scale: 1.25, viewBox: [0, 0, 595, 842] }),
    render: () => ({ cancel: vi.fn(), promise: Promise.resolve() }),
    getTextContent: vi.fn().mockResolvedValue({
      items: [
        { str: 'Freehand provides a shell, memory, and a meter.', transform: [10, 0, 0, 10, 72, 740], width: 280, height: 10 },
        { str: 'It reduces average inference cost by 49%.', transform: [10, 0, 0, 10, 72, 722], width: 250, height: 10 },
      ],
      styles: {},
    }),
  }),
}

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  TextLayer: class {
    render() {
      return Promise.resolve()
    }
    cancel() {}
  },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve(fakePdfDoc),
    destroy: vi.fn().mockResolvedValue(undefined),
  })),
}))

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/mock-worker.mjs' }))

const edition = editions[0]
const paper = edition.research[0]
const validPdfBytes = new Uint8Array(Buffer.from('%PDF-1.4\n%%EOF'))

function openReader() {
  render(
    <MemoryRouter initialEntries={[`/research/${edition.date}/${paper.id}/read`]}>
      <Routes>
        <Route path="/research/:date/:id/read" element={<ResearchReaderPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ResearchReaderPage', () => {
  it('loads the proxied PDF, lets the user add a page note and reading notes, and persists via PUT', async () => {
    const user = userEvent.setup()
    let savedPayload: unknown = null
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) {
        return Response.json(edition)
      }
      if (url === `/api/briefings/${edition.date}/research/${paper.id}/annotations` && init?.method === 'PUT') {
        savedPayload = JSON.parse(String(init.body))
        return Response.json({ ...(savedPayload as Record<string, unknown>), updatedAt: '2026-12-07T08:00:00.000Z' })
      }
      if (url === `/api/briefings/${edition.date}/research/${paper.id}/annotations`) {
        return Response.json({ notes: '', highlights: [], pageNotes: [], updatedAt: null })
      }
      if (url === `/api/briefings/${edition.date}/research/${paper.id}/pdf`) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    openReader()

    expect(await screen.findByRole('heading', { level: 1, name: paper.title })).toBeVisible()
    expect(await screen.findByText(/共 1 頁/)).toBeVisible()

    // Switch to page-note mode and place a note on page 1.
    await user.click(screen.getByRole('button', { name: '頁面註解' }))
    const pageEl = document.querySelector('.pdf-page') as HTMLElement
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 595, bottom: 842, width: 595, height: 842, toJSON: () => ({}),
    })
    fireEvent.click(pageEl, { clientX: 200, clientY: 300 })

    const noteDialog = await screen.findByRole('dialog', { name: '新增第 1 頁註解' })
    await user.type(within(noteDialog).getByLabelText('新增第 1 頁註解'), '這裡的實驗設計很關鍵')
    await user.click(within(noteDialog).getByRole('button', { name: '加入註解' }))

    expect(await screen.findByText('這裡的實驗設計很關鍵')).toBeVisible()
    expect(savedPayload).toMatchObject({
      pageNotes: [expect.objectContaining({ page: 1, text: '這裡的實驗設計很關鍵' })],
    })

    // Type personal reading notes and save.
    const notesBox = screen.getByLabelText('個人閱讀筆記（支援 Markdown）')
    await user.type(notesBox, '總結：適合延伸到本機排程。')
    await user.click(screen.getByRole('button', { name: '儲存筆記' }))

    expect(await screen.findByText('已儲存至本機資料庫。')).toBeVisible()
    expect(savedPayload).toMatchObject({
      notes: '總結：適合延伸到本機排程。',
    })
  })

  it('offers original link and local PDF upload fallback when upstream blocks the proxy', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({ notes: '', highlights: [], pageNotes: [], updatedAt: null })
      }
      if (url.endsWith('/pdf')) {
        return Response.json({ error: { code: 'PDF_UPSTREAM_BLOCKED' } }, { status: 502 })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByRole('heading', { name: '無法自動載入論文 PDF' })).toBeVisible()
    expect(screen.getByText(/拒絕直接下載/)).toBeVisible()
    expect(screen.getAllByRole('link', { name: /開啟原文網頁/ })[0]).toHaveAttribute('href', paper.url)
    expect(screen.getByRole('button', { name: '匯出已標註 PDF' })).toBeDisabled()

    // Upload a local PDF file to recover in-page reading.
    const fileInput = screen.getByLabelText('選擇本機 PDF 檔案')
    const localPdf = new File([validPdfBytes], 'local-paper.pdf', { type: 'application/pdf' })
    await user.upload(fileInput, localPdf)

    expect(await screen.findByText(/來源：本機上傳 PDF/)).toBeVisible()
    expect(screen.getByRole('button', { name: '匯出已標註 PDF' })).toBeEnabled()
  })

  it('supports drag-to-pan scrolling and fit-width zoom toggle', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({ notes: '', highlights: [], pageNotes: [], updatedAt: null })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByText(/共 1 頁/)).toBeVisible()

    const fitButton = screen.getByRole('button', { name: '符合寬度' })
    expect(fitButton).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '放大' }))
    expect(fitButton).toHaveAttribute('aria-pressed', 'false')

    await user.click(fitButton)
    expect(fitButton).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '拖曳平移' }))
    const viewport = screen.getByLabelText('PDF 頁面捲動檢視區')
    viewport.scrollLeft = 40
    viewport.scrollTop = 20

    fireEvent.mouseDown(viewport, { button: 0, clientX: 300, clientY: 200 })
    fireEvent.mouseMove(window, { clientX: 180, clientY: 140 })
    fireEvent.mouseUp(window)

    expect(viewport.scrollLeft).toBe(160)
    expect(viewport.scrollTop).toBe(80)
  })

  it('translates a highlighted quote into Traditional Chinese with phrase breakdown and persists via PUT', async () => {
    const user = userEvent.setup()
    let savedPayload: unknown = null

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations') && init?.method === 'PUT') {
        savedPayload = JSON.parse(String(init.body))
        return Response.json({ ...(savedPayload as Record<string, unknown>), updatedAt: '2026-12-08T10:00:00.000Z' })
      }
      if (url.endsWith('/annotations')) {
        return Response.json({
          notes: '',
          highlights: [
            {
              id: 'hl-1',
              page: 1,
              color: 'yellow',
              quote: 'The Bitter Lesson holds that knowledge we build into AI systems is eventually outgrown by general methods.',
              comment: '',
              rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.03 }],
            },
          ],
          pageNotes: [],
          updatedAt: '2026-12-08T09:00:00.000Z',
        })
      }
      if (url.endsWith('/translate') && init?.method === 'POST') {
        return Response.json({
          targetLanguage: 'zh-TW',
          translatedText: '「苦澀的教訓」主張，內建於 AI 系統中的知識終將被通用方法超越。',
          phrases: [
            {
              phrase: 'holds that',
              meaning: '主張、認為',
              note: '學術語境中常用於引出理論觀點。',
            },
            {
              phrase: 'outgrown by',
              meaning: '被……超越或淘汰',
            },
          ],
          translatedAt: '2026-12-08T10:00:00.000Z',
        })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByText(/The Bitter Lesson holds that/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '翻譯' }))

    expect(await screen.findByText('「苦澀的教訓」主張，內建於 AI 系統中的知識終將被通用方法超越。')).toBeVisible()
    expect(screen.getByText('holds that')).toBeVisible()
    expect(screen.getByText(/主張、認為/)).toBeVisible()
    expect(screen.getByRole('button', { name: '重新翻譯' })).toBeVisible()
    expect(savedPayload).toMatchObject({
      highlights: [
        expect.objectContaining({
          id: 'hl-1',
          translation: expect.objectContaining({
            targetLanguage: 'zh-TW',
            translatedText: '「苦澀的教訓」主張，內建於 AI 系統中的知識終將被通用方法超越。',
          }),
        }),
      ],
    })
  })

  it('plays and stops Kokoro-82M speech audio from the speech button next to delete', async () => {
    const user = userEvent.setup()
    const wavBytes = new Uint8Array(64)
    wavBytes.set(Buffer.from('RIFF'), 0)
    wavBytes.set(Buffer.from('WAVE'), 8)

    let speechCalls = 0
    const playSpy = vi.fn().mockResolvedValue(undefined)
    const pauseSpy = vi.fn()
    vi.stubGlobal('Audio', class {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      play = playSpy
      pause = pauseSpy
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-kokoro-wav')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({
          notes: '',
          highlights: [
            {
              id: 'hl-speech',
              page: 1,
              color: 'yellow',
              quote: 'Reinforcement learning improves reasoning.',
              comment: '',
              rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.03 }],
            },
          ],
          pageNotes: [],
          updatedAt: '2026-12-08T09:00:00.000Z',
        })
      }
      if (url.endsWith('/speech') && init?.method === 'POST') {
        speechCalls += 1
        return new Response(wavBytes, { status: 200, headers: { 'Content-Type': 'audio/wav' } })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    const speakBtn = await screen.findByRole('button', { name: '朗讀第 1 頁英文重點' })
    await user.click(speakBtn)

    expect(await screen.findByRole('button', { name: '停止朗讀第 1 頁英文重點' })).toBeVisible()
    expect(speechCalls).toBe(1)
    expect(playSpy).toHaveBeenCalledTimes(1)

    // Clicking again stops playback; clicking a third time replays from client cache without a second POST.
    await user.click(screen.getByRole('button', { name: '停止朗讀第 1 頁英文重點' }))
    expect(pauseSpy).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '朗讀第 1 頁英文重點' }))
    expect(speechCalls).toBe(1)
    expect(playSpy).toHaveBeenCalledTimes(2)
  })

  it('orders highlights newest-first by default and toggles to page order', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({
          notes: '',
          highlights: [
            {
              id: 'hl-older',
              page: 1,
              color: 'yellow',
              quote: 'First older sentence.',
              comment: '',
              rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.03 }],
            },
            {
              id: 'hl-newer',
              page: 2,
              color: 'green',
              quote: 'Second newer sentence.',
              comment: '',
              rects: [{ x: 0.1, y: 0.3, width: 0.5, height: 0.03 }],
            },
          ],
          pageNotes: [],
          updatedAt: '2026-12-08T09:00:00.000Z',
        })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByText('Second newer sentence.')).toBeVisible()
    const quotesBefore = Array.from(document.querySelectorAll('.reader-annotation-card blockquote'))
      .map((el) => el.textContent)
    expect(quotesBefore).toEqual(['Second newer sentence.', 'First older sentence.'])

    await user.click(screen.getByRole('button', { name: '最新在前' }))
    expect(screen.getByRole('button', { name: '依頁碼' })).toBeVisible()
    const quotesAfter = Array.from(document.querySelectorAll('.reader-annotation-card blockquote'))
      .map((el) => el.textContent)
    expect(quotesAfter).toEqual(['First older sentence.', 'Second newer sentence.'])
  })

  it('switches PDF reading appearance across light, sepia, and dark modes and remembers preference', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({ notes: '', highlights: [], pageNotes: [], updatedAt: null })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    const pdfPane = await screen.findByLabelText('論文 PDF 檢視區')
    expect(pdfPane).toHaveClass('pdf-appearance--light')
    expect(screen.getByRole('button', { name: '原色' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '護眼暖紙' }))
    expect(pdfPane).toHaveClass('pdf-appearance--sepia')
    expect(window.localStorage.getItem('daily-briefing:pdf-appearance')).toBe('sepia')

    await user.click(screen.getByRole('button', { name: '深色' }))
    expect(pdfPane).toHaveClass('pdf-appearance--dark')
    expect(window.localStorage.getItem('daily-briefing:pdf-appearance')).toBe('dark')
  })

  it('changes an existing highlight color from its card swatches and persists via PUT', async () => {
    const user = userEvent.setup()
    let savedPayload: unknown = null

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations') && init?.method === 'PUT') {
        savedPayload = JSON.parse(String(init.body))
        return Response.json({ ...(savedPayload as Record<string, unknown>), updatedAt: '2026-12-09T05:00:00.000Z' })
      }
      if (url.endsWith('/annotations')) {
        return Response.json({
          notes: '',
          highlights: [
            {
              id: 'hl-recolor',
              page: 1,
              color: 'yellow',
              quote: 'Recolor this sentence.',
              comment: '',
              rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.03 }],
            },
          ],
          pageNotes: [],
          updatedAt: '2026-12-09T04:00:00.000Z',
        })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByText('Recolor this sentence.')).toBeVisible()
    const card = screen.getByText('Recolor this sentence.').closest('li') as HTMLElement
    expect(card).toHaveClass('reader-annotation-card--yellow')

    await user.click(within(card).getByRole('button', { name: '改為藍色螢光筆' }))

    expect(card).toHaveClass('reader-annotation-card--blue')
    expect(savedPayload).toMatchObject({
      highlights: [expect.objectContaining({ id: 'hl-recolor', color: 'blue' })],
    })
  })

  it('asks paper Q&A with selectable effort and draws an outline box (not highlight) on citation click', async () => {
    const user = userEvent.setup()
    let postedQaBody: unknown = null

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url === '/api/research-qa/models') {
        return Response.json({
          defaultModelId: 'gemini-4-neon',
          defaultModelLabel: 'Gemini 4 Neon',
          models: [
            { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
          ],
        })
      }
      if (url.endsWith('/annotations')) {
        return Response.json({ notes: '', highlights: [], pageNotes: [], updatedAt: null })
      }
      if (url.endsWith('/qa') && init?.method === 'POST') {
        postedQaBody = JSON.parse(String(init.body))
        return Response.json({
          conversationId: 'conv-ui-1',
          indexedPages: 1,
          indexedLines: 2,
          skippedReferences: true,
          messages: [
            {
              id: 'turn-1',
              question: '這篇論文降低多少成本？',
              answer: '平均降低 49% 推論成本 [1]。',
              citations: [
                {
                  index: 1,
                  page: 1,
                  lineStart: 2,
                  lineEnd: 2,
                  quote: 'It reduces average inference cost by 49%.',
                  explanation: '第 1 頁第 2 行直接指出成本降低 49%。',
                },
              ],
              effort: 'medium',
              model: 'Gemini 4 Hydrogen',
              askedAt: '2026-12-09T09:00:00.000Z',
            },
          ],
          updatedAt: '2026-12-09T09:00:00.000Z',
        })
      }
      if (url.endsWith('/qa/turn-1') && init?.method === 'DELETE') {
        return Response.json({
          conversationId: 'conv-ui-1',
          indexedPages: 1,
          indexedLines: 2,
          skippedReferences: true,
          messages: [],
          updatedAt: '2026-12-09T09:05:00.000Z',
        })
      }
      if (url.endsWith('/qa')) {
        return Response.json({
          conversationId: null,
          indexedPages: 0,
          indexedLines: 0,
          skippedReferences: false,
          messages: [],
          updatedAt: null,
        })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByText(/共 1 頁/)).toBeVisible()
    // Four-part summary stays visible above the side tabs; default tab is 筆記與標註.
    expect(screen.getByText('論文四段重點速覽')).toBeVisible()
    expect(screen.getByRole('tab', { name: /筆記與標註/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: '閱讀筆記' })).toBeVisible()

    // Switch to 論文問答 tab.
    await user.click(screen.getByRole('tab', { name: /論文問答/ }))
    expect(screen.getByText('論文四段重點速覽')).toBeVisible()
    expect(screen.queryByRole('heading', { name: '閱讀筆記' })).not.toBeInTheDocument()

    const modelSelect = await screen.findByRole('combobox', { name: '論文問答使用模型' })
    expect(within(modelSelect).getByRole('option', { name: '預設（Gemini 4 Neon）' })).toBeInTheDocument()
    await user.selectOptions(modelSelect, 'gemini-4-hydrogen')
    await user.click(screen.getByRole('button', { name: '中 (medium)' }))
    await user.type(screen.getByLabelText('向這篇論文提問'), '這篇論文降低多少成本？')
    await user.click(screen.getByRole('button', { name: '送出提問' }))

    expect(await screen.findByText(/平均降低 49% 推論成本/)).toBeVisible()
    expect(screen.getByText('Gemini 4 Hydrogen · medium')).toBeVisible()
    expect(screen.getByRole('tab', { name: /論文問答/ })).toHaveTextContent('1')
    expect(postedQaBody).toMatchObject({
      question: '這篇論文降低多少成本？',
      effort: 'medium',
      model: 'gemini-4-hydrogen',
      documentText: expect.stringContaining('[P1-L2] It reduces average inference cost by 49%.'),
    })

    // Click citation card -> renders pure outline box in .pdf-citation-layer (not .pdf-highlight-layer).
    await user.click(screen.getByRole('button', { name: /\[1\] 第 1 頁・第 2 行/ }))
    expect(document.querySelectorAll('.pdf-citation-outline-box')).toHaveLength(1)
    expect(document.querySelectorAll('.pdf-highlight-rect')).toHaveLength(0)

    // Clicking "清除外框" removes the outline box cleanly.
    await user.click(screen.getByRole('button', { name: '清除外框' }))
    expect(document.querySelectorAll('.pdf-citation-outline-box')).toHaveLength(0)

    // Clicking the delete button on the Q&A turn removes it and clears any active citation outline.
    await user.click(screen.getByRole('button', { name: /\[1\] 第 1 頁・第 2 行/ }))
    expect(document.querySelectorAll('.pdf-citation-outline-box')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: '刪除問答「這篇論文降低多少成本？」' }))
    expect(screen.queryByText(/平均降低 49% 推論成本/)).not.toBeInTheDocument()
    expect(document.querySelectorAll('.pdf-citation-outline-box')).toHaveLength(0)

    // Keyboard arrow switches cleanly back to 筆記與標註 while keeping 論文四段重點速覽 visible.
    const qaTab = screen.getByRole('tab', { name: /論文問答/ })
    qaTab.focus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: /筆記與標註/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: '閱讀筆記' })).toBeVisible()
    expect(screen.getByText('論文四段重點速覽')).toBeVisible()
  })

  it('toggles the star favorite button next to the paper title and records reading activity on open', async () => {
    const user = userEvent.setup()
    let openedRecorded = false
    let favoriteState = false

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({ notes: '', highlights: [], pageNotes: [], updatedAt: null })
      }
      if (url.endsWith('/qa/turn-1') && init?.method === 'DELETE') {
        return Response.json({
          conversationId: 'conv-ui-1',
          indexedPages: 1,
          indexedLines: 2,
          skippedReferences: true,
          messages: [],
          updatedAt: '2026-12-09T09:05:00.000Z',
        })
      }
      if (url.endsWith('/qa')) {
        return Response.json({
          conversationId: null,
          indexedPages: 0,
          indexedLines: 0,
          skippedReferences: false,
          messages: [],
          updatedAt: null,
        })
      }
      if (url.endsWith('/opened') && init?.method === 'POST') {
        openedRecorded = true
        return Response.json({
          isFavorite: favoriteState,
          favoritedAt: null,
          lastOpenedAt: '2026-12-11T04:00:00.000Z',
        })
      }
      if (url.endsWith('/favorite') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { isFavorite: boolean }
        favoriteState = body.isFavorite
        return Response.json({
          isFavorite: favoriteState,
          favoritedAt: favoriteState ? '2026-12-11T04:05:00.000Z' : null,
          lastOpenedAt: '2026-12-11T04:00:00.000Z',
        })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    const starButton = await screen.findByRole('button', { name: '加入收藏' })
    expect(openedRecorded).toBe(true)
    expect(starButton).toHaveAttribute('aria-pressed', 'false')

    await user.click(starButton)
    const favoritedButton = await screen.findByRole('button', { name: '取消收藏這篇論文' })
    expect(favoritedButton).toHaveAttribute('aria-pressed', 'true')
    expect(favoriteState).toBe(true)
  })

  it('shows clear guidance when backend speech fallback returns 503 SPEECH_UNAVAILABLE', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({
          notes: '',
          highlights: [
            {
              id: 'hl-speech-unavail',
              page: 1,
              color: 'yellow',
              quote: 'Reinforcement learning improves reasoning.',
              comment: '',
              rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.03 }],
            },
          ],
          pageNotes: [],
          updatedAt: '2026-12-08T09:00:00.000Z',
        })
      }
      if (url.endsWith('/speech') && init?.method === 'POST') {
        return Response.json(
          { error: { code: 'SPEECH_UNAVAILABLE', message: 'Backend Kokoro unavailable.' } },
          { status: 503 },
        )
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    await user.click(await screen.findByRole('button', { name: '朗讀第 1 頁英文重點' }))
    expect(await screen.findByText(/瀏覽器 WebGPU／WASM 語音引擎無法初始化，且目前執行環境未啟用後端 CPU 語音備援/)).toBeVisible()
  })

  it('shows cross-platform agy CLI guidance for TRANSLATE_UNAVAILABLE and QA_UNAVAILABLE', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/briefings/${edition.date}`) return Response.json(edition)
      if (url.endsWith('/annotations')) {
        return Response.json({
          notes: '',
          highlights: [
            {
              id: 'hl-tr-unavail',
              page: 1,
              color: 'yellow',
              quote: 'The Bitter Lesson holds true.',
              comment: '',
              rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.03 }],
            },
          ],
          pageNotes: [],
          updatedAt: '2026-12-08T09:00:00.000Z',
        })
      }
      if (url.endsWith('/translate') && init?.method === 'POST') {
        return Response.json(
          { error: { code: 'TRANSLATE_UNAVAILABLE', message: 'agy missing' } },
          { status: 503 },
        )
      }
      if (url.endsWith('/qa') && init?.method === 'POST') {
        return Response.json(
          { error: { code: 'QA_UNAVAILABLE', message: 'agy missing' } },
          { status: 503 },
        )
      }
      if (url.endsWith('/qa')) {
        return Response.json({
          conversationId: null,
          indexedPages: 1,
          indexedLines: 2,
          skippedReferences: false,
          messages: [],
          updatedAt: null,
        })
      }
      if (url.endsWith('/api/research-qa/models')) {
        return Response.json({
          defaultModelId: 'gemini-4-neon',
          defaultModelLabel: 'Gemini 4 Neon',
          models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }],
        })
      }
      if (url.endsWith('/pdf')) {
        return new Response(validPdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({ error: { code: 'BRIEFING_NOT_FOUND' } }, { status: 404 })
    }))

    openReader()

    expect(await screen.findByText(/The Bitter Lesson holds true\./)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '翻譯' }))
    expect(await screen.findByText('本機 agy CLI 無法使用或尚未登入，請先確認本機（或 WSL）的 agy CLI 已安裝並登入。')).toBeVisible()

    await user.click(screen.getByRole('tab', { name: /論文問答/ }))
    await user.type(await screen.findByLabelText('向這篇論文提問'), 'What is this paper about?')
    await user.click(screen.getByRole('button', { name: '送出提問' }))
    expect(await screen.findAllByText('本機 agy CLI 無法使用或尚未登入，請先確認本機（或 WSL）的 agy CLI 已安裝並登入。')).not.toHaveLength(0)
  })
})
