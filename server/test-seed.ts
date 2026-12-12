import { readFile } from 'node:fs/promises'

import type { Pool } from 'pg'

const testSeedUrl = new URL('../database/seeds/test.sql', import.meta.url)

export async function seedTestData(pool: Pool): Promise<void> {
  const sql = await readFile(testSeedUrl, 'utf8')
  await pool.query(sql)
}
