import { randomInt, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { getMaxListeners, setMaxListeners } from 'node:events'
import { loadUsers, mapLimit } from './config.mjs'
import { authorize, login, logout } from './http.mjs'
import { createClient, sleep, until } from './client.mjs'
import { heartbeatLog } from './heartbeat.mjs'
import { assertSamePlan, guardStructure, inspectDocument, listSheets, matchesExpected, writeNumber } from './model.mjs'
import { distribution, operationsCsv, startGeneratorMonitor, startHealthSampler } from './statistics.mjs'

function randomGenerator(seed) {
  let value = seed >>> 0
  return () => { value ^= value << 13; value ^= value >>> 17; value ^= value << 5; return (value >>> 0) / 4294967296 }
}

function payloadTotals(clients) {
  const result = { sentPayloadBytes: 0, receivedPayloadBytes: 0, sentMessages: 0, receivedMessages: 0 }
  for (const client of clients) for (const key of Object.keys(result)) result[key] += client.traffic[key]
  return result
}

function subtract(after, before) {
  return Object.fromEntries(Object.keys(after).map(key => [key, after[key] - before[key]]))
}

async function phase({ config, actors, observerPlan, durationSeconds, expected, nonce, fail, getFault, signal }) {
  const operations = [], pending = new Map()
  const counts = { planned: 0, sent: 0, observed: 0, observedDuringWindow: 0, timedOut: 0, skippedPending: 0, skippedScheduler: 0, skippedBackpressure: 0, skippedOccupied: 0, unattempted: 0 }
  const started = performance.now() + 30, end = started + durationSeconds * 1000
  const stopMonitor = startGeneratorMonitor()
  let generator
  const pendingFinish = (key, status) => {
    const item = pending.get(key)
    if (!item) return
    pending.delete(key)
    clearTimeout(item.timer)
    item.actor.pending = false
    item.operation.status = status
    if (status === 'observed') {
      item.operation.propagationMs = performance.now() - item.sentAt
      counts.observed++
      if (performance.now() <= end) counts.observedDuringWindow++
    } else if (status === 'timeout') counts.timedOut++
  }
  const handler = event => {
    for (const key of event.keysChanged) {
      const item = pending.get(key)
      if (item && observerPlan.cells.get(key)?.v === item.value) pendingFinish(key, 'observed')
    }
  }
  observerPlan.cells.observe(handler)
  const startedWall = new Date().toISOString()
  try {
    await Promise.all(actors.map(async (actor, index) => {
      const offset = config.intervalMs * index / actors.length
      const slots = Math.max(0, Math.ceil((durationSeconds * 1000 - offset) / config.intervalMs))
      counts.planned += slots
      const random = randomGenerator(config.randomSeed + index * 997 + actor.sequence)
      let slot = 0
      while (slot < slots) {
        const scheduled = started + offset + slot * config.intervalMs
        await sleep(Math.max(0, Math.min(50, scheduled - performance.now())))
        if (signal?.aborted) fail(new Error('用户已停止测试。'))
        if (getFault()) break
        const now = performance.now()
        if (now < scheduled) continue
        // No catch-up bursts: skipped deadlines remain in the denominator.
        if (now - scheduled >= config.intervalMs) { slot++; counts.skippedScheduler++; continue }
        if (now >= end) break
        slot++
        if (actor.pending) { counts.skippedPending++; continue }
        if (!actor.client.connected) { fail(actor.client.fault || new Error('客户端不再处于健康同步状态。')); break }
        if (actor.client.bufferedBytes > config.maxBufferedBytes) { counts.skippedBackpressure++; continue }
        const columnOffset = Math.floor(random() * actor.plan.targetColumns.length)
        const key = `${actor.plan.targetRows[index]}:${actor.plan.targetColumns[columnOffset]}`
        const value = nonce * 1000000000 + index * 1000000 + ++actor.sequence
        const operation = { clientIndex: index + 1, sequence: actor.sequence, row: config.target.startRow + index,
          column: config.target.startColumn + columnOffset, status: 'pending', schedulerLagMs: now - scheduled, propagationMs: null }
        const claimId = actor.client.beginEdit(actor.plan.sheetId, operation.row, operation.column)
        if (!claimId) { counts.skippedOccupied++; continue }
        try {
          // Simulate a real edit lifetime, not a selection jump. No draft data
          // is written during the hold. Poll cancellation without per-user
          // AbortSignal listeners, and never commit after a failed/paused run.
          const commitAt = performance.now() + config.editHoldMs
          while (performance.now() < commitAt && !getFault() && !signal?.aborted) {
            await sleep(Math.min(25, commitAt - performance.now()))
          }
          if (getFault() || signal?.aborted || !actor.client.connected) break
          if (actor.client.occupied(actor.plan.sheetId, operation.row, operation.column)) { counts.skippedOccupied++; continue }
          const item = { actor, operation, value, sentAt: performance.now(), timer: null }
          actor.pending = true
          pending.set(key, item)
          item.timer = setTimeout(() => pendingFinish(key, 'timeout'), config.ackTimeoutMs)
          operations.push(operation)
          expected.set(key, value)
          writeNumber(actor.client.document, actor.plan.cells, key, value)
          counts.sent++
        } catch (error) {
          pendingFinish(key, 'write-error')
          fail(error)
          break
        } finally { actor.client.endEdit(claimId) }
      }
    }))
    while (performance.now() < end && !getFault() && !signal?.aborted) await sleep(Math.min(50, end - performance.now()))
    generator = stopMonitor()
    if (!getFault() && !signal?.aborted) await until(() => pending.size === 0 || Boolean(getFault()), config.ackTimeoutMs + 1000, signal, '剩余更新传播')
  } finally {
    for (const key of [...pending.keys()]) pendingFinish(key, 'aborted')
    observerPlan.cells.unobserve(handler)
    generator ||= stopMonitor()
  }
  counts.unattempted = Math.max(0, counts.planned - counts.sent - counts.skippedPending - counts.skippedScheduler - counts.skippedBackpressure - counts.skippedOccupied)
  return {
    startedAt: startedWall, configuredDurationSeconds: durationSeconds,
    elapsedIncludingDrainSeconds: Math.max(0, (performance.now() - started) / 1000), counts,
    deliveryRateOfPlanned: counts.planned ? counts.observed / counts.planned : null,
    deliveryRateOfSent: counts.sent ? counts.observed / counts.sent : null,
    observedDuringWindowPerSecond: durationSeconds ? counts.observedDuringWindow / durationSeconds : 0,
    propagationMs: distribution(operations.filter(op => op.status === 'observed').map(op => op.propagationMs)),
    schedulerLagMs: distribution(operations.map(op => op.schedulerLagMs)), generator, operations,
  }
}

async function runStage(config, identities, count, directory, { signal, log }) {
  const stage = { clients: count, observerConnections: 1, status: 'failed', initialSyncMs: null }
  const clients = [], disposers = [], expected = new Map(), actors = []
  let fault = null, observer, sampler, heartbeat
  const fail = error => { fault ||= error }
  const nonce = randomInt(1, 1000000)
  try {
    await mkdir(directory, { recursive: true })
    heartbeat = heartbeatLog(path.join(directory, 'heartbeat.jsonl'))
    observer = createClient(config, identities[0], { observer: true, signal, onFailure: fail, heartbeat })
    clients.push(observer)
    await observer.ready()
    const observerPlan = inspectDocument(observer.document, config, count)
    disposers.push(guardStructure(observerPlan, fail))
    const syncTimes = []
    // Limited setup concurrency and spacing: login/connection spikes are not
    // silently counted as steady-state edit performance.
    await mapLimit(identities.slice(0, count), config.setupConcurrency, async (identity, index) => {
      if (fault || signal?.aborted) throw fault || new Error('用户已停止测试。')
      await sleep(config.connectionSpacingMs)
      const client = createClient(config, identity, { signal, onFailure: fail, heartbeat, clientIndex: index + 1 })
      clients.push(client)
      syncTimes.push(await client.ready())
      const plan = inspectDocument(client.document, config, count)
      assertSamePlan(observerPlan, plan)
      disposers.push(guardStructure(plan, fail))
      actors[index] = { client, plan, pending: false, sequence: 0 }
    })
    if (fault) throw fault
    stage.initialSyncMs = distribution(syncTimes)
    const common = { config, actors, observerPlan, expected, nonce, fail, getFault: () => fault, signal }
    log(`${count} 人已连接（另有 1 个只读观察连接），预热 ${config.warmupSeconds} 秒。`)
    const warmup = await phase({ ...common, durationSeconds: config.warmupSeconds })
    stage.editingPresence = { enabled: true, editHoldMs: config.editHoldMs,
      meaning: 'Awareness 开始编辑→停留→提交数据→释放；传播延迟从数据提交起算，不含模拟输入停留。不是完整浏览器渲染压测。' }
    stage.warmup = { sent: warmup.counts.sent, observed: warmup.counts.observed }
    if (fault || warmup.counts.sent !== warmup.counts.observed) throw fault || new Error('预热修改未全部送达，拒绝开始正式采样。')
    sampler = startHealthSampler(config, path.join(directory, 'health.jsonl'), log)
    const trafficBefore = payloadTotals(clients)
    log(`开始 ${count} 人正式采样：${config.durationSeconds} 秒，每人每 ${config.intervalMs}ms 编辑一次。`)
    const progress = setInterval(() => log(`${count} 人采样中；压测机 RSS ${Math.round(process.memoryUsage().rss / 1048576)} MiB。`), 10000)
    let measured
    try { measured = await phase({ ...common, durationSeconds: config.durationSeconds }) } finally { clearInterval(progress) }
    stage.payloadTraffic = { ...subtract(payloadTotals(clients), trafficBefore), meaning: 'WebSocket 应用层消息字节，非压缩后 TCP 流量；含协同和在线状态消息。' }
    stage.serverHealth = await sampler.stop()
    stage.serverHealth.scope = '正式写入窗口及最后在途传播等待期间的近似采样；不含预热或末尾保存/新连接核对。'
    sampler = null
    const { operations, ...metrics } = measured
    stage.measurement = metrics
    await writeFile(path.join(directory, 'operations.csv'), operationsCsv(operations))
    if (fault || signal?.aborted) throw fault || new Error('用户已停止测试。')
    await until(() => [observerPlan, ...actors.map(actor => actor.plan)].every(plan => matchesExpected(plan.cells, expected)),
      config.connectTimeoutMs, signal, '所有客户端最终数据核对')
    stage.allClientsConsistent = true
    stage.touchedCellCount = expected.size
    // One barrier per stage, outside sampling. This uses the existing export
    // confirmation, NOT an export/conversion request or a version save.
    stage.saveCheckpoint = await observer.checkpoint()
    if (!stage.saveCheckpoint.ok) throw new Error('阶段末保存确认失败；不把已广播当成已保存。')
    const freshIdentity = await authorize(config, identities[0], signal)
    if (freshIdentity.generation !== identities[0].generation || freshIdentity.documentId !== identities[0].documentId) throw new Error('文档代际或身份发生变化。')
    const fresh = createClient(config, freshIdentity, { observer: true, signal, onFailure: fail, heartbeat, role: 'fresh' })
    clients.push(fresh)
    await fresh.ready()
    const freshPlan = inspectDocument(fresh.document, config, count)
    assertSamePlan(observerPlan, freshPlan)
    if (!matchesExpected(freshPlan.cells, expected)) throw new Error('新连接未恢复本轮最终内容。')
    stage.freshClientConsistent = true
    stage.recoveryMeaning = '新建空 Y.Doc、首次同步后核对；房间可能仍在内存，不代表进程重启后的数据库/对象存储冷恢复。'
    if (fault) throw fault
    stage.status = 'completed'
    stage.clientCriteriaPassed = metrics.propagationMs.p99 !== null && metrics.propagationMs.p99 < 1000 &&
      metrics.deliveryRateOfPlanned >= 0.99 && !metrics.generator.warning
    log(`${count} 人完成：P99 ${metrics.propagationMs.p99?.toFixed(2) ?? '无样本'}ms，计划达成率 ${((metrics.deliveryRateOfPlanned ?? 0) * 100).toFixed(2)}%。`)
  } catch (error) {
    stage.error = error.message
    log(`${count} 人档位停止：${error.message}`)
  } finally {
    if (sampler) stage.serverHealth = await sampler.stop()
    stage.serverHealth ||= { assessment: '未采集服务端指标。', samples: 0 }
    for (const dispose of disposers.reverse()) dispose()
    for (const client of clients.reverse()) client.close()
    if (heartbeat) {
      stage.heartbeat = await heartbeat.finish()
      const { firstUnexpectedClose: close, logError, droppedRecords } = stage.heartbeat
      if (close) log(`连接异常关闭 code=${close.code} source=${close.source} localPort=${close.socket.localPort ?? '-'} lastMessageAgoMs=${close.socket.lastMessageAgoMs ?? '-'} role=${close.role} clientIndex=${close.clientIndex ?? '-'} connectionId=${close.connectionId ?? '-'} lastSequence=${close.lastSequence ?? '-'}`)
      if (logError || droppedRecords) log('心跳明细未完整写入，请查看报告 heartbeat 字段。')
    }
    await writeFile(path.join(directory, 'report.json'), JSON.stringify(stage, null, 2))
  }
  return stage
}

export async function execute(config, { run = false, confirmDocument, signal, log = console.log } = {}) {
  if (run && confirmDocument !== config.collaborationKey) throw new Error('写入必须显式传入 --confirm-document=详情地址中的协作标识。')
  const count = Math.max(...config.stages)
  const users = await loadUsers(config.usersFile, count)
  const runId = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}`
  const directory = path.join(config.resultsDirectory, runId)
  const report = { version: 1, runId, mode: run ? 'write' : 'check-only', documentUrl: config.documentUrl,
    sheetName: config.sheetName, range: config.range, stages: [], status: 'failed', logoutFailures: 0,
    scope: 'Node 脚本客户端的单元格增量传播；不运行 Univer，不包含浏览器渲染、公式计算或图片下载。' }
  const grants = []
  let probe
  await mkdir(directory, { recursive: true })
  // y-websocket intentionally registers one process-exit listener per client.
  // Bound the allowance to the configured population and restore it afterwards;
  // do not globally disable listener warnings or alter the dependency sources.
  const previousProcessLimit = process.getMaxListeners()
  const previousSignalLimit = signal ? getMaxListeners(signal) : null
  if (previousProcessLimit !== 0) process.setMaxListeners(Math.max(previousProcessLimit, count + 32))
  if (signal && previousSignalLimit !== 0) setMaxListeners(Math.max(previousSignalLimit, count + 32), signal)
  try {
    log(`预检查 ${count} 个工号的宿主登录与编辑权限；${run ? '本次将真实写入测试文档' : '本次不写入单元格'}。`)
    const identities = await mapLimit(users, config.setupConcurrency, async (userId, index) => {
      if (signal?.aborted) throw new Error('用户已停止测试。')
      try {
        const identity = await login(config, userId, signal)
        grants.push(identity)
        return await authorize(config, identity, signal)
      } catch (error) { throw new Error(`第 ${index + 1} 个账号：${error.message}`) }
    })
    if (identities.some(identity => identity.documentId !== identities[0].documentId || identity.generation !== identities[0].generation)) throw new Error('各账号看到的文档或代际不同。')
    probe = createClient(config, identities[0], { signal, observer: true })
    const milliseconds = await probe.ready()
    report.availableSheets = listSheets(probe.document)
    log(`发现工作表：${JSON.stringify(report.availableSheets.map(sheet => sheet.name))}`)
    const plan = inspectDocument(probe.document, config, count)
    report.preflight = { authorizedUsers: identities.length, schemaVersion: plan.version, rowCount: plan.rows.length,
      columnCount: plan.columns.length, probeInitialSyncMs: milliseconds, probeWrites: 0,
      note: '检查模式只验证一个 WebSocket 连接；正式测试会逐个验证全部连接。' }
    log(`预检查通过：${config.sheetName}，${plan.rows.length} 行 × ${plan.columns.length} 列，Schema ${plan.version}。`)
    probe.close(); probe = null
    if (run) {
      for (const n of config.stages) {
        if (signal?.aborted) throw new Error('用户已停止测试。')
        const stage = await runStage(config, identities, n, path.join(directory, `clients-${n}`), { signal, log })
        report.stages.push(stage)
        if (stage.status !== 'completed' || !stage.clientCriteriaPassed) {
          report.status = stage.status === 'completed' ? 'criteria-not-met' : 'failed'
          return report
        }
      }
    }
    report.status = 'completed'
    return report
  } catch (error) {
    report.error = error.message
    log(`停止：${error.message}`)
    return report
  } finally {
    probe?.close()
    // Only revoke the sessions created by THIS invocation. Never read a user's
    // browser cookie, cache credentials on disk, or revoke their other sessions.
    const cleanupDeadline = performance.now() + 30000
    await mapLimit(grants, config.setupConcurrency, async identity => {
      if (performance.now() >= cleanupDeadline) { report.logoutFailures++; return }
      try { await logout(config, identity) } catch { report.logoutFailures++ }
    })
    report.finishedAt = new Date().toISOString()
    report.resultsDirectory = directory
    process.setMaxListeners(previousProcessLimit)
    if (signal) setMaxListeners(previousSignalLimit, signal)
    await writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2))
    log(`结果：${path.join(directory, 'report.json')}`)
    if (report.logoutFailures) log(`${report.logoutFailures} 个测试 Session 的退出请求失败，按服务端有效期自然过期；不要发送 Cookie。`)
  }
}
