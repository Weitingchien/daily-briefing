import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  BookMarked,
  BookOpen,
  Clock,
  FileText,
  Highlighter,
  MessageSquare,
  MessagesSquare,
  RotateCcw,
  Search,
  Star,
  X,
} from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'

import type { ResearchReadingItem, ResearchReadingListResponse } from '../shared/research-reading'
import { emptyResearchReadingList } from '../shared/research-reading'
import { formatShortDate } from './briefing-model'
import { getResearchReadingList, setResearchFavorite } from './research-reader-api'

const taipeiDateTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function formatTaipeiDateTime(iso: string): string {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  return taipeiDateTimeFormatter.format(new Date(parsed))
}

function matchesSearch(item: ResearchReadingItem, query: string): boolean {
  if (!query) return true
  const normalized = query.toLowerCase()
  return item.title.toLowerCase().includes(normalized)
    || item.originalTitle.toLowerCase().includes(normalized)
}

function ReadingPaperCard({
  item,
  busy,
  onToggleFavorite,
}: {
  item: ResearchReadingItem
  busy: boolean
  onToggleFavorite: (item: ResearchReadingItem) => void
}) {
  const readUrl = `/research/${item.editionDate}/${encodeURIComponent(item.researchId)}/read`
  const sourceLabel = item.conference
    ? `${item.conference.venue} ${item.conference.year}`
    : item.source

  return (
    <article className="article-card reading-paper-card">
      <div className="article-card-top">
        <div className="article-meta">
          <span className="category-pill">{item.category}</span>
          <span>{sourceLabel}</span>
          <time dateTime={item.editionDate}>
            簡報 {item.editionDate.slice(0, 4)} 年 {formatShortDate(item.editionDate)}
          </time>
        </div>
        <button
          type="button"
          className={`star-toggle-btn${item.isFavorite ? ' is-favorited' : ''}`}
          aria-pressed={item.isFavorite}
          aria-label={item.isFavorite ? `取消收藏「${item.title}」` : `加入收藏「${item.title}」`}
          disabled={busy}
          onClick={() => onToggleFavorite(item)}
        >
          <Star size={16} aria-hidden="true" fill={item.isFavorite ? 'currentColor' : 'none'} />
          <span>{item.isFavorite ? '已收藏' : '加入收藏'}</span>
        </button>
      </div>

      <h3 className="reading-paper-title">
        <Link to={readUrl}>{item.title}</Link>
      </h3>
      <p className="original-title" lang="en">{item.originalTitle}</p>

      <div className="reading-stats-row">
        {item.lastReadAt && (
          <span className="reading-stat-pill">
            <Clock size={13} aria-hidden="true" />
            最後閱讀 {formatTaipeiDateTime(item.lastReadAt)}
          </span>
        )}
        {item.highlightCount > 0 && (
          <span className="reading-stat-pill">
            <Highlighter size={13} aria-hidden="true" />
            {item.highlightCount} 筆螢光筆
          </span>
        )}
        {item.pageNoteCount > 0 && (
          <span className="reading-stat-pill">
            <MessageSquare size={13} aria-hidden="true" />
            {item.pageNoteCount} 則頁面註解
          </span>
        )}
        {item.hasNotes && (
          <span className="reading-stat-pill">
            <FileText size={13} aria-hidden="true" />
            有閱讀筆記
          </span>
        )}
        {item.qaCount > 0 && (
          <span className="reading-stat-pill">
            <MessagesSquare size={13} aria-hidden="true" />
            {item.qaCount} 則問答
          </span>
        )}
      </div>

      <div className="source-links">
        <Link className="primary-button reading-continue-btn" to={readUrl}>
          <BookOpen size={15} aria-hidden="true" /> 繼續閱讀
        </Link>
        <a href={item.url} className="text-link" target="_blank" rel="noreferrer">
          {item.conference ? '閱讀正式論文' : '原文網頁'}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
        {item.conference?.arxivUrl && (
          <a href={item.conference.arxivUrl} className="text-link" target="_blank" rel="noreferrer">
            查看 arXiv 版本
            <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        )}
        {item.codeUrl && (
          <a href={item.codeUrl} className="text-link" target="_blank" rel="noreferrer">
            查看程式碼
            <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        )}
      </div>
    </article>
  )
}

