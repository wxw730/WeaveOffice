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
import { createSnapshotCleanupQueue, DEFAULT_COLLABORATION_COMPACTION_TIMEOUT_MS, type CompactionReport } from './compaction-maintenance.js'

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
  compactionTimeoutMs?: number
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
  const compactionTimeoutMs = options.compactionTimeoutMs ?? DEFAULT_COLLABORATION_COMPACTION_TIMEOUT_MS
  if (!Number.isSafeInteger(compactionTimeoutMs) || compactionTimeoutMs < 1 || compactionTimeoutMs > 2_147_483_647) {
    throw new TypeError('compactionTimeoutMs must be between 1 and 2147483647.')
  }
  const cleanup = createSnapshotCleanupQueue(options.snapshots)
  let lastCompaction: CompactionReport | null = null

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
      const started = performance.now()
      const controller = new AbortController()
      const timeoutError = new Error('Collaboration compaction exceeded its total time budget.')
      timeoutError.name = 'CompactionTimeoutError'
      const timer = setTimeout(() => controller.abort(timeoutError), compactionTimeoutMs)
      const checkBudget = (): void => {
        // A synchronous Yjs calculation can delay the timer callback.
        if (performance.now() - started >= compactionTimeoutMs && !controller.signal.aborted) controller.abort(timeoutError)
        controller.signal.throwIfAborted()
      }
      const report: CompactionReport = { outcome: 'failed', durationMs: 0, failedStage: null, stageMs: {}, updateCount: 0, updateBytes: 0, snapshotBytes: 0 }
      let stage = 'connection'
      let stageStarted = started
      const measure = async <T>(name: string, operation: () => Promise<T> | T): Promise<T> => {
        stage = name
        checkBudget()
        const start = performance.now()
        stageStarted = start
        try { return await operation() } finally { report.stageMs[name] = performance.now() - start }
      }
      let connection: DatabaseConnection | undefined
      let released = false
      const release = (): void => { if (connection && !released) { released = true; connection.release() } }
      let writtenSnapshot: CollaborationSnapshotDescriptor | undefined
      let obsoleteSnapshots: CollaborationSnapshotDescriptor[] = []
      let commitAttempted = false

      try {
        connection = await measure('connection', () => database.getConnection())
        checkBudget()
        const transaction = connection
        const { document, snapshotRows, updateRows } = await measure('readDatabase', async () => {
          await transaction.beginTransaction()
          checkBudget()
          const document = await findLockedDocument(transaction, documentId)
          checkBudget()
          const snapshotRows = await readSnapshotRows(transaction, document.id)
          const previousSequence = snapshotRows[0] ? parseSequence(snapshotRows[0].revision_no) : -1
          checkBudget()
          const updateRows = await transaction.queryRows<PersistedUpdateRow>(
            `select revision_no, \`update\` as \`update\`
             from yjs_document_updates
             where document_id = ? and revision_no > ? and revision_no <= ?
             order by revision_no`,
            [document.id, previousSequence, parseSequence(document.sequence)],
          )
          return { document, snapshotRows, updateRows }
        })
        const currentSequence = parseSequence(document.sequence)
        const previousSnapshot = snapshotRows[0]
        report.updateCount = updateRows.length
        report.updateBytes = updateRows.reduce((sum, row) => sum + row.update.byteLength, 0)
        const previous = previousSnapshot ? await measure('download', () => options.snapshots.load(
          toSnapshotDescriptor(previousSnapshot), { signal: controller.signal },
        )) : null
        const yDocument = new Y.Doc()

        try {
          const snapshot = await measure('mergeEncode', () => {
            if (previous) Y.applyUpdate(yDocument, previous)
            for (const persistedUpdate of updateRows) {
              checkBudget()
              parseSequence(persistedUpdate.revision_no)
              Y.applyUpdate(yDocument, persistedUpdate.update)
            }
            checkBudget()
            return Y.encodeStateAsUpdate(yDocument)
          })
          report.snapshotBytes = snapshot.byteLength
          writtenSnapshot = await measure('upload', () => options.snapshots.save({
            documentId: document.id,
            sequence: currentSequence,
            snapshot,
          }, { signal: controller.signal }))
          checkBudget()
          stage = 'publishDatabase'
          const publishStarted = performance.now()
          stageStarted = publishStarted
          await transaction.execute(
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
          checkBudget()
          await transaction.execute(
            `delete from yjs_document_updates
             where document_id = ? and revision_no <= ?`,
            [document.id, currentSequence],
          )
          checkBudget()
          await transaction.execute(
            `delete from yjs_document_snapshots
             where document_id = ? and revision_no < ?`,
            [document.id, currentSequence],
          )
          report.stageMs.publishDatabase = performance.now() - publishStarted
          checkBudget()
          stage = 'commit'
          // Once COMMIT is issued, await its actual result. A budget expiring
          // during commit must never delete a possibly published snapshot.
          commitAttempted = true
          const commitStarted = performance.now()
          stageStarted = commitStarted
          await transaction.commit()
          report.stageMs.commit = performance.now() - commitStarted
          report.outcome = 'success'
        } finally {
          yDocument.destroy()
        }
        obsoleteSnapshots = snapshotRows
          .map(toSnapshotDescriptor)
          .filter(
            (descriptor) => descriptor.objectKey !== writtenSnapshot?.objectKey,
          )
      } catch (error) {
        report.failedStage = stage
        report.stageMs[stage] ??= performance.now() - stageStarted
        const rollbackStarted = performance.now()
        if (connection) await rollbackQuietly(connection)
        report.stageMs.rollback = performance.now() - rollbackStarted
        release() // Object cleanup must not continue holding a pool connection.
        if (writtenSnapshot && !commitAttempted) {
          cleanup.enqueue([writtenSnapshot.objectKey])
        }
        throw error
      } finally {
        clearTimeout(timer)
        release()
        report.durationMs = performance.now() - started
        lastCompaction = report
        if (report.outcome === 'failed' || report.durationMs >= 5000) {
          console.warn('Collaboration snapshot compaction slow or failed.', { documentId, ...report })
        }
      }

      cleanup.enqueue(obsoleteSnapshots.map(snapshot => snapshot.objectKey))
    },

    getCompactionDiagnostics() {
      return { timeoutMs: compactionTimeoutMs, last: lastCompaction ? { ...lastCompaction, stageMs: { ...lastCompaction.stageMs } } : null, ...cleanup.metrics() }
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

      await cleanup.close()

      await Promise.all([
        options.closeDatabaseOnClose ? database.close() : Promise.resolve(),
        options.closeSnapshotsOnClose
          ? options.snapshots.close?.() ?? Promise.resolve()
          : Promise.resolve(),
      ])
    },
  }
}
