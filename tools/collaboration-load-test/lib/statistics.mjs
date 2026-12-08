import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { appendFile } from 'node:fs/promises'
import { requestJson } from './http.mjs'

export function distribution(values) {
  if (!values.length) return { count: 0, p50: null, p95: null, p99: null, max: null, mean: null }
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = value => sorted[Math.max(0, Math.ceil(sorted.length * value) - 1)]
  return { count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: sorted.at(-1), mean: sorted.reduce((a, b) => a + b, 0) / sorted.length }
}

export function startGeneratorMonitor() {
  const loop = monitorEventLoopDelay({ resolution: 20 })
  loop.enable()
  const started = performance.now(), cpu = process.cpuUsage()
  let peakRss = process.memoryUsage().rss
  const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 500)
  return () => {
    clearInterval(sampler)
    loop.disable()
    const usage = process.cpuUsage(cpu), elapsed = performance.now() - started
    const lagP99 = loop.count > 0 ? loop.percentile(99) / 1e6 : null
    return { cpuPercentOneCore100: (usage.user + usage.system) / (elapsed * 1000) * 100,
      peakRssBytes: peakRss, eventLoopP99Ms: lagP99, eventLoopMaxMs: loop.max / 1e6,
      warning: lagP99 !== null && lagP99 > 100 ? '压测机事件循环延迟偏高，本轮可能受压测机性能限制，不能直接归因服务端。' : null }
  }
}

function numericFields(value, keys) {
  return Object.fromEntries(keys.filter(key => Number.isFinite(value?.[key])).map(key => [key, value[key]]))
}

export function sanitizeHealth(json) {
  const persistence = json?.persistence
  const output = {
    activeRooms: Number.isFinite(json?.activeRooms) ? json.activeRooms : null,
    connectedClients: Number.isFinite(json?.connectedClients) ? json.connectedClients : null,
    runtime: numericFields(json?.runtime, ['cpuUserMicros', 'cpuSystemMicros', 'residentSetBytes', 'heapUsedBytes', 'uptimeSeconds']),
    transport: numericFields(json?.transport, ['sentBytes', 'receivedBytes', 'activeConnections']),
    persistence: { ...numericFields(persistence, ['pendingUpdates', 'pendingBytes', 'oldestPendingMs', 'savingRooms', 'pausedRooms', 'backlogPausedRooms', 'activeCompactions', 'deferredCompactions', 'trackedUncompactedUpdates', 'trackedUncompactedBytes', 'oldestTrackedUncompactedMs', 'compactionCount', 'failureCount']),
      enabled: persistence?.enabled === true, status: ['healthy', 'degraded', 'warning', 'disabled'].includes(persistence?.status) ? persistence.status : null },
  }
  const last = persistence?.compactionDiagnostics?.last
  if (last) output.persistence.lastCompaction = {
    outcome: ['success', 'failed'].includes(last.outcome) ? last.outcome : null,
    ...numericFields(last, ['durationMs', 'updateCount', 'updateBytes', 'snapshotBytes']),
    stageMs: numericFields(last.stageMs, ['connection', 'readDatabase', 'download', 'mergeEncode', 'upload', 'publishDatabase', 'commit', 'rollback']),
  }
  return output
}

export function startHealthSampler(config, file, onError) {
  let stopped = false, timer = null, samples = 0, failures = 0, running = Promise.resolve()
  const summaries = config.healthUrls.map((url, i) => ({ instance: i + 1, url, samples: 0, failures: 0, peakRssBytes: 0, maxPendingUpdates: 0, maxOldestPendingMs: 0, peakCpuPercentOneCore100: null, previous: null, last: null }))
  const collect = async () => {
    for (let i = 0; i < config.healthUrls.length; i++) {
      const item = summaries[i]
      try {
        const response = await requestJson(item.url, { timeoutMs: Math.min(config.requestTimeoutMs, 5000) })
        const value = sanitizeHealth(response.json)
        const now = performance.now()
        const cpu = value.runtime.cpuUserMicros + value.runtime.cpuSystemMicros
        if (item.previous && Number.isFinite(cpu) && cpu >= item.previous.cpu && value.runtime.uptimeSeconds >= item.previous.uptime) {
          const percent = (cpu - item.previous.cpu) / ((now - item.previous.at) * 1000) * 100
          item.peakCpuPercentOneCore100 = Math.max(item.peakCpuPercentOneCore100 ?? 0, percent)
        }
        item.previous = { at: now, cpu, uptime: value.runtime.uptimeSeconds }
        item.peakRssBytes = Math.max(item.peakRssBytes, value.runtime.residentSetBytes || 0)
        item.maxPendingUpdates = Math.max(item.maxPendingUpdates, value.persistence.pendingUpdates || 0)
        item.maxOldestPendingMs = Math.max(item.maxOldestPendingMs, value.persistence.oldestPendingMs || 0)
        item.last = value
        item.samples++; samples++
        await appendFile(file, `${JSON.stringify({ timestamp: new Date().toISOString(), instance: i + 1, ...value })}\n`)
      } catch { item.failures++; failures++; onError?.(`实例 ${i + 1} 的 /health 暂不可用。`) }
    }
  }
  const schedule = () => {
    if (stopped) return
    running = collect().finally(() => { if (!stopped) timer = setTimeout(schedule, config.healthIntervalMs) })
  }
  if (config.healthUrls.length) schedule()
  return {
    async stop() {
      stopped = true
      clearTimeout(timer)
      await running
      return { samples, failures, instances: summaries.map(({ previous, url, ...item }) => item),
        assessment: samples ? '查看 health.jsonl 中的保存/未合并增量趋势；有限采样不自动判定长期容量。' : '未采集服务端指标，不能据此判定完整服务端容量。' }
    },
  }
}

export function operationsCsv(operations) {
  return 'clientIndex,sequence,row,column,status,schedulerLagMs,propagationMs\r\n' + operations.map(op =>
    [op.clientIndex, op.sequence, op.row + 1, op.column + 1, op.status, op.schedulerLagMs.toFixed(3), op.propagationMs === null ? '' : op.propagationMs.toFixed(3)].join(',')).join('\r\n') + '\r\n'
}
