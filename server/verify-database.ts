import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { createApiServer } from './api/index.js'
import { readDatabaseConfig } from './config/database-config.js'
import { createPostgresDatabase } from './database/index.js'

const EXPECTED_TABLES = [
  'document_members',
  'documents',
  'sessions',
  'users',
  'yjs_document_snapshots',
  'yjs_document_updates',
]

async function verify(): Promise<void> {
  const database = createPostgresDatabase(readDatabaseConfig())

  try {
    await database.check()
    const tableResult = await database.pool.query<{ table_name: string }>(
      `select table_name
       from information_schema.tables
       where table_schema = 'public'
         and table_name = any($1::text[])
       order by table_name`,
      [EXPECTED_TABLES],
    )
    assert.deepEqual(
      tableResult.rows.map((row) => row.table_name),
      EXPECTED_TABLES,
    )

    const migrationTableResult = await database.pool.query<{
      migration_table: string | null
    }>(`select to_regclass('drizzle.__drizzle_migrations') as migration_table`)
    assert.equal(
      migrationTableResult.rows[0]?.migration_table,
      'drizzle.__drizzle_migrations',
    )

    const client = await database.pool.connect()
    const verificationEmail = `database-verification-${randomUUID()}@example.test`

    try {
      await client.query('begin')
      const userResult = await client.query<{ id: string }>(
        `insert into users (email, display_name, password_hash)
         values ($1, $2, $3)
         returning id`,
        [verificationEmail, 'Database Verification', 'not-a-real-password-hash'],
      )
      const userId = userResult.rows[0]?.id
      assert.ok(userId)

      await client.query(
        `insert into sessions (user_id, token_hash, expires_at)
         values ($1, $2, now() + interval '1 hour')`,
        [userId, 'a'.repeat(64)],
      )

      const documentResult = await client.query<{ id: string }>(
        `insert into documents (owner_id, collaboration_key, title)
         values ($1, $2, $3)
         returning id`,
        [
          userId,
          `database-verification-${randomUUID()}`,
          'Database Verification Document',
        ],
      )
      const documentId = documentResult.rows[0]?.id
      assert.ok(documentId)

      await client.query(
        `insert into document_members (document_id, user_id, role)
         values ($1, $2, 'owner')`,
        [documentId, userId],
      )
      await client.query(
        `insert into yjs_document_snapshots
           (document_id, sequence, snapshot, state_vector)
         values ($1, 1, $2, $3)`,
        [documentId, Buffer.from([1, 2, 3]), Buffer.from([4, 5])],
      )
      await client.query(
        `insert into yjs_document_updates (document_id, sequence, update)
         values ($1, 2, $2)`,
        [documentId, Buffer.from([6, 7, 8])],
      )

      const binaryResult = await client.query<{
        snapshot_size: number
        update_size: number
      }>(
        `select octet_length(s.snapshot)::integer as snapshot_size,
                octet_length(u.update)::integer as update_size
         from yjs_document_snapshots s
         join yjs_document_updates u on u.document_id = s.document_id
         where s.document_id = $1`,
        [documentId],
      )
      assert.deepEqual(binaryResult.rows[0], {
        snapshot_size: 3,
        update_size: 3,
      })
    } finally {
      await client.query('rollback')
      client.release()
    }

    const apiServer = createApiServer({
      database: {
        check: () => database.check(),
        async close() {},
      },
    })

    try {
      const readinessResponse = await apiServer.inject({
        method: 'GET',
        url: '/ready',
      })
      assert.equal(readinessResponse.statusCode, 200)
      assert.deepEqual(readinessResponse.json(), {
        status: 'ready',
        service: 'weave-office-api',
        dependencies: { database: 'connected' },
      })
    } finally {
      await apiServer.close()
    }

    console.log(
      'Database verification passed: connection, migrations, core tables, relationships, enums, Yjs binary storage, and API readiness.',
    )
  } finally {
    await database.close()
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
