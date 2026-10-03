import { hashSessionToken, readSessionToken } from '@weaveoffice/auth'
import {
  DOCUMENT_ACCESS_CHANGED_CLOSE_CODE,
  DOCUMENT_ACCESS_CHANGED_CLOSE_REASON,
  type CollaborationAccessRefresh,
} from '@weaveoffice/shared'
import type { WebSocket } from 'ws'
import type {
  CollaborationConnectionAuthorization,
  CollaborationConnectionContext,
  CollaborationServerOptions,
} from './main.js'

const AUTHORIZATION_TIMEOUT_MS = 5_000
const MAX_TIMER_DELAY_MS = 2_147_483_647
type Authorization = boolean | CollaborationConnectionAuthorization

interface Connection {
  websocket: WebSocket
  context: CollaborationConnectionContext
  authorization: CollaborationConnectionAuthorization
  checking: boolean
  revision: number
  closed: boolean
  timer?: ReturnType<typeof setTimeout>
}

export function isCollaborationAccessRefresh(value: unknown): value is CollaborationAccessRefresh {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const body = value as Record<string, unknown>
  if ('sessionTokenHash' in body) {
    return Object.keys(body).length === 1 && typeof body.sessionTokenHash === 'string' &&
      /^[a-f0-9]{64}$/u.test(body.sessionTokenHash)
  }
  return Object.keys(body).every((key) => key === 'documentId' || key === 'userIds') &&
    typeof body.documentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(body.documentId) &&
    (body.userIds === undefined || (Array.isArray(body.userIds) && body.userIds.length > 0 &&
      body.userIds.length <= 100 && body.userIds.every((id) => typeof id === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(id))))
}

/** Event/expiry driven only. The input path consults memory, never MySQL. */
export function createConnectionAccessController(
  authorize: CollaborationServerOptions['authorize'],
  closeConnection: (websocket: WebSocket, code: number, reason: string) => void,
) {
  const rooms = new Map<string, Set<Connection>>()
  const admissions = new Map<{ revision: number }, CollaborationConnectionContext>()
  let disposed = false

  const check = async (context: CollaborationConnectionContext): Promise<Authorization> => {
    if (!authorize) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        Promise.resolve().then(() => authorize(context)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Connection authorization timed out.')), AUTHORIZATION_TIMEOUT_MS)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const close = (connection: Connection): void => {
    if (connection.closed) return
    connection.closed = true
    connection.checking = true
    if (connection.timer) clearTimeout(connection.timer)
    closeConnection(connection.websocket, DOCUMENT_ACCESS_CHANGED_CLOSE_CODE, DOCUMENT_ACCESS_CHANGED_CLOSE_REASON)
  }

  const scheduleExpiry = (connection: Connection): void => {
    if (connection.timer) clearTimeout(connection.timer)
    const expiresAt = connection.authorization.expiresAt
    if (expiresAt === undefined || connection.closed || disposed) return
    const remaining = expiresAt - Date.now()
    if (!Number.isFinite(expiresAt) || remaining <= 0) {
      close(connection)
      return
    }
    connection.timer = setTimeout(() => {
      if (expiresAt > Date.now()) scheduleExpiry(connection)
      else {
        connection.checking = true
        connection.revision += 1
        void recheck(connection).catch(() => {
          console.error('Failed to reauthorize an expired collaboration connection; connection closed.')
        })
      }
    }, Math.min(remaining, MAX_TIMER_DELAY_MS))
    connection.timer.unref()
  }

  const recheck = async (connection: Connection): Promise<void> => {
    const revision = connection.revision
    try {
      const result = await check(connection.context)
      if (disposed || connection.closed || revision !== connection.revision) return
      const previous = connection.authorization
      if (!result || (typeof result === 'object' && (
        result.canWrite !== previous.canWrite || result.role !== previous.role ||
        result.userId !== previous.userId ||
        result.collaborationGeneration !== previous.collaborationGeneration
      )) || (result === true && !previous.canWrite)) {
        close(connection)
        return
      }
      if (typeof result === 'object') connection.authorization = result
      connection.checking = false
      scheduleExpiry(connection)
    } catch (error) {
      // Database faults are not proof that the old grant remains valid.
      if (!disposed && revision === connection.revision) close(connection)
      throw error
    }
  }

  return {
    check,
    beginAdmission(context: CollaborationConnectionContext) {
      const admission = { revision: 0 }
      admissions.set(admission, context)
      return admission
    },
    endAdmission(admission: { revision: number }) { admissions.delete(admission) },
    add(websocket: WebSocket, context: CollaborationConnectionContext, authorization: Authorization) {
      const connection: Connection = {
        websocket, context,
        authorization: typeof authorization === 'object' ? authorization : { canWrite: authorization },
        checking: false, revision: 0, closed: false,
      }
      let connections = rooms.get(context.roomName)
      if (!connections) rooms.set(context.roomName, connections = new Set())
      connections.add(connection)
      websocket.once('close', () => {
        connection.closed = true
        if (connection.timer) clearTimeout(connection.timer)
        connections.delete(connection)
        if (connections.size === 0) rooms.delete(context.roomName)
      })
      scheduleExpiry(connection)
      return {
        isActive: () => !connection.closed && !connection.checking,
        canWrite() {
          if (connection.closed || disposed || !connection.authorization.canWrite) return false
          if (connection.checking || (connection.authorization.expiresAt !== undefined &&
            connection.authorization.expiresAt <= Date.now())) {
            // Never silently drop a local Yjs update and then resume that same client
            // (its subsequent updates could depend on the rejected clock interval).
            close(connection)
            return false
          }
          return true
        },
      }
    },
    async refresh(event: CollaborationAccessRefresh): Promise<number> {
      if (disposed || !authorize) throw new Error('Connection authorization unavailable.')
      // In-flight handshakes must not admit a pre-notification grant after the
      // persisted-room await. Do not retain revisions for inactive rooms/users.
      for (const [admission, context] of admissions) {
        const matches = 'documentId' in event ? context.documentId.toLowerCase() === event.documentId.toLowerCase() :
          hashSessionToken(readSessionToken(context.request.headers.cookie) ?? '') === event.sessionTokenHash
        if (matches) admission.revision += 1
      }
      const candidates = 'documentId' in event
        ? [...rooms.values()].filter((connections) =>
          connections.values().next().value?.context.documentId.toLowerCase() === event.documentId.toLowerCase())
          .flatMap((connections) => [...connections])
        : [...rooms.values()].flatMap((connections) => [...connections])
      const targets = [...candidates].filter((connection) => !connection.closed && (
        'documentId' in event ? !event.userIds || !connection.authorization.userId ||
          event.userIds.some((id) => id.toLowerCase() === connection.authorization.userId?.toLowerCase()) :
          connection.authorization.sessionTokenHash === event.sessionTokenHash
      ))
      for (const connection of targets) {
        connection.checking = true
        connection.revision += 1
      }
      const results = await Promise.allSettled(targets.map(recheck))
      if (results.some((result) => result.status === 'rejected')) throw new Error('Connection reauthorization failed.')
      return targets.length
    },
    dispose() {
      disposed = true
      admissions.clear()
      for (const connections of rooms.values()) {
        for (const connection of connections) if (connection.timer) clearTimeout(connection.timer)
      }
      rooms.clear()
    },
  }
}
