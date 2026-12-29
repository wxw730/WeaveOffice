import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import { createClient, until } from '../lib/client.mjs'
import { heartbeatLog } from '../lib/heartbeat.mjs'
import { normalizeConfig, parseRange, loadUsers } from '../lib/config.mjs'
import { inspectDocument, readOrder, guardStructure, writeNumber } from '../lib/model.mjs'
import { distribution, sanitizeHealth } from '../lib/statistics.mjs'
import { execute } from '../lib/runner.mjs'
import { fixtureDocument, fixtureServer } from './helpers.mjs'

const valid = { documentUrl: 'http://127.0.0.1:8080/collaborative-sheet/test', sheetName: '工作表1', range: 'A2:Z501' }
const silent = { log() {} }

test('strict configuration: target confirmation, bounded load, no URL credentials or typos', () => {
  assert.deepEqual(parseRange('a2:z501'), { startRow: 1, endRow: 500, startColumn: 0, endColumn: 25 })
  for (const range of ['A0:B2', 'B2:A1', 'A1:XFD1000000', 'A1']) assert.throws(() => parseRange(range))
  for (const extra of [ { documentUrl: `${valid.documentUrl}?token=secret` }, { documentUrl: 'http://a:b@localhost/collaborative-sheet/test' },
    { websocketUrl: 'ws://another-host/collaboration' }, { stages: [10, 5] }, { stages: [501] }, { durationSeconds: 3600, intervalMs: 100 },
    { setupConcurrency: 99 }, { typo: true }, { range: 'A1:A2' }, { editHoldMs: 2000 }, { editHoldMs: -1 } ]) assert.throws(() => normalizeConfig({ ...valid, ...extra }, '/tmp'))
  assert.equal(normalizeConfig(valid, '/tmp').editHoldMs, 800)
  assert.equal(normalizeConfig({ ...valid, intervalMs: 100, durationSeconds: 1 }, '/tmp').editHoldMs, 50)
})

test('v13 fractional order, sparse numeric edits preserve styles, no structure creation', () => {
  const { document, root, cells } = fixtureDocument()
  try {
    root.get('rowPositions').set('row-2', '-1/2')
    assert.equal(readOrder(root, 'row')[0], 'row-2')
    const config = normalizeConfig(valid, '/tmp')
    const plan = inspectDocument(document, config, 10)
    cells.set('row-0:column-0', { v: 'old', t: 1, f: '=1', p: { body: 'old' }, s: 'shared-style' })
    writeNumber(document, cells, 'row-0:column-0', 123)
    assert.deepEqual(cells.get('row-0:column-0'), { v: 123, t: 2, s: 'shared-style' })
    let changes = 0
    const stop = guardStructure(plan, () => changes++)
    writeNumber(document, cells, 'row-0:column-0', 124)
    assert.equal(changes, 0)
    root.get('columnPositions').set('column-0', '1/2')
    assert.equal(changes, 1)
    stop()
    root.get('permissionRules').set('protected', new Y.Map())
    assert.throws(() => inspectDocument(document, config, 10), /permissionRules/u)
  } finally { document.destroy() }
})

test('sample percentiles and health allowlist never serialize extra secrets', () => {
  assert.equal(distribution([4, 1, 3, 2]).p95, 4)
  assert.equal(distribution([]).p99, null)
  const health = sanitizeHealth({ sessionToken: 'secret', runtime: { residentSetBytes: 123, cookie: 'secret' }, persistence: { enabled: true, pendingUpdates: 2 } })
  assert.equal(health.runtime.residentSetBytes, 123)
  assert.ok(!JSON.stringify(health).includes('secret'))
})

test('check-only authenticates, passes WS Cookie and room routing but never edits; cleans sessions', async () => {
  const server = await fixtureServer()
  try {
    await assert.rejects(execute(server.config, { ...silent, run: true, confirmDocument: 'wrong' }), /confirm-document/u)
    assert.equal(server.metrics.httpCalls.length, 0)
    const report = await execute(server.config, silent)
    assert.equal(report.status, 'completed')
    assert.equal(report.preflight.authorizedUsers, 4)
    assert.equal(report.preflight.probeWrites, 0)
    assert.equal(server.metrics.cellUpdates, 0)
    assert.equal(server.metrics.editStarts, 0)
    assert.equal(server.metrics.websocketHeadersValidated, 1)
    assert.equal(server.sessions.size, 0)
  } finally { await server.close() }
})

