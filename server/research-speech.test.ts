import { describe, expect, it } from 'vitest'

import { concatenateWavBuffers, splitSpeechChunks } from '../shared/speech-chunks.ts'
import {
  createResearchSpeechSynthesizer,
  resolveKokoroDtype,
  resolveKokoroVoice,
} from './research-speech.ts'

function makeSampleWav(payloadBytes = 16, options?: { sampleRate?: number; audioFormat?: number; bitsPerSample?: number; fillByte?: number }): Uint8Array {
  const sampleRate = options?.sampleRate ?? 24_000
  const audioFormat = options?.audioFormat ?? 1
  const bitsPerSample = options?.bitsPerSample ?? 16
  const numChannels = 1
  const blockAlign = (numChannels * bitsPerSample) / 8
  const byteRate = sampleRate * blockAlign
  const bytes = new Uint8Array(44 + payloadBytes)
  const view = new DataView(bytes.buffer)
  bytes.set(Buffer.from('RIFF'), 0)
  view.setUint32(4, 36 + payloadBytes, true)
  bytes.set(Buffer.from('WAVE'), 8)
  bytes.set(Buffer.from('fmt '), 12)
  view.setUint32(16, 16, true)
  view.setUint16(20, audioFormat, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)
  bytes.set(Buffer.from('data'), 36)
  view.setUint32(40, payloadBytes, true)
  if (options?.fillByte !== undefined) {
    bytes.fill(options.fillByte, 44)
  }
  return bytes
}

