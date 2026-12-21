import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

import { docs } from '@y/websocket-server/utils'
import { createBroadcastRooms } from './broadcast-room.js'
import { recordServerClose } from './socket-diagnostics.js'
import { WebSocketServer, type WebSocket } from 'ws'
import * as Y from 'yjs'

import {
  createCollaborationRoomPersistence,
  createLeveldbCollaborationPersistence,
  createMySqlCollaborationPersistence,
  createObjectStorageCollaborationSnapshotStore,
  DEFAULT_COLLABORATION_COMPACTION_THRESHOLD,
  CollaborationDocumentNotFoundError,
  type CollaborationPersistence,
  type CollaborationPersistenceLimits,
  createCollaborationShardRing,
  readCollaborationShards,
  type FixedCollaborationShard,
} from '@weaveoffice/collaboration-core'
import { createMySqlAuthenticationService } from '@weaveoffice/auth'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'
import {
  COLLABORATION_WEBSOCKET_PATH,
  DOCUMENT_VERSION_RESTORED_CLOSE_CODE,
  DOCUMENT_VERSION_RESTORED_CLOSE_REASON,
  DOCUMENT_ACCESS_CHANGED_CLOSE_CODE,
  DOCUMENT_ACCESS_CHANGED_CLOSE_REASON,
  createCollaborationRoomName,
  parseCollaborationRoomName,
  getCollaborationRoomKey,
} from '@weaveoffice/shared'

import {
  DEFAULT_WEBSOCKET_COMPRESSION_ENABLED,
  DEFAULT_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES,
  parseCollaborationCompactionThreshold,
  parseCollaborationPersistenceMode,
  parseWebSocketCompressionEnabled,
  parseWebSocketCompressionThreshold,
  prepareCollaborationDataDirectory,
  readCollaborationInternalToken,
  readCollaborationPersistenceLimits,
  readCollaborationSnapshotRequestTimeout,
  readCollaborationCompactionSettings,
} from './config.js'
import { setupGuardedWebSocketConnection, sendPersistenceStatus, closeGuardedConnection, sendExportConfirmation } from './read-only-websocket-connection.js'
import { createSessionDocumentAuthorizer } from './session-document-authorizer.js'
import { createConnectionAccessController, isCollaborationAccessRefresh } from './connection-access-controller.js'

const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_PORT = 1234
const DEFAULT_IDLE_ROOM_TIMEOUT_MS = 5 * 60 * 1000
const MAX_WEBSOCKET_PAYLOAD_BYTES = 10 * 1024 * 1024
const MAX_VERSION_SNAPSHOT_BYTES = 100 * 1024 * 1024

export interface CollaborationConnectionContext {
  documentId: string
  request: IncomingMessage
  requestedGeneration?: number
  requestedRole?: CollaborationConnectionAuthorization['role']
  roomName: string
}

export interface CollaborationServerOptions {
  host?: string
  port?: number
  idleRoomTimeoutMs?: number
  persistence?: CollaborationPersistence
  compactAfterUpdates?: number
  compactionMaxConcurrency?: number
  persistenceLimits?: Partial<CollaborationPersistenceLimits>
  websocketCompression?: boolean
  websocketCompressionThresholdBytes?: number
  internalToken?: string
  fixedShard?: FixedCollaborationShard
  authorize?: (
    context: CollaborationConnectionContext,
  ) =>
    | boolean
    | CollaborationConnectionAuthorization
    | Promise<boolean | CollaborationConnectionAuthorization>
}

export interface CollaborationConnectionAuthorization {
  canWrite: boolean
  collaborationGeneration?: number
  userId?: string
  role?: 'owner' | 'editor' | 'viewer'
  sessionTokenHash?: string
  expiresAt?: number
}

export interface CollaborationServerAddress {
  host: string
  port: number
}

export interface CollaborationServer {
  listen(): Promise<CollaborationServerAddress>
  getMetrics(): CollaborationServerMetrics
  close(): Promise<void>
}

export interface CollaborationServerMetrics {
  runtime: {
    cpuSystemMicros: number
    cpuUserMicros: number
    heapUsedBytes: number
    residentSetBytes: number
    uptimeSeconds: number
  }
  transport: {
    acceptedConnections: number
    activeConnections: number
    closedConnections: number
    compressedConnections: number
    receivedBytes: number
    sentBytes: number
    uncompressedConnections: number
  }
}

interface TransportConnectionSample {
  receivedBytesAtAccept: number
  sentBytesAtAccept: number
  socket: Socket
}

function rejectUpgrade(
  socket: NodeJS.WritableStream & { destroy(): void },
  statusCode: number,
  message: string,
): void {
  socket.write(
    `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${message}`,
  )
  socket.destroy()
}

