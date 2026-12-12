import { describe, expect, it } from 'vitest'

import {
  buildFormattedLineIndex,
  extractLinesFromPageItems,
  resolveCitationOutlineRects,
} from './pdf-line-index'

describe('pdf-line-index', () => {
  it('groups PDF text items into numbered lines, skips vertical stamps, and separates two columns', () => {
    const items = [
      // Vertical arXiv stamp on left margin (rotated 90deg: a=0, b=10)
      { str: 'arXiv:2612.02442v1', transform: [0, 10, -10, 0, 20, 400], width: 10, height: 120 },
      // Line 1 split into two horizontal runs
      { str: 'Agents built on', transform: [10, 0, 0, 10, 72, 740], width: 80, height: 10 },
      { str: 'large language models.', transform: [10, 0, 0, 10, 156, 740], width: 110, height: 10 },
      // Line 2 below line 1
      { str: 'Freehand cuts cost by 49%.', transform: [10, 0, 0, 10, 72, 724], width: 150, height: 10 },
      // Right column at same y as line 2 (far to the right -> separate line)
      { str: 'Right column text.', transform: [10, 0, 0, 10, 360, 724], width: 100, height: 10 },
    ]

    const lines = extractLinesFromPageItems(1, items, 595, 842)
    expect(lines.map((line) => `${line.line}: ${line.text}`)).toEqual([
      '1: Agents built on large language models.',
      '2: Freehand cuts cost by 49%.',
      '3: Right column text.',
    ])
  })

  it('skips trailing References by default and merges contiguous cited lines into one outline box', () => {
    const linesByPage = new Map([
      [1, [
        { page: 1, line: 1, text: 'Introduction line one.', rect: { x: 0.12, y: 0.15, width: 0.72, height: 0.018 } },
        { page: 1, line: 2, text: 'Introduction line two.', rect: { x: 0.12, y: 0.175, width: 0.68, height: 0.018 } },
      ]],
      [2, [
        { page: 2, line: 1, text: 'Conclusion line.', rect: { x: 0.12, y: 0.12, width: 0.5, height: 0.018 } },
        { page: 2, line: 2, text: 'References', rect: { x: 0.12, y: 0.2, width: 0.2, height: 0.02 } },
        { page: 2, line: 3, text: '[1] Sutton 2019.', rect: { x: 0.12, y: 0.23, width: 0.4, height: 0.018 } },
      ]],
    ])

    const index = buildFormattedLineIndex(linesByPage, { skipReferences: true })
    expect(index.skippedReferences).toBe(true)
    expect(index.indexedPages).toBe(2)
    expect(index.indexedLines).toBe(3)
    expect(index.documentText).toContain('[P1-L1] Introduction line one.')
    expect(index.documentText).toContain('[P2-L1] Conclusion line.')
    expect(index.documentText).not.toContain('Sutton 2019')

    const boxes = resolveCitationOutlineRects(index, { page: 1, lineStart: 1, lineEnd: 2 })
    expect(boxes).toHaveLength(1)
    expect(boxes[0]).toEqual({
      x: 0.12,
      y: 0.15,
      width: 0.72,
      height: 0.043,
    })
  })
})
