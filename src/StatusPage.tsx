import { useContext, useEffect, useState } from 'react'
import { Activity, AlertTriangle, ArrowRight, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'

import { briefingRunRetentionDays } from '../shared/briefing-run'
import type { BriefingRun, BriefingRunOutcome } from '../shared/briefing-run'
import type { BriefingPreferences } from '../shared/preferences'
import { BriefingApiError } from './briefing-api'
import { getBriefingPreferences } from './briefing-preferences-api'
import {
  deleteAllBriefingRuns,
  getBriefingHealth,
  getBriefingRuns,
  getTunnelHealth,
} from './briefing-run-api'
import {
  formatRunTimestamp,
  getRunVisualState,
  getTodaySchedule,
  isBriefingRunTimedOut,
} from './briefing-status-model'
import type { RunVisualState } from './briefing-status-model'
import { LiveSyncContext } from './live-sync-context'
import { useBriefingResource } from './useBriefingResource'
import type { BriefingResource } from './useBriefingResource'

const runStatusLabels: Record<RunVisualState, string> = {
  running: '執行中',
  'timed-out': '逾時未回報',
  published: '已發布',
  skipped: '正常略過',
  failed: '執行失敗',
}

const stageLabels: Record<BriefingRun['stage'], string> = {
  starting: '建立執行紀錄',
  loading_preferences: '讀取偏好',
  checking_service: '檢查本機服務',
  collecting_candidates: '搜尋候選內容',
  checking_sources: '檢查重複來源',
  publishing: '發布簡報',
}

const outcomeDescriptions: Record<BriefingRunOutcome, string> = {
  no_keywords: '尚未設定關鍵字。',
  no_new_content: '沒有符合條件的新內容。',
  preferences_unavailable: '無法讀取本機偏好。',
  service_unavailable: '本機 API 或資料庫無法使用。',
  search_failed: '搜尋候選內容失敗。',
  source_check_failed: '無法確認候選來源是否已使用。',
  publish_failed: '本次簡報未能發布。',
  published: '新的簡報已發布。',
  unchanged: '相同內容的簡報已存在。',
}

const tunnelHealthLabels = {
  ready: 'Secure MCP Tunnel 已就緒',
  not_ready: 'Secure MCP Tunnel 尚未就緒',
  unavailable: '無法連到 Secure MCP Tunnel',
  not_configured: '未使用 Secure MCP Tunnel（僅雲端 ChatGPT 排程需要）',
}

async function loadRuns(signal: AbortSignal) {
  const runs = await getBriefingRuns(signal)
  return { runs, checkedAt: new Date() }
}

async function loadHealth(signal: AbortSignal) {
  try {
    await getBriefingHealth(signal)
    return 'healthy' as const
  } catch (error) {
    if (error instanceof BriefingApiError && error.status === 503 && error.code === 'DATABASE_UNAVAILABLE') {
      return 'database-unavailable' as const
    }
    throw error
  }
}

type RunSnapshot = Awaited<ReturnType<typeof loadRuns>>
type Health = Awaited<ReturnType<typeof loadHealth>>
type TunnelHealth = Awaited<ReturnType<typeof getTunnelHealth>>

function RunBadge({ run, now }: { run: BriefingRun; now: Date }) {
  const state = getRunVisualState(run, now)
  return (
    <span className={`run-badge run-badge--${state}`}>
      {state === 'running' && <LoaderCircle size={13} className="run-spinner" aria-hidden="true" />}
      {state === 'timed-out' && <AlertTriangle size={13} aria-hidden="true" />}
      {runStatusLabels[state]}
    </span>
  )
}

function RunTimestamp({ value }: { value: string }) {
  return <time dateTime={value}>{formatRunTimestamp(value)}</time>
}

function RunMessage({ run, now }: { run: BriefingRun; now: Date }) {
  if (run.outcome) return <p>{outcomeDescriptions[run.outcome]}</p>
  if (isBriefingRunTimedOut(run, now)) {
    return <p>逾時未回報（可能已中斷），最後階段：{stageLabels[run.stage]}。</p>
  }
  return (
    <p>
      {run.stage === 'starting'
        ? '已收到開始回報，等待結案。'
        : `目前位於「${stageLabels[run.stage]}」階段，等待回報。`}
    </p>
  )
}

function EditionLink({ date }: { date: string }) {
  return <Link className="text-link" to={`/archive/${date}`}>查看簡報 <ArrowRight size={15} aria-hidden="true" /></Link>
}

function TodayStatus({ runs, preferences }: {
  runs: BriefingResource<RunSnapshot>
  preferences: BriefingResource<BriefingPreferences>
}) {
  if (runs.status === 'loading' || preferences.status === 'loading') return <p>正在查詢今日排程。</p>
  if (runs.status !== 'success') return <p>無法讀取執行紀錄，請重新整理。</p>
  if (preferences.status !== 'success') return <p>無法讀取本機排程設定。</p>

  const { scheduleDate, run, timing } = getTodaySchedule(runs.data.runs, preferences.data, runs.data.checkedAt)
  return (
    <>
      {scheduleDate && <p className="status-date"><time dateTime={scheduleDate}>{scheduleDate}</time></p>}
      {run ? (
        <>
          <RunBadge run={run} now={runs.data.checkedAt} />
          <RunMessage run={run} now={runs.data.checkedAt} />
          <p>開始於 <RunTimestamp value={run.startedAt} />（台灣時間）</p>
        </>
      ) : timing === 'not-due' ? (
        <p className="status-highlight">尚未到本機設定的執行時間</p>
      ) : timing === 'due' ? (
        <>
          <p className="status-highlight">尚未收到排程回報</p>
          <p>可在排程介面（Antigravity Automation 或 ChatGPT 已排程）查詢觸發情況，或重新整理以取得最新紀錄。</p>
        </>
      ) : <p>無法確認本機排程的日期與時間。</p>}
    </>
  )
}

function ServiceStatus({ health }: { health: BriefingResource<Health> }) {
  if (health.status === 'loading') return <p>正在檢查本機服務。</p>
  if (health.status !== 'success') return <p>無法確認 API 與 PostgreSQL 的狀態。</p>
  return health.data === 'healthy'
    ? <p className="status-health-ok"><Activity size={17} aria-hidden="true" /> API 與 PostgreSQL 可用</p>
    : <p>API 有回應，PostgreSQL 目前無法使用。</p>
}

function TunnelServiceStatus({ health }: { health: BriefingResource<TunnelHealth> }) {
  if (health.status === 'loading') return <p role="status">正在檢查 Secure MCP Tunnel。</p>
  if (health.status !== 'success') return <p role="status">無法確認 Secure MCP Tunnel 的狀態。</p>
  return (
    <p role="status" className={health.data === 'ready' ? 'status-health-ok' : undefined}>
      {health.data === 'ready' && <Activity size={17} aria-hidden="true" />}
      {tunnelHealthLabels[health.data]}
    </p>
  )
}

function formatDuration(start: string, finish: string): string {
  const seconds = Math.floor((Date.parse(finish) - Date.parse(start)) / 1000)
  if (seconds === 0) return '不到 1 秒'
  const minutes = Math.floor(seconds / 60)
  if (minutes === 0) return `${seconds} 秒`
  return `${minutes} 分 ${seconds % 60} 秒`
}

function HistoryEntry({ run, now }: { run: BriefingRun; now: Date }) {
  const timedOut = isBriefingRunTimedOut(run, now)
  return (
    <li className="status-run">
      <div className="status-run-heading">
        <h3><time dateTime={run.targetEditionDate}>{run.targetEditionDate}</time></h3>
        <span className="status-trigger">{run.trigger === 'scheduled' ? '自動排程' : '手動執行'}</span>
        <RunBadge run={run} now={now} />
      </div>
      <RunMessage run={run} now={now} />
      <dl className="status-run-details">
        <div><dt>開始</dt><dd><RunTimestamp value={run.startedAt} /></dd></div>
        {run.stageUpdatedAt && <div><dt>階段更新</dt><dd><RunTimestamp value={run.stageUpdatedAt} /></dd></div>}
        <div>
          <dt>完成</dt>
          <dd>
            {run.finishedAt ? (
              <RunTimestamp value={run.finishedAt} />
            ) : timedOut ? (
              <span className="run-timed-out">
                <AlertTriangle size={14} aria-hidden="true" /> 逾時未回報（可能已中斷）
              </span>
            ) : (
              <span className="run-waiting">
                <LoaderCircle size={14} className="run-spinner" aria-hidden="true" /> 等待回報
              </span>
            )}
          </dd>
        </div>
        {run.finishedAt && <div><dt>耗時</dt><dd>{formatDuration(run.startedAt, run.finishedAt)}</dd></div>}
        <div><dt>階段</dt><dd>{stageLabels[run.stage]}</dd></div>
      </dl>
      {run.status === 'published' && <EditionLink date={run.targetEditionDate} />}
      <details className="status-run-id">
        <summary>執行編號</summary>
        <code>{run.runId}</code>
      </details>
    </li>
  )
}

export function StatusPage() {
  const { runsRefresh, wakeRefresh } = useContext(LiveSyncContext)
  const { resource: runs, retry: refreshRuns } = useBriefingResource(loadRuns, 0, runsRefresh)
  const { resource: preferences, retry: refreshPreferences } = useBriefingResource(
    getBriefingPreferences,
    0,
    wakeRefresh,
  )
  const { resource: health, retry: refreshHealth } = useBriefingResource(loadHealth, 0, wakeRefresh)
  const { resource: tunnelHealth, retry: refreshTunnelHealth } = useBriefingResource(
    getTunnelHealth,
    0,
    wakeRefresh,
  )
  const [clearState, setClearState] = useState<'idle' | 'pending' | 'cleared' | 'error'>('idle')
  const loading = [runs, preferences, health, tunnelHealth].some((resource) => resource.status === 'loading')
  const latestScheduledRun = runs.status === 'success'
    ? runs.data.runs.find((run) => run.trigger === 'scheduled')
    : undefined

  async function clearAllRuns() {
    setClearState('pending')
    try {
      await deleteAllBriefingRuns()
      setClearState('cleared')
      refreshRuns()
    } catch {
      setClearState('error')
    }
  }

  useEffect(() => {
    document.title = '排程狀態 | Daily Briefing'
  }, [])

  return (
    <div className="wrap page reading-page status-page">
      <header className="page-intro status-intro">
        <div>
          <span className="intro-icon" aria-hidden="true"><Activity size={24} /></span>
          <h1>排程狀態</h1>
          <p className="intro-description">查看每日排程送到這台電腦的執行回報。</p>
        </div>
        <button
          type="button"
          className="outline-link"
          disabled={loading || clearState === 'pending'}
          onClick={() => {
            setClearState('idle')
            refreshRuns()
            refreshPreferences()
            refreshHealth()
            refreshTunnelHealth()
          }}
        >
          <RefreshCw size={16} aria-hidden="true" /> 重新整理
        </button>
      </header>

      <div className="status-overview">
        <section className="status-card status-today" aria-labelledby="today-schedule-heading">
          <h2 id="today-schedule-heading">今日排程</h2>
          <div className="status-schedule-summary" aria-live="polite">
            <TodayStatus runs={runs} preferences={preferences} />
          </div>
          <div className="status-expectation">
            <p>{preferences.status === 'success'
              ? `本機預期每天 ${preferences.data.expectedRunTime}（${preferences.data.scheduleTimezone}）`
              : '本機預期時間暫不可用'}</p>
            <Link className="text-link" to="/settings">前往本機設定 <ArrowRight size={15} aria-hidden="true" /></Link>
          </div>
        </section>

        <div className="status-side">
          <section className="status-card" aria-labelledby="latest-schedule-heading">
            <h2 id="latest-schedule-heading">最近一次排程</h2>
            {latestScheduledRun && runs.status === 'success' ? (
              <>
                <p><RunTimestamp value={latestScheduledRun.startedAt} />（台灣時間）</p>
                <RunBadge run={latestScheduledRun} now={runs.data.checkedAt} />
                <RunMessage run={latestScheduledRun} now={runs.data.checkedAt} />
              </>
            ) : <p>{runs.status === 'success' ? '近期沒有排程回報。' :
              runs.status === 'loading' ? '正在查詢排程紀錄。' : '暫時無法查詢。'}</p>}
          </section>
          <section className="status-card" aria-labelledby="service-status-heading">
            <h2 id="service-status-heading">本機服務</h2>
            <ServiceStatus health={health} />
            <TunnelServiceStatus health={tunnelHealth} />
          </section>
        </div>
      </div>

      <section className="status-history" aria-labelledby="status-history-heading" aria-busy={runs.status === 'loading'}>
        <div className="status-history-heading">
          <div className="status-history-title-row">
            <h2 id="status-history-heading">最近執行紀錄</h2>
            <button
              type="button"
              className="outline-link status-clear-button"
              disabled={clearState === 'pending' || runs.status !== 'success' || runs.data.runs.length === 0}
              onClick={() => { void clearAllRuns() }}
            >
              <Trash2 size={15} aria-hidden="true" />
              {clearState === 'pending' ? '刪除中…' : '刪除全部紀錄'}
            </button>
          </div>
          <p>
            最近 {briefingRunRetentionDays} 天（最多 20 筆），包含排程與手動執行；超過 {briefingRunRetentionDays} 天的紀錄會自動刪除。所有紀錄時間以台灣時間顯示。
          </p>
          {runs.status === 'success' && (
            <p>最後查詢 <RunTimestamp value={runs.data.checkedAt.toISOString()} /></p>
          )}
          {clearState === 'error' && (
            <p className="status-clear-feedback status-clear-feedback--error" role="alert">
              無法刪除執行紀錄，請再試一次。
            </p>
          )}
          {clearState === 'cleared' && (
            <p className="status-clear-feedback" role="status" aria-live="polite">
              已刪除全部執行紀錄。
            </p>
          )}
        </div>
        {runs.status === 'loading' ? <p role="status">正在載入執行紀錄。</p>
          : runs.status !== 'success' ? <p role="alert">無法載入執行紀錄，請重新整理。</p>
            : runs.data.runs.length ? (
              <ol className="status-history-list">
                {runs.data.runs.map((run) => (
                  <HistoryEntry key={run.runId} run={run} now={runs.data.checkedAt} />
                ))}
              </ol>
            ) : <p className="status-card">目前沒有執行紀錄。</p>}
      </section>
    </div>
  )
}
