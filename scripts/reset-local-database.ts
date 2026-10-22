import { readFile } from 'node:fs/promises'

import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'

const TABLES = [
  'document_versions', 'uploaded_files', 'yjs_document_updates',
  'yjs_document_snapshots', 'document_shares', 'document_members',
  'sessions', 'documents', 'sys_user', 'database_migrations',
] as const

async function reset(): Promise<void> {
  const config = readDatabaseConfig()
  const args = process.argv.slice(2)
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(config.host) ||
      args.length !== 3 || args[0] !== '--database' || args[1] !== config.database ||
      args[2] !== '--confirm-clear-local-data') {
    throw new Error('Local reset requires a loopback DATABASE_URL and --database <exact-name> --confirm-clear-local-data. Stop API/Collaboration first.')
  }
  // Preflight the schema before destructive DDL, not after dropping the tables.
  const schema = await readFile(new URL('../deploy/kubernetes/mysql/weaveoffice-schema-v0010.sql', import.meta.url), 'utf8')
  const statements = schema.replace(/^--.*$/gmu, '').split(';').map(value => value.trim()).filter(Boolean)
  const schemaTables = [...schema.matchAll(/^CREATE TABLE (\w+) /gmu)].map(match => match[1])
  if (schemaTables.length !== TABLES.length || TABLES.some(table => !schemaTables.includes(table)) || /FOREIGN KEY/iu.test(schema)) {
    throw new Error('Refusing reset: unexpected initialization schema.')
  }
  const database = createMySqlDatabase(config)
  try {
    const tables = await database.queryRows<{ name: string }>(
      'select table_name as name from information_schema.tables where table_schema = database()',
    )
    if (tables.some(row => !TABLES.some(table => table === row.name))) {
      throw new Error('Refusing reset: this database contains non-project tables.')
    }
    console.log(`Clearing local database ${config.host}:${config.port}/${config.database}; object storage is untouched.`)
    // Explicit allowlist and dependency order: no DROP DATABASE or FK disabling.
    for (const table of TABLES) await database.execute(`drop table if exists ${table}`)
    for (const statement of statements) {
      await database.execute(statement)
    }
    console.log('Local database initialized: v0010, no foreign keys. Previous local records are not recoverable without a backup.')
  } finally {
    await database.close()
  }
}

void reset().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
