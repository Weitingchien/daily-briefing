const SPEECH_ABBREVIATIONS = new Set([
  'e.g',
  'i.e',
  'al',
  'fig',
  'figs',
  'eq',
  'eqs',
  'sec',
  'secs',
  'tab',
  'tabs',
  'ref',
  'refs',
  'alg',
  'def',
  'thm',
  'prop',
  'cor',
  'lem',
  'app',
  'no',
  'vol',
  'pp',
  'vs',
  'cf',
  'etc',
  'dr',
  'prof',
  'mr',
  'ms',
  'mrs',
  'st',
  'inc',
  'ltd',
  'dept',
  'univ',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
])

export interface SpeechChunk {
  text: string
  pauseMsAfter: number
}

const DEFAULT_MAX_CHUNK_CHARS = 260
const SENTENCE_PAUSE_MS = 180
const CLAUSE_PAUSE_MS = 90

function isProtectedPeriod(text: string, dotIndex: number): boolean {
  const prevChar = dotIndex > 0 ? text[dotIndex - 1] : ''
  const nextChar = dotIndex + 1 < text.length ? text[dotIndex + 1] : ''
  if (nextChar && /[A-Za-z0-9]/.test(nextChar)) return true
  if (prevChar && /[0-9]/.test(prevChar) && nextChar && /[0-9]/.test(nextChar)) return true

  let wordStart = dotIndex - 1
  while (wordStart >= 0 && /[A-Za-z.]/.test(text[wordStart])) {
    wordStart -= 1
  }
  const token = text.slice(wordStart + 1, dotIndex).toLowerCase()
  if (!token) return false
  if (SPEECH_ABBREVIATIONS.has(token)) return true
  if (/^[a-z]$/.test(token)) return true
  if (/^([a-z]\.)+[a-z]$/.test(token)) return true
  return false
}

function splitSentencesForSpeech(text: string): string[] {
  const sentences: string[] = []
  let start = 0
  let index = 0

  while (index < text.length) {
    const ch = text[index]
    if (ch === '.' || ch === '!' || ch === '?') {
      if (ch === '.' && isProtectedPeriod(text, index)) {
        index += 1
        continue
      }
      let end = index + 1
      while (end < text.length && (text[end] === '.' || text[end] === '!' || text[end] === '?')) {
        end += 1
      }
      while (end < text.length && /['"”’)\]]/.test(text[end])) {
        end += 1
      }
      while (end < text.length && text[end] === '[') {
        const closeBracket = text.indexOf(']', end)
        if (closeBracket < 0 || closeBracket - end > 16) break
        end = closeBracket + 1
      }

      if (end >= text.length || /\s/.test(text[end])) {
        const piece = text.slice(start, end).trim()
        if (piece) sentences.push(piece)
        while (end < text.length && /\s/.test(text[end])) {
          end += 1
        }
        start = end
        index = end
        continue
      }
    }
    index += 1
  }

  const tail = text.slice(start).trim()
  if (tail) sentences.push(tail)
  return sentences
}

function splitLongPiece(piece: string, maxChars: number): string[] {
  if (piece.length <= maxChars) return [piece]

  // Try splitting on strong clause boundaries first (semicolon, colon, em/en dash).
  const strongParts = piece.split(/(?<=[;:—–])\s+|(?<=—)(?=\S)/).map((part) => part.trim()).filter(Boolean)
  if (strongParts.length > 1) {
    return packAndSubsplit(strongParts, maxChars, false)
  }

  // Next, try splitting on commas.
  const commaParts = piece.split(/(?<=,)\s+/).map((part) => part.trim()).filter(Boolean)
  if (commaParts.length > 1) {
    return packAndSubsplit(commaParts, maxChars, true)
  }

  // Fallback: split on whitespace words (or hard-slice single oversized tokens).
  return splitByWords(piece, maxChars)
}

function packAndSubsplit(parts: readonly string[], maxChars: number, fallbackToWords: boolean): string[] {
  const result: string[] = []
  let buffer = ''

  const flush = () => {
    if (buffer) {
      result.push(buffer)
      buffer = ''
    }
  }

  for (const part of parts) {
    if (part.length > maxChars) {
      flush()
      const subParts = fallbackToWords ? splitByWords(part, maxChars) : splitLongPiece(part, maxChars)
      result.push(...subParts)
      continue
    }
    if (!buffer) {
      buffer = part
    } else if (buffer.length + 1 + part.length <= maxChars) {
      buffer = `${buffer} ${part}`
    } else {
      flush()
      buffer = part
    }
  }
  flush()
  return result
}

function splitByWords(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const chunks: string[] = []
  let buffer = ''

  for (const word of words) {
    if (word.length > maxChars) {
      if (buffer) {
        chunks.push(buffer)
        buffer = ''
      }
      for (let offset = 0; offset < word.length; offset += maxChars) {
        chunks.push(word.slice(offset, offset + maxChars))
      }
      continue
    }
    if (!buffer) {
      buffer = word
    } else if (buffer.length + 1 + word.length <= maxChars) {
      buffer = `${buffer} ${word}`
    } else {
      chunks.push(buffer)
      buffer = word
    }
  }
  if (buffer) chunks.push(buffer)
  return chunks
}

/**
 * Splits English text into Kokoro-safe chunks well below Kokoro-82M's 510-phoneme limit.
 */
export function splitSpeechChunks(
  rawText: string,
  maxChunkChars = DEFAULT_MAX_CHUNK_CHARS,
): SpeechChunk[] {
  const normalized = rawText.replace(/\s+/g, ' ').trim()
  if (!normalized) return []

  const safeLimit = Math.max(40, Math.trunc(maxChunkChars))
  const sentences = splitSentencesForSpeech(normalized)
  const chunks: SpeechChunk[] = []

  for (const sentence of sentences) {
    const pieces = splitLongPiece(sentence, safeLimit)
    for (let i = 0; i < pieces.length; i += 1) {
      const isSentenceEnd = i === pieces.length - 1
      chunks.push({
        text: pieces[i],
        pauseMsAfter: isSentenceEnd ? SENTENCE_PAUSE_MS : CLAUSE_PAUSE_MS,
      })
    }
  }

  return chunks
}

interface ParsedWav {
  audioFormat: number
  numChannels: number
  sampleRate: number
  byteRate: number
  blockAlign: number
  bitsPerSample: number
  pcmData: Uint8Array
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  )
}

