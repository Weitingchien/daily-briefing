import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, CalendarDays,
  FlaskConical, Menu, Newspaper, Search, Star, Sun, Trash2, X,
} from 'lucide-react'
import { Link, NavLink, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom'
import {
  collectEditionArticles, formatEditionDate, formatShortDate,
} from './briefing-model'
import type { StoredEdition as Edition, Highlight, NewsItem, ResearchItem } from '../shared/edition'
import { deleteArticle, getEditionByDate, getLatestEdition, listEditions } from './briefing-api'
import { isEditionDate } from '../shared/edition'
import { conferenceVenues, isConferenceVenue } from '../shared/conferences'
import { LiveSyncContext } from './live-sync-context'
import { useBriefingLiveSync } from './useBriefingLiveSync'
import { useBriefingResource } from './useBriefingResource'
import { ReadingHistoryPage } from './ReadingHistoryPage'
import { getResearchReadingList, setResearchFavorite } from './research-reader-api'
import { SettingsPage } from './SettingsPage'
import { StatusPage } from './StatusPage'
import { ResearchReaderPage } from './ResearchReaderPage'

const navigation = [
  { path: '/', label: '今日簡報' },
  { path: '/research', label: '研究' },
  { path: '/reading', label: '近期閱讀' },
  { path: '/news', label: '科技新聞' },
  { path: '/archive', label: '歷史簡報' },
  { path: '/status', label: '執行狀態' },
  { path: '/settings', label: '本機設定' },
]

const researchCategories = ['預印本', '會議論文', '研究更新']
const newsCategories = ['AI', '軟體工程', '科技']

const ArticleChanges = createContext<{ revision: number; onDeleted: (title: string) => void }>({
  revision: 0,
  onDeleted: () => {},
})

function DeleteArticleButton({ date, kind, item }: {
  date: string; kind: Highlight['kind']; item: { id: string; title: string }
}) {
  const { onDeleted } = useContext(ArticleChanges)
  const [state, setState] = useState<'idle' | 'pending' | 'error'>('idle')
  async function remove() {
    setState('pending')
    try {
      await deleteArticle(date, kind, item.id)
      onDeleted(item.title)
    } catch {
      setState('error')
    }
  }

  return (
    <span className="article-delete">
      <button type="button" disabled={state === 'pending'} onClick={remove} aria-label={`刪除「${item.title}」`}>
        <Trash2 size={15} aria-hidden="true" />{state === 'pending' ? '刪除中…' : '刪除'}
      </button>
      {state === 'error' && <span role="alert">刪除失敗，請再試一次。</span>}
    </span>
  )
}

function Brand() {
  return (
    <Link className="brand" to="/" aria-label="Daily Briefing 首頁">
      <span className="brand-mark"><Sun aria-hidden="true" size={21} strokeWidth={1.65} /></span>
      <span>Daily Briefing<span className="brand-dot">.</span></span>
    </Link>
  )
}

function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)

  return (
    <header className="site-header">
      <div
        className="site-header-inner wrap"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            setMenuOpen(false)
            menuButton.current?.focus()
          }
        }}
      >
        <Brand />
        <div className="header-actions">
          <span className="sample-label"><span aria-hidden="true" />每日更新</span>
          <button
            ref={menuButton}
            className="menu-button"
            aria-controls="main-nav"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? '關閉選單' : '開啟選單'}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            {menuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
          </button>
        </div>
        <nav id="main-nav" className={menuOpen ? 'site-nav is-open' : 'site-nav'} aria-label="主要導覽">
          {navigation.map(({ path, label }) => (
            <NavLink key={path} to={path} end={path === '/'} onClick={() => setMenuOpen(false)}>
              {label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  )
}

function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap site-footer-inner">
        <Brand />
        <p>內容發表日期與出處見各篇原文。</p>
        <Link className="text-link" to="/archive">歷史簡報 <ArrowRight size={15} aria-hidden="true" /></Link>
      </div>
    </footer>
  )
}

function ScrollToContent() {
  const { pathname, hash } = useLocation()
  const previousLocation = useRef(`${pathname}${hash}`)

  useEffect(() => {
    const currentLocation = `${pathname}${hash}`
    if (previousLocation.current === currentLocation) return
    previousLocation.current = currentLocation

    if (hash) {
      const target = document.getElementById(hash.slice(1))
      if (target) {
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'start' })
      }
      return
    }

    document.getElementById('main-content')?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }, [pathname, hash])

  return null
}

