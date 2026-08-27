import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pathToFileURL } from 'node:url'

import {
  docs,
  setupWSConnection,
} from '@y/websocket-server/utils'
import { WebSocketServer, type WebSocket } from 'ws'

import {
  COLLABORATION_WEBSOCKET_PATH,
  parseCollaborationRoomName,
} from '../shared/collaboration-room.js'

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
  authorize?: (
    context: CollaborationConnectionContext,
  ) => boolean | Promise<boolean>
}

export interface CollaborationServerAddress {
  host: string
  port: number
}

export interface CollaborationServer {
  listen(): Promise<CollaborationServerAddress>
  close(): Promise<void>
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

  const httpServer: Server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/health') {
      writeJson(response, 200, {
        status: 'ok',
        activeRooms: docs.size,
        connectedClients: websocketServer.clients.size,
      })
      return
    }

    writeJson(response, 404, { error: 'Not Found' })
  })

  const websocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WEBSOCKET_PAYLOAD_BYTES,
    perMessageDeflate: false,
  })

  const clearIdleRoomTimer = (roomName: string): void => {
    const timer = idleRoomTimers.get(roomName)

    if (timer) {
      clearTimeout(timer)
      idleRoomTimers.delete(roomName)
    }
  }

  const scheduleIdleRoomCleanup = (roomName: string): void => {
    clearIdleRoomTimer(roomName)

    const timer = setTimeout(() => {
      idleRoomTimers.delete(roomName)
      const document = docs.get(roomName)

      if (document && document.conns.size === 0) {
        document.destroy()
        docs.delete(roomName)
      }
    }, idleRoomTimeoutMs)

    timer.unref()
    idleRoomTimers.set(roomName, timer)
  }

  const acceptConnection = (
    websocket: WebSocket,
    request: IncomingMessage,
    roomName: string,
  ): void => {
    clearIdleRoomTimer(roomName)
    setupWSConnection(websocket, request, { docName: roomName, gc: true })

    websocket.once('close', () => {
      scheduleIdleRoomCleanup(roomName)
    })
  }

  httpServer.on('upgrade', (request, socket, head) => {
    void (async () => {
      const context = parseConnectionContext(request)

      if (!context) {
        rejectUpgrade(socket, 404, 'Not Found')
        return
      }

      if (options.authorize && !(await options.authorize(context))) {
        rejectUpgrade(socket, 403, 'Forbidden')
        return
      }

      websocketServer.handleUpgrade(request, socket, head, (websocket) => {
        acceptConnection(websocket, request, context.roomName)
      })
    })().catch(() => {
      rejectUpgrade(socket, 500, 'Internal Server Error')
    })
  })

  let listening = false

  return {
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
      for (const timer of idleRoomTimers.values()) {
        clearTimeout(timer)
      }
      idleRoomTimers.clear()

      for (const websocket of websocketServer.clients) {
        websocket.terminate()
      }

      for (const [roomName, document] of docs) {
        document.destroy()
        docs.delete(roomName)
      }

      if (!listening) {
        websocketServer.close()
        return Promise.resolve()
      }

      return new Promise((resolve, reject) => {
        httpServer.close((error) => {
          if (error) {
            reject(error)
            return
          }

          listening = false
          websocketServer.close()
          resolve()
        })
      })
    },
  }
}

async function startFromCommandLine(): Promise<void> {
  const configuredPort = Number(process.env.PORT ?? DEFAULT_PORT)

  if (!Number.isInteger(configuredPort) || configuredPort < 0) {
    throw new TypeError('PORT must be a non-negative integer.')
  }

  const server = createCollaborationServer({
    host: process.env.HOST ?? DEFAULT_HOST,
    port: configuredPort,
  })
  const address = await server.listen()

  console.log(
    `Collaboration server listening on ws://${address.host}:${address.port}${COLLABORATION_WEBSOCKET_PATH}`,
  )

  const shutdown = (): void => {
    void server.close().finally(() => process.exit(0))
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
