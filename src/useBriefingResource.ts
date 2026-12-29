import { useCallback, useEffect, useRef, useState } from 'react'

import { BriefingApiError } from './briefing-api'

export type BriefingResource<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'not-found' }
  | { status: 'error' }

type ResourceLoader<T> = (signal: AbortSignal) => Promise<T>

export function useBriefingResource<T>(
  loader: ResourceLoader<T>,
  revision = 0,
  silentRevision = 0,
): {
  resource: BriefingResource<T>
  retry: () => void
} {
  const [resource, setResource] = useState<BriefingResource<T>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const lastTriggerRef = useRef({ attempt: 0, loader, revision, silentRevision })

  useEffect(() => {
    const controller = new AbortController()
    const previous = lastTriggerRef.current
    const isSilentRefresh = previous.silentRevision !== silentRevision
      && previous.revision === revision
      && previous.attempt === attempt
      && previous.loader === loader
    lastTriggerRef.current = { attempt, loader, revision, silentRevision }

    void loader(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResource({ status: 'success', data })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setResource((current) => {
          if (error instanceof BriefingApiError && error.status === 404) {
            return { status: 'not-found' }
          }
          if (isSilentRefresh && (current.status === 'success' || current.status === 'not-found')) {
            return current
          }
          return { status: 'error' }
        })
      },
    )

    return () => controller.abort()
  }, [attempt, loader, revision, silentRevision])

  const retry = useCallback(() => {
    setResource({ status: 'loading' })
    setAttempt((value) => value + 1)
  }, [])
  return { resource, retry }
}