describe('research-speech (Kokoro-82M)', () => {
  it('lazy-loads Kokoro-82M once with q8/af_heart defaults and caches repeated audio', async () => {
    const loads: Array<{ modelId: string; dtype: string }> = []
    const generations: Array<{ text: string; voice?: string; speed?: number }> = []
    const sampleWav = makeSampleWav(32)

    const synthesize = createResearchSpeechSynthesizer({
      env: {},
      loadEngine: async (config) => {
        loads.push(config)
        return {
          generate: async (text, options) => {
            generations.push({ text, voice: options?.voice, speed: options?.speed })
            return { toWav: () => sampleWav }
          },
        }
      },
    })

    const first = await synthesize({ text: 'The Bitter Lesson   holds true.' })
    expect(first).toEqual({ kind: 'ok', audio: sampleWav, contentType: 'audio/wav' })

    const second = await synthesize({ text: 'The Bitter Lesson holds true.' })
    expect(second).toEqual({ kind: 'ok', audio: sampleWav, contentType: 'audio/wav' })

    expect(loads).toEqual([{ modelId: 'onnx-community/Kokoro-82M-v1.0-ONNX', dtype: 'q8' }])
    expect(generations).toEqual([
      { text: 'The Bitter Lesson holds true.', voice: 'af_heart', speed: 1 },
    ])
  })

  it('respects env overrides and recovers after an initial load failure', async () => {
    let attempts = 0
    const sampleWav = makeSampleWav(20)

    const synthesize = createResearchSpeechSynthesizer({
      env: {
        BRIEFING_TTS_DTYPE: 'fp32',
        BRIEFING_TTS_VOICE: 'am_adam',
      },
      loadEngine: async (config) => {
        attempts += 1
        expect(config.dtype).toBe('fp32')
        if (attempts === 1) throw new Error('temporary load error')
        return {
          generate: async (_text, options) => {
            expect(options?.voice).toBe('am_adam')
            return { toWav: () => sampleWav.slice().buffer }
          },
        }
      },
    })

    const failed = await synthesize({ text: 'Retry test.' })
    expect(failed.kind).toBe('failed')

    const recovered = await synthesize({ text: 'Retry test.' })
    expect(recovered.kind).toBe('ok')
    expect(attempts).toBe(2)
  })

  it('returns unavailable when kokoro-js is missing from the runtime environment', async () => {
    const missingCodeError = Object.assign(new Error("Cannot find package 'kokoro-js'"), {
      code: 'ERR_MODULE_NOT_FOUND',
    })
    const synthesizeByCode = createResearchSpeechSynthesizer({
      env: {},
      loadEngine: async () => {
        throw missingCodeError
      },
    })
    expect(await synthesizeByCode({ text: 'Missing dependency.' })).toMatchObject({
      kind: 'unavailable',
    })

    const synthesizeByMessage = createResearchSpeechSynthesizer({
      env: {},
      loadEngine: async () => {
        throw new Error("Cannot find package 'kokoro-js' imported from server/research-speech.ts")
      },
    })
    expect(await synthesizeByMessage({ text: 'Missing dependency message.' })).toMatchObject({
      kind: 'unavailable',
    })
  })

  it('falls back safely for unknown dtype or voice values', () => {
    expect(resolveKokoroDtype('invalid')).toBe('q8')
    expect(resolveKokoroDtype('q4')).toBe('q4')
    expect(resolveKokoroVoice('unknown_voice')).toBe('af_heart')
    expect(resolveKokoroVoice('bf_emma')).toBe('bf_emma')
  })

  it('splits multi-sentence passages into Kokoro-safe chunks and concatenates WAV segments with pauses', async () => {
    const passage = [
      'A meter instead of rules: after every turn the harness reports context size, tokens, cost, and elapsed time, telling the model where it stands but never what to do about it.',
      'The prompt, in turn, describes how this runtime works and prescribes no workflow.',
      'One general mechanism thus replaces many special-purpose ones—file tools, image viewers, compactors, memory interfaces, GUI toolkits—and the same harness runs across terminal, scientific, knowledge-work, GUI, and workflow tasks without any domain-specific tool.',
      'Freehand thus adds no new component to the agent loop [6]; what it changes is who makes the decisions inside it—and it gives the model the means to make them.',
    ].join(' ')

    const chunks = splitSpeechChunks(passage)
    expect(chunks.length).toBe(5)
    expect(chunks.every((chunk) => chunk.text.length <= 260)).toBe(true)
    expect(chunks.map((chunk) => chunk.text).join(' ').replace(/—\s+/g, '—')).toBe(passage)

    const generatedTexts: string[] = []
    const synthesize = createResearchSpeechSynthesizer({
      env: {},
      loadEngine: async () => ({
        generate: async (text) => {
          generatedTexts.push(text)
          // IEEE float32 mono 24 kHz (4 bytes per sample, 4 samples = 16 bytes)
          return {
            toWav: () => makeSampleWav(16, {
              audioFormat: 3,
              bitsPerSample: 32,
              sampleRate: 24_000,
              fillByte: generatedTexts.length,
            }),
          }
        },
      }),
    })

    const result = await synthesize({ text: passage })
    expect(result.kind).toBe('ok')
    expect(generatedTexts).toEqual(chunks.map((chunk) => chunk.text))
    if (result.kind === 'ok') {
      const view = new DataView(result.audio.buffer, result.audio.byteOffset, result.audio.byteLength)
      const totalPauseBytes = chunks
        .slice(0, -1)
        .reduce((sum, chunk) => sum + Math.round((24_000 * chunk.pauseMsAfter) / 1000) * 4, 0)
      const expectedPcmBytes = chunks.length * 16 + totalPauseBytes
      expect(view.getUint32(40, true)).toBe(expectedPcmBytes)
      expect(result.audio.byteLength).toBe(44 + expectedPcmBytes)
      // Verify first segment byte, zero silence gap, and last segment byte are intact.
      expect(result.audio[44]).toBe(1)
      expect(result.audio[44 + 16]).toBe(0)
      expect(result.audio[result.audio.byteLength - 1]).toBe(chunks.length)
    }
  })

  it('sub-splits single overly long sentences and handles WAV files with extra chunks', () => {
    const longSentence = 'Mainstream harnesses wrap models in fixed rules, verbose system prompts, rigid tool suites, preset command timeouts, aggressive threshold compaction, repetitive runtime reminders, and domain-specific wrappers; meanwhile Freehand removes these presets, exposes a shell, provides persistent memory files, and adds a lightweight meter.'
    const chunks = splitSpeechChunks(longSentence, 120)
    expect(chunks.length).toBeGreaterThan(2)
    expect(chunks.every((chunk) => chunk.text.length <= 120)).toBe(true)
    expect(chunks.map((chunk) => chunk.text).join(' ')).toBe(longSentence)

    const seg1 = makeSampleWav(8, { sampleRate: 1000, fillByte: 0x11 })
    const seg2 = makeSampleWav(8, { sampleRate: 1000, fillByte: 0x22 })
    const combined = concatenateWavBuffers([seg1, seg2], [100])
    // 1000 Hz * 0.1s * 2 bytes/sample = 200 bytes silence
    expect(combined.byteLength).toBe(44 + 8 + 200 + 8)
    expect(combined[44]).toBe(0x11)
    expect(combined[44 + 8]).toBe(0)
    expect(combined[44 + 8 + 200]).toBe(0x22)
  })
})
