import { randomUUID } from 'node:crypto'

import type { CollaborationSnapshotDescriptor, CollaborationSnapshotStore } from '@weaveoffice/collaboration-core'
import { requireDatabaseUser, withDatabaseTransaction } from '@weaveoffice/database'

import type {
  AppDatabase,
  DatabaseConnection,
  DatabaseExecutor,
} from '@weaveoffice/database'
import type {
  AddDocumentMemberInput,
  AssignableDocumentMemberRole,
  CreateDocumentInput,
  DocumentMember,
  DocumentService,
  DocumentStatus,
  DocumentSummary,
} from './document-service.js'
import { DocumentMemberError, MAX_DOCUMENT_MEMBER_BATCH_SIZE } from './document-service.js'

const MEMBER_SQL_CHUNK_SIZE = 500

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

function assertMemberBatchSize(items: readonly unknown[]): void {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_DOCUMENT_MEMBER_BATCH_SIZE) {
    throw new DocumentMemberError(
      'DOCUMENT_MEMBER_BATCH_INVALID',
      `每批必须包含 1 至 ${MAX_DOCUMENT_MEMBER_BATCH_SIZE} 名用户。`,
    )
  }
}

function normalizeMemberUserIds(values: readonly string[]): string[] {
  assertMemberBatchSize(values)
  const userIds = new Set<string>()
  return values.map((value) => {
    const userId = typeof value === 'string' ? value.trim() : ''
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(userId) ||
        userIds.has(userId)) {
      throw new DocumentMemberError(
        'DOCUMENT_MEMBER_BATCH_INVALID',
        '工号格式不正确或同一批次存在重复用户。',
      )
    }
    // Preserve identity exactly: user/member keys use MySQL ascii_bin.
    userIds.add(userId)
    return userId
  })
}

function normalizeMemberBatch(
  members: readonly AddDocumentMemberInput[],
): AddDocumentMemberInput[] {
  assertMemberBatchSize(members)
  const userIds = normalizeMemberUserIds(members.map((member) => member?.userId ?? ''))
  return members.map((member, index) => {
    if (member.role !== 'editor' && member.role !== 'viewer') {
      throw new DocumentMemberError('DOCUMENT_MEMBER_BATCH_INVALID', '角色必须是 editor 或 viewer。')
    }
    return { userId: userIds[index]!, role: member.role }
  })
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
    `select u.user_name as user_id, u.real_name as user_name, m.role,
            m.created_at, m.updated_at
     from document_members m
     join sys_user u on u.user_name = m.user_id
     where m.document_id = ?
     order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end,
              lower(u.real_name), u.user_name`,
    [documentId],
  )

  return rows.map(toDocumentMember)
}

async function readBatchMemberRoles(
  connection: DatabaseConnection,
  documentId: string,
  sortedUserIds: readonly string[],
): Promise<Map<string, DocumentMember['role']>> {
  const roles = new Map<string, DocumentMember['role']>()
  for (let start = 0; start < sortedUserIds.length; start += MEMBER_SQL_CHUNK_SIZE) {
    const ids = sortedUserIds.slice(start, start + MEMBER_SQL_CHUNK_SIZE)
    const rows = await connection.queryRows<{ user_id: string; role: DocumentMember['role'] }>(
      `select user_id, role from document_members
       where document_id = ? and user_id in (${ids.map(() => '?').join(', ')})
       order by user_id for update`,
      [documentId, ...ids],
    )
    for (const { user_id, role } of rows) roles.set(user_id, role)
  }
  return roles
}

async function readBatchMembers(
  connection: DatabaseConnection,
  documentId: string,
  sortedUserIds: readonly string[],
): Promise<Map<string, DocumentMember>> {
  const members = new Map<string, DocumentMember>()
  for (let start = 0; start < sortedUserIds.length; start += MEMBER_SQL_CHUNK_SIZE) {
    const ids = sortedUserIds.slice(start, start + MEMBER_SQL_CHUNK_SIZE)
    const rows = await connection.queryRows<DocumentMemberRow>(
      `select m.user_id, u.real_name as user_name, m.role, m.created_at, m.updated_at
       from document_members m join sys_user u on u.user_name = m.user_id
       where m.document_id = ? and m.user_id in (${ids.map(() => '?').join(', ')})`,
      [documentId, ...ids],
    )
    for (const row of rows) members.set(row.user_id, toDocumentMember(row))
  }
  return members
}

function requestedMembers(
  userIds: readonly string[],
  byId: ReadonlyMap<string, DocumentMember>,
): DocumentMember[] {
  return userIds.map((userId) => {
    const member = byId.get(userId)
    if (!member) throw new Error('Failed to read a batch document member.')
    return member
  })
}

function assertBatchOwnersImmutable(roles: ReadonlyMap<string, DocumentMember['role']>): void {
  if ([...roles.values()].some((role) => role === 'owner')) {
    throw new DocumentMemberError(
      'DOCUMENT_MEMBER_OWNER_IMMUTABLE',
      '批量修改或移除不能包含文档所有者，请使用所有权转让。',
    )
  }
}

