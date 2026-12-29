import { useEffect, useRef } from 'react'

import {
  briefingUpdateEventName,
  parseBriefingUpdateEvent,
} from '../shared/briefing-events'

export interface UseBriefingLiveSyncOptions {
  onBriefingChanged: () => void
  onRunsChanged: () => void
  onWakeRefresh?: () => void
  minWakeRefreshMs?: number
  now?: () => number
  eventSourceUrl?: string
  enableSse?: boolean
}

export const defaultMinWakeRefreshMs = 30_000

function readEventData(event: Event): string | null {
  if (!('data' in event)) return null
  const data = (event as MessageEvent<unknown>).data
  return typeof data === 'string' ? data : null
}

export function useBriefingLiveSync({
  onBriefingChanged,
  onRunsChanged,
  onWakeRefresh,
  minWakeRefreshMs = defaultMinWakeRefreshMs,
  now = Date.now,
  eventSourceUrl = '/api/events',
  enableSse = true,
}: UseBriefingLiveSyncOptions): void {
  const callbacksRef = useRef({ onBriefingChanged, onRunsChanged, onWakeRefresh, now })

  useEffect(() => {
    callbacksRef.current = { onBriefingChanged, onRunsChanged, onWakeRefresh, now }
  }, [onBriefingChanged, onRunsChanged, onWakeRefresh, now])

  useEffect(() => {
    let lastWakeRefreshAt = callbacksRef.current.now()

    function maybeTriggerWakeRefresh() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const currentTime = callbacksRef.current.now()
      if (currentTime - lastWakeRefreshAt < minWakeRefreshMs) return
      lastWakeRefreshAt = currentTime
      callbacksRef.current.onBriefingChanged()
      callbacksRef.current.onRunsChanged()
      callbacksRef.current.onWakeRefresh?.()
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        maybeTriggerWakeRefresh()
      }
    }

    function handleWindowFocus() {
      maybeTriggerWakeRefresh()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleWindowFocus)

    let eventSource: EventSource | null = null
    const handleUpdateEvent = (rawEvent: Event) => {
      const data = readEventData(rawEvent)
      if (data === null) return
      const parsed = parseBriefingUpdateEvent(data)
      if (!parsed) return

      if (parsed.type === 'briefing-published' || parsed.type === 'article-deleted') {
        callbacksRef.current.onBriefingChanged()
      } else if (parsed.type === 'briefing-run-updated') {
        callbacksRef.current.onRunsChanged()
      }
    }

    if (enableSse && typeof EventSource !== 'undefined') {
      eventSource = new EventSource(eventSourceUrl)
      eventSource.addEventListener(briefingUpdateEventName, handleUpdateEvent)
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleWindowFocus)
      if (eventSource) {
        eventSource.removeEventListener(briefingUpdateEventName, handleUpdateEvent)
        eventSource.close()
      }
    }
  }, [enableSse, eventSourceUrl, minWakeRefreshMs])
}
