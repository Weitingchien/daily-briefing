import type { ResearchItem } from '../shared/edition.ts'

const maximumPdfBytes = 30 * 1024 * 1024
const defaultTimeoutMs = 20_000
const maximumRedirects = 3
const maximumCacheEntries = 10

const allowedPdfHosts = new Set([
  'arxiv.org',
  'www.arxiv.org',
  'export.arxiv.org',
  'static.arxiv.org',
  'aclanthology.org',
  'proceedings.neurips.cc',
  'proceedings.iclr.cc',
  'proceedings.mlr.press',
  'openreview.net',
  'ojs.aaai.org',
  'cdn.aaai.org',
])

const pdfMagic = Buffer.from('%PDF-')

function parseArxivId(rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (host !== 'arxiv.org' && host !== 'www.arxiv.org' && host !== 'export.arxiv.org') {
    return null
  }
  const match = /^\/(?:abs|pdf|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?)(?:\.pdf)?\/?$/i.exec(
    url.pathname,
  )
  return match ? match[1] : null
}

function deriveConferencePdfUrl(rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase()
  if (!allowedPdfHosts.has(host)) return null

  if (url.pathname.toLowerCase().endsWith('.pdf')) {
    return `https://${host}${url.pathname}${url.search}`
  }

  if (host === 'aclanthology.org') {
    const match = /^\/([0-9A-Za-z._-]+)\/?$/.exec(url.pathname)
    if (match && !match[1].startsWith('venues') && !match[1].startsWith('volumes')) {
      return `https://aclanthology.org/${match[1]}.pdf`
    }
  }

  if (host === 'proceedings.neurips.cc' || host === 'proceedings.iclr.cc') {
    const match = /^(\/paper_files\/paper\/\d{4})\/hash\/([0-9a-f]+)-Abstract(-[A-Za-z]+)?\.html$/i.exec(
      url.pathname,
    )
    if (match) {
      return `https://${host}${match[1]}/file/${match[2]}-Paper${match[3] ?? ''}.pdf`
    }
  }

  if (host === 'proceedings.mlr.press') {
    const match = /^(\/v\d+)\/([^/]+)\.html$/i.exec(url.pathname)
    if (match) {
      return `https://proceedings.mlr.press${match[1]}/${match[2]}/${match[2]}.pdf`
    }
  }

  if (host === 'openreview.net') {
    const id = url.searchParams.get('id')
    if (id && (url.pathname === '/forum' || url.pathname === '/pdf')) {
      return `https://openreview.net/pdf?id=${encodeURIComponent(id)}`
    }
  }

  return null
}

export function resolveResearchPdfUrls(item: Pick<ResearchItem, 'url' | 'conference'>): string[] {
  const candidates: string[] = []
  const add = (candidate: string | null) => {
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate)
  }

  const primaryArxivId = parseArxivId(item.url)
  if (primaryArxivId) {
    add(`https://arxiv.org/pdf/${primaryArxivId}.pdf`)
  } else {
    add(deriveConferencePdfUrl(item.url))
  }

  if (item.conference?.arxivUrl) {
    const aliasArxivId = parseArxivId(item.conference.arxivUrl)
    if (aliasArxivId) add(`https://arxiv.org/pdf/${aliasArxivId}.pdf`)
  }

  return candidates
}

export function isAllowedPdfFetchUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  if (url.username !== '' || url.password !== '') return false
  if (url.port !== '' && url.port !== '443') return false
  return allowedPdfHosts.has(url.hostname.toLowerCase())
}

export type FetchResearchPdfResult =
  | { kind: 'ok'; data: Buffer; sourceUrl: string }
  | { kind: 'unsupported' }
  | { kind: 'blocked' }
  | { kind: 'too-large' }
  | { kind: 'failed' }

async function readPdfBuffer(response: Response): Promise<Buffer | 'too-large'> {
  const declared = response.headers.get('content-length')
  if (declared !== null) {
    const length = Number(declared)
    if (Number.isFinite(length) && length > maximumPdfBytes) {
      void response.body?.cancel().catch(() => undefined)
      return 'too-large'
    }
  }

  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer()
    if (arrayBuffer.byteLength > maximumPdfBytes) return 'too-large'
    return Buffer.from(arrayBuffer)
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let totalBytes = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    totalBytes += value.byteLength
    if (totalBytes > maximumPdfBytes) {
      void reader.cancel().catch(() => undefined)
      return 'too-large'
    }
    chunks.push(Buffer.from(value))
  }

  return Buffer.concat(chunks, totalBytes)
}

async function fetchSinglePdf(
  initialUrl: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<FetchResearchPdfResult> {
  let currentUrl = initialUrl
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    for (let hop = 0; hop <= maximumRedirects; hop += 1) {
      if (!isAllowedPdfFetchUrl(currentUrl)) return { kind: 'failed' }

      const response = await fetchImpl(currentUrl, {
        headers: {
          Accept: 'application/pdf,*/*;q=0.1',
          'User-Agent': 'DailyBriefingLocalReader/1.0',
        },
        redirect: 'manual',
        signal: controller.signal,
      })

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        void response.body?.cancel().catch(() => undefined)
        if (!location || hop === maximumRedirects) return { kind: 'failed' }
        currentUrl = new URL(location, currentUrl).toString()
        continue
      }

      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => undefined)
        return { kind: 'blocked' }
      }

      if (response.status !== 200) {
        void response.body?.cancel().catch(() => undefined)
        return { kind: 'failed' }
      }

      const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? ''
      const bytes = await readPdfBuffer(response)
      if (bytes === 'too-large') return { kind: 'too-large' }

      const hasMagic = bytes.byteLength >= pdfMagic.byteLength
        && bytes.subarray(0, pdfMagic.byteLength).equals(pdfMagic)
      if (!hasMagic || (contentType !== '' && !contentType.includes('pdf') && contentType !== 'application/octet-stream')) {
        return { kind: 'blocked' }
      }

      return { kind: 'ok', data: bytes, sourceUrl: currentUrl }
    }
    return { kind: 'failed' }
  } catch {
    return { kind: 'failed' }
  } finally {
    clearTimeout(timer)
  }
}

export function createResearchPdfProxy(options: {
  fetch?: typeof fetch
  timeoutMs?: number
} = {}) {
  const fetchImpl = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
  const cache = new Map<string, { data: Buffer; sourceUrl: string }>()

  return async function fetchResearchPdf(
    item: Pick<ResearchItem, 'url' | 'conference'>,
  ): Promise<FetchResearchPdfResult> {
    const candidates = resolveResearchPdfUrls(item)
    if (candidates.length === 0) return { kind: 'unsupported' }

    for (const candidate of candidates) {
      const cached = cache.get(candidate)
      if (cached) {
        cache.delete(candidate)
        cache.set(candidate, cached)
        return { kind: 'ok', ...cached }
      }
    }

    let lastFailure: FetchResearchPdfResult = { kind: 'failed' }
    for (const candidate of candidates) {
      const result = await fetchSinglePdf(candidate, fetchImpl, timeoutMs)
      if (result.kind === 'ok') {
        if (cache.size >= maximumCacheEntries) {
          const oldestKey = cache.keys().next().value
          if (oldestKey !== undefined) cache.delete(oldestKey)
        }
        cache.set(candidate, { data: result.data, sourceUrl: result.sourceUrl })
        return result
      }
      if (result.kind === 'too-large' || lastFailure.kind === 'failed') {
        lastFailure = result
      }
    }

    return lastFailure
  }
}
