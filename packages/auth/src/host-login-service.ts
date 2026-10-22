import { withDatabaseTransaction, type AppDatabase } from '@weaveoffice/database'
import type { AuthenticationGrant } from './authentication-service.js'
import { DEFAULT_SESSION_TTL_MS, insertMySqlSession } from './mysql-session.js'
import { hashSessionToken } from './session-token.js'

export type AuthenticationMode = 'local' | 'host' | 'hybrid'

export interface HostLoginGrant extends AuthenticationGrant {
  /** Notify every collaboration shard after commit, before issuing the new cookie. */
  revokedSessionTokenHash?: string
}

/** Deliberately trusts the caller's identity claim. Not SSO credential validation. */
export interface HostLoginService {
  login(userId: string, currentToken?: string | null): Promise<HostLoginGrant | null>
}

interface SessionRow {
  user_id: string
  expires_at: Date
  is_valid: number | string
}

export function createMySqlHostLoginService(
  database: AppDatabase,
  options: { sessionTtlMs?: number } = {},
): HostLoginService {
  const ttl = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > DEFAULT_SESSION_TTL_MS) {
    throw new TypeError('Host sessionTtlMs must be between 1 ms and 30 days.')
  }
  return {
    async login(userId, currentToken) {
      // Keep identifiers textual and case-preserving; never coerce to Number.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(userId)) {
        throw new TypeError('Invalid host userId.')
      }
      return withDatabaseTransaction(database, async connection => {
        // Canonical ID/name come from the host-aligned directory, not the bridge.
        const users = await connection.queryRows<{ user_id: string; user_name: string }>(
          'select user_name as user_id, real_name as user_name from sys_user where user_name = ? and status = 1 for share', [userId],
        )
        const user = users[0]
        if (!user) return null // A failed identity lookup must not revoke the current session.
        const tokenHash = currentToken ? hashSessionToken(currentToken) : undefined
        if (tokenHash && currentToken) {
          const rows = await connection.queryRows<SessionRow>(
            `select user_id, expires_at, expires_at > utc_timestamp(3) as is_valid
             from sessions where token_hash = ? for update`, [tokenHash],
          )
          if (rows[0]?.user_id === userId && Number(rows[0].is_valid) === 1) {
            await connection.execute(
              'update sessions set last_seen_at = utc_timestamp(3) where token_hash = ?', [tokenHash],
            )
            return { token: currentToken, expiresAt: rows[0].expires_at,
              user: { userId: user.user_id, userName: user.user_name } }
          }
          await connection.execute('delete from sessions where token_hash = ?', [tokenHash])
        }
        const grant = await insertMySqlSession(connection,
          { userId: user.user_id, userName: user.user_name }, ttl)
        // Return the supplied hash even if already deleted: retrying a failed
        // notification must still invalidate live connections using that token.
        return { ...grant, revokedSessionTokenHash: tokenHash }
      })
    },
  }
}