async function rollbackQuietly(connection: DatabaseConnection): Promise<void> {
  try {
    await connection.rollback()
  } catch {
    // Preserve the original transaction error.
  }
}

export class DocumentSnapshotStorageError extends Error {
  constructor(cause: unknown) {
    super('Failed to store the initial collaboration snapshot.', { cause })
    this.name = 'DocumentSnapshotStorageError'
  }
}

export function createMySqlDocumentService(
  database: AppDatabase,
  snapshots?: Pick<CollaborationSnapshotStore, 'save' | 'delete'>,
): DocumentService {
  const removeSnapshot = async (objectKey: string): Promise<void> => {
    try {
      await snapshots!.delete({ objectKey })
    } catch {
      console.warn('Failed to clean up an unreferenced collaboration snapshot.', { objectKey })
    }
  }

  return {
    async addMembers(ownerId, documentId, members) {
      const requested = normalizeMemberBatch(members)
      return withDatabaseTransaction(database, async (connection) => {
        // Serialize with single-member writes, ownership transfer and deletion.
        await assertActiveOwner(connection, ownerId, documentId)
        const userIds = requested.map(({ userId }) => userId).sort()
        const validIds = new Set<string>()
        for (let start = 0; start < userIds.length; start += MEMBER_SQL_CHUNK_SIZE) {
          const ids = userIds.slice(start, start + MEMBER_SQL_CHUNK_SIZE)
          const users = await connection.queryRows<{ user_id: string }>(
            `select user_name as user_id from sys_user where user_name in (${ids.map(() => '?').join(', ')})
             and status = 1 order by user_name for share`,
            ids,
          )
          for (const { user_id } of users) validIds.add(user_id)
        }
        const missing = requested.filter(({ userId }) => !validIds.has(userId))
        if (missing.length > 0) {
          throw new DocumentMemberError(
            'DOCUMENT_USER_NOT_FOUND',
            `未找到 ${missing.length} 名注册用户，工号包括：${missing.slice(0, 20).map(({ userId }) => userId).join('、')}。本批未添加任何成员。`,
          )
        }

        const existingIds = await readBatchMemberRoles(connection, documentId, userIds)
        const added = requested.filter(({ userId }) => !existingIds.has(userId))
        for (let start = 0; start < added.length; start += MEMBER_SQL_CHUNK_SIZE) {
          const chunk = added.slice(start, start + MEMBER_SQL_CHUNK_SIZE)
          await connection.execute(
            `insert into document_members (document_id, user_id, role)
             values ${chunk.map(() => '(?, ?, ?)').join(', ')}`,
            chunk.flatMap(({ userId, role }) => [documentId, userId, role]),
          )
        }

        const byId = await readBatchMembers(connection, documentId, userIds)
        return {
          members: requestedMembers(requested.map(({ userId }) => userId), byId),
          addedUserIds: added.map(({ userId }) => userId),
          existingUserIds: requested.filter(({ userId }) => existingIds.has(userId))
            .map(({ userId }) => userId),
        }
      })
    },

    async updateMembers(ownerId, documentId, members) {
      const requested = normalizeMemberBatch(members)
      return withDatabaseTransaction(database, async (connection) => {
        await assertActiveOwner(connection, ownerId, documentId)
        const userIds = requested.map(({ userId }) => userId).sort()
        const roles = await readBatchMemberRoles(connection, documentId, userIds)
        assertBatchOwnersImmutable(roles)
        const missing = requested.filter(({ userId }) => !roles.has(userId))
        if (missing.length > 0) {
          throw new DocumentMemberError(
            'DOCUMENT_MEMBER_NOT_FOUND',
            `${missing.length} 名用户不是当前文档成员，工号包括：${missing.slice(0, 20).map(({ userId }) => userId).join('、')}。本批未修改任何成员。`,
          )
        }
        const changed = requested.filter(({ userId, role }) => roles.get(userId) !== role)
        // Only change differing roles; retries and no-ops preserve timestamps.
        for (const role of ['editor', 'viewer'] as const) {
          const ids = changed.filter((member) => member.role === role).map(({ userId }) => userId)
          for (let start = 0; start < ids.length; start += MEMBER_SQL_CHUNK_SIZE) {
            const chunk = ids.slice(start, start + MEMBER_SQL_CHUNK_SIZE)
            await connection.execute(
              `update document_members set role = ?, updated_at = utc_timestamp(3)
               where document_id = ? and user_id in (${chunk.map(() => '?').join(', ')})
                 and role <> 'owner'`,
              [role, documentId, ...chunk],
            )
          }
        }
        const byId = await readBatchMembers(connection, documentId, userIds)
        return {
          members: requestedMembers(requested.map(({ userId }) => userId), byId),
          updatedUserIds: changed.map(({ userId }) => userId),
          unchangedUserIds: requested.filter(({ userId, role }) => roles.get(userId) === role)
            .map(({ userId }) => userId),
        }
      })
    },

    async removeMembers(ownerId, documentId, userIds) {
      const requested = normalizeMemberUserIds(userIds)
      return withDatabaseTransaction(database, async (connection) => {
        await assertActiveOwner(connection, ownerId, documentId)
        const roles = await readBatchMemberRoles(connection, documentId, [...requested].sort())
        assertBatchOwnersImmutable(roles)
        const removedUserIds = requested.filter((userId) => roles.has(userId))
        for (let start = 0; start < removedUserIds.length; start += MEMBER_SQL_CHUNK_SIZE) {
          const chunk = removedUserIds.slice(start, start + MEMBER_SQL_CHUNK_SIZE)
          await connection.execute(
            `delete from document_members
             where document_id = ? and user_id in (${chunk.map(() => '?').join(', ')})
               and role <> 'owner'`,
            [documentId, ...chunk],
          )
        }
        return {
          removedUserIds,
          absentUserIds: requested.filter((userId) => !roles.has(userId)),
        }
      })
    },

    async addMember(ownerId, documentId, memberUserId, role) {
      const connection = await database.getConnection()

      try {
        await connection.beginTransaction()
        await assertActiveOwner(connection, ownerId, documentId)

        const userRows = await connection.queryRows<{ user_id: string }>(
          'select user_name as user_id from sys_user where user_name = ? and status = 1 for share',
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
          `select m.user_id, u.real_name as user_name, m.role,
                  m.created_at, m.updated_at
           from document_members m
           join sys_user u on u.user_name = m.user_id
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
      const documentId = randomUUID()
      const title = normalizeTitle(input.title)
      const initialSequence = initialCollaborationUpdate ? 1 : 0
      let snapshot: CollaborationSnapshotDescriptor | undefined
      if (initialCollaborationUpdate) {
        if (!snapshots) throw new Error('Import requires a collaboration snapshot store.')
        // Do not hold a pool connection or a user lock during the upload.
        try {
          snapshot = await snapshots.save({
            documentId, sequence: initialSequence, snapshot: initialCollaborationUpdate,
          })
        } catch (error) {
          throw new DocumentSnapshotStorageError(error)
        }
      }

      let created: DocumentSummary | undefined
      try {
        return await withDatabaseTransaction(database, async (connection) => {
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
              title,
              input.type,
              initialSequence,
            ],
          )
          await connection.execute(
            `insert into document_members (document_id, user_id, role)
             values (?, ?, 'owner')`,
            [documentId, ownerId],
          )

          if (snapshot) {
            await connection.execute(
              `insert into yjs_document_snapshots
                 (document_id, revision_no, object_key, byte_size, sha256, etag)
               values (?, ?, ?, ?, ?, ?)`,
              [documentId, initialSequence, snapshot.objectKey, snapshot.byteSize, snapshot.sha256, snapshot.etag],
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

          created = toDocumentSummary(row)
          return created
        })
      } catch (error) {
        if (snapshot) {
          if (created) {
            // COMMIT may have succeeded despite a lost reply. A current read on
            // a new transaction waits for that insert to resolve. If the check
            // itself fails, keep the object rather than risk deleting live data.
            const published = await withDatabaseTransaction(database, (connection) =>
              connection.queryRows<{ id: string }>(
                'select id from documents where id = ? for share', [documentId],
              ),
            )
            if (published.length) return created
          }
          await removeSnapshot(snapshot.objectKey)
        }
        throw error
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
      const removed = await withDatabaseTransaction(database, async (connection) => {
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
        if (!rows[0]) return null

        const objects = await connection.queryRows<{ object_key: string }>(
          'select object_key from yjs_document_snapshots where document_id = ? for update', [documentId],
        )
        if (objects.length && !snapshots) throw new Error('Deletion requires a collaboration snapshot store.')

        await connection.execute('delete from document_members where document_id = ?', [documentId])
        await connection.execute('delete from document_shares where document_id = ?', [documentId])
        await connection.execute('delete from document_versions where document_id = ?', [documentId])
        await connection.execute('delete from yjs_document_updates where document_id = ?', [documentId])
        await connection.execute('delete from yjs_document_snapshots where document_id = ?', [documentId])
        // Ordinary uploaded files keep their existing SET NULL lifecycle.
        await connection.execute('update uploaded_files set document_id = null where document_id = ?', [documentId])
        const result = await connection.execute('delete from documents where id = ?', [documentId])
        if (result.affectedRows !== 1) throw new Error('Failed to delete the locked document.')
        return objects
      })
      if (!removed) return false
      await Promise.all(removed.map(({ object_key }) => removeSnapshot(object_key)))
      return true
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
          `select m.user_id, u.real_name as user_name, m.role,
                  m.created_at, m.updated_at
           from document_members m
           join sys_user u on u.user_name = m.user_id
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
