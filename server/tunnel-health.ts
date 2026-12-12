export type TunnelReadiness = 'ready' | 'not_ready' | 'unavailable'
export type TunnelHealthStatus = TunnelReadiness | 'not_configured'

const maxProbeBytes = 1024

export function readTunnelHealthPort(value?: string): number {
  const setting = value?.trim() || '8080'
  const port = Number(setting)
  if (!/^\d+$/.test(setting) || port < 1 || port > 65_535) {
    throw new Error('DAILY_BRIEFING_TUNNEL_HEALTH_PORT must be an integer between 1 and 65535.')
  }
  return port
}

async function readProbeText(response: Response): Promise<string> {
  if (!response.body) return ''
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]
  if (contentType !== 'text/plain') {
    await response.body.cancel()
    return ''
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return (text + decoder.decode()).trim()
      size += value.byteLength
      if (size > maxProbeBytes) return ''
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
}

export async function probeTunnelReadiness(port: number, signal?: AbortSignal): Promise<TunnelReadiness> {
  const timeout = AbortSignal.timeout(1_000)
  const options: RequestInit = {
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }
  const origin = `http://127.0.0.1:${port}`

  try {
    const readiness = await fetch(`${origin}/readyz`, options)
    if (readiness.status === 200) {
      const body = await readProbeText(readiness)
      return /^ready(?: \(.+\))?$/s.test(body) ? 'ready' : 'unavailable'
    }
    await readiness.body?.cancel()

    if (readiness.status === 503) {
      // A generic HTTP 503 might come from an unrelated local server.
      const liveness = await fetch(`${origin}/healthz`, options)
      const body = await readProbeText(liveness)
      if (liveness.status === 200 && body === 'live') return 'not_ready'
    }
  } catch {
    // Connection and timeout errors are reported as a status without upstream details.
  }
  return 'unavailable'
}

export function createTunnelHealthCheck(environment = process.env): () => Promise<TunnelHealthStatus> {
  const setting = environment.DAILY_BRIEFING_TUNNEL_HEALTH_PORT?.trim()
  const configured = Boolean(setting || environment.DAILY_BRIEFING_TUNNEL_PROFILE?.trim())
  try {
    const port = readTunnelHealthPort(setting)
    return async () => {
      const status = await probeTunnelReadiness(port)
      return status === 'unavailable' && !configured ? 'not_configured' : status
    }
  } catch {
    return async () => 'unavailable'
  }
}
