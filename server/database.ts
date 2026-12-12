import pg from 'pg'
import type { Pool as PoolType, PoolClient } from 'pg'

const { Pool } = pg

const defaultConnectionTimeoutMillis = 5_000
const defaultQueryTimeoutMillis = 10_000

export interface PoolOptions {
  queryTimeoutMillis?: number
}

export interface DatabaseResult<Row> {
  rows: Row[]
}

export interface Database {
  query<Row extends Record<string, unknown>>(
    statement: string,
    values?: readonly unknown[],
  ): Promise<DatabaseResult<Row>>
  transaction<Result>(callback: (database: Database) => Promise<Result>): Promise<Result>
}

export function createPool(
  connectionString: string,
  options: PoolOptions = {},
): PoolType {
  const queryTimeoutMillis = options.queryTimeoutMillis ?? defaultQueryTimeoutMillis

  return new Pool({
    application_name: 'daily-briefing-api',
    connectionString,
    connectionTimeoutMillis: defaultConnectionTimeoutMillis,
    max: 10,
    query_timeout: queryTimeoutMillis,
    statement_timeout: queryTimeoutMillis,
  })
}

function createClientDatabase(client: PoolClient): Database {
  const database: Database = {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      values?: readonly unknown[],
    ): Promise<DatabaseResult<Row>> {
      const result = values
        ? await client.query(statement, [...values])
        : await client.query(statement)

      return { rows: result.rows as Row[] }
    },
    async transaction<Result>(callback: (transaction: Database) => Promise<Result>) {
      return callback(database)
    },
  }

  return database
}

export function createDatabase(pool: PoolType): Database {
  return {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      values?: readonly unknown[],
    ): Promise<DatabaseResult<Row>> {
      const result = values
        ? await pool.query(statement, [...values])
        : await pool.query(statement)

      return { rows: result.rows as Row[] }
    },
    async transaction<Result>(callback: (database: Database) => Promise<Result>): Promise<Result> {
      const client = await pool.connect()

      try {
        await client.query('BEGIN')
        const result = await callback(createClientDatabase(client))
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally {
        client.release()
      }
    },
  }
}
