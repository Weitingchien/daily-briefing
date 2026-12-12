// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'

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

describe('kokoro-webgpu-client', () => {
  it('streams progress updates and returns a WAV Blob when WebGPU succeeds', async () => {
    const worker = new FakeWorker()
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => true,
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

    worker.emitMessage({ id: req.id, type: 'progress', status: 'downloading', progress: 50 })
    worker.emitMessage({ id: req.id, type: 'progress', status: 'generating' })
    const wavBytes = new Uint8Array(64)
    wavBytes.set(Buffer.from('RIFF'), 0)
    worker.emitMessage({ id: req.id, type: 'result', wavBuffer: wavBytes.buffer })

    const blob = await promise
    expect(blob).toBeInstanceOf(Blob)
    expect(blob?.type).toBe('audio/wav')
    expect(blob?.size).toBe(64)
    expect(progressEvents).toEqual([
      { status: 'downloading', progress: 50 },
      { status: 'generating', progress: undefined },
    ])

    client.dispose()
    expect(worker.terminated).toBe(true)
  })

  it('returns null without creating a worker when WebGPU is unsupported', async () => {
    const createWorker = vi.fn()
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => false,
      createWorker,
    })

    expect(await client.synthesize({ text: 'Hello world.' })).toBeNull()
    expect(createWorker).not.toHaveBeenCalled()
  })

  it('disables WebGPU and returns null when worker reports WEBGPU_UNAVAILABLE', async () => {
    const worker = new FakeWorker()
    const createWorker = vi.fn(() => worker)
    const client = createKokoroWebGpuClient({
      hasWebGpu: async () => true,
      createWorker,
    })

    const firstPromise = client.synthesize({ text: 'First call.' })
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1))
    worker.emitMessage({
      id: worker.posted[0].id,
      type: 'error',
      code: 'WEBGPU_UNAVAILABLE',
      message: 'No adapter',
    })

    expect(await firstPromise).toBeNull()
    expect(worker.terminated).toBe(true)

    // Subsequent calls immediately return null without spawning a new worker.
    expect(await client.synthesize({ text: 'Second call.' })).toBeNull()
    expect(createWorker).toHaveBeenCalledTimes(1)
  })
})
