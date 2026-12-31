// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'

import {
  BrowserSpeechUnavailableError,
  createKokoroWorkerEngine,
} from './kokoro-speech-engine'
import type {
  KokoroLoadModelOptions,
  KokoroWorkerProgressUpdate,
} from './kokoro-speech-engine'
import type { KokoroWorkerRequest, KokoroWorkerResponse } from './kokoro-speech.worker'
import { createKokoroWebGpuClient } from './kokoro-webgpu-client'
import type { KokoroWebGpuWorkerLike, WebGpuSpeechProgress } from './kokoro-webgpu-client'

class FakeWorker implements KokoroWebGpuWorkerLike {
  readonly posted: KokoroWorkerRequest[] = []
  terminated = false
  onmessage: ((event: MessageEvent<KokoroWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null

  postMessage(message: KokoroWorkerRequest): void {
    this.posted.push(message)
  }

  emitMessage(data: KokoroWorkerResponse): void {
    this.onmessage?.({ data } as MessageEvent<KokoroWorkerResponse>)
  }

  emitError(): void {
    this.onerror?.(new ErrorEvent('error'))
  }

  terminate(): void {
    this.terminated = true
  }
}

function makeSampleWav(payloadBytes = 16): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + payloadBytes)
  const view = new DataView(bytes.buffer)
  bytes.set(Buffer.from('RIFF'), 0)
  view.setUint32(4, 36 + payloadBytes, true)
  bytes.set(Buffer.from('WAVE'), 8)
  bytes.set(Buffer.from('fmt '), 12)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 24_000, true)
  view.setUint32(28, 48_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  bytes.set(Buffer.from('data'), 36)
  view.setUint32(40, payloadBytes, true)
  return bytes
}

describe('kokoro-webgpu-client', () => {
  it('streams progress updates and returns a WAV Blob when WebGPU succeeds', async () => {
    const worker = new FakeWorker()
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => true,
      hasWebAssembly: () => true,
      createWorker: () => worker,
    })

    const progressEvents: WebGpuSpeechProgress[] = []
    const promise = client.synthesize({
      text: 'The Bitter Lesson holds true.',
      onProgress: (event) => progressEvents.push(event),
    })

    await vi.waitFor(() => expect(worker.posted).toHaveLength(1))
    const req = worker.posted[0]
    expect(req.text).toBe('The Bitter Lesson holds true.')

    worker.emitMessage({ id: req.id, type: 'progress', status: 'downloading', progress: 50, backend: 'webgpu' })
    worker.emitMessage({ id: req.id, type: 'progress', status: 'generating', backend: 'webgpu' })
    const wavBytes = new Uint8Array(64)
    wavBytes.set(Buffer.from('RIFF'), 0)
    worker.emitMessage({ id: req.id, type: 'result', wavBuffer: wavBytes.buffer, backend: 'webgpu' })

    const blob = await promise
    expect(blob).toBeInstanceOf(Blob)
    expect(blob?.type).toBe('audio/wav')
    expect(blob?.size).toBe(64)
    expect(progressEvents).toEqual([
      { status: 'downloading', progress: 50, backend: 'webgpu' },
      { status: 'generating', progress: undefined, backend: 'webgpu' },
    ])

    client.dispose()
    expect(worker.terminated).toBe(true)
  })

  it('spawns the worker for browser WASM fallback when WebGPU is unavailable but WebAssembly is supported', async () => {
    const worker = new FakeWorker()
    const createWorker = vi.fn(() => worker)
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => false,
      hasWebAssembly: () => true,
      createWorker,
    })

    const progressEvents: WebGpuSpeechProgress[] = []
    const promise = client.synthesize({
      text: 'WASM fallback test.',
      onProgress: (event) => progressEvents.push(event),
    })

    await vi.waitFor(() => expect(worker.posted).toHaveLength(1))
    const req = worker.posted[0]
    worker.emitMessage({ id: req.id, type: 'progress', status: 'loading', backend: 'wasm' })
    worker.emitMessage({ id: req.id, type: 'progress', status: 'generating', backend: 'wasm' })
    const wavBytes = makeSampleWav(16)
    worker.emitMessage({ id: req.id, type: 'result', wavBuffer: wavBytes.buffer, backend: 'wasm' })

    const blob = await promise
    expect(createWorker).toHaveBeenCalledTimes(1)
    expect(blob).toBeInstanceOf(Blob)
    expect(progressEvents).toEqual([
      { status: 'loading', progress: undefined, backend: 'wasm' },
      { status: 'generating', progress: undefined, backend: 'wasm' },
    ])
  })

  it('returns null without creating a worker when neither WebGPU nor WebAssembly is supported', async () => {
    const createWorker = vi.fn()
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => false,
      hasWebAssembly: () => false,
      createWorker,
    })

    expect(await client.synthesize({ text: 'Hello world.' })).toBeNull()
    expect(createWorker).not.toHaveBeenCalled()
  })

  it('disables browser worker and returns null when worker reports SPEECH_UNAVAILABLE', async () => {
    const worker = new FakeWorker()
    const createWorker = vi.fn(() => worker)
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => false,
      hasWebAssembly: () => true,
      createWorker,
    })

    const firstPromise = client.synthesize({ text: 'First call.' })
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1))
    worker.emitMessage({
      id: worker.posted[0].id,
      type: 'error',
      code: 'SPEECH_UNAVAILABLE',
      message: 'WASM init failed',
    })

    expect(await firstPromise).toBeNull()
    expect(worker.terminated).toBe(true)

    // Subsequent calls immediately return null without spawning a new worker.
    expect(await client.synthesize({ text: 'Second call.' })).toBeNull()
    expect(createWorker).toHaveBeenCalledTimes(1)
  })
})