test('multiple stages: real protocol broadcast, planned counts, CSV, checkpoints and fresh clients', async () => {
  const server = await fixtureServer()
  try {
    server.config.stages = [2, 4]
    // This is a protocol/cleanup test, not a 100ms scheduler benchmark. Leave
    // ample room for local GC/OS scheduling between the hold and the next slot.
    server.config.intervalMs = 500
    server.config.editHoldMs = 100
    server.config.durationSeconds = 2
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    assert.equal(report.status, 'completed', JSON.stringify(report))
    assert.equal(report.stages.length, 2)
    for (const stage of report.stages) {
      assert.equal(stage.status, 'completed')
      assert.equal(stage.measurement.counts.planned, stage.clients * 4)
      assert.equal(stage.measurement.counts.sent, stage.measurement.counts.observed)
      assert.ok(stage.payloadTraffic.sentPayloadBytes > 0)
      assert.equal(stage.allClientsConsistent, true)
      assert.equal(stage.freshClientConsistent, true)
      assert.equal(stage.saveCheckpoint.ok, true)
      const csv = await readFile(path.join(report.resultsDirectory, `clients-${stage.clients}`, 'operations.csv'), 'utf8')
      assert.ok(csv.includes(',observed,'))
      const health = await readFile(path.join(report.resultsDirectory, `clients-${stage.clients}`, 'health.jsonl'), 'utf8')
      assert.ok(!health.includes('secret-field'))
    }
    assert.equal(server.metrics.checkpointRequests, 2)
    assert.ok(server.metrics.editStarts > 0)
    assert.equal(server.metrics.editStarts, server.metrics.editReleases)
    assert.equal(server.metrics.updatesWithoutClaim, 0)
    assert.ok(!JSON.stringify(report).includes('secret'))
    assert.equal(server.sessions.size, 0)
    assert.equal(report.logoutFailures, 0)
  } finally { await server.close() }
})

test('heartbeat trace correlates 4008 to an editor, echoes once and omits opaque control payloads', async () => {
  const connectionId = '12345678-1234-4000-8000-123456789abc'
  const tagged = `wo1:${connectionId}:19:${Date.now()}`
  const pongs = []
  const server = await fixtureServer({ users: 1, onSocket(socket, order) {
    if (order !== 3) return // preflight, observer, first editor
    socket.on('pong', data => {
      pongs.push(data.toString())
      if (data.toString() === tagged) socket.close(4008, 'secret-reason')
    })
    socket.ping('secret-frame')
    socket.ping(tagged)
  } })
  try {
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    const stage = report.stages[0]
    assert.match(stage.error, /4008/u)
    assert.deepEqual(pongs, ['secret-frame', tagged])
    assert.equal(stage.heartbeat.pingsReceived, 2)
    assert.equal(stage.heartbeat.pongsWritten, 2)
    assert.equal(stage.heartbeat.untaggedPings, 1)
    assert.equal(stage.heartbeat.logError, false)
    const trace = await readFile(path.join(report.resultsDirectory, 'clients-1', 'heartbeat.jsonl'), 'utf8')
    assert.ok(!trace.includes('secret'))
    const events = trace.trim().split('\n').map(line => JSON.parse(line)).filter(item => item.connectionId === connectionId)
    assert.deepEqual(events.map(item => item.event), ['ping_received', 'pong_written', 'unexpected_close'])
    assert.ok(events.every(item => item.clientIndex === 1 && item.role === 'editor'))
    assert.equal(events[0].sequence, 19)
    assert.ok(events[1].pongWriteMs >= 0)
    assert.equal(stage.heartbeat.firstUnexpectedClose.connectionId, connectionId)
    assert.equal(stage.heartbeat.firstUnexpectedClose.code, 4008)
    assert.equal(events[2].source, 'websocket_close')
    assert.ok(events[2].socket.localPort > 0)
    assert.ok(events[2].socket.bytesRead > 0)
    assert.ok(events[2].history.length > 0)
  } finally { await server.close() }
})

