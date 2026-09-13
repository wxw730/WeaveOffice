import type { WSSharedDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'

import { parseCollaborationRoomName } from '@weaveoffice/shared'
import type { CollaborationPersistence } from './collaboration-persistence.js'

interface PersistedRoomState {
  document: WSSharedDoc
  documentId: string
  initialization: Promise<void>
  lastPersistenceError: unknown
  persistenceQueue: Promise<void>
  updatesSinceCompaction: number
  updateListener: (update: Uint8Array, origin: unknown) => void
}

export const DEFAULT_COLLABORATION_COMPACTION_THRESHOLD = 500

export interface CollaborationRoomPersistenceOptions {
  compactAfterUpdates?: number
}

export type CollaborationPersistenceOperation =
  | 'load'
  | 'save'
  | 'compact'
  | 'replace'
  | 'close'

export interface CollaborationPersistenceHealth {
  enabled: true
  status: 'healthy' | 'degraded'
  failureCount: number
  lastFailureAt: string | null
  lastFailedOperation: CollaborationPersistenceOperation | null
  compactionCount: number
  compactionThreshold: number
}

export interface CollaborationRoomPersistence {
  prepare(roomName: string, document: WSSharedDoc): Promise<void>
  release(roomName: string, document: WSSharedDoc): Promise<boolean>
  getHealth(): CollaborationPersistenceHealth
  replace(
    roomName: string,
    document: WSSharedDoc | undefined,
    snapshot: Uint8Array,
  ): Promise<number>
  close(): Promise<void>
}

export function createCollaborationRoomPersistence(
  persistence: CollaborationPersistence,
  options: CollaborationRoomPersistenceOptions = {},
): CollaborationRoomPersistence {
  const compactionThreshold =
    options.compactAfterUpdates ?? DEFAULT_COLLABORATION_COMPACTION_THRESHOLD

  if (
    !Number.isSafeInteger(compactionThreshold) ||
    compactionThreshold < 0
  ) {
    throw new TypeError('compactAfterUpdates must be a non-negative integer.')
  }

  const roomStates = new Map<string, PersistedRoomState>()
  let closed = false
  let compactionCount = 0
  let failureCount = 0
  let lastFailureAt: string | null = null
  let lastFailedOperation: CollaborationPersistenceOperation | null = null

  const recordFailure = (
    operation: CollaborationPersistenceOperation,
  ): void => {
    failureCount += 1
    lastFailureAt = new Date().toISOString()
    lastFailedOperation = operation
  }

  const compactRoom = async (state: PersistedRoomState): Promise<void> => {
    try {
      await persistence.compact(state.documentId)
      state.updatesSinceCompaction = 0
      compactionCount += 1
    } catch (error) {
      state.lastPersistenceError ??= error
      recordFailure('compact')
      throw error
    }
  }

  const waitForPersistenceQueue = async (
    state: PersistedRoomState,
  ): Promise<void> => {
    let pendingQueue: Promise<void>

    do {
      pendingQueue = state.persistenceQueue
      await pendingQueue
    } while (pendingQueue !== state.persistenceQueue)
  }

  const flushRoom = async (state: PersistedRoomState): Promise<void> => {
    await state.initialization
    await waitForPersistenceQueue(state)

    if (state.lastPersistenceError !== null) {
      throw state.lastPersistenceError
    }

    await compactRoom(state)
  }

  return {
    async prepare(roomName, document) {
      if (closed) {
        throw new Error('Collaboration room persistence is already closed.')
      }

      const existingState = roomStates.get(roomName)

      if (existingState) {
        if (existingState.document !== document) {
          throw new Error(`Room ${roomName} is bound to another Y.Doc.`)
        }

        await existingState.initialization
        return
      }

      const documentId = parseCollaborationRoomName(roomName)

      if (!documentId) {
        throw new TypeError(`Invalid collaboration room name: ${roomName}`)
      }

      const state: PersistedRoomState = {
        document,
        documentId,
        initialization: Promise.resolve(),
        lastPersistenceError: null,
        persistenceQueue: Promise.resolve(),
        updatesSinceCompaction: 0,
        updateListener(update) {
          state.persistenceQueue = state.persistenceQueue.then(async () => {
            try {
              await persistence.save(documentId, update)
              state.updatesSinceCompaction += 1
            } catch (error) {
              state.lastPersistenceError ??= error
              recordFailure('save')
              return
            }

            if (
              state.lastPersistenceError === null &&
              compactionThreshold > 0 &&
              state.updatesSinceCompaction >= compactionThreshold
            ) {
              try {
                await compactRoom(state)
              } catch {
                // compactRoom records the failure; keep the queue available so
                // later incremental updates can still be written and observed.
              }
            }
          })
        },
      }

      state.initialization = (async () => {
        let persistedUpdate: Uint8Array | null

        try {
          persistedUpdate = await persistence.load(documentId)
        } catch (error) {
          recordFailure('load')
          throw error
        }

        if (persistedUpdate) {
          Y.applyUpdate(document, persistedUpdate)
        }

        document.on('update', state.updateListener)
      })()
      roomStates.set(roomName, state)

      try {
        await state.initialization
      } catch (error) {
        roomStates.delete(roomName)
        throw error
      }
    },

    async release(roomName, document) {
      const state = roomStates.get(roomName)

      if (!state || state.document !== document) {
        return true
      }

      await flushRoom(state)

      if (document.conns.size > 0) {
        return false
      }

      document.off('update', state.updateListener)
      roomStates.delete(roomName)
      return true
    },

    getHealth() {
      return {
        enabled: true,
        status: failureCount === 0 ? 'healthy' : 'degraded',
        failureCount,
        lastFailureAt,
        lastFailedOperation,
        compactionCount,
        compactionThreshold,
      }
    },

    async replace(roomName, document, snapshot) {
      if (closed) {
        throw new Error('Collaboration room persistence is already closed.')
      }
      const state = roomStates.get(roomName)
      if (state && state.document !== document) {
        throw new Error(`Room ${roomName} is bound to another Y.Doc.`)
      }

      if (state) {
        await state.initialization
        await waitForPersistenceQueue(state)
        if (state.lastPersistenceError !== null) {
          throw state.lastPersistenceError
        }
        state.document.off('update', state.updateListener)
      }

      const documentId = parseCollaborationRoomName(roomName)
      if (!documentId) {
        if (state) state.document.on('update', state.updateListener)
        throw new TypeError(`Invalid collaboration room name: ${roomName}`)
      }

      try {
        const generation = await persistence.replace(documentId, snapshot)
        if (state) roomStates.delete(roomName)
        return generation
      } catch (error) {
        recordFailure('replace')
        if (state) state.document.on('update', state.updateListener)
        throw error
      }
    },

    async close() {
      if (closed) {
        return
      }

      closed = true
      let closeError: unknown = null

      for (const state of roomStates.values()) {
        try {
          await flushRoom(state)
        } catch (error) {
          closeError ??= error
        }

        state.document.off('update', state.updateListener)
      }
      roomStates.clear()

      try {
        await persistence.close()
      } catch (error) {
        recordFailure('close')
        closeError ??= error
      }

      if (closeError !== null) {
        throw closeError
      }
    },
  }
}
