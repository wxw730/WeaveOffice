import type { WSSharedDoc } from '@y/websocket-server/utils'
import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import { parseCollaborationRoomName, type CollaborationPersistenceStatus } from '@weaveoffice/shared'
import type { CollaborationPersistence } from './collaboration-persistence.js'
import { resolveCollaborationPersistenceLimits, type CollaborationPersistenceLimits } from './persistence-limits.js'
import { DEFAULT_COLLABORATION_COMPACTION_MAX_CONCURRENCY, type CompactionDiagnostics } from './compaction-maintenance.js'
import { logPersistenceDiagnostic, PERSISTENCE_PROGRESS_INTERVAL_MS, type CompactionTriggerDiagnostic, type PersistenceOperationDiagnostic } from './persistence-diagnostics.js'
import { createPersistenceRuntimeDiagnostic, createPersistenceThroughputCounter } from './persistence-throughput-diagnostics.js'

interface PendingUpdate { update: Uint8Array; receivedAt: number }

interface PersistedRoomState {
  received: number
  saved: number
  roomInstanceId: string
  throughput: ReturnType<typeof createPersistenceThroughputCounter>
  waiters: Set<{ target: number; resolve(): void; reject(error: Error): void }>
  document: WSSharedDoc
  documentId: string
  initialization: Promise<void>
  persistenceQueue: Promise<void>
  recovery: Promise<void> | null
  pendingUpdates: Array<PendingUpdate | undefined>
  pendingIndex: number
  pendingBytes: number
  draining: boolean
  activeOperation: {
    operationId: string; operation: 'save' | 'compact'; started: number
    phase: 'mergeUpdates' | 'save' | 'compact'; batchUpdates: number; batchBytes: number
  } | null
  backlogPaused: boolean
  pendingTimer: ReturnType<typeof setTimeout> | null
  status: CollaborationPersistenceStatus
  discarded: boolean
  updatesSinceCompaction: number
  bytesSinceCompaction: number
  batchesSinceCompaction: number
  uncompactedSince: number | null
  compactionFailed: boolean
  nextCompactionAt: number
  updateListener: (update: Uint8Array) => void
}

