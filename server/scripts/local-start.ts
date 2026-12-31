import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseEnv, promisify } from 'node:util'

import { readApiConfig } from '../config.ts'
import { readMcpConfig } from '../mcp/config.ts'
import { probeTunnelReadiness, readTunnelHealthPort } from '../tunnel-health.ts'

const viteEntry = 'node_modules/vite/bin/vite.js'
const execFileAsync = promisify(execFile)

const apiOptionalEnvKeys = [
  'BRIEFING_TRANSLATE_BIN',
  'BRIEFING_TRANSLATE_MODEL',
  'BRIEFING_TRANSLATE_EFFORT',
  'BRIEFING_QA_MODEL',
  'BRIEFING_TTS_VOICE',
  'BRIEFING_TTS_DTYPE',
  'BRIEFING_TTS_MODEL',
] as const

function pickDefinedEnv(
  source: Record<string, string | undefined>,
  keys: readonly string[],
): Record<string, string> {
  const selected: Record<string, string> = {}
  for (const key of keys) {
    const value = source[key]
    if (value !== undefined && value.trim() !== '') {
      selected[key] = value
    }
  }
  return selected
}

export function validateLocalDatabase(databaseUrl: string, postgresPassword: string): void {
  const url = URL.parse(databaseUrl)
  if (!url
    || !['postgres:', 'postgresql:'].includes(url.protocol)
    || url.hostname !== '127.0.0.1'
    || url.port !== '5432'
    || url.username !== 'daily_briefing'
    || url.pathname !== '/daily_briefing_dev'
    || url.href.includes('?')
    || url.href.includes('#')) {
    throw new Error('DATABASE_URL must target the Compose development database at 127.0.0.1:5432 without query parameters or a fragment.')
  }

  let password: string | undefined
  try {
    password = decodeURIComponent(url.password)
  } catch {
    // Report the setting name without including credentials.
  }
  if (!password || password !== postgresPassword) {
    throw new Error('DATABASE_URL must contain the same password as POSTGRES_PASSWORD.')
  }
}

async function requireFreePort(name: string, port: number): Promise<void> {
  const listener = createServer()
  listener.listen(port, '127.0.0.1')
  try {
    await once(listener, 'listening')
  } catch {
    throw new Error(`${name} cannot bind 127.0.0.1:${port}. Check for a service already using this port.`)
  }
  await new Promise<void>((resolve) => listener.close(() => resolve()))
}

async function isReady(url: string, signal: AbortSignal, probe: 'database' | 'mcp') {
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
    })
    if (probe === 'mcp') {
      await response.body?.cancel()
      // This MCP endpoint answers GET with 405 when its HTTP listener is ready.
      return response.status === 405 && response.headers.get('allow')?.includes('POST') === true
    }
    const body: unknown = await response.json()
    return response.ok && typeof body === 'object' && body !== null
      && 'status' in body && body.status === 'ok'
      && 'database' in body && body.database === 'ok'
  } catch {
    return false
  }
}

async function waitUntilReady(check: () => Promise<boolean>, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (await check()) return true
    await delay(250, undefined, { signal })
  }
  return false
}

async function waitForHttp(url: string, signal: AbortSignal, probe: 'database' | 'mcp' = 'database') {
  if (!await waitUntilReady(() => isReady(url, signal, probe), signal)) {
    throw new Error(`Service did not become ready at ${url}. Check the logs above.`)
  }
}

