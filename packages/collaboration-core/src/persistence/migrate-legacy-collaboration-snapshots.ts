import type { DatabaseExecutor } from '@weaveoffice/database'

import type { CollaborationSnapshotStore } from './collaboration-snapshot-store.js'

interface LegacySnapshotRow {
  document_id: string
  id: number | string
  sequence: number | string
  snapshot: Buffer
}

const BATCH_SIZE = 100

function parseNonNegativeInteger(value: number | string, field: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${field} in legacy collaboration snapshot: ${value}`)
  }
  return parsed
}

export async function migrateLegacyCollaborationSnapshots(
  database: DatabaseExecutor,
  snapshots: CollaborationSnapshotStore,
): Promise<number> {
  let lastId = 0
  let migrated = 0

  while (true) {
    const rows = await database.queryRows<LegacySnapshotRow>(
      `select id, document_id, sequence, snapshot
       from yjs_document_snapshots
       where id > ? and snapshot is not null
       order by id
       limit ${BATCH_SIZE}`,
      [lastId],
    )

    if (rows.length === 0) break

    for (const row of rows) {
      const id = parseNonNegativeInteger(row.id, 'id')
      const sequence = parseNonNegativeInteger(row.sequence, 'sequence')
      const descriptor = await snapshots.save({
        documentId: row.document_id,
        sequence,
        snapshot: row.snapshot,
      })

      try {
        await snapshots.load(descriptor)
      } catch (error) {
        await snapshots.delete(descriptor).catch(() => undefined)
        throw error
      }

      const result = await database.execute(
        `update yjs_document_snapshots
         set object_key = ?, byte_size = ?, sha256 = ?, etag = ?, snapshot = null
         where id = ? and snapshot is not null`,
        [
          descriptor.objectKey,
          descriptor.byteSize,
          descriptor.sha256,
          descriptor.etag,
          id,
        ],
      )

      if (result.affectedRows !== 1) {
        throw new Error(
          `Legacy collaboration snapshot ${id} changed during migration.`,
        )
      }

      lastId = id
      migrated += 1
    }
  }

  const invalidRows = await database.queryRows<{ count: number | string }>(
    `select count(*) as count
     from yjs_document_snapshots
     where snapshot is not null
        or object_key is null
        or byte_size is null
        or sha256 is null`,
  )
  const invalidCount = Number(invalidRows[0]?.count ?? 0)
  if (invalidCount !== 0) {
    throw new Error(
      `${invalidCount} collaboration snapshots are not ready for object-storage finalization.`,
    )
  }

  return migrated
}
