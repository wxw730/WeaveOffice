import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

const emptyWindow = () => ({
  receivedRawUpdates: 0, receivedRawBytes: 0,
  committedRawUpdates: 0, committedBatches: 0, committedRawBytes: 0, committedMergedBytes: 0,
  batchRawUpdatesMax: 0, batchMergedBytesMax: 0,
  mergeMsTotal: 0, mergeMsMax: 0, saveMsTotal: 0, saveMsMax: 0, failedBatches: 0,
  compactionsStarted: 0, compactionsCompleted: 0, compactionsFailed: 0, compactionMsTotal: 0,
})

/** Numeric aggregates only: no update buffers, document contents or per-edit history. */
export function createPersistenceThroughputCounter(started = performance.now()) {
  let windowStarted = started
  let window = emptyWindow()
  const totals = { receivedRawUpdates: 0, committedRawUpdates: 0, committedBatches: 0 }
  return {
    received(bytes: number): void {
      window.receivedRawUpdates++; window.receivedRawBytes += bytes
      totals.receivedRawUpdates++
    },
    committed(batch: { rawUpdates: number; rawBytes: number; mergedBytes: number; mergeMs: number; saveMs: number }): void {
      window.committedRawUpdates += batch.rawUpdates; window.committedBatches++
      window.committedRawBytes += batch.rawBytes; window.committedMergedBytes += batch.mergedBytes
      window.batchRawUpdatesMax = Math.max(window.batchRawUpdatesMax, batch.rawUpdates)
      window.batchMergedBytesMax = Math.max(window.batchMergedBytesMax, batch.mergedBytes)
      window.mergeMsTotal += batch.mergeMs; window.mergeMsMax = Math.max(window.mergeMsMax, batch.mergeMs)
      window.saveMsTotal += batch.saveMs; window.saveMsMax = Math.max(window.saveMsMax, batch.saveMs)
      totals.committedRawUpdates += batch.rawUpdates; totals.committedBatches++
    },
    failed(): void { window.failedBatches++ },
    compactionStarted(): void { window.compactionsStarted++ },
    compactionFinished(elapsedMs: number, failed: boolean): void {
      window.compactionsCompleted++; window.compactionsFailed += Number(failed); window.compactionMsTotal += elapsedMs
    },
    sample(now = performance.now(), includeIdle = false) {
      const windowMs = now - windowStarted
      if (windowMs <= 0) return null
      const current = window
      window = emptyWindow(); windowStarted = now
      if (!includeIdle && !current.receivedRawUpdates && !current.committedBatches && !current.failedBatches &&
          !current.compactionsStarted && !current.compactionsCompleted) return null
      return {
        windowMs, ...current, totals: { ...totals },
        receivedRawUpdatesPerSecond: current.receivedRawUpdates * 1000 / windowMs,
        committedRawUpdatesPerSecond: current.committedRawUpdates * 1000 / windowMs,
        committedBatchesPerSecond: current.committedBatches * 1000 / windowMs,
        batchRawUpdatesMean: current.committedBatches ? current.committedRawUpdates / current.committedBatches : null,
        batchMergedBytesMean: current.committedBatches ? current.committedMergedBytes / current.committedBatches : null,
        saveMsMean: current.committedBatches ? current.saveMsTotal / current.committedBatches : null,
      }
    },
  }
}

/** One monitor per persistence coordinator (server instance), never per room/user. */
export function createPersistenceRuntimeDiagnostic(instanceId = hostname()) {
  const processInstanceId = randomUUID()
  const identity = { instanceId, processInstanceId, pid: process.pid }
  const delay = monitorEventLoopDelay({ resolution: 20 })
  delay.enable()
  let previous = performance.eventLoopUtilization()
  let started = performance.now()
  let lastIntervalAt = started
  let sampleId = 0
  let closed = false
  return {
    identity,
    sample(reason: 'interval' | 'backlog', expectedIntervalMs: number) {
      if (closed) return null
      const now = performance.now(), windowMs = now - started
      const current = performance.eventLoopUtilization()
      const utilization = performance.eventLoopUtilization(current, previous)
      const samples = delay.count
      const result = {
        ...identity, sampleId: ++sampleId, sampleReason: reason, windowMs,
        eventLoopDelaySamples: samples,
        eventLoopDelayP99Ms: samples ? delay.percentile(99) / 1e6 : null,
        eventLoopDelayMaxMs: samples ? delay.max / 1e6 : null,
        eventLoopUtilization: utilization.utilization,
        timerDelayMs: reason === 'interval' ? Math.max(0, now - lastIntervalAt - expectedIntervalMs) : null,
      }
      if (reason === 'interval') lastIntervalAt = now
      previous = current; started = now; delay.reset()
      return result
    },
    close(): void {
      if (closed) return
      closed = true; delay.disable()
    },
  }
}
