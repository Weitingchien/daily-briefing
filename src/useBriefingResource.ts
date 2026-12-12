import { useCallback, useEffect, useState } from 'react'

import { BriefingApiError } from './briefing-api'

export type BriefingResource<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'not-found' }
  | { status: 'error' }

type ResourceLoader<T> = (signal: AbortSignal) => Promise<T>

export function useBriefingResource<T>(loader: ResourceLoader<T>, revision = 0): {
  resource: BriefingResource<T>
  retry: () => void
} {
  const [resource, setResource] = useState<BriefingResource<T>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    void loader(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResource({ status: 'success', data })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setResource(error instanceof BriefingApiError && error.status === 404
          ? { status: 'not-found' }
          : { status: 'error' })
      },
    )

    return () => controller.abort()
  }, [attempt, loader, revision])

  const retry = useCallback(() => {
    setResource({ status: 'loading' })
    setAttempt((value) => value + 1)
  }, [])
  return { resource, retry }
}
