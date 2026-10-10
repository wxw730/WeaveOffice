import { randomBytes, randomUUID } from 'node:crypto'

import { withDatabaseTransaction } from '@weaveoffice/database'

import type {
  AppDatabase,
  DatabaseConnection,
  DatabaseExecutor,
} from '@weaveoffice/database'
import {
  hashDocumentShareToken,
  isValidDocumentShareToken,
} from '@weaveoffice/sharing'
import {
  AuthUserIdAlreadyRegisteredError,
  type AuthenticatedUser,
  type AuthenticationGrant,
  type AuthenticationService,
  type DocumentAccess,
  type RegisterUserInput,
} from './authentication-service.js'
import { hashPassword, verifyPassword } from './password.js'
import { hashSessionToken } from './session-token.js'

const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

interface UserRow {
  user_id: string
  user_name: string
  password_hash: string
}

interface AccessRow extends UserRow {
  session_expires_at: Date
  share_expires_at?: Date | null
  collaboration_generation: number | string
  document_id: string
  role: DocumentAccess['role']
  title: string
  type: DocumentAccess['document']['type']
}

function parseCollaborationGeneration(value: number | string): number {
  const generation = Number(value)
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new RangeError(`Invalid collaboration generation: ${value}`)
  }
  return generation
}

export interface MySqlAuthenticationServiceOptions {
  sessionTtlMs?: number
}

function normalizeUserId(userId: string): string {
  return userId.trim()
}

function createSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

function toAuthenticatedUser(row: UserRow): AuthenticatedUser {
  return {
    userId: row.user_id,
    userName: row.user_name,
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ER_DUP_ENTRY'
  )
}

async function rollbackQuietly(connection: DatabaseConnection): Promise<void> {
  try {
    await connection.rollback()
  } catch {
    // Preserve the original transaction error.
  }
}

async function insertSession(
  executor: DatabaseExecutor,
  user: AuthenticatedUser,
  sessionTtlMs: number,
): Promise<AuthenticationGrant> {
  const token = createSessionToken()
  const expiresAt = new Date(Date.now() + sessionTtlMs)

  await executor.execute(
    `insert into sessions (id, user_id, token_hash, expires_at)
     values (?, ?, ?, ?)`,
    [randomUUID(), user.userId, hashSessionToken(token), expiresAt],
  )

  return { expiresAt, token, user }
}

