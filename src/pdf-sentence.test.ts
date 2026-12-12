import { describe, expect, it } from 'vitest'

import {
  findSentenceAtPoint,
  mergeNormalizedRects,
  mergeSentenceRange,
  splitAcademicSentences,
} from './pdf-sentence'

describe('splitAcademicSentences', () => {
  it('splits a real academic abstract into exact English sentences without breaking on decimals', () => {
    const abstract = [
      'The Bitter Lesson holds that knowledge we build into AI systems helps at first and is eventually outgrown by general methods.',
      'We show that this lesson has now come to agent harnesses.',
      'It outscores the first-party harness of every model (Codex, Claude Code, and Gemini CLI) in all 11 settings, by 5.1 points on average at 49% lower cost, and runs fastest on average.',
      'As models grow stronger, the best harness is the one that decides the least.',
    ].join(' ')

    const sentences = splitAcademicSentences(abstract)
    expect(sentences.map((s) => s.text)).toEqual([
      'The Bitter Lesson holds that knowledge we build into AI systems helps at first and is eventually outgrown by general methods.',
      'We show that this lesson has now come to agent harnesses.',
      'It outscores the first-party harness of every model (Codex, Claude Code, and Gemini CLI) in all 11 settings, by 5.1 points on average at 49% lower cost, and runs fastest on average.',
      'As models grow stronger, the best harness is the one that decides the least.',
    ])
  })

  it('protects academic abbreviations, initials, URLs, emails, and inline citations', () => {
    const text = [
      'As shown by Zeng et al. in Fig. 2 (see Sec. 3.1, e.g., Eq. 4), J. Smith achieved 0.95 accuracy.[1]',
      'Code is available at https://github.com/microsoft/FreeHand or via yifyang29@outlook.com for details.',
      'Does it scale? Yes!',
    ].join(' ')

    const sentences = splitAcademicSentences(text)
    expect(sentences.map((s) => s.text)).toEqual([
      'As shown by Zeng et al. in Fig. 2 (see Sec. 3.1, e.g., Eq. 4), J. Smith achieved 0.95 accuracy.[1]',
      'Code is available at https://github.com/microsoft/FreeHand or via yifyang29@outlook.com for details.',
      'Does it scale?',
      'Yes!',
    ])
  })

  it('respects paragraph boundaries even when headings lack terminal punctuation', () => {
    const text = '1 Introduction\n\nReinforcement learning improves reasoning. It also lowers cost.'
    const sentences = splitAcademicSentences(text)
    expect(sentences.map((s) => s.text)).toEqual([
      '1 Introduction',
      'Reinforcement learning improves reasoning.',
      'It also lowers cost.',
    ])
  })
})

describe('findSentenceAtPoint', () => {
  it('matches a point inside or just next to a sentence rect', () => {
    const sentences = [
      {
        id: 's-0',
        text: 'First sentence.',
        rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.02 }],
      },
      {
        id: 's-1',
        text: 'Second sentence.',
        rects: [{ x: 0.1, y: 0.26, width: 0.65, height: 0.02 }],
      },
    ]

    expect(findSentenceAtPoint(sentences, 0.25, 0.21)?.id).toBe('s-0')
    expect(findSentenceAtPoint(sentences, 0.25, 0.223)?.id).toBe('s-0')
    expect(findSentenceAtPoint(sentences, 0.25, 0.27)?.id).toBe('s-1')
    expect(findSentenceAtPoint(sentences, 0.95, 0.95)).toBeNull()
  })
})

describe('mergeSentenceRange', () => {
  const sentences = [
    {
      id: 's-0',
      text: 'First short sentence.',
      rects: [{ x: 0.1, y: 0.2, width: 0.35, height: 0.02 }],
    },
    {
      id: 's-1',
      text: 'Second sentence follows right after.',
      rects: [
        { x: 0.455, y: 0.2, width: 0.4, height: 0.02 },
        { x: 0.1, y: 0.23, width: 0.3, height: 0.02 },
      ],
    },
    {
      id: 's-2',
      text: 'Third sentence concludes the point.',
      rects: [{ x: 0.1, y: 0.26, width: 0.6, height: 0.02 }],
    },
  ]

  it('merges forward and backward multi-sentence ranges into one highlight with merged same-line rects', () => {
    const forward = mergeSentenceRange(sentences, 's-0', 's-2')
    expect(forward).toEqual({
      id: 's-0..s-2',
      text: 'First short sentence. Second sentence follows right after. Third sentence concludes the point.',
      rects: [
        { x: 0.1, y: 0.2, width: 0.755, height: 0.02 },
        { x: 0.1, y: 0.23, width: 0.3, height: 0.02 },
        { x: 0.1, y: 0.26, width: 0.6, height: 0.02 },
      ],
    })

    const backward = mergeSentenceRange(sentences, 's-2', 's-0')
    expect(backward).toEqual(forward)
    expect(mergeSentenceRange(sentences, 's-1', 's-1')).toEqual(sentences[1])
    expect(mergeSentenceRange(sentences, 's-0', 'missing')).toBeNull()
  })

  it('caps merged highlight rects to the API maximum of 60', () => {
    const manyRects = Array.from({ length: 80 }, (_, index) => ({
      x: 0.1,
      y: Number((0.01 * index).toFixed(4)),
      width: 0.5,
      height: 0.006,
    }))
    expect(mergeNormalizedRects(manyRects)).toHaveLength(60)
  })
})
