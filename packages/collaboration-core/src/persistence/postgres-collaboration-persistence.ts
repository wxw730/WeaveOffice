import type { PoolClient } from 'pg'
import * as Y from 'yjs'

import type { AppDatabase } from '@weaveoffice/database'
import {
  CollaborationDocumentNotFoundError,
  type CollaborationPersistence,
} from './collaboration-persistence.js'

interface DocumentRow {
  id: string
  sequence: string
}

interface PersistedUpdateRow {
  sequence: string
  update: Buffer
}

interface PersistedSnapshotRow {
  sequence: string
  snapshot: Buffer
}

export interface PostgresCollaborationPersistenceOptions {
  closeDatabaseOnClose?: boolean
}

function parseSequence(value: string): number {
  const sequence = Number(value)

  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new Error(`Invalid collaboration sequence stored in PostgreSQL: ${value}`)
  }

  return sequence
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('rollback')
  } catch {
    // Preserve the original transaction error.
  }
}

export function createPostgresCollaborationPersistence(
  database: AppDatabase,
  options: PostgresCollaborationPersistenceOptions = {},
): CollaborationPersistence {
  let closed = false

  const assertOpen = (): void => {
    if (closed) {
      throw new Error('PostgreSQL collaboration persistence is already closed.')
    }
  }

  const findLockedDocument = async (
    client: PoolClient,
    documentId: string,
  ): Promise<DocumentRow> => {
    const result = await client.query<DocumentRow>(
      `select id, collaboration_sequence::text as sequence
       from documents
       where collaboration_key = $1
       for update`,
      [documentId],
    )
    const document = result.rows[0]

    if (!document) {
      throw new CollaborationDocumentNotFoundError(documentId)
    }

    return document
  }

  return {
    async load(documentId) {
      assertOpen()
      const client = await database.pool.connect()

      try {
        await client.query('begin isolation level repeatable read read only')
        const documentResult = await client.query<DocumentRow>(
          `select id, collaboration_sequence::text as sequence
           from documents
           where collaboration_key = $1`,
          [documentId],
        )
        const document = documentResult.rows[0]

        if (!document) {
          throw new CollaborationDocumentNotFoundError(documentId)
        }

        const snapshotResult = await client.query<PersistedSnapshotRow>(
          `select sequence::text as sequence, snapshot
           from yjs_document_snapshots
           where document_id = $1
           order by sequence desc
           limit 1`,
          [document.id],
        )
        const snapshot = snapshotResult.rows[0]
        const snapshotSequence = snapshot ? parseSequence(snapshot.sequence) : -1
        const updateResult = await client.query<PersistedUpdateRow>(
          `select sequence::text as sequence, update
           from yjs_document_updates
           where document_id = $1 and sequence > $2
           order by sequence`,
          [document.id, snapshotSequence],
        )

        if (!snapshot && updateResult.rows.length === 0) {
          await client.query('commit')
          return null
        }

        const yDocument = new Y.Doc()

        try {
          if (snapshot) {
            Y.applyUpdate(yDocument, snapshot.snapshot)
          }

          for (const persistedUpdate of updateResult.rows) {
            parseSequence(persistedUpdate.sequence)
            Y.applyUpdate(yDocument, persistedUpdate.update)
          }

          const mergedUpdate = Y.encodeStateAsUpdate(yDocument)
          await client.query('commit')
          return mergedUpdate
        } finally {
          yDocument.destroy()
        }
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },

    async save(documentId, update) {
      assertOpen()
      const client = await database.pool.connect()

      try {
        await client.query('begin')
        const documentResult = await client.query<DocumentRow>(
          `update documents
           set collaboration_sequence = collaboration_sequence + 1,
               updated_at = now()
           where collaboration_key = $1
           returning id, collaboration_sequence::text as sequence`,
          [documentId],
        )
        const document = documentResult.rows[0]

        if (!document) {
          throw new CollaborationDocumentNotFoundError(documentId)
        }

        const sequence = parseSequence(document.sequence)
        await client.query(
          `insert into yjs_document_updates (document_id, sequence, update)
           values ($1, $2, $3)`,
          [document.id, sequence, Buffer.from(update)],
        )
        await client.query('commit')
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },

    async compact(documentId) {
      assertOpen()
      const client = await database.pool.connect()

      try {
        await client.query('begin')
        const document = await findLockedDocument(client, documentId)
        const currentSequence = parseSequence(document.sequence)
        const snapshotResult = await client.query<PersistedSnapshotRow>(
          `select sequence::text as sequence, snapshot
           from yjs_document_snapshots
           where document_id = $1
           order by sequence desc
           limit 1`,
          [document.id],
        )
        const previousSnapshot = snapshotResult.rows[0]
        const previousSequence = previousSnapshot
          ? parseSequence(previousSnapshot.sequence)
          : -1
        const updateResult = await client.query<PersistedUpdateRow>(
          `select sequence::text as sequence, update
           from yjs_document_updates
           where document_id = $1
             and sequence > $2
             and sequence <= $3
           order by sequence`,
          [document.id, previousSequence, currentSequence],
        )
        const yDocument = new Y.Doc()

        try {
          if (previousSnapshot) {
            Y.applyUpdate(yDocument, previousSnapshot.snapshot)
          }

          for (const persistedUpdate of updateResult.rows) {
            parseSequence(persistedUpdate.sequence)
            Y.applyUpdate(yDocument, persistedUpdate.update)
          }

          await client.query(
            `insert into yjs_document_snapshots
               (document_id, sequence, snapshot, state_vector)
             values ($1, $2, $3, $4)
             on conflict (document_id, sequence)
             do update set snapshot = excluded.snapshot,
                           state_vector = excluded.state_vector`,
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

        await client.query(
          `delete from yjs_document_updates
           where document_id = $1 and sequence <= $2`,
          [document.id, currentSequence],
        )
        await client.query(
          `delete from yjs_document_snapshots
           where document_id = $1 and sequence < $2`,
          [document.id, currentSequence],
        )
        await client.query('commit')
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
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