export function createMySqlAuthenticationService(
  database: AppDatabase,
  options: MySqlAuthenticationServiceOptions = {},
): AuthenticationService {
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS

  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) {
    throw new TypeError('sessionTtlMs must be a positive safe integer.')
  }

  return {
    async register(input: RegisterUserInput) {
      const userName = input.userName.trim()
      const userId = normalizeUserId(input.userId)

      if (!userName) {
        throw new TypeError('userName must contain a non-whitespace character.')
      }
      if (!userId) {
        throw new TypeError('userId must contain a non-whitespace character.')
      }

      const connection = await database.getConnection()
      const passwordHash = await hashPassword(input.password)
      const user: AuthenticatedUser = {
        userId,
        userName,
      }

      try {
        await connection.beginTransaction()
        await connection.execute(
          `insert into users (user_id, user_name, password_hash)
           values (?, ?, ?)`,
          [user.userId, user.userName, passwordHash],
        )
        const grant = await insertSession(connection, user, sessionTtlMs)
        await connection.commit()
        return grant
      } catch (error) {
        await rollbackQuietly(connection)

        if (isUniqueViolation(error)) {
          throw new AuthUserIdAlreadyRegisteredError()
        }

        throw error
      } finally {
        connection.release()
      }
    },

    async login(userId, password) {
      const rows = await database.queryRows<UserRow>(
        `select user_id, user_name, password_hash
         from users
         where user_id = ?`,
        [normalizeUserId(userId)],
      )
      const row = rows[0]
      const passwordMatches = await verifyPassword(
        password,
        row?.password_hash ?? '',
      )

      if (!row || !passwordMatches) {
        return null
      }

      // Password hashing stays outside the short transaction. Recheck the
      // verified record before creating a session now that there is no FK.
      return withDatabaseTransaction(database, async (connection) => {
        const current = await connection.queryRows<UserRow>(
          'select user_id, user_name, password_hash from users where user_id = ? for share',
          [row.user_id],
        )
        if (!current[0] || current[0].password_hash !== row.password_hash) return null
        return insertSession(connection, toAuthenticatedUser(current[0]), sessionTtlMs)
      })
    },

    async authenticate(token) {
      const tokenHash = hashSessionToken(token)
      const updated = await database.execute(
        `update sessions
         set last_seen_at = utc_timestamp(3)
         where token_hash = ? and expires_at > utc_timestamp(3)`,
        [tokenHash],
      )

      if (updated.affectedRows === 0) {
        return null
      }

      const rows = await database.queryRows<UserRow>(
        `select u.user_id, u.user_name, u.password_hash
         from sessions s
         join users u on u.user_id = s.user_id
         where s.token_hash = ? and s.expires_at > utc_timestamp(3)`,
        [tokenHash],
      )
      return rows[0] ? toAuthenticatedUser(rows[0]) : null
    },

    async authorizeDocument(token, collaborationKey, shareToken) {
      const tokenHash = hashSessionToken(token)
      const memberRows = await database.queryRows<AccessRow>(
        `select u.user_id, u.user_name, u.password_hash, m.role,
                d.id as document_id, d.title, d.type,
                d.collaboration_generation, s.expires_at as session_expires_at
         from sessions s
         join users u on u.user_id = s.user_id
         join document_members m on m.user_id = u.user_id
         join documents d on d.id = m.document_id
         where s.token_hash = ?
           and s.expires_at > utc_timestamp(3)
           and d.collaboration_key = ?
           and d.status = 'active'`,
        [tokenHash, collaborationKey],
      )
      const memberRow = memberRows[0]

      if (memberRow) {
        return {
          expiresAt: memberRow.session_expires_at,
          document: {
            collaborationGeneration: parseCollaborationGeneration(
              memberRow.collaboration_generation,
            ),
            id: memberRow.document_id,
            title: memberRow.title,
            type: memberRow.type,
          },
          role: memberRow.role,
          user: toAuthenticatedUser(memberRow),
        }
      }

      if (!shareToken || !isValidDocumentShareToken(shareToken)) {
        return null
      }

      const shareRows = await database.queryRows<AccessRow>(
        `select u.user_id, u.user_name, u.password_hash, ds.role,
                d.id as document_id, d.title, d.type,
                d.collaboration_generation, session.expires_at as session_expires_at,
                ds.expires_at as share_expires_at
         from sessions session
         join users u on u.user_id = session.user_id
         join documents d on d.collaboration_key = ?
         join document_shares ds on ds.document_id = d.id
         where session.token_hash = ?
           and session.expires_at > utc_timestamp(3)
           and ds.token_hash = ?
           and ds.revoked_at is null
           and ds.password_hash is null
           and (ds.expires_at is null or ds.expires_at > utc_timestamp(3))
           and d.status = 'active'`,
        [collaborationKey, tokenHash, hashDocumentShareToken(shareToken)],
      )
      const shareRow = shareRows[0]

      return shareRow
        ? {
            expiresAt: shareRow.share_expires_at &&
              shareRow.share_expires_at < shareRow.session_expires_at
                ? shareRow.share_expires_at
                : shareRow.session_expires_at,
            document: {
              collaborationGeneration: parseCollaborationGeneration(
                shareRow.collaboration_generation,
              ),
              id: shareRow.document_id,
              title: shareRow.title,
              type: shareRow.type,
            },
            role: shareRow.role,
            user: toAuthenticatedUser(shareRow),
          }
        : null
    },

    async logout(token) {
      await database.execute('delete from sessions where token_hash = ?', [
        hashSessionToken(token),
      ])
    },
  }
}
