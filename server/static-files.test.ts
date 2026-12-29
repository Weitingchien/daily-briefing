import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createStaticFileHandler } from './static-files.ts'

describe('createStaticFileHandler', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  function createFixtureDist(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'daily-briefing-static-'))
    tempDirs.push(dir)
    mkdirSync(path.join(dir, 'assets'), { recursive: true })
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div id="root">app</div>', 'utf8')
    writeFileSync(path.join(dir, 'assets', 'bundle.js'), 'console.log("ok")', 'utf8')
    writeFileSync(path.join(dir, '.env'), 'SECRET=should_never_serve', 'utf8')
    return dir
  }

  async function withStaticServer(
    distDir: string,
    run: (baseUrl: string) => Promise<void>,
  ): Promise<void> {
    const handler = createStaticFileHandler(distDir)
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      void handler(req, res, url.pathname)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    try {
      await run(`http://127.0.0.1:${port}`)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  it('serves built assets, SPA routes, and HEAD requests with safe headers', async () => {
    const distDir = createFixtureDist()
    await withStaticServer(distDir, async (baseUrl) => {
      const assetRes = await fetch(`${baseUrl}/assets/bundle.js`)
      expect(assetRes.status).toBe(200)
      expect(assetRes.headers.get('content-type')).toContain('text/javascript')
      expect(assetRes.headers.get('cache-control')).toContain('immutable')
      expect(assetRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await assetRes.text()).toBe('console.log("ok")')

      const spaRes = await fetch(`${baseUrl}/research/2026-12-16/paper-1/read`)
      expect(spaRes.status).toBe(200)
      expect(spaRes.headers.get('content-type')).toContain('text/html')
      expect(await spaRes.text()).toContain('<div id="root">app</div>')

      const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' })
      expect(headRes.status).toBe(200)
      expect(await headRes.text()).toBe('')
    })
  })

  it('rejects dotfiles, path traversal, missing assets, and non-GET methods', async () => {
    const distDir = createFixtureDist()
    await withStaticServer(distDir, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/.env`)).status).toBe(404)
      expect((await fetch(`${baseUrl}/%2e%2e/package.json`)).status).toBe(404)
      expect((await fetch(`${baseUrl}/assets/does-not-exist.js`)).status).toBe(404)
      expect((await fetch(`${baseUrl}/%E0%A4%A`)).status).toBe(400)
      expect((await fetch(`${baseUrl}/`, { method: 'POST' })).status).toBe(405)
    })
  })
})
