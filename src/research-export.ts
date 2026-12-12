import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  StandardFonts,
  rgb,
} from 'pdf-lib'

import type { ResearchItem } from '../shared/edition'
import type {
  HighlightColor,
  PdfHighlight,
  PdfPageNote,
  ResearchAnnotationsInput,
} from '../shared/research-annotations'

const highlightColorLabels: Record<HighlightColor, string> = {
  yellow: '黃色',
  green: '綠色',
  pink: '粉色',
  blue: '藍色',
}

const highlightRgb = {
  yellow: rgb(0.99, 0.87, 0.25),
  green: rgb(0.45, 0.85, 0.56),
  pink: rgb(0.97, 0.57, 0.72),
  blue: rgb(0.46, 0.74, 0.98),
} as const

export function sanitizeExportBasename(item: Pick<ResearchItem, 'id' | 'title'>): string {
  const cleaned = item.id.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'research-paper'
}

export function buildResearchNotesMarkdown(
  item: ResearchItem,
  annotations: ResearchAnnotationsInput,
  editionDate: string,
): string {
  const lines: string[] = [
    `# ${item.title}`,
    '',
    `- 原文標題：${item.originalTitle}`,
    `- 出處：${item.conference ? `${item.conference.venue} ${item.conference.year}` : item.source}`,
    `- 發表日期：${item.publishedOn}`,
    `- 簡報日期：${editionDate}`,
    `- 原文連結：${item.url}`,
  ]
  if (item.conference?.arxivUrl) lines.push(`- arXiv 連結：${item.conference.arxivUrl}`)
  if (item.codeUrl) lines.push(`- 程式碼連結：${item.codeUrl}`)

  lines.push('', '## 論文摘要', '', item.summary, '')
  if (item.problem) lines.push(`- **解決問題**：${item.problem}`)
  if (item.method) lines.push(`- **提出方法**：${item.method}`)
  lines.push(`- **主要發現**：${item.finding}`)
  lines.push(`- **研究限制**：${item.limitation}`)

  if (annotations.notes.trim().length > 0) {
    lines.push('', '## 個人閱讀筆記', '', annotations.notes.trim())
  }

  const sortedHighlights = [...annotations.highlights].sort((a, b) => a.page - b.page)
  if (sortedHighlights.length > 0) {
    lines.push('', '## 螢光筆重點', '')
    for (const [index, highlight] of sortedHighlights.entries()) {
      lines.push(`### 重點 ${index + 1}（第 ${highlight.page} 頁｜${highlightColorLabels[highlight.color]}）`)
      if (highlight.quote.trim()) {
        for (const quoteLine of highlight.quote.trim().split(/\r?\n/)) {
          lines.push(`> ${quoteLine}`)
        }
      }
      if (highlight.translation) {
        lines.push('', `**繁體中文意譯**：${highlight.translation.translatedText}`)
        if (highlight.translation.phrases.length > 0) {
          lines.push('', '片語與用法解析：')
          for (const phraseItem of highlight.translation.phrases) {
            const noteSuffix = phraseItem.note ? `（${phraseItem.note}）` : ''
            lines.push(`- **${phraseItem.phrase}**：${phraseItem.meaning}${noteSuffix}`)
          }
        }
      }
      if (highlight.comment.trim()) {
        lines.push('', `附註：${highlight.comment.trim()}`)
      }
      lines.push('')
    }
  }

  const sortedPageNotes = [...annotations.pageNotes].sort((a, b) => a.page - b.page)
  if (sortedPageNotes.length > 0) {
    lines.push('', '## 頁面註解', '')
    for (const [index, note] of sortedPageNotes.entries()) {
      lines.push(`- **#${index + 1}（第 ${note.page} 頁）**：${note.text.trim()}`)
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

function attachUnicodePopupAnnotation(
  pdfDoc: PDFDocument,
  page: ReturnType<PDFDocument['getPage']>,
  rect: [number, number, number, number],
  title: string,
  contents: string,
  color: [number, number, number],
): void {
  const annotation = pdfDoc.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Text'),
    Rect: rect,
    T: PDFHexString.fromText(title),
    Contents: PDFHexString.fromText(contents),
    C: color,
    Open: false,
    Name: PDFName.of('Comment'),
  })
  const ref = pdfDoc.context.register(annotation)
  const existing = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
  if (existing) {
    existing.push(ref)
  } else {
    page.node.set(PDFName.of('Annots'), pdfDoc.context.obj([ref]))
  }
}

function wrapCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const output: string[] = []
  for (const paragraph of text.split(/\r?\n/)) {
    if (paragraph.trim() === '') {
      output.push('')
      continue
    }
    let current = ''
    for (const char of Array.from(paragraph)) {
      const candidate = current + char
      if (context.measureText(candidate).width > maxWidth && current.length > 0) {
        output.push(current)
        current = char
      } else {
        current = candidate
      }
    }
    if (current) output.push(current)
  }
  return output
}

