import type { CollaborationSnapshotStore } from './collaboration-snapshot-store.js'

export const DEFAULT_COLLABORATION_COMPACTION_TIMEOUT_MS = 30_000
export const DEFAULT_COLLABORATION_COMPACTION_MAX_CONCURRENCY = 2

export interface CompactionReport {
  outcome: 'success' | 'failed'
  skipped?: 'snapshot_current'
  durationMs: number
  failedStage: string | null
  stageMs: Record<string, number>
  /** SQL update rows read by compaction, not original Yjs events or cells. */
  updateCount: number
  updateBytes: number
  snapshotBytes: number
}

export interface CompactionDiagnostics {
  timeoutMs: number
  last: CompactionReport | null
  cleanupPending: number
  cleanupActive: number
  cleanupFailed: number
  cleanupDropped: number
}

// Only obsolete/unpublished keys enter this queue. No document bodies or room
// references are retained. Failed/dropped keys remain harmless orphan objects;
// this is deliberately not a durable retry queue.
export function createSnapshotCleanupQueue(store: CollaborationSnapshotStore) {
  const pending = new Set<string>()
  const capacity = 256
  const controller = new AbortController()
  let runner: Promise<void> | null = null
  let activeKey: string | null = null
  let closed = false
  let failed = 0
  let dropped = 0
  const drain = async (): Promise<void> => {
    while (!closed && pending.size > 0) {
      const key = pending.values().next().value!
      pending.delete(key)
      activeKey = key
      try { await store.delete({ objectKey: key }, { signal: controller.signal }) }
      catch {
        failed++
        if (!closed) console.warn('Collaboration obsolete snapshot cleanup failed.', { failed })
      } finally { activeKey = null }
    }
  }
  const start = (): void => {
    if (closed || runner || pending.size === 0) return
    runner = drain().finally(() => { runner = null; start() })
  }
  return {
    enqueue(keys: readonly string[]): void {
      let skipped = 0
      for (const key of keys) {
        if (key === activeKey || pending.has(key)) continue
        if (closed || pending.size >= capacity) { dropped++; skipped++; continue }
        pending.add(key)
      }
      if (skipped) console.warn('Collaboration snapshot cleanup queue full or closed; orphan objects retained.', { skipped })
      start()
    },
    metrics() { return { cleanupPending: pending.size, cleanupActive: activeKey ? 1 : 0, cleanupFailed: failed, cleanupDropped: dropped } },
    async close(): Promise<void> {
      closed = true
      dropped += pending.size
      pending.clear()
      controller.abort(new Error('Snapshot cleanup stopped during shutdown.'))
      await runner
    },
  }
}
