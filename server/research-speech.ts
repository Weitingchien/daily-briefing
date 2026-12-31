import type { SynthesizeResearchSpeechRequest } from '../shared/research-annotations.ts'
import { concatenateWavBuffers, splitSpeechChunks } from '../shared/speech-chunks.ts'

export type KokoroDtype = 'fp32' | 'fp16' | 'q8' | 'q4' | 'q4f16'

export const kokoroVoices = [
  'af_heart',
  'af_alloy',
  'af_aoede',
  'af_bella',
  'af_jessica',
  'af_kore',
  'af_nicole',
  'af_nova',
  'af_river',
  'af_sarah',
  'af_sky',
  'am_adam',
  'am_echo',
  'am_eric',
  'am_fenrir',
  'am_liam',
  'am_michael',
  'am_onyx',
  'am_puck',
  'am_santa',
  'bf_alice',
  'bf_emma',
  'bf_isabella',
  'bf_lily',
  'bm_daniel',
  'bm_fable',
  'bm_george',
  'bm_lewis',
] as const

export type KokoroVoice = typeof kokoroVoices[number]

export type ResearchSpeechResult =
  | { kind: 'ok'; audio: Uint8Array; contentType: 'audio/wav' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; reason: string }

export interface KokoroSpeechEngine {
  generate(text: string, options?: { voice?: KokoroVoice; speed?: number }): Promise<{
    toWav(): Uint8Array | ArrayBuffer
  }>
}

export interface ResearchSpeechSynthesizerOptions {
  modelId?: string
  dtype?: string
  defaultVoice?: string
  env?: NodeJS.ProcessEnv
  maxCacheEntries?: number
  maxCacheBytes?: number
  loadEngine?: (config: { modelId: string; dtype: KokoroDtype }) => Promise<KokoroSpeechEngine>
}

export type ResearchSpeechSynthesizer = (
  request: SynthesizeResearchSpeechRequest,
) => Promise<ResearchSpeechResult>

const defaultModelId = 'onnx-community/Kokoro-82M-v1.0-ONNX'
const validDtypes = new Set<KokoroDtype>(['fp32', 'fp16', 'q8', 'q4', 'q4f16'])
const validVoices = new Set<string>(kokoroVoices)
const defaultMaxCacheEntries = 24
const defaultMaxCacheBytes = 24 * 1024 * 1024

export function resolveKokoroDtype(rawDtype?: string): KokoroDtype {
  const normalized = rawDtype?.trim().toLowerCase()
  if (normalized && validDtypes.has(normalized as KokoroDtype)) {
    return normalized as KokoroDtype
  }
  return 'q8'
}

export function resolveKokoroVoice(rawVoice?: string, fallback: KokoroVoice = 'af_heart'): KokoroVoice {
  const normalized = rawVoice?.trim().toLowerCase()
  if (normalized && validVoices.has(normalized)) {
    return normalized as KokoroVoice
  }
  return fallback
}

export function normalizeSpeechText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

async function defaultLoadKokoroEngine(config: {
  modelId: string
  dtype: KokoroDtype
}): Promise<KokoroSpeechEngine> {
  const { KokoroTTS } = await import('kokoro-js')
  return KokoroTTS.from_pretrained(config.modelId, {
    dtype: config.dtype,
    device: 'cpu',
  })
}

function isKokoroUnavailableError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
      return true
    }
  }
  return error instanceof Error && /Cannot find (?:package|module) ['"]kokoro-js['"]/.test(error.message)
}

function toWavBytes(raw: Uint8Array | ArrayBuffer): Uint8Array {
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw)
}

export function createResearchSpeechSynthesizer(
  options: ResearchSpeechSynthesizerOptions = {},
): ResearchSpeechSynthesizer {
  const env = options.env ?? process.env
  const modelId = options.modelId?.trim() || env.BRIEFING_TTS_MODEL?.trim() || defaultModelId
  const dtype = resolveKokoroDtype(options.dtype ?? env.BRIEFING_TTS_DTYPE)
  const defaultVoice = resolveKokoroVoice(options.defaultVoice ?? env.BRIEFING_TTS_VOICE, 'af_heart')
  const loadEngine = options.loadEngine ?? defaultLoadKokoroEngine
  const maxCacheEntries = options.maxCacheEntries ?? defaultMaxCacheEntries
  const maxCacheBytes = options.maxCacheBytes ?? defaultMaxCacheBytes

  let enginePromise: Promise<KokoroSpeechEngine> | null = null
  let inferenceQueue: Promise<unknown> = Promise.resolve()
  const cache = new Map<string, Uint8Array>()
  let cachedBytes = 0

  function getEngine(): Promise<KokoroSpeechEngine> {
    if (!enginePromise) {
      enginePromise = loadEngine({ modelId, dtype }).catch((error: unknown) => {
        enginePromise = null
        throw error
      })
    }
    return enginePromise
  }

  function cachePut(key: string, audio: Uint8Array): void {
    if (audio.byteLength > maxCacheBytes) return
    const existing = cache.get(key)
    if (existing) {
      cachedBytes -= existing.byteLength
      cache.delete(key)
    }
    while (cache.size >= maxCacheEntries || cachedBytes + audio.byteLength > maxCacheBytes) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = cache.get(oldestKey)
      cache.delete(oldestKey)
      if (oldest) cachedBytes -= oldest.byteLength
    }
    cache.set(key, audio)
    cachedBytes += audio.byteLength
  }

  function runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = inferenceQueue.then(task, task)
    inferenceQueue = next.catch(() => undefined)
    return next
  }

  return async (request) => {
    const text = normalizeSpeechText(request.text)
    if (!text) {
      return { kind: 'failed', reason: '沒有可朗讀的文字內容。' }
    }

    const voice = resolveKokoroVoice(request.voice, defaultVoice)
    const speed = Number(Math.max(0.5, Math.min(2, request.speed ?? 1)).toFixed(2))
    const cacheKey = `${voice}:${speed}:${text}`

    const hit = cache.get(cacheKey)
    if (hit) {
      cache.delete(cacheKey)
      cache.set(cacheKey, hit)
      return { kind: 'ok', audio: hit, contentType: 'audio/wav' }
    }

    try {
      const audio = await runSerialized(async () => {
        const secondHit = cache.get(cacheKey)
        if (secondHit) return secondHit

        const engine = await getEngine()
        const chunks = splitSpeechChunks(text)
        const segmentWavs: Uint8Array[] = []
        for (const chunk of chunks) {
          const generated = await engine.generate(chunk.text, { voice, speed })
          const rawSegment = toWavBytes(generated.toWav())
          if (rawSegment.byteLength < 44) {
            throw new Error('Generated WAV audio is unexpectedly short.')
          }
          segmentWavs.push(rawSegment)
        }
        const wavBytes = concatenateWavBuffers(
          segmentWavs,
          chunks.map((chunk) => chunk.pauseMsAfter),
        )
        cachePut(cacheKey, wavBytes)
        return wavBytes
      })
      return { kind: 'ok', audio, contentType: 'audio/wav' }
    } catch (error) {
      if (isKokoroUnavailableError(error)) {
        return { kind: 'unavailable', reason: '目前執行環境未安裝後端 Kokoro-82M 語音備援套件。' }
      }
      return { kind: 'failed', reason: 'Kokoro-82M 語音合成失敗。' }
    }
  }
}