interface SummaryLine {
  text: string
  kind: 'title' | 'heading' | 'body' | 'meta'
}

function buildSummaryLines(
  item: ResearchItem,
  notes: string,
  highlights: readonly PdfHighlight[],
  pageNotes: readonly PdfPageNote[],
): SummaryLine[] {
  const lines: SummaryLine[] = [
    { kind: 'title', text: `${item.title} — 閱讀筆記與標註` },
    { kind: 'meta', text: item.originalTitle },
  ]

  if (notes.trim()) {
    lines.push({ kind: 'heading', text: '個人閱讀筆記' })
    lines.push({ kind: 'body', text: notes.trim() })
  }

  if (highlights.length > 0) {
    lines.push({ kind: 'heading', text: '螢光筆重點' })
    for (const [index, highlight] of highlights.entries()) {
      const header = `[重點 ${index + 1}｜第 ${highlight.page} 頁｜${highlightColorLabels[highlight.color]}]`
      const quote = highlight.quote.trim() ? ` 「${highlight.quote.trim()}」` : ''
      lines.push({ kind: 'body', text: `${header}${quote}` })
      if (highlight.translation) {
        lines.push({ kind: 'meta', text: `意譯：${highlight.translation.translatedText}` })
        for (const phraseItem of highlight.translation.phrases) {
          const noteSuffix = phraseItem.note ? `（${phraseItem.note}）` : ''
          lines.push({ kind: 'meta', text: `  • ${phraseItem.phrase}：${phraseItem.meaning}${noteSuffix}` })
        }
      }
      if (highlight.comment.trim()) {
        lines.push({ kind: 'meta', text: `附註：${highlight.comment.trim()}` })
      }
    }
  }

  if (pageNotes.length > 0) {
    lines.push({ kind: 'heading', text: '頁面註解對照' })
    for (const [index, note] of pageNotes.entries()) {
      lines.push({ kind: 'body', text: `#${index + 1}（第 ${note.page} 頁）：${note.text.trim()}` })
    }
  }

  return lines
}

function renderSummaryPagesAsPngs(lines: readonly SummaryLine[]): Uint8Array[] {
  if (typeof document === 'undefined') return []

  const pageWidth = 1190
  const pageHeight = 1684
  const marginX = 88
  const marginY = 92
  const contentWidth = pageWidth - marginX * 2
  const pages: Uint8Array[] = []

  const createPageCanvas = () => {
    const canvas = document.createElement('canvas')
    canvas.width = pageWidth
    canvas.height = pageHeight
    const context = canvas.getContext('2d')
    if (!context) return null
    context.fillStyle = '#fcfaf5'
    context.fillRect(0, 0, pageWidth, pageHeight)
    return { canvas, context }
  }

  let current = createPageCanvas()
  if (!current) return []
  let cursorY = marginY

  const flushPage = () => {
    if (!current) return
    const dataUrl = current.canvas.toDataURL('image/png')
    const base64 = dataUrl.split(',')[1]
    if (!base64) return
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    pages.push(bytes)
  }

  const ensureSpace = (needed: number) => {
    if (cursorY + needed <= pageHeight - marginY) return
    flushPage()
    current = createPageCanvas()
    cursorY = marginY
  }

  for (const entry of lines) {
    if (!current) break
    const font = entry.kind === 'title'
      ? '700 34px "Noto Sans TC", sans-serif'
      : entry.kind === 'heading'
        ? '700 26px "Noto Sans TC", sans-serif'
        : entry.kind === 'meta'
          ? '400 21px "Noto Sans TC", sans-serif'
          : '400 23px "Noto Sans TC", sans-serif'
    const lineHeight = entry.kind === 'title' ? 48 : entry.kind === 'heading' ? 42 : 34
    const topGap = entry.kind === 'heading' ? 22 : entry.kind === 'body' ? 8 : 4
    current.context.font = font
    const wrapped = wrapCanvasText(current.context, entry.text, contentWidth)

    cursorY += topGap
    for (const line of wrapped) {
      ensureSpace(lineHeight)
      if (!current) break
      current.context.font = font
      current.context.fillStyle = entry.kind === 'heading'
        ? '#9b482e'
        : entry.kind === 'meta'
          ? '#655c53'
          : '#241e18'
      if (line) current.context.fillText(line, marginX, cursorY + lineHeight * 0.78)
      cursorY += lineHeight
    }
  }

  flushPage()
  return pages
}

