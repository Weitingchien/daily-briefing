import type { BriefingRun } from '../shared/briefing-run'
import type { BriefingPreferences } from '../shared/preferences'

type SchedulePreferences = Pick<BriefingPreferences, 'expectedRunTime' | 'scheduleTimezone'>

interface TodaySchedule {
  scheduleDate: string | null
  run: BriefingRun | null
  latestScheduledRun: BriefingRun | null
  timing: 'not-due' | 'due' | 'unknown'
}

function scheduleClock(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
}

function readClock(formatter: Intl.DateTimeFormat, date: Date) {
  const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]))
  return {
    date: `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    seconds: parts.second,
  }
}

const taipeiClock = scheduleClock('Asia/Taipei')

export const briefingRunTimeoutMs = 15 * 60 * 1000

export type RunVisualState = BriefingRun['status'] | 'timed-out'

export function isBriefingRunTimedOut(run: BriefingRun, now: Date): boolean {
  if (run.status !== 'running') return false
  const lastActivityMs = Date.parse(run.stageUpdatedAt ?? run.startedAt)
  const nowMs = now.getTime()
  if (!Number.isFinite(lastActivityMs) || !Number.isFinite(nowMs)) return false
  return nowMs - lastActivityMs > briefingRunTimeoutMs
}

export function getRunVisualState(run: BriefingRun, now: Date): RunVisualState {
  return isBriefingRunTimedOut(run, now) ? 'timed-out' : run.status
}

export function formatRunTimestamp(timestamp: string): string {
  const { date, time, seconds } = readClock(taipeiClock, new Date(timestamp))
  return `${date} ${time}:${seconds}`
}

export function getTodaySchedule(
  runs: readonly BriefingRun[],
  preferences: SchedulePreferences | null,
  now: Date,
): TodaySchedule {
  const latestScheduledRun = runs.find((run) => run.trigger === 'scheduled') ?? null
  const unknown: TodaySchedule = {
    scheduleDate: null,
    run: null,
    latestScheduledRun,
    timing: 'unknown',
  }
  if (
    !preferences
    || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(preferences.expectedRunTime)
    || !Number.isFinite(now.getTime())
  ) return unknown

  let formatter: Intl.DateTimeFormat
  try {
    formatter = scheduleClock(preferences.scheduleTimezone)
  } catch {
    return unknown
  }
  const today = readClock(formatter, now)

  // The API already returns attempts newest first. Compare the execution date
  // in the schedule zone because the target edition date is always Taipei-based.
  const run = runs.find((candidate) => (
    candidate.trigger === 'scheduled'
    && readClock(formatter, new Date(candidate.startedAt)).date === today.date
  )) ?? null

  return {
    scheduleDate: today.date,
    run,
    latestScheduledRun,
    timing: today.time >= preferences.expectedRunTime ? 'due' : 'not-due',
  }
}