function PageTitle({ children }: { children: string }) {
  useEffect(() => {
    document.title = children + ' | Daily Briefing'
  }, [children])

  return null
}

function highlightHref(highlight: Highlight) {
  return `/${highlight.kind === 'research' ? 'research' : 'news'}#${encodeURIComponent(highlight.id)}`
}

function Highlights({ edition }: { edition: Edition }) {
  const [lead, ...rest] = edition.highlights
  if (!lead) return null
  const hasArtwork = lead.id === 'deepseek-r1'
  return (
    <section className="highlights" aria-labelledby="highlights-heading">
      <div className="section-heading">
        <h2 id="highlights-heading">今日重點</h2>
        <span aria-hidden="true" />
      </div>
      <div className={`highlight-grid${rest.length === 0 ? ' highlight-grid--single' : ''}`}>
        <article className={hasArtwork ? 'lead-card' : 'lead-card lead-card--plain'}>
          {hasArtwork && (
            <img
              className="lead-image"
              src={import.meta.env.BASE_URL + 'images/reasoning.webp'}
              alt=""
              width="1200"
              height="800"
              fetchPriority="high"
            />
          )}
          <div className="lead-copy">
            <div className="story-meta">
              <span className="story-index">01</span><span className="story-label">
                {lead.kind === 'research' ? '研究焦點' : '新聞焦點'}
              </span>
            </div>
            <h3>{lead.title}</h3>
            <p>{lead.summary}</p>
            <Link className="text-link lead-link" to={highlightHref(lead)}>
              {lead.kind === 'research' ? '閱讀研究' : '閱讀新聞'}
              <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <DeleteArticleButton key={`${lead.kind}:${lead.id}`} date={edition.date} kind={lead.kind} item={lead} />
          </div>
        </article>
        {rest.length > 0 && (
          <div className={`side-stories${rest.length === 1 ? ' side-stories--single' : ''}`}>
            {rest.map((highlight, index) => (
              <article key={`${highlight.kind}:${highlight.id}`} className="side-story">
                <div className="story-meta">
                  <span className="story-index">0{index + 2}</span>
                  <span className="story-label">
                    {highlight.kind === 'research'
                      ? '研究動態'
                      : edition.news.find(({ id }) => id === highlight.id)?.category
                        ?? '科技新聞'}
                  </span>
                </div>
                <h3><Link to={highlightHref(highlight)}>{highlight.title}</Link></h3>
                <p>{highlight.summary}</p>
                <DeleteArticleButton date={edition.date} kind={highlight.kind} item={highlight} />
                <ArrowUpRight className="side-story-arrow" size={18} aria-hidden="true" />
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function EditionTopics({ edition }: { edition: Edition }) {
  if (edition.research.length === 0 && edition.news.length === 0) {
    return <CollectionEmptyState message="這期簡報目前沒有研究或新聞內容。" />
  }

  const generalResearch = edition.research.filter((item) => item.conference === undefined)
  const conferenceResearch = edition.research.filter((item) => item.conference !== undefined)
  return (
    <div className="topic-grid">
      {edition.research.length > 0 && (
        <div className="topic-stack">
          {generalResearch.length > 0 && <ResearchTopic items={generalResearch} date={edition.date} />}
          {conferenceResearch.length > 0 && <ResearchTopic items={conferenceResearch} date={edition.date} conference />}
        </div>
      )}
      {edition.news.length > 0 && (
        <Topic title="科技新聞" label="新聞" path="/news" icon={<Newspaper size={18} />}>
          {edition.news.map((item) => (
            <TopicRow
              key={item.id}
              date={edition.date}
              kind="news"
              item={item}
              summary={item.impact}
              category={item.category}
            />
          ))}
        </Topic>
      )}
    </div>
  )
}

function ResearchTopic({ items, date, conference = false }: { items: ResearchItem[]; date: string; conference?: boolean }) {
  return (
    <Topic
      title={conference ? '正式發表的頂會論文' : 'AI／NLP 研究'}
      label={conference ? '會議論文' : '研究'}
      path={conference ? `/research?category=${encodeURIComponent('會議論文')}` : '/research'}
      icon={<FlaskConical size={18} />}
    >
      {items.map((item) => (
        <TopicRow
          key={item.id}
          date={date}
          kind="research"
          item={item}
          summary={item.finding}
          category={item.conference ? `${item.conference.venue} ${item.conference.year}` : item.category}
        />
      ))}
    </Topic>
  )
}

function Topic({ title, label, path, icon, children }: {
  title: string
  label: string
  path: string
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <section className="topic">
      <div className="topic-heading">
        <span aria-hidden="true" className="topic-icon">{icon}</span>
        <h2>{title}</h2>
        <Link className="text-link" to={path}>所有{label} <ArrowRight size={15} aria-hidden="true" /></Link>
      </div>
      <ul className="topic-items">{children}</ul>
    </section>
  )
}

function TopicRow({ date, kind, item, summary, category }: {
  date: string; kind: Highlight['kind']; item: NewsItem | ResearchItem; summary: string; category: string
}) {
  return (
    <li className="topic-row">
      <span className="category-pill">{category}</span>
      <h3><Link to={`/${kind}#${encodeURIComponent(item.id)}`}>{item.title}</Link></h3>
      <p>{summary}</p>
      <DeleteArticleButton date={date} kind={kind} item={item} />
    </li>
  )
}

function HomePage() {
  const { revision } = useContext(ArticleChanges)
  const { briefingRefresh } = useContext(LiveSyncContext)
  const { resource, retry } = useBriefingResource(getLatestEdition, revision, briefingRefresh)

  if (resource.status === 'loading') return <LoadingPage />
  if (resource.status === 'error') return <ErrorPage retry={retry} />
  if (resource.status === 'not-found') return <NoPublishedEditions />

  return <HomeContent key={resource.data.date} edition={resource.data} />
}

function HomeContent({ edition }: { edition: Edition }) {
  const { date } = edition
  const [year, month, day] = date.split('-')

  return (
    <div className="wrap page home-page">
      <PageTitle>今日簡報</PageTitle>
      <header className="home-intro">
        <div>
          <p className="date-line"><CalendarDays size={16} aria-hidden="true" />
            <time dateTime={date}>{formatEditionDate(date)}</time>
          </p>
          <h1>今日簡報</h1>
          <p className="intro-description">每天 5 分鐘，讀懂 AI 研究、軟體工程與科技動態。</p>
        </div>
        <Link className="edition-date" to={`/archive/${date}`} aria-label={`查看 ${formatEditionDate(date)} 版簡報`}>
          <span>DAILY EDITION</span>
          <strong>{month}<i>/</i>{day}</strong>
          <small>{year} <ArrowUpRight size={13} aria-hidden="true" /></small>
        </Link>
      </header>
      <Highlights edition={edition} />
      <EditionTopics edition={edition} />
      <div className="home-archive">
        <Link className="outline-link" to="/archive"><CalendarDays size={17} aria-hidden="true" />瀏覽歷史簡報<ArrowRight size={16} aria-hidden="true" /></Link>
      </div>
    </div>
  )
}

function PageIntro({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return (
    <header className="page-intro">
      <span className="intro-icon" aria-hidden="true">{icon}</span>
      <h1>{title}</h1>
      <p className="intro-description">{description}</p>
    </header>
  )
}

function CollectionPage({ kind }: { kind: 'research' | 'news' }) {
  const { revision } = useContext(ArticleChanges)
  const { briefingRefresh } = useContext(LiveSyncContext)
  const { resource, retry } = useBriefingResource(listEditions, revision, briefingRefresh)

  if (resource.status === 'loading') return <LoadingPage />
  if (resource.status === 'error') return <ErrorPage retry={retry} />
  if (resource.status === 'not-found') return <NoPublishedEditions />

  return <CollectionContent editions={resource.data} kind={kind} />
}

function matchesResearchTitleQuery(
  item: Pick<ResearchItem, 'title' | 'originalTitle'>,
  query: string,
): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  const haystack = `${item.title}\n${item.originalTitle}`.toLowerCase()
  return tokens.every((token) => haystack.includes(token))
}

function CollectionContent({ editions, kind }: { editions: Edition[]; kind: 'research' | 'news' }) {
  const { hash } = useLocation()
  const [params, setParams] = useSearchParams()
  const [favoriteKeys, setFavoriteKeys] = useState<Set<string>>(() => new Set())
  const [favoriteBusyKey, setFavoriteBusyKey] = useState<string | null>(null)
  const category = params.get('category')?.trim() || null
  const isResearch = kind === 'research'
  const searchQuery = isResearch ? (params.get('q') ?? '') : ''
  const requestedVenue = isResearch ? params.get('venue') : null
  const venue = isConferenceVenue(requestedVenue) ? requestedVenue : null
  const title = isResearch ? 'AI／NLP 研究' : '科技新聞'
  const categories = isResearch ? researchCategories : newsCategories
  const allResearch = isResearch ? collectEditionArticles(editions, (edition) => edition.research) : []
  const allNews = isResearch ? [] : collectEditionArticles(editions, (edition) => edition.news)
  const allItems = isResearch ? allResearch : allNews
  const availableVenues = conferenceVenues.filter((name) => (
    name === venue || allResearch.some(({ item }) => item.conference?.venue === name)
  ))
  const research = allResearch.filter(({ item }) => (
    (!category || item.category === category)
    && (!venue || item.conference?.venue === venue)
    && matchesResearchTitleQuery(item, searchQuery)
  ))
  const news = allNews.filter(({ item }) => !category || item.category === category)
  const count = research.length + news.length

  useEffect(() => {
    if (!isResearch) return
    const controller = new AbortController()
    void getResearchReadingList(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        setFavoriteKeys(new Set(list.favorites.map((item) => `${item.editionDate}:${item.researchId}`)))
      })
      .catch(() => {
        // Keep empty favorites set when reading-list API is unavailable.
      })
    return () => controller.abort()
  }, [isResearch])

  async function toggleFavorite(date: string, researchId: string) {
    const key = `${date}:${researchId}`
    if (favoriteBusyKey === key) return
    const nextFavorite = !favoriteKeys.has(key)
    setFavoriteBusyKey(key)
    try {
      const updated = await setResearchFavorite(date, researchId, nextFavorite)
      setFavoriteKeys((current) => {
        const next = new Set(current)
        if (updated.isFavorite) next.add(key)
        else next.delete(key)
        return next
      })
    } catch {
      // Leave previous state intact when API write fails.
    } finally {
      setFavoriteBusyKey(null)
    }
  }

  useEffect(() => {
    if (!hash) return

    let id: string
    try {
      id = decodeURIComponent(hash.slice(1))
    } catch {
      return
    }

    const target = document.getElementById(id)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }, [editions, hash])

  function selectCategory(next: string | null) {
    setParams((current) => {
      const updated = new URLSearchParams(current)
      if (next) updated.set('category', next)
      else updated.delete('category')
      if (next !== '會議論文') updated.delete('venue')
      return updated
    })
  }

  function selectVenue(next: string) {
    setParams((current) => {
      const updated = new URLSearchParams(current)
      if (isConferenceVenue(next)) {
        updated.set('category', '會議論文')
        updated.set('venue', next)
      } else {
        updated.delete('venue')
      }
      return updated
    })
  }

  function updateSearchQuery(next: string) {
    setParams((current) => {
      const updated = new URLSearchParams(current)
      if (next.trim().length > 0) updated.set('q', next)
      else updated.delete('q')
      return updated
    }, { replace: true })
  }

  function clearFilters() {
    setParams((current) => {
      const updated = new URLSearchParams(current)
      updated.delete('category')
      updated.delete('venue')
      updated.delete('q')
      return updated
    })
  }

  return (
    <div className="wrap page reading-page">
      <PageTitle>{title}</PageTitle>
      <PageIntro
        icon={isResearch ? <FlaskConical size={24} /> : <Newspaper size={24} />}
        title={title}
        description={isResearch
          ? '從論文讀懂最新研究方法、主要發現與限制。'
          : '掌握 AI、軟體工程與科技產業的重要動態。'}
      />
      {isResearch && (
        <div className="research-search-bar" role="search">
          <label className="sr-only" htmlFor="research-title-search">搜尋論文標題</label>
          <Search size={16} className="research-search-icon" aria-hidden="true" />
          <input
            id="research-title-search"
            type="search"
            placeholder="搜尋論文標題（中英文皆可，例如 Freehand）…"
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
      <div className="filter-bar">
        <div className="filter-buttons" role="group" aria-label="依分類篩選">
          <button type="button" aria-pressed={category === null} onClick={() => selectCategory(null)}>全部</button>
          {categories.map((value) => (
            <button key={value} type="button" aria-pressed={category === value} onClick={() => selectCategory(value)}>
              {value}
            </button>
          ))}
        </div>
        <p className="result-count" role="status">{count} 篇</p>
      </div>
      {availableVenues.length > 0 && (
        <label className="venue-filter">
          依會議篩選
          <select value={venue ?? ''} onChange={(event) => selectVenue(event.target.value)}>
            <option value="">所有會議</option>
            {availableVenues.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
      )}
      <div className="article-list">
        {research.map(({ item, date }) => {
          const key = `${date}:${item.id}`
          return (
            <ResearchCard
              key={key}
              item={item}
              date={date}
              isFavorite={favoriteKeys.has(key)}
              favoriteBusy={favoriteBusyKey === key}
              onToggleFavorite={() => { void toggleFavorite(date, item.id) }}
            />
          )
        })}
        {news.map(({ item, date }) => <NewsCard key={`${date}:${item.id}`} item={item} date={date} />)}
        {count === 0 && allItems.length > 0 && (
          <div className="empty-state">
            <BookOpen size={26} aria-hidden="true" />
            <h2>沒有符合的文章</h2>
            <p>{searchQuery.trim() ? '找不到標題符合此關鍵字的論文，試試其他關鍵字或清除篩選。' : '試試其他分類，或查看全部文章。'}</p>
            <button type="button" className="outline-link" onClick={clearFilters}>清除篩選</button>
          </div>
        )}
        {count === 0 && allItems.length === 0 && (
          <CollectionEmptyState message={`目前沒有已發布的${isResearch ? '研究' : '新聞'}內容。`} />
        )}
      </div>
    </div>
  )
}

function ArticleMeta({ category, source, publishedOn }: { category: string; source: string; publishedOn: string }) {
  return (
    <div className="article-meta">
      <span className="category-pill">{category}</span>
      <span>{source}</span>
      <time dateTime={publishedOn}>{publishedOn.slice(0, 4)} 年 {formatShortDate(publishedOn)}</time>
    </div>
  )
}

function SourceLink({ url, children }: { url: string; children: string }) {
  return (
    <a href={url} className="text-link" target="_blank" rel="noreferrer">
      {children}<ArrowUpRight size={16} aria-hidden="true" />
    </a>
  )
}

function ResearchCard({
  item,
  date,
  isFavorite,
  favoriteBusy,
  onToggleFavorite,
}: {
  item: ResearchItem
  date: string
  isFavorite: boolean
  favoriteBusy: boolean
  onToggleFavorite: () => void
}) {
  const { conference } = item
  return (
    <article className="article-card" id={item.id} tabIndex={-1}>
      <div className="article-card-top">
        <ArticleMeta {...item} source={conference ? `${conference.venue} ${conference.year}` : item.source} />
        <button
          type="button"
          className={`star-toggle-btn${isFavorite ? ' is-favorited' : ''}`}
          aria-pressed={isFavorite}
          aria-label={isFavorite ? `取消收藏「${item.title}」` : `加入收藏「${item.title}」`}
          disabled={favoriteBusy}
          onClick={onToggleFavorite}
        >
          <Star size={16} aria-hidden="true" fill={isFavorite ? 'currentColor' : 'none'} />
          <span>{isFavorite ? '已收藏' : '加入收藏'}</span>
        </button>
      </div>
      <h2>{item.title}</h2>
      <p className="original-title" lang="en">{item.originalTitle}</p>
      <p className="article-summary">{item.summary}</p>
      <dl className="article-details">
        {item.problem && <div><dt>解決問題</dt><dd>{item.problem}</dd></div>}
        {item.method && <div><dt>提出方法</dt><dd>{item.method}</dd></div>}
        <div><dt>主要發現</dt><dd>{item.finding}</dd></div>
        <div><dt>研究限制</dt><dd>{item.limitation}</dd></div>
      </dl>
      <div className="source-links">
        <Link className="text-link" to={`/research/${date}/${encodeURIComponent(item.id)}/read`}>
          <BookOpen size={15} aria-hidden="true" />閱讀論文
        </Link>
        <SourceLink url={item.url}>{conference ? '閱讀正式論文' : '原文網頁'}</SourceLink>
        {conference?.arxivUrl && <SourceLink url={conference.arxivUrl}>查看 arXiv 版本</SourceLink>}
        {item.codeUrl && <SourceLink url={item.codeUrl}>查看程式碼</SourceLink>}
        <DeleteArticleButton date={date} kind="research" item={item} />
      </div>
    </article>
  )
}

function NewsCard({ item, date }: { item: NewsItem; date: string }) {
  return (
    <article className="article-card" id={item.id} tabIndex={-1}>
      <ArticleMeta {...item} />
      <h2>{item.title}</h2>
      <p className="article-summary">{item.summary}</p>
      <dl className="article-details"><div><dt>為何重要</dt><dd>{item.impact}</dd></div></dl>
      <div className="source-links">
        <SourceLink url={item.url}>閱讀原文</SourceLink>
        <DeleteArticleButton date={date} kind="news" item={item} />
      </div>
    </article>
  )
}

function ArchivePage() {
  const { revision } = useContext(ArticleChanges)
  const { briefingRefresh } = useContext(LiveSyncContext)
  const { resource, retry } = useBriefingResource(listEditions, revision, briefingRefresh)

  if (resource.status === 'loading') return <LoadingPage />
  if (resource.status === 'error') return <ErrorPage retry={retry} />
  if (resource.status === 'not-found' || resource.data.length === 0) {
    return <NoPublishedEditions />
  }

  return <ArchiveContent editions={resource.data} />
}

function ArchiveContent({ editions }: { editions: Edition[] }) {
  return (
    <div className="wrap page reading-page">
      <PageTitle>歷史簡報</PageTitle>
      <PageIntro icon={<CalendarDays size={24} />} title="歷史簡報" description="按日期回顧研究、軟體工程與科技精選。" />
      <div className="section-heading archive-heading"><h2>簡報日期</h2><span aria-hidden="true" /></div>
      <ul className="archive-list">
        {editions.map((edition) => (
          <li key={edition.date}>
            <Link className="archive-row" to={`/archive/${edition.date}`}>
              <time className="archive-date" dateTime={edition.date}>{formatShortDate(edition.date)}</time>
              <div>
                <span className="archive-full-date">{formatEditionDate(edition.date)}</span>
                <h3>{edition.title}</h3>
                <p>{edition.intro}</p>
              </div>
              <ArrowRight size={19} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function EditionPage() {
  const { date } = useParams()
  if (!isEditionDate(date)) return <MissingPage />

  return <LoadedEditionPage key={date} date={date} />
}

function LoadedEditionPage({ date }: { date: string }) {
  const loader = useCallback(
    (signal: AbortSignal) => getEditionByDate(date, signal),
    [date],
  )
  const { revision } = useContext(ArticleChanges)
  const { briefingRefresh } = useContext(LiveSyncContext)
  const { resource, retry } = useBriefingResource(loader, revision, briefingRefresh)

  if (resource.status === 'loading') return <LoadingPage />
  if (resource.status === 'error') return <ErrorPage retry={retry} />
  if (resource.status === 'not-found') return <MissingPage />

  const edition = resource.data

  return (
    <div className="wrap page">
      <PageTitle>{formatEditionDate(edition.date)}</PageTitle>
      <Link className="text-link back-link" to="/archive"><ArrowLeft size={15} aria-hidden="true" />返回歷史簡報</Link>
      <PageIntro icon={<CalendarDays size={24} />} title={formatEditionDate(edition.date)} description={edition.intro} />
      <Highlights edition={edition} />
      <EditionTopics edition={edition} />
    </div>
  )
}

function CollectionEmptyState({ message }: { message: string }) {
  return (
    <div className="empty-state">
      <BookOpen size={26} aria-hidden="true" />
      <h2>目前沒有內容</h2>
      <p>{message}</p>
    </div>
  )
}

function LoadingPage() {
  return (
    <div className="wrap page reading-page async-page" role="status" aria-live="polite" aria-busy="true">
      <PageTitle>載入中</PageTitle>
      <BookOpen size={28} aria-hidden="true" />
      <h1>正在載入簡報</h1>
      <p>正在從資料庫取得已發布內容。</p>
    </div>
  )
}

function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <div className="wrap page reading-page async-page" role="alert">
      <PageTitle>無法載入簡報</PageTitle>
      <BookOpen size={28} aria-hidden="true" />
      <h1>無法載入簡報</h1>
      <p>目前無法取得資料，請稍後再試。</p>
      <button type="button" className="outline-link" onClick={retry}>重試</button>
    </div>
  )
}

function NoPublishedEditions() {
  return (
    <div className="wrap page reading-page async-page">
      <PageTitle>尚無簡報</PageTitle>
      <BookOpen size={28} aria-hidden="true" />
      <h1>目前沒有已發布的簡報</h1>
      <p>新一期內容發布後會顯示在這裡。</p>
    </div>
  )
}

function MissingPage() {
  return (
    <div className="wrap page reading-page">
      <PageTitle>找不到頁面</PageTitle>
      <PageIntro icon={<BookOpen size={24} />} title="找不到頁面" description="這個頁面或簡報日期目前沒有資料。" />
      <Link className="outline-link" to="/archive"><ArrowLeft size={16} aria-hidden="true" />瀏覽歷史簡報</Link>
    </div>
  )
}

export function App() {
  const [change, setChange] = useState({ revision: 0, title: '' })
  const [liveSync, setLiveSync] = useState({ briefingRefresh: 0, runsRefresh: 0, wakeRefresh: 0 })

  function onDeleted(title: string) {
    setChange((previous) => ({ revision: previous.revision + 1, title }))
  }

  const handleBriefingChanged = useCallback(() => {
    setLiveSync((previous) => ({ ...previous, briefingRefresh: previous.briefingRefresh + 1 }))
  }, [])

  const handleRunsChanged = useCallback(() => {
    setLiveSync((previous) => ({ ...previous, runsRefresh: previous.runsRefresh + 1 }))
  }, [])

  const handleWakeRefresh = useCallback(() => {
    setLiveSync((previous) => ({ ...previous, wakeRefresh: previous.wakeRefresh + 1 }))
  }, [])

  useBriefingLiveSync({
    onBriefingChanged: handleBriefingChanged,
    onRunsChanged: handleRunsChanged,
    onWakeRefresh: handleWakeRefresh,
  })

  const liveSyncValue = useMemo(() => liveSync, [liveSync])

  return (
    <LiveSyncContext.Provider value={liveSyncValue}>
      <ArticleChanges.Provider value={{ revision: change.revision, onDeleted }}>
        <a href="#main-content" className="skip-link">跳到主要內容 <ArrowDown size={15} aria-hidden="true" /></a>
        <SiteHeader />
        <ScrollToContent />
        <main id="main-content" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/research" element={<CollectionPage kind="research" />} />
            <Route path="/research/:date/:id/read" element={<ResearchReaderPage />} />
            <Route path="/reading" element={<ReadingHistoryPage />} />
            <Route path="/news" element={<CollectionPage kind="news" />} />
            <Route path="/archive" element={<ArchivePage />} />
            <Route path="/archive/:date" element={<EditionPage />} />
            <Route path="/status" element={<StatusPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<MissingPage />} />
          </Routes>
        </main>
        <span className="sr-only" aria-live="polite">{change.title && `已刪除「${change.title}」。`}</span>
        <SiteFooter />
      </ArticleChanges.Provider>
    </LiveSyncContext.Provider>
  )
}