test('lost broadcasts reduce attainment and fail consistency rather than reporting ws.send success', async () => {
  const server = await fixtureServer({ users: 2, dropUpdates: true })
  try {
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    assert.equal(report.status, 'failed')
    const measured = report.stages[0].measurement
    assert.ok(measured.counts.sent > 0)
    assert.equal(measured.counts.observed, 0)
    assert.ok(measured.counts.timedOut > 0)
    assert.equal(measured.deliveryRateOfPlanned, 0)
    assert.equal(server.sessions.size, 0)
  } finally { await server.close() }
})

test('viewer preflight failure logs out every session created before failure', async () => {
  const server = await fixtureServer({ users: 4, denyIndex: 1 })
  try {
    const report = await execute(server.config, silent)
    assert.equal(report.status, 'failed')
    assert.match(report.error, /编辑权限/u)
    assert.equal(server.metrics.cellUpdates, 0)
    assert.equal(server.sessions.size, 0)
  } finally { await server.close() }
})

test('server pause stops new edits; does not issue recover messages or retry writes', async () => {
  const server = await fixtureServer({ users: 2, pauseAfterUpdate: true })
  try {
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    assert.equal(report.status, 'failed')
    assert.match(report.stages[0].error, /持久化暂停/u)
    assert.ok(server.metrics.cellUpdates < 5)
    assert.equal(server.sessions.size, 0)
  } finally { await server.close() }
})

test('failed save confirmation cannot count as a passed stage', async () => {
  const server = await fixtureServer({ users: 2, checkpointOk: false })
  try {
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    assert.equal(report.status, 'failed')
    assert.match(report.stages[0].error, /保存确认失败/u)
    assert.equal(report.stages[0].saveCheckpoint.ok, false)
  } finally { await server.close() }
})

test('duplicate user file fails before issuing any HTTP request', async () => {
  const server = await fixtureServer({ users: 2 })
  try {
    await writeFile(server.config.usersFile, 'same\nsame\n')
    await assert.rejects(loadUsers(server.config.usersFile, 2), /重复/u)
    await assert.rejects(execute(server.config, silent), /重复/u)
    assert.equal(server.metrics.httpCalls.length, 0)
  } finally { await server.close() }
})

test('cancelling during editing hold releases claims without committing a draft', async () => {
  const server = await fixtureServer({ users: 2 })
  const controller = new AbortController()
  try {
    server.config.intervalMs = 1000
    server.config.editHoldMs = 800
    const running = execute(server.config, { ...silent, run: true, confirmDocument: server.key, signal: controller.signal })
    const deadline = Date.now() + 5000
    while (!server.metrics.editStarts && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(server.metrics.editStarts > 0)
    controller.abort()
    const report = await running
    assert.equal(report.status, 'failed')
    assert.equal(server.metrics.cellUpdates, 0)
    assert.equal(server.metrics.editStarts, server.metrics.editReleases)
    assert.equal(server.sessions.size, 0)
  } finally { controller.abort(); await server.close() }
})

test('foreign editing claims skip occupied targets without bypassing the advisory lock', async () => {
  const server = await fixtureServer({ users: 1 })
  try {
    server.config.range = 'A2:A2'
    server.config.target = parseRange('A2:A2')
    server.awareness.setLocalState({ user: { id: 'human', name: 'Human', color: '#DC2626' },
      editingCell: { claimId: 'human-edit', sheetId: 'sheet-1', range: { startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 } } })
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    assert.equal(report.status, 'criteria-not-met')
    assert.equal(report.stages[0].measurement.counts.sent, 0)
    assert.equal(report.stages[0].measurement.counts.skippedOccupied, 10)
    assert.equal(server.metrics.cellUpdates, 0)
  } finally { await server.close() }
})

test('over one hundred clients converge and report attained load honestly, independent of machine speed', async () => {
  const server = await fixtureServer({ users: 120 })
  const listeners = process.listenerCount('exit'), listenerLimit = process.getMaxListeners()
  try {
    server.config.intervalMs = 2000
    server.config.durationSeconds = 2
    server.config.ackTimeoutMs = 10000
    const report = await execute(server.config, { ...silent, run: true, confirmDocument: server.key })
    assert.ok(['completed', 'criteria-not-met'].includes(report.status), JSON.stringify(report))
    assert.equal(report.stages[0].status, 'completed')
    assert.equal(report.stages[0].clients, 120)
    assert.equal(report.stages[0].measurement.counts.planned, 120)
    assert.ok(report.stages[0].measurement.counts.observed > 0)
    assert.equal(report.stages[0].allClientsConsistent, true)
    assert.equal(report.stages[0].freshClientConsistent, true)
    assert.equal(server.sessions.size, 0)
    assert.equal(process.listenerCount('exit'), listeners)
    assert.equal(process.getMaxListeners(), listenerLimit)
  } finally { await server.close() }
})

test('user cancellation stops writes and cleans connections/sessions and abort listeners', async () => {
  const server = await fixtureServer({ users: 4 })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 300)
  try {
    server.config.durationSeconds = 10
    const report = await execute(server.config, { ...silent, signal: controller.signal, run: true, confirmDocument: server.key })
    assert.equal(report.status, 'failed')
    assert.equal(server.sessions.size, 0)
    assert.ok(server.metrics.cellUpdates < 100)
  } finally { clearTimeout(timer); await server.close() }
})

