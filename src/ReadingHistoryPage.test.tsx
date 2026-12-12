// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ResearchReadingListResponse } from '../shared/research-reading'
import { ReadingHistoryPage } from './ReadingHistoryPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const sampleList: ResearchReadingListResponse = {
  favorites: [
    {
      editionDate: '2026-12-07',
      researchId: 'arxiv-2612.02442',
      title: 'Freehand：苦澀教訓來到 Agent Harness 設計',
      originalTitle: 'Freehand: The Bitter Lesson Comes to Agent Harnesses',
      category: '預印本',
      source: 'arXiv',
      publishedOn: '2026-12-01',
      url: 'https://arxiv.org/abs/2612.02442',
      isFavorite: true,
      favoritedAt: '2026-12-11T04:05:00.000Z',
      lastReadAt: '2026-12-11T04:00:00.000Z',
      hasNotes: true,
      highlightCount: 41,
      pageNoteCount: 2,
      qaCount: 1,
    },
  ],
  recent: [
    {
      editionDate: '2026-12-07',
      researchId: 'arxiv-2612.02442',
      title: 'Freehand：苦澀教訓來到 Agent Harness 設計',
      originalTitle: 'Freehand: The Bitter Lesson Comes to Agent Harnesses',
      category: '預印本',
      source: 'arXiv',
      publishedOn: '2026-12-01',
      url: 'https://arxiv.org/abs/2612.02442',
      isFavorite: true,
      favoritedAt: '2026-12-11T04:05:00.000Z',
      lastReadAt: '2026-12-11T04:00:00.000Z',
      hasNotes: true,
      highlightCount: 41,
      pageNoteCount: 2,
      qaCount: 1,
    },
    {
      editionDate: '2026-12-08',
      researchId: 'research-1',
      title: 'AI 代理能否自我治理？多代理群自主制裁架構研究',
      originalTitle: 'AI Agents Can Self-Govern',
      category: '預印本',
      source: 'arXiv',
      publishedOn: '2026-12-04',
      url: 'https://arxiv.org/abs/2612.07908',
      isFavorite: false,
      favoritedAt: null,
      lastReadAt: '2026-12-10T10:00:00.000Z',
      hasNotes: false,
      highlightCount: 3,
      pageNoteCount: 0,
      qaCount: 0,
    },
  ],
}

function renderReadingPage() {
  render(
    <MemoryRouter initialEntries={['/reading']}>
      <Routes>
        <Route path="/reading" element={<ReadingHistoryPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('ReadingHistoryPage', () => {
  it('renders favorites and recent reading sections with stats, title search, and star toggle', async () => {
    const user = userEvent.setup()
    let currentList = structuredClone(sampleList)

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/reading-list') {
        return Response.json(currentList)
      }
      if (url.endsWith('/favorite') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { isFavorite: boolean }
        currentList = {
          favorites: body.isFavorite ? currentList.recent : [],
          recent: currentList.recent.map((entry) => (
            entry.researchId === 'research-1'
              ? { ...entry, isFavorite: body.isFavorite, favoritedAt: body.isFavorite ? '2026-12-11T05:00:00.000Z' : null }
              : entry
          )),
        }
        return Response.json({
          isFavorite: body.isFavorite,
          favoritedAt: body.isFavorite ? '2026-12-11T05:00:00.000Z' : null,
          lastOpenedAt: '2026-12-10T10:00:00.000Z',
        })
      }
      return Response.json({ error: { code: 'ROUTE_NOT_FOUND' } }, { status: 404 })
    }))

    renderReadingPage()

    expect(await screen.findByRole('heading', { level: 1, name: '近期閱讀' })).toBeVisible()
    const favoritesSection = screen.getByRole('region', { name: '已收藏論文（1）' })
    const recentSection = screen.getByRole('region', { name: '近期閱讀紀錄（2）' })

    expect(within(favoritesSection).getByText('Freehand：苦澀教訓來到 Agent Harness 設計')).toBeVisible()
    expect(within(favoritesSection).getByText('41 筆螢光筆')).toBeVisible()
    expect(within(favoritesSection).getByText('2 則頁面註解')).toBeVisible()
    expect(within(favoritesSection).getByText('有閱讀筆記')).toBeVisible()
    expect(within(favoritesSection).getByText('1 則問答')).toBeVisible()

    // Search filters both sections by English title.
    const searchInput = screen.getByRole('searchbox', { name: '搜尋收藏或近期閱讀的論文標題' })
    await user.type(searchInput, 'Self-Govern')
    expect(screen.getByRole('heading', { name: '已收藏論文（0）' })).toBeVisible()
    expect(screen.getByRole('heading', { name: '近期閱讀紀錄（1）' })).toBeVisible()
    expect(within(recentSection).getByText('AI 代理能否自我治理？多代理群自主制裁架構研究')).toBeVisible()

    // Clear search and toggle star on the second paper.
    await user.click(screen.getByRole('button', { name: '清除論文標題搜尋' }))
    await user.click(screen.getByRole('button', { name: '加入收藏「AI 代理能否自我治理？多代理群自主制裁架構研究」' }))
    expect(await screen.findByRole('heading', { name: '已收藏論文（2）' })).toBeVisible()
  })

  it('shows clear empty states when no papers have been favorited or read yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ favorites: [], recent: [] })))

    renderReadingPage()

    expect(await screen.findByRole('heading', { name: '已收藏論文（0）' })).toBeVisible()
    expect(screen.getByText(/尚未收藏任何論文/)).toBeVisible()
    expect(screen.getByRole('heading', { name: '近期閱讀紀錄（0）' })).toBeVisible()
    expect(screen.getByRole('link', { name: '前往 AI／NLP 研究' })).toBeVisible()
  })
})
