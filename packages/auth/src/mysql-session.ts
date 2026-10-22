import { randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseExecutor } from '@weaveoffice/database'
import type { AuthenticatedUser, AuthenticationGrant } from './authentication-service.js'
import { hashSessionToken } from './session-token.js'

export const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export async function insertMySqlSession(
  executor: DatabaseExecutor,
  user: AuthenticatedUser,
  sessionTtlMs: number,
): Promise<AuthenticationGrant> {
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + sessionTtlMs)
  await executor.execute(
    `insert into sessions (id, user_id, token_hash, expires_at)
     values (?, ?, ?, ?)`,
    [randomUUID(), user.userId, hashSessionToken(token), expiresAt],
  )
  return { expiresAt, token, user }
}
