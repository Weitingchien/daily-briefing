import { createBriefingApiClient } from './briefing-api-client.ts'
import { readMcpConfig } from './config.ts'
import { closeMcpHttpServer, createMcpHttpServer } from './http-server.ts'
import { formatMcpErrorForLog } from './logging.ts'

const config = readMcpConfig()
const apiClient = createBriefingApiClient({
  apiOrigin: config.apiOrigin,
  ingestToken: config.ingestToken,
  timeoutMs: config.requestTimeoutMs,
})

function reportError(error: unknown): void {
  console.error(`[mcp] ${formatMcpErrorForLog(error)}`)
}

const server = createMcpHttpServer({
  allowedOrigin: config.allowedOrigin,
  apiClient,
  reportError,
})
let shuttingDown = false

server.listen(config.port, config.host, () => {
  console.log(`Daily Briefing MCP listening on http://${config.host}:${config.port}/mcp`)
})

server.on('error', (error) => {
  reportError(error)
  process.exitCode = 1
})

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`Received ${signal}; shutting down.`)

  try {
    await closeMcpHttpServer(server)
  } catch (error) {
    reportError(error)
    process.exitCode = 1
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal)
  })
}
