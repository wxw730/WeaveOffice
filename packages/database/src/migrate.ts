import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { readDatabaseConfig } from './config.js'
import { createMySqlDatabase, type AppDatabase } from './database.js'

const MIGRATION_LOCK_NAME = 'weaveoffice_database_migrations'
const MIGRATION_DIRECTORY = fileURLToPath(
  new URL('../migrations/mysql/', import.meta.url),
)
const STATEMENT_BREAKPOINT = '-- statement-breakpoint'

interface MigrationRow {
  checksum: string
  version: string
}

function checksum(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function splitStatements(content: string): string[] {
  return content
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter(Boolean)
}

export async function migrateDatabase(database: AppDatabase): Promise<void> {
  const connection = await database.getConnection()

  try {
    const lockRows = await connection.queryRows<{
      acquired: number | string | null
    }>(
      'select get_lock(?, 30) as acquired',
      [MIGRATION_LOCK_NAME],
    )

    if (Number(lockRows[0]?.acquired) !== 1) {
      throw new Error('Timed out waiting for the MySQL migration lock.')
    }

    await connection.execute(
      `create table if not exists database_migrations (
         version varchar(255) character set ascii collate ascii_bin primary key,
         checksum char(64) character set ascii collate ascii_bin not null,
         executed_at datetime(3) not null default current_timestamp(3)
       ) engine = InnoDB`,
    )

    const applied = new Map(
      (
        await connection.queryRows<MigrationRow>(
          'select version, checksum from database_migrations',
        )
      ).map((row) => [row.version, row.checksum]),
    )
    const files = (await readdir(MIGRATION_DIRECTORY))
      .filter((file) => /^\d+[_-].+\.sql$/u.test(file))
      .sort()

    for (const version of files) {
      const content = await readFile(
        new URL(`../migrations/mysql/${version}`, import.meta.url),
        'utf8',
      )
      const migrationChecksum = checksum(content)
      const previousChecksum = applied.get(version)

      if (previousChecksum) {
        if (previousChecksum !== migrationChecksum) {
          throw new Error(`Applied migration ${version} has been modified.`)
        }
        continue
      }

      for (const statement of splitStatements(content)) {
        await connection.execute(statement)
      }

      await connection.execute(
        'insert into database_migrations (version, checksum) values (?, ?)',
        [version, migrationChecksum],
      )
      console.log(`Applied MySQL migration ${version}.`)
    }
  } finally {
    try {
      await connection.queryRows('select release_lock(?) as released', [
        MIGRATION_LOCK_NAME,
      ])
    } finally {
      connection.release()
    }
  }
}

async function runMigrations(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())

  try {
    await migrateDatabase(database)
    console.log('Database migrations completed successfully.')
  } finally {
    await database.close()
  }
}

const entryPath = process.argv[1]

if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  void runMigrations().catch((error: unknown) => {
    console.error('Database migration failed.', error)
    process.exitCode = 1
  })
}
