import { requireEnvironmentVariable } from '../config.ts'
import { createPool } from '../database.ts'
import { formatErrorForLog } from '../logging.ts'
import { runMigrations } from '../migrations.ts'

async function main(): Promise<void> {
  const pool = createPool(requireEnvironmentVariable('DATABASE_URL'), {
    queryTimeoutMillis: 60_000,
  })

  try {
    const applied = await runMigrations(pool)
    console.log(applied.length === 0
      ? 'Database is already up to date.'
      : `Applied migrations: ${applied.join(', ')}`)
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  console.error(`Migration failed: ${formatErrorForLog(error)}`)
  process.exitCode = 1
})