export const DEFAULT_COLLABORATION_COMPACTION_THRESHOLD = 500
const COMPACTION_FAILURE_COOLDOWN_MS = 60_000
export interface CollaborationRoomPersistenceOptions {
  compactAfterUpdates?: number
  compactionMaxConcurrency?: number
  /** Default true for single-instance compatibility. Fixed shards drain SQL on
   * shutdown without starting an extra final S3 compaction for every room. */
  compactOnClose?: boolean
  /** Fixed shard id when configured; otherwise the runtime uses the hostname. */
  diagnosticInstanceId?: string
  limits?: Partial<CollaborationPersistenceLimits>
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
  pendingUpdates: number
  pendingBytes: number
  oldestPendingMs: number
  savingRooms: number
  backlogPausedRooms: number
  activeCompactions: number
  deferredCompactions: number
  compactionMaxConcurrency: number
  trackedUncompactedUpdates: number
  trackedUncompactedBytes: number
  oldestTrackedUncompactedMs: number
  compactionDiagnostics: CompactionDiagnostics | null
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
  const limits = resolveCollaborationPersistenceLimits(options.limits)
  const compactionThreshold = options.compactAfterUpdates ?? DEFAULT_COLLABORATION_COMPACTION_THRESHOLD
  const compactionMaxConcurrency = options.compactionMaxConcurrency ?? DEFAULT_COLLABORATION_COMPACTION_MAX_CONCURRENCY
  if (!Number.isSafeInteger(compactionMaxConcurrency) || compactionMaxConcurrency < 1) {
    throw new TypeError('compactionMaxConcurrency must be a positive safe integer.')
  }
  if (!Number.isSafeInteger(compactionThreshold) || compactionThreshold < 0) {
    throw new TypeError('compactAfterUpdates must be a non-negative integer.')
  }
  const roomStates = new Map<string, PersistedRoomState>()
  const deferredCompactions = new Map<PersistedRoomState, string>()
  let activeCompactions = 0
  let closed = false
  let compactionCount = 0
  let failureCount = 0
  let lastFailureAt: string | null = null
  let lastFailedOperation: CollaborationPersistenceOperation | null = null
  const runtimeDiagnostic = createPersistenceRuntimeDiagnostic(options.diagnosticInstanceId)
  const identity = (state: PersistedRoomState) => ({ ...runtimeDiagnostic.identity, roomInstanceId: state.roomInstanceId })
  const storageDiagnostic = (state: PersistedRoomState): PersistenceOperationDiagnostic | null => {
    try { return state.activeOperation ? persistence.getOperationDiagnostic?.(state.activeOperation.operationId) ?? null : null }
    catch { return null } // Optional observation must never interrupt persistence.
  }
  const sampleRoom = (state: PersistedRoomState, now: number, reason: 'interval' | 'backlog' | 'detach', sampleId: number | null): boolean => {
    const pendingUpdates = state.pendingUpdates.length - state.pendingIndex
    const window = state.throughput.sample(now, pendingUpdates > 0 || state.activeOperation !== null)
    if (!window) return false
    const first = state.pendingUpdates[state.pendingIndex], active = state.activeOperation
    logPersistenceDiagnostic('collaboration_persistence_throughput', {
      ...identity(state), documentId: state.documentId, sampleId, sampleReason: reason, ...window,
      status: state.status, connections: state.document.conns.size,
      acknowledgedRawUpdates: state.saved,
      pendingUpdates, pendingBytes: state.pendingBytes, oldestPendingMs: first ? Math.max(0, Date.now() - first.receivedAt) : 0,
      trackedRawUpdatesSinceCompaction: state.updatesSinceCompaction,
      trackedSaveBatchesSinceCompaction: state.batchesSinceCompaction,
      activeOperation: active ? {
        operationId: active.operationId, operation: active.operation, phase: active.phase,
        elapsedMs: now - active.started, batchRawUpdates: active.batchUpdates, batchRawBytes: active.batchBytes,
      } : null,
      storageOperation: storageDiagnostic(state),
    })
    return true
  }
  const sampleDiagnostics = (reason: 'interval' | 'backlog'): number | null => {
    const runtime = runtimeDiagnostic.sample(reason, PERSISTENCE_PROGRESS_INTERVAL_MS)
    if (!runtime) return null
    const now = performance.now()
    let reportingRooms = 0
    for (const state of roomStates.values()) if (sampleRoom(state, now, reason, runtime.sampleId)) reportingRooms++
    if (reportingRooms) logPersistenceDiagnostic('collaboration_persistence_runtime', {
      ...runtime, reportingRooms, activeRooms: roomStates.size, activeCompactions, deferredCompactions: deferredCompactions.size,
    })
    return runtime.sampleId
  }
  // A single timer/monitor for this server instance. Delayed ticks use actual
  // elapsed time rather than assuming that a five-second window was on time.
  const diagnosticTimer = setInterval(() => {
    try { sampleDiagnostics('interval') } catch { /* observation only */ }
  }, PERSISTENCE_PROGRESS_INTERVAL_MS)
  diagnosticTimer.unref?.()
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
  const clearPendingTimer = (state: PersistedRoomState): void => {
    if (state.pendingTimer) clearTimeout(state.pendingTimer)
    state.pendingTimer = null
  }
  const pauseForBacklog = (roomName: string, state: PersistedRoomState, trigger: 'pendingMaxUpdates' | 'pendingMaxBytes' | 'pendingMaxAgeMs'): void => {
    if (state.discarded || state.status !== 'healthy') return
    state.backlogPaused = true
    clearPendingTimer(state)
    const error = new Error('Collaboration persistence backlog exceeded its budget.')
    error.name = 'PersistenceBacklogError'
    recordFailure('save', error, state.documentId)
    const active = state.activeOperation
    let runtimeSampleId: number | null = null
    try { runtimeSampleId = sampleDiagnostics('backlog') } catch { /* observation only */ }
    logPersistenceDiagnostic('collaboration_persistence_backlog', {
      ...identity(state), runtimeSampleId,
      documentId: state.documentId, trigger, limits,
      pendingUpdates: state.pendingUpdates.length - state.pendingIndex,
      pendingBytes: state.pendingBytes,
      oldestPendingMs: state.pendingUpdates[state.pendingIndex] ? Date.now() - state.pendingUpdates[state.pendingIndex]!.receivedAt : 0,
      receivedUpdates: state.received, savedUpdates: state.saved,
      connections: state.document.conns.size, runnerActive: state.draining,
      activeOperation: active ? {
        operationId: active.operationId, operation: active.operation, phase: active.phase,
        elapsedMs: performance.now() - active.started, batchUpdates: active.batchUpdates, batchBytes: active.batchBytes,
      } : null,
      storageOperation: storageDiagnostic(state), activeCompactions, deferredCompactions: deferredCompactions.size,
    })
    // Retain all accepted updates. Continue saving them without retrying failed
    // SQL; users remain connected and explicitly request recovery/reload.
    setStatus(roomName, state, 'paused')
  }
  const armPendingTimer = (roomName: string, state: PersistedRoomState): void => {
    clearPendingTimer(state)
    const first = state.pendingUpdates[state.pendingIndex]
    if (!first || state.discarded || state.status !== 'healthy') return
    state.pendingTimer = setTimeout(() => pauseForBacklog(roomName, state, 'pendingMaxAgeMs'), Math.max(1, limits.pendingMaxAgeMs - (Date.now() - first.receivedAt)))
    state.pendingTimer.unref?.()
  }
  const resumeDeferredCompactions = (): void => {
    if (closed) return
    let available = compactionMaxConcurrency - activeCompactions
    for (const [state, roomName] of deferredCompactions) {
      if (state.discarded || state.status !== 'healthy') { deferredCompactions.delete(state); continue }
      if (available <= 0) break
      if (state.draining) continue
      deferredCompactions.delete(state)
      available--
      // Re-enter the SAME sequential runner; drain any newly arrived edits
      // before checking the compaction threshold and taking a slot.
      void startDrain(roomName, state)
    }
  }
  const compactRoom = async (roomName: string, state: PersistedRoomState, trigger: CompactionTriggerDiagnostic['trigger']): Promise<void> => {
    if (Date.now() < state.nextCompactionAt || state.discarded || state.status !== 'healthy') return
    if (activeCompactions >= compactionMaxConcurrency) {
      if (!closed) deferredCompactions.set(state, roomName)
      return // Never wait for a global slot inside the increment save queue.
    }
    deferredCompactions.delete(state)
    activeCompactions++
    const operationId = randomUUID()
    const started = performance.now()
    state.activeOperation = { operationId, operation: 'compact', phase: 'compact', started, batchUpdates: 0, batchBytes: 0 }
    state.throughput.compactionStarted()
    let failed = true
    try {
      await persistence.compact(state.documentId, { operationId, identity: identity(state), compaction: {
        trigger, thresholdRawUpdates: compactionThreshold,
        trackedRawUpdates: state.updatesSinceCompaction, trackedRawBytes: state.bytesSinceCompaction,
        trackedSaveBatches: state.batchesSinceCompaction,
      } })
      failed = false
      state.updatesSinceCompaction = 0
      state.bytesSinceCompaction = 0
      state.batchesSinceCompaction = 0
      state.uncompactedSince = null
      state.compactionFailed = false
      state.nextCompactionAt = 0
      compactionCount += 1
    } catch (error) {
      // Increments are durable. Failure itself is a warning; backlog limits
      // remain active if new edits arrive during compaction.
      state.compactionFailed = true
      state.nextCompactionAt = Date.now() + COMPACTION_FAILURE_COOLDOWN_MS
      recordFailure('compact', error, state.documentId)
    } finally {
      state.throughput.compactionFinished(performance.now() - started, failed)
      state.activeOperation = null
      activeCompactions--
      resumeDeferredCompactions()
    }
  }
  const drain = async (roomName: string, state: PersistedRoomState): Promise<void> => {
    while (!state.discarded && (state.status !== 'paused' || state.backlogPaused) && state.pendingIndex < state.pendingUpdates.length) {
      const batch: PendingUpdate[] = []
      let bytes = 0
      for (let index = state.pendingIndex; index < state.pendingUpdates.length && batch.length < limits.batchMaxUpdates; index++) {
        const entry = state.pendingUpdates[index]!
        if (batch.length > 0 && bytes + entry.update.byteLength > limits.batchMaxBytes) break
        batch.push(entry)
        bytes += entry.update.byteLength
        // An accepted update larger than the batch budget is saved alone.
        if (bytes >= limits.batchMaxBytes) break
      }
      const operationId = randomUUID()
      state.activeOperation = { operationId, operation: 'save', phase: 'mergeUpdates', started: performance.now(), batchUpdates: batch.length, batchBytes: bytes }
      try {
        const mergeStarted = performance.now()
        const update = batch.length === 1 ? batch[0]!.update : Y.mergeUpdates(batch.map(entry => entry.update))
        const mergeMs = performance.now() - mergeStarted
        state.activeOperation.phase = 'save'
        const saveStarted = performance.now()
        await persistence.save(state.documentId, update, { operationId, updateCount: batch.length, identity: identity(state) })
        // Count adapter-confirmed commits even if room disposal started while
        // awaiting SQL. Acknowledgement/queue disposal rules stay unchanged.
        state.throughput.committed({ rawUpdates: batch.length, rawBytes: bytes, mergedBytes: update.byteLength,
          mergeMs, saveMs: performance.now() - saveStarted })
      } catch (error) {
        state.throughput.failed()
        recordFailure('save', error, state.documentId)
        state.backlogPaused = false
        clearPendingTimer(state)
        setStatus(roomName, state, 'paused')
        return // Retain the failed increment and all later increments, in order.
      } finally {
        state.activeOperation = null
      }
      if (state.discarded) return
      // Release committed buffers immediately, even under continuous load.
      for (let index = 0; index < batch.length; index++) state.pendingUpdates[state.pendingIndex + index] = undefined
      state.pendingIndex += batch.length
      state.pendingBytes -= bytes
      state.saved += batch.length
      for (const waiter of [...state.waiters]) if (waiter.target <= state.saved) waiter.resolve()
      state.updatesSinceCompaction += batch.length
      state.bytesSinceCompaction += bytes
      state.batchesSinceCompaction++
      state.uncompactedSince ??= batch[0]!.receivedAt
      batch.length = 0 // Do not retain committed buffers while awaiting S3 compaction.
      if (state.pendingIndex >= 1024) {
        state.pendingUpdates = state.pendingUpdates.slice(state.pendingIndex)
        state.pendingIndex = 0
      }
      armPendingTimer(roomName, state)
    }
    if (state.pendingIndex === state.pendingUpdates.length) {
      state.pendingUpdates = []
      state.pendingIndex = 0
    } else if (state.pendingIndex > 0) {
      state.pendingUpdates = state.pendingUpdates.slice(state.pendingIndex)
      state.pendingIndex = 0
    }
    armPendingTimer(roomName, state)
    if (!closed && !state.discarded && state.pendingUpdates.length === 0 && compactionThreshold > 0 && state.updatesSinceCompaction >= compactionThreshold) {
      await compactRoom(roomName, state, 'threshold')
    }
  }
  const startDrain = (roomName: string, state: PersistedRoomState): Promise<void> => {
    if (state.draining || state.discarded || state.status === 'paused' && !state.backlogPaused) return state.persistenceQueue
    state.draining = true
    // One runner per room. No debounce and no promise closure per update.
    state.persistenceQueue = Promise.resolve().then(() => drain(roomName, state)).finally(() => {
      state.draining = false
      if (!state.discarded && (state.status !== 'paused' || state.backlogPaused) && state.pendingIndex < state.pendingUpdates.length) void startDrain(roomName, state)
      resumeDeferredCompactions()
    })
    return state.persistenceQueue
  }
  const waitForQueue = async (state: PersistedRoomState): Promise<void> => {
    let queue: Promise<void>
    do { queue = state.persistenceQueue; await queue } while (queue !== state.persistenceQueue)
  }
  const detach = (roomName: string, state: PersistedRoomState): void => {
    sampleRoom(state, performance.now(), 'detach', null)
    for (const waiter of [...state.waiters]) waiter.reject(new Error('Document room was released or replaced.'))
    state.discarded = true
    deferredCompactions.delete(state)
    clearPendingTimer(state)
    state.document.off('update', state.updateListener)
    if (state.status !== 'healthy' && state.pendingUpdates.length > state.pendingIndex) {
      console.warn('Discarding unsaved increments from an empty/shutting-down room.', {
        documentId: state.documentId, pendingUpdates: state.pendingUpdates.length - state.pendingIndex,
      })
    }
    state.pendingUpdates = []
    state.pendingIndex = 0
    state.pendingBytes = 0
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
        received: 0, saved: 0, roomInstanceId: randomUUID(), throughput: createPersistenceThroughputCounter(), waiters: new Set(),
        document, documentId,
        initialization: Promise.resolve(), persistenceQueue: Promise.resolve(), recovery: null,
        pendingUpdates: [], pendingIndex: 0, pendingBytes: 0, draining: false, activeOperation: null,
        backlogPaused: false, pendingTimer: null, status: 'healthy', discarded: false,
        updatesSinceCompaction: 0, bytesSinceCompaction: 0, batchesSinceCompaction: 0, uncompactedSince: null, compactionFailed: false, nextCompactionAt: 0,
        updateListener(update) {
          if (state.discarded) return
          state.pendingUpdates.push({ update, receivedAt: Date.now() })
          state.pendingBytes += update.byteLength
          state.received++
          state.throughput.received(update.byteLength)
          if (state.status === 'healthy') {
            if (state.pendingUpdates.length - state.pendingIndex >= limits.pendingMaxUpdates || state.pendingBytes >= limits.pendingMaxBytes) {
              pauseForBacklog(roomName, state, state.pendingUpdates.length - state.pendingIndex >= limits.pendingMaxUpdates ? 'pendingMaxUpdates' : 'pendingMaxBytes')
            }
            if (state.pendingUpdates.length - state.pendingIndex === 1) armPendingTimer(roomName, state)
            void startDrain(roomName, state)
          }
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
      state.backlogPaused = false
      clearPendingTimer(state)
      const recovery = (async () => {
        await state.initialization
        await waitForQueue(state)
        if (state.discarded) return
        await startDrain(roomName, state)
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
      if (state.status === 'healthy') await compactRoom(roomName, state, 'room_release')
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
        pendingUpdates: states.reduce((total, state) => total + state.pendingUpdates.length - state.pendingIndex, 0),
        pendingBytes: states.reduce((total, state) => total + state.pendingBytes, 0),
        oldestPendingMs: states.reduce((oldest, state) => {
          const first = state.pendingUpdates[state.pendingIndex]
          return Math.max(oldest, first ? Date.now() - first.receivedAt : 0)
        }, 0),
        savingRooms: states.filter(state => state.draining).length,
        backlogPausedRooms: states.filter(state => state.backlogPaused).length,
        activeCompactions, deferredCompactions: deferredCompactions.size, compactionMaxConcurrency,
        // Observed since this process loaded each room, not a SQL-wide total.
        trackedUncompactedUpdates: states.reduce((sum, state) => sum + state.updatesSinceCompaction, 0),
        trackedUncompactedBytes: states.reduce((sum, state) => sum + state.bytesSinceCompaction, 0),
        oldestTrackedUncompactedMs: states.reduce((age, state) => Math.max(age, state.uncompactedSince === null ? 0 : Date.now() - state.uncompactedSince), 0),
        compactionDiagnostics: persistence.getCompactionDiagnostics?.() ?? null,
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
      clearInterval(diagnosticTimer)
      runtimeDiagnostic.close()
      deferredCompactions.clear()
      let closeError: unknown = null
      for (const [roomName, state] of roomStates) {
        try {
          await state.initialization
          if (state.status !== 'healthy') state.discarded = true
          await waitForQueue(state)
          if (state.status === 'healthy' && options.compactOnClose !== false) await compactRoom(roomName, state, 'shutdown')
        } catch (error) {
          closeError ??= error
        } finally { detach(roomName, state) }
      }
      try { await persistence.close() } catch (error) { recordFailure('close', error); closeError ??= error }
      if (closeError !== null) throw closeError
    },
  }
}