describe('kokoro-speech-engine (WebGPU to single-threaded WASM fallback)', () => {
  it('falls back to single-threaded WASM with q8 dtype when WebGPU is unavailable', async () => {
    const configureSingleThreadedWasm = vi.fn()
    const loadCalls: KokoroLoadModelOptions[] = []
    const progressEvents: KokoroWorkerProgressUpdate[] = []
    const sampleWav = makeSampleWav(16)

    const engine = createKokoroWorkerEngine({
      hasWebGpuAdapter: async () => false,
      hasWebAssembly: () => true,
      configureSingleThreadedWasm,
      loadModel: async (_modelId, options) => {
        loadCalls.push(options)
        options.progress_callback?.({ status: 'progress', progress: 42 })
        options.progress_callback?.({ status: 'ready' })
        return {
          voices: { af_heart: {} },
          generate: async () => ({ toWav: () => sampleWav }),
        }
      },
    })

    const result = await engine.synthesize(
      { text: 'Fallback to single-threaded WASM.' },
      (update) => progressEvents.push(update),
    )

    expect(configureSingleThreadedWasm).toHaveBeenCalled()
    expect(loadCalls).toHaveLength(1)
    expect(loadCalls[0]).toMatchObject({ device: 'wasm', dtype: 'q8' })
    expect(result.backend).toBe('wasm')
    expect(result.wavBuffer.byteLength).toBe(sampleWav.byteLength)
    expect(progressEvents).toEqual([
      { status: 'loading', backend: 'wasm' },
      { status: 'downloading', progress: 42, backend: 'wasm' },
      { status: 'loading', backend: 'wasm' },
      { status: 'generating', backend: 'wasm' },
    ])
  })

  it('automatically falls back to single-threaded WASM when WebGPU initialization fails', async () => {
    const configureSingleThreadedWasm = vi.fn()
    const loadCalls: KokoroLoadModelOptions[] = []
    const sampleWav = makeSampleWav(16)

    const engine = createKokoroWorkerEngine({
      hasWebGpuAdapter: async () => true,
      hasWebAssembly: () => true,
      configureSingleThreadedWasm,
      loadModel: async (_modelId, options) => {
        loadCalls.push(options)
        if (options.device === 'webgpu') {
          throw new Error('WebGPU device lost')
        }
        return {
          voices: { af_heart: {} },
          generate: async () => ({ toWav: () => sampleWav }),
        }
      },
    })

    const result = await engine.synthesize({ text: 'Recover via WASM.' })
    expect(configureSingleThreadedWasm).toHaveBeenCalled()
    expect(loadCalls.map((call) => ({ device: call.device, dtype: call.dtype }))).toEqual([
      { device: 'webgpu', dtype: 'fp32' },
      { device: 'wasm', dtype: 'q8' },
    ])
    expect(result.backend).toBe('wasm')
  })

  it('throws BrowserSpeechUnavailableError when both WebGPU and WASM fail or are unavailable', async () => {
    const engine = createKokoroWorkerEngine({
      hasWebGpuAdapter: async () => false,
      hasWebAssembly: () => false,
      configureSingleThreadedWasm: vi.fn(),
      loadModel: vi.fn(),
    })

    await expect(engine.synthesize({ text: 'Unavailable test.' }))
      .rejects.toBeInstanceOf(BrowserSpeechUnavailableError)
  })
})
