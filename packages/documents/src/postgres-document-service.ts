import { randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import type { AppDatabase } from '@weaveoffice/database'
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
  display_name: string
  email: string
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

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function toDocumentMember(row: DocumentMemberRow): DocumentMember {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function assertActiveOwner(
  client: PoolClient,
  ownerId: string,
  documentId: string,
): Promise<void> {
  const result = await client.query<{ id: string }>(
    `select d.id
     from documents d
     join document_members m
       on m.document_id = d.id
      and m.user_id = $2
      and m.role = 'owner'
     where d.id = $1
       and d.owner_id = $2
       and d.status = 'active'
     for update of d`,
    [documentId, ownerId],
  )

  if (!result.rows[0]) {
    throw new DocumentMemberError(
      'DOCUMENT_MEMBER_MANAGE_DENIED',
      '只有文档所有者可以管理成员。',
    )
  }
}

async function listMembersWithClient(
  client: PoolClient,
  documentId: string,
): Promise<DocumentMember[]> {
  const result = await client.query<DocumentMemberRow>(
    `select u.id as user_id, u.display_name, u.email, m.role,
            m.created_at, m.updated_at
     from document_members m
     join users u on u.id = m.user_id
     where m.document_id = $1
     order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end,
              lower(u.display_name), u.id`,
    [documentId],
  )

  return result.rows.map(toDocumentMember)
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('rollback')
  } catch {
    // Preserve the original transaction error.
  }
}

export function createPostgresDocumentService(
  database: AppDatabase,
): DocumentService {
  return {
    async addMember(ownerId, documentId, email, role) {
      const client = await database.pool.connect()

      try {
        await client.query('begin')
        await assertActiveOwner(client, ownerId, documentId)

        const userResult = await client.query<{ id: string }>(
          'select id from users where email = $1',
          [normalizeEmail(email)],
        )
        const user = userResult.rows[0]

        if (!user) {
          throw new DocumentMemberError(
            'DOCUMENT_USER_NOT_FOUND',
            '未找到该邮箱对应的注册用户。',
          )
        }

        const result = await client.query<DocumentMemberRow>(
          `with inserted as (
             insert into document_members (document_id, user_id, role)
             values ($1, $2, $3)
             on conflict (document_id, user_id) do nothing
             returning user_id, role, created_at, updated_at
           )
           select i.user_id, u.display_name, u.email, i.role,
                  i.created_at, i.updated_at
           from inserted i
           join users u on u.id = i.user_id`,
          [documentId, user.id, role],
        )
        const row = result.rows[0]

        if (!row) {
          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_ALREADY_EXISTS',
            '该用户已经是文档成员。',
          )
        }

        await client.query('commit')
        return toDocumentMember(row)
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },

    async create(
      ownerId,
      input: CreateDocumentInput,
      initialCollaborationUpdate,
    ) {
      const client = await database.pool.connect()
      const documentId = randomUUID()
      const initialSequence = initialCollaborationUpdate ? 1 : 0

      try {
        await client.query('begin')
        const result = await client.query<DocumentRow>(
          `with created_document as (
             insert into documents
               (id, owner_id, collaboration_key, title, type,
                collaboration_sequence)
             values ($1, $2, $3, $4, $5, $6)
             returning id, collaboration_key, title, type, status,
                       created_at, updated_at, trashed_at
           ), created_membership as (
             insert into document_members (document_id, user_id, role)
             values ($1, $2, 'owner')
             returning role
           )
           select d.id, d.collaboration_key, d.title, d.type, d.status,
                  m.role, d.created_at, d.updated_at, d.trashed_at
           from created_document d
           cross join created_membership m`,
          [
            documentId,
            ownerId,
            documentId,
            normalizeTitle(input.title),
            input.type,
            initialSequence,
          ],
        )
        const row = result.rows[0]

        if (!row) {
          throw new Error('Failed to create the document and owner membership.')
        }

        if (initialCollaborationUpdate) {
          await client.query(
            `insert into yjs_document_updates (document_id, sequence, update)
             values ($1, $2, $3)`,
            [
              documentId,
              initialSequence,
              Buffer.from(initialCollaborationUpdate),
            ],
          )
        }

        await client.query('commit')
        return toDocumentSummary(row)
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },

    async list(userId, options = {}) {
      const status: DocumentStatus = options.status ?? 'active'
      const result = await database.pool.query<DocumentRow>(
        `select d.id, d.collaboration_key, d.title, d.type, d.status,
                m.role, d.created_at, d.updated_at, d.trashed_at
         from document_members m
         join documents d on d.id = m.document_id
         where m.user_id = $1
           and d.status = $2
           and ($2 = 'active' or m.role = 'owner')
         order by d.updated_at desc, d.id`,
        [userId, status],
      )

      return result.rows.map(toDocumentSummary)
    },

    async listMembers(userId, documentId) {
      const access = await database.pool.query<{ id: string }>(
        `select d.id
         from documents d
         join document_members m on m.document_id = d.id
         where d.id = $1
           and m.user_id = $2
           and d.status = 'active'`,
        [documentId, userId],
      )

      if (!access.rows[0]) {
        throw new DocumentMemberError(
          'DOCUMENT_MEMBER_LIST_DENIED',
          '你无法查看该文档的成员。',
        )
      }

      const client = await database.pool.connect()
      try {
        return await listMembersWithClient(client, documentId)
      } finally {
        client.release()
      }
    },

    async rename(userId, documentId, title) {
      const result = await database.pool.query<DocumentRow>(
        `update documents d
         set title = $3, updated_at = now()
         from document_members m
         where d.id = $1
           and m.document_id = d.id
           and m.user_id = $2
           and m.role in ('owner', 'editor')
           and d.status = 'active'
         returning d.id, d.collaboration_key, d.title, d.type, d.status,
                   m.role, d.created_at, d.updated_at, d.trashed_at`,
        [documentId, userId, normalizeTitle(title)],
      )
      const row = result.rows[0]

      return row ? toDocumentSummary(row) : null
    },

    async permanentlyDelete(userId, documentId) {
      const result = await database.pool.query<{ id: string }>(
        `delete from documents d
         using document_members m
         where d.id = $1
           and m.document_id = d.id
           and m.user_id = $2
           and m.role = 'owner'
           and d.owner_id = $2
           and d.status = 'trashed'
         returning d.id`,
        [documentId, userId],
      )

      return result.rowCount === 1
    },

    async restore(userId, documentId) {
      const result = await database.pool.query<DocumentRow>(
        `update documents d
         set status = 'active', trashed_at = null, updated_at = now()
         from document_members m
         where d.id = $1
           and m.document_id = d.id
           and m.user_id = $2
           and m.role = 'owner'
           and d.owner_id = $2
           and d.status = 'trashed'
         returning d.id, d.collaboration_key, d.title, d.type, d.status,
                   m.role, d.created_at, d.updated_at, d.trashed_at`,
        [documentId, userId],
      )
      const row = result.rows[0]

      return row ? toDocumentSummary(row) : null
    },

    async removeMember(ownerId, documentId, memberUserId) {
      const client = await database.pool.connect()

      try {
        await client.query('begin')
        await assertActiveOwner(client, ownerId, documentId)
        const result = await client.query<{ role: DocumentMember['role'] }>(
          `delete from document_members
           where document_id = $1
             and user_id = $2
             and role <> 'owner'
           returning role`,
          [documentId, memberUserId],
        )

        if (!result.rows[0]) {
          const member = await client.query<{ role: DocumentMember['role'] }>(
            `select role from document_members
             where document_id = $1 and user_id = $2`,
            [documentId, memberUserId],
          )

          if (member.rows[0]?.role === 'owner') {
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

        await client.query('commit')
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },

    async trash(userId, documentId) {
      const result = await database.pool.query<DocumentRow>(
        `update documents d
         set status = 'trashed', trashed_at = now(), updated_at = now()
         from document_members m
         where d.id = $1
           and m.document_id = d.id
           and m.user_id = $2
           and m.role = 'owner'
           and d.owner_id = $2
           and d.status = 'active'
         returning d.id, d.collaboration_key, d.title, d.type, d.status,
                   m.role, d.created_at, d.updated_at, d.trashed_at`,
        [documentId, userId],
      )
      const row = result.rows[0]

      return row ? toDocumentSummary(row) : null
    },

    async transferOwnership(ownerId, documentId, memberUserId) {
      const client = await database.pool.connect()

      try {
        await client.query('begin')
        await assertActiveOwner(client, ownerId, documentId)

        if (ownerId === memberUserId) {
          throw new DocumentMemberError(
            'DOCUMENT_OWNER_TRANSFER_TARGET_INVALID',
            '请选择其他成员接收文档所有权。',
          )
        }

        const target = await client.query<{ role: DocumentMember['role'] }>(
          `select role from document_members
           where document_id = $1 and user_id = $2
           for update`,
          [documentId, memberUserId],
        )

        if (!target.rows[0] || target.rows[0].role === 'owner') {
          throw new DocumentMemberError(
            'DOCUMENT_OWNER_TRANSFER_TARGET_INVALID',
            '只能将所有权转让给当前文档的编辑者或查看者。',
          )
        }

        await client.query(
          `update document_members
           set role = case when user_id = $2 then 'editor'::document_member_role
                           else 'owner'::document_member_role end,
               updated_at = now()
           where document_id = $1
             and user_id in ($2, $3)`,
          [documentId, ownerId, memberUserId],
        )
        await client.query(
          `update documents
           set owner_id = $2, updated_at = now()
           where id = $1`,
          [documentId, memberUserId],
        )

        const members = await listMembersWithClient(client, documentId)
        await client.query('commit')
        return members
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },

    async updateMemberRole(
      ownerId,
      documentId,
      memberUserId,
      role: AssignableDocumentMemberRole,
    ) {
      const client = await database.pool.connect()

      try {
        await client.query('begin')
        await assertActiveOwner(client, ownerId, documentId)
        const result = await client.query<DocumentMemberRow>(
          `update document_members m
           set role = $3, updated_at = now()
           from users u
           where m.document_id = $1
             and m.user_id = $2
             and m.role <> 'owner'
             and u.id = m.user_id
           returning m.user_id, u.display_name, u.email, m.role,
                     m.created_at, m.updated_at`,
          [documentId, memberUserId, role],
        )
        const row = result.rows[0]

        if (!row) {
          const member = await client.query<{ role: DocumentMember['role'] }>(
            `select role from document_members
             where document_id = $1 and user_id = $2`,
            [documentId, memberUserId],
          )

          if (member.rows[0]?.role === 'owner') {
            throw new DocumentMemberError(
              'DOCUMENT_MEMBER_OWNER_IMMUTABLE',
              '不能直接修改所有者角色，请使用所有权转让。',
            )
          }

          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_NOT_FOUND',
            '该用户已不是文档成员。',
          )
        }

        await client.query('commit')
        return toDocumentMember(row)
      } catch (error) {
        await rollbackQuietly(client)
        throw error
      } finally {
        client.release()
      }
    },
  }
}
