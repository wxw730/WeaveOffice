import type { IncomingMessage } from 'node:http'

import type { WSSharedDoc } from '@y/websocket-server/utils'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { WebSocket as WebSocketClass, type RawData, type WebSocket } from 'ws'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import { COLLABORATION_PERSISTENCE_MESSAGE_TYPE, COLLABORATION_EXPORT_MESSAGE_TYPE, type CollaborationPersistenceStatus } from '@weaveoffice/shared'

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1
const PING_TIMEOUT_MS = 30_000

function toUint8Array(message: RawData): Uint8Array {
  if (Array.isArray(message)) {
    return Buffer.concat(message)
  }

  return message instanceof ArrayBuffer
    ? new Uint8Array(message)
    : new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
}

function send(document: WSSharedDoc, websocket: WebSocket, message: Uint8Array): void {
  if (websocket.readyState !== WebSocketClass.OPEN) {
    closeGuardedConnection(document, websocket)
    return
  }

  websocket.send(message, (error) => {
    if (error) {
      closeGuardedConnection(document, websocket)
    }
  })
}

export function closeGuardedConnection(document: WSSharedDoc, websocket: WebSocket, code?: number, reason?: string): void {
  if (websocket.readyState === WebSocketClass.OPEN || websocket.readyState === WebSocketClass.CONNECTING) {
    websocket.close(code, reason)
  }
  const controlledClientIds = document.conns.get(websocket)

  if (controlledClientIds) {
    document.conns.delete(websocket)
    awarenessProtocol.removeAwarenessStates(
      document.awareness,
      [...controlledClientIds],
      null,
    )
  }
}

function handleMessage(
  document: WSSharedDoc,
  websocket: WebSocket,
  message: RawData,
  options: GuardedConnectionOptions,
): void {
  try {
    const decoder = decoding.createDecoder(toUint8Array(message))
    const messageType = decoding.readVarUint(decoder)

    if (messageType === COLLABORATION_EXPORT_MESSAGE_TYPE) {
      const id = decoding.readVarString(decoder)
      if (/^[0-9a-f-]{36}$/u.test(id)) options.onExport?.(id)
      return
    }

    if (messageType === COLLABORATION_PERSISTENCE_MESSAGE_TYPE) {
      if (decoding.readVarString(decoder) === 'recover') options.onRecover?.()
      return
    }

    if (messageType === MESSAGE_SYNC) {
      const syncMessageType = decoding.readVarUint(decoder)

      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
        syncProtocol.readSyncStep1(decoder, encoder, document)
        send(document, websocket, encoding.toUint8Array(encoder))
      } else if (options.canWrite()) {
        if (syncMessageType === syncProtocol.messageYjsSyncStep2) syncProtocol.readSyncStep2(decoder, document, websocket)
        else if (syncMessageType === syncProtocol.messageYjsUpdate) syncProtocol.readUpdate(decoder, document, websocket)
      }
      return
    }

    if (messageType === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(
        document.awareness,
        decoding.readVarUint8Array(decoder),
        websocket,
      )
    }
  } catch (error) {
    console.error('Failed to process a collaboration WebSocket message.', error instanceof Error ? error.name : 'UnknownError')
  }
}

interface GuardedConnectionOptions {
  onExport?(requestId: string): void
  canWrite(): boolean
  onRecover?(): void
}

export function sendExportConfirmation(document: WSSharedDoc, websocket: WebSocket, requestId: string, ticket: string, error = ''): void {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, COLLABORATION_EXPORT_MESSAGE_TYPE)
  encoding.writeVarString(encoder, requestId)
  encoding.writeVarString(encoder, ticket)
  encoding.writeVarString(encoder, error)
  send(document, websocket, encoding.toUint8Array(encoder))
}

export function sendPersistenceStatus(document: WSSharedDoc, websocket: WebSocket, status: CollaborationPersistenceStatus): void {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, COLLABORATION_PERSISTENCE_MESSAGE_TYPE)
  encoding.writeVarString(encoder, status)
  send(document, websocket, encoding.toUint8Array(encoder))
}

export function setupGuardedWebSocketConnection(
  websocket: WebSocket,
  _request: IncomingMessage,
  document: WSSharedDoc,
  options: GuardedConnectionOptions,
): void {
  websocket.binaryType = 'arraybuffer'
  document.conns.set(websocket, new Set())
  websocket.on('message', (message) => {
    handleMessage(document, websocket, message, options)
  })

  let pongReceived = true
  const pingInterval = setInterval(() => {
    if (!pongReceived) {
      closeGuardedConnection(document, websocket)
      clearInterval(pingInterval)
      return
    }

    if (document.conns.has(websocket)) {
      pongReceived = false
      websocket.ping()
    }
  }, PING_TIMEOUT_MS)

  websocket.once('close', () => {
    closeGuardedConnection(document, websocket)
    clearInterval(pingInterval)
  })
  websocket.on('pong', () => {
    pongReceived = true
  })

  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  syncProtocol.writeSyncStep1(encoder, document)
  send(document, websocket, encoding.toUint8Array(encoder))

  const awarenessStates = document.awareness.getStates()

  if (awarenessStates.size > 0) {
    const awarenessEncoder = encoding.createEncoder()
    encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS)
    encoding.writeVarUint8Array(
      awarenessEncoder,
      awarenessProtocol.encodeAwarenessUpdate(
        document.awareness,
        [...awarenessStates.keys()],
      ),
    )
    send(document, websocket, encoding.toUint8Array(awarenessEncoder))
  }
}
