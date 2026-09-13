import { createHash, randomBytes, randomUUID } from 'node:crypto'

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
  AuthEmailAlreadyRegisteredError,
  type AuthenticatedUser,
  type AuthenticationGrant,
  type AuthenticationService,
  type DocumentAccess,
  type RegisterUserInput,
} from './authentication-service.js'
import { hashPassword, verifyPassword } from './password.js'

const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

interface UserRow {
  display_name: string
  email: string
  id: string
  password_hash: string
}

interface AccessRow extends UserRow {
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

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function createSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function toAuthenticatedUser(row: UserRow): AuthenticatedUser {
  return {
    id: row.id,
    displayName: row.display_name,
    email: row.email,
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
    [randomUUID(), user.id, hashSessionToken(token), expiresAt],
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
      const displayName = input.displayName.trim()

      if (!displayName) {
        throw new TypeError('displayName must contain a non-whitespace character.')
      }

      const connection = await database.getConnection()
      const passwordHash = await hashPassword(input.password)
      const user: AuthenticatedUser = {
        id: randomUUID(),
        displayName,
        email: normalizeEmail(input.email),
      }

      try {
        await connection.beginTransaction()
        await connection.execute(
          `insert into users (id, email, display_name, password_hash)
           values (?, ?, ?, ?)`,
          [user.id, user.email, user.displayName, passwordHash],
        )
        const grant = await insertSession(connection, user, sessionTtlMs)
        await connection.commit()
        return grant
      } catch (error) {
        await rollbackQuietly(connection)

        if (isUniqueViolation(error)) {
          throw new AuthEmailAlreadyRegisteredError()
        }

        throw error
      } finally {
        connection.release()
      }
    },

    async login(email, password) {
      const rows = await database.queryRows<UserRow>(
        `select id, email, display_name, password_hash
         from users
         where email = ?`,
        [normalizeEmail(email)],
      )
      const row = rows[0]
      const passwordMatches = await verifyPassword(
        password,
        row?.password_hash ?? '',
      )

      if (!row || !passwordMatches) {
        return null
      }

      return insertSession(database, toAuthenticatedUser(row), sessionTtlMs)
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
        `select u.id, u.email, u.display_name, u.password_hash
         from sessions s
         join users u on u.id = s.user_id
         where s.token_hash = ? and s.expires_at > utc_timestamp(3)`,
        [tokenHash],
      )
      return rows[0] ? toAuthenticatedUser(rows[0]) : null
    },

    async authorizeDocument(token, collaborationKey, shareToken) {
      const tokenHash = hashSessionToken(token)
      const memberRows = await database.queryRows<AccessRow>(
        `select u.id, u.email, u.display_name, u.password_hash, m.role,
                d.id as document_id, d.title, d.type,
                d.collaboration_generation
         from sessions s
         join users u on u.id = s.user_id
         join document_members m on m.user_id = u.id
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
        `select u.id, u.email, u.display_name, u.password_hash, ds.role,
                d.id as document_id, d.title, d.type,
                d.collaboration_generation
         from sessions session
         join users u on u.id = session.user_id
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
