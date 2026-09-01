import { createHash, randomBytes } from 'node:crypto'

import type { PoolClient, QueryResult, QueryResultRow } from 'pg'

import type { AppDatabase } from '@weaveoffice/database'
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
  document_id: string
  role: DocumentAccess['role']
  title: string
  type: DocumentAccess['document']['type']
}

interface Queryable {
  query<T extends QueryResultRow>(
    query: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>
}

export interface PostgresAuthenticationServiceOptions {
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
    error.code === '23505'
  )
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('rollback')
  } catch {
    // Preserve the original transaction error.
  }
}

async function insertSession(
  queryable: Queryable,
  user: AuthenticatedUser,
  sessionTtlMs: number,
): Promise<AuthenticationGrant> {
  const token = createSessionToken()
  const expiresAt = new Date(Date.now() + sessionTtlMs)

  await queryable.query(
    `insert into sessions (user_id, token_hash, expires_at)
     values ($1, $2, $3)`,
    [user.id, hashSessionToken(token), expiresAt],
  )

  return { expiresAt, token, user }
}

export function createPostgresAuthenticationService(
  database: AppDatabase,
  options: PostgresAuthenticationServiceOptions = {},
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

      const client = await database.pool.connect()
      const passwordHash = await hashPassword(input.password)

      try {
        await client.query('begin')
        const result = await client.query<UserRow>(
          `insert into users (email, display_name, password_hash)
           values ($1, $2, $3)
           returning id, email, display_name, password_hash`,
          [normalizeEmail(input.email), displayName, passwordHash],
        )
        const row = result.rows[0]

        if (!row) {
          throw new Error('Failed to create the registered user.')
        }

        const grant = await insertSession(
          client,
          toAuthenticatedUser(row),
          sessionTtlMs,
        )
        await client.query('commit')
        return grant
      } catch (error) {
        await rollbackQuietly(client)

        if (isUniqueViolation(error)) {
          throw new AuthEmailAlreadyRegisteredError()
        }

        throw error
      } finally {
        client.release()
      }
    },

    async login(email, password) {
      const result = await database.pool.query<UserRow>(
        `select id, email, display_name, password_hash
         from users
         where email = $1`,
        [normalizeEmail(email)],
      )
      const row = result.rows[0]
      const passwordMatches = await verifyPassword(
        password,
        row?.password_hash ?? '',
      )

      if (!row || !passwordMatches) {
        return null
      }

      return insertSession(database.pool, toAuthenticatedUser(row), sessionTtlMs)
    },

    async authenticate(token) {
      const result = await database.pool.query<UserRow>(
        `update sessions s
         set last_seen_at = now()
         from users u
         where s.user_id = u.id
           and s.token_hash = $1
           and s.expires_at > now()
         returning u.id, u.email, u.display_name, u.password_hash`,
        [hashSessionToken(token)],
      )
      const row = result.rows[0]

      return row ? toAuthenticatedUser(row) : null
    },

    async authorizeDocument(token, collaborationKey, shareToken) {
      const memberResult = await database.pool.query<AccessRow>(
        `select u.id, u.email, u.display_name, u.password_hash, m.role,
                d.id as document_id, d.title, d.type
         from sessions s
         join users u on u.id = s.user_id
         join document_members m on m.user_id = u.id
         join documents d on d.id = m.document_id
         where s.token_hash = $1
           and s.expires_at > now()
           and d.collaboration_key = $2
           and d.status = 'active'`,
        [hashSessionToken(token), collaborationKey],
      )
      const memberRow = memberResult.rows[0]

      if (memberRow) {
        return {
          document: {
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

      const shareResult = await database.pool.query<AccessRow>(
        `select u.id, u.email, u.display_name, u.password_hash, s.role,
                d.id as document_id, d.title, d.type
         from sessions session
         join users u on u.id = session.user_id
         join documents d on d.collaboration_key = $2
         join document_shares s on s.document_id = d.id
         where session.token_hash = $1
           and session.expires_at > now()
           and s.token_hash = $3
           and s.revoked_at is null
           and s.password_hash is null
           and (s.expires_at is null or s.expires_at > now())
           and d.status = 'active'`,
        [
          hashSessionToken(token),
          collaborationKey,
          hashDocumentShareToken(shareToken),
        ],
      )
      const shareRow = shareResult.rows[0]

      return shareRow
        ? {
            document: {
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
      await database.pool.query('delete from sessions where token_hash = $1', [
        hashSessionToken(token),
      ])
    },
  }
}
