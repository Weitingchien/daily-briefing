// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from './App'
import { editions } from './briefings'
import type { Edition } from './briefings'

interface ApiFixtures {
  dates?: Record<string, Edition | null>
  latest?: Edition | null
  list?: Edition[]
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  })
}

function installApi(fixtures: ApiFixtures = {}): ReturnType<typeof vi.fn> {
  const latest = fixtures.latest === undefined ? editions[0] : fixtures.latest
  const list = fixtures.list ?? editions
  const dates = fixtures.dates ?? Object.fromEntries(
    editions.map((edition) => [edition.date, edition]),
  )
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const rawUrl = input instanceof Request ? input.url : input.toString()
    const { pathname } = new URL(rawUrl, 'http://example.test')

    if (pathname === '/api/briefings/latest') {
      return latest ? response(latest) : response({ error: { code: 'BRIEFING_NOT_FOUND' } }, 404)
    }
    if (pathname === '/api/briefings') return response(list)

    const match = /^\/api\/briefings\/(\d{4}-\d{2}-\d{2})$/.exec(pathname)
    if (match && dates[match[1]]) return response(dates[match[1]])
    return response({ error: { code: 'BRIEFING_NOT_FOUND' } }, 404)
  })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function openPage(path: string) {
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

const conferenceEdition: Edition = {
  ...editions[0],
  research: [
    ...editions[0].research,
    {
      ...editions[0].research[0],
      id: 'fixture-acl-research',
      title: '頂會論文測試',
      category: '會議論文',
      url: 'https://aclanthology.org/2026.acl-long.123/',
      conference: { venue: 'ACL', year: 2026, arxivUrl: 'https://arxiv.org/abs/2605.00001v2' },
    },
  ],
}

beforeEach(() => {
  installApi()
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
})

describe('Daily Briefing', () => {
  it('shows formally published conference research as its own daily topic', async () => {
    installApi({ latest: conferenceEdition })
    openPage('/')

    expect(await screen.findByRole('heading', { name: '正式發表的頂會論文' })).toBeVisible()
    expect(screen.getByRole('link', { name: '頂會論文測試' })).toHaveAttribute('href', '/research#fixture-acl-research')
    expect(screen.getByText('ACL 2026')).toBeVisible()
  })

  it('filters research by conference and shows formal and preprint links', async () => {
    const user = userEvent.setup()
    installApi({ list: [conferenceEdition] })
    openPage('/research')

    await user.selectOptions(await screen.findByLabelText('依會議篩選'), 'ACL')
    const [paper] = screen.getAllByRole('article')
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(within(paper).getByText('ACL 2026')).toBeVisible()
    expect(within(paper).getByRole('link', { name: '閱讀正式論文' })).toHaveAttribute('href', 'https://aclanthology.org/2026.acl-long.123/')
    expect(within(paper).getByRole('link', { name: '查看 arXiv 版本' })).toHaveAttribute('href', 'https://arxiv.org/abs/2605.00001v2')
    await user.click(screen.getByRole('button', { name: '全部' }))
    expect(screen.getAllByRole('article')).toHaveLength(conferenceEdition.research.length)
  })

  it('renders problem and method ahead of finding and limitation when provided, and hides them on legacy items', async () => {
    const structuredEdition: Edition = {
      ...editions[0],
      research: [
        {
          ...editions[0].research[0],
          problem: '現有框架預先寫死工作流與逾時，限制前沿模型發揮。',
          method: '僅提供 shell、自有記憶與計量器，讓模型動態規劃。',
        },
        ...editions[0].research.slice(1),
      ],
    }
    installApi({ list: [structuredEdition, editions[1]] })
    openPage('/research')

    const articles = await screen.findAllByRole('article')
    expect(articles.length).toBeGreaterThanOrEqual(2)

    const structured = within(articles[0])
    expect(structured.getByText('解決問題')).toBeVisible()
    expect(structured.getByText('現有框架預先寫死工作流與逾時，限制前沿模型發揮。')).toBeVisible()
    expect(structured.getByText('提出方法')).toBeVisible()
    expect(structured.getByText('僅提供 shell、自有記憶與計量器，讓模型動態規劃。')).toBeVisible()
    expect(structured.getByText('主要發現')).toBeVisible()
    expect(structured.getByText('研究限制')).toBeVisible()

    const legacy = within(articles[1])
    expect(legacy.queryByText('解決問題')).not.toBeInTheDocument()
    expect(legacy.queryByText('提出方法')).not.toBeInTheDocument()
    expect(legacy.getByText('主要發現')).toBeVisible()
    expect(legacy.getByText('研究限制')).toBeVisible()
  })

  it('loads the latest edition with its highlights', async () => {
    openPage('/')

    expect(screen.getByRole('status')).toHaveTextContent('正在載入簡報')
    expect(await screen.findByRole('heading', { level: 1, name: '今日簡報' })).toBeVisible()
    const highlights = screen.getByRole('region', { name: '今日重點' })
    expect(within(highlights).getAllByRole('article')).toHaveLength(3)
    expect(within(highlights).getByRole('link', { name: '閱讀研究' })).toHaveAttribute(
      'href',
      '/research#deepseek-r1',
    )
  })

  it('renders an edition with one highlight', async () => {
    installApi({
      latest: { ...editions[0], highlights: [editions[0].highlights[0]] },
    })
    openPage('/')

    const highlights = await screen.findByRole('region', { name: '今日重點' })
    expect(within(highlights).getAllByRole('article')).toHaveLength(1)
  })

  it('keeps a conference article available for retry when its deletion fails', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (
      init?.method === 'DELETE'
        ? response({ error: { code: 'DATABASE_UNAVAILABLE' } }, 503)
        : response([conferenceEdition])
    ))
    vi.stubGlobal('fetch', fetchMock)
    openPage('/research?category=會議論文&venue=ACL')

    const card = await screen.findByRole('article')
    const button = within(card).getByRole('button', { name: /刪除/ })
    await user.click(button)
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(within(card).getByRole('heading', { name: '頂會論文測試' })).toBeVisible()
    expect(button).toBeEnabled()
    const deletion = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE')
    expect(deletion?.[0]).toBe(`/api/briefings/${conferenceEdition.date}/articles`)
    expect(JSON.parse(String(deletion?.[1]?.body))).toEqual({ kind: 'research', id: 'fixture-acl-research' })
  })

  it('keeps an archived edition readable after its last article is deleted', async () => {
    const edition = editions[0]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      response({ ...edition, research: [], news: [], highlights: [] }),
    ))
    openPage(`/archive/${edition.date}`)

    expect(await screen.findByText('這期簡報目前沒有研究或新聞內容。')).toBeVisible()
    expect(screen.queryByRole('region', { name: '今日重點' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /刪除/ })).not.toBeInTheDocument()
  })

  it('keeps the skip link first on an initial page load', async () => {
    const user = userEvent.setup()
    openPage('/')
    await screen.findByRole('heading', { level: 1, name: '今日簡報' })

    await user.tab()
    expect(screen.getByRole('link', { name: '跳到主要內容' })).toHaveFocus()
  })

  it('retries after a temporary API failure', async () => {
    const user = userEvent.setup()
    let attempt = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempt += 1
      return attempt === 1
        ? response({ error: { code: 'DATABASE_UNAVAILABLE' } }, 503)
        : response(editions[0])
    }))
    openPage('/')

    expect(await screen.findByRole('alert')).toHaveTextContent('無法載入簡報')
    await user.click(screen.getByRole('button', { name: '重試' }))

    expect(await screen.findByRole('heading', { level: 1, name: '今日簡報' })).toBeVisible()
    expect(attempt).toBe(2)
  })

  it('shows a distinct empty state when there is no published edition', async () => {
    installApi({ latest: null })
    openPage('/')

    expect(await screen.findByRole('heading', {
      level: 1,
      name: '目前沒有已發布的簡報',
    })).toBeVisible()
  })

  it('aggregates research from all API editions and resets an unknown category', async () => {
    const user = userEvent.setup()
    openPage('/research?category=unknown')

    expect(await screen.findByRole('heading', { name: '沒有符合的文章' })).toBeVisible()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清除篩選' }))

    expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('article')).toHaveLength(4)
  })

  it.each([
    ['/research#deepseek-r1', 'deepseek-r1', /DeepSeek-R1/],
    ['/news#typescript-native', 'typescript-native', /TypeScript/],
  ])('focuses the asynchronously loaded target at %s', async (path, id, heading) => {
    openPage(path)

    await screen.findByRole('heading', { name: heading })
    const article = document.getElementById(id)
    expect(article).toHaveAttribute('id', id)
    expect(article).toHaveFocus()
  })

  it('shows a content empty state for a partial collection response', async () => {
    const news = [
      ...editions[0].news,
      editions[1].news[0],
    ]
    const highlights: Edition['highlights'] = [
      { kind: 'news', id: news[0].id, title: news[0].title, summary: news[0].summary },
      { kind: 'news', id: news[1].id, title: news[1].title, summary: news[1].summary },
      { kind: 'news', id: news[2].id, title: news[2].title, summary: news[2].summary },
    ]
    installApi({
      list: [{ ...editions[0], highlights, news, research: [] }],
    })
    openPage('/research')

    expect(await screen.findByRole('heading', { name: '目前沒有內容' })).toBeVisible()
    expect(screen.getByText('目前沒有已發布的研究內容。')).toBeVisible()
    expect(screen.queryByRole('button', { name: '清除篩選' })).not.toBeInTheDocument()
  })

  it('shows the published-editions empty state for an empty archive response', async () => {
    installApi({ list: [] })
    openPage('/archive')

    expect(await screen.findByRole('heading', {
      level: 1,
      name: '目前沒有已發布的簡報',
    })).toBeVisible()
  })

  it('filters news without changing its original source link', async () => {
    const user = userEvent.setup()
    openPage('/news')
    await user.click(await screen.findByRole('button', { name: 'AI' }))

    const article = screen.getByRole('article')
    expect(within(article).getByRole('heading', { name: /Responses API/ })).toBeVisible()
    expect(within(article).getByRole('link', { name: '閱讀原文' })).toHaveAttribute(
      'href',
      'https://openai.com/index/new-tools-for-building-agents/',
    )
  })

  it('loads an archive edition from its date endpoint', async () => {
    openPage('/archive/2026-11-19')

    expect(await screen.findByRole('heading', {
      level: 1,
      name: '2026 年 11 月 19 日・星期四',
    })).toBeVisible()
    expect(fetch).toHaveBeenCalledWith('/api/briefings/2026-11-19', expect.any(Object))
  })

  it('handles unknown and malformed archive dates without crashing', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/archive/2000-01-01']}><App /></MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { level: 1, name: '找不到頁面' })).toBeVisible()
    unmount()

    const fetchMock = installApi()
    openPage('/archive/2026-02-30')
    expect(screen.getByRole('heading', { level: 1, name: '找不到頁面' })).toBeVisible()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('filters research papers by Chinese or English title search query and resets cleanly', async () => {
    const user = userEvent.setup()
    openPage('/research')

    const searchInput = await screen.findByRole('searchbox', { name: '搜尋論文標題' })
    await user.type(searchInput, 'deepseek')

    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 2, name: /DeepSeek-R1/ })).toBeVisible()
    expect(screen.getByText('1 篇')).toBeVisible()

    await user.clear(searchInput)
    await user.type(searchInput, '強化學習')
    expect(screen.getByRole('heading', { level: 2, name: /DeepSeek-R1/ })).toBeVisible()

    await user.clear(searchInput)
    await user.type(searchInput, 'nonexistent-paper-xyz')
    expect(screen.getByRole('heading', { name: '沒有符合的文章' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '清除篩選' }))
    expect(searchInput).toHaveValue('')
    expect(screen.getAllByRole('article').length).toBeGreaterThan(1)
  })
})
