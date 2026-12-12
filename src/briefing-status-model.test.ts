import { describe, expect, it } from 'vitest'

import type { BriefingRun } from '../shared/briefing-run'
import {
  formatRunTimestamp,
  getRunVisualState,
  getTodaySchedule,
  isBriefingRunTimedOut,
} from './briefing-status-model'

const preferences = { expectedRunTime: '08:00', scheduleTimezone: 'Asia/Taipei' }
const scheduled: BriefingRun = {
  runId: '25eb1e47-bbaf-4c28-80be-4325045d2b03',
  trigger: 'scheduled',
  targetEditionDate: '2026-12-03',
  status: 'running',
  stage: 'starting',
  startedAt: '2026-12-03T00:00:00.000Z',
  stageUpdatedAt: null,
  finishedAt: null,
  outcome: null,
}

describe('today’s briefing schedule', () => {
  it('becomes due at the configured local minute', () => {
    expect(getTodaySchedule([], preferences, new Date('2026-12-02T23:59:59.999Z'))).toEqual({
      scheduleDate: '2026-12-03',
      timing: 'not-due',
      run: null,
      latestScheduledRun: null,
    })
    expect(getTodaySchedule([], preferences, new Date('2026-12-03T00:00:00.000Z'))).toMatchObject({
      scheduleDate: '2026-12-03',
      timing: 'due',
      run: null,
    })
  })

  it('selects the latest scheduled attempt for that day and ignores a newer manual run', () => {
    const earlier = { ...scheduled, startedAt: '2026-12-02T22:00:00.000Z' }
    const manual = { ...scheduled, trigger: 'manual', startedAt: '2026-12-03T01:00:00.000Z' } as const

    expect(getTodaySchedule([manual, scheduled, earlier], preferences, new Date('2026-12-03T02:00:00.000Z')))
      .toEqual({
        scheduleDate: '2026-12-03',
        timing: 'due',
        run: scheduled,
        latestScheduledRun: scheduled,
      })
  })

  it('retains a previous day’s scheduled run without treating it as today’s run', () => {
    const previous = { ...scheduled, startedAt: '2026-12-02T15:59:00.000Z' }

    expect(getTodaySchedule([previous], preferences, new Date('2026-12-03T00:00:00.000Z')))
      .toEqual({
        scheduleDate: '2026-12-03',
        timing: 'due',
        run: null,
        latestScheduledRun: previous,
      })
  })

  it('matches the start date in the schedule zone even when the Taipei edition date differs', () => {
    const overseas = { ...scheduled, startedAt: '2026-12-03T04:00:00.000Z' }
    const localPreferences = { expectedRunTime: '20:00', scheduleTimezone: 'America/Los_Angeles' }

    expect(getTodaySchedule([overseas], localPreferences, new Date('2026-12-03T04:30:00.000Z')))
      .toMatchObject({
        scheduleDate: '2026-12-02',
        timing: 'due',
        run: overseas,
      })
  })

  it('uses the local wall clock after a daylight-saving jump', () => {
    const spring = { expectedRunTime: '02:30', scheduleTimezone: 'America/Los_Angeles' }
    expect(getTodaySchedule([], spring, new Date('2026-03-08T09:59:00.000Z')).timing).toBe('not-due')
    expect(getTodaySchedule([], spring, new Date('2026-03-08T10:00:00.000Z')).timing).toBe('due')
  })

  it('retains history when schedule preferences are missing or the zone cannot be used', () => {
    for (const unavailable of [
      null,
      { ...preferences, expectedRunTime: '24:00' },
      { ...preferences, scheduleTimezone: 'Invalid/Timezone' },
    ]) {
      expect(getTodaySchedule([scheduled], unavailable, new Date('2026-12-03T02:00:00.000Z')))
        .toEqual({
          scheduleDate: null,
          timing: 'unknown',
          run: null,
          latestScheduledRun: scheduled,
        })
    }
  })
})

it('formats an execution timestamp in Taipei time across midnight', () => {
  expect(formatRunTimestamp('2026-12-02T20:17:05.458Z')).toBe('2026-12-03 04:17:05')
})

describe('running briefing timeout', () => {
  it('marks an active run as timed out only after more than 15 minutes without progress', () => {
    expect(isBriefingRunTimedOut(scheduled, new Date('2026-12-03T00:15:00.000Z'))).toBe(false)
    expect(getRunVisualState(scheduled, new Date('2026-12-03T00:15:00.000Z'))).toBe('running')
    expect(isBriefingRunTimedOut(scheduled, new Date('2026-12-03T00:15:00.001Z'))).toBe(true)
    expect(getRunVisualState(scheduled, new Date('2026-12-03T00:15:00.001Z'))).toBe('timed-out')
  })

  it('measures the 15-minute window from stageUpdatedAt when in-progress stages advance', () => {
    const collecting: BriefingRun = {
      ...scheduled,
      stage: 'collecting_candidates',
      stageUpdatedAt: '2026-12-03T00:10:00.000Z',
    }
    expect(isBriefingRunTimedOut(collecting, new Date('2026-12-03T00:25:00.000Z'))).toBe(false)
    expect(isBriefingRunTimedOut(collecting, new Date('2026-12-03T00:25:01.000Z'))).toBe(true)
  })

  it('never marks a completed run as timed out', () => {
    const completed: BriefingRun = {
      ...scheduled,
      status: 'published',
      stage: 'publishing',
      finishedAt: '2026-12-03T00:02:00.000Z',
      outcome: 'published',
    }
    expect(isBriefingRunTimedOut(completed, new Date('2026-12-04T00:00:00.000Z'))).toBe(false)
    expect(getRunVisualState(completed, new Date('2026-12-04T00:00:00.000Z'))).toBe('published')
  })
})
