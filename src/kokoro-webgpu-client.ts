import type { KokoroBrowserBackend } from './kokoro-speech-engine'
import type {
  KokoroWorkerRequest,
  KokoroWorkerResponse,
} from './kokoro-speech.worker'

export interface WebGpuSpeechProgress {
  status: 'downloading' | 'loading' | 'generating'
  progress?: number
  backend?: KokoroBrowserBackend
}

export interface WebGpuSpeechOptions {
  text: string
  voice?: string
  speed?: number
  signal?: AbortSignal
  onProgress?: (progress: WebGpuSpeechProgress) => void
}

interface NavigatorWithGpu extends Navigator {
  gpu?: {
    requestAdapter(): Promise<unknown | null>
  }
}

interface PendingRequest {
  resolve: (blob: Blob | null) => void
  onProgress?: (progress: WebGpuSpeechProgress) => void
  signal?: AbortSignal
  onAbort?: () => void
}

export interface KokoroWebGpuWorkerLike {
  postMessage(message: KokoroWorkerRequest): void
  onmessage: ((event: MessageEvent<KokoroWorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  terminate(): void
}

export function createKokoroWebGpuClient(dependencies?: {
  hasWebGpu?: () => Promise<boolean>
  hasWebAssembly?: () => boolean
  createWorker?: () => KokoroWebGpuWorkerLike
}) {
  let worker: KokoroWebGpuWorkerLike | null = null
  let unavailable = false
  let nextRequestId = 1
  const pending = new Map<number, PendingRequest>()

  const checkWebGpu = dependencies?.hasWebGpu ?? (async () => {
    if (typeof window === 'undefined' || typeof Worker === 'undefined') return false
    const gpu = (navigator as NavigatorWithGpu).gpu
    if (!gpu || typeof gpu.requestAdapter !== 'function') return false
    try {
      const adapter = await gpu.requestAdapter()
      return adapter !== null
    } catch {
      return false
    }
  })

  const checkWebAssembly = dependencies?.hasWebAssembly ?? (() => (
    typeof window !== 'undefined'
    && typeof Worker !== 'undefined'
    && typeof WebAssembly === 'object'
    && typeof WebAssembly.instantiate === 'function'
  ))

  const makeWorker: () => KokoroWebGpuWorkerLike = dependencies?.createWorker ?? (() => (
    new Worker(new URL('./kokoro-speech.worker.ts', import.meta.url), { type: 'module' })
  ))

  function failAllPending() {
    for (const [id, entry] of pending) {
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener('abort', entry.onAbort)
      }
      pending.delete(id)
      entry.resolve(null)
    }
  }

  function ensureWorker(): KokoroWebGpuWorkerLike | null {
    if (unavailable) return null
    if (worker) return worker

    try {
      const created = makeWorker()
      created.onmessage = (event: MessageEvent<KokoroWorkerResponse>) => {
        const message = event.data
        if (!message) return
        const entry = pending.get(message.id)
        if (!entry) return

        if (message.type === 'progress') {
          entry.onProgress?.({
            status: message.status,
            progress: message.progress,
            backend: message.backend,
          })
          return
        }

        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener('abort', entry.onAbort)
        }
        pending.delete(message.id)

        if (message.type === 'result') {
          entry.resolve(new Blob([message.wavBuffer], { type: 'audio/wav' }))
          return
        }

        if (message.code === 'WEBGPU_UNAVAILABLE' || message.code === 'SPEECH_UNAVAILABLE') {
          unavailable = true
          created.terminate()
          if (worker === created) worker = null
        }
        entry.resolve(null)
      }

      created.onerror = () => {
        unavailable = true
        created.terminate()
        if (worker === created) worker = null
        failAllPending()
      }

      worker = created
      return created
    } catch {
      unavailable = true
      return null
    }
  }

  async function synthesize(options: WebGpuSpeechOptions): Promise<Blob | null> {
    if (unavailable || options.signal?.aborted) return null

    const webGpuSupported = await checkWebGpu()
    if (options.signal?.aborted) return null
    const supported = webGpuSupported || checkWebAssembly()
    if (!supported) {
      unavailable = true
      return null
    }

    const activeWorker = ensureWorker()
    if (!activeWorker) return null

    const id = nextRequestId
    nextRequestId += 1

    return new Promise<Blob | null>((resolve) => {
      const entry: PendingRequest = {
        resolve,
        onProgress: options.onProgress,
        signal: options.signal,
      }

      if (options.signal) {
        const onAbort = () => {
          pending.delete(id)
          resolve(null)
        }
        entry.onAbort = onAbort
        options.signal.addEventListener('abort', onAbort, { once: true })
      }

      pending.set(id, entry)
      activeWorker.postMessage({
        id,
        type: 'synthesize',
        text: options.text,
        voice: options.voice,
        speed: options.speed,
      })
    })
  }

  function dispose() {
    failAllPending()
    if (worker) {
      worker.terminate()
      worker = null
    }
  }

  return {
    synthesize,
    dispose,
  }
}

export const kokoroWebGpuClient = createKokoroWebGpuClient()
