import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Download,
  FileDown,
  FileText,
  Hand,
  Highlighter,
  Languages,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  MessagesSquare,
  Moon,
  MousePointer,
  MousePointerClick,
  RotateCcw,
  Save,
  Send,
  Square,
  Star,
  Sun,
  Trash2,
  Upload,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { isEditionDate } from '../shared/edition'
import type { ResearchItem } from '../shared/edition'
import {
  emptyResearchAnnotations,
  highlightColors,
} from '../shared/research-annotations'
import type {
  HighlightColor,
  NormalizedRect,
  PdfHighlight,
  PdfPageNote,
  ResearchAnnotations,
  ResearchAnnotationsInput,
} from '../shared/research-annotations'
import {
  emptyResearchQaSession,
  qaEffortLevels,
} from '../shared/research-qa'
import type {
  QaEffort,
  ResearchQaCitation,
  ResearchQaModelsResponse,
  ResearchQaSession,
} from '../shared/research-qa'
import { BriefingApiError, getEditionByDate } from './briefing-api'
import { kokoroWebGpuClient } from './kokoro-webgpu-client'
import type { WebGpuSpeechProgress } from './kokoro-webgpu-client'
import {
  extractPdfLineIndex,
  resolveCitationOutlineRects,
} from './pdf-line-index'
import type { PdfLineIndex } from './pdf-line-index'
import {
  extractPageSentences,
  findSentenceAtPoint,
  mergeClientRects,
  mergeSentenceRange,
  normalizeQuoteForMatch,
} from './pdf-sentence'
import type { PageSentence } from './pdf-sentence'
import {
  buildResearchNotesMarkdown,
  exportAnnotatedPdf,
  sanitizeExportBasename,
  triggerFileDownload,
} from './research-export'
import {
  askResearchQuestion,
  deleteResearchQaTurn,
  fetchResearchPdfBytes,
  getResearchAnnotations,
  getResearchQaModels,
  getResearchQaSession,
  recordResearchOpened,
  resetResearchQaSession,
  saveResearchAnnotations,
  setResearchFavorite,
  synthesizeResearchSpeech,
  translateResearchQuote,
} from './research-reader-api'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

type ReaderTool = 'select' | 'pan' | 'sentence' | 'highlight' | 'note'
type PdfAppearance = 'light' | 'sepia' | 'dark'
type SidePanelTab = 'notes' | 'qa'

const PDF_APPEARANCE_STORAGE_KEY = 'daily-briefing:pdf-appearance'

function readStoredPdfAppearance(): PdfAppearance {
  try {
    const raw = window.localStorage.getItem(PDF_APPEARANCE_STORAGE_KEY)
    if (raw === 'light' || raw === 'sepia' || raw === 'dark') return raw
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
  return 'light'
}

interface PendingNoteDraft {
  page: number
  x: number
  y: number
  text: string
}

interface ActiveCitationOutline {
  citationKey: string
  index: number
  page: number
  lineStart: number
  lineEnd: number
  rects: NormalizedRect[]
}

const fallbackQaModels: ResearchQaModelsResponse = {
  defaultModelId: null,
  defaultModelLabel: '跟隨 agy 目前預設',
  models: [],
}

const qaEffortLabels: Record<QaEffort, string> = {
  low: '低 (low)',
  medium: '中 (medium)',
  high: '高 (high)',
}

const colorLabels: Record<HighlightColor, string> = {
  yellow: '黃色螢光筆',
  green: '綠色螢光筆',
  pink: '粉色螢光筆',
  blue: '藍色螢光筆',
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer())
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result))
      } else {
        reject(new Error('Unexpected file reader result'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'))
    reader.readAsArrayBuffer(file)
  })
}

function createAnnotationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `ann-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
}

function describeWebGpuSpeechProgress(progress: WebGpuSpeechProgress): string {
  const isWasm = progress.backend === 'wasm'
  const engineLabel = isWasm ? 'Kokoro-82M (瀏覽器 WASM)' : 'Kokoro-82M (WebGPU)'
  switch (progress.status) {
    case 'downloading':
      return typeof progress.progress === 'number'
        ? `${engineLabel} 首次下載模型中（${progress.progress}%）…`
        : `${engineLabel} 首次下載模型中…`
    case 'loading':
      return isWasm
        ? 'Kokoro-82M (瀏覽器 WASM) 載入模型中…'
        : 'Kokoro-82M (WebGPU) 載入顯示卡記憶體中…'
    case 'generating':
      return `${engineLabel} 語音合成中…`
  }
}

function describeQaError(error: unknown): string {
  if (error instanceof BriefingApiError) {
    switch (error.code) {
      case 'QA_UNAVAILABLE':
        return '本機 agy CLI 無法使用或尚未登入，請先確認本機（或 WSL）的 agy CLI 已安裝並登入。'
      case 'QA_TIMEOUT':
        return '論文問答逾時，建議將推理強度調整為「低 (low)」後再試。'
      case 'QA_DOCUMENT_REQUIRED':
        return '請先等待論文 PDF 載入完成後再提問。'
      case 'NETWORK_ERROR':
        return '無法連線至本機問答 API，請確認服務正在執行。'
      default:
        return '論文問答失敗，請稍後再試一次。'
    }
  }
  return '論文問答失敗，請稍後再試一次。'
}

function formatCitationRange(citation: Pick<ResearchQaCitation, 'page' | 'lineStart' | 'lineEnd'>): string {
  return citation.lineEnd > citation.lineStart
    ? `第 ${citation.page} 頁・第 ${citation.lineStart}–${citation.lineEnd} 行`
    : `第 ${citation.page} 頁・第 ${citation.lineStart} 行`
}

function describeTranslationError(error: unknown): string {
  if (error instanceof BriefingApiError) {
    switch (error.code) {
      case 'TRANSLATE_UNAVAILABLE':
        return '本機 agy CLI 無法使用或尚未登入，請先確認本機（或 WSL）的 agy CLI 已安裝並登入。'
      case 'TRANSLATE_TIMEOUT':
        return '翻譯逾時，請稍後再試一次。'
      case 'NETWORK_ERROR':
        return '無法連線至本機翻譯 API，請確認服務正在執行。'
      default:
        return '翻譯失敗，請稍後再試一次。'
    }
  }
  return '翻譯失敗，請稍後再試一次。'
}

function extractSurroundingContext(
  pageElement: HTMLDivElement | undefined,
  quote: string,
): { contextBefore?: string; contextAfter?: string } {
  if (!pageElement) return {}
  const textLayer = pageElement.querySelector('.pdf-text-layer')
  if (!(textLayer instanceof HTMLElement)) return {}
  const sentences = extractPageSentences(textLayer, pageElement.getBoundingClientRect())
  if (sentences.length === 0) return {}

  const normalizedQuote = normalizeQuoteForMatch(quote)
  if (!normalizedQuote) return {}

  let firstMatchIndex = -1
  let lastMatchIndex = -1
  for (let index = 0; index < sentences.length; index += 1) {
    const normalizedSentence = normalizeQuoteForMatch(sentences[index].text)
    if (!normalizedSentence) continue
    const matches = normalizedSentence === normalizedQuote
      || normalizedSentence.includes(normalizedQuote)
      || normalizedQuote.includes(normalizedSentence)
    if (matches) {
      if (firstMatchIndex < 0) firstMatchIndex = index
      lastMatchIndex = index
    }
  }
  if (firstMatchIndex < 0 || lastMatchIndex < 0) return {}

  const before = sentences
    .slice(Math.max(0, firstMatchIndex - 2), firstMatchIndex)
    .map((sentence) => sentence.text)
    .join(' ')
    .slice(0, 1500)
  const after = sentences
    .slice(lastMatchIndex + 1, lastMatchIndex + 3)
    .map((sentence) => sentence.text)
    .join(' ')
    .slice(0, 1500)

  return {
    ...(before ? { contextBefore: before } : {}),
    ...(after ? { contextAfter: after } : {}),
  }
}

function describePdfFallback(code: string | null): string {
  switch (code) {
    case 'PDF_SOURCE_UNSUPPORTED':
      return '這篇論文的來源網址沒有公開固定格式的 PDF 連結，無法由本機代理自動抓取。'
    case 'PDF_UPSTREAM_BLOCKED':
      return '來源網站需要權限／驗證或拒絕直接下載（例如 403 或付費牆）。'
    case 'PDF_TOO_LARGE':
      return '論文 PDF 檔案超過 30 MB 的本機代理大小上限。'
    default:
      return '目前無法透過本機代理取得這篇論文的 PDF 檔案。'
  }
}

function mergeSelectionRects(
  range: Range,
  pageRect: DOMRect,
): NormalizedRect[] {
  return mergeClientRects(range.getClientRects(), pageRect)
}

interface PdfPageViewProps {
  pdfDoc: PDFDocumentProxy
  pageNumber: number
  scale: number
  tool: ReaderTool
  activeColor: HighlightColor
  highlights: readonly PdfHighlight[]
  pageNotes: readonly PdfPageNote[]
  pageNoteNumberById: ReadonlyMap<string, number>
  activeNoteId: string | null
  pendingDraft: PendingNoteDraft | null
  citationOutline: ActiveCitationOutline | null
  onSelectHighlight: (page: number, quote: string, rects: NormalizedRect[]) => void
  onToggleSentenceHighlight: (page: number, quote: string, rects: NormalizedRect[]) => string | null
  onExtendSentenceHighlight: (page: number, anchorHighlightId: string, quote: string, rects: NormalizedRect[]) => string
  onStartPageNote: (page: number, x: number, y: number) => void
  onSavePendingNote: () => void
  onCancelPendingNote: () => void
  onChangePendingNoteText: (text: string) => void
  onSelectNotePin: (id: string | null) => void
  onUpdatePageNote: (id: string, text: string) => void
  onDeletePageNote: (id: string) => void
  onDeleteHighlight: (id: string) => void
  registerPageRef: (pageNumber: number, node: HTMLDivElement | null) => void
}

function PdfPageView({
  pdfDoc,
  pageNumber,
  scale,
  tool,
  activeColor,
  highlights,
  pageNotes,
  pageNoteNumberById,
  activeNoteId,
  pendingDraft,
  citationOutline,
  onSelectHighlight,
  onToggleSentenceHighlight,
  onExtendSentenceHighlight,
  onStartPageNote,
  onSavePendingNote,
  onCancelPendingNote,
  onChangePendingNoteText,
  onSelectNotePin,
  onUpdatePageNote,
  onDeletePageNote,
  onDeleteHighlight,
  registerPageRef,
}: PdfPageViewProps) {
  const pageContainerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textLayerRef = useRef<HTMLDivElement | null>(null)
  const sentencesCacheRef = useRef<PageSentence[] | null>(null)
  const dragStartSentenceRef = useRef<PageSentence | null>(null)
  const dragLatestSentenceRef = useRef<PageSentence | null>(null)
  const lastSentenceAnchorRef = useRef<{ sentenceId: string; highlightId: string } | null>(null)
  const suppressNextClickRef = useRef(false)
  const [previewSentence, setPreviewSentence] = useState<PageSentence | null>(null)
  const [isDraggingSentence, setIsDraggingSentence] = useState(false)
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: Math.round(595 * scale),
    height: Math.round(842 * scale),
  })
  const [editingNoteText, setEditingNoteText] = useState('')

  useEffect(() => {
    let cancelled = false
    let renderTask: { cancel(): void; promise: Promise<unknown> } | null = null
    let textLayer: { cancel(): void; render(): Promise<unknown> } | null = null

    async function renderPage() {
      sentencesCacheRef.current = null
      const page = await pdfDoc.getPage(pageNumber)
      if (cancelled) return

      const viewport = page.getViewport({ scale })
      setDimensions({ width: viewport.width, height: viewport.height })

      const canvas = canvasRef.current
      if (canvas) {
        const outputScale = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
        canvas.width = Math.floor(viewport.width * outputScale)
        canvas.height = Math.floor(viewport.height * outputScale)
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`

        const context = canvas.getContext('2d')
        if (context) {
          renderTask = page.render({
            canvas,
            canvasContext: context,
            viewport,
            transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
          })
          await renderTask.promise
        }
      }

      if (cancelled) return
      const container = textLayerRef.current
      if (container) {
        container.replaceChildren()
        container.style.setProperty('--scale-factor', String(viewport.scale))
        container.style.setProperty('--total-scale-factor', String(viewport.scale))
        const textContent = await page.getTextContent()
        if (cancelled) return
        textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container,
          viewport,
        })
        await textLayer.render()
        sentencesCacheRef.current = null
      }
    }

    void renderPage().catch(() => {
      // Ignore cancellation errors triggered by zoom or unmount.
    })

    return () => {
      cancelled = true
      sentencesCacheRef.current = null
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [pdfDoc, pageNumber, scale])

  useEffect(() => {
    if (!isDraggingSentence) return
    const handleWindowMouseUp = () => {
      dragStartSentenceRef.current = null
      dragLatestSentenceRef.current = null
      setIsDraggingSentence(false)
    }
    window.addEventListener('mouseup', handleWindowMouseUp)
    window.addEventListener('blur', handleWindowMouseUp)
    return () => {
      window.removeEventListener('mouseup', handleWindowMouseUp)
      window.removeEventListener('blur', handleWindowMouseUp)
    }
  }, [isDraggingSentence])

  function getPageSentences(): PageSentence[] {
    if (sentencesCacheRef.current) return sentencesCacheRef.current
    const textLayerEl = textLayerRef.current
    const pageEl = pageContainerRef.current
    if (!textLayerEl || !pageEl) return []
    const extracted = extractPageSentences(textLayerEl, pageEl.getBoundingClientRect())
    if (extracted.length > 0) {
      sentencesCacheRef.current = extracted
    }
    return extracted
  }

  function handleMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if (tool !== 'sentence' || event.button !== 0 || event.shiftKey) return
    if ((event.target as HTMLElement).closest('.pdf-note-pin, .pdf-note-popover')) return
    const pageElement = pageContainerRef.current
    if (!pageElement) return
    const bounds = pageElement.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return

    const relX = (event.clientX - bounds.left) / bounds.width
    const relY = (event.clientY - bounds.top) / bounds.height
    const matched = findSentenceAtPoint(getPageSentences(), relX, relY)
    if (!matched) return

    dragStartSentenceRef.current = matched
    dragLatestSentenceRef.current = matched
    setIsDraggingSentence(true)
    setPreviewSentence(matched)
  }

  function handleMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    if (tool !== 'sentence') return
    if ((event.target as HTMLElement).closest('.pdf-note-pin, .pdf-note-popover')) {
      if (!dragStartSentenceRef.current && previewSentence) setPreviewSentence(null)
      return
    }
    const pageElement = pageContainerRef.current
    if (!pageElement) return
    const bounds = pageElement.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return

    const relX = (event.clientX - bounds.left) / bounds.width
    const relY = (event.clientY - bounds.top) / bounds.height
    const sentences = getPageSentences()
    const matched = findSentenceAtPoint(sentences, relX, relY)

    if (dragStartSentenceRef.current) {
      if (!matched) return
      dragLatestSentenceRef.current = matched
      const merged = mergeSentenceRange(sentences, dragStartSentenceRef.current.id, matched.id) ?? matched
      setPreviewSentence((prev) => (prev?.id === merged.id ? prev : merged))
      return
    }

    if (matched && event.shiftKey && lastSentenceAnchorRef.current) {
      const merged = mergeSentenceRange(sentences, lastSentenceAnchorRef.current.sentenceId, matched.id) ?? matched
      setPreviewSentence((prev) => (prev?.id === merged.id ? prev : merged))
      return
    }

    setPreviewSentence((prev) => (prev?.id === matched?.id ? prev : matched))
  }

  function handleMouseLeave() {
    if (!dragStartSentenceRef.current && previewSentence) setPreviewSentence(null)
  }

  function handleMouseUp(event: React.MouseEvent<HTMLDivElement>) {
    if (tool === 'sentence' && dragStartSentenceRef.current) {
      const start = dragStartSentenceRef.current
      const fallbackEnd = dragLatestSentenceRef.current ?? start
      dragStartSentenceRef.current = null
      dragLatestSentenceRef.current = null
      setIsDraggingSentence(false)

      const pageElement = pageContainerRef.current
      const sentences = getPageSentences()
      let end: PageSentence | null = null
      if (pageElement) {
        const bounds = pageElement.getBoundingClientRect()
        if (bounds.width > 0 && bounds.height > 0) {
          const relX = (event.clientX - bounds.left) / bounds.width
          const relY = (event.clientY - bounds.top) / bounds.height
          end = findSentenceAtPoint(sentences, relX, relY)
        }
      }
      const targetEnd = end ?? fallbackEnd
      if (targetEnd.id !== start.id) {
        const merged = mergeSentenceRange(sentences, start.id, targetEnd.id)
        if (merged) {
          suppressNextClickRef.current = true
          const createdId = onToggleSentenceHighlight(pageNumber, merged.text, merged.rects)
          lastSentenceAnchorRef.current = createdId ? { sentenceId: start.id, highlightId: createdId } : null
          setPreviewSentence(null)
        }
      }
      return
    }

    if (tool !== 'highlight') return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
    const pageElement = pageContainerRef.current
    if (!pageElement) return

    const range = selection.getRangeAt(0)
    if (!pageElement.contains(range.commonAncestorContainer)) return
    const quote = selection.toString().trim()
    if (!quote) return

    const rects = mergeSelectionRects(range, pageElement.getBoundingClientRect())
    if (rects.length === 0) return

    onSelectHighlight(pageNumber, quote, rects)
    selection.removeAllRanges()
  }

  function handlePageClick(event: React.MouseEvent<HTMLDivElement>) {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    if ((event.target as HTMLElement).closest('.pdf-note-pin, .pdf-note-popover')) return
    const pageElement = pageContainerRef.current
    if (!pageElement) return
    const bounds = pageElement.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return

    if (tool === 'sentence') {
      const relX = (event.clientX - bounds.left) / bounds.width
      const relY = (event.clientY - bounds.top) / bounds.height
      const sentences = getPageSentences()
      const matched = findSentenceAtPoint(sentences, relX, relY)
      if (!matched) return

      if (event.shiftKey && lastSentenceAnchorRef.current) {
        const anchor = lastSentenceAnchorRef.current
        const merged = mergeSentenceRange(sentences, anchor.sentenceId, matched.id)
        if (merged) {
          const updatedId = onExtendSentenceHighlight(pageNumber, anchor.highlightId, merged.text, merged.rects)
          lastSentenceAnchorRef.current = { sentenceId: anchor.sentenceId, highlightId: updatedId }
          setPreviewSentence(null)
          return
        }
      }

      const highlightId = onToggleSentenceHighlight(pageNumber, matched.text, matched.rects)
      lastSentenceAnchorRef.current = highlightId ? { sentenceId: matched.id, highlightId } : null
      return
    }

    if (tool !== 'note') return
    const x = Number(Math.max(0.02, Math.min(0.98, (event.clientX - bounds.left) / bounds.width)).toFixed(4))
    const y = Number(Math.max(0.02, Math.min(0.98, (event.clientY - bounds.top) / bounds.height)).toFixed(4))
    onStartPageNote(pageNumber, x, y)
  }

  const activeNote = pageNotes.find((note) => note.id === activeNoteId) ?? null
  const activePreviewSentence = tool === 'sentence' ? previewSentence : null

  return (
    <div
      ref={(node) => {
        pageContainerRef.current = node
        registerPageRef(pageNumber, node)
      }}
      className={`pdf-page pdf-page--${tool}`}
      data-page-number={pageNumber}
      style={{ width: `${dimensions.width}px`, height: `${dimensions.height}px` }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onMouseUp={handleMouseUp}
      onClick={handlePageClick}
    >
      <canvas ref={canvasRef} className="pdf-page-canvas" aria-label={`第 ${pageNumber} 頁`} />
      <div className="pdf-highlight-layer" aria-hidden="true">
        {activePreviewSentence && (
          <div className={`pdf-sentence-preview pdf-sentence-preview--${activeColor}`}>
            {activePreviewSentence.rects.map((rect, index) => (
              <span
                key={`preview-${activePreviewSentence.id}-${index}`}
                className="pdf-sentence-preview-rect"
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.width * 100}%`,
                  height: `${rect.height * 100}%`,
                }}
              />
            ))}
          </div>
        )}
        {highlights.map((highlight) => (
          <div key={highlight.id} className={`pdf-highlight pdf-highlight--${highlight.color}`}>
            {highlight.rects.map((rect, index) => (
              <span
                key={`${highlight.id}-${index}`}
                className="pdf-highlight-rect"
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.width * 100}%`,
                  height: `${rect.height * 100}%`,
                }}
                title={highlight.comment || highlight.quote}
                onDoubleClick={() => onDeleteHighlight(highlight.id)}
              />
            ))}
          </div>
        ))}
      </div>
      <div
        ref={textLayerRef}
        className={`pdf-text-layer${tool === 'highlight' ? ` pdf-text-layer--highlight-${activeColor}` : ''}`}
      />
      {citationOutline && citationOutline.page === pageNumber && citationOutline.rects.length > 0 && (
        <div
          className="pdf-citation-layer"
          aria-label={`引用 #${citationOutline.index} 原文定位外框`}
        >
          {citationOutline.rects.map((rect, rectIndex) => (
            <div
              key={`${citationOutline.citationKey}-${rectIndex}`}
              className="pdf-citation-outline-box"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`,
              }}
            >
              {rectIndex === 0 && (
                <span className="pdf-citation-badge">
                  [{citationOutline.index}] P{citationOutline.page} L{citationOutline.lineStart}
                  {citationOutline.lineEnd > citationOutline.lineStart ? `–${citationOutline.lineEnd}` : ''}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="pdf-notes-layer">
        {pageNotes.map((note) => {
          const index = pageNoteNumberById.get(note.id) ?? 1
          const isOpen = activeNoteId === note.id
          return (
            <button
              key={note.id}
              type="button"
              className={`pdf-note-pin${isOpen ? ' is-active' : ''}`}
              style={{ left: `${note.x * 100}%`, top: `${note.y * 100}%` }}
              aria-label={`第 ${pageNumber} 頁註解 #${index}`}
              aria-expanded={isOpen}
              onClick={(event) => {
                event.stopPropagation()
                if (isOpen) {
                  onSelectNotePin(null)
                } else {
                  setEditingNoteText(note.text)
                  onSelectNotePin(note.id)
                }
              }}
            >
              {index}
            </button>
          )
        })}

        {activeNote && (
          <div
            className="pdf-note-popover"
            role="dialog"
            aria-label={`編輯第 ${pageNumber} 頁註解`}
            style={{
              left: `${Math.min(72, Math.max(4, activeNote.x * 100))}%`,
              top: `${Math.min(78, Math.max(4, activeNote.y * 100))}%`,
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <label htmlFor={`edit-note-${activeNote.id}`}>
              註解 #{pageNoteNumberById.get(activeNote.id)}
            </label>
            <textarea
              id={`edit-note-${activeNote.id}`}
              rows={3}
              value={editingNoteText}
              onChange={(event) => setEditingNoteText(event.target.value)}
            />
            <div className="pdf-note-popover-actions">
              <button
                type="button"
                className="primary-button pdf-small-btn"
                disabled={editingNoteText.trim().length === 0}
                onClick={() => {
                  onUpdatePageNote(activeNote.id, editingNoteText.trim())
                  onSelectNotePin(null)
                }}
              >
                儲存
              </button>
              <button
                type="button"
                className="outline-link pdf-small-btn"
                onClick={() => {
                  onDeletePageNote(activeNote.id)
                  onSelectNotePin(null)
                }}
              >
                刪除
              </button>
              <button
                type="button"
                className="outline-link pdf-small-btn"
                onClick={() => onSelectNotePin(null)}
              >
                關閉
              </button>
            </div>
          </div>
        )}

        {pendingDraft && pendingDraft.page === pageNumber && (
          <div
            className="pdf-note-popover"
            role="dialog"
            aria-label={`新增第 ${pageNumber} 頁註解`}
            style={{
              left: `${Math.min(72, Math.max(4, pendingDraft.x * 100))}%`,
              top: `${Math.min(78, Math.max(4, pendingDraft.y * 100))}%`,
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <label htmlFor={`new-note-p${pageNumber}`}>新增第 {pageNumber} 頁註解</label>
            <textarea
              id={`new-note-p${pageNumber}`}
              rows={3}
              placeholder="輸入此位置的閱讀註解…"
              value={pendingDraft.text}
              onChange={(event) => onChangePendingNoteText(event.target.value)}
              autoFocus
            />
            <div className="pdf-note-popover-actions">
              <button
                type="button"
                className="primary-button pdf-small-btn"
                disabled={pendingDraft.text.trim().length === 0}
                onClick={onSavePendingNote}
              >
                加入註解
              </button>
              <button
                type="button"
                className="outline-link pdf-small-btn"
                onClick={onCancelPendingNote}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>
      <span className="pdf-page-number">第 {pageNumber} 頁</span>
    </div>
  )
}

export function ResearchReaderPage() {
  const { date = '', id = '' } = useParams()
  const researchId = useMemo(() => {
    try {
      return decodeURIComponent(id)
    } catch {
      return id
    }
  }, [id])

  const hasValidRoute = isEditionDate(date) && researchId.length > 0
  const [loadedState, setLoadedState] = useState<{
    key: string
    status: 'ready' | 'not-found' | 'error'
    item: ResearchItem | null
  } | null>(null)
  const [annotations, setAnnotations] = useState<ResearchAnnotations>(emptyResearchAnnotations())
  const [dirty, setDirty] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null)
  const [pdfDocState, setPdfDocState] = useState<{
    bytes: Uint8Array
    doc: PDFDocumentProxy | null
    basePageWidth: number | null
    error: boolean
  } | null>(null)
  const [pdfProxyError, setPdfProxyError] = useState<{ key: string; code: string } | null>(null)
  const [pdfSourceLabel, setPdfSourceLabel] = useState<'proxy' | 'local'>('proxy')
  const [dragActive, setDragActive] = useState(false)
  const [localFileError, setLocalFileError] = useState<string | null>(null)

  const [zoomMode, setZoomMode] = useState<'fit-width' | 'manual'>('fit-width')
  const [manualScale, setManualScale] = useState(1.25)
  const [paneContentWidth, setPaneContentWidth] = useState<number>(0)
  const [isPanning, setIsPanning] = useState(false)
  const [tool, setTool] = useState<ReaderTool>('sentence')
  const [activeColor, setActiveColor] = useState<HighlightColor>('yellow')
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null)
  const [pendingDraft, setPendingDraft] = useState<PendingNoteDraft | null>(null)
  const [translatingIds, setTranslatingIds] = useState<Record<string, boolean>>({})
  const [translationErrors, setTranslationErrors] = useState<Record<string, string>>({})
  const [speechState, setSpeechState] = useState<{
    highlightId: string
    status: 'loading' | 'playing'
    detail?: string
  } | null>(null)
  const [speechErrors, setSpeechErrors] = useState<Record<string, string>>({})
  const [highlightSortOrder, setHighlightSortOrder] = useState<'newest' | 'page'>('newest')
  const [pdfAppearance, setPdfAppearance] = useState<PdfAppearance>(readStoredPdfAppearance)
  const [activeSideTab, setActiveSideTab] = useState<SidePanelTab>('notes')
  const [qaSession, setQaSession] = useState<ResearchQaSession>(emptyResearchQaSession)
  const [qaModels, setQaModels] = useState<ResearchQaModelsResponse>(fallbackQaModels)
  const [qaModel, setQaModel] = useState('')
  const [qaQuestion, setQaQuestion] = useState('')
  const [qaEffort, setQaEffort] = useState<QaEffort>('low')
  const [qaSkipReferences, setQaSkipReferences] = useState(true)
  const [qaLoading, setQaLoading] = useState(false)
  const [deletingQaTurnId, setDeletingQaTurnId] = useState<string | null>(null)
  const [qaStatusText, setQaStatusText] = useState<string | null>(null)
  const [qaError, setQaError] = useState<string | null>(null)
  const [activeCitationOutline, setActiveCitationOutline] = useState<ActiveCitationOutline | null>(null)
  const [isFavorite, setIsFavorite] = useState(false)
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [favoriteError, setFavoriteError] = useState<string | null>(null)
  const [exportStatus, setExportStatus] = useState<'idle' | 'exporting-pdf' | 'error'>('idle')
  const [reloadCount, setReloadCount] = useState(0)

  const routeKey = `${date}:${researchId}:${reloadCount}`
  const itemStatus: 'loading' | 'ready' | 'not-found' | 'error' = !hasValidRoute
    ? 'not-found'
    : loadedState?.key === routeKey
      ? loadedState.status
      : 'loading'
  const item = loadedState?.key === routeKey ? loadedState.item : null

  const pdfDoc = pdfBytes && pdfDocState?.bytes === pdfBytes ? pdfDocState.doc : null
  const basePageWidth = pdfBytes && pdfDocState?.bytes === pdfBytes ? pdfDocState.basePageWidth : null
  const scale = useMemo(() => {
    if (zoomMode === 'manual') return manualScale
    if (paneContentWidth > 80 && basePageWidth && basePageWidth > 0) {
      const availableWidth = Math.max(240, paneContentWidth - 44)
      const fitted = Math.floor((availableWidth / basePageWidth) * 100) / 100
      return Math.max(0.5, Math.min(2.25, fitted))
    }
    return 1
  }, [basePageWidth, manualScale, paneContentWidth, zoomMode])
  const pdfFallbackCode = pdfBytes && pdfDocState?.bytes === pdfBytes && pdfDocState.error
    ? 'PDF_PARSE_FAILED'
    : !pdfBytes && pdfProxyError?.key === routeKey
      ? pdfProxyError.code
      : null
  const pdfStatus: 'loading' | 'ready' | 'fallback' = pdfFallbackCode !== null
    ? 'fallback'
    : pdfDoc !== null
      ? 'ready'
      : 'loading'

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pdfPaneRef = useRef<HTMLElement | null>(null)
  const pdfViewportRef = useRef<HTMLDivElement | null>(null)
  const notesPaneRef = useRef<HTMLElement | null>(null)
  const notesTabRef = useRef<HTMLButtonElement | null>(null)
  const qaTabRef = useRef<HTMLButtonElement | null>(null)
  const highlightsSectionRef = useRef<HTMLElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioUrlCacheRef = useRef<Map<string, string>>(new Map())
  const speechAbortRef = useRef<AbortController | null>(null)
  const panOriginRef = useRef<{
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
  } | null>(null)
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const pdfLineIndexRef = useRef<{
    doc: PDFDocumentProxy
    skipReferences: boolean
    index: PdfLineIndex
  } | null>(null)

  const registerPageRef = useCallback((pageNumber: number, node: HTMLDivElement | null) => {
    if (node) pageRefs.current.set(pageNumber, node)
    else pageRefs.current.delete(pageNumber)
  }, [])

  useEffect(() => {
    document.title = item ? `${item.title} | 論文閱讀器` : '論文閱讀器 | Daily Briefing'
  }, [item])

  useEffect(() => {
    const urlCache = audioUrlCacheRef.current
    return () => {
      speechAbortRef.current?.abort()
      speechAbortRef.current = null
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current.onended = null
        audioRef.current.onerror = null
        audioRef.current = null
      }
      for (const objectUrl of urlCache.values()) {
        URL.revokeObjectURL(objectUrl)
      }
      urlCache.clear()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void getResearchQaModels(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setQaModels(loaded)
        }
      })
      .catch(() => {
        // Keep fallback model description when agy model listing is unavailable.
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!hasValidRoute) return
    const controller = new AbortController()

    void Promise.all([
      getEditionByDate(date, controller.signal),
      getResearchAnnotations(date, researchId, controller.signal).catch(() => emptyResearchAnnotations()),
      getResearchQaSession(date, researchId, controller.signal).catch(() => emptyResearchQaSession()),
      recordResearchOpened(date, researchId, controller.signal).catch(() => ({
        isFavorite: false,
        favoritedAt: null,
        lastOpenedAt: null,
      })),
    ]).then(([edition, loadedAnnotations, loadedQa, readingStatus]) => {
      if (controller.signal.aborted) return
      const found = edition.research.find((candidate) => candidate.id === researchId)
      if (!found) {
        setLoadedState({ key: routeKey, status: 'not-found', item: null })
        return
      }
      setLoadedState({ key: routeKey, status: 'ready', item: found })
      setAnnotations(loadedAnnotations)
      setQaSession(loadedQa)
      setIsFavorite(readingStatus.isFavorite)
      setFavoriteError(null)
      setQaError(null)
      setActiveCitationOutline(null)
      pdfLineIndexRef.current = null
      setDirty(false)
      setPdfBytes(null)
      setPdfProxyError(null)
      setLocalFileError(null)

      void fetchResearchPdfBytes(date, researchId, controller.signal).then(
        (bytes) => {
          if (controller.signal.aborted) return
          setPdfSourceLabel('proxy')
          setPdfBytes(bytes)
        },
        (error: unknown) => {
          if (controller.signal.aborted) return
          setPdfBytes(null)
          setPdfProxyError({
            key: routeKey,
            code: error instanceof BriefingApiError ? error.code : 'PDF_FETCH_FAILED',
          })
        },
      )
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setLoadedState({
        key: routeKey,
        status: error instanceof BriefingApiError && error.status === 404 ? 'not-found' : 'error',
        item: null,
      })
    })

    return () => controller.abort()
  }, [date, hasValidRoute, researchId, routeKey])

  useEffect(() => {
    if (!pdfBytes) return
    let cancelled = false

    const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() })
    void loadingTask.promise.then(async (doc) => {
      if (cancelled) return
      let measuredWidth = 595
      try {
        const firstPage = await doc.getPage(1)
        const viewport = firstPage.getViewport({ scale: 1 })
        if (Number.isFinite(viewport.width) && viewport.width > 0) {
          measuredWidth = viewport.width
        }
      } catch {
        // Keep default A4 width fallback if first-page measurement fails.
      }
      if (cancelled) return
      setPdfDocState({ bytes: pdfBytes, doc, basePageWidth: measuredWidth, error: false })
      setLocalFileError(null)
    }, () => {
      if (cancelled) return
      setPdfDocState({ bytes: pdfBytes, doc: null, basePageWidth: null, error: true })
    })

    return () => {
      cancelled = true
      void loadingTask.destroy()
    }
  }, [pdfBytes])

  useEffect(() => {
    const pane = pdfPaneRef.current
    if (!pane || itemStatus !== 'ready') return

    const updateWidth = (width: number) => {
      const rounded = Math.round(width)
      setPaneContentWidth((prev) => (Math.abs(prev - rounded) >= 2 ? rounded : prev))
    }

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (entry) updateWidth(entry.contentRect.width)
      })
      observer.observe(pane)
      return () => observer.disconnect()
    }

    const onResize = () => updateWidth(pane.clientWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [itemStatus])

  useEffect(() => {
    if (!isPanning) return

    const handleMouseMove = (event: MouseEvent) => {
      const viewport = pdfViewportRef.current
      const origin = panOriginRef.current
      if (!viewport || !origin) return
      viewport.scrollLeft = origin.scrollLeft - (event.clientX - origin.startX)
      viewport.scrollTop = origin.scrollTop - (event.clientY - origin.startY)
    }

    const stopPanning = () => {
      panOriginRef.current = null
      setIsPanning(false)
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', stopPanning)
    window.addEventListener('blur', stopPanning)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', stopPanning)
      window.removeEventListener('blur', stopPanning)
    }
  }, [isPanning])

  const persistAnnotations = useCallback(async (next: ResearchAnnotationsInput) => {
    if (!item) return
    setSaveState('saving')
    try {
      const saved = await saveResearchAnnotations(date, researchId, next)
      setAnnotations(saved)
      setDirty(false)
      setSaveState('saved')
    } catch {
      setSaveState('error')
    }
  }, [date, item, researchId])

  const updateAndPersist = useCallback((updater: (current: ResearchAnnotations) => ResearchAnnotations) => {
    setAnnotations((current) => {
      const next = updater(current)
      void persistAnnotations({
        notes: next.notes,
        highlights: next.highlights,
        pageNotes: next.pageNotes,
      })
      return next
    })
  }, [persistAnnotations])

  async function loadLocalPdfFile(file: File | null | undefined) {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setLocalFileError('請選擇副檔名為 .pdf 的檔案。')
      return
    }
    try {
      const bytes = await readFileBytes(file)
      const header = String.fromCharCode(...bytes.slice(0, 5))
      if (bytes.byteLength < 5 || header !== '%PDF-') {
        setLocalFileError('所選檔案不是有效的 PDF 格式。')
        return
      }
      setLocalFileError(null)
      setPdfProxyError(null)
      setPdfSourceLabel('local')
      setActiveCitationOutline(null)
      pdfLineIndexRef.current = null
      setPdfBytes(bytes)
    } catch {
      setLocalFileError('無法讀取本機檔案，請再試一次。')
    }
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    void loadLocalPdfFile(event.dataTransfer.files?.[0])
  }

  function handleViewportMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    const wantsPan = (tool === 'pan' && event.button === 0) || event.button === 1
    if (!wantsPan) return
    const target = event.target as HTMLElement | null
    if (target?.closest('.pdf-note-pin, .pdf-note-popover, button, textarea, input, a')) return
    const viewport = pdfViewportRef.current
    if (!viewport) return
    event.preventDefault()
    panOriginRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
    }
    setIsPanning(true)
  }

  const handleChangePdfAppearance = useCallback((next: PdfAppearance) => {
    setPdfAppearance(next)
    try {
      window.localStorage.setItem(PDF_APPEARANCE_STORAGE_KEY, next)
    } catch {
      // Ignore storage write errors in restricted browsing contexts.
    }
  }, [])

  const scrollHighlightsIntoView = useCallback(() => {
    const pane = notesPaneRef.current
    const section = highlightsSectionRef.current
    if (!pane || !section || typeof pane.scrollTo !== 'function') return
    const targetTop = Math.max(0, section.offsetTop - pane.offsetTop)
    pane.scrollTo({ top: targetTop, behavior: 'smooth' })
  }, [])

  function handleAddHighlight(page: number, quote: string, rects: NormalizedRect[]) {
    const newHighlight: PdfHighlight = {
      id: createAnnotationId(),
      page,
      color: activeColor,
      quote: quote.slice(0, 4000),
      comment: '',
      rects,
    }
    updateAndPersist((current) => ({
      ...current,
      highlights: [...current.highlights, newHighlight],
    }))
    if (highlightSortOrder === 'newest') {
      scrollHighlightsIntoView()
    }
  }

  function handleToggleSentenceHighlight(page: number, quote: string, rects: NormalizedRect[]): string | null {
    const targetKey = normalizeQuoteForMatch(quote)
    const existingSnapshot = annotations.highlights.find(
      (entry) => entry.page === page && normalizeQuoteForMatch(entry.quote) === targetKey,
    )
    const addedNew = !existingSnapshot
    const nextHighlightId = existingSnapshot
      ? (existingSnapshot.color === activeColor ? null : existingSnapshot.id)
      : createAnnotationId()

    updateAndPersist((current) => {
      const existing = current.highlights.find(
        (entry) => entry.page === page && normalizeQuoteForMatch(entry.quote) === targetKey,
      )
      if (existing) {
        if (existing.color === activeColor) {
          return {
            ...current,
            highlights: current.highlights.filter((entry) => entry.id !== existing.id),
          }
        }
        return {
          ...current,
          highlights: current.highlights.map((entry) => (
            entry.id === existing.id ? { ...entry, color: activeColor } : entry
          )),
        }
      }
      const newHighlight: PdfHighlight = {
        id: nextHighlightId ?? createAnnotationId(),
        page,
        color: activeColor,
        quote: quote.slice(0, 4000),
        comment: '',
        rects: rects.slice(0, 60),
      }
      return {
        ...current,
        highlights: [...current.highlights, newHighlight],
      }
    })
    if (addedNew && highlightSortOrder === 'newest') {
      scrollHighlightsIntoView()
    }
    return nextHighlightId
  }

  function handleExtendSentenceHighlight(
    page: number,
    anchorHighlightId: string,
    quote: string,
    rects: NormalizedRect[],
  ): string {
    const cleanedQuote = quote.slice(0, 4000)
    const cleanedRects = rects.slice(0, 60)
    const targetKey = normalizeQuoteForMatch(cleanedQuote)
    const duplicateSnapshot = annotations.highlights.find(
      (entry) => entry.id !== anchorHighlightId && entry.page === page && normalizeQuoteForMatch(entry.quote) === targetKey,
    )
    const anchorSnapshot = annotations.highlights.find(
      (entry) => entry.id === anchorHighlightId && entry.page === page,
    )
    const addedNew = !duplicateSnapshot && !anchorSnapshot
    const resultId = duplicateSnapshot?.id ?? anchorSnapshot?.id ?? createAnnotationId()

    updateAndPersist((current) => {
      const duplicate = current.highlights.find(
        (entry) => entry.id !== anchorHighlightId && entry.page === page && normalizeQuoteForMatch(entry.quote) === targetKey,
      )
      const anchor = current.highlights.find(
        (entry) => entry.id === anchorHighlightId && entry.page === page,
      )
      if (duplicate) {
        return {
          ...current,
          highlights: current.highlights
            .filter((entry) => entry.id !== anchorHighlightId)
            .map((entry) => (
              entry.id === duplicate.id ? { ...entry, color: activeColor } : entry
            )),
        }
      }
      if (anchor) {
        const quoteChanged = normalizeQuoteForMatch(anchor.quote) !== targetKey
        return {
          ...current,
          highlights: current.highlights.map((entry) => {
            if (entry.id !== anchor.id) return entry
            const updated: PdfHighlight = {
              id: entry.id,
              page: entry.page,
              color: activeColor,
              quote: cleanedQuote,
              comment: entry.comment,
              rects: cleanedRects,
              ...(!quoteChanged && entry.translation ? { translation: entry.translation } : {}),
            }
            return updated
          }),
        }
      }
      const created: PdfHighlight = {
        id: resultId,
        page,
        color: activeColor,
        quote: cleanedQuote,
        comment: '',
        rects: cleanedRects,
      }
      return {
        ...current,
        highlights: [...current.highlights, created],
      }
    })

    if (addedNew && highlightSortOrder === 'newest') {
      scrollHighlightsIntoView()
    }
    return resultId
  }

  function handleUpdateHighlightComment(highlightId: string, comment: string) {
    setAnnotations((current) => ({
      ...current,
      highlights: current.highlights.map((entry) => (
        entry.id === highlightId ? { ...entry, comment } : entry
      )),
    }))
    setDirty(true)
    setSaveState('idle')
  }

  function handleChangeHighlightColor(highlightId: string, color: HighlightColor) {
    updateAndPersist((current) => ({
      ...current,
      highlights: current.highlights.map((entry) => (
        entry.id === highlightId ? { ...entry, color } : entry
      )),
    }))
  }

  const stopSpeech = useCallback(() => {
    speechAbortRef.current?.abort()
    speechAbortRef.current = null
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.onended = null
      audioRef.current.onerror = null
      audioRef.current = null
    }
    setSpeechState(null)
  }, [])

  function handleDeleteHighlight(highlightId: string) {
    if (speechState?.highlightId === highlightId) {
      stopSpeech()
    }
    setTranslationErrors((prev) => {
      if (!(highlightId in prev)) return prev
      const next = { ...prev }
      delete next[highlightId]
      return next
    })
    setSpeechErrors((prev) => {
      if (!(highlightId in prev)) return prev
      const next = { ...prev }
      delete next[highlightId]
      return next
    })
    updateAndPersist((current) => ({
      ...current,
      highlights: current.highlights.filter((entry) => entry.id !== highlightId),
    }))
  }

  async function handleSpeakHighlight(highlight: PdfHighlight) {
    const quote = highlight.quote.trim()
    if (!quote) return

    if (speechState?.highlightId === highlight.id) {
      stopSpeech()
      return
    }

    stopSpeech()
    setSpeechErrors((prev) => {
      if (!(highlight.id in prev)) return prev
      const next = { ...prev }
      delete next[highlight.id]
      return next
    })

    const cacheKey = normalizeQuoteForMatch(quote)
    let objectUrl = audioUrlCacheRef.current.get(cacheKey)

    if (!objectUrl) {
      const controller = new AbortController()
      speechAbortRef.current = controller
      setSpeechState({
        highlightId: highlight.id,
        status: 'loading',
        detail: '正在準備 Kokoro-82M 語音引擎…',
      })

      try {
        let wavBlob = await kokoroWebGpuClient.synthesize({
          text: quote,
          signal: controller.signal,
          onProgress: (progress) => {
            if (controller.signal.aborted) return
            setSpeechState({
              highlightId: highlight.id,
              status: 'loading',
              detail: describeWebGpuSpeechProgress(progress),
            })
          },
        })
        if (controller.signal.aborted) return

        if (!wavBlob) {
          setSpeechState({
            highlightId: highlight.id,
            status: 'loading',
            detail: 'Kokoro-82M（本機 CPU 備援）合成語音中…',
          })
          wavBlob = await synthesizeResearchSpeech(
            date,
            researchId,
            { text: quote },
            controller.signal,
          )
        }
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(wavBlob)
        audioUrlCacheRef.current.set(cacheKey, objectUrl)
      } catch (error) {
        if (controller.signal.aborted) return
        setSpeechState(null)
        setSpeechErrors((prev) => ({
          ...prev,
          [highlight.id]: error instanceof BriefingApiError && error.code === 'NETWORK_ERROR'
            ? '無法連線至本機語音服務，請確認服務正在執行。'
            : error instanceof BriefingApiError && error.code === 'SPEECH_UNAVAILABLE'
              ? '瀏覽器 WebGPU／WASM 語音引擎無法初始化，且目前執行環境未啟用後端 CPU 語音備援。請確認瀏覽器支援 WebAssembly、首次使用可連線下載模型，或改用本機開發版（npm run local:start）取得後端 CPU 備援。'
              : 'Kokoro-82M 語音產生失敗，請稍後再試。',
        }))
        return
      } finally {
        if (speechAbortRef.current === controller) {
          speechAbortRef.current = null
        }
      }
    }

    const audio = new Audio(objectUrl)
    audioRef.current = audio
    audio.onended = () => {
      if (audioRef.current === audio) {
        audioRef.current = null
      }
      setSpeechState((current) => (current?.highlightId === highlight.id ? null : current))
    }
    audio.onerror = () => {
      if (audioRef.current === audio) {
        audioRef.current = null
      }
      setSpeechState((current) => (current?.highlightId === highlight.id ? null : current))
      setSpeechErrors((prev) => ({
        ...prev,
        [highlight.id]: '無法播放產生的語音音檔，請再試一次。',
      }))
    }

    setSpeechState({ highlightId: highlight.id, status: 'playing' })
    try {
      await audio.play()
    } catch {
      if (audioRef.current === audio) {
        audioRef.current = null
      }
      setSpeechState((current) => (current?.highlightId === highlight.id ? null : current))
      setSpeechErrors((prev) => ({
        ...prev,
        [highlight.id]: '瀏覽器封鎖了音訊播放，請再點一次朗讀按鈕。',
      }))
    }
  }

  async function handleTranslateHighlight(highlight: PdfHighlight) {
    const quote = highlight.quote.trim()
    if (!quote || translatingIds[highlight.id]) return

    setTranslatingIds((prev) => ({ ...prev, [highlight.id]: true }))
    setTranslationErrors((prev) => {
      if (!(highlight.id in prev)) return prev
      const next = { ...prev }
      delete next[highlight.id]
      return next
    })

    const { contextBefore, contextAfter } = extractSurroundingContext(
      pageRefs.current.get(highlight.page),
      quote,
    )

    try {
      const translation = await translateResearchQuote(date, researchId, {
        quote,
        ...(contextBefore ? { contextBefore } : {}),
        ...(contextAfter ? { contextAfter } : {}),
        targetLanguage: 'zh-TW',
      })
      updateAndPersist((current) => ({
        ...current,
        highlights: current.highlights.map((entry) => (
          entry.id === highlight.id ? { ...entry, translation } : entry
        )),
      }))
    } catch (error) {
      setTranslationErrors((prev) => ({
        ...prev,
        [highlight.id]: describeTranslationError(error),
      }))
    } finally {
      setTranslatingIds((prev) => {
        const next = { ...prev }
        delete next[highlight.id]
        return next
      })
    }
  }

  function handleSavePendingNote() {
    if (!pendingDraft || pendingDraft.text.trim().length === 0) return
    const newNote: PdfPageNote = {
      id: createAnnotationId(),
      page: pendingDraft.page,
      x: pendingDraft.x,
      y: pendingDraft.y,
      text: pendingDraft.text.trim(),
    }
    setPendingDraft(null)
    updateAndPersist((current) => ({
      ...current,
      pageNotes: [...current.pageNotes, newNote],
    }))
  }

  function handleUpdatePageNote(noteId: string, text: string) {
    updateAndPersist((current) => ({
      ...current,
      pageNotes: current.pageNotes.map((entry) => (
        entry.id === noteId ? { ...entry, text } : entry
      )),
    }))
  }

  function handleDeletePageNote(noteId: string) {
    updateAndPersist((current) => ({
      ...current,
      pageNotes: current.pageNotes.filter((entry) => entry.id !== noteId),
    }))
  }

  function scrollToPage(pageNumber: number) {
    const node = pageRefs.current.get(pageNumber)
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  const ensurePdfLineIndex = useCallback(async (skipReferences: boolean): Promise<PdfLineIndex | null> => {
    if (!pdfDoc) return null
    const cached = pdfLineIndexRef.current
    if (cached && cached.doc === pdfDoc && cached.skipReferences === skipReferences) {
      return cached.index
    }
    const built = await extractPdfLineIndex(pdfDoc, { skipReferences })
    pdfLineIndexRef.current = { doc: pdfDoc, skipReferences, index: built }
    return built
  }, [pdfDoc])

  async function handleAskQuestion(event?: React.FormEvent) {
    event?.preventDefault()
    const trimmed = qaQuestion.trim()
    if (!trimmed || qaLoading || !pdfDoc) return

    setQaLoading(true)
    setQaError(null)

    try {
      const needsDocument = !qaSession.conversationId
      let index: PdfLineIndex | null = null
      if (needsDocument) {
        setQaStatusText('正在為整篇 PDF 建立頁碼與行號索引…')
        index = await ensurePdfLineIndex(qaSkipReferences)
        if (!index || !index.documentText.trim()) {
          setQaError('無法從這份 PDF 擷取可讀文字（可能為純掃描影像 PDF）。')
          return
        }
      }

      const activeModelLabel = qaModel
        ? (qaModels.models.find((entry) => entry.id === qaModel)?.label ?? qaModel)
        : qaModels.defaultModelLabel

      setQaStatusText(
        needsDocument
          ? `正在將全文（${index?.indexedPages ?? 0} 頁・${index?.indexedLines ?? 0} 行）送入 ${activeModelLabel}（effort: ${qaEffort}）…`
          : `正在續用論文對話回答（${activeModelLabel}・effort: ${qaEffort}）…`,
      )

      let updated: ResearchQaSession
      try {
        updated = await askResearchQuestion(date, researchId, {
          question: trimmed,
          effort: qaEffort,
          ...(qaModel ? { model: qaModel } : {}),
          ...(needsDocument && index
            ? {
              documentText: index.documentText,
              indexedPages: index.indexedPages,
              indexedLines: index.indexedLines,
              skippedReferences: index.skippedReferences,
            }
            : {}),
        })
      } catch (error) {
        if (error instanceof BriefingApiError && error.code === 'QA_SESSION_EXPIRED') {
          setQaStatusText('先前對話已過期，正在重新載入全文建立新對話…')
          const rebuilt = await ensurePdfLineIndex(qaSkipReferences)
          if (!rebuilt || !rebuilt.documentText.trim()) throw error
          updated = await askResearchQuestion(date, researchId, {
            question: trimmed,
            effort: qaEffort,
            ...(qaModel ? { model: qaModel } : {}),
            documentText: rebuilt.documentText,
            indexedPages: rebuilt.indexedPages,
            indexedLines: rebuilt.indexedLines,
            skippedReferences: rebuilt.skippedReferences,
            resetConversation: true,
          })
        } else {
          throw error
        }
      }

      setQaSession(updated)
      setQaQuestion('')
    } catch (error) {
      setQaError(describeQaError(error))
    } finally {
      setQaLoading(false)
      setQaStatusText(null)
    }
  }

  async function handleDeleteQaTurn(turnId: string) {
    if (qaLoading || deletingQaTurnId) return
    setDeletingQaTurnId(turnId)
    setQaError(null)
    try {
      const updated = await deleteResearchQaTurn(date, researchId, turnId)
      setQaSession(updated)
      setActiveCitationOutline((current) => (
        current?.citationKey.startsWith(`${turnId}:`) ? null : current
      ))
    } catch (error) {
      setQaError(describeQaError(error))
    } finally {
      setDeletingQaTurnId(null)
    }
  }

  async function handleResetQa() {
    if (qaLoading) return
    setQaError(null)
    try {
      await resetResearchQaSession(date, researchId)
      setQaSession(emptyResearchQaSession())
      setActiveCitationOutline(null)
    } catch (error) {
      setQaError(describeQaError(error))
    }
  }

  async function handleJumpToCitation(turnId: string, citation: ResearchQaCitation) {
    const citationKey = `${turnId}:${citation.index}:${citation.page}:${citation.lineStart}-${citation.lineEnd}`
    if (activeCitationOutline?.citationKey === citationKey) {
      setActiveCitationOutline(null)
      return
    }

    const index = await ensurePdfLineIndex(qaSkipReferences)
    const rects = resolveCitationOutlineRects(index, citation)
    if (rects.length > 0) {
      setActiveCitationOutline({
        citationKey,
        index: citation.index,
        page: citation.page,
        lineStart: citation.lineStart,
        lineEnd: citation.lineEnd,
        rects,
      })
    } else {
      setActiveCitationOutline(null)
    }

    const pageEl = pageRefs.current.get(citation.page)
    const viewport = pdfViewportRef.current
    if (pageEl && viewport && rects[0] && typeof viewport.scrollTo === 'function') {
      const targetTop = Math.max(
        0,
        pageEl.offsetTop + rects[0].y * pageEl.offsetHeight - viewport.clientHeight * 0.25,
      )
      viewport.scrollTo({ top: targetTop, behavior: 'smooth' })
    } else {
      scrollToPage(citation.page)
    }
  }

  function renderAnswerWithCitations(
    turnId: string,
    answer: string,
    citations: readonly ResearchQaCitation[],
  ) {
    const citationByIndex = new Map(citations.map((entry) => [entry.index, entry]))
    const parts = answer.split(/(\[\d+\])/g)
    return parts.map((part, partIndex) => {
      const match = /^\[(\d+)\]$/.exec(part)
      if (!match) return <span key={`${turnId}-t-${partIndex}`}>{part}</span>
      const num = Number(match[1])
      const citation = citationByIndex.get(num)
      if (!citation) return <span key={`${turnId}-t-${partIndex}`}>{part}</span>
      const citationKey = `${turnId}:${citation.index}:${citation.page}:${citation.lineStart}-${citation.lineEnd}`
      const isActive = activeCitationOutline?.citationKey === citationKey
      return (
        <button
          key={`${turnId}-c-${partIndex}`}
          type="button"
          className={`reader-qa-inline-cite${isActive ? ' is-active' : ''}`}
          title={`跳至${formatCitationRange(citation)}並顯示外框`}
          onClick={() => { void handleJumpToCitation(turnId, citation) }}
        >
          [{num}]
        </button>
      )
    })
  }

  async function handleToggleFavorite() {
    if (favoriteBusy || !item) return
    setFavoriteBusy(true)
    setFavoriteError(null)
    try {
      const updated = await setResearchFavorite(date, researchId, !isFavorite)
      setIsFavorite(updated.isFavorite)
    } catch {
      setFavoriteError('無法更新收藏狀態，請確認本機 API 與資料庫正常後再試。')
    } finally {
      setFavoriteBusy(false)
    }
  }

  function handleExportMarkdown() {
    if (!item) return
    const markdown = buildResearchNotesMarkdown(item, {
      notes: annotations.notes,
      highlights: annotations.highlights,
      pageNotes: annotations.pageNotes,
    }, date)
    triggerFileDownload(
      new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
      `${sanitizeExportBasename(item)}-notes.md`,
    )
  }

  async function handleExportPdf() {
    if (!item || !pdfBytes) return
    setExportStatus('exporting-pdf')
    try {
      const annotatedBytes = await exportAnnotatedPdf(pdfBytes, item, {
        notes: annotations.notes,
        highlights: annotations.highlights,
        pageNotes: annotations.pageNotes,
      })
      const copy = new Uint8Array(annotatedBytes.byteLength)
      copy.set(annotatedBytes)
      triggerFileDownload(
        new Blob([copy], { type: 'application/pdf' }),
        `${sanitizeExportBasename(item)}-annotated.pdf`,
      )
      setExportStatus('idle')
    } catch {
      setExportStatus('error')
    }
  }

  const sortedPageNotes = useMemo(
    () => [...annotations.pageNotes].sort((a, b) => a.page - b.page),
    [annotations.pageNotes],
  )
  const pageNoteNumberById = useMemo(
    () => new Map(sortedPageNotes.map((note, index) => [note.id, index + 1])),
    [sortedPageNotes],
  )
  const sortedHighlights = useMemo(
    () => (
      highlightSortOrder === 'newest'
        ? [...annotations.highlights].reverse()
        : [...annotations.highlights].sort((a, b) => a.page - b.page)
    ),
    [annotations.highlights, highlightSortOrder],
  )

  if (itemStatus === 'loading') {
    return (
      <div className="wrap page reading-page async-page" role="status" aria-live="polite" aria-busy="true">
        <FileText size={28} aria-hidden="true" />
        <h1>正在載入論文閱讀器</h1>
        <p>正在讀取論文資訊、PDF 與閱讀筆記。</p>
      </div>
    )
  }

  if (itemStatus === 'not-found' || !item) {
    return (
      <div className="wrap page reading-page async-page">
        <FileText size={28} aria-hidden="true" />
        <h1>找不到這篇研究論文</h1>
        <p>請確認日期與文章編號是否正確，或回到研究列表重新選擇。</p>
        <Link className="outline-link" to="/research">
          <ArrowLeft size={16} aria-hidden="true" /> 回到 AI／NLP 研究
        </Link>
      </div>
    )
  }

  if (itemStatus === 'error') {
    return (
      <div className="wrap page reading-page async-page" role="alert">
        <FileText size={28} aria-hidden="true" />
        <h1>無法載入論文資料</h1>
        <p>目前無法連線至本機 API，請確認服務已啟動後再試。</p>
        <button type="button" className="outline-link" onClick={() => setReloadCount((c) => c + 1)}>
          <RotateCcw size={16} aria-hidden="true" /> 重試
        </button>
      </div>
    )
  }

  const pageNumbers = pdfDoc ? Array.from({ length: pdfDoc.numPages }, (_, index) => index + 1) : []
  const notesAnnotationCount = annotations.highlights.length + annotations.pageNotes.length

  function selectSideTab(nextTab: SidePanelTab, moveFocus = false) {
    setActiveSideTab(nextTab)
    if (notesPaneRef.current && typeof notesPaneRef.current.scrollTo === 'function') {
      notesPaneRef.current.scrollTo({ top: 0 })
    }
    if (moveFocus) {
      const target = nextTab === 'notes' ? notesTabRef.current : qaTabRef.current
      target?.focus()
    }
  }

  function handleSideTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      selectSideTab(activeSideTab === 'notes' ? 'qa' : 'notes', true)
    } else if (event.key === 'Home') {
      event.preventDefault()
      selectSideTab('notes', true)
    } else if (event.key === 'End') {
      event.preventDefault()
      selectSideTab('qa', true)
    }
  }

  return (
    <div className="wrap reader-page">
      <header className="reader-header">
        <div className="reader-header-top">
          <Link className="text-link" to={`/research#${encodeURIComponent(item.id)}`}>
            <ArrowLeft size={16} aria-hidden="true" /> 回到研究列表
          </Link>
          <div className="reader-header-links">
            <a className="outline-link" href={item.url} target="_blank" rel="noreferrer">
              開啟原文網頁 <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            {item.conference?.arxivUrl && (
              <a className="outline-link" href={item.conference.arxivUrl} target="_blank" rel="noreferrer">
                arXiv 原頁 <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              className="outline-link"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={15} aria-hidden="true" /> 載入本機 PDF
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              aria-label="選擇本機 PDF 檔案"
              onChange={(event) => {
                void loadLocalPdfFile(event.target.files?.[0])
                event.target.value = ''
              }}
            />
          </div>
        </div>

        <div className="reader-title-row">
          <h1>{item.title}</h1>
          <button
            type="button"
            className={`star-toggle-btn reader-title-star${isFavorite ? ' is-favorited' : ''}`}
            aria-pressed={isFavorite}
            aria-label={isFavorite ? '取消收藏這篇論文' : '加入收藏'}
            title={isFavorite ? '點擊取消收藏' : '點擊加入收藏'}
            disabled={favoriteBusy}
            onClick={() => { void handleToggleFavorite() }}
          >
            <Star size={18} aria-hidden="true" fill={isFavorite ? 'currentColor' : 'none'} />
            <span>{isFavorite ? '已收藏' : '加入收藏'}</span>
          </button>
        </div>
        <p className="original-title" lang="en">{item.originalTitle}</p>
        {favoriteError && <p className="field-error" role="alert">{favoriteError}</p>}
      </header>

      <div className="reader-toolbar" role="toolbar" aria-label="PDF 閱讀與標註工具列">
        <div className="reader-toolbar-group" role="group" aria-label="互動模式">
          <button
            type="button"
            className={`reader-tool-btn${tool === 'select' ? ' is-active' : ''}`}
            aria-pressed={tool === 'select'}
            onClick={() => {
              setTool('select')
              setPendingDraft(null)
            }}
          >
            <MousePointer size={15} aria-hidden="true" /> 瀏覽選字
          </button>
          <button
            type="button"
            className={`reader-tool-btn${tool === 'pan' ? ' is-active' : ''}`}
            aria-pressed={tool === 'pan'}
            onClick={() => {
              setTool('pan')
              setPendingDraft(null)
            }}
          >
            <Hand size={15} aria-hidden="true" /> 拖曳平移
          </button>
          <button
            type="button"
            className={`reader-tool-btn${tool === 'sentence' ? ' is-active' : ''}`}
            aria-pressed={tool === 'sentence'}
            onClick={() => {
              setTool('sentence')
              setPendingDraft(null)
            }}
          >
            <MousePointerClick size={15} aria-hidden="true" /> 單句快選
          </button>
          <button
            type="button"
            className={`reader-tool-btn${tool === 'highlight' ? ' is-active' : ''}`}
            aria-pressed={tool === 'highlight'}
            onClick={() => {
              setTool('highlight')
              setPendingDraft(null)
            }}
          >
            <Highlighter size={15} aria-hidden="true" /> 畫螢光筆
          </button>
          <button
            type="button"
            className={`reader-tool-btn${tool === 'note' ? ' is-active' : ''}`}
            aria-pressed={tool === 'note'}
            onClick={() => setTool('note')}
          >
            <MessageSquarePlus size={15} aria-hidden="true" /> 頁面註解
          </button>
        </div>

        {(tool === 'sentence' || tool === 'highlight') && (
          <div className="reader-toolbar-group reader-colors" role="group" aria-label="螢光筆顏色">
            {highlightColors.map((color) => (
              <button
                key={color}
                type="button"
                className={`reader-color-swatch reader-color-swatch--${color}${activeColor === color ? ' is-active' : ''}`}
                aria-label={colorLabels[color]}
                aria-pressed={activeColor === color}
                onClick={() => setActiveColor(color)}
              />
            ))}
          </div>
        )}

        <div className="reader-toolbar-group" role="group" aria-label="頁面縮放">
          <button
            type="button"
            className="reader-tool-btn"
            aria-label="縮小"
            disabled={scale <= 0.5}
            onClick={() => {
              setZoomMode('manual')
              setManualScale(Math.max(0.5, Number((scale - 0.25).toFixed(2))))
            }}
          >
            <ZoomOut size={15} aria-hidden="true" />
          </button>
          <span className="reader-zoom-label">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="reader-tool-btn"
            aria-label="放大"
            disabled={scale >= 2.5}
            onClick={() => {
              setZoomMode('manual')
              setManualScale(Math.min(2.5, Number((scale + 0.25).toFixed(2))))
            }}
          >
            <ZoomIn size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`reader-tool-btn${zoomMode === 'fit-width' ? ' is-active' : ''}`}
            aria-pressed={zoomMode === 'fit-width'}
            onClick={() => setZoomMode('fit-width')}
          >
            <Maximize2 size={14} aria-hidden="true" /> 符合寬度
          </button>
        </div>

        <div className="reader-toolbar-group" role="group" aria-label="論文閱讀底色">
          <button
            type="button"
            className={`reader-tool-btn${pdfAppearance === 'light' ? ' is-active' : ''}`}
            aria-pressed={pdfAppearance === 'light'}
            onClick={() => handleChangePdfAppearance('light')}
          >
            <Sun size={14} aria-hidden="true" /> 原色
          </button>
          <button
            type="button"
            className={`reader-tool-btn${pdfAppearance === 'sepia' ? ' is-active' : ''}`}
            aria-pressed={pdfAppearance === 'sepia'}
            onClick={() => handleChangePdfAppearance('sepia')}
          >
            <BookOpen size={14} aria-hidden="true" /> 護眼暖紙
          </button>
          <button
            type="button"
            className={`reader-tool-btn${pdfAppearance === 'dark' ? ' is-active' : ''}`}
            aria-pressed={pdfAppearance === 'dark'}
            onClick={() => handleChangePdfAppearance('dark')}
          >
            <Moon size={14} aria-hidden="true" /> 深色
          </button>
        </div>

        <div className="reader-toolbar-group reader-toolbar-exports">
          <button type="button" className="outline-link" onClick={handleExportMarkdown}>
            <Download size={15} aria-hidden="true" /> 匯出 Markdown
          </button>
          <button
            type="button"
            className="outline-link"
            disabled={!pdfBytes || exportStatus === 'exporting-pdf'}
            onClick={() => { void handleExportPdf() }}
          >
            <FileDown size={15} aria-hidden="true" />
            {exportStatus === 'exporting-pdf' ? '匯出 PDF 中…' : '匯出已標註 PDF'}
          </button>
        </div>
      </div>

      {exportStatus === 'error' && (
        <p className="field-error" role="alert">無法匯出已標註 PDF，請確認目前載入的 PDF 檔案未受加密損毀。</p>
      )}
      {localFileError && (
        <p className="field-error" role="alert">{localFileError}</p>
      )}

      <div className="reader-workspace">
        <section
          ref={pdfPaneRef}
          className={`reader-pdf-pane pdf-appearance--${pdfAppearance}${dragActive ? ' is-drag-active' : ''}`}
          aria-label="論文 PDF 檢視區"
          onDragOver={(event) => {
            event.preventDefault()
            setDragActive(true)
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          {pdfStatus === 'loading' && (
            <div className="reader-pdf-state" role="status" aria-live="polite">
              <FileText size={28} aria-hidden="true" />
              <p>正在透過本機安全代理載入論文 PDF…</p>
            </div>
          )}

          {pdfStatus === 'fallback' && (
            <div className="reader-pdf-fallback">
              <FileText size={32} aria-hidden="true" />
              <h2>無法自動載入論文 PDF</h2>
              <p>{describePdfFallback(pdfFallbackCode)}</p>
              <p className="reader-fallback-hint">
                你可以先開啟原文網頁手動下載 PDF，再直接拖曳檔案到這個區域閱讀與標註；右側筆記欄現在即可直接編輯與儲存。
              </p>
              <div className="reader-fallback-actions">
                <a className="primary-button" href={item.url} target="_blank" rel="noreferrer">
                  開啟原文網頁 <ArrowUpRight size={16} aria-hidden="true" />
                </a>
                <button
                  type="button"
                  className="outline-link"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={16} aria-hidden="true" /> 拖曳或選擇本機 PDF 檔
                </button>
              </div>
            </div>
          )}

          {pdfStatus === 'ready' && pdfDoc && (
            <>
              <div className="reader-pdf-meta">
                <span>
                  共 {pdfDoc.numPages} 頁・來源：{pdfSourceLabel === 'proxy' ? '本機代理快取' : '本機上傳 PDF'}
                </span>
                <span>
                  {tool === 'sentence' && '提示：單擊可選單句；按住滑鼠拖曳滑過多句，或先點起點再按住 Shift 點終點，可合併多句一起翻譯（再點一次同色可取消）'}
                  {tool === 'highlight' && '提示：拖曳選取任意頁面文字即可畫上螢光筆重點；放大時可按住滑鼠中鍵移動頁面'}
                  {tool === 'note' && '提示：點擊頁面任意位置即可放置註解標記'}
                  {tool === 'pan' && '提示：按住滑鼠左鍵拖曳即可上下左右平移論文頁面'}
                  {tool === 'select' && '提示：可自由選取複製文字；放大時可切換「拖曳平移」或按住滑鼠中鍵移動頁面'}
                </span>
              </div>
              <div
                ref={pdfViewportRef}
                className={`pdf-viewport${tool === 'pan' ? ' is-pan-mode' : ''}${isPanning ? ' is-panning' : ''}`}
                tabIndex={0}
                aria-label="PDF 頁面捲動檢視區"
                onMouseDown={handleViewportMouseDown}
              >
                <div className="pdf-pages-stack">
                  {pageNumbers.map((pageNumber) => (
                    <PdfPageView
                      key={pageNumber}
                      pdfDoc={pdfDoc}
                      pageNumber={pageNumber}
                      scale={scale}
                      tool={tool}
                      activeColor={activeColor}
                      highlights={sortedHighlights.filter((entry) => entry.page === pageNumber)}
                      pageNotes={sortedPageNotes.filter((entry) => entry.page === pageNumber)}
                      pageNoteNumberById={pageNoteNumberById}
                      activeNoteId={activeNoteId}
                      pendingDraft={pendingDraft}
                      citationOutline={activeCitationOutline?.page === pageNumber ? activeCitationOutline : null}
                      onSelectHighlight={handleAddHighlight}
                      onToggleSentenceHighlight={handleToggleSentenceHighlight}
                      onExtendSentenceHighlight={handleExtendSentenceHighlight}
                      onStartPageNote={(page, x, y) => {
                        setActiveNoteId(null)
                        setPendingDraft({ page, x, y, text: '' })
                      }}
                      onSavePendingNote={handleSavePendingNote}
                      onCancelPendingNote={() => setPendingDraft(null)}
                      onChangePendingNoteText={(text) => setPendingDraft((prev) => (prev ? { ...prev, text } : null))}
                      onSelectNotePin={setActiveNoteId}
                      onUpdatePageNote={handleUpdatePageNote}
                      onDeletePageNote={handleDeletePageNote}
                      onDeleteHighlight={handleDeleteHighlight}
                      registerPageRef={registerPageRef}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
        </section>

        <aside ref={notesPaneRef} className="reader-notes-pane" aria-label="閱讀筆記與標註面板">
          <details className="reader-paper-summary">
            <summary>論文四段重點速覽</summary>
            <dl className="article-details">
              {item.problem && <div><dt>解決問題</dt><dd>{item.problem}</dd></div>}
              {item.method && <div><dt>提出方法</dt><dd>{item.method}</dd></div>}
              <div><dt>主要發現</dt><dd>{item.finding}</dd></div>
              <div><dt>研究限制</dt><dd>{item.limitation}</dd></div>
            </dl>
          </details>

          <div className="reader-side-tabs" role="tablist" aria-label="右側面板功能分頁">
            <button
              ref={notesTabRef}
              id="reader-tab-notes"
              type="button"
              role="tab"
              className={`reader-side-tab${activeSideTab === 'notes' ? ' is-active' : ''}`}
              aria-selected={activeSideTab === 'notes'}
              aria-controls="reader-tabpanel-notes"
              tabIndex={activeSideTab === 'notes' ? 0 : -1}
              onClick={() => selectSideTab('notes')}
              onKeyDown={handleSideTabKeyDown}
            >
              <Highlighter size={14} aria-hidden="true" />
              <span>筆記與標註</span>
              {notesAnnotationCount > 0 && (
                <span className="reader-side-tab-badge">{notesAnnotationCount}</span>
              )}
            </button>
            <button
              ref={qaTabRef}
              id="reader-tab-qa"
              type="button"
              role="tab"
              className={`reader-side-tab${activeSideTab === 'qa' ? ' is-active' : ''}`}
              aria-selected={activeSideTab === 'qa'}
              aria-controls="reader-tabpanel-qa"
              tabIndex={activeSideTab === 'qa' ? 0 : -1}
              onClick={() => selectSideTab('qa')}
              onKeyDown={handleSideTabKeyDown}
            >
              <MessagesSquare size={14} aria-hidden="true" />
              <span>論文問答</span>
              {qaLoading ? (
                <Loader2 size={12} className="reader-icon-spin" aria-hidden="true" />
              ) : qaSession.messages.length > 0 ? (
                <span className="reader-side-tab-badge">{qaSession.messages.length}</span>
              ) : null}
            </button>
          </div>

          {activeSideTab === 'qa' && (
            <div
              id="reader-tabpanel-qa"
              role="tabpanel"
              aria-labelledby="reader-tab-qa"
              className="reader-side-tabpanel"
            >
              <section className="reader-qa-panel" aria-labelledby="reader-qa-heading">
            <div className="reader-panel-heading">
              <h2 id="reader-qa-heading" className="reader-qa-title">
                <MessagesSquare size={16} aria-hidden="true" /> 論文問答（PDF）
              </h2>
              <div className="reader-qa-header-actions">
                {activeCitationOutline && (
                  <button
                    type="button"
                    className="reader-sort-toggle"
                    onClick={() => setActiveCitationOutline(null)}
                  >
                    <X size={12} aria-hidden="true" /> 清除外框
                  </button>
                )}
                {(qaSession.conversationId || qaSession.messages.length > 0) && (
                  <button
                    type="button"
                    className="reader-sort-toggle"
                    disabled={qaLoading}
                    onClick={() => { void handleResetQa() }}
                  >
                    重新開始對話
                  </button>
                )}
              </div>
            </div>

            <div className="reader-qa-controls">
              <label className="reader-qa-control-label" htmlFor="research-qa-model">使用模型</label>
              <select
                id="research-qa-model"
                className="reader-qa-model-select"
                aria-label="論文問答使用模型"
                value={qaModel}
                disabled={qaLoading}
                onChange={(event) => setQaModel(event.target.value)}
              >
                <option value="">預設（{qaModels.defaultModelLabel}）</option>
                {qaModels.models.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="reader-qa-controls">
              <span className="reader-qa-control-label">推理強度（--effort）</span>
              <div className="reader-qa-effort-group" role="group" aria-label="論文問答推理強度">
                {qaEffortLevels.map((level) => (
                  <button
                    key={level}
                    type="button"
                    className={`reader-qa-effort-btn${qaEffort === level ? ' is-active' : ''}`}
                    aria-pressed={qaEffort === level}
                    disabled={qaLoading}
                    onClick={() => setQaEffort(level)}
                  >
                    {qaEffortLabels[level]}
                  </button>
                ))}
              </div>
            </div>

            {!qaSession.conversationId && (
              <label className="reader-qa-checkbox">
                <input
                  type="checkbox"
                  checked={qaSkipReferences}
                  disabled={qaLoading}
                  onChange={(event) => setQaSkipReferences(event.target.checked)}
                />
                首次載入自動略過參考文獻（省額度）
              </label>
            )}

            {qaSession.conversationId && (
              <p className="reader-qa-meta">
                已載入全文對話（{qaSession.indexedPages} 頁・{qaSession.indexedLines} 行
                {qaSession.skippedReferences ? '・已略過參考文獻' : ''}），後續追問自動續用快取。
              </p>
            )}

            <form className="reader-qa-form" onSubmit={(event) => { void handleAskQuestion(event) }}>
              <label className="sr-only" htmlFor="research-qa-input">向這篇論文提問</label>
              <textarea
                id="research-qa-input"
                rows={2}
                placeholder={
                  pdfDoc
                    ? '輸入你想問這篇論文的問題（例如：作者提出的核心架構包含哪些元件？Ctrl+Enter 送出）…'
                    : '請先載入左側論文 PDF 後即可對照原文提問…'
                }
                value={qaQuestion}
                disabled={!pdfDoc || qaLoading}
                onChange={(event) => setQaQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault()
                    void handleAskQuestion()
                  }
                }}
              />
              <button
                type="submit"
                className="primary-button pdf-small-btn reader-qa-submit"
                disabled={!pdfDoc || qaLoading || qaQuestion.trim().length === 0}
              >
                {qaLoading ? (
                  <>
                    <Loader2 size={14} className="reader-icon-spin" aria-hidden="true" /> 分析中…
                  </>
                ) : (
                  <>
                    <Send size={14} aria-hidden="true" /> 送出提問
                  </>
                )}
              </button>
            </form>

            {qaStatusText && (
              <p className="reader-speech-status" role="status" aria-live="polite">{qaStatusText}</p>
            )}
            {qaError && (
              <p className="reader-translation-error" role="alert">{qaError}</p>
            )}

            {qaSession.messages.length > 0 && (
              <ol className="reader-qa-history">
                {[...qaSession.messages].reverse().map((turn) => (
                  <li key={turn.id} className="reader-qa-turn">
                    <div className="reader-qa-question">
                      <span className="reader-qa-q-tag">問</span>
                      <p>{turn.question}</p>
                      <div className="reader-qa-turn-actions">
                        <span className="reader-qa-effort-pill">
                          {turn.model ? `${turn.model} · ${turn.effort}` : turn.effort}
                        </span>
                        <button
                          type="button"
                          className="reader-icon-delete"
                          aria-label={`刪除問答「${turn.question.slice(0, 40)}」`}
                          title="刪除這則問答"
                          disabled={qaLoading || deletingQaTurnId === turn.id}
                          onClick={() => { void handleDeleteQaTurn(turn.id) }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div className="reader-qa-answer">
                      <p>{renderAnswerWithCitations(turn.id, turn.answer, turn.citations)}</p>
                    </div>
                    {turn.citations.length > 0 && (
                      <div className="reader-qa-citations">
                        <div className="reader-translation-sublabel">原文依據（點擊跳頁並以外框標記）</div>
                        <ul>
                          {turn.citations.map((citation) => {
                            const citationKey = `${turn.id}:${citation.index}:${citation.page}:${citation.lineStart}-${citation.lineEnd}`
                            const isActive = activeCitationOutline?.citationKey === citationKey
                            return (
                              <li key={citationKey}>
                                <button
                                  type="button"
                                  className={`reader-qa-citation-btn${isActive ? ' is-active' : ''}`}
                                  aria-pressed={isActive}
                                  onClick={() => { void handleJumpToCitation(turn.id, citation) }}
                                >
                                  <span className="reader-qa-citation-loc">
                                    [{citation.index}] {formatCitationRange(citation)}
                                  </span>
                                  <span className="reader-qa-citation-quote">“{citation.quote}”</span>
                                  <span className="reader-qa-citation-exp">{citation.explanation}</span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
            </div>
          )}

          {activeSideTab === 'notes' && (
            <div
              id="reader-tabpanel-notes"
              role="tabpanel"
              aria-labelledby="reader-tab-notes"
              className="reader-side-tabpanel"
            >
              <section className="reader-notes-editor" aria-labelledby="reader-notes-heading">
            <div className="reader-panel-heading">
              <h2 id="reader-notes-heading">閱讀筆記</h2>
              <button
                type="button"
                className="primary-button pdf-small-btn"
                disabled={saveState === 'saving' || !dirty}
                onClick={() => {
                  void persistAnnotations({
                    notes: annotations.notes,
                    highlights: annotations.highlights,
                    pageNotes: annotations.pageNotes,
                  })
                }}
              >
                <Save size={14} aria-hidden="true" />
                {saveState === 'saving' ? '儲存中…' : '儲存筆記'}
              </button>
            </div>
            <label className="sr-only" htmlFor="research-reading-notes">個人閱讀筆記（支援 Markdown）</label>
            <textarea
              id="research-reading-notes"
              rows={4}
              placeholder="在此撰寫這篇論文的心得、靈感或實作想法（支援 Markdown 語法）…"
              value={annotations.notes}
              onChange={(event) => {
                const notes = event.target.value
                setAnnotations((current) => ({ ...current, notes }))
                setDirty(true)
                setSaveState('idle')
              }}
            />
            <p
              className={`reader-save-status${saveState === 'error' ? ' reader-save-status--error' : ''}`}
              role={saveState === 'error' ? 'alert' : 'status'}
              aria-live="polite"
            >
              {saveState === 'saving' && '正在儲存至本機資料庫…'}
              {saveState === 'saved' && '已儲存至本機資料庫。'}
              {saveState === 'error' && '儲存失敗，請確認本機 API 與資料庫正常。'}
              {saveState === 'idle' && dirty && '有尚未儲存的變更。'}
            </p>
          </section>

          <section
            ref={highlightsSectionRef}
            className="reader-annotation-list"
            aria-labelledby="reader-highlights-heading"
          >
            <div className="reader-panel-heading">
              <h2 id="reader-highlights-heading">螢光筆重點（{sortedHighlights.length}）</h2>
              {sortedHighlights.length > 1 && (
                <button
                  type="button"
                  className="reader-sort-toggle"
                  onClick={() => setHighlightSortOrder((order) => (order === 'newest' ? 'page' : 'newest'))}
                >
                  {highlightSortOrder === 'newest' ? '最新在前' : '依頁碼'}
                </button>
              )}
            </div>
            {sortedHighlights.length === 0 ? (
              <p className="reader-empty-hint">使用「單句快選」直接點擊英文句子，或切換至「畫螢光筆」自由拖曳選字，即可新增重點。</p>
            ) : (
              <ol>
                {sortedHighlights.map((highlight) => {
                  const isTranslating = Boolean(translatingIds[highlight.id])
                  const translationError = translationErrors[highlight.id]
                  const isSpeechLoading = speechState?.highlightId === highlight.id && speechState.status === 'loading'
                  const isSpeechPlaying = speechState?.highlightId === highlight.id && speechState.status === 'playing'
                  const speechError = speechErrors[highlight.id]
                  return (
                    <li key={highlight.id} className={`reader-annotation-card reader-annotation-card--${highlight.color}`}>
                      <div className="reader-annotation-card-top">
                        <div className="reader-annotation-card-meta">
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => scrollToPage(highlight.page)}
                          >
                            第 {highlight.page} 頁
                          </button>
                          <div className="reader-card-colors" role="group" aria-label="變更這段重點的螢光筆顏色">
                            {highlightColors.map((color) => (
                              <button
                                key={color}
                                type="button"
                                className={`reader-card-color-swatch reader-color-swatch--${color}${highlight.color === color ? ' is-active' : ''}`}
                                aria-label={`改為${colorLabels[color]}`}
                                aria-pressed={highlight.color === color}
                                title={`改為${colorLabels[color]}`}
                                onClick={() => {
                                  if (highlight.color !== color) {
                                    handleChangeHighlightColor(highlight.id, color)
                                  }
                                }}
                              />
                            ))}
                          </div>
                        </div>
                        <div className="reader-annotation-card-actions">
                          {highlight.quote.trim().length > 0 && (
                            <button
                              type="button"
                              className="reader-translate-btn"
                              disabled={isTranslating}
                              onClick={() => { void handleTranslateHighlight(highlight) }}
                            >
                              <Languages size={13} aria-hidden="true" />
                              {isTranslating ? '翻譯中…' : highlight.translation ? '重新翻譯' : '翻譯'}
                            </button>
                          )}
                          {highlight.quote.trim().length > 0 && (
                            <button
                              type="button"
                              className={`reader-icon-speech${isSpeechPlaying || isSpeechLoading ? ' is-active' : ''}`}
                              aria-label={
                                isSpeechPlaying
                                  ? `停止朗讀第 ${highlight.page} 頁英文重點`
                                  : isSpeechLoading
                                    ? `停止產生第 ${highlight.page} 頁語音`
                                    : `朗讀第 ${highlight.page} 頁英文重點`
                              }
                              aria-pressed={isSpeechPlaying || isSpeechLoading}
                              title={
                                isSpeechPlaying
                                  ? '停止朗讀'
                                  : isSpeechLoading
                                    ? 'Kokoro-82M 產生語音中…（點擊可取消）'
                                    : '以 Kokoro-82M 朗讀英文（不消耗 LLM token）'
                              }
                              onClick={() => { void handleSpeakHighlight(highlight) }}
                            >
                              {isSpeechLoading ? (
                                <Loader2 size={14} className="reader-icon-spin" aria-hidden="true" />
                              ) : isSpeechPlaying ? (
                                <Square size={12} aria-hidden="true" />
                              ) : (
                                <Volume2 size={14} aria-hidden="true" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            className="reader-icon-delete"
                            aria-label={`刪除第 ${highlight.page} 頁螢光筆重點`}
                            onClick={() => handleDeleteHighlight(highlight.id)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      {highlight.quote && <blockquote>{highlight.quote}</blockquote>}
                      {isSpeechLoading && (
                        <p className="reader-speech-status" role="status" aria-live="polite">
                          {speechState?.detail ?? 'Kokoro-82M 正在合成英文語音…'}
                        </p>
                      )}
                      {speechError && (
                        <p className="reader-translation-error" role="alert">{speechError}</p>
                      )}
                      {translationError && (
                        <p className="reader-translation-error" role="alert">{translationError}</p>
                      )}
                      {highlight.translation && (
                        <div className="reader-translation-box">
                          <div className="reader-translation-label">繁體中文意譯（依上下文）</div>
                          <p className="reader-translation-text">{highlight.translation.translatedText}</p>
                          {highlight.translation.phrases.length > 0 && (
                            <details className="reader-translation-phrases" open>
                              <summary className="reader-translation-sublabel">
                                片語與用法解析（{highlight.translation.phrases.length}）
                              </summary>
                              <ul>
                                {highlight.translation.phrases.map((phraseItem, phraseIndex) => (
                                  <li key={`${highlight.id}-phrase-${phraseIndex}`}>
                                    <strong>{phraseItem.phrase}</strong>：{phraseItem.meaning}
                                    {phraseItem.note && (
                                      <span className="reader-phrase-note">（{phraseItem.note}）</span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </div>
                      )}
                      <label className="sr-only" htmlFor={`hl-comment-${highlight.id}`}>重點附註</label>
                      <input
                        id={`hl-comment-${highlight.id}`}
                        type="text"
                        placeholder="為這段重點加上附註（完成後按儲存筆記）…"
                        value={highlight.comment}
                        onChange={(event) => handleUpdateHighlightComment(highlight.id, event.target.value)}
                      />
                    </li>
                  )
                })}
              </ol>
            )}
          </section>

          <section className="reader-annotation-list" aria-labelledby="reader-page-notes-heading">
            <h2 id="reader-page-notes-heading">頁面註解（{sortedPageNotes.length}）</h2>
            {sortedPageNotes.length === 0 ? (
              <p className="reader-empty-hint">切換到「頁面註解」模式後，點擊左側論文任意位置即可放置註解標記。</p>
            ) : (
              <ol>
                {sortedPageNotes.map((note) => {
                  const number = pageNoteNumberById.get(note.id) ?? 1
                  return (
                    <li key={note.id} className="reader-annotation-card">
                      <div className="reader-annotation-card-top">
                        <button
                          type="button"
                          className="text-link"
                          onClick={() => {
                            scrollToPage(note.page)
                            setActiveNoteId(note.id)
                          }}
                        >
                          #{number}・第 {note.page} 頁
                        </button>
                        <button
                          type="button"
                          className="reader-icon-delete"
                          aria-label={`刪除頁面註解 #${number}`}
                          onClick={() => handleDeletePageNote(note.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                      <p>{note.text}</p>
                    </li>
                  )
                })}
              </ol>
            )}
          </section>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