function parseConnectionContext(
  request: IncomingMessage,
): CollaborationConnectionContext | null {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const roomPathPrefix = `${COLLABORATION_WEBSOCKET_PATH}/`

  if (!url.pathname.startsWith(roomPathPrefix)) {
    return null
  }

  const encodedRoomName = url.pathname.slice(roomPathPrefix.length)
  let roomName: string

  try {
    roomName = decodeURIComponent(encodedRoomName)
  } catch {
    return null
  }

  const documentId = parseCollaborationRoomName(roomName)
  const generationValue = url.searchParams.get('generation')
  const requestedGeneration = generationValue
    ? Number(generationValue)
    : undefined
  const role = url.searchParams.get('role') ?? undefined
  if (role !== undefined && role !== 'owner' && role !== 'editor' && role !== 'viewer') return null

  if (
    requestedGeneration !== undefined &&
    (!Number.isSafeInteger(requestedGeneration) || requestedGeneration < 1)
  ) {
    return null
  }

  return documentId
    ? { documentId, request, requestedGeneration, requestedRole: role, roomName }
    : null
}

async function readBinaryBody(
  request: IncomingMessage,
  maximumBytes: number,
): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maximumBytes) {
      throw new RangeError('Request body is too large.')
    }
    chunks.push(buffer)
  }

  return Buffer.concat(chunks, size)
}

