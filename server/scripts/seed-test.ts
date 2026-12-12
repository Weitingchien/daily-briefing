import { requireEnvironmentVariable } from '../config.ts'
import { createPool } from '../database.ts'
import { formatErrorForLog } from '../logging.ts'
import { runMigrations } from '../migrations.ts'
import { seedTestData } from '../test-seed.ts'

function assertDisposableTestDatabase(connectionString: string): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Test seed is disabled when NODE_ENV=production.')
  }

  const url = new URL(connectionString)
  const databaseName = decodeURIComponent(url.pathname.slice(1))
  const loopbackHosts = new Set(['127.0.0.1', '[::1]', 'localhost'])

  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !loopbackHosts.has(url.hostname)
    || !databaseName.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL must target a loopback database whose name ends with _test.')
  }

  if (process.env.CONFIRM_TEST_DATABASE_SEED !== 'yes') {
    throw new Error('Set CONFIRM_TEST_DATABASE_SEED=yes to insert the fixed test data.')
  }
}

async function main(): Promise<void> {
  const connectionString = requireEnvironmentVariable('TEST_DATABASE_URL')
  assertDisposableTestDatabase(connectionString)

  const pool = createPool(connectionString, { queryTimeoutMillis: 60_000 })
  try {
    await runMigrations(pool)
    await seedTestData(pool)
    console.log('Inserted the fixed test seed.')
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  console.error(`Test seed failed: ${formatErrorForLog(error)}`)
  process.exitCode = 1
})