function writeFourCC(bytes: Uint8Array, offset: number, code: string): void {
  bytes[offset] = code.charCodeAt(0)
  bytes[offset + 1] = code.charCodeAt(1)
  bytes[offset + 2] = code.charCodeAt(2)
  bytes[offset + 3] = code.charCodeAt(3)
}

function parseWav(bytes: Uint8Array): ParsedWav | null {
  if (bytes.byteLength < 44) return null
  if (readFourCC(bytes, 0) !== 'RIFF' || readFourCC(bytes, 8) !== 'WAVE') return null

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let fmt: Omit<ParsedWav, 'pcmData'> | null = null
  let pcmData: Uint8Array | null = null

  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readFourCC(bytes, offset)
    const chunkSize = view.getUint32(offset + 4, true)
    const dataStart = offset + 8
    const dataEnd = Math.min(bytes.byteLength, dataStart + chunkSize)

    if (chunkId === 'fmt ' && dataEnd - dataStart >= 16) {
      fmt = {
        audioFormat: view.getUint16(dataStart, true),
        numChannels: view.getUint16(dataStart + 2, true),
        sampleRate: view.getUint32(dataStart + 4, true),
        byteRate: view.getUint32(dataStart + 8, true),
        blockAlign: view.getUint16(dataStart + 12, true),
        bitsPerSample: view.getUint16(dataStart + 14, true),
      }
    } else if (chunkId === 'data') {
      pcmData = bytes.subarray(dataStart, dataEnd)
    }

    const paddedSize = chunkSize + (chunkSize % 2)
    const nextOffset = dataStart + paddedSize
    if (nextOffset <= offset) break
    offset = nextOffset
  }

  if (!fmt || !pcmData || fmt.sampleRate <= 0 || fmt.blockAlign <= 0) return null
  return { ...fmt, pcmData }
}

/**
 * Concatenates multiple compatible WAV buffers into a single RIFF/WAVE file,
 * inserting optional zero-filled silence pauses between consecutive segments.
 */
export function concatenateWavBuffers(
  wavBuffers: readonly Uint8Array[],
  pauseMsAfterEach?: readonly number[],
): Uint8Array {
  if (wavBuffers.length === 0) {
    throw new Error('Cannot concatenate an empty WAV buffer list.')
  }
  if (wavBuffers.length === 1) {
    return wavBuffers[0]
  }

  const parsed = wavBuffers.map(parseWav)
  const first = parsed[0]
  if (!first || parsed.some((entry) => (
    !entry
    || entry.audioFormat !== first.audioFormat
    || entry.numChannels !== first.numChannels
    || entry.sampleRate !== first.sampleRate
    || entry.blockAlign !== first.blockAlign
    || entry.bitsPerSample !== first.bitsPerSample
  ))) {
    throw new Error('Incompatible or invalid WAV buffers cannot be concatenated.')
  }

  const valid = parsed as ParsedWav[]
  const pauseByteLengths = valid.map((_, index) => {
    if (index === valid.length - 1) return 0
    const ms = Math.max(0, pauseMsAfterEach?.[index] ?? SENTENCE_PAUSE_MS)
    const frames = Math.round((first.sampleRate * ms) / 1000)
    return frames * first.blockAlign
  })

  let totalPcmBytes = 0
  for (let i = 0; i < valid.length; i += 1) {
    totalPcmBytes += valid[i].pcmData.byteLength + pauseByteLengths[i]
  }

  const output = new Uint8Array(44 + totalPcmBytes)
  const view = new DataView(output.buffer)
  writeFourCC(output, 0, 'RIFF')
  view.setUint32(4, 36 + totalPcmBytes, true)
  writeFourCC(output, 8, 'WAVE')
  writeFourCC(output, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, first.audioFormat, true)
  view.setUint16(22, first.numChannels, true)
  view.setUint32(24, first.sampleRate, true)
  view.setUint32(28, first.byteRate, true)
  view.setUint16(32, first.blockAlign, true)
  view.setUint16(34, first.bitsPerSample, true)
  writeFourCC(output, 36, 'data')
  view.setUint32(40, totalPcmBytes, true)

  let cursor = 44
  for (let i = 0; i < valid.length; i += 1) {
    output.set(valid[i].pcmData, cursor)
    cursor += valid[i].pcmData.byteLength
    // Silence gap is already zero-initialized in the new Uint8Array.
    cursor += pauseByteLengths[i]
  }

  return output
}