async function localDockerHost(environment: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string> {
  let host = environment.DOCKER_CONTEXT ? undefined : environment.DOCKER_HOST
  if (!host) {
    try {
      const { stdout } = await execFileAsync('docker', [
        'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
      ], { env: environment, signal, timeout: 10_000 })
      host = stdout.trim()
    } catch {
      throw new Error('Docker is unavailable. Start Docker and enable WSL integration if using WSL.')
    }
  }

  if (!host.startsWith('unix:///') && !host.startsWith('npipe:////./pipe/')) {
    throw new Error('Use a local Docker context with a Unix socket or Windows named pipe.')
  }
  return host
}

export async function startLocalStack(environment = process.env): Promise<void> {
  const settings = {
    ...(existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}),
    ...environment,
  }
  const api = readApiConfig(settings)
  const mcp = readMcpConfig(settings)
  const postgresPassword = settings.POSTGRES_PASSWORD
  if (!postgresPassword) throw new Error('POSTGRES_PASSWORD is required.')
  validateLocalDatabase(api.databaseUrl, postgresPassword)
  const webPort = Number(settings.DAILY_BRIEFING_WEB_PORT ?? 5173)
  if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65_535) {
    throw new Error('DAILY_BRIEFING_WEB_PORT must be an integer between 1 and 65535.')
  }
  if (new Set([api.port, mcp.port, webPort, 5432]).size !== 4) {
    throw new Error('API_PORT, MCP_PORT, and DAILY_BRIEFING_WEB_PORT must be distinct and differ from 5432.')
  }
  if (!existsSync(viteEntry)) throw new Error('Install project dependencies with npm ci first.')

  const profile = settings.DAILY_BRIEFING_TUNNEL_PROFILE?.trim()
  const tunnel = profile ? { profile, port: readTunnelHealthPort(settings.DAILY_BRIEFING_TUNNEL_HEALTH_PORT) } : undefined
  if (tunnel && [api.port, mcp.port, webPort, 5432].includes(tunnel.port)) {
    throw new Error('DAILY_BRIEFING_TUNNEL_HEALTH_PORT must differ from the API, MCP, web, and PostgreSQL ports.')
  }
  const defaultClient = join(homedir(), '.local', 'bin', 'tunnel-client')
  const tunnelClient = settings.DAILY_BRIEFING_TUNNEL_CLIENT?.trim()
    || (existsSync(defaultClient) ? defaultClient : 'tunnel-client')

  await requireFreePort('API', api.port)
  await requireFreePort('MCP', mcp.port)
  await requireFreePort('Web', webPort)
  if (tunnel) await requireFreePort('Secure MCP Tunnel health listener', tunnel.port)

  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  const children: ReturnType<typeof spawn>[] = []
  const exits: Promise<void>[] = []

  function launch(name: string, command: string, args: string[], env: NodeJS.ProcessEnv, service = false) {
    signal.throwIfAborted()
    console.log(`[local] Starting ${name}.`)
    const child = spawn(command, args, { env, stdio: 'inherit', windowsHide: true })
    children.push(child)
    const exited = new Promise<void>((resolve) => {
      child.once('error', () => controller.abort(new Error(`${name} could not start. Check its installation.`)))
      child.once('close', (code, exitSignal) => {
        if (service || code !== 0) {
          controller.abort(new Error(`${name} exited (${exitSignal ?? code}). Check the logs above.`))
        }
        resolve()
      })
    })
    exits.push(exited)
    return exited
  }

  const baseEnv = { ...environment }
  // Pass each credential only to the processes that use it.
  delete baseEnv.POSTGRES_PASSWORD
  delete baseEnv.BRIEFING_INGEST_TOKEN
  delete baseEnv.DATABASE_URL
  const node = process.execPath
  const apiPort = String(api.port)
  const webUrl = `http://127.0.0.1:${webPort}`

  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    const host = await localDockerHost(baseEnv, signal)
    await launch('PostgreSQL', 'docker', [
      '--host', host, 'compose', '-f', 'compose.yaml', '-p', 'daily-briefing',
      'up', '-d', '--wait', '--wait-timeout', '90', 'postgres',
    ], { ...baseEnv, DOCKER_HOST: undefined, DOCKER_CONTEXT: undefined, POSTGRES_PASSWORD: postgresPassword })
    await launch('database migrations', node, ['server/scripts/migrate.ts'], {
      ...baseEnv, DATABASE_URL: api.databaseUrl,
    })
    const apiEnv = { ...baseEnv, API_HOST: api.host, API_PORT: apiPort, BRIEFING_INGEST_TOKEN: api.briefingIngestToken }
    launch('API', node, ['server/index.ts'], {
      ...apiEnv,
      ...pickDefinedEnv(settings, apiOptionalEnvKeys),
      DATABASE_URL: api.databaseUrl,
      DAILY_BRIEFING_TUNNEL_PROFILE: profile,
      DAILY_BRIEFING_TUNNEL_HEALTH_PORT: settings.DAILY_BRIEFING_TUNNEL_HEALTH_PORT,
    }, true)
    await waitForHttp(`http://${api.host}:${api.port}/api/health`, signal)

    launch('MCP', node, ['server/mcp/index.ts'], {
      ...apiEnv,
      MCP_PORT: String(mcp.port),
      MCP_REQUEST_TIMEOUT_MS: String(mcp.requestTimeoutMs),
      MCP_ALLOWED_ORIGIN: mcp.allowedOrigin,
    }, true)
    await waitForHttp(`http://${mcp.host}:${mcp.port}/mcp`, signal, 'mcp')

    launch('web', node, [viteEntry, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
      ...baseEnv, API_PORT: apiPort,
    }, true)
    await waitForHttp(`${webUrl}/api/health`, signal)

    if (tunnel) {
      launch('Secure MCP Tunnel', tunnelClient, [
        'run', '--profile', tunnel.profile, '--health.listen-addr', `127.0.0.1:${tunnel.port}`,
      ], baseEnv, true)
      const ready = await waitUntilReady(async () => (await probeTunnelReadiness(tunnel.port, signal)) === 'ready', signal)
      if (ready) console.log('[local] Secure MCP Tunnel is ready.')
      else console.warn('[local] Secure MCP Tunnel is not ready yet. Check the service logs and /status.')
    }
    signal.throwIfAborted()
    console.log(`[local] Web and local services are ready at ${webUrl}/. Press Ctrl+C to stop.`)
    await once(signal, 'abort')
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    // PostgreSQL remains available, including when it was already running.
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    }
    await Promise.race([Promise.all(exits), delay(5_000, undefined, { ref: false })])
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.all(exits)
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
  if (signal.reason?.name !== 'AbortError') signal.throwIfAborted()
}

const isEntryPoint = import.meta.main
  ?? (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1]))

if (isEntryPoint) {
  startLocalStack().catch((error: unknown) => {
    console.error(`[local] ${error instanceof Error ? error.message : 'Startup failed.'}`)
    process.exitCode = 1
  })
}
