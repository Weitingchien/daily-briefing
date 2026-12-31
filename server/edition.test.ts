import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { InvalidEditionError, parseEditionInput } from './edition.ts'
import type { ResearchItem } from './edition.ts'
import { resolveResearchPdfUrls } from './research-pdf.ts'
import { parseStoredEdition } from '../shared/edition.ts'

async function readExample(): Promise<Record<string, unknown>> {
  const contents = await readFile(
    new URL('../docs/examples/briefing-ingest.json', import.meta.url),
    'utf8',
  )
  return JSON.parse(contents) as Record<string, unknown>
}

describe('conference research metadata', () => {
  it('keeps the venue and optional arXiv version on the published research item', async () => {
    const input = parseEditionInput(await readExample())
    const item: ResearchItem = {
      ...input.research[0],
      category: '會議論文',
      url: 'https://aclanthology.org/2026.acl-long.123/',
      conference: { venue: 'ACL', year: 2026, arxivUrl: 'https://arxiv.org/abs/2605.00001v2' },
    }

    expect(parseEditionInput({ ...input, research: [item] }).research).toEqual([item])
  })

  it('accepts a paper from the official ICLR proceedings', async () => {
    const input = parseEditionInput(await readExample())
    const item: ResearchItem = {
      ...input.research[0],
      category: '會議論文',
      conference: { venue: 'ICLR', year: 2026 },
      url: 'https://proceedings.iclr.cc/paper_files/paper/2026/hash/example-Abstract-Conference.html',
    }

    expect(parseEditionInput({ ...input, research: [item] }).research).toEqual([item])
  })

  it.each([
    { category: '預印本' },
    { url: 'https://example.com/paper' },
    { url: 'https://aclanthology.org@example.com/2026.acl-long.123' },
    { conference: { venue: 'ICLR', year: 2026 }, url: 'https://proceedings.iclr.cc.example.org/paper' },
    { conference: { venue: 'UNKNOWN', year: 2026 } },
    { conference: { venue: 'ACL', year: 2026.5 } },
    { conference: { venue: 'ACL', year: 2026, track: 'invented' } },
    { conference: { venue: 'ACL', year: 2026, arxivUrl: 'https://arxiv.org/list/cs.CL/recent' } },
  ])('rejects invalid conference metadata %o', async (override) => {
    const input = parseEditionInput(await readExample())
    const item = {
      ...input.research[0],
      category: '會議論文',
      url: 'https://aclanthology.org/2026.acl-long.123/',
      conference: { venue: 'ACL', year: 2026 },
      ...override,
    }

    expect(() => parseEditionInput({ ...input, research: [item] })).toThrow(InvalidEditionError)
  })
})

describe('briefing ingestion example', () => {
  it('matches the strict Edition input contract', async () => {
    const input = await readExample()

    expect(parseEditionInput(input)).toEqual(input)
  })

  it('includes at least one research paper that resolves to an allowlisted public PDF URL', async () => {
    const edition = parseEditionInput(await readExample())
    const resolvedUrls = edition.research.flatMap((item) => resolveResearchPdfUrls(item))

    expect(resolvedUrls).toContain('https://arxiv.org/pdf/2501.12948.pdf')
  })

  it.each([1, 2, 3])('accepts %i highlight(s)', async (count) => {
    const input = await readExample()
    input.highlights = (input.highlights as unknown[]).slice(0, count)

    expect(parseEditionInput(input).highlights).toHaveLength(count)
  })

  it('reads an edited edition after its highlighted articles have been removed', async () => {
    const input = { ...await readExample(), highlights: [] }
    expect(parseStoredEdition(input)).toEqual(input)
    const emptyEdition = { ...input, news: [], research: [] }
    expect(parseStoredEdition(emptyEdition)).toEqual(emptyEdition)
  })

  it('keeps problem and method optional for older editions while rejecting blank values', async () => {
    const input = parseEditionInput(await readExample())
    const { problem: _problem, method: _method, ...legacyItem } = input.research[0]
    void _problem
    void _method
    expect(parseEditionInput({ ...input, research: [legacyItem] }).research).toEqual([legacyItem])

    for (const override of [{ problem: '   ' }, { method: '' }, { problem: 123 }]) {
      expect(() => parseEditionInput({
        ...input,
        research: [{ ...input.research[0], ...override }],
      })).toThrow(InvalidEditionError)
    }
  })

  it.each([0, 4])('rejects %i highlights', async (count) => {
    const input = await readExample()
    const highlights = input.highlights as unknown[]
    input.highlights = count === 0 ? [] : [...highlights, highlights[0]]

    expect(() => parseEditionInput(input)).toThrow(InvalidEditionError)
  })
})
