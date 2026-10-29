import { randomUUID } from 'node:crypto'

import {
  type AppDatabase,
  type DatabaseExecutor,
  lockActiveDatabaseDocument,
  requireDatabaseUser,
  withDatabaseTransaction,
} from '@weaveoffice/database'

import type {
  ReserveUploadedFileInput,
  UploadedFile,
  UploadedFileMetadataService,
} from './file-metadata-service.js'

interface UploadedFileRow {
  bucket: string
  byte_size: number | string
  content_type: string
  created_at: Date
  deleted_at: Date | null
  document_id: string | null
  etag: string | null
  id: string
  object_key: string
  original_name: string
  owner_id: string
  purpose: UploadedFile['purpose']
  sha256: string
  status: UploadedFile['status']
  updated_at: Date
}

const FILE_COLUMNS = `id, owner_id, document_id, bucket, object_key,
  original_name, content_type, byte_size, sha256, etag, purpose, status,
  created_at, updated_at, deleted_at`
const JOINED_FILE_COLUMNS = FILE_COLUMNS.split(',')
  .map((column) => `f.${column.trim()}`)
  .join(', ')

function toUploadedFile(row: UploadedFileRow): UploadedFile {
  const byteSize = Number(row.byte_size)
  if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
    throw new RangeError(`Stored file ${row.id} has an invalid byte size.`)
  }

  return {
    bucket: row.bucket,
    byteSize,
    contentType: row.content_type,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
    documentId: row.document_id,
    etag: row.etag,
    id: row.id,
    objectKey: row.object_key,
    originalName: row.original_name,
    ownerId: row.owner_id,
    purpose: row.purpose,
    sha256: row.sha256,
    status: row.status,
    updatedAt: row.updated_at,
  }
}

function validateInput(input: ReserveUploadedFileInput): void {
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 0) {
    throw new TypeError('Uploaded file byteSize must be a non-negative integer.')
  }
  if (!/^[a-f0-9]{64}$/u.test(input.sha256)) {
    throw new TypeError('Uploaded file sha256 must be a lowercase SHA-256 digest.')
  }
  if (
    input.id !== undefined &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      input.id,
    )
  ) {
    throw new TypeError('Uploaded file id must be a UUID.')
  }
}

export function createMySqlUploadedFileMetadataService(
  database: AppDatabase,
): UploadedFileMetadataService {
  async function findById(
    id: string,
    executor: DatabaseExecutor = database,
  ): Promise<UploadedFile | null> {
    const rows = await executor.queryRows<UploadedFileRow>(
      `select ${FILE_COLUMNS} from uploaded_files where id = ?`,
      [id],
    )
    return rows[0] ? toUploadedFile(rows[0]) : null
  }

  async function requireFile(id: string, executor: DatabaseExecutor): Promise<UploadedFile> {
    const file = await findById(id, executor)
    if (!file) throw new Error(`Uploaded file ${id} was not found.`)
    return file
  }

  return {
    findById: (id) => findById(id),

    async findByDocumentKey(id, collaborationKey) {
      const rows = await database.queryRows<UploadedFileRow>(
        `select ${JOINED_FILE_COLUMNS}
         from uploaded_files f
         join documents d on d.id = f.document_id
         where f.id = ? and d.collaboration_key = ? and d.status = 'active'
           and f.status = 'ready' and f.deleted_at is null`,
        [id, collaborationKey],
      )
      return rows[0] ? toUploadedFile(rows[0]) : null
    },

    async listCleanupCandidates(before, limit) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
        throw new TypeError('Cleanup limit must be an integer between 1 and 1000.')
      }

      const rows = await database.queryRows<UploadedFileRow>(
        `select ${FILE_COLUMNS}
         from uploaded_files
         where (status = 'pending' and created_at < ?)
            or (status = 'deleted' and deleted_at < ?)
         order by created_at, id
         limit ?`,
        [before, before, limit],
      )
      return rows.map(toUploadedFile)
    },

    async markDeleted(id) {
      const result = await database.execute(
        `update uploaded_files
         set status = 'deleted', deleted_at = utc_timestamp(3)
         where id = ? and status <> 'deleted'`,
        [id],
      )
      if (result.affectedRows === 0 && !(await findById(id))) {
        throw new Error(`Uploaded file ${id} was not found.`)
      }
    },

    async markReady(id, etag = null, expectedDocumentId) {
      const pending = await findById(id)
      if (!pending) throw new Error(`Uploaded file ${id} was not found.`)
      return withDatabaseTransaction(database, async (connection) => {
        if (pending.documentId !== null) {
          await lockActiveDatabaseDocument(connection, pending.documentId)
        }
        // The document may have been removed while uploading to object storage.
        // Read the child only after locking the parent and verify the association.
        const rows = await connection.queryRows<UploadedFileRow>(
          `select ${FILE_COLUMNS} from uploaded_files where id = ? for update`,
          [id],
        )
        const current = rows[0]
        if (
          !current || current.document_id !== pending.documentId ||
          (expectedDocumentId !== undefined && current.document_id !== expectedDocumentId)
        ) {
          throw new Error('Uploaded file document association has changed.')
        }
        await requireDatabaseUser(connection, current.owner_id)
        const result = await connection.execute(
          `update uploaded_files
           set status = 'ready', etag = ?, deleted_at = null
           where id = ? and status = 'pending'`,
          [etag, id],
        )
        if (result.affectedRows !== 1) {
          throw new Error(`Uploaded file ${id} is not pending.`)
        }
        return requireFile(id, connection)
      })
    },

    async reserve(input) {
      validateInput(input)
      const id = input.id ?? randomUUID()
      return withDatabaseTransaction(database, async (connection) => {
        if (input.documentId != null) {
          await lockActiveDatabaseDocument(connection, input.documentId)
        }
        await requireDatabaseUser(connection, input.ownerId)
        await connection.execute(
          `insert into uploaded_files
             (id, owner_id, document_id, bucket, object_key, original_name,
              content_type, byte_size, sha256, purpose, status)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [
            id,
            input.ownerId,
            input.documentId ?? null,
            input.bucket,
            input.objectKey,
            input.originalName,
            input.contentType,
            input.byteSize,
            input.sha256,
            input.purpose,
          ],
        )
        return requireFile(id, connection)
      })
    },
  }
}