test('compact-v1 downlink restores occupied ranges and distinguishes releases from stale claims', async () => {
  let peer
  const server = await fixtureServer({ users: 1, onSocket(ws) { peer = ws } })
  const cookie = 'weaveoffice_session=test'
  server.sessions.set(cookie, 'test')
  const client = createClient(server.config, { cookie, generation: 1, role: 'editor' }, { observer: true })
  try {
    await client.ready()
    assert.equal(new URL(client.provider.url).searchParams.get('awareness'), 'compact-v1')
    const id = client.document.clientID + 1
    const send = (clock, fields) => {
      const record = encoding.createEncoder(), frame = encoding.createEncoder()
      for (const value of [1, id, clock]) encoding.writeVarUint(record, value)
      encoding.writeVarString(record, JSON.stringify(fields))
      encoding.writeVarUint(frame, 6)
      encoding.writeVarUint8Array(frame, encoding.toUint8Array(record))
      peer.send(encoding.toUint8Array(frame))
    }
    const user = ['001', '用户', '#0080ff', 'sheet-1']
    const claim = [...user, 'claim', null, 1, 2, 3, 4]
    send(1, claim)
    await until(() => client.occupied('sheet-1', 2, 3), 1000, null, '占用')
    assert.ok(!client.occupied('sheet-1', 4, 3))
    send(2, [...user, null])
    send(1, claim)
    send(3, [...user, 'next', 'sheet-2', 0, 0, 0, 0])
    await until(() => client.occupied('sheet-2', 0, 0), 1000, null, '切换')
    assert.ok(!client.occupied('sheet-1', 2, 3))
    assert.equal(client.provider.awareness.states.get(id).user.name, '用户')
  } finally { client.close(); await server.close() }
})

test('local y-websocket silence watchdog records code 0 before cleanup and preserves socket history once', async () => {
  const server = await fixtureServer({ users: 1 })
  const cookie = 'weaveoffice_session=secret'
  server.sessions.set(cookie, 'test')
  const filename = path.join(path.dirname(server.config.usersFile), 'heartbeat.jsonl')
  const heartbeat = heartbeatLog(filename)
  const client = createClient(server.config, { cookie, generation: 1, role: 'editor' }, { heartbeat, observer: true })
  try {
    await client.ready()
    client.provider.wsLastMessageReceived = Date.now() - 31000
    await until(() => client.fault, 5000, null, '触发本地超时')
    assert.match(client.fault.message, /（0）/u)
    client.close()
    const stats = await heartbeat.finish()
    assert.equal(stats.firstUnexpectedClose.source, 'provider_watchdog')
    assert.ok(stats.firstUnexpectedClose.providerSilenceMs > 30000)
    assert.ok(stats.firstUnexpectedClose.socket.messages > 0)
    const text = await readFile(filename, 'utf8')
    assert.ok(!text.includes('secret'))
    const event = JSON.parse(text.trim())
    assert.equal(event.code, 0)
    assert.equal(event.socket.readyState, 1)
    assert.ok(event.socket.bytesWritten > 0 && event.socket.bytesRead > 0)
    assert.equal(typeof event.socket.paused, 'boolean')
    assert.ok(event.history.length >= 1 && event.history.length <= 12)
  } finally { client.close(); await heartbeat.finish(); await server.close() }
})
