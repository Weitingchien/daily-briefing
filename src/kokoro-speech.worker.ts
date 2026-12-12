import { KokoroTTS } from 'kokoro-js'

import { concatenateWavBuffers, splitSpeechChunks } from '../shared/speech-chunks'

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'
const DEFAULT_VOICE = 'af_heart'

export interface KokoroWorkerRequest {
  id: number
  type: 'synthesize'
  text: string
  voice?: string
  speed?: number
}

export type KokoroWorkerResponse =
  | { id: number; type: 'progress'; status: 'downloading' | 'loading' | 'generating'; progress?: number }
  | { id: number; type: 'result'; wavBuffer: ArrayBuffer }
  | { id: number; type: 'error'; code: 'WEBGPU_UNAVAILABLE' | 'WEBGPU_FAILED'; message: string }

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

let enginePromise: Promise<KokoroTTS> | null = null
let activeRequestId = 0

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

function getEngine(): Promise<KokoroTTS> {
  if (!enginePromise) {
    enginePromise = KokoroTTS.from_pretrained(MODEL_ID, {
      dtype: 'fp32',
      device: 'webgpu',
      progress_callback: (info) => {
        if (!activeRequestId) return
        if (info.status === 'progress' && typeof info.progress === 'number') {
          const message: KokoroWorkerResponse = {
            id: activeRequestId,
            type: 'progress',
            status: 'downloading',
            progress: Math.max(0, Math.min(100, Math.round(info.progress))),
          }
          workerScope.postMessage(message)
        } else if (info.status === 'ready') {
          const message: KokoroWorkerResponse = {
            id: activeRequestId,
            type: 'progress',
            status: 'loading',
          }
          workerScope.postMessage(message)
        }
      },
    }).catch((error: unknown) => {
      enginePromise = null
      throw error
    })
  }
  return enginePromise
}

workerScope.onmessage = async (event: MessageEvent<KokoroWorkerRequest>) => {
  const request = event.data
  if (!request || request.type !== 'synthesize') return

  activeRequestId = request.id
  try {
    if (!enginePromise) {
      const supported = await hasWebGpuAdapter()
      if (!supported) {
        const unavailable: KokoroWorkerResponse = {
          id: request.id,
          type: 'error',
          code: 'WEBGPU_UNAVAILABLE',
          message: 'WebGPU adapter is unavailable in this browser.',
        }
        workerScope.postMessage(unavailable)
        return
      }
      const loadingMsg: KokoroWorkerResponse = {
        id: request.id,
        type: 'progress',
        status: 'loading',
      }
      workerScope.postMessage(loadingMsg)
    }

    const engine = await getEngine()
    const generatingMsg: KokoroWorkerResponse = {
      id: request.id,
      type: 'progress',
      status: 'generating',
    }
    workerScope.postMessage(generatingMsg)

    const voice = (request.voice && Object.hasOwn(engine.voices, request.voice)
      ? request.voice
      : DEFAULT_VOICE) as keyof typeof engine.voices
    const speed = typeof request.speed === 'number' && Number.isFinite(request.speed)
      ? Math.max(0.5, Math.min(2, request.speed))
      : 1

    const chunks = splitSpeechChunks(request.text)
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

    const response: KokoroWorkerResponse = {
      id: request.id,
      type: 'result',
      wavBuffer: copy.buffer,
    }
    workerScope.postMessage(response, [copy.buffer])
  } catch (error) {
    const failed: KokoroWorkerResponse = {
      id: request.id,
      type: 'error',
      code: 'WEBGPU_FAILED',
      message: error instanceof Error ? error.message : 'WebGPU Kokoro synthesis failed.',
    }
    workerScope.postMessage(failed)
  } finally {
    if (activeRequestId === request.id) {
      activeRequestId = 0
    }
  }
}