export function ReadingHistoryPage() {
  const [params, setParams] = useSearchParams()
  const [data, setData] = useState<ResearchReadingListResponse>(emptyResearchReadingList)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reloadCount, setReloadCount] = useState(0)

  const searchQuery = params.get('q') ?? ''
  const trimmedSearch = searchQuery.trim()

  useEffect(() => {
    document.title = '近期閱讀 | Daily Briefing'
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void getResearchReadingList(controller.signal).then(
      (loaded) => {
        if (controller.signal.aborted) return
        setData(loaded)
        setStatus('ready')
      },
      () => {
        if (controller.signal.aborted) return
        setStatus('error')
      },
    )
    return () => controller.abort()
  }, [reloadCount])

  function updateSearchQuery(next: string) {
    setParams((current) => {
      const updated = new URLSearchParams(current)
      if (next.trim().length > 0) updated.set('q', next)
      else updated.delete('q')
      return updated
    }, { replace: true })
  }

  async function handleToggleFavorite(item: ResearchReadingItem) {
    const key = `${item.editionDate}:${item.researchId}`
    if (busyKey === key) return
    setBusyKey(key)
    setActionError(null)
    try {
      await setResearchFavorite(item.editionDate, item.researchId, !item.isFavorite)
      const refreshed = await getResearchReadingList()
      setData(refreshed)
    } catch {
      setActionError('無法更新收藏狀態，請確認本機 API 與資料庫正常後再試。')
    } finally {
      setBusyKey(null)
    }
  }

  const filteredFavorites = useMemo(
    () => data.favorites.filter((item) => matchesSearch(item, trimmedSearch)),
    [data.favorites, trimmedSearch],
  )
  const filteredRecent = useMemo(
    () => data.recent.filter((item) => matchesSearch(item, trimmedSearch)),
    [data.recent, trimmedSearch],
  )

  if (status === 'loading') {
    return (
      <div className="wrap page reading-page async-page" role="status" aria-live="polite" aria-busy="true">
        <BookMarked size={28} aria-hidden="true" />
        <h1>正在載入近期閱讀</h1>
        <p>正在讀取你的收藏論文與閱讀紀錄。</p>
      </div>
    )
  }

  if (status === 'error') {
    return (
      <div className="wrap page reading-page async-page" role="alert">
        <BookMarked size={28} aria-hidden="true" />
        <h1>無法載入近期閱讀</h1>
        <p>目前無法連線至本機 API，請確認服務已啟動後再試。</p>
        <button
          type="button"
          className="outline-link"
          onClick={() => {
            setStatus('loading')
            setReloadCount((c) => c + 1)
          }}
        >
          <RotateCcw size={16} aria-hidden="true" /> 重試
        </button>
      </div>
    )
  }

  const hasAny = data.favorites.length > 0 || data.recent.length > 0
  const hasMatches = filteredFavorites.length > 0 || filteredRecent.length > 0

  return (
    <div className="wrap page reading-page">
      <section className="page-intro">
        <span aria-hidden="true" className="topic-icon"><BookMarked size={24} /></span>
        <h1>近期閱讀</h1>
        <p>集中管理星號收藏的論文，並快速接續近期閱讀、螢光筆標註與問答紀錄。</p>
      </section>

      {hasAny && (
        <div className="research-search-bar" role="search">
          <label className="sr-only" htmlFor="reading-title-search">搜尋收藏或近期閱讀的論文標題</label>
          <Search size={16} className="research-search-icon" aria-hidden="true" />
          <input
            id="reading-title-search"
            type="search"
            placeholder="搜尋收藏或近期閱讀的論文標題（中英文皆可）…"
            value={searchQuery}
            onChange={(event) => updateSearchQuery(event.target.value)}
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              className="research-search-clear"
              aria-label="清除論文標題搜尋"
              onClick={() => updateSearchQuery('')}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {actionError && (
        <p className="field-error" role="alert">{actionError}</p>
      )}

      {trimmedSearch && !hasMatches ? (
        <div className="empty-state">
          <BookOpen size={26} aria-hidden="true" />
          <h2>沒有符合的論文</h2>
          <p>找不到標題包含「{trimmedSearch}」的收藏或近期閱讀論文。</p>
          <button type="button" className="outline-link" onClick={() => updateSearchQuery('')}>
            清除搜尋
          </button>
        </div>
      ) : (
        <div className="reading-sections">
          <section className="reading-section" aria-labelledby="reading-favorites-heading">
            <div className="section-heading">
              <h2 id="reading-favorites-heading">
                <Star size={18} className="reading-section-star" aria-hidden="true" fill="currentColor" />
                已收藏論文（{filteredFavorites.length}）
              </h2>
              <span aria-hidden="true" />
            </div>
            {filteredFavorites.length === 0 ? (
              <div className="empty-state reading-empty-card">
                <p>
                  {trimmedSearch
                    ? '已收藏論文中沒有符合此關鍵字的項目。'
                    : '尚未收藏任何論文。在論文閱讀器標題旁或「研究」列表點擊星號即可加入收藏。'}
                </p>
              </div>
            ) : (
              <div className="article-list">
                {filteredFavorites.map((item) => (
                  <ReadingPaperCard
                    key={`fav:${item.editionDate}:${item.researchId}`}
                    item={item}
                    busy={busyKey === `${item.editionDate}:${item.researchId}`}
                    onToggleFavorite={(target) => { void handleToggleFavorite(target) }}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="reading-section" aria-labelledby="reading-recent-heading">
            <div className="section-heading">
              <h2 id="reading-recent-heading">
                <Clock size={18} aria-hidden="true" />
                近期閱讀紀錄（{filteredRecent.length}）
              </h2>
              <span aria-hidden="true" />
            </div>
            {filteredRecent.length === 0 ? (
              <div className="empty-state reading-empty-card">
                <p>
                  {trimmedSearch
                    ? '近期閱讀紀錄中沒有符合此關鍵字的項目。'
                    : '點開任一篇論文的「閱讀論文」後，閱讀時間、螢光筆與問答統計就會自動記錄在這裡。'}
                </p>
                {!trimmedSearch && (
                  <Link className="outline-link" to="/research">前往 AI／NLP 研究</Link>
                )}
              </div>
            ) : (
              <div className="article-list">
                {filteredRecent.map((item) => (
                  <ReadingPaperCard
                    key={`recent:${item.editionDate}:${item.researchId}`}
                    item={item}
                    busy={busyKey === `${item.editionDate}:${item.researchId}`}
                    onToggleFavorite={(target) => { void handleToggleFavorite(target) }}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
