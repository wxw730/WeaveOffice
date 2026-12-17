import { randomUUID } from 'node:crypto'

export interface PersistenceDiagnosticIdentity {
  instanceId: string
  processInstanceId: string
  pid: number
  roomInstanceId: string
}

export interface CompactionTriggerDiagnostic {
  trigger: 'threshold' | 'room_release' | 'shutdown'
  thresholdRawUpdates: number
  trackedRawUpdates: number
  trackedRawBytes: number
  trackedSaveBatches: number
}

export interface PersistenceOperationContext {
  operationId: string
  /** Original Yjs updates in this batch, not SQL rows or edited cells. */
  updateCount?: number
  identity?: PersistenceDiagnosticIdentity
  compaction?: CompactionTriggerDiagnostic
}

export interface PersistenceOperationDiagnostic {
  operationId: string
  operation: 'save' | 'compact'
  documentId: string
  elapsedMs: number
  stage: string | null
  stageElapsedMs: number
  stageMs: Record<string, number>
  failedStage: string | null
  updateCount: number | null
  updateBytes: number | null
  compaction: CompactionTriggerDiagnostic | null
}

export interface CompactionSqlDiagnostic {
  sqlUpdateRows: number | null
  sqlUpdateBytes: number | null
  snapshotBytes: number | null
}

export const PERSISTENCE_SAVE_SLOW_MS = 1000
export const PERSISTENCE_PROGRESS_INTERVAL_MS = 5000

/** Never forward driver messages, SQL, parameters, bodies, object keys or credentials. */
export function persistenceErrorClassification(error: unknown): Record<string, string | number> {
  const result: Record<string, string | number> = { errorType: 'UnknownError' }
  try {
    if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,79}$/u.test(error.name)) result.errorType = error.name
    if (typeof error !== 'object' || error === null) return result
    const code: unknown = Reflect.get(error, 'code')
    const errno: unknown = Reflect.get(error, 'errno')
    const sqlState: unknown = Reflect.get(error, 'sqlState')
    if (typeof code === 'string' && /^(?:ER_[A-Z0-9_]{1,64}|E[A-Z0-9_]{1,32})$/u.test(code)) result.errorCode = code
    if (typeof errno === 'number' && Number.isSafeInteger(errno)) result.errorNumber = errno
    if (typeof sqlState === 'string' && /^[A-Z0-9]{5}$/u.test(sqlState)) result.sqlState = sqlState
  } catch { /* Diagnostic inspection must not replace the original error. */ }
  return result
}

export function logPersistenceDiagnostic(event: string, fields: object): void {
  try {
    // One JSON line: container log collectors can correlate concurrent rooms.
    console.warn(JSON.stringify({ event, timestamp: new Date().toISOString(), ...fields }))
  } catch { /* Logging must never turn a committed transaction into a failed save. */ }
}

export function createPersistenceOperationDiagnostic(options: {
  operation: 'save' | 'compact'
  documentId: string
  context?: PersistenceOperationContext
  updateBytes?: number
  /** Suppress completion/start output when a caller owns the final report. */
  logCompletion?: boolean
  slowMs?: number
  progressIntervalMs?: number
}) {
  const started = performance.now()
  const operationId = options.context?.operationId ?? randomUUID()
  const stageMs: Record<string, number> = {}
  let current: { name: string; started: number } | null = null
  let failedStage: string | null = null
  let finished = false
  let compactionSql: CompactionSqlDiagnostic = { sqlUpdateRows: null, sqlUpdateBytes: null, snapshotBytes: null }
  const snapshot = (): PersistenceOperationDiagnostic => ({
    operationId, operation: options.operation, documentId: options.documentId,
    elapsedMs: performance.now() - started,
    stage: current?.name ?? null,
    stageElapsedMs: current ? performance.now() - current.started : 0,
    stageMs: { ...stageMs }, failedStage,
    updateCount: options.context?.updateCount ?? null,
    updateBytes: options.updateBytes ?? null,
    compaction: options.context?.compaction ?? null,
    ...(options.operation === 'compact' ? compactionSql : {}),
    ...options.context?.identity,
  })
  if (options.operation === 'compact' && options.logCompletion !== false) {
    logPersistenceDiagnostic('collaboration_persistence_compaction', {
      ...snapshot(), phase: 'start', trigger: options.context?.compaction?.trigger ?? 'direct',
    })
  }
  // Only slow in-flight work emits progress. No polling SQL or retained payloads.
  const timer = setInterval(() => {
    if (!finished) logPersistenceDiagnostic('collaboration_persistence_operation', { ...snapshot(), outcome: 'in_progress' })
  }, options.progressIntervalMs ?? PERSISTENCE_PROGRESS_INTERVAL_MS)
  timer.unref?.()
  return {
    operationId,
    snapshot,
    setCompactionSql(sql: Partial<CompactionSqlDiagnostic>): void { compactionSql = { ...compactionSql, ...sql } },
    async measure<T>(name: string, operation: () => T | Promise<T>): Promise<T> {
      const parent = current
      const stage = { name, started: performance.now() }
      current = stage
      try { return await operation() }
      catch (error) { failedStage ??= name; throw error }
      finally {
        stageMs[name] = (stageMs[name] ?? 0) + performance.now() - stage.started
        current = parent
      }
    },
    finish(outcome: 'success' | 'failed', error?: unknown, sql?: CompactionSqlDiagnostic): PersistenceOperationDiagnostic {
      const report = snapshot()
      if (finished) return report
      finished = true
      clearInterval(timer)
      if (options.logCompletion !== false && (options.operation === 'compact' || outcome === 'failed' || report.elapsedMs >= (options.slowMs ?? PERSISTENCE_SAVE_SLOW_MS))) {
        logPersistenceDiagnostic(options.operation === 'compact' ? 'collaboration_persistence_compaction' : 'collaboration_persistence_operation', {
          ...report, outcome,
          ...(options.operation === 'compact' ? { phase: 'end', trigger: options.context?.compaction?.trigger ?? 'direct', ...sql } : {}),
          ...(outcome === 'failed' ? persistenceErrorClassification(error) : {}),
        })
      }
      return report
    },
  }
}
