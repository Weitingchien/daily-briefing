const postgresUrlPattern = /\bpostgres(?:ql)?:\/\/[^\s]+/giu
const passwordAssignmentPattern = /(\bpassword\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu
const bearerTokenPattern = /(\bBearer\s+)\S+/giu

export function formatErrorForLog(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error'

  return message
    .replace(postgresUrlPattern, '[redacted PostgreSQL URL]')
    .replace(passwordAssignmentPattern, '$1[redacted]')
    .replace(bearerTokenPattern, '$1[redacted]')
}
