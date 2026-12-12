import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Pool, QueryResultRow } from 'pg'

const migrationsDirectory = fileURLToPath(new URL('../database/migrations/', import.meta.url))
const migrationFilePattern = /^(\d{3,})_([a-z0-9_]+)\.sql$/
const migrationLockId = 2_026_112_700

interface Migration {
  checksum: string
  name: string
  numericVersion: bigint
  sql: string
  version: string
}

interface AppliedMigrationRow extends QueryResultRow {
  checksum: string
  name: string
  version: string
}

function compareMigrationVersions(left: Migration, right: Migration): number {
  if (left.numericVersion < right.numericVersion) return -1
  if (left.numericVersion > right.numericVersion) return 1
  return 0
}

async function readMigrations(directory: string): Promise<Migration[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const migrations: Migration[] = []
  const versions = new Set<string>()

  for (const entry of entries) {
    if (!entry.isFile()) continue

    const match = migrationFilePattern.exec(entry.name)
    if (!match) throw new Error(`Invalid migration filename: ${entry.name}`)

    const version = match[1]
    const numericVersion = BigInt(version)
    const versionKey = numericVersion.toString()
    if (versions.has(versionKey)) throw new Error(`Duplicate migration version: ${version}`)
    versions.add(versionKey)

    const sql = await readFile(join(directory, entry.name), 'utf8')
    migrations.push({
      checksum: createHash('sha256').update(sql.replace(/\r\n?/g, '\n')).digest('hex'),
      name: entry.name,
      numericVersion,
      sql,
      version,
    })
  }

  if (migrations.length === 0) throw new Error(`No migrations found in ${directory}`)
  return migrations.sort(compareMigrationVersions)
}

export async function runMigrations(
  pool: Pool,
  directory: string = migrationsDirectory,
): Promise<string[]> {
  const migrations = await readMigrations(directory)
  const client = await pool.connect()
  const appliedNames: string[] = []

  try {
    await client.query('SELECT pg_advisory_lock($1)', [migrationLockId])
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        name text NOT NULL UNIQUE,
        checksum char(64) NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT current_timestamp
      )
    `)

    const result = await client.query<AppliedMigrationRow>(
      'SELECT version, name, checksum FROM schema_migrations',
    )
    const applied = new Map(result.rows.map((row) => [row.version, row]))
    const availableVersions = new Set(migrations.map((migration) => migration.version))

    for (const migration of result.rows) {
      if (!availableVersions.has(migration.version)) {
        throw new Error(`Applied migration ${migration.version} has no matching file.`)
      }
    }

    for (const migration of migrations) {
      const existing = applied.get(migration.version)
      if (existing) {
        if (existing.name !== migration.name || existing.checksum !== migration.checksum) {
          throw new Error(`Applied migration ${migration.version} no longer matches its file.`)
        }
        continue
      }

      await client.query('BEGIN')
      try {
        await client.query(migration.sql)
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum],
        )
        await client.query('COMMIT')
        appliedNames.push(migration.name)
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [migrationLockId]).catch(() => undefined)
    client.release()
  }

  return appliedNames
}
