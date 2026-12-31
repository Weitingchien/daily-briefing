import { env as transformersEnv } from '@huggingface/transformers'
import { KokoroTTS } from 'kokoro-js'

import {
  BrowserSpeechUnavailableError,
  createKokoroWorkerEngine,
} from './kokoro-speech-engine'
import type {
  KokoroBrowserBackend,
  KokoroLoadModelOptions,
  KokoroSynthesizerModel,
} from './kokoro-speech-engine'

export interface KokoroWorkerRequest {
  id: number
  type: 'synthesize'
  text: string
  voice?: string
  speed?: number
}

export type KokoroWorkerResponse =
  | {
    id: number
    type: 'progress'
    status: 'downloading' | 'loading' | 'generating'
    progress?: number
    backend?: KokoroBrowserBackend
  }
  | { id: number; type: 'result'; wavBuffer: ArrayBuffer; backend?: KokoroBrowserBackend }
  | {
    id: number
    type: 'error'
    code: 'WEBGPU_UNAVAILABLE' | 'WEBGPU_FAILED' | 'SPEECH_UNAVAILABLE' | 'SPEECH_FAILED'
    message: string
  }

interface NavigatorWithGpu extends Navigator {
  gpu?: {
    requestAdapter(): Promise<unknown | null>
  }
}

interface DedicatedWorkerScopeLike {
  onmessage: ((event: MessageEvent<KokoroWorkerRequest>) => void | Promise<void>) | null
  postMessage(message: KokoroWorkerResponse, transfer?: Transferable[]): void
}

const workerScope = self as unknown as DedicatedWorkerScopeLike

async function hasWebGpuAdapter(): Promise<boolean> {
  const gpu = (navigator as NavigatorWithGpu).gpu
  if (!gpu || typeof gpu.requestAdapter !== 'function') return false
  try {
    const adapter = await gpu.requestAdapter()
    return adapter !== null
  } catch {
    return false
  }
}

function hasWebAssembly(): boolean {
  return typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function'
}

function configureSingleThreadedWasm(): void {
  const wasmEnv = transformersEnv.backends?.onnx?.wasm
  if (!wasmEnv) return
  wasmEnv.numThreads = 1
  wasmEnv.proxy = false
  if (import.meta.env.PROD) {
    // Production builds emit ort-wasm-simd-threaded.jsep-*.wasm into dist/assets/ and
    // bundle the JSEP JS glue inside this worker. Clearing the jsDelivr default lets
    // onnxruntime-web load the same-origin .wasm asset directly via instantiateStreaming.
    wasmEnv.wasmPaths = undefined
  }
}

const speechEngine = createKokoroWorkerEngine({
  hasWebGpuAdapter,
  hasWebAssembly,
  configureSingleThreadedWasm,
  loadModel: (modelId, options: KokoroLoadModelOptions) => (
    KokoroTTS.from_pretrained(modelId, {
      dtype: options.dtype,
      device: options.device,
      progress_callback: options.progress_callback,
    }) as Promise<KokoroSynthesizerModel>
  ),
})

workerScope.onmessage = async (event: MessageEvent<KokoroWorkerRequest>) => {
  const request = event.data
  if (!request || request.type !== 'synthesize') return

  try {
    const { wavBuffer, backend } = await speechEngine.synthesize(
      {
        text: request.text,
        voice: request.voice,
        speed: request.speed,
      },
      (progress) => {
        const message: KokoroWorkerResponse = {
          id: request.id,
          type: 'progress',
          status: progress.status,
          progress: progress.progress,
          backend: progress.backend,
        }
        workerScope.postMessage(message)
      },
    )

    const response: KokoroWorkerResponse = {
      id: request.id,
      type: 'result',
      wavBuffer,
      backend,
    }
    workerScope.postMessage(response, [wavBuffer])
  } catch (error) {
    const failed: KokoroWorkerResponse = {
      id: request.id,
      type: 'error',
      code: error instanceof BrowserSpeechUnavailableError ? 'SPEECH_UNAVAILABLE' : 'SPEECH_FAILED',
      message: error instanceof Error ? error.message : 'Browser Kokoro speech synthesis failed.',
    }
    workerScope.postMessage(failed)
  }
}