function writeJson(
  response: import('node:http').ServerResponse,
  statusCode: number,
  body: object,
): void {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

export function createCollaborationServer(
  options: CollaborationServerOptions = {},
): CollaborationServer {
  const fixedShard = options.fixedShard
  const getRoom = createBroadcastRooms(fixedShard?.instanceId)
  const ring = fixedShard ? createCollaborationShardRing(fixedShard.shards) : null
  if (ring && !ring.shards.some(shard => shard.id === fixedShard?.instanceId)) {
    throw new TypeError('Collaboration instance id is not in the fixed shard list.')
  }
  const routingHealth = {
    mode: ring ? 'fixed-shards' : 'single',
    instanceId: fixedShard?.instanceId ?? null,
    shardCount: ring?.shards.length ?? 1,
    configurationId: ring?.configurationId ?? null,
  }
  const routeStatus = (url: URL, documentId: string): number => {
    let key: string
    try { key = getCollaborationRoomKey(documentId) } catch { return 400 }
    const values = url.searchParams.getAll('roomKey')
    if (!values.length && !ring) return 0 // Legacy direct single-instance clients.
    // Nginx hashes the raw query value. Reject encoded, duplicate or mismatched
    // variants before creating a room, reading a ticket or changing persistence.
    const raw = url.search.slice(1).split('&').filter(part => part.startsWith('roomKey='))
    if (values.length !== 1 || values[0] !== key || raw.length !== 1 || raw[0] !== `roomKey=${key}`) return 400
    return ring && ring.owner(key).id !== fixedShard?.instanceId ? 409 : 0
  }
  const host = options.host ?? DEFAULT_HOST
  const port = options.port ?? DEFAULT_PORT
  const idleRoomTimeoutMs =
    options.idleRoomTimeoutMs ?? DEFAULT_IDLE_ROOM_TIMEOUT_MS
  const idleRoomTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const restoringRooms = new Set<string>()
  const releasingRooms = new Map<string, Promise<void>>()
  const compactionThreshold =
    options.compactAfterUpdates ?? DEFAULT_COLLABORATION_COMPACTION_THRESHOLD
  const websocketCompression =
    options.websocketCompression ?? DEFAULT_WEBSOCKET_COMPRESSION_ENABLED
  const websocketCompressionThresholdBytes =
    options.websocketCompressionThresholdBytes ??
    DEFAULT_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES

  if (
    !Number.isSafeInteger(compactionThreshold) ||
    compactionThreshold < 0
  ) {
    throw new TypeError('compactAfterUpdates must be a non-negative integer.')
  }

  if (
    !Number.isSafeInteger(websocketCompressionThresholdBytes) ||
    websocketCompressionThresholdBytes < 0
  ) {
    throw new TypeError(
      'websocketCompressionThresholdBytes must be a non-negative integer.',
    )
  }

  const roomPersistence = options.persistence
    ? createCollaborationRoomPersistence(options.persistence, {
        compactAfterUpdates: compactionThreshold,
        compactionMaxConcurrency: options.compactionMaxConcurrency,
        limits: options.persistenceLimits,
        compactOnClose: !ring,
        diagnosticInstanceId: fixedShard?.instanceId,
        onStatusChange(roomName, document, status) {
          if (docs.get(roomName) !== document) return
          for (const websocket of document.conns.keys()) sendPersistenceStatus(document, websocket, status)
          if (status === 'paused' && document.conns.size === 0) scheduleIdleRoomCleanup(roomName)
        },
      })
    : null
  let closing = false
  let closePromise: Promise<void> | null = null
  let acceptedConnections = 0
  let closedConnections = 0
  let compressedConnections = 0
  let receivedBytesFromClosedConnections = 0
  let sentBytesFromClosedConnections = 0
  let uncompressedConnections = 0
  const transportConnections = new Map<
    WebSocket,
    TransportConnectionSample
  >()
  const websocketRooms = new WeakMap<WebSocket, string>()
  const exportTickets = new Map<string, { documentId: string; userId: string; generation: number; snapshot: Uint8Array; expiresAt: number }>()
  let exportBytes = 0, pendingExports = 0
  const deleteExportTicket = (ticket: string) => { const entry = exportTickets.get(ticket); if (entry) exportBytes -= entry.snapshot.byteLength; exportTickets.delete(ticket) }
  const pruneExportTickets = () => { for (const [ticket, entry] of exportTickets) if (entry.expiresAt <= Date.now()) deleteExportTicket(ticket) }
  const exportTimer = setInterval(pruneExportTickets, 5_000)
  exportTimer.unref()
  const connectionAccess = createConnectionAccessController(options.authorize, (websocket, code, reason) => {
    recordServerClose(websocket, 'access_changed', code)
    const roomName = websocketRooms.get(websocket)
    const document = roomName ? docs.get(roomName) : undefined
    if (document) closeGuardedConnection(document, websocket, code, reason)
    else websocket.close(code, reason)
  })

  const sampleConnectionBytes = (
    sample: TransportConnectionSample,
  ): { receivedBytes: number; sentBytes: number } => ({
    receivedBytes: Math.max(
      0,
      sample.socket.bytesRead - sample.receivedBytesAtAccept,
    ),
    sentBytes: Math.max(
      0,
      sample.socket.bytesWritten - sample.sentBytesAtAccept,
    ),
  })

  const getMetrics = (): CollaborationServerMetrics => {
    let receivedBytes = receivedBytesFromClosedConnections
    let sentBytes = sentBytesFromClosedConnections

    for (const sample of transportConnections.values()) {
      const connectionBytes = sampleConnectionBytes(sample)
      receivedBytes += connectionBytes.receivedBytes
      sentBytes += connectionBytes.sentBytes
    }

    const cpu = process.cpuUsage()
    const memory = process.memoryUsage()

    return {
      runtime: {
        cpuSystemMicros: cpu.system,
        cpuUserMicros: cpu.user,
        heapUsedBytes: memory.heapUsed,
        residentSetBytes: memory.rss,
        uptimeSeconds: process.uptime(),
      },
      transport: {
        acceptedConnections,
        activeConnections: transportConnections.size,
        closedConnections,
        compressedConnections,
        receivedBytes,
        sentBytes,
        uncompressedConnections,
      },
    }
  }

  const getPersistenceHealth = () =>
    roomPersistence?.getHealth() ?? {
      enabled: false as const,
      status: 'disabled' as const,
      failureCount: 0,
      lastFailureAt: null,
      lastFailedOperation: null,
      compactionCount: 0,
      compactionThreshold,
    }

  const httpServer: Server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/health') {
      writeJson(response, 200, {
        status: 'ok',
        routing: routingHealth,
        activeRooms: docs.size,
        connectedClients: websocketServer.clients.size,
        websocketCompression: {
          enabled: websocketCompression,
          thresholdBytes: websocketCompressionThresholdBytes,
        },
        ...getMetrics(),
        persistence: getPersistenceHealth(),
      })
      return
    }

    if (request.method === 'GET' && request.url === '/ready') {
      const persistence = getPersistenceHealth()
      // A room fault must not remove this sole replica from K8s routing and
      // prevent manual recovery or other healthy rooms from being accessed.
      // Persistence diagnostics remain visible in /health and this response.
      const ready = !closing

      writeJson(response, ready ? 200 : 503, {
        status: ready ? 'ready' : 'not_ready',
        routing: routingHealth,
        persistence,
      })
      return
    }

    const requestUrl = new URL(request.url ?? '/', 'http://localhost')
    if (request.method === 'POST' && requestUrl.pathname === '/internal/access/refresh') {
      void (async () => {
        if (!options.internalToken || request.headers.authorization !== `Bearer ${options.internalToken}`) {
          writeJson(response, 401, { error: 'Unauthorized' })
          return
        }
        if (closing || !options.authorize) {
          writeJson(response, 503, { error: 'Authorization unavailable' })
          return
        }
        if (request.headers['content-type']?.split(';', 1)[0]?.trim() !== 'application/json') {
          writeJson(response, 415, { error: 'Unsupported Media Type' })
          return
        }
        let event: unknown
        try {
          event = JSON.parse(Buffer.from(await readBinaryBody(request, 16 * 1024)).toString('utf8'))
        } catch (error) {
          writeJson(response, error instanceof RangeError ? 413 : 400, { error: 'Invalid access refresh' })
          return
        }
        if (!isCollaborationAccessRefresh(event)) {
          writeJson(response, 400, { error: 'Invalid access refresh' })
          return
        }
        if ('documentId' in event) {
          const status = routeStatus(requestUrl, event.documentId)
          if (status) { writeJson(response, status, { error: 'Invalid room routing or wrong shard' }); return }
        } else if (requestUrl.searchParams.has('roomKey')) {
          writeJson(response, 400, { error: 'Session invalidation must be broadcast without a room key' }); return
        }
        try {
          const checkedConnections = await connectionAccess.refresh(event)
          writeJson(response, 200, { checkedConnections })
        } catch {
          // No cookies, session hashes, sharing tokens or request bodies in logs.
          console.error('Collaboration access refresh failed; affected connections fail closed.')
          writeJson(response, 503, { error: 'Access refresh failed' })
        }
      })().catch(() => writeJson(response, 500, { error: 'Access refresh failed' }))
      return
    }
    const exportMatch = requestUrl.pathname.match(/^\/internal\/exports\/([0-9a-f-]{36})$/u)
    if (request.method === 'GET' && exportMatch) {
      if (!options.internalToken || request.headers.authorization !== `Bearer ${options.internalToken}`) { writeJson(response, 401, { error: 'Unauthorized' }); return }
      const route = routeStatus(requestUrl, requestUrl.searchParams.get('documentId') ?? '')
      if (route) { writeJson(response, route, { error: 'Invalid room routing or wrong shard' }); return }
      pruneExportTickets()
      const ticket = exportMatch[1]!
      const entry = exportTickets.get(ticket)
      if (!entry || entry.documentId !== requestUrl.searchParams.get('documentId') || entry.userId !== requestUrl.searchParams.get('userId') || String(entry.generation) !== requestUrl.searchParams.get('generation') || restoringRooms.has(createCollaborationRoomName(entry.documentId))) { writeJson(response, 409, { error: 'Export confirmation expired or changed' }); return }
      deleteExportTicket(ticket)
      response.writeHead(200, { 'content-type': 'application/vnd.weaveoffice.yjs-update', 'cache-control': 'no-store' })
      response.end(entry.snapshot)
      return
    }
    const restoreMatch = requestUrl.pathname.match(
      /^\/internal\/documents\/([A-Za-z0-9_-]{1,128})\/restore$/u,
    )
    if (request.method === 'POST' && restoreMatch) {
      void (async () => {
        if (
          !options.internalToken ||
          request.headers.authorization !== `Bearer ${options.internalToken}`
        ) {
          writeJson(response, 401, { error: 'Unauthorized' })
          return
        }
        if (!roomPersistence) {
          writeJson(response, 503, { error: 'Persistence unavailable' })
          return
        }
        if (
          request.headers['content-type']?.split(';', 1)[0]?.trim() !==
          'application/vnd.weaveoffice.yjs-update'
        ) {
          writeJson(response, 415, { error: 'Unsupported Media Type' })
          return
        }

        const route = routeStatus(requestUrl, restoreMatch[1]!)
        if (route) { writeJson(response, route, { error: 'Invalid room routing or wrong shard' }); return }
        const documentId = requestUrl.searchParams.has('roomKey') ? getCollaborationRoomKey(restoreMatch[1]!) : restoreMatch[1]!
        const roomName = createCollaborationRoomName(documentId)
        if (restoringRooms.has(roomName)) {
          writeJson(response, 409, { error: 'Restore already in progress' })
          return
        }

        if (roomPersistence.getStatus(roomName) !== 'healthy') {
          writeJson(response, 409, { error: 'Recover persistence before restoring a version' })
          return
        }

        restoringRooms.add(roomName)
        try {
          const snapshot = await readBinaryBody(
            request,
            MAX_VERSION_SNAPSHOT_BYTES,
          )
          if (snapshot.byteLength === 0) {
            writeJson(response, 400, { error: 'Snapshot is empty' })
            return
          }

          const versionDocument = new Y.Doc()
          try {
            Y.applyUpdate(versionDocument, snapshot)
          } finally {
            versionDocument.destroy()
          }

          clearIdleRoomTimer(roomName)
          await releasingRooms.get(roomName)
          if (roomPersistence.getStatus(roomName) !== 'healthy') {
            writeJson(response, 409, { error: 'Recover persistence before restoring a version' })
            return
          }
          const document = docs.get(roomName)
          if (document) {
            for (const websocket of document.conns.keys()) {
              recordServerClose(websocket, 'version_restored', DOCUMENT_VERSION_RESTORED_CLOSE_CODE)
              websocket.close(
                DOCUMENT_VERSION_RESTORED_CLOSE_CODE,
                DOCUMENT_VERSION_RESTORED_CLOSE_REASON,
              )
            }
            await new Promise((resolve) => setTimeout(resolve, 50))
            for (const websocket of document.conns.keys()) {
              websocket.terminate()
            }
          }

          const collaborationGeneration = await roomPersistence.replace(
            roomName,
            document,
            snapshot,
          )
          if (document && docs.get(roomName) === document) {
            document.destroy()
            docs.delete(roomName)
          }
          clearIdleRoomTimer(roomName)
          writeJson(response, 200, { collaborationGeneration })
        } catch (error) {
          console.error(`Failed to restore document ${documentId}.`, error)
          writeJson(response, error instanceof RangeError ? 413 : 500, {
            error: 'Document restore failed',
          })
        } finally {
          restoringRooms.delete(roomName)
          if (docs.get(roomName)?.conns.size === 0) scheduleIdleRoomCleanup(roomName)
        }
      })()
      return
    }

    writeJson(response, 404, { error: 'Not Found' })
  })

  const websocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WEBSOCKET_PAYLOAD_BYTES,
    perMessageDeflate: websocketCompression
      ? {
          clientNoContextTakeover: true,
          concurrencyLimit: 10,
          serverNoContextTakeover: true,
          threshold: websocketCompressionThresholdBytes,
        }
      : false,
  })

  const clearIdleRoomTimer = (roomName: string): void => {
    const timer = idleRoomTimers.get(roomName)

    if (timer) {
      clearTimeout(timer)
      idleRoomTimers.delete(roomName)
    }
  }

  const scheduleIdleRoomCleanup = (roomName: string): void => {
    if (closing || restoringRooms.has(roomName)) {
      return
    }

    clearIdleRoomTimer(roomName)

    const releaseEmptyRoom = (): void => {
      const document = docs.get(roomName)
      if (document && document.conns.size === 0 && !releasingRooms.has(roomName)) {
        const release = Promise.resolve().then(async () => {
          const canRelease = roomPersistence
            ? await roomPersistence.release(roomName, document)
            : true

          if (
            canRelease &&
            document.conns.size === 0 &&
            docs.get(roomName) === document
          ) {
            document.destroy()
            docs.delete(roomName)
          }
        }).catch((error: unknown) => {
          console.error(`Failed to persist idle room ${roomName}.`, error)
          scheduleIdleRoomCleanup(roomName)
        }).finally(() => {
          if (releasingRooms.get(roomName) === release) releasingRooms.delete(roomName)
        })
        releasingRooms.set(roomName, release)
      }
    }
    if (roomPersistence && roomPersistence.getStatus(roomName) !== 'healthy') {
      releaseEmptyRoom()
      return
    }
    const timer = setTimeout(() => {
      idleRoomTimers.delete(roomName)
      releaseEmptyRoom()
    }, idleRoomTimeoutMs)

    timer.unref()
    idleRoomTimers.set(roomName, timer)
  }

  const acceptConnection = (
    websocket: WebSocket,
    context: CollaborationConnectionContext,
    authorization: boolean | CollaborationConnectionAuthorization,
  ): void => {
    const { request, roomName } = context
    clearIdleRoomTimer(roomName)
    const document = getRoom(roomName)
    websocketRooms.set(websocket, roomName)
    const access = connectionAccess.add(websocket, context, authorization)
    if (!access.isActive()) {
      scheduleIdleRoomCleanup(roomName)
      return
    }

    let recoveryRequestedAt = 0
    let exportPending = false
    sendPersistenceStatus(document, websocket, roomPersistence?.getStatus(roomName) ?? 'healthy')
    setupGuardedWebSocketConnection(websocket, request, document, {
      instanceId: fixedShard?.instanceId,
      canWrite: () => !closing && access.canWrite() && !restoringRooms.has(roomName) &&
        (roomPersistence?.getStatus(roomName) ?? 'healthy') === 'healthy',
      onExport(requestId) {
        pruneExportTickets()
        if (exportPending || pendingExports + exportTickets.size >= 8 || exportBytes >= 128 * 1024 * 1024 || !access.isActive() || closing || restoringRooms.has(roomName)) {
          sendExportConfirmation(document, websocket, requestId, '', '文档正在处理其他操作，请稍后再导出。')
          return
        }
        exportPending = true
        pendingExports++
        let reservedBytes = 0
        void (async () => {
          const captured = roomPersistence ? roomPersistence.captureExport(roomName, document) : { snapshot: Y.encodeStateAsUpdate(document), saved: Promise.resolve() }
          // Rejections must be observed even when the byte budget rejects first.
          void captured.saved.catch(() => {})
          if (captured.snapshot.byteLength + exportBytes > 128 * 1024 * 1024) throw new Error('Export snapshot budget exceeded.')
          reservedBytes = captured.snapshot.byteLength
          exportBytes += reservedBytes
          // Attach rejection handling before any further asynchronous work.
          await captured.saved
          const grant = await connectionAccess.check(context)
          if (!grant || !access.isActive() || closing || restoringRooms.has(roomName) || docs.get(roomName) !== document || !document.conns.has(websocket) || roomPersistence && roomPersistence.getStatus(roomName) !== 'healthy') throw new Error('Export access or persistence changed.')
          if (typeof grant === 'object' && context.requestedGeneration !== undefined && grant.collaborationGeneration !== context.requestedGeneration) throw new Error('Document generation changed.')
          const ticket = randomUUID()
          exportTickets.set(ticket, { documentId: context.documentId, userId: typeof grant === 'object' ? grant.userId ?? '' : '', generation: typeof grant === 'object' ? grant.collaborationGeneration ?? 1 : 1, snapshot: captured.snapshot, expiresAt: Date.now() + 30_000 })
          reservedBytes = 0
          sendExportConfirmation(document, websocket, requestId, ticket)
        })().catch(() => sendExportConfirmation(document, websocket, requestId, '', '当前编辑尚未确认保存，或权限/版本已变化，请稍后重试。')).finally(() => { if (!closing) exportBytes -= reservedBytes; exportPending = false; pendingExports-- })
      },
      onRecover() {
        if (!access.isActive() || !roomPersistence || closing || restoringRooms.has(roomName) || Date.now() - recoveryRequestedAt < 1000) return
        recoveryRequestedAt = Date.now()
        void (async () => {
          const context = parseConnectionContext(request)
          if (!context) return
          const authorization = await connectionAccess.check(context)
          if (!authorization || !access.isActive() || !document.conns.has(websocket) || docs.get(roomName) !== document || restoringRooms.has(roomName)) return
          if (typeof authorization === 'object' && context.requestedGeneration !== undefined &&
            authorization.collaborationGeneration !== context.requestedGeneration) return
          await roomPersistence.recover(roomName, document)
        })().catch(() => {
          // Keep the room suspended; never disconnect users on a failed retry.
        }).finally(() => {
          if (document.conns.has(websocket) && docs.get(roomName) === document) {
            sendPersistenceStatus(document, websocket, roomPersistence.getStatus(roomName))
          }
        })
      },
    })

    const compressionEnabled = websocket.extensions
      .split(',')
      .some((extension) => extension.trim() === 'permessage-deflate')
    acceptedConnections += 1
    if (compressionEnabled) {
      compressedConnections += 1
    } else {
      uncompressedConnections += 1
    }
    transportConnections.set(websocket, {
      receivedBytesAtAccept: request.socket.bytesRead,
      sentBytesAtAccept: request.socket.bytesWritten,
      socket: request.socket,
    })

    websocket.once('close', () => {
      const sample = transportConnections.get(websocket)
      if (sample) {
        const connectionBytes = sampleConnectionBytes(sample)
        receivedBytesFromClosedConnections += connectionBytes.receivedBytes
        sentBytesFromClosedConnections += connectionBytes.sentBytes
        transportConnections.delete(websocket)
        closedConnections += 1
      }
      scheduleIdleRoomCleanup(roomName)
    })
  }

  const preparePersistedRoom = async (roomName: string): Promise<void> => {
    await releasingRooms.get(roomName)
    if (!roomPersistence) {
      return
    }

    const document = getRoom(roomName)

    try {
      await roomPersistence.prepare(roomName, document)
    } catch (error) {
      if (document.conns.size === 0 && docs.get(roomName) === document) {
        document.destroy()
        docs.delete(roomName)
      }
      throw error
    }
  }

  httpServer.on('upgrade', (request, socket, head) => {
    void (async () => {
      const context = parseConnectionContext(request)

      if (!context) {
        rejectUpgrade(socket, 404, 'Not Found')
        return
      }
      const requestUrl = new URL(request.url ?? '/', 'http://localhost')
      const route = routeStatus(requestUrl, context.documentId)
      if (route) { rejectUpgrade(socket, route, route === 409 ? 'Wrong Collaboration Shard' : 'Invalid Room Key'); return }
      if (requestUrl.searchParams.has('roomKey')) {
        context.documentId = getCollaborationRoomKey(context.documentId)
        context.roomName = createCollaborationRoomName(context.documentId)
      }

      if (restoringRooms.has(context.roomName)) {
        rejectUpgrade(socket, 409, 'Document Restore In Progress')
        return
      }

      const admission = connectionAccess.beginAdmission(context)
      try {
        let revision = admission.revision
        let authorization = await connectionAccess.check(context)
        if (!authorization) {
          if (context.requestedRole) {
            websocketServer.handleUpgrade(request, socket, head, (websocket) => {
              websocket.close(DOCUMENT_ACCESS_CHANGED_CLOSE_CODE, DOCUMENT_ACCESS_CHANGED_CLOSE_REASON)
            })
          } else rejectUpgrade(socket, 403, 'Forbidden')
          return
        }
        if (authorization !== true && authorization.collaborationGeneration !== undefined &&
          context.requestedGeneration !== authorization.collaborationGeneration) {
          rejectUpgrade(socket, 409, 'Document Generation Changed')
          return
        }
        if (closing) {
          rejectUpgrade(socket, 503, 'Service Unavailable')
          return
        }
        clearIdleRoomTimer(context.roomName)
        await preparePersistedRoom(context.roomName)
        while (revision !== admission.revision) {
          revision = admission.revision
          authorization = await connectionAccess.check(context)
        }
        if (closing || restoringRooms.has(context.roomName)) {
          rejectUpgrade(socket, 503, 'Room Temporarily Unavailable')
          return
        }
        websocketServer.handleUpgrade(request, socket, head, (websocket) => {
          // A grant can change between the HTTP access request and WS admission.
          // Complete the upgrade solely to deliver a meaningful close event, and
          // never expose the room or reuse a stale writable browser Y.Doc.
          if (!authorization || (typeof authorization === 'object' && (
            (context.requestedRole !== undefined && context.requestedRole !== authorization.role) ||
            (authorization.expiresAt !== undefined && authorization.expiresAt <= Date.now())
          ))) {
            websocket.close(DOCUMENT_ACCESS_CHANGED_CLOSE_CODE, DOCUMENT_ACCESS_CHANGED_CLOSE_REASON)
          } else if (typeof authorization === 'object' && authorization.collaborationGeneration !== undefined &&
            context.requestedGeneration !== authorization.collaborationGeneration) {
            websocket.close(DOCUMENT_VERSION_RESTORED_CLOSE_CODE, DOCUMENT_VERSION_RESTORED_CLOSE_REASON)
          } else acceptConnection(websocket, context, authorization)
        })
      } finally {
        connectionAccess.endAdmission(admission)
        if (docs.get(context.roomName)?.conns.size === 0) scheduleIdleRoomCleanup(context.roomName)
      }
    })().catch((error: unknown) => {
      if (error instanceof CollaborationDocumentNotFoundError) {
        rejectUpgrade(socket, 404, 'Document Not Found')
        return
      }

      rejectUpgrade(socket, 500, 'Internal Server Error')
    })
  })

  let listening = false

  return {
    getMetrics,
    listen() {
      if (listening) {
        return Promise.reject(new Error('Collaboration server is already listening.'))
      }

      return new Promise((resolve, reject) => {
        const handleError = (error: Error): void => {
          httpServer.off('listening', handleListening)
          reject(error)
        }

        const handleListening = (): void => {
          httpServer.off('error', handleError)
          listening = true
          const address = httpServer.address() as AddressInfo
          resolve({ host, port: address.port })
        }

        httpServer.once('error', handleError)
        httpServer.once('listening', handleListening)
        httpServer.listen(port, host)
      })
    },

    close() {
      clearInterval(exportTimer)
      exportTickets.clear()
      exportBytes = 0
      if (closePromise) {
        return closePromise
      }

      closePromise = (async () => {
        closing = true
        connectionAccess.dispose()
        for (const timer of idleRoomTimers.values()) {
          clearTimeout(timer)
        }
        idleRoomTimers.clear()
        for (const websocket of websocketServer.clients) {
          recordServerClose(websocket, 'shutdown', null)
          websocket.terminate()
        }
        await Promise.all(releasingRooms.values())

        let closeError: unknown = null

        try {
          await roomPersistence?.close()
        } catch (error) {
          closeError = error
        }

        for (const [roomName, document] of docs) {
          document.destroy()
          docs.delete(roomName)
        }

        if (listening) {
          try {
            await new Promise<void>((resolve, reject) => {
              httpServer.close((error) => {
                if (error) {
                  reject(error)
                  return
                }

                listening = false
                resolve()
              })
            })
          } catch (error) {
            closeError ??= error
          }
        }

        websocketServer.close()

        if (closeError !== null) {
          throw closeError
        }
      })()

      return closePromise
    },
  }
}

