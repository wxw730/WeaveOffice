import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { pathToFileURL } from 'node:url'

import {
  docs,
  getYDoc,
  setupWSConnection,
  type WSSharedDoc,
} from '@y/websocket-server/utils'
import { WebSocketServer, type WebSocket } from 'ws'

import {
  createCollaborationRoomPersistence,
  createLeveldbCollaborationPersistence,
  createPostgresCollaborationPersistence,
  DEFAULT_COLLABORATION_COMPACTION_THRESHOLD,
  CollaborationDocumentNotFoundError,
  type CollaborationPersistence,
} from '@weaveoffice/collaboration-core'
import { createPostgresAuthenticationService } from '@weaveoffice/auth'
import {
  createPostgresDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import {
  COLLABORATION_WEBSOCKET_PATH,
  parseCollaborationRoomName,
} from '@weaveoffice/shared'

import {
  DEFAULT_WEBSOCKET_COMPRESSION_ENABLED,
  DEFAULT_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES,
  parseCollaborationCompactionThreshold,
  parseCollaborationPersistenceMode,
  parseWebSocketCompressionEnabled,
  parseWebSocketCompressionThreshold,
  prepareCollaborationDataDirectory,
} from './config.js'
import { setupReadOnlyWebSocketConnection } from './read-only-websocket-connection.js'
import { createSessionDocumentAuthorizer } from './session-document-authorizer.js'

const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_PORT = 1234
const DEFAULT_IDLE_ROOM_TIMEOUT_MS = 5 * 60 * 1000
const MAX_WEBSOCKET_PAYLOAD_BYTES = 10 * 1024 * 1024

export interface CollaborationConnectionContext {
  documentId: string
  request: IncomingMessage
  roomName: string
}

export interface CollaborationServerOptions {
  host?: string
  port?: number
  idleRoomTimeoutMs?: number
  persistence?: CollaborationPersistence
  compactAfterUpdates?: number
  websocketCompression?: boolean
  websocketCompressionThresholdBytes?: number
  authorize?: (
    context: CollaborationConnectionContext,
  ) =>
    | boolean
    | CollaborationConnectionAuthorization
    | Promise<boolean | CollaborationConnectionAuthorization>
}

export interface CollaborationConnectionAuthorization {
  canWrite: boolean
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

  return documentId ? { documentId, request, roomName } : null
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
  const host = options.host ?? DEFAULT_HOST
  const port = options.port ?? DEFAULT_PORT
  const idleRoomTimeoutMs =
    options.idleRoomTimeoutMs ?? DEFAULT_IDLE_ROOM_TIMEOUT_MS
  const idleRoomTimers = new Map<string, ReturnType<typeof setTimeout>>()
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
      const ready = !closing && persistence.status !== 'degraded'

      writeJson(response, ready ? 200 : 503, {
        status: ready ? 'ready' : 'not_ready',
        persistence,
      })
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
    if (closing) {
      return
    }

    clearIdleRoomTimer(roomName)

    const timer = setTimeout(() => {
      idleRoomTimers.delete(roomName)
      const document = docs.get(roomName)

      if (document && document.conns.size === 0) {
        void (async () => {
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
        })().catch((error: unknown) => {
          console.error(`Failed to persist idle room ${roomName}.`, error)
          scheduleIdleRoomCleanup(roomName)
        })
      }
    }, idleRoomTimeoutMs)

    timer.unref()
    idleRoomTimers.set(roomName, timer)
  }

  const acceptConnection = (
    websocket: WebSocket,
    request: IncomingMessage,
    roomName: string,
    canWrite: boolean,
  ): void => {
    clearIdleRoomTimer(roomName)
    const document = getYDoc(roomName, true)

    if (canWrite) {
      setupWSConnection(websocket, request, { docName: roomName, gc: true })
    } else {
      setupReadOnlyWebSocketConnection(
        websocket,
        request,
        document as WSSharedDoc,
      )
    }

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
    if (!roomPersistence) {
      return
    }

    const document = getYDoc(roomName, true)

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

      const authorization = options.authorize
        ? await options.authorize(context)
        : true

      if (!authorization) {
        rejectUpgrade(socket, 403, 'Forbidden')
        return
      }

      const canWrite =
        authorization === true ? true : authorization.canWrite

      if (closing) {
        rejectUpgrade(socket, 503, 'Service Unavailable')
        return
      }

      clearIdleRoomTimer(context.roomName)
      await preparePersistedRoom(context.roomName)

      websocketServer.handleUpgrade(request, socket, head, (websocket) => {
        acceptConnection(websocket, request, context.roomName, canWrite)
      })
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
      if (closePromise) {
        return closePromise
      }

      closePromise = (async () => {
        closing = true
        for (const timer of idleRoomTimers.values()) {
          clearTimeout(timer)
        }
        idleRoomTimers.clear()

        for (const websocket of websocketServer.clients) {
          websocket.terminate()
        }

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
  } else if (persistenceMode === 'postgres') {
    const database = createPostgresDatabase(readDatabaseConfig())
    try {
      await database.pool.query('select 1')
    } catch (error) {
      await database.close()
      throw new Error('Unable to connect to PostgreSQL collaboration storage.', {
        cause: error,
      })
    }
    persistence = createPostgresCollaborationPersistence(database, {
      closeDatabaseOnClose: true,
    })
    const authentication = createPostgresAuthenticationService(database)
    const authorize = createSessionDocumentAuthorizer(authentication)
    persistenceDescription = 'PostgreSQL with session authorization'
    const server = createCollaborationServer({
      host: process.env.HOST ?? DEFAULT_HOST,
      port: configuredPort,
      compactAfterUpdates: compactionThreshold,
      websocketCompression,
      websocketCompressionThresholdBytes,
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
    websocketCompression,
    websocketCompressionThresholdBytes,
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
