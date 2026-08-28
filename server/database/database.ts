import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import type { DatabaseConfig } from '../config/database-config.js'
import * as schema from './schema.js'

export interface AppDatabase {
  check(): Promise<void>
  close(): Promise<void>
  orm: NodePgDatabase<typeof schema>
  pool: Pool
}

export function createPostgresDatabase(config: DatabaseConfig): AppDatabase {
  const pool = new Pool({
    connectionString: config.connectionString,
    max: config.maxConnections,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  })

  pool.on('error', (error) => {
    console.error('Unexpected idle PostgreSQL client error.', error)
  })

  return {
    async check() {
      await pool.query('select 1')
    },
    async close() {
      await pool.end()
    },
    orm: drizzle(pool, { schema }),
    pool,
  }
}
