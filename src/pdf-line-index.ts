import type { PDFDocumentProxy } from 'pdfjs-dist'

import type { NormalizedRect } from '../shared/research-annotations'
import type { ResearchQaCitation } from '../shared/research-qa'

export interface IndexedPdfLine {
  page: number
  line: number
  text: string
  rect: NormalizedRect
}

export interface PdfLineIndex {
  linesByPage: Map<number, IndexedPdfLine[]>
  documentText: string
  indexedPages: number
  indexedLines: number
  skippedReferences: boolean
  truncated: boolean
}

export interface RawPdfTextItem {
  str: string
  transform: readonly number[]
  width: number
  height: number
}

const MAX_DOCUMENT_TEXT_CHARS = 240_000
const REFERENCES_HEADING_PATTERN = /^(?:\d+\.?\s*)?(?:references|bibliography)\s*$/i

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function round4(value: number): number {
  return Number(value.toFixed(4))
}

function isRotatedStamp(transform: readonly number[]): boolean {
  const a = transform[0] ?? 1
  const b = transform[1] ?? 0
  return Math.abs(b) > Math.abs(a) * 0.5
}

interface PositionedFragment {
  text: string
  x: number
  y: number
  width: number
  height: number
  right: number
  centerY: number
}

export function extractLinesFromPageItems(
  pageNumber: number,
  items: readonly RawPdfTextItem[],
  pageWidth: number,
  pageHeight: number,
  viewBoxOffset: readonly [number, number] = [0, 0],
): IndexedPdfLine[] {
  if (pageWidth <= 0 || pageHeight <= 0) return []
  const [vx, vy] = viewBoxOffset
  const fragments: PositionedFragment[] = []

  for (const item of items) {
    const raw = item.str
    if (!raw || raw.trim().length === 0) continue
    if (!Array.isArray(item.transform) || item.transform.length < 6) continue
    if (isRotatedStamp(item.transform)) continue

    const c = item.transform[2] ?? 0
    const d = item.transform[3] ?? 10
    const tx = item.transform[4] ?? 0
    const ty = item.transform[5] ?? 0
    const fontHeight = Math.max(4, Math.hypot(c, d) || item.height || 10)
    const itemWidth = Math.max(1, item.width || raw.length * fontHeight * 0.5)

    const x = clampUnit((tx - vx) / pageWidth)
    const y = clampUnit(1 - (ty - vy + fontHeight * 0.88) / pageHeight)
    const width = clampUnit(Math.min(itemWidth / pageWidth, 1 - x))
    const height = clampUnit(Math.min((fontHeight * 1.18) / pageHeight, 1 - y))
    if (width < 0.001 || height < 0.002) continue

    fragments.push({
      text: raw,
      x,
      y,
      width,
      height,
      right: x + width,
      centerY: y + height / 2,
    })
  }

  if (fragments.length === 0) return []

  const groups: Array<{
    parts: PositionedFragment[]
    minX: number
    minY: number
    maxRight: number
    maxBottom: number
    centerY: number
    avgHeight: number
  }> = []

  for (const frag of fragments) {
    const prev = groups[groups.length - 1]
    const verticalThreshold = prev ? Math.max(prev.avgHeight, frag.height) * 0.6 : 0
    const sameLine = Boolean(
      prev
      && Math.abs(frag.centerY - prev.centerY) <= verticalThreshold
      && frag.x >= prev.minX - 0.04
      && frag.x <= prev.maxRight + 0.14,
    )

    if (sameLine && prev) {
      prev.parts.push(frag)
      prev.minX = Math.min(prev.minX, frag.x)
      prev.minY = Math.min(prev.minY, frag.y)
      prev.maxRight = Math.max(prev.maxRight, frag.right)
      prev.maxBottom = Math.max(prev.maxBottom, frag.y + frag.height)
      prev.avgHeight = (prev.avgHeight * (prev.parts.length - 1) + frag.height) / prev.parts.length
      prev.centerY = (prev.minY + prev.maxBottom) / 2
    } else {
      groups.push({
        parts: [frag],
        minX: frag.x,
        minY: frag.y,
        maxRight: frag.right,
        maxBottom: frag.y + frag.height,
        centerY: frag.centerY,
        avgHeight: frag.height,
      })
    }
  }

  const lines: IndexedPdfLine[] = []
  let lineNumber = 1

  for (const group of groups) {
    const ordered = [...group.parts].sort((a, b) => a.x - b.x)
    let text = ''
    for (let i = 0; i < ordered.length; i += 1) {
      const part = ordered[i]
      if (i > 0) {
        const prevPart = ordered[i - 1]
        const gap = part.x - prevPart.right
        if (gap > group.avgHeight * 0.15 && !/\s$/.test(text) && !/^\s/.test(part.text)) {
          text += ' '
        }
      }
      text += part.text
    }
    const cleaned = text.replace(/\s+/g, ' ').trim()
    if (!cleaned) continue

    lines.push({
      page: pageNumber,
      line: lineNumber,
      text: cleaned,
      rect: {
        x: round4(group.minX),
        y: round4(group.minY),
        width: round4(Math.max(0.004, group.maxRight - group.minX)),
        height: round4(Math.max(0.006, group.maxBottom - group.minY)),
      },
    })
    lineNumber += 1
  }

  return lines
}

