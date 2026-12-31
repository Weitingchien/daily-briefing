import { concatenateWavBuffers, splitSpeechChunks } from '../shared/speech-chunks'

export const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'
export const KOKORO_DEFAULT_VOICE = 'af_heart'

export type KokoroBrowserBackend = 'webgpu' | 'wasm'

export interface KokoroSpeechProgressInfo {
  status?: string
  progress?: number
}

export interface KokoroSynthesizerModel {
  readonly voices: Readonly<Record<string, unknown>>
  generate(text: string, options?: { voice?: string; speed?: number }): Promise<{
    toWav(): Uint8Array | ArrayBuffer
  }>
}

export interface KokoroLoadModelOptions {
  dtype: 'fp32' | 'q8'
  device: KokoroBrowserBackend
  progress_callback?: (info: KokoroSpeechProgressInfo) => void
}

export interface KokoroWorkerProgressUpdate {
  status: 'downloading' | 'loading' | 'generating'
  progress?: number
  backend: KokoroBrowserBackend
}

export interface KokoroSynthesizeInput {
  text: string
  voice?: string
  speed?: number
}

export class BrowserSpeechUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BrowserSpeechUnavailableError'
  }
}

export interface KokoroWorkerEngineDependencies {
  hasWebGpuAdapter: () => Promise<boolean>
  hasWebAssembly: () => boolean
  configureSingleThreadedWasm: () => void
  loadModel: (modelId: string, options: KokoroLoadModelOptions) => Promise<KokoroSynthesizerModel>
}

interface LoadedEngine {
  engine: KokoroSynthesizerModel
  backend: KokoroBrowserBackend
}

export function createKokoroWorkerEngine(dependencies: KokoroWorkerEngineDependencies) {
  let loadedPromise: Promise<LoadedEngine> | null = null
  let activeProgressHandler: ((update: KokoroWorkerProgressUpdate) => void) | null = null

  function emitProgress(update: KokoroWorkerProgressUpdate): void {
    activeProgressHandler?.(update)
  }

  function makeProgressCallback(backend: KokoroBrowserBackend) {
    return (info: KokoroSpeechProgressInfo) => {
      if (info.status === 'progress' && typeof info.progress === 'number') {
        emitProgress({
          status: 'downloading',
          progress: Math.max(0, Math.min(100, Math.round(info.progress))),
          backend,
        })
      } else if (info.status === 'ready') {
        emitProgress({
          status: 'loading',
          backend,
        })
      }
    }
  }

  async function initializeEngine(): Promise<LoadedEngine> {
    // Configure single-threaded WASM before the first ONNX runtime initialization so
    // neither WebGPU JSEP nor WASM fallback requires SharedArrayBuffer / COOP+COEP.
    dependencies.configureSingleThreadedWasm()

    const webGpuSupported = await dependencies.hasWebGpuAdapter()
    if (webGpuSupported) {
      emitProgress({ status: 'loading', backend: 'webgpu' })
      try {
        const engine = await dependencies.loadModel(KOKORO_MODEL_ID, {
          dtype: 'fp32',
          device: 'webgpu',
          progress_callback: makeProgressCallback('webgpu'),
        })
        return { engine, backend: 'webgpu' }
      } catch {
        // Fall through to single-threaded browser WASM when WebGPU initialization fails.
      }
    }

    if (!dependencies.hasWebAssembly()) {
      throw new BrowserSpeechUnavailableError('Neither WebGPU nor WebAssembly is available in this browser.')
    }

    dependencies.configureSingleThreadedWasm()
    emitProgress({ status: 'loading', backend: 'wasm' })
    try {
      const engine = await dependencies.loadModel(KOKORO_MODEL_ID, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: makeProgressCallback('wasm'),
      })
      return { engine, backend: 'wasm' }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Browser WASM Kokoro initialization failed.'
      throw new BrowserSpeechUnavailableError(reason)
    }
  }

  function ensureEngine(): Promise<LoadedEngine> {
    if (!loadedPromise) {
      loadedPromise = initializeEngine().catch((error: unknown) => {
        loadedPromise = null
        throw error
      })
    }
    return loadedPromise
  }

  async function synthesize(
    input: KokoroSynthesizeInput,
    onProgress?: (update: KokoroWorkerProgressUpdate) => void,
  ): Promise<{ wavBuffer: ArrayBuffer; backend: KokoroBrowserBackend }> {
    activeProgressHandler = onProgress ?? null
    try {
      const { engine, backend } = await ensureEngine()
      emitProgress({ status: 'generating', backend })

      const voice = input.voice && Object.hasOwn(engine.voices, input.voice)
        ? input.voice
        : KOKORO_DEFAULT_VOICE
      const speed = typeof input.speed === 'number' && Number.isFinite(input.speed)
        ? Math.max(0.5, Math.min(2, input.speed))
        : 1

      const chunks = splitSpeechChunks(input.text)
      if (chunks.length === 0) {
        throw new Error('No speakable text provided.')
      }

      const segmentWavs: Uint8Array[] = []
      for (const chunk of chunks) {
        const audio = await engine.generate(chunk.text, { voice, speed })
        const rawWav = audio.toWav()
        segmentWavs.push(rawWav instanceof Uint8Array ? rawWav : new Uint8Array(rawWav))
      }

      const combined = concatenateWavBuffers(
        segmentWavs,
        chunks.map((chunk) => chunk.pauseMsAfter),
      )
      const copy = new Uint8Array(combined.byteLength)
      copy.set(combined)
      return { wavBuffer: copy.buffer, backend }
    } finally {
      activeProgressHandler = null
    }
  }

  return {
    synthesize,
  }
}
