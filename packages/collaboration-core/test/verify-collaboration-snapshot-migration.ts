import assert from 'node:assert/strict'

import {
  migrateLegacyCollaborationSnapshots,
  type CollaborationSnapshotDescriptor,
  type CollaborationSnapshotStore,
} from '../src/index.js'
import type { DatabaseExecutor } from '@weaveoffice/database'

const descriptor: CollaborationSnapshotDescriptor = {
  byteSize: 3,
  etag: 'etag',
  objectKey: 'documents/document-1/collaboration-snapshots/4-test.yjs',
  sha256: 'a'.repeat(64),
}

function createDatabase(): {
  database: DatabaseExecutor
  wasUpdated(): boolean
} {
  let updated = false

  return {
    database: {
      async execute(sql) {
        assert.match(sql, /set object_key/u)
        updated = true
        return { affectedRows: 1, insertId: 0 }
      },
      async queryRows<Row extends object>(sql: string): Promise<Row[]> {
        if (sql.includes('select id, document_id')) {
          if (updated) return []
          return [
            {
              document_id: 'document-1',
              id: 1,
              sequence: 4,
              snapshot: Buffer.from([1, 2, 3]),
            },
          ] as unknown as Row[]
        }

        return [{ count: updated ? 0 : 1 }] as unknown as Row[]
      },
    },
    wasUpdated: () => updated,
  }
}

async function verify(): Promise<void> {
  const successfulDatabase = createDatabase()
  let loaded = false
  const snapshots: CollaborationSnapshotStore = {
    async delete() {},
    async load() {
      loaded = true
      return Uint8Array.from([1, 2, 3])
    },
    async save(input) {
      assert.equal(input.documentId, 'document-1')
      assert.equal(input.sequence, 4)
      assert.deepEqual([...input.snapshot], [1, 2, 3])
      return descriptor
    },
  }

  assert.equal(
    await migrateLegacyCollaborationSnapshots(
      successfulDatabase.database,
      snapshots,
    ),
    1,
  )
  assert.equal(loaded, true)
  assert.equal(successfulDatabase.wasUpdated(), true)

  const failedDatabase = createDatabase()
  let deleted = false
  const failingSnapshots: CollaborationSnapshotStore = {
    async delete(value) {
      assert.equal(value.objectKey, descriptor.objectKey)
      deleted = true
    },
    async load() {
      throw new Error('checksum mismatch')
    },
    async save() {
      return descriptor
    },
  }

  await assert.rejects(
    migrateLegacyCollaborationSnapshots(
      failedDatabase.database,
      failingSnapshots,
    ),
    /checksum mismatch/u,
  )
  assert.equal(failedDatabase.wasUpdated(), false)
  assert.equal(deleted, true)

  let uncertainDeleteCalled = false
  const uncertainDatabase: DatabaseExecutor = {
    async execute() {
      throw new Error('database connection lost')
    },
    async queryRows<Row extends object>(sql: string): Promise<Row[]> {
      if (sql.includes('select id, document_id')) {
        return [
          {
            document_id: 'document-1',
            id: 1,
            sequence: 4,
            snapshot: Buffer.from([1, 2, 3]),
          },
        ] as unknown as Row[]
      }
      return []
    },
  }
  const uncertainSnapshots: CollaborationSnapshotStore = {
    async delete() {
      uncertainDeleteCalled = true
    },
    async load() {
      return Uint8Array.from([1, 2, 3])
    },
    async save() {
      return descriptor
    },
  }
  await assert.rejects(
    migrateLegacyCollaborationSnapshots(
      uncertainDatabase,
      uncertainSnapshots,
    ),
    /database connection lost/u,
  )
  assert.equal(uncertainDeleteCalled, false)

  console.log(
    'Collaboration snapshot migration verification passed: upload verification precedes MySQL cleanup and failures preserve legacy rows.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