export function buildFormattedLineIndex(
  linesByPage: Map<number, IndexedPdfLine[]>,
  options: { skipReferences?: boolean; maxChars?: number } = {},
): PdfLineIndex {
  const skipReferences = options.skipReferences ?? true
  const maxChars = options.maxChars ?? MAX_DOCUMENT_TEXT_CHARS
  const pages = Array.from(linesByPage.keys()).sort((a, b) => a - b)
  const totalPages = pages.length

  const outputChunks: string[] = []
  let totalChars = 0
  let indexedLines = 0
  let indexedPages = 0
  let skippedReferences = false
  let truncated = false

  for (const page of pages) {
    const lines = linesByPage.get(page) ?? []
    let pageHadLine = false

    for (const entry of lines) {
      if (
        skipReferences
        && page >= Math.max(2, Math.floor(totalPages * 0.3))
        && REFERENCES_HEADING_PATTERN.test(entry.text)
      ) {
        skippedReferences = true
        break
      }

      const formatted = `[P${entry.page}-L${entry.line}] ${entry.text}`
      if (totalChars + formatted.length + 1 > maxChars) {
        truncated = true
        break
      }

      outputChunks.push(formatted)
      totalChars += formatted.length + 1
      indexedLines += 1
      pageHadLine = true
    }

    if (pageHadLine) indexedPages += 1
    if (skippedReferences || truncated) break
  }

  return {
    linesByPage,
    documentText: outputChunks.join('\n'),
    indexedPages,
    indexedLines,
    skippedReferences,
    truncated,
  }
}

export async function extractPdfLineIndex(
  pdfDoc: PDFDocumentProxy,
  options: { skipReferences?: boolean } = {},
): Promise<PdfLineIndex> {
  const linesByPage = new Map<number, IndexedPdfLine[]>()

  for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber += 1) {
    const page = await pdfDoc.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 1 })
    const textContent = await page.getTextContent()
    const rawItems: RawPdfTextItem[] = []
    for (const item of textContent.items) {
      if ('str' in item && typeof item.str === 'string' && Array.isArray(item.transform)) {
        rawItems.push({
          str: item.str,
          transform: item.transform as number[],
          width: typeof item.width === 'number' ? item.width : 0,
          height: typeof item.height === 'number' ? item.height : 0,
        })
      }
    }
    const viewBox = Array.isArray(viewport.viewBox) && viewport.viewBox.length >= 2
      ? [Number(viewport.viewBox[0]) || 0, Number(viewport.viewBox[1]) || 0] as const
      : [0, 0] as const

    const pageLines = extractLinesFromPageItems(
      pageNumber,
      rawItems,
      viewport.width,
      viewport.height,
      viewBox,
    )
    linesByPage.set(pageNumber, pageLines)
  }

  return buildFormattedLineIndex(linesByPage, options)
}

export function resolveCitationOutlineRects(
  index: PdfLineIndex | null,
  citation: Pick<ResearchQaCitation, 'page' | 'lineStart' | 'lineEnd'>,
): NormalizedRect[] {
  if (!index) return []
  const pageLines = index.linesByPage.get(citation.page)
  if (!pageLines || pageLines.length === 0) return []

  const matched = pageLines.filter(
    (entry) => entry.line >= citation.lineStart && entry.line <= citation.lineEnd,
  )
  if (matched.length === 0) return []

  // Group vertically contiguous lines in the same column into one clean outer frame box.
  const boxes: NormalizedRect[] = []
  for (const entry of matched) {
    const prev = boxes[boxes.length - 1]
    const rect = entry.rect
    const sameColumnBlock = Boolean(
      prev
      && rect.y >= prev.y - 0.01
      && rect.y <= prev.y + prev.height + Math.max(0.035, rect.height * 2.2)
      && Math.abs(rect.x - prev.x) <= 0.25,
    )
    if (sameColumnBlock && prev) {
      const minX = Math.min(prev.x, rect.x)
      const minY = Math.min(prev.y, rect.y)
      const maxR = Math.max(prev.x + prev.width, rect.x + rect.width)
      const maxB = Math.max(prev.y + prev.height, rect.y + rect.height)
      prev.x = round4(minX)
      prev.y = round4(minY)
      prev.width = round4(maxR - minX)
      prev.height = round4(maxB - minY)
    } else {
      boxes.push({ ...rect })
    }
  }

  return boxes
}
