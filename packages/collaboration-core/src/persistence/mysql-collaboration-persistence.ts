import * as Y from 'yjs'

import type {
  AppDatabase,
  DatabaseConnection,
} from '@weaveoffice/database'
import {
  CollaborationDocumentNotFoundError,
  type CollaborationPersistence,
} from './collaboration-persistence.js'

interface DocumentRow {
  generation: number | string
  id: string
  sequence: number | string
}

interface PersistedUpdateRow {
  sequence: number | string
  update: Buffer
}

interface PersistedSnapshotRow {
  sequence: number | string
  snapshot: Buffer
}

export interface MySqlCollaborationPersistenceOptions {
  closeDatabaseOnClose?: boolean
}

function parseSequence(value: number | string): number {
  const sequence = Number(value)

  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new Error(`Invalid collaboration sequence stored in MySQL: ${value}`)
  }

  return sequence
}

function parseGeneration(value: number | string): number {
  const generation = Number(value)
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error(`Invalid collaboration generation stored in MySQL: ${value}`)
  }
  return generation
}

async function rollbackQuietly(connection: DatabaseConnection): Promise<void> {
  try {
    await connection.rollback()
  } catch {
    // Preserve the original transaction error.
  }
}

export function createMySqlCollaborationPersistence(
  database: AppDatabase,
  options: MySqlCollaborationPersistenceOptions = {},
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

        const snapshotRows = await connection.queryRows<PersistedSnapshotRow>(
          `select sequence, snapshot
           from yjs_document_snapshots
           where document_id = ?
           order by sequence desc
           limit 1`,
          [document.id],
        )
        const snapshot = snapshotRows[0]
        const snapshotSequence = snapshot ? parseSequence(snapshot.sequence) : -1
        const updateRows = await connection.queryRows<PersistedUpdateRow>(
          `select sequence, \`update\` as \`update\`
           from yjs_document_updates
           where document_id = ? and sequence > ?
           order by sequence`,
          [document.id, snapshotSequence],
        )

        if (!snapshot && updateRows.length === 0) {
          await connection.commit()
          return null
        }

        const yDocument = new Y.Doc()

        try {
          if (snapshot) {
            Y.applyUpdate(yDocument, snapshot.snapshot)
          }

          for (const persistedUpdate of updateRows) {
            parseSequence(persistedUpdate.sequence)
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
          `insert into yjs_document_updates (document_id, sequence, \`update\`)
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

      try {
        await connection.beginTransaction()
        const document = await findLockedDocument(connection, documentId)
        const currentSequence = parseSequence(document.sequence)
        const snapshotRows = await connection.queryRows<PersistedSnapshotRow>(
          `select sequence, snapshot
           from yjs_document_snapshots
           where document_id = ?
           order by sequence desc
           limit 1`,
          [document.id],
        )
        const previousSnapshot = snapshotRows[0]
        const previousSequence = previousSnapshot
          ? parseSequence(previousSnapshot.sequence)
          : -1
        const updateRows = await connection.queryRows<PersistedUpdateRow>(
          `select sequence, \`update\` as \`update\`
           from yjs_document_updates
           where document_id = ?
             and sequence > ?
             and sequence <= ?
           order by sequence`,
          [document.id, previousSequence, currentSequence],
        )
        const yDocument = new Y.Doc()

        try {
          if (previousSnapshot) {
            Y.applyUpdate(yDocument, previousSnapshot.snapshot)
          }

          for (const persistedUpdate of updateRows) {
            parseSequence(persistedUpdate.sequence)
            Y.applyUpdate(yDocument, persistedUpdate.update)
          }

          await connection.execute(
            `insert into yjs_document_snapshots
               (document_id, sequence, snapshot, state_vector)
             values (?, ?, ?, ?)
             on duplicate key update snapshot = values(snapshot),
                                     state_vector = values(state_vector)`,
            [
              document.id,
              currentSequence,
              Buffer.from(Y.encodeStateAsUpdate(yDocument)),
              Buffer.from(Y.encodeStateVector(yDocument)),
            ],
          )
        } finally {
          yDocument.destroy()
        }

        await connection.execute(
          `delete from yjs_document_updates
           where document_id = ? and sequence <= ?`,
          [document.id, currentSequence],
        )
        await connection.execute(
          `delete from yjs_document_snapshots
           where document_id = ? and sequence < ?`,
          [document.id, currentSequence],
        )
        await connection.commit()
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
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
      const stateVector = Y.encodeStateVector(snapshotDocument)
      snapshotDocument.destroy()
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        const document = await findLockedDocument(connection, documentId)
        const sequence = parseSequence(document.sequence) + 1
        const generation = parseGeneration(document.generation) + 1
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
             (document_id, sequence, snapshot, state_vector)
           values (?, ?, ?, ?)`,
          [
            document.id,
            sequence,
            Buffer.from(encodedSnapshot),
            Buffer.from(stateVector),
          ],
        )
        await connection.commit()
        return generation
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async close() {
      if (closed) {
        return
      }

      closed = true

      if (options.closeDatabaseOnClose) {
        await database.close()
      }
    },
  }
}
