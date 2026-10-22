import { randomUUID } from 'node:crypto'

import {
  type AppDatabase,
  type DatabaseExecutor,
  lockActiveDatabaseDocument,
  requireDatabaseUser,
  withDatabaseTransaction,
} from '@weaveoffice/database'
import type { FileService } from '@weaveoffice/files'
import {
  DOCUMENT_KIND_KEY,
  DOCUMENT_META_KEY,
  type DocumentType,
} from '@weaveoffice/shared'
import * as Y from 'yjs'

export const DOCUMENT_VERSION_CONTENT_TYPE =
  'application/vnd.weaveoffice.yjs-update'

export interface DocumentVersion {
  byteSize: number
  createdAt: Date
  createdBy: {
    userId: string
    userName: string
  }
  documentId: string
  id: string
}

export type DocumentVersionErrorCode =
  | 'DOCUMENT_VERSION_NOT_FOUND'
  | 'DOCUMENT_VERSION_SNAPSHOT_INVALID'

export class DocumentVersionError extends Error {
  readonly code: DocumentVersionErrorCode

  constructor(code: DocumentVersionErrorCode, message: string) {
    super(message)
    this.name = 'DocumentVersionError'
    this.code = code
  }
}

export function validateDocumentVersionSnapshot(
  snapshot: Uint8Array,
  documentType: DocumentType,
): Uint8Array {
  if (snapshot.byteLength === 0) {
    throw new DocumentVersionError(
      'DOCUMENT_VERSION_SNAPSHOT_INVALID',
      '不能保存空的文档版本。',
    )
  }

  const document = new Y.Doc()
  try {
    Y.applyUpdate(document, snapshot)
    const isExpectedType =
      documentType === 'document'
        ? document.getMap(DOCUMENT_META_KEY).get(DOCUMENT_KIND_KEY) ===
          'document'
        : typeof document
              .getMap('collaborationMeta')
              .get('schemaVersion') === 'number' &&
          document.getMap('sheets').size > 0

    if (!isExpectedType) {
      throw new DocumentVersionError(
        'DOCUMENT_VERSION_SNAPSHOT_INVALID',
        '版本内容与当前文档类型不匹配。',
      )
    }
    return Y.encodeStateAsUpdate(document)
  } catch (error) {
    if (error instanceof DocumentVersionError) throw error
    throw new DocumentVersionError(
      'DOCUMENT_VERSION_SNAPSHOT_INVALID',
      '版本内容不是有效的 Yjs 文档快照。',
    )
  } finally {
    document.destroy()
  }
}

export interface CreateDocumentVersionInput {
  createdBy: string
  documentId: string
  snapshot: Uint8Array
}

export interface DocumentVersionSnapshot {
  snapshot: Uint8Array
  version: DocumentVersion
}

export interface DocumentVersionService {
  create(input: CreateDocumentVersionInput): Promise<DocumentVersion>
  delete(documentId: string, versionId: string): Promise<void>
  get(documentId: string, versionId: string): Promise<DocumentVersionSnapshot>
  list(documentId: string): Promise<DocumentVersion[]>
}

interface DocumentVersionRow {
  byte_size: number | string
  created_at: Date
  created_by: string
  creator_name: string
  document_id: string
  file_id: string
  id: string
}

const VERSION_COLUMNS = `v.id, v.document_id, v.file_id, v.created_by,
  v.created_at, f.byte_size, u.real_name as creator_name`

function toDocumentVersion(row: DocumentVersionRow): DocumentVersion {
  const byteSize = Number(row.byte_size)
  if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
    throw new RangeError(`Document version ${row.id} has an invalid byte size.`)
  }

  return {
    byteSize,
    createdAt: row.created_at,
    createdBy: {
      userId: row.created_by,
      userName: row.creator_name,
    },
    documentId: row.document_id,
    id: row.id,
  }
}

export function createMySqlDocumentVersionService(
  database: AppDatabase,
  files: FileService,
): DocumentVersionService {
  async function findVersion(
    documentId: string,
    versionId: string,
    executor: DatabaseExecutor = database,
  ): Promise<(DocumentVersionRow & { file_id: string }) | null> {
    const rows = await executor.queryRows<DocumentVersionRow>(
      `select ${VERSION_COLUMNS}
       from document_versions v
       join uploaded_files f on f.id = v.file_id and f.status = 'ready'
       join sys_user u on u.user_name = v.created_by
       where v.id = ? and v.document_id = ? and v.deleted_at is null`,
      [versionId, documentId],
    )
    return rows[0] ?? null
  }

  return {
    async create(input) {
      const versionId = randomUUID()
      const file = await files.upload({
        body: input.snapshot,
        contentType: DOCUMENT_VERSION_CONTENT_TYPE,
        documentId: input.documentId,
        originalName: `${versionId}.yjs`,
        ownerId: input.createdBy,
        purpose: 'archive',
      })

      try {
        return await withDatabaseTransaction(database, async (connection) => {
          await lockActiveDatabaseDocument(connection, input.documentId)
          await requireDatabaseUser(connection, input.createdBy)
          const fileRows = await connection.queryRows<{ id: string }>(
            `select id from uploaded_files
             where id = ? and document_id = ? and owner_id = ?
               and status = 'ready' and purpose = 'archive'
             for share`,
            [file.id, input.documentId, input.createdBy],
          )
          if (!fileRows[0]) throw new Error('Version archive is not available for this document.')
          await connection.execute(
            `insert into document_versions
               (id, document_id, file_id, created_by)
             values (?, ?, ?, ?)`,
            [versionId, input.documentId, file.id, input.createdBy],
          )
          const row = await findVersion(input.documentId, versionId, connection)
          if (!row) throw new Error('Failed to read the created document version.')
          return toDocumentVersion(row)
        })
      } catch (error) {
        await files.remove(file.id, input.documentId).catch(() => undefined)
        throw error
      }
    },

    async delete(documentId, versionId) {
      const row = await findVersion(documentId, versionId)
      if (!row) {
        throw new DocumentVersionError(
          'DOCUMENT_VERSION_NOT_FOUND',
          '该文档版本不存在或已被删除。',
        )
      }

      await database.execute(
        `update document_versions
         set deleted_at = utc_timestamp(3)
         where id = ? and document_id = ? and deleted_at is null`,
        [versionId, documentId],
      )
      await files.remove(row.file_id, documentId)
    },

    async get(documentId, versionId) {
      const row = await findVersion(documentId, versionId)
      if (!row) {
        throw new DocumentVersionError(
          'DOCUMENT_VERSION_NOT_FOUND',
          '该文档版本不存在或已被删除。',
        )
      }

      const downloaded = await files.download(row.file_id, documentId)
      return {
        snapshot: downloaded.body,
        version: toDocumentVersion(row),
      }
    },

    async list(documentId) {
      const rows = await database.queryRows<DocumentVersionRow>(
        `select ${VERSION_COLUMNS}
         from document_versions v
         join uploaded_files f on f.id = v.file_id and f.status = 'ready'
         join sys_user u on u.user_name = v.created_by
         where v.document_id = ? and v.deleted_at is null
         order by v.created_at desc, v.id desc`,
        [documentId],
      )
      return rows.map(toDocumentVersion)
    },
  }
}