async function startFromCommandLine(): Promise<void> {
  const shards = readCollaborationShards()
  const instanceId = process.env.COLLABORATION_INSTANCE_ID?.trim()
  if (shards.length && (!instanceId || !shards.some(shard => shard.id === instanceId))) throw new TypeError('COLLABORATION_INSTANCE_ID must identify this fixed shard.')
  const fixedShard = shards.length ? { instanceId: instanceId!, shards } : undefined
  const persistenceLimits = readCollaborationPersistenceLimits()
  const snapshotRequestTimeoutMs = readCollaborationSnapshotRequestTimeout()
  const compactionSettings = readCollaborationCompactionSettings()
  const configuredPort = Number(process.env.PORT ?? DEFAULT_PORT)

  if (!Number.isInteger(configuredPort) || configuredPort < 0) {
    throw new TypeError('PORT must be a non-negative integer.')
  }

  const persistenceMode = parseCollaborationPersistenceMode(
    process.env.COLLABORATION_PERSISTENCE,
    Boolean(process.env.COLLABORATION_DATA_DIR?.trim()),
  )
  const compactionThreshold = parseCollaborationCompactionThreshold(
    process.env.COLLABORATION_COMPACT_AFTER_UPDATES,
  )
  const websocketCompression = parseWebSocketCompressionEnabled(
    process.env.COLLABORATION_WEBSOCKET_COMPRESSION_ENABLED,
  )
  const websocketCompressionThresholdBytes =
    parseWebSocketCompressionThreshold(
      process.env.COLLABORATION_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES,
    )
  let persistence: CollaborationPersistence | undefined
  let persistenceDescription = 'in-memory'
  if (fixedShard && persistenceMode !== 'mysql') throw new TypeError('Fixed shard deployments require shared MySQL/object-storage persistence.')

  if (persistenceMode === 'leveldb') {
    const persistenceDirectory = await prepareCollaborationDataDirectory(
      process.env.COLLABORATION_DATA_DIR,
    )

    if (!persistenceDirectory) {
      throw new TypeError(
        'COLLABORATION_DATA_DIR is required for LevelDB persistence.',
      )
    }

    persistence = createLeveldbCollaborationPersistence(persistenceDirectory)
    persistenceDescription = `LevelDB: ${persistenceDirectory}`
  } else if (persistenceMode === 'mysql') {
    const database = createMySqlDatabase(readDatabaseConfig())
    const objectStorageConfig = readOptionalObjectStorageConfig()
    if (!objectStorageConfig) {
      await database.close()
      throw new Error(
        'OBJECT_STORAGE_ENABLED=true is required for MySQL collaboration snapshots.',
      )
    }
    const objectStorage = createS3ObjectStorage(objectStorageConfig)
    try {
      await Promise.all([database.check(), objectStorage.check()])
    } catch (error) {
      await Promise.all([database.close(), objectStorage.close()])
      throw new Error(
        'Unable to connect to MySQL or object-storage collaboration persistence.',
        { cause: error },
      )
    }
    persistence = createMySqlCollaborationPersistence(database, {
      closeDatabaseOnClose: true,
      closeSnapshotsOnClose: true,
      compactionTimeoutMs: compactionSettings.timeoutMs,
      snapshots: createObjectStorageCollaborationSnapshotStore(objectStorage, { requestTimeoutMs: snapshotRequestTimeoutMs }),
    })
    const authentication = createMySqlAuthenticationService(database)
    const authorize = createSessionDocumentAuthorizer(authentication)
    persistenceDescription = 'MySQL updates + object-storage snapshots with session authorization'
    const server = createCollaborationServer({
      host: process.env.HOST ?? DEFAULT_HOST,
      port: configuredPort,
      compactAfterUpdates: compactionThreshold,
      compactionMaxConcurrency: compactionSettings.maxConcurrency,
      persistenceLimits,
      fixedShard,
      websocketCompression,
      websocketCompressionThresholdBytes,
      internalToken: readCollaborationInternalToken(),
      persistence,
      authorize,
    })
    await listenFromCommandLine(
      server,
      persistenceDescription,
      compactionThreshold,
      websocketCompression,
      websocketCompressionThresholdBytes,
    )
    return
  }

  const server = createCollaborationServer({
    host: process.env.HOST ?? DEFAULT_HOST,
    port: configuredPort,
    compactAfterUpdates: compactionThreshold,
    compactionMaxConcurrency: compactionSettings.maxConcurrency,
    persistenceLimits,
    fixedShard,
    websocketCompression,
    websocketCompressionThresholdBytes,
    internalToken: readCollaborationInternalToken(),
    persistence,
  })
  await listenFromCommandLine(
    server,
    persistenceDescription,
    compactionThreshold,
    websocketCompression,
    websocketCompressionThresholdBytes,
  )
}

async function listenFromCommandLine(
  server: CollaborationServer,
  persistenceDescription: string,
  compactionThreshold: number,
  websocketCompression: boolean,
  websocketCompressionThresholdBytes: number,
): Promise<void> {
  let address: CollaborationServerAddress

  try {
    address = await server.listen()
  } catch (error) {
    await server.close()
    throw error
  }

  console.log(
    `Collaboration server listening on ws://${address.host}:${address.port}${COLLABORATION_WEBSOCKET_PATH} (${persistenceDescription}, compact after ${compactionThreshold} updates, WebSocket compression ${websocketCompression ? `enabled above ${websocketCompressionThresholdBytes} bytes` : 'disabled'})`,
  )

  const shutdown = (): void => {
    void server.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error('Failed to close the collaboration server.', error)
        process.exit(1)
      },
    )
  }

  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

const entryPath = process.argv[1]

if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  void startFromCommandLine().catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}
