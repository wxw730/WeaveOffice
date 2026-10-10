import { randomUUID } from 'node:crypto'

import type { AppDatabase } from '@weaveoffice/database'
import { requireDatabaseUser, withDatabaseTransaction } from '@weaveoffice/database'

import {
  type CreateDocumentShareInput,
  type DocumentShare,
  DocumentShareError,
  type DocumentShareService,
  type ResolvedDocumentShare,
} from './document-share-service.js'
import {
  createDocumentShareToken,
  createDocumentShareTokenHint,
  hashDocumentShareToken,
  isValidDocumentShareToken,
} from './share-token.js'

interface DocumentShareRow {
  id: string
  document_id: string
  created_by: string
  token_hint: string
  role: DocumentShare['role']
  expires_at: Date | null
  created_at: Date
  updated_at: Date
}

interface ResolvedDocumentShareRow extends DocumentShareRow {
  collaboration_key: string
  document_title: string
  document_type: ResolvedDocumentShare['document']['type']
}

function toDocumentShare(row: DocumentShareRow): DocumentShare {
  return {
    id: row.id,
    documentId: row.document_id,
    createdBy: row.created_by,
    tokenHint: row.token_hint,
    role: row.role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeExpiresAt(value: Date | null | undefined): Date | null {
  if (value === undefined || value === null) {
    return null
  }

  if (!Number.isFinite(value.getTime()) || value.getTime() <= Date.now()) {
    throw new DocumentShareError(
      'DOCUMENT_SHARE_EXPIRES_AT_INVALID',
      '分享链接的有效期必须晚于当前时间。',
    )
  }

  return value
}

export function createMySqlDocumentShareService(
  database: AppDatabase,
): DocumentShareService {
  return {
    async create(ownerId, documentId, input: CreateDocumentShareInput) {
      const token = createDocumentShareToken()
      const expiresAt = normalizeExpiresAt(input.expiresAt)
      const shareId = randomUUID()
      return withDatabaseTransaction(database, async (connection) => {
        const owner = await connection.queryRows<{ id: string }>(
          `select d.id from documents d
           join document_members m on m.document_id = d.id
           where d.id = ? and d.owner_id = ? and d.status = 'active'
             and m.user_id = ? and m.role = 'owner'
           for update`,
          [documentId, ownerId, ownerId],
        )
        if (!owner[0]) {
          throw new DocumentShareError('DOCUMENT_SHARE_CREATE_DENIED', '只有文档所有者可以创建分享链接。')
        }
        await requireDatabaseUser(connection, ownerId)
        await connection.execute(
          `insert into document_shares
             (id, document_id, created_by, token_hash, token_hint, role, expires_at)
           values (?, ?, ?, ?, ?, ?, ?)`,
          [
            shareId,
            documentId,
            ownerId,
            hashDocumentShareToken(token),
            createDocumentShareTokenHint(token),
            input.role,
            expiresAt,
          ],
        )

        const rows = await connection.queryRows<DocumentShareRow>(
          `select id, document_id, created_by, token_hint, role,
                  expires_at, created_at, updated_at
           from document_shares where id = ?`,
          [shareId],
        )
        const row = rows[0]

        if (!row) throw new Error('Failed to read the created document share.')

        return { share: toDocumentShare(row), token }
      })
    },

    async list(ownerId, documentId) {
      const owner = await database.queryRows<{ id: string }>(
        `select d.id
         from documents d
         join document_members m
           on m.document_id = d.id
          and m.user_id = ?
          and m.role = 'owner'
         where d.id = ?
           and d.owner_id = ?
           and d.status = 'active'`,
        [ownerId, documentId, ownerId],
      )

      if (!owner[0]) {
        throw new DocumentShareError(
          'DOCUMENT_SHARE_LIST_DENIED',
          '只有文档所有者可以查看分享链接。',
        )
      }

      const rows = await database.queryRows<DocumentShareRow>(
        `select id, document_id, created_by, token_hint, role,
                expires_at, created_at, updated_at
         from document_shares
         where document_id = ?
           and revoked_at is null
         order by created_at desc, id`,
        [documentId],
      )

      return rows.map(toDocumentShare)
    },

    async resolve(token) {
      if (!isValidDocumentShareToken(token)) {
        return null
      }

      const rows = await database.queryRows<ResolvedDocumentShareRow>(
        `select s.id, s.document_id, s.created_by, s.token_hint, s.role,
                s.expires_at, s.created_at, s.updated_at,
                d.collaboration_key, d.title as document_title,
                d.type as document_type
         from document_shares s
         join documents d on d.id = s.document_id
         where s.token_hash = ?
           and s.revoked_at is null
           and s.password_hash is null
           and (s.expires_at is null or s.expires_at > utc_timestamp(3))
           and d.status = 'active'`,
        [hashDocumentShareToken(token)],
      )
      const row = rows[0]

      return row
        ? {
            document: {
              id: row.document_id,
              collaborationKey: row.collaboration_key,
              title: row.document_title,
              type: row.document_type,
            },
            share: toDocumentShare(row),
          }
        : null
    },
  }
}
