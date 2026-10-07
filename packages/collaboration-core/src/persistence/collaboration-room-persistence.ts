import type { WSSharedDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import { parseCollaborationRoomName, type CollaborationPersistenceStatus } from '@weaveoffice/shared'
import type { CollaborationPersistence } from './collaboration-persistence.js'

interface PersistedRoomState {
  received: number
  saved: number
  waiters: Set<{ target: number; resolve(): void; reject(error: Error): void }>
  document: WSSharedDoc
  documentId: string
  initialization: Promise<void>
  persistenceQueue: Promise<void>
  recovery: Promise<void> | null
  pendingUpdates: Uint8Array[]
  pendingIndex: number
  status: CollaborationPersistenceStatus
  discarded: boolean
  updatesSinceCompaction: number
  compactionFailed: boolean
  nextCompactionAt: number
  updateListener: (update: Uint8Array) => void
}

export const DEFAULT_COLLABORATION_COMPACTION_THRESHOLD = 500
const COMPACTION_FAILURE_COOLDOWN_MS = 60_000
export interface CollaborationRoomPersistenceOptions {
  compactAfterUpdates?: number
  onStatusChange?(roomName: string, document: WSSharedDoc, status: CollaborationPersistenceStatus): void
}
export type CollaborationPersistenceOperation = 'load' | 'save' | 'compact' | 'replace' | 'close'
export interface CollaborationPersistenceHealth {
  enabled: true
  status: 'healthy' | 'degraded' | 'warning'
  failureCount: number
  lastFailureAt: string | null
  lastFailedOperation: CollaborationPersistenceOperation | null
  compactionCount: number
  compactionThreshold: number
  pausedRooms: number
  compactionWarningRooms: number
}
export interface CollaborationRoomPersistence {
  captureExport(roomName: string, document: WSSharedDoc, timeoutMs?: number): { snapshot: Uint8Array; saved: Promise<void> }
  prepare(roomName: string, document: WSSharedDoc): Promise<void>
  release(roomName: string, document: WSSharedDoc): Promise<boolean>
  getStatus(roomName: string): CollaborationPersistenceStatus
  recover(roomName: string, document: WSSharedDoc): Promise<void>
  getHealth(): CollaborationPersistenceHealth
  replace(roomName: string, document: WSSharedDoc | undefined, snapshot: Uint8Array): Promise<number>
  close(): Promise<void>
}

export function createCollaborationRoomPersistence(
  persistence: CollaborationPersistence,
  options: CollaborationRoomPersistenceOptions = {},
): CollaborationRoomPersistence {
  const compactionThreshold = options.compactAfterUpdates ?? DEFAULT_COLLABORATION_COMPACTION_THRESHOLD
  if (!Number.isSafeInteger(compactionThreshold) || compactionThreshold < 0) {
    throw new TypeError('compactAfterUpdates must be a non-negative integer.')
  }
  const roomStates = new Map<string, PersistedRoomState>()
  let closed = false
  let compactionCount = 0
  let failureCount = 0
  let lastFailureAt: string | null = null
  let lastFailedOperation: CollaborationPersistenceOperation | null = null
  const recordFailure = (operation: CollaborationPersistenceOperation, error: unknown, documentId?: string): void => {
    failureCount += 1
    lastFailureAt = new Date().toISOString()
    lastFailedOperation = operation
    // Driver errors can contain SQL/payloads/credentials: log classification only.
    console.error('Collaboration persistence operation failed.', {
      operation, documentId, errorType: error instanceof Error ? error.name : 'UnknownError',
    })
  }
  const setStatus = (roomName: string, state: PersistedRoomState, status: CollaborationPersistenceStatus): void => {
    if (state.discarded || state.status === status) return
    state.status = status
    if (status !== 'healthy') for (const waiter of [...state.waiters]) waiter.reject(new Error('Document persistence is not healthy.'))
    options.onStatusChange?.(roomName, state.document, status)
  }
  const compactRoom = async (state: PersistedRoomState): Promise<void> => {
    if (Date.now() < state.nextCompactionAt || state.discarded) return
    try {
      await persistence.compact(state.documentId)
      state.updatesSinceCompaction = 0
      state.compactionFailed = false
      state.nextCompactionAt = 0
      compactionCount += 1
    } catch (error) {
      // Increments are durable. Snapshot failures never suspend editing.
      state.compactionFailed = true
      state.nextCompactionAt = Date.now() + COMPACTION_FAILURE_COOLDOWN_MS
      recordFailure('compact', error, state.documentId)
    }
  }
  const drain = async (roomName: string, state: PersistedRoomState): Promise<void> => {
    while (!state.discarded && state.status !== 'paused' && state.pendingIndex < state.pendingUpdates.length) {
      try {
        await persistence.save(state.documentId, state.pendingUpdates[state.pendingIndex]!)
      } catch (error) {
        recordFailure('save', error, state.documentId)
        if (state.pendingIndex > 0) {
          state.pendingUpdates = state.pendingUpdates.slice(state.pendingIndex)
          state.pendingIndex = 0
        }
        setStatus(roomName, state, 'paused')
        return // Retain the failed increment and all later increments, in order.
      }
      state.pendingIndex += 1
      state.saved += 1
      for (const waiter of [...state.waiters]) if (waiter.target <= state.saved) waiter.resolve()
      state.updatesSinceCompaction += 1
      if (compactionThreshold > 0 && state.updatesSinceCompaction >= compactionThreshold) await compactRoom(state)
    }
    if (state.pendingIndex === state.pendingUpdates.length) {
      state.pendingUpdates = []
      state.pendingIndex = 0
    } else if (state.pendingIndex > 0) {
      state.pendingUpdates = state.pendingUpdates.slice(state.pendingIndex)
      state.pendingIndex = 0
    }
  }
  const waitForQueue = async (state: PersistedRoomState): Promise<void> => {
    let queue: Promise<void>
    do { queue = state.persistenceQueue; await queue } while (queue !== state.persistenceQueue)
  }
  const detach = (roomName: string, state: PersistedRoomState): void => {
    for (const waiter of [...state.waiters]) waiter.reject(new Error('Document room was released or replaced.'))
    state.discarded = true
    state.document.off('update', state.updateListener)
    if (state.status !== 'healthy' && state.pendingUpdates.length > state.pendingIndex) {
      console.warn('Discarding unsaved increments from an empty/shutting-down room.', {
        documentId: state.documentId, pendingUpdates: state.pendingUpdates.length - state.pendingIndex,
      })
    }
    state.pendingUpdates = []
    state.pendingIndex = 0
    if (roomStates.get(roomName) === state) roomStates.delete(roomName)
  }
  return {
    async prepare(roomName, document) {
      if (closed) throw new Error('Collaboration room persistence is already closed.')
      const existing = roomStates.get(roomName)
      if (existing) {
        if (existing.document !== document) throw new Error(`Room ${roomName} is bound to another Y.Doc.`)
        await existing.initialization
        return
      }
      const documentId = parseCollaborationRoomName(roomName)
      if (!documentId) throw new TypeError(`Invalid collaboration room name: ${roomName}`)
      const state: PersistedRoomState = {
        received: 0, saved: 0, waiters: new Set(),
        document, documentId,
        initialization: Promise.resolve(), persistenceQueue: Promise.resolve(), recovery: null,
        pendingUpdates: [], pendingIndex: 0, status: 'healthy', discarded: false,
        updatesSinceCompaction: 0, compactionFailed: false, nextCompactionAt: 0,
        updateListener(update) {
          if (state.discarded) return
          state.pendingUpdates.push(update)
          state.received++
          if (state.status === 'healthy') state.persistenceQueue = state.persistenceQueue.then(() => drain(roomName, state))
        },
      }
      roomStates.set(roomName, state)
      state.initialization = (async () => {
        try {
          const update = await persistence.load(documentId)
          if (update) Y.applyUpdate(document, update)
          document.on('update', state.updateListener)
        } catch (error) {
          recordFailure('load', error, documentId)
          throw error // Never discard an unreadable base snapshot and open empty.
        }
      })()
      try { await state.initialization } catch (error) { detach(roomName, state); throw error }
    },
    captureExport(roomName, document, timeoutMs = 15_000) {
      const state = roomStates.get(roomName)
      if (!state || state.discarded || state.document !== document || state.status !== 'healthy') throw new Error('Document persistence is unavailable.')
      const target = state.received
      // Capture before yielding: subsequent edits must not change this export.
      const snapshot = Y.encodeStateAsUpdate(document)
      const saved = target <= state.saved ? Promise.resolve() : new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => waiter.reject(new Error('Export persistence confirmation timed out.')), timeoutMs)
        const finish = (error?: Error) => { clearTimeout(timer); state.waiters.delete(waiter); error ? reject(error) : resolve() }
        const waiter = { target, resolve: () => finish(), reject: (error: Error) => finish(error) }
        state.waiters.add(waiter)
      })
      return { snapshot, saved }
    },
    getStatus(roomName) { return roomStates.get(roomName)?.status ?? 'healthy' },
    recover(roomName, document) {
      const state = roomStates.get(roomName)
      if (closed || !state || state.discarded || state.document !== document) return Promise.reject(new Error('Collaboration room is no longer active.'))
      if (state.recovery) return state.recovery
      if (state.status === 'healthy') return Promise.resolve()
      setStatus(roomName, state, 'recovering')
      const recovery = (async () => {
        await state.initialization
        await waitForQueue(state)
        if (state.discarded) return
        state.persistenceQueue = drain(roomName, state)
        await state.persistenceQueue
        if (!state.discarded && state.status === 'recovering') setStatus(roomName, state, 'healthy')
      })()
      state.recovery = recovery
      void recovery.finally(() => { if (state.recovery === recovery) state.recovery = null }).catch(() => undefined)
      return recovery
    },
    async release(roomName, document) {
      const state = roomStates.get(roomName)
      if (!state || state.document !== document) return true
      if (document.conns.size > 0) return false
      await state.initialization
      // Wait for an already-issued DB request before room recreation; no retry.
      if (state.status !== 'healthy') state.discarded = true
      await waitForQueue(state)
      if (document.conns.size > 0) return false
      if (state.status === 'healthy') await compactRoom(state)
      detach(roomName, state)
      return true
    },
    getHealth() {
      const states = [...roomStates.values()]
      const pausedRooms = states.filter((state) => state.status !== 'healthy').length
      const compactionWarningRooms = states.filter((state) => state.compactionFailed).length
      return {
        enabled: true,
        status: pausedRooms > 0 ? 'degraded' : compactionWarningRooms > 0 ? 'warning' : 'healthy',
        failureCount, lastFailureAt, lastFailedOperation, compactionCount, compactionThreshold,
        pausedRooms, compactionWarningRooms,
      }
    },
    async replace(roomName, document, snapshot) {
      if (closed) throw new Error('Collaboration room persistence is already closed.')
      const state = roomStates.get(roomName)
      if (state && state.document !== document) throw new Error(`Room ${roomName} is bound to another Y.Doc.`)
      if (state) {
        await state.initialization
        await waitForQueue(state)
        if (state.status !== 'healthy') throw new Error('Recover persistence before restoring a version.')
        state.document.off('update', state.updateListener)
      }
      const documentId = parseCollaborationRoomName(roomName)
      if (!documentId) throw new TypeError(`Invalid collaboration room name: ${roomName}`)
      try {
        const generation = await persistence.replace(documentId, snapshot)
        if (state) detach(roomName, state)
        return generation
      } catch (error) {
        recordFailure('replace', error, documentId)
        if (state) state.document.on('update', state.updateListener)
        throw error
      }
    },
    async close() {
      if (closed) return
      closed = true
      let closeError: unknown = null
      for (const [roomName, state] of roomStates) {
        try {
          await state.initialization
          if (state.status !== 'healthy') state.discarded = true
          await waitForQueue(state)
          if (state.status === 'healthy') await compactRoom(state)
        } catch (error) {
          closeError ??= error
        } finally { detach(roomName, state) }
      }
      try { await persistence.close() } catch (error) { recordFailure('close', error); closeError ??= error }
      if (closeError !== null) throw closeError
    },
  }
}
