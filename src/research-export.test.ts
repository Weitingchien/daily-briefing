import { PDFArray, PDFDocument, PDFName } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { editions } from './briefings'
import { buildResearchNotesMarkdown, exportAnnotatedPdf } from './research-export'

const sampleItem = {
  ...editions[0].research[0],
  problem: '主流框架預設過多流程限制模型發揮。',
  method: '僅提供 shell、記憶與計量器讓模型自主規劃。',
}

const sampleAnnotations = {
  notes: '這篇的核心設計值得套用在自己的代理框架。',
  highlights: [
    {
      id: 'hl-2',
      page: 2,
      color: 'green' as const,
      quote: 'As models grow stronger, the best harness decides the least.',
      comment: '呼應 Bitter Lesson',
      rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.04 }],
      translation: {
        targetLanguage: 'zh-TW',
        translatedText: '隨著模型愈來愈強，最理想的框架反而介入得最少。',
        phrases: [
          {
            phrase: 'grow stronger',
            meaning: '能力持續增強',
            note: '指基礎模型隨世代演進而提升推理能力。',
          },
        ],
        translatedAt: '2026-12-08T10:00:00.000Z',
      },
    },
    {
      id: 'hl-1',
      page: 1,
      color: 'yellow' as const,
      quote: 'Freehand outscores first-party harnesses.',
      comment: '',
      rects: [{ x: 0.15, y: 0.3, width: 0.4, height: 0.03 }],
    },
  ],
  pageNotes: [
    {
      id: 'note-1',
      page: 1,
      x: 0.7,
      y: 0.4,
      text: '確認第 3 節的成本比較表。',
    },
  ],
}

describe('research export utilities', () => {
  it('builds structured Traditional Chinese Markdown sorted by page number', () => {
    const markdown = buildResearchNotesMarkdown(sampleItem, sampleAnnotations, '2026-12-07')

    expect(markdown).toContain(`# ${sampleItem.title}`)
    expect(markdown).toContain(`- **解決問題**：${sampleItem.problem}`)
    expect(markdown).toContain(`- **提出方法**：${sampleItem.method}`)
    expect(markdown).toContain('## 個人閱讀筆記')
    expect(markdown).toContain('這篇的核心設計值得套用在自己的代理框架。')
    expect(markdown).toContain('## 螢光筆重點')
    expect(markdown.indexOf('第 1 頁')).toBeLessThan(markdown.indexOf('第 2 頁'))
    expect(markdown).toContain('**繁體中文意譯**：隨著模型愈來愈強，最理想的框架反而介入得最少。')
    expect(markdown).toContain('片語與用法解析：')
    expect(markdown).toContain('**grow stronger**：能力持續增強（指基礎模型隨世代演進而提升推理能力。）')
    expect(markdown).toContain('附註：呼應 Bitter Lesson')
    expect(markdown).toContain('## 頁面註解')
    expect(markdown).toContain('#1（第 1 頁）**：確認第 3 節的成本比較表。')
  })

  it('embeds highlight rectangles and Unicode popup annotations into an exported PDF', async () => {
    const baseDoc = await PDFDocument.create()
    baseDoc.addPage([595, 842])
    baseDoc.addPage([595, 842])
    const baseBytes = await baseDoc.save()

    const exportedBytes = await exportAnnotatedPdf(baseBytes, sampleItem, sampleAnnotations)
    expect(Buffer.from(exportedBytes.slice(0, 5)).toString('ascii')).toBe('%PDF-')

    const reloaded = await PDFDocument.load(exportedBytes)
    expect(reloaded.getPageCount()).toBeGreaterThanOrEqual(2)
    const firstPageAnnots = reloaded.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    expect(firstPageAnnots?.size()).toBe(2)
    const secondPageAnnots = reloaded.getPage(1).node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    expect(secondPageAnnots?.size()).toBe(1)
  })
})
