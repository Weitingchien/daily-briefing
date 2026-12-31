import { execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { inspect } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startLocalStack, validateLocalDatabase } from './local-start.ts'

vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawn: vi.fn() }))
vi.mock('node:fs', () => ({
  existsSync: vi.fn((path: string) => path === 'node_modules/vite/bin/vite.js'),
  readFileSync: vi.fn(),
}))
vi.mock('node:net', () => ({ createServer: vi.fn() }))

const password = 'local-launcher-fixture@%#'
const localAddress = `${encodeURIComponent(password)}@127.0.0.1:5432/daily_briefing_dev`
const databaseUrl = `postgresql://daily_briefing:${localAddress}`

function makeChild(exitCode: number | null) {
  const child = Object.assign(new EventEmitter(), {
    exitCode,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn((signal: NodeJS.Signals) => {
      child.signalCode = signal
      queueMicrotask(() => child.emit('close', null, signal))
      return true
    }),
  })
  if (exitCode !== null) queueMicrotask(() => child.emit('close', exitCode, null))
  return child as unknown as ReturnType<typeof spawn>
}

describe('local launcher database target', () => {
  it.each(['postgresql', 'postgres'])('accepts the Compose database using %s', (protocol) => {
    expect(() => validateLocalDatabase(`${protocol}://daily_briefing:${localAddress}`, password))
      .not.toThrow()
  })

  it.each([
    ['different host', databaseUrl.replace('127.0.0.1', 'remote.example')],
    ['different port', databaseUrl.replace(':5432', ':5433')],
    ['different database', databaseUrl.replace('/daily_briefing_dev', '/another_database')],
    ['different user', `postgresql://another_user:${localAddress}`],
    ['non-PostgreSQL protocol', `https://daily_briefing:${localAddress}`],
    ['host override', `${databaseUrl}?host=remote.example`],
    ['fragment', `${databaseUrl}#fragment`],
    ['malformed password encoding', databaseUrl.replace(encodeURIComponent(password), '%')],
  ])('rejects a %s', (_case, candidate) => {
    expect(() => validateLocalDatabase(candidate, password)).toThrow()
  })

  it('rejects a password that differs from the Compose password', () => {
    expect(() => validateLocalDatabase(databaseUrl, 'different-fixture-password')).toThrow()
  })

  it('reports an invalid URL without including the supplied credentials', () => {
    const credentials = `daily_briefing:${encodeURIComponent(password)}`
    let error: unknown
    try {
      validateLocalDatabase(`postgresql://${credentials}@`, password)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(Error)
    expect(inspect(error)).not.toContain(credentials)
  })
})

describe('local launcher startup', () => {
  const environment = {
    BRIEFING_INGEST_TOKEN: 'fixture-token-for-local-launcher-tests',
    DATABASE_URL: databaseUrl,
    DOCKER_HOST: 'unix:///var/run/docker.sock',
    POSTGRES_PASSWORD: password,
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(existsSync).mockImplementation((filePath) => filePath === 'node_modules/vite/bin/vite.js')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.mocked(createServer).mockImplementation(() => {
      const listener = Object.assign(new EventEmitter(), {
        listen: () => queueMicrotask(() => listener.emit('listening')),
        close: (callback: () => void) => callback(),
      })
      return listener as unknown as ReturnType<typeof createServer>
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('stops before launching anything when Docker points to a remote host', async () => {
    await expect(startLocalStack({ ...environment, DOCKER_HOST: 'ssh://remote.example' }))
      .rejects.toThrow(/local Docker context/)
    expect(spawn).not.toHaveBeenCalled()
    expect(execFile).not.toHaveBeenCalled()
  })

  it('rejects a Tunnel health port that overlaps another local service', async () => {
    await expect(startLocalStack({
      ...environment,
      DAILY_BRIEFING_TUNNEL_PROFILE: 'test-profile',
      DAILY_BRIEFING_TUNNEL_HEALTH_PORT: '5173',
    })).rejects.toThrow(/DAILY_BRIEFING_TUNNEL_HEALTH_PORT must differ/)
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([
    { stage: 'PostgreSQL', exitCodes: [1] },
    { stage: 'database migrations', exitCodes: [0, 1] },
  ])('stops at $stage when it exits unsuccessfully', async ({ stage, exitCodes }) => {
    for (const exitCode of exitCodes) {
      vi.mocked(spawn).mockImplementationOnce(() => makeChild(exitCode))
    }

    await expect(startLocalStack(environment)).rejects.toThrow(`${stage} exited (1)`)
    expect(spawn).toHaveBeenCalledTimes(exitCodes.length)
    expect(spawn).toHaveBeenNthCalledWith(
      1, 'docker', expect.arrayContaining(['--host', environment.DOCKER_HOST, 'postgres']), expect.anything(),
    )
    if (exitCodes.length === 2) {
      expect(spawn).toHaveBeenNthCalledWith(
        2, process.execPath, ['server/scripts/migrate.ts'], expect.anything(),
      )
    }
  })

  it.each([
    { profile: '', description: 'without a Tunnel profile' },
    { profile: 'test-profile', description: 'with a Tunnel profile' },
  ])('starts and stops the local stack $description', async ({ profile }) => {
    const children: ReturnType<typeof spawn>[] = []
    const steps: string[] = []
    vi.mocked(spawn).mockImplementation((command, args) => {
      const entryPoint = command === process.execPath ? args?.[0] : command
      steps.push(String(entryPoint))
      const child = makeChild(children.length < 2 ? 0 : null)
      children.push(child)
      return child
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      steps.push(url)
      if (url.endsWith('/readyz')) return new Response('ready\n')
      return url.endsWith('/mcp')
        ? new Response(null, { status: 405, headers: { Allow: 'POST, OPTIONS' } })
        : Response.json({ status: 'ok', database: 'ok' })
    }))

    const previousListeners = process.listeners('SIGINT')
    vi.mocked(console.log).mockImplementation((message: string) => {
      if (!message.includes('services are ready')) return
      const stop = process.listeners('SIGINT').find((listener) => !previousListeners.includes(listener))
      expect(stop).toBeDefined()
      queueMicrotask(() => stop?.('SIGINT'))
    })

    await startLocalStack({
      ...environment,
      API_PORT: '3100',
      MCP_PORT: '8800',
      DAILY_BRIEFING_WEB_PORT: '5200',
      DAILY_BRIEFING_TUNNEL_PROFILE: profile,
      DAILY_BRIEFING_TUNNEL_CLIENT: 'test-tunnel-client',
      DAILY_BRIEFING_TUNNEL_HEALTH_PORT: profile ? '8084' : undefined,
    })

    expect(steps).toEqual([
      'docker', 'server/scripts/migrate.ts', 'server/index.ts',
      'http://127.0.0.1:3100/api/health', 'server/mcp/index.ts', 'http://127.0.0.1:8800/mcp',
      'node_modules/vite/bin/vite.js', 'http://127.0.0.1:5200/api/health',
      ...(profile ? ['test-tunnel-client', 'http://127.0.0.1:8084/readyz'] : []),
    ])
    expect(spawn).toHaveBeenNthCalledWith(5, process.execPath, expect.arrayContaining(['--port', '5200']),
      expect.objectContaining({ env: expect.objectContaining({ API_PORT: '3100' }) }))
    if (profile) {
      expect(spawn).toHaveBeenNthCalledWith(3, process.execPath, ['server/index.ts'],
        expect.objectContaining({ env: expect.objectContaining({
          DAILY_BRIEFING_TUNNEL_PROFILE: profile,
          DAILY_BRIEFING_TUNNEL_HEALTH_PORT: '8084',
        }) }))
      expect(spawn).toHaveBeenNthCalledWith(6, 'test-tunnel-client', [
        'run', '--profile', profile, '--health.listen-addr', '127.0.0.1:8084',
      ], expect.anything())
      expect(console.log).toHaveBeenCalledWith('[local] Secure MCP Tunnel is ready.')
    }
    for (const [, , options] of vi.mocked(spawn).mock.calls.slice(4)) {
      expect(options?.env).not.toHaveProperty('DATABASE_URL')
      expect(options?.env).not.toHaveProperty('POSTGRES_PASSWORD')
      expect(options?.env).not.toHaveProperty('BRIEFING_INGEST_TOKEN')
    }
    for (const child of children.slice(2)) expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    expect(process.listeners('SIGINT')).toEqual(previousListeners)
  })

  it('forwards whitelisted reader AI and TTS env vars from .env to API only with shell override precedence', async () => {
    vi.mocked(existsSync).mockImplementation((filePath) => (
      filePath === 'node_modules/vite/bin/vite.js' || filePath === '.env'
    ))
    vi.mocked(readFileSync).mockReturnValue([
      `POSTGRES_PASSWORD='${password}'`,
      `DATABASE_URL=${databaseUrl}`,
      'BRIEFING_INGEST_TOKEN=dotenv-ingest-token-fixture-0123456789',
      'DAILY_BRIEFING_TUNNEL_PROFILE=test-profile',
      'DAILY_BRIEFING_TUNNEL_CLIENT=test-tunnel-client',
      'DAILY_BRIEFING_TUNNEL_HEALTH_PORT=8085',
      'BRIEFING_TRANSLATE_BIN=/opt/agy/bin/agy',
      'BRIEFING_TRANSLATE_MODEL=dotenv-translate-model',
      'BRIEFING_TRANSLATE_EFFORT=medium',
      'BRIEFING_QA_MODEL=dotenv-qa-model',
      'BRIEFING_TTS_VOICE=bf_emma',
      'BRIEFING_TTS_DTYPE=fp32',
      'BRIEFING_TTS_MODEL=custom/Kokoro-ONNX',
      'UNRELATED_DOTENV_SECRET=must-not-leak',
    ].join('\n'))

    const children: ReturnType<typeof spawn>[] = []
    vi.mocked(spawn).mockImplementation(() => {
      const child = makeChild(children.length < 2 ? 0 : null)
      children.push(child)
      return child
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/readyz')) return new Response('ready\n')
      return url.endsWith('/mcp')
        ? new Response(null, { status: 405, headers: { Allow: 'POST, OPTIONS' } })
        : Response.json({ status: 'ok', database: 'ok' })
    }))

    const previousListeners = process.listeners('SIGINT')
    vi.mocked(console.log).mockImplementation((message: string) => {
      if (!message.includes('services are ready')) return
      const stop = process.listeners('SIGINT').find((listener) => !previousListeners.includes(listener))
      queueMicrotask(() => stop?.('SIGINT'))
    })

    await startLocalStack({
      DOCKER_HOST: 'unix:///var/run/docker.sock',
      BRIEFING_TRANSLATE_MODEL: 'shell-override-model',
    })

    const apiCall = vi.mocked(spawn).mock.calls[2]
    const mcpCall = vi.mocked(spawn).mock.calls[3]
    const viteCall = vi.mocked(spawn).mock.calls[4]
    const tunnelCall = vi.mocked(spawn).mock.calls[5]

    expect(apiCall?.[1]).toEqual(['server/index.ts'])
    expect(apiCall?.[2]?.env).toMatchObject({
      BRIEFING_TRANSLATE_BIN: '/opt/agy/bin/agy',
      BRIEFING_TRANSLATE_MODEL: 'shell-override-model',
      BRIEFING_TRANSLATE_EFFORT: 'medium',
      BRIEFING_QA_MODEL: 'dotenv-qa-model',
      BRIEFING_TTS_VOICE: 'bf_emma',
      BRIEFING_TTS_DTYPE: 'fp32',
      BRIEFING_TTS_MODEL: 'custom/Kokoro-ONNX',
    })
    expect(apiCall?.[2]?.env).not.toHaveProperty('POSTGRES_PASSWORD')
    expect(apiCall?.[2]?.env).not.toHaveProperty('UNRELATED_DOTENV_SECRET')

    for (const call of [mcpCall, viteCall, tunnelCall]) {
      expect(call?.[2]?.env).not.toHaveProperty('POSTGRES_PASSWORD')
      expect(call?.[2]?.env).not.toHaveProperty('DATABASE_URL')
      expect(call?.[2]?.env).not.toHaveProperty('UNRELATED_DOTENV_SECRET')
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_TRANSLATE_BIN')
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_TRANSLATE_EFFORT')
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_QA_MODEL')
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_TTS_VOICE')
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_TTS_DTYPE')
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_TTS_MODEL')
    }
    for (const call of [viteCall, tunnelCall]) {
      expect(call?.[2]?.env).not.toHaveProperty('BRIEFING_INGEST_TOKEN')
    }
  })
})
