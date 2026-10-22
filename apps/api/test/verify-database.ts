import assert from 'node:assert/strict'
import { createTransactionalTestDatabase } from '../../../scripts/test-database-fixtures.js'
import { randomUUID } from 'node:crypto'

import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createMySqlUploadedFileMetadataService } from '@weaveoffice/files'

import { createApiServer } from '../src/routes/index.js'

const EXPECTED_TABLES = [
  'document_members',
  'document_shares',
  'document_versions',
  'documents',
  'sessions',
  'sys_user',
  'uploaded_files',
  'yjs_document_snapshots',
  'yjs_document_updates',
]

async function verify(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())

  try {
    await database.check()
    const tablePlaceholders = EXPECTED_TABLES.map(() => '?').join(', ')
    const tableRows = await database.queryRows<{ name: string }>(
      `select table_name as name
       from information_schema.tables
       where table_schema = database()
         and table_name in (${tablePlaceholders})
       order by table_name`,
      EXPECTED_TABLES,
    )
    assert.deepEqual(
      tableRows.map((row) => row.name),
      EXPECTED_TABLES,
    )

    const migrationRows = await database.queryRows<{ count: number }>(
      `select count(*) as count
       from information_schema.tables
       where table_schema = database()
         and table_name = 'database_migrations'`,
    )
    assert.equal(Number(migrationRows[0]?.count), 1)

    const foreignKeys = await database.queryRows<{ count: number }>(
      `select count(*) as count from information_schema.referential_constraints
       where constraint_schema = database()`,
    )
    assert.equal(Number(foreignKeys[0]?.count), 0, 'Current schema must have no foreign keys.')

    const revisionColumnRows = await database.queryRows<{
      columnName: string
      tableName: string
    }>(
      `select table_name as tableName, column_name as columnName
       from information_schema.columns
       where table_schema = database()
         and table_name in ('yjs_document_snapshots', 'yjs_document_updates')
         and column_name in ('revision_no', 'sequence')
      order by table_name, column_name`,
    )
    assert.deepEqual(revisionColumnRows, [
      {
        columnName: 'revision_no',
        tableName: 'yjs_document_snapshots',
      },
      {
        columnName: 'revision_no',
        tableName: 'yjs_document_updates',
      },
    ])

    const connection = await database.getConnection()
    const userId = randomUUID()
    const documentId = randomUUID()
    try {
      await connection.beginTransaction()
      await connection.execute(
        `insert into sys_user (user_name, real_name, password_hash)
         values (?, ?, ?)`,
        [
          userId,
          'Database Verification',
          'not-a-real-password-hash',
        ],
      )
      await connection.execute(
        `insert into sessions (id, user_id, token_hash, expires_at)
         values (?, ?, ?, utc_timestamp(3) + interval 1 hour)`,
        [randomUUID(), userId, 'a'.repeat(64)],
      )
      await connection.execute(
        `insert into documents (id, owner_id, collaboration_key, title)
         values (?, ?, ?, ?)`,
        [
          documentId,
          userId,
          `database-verification-${randomUUID()}`,
          'Database Verification Document',
        ],
      )
      await connection.execute(
        `insert into document_members (document_id, user_id, role)
         values (?, ?, 'owner')`,
        [documentId, userId],
      )
      const transactionalDatabase = createTransactionalTestDatabase(database, connection)
      const files = createMySqlUploadedFileMetadataService(
        transactionalDatabase,
      )
      const reservedFile = await files.reserve({
        bucket: 'weaveoffice',
        byteSize: 3,
        contentType: 'application/octet-stream',
        documentId,
        objectKey: `verification/${randomUUID()}/sample.bin`,
        originalName: 'sample.bin',
        ownerId: userId,
        purpose: 'attachment',
        sha256: 'b'.repeat(64),
      })
      assert.equal(reservedFile.status, 'pending')
      assert.equal(reservedFile.documentId, documentId)
      const readyFile = await files.markReady(reservedFile.id, 'test-etag')
      assert.equal(readyFile.status, 'ready')
      assert.equal(readyFile.etag, 'test-etag')
      await files.markDeleted(reservedFile.id)
      assert.equal((await files.findById(reservedFile.id))?.status, 'deleted')
      await connection.execute(
        `insert into yjs_document_snapshots
           (document_id, revision_no, object_key, byte_size, sha256)
         values (?, 1, ?, 3, ?)`,
        [
          documentId,
          `verification/${randomUUID()}/snapshot.yjs`,
          'c'.repeat(64),
        ],
      )
      await connection.execute(
        `insert into yjs_document_updates (document_id, revision_no, \`update\`)
         values (?, 2, ?)`,
        [documentId, Buffer.from([6, 7, 8])],
      )

      const binaryRows = await connection.queryRows<{
        snapshot_size: number | string
        update_size: number | string
      }>(
        `select s.byte_size as snapshot_size,
                octet_length(u.\`update\`) as update_size
         from yjs_document_snapshots s
         join yjs_document_updates u on u.document_id = s.document_id
         where s.document_id = ?`,
        [documentId],
      )
      assert.deepEqual(
        {
          snapshot_size: Number(binaryRows[0]?.snapshot_size),
          update_size: Number(binaryRows[0]?.update_size),
        },
        {
          snapshot_size: 3,
          update_size: 3,
        },
      )

      const removedSnapshotColumnRows = await connection.queryRows<{
        count: number
      }>(
        `select count(*) as count
         from information_schema.columns
         where table_schema = database()
           and table_name = 'yjs_document_snapshots'
           and column_name in ('snapshot', 'state_vector')`,
      )
      assert.equal(Number(removedSnapshotColumnRows[0]?.count), 0)
    } finally {
      await connection.rollback()
      connection.release()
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
        dependencies: {
          database: 'connected',
          objectStorage: 'not_configured',
        },
      })
    } finally {
      await apiServer.close()
    }

    console.log(
      'MySQL verification passed: connectivity, migrations, object-backed Yjs snapshot metadata, binary Yjs updates, rollback, and API readiness.',
    )
  } finally {
    await database.close()
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
