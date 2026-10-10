import { randomUUID } from 'node:crypto'

import { requireDatabaseUser, withDatabaseTransaction } from '@weaveoffice/database'

import type {
  AppDatabase,
  DatabaseConnection,
  DatabaseExecutor,
} from '@weaveoffice/database'
import type {
  AssignableDocumentMemberRole,
  CreateDocumentInput,
  DocumentMember,
  DocumentService,
  DocumentStatus,
  DocumentSummary,
} from './document-service.js'
import { DocumentMemberError } from './document-service.js'

interface DocumentRow {
  id: string
  collaboration_key: string
  title: string
  type: DocumentSummary['type']
  status: DocumentSummary['status']
  role: DocumentSummary['role']
  created_at: Date
  updated_at: Date
  trashed_at: Date | null
}

interface DocumentMemberRow {
  user_id: string
  user_name: string
  role: DocumentMember['role']
  created_at: Date
  updated_at: Date
}

function normalizeTitle(title: string): string {
  const normalized = title.trim()

  if (!normalized) {
    throw new TypeError('Document title must contain a non-whitespace character.')
  }

  return normalized
}

function toDocumentSummary(row: DocumentRow): DocumentSummary {
  return {
    id: row.id,
    collaborationKey: row.collaboration_key,
    title: row.title,
    type: row.type,
    status: row.status,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    trashedAt: row.trashed_at,
  }
}

