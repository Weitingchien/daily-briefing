import { createReadStream, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

const mimeTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.onnx': 'application/octet-stream',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export type StaticFileHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
) => Promise<void>

function isRegularFile(filePath: string): { size: number } | null {
  try {
    const stat = statSync(filePath)
    return stat.isFile() ? { size: stat.size } : null
  } catch {
    return null
  }
}

function sendStaticText(response: ServerResponse, statusCode: number, body: string): void {
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'text/plain; charset=utf-8')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.end(body)
}

function resolveWithinRoot(resolvedRoot: string, decodedPathname: string): string | null {
  if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
    return null
  }

  const normalizedSegments = decodedPathname.split('/').filter(Boolean)
  for (const segment of normalizedSegments) {
    if (segment === '.' || segment === '..' || segment.startsWith('.')) {
      return null
    }
  }

  const candidate = path.resolve(resolvedRoot, ...normalizedSegments)
  if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null
  }
  return candidate
}

function streamFile(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
  size: number,
  cacheControl: string,
): Promise<void> {
  const ext = path.extname(filePath).toLowerCase()
  const contentType = mimeTypes[ext] ?? 'application/octet-stream'

  response.statusCode = 200
  response.setHeader('Content-Type', contentType)
  response.setHeader('Content-Length', String(size))
  response.setHeader('Cache-Control', cacheControl)
  response.setHeader('X-Content-Type-Options', 'nosniff')

  if (request.method === 'HEAD') {
    response.end()
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    const stream = createReadStream(filePath)
    stream.on('error', () => {
      if (!response.headersSent) sendStaticText(response, 500, 'Failed to read static asset.')
      else response.destroy()
      resolve()
    })
    response.on('close', resolve)
    stream.pipe(response)
  })
}

export function createStaticFileHandler(rootDir: string): StaticFileHandler {
  const resolvedRoot = path.resolve(rootDir)
  const indexHtmlPath = path.join(resolvedRoot, 'index.html')

  return async (request, response, pathname) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD')
      sendStaticText(response, 405, 'Method Not Allowed')
      return
    }

    let decodedPathname: string
    try {
      decodedPathname = decodeURIComponent(pathname)
    } catch {
      sendStaticText(response, 400, 'Malformed path')
      return
    }

    const candidate = resolveWithinRoot(resolvedRoot, decodedPathname)
    if (!candidate) {
      sendStaticText(response, 404, 'Not Found')
      return
    }

    if (decodedPathname !== '/') {
      const file = isRegularFile(candidate)
      if (file) {
        const isImmutableAsset = decodedPathname.startsWith('/assets/')
        const cacheControl = isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
        await streamFile(request, response, candidate, file.size, cacheControl)
        return
      }

      // Missing files with an explicit extension should return 404 rather than HTML.
      if (path.extname(decodedPathname) !== '') {
        sendStaticText(response, 404, 'Not Found')
        return
      }
    }

    const indexFile = isRegularFile(indexHtmlPath)
    if (!indexFile) {
      sendStaticText(response, 404, 'Frontend build not found')
      return
    }

    await streamFile(request, response, indexHtmlPath, indexFile.size, 'no-cache')
  }
}
