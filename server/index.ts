import { createServer } from 'node:http'

import { createRequestHandler } from './app.ts'
import { createBriefingEventHub } from './briefing-events.ts'
import { readApiConfig } from './config.ts'
import { createDatabase, createPool } from './database.ts'
import { formatErrorForLog } from './logging.ts'
import { createTunnelHealthCheck } from './tunnel-health.ts'

const config = readApiConfig()
const pool = createPool(config.databaseUrl)
const database = createDatabase(pool)

function reportError(error: unknown): void {
  console.error(`[api] ${formatErrorForLog(error)}`)
}

const staticDistDir = process.env.STATIC_DIST_DIR?.trim() || undefined
const eventHub = createBriefingEventHub()

const server = createServer(createRequestHandler({
  checkTunnelHealth: createTunnelHealthCheck(),
  database,
  eventHub,
  ingestToken: config.briefingIngestToken,
  staticDistDir,
  reportError,
}))
let shuttingDown = false

server.listen(config.port, config.host, () => {
  console.log(`Daily Briefing API listening on http://${config.host}:${config.port}`)
})

server.on('error', (error) => {
  reportError(error)
  process.exitCode = 1
})

pool.on('error', reportError)

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`Received ${signal}; shutting down.`)
  eventHub.closeAll()

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  } catch (error) {
    reportError(error)
    process.exitCode = 1
  } finally {
    try {
      await pool.end()
    } catch (error) {
      reportError(error)
      process.exitCode = 1
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal)
  })
}