function toDocumentMember(row: DocumentMemberRow): DocumentMember {
  return {
    userId: row.user_id,
    userName: row.user_name,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function assertActiveOwner(
  connection: DatabaseConnection,
  ownerId: string,
  documentId: string,
): Promise<void> {
  const rows = await connection.queryRows<{ id: string }>(
    `select d.id
     from documents d
     join document_members m
       on m.document_id = d.id
      and m.user_id = ?
      and m.role = 'owner'
     where d.id = ?
       and d.owner_id = ?
       and d.status = 'active'
     for update`,
    [ownerId, documentId, ownerId],
  )

  if (!rows[0]) {
    throw new DocumentMemberError(
      'DOCUMENT_MEMBER_MANAGE_DENIED',
      '只有文档所有者可以管理成员。',
    )
  }
}

async function listMembersWithClient(
  executor: DatabaseExecutor,
  documentId: string,
): Promise<DocumentMember[]> {
  const rows = await executor.queryRows<DocumentMemberRow>(
    `select u.user_id, u.user_name, m.role,
            m.created_at, m.updated_at
     from document_members m
     join users u on u.user_id = m.user_id
     where m.document_id = ?
     order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end,
              lower(u.user_name), u.user_id`,
    [documentId],
  )

  return rows.map(toDocumentMember)
}

async function rollbackQuietly(connection: DatabaseConnection): Promise<void> {
  try {
    await connection.rollback()
  } catch {
    // Preserve the original transaction error.
  }
}

export function createMySqlDocumentService(
  database: AppDatabase,
): DocumentService {
  return {
    async addMember(ownerId, documentId, memberUserId, role) {
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        await assertActiveOwner(connection, ownerId, documentId)

        const userRows = await connection.queryRows<{ user_id: string }>(
          'select user_id from users where user_id = ? for share',
          [memberUserId.trim()],
        )
        const user = userRows[0]

        if (!user) {
          throw new DocumentMemberError(
            'DOCUMENT_USER_NOT_FOUND',
            '未找到该工号对应的注册用户。',
          )
        }

        const existingMember = await connection.queryRows<{ user_id: string }>(
          `select user_id from document_members
           where document_id = ? and user_id = ?`,
          [documentId, user.user_id],
        )

        if (existingMember[0]) {
          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_ALREADY_EXISTS',
            '该用户已经是文档成员。',
          )
        }

        await connection.execute(
          `insert into document_members (document_id, user_id, role)
           values (?, ?, ?)`,
          [documentId, user.user_id, role],
        )

        const rows = await connection.queryRows<DocumentMemberRow>(
          `select m.user_id, u.user_name, m.role,
                  m.created_at, m.updated_at
           from document_members m
           join users u on u.user_id = m.user_id
           where m.document_id = ? and m.user_id = ?`,
          [documentId, user.user_id],
        )
        const row = rows[0]

        if (!row) throw new Error('Failed to read the new document member.')

        await connection.commit()
        return toDocumentMember(row)
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async create(
      ownerId,
      input: CreateDocumentInput,
      initialCollaborationUpdate,
    ) {
      const connection = await database.getConnection()
      const documentId = randomUUID()
      const initialSequence = initialCollaborationUpdate ? 1 : 0

      try {
        await connection.beginTransaction()
        await requireDatabaseUser(connection, ownerId)
        await connection.execute(
          `insert into documents
             (id, owner_id, collaboration_key, title, type,
              collaboration_sequence)
           values (?, ?, ?, ?, ?, ?)`,
          [
            documentId,
            ownerId,
            documentId,
            normalizeTitle(input.title),
            input.type,
            initialSequence,
          ],
        )
        await connection.execute(
          `insert into document_members (document_id, user_id, role)
           values (?, ?, 'owner')`,
          [documentId, ownerId],
        )

        if (initialCollaborationUpdate) {
          await connection.execute(
            `insert into yjs_document_updates (document_id, revision_no, \`update\`)
             values (?, ?, ?)`,
            [
              documentId,
              initialSequence,
              Buffer.from(initialCollaborationUpdate),
            ],
          )
        }

        const rows = await connection.queryRows<DocumentRow>(
          `select d.id, d.collaboration_key, d.title, d.type, d.status,
                  m.role, d.created_at, d.updated_at, d.trashed_at
           from documents d
           join document_members m
             on m.document_id = d.id and m.user_id = ?
           where d.id = ?`,
          [ownerId, documentId],
        )
        const row = rows[0]

        if (!row) throw new Error('Failed to read the created document.')

        await connection.commit()
        return toDocumentSummary(row)
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async list(userId, options = {}) {
      const status: DocumentStatus = options.status ?? 'active'
      const rows = await database.queryRows<DocumentRow>(
        `select d.id, d.collaboration_key, d.title, d.type, d.status,
                m.role, d.created_at, d.updated_at, d.trashed_at
         from document_members m
         join documents d on d.id = m.document_id
         where m.user_id = ?
           and d.status = ?
           and (? = 'active' or m.role = 'owner')
         order by d.updated_at desc, d.id`,
        [userId, status, status],
      )

      return rows.map(toDocumentSummary)
    },

    async listMembers(userId, documentId) {
      const access = await database.queryRows<{ id: string }>(
        `select d.id
         from documents d
         join document_members m on m.document_id = d.id
         where d.id = ?
           and m.user_id = ?
           and d.status = 'active'`,
        [documentId, userId],
      )

      if (!access[0]) {
        throw new DocumentMemberError(
          'DOCUMENT_MEMBER_LIST_DENIED',
          '你无法查看该文档的成员。',
        )
      }

      return listMembersWithClient(database, documentId)
    },

    async rename(userId, documentId, title) {
      const result = await database.execute(
        `update documents d
         join document_members m on m.document_id = d.id
         set d.title = ?, d.updated_at = utc_timestamp(3)
         where d.id = ?
           and m.user_id = ?
           and m.role in ('owner', 'editor')
           and d.status = 'active'`,
        [normalizeTitle(title), documentId, userId],
      )

      if (result.affectedRows === 0) return null

      const rows = await database.queryRows<DocumentRow>(
        `select d.id, d.collaboration_key, d.title, d.type, d.status,
                m.role, d.created_at, d.updated_at, d.trashed_at
         from documents d
         join document_members m on m.document_id = d.id
         where d.id = ? and m.user_id = ?`,
        [documentId, userId],
      )
      const row = rows[0]

      return row ? toDocumentSummary(row) : null
    },

    async permanentlyDelete(userId, documentId) {
      return withDatabaseTransaction(database, async (connection) => {
        // Same parent lock as member/file/version/persistence writers. Check
        // ownership with a current read, including after waiting for the lock.
        const rows = await connection.queryRows<{ id: string }>(
          `select d.id from documents d
           join document_members m on m.document_id = d.id
           where d.id = ? and m.user_id = ? and m.role = 'owner'
             and d.owner_id = ? and d.status = 'trashed'
           for update`,
          [documentId, userId, userId],
        )
        if (!rows[0]) return false

        await connection.execute('delete from document_members where document_id = ?', [documentId])
        await connection.execute('delete from document_shares where document_id = ?', [documentId])
        await connection.execute('delete from document_versions where document_id = ?', [documentId])
        await connection.execute('delete from yjs_document_updates where document_id = ?', [documentId])
        await connection.execute('delete from yjs_document_snapshots where document_id = ?', [documentId])
        // Preserve the former SET NULL behavior; physical object cleanup is
        // outside this transaction and outside this feature's scope.
        await connection.execute('update uploaded_files set document_id = null where document_id = ?', [documentId])
        const result = await connection.execute('delete from documents where id = ?', [documentId])
        return result.affectedRows === 1
      })
    },

    async restore(userId, documentId) {
      const result = await database.execute(
        `update documents d
         join document_members m on m.document_id = d.id
         set d.status = 'active', d.trashed_at = null,
             d.updated_at = utc_timestamp(3)
         where d.id = ?
           and m.user_id = ?
           and m.role = 'owner'
           and d.owner_id = ?
           and d.status = 'trashed'`,
        [documentId, userId, userId],
      )

      if (result.affectedRows === 0) return null

      const rows = await database.queryRows<DocumentRow>(
        `select d.id, d.collaboration_key, d.title, d.type, d.status,
                m.role, d.created_at, d.updated_at, d.trashed_at
         from documents d
         join document_members m on m.document_id = d.id
         where d.id = ? and m.user_id = ?`,
        [documentId, userId],
      )
      const row = rows[0]

      return row ? toDocumentSummary(row) : null
    },

    async removeMember(ownerId, documentId, memberUserId) {
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        await assertActiveOwner(connection, ownerId, documentId)
        const result = await connection.execute(
          `delete from document_members
           where document_id = ?
             and user_id = ?
             and role <> 'owner'`,
          [documentId, memberUserId],
        )

        if (result.affectedRows === 0) {
          const member = await connection.queryRows<{
            role: DocumentMember['role']
          }>(
            `select role from document_members
             where document_id = ? and user_id = ?`,
            [documentId, memberUserId],
          )

          if (member[0]?.role === 'owner') {
            throw new DocumentMemberError(
              'DOCUMENT_MEMBER_OWNER_IMMUTABLE',
              '不能移除文档所有者，请先转让所有权。',
            )
          }

          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_NOT_FOUND',
            '该用户已不是文档成员。',
          )
        }

        await connection.commit()
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async trash(userId, documentId) {
      const result = await database.execute(
        `update documents d
         join document_members m on m.document_id = d.id
         set d.status = 'trashed', d.trashed_at = utc_timestamp(3),
             d.updated_at = utc_timestamp(3)
         where d.id = ?
           and m.user_id = ?
           and m.role = 'owner'
           and d.owner_id = ?
           and d.status = 'active'`,
        [documentId, userId, userId],
      )

      if (result.affectedRows === 0) return null

      const rows = await database.queryRows<DocumentRow>(
        `select d.id, d.collaboration_key, d.title, d.type, d.status,
                m.role, d.created_at, d.updated_at, d.trashed_at
         from documents d
         join document_members m on m.document_id = d.id
         where d.id = ? and m.user_id = ?`,
        [documentId, userId],
      )
      const row = rows[0]

      return row ? toDocumentSummary(row) : null
    },

    async transferOwnership(ownerId, documentId, memberUserId) {
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        await assertActiveOwner(connection, ownerId, documentId)

        if (ownerId === memberUserId) {
          throw new DocumentMemberError(
            'DOCUMENT_OWNER_TRANSFER_TARGET_INVALID',
            '请选择其他成员接收文档所有权。',
          )
        }

        const target = await connection.queryRows<{
          role: DocumentMember['role']
        }>(
          `select role from document_members
           where document_id = ? and user_id = ?
           for update`,
          [documentId, memberUserId],
        )

        if (!target[0] || target[0].role === 'owner') {
          throw new DocumentMemberError(
            'DOCUMENT_OWNER_TRANSFER_TARGET_INVALID',
            '只能将所有权转让给当前文档的编辑者或查看者。',
          )
        }

        await requireDatabaseUser(connection, memberUserId)

        await connection.execute(
          `update document_members
           set role = case when user_id = ? then 'editor' else 'owner' end,
               updated_at = utc_timestamp(3)
           where document_id = ?
             and user_id in (?, ?)`,
          [ownerId, documentId, ownerId, memberUserId],
        )
        await connection.execute(
          `update documents
           set owner_id = ?, updated_at = utc_timestamp(3)
           where id = ?`,
          [memberUserId, documentId],
        )

        const members = await listMembersWithClient(connection, documentId)
        await connection.commit()
        return members
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },

    async updateMemberRole(
      ownerId,
      documentId,
      memberUserId,
      role: AssignableDocumentMemberRole,
    ) {
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        await assertActiveOwner(connection, ownerId, documentId)
        const member = await connection.queryRows<{
          role: DocumentMember['role']
        }>(
          `select role from document_members
           where document_id = ? and user_id = ?
           for update`,
          [documentId, memberUserId],
        )

        if (member[0]?.role === 'owner') {
          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_OWNER_IMMUTABLE',
            '不能直接修改所有者角色，请使用所有权转让。',
          )
        }

        if (!member[0]) {
          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_NOT_FOUND',
            '该用户已不是文档成员。',
          )
        }

        await connection.execute(
          `update document_members m
           set m.role = ?, m.updated_at = utc_timestamp(3)
           where m.document_id = ?
             and m.user_id = ?
             and m.role <> 'owner'`,
          [role, documentId, memberUserId],
        )

        const rows = await connection.queryRows<DocumentMemberRow>(
          `select m.user_id, u.user_name, m.role,
                  m.created_at, m.updated_at
           from document_members m
           join users u on u.user_id = m.user_id
           where m.document_id = ? and m.user_id = ?`,
          [documentId, memberUserId],
        )
        const row = rows[0]

        if (!row) throw new Error('Failed to read the updated document member.')

        await connection.commit()
        return toDocumentMember(row)
      } catch (error) {
        await rollbackQuietly(connection)
        throw error
      } finally {
        connection.release()
      }
    },
  }
}
