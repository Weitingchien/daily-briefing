export interface ApiConfig {
  briefingIngestToken: string
  databaseUrl: string
  host: string
  port: number
}

const minimumIngestTokenLength = 32

export function requireEnvironmentVariable(
  name: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const value = environment[name]?.trim()
  if (!value) throw new Error(`${name} is required.`)
  return value
}

function readPort(value: string | undefined): number {
  const port = Number(value ?? '3000')
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('API_PORT must be an integer between 1 and 65535.')
  }
  return port
}

function readHost(value: string | undefined): string {
  const host = value?.trim() || '127.0.0.1'
  if (host !== '127.0.0.1') {
    throw new Error('API_HOST must be 127.0.0.1 for the local-only API.')
  }
  return host
}

export function readApiConfig(environment: NodeJS.ProcessEnv = process.env): ApiConfig {
  const briefingIngestToken = requireEnvironmentVariable('BRIEFING_INGEST_TOKEN', environment)
  if (briefingIngestToken.length < minimumIngestTokenLength) {
    throw new Error(`BRIEFING_INGEST_TOKEN must be at least ${minimumIngestTokenLength} characters.`)
  }

  return {
    briefingIngestToken,
    databaseUrl: requireEnvironmentVariable('DATABASE_URL', environment),
    host: readHost(environment.API_HOST),
    port: readPort(environment.API_PORT),
  }
}
