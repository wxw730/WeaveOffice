import * as Y from 'yjs'

import type {
  AppDatabase,
  DatabaseConnection,
} from '@weaveoffice/database'
import {
  CollaborationDocumentNotFoundError,
  type CollaborationPersistence,
} from './collaboration-persistence.js'
import type {
  CollaborationSnapshotDescriptor,
  CollaborationSnapshotStore,
} from './collaboration-snapshot-store.js'

interface DocumentRow {
  generation: number | string
  id: string
  sequence: number | string
}

interface PersistedUpdateRow {
  revision_no: number | string
  update: Buffer
}

interface PersistedSnapshotRow {
  byte_size: number | string
  etag: string | null
  object_key: string
  revision_no: number | string
  sha256: string
}

export interface MySqlCollaborationPersistenceOptions {
  closeDatabaseOnClose?: boolean
  closeSnapshotsOnClose?: boolean
  snapshots: CollaborationSnapshotStore
}

function parseNonNegativeInteger(
  value: number | string,
  field: string,
): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid collaboration ${field} stored in MySQL: ${value}`)
  }
  return parsed
}

function parseSequence(value: number | string): number {
  return parseNonNegativeInteger(value, 'sequence')
}

function parseGeneration(value: number | string): number {
  const generation = parseNonNegativeInteger(value, 'generation')
  if (generation < 1) {
    throw new Error(`Invalid collaboration generation stored in MySQL: ${value}`)
  }
  return generation
}

function toSnapshotDescriptor(
  row: PersistedSnapshotRow,
): CollaborationSnapshotDescriptor {
  return {
    byteSize: parseNonNegativeInteger(row.byte_size, 'snapshot byte size'),
    etag: row.etag,
    objectKey: row.object_key,
    sha256: row.sha256,
  }
}

async function rollbackQuietly(connection: DatabaseConnection): Promise<void> {
  try {
    await connection.rollback()
  } catch {
    // Preserve the original transaction error.
  }
}

async function deleteSnapshotsQuietly(
  store: CollaborationSnapshotStore,
  descriptors: readonly Pick<CollaborationSnapshotDescriptor, 'objectKey'>[],
): Promise<void> {
  const results = await Promise.allSettled(
    descriptors.map((descriptor) => store.delete(descriptor)),
  )
  const failed = results.filter((result) => result.status === 'rejected').length
  if (failed > 0) {
    console.warn(
      `Failed to clean up ${failed} obsolete collaboration snapshot object(s).`,
    )
  }
}

export function createMySqlCollaborationPersistence(
  database: AppDatabase,
  options: MySqlCollaborationPersistenceOptions,
): CollaborationPersistence {
  let closed = false

  const assertOpen = (): void => {
    if (closed) {
      throw new Error('MySQL collaboration persistence is already closed.')
    }
  }

  const findLockedDocument = async (
    connection: DatabaseConnection,
    documentId: string,
  ): Promise<DocumentRow> => {
    const rows = await connection.queryRows<DocumentRow>(
      `select id, collaboration_sequence as sequence,
              collaboration_generation as generation
       from documents
       where collaboration_key = ?
       for update`,
      [documentId],
    )
    const document = rows[0]

    if (!document) {
      throw new CollaborationDocumentNotFoundError(documentId)
    }

    return document
  }

  const readSnapshotRows = (
    connection: DatabaseConnection,
    documentId: string,
    suffix = '',
  ): Promise<PersistedSnapshotRow[]> =>
    connection.queryRows<PersistedSnapshotRow>(
      `select revision_no, object_key, byte_size, sha256, etag
       from yjs_document_snapshots
       where document_id = ?
       order by revision_no desc
       ${suffix}`,
      [documentId],
    )

  return {
    async load(documentId) {
      assertOpen()
      const connection = await database.getConnection()

      try {
        await connection.execute(
          'set transaction isolation level repeatable read',
        )
        await connection.beginTransaction()
        const documentRows = await connection.queryRows<DocumentRow>(
          `select id, collaboration_sequence as sequence,
                  collaboration_generation as generation
           from documents
           where collaboration_key = ?`,
          [documentId],
        )
        const document = documentRows[0]

        if (!document) {
          throw new CollaborationDocumentNotFoundError(documentId)
        }

        const snapshotRows = await readSnapshotRows(
          connection,
          document.id,
          'limit 1 for share',
        )
        const snapshot = snapshotRows[0]
        const snapshotSequence = snapshot
          ? parseSequence(snapshot.revision_no)
          : -1
        const updateRows = await connection.queryRows<PersistedUpdateRow>(
          `select revision_no, \`update\` as \`update\`
           from yjs_document_updates
           where document_id = ? and revision_no > ?
           order by revision_no`,
          [document.id, snapshotSequence],
        )

        if (!snapshot && updateRows.length === 0) {
          await connection.commit()
          return null
        }

        const yDocument = new Y.Doc()

        try {
          if (snapshot) {
            Y.applyUpdate(
              yDocument,
              await options.snapshots.load(toSnapshotDescriptor(snapshot)),
            )
          }

          for (const persistedUpdate of updateRows) {
            parseSequence(persistedUpdate.revision_no)
            Y.applyUpdate(yDocument, persistedUpdate.update)
          }

          const mergedUpdate = Y.encodeStateAsUpdate(yDocument)
          await connection.commit()
          return mergedUpdate
        } finally {
          yDocument.destroy()
        }
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async save(documentId, update) {
      assertOpen()
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        const document = await findLockedDocument(connection, documentId)
        const sequence = parseSequence(document.sequence) + 1
        await connection.execute(
          `update documents
           set collaboration_sequence = ?, updated_at = utc_timestamp(3)
           where id = ?`,
          [sequence, document.id],
        )
        await connection.execute(
          `insert into yjs_document_updates (document_id, revision_no, \`update\`)
           values (?, ?, ?)`,
          [document.id, sequence, Buffer.from(update)],
        )
        await connection.commit()
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async compact(documentId) {
      assertOpen()
      const connection = await database.getConnection()
      let released = false
      const release = (): void => { if (!released) { released = true; connection.release() } }
      let writtenSnapshot: CollaborationSnapshotDescriptor | undefined
      let obsoleteSnapshots: CollaborationSnapshotDescriptor[] = []
      let commitAttempted = false

      try {
        await connection.beginTransaction()
        const document = await findLockedDocument(connection, documentId)
        const currentSequence = parseSequence(document.sequence)
        const snapshotRows = await readSnapshotRows(connection, document.id)
        const previousSnapshot = snapshotRows[0]
        const previousSequence = previousSnapshot
          ? parseSequence(previousSnapshot.revision_no)
          : -1
        const updateRows = await connection.queryRows<PersistedUpdateRow>(
          `select revision_no, \`update\` as \`update\`
           from yjs_document_updates
           where document_id = ?
             and revision_no > ?
             and revision_no <= ?
           order by revision_no`,
          [document.id, previousSequence, currentSequence],
        )
        const yDocument = new Y.Doc()

        try {
          if (previousSnapshot) {
            Y.applyUpdate(
              yDocument,
              await options.snapshots.load(
                toSnapshotDescriptor(previousSnapshot),
              ),
            )
          }

          for (const persistedUpdate of updateRows) {
            parseSequence(persistedUpdate.revision_no)
            Y.applyUpdate(yDocument, persistedUpdate.update)
          }

          writtenSnapshot = await options.snapshots.save({
            documentId: document.id,
            sequence: currentSequence,
            snapshot: Y.encodeStateAsUpdate(yDocument),
          })
          await connection.execute(
            `insert into yjs_document_snapshots
               (document_id, revision_no, object_key, byte_size, sha256, etag)
             values (?, ?, ?, ?, ?, ?)
             on duplicate key update object_key = values(object_key),
                                     byte_size = values(byte_size),
                                     sha256 = values(sha256),
                                     etag = values(etag)`,
            [
              document.id,
              currentSequence,
              writtenSnapshot.objectKey,
              writtenSnapshot.byteSize,
              writtenSnapshot.sha256,
              writtenSnapshot.etag,
            ],
          )
        } finally {
          yDocument.destroy()
        }

        await connection.execute(
          `delete from yjs_document_updates
           where document_id = ? and revision_no <= ?`,
          [document.id, currentSequence],
        )
        await connection.execute(
          `delete from yjs_document_snapshots
           where document_id = ? and revision_no < ?`,
          [document.id, currentSequence],
        )
        commitAttempted = true
        await connection.commit()
        obsoleteSnapshots = snapshotRows
          .map(toSnapshotDescriptor)
          .filter(
            (descriptor) => descriptor.objectKey !== writtenSnapshot?.objectKey,
          )
      } catch (error) {
        await rollbackQuietly(connection)
        release() // Object cleanup must not continue holding a pool connection.
        if (writtenSnapshot && !commitAttempted) {
          await options.snapshots.delete(writtenSnapshot).catch(() => undefined)
        }
        throw error
      } finally {
        release()
      }

      await deleteSnapshotsQuietly(options.snapshots, obsoleteSnapshots)
    },

    async replace(documentId, snapshot) {
      assertOpen()
      const snapshotDocument = new Y.Doc()
      try {
        Y.applyUpdate(snapshotDocument, snapshot)
      } catch (error) {
        snapshotDocument.destroy()
        throw new TypeError('Replacement collaboration snapshot is invalid.', {
          cause: error,
        })
      }

      const encodedSnapshot = Y.encodeStateAsUpdate(snapshotDocument)
      snapshotDocument.destroy()
      const connection = await database.getConnection()
      let released = false
      const release = (): void => { if (!released) { released = true; connection.release() } }
      let writtenSnapshot: CollaborationSnapshotDescriptor | undefined
      let commitAttempted = false

      try {
        await connection.beginTransaction()
        const document = await findLockedDocument(connection, documentId)
        const sequence = parseSequence(document.sequence) + 1
        const generation = parseGeneration(document.generation) + 1
        const snapshotRows = await readSnapshotRows(connection, document.id)
        writtenSnapshot = await options.snapshots.save({
          documentId: document.id,
          sequence,
          snapshot: encodedSnapshot,
        })
        await connection.execute(
          `update documents
           set collaboration_sequence = ?, collaboration_generation = ?,
               updated_at = utc_timestamp(3)
           where id = ?`,
          [sequence, generation, document.id],
        )
        await connection.execute(
          'delete from yjs_document_updates where document_id = ?',
          [document.id],
        )
        await connection.execute(
          'delete from yjs_document_snapshots where document_id = ?',
          [document.id],
        )
        await connection.execute(
          `insert into yjs_document_snapshots
             (document_id, revision_no, object_key, byte_size, sha256, etag)
           values (?, ?, ?, ?, ?, ?)`,
          [
            document.id,
            sequence,
            writtenSnapshot.objectKey,
            writtenSnapshot.byteSize,
            writtenSnapshot.sha256,
            writtenSnapshot.etag,
          ],
        )
        commitAttempted = true
        await connection.commit()
        release()
        await deleteSnapshotsQuietly(
          options.snapshots,
          snapshotRows
            .map(toSnapshotDescriptor)
            .filter(
              (descriptor) => descriptor.objectKey !== writtenSnapshot?.objectKey,
            ),
        )
        return generation
      } catch (error) {
        await rollbackQuietly(connection)
        release()
        if (writtenSnapshot && !commitAttempted) {
          await options.snapshots.delete(writtenSnapshot).catch(() => undefined)
        }
        throw error
      } finally {
        release()
      }
    },

    async close() {
      if (closed) return
      closed = true

      await Promise.all([
        options.closeDatabaseOnClose ? database.close() : Promise.resolve(),
        options.closeSnapshotsOnClose
          ? options.snapshots.close?.() ?? Promise.resolve()
          : Promise.resolve(),
      ])
    },
  }
}
