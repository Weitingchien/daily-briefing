import type { NormalizedRect } from '../shared/research-annotations'

export interface SentenceSlice {
  start: number
  end: number
  text: string
}

export interface PageSentence {
  id: string
  text: string
  rects: NormalizedRect[]
}

const ABBREVIATIONS = new Set([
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

export function mergeNormalizedRects(
  rects: readonly NormalizedRect[],
  maxRects = 60,
): NormalizedRect[] {
  const raw = rects
    .filter((rect) => (
      Number.isFinite(rect.x)
      && Number.isFinite(rect.y)
      && Number.isFinite(rect.width)
      && Number.isFinite(rect.height)
      && rect.width >= 0.002
      && rect.height >= 0.002
    ))
    .map((rect) => ({ ...rect }))
    .sort((a, b) => (Math.abs(a.y - b.y) > 0.008 ? a.y - b.y : a.x - b.x))

  const merged: NormalizedRect[] = []
  for (const rect of raw) {
    const prev = merged[merged.length - 1]
    if (
      prev
      && Math.abs((prev.y + prev.height / 2) - (rect.y + rect.height / 2)) <= Math.max(prev.height, rect.height) * 0.55
      && rect.x <= prev.x + prev.width + 0.012
    ) {
      const right = Math.max(prev.x + prev.width, rect.x + rect.width)
      const bottom = Math.max(prev.y + prev.height, rect.y + rect.height)
      prev.x = Math.min(prev.x, rect.x)
      prev.y = Math.min(prev.y, rect.y)
      prev.width = right - prev.x
      prev.height = bottom - prev.y
    } else {
      merged.push({ ...rect })
    }
  }

  return merged.slice(0, maxRects).map((rect) => ({
    x: Number(rect.x.toFixed(4)),
    y: Number(rect.y.toFixed(4)),
    width: Number(rect.width.toFixed(4)),
    height: Number(rect.height.toFixed(4)),
  }))
}

export function mergeClientRects(
  clientRects: Iterable<DOMRect>,
  pageRect: DOMRect,
): NormalizedRect[] {
  if (pageRect.width <= 0 || pageRect.height <= 0) return []
  const normalized = Array.from(clientRects)
    .filter((rect) => rect.width >= 2 && rect.height >= 2)
    .map((rect) => {
      const left = Math.max(0, Math.min(1, (rect.left - pageRect.left) / pageRect.width))
      const top = Math.max(0, Math.min(1, (rect.top - pageRect.top) / pageRect.height))
      const right = Math.max(0, Math.min(1, (rect.right - pageRect.left) / pageRect.width))
      const bottom = Math.max(0, Math.min(1, (rect.bottom - pageRect.top) / pageRect.height))
      return {
        x: left,
        y: top,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      }
    })
  return mergeNormalizedRects(normalized, 60)
}

export function mergeSentenceRange(
  sentences: readonly PageSentence[],
  startId: string,
  endId: string,
  maxQuoteLength = 4_000,
): PageSentence | null {
  const startIndex = sentences.findIndex((sentence) => sentence.id === startId)
  const endIndex = sentences.findIndex((sentence) => sentence.id === endId)
  if (startIndex < 0 || endIndex < 0) return null

  const from = Math.min(startIndex, endIndex)
  const to = Math.max(startIndex, endIndex)
  const slice = sentences.slice(from, to + 1)
  if (slice.length === 0) return null
  if (slice.length === 1) return slice[0]

  const text = slice.map((sentence) => sentence.text).join(' ').slice(0, maxQuoteLength).trim()
  if (!text) return null
  const rects = mergeNormalizedRects(slice.flatMap((sentence) => sentence.rects), 60)
  if (rects.length === 0) return null

  return {
    id: `${slice[0].id}..${slice[slice.length - 1].id}`,
    text,
    rects,
  }
}

function isProtectedPeriod(text: string, dotIndex: number): boolean {
  const prevChar = dotIndex > 0 ? text[dotIndex - 1] : ''
  const nextChar = dotIndex + 1 < text.length ? text[dotIndex + 1] : ''

  // Decimal numbers, versions, domains, file names, emails, or dotted acronyms (e.g. 5.1, github.com, e.g.)
  if (nextChar && /[A-Za-z0-9]/.test(nextChar)) {
    return true
  }

  // Ellipsis "..." not followed by whitespace + sentence starter
  if (prevChar === '.' || nextChar === '.') {
    return true
  }

  // Extract token immediately preceding the period (allowing internal dots like "e.g")
  let tokenStart = dotIndex - 1
  while (tokenStart >= 0 && /[A-Za-z.]/.test(text[tokenStart])) {
    tokenStart -= 1
  }
  const token = text.slice(tokenStart + 1, dotIndex)
  const lower = token.toLowerCase()

  if (ABBREVIATIONS.has(lower)) {
    return true
  }

  // Multi-part abbreviations such as "U.S." or "Ph.D."
  if (token.includes('.') && /^[A-Za-z](\.[A-Za-z])+$/.test(token)) {
    return true
  }

  // Single uppercase initial followed by space + capitalized word/initial (e.g. "J. Smith", "A. B. Chen")
  if (/^[A-Z]$/.test(token)) {
    const beforeToken = tokenStart >= 0 ? text[tokenStart] : ''
    const afterDot = text.slice(dotIndex + 1)
    if ((!beforeToken || /[\s,(]/.test(beforeToken)) && /^\s+[A-Z]/.test(afterDot)) {
      return true
    }
  }

  return false
}

function splitParagraphSentences(paragraph: string, baseOffset: number): SentenceSlice[] {
  const slices: SentenceSlice[] = []
  let sentenceStart = 0
  let i = 0

  while (i < paragraph.length) {
    const ch = paragraph[i]
    const isAsciiTerminal = ch === '.' || ch === '!' || ch === '?'
    const isCjkTerminal = ch === '。' || ch === '！' || ch === '？'

    if (isAsciiTerminal || isCjkTerminal) {
      if (ch === '.' && isProtectedPeriod(paragraph, i)) {
        i += 1
        continue
      }

      let end = i + 1
      // Consume repeated terminal punctuation (e.g. "?!" or "...")
      while (end < paragraph.length && (paragraph[end] === '!' || paragraph[end] === '?' || paragraph[end] === '.')) {
        end += 1
      }
      // Consume closing quotes / brackets immediately attached to sentence end
      while (end < paragraph.length && /['"”’)\]]/.test(paragraph[end])) {
        end += 1
      }
      // Consume immediately attached numeric citation like "[1]" or "[1, 2]"
      const citationMatch = paragraph.slice(end).match(/^\[\d+(?:[\s,\-–]+\d+)*\]/)
      if (citationMatch) {
        end += citationMatch[0].length
      }

      const nextChar = end < paragraph.length ? paragraph[end] : ''
      const validBoundary = isCjkTerminal || !nextChar || /\s/.test(nextChar)

      if (validBoundary) {
        const rawSlice = paragraph.slice(sentenceStart, end)
        const leadSpaces = rawSlice.length - rawSlice.trimStart().length
        const trailSpaces = rawSlice.length - rawSlice.trimEnd().length
        const trimmedStart = sentenceStart + leadSpaces
        const trimmedEnd = end - trailSpaces
        if (trimmedEnd > trimmedStart) {
          slices.push({
            start: baseOffset + trimmedStart,
            end: baseOffset + trimmedEnd,
            text: paragraph.slice(trimmedStart, trimmedEnd),
          })
        }
        sentenceStart = end
        i = end
        continue
      }
    }

    i += 1
  }

  if (sentenceStart < paragraph.length) {
    const rawSlice = paragraph.slice(sentenceStart)
    const leadSpaces = rawSlice.length - rawSlice.trimStart().length
    const trailSpaces = rawSlice.length - rawSlice.trimEnd().length
    const trimmedStart = sentenceStart + leadSpaces
    const trimmedEnd = paragraph.length - trailSpaces
    if (trimmedEnd > trimmedStart) {
      slices.push({
        start: baseOffset + trimmedStart,
        end: baseOffset + trimmedEnd,
        text: paragraph.slice(trimmedStart, trimmedEnd),
      })
    }
  }

  return slices
}

export function splitAcademicSentences(text: string): SentenceSlice[] {
  const results: SentenceSlice[] = []
  const paragraphPattern = /[^\n]+(?:\n(?!\n)[^\n]*)*/g
  let match: RegExpExecArray | null

  while ((match = paragraphPattern.exec(text)) !== null) {
    const paragraph = match[0]
    const baseOffset = match.index
    results.push(...splitParagraphSentences(paragraph, baseOffset))
  }

  return results
}

export function normalizeQuoteForMatch(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

interface PositionedTextNode {
  node: Text
  value: string
  rect: DOMRect
}

export function extractPageSentences(
  textLayer: HTMLElement,
  pageRect: DOMRect,
): PageSentence[] {
  if (pageRect.width <= 0 || pageRect.height <= 0) return []

  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
  const nodes: PositionedTextNode[] = []
  const measureRange = document.createRange()

  let currentNode = walker.nextNode()
  while (currentNode) {
    const textNode = currentNode as Text
    const value = textNode.nodeValue ?? ''
    if (value.trim().length > 0) {
      measureRange.selectNodeContents(textNode)
      const rect = measureRange.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        nodes.push({ node: textNode, value, rect })
      }
    }
    currentNode = walker.nextNode()
  }

  if (nodes.length === 0) return []

  const chars: string[] = []
  const charMap: Array<{ node: Text; offset: number } | null> = []

  for (let index = 0; index < nodes.length; index += 1) {
    const item = nodes[index]
    if (index > 0) {
      const prev = nodes[index - 1]
      const lineHeight = Math.max(8, Math.min(prev.rect.height, item.rect.height))
      const prevCenterY = prev.rect.top + prev.rect.height / 2
      const curCenterY = item.rect.top + item.rect.height / 2
      const dy = item.rect.top - prev.rect.top

      const sameLine = Math.abs(curCenterY - prevCenterY) <= lineHeight * 0.65
        && item.rect.left >= prev.rect.left - lineHeight * 0.5
      const prevTrimmedEnd = prev.value.trimEnd()
      const curTrimmedStart = item.value.trimStart()

      let separator = ''
      if (sameLine) {
        const gapX = item.rect.left - prev.rect.right
        if (gapX > lineHeight * 0.14 && !/\s$/.test(prev.value) && !/^\s/.test(item.value)) {
          separator = ' '
        }
      } else if (dy > lineHeight * 1.85) {
        separator = '\n\n'
      } else if (dy < -lineHeight) {
        const prevEndsSentence = /[.!?:。！？]$/.test(prevTrimmedEnd)
        const curContinuesSentence = /^[a-z]/.test(curTrimmedStart)
        separator = !prevEndsSentence && curContinuesSentence ? ' ' : '\n\n'
      } else if (prevTrimmedEnd.endsWith('-') && /^[a-z]/.test(curTrimmedStart)) {
        separator = ''
      } else if (!/\s$/.test(prev.value) && !/^\s/.test(item.value)) {
        separator = ' '
      }

      for (const sepChar of separator) {
        chars.push(sepChar)
        charMap.push(null)
      }
    }

    for (let offset = 0; offset < item.value.length; offset += 1) {
      chars.push(item.value[offset])
      charMap.push({ node: item.node, offset })
    }
  }

  const flatText = chars.join('')
  const slices = splitAcademicSentences(flatText)
  const sentences: PageSentence[] = []

  for (let i = 0; i < slices.length; i += 1) {
    const slice = slices[i]
    let firstPos: { node: Text; offset: number } | null = null
    let lastPos: { node: Text; offset: number } | null = null

    for (let cursor = slice.start; cursor < slice.end; cursor += 1) {
      const mapped = charMap[cursor]
      if (mapped) {
        if (!firstPos) firstPos = mapped
        lastPos = mapped
      }
    }

    if (!firstPos || !lastPos) continue

    const range = document.createRange()
    range.setStart(firstPos.node, firstPos.offset)
    range.setEnd(lastPos.node, lastPos.offset + 1)
    const rects = mergeClientRects(range.getClientRects(), pageRect)
    if (rects.length === 0) continue

    const cleanedText = slice.text.replace(/\s+/g, ' ').trim()
    if (!cleanedText) continue

    sentences.push({
      id: `s-${i}`,
      text: cleanedText,
      rects,
    })
  }

  return sentences
}

export function findSentenceAtPoint(
  sentences: readonly PageSentence[],
  relX: number,
  relY: number,
): PageSentence | null {
  let exactMatch: { sentence: PageSentence; area: number } | null = null
  for (const sentence of sentences) {
    for (const rect of sentence.rects) {
      if (
        relX >= rect.x
        && relX <= rect.x + rect.width
        && relY >= rect.y
        && relY <= rect.y + rect.height
      ) {
        const area = rect.width * rect.height
        if (!exactMatch || area < exactMatch.area) {
          exactMatch = { sentence, area }
        }
      }
    }
  }
  if (exactMatch) return exactMatch.sentence

  const padX = 0.004
  const padY = 0.005
  let nearMatch: { sentence: PageSentence; area: number } | null = null
  for (const sentence of sentences) {
    for (const rect of sentence.rects) {
      if (
        relX >= rect.x - padX
        && relX <= rect.x + rect.width + padX
        && relY >= rect.y - padY
        && relY <= rect.y + rect.height + padY
      ) {
        const area = rect.width * rect.height
        if (!nearMatch || area < nearMatch.area) {
          nearMatch = { sentence, area }
        }
      }
    }
  }

  return nearMatch ? nearMatch.sentence : null
}