export async function exportAnnotatedPdf(
  pdfBytes: Uint8Array,
  item: ResearchItem,
  annotations: ResearchAnnotationsInput,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true })
  const labelFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
  const pages = pdfDoc.getPages()

  const sortedHighlights = [...annotations.highlights].sort((a, b) => a.page - b.page)
  for (const highlight of sortedHighlights) {
    const page = pages[highlight.page - 1]
    if (!page) continue
    const { width: pageWidth, height: pageHeight } = page.getSize()
    const color = highlightRgb[highlight.color]

    for (const rect of highlight.rects) {
      const pdfX = rect.x * pageWidth
      const pdfW = rect.width * pageWidth
      const pdfH = rect.height * pageHeight
      const pdfY = pageHeight * (1 - rect.y - rect.height)
      page.drawRectangle({
        x: pdfX,
        y: pdfY,
        width: pdfW,
        height: pdfH,
        color,
        opacity: 0.34,
      })
    }

    const first = highlight.rects[0]
    if (first && (highlight.comment.trim() || highlight.quote.trim())) {
      const pinX = Math.min(pageWidth - 18, Math.max(4, (first.x + first.width) * pageWidth))
      const pinY = Math.min(pageHeight - 18, Math.max(4, pageHeight * (1 - first.y) - 14))
      const phraseLines = highlight.translation?.phrases.map((phraseItem) => (
        `- ${phraseItem.phrase}：${phraseItem.meaning}${phraseItem.note ? `（${phraseItem.note}）` : ''}`
      )) ?? []
      const noteBody = [
        highlight.translation ? `意譯：${highlight.translation.translatedText}` : '',
        phraseLines.length > 0 ? `片語：\n${phraseLines.join('\n')}` : '',
        highlight.comment.trim() ? `附註：${highlight.comment.trim()}` : '',
        highlight.quote.trim() ? `「${highlight.quote.trim()}」` : '',
      ].filter(Boolean).join('\n')
      attachUnicodePopupAnnotation(
        pdfDoc,
        page,
        [pinX, pinY, pinX + 16, pinY + 16],
        '螢光筆重點',
        noteBody,
        [0.95, 0.78, 0.2],
      )
    }
  }

  const sortedPageNotes = [...annotations.pageNotes].sort((a, b) => a.page - b.page)
  for (const [index, note] of sortedPageNotes.entries()) {
    const page = pages[note.page - 1]
    if (!page) continue
    const { width: pageWidth, height: pageHeight } = page.getSize()
    const cx = Math.min(pageWidth - 12, Math.max(12, note.x * pageWidth))
    const cy = Math.min(pageHeight - 12, Math.max(12, pageHeight * (1 - note.y)))
    const label = String(index + 1)
    const radius = 9

    page.drawCircle({
      x: cx,
      y: cy,
      size: radius,
      color: rgb(0.72, 0.27, 0.16),
      borderColor: rgb(1, 1, 1),
      borderWidth: 1.5,
    })
    const textWidth = labelFont.widthOfTextAtSize(label, 9)
    page.drawText(label, {
      x: cx - textWidth / 2,
      y: cy - 3.2,
      size: 9,
      font: labelFont,
      color: rgb(1, 1, 1),
    })

    attachUnicodePopupAnnotation(
      pdfDoc,
      page,
      [cx - radius, cy - radius, cx + radius, cy + radius],
      `頁面註解 #${index + 1}`,
      note.text.trim(),
      [0.78, 0.31, 0.18],
    )
  }

  const hasSummaryContent = annotations.notes.trim().length > 0
    || sortedHighlights.length > 0
    || sortedPageNotes.length > 0
  if (hasSummaryContent) {
    const pngPages = renderSummaryPagesAsPngs(
      buildSummaryLines(item, annotations.notes, sortedHighlights, sortedPageNotes),
    )
    for (const pngBytes of pngPages) {
      const embedded = await pdfDoc.embedPng(pngBytes)
      const summaryPage = pdfDoc.addPage([595, 842])
      summaryPage.drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 })
    }
  }

  return pdfDoc.save()
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
