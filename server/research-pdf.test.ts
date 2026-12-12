import { describe, expect, it, vi } from 'vitest'

import {
  createResearchPdfProxy,
  isAllowedPdfFetchUrl,
  resolveResearchPdfUrls,
} from './research-pdf.ts'

const samplePdfBytes = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF'))

describe('research PDF URL resolution and allowlist', () => {
  it('derives direct PDF URLs for arXiv and supported conference proceedings', () => {
    expect(resolveResearchPdfUrls({
      url: 'https://arxiv.org/abs/2612.02442v1',
    })).toEqual(['https://arxiv.org/pdf/2612.02442v1.pdf'])

    expect(resolveResearchPdfUrls({
      url: 'https://aclanthology.org/2026.acl-long.123/',
      conference: { venue: 'ACL', year: 2026, arxivUrl: 'https://arxiv.org/abs/2605.00001' },
    })).toEqual([
      'https://aclanthology.org/2026.acl-long.123.pdf',
      'https://arxiv.org/pdf/2605.00001.pdf',
    ])

    expect(resolveResearchPdfUrls({
      url: 'https://proceedings.neurips.cc/paper_files/paper/2026/hash/abc123-Abstract-Conference.html',
    })).toEqual([
      'https://proceedings.neurips.cc/paper_files/paper/2026/file/abc123-Paper-Conference.pdf',
    ])

    expect(resolveResearchPdfUrls({
      url: 'https://proceedings.mlr.press/v235/smith26a.html',
    })).toEqual(['https://proceedings.mlr.press/v235/smith26a/smith26a.pdf'])

    expect(resolveResearchPdfUrls({
      url: 'https://dl.acm.org/doi/10.1145/1234567.1234568',
    })).toEqual([])
  })

  it('allows only HTTPS URLs on trusted public academic hosts without credentials', () => {
    expect(isAllowedPdfFetchUrl('https://arxiv.org/pdf/2612.02442.pdf')).toBe(true)
    expect(isAllowedPdfFetchUrl('http://arxiv.org/pdf/2612.02442.pdf')).toBe(false)
    expect(isAllowedPdfFetchUrl('https://127.0.0.1/secret.pdf')).toBe(false)
    expect(isAllowedPdfFetchUrl('https://user:pass@arxiv.org/pdf/2612.02442.pdf')).toBe(false)
    expect(isAllowedPdfFetchUrl('https://evil.example/paper.pdf')).toBe(false)
  })
})

describe('research PDF proxy', () => {
  it('fetches, validates %PDF-, and caches a valid PDF response', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(samplePdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      }),
    )
    const proxy = createResearchPdfProxy({ fetch: fetchMock })
    const item = { url: 'https://arxiv.org/abs/2612.02442' }

    const first = await proxy(item)
    const second = await proxy(item)

    expect(first.kind).toBe('ok')
    if (first.kind === 'ok') expect(first.data.equals(Buffer.from(samplePdfBytes))).toBe(true)
    expect(second.kind).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to conference.arxivUrl when the primary publisher blocks access', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
      .mockResolvedValueOnce(new Response(samplePdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      }))
    const proxy = createResearchPdfProxy({ fetch: fetchMock })

    const result = await proxy({
      url: 'https://openreview.net/forum?id=demo123',
      conference: { venue: 'ICLR', year: 2026, arxivUrl: 'https://arxiv.org/abs/2605.00001' },
    })

    expect(result.kind).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects redirects to disallowed hosts and HTML challenge pages', async () => {
    const redirectMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
      status: 302,
      headers: { Location: 'https://127.0.0.1/internal' },
    }))
    const redirectProxy = createResearchPdfProxy({ fetch: redirectMock })
    expect(await redirectProxy({ url: 'https://arxiv.org/abs/2612.02442' })).toEqual({ kind: 'failed' })

    const htmlMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Just a moment</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    }))
    const htmlProxy = createResearchPdfProxy({ fetch: htmlMock })
    expect(await htmlProxy({ url: 'https://arxiv.org/abs/2612.02442' })).toEqual({ kind: 'blocked' })
  })

  it('returns unsupported for unknown publisher domains without making outbound requests', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const proxy = createResearchPdfProxy({ fetch: fetchMock })

    expect(await proxy({ url: 'https://example.org/paywalled-paper' })).toEqual({ kind: 'unsupported' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
