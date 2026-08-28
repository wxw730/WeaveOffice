import { migrate } from 'drizzle-orm/node-postgres/migrator'

import { readDatabaseConfig } from '../config/database-config.js'
import { createPostgresDatabase } from './database.js'

async function runMigrations(): Promise<void> {
  const database = createPostgresDatabase(readDatabaseConfig())

  try {
    await migrate(database.orm, { migrationsFolder: 'drizzle' })
    console.log('Database migrations completed successfully.')
  } finally {
    await database.close()
  }
}

void runMigrations().catch((error: unknown) => {
  console.error('Database migration failed.', error)
  process.exitCode = 1
})
