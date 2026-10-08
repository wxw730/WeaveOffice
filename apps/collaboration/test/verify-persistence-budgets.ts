import assert from 'node:assert/strict'
import { WSSharedDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import { createCollaborationRoomPersistence, DEFAULT_COLLABORATION_PERSISTENCE_LIMITS, type CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { readCollaborationPersistenceLimits, readCollaborationSnapshotRequestTimeout } from '../src/config.js'
import { createCollaborationServer } from '../src/main.js'
import { createCollaborationPersistenceController } from '../../web/src/lib/collaboration-persistence-controller.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 3000
  while (!condition()) { assert.ok(Date.now() < end, 'Condition timed out'); await delay(5) }
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }

async function verifyBatchAndConfirmation(): Promise<void> {
  const document = new WSSharedDoc('sheet:batch-confirmation'), durable = new Y.Doc()
  const gate = deferred()
  let calls = 0, compactions = 0
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save(_id, update) { if (++calls === 1) await gate.promise; Y.applyUpdate(durable, update) },
    async compact() { compactions++ }, async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 7, limits: { batchMaxUpdates: 3 } })
  try {
    await rooms.prepare(document.name, document)
    const text = document.getText('text')
    text.insert(0, 'A')
    const frozen = rooms.captureExport(document.name, document)
    await until(() => calls === 1) // First update starts immediately, without a batch window.
    for (let index = 1; index < 12; index++) text.insert(index, String(index % 10))
    const all = rooms.captureExport(document.name, document)
    assert.equal(rooms.getHealth().pendingUpdates, 12, 'In-flight save remains unconfirmed')
    assert.ok(rooms.getHealth().pendingBytes > 0)
    gate.resolve()
    await Promise.all([frozen.saved, all.saved])
    await until(() => rooms.getHealth().savingRooms === 0)
    assert.equal(calls, 5, 'Only already queued updates merge into batches of at most three')
    assert.equal(compactions, 1, 'Threshold counts original updates, not merged SQL rows')
    assert.equal(durable.getText('text').toString(), text.toString())
    const captured = new Y.Doc()
    try { Y.applyUpdate(captured, frozen.snapshot); assert.equal(captured.getText('text').toString(), 'A') } finally { captured.destroy() }
    assert.equal(rooms.getHealth().pendingUpdates, 0)
    assert.equal(rooms.getHealth().pendingBytes, 0)
    assert.equal(rooms.getHealth().oldestPendingMs, 0)
  } finally { gate.resolve(); await rooms.close(); document.destroy(); durable.destroy() }
}

async function verifyByteBudgetAndDeletes(): Promise<void> {
  const document = new WSSharedDoc('sheet:batch-bytes'), durable = new Y.Doc()
  const calls: number[] = []
  const persistence: CollaborationPersistence = {
    async load() { return null }, async save(_id, update) { calls.push(update.byteLength); Y.applyUpdate(durable, update) },
    async compact() {}, async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0, limits: { batchMaxBytes: 50 } })
  try {
    await rooms.prepare(document.name, document)
    const text = document.getText('text')
    for (let index = 0; index < 10; index++) text.insert(index, 'x')
    await rooms.captureExport(document.name, document).saved
    assert.ok(calls.every(size => size <= 50))
    const before = calls.length
    text.insert(0, 'y'.repeat(500))
    text.delete(0, 501)
    await rooms.captureExport(document.name, document).saved
    assert.equal(calls.length, before + 2, 'Oversized accepted update is saved alone; delete remains ordered')
    assert.ok(calls[before]! > 50)
    assert.equal(durable.getText('text').toString(), text.toString())
  } finally { await rooms.close(); document.destroy(); durable.destroy() }
}

async function verifyBacklog(kind: 'count' | 'bytes' | 'age', fail: boolean): Promise<void> {
  const document = new WSSharedDoc(`sheet:backlog-${kind}-${fail}`), durable = new Y.Doc()
  const gate = deferred()
  let calls = 0
  const statuses: string[] = []
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save(_id, update) { if (++calls === 1) { await gate.promise; if (fail) throw new Error('Injected SQL failure') } Y.applyUpdate(durable, update) },
    async compact() {}, async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0,
    limits: { batchMaxUpdates: 2, pendingMaxUpdates: kind === 'count' ? 3 : 100, batchMaxBytes: kind === 'bytes' ? 50 : 1024,
      pendingMaxBytes: kind === 'bytes' ? 50 : 1024 * 1024, pendingMaxAgeMs: kind === 'age' ? 25 : 1000 },
    onStatusChange(_room, _doc, status) { statuses.push(status) },
  })
  try {
    await rooms.prepare(document.name, document)
    document.getText('text').insert(0, kind === 'bytes' ? 'x'.repeat(500) : 'A')
    await until(() => calls === 1)
    if (kind === 'count') {
      document.getText('text').insert(1, 'B'); document.getText('text').insert(2, 'C')
    }
    await until(() => rooms.getStatus(document.name) === 'paused')
    assert.equal(rooms.getHealth().backlogPausedRooms, 1)
    assert.throws(() => rooms.captureExport(document.name, document), /unavailable/)
    gate.resolve()
    await until(() => rooms.getHealth().savingRooms === 0)
    if (fail) {
      assert.equal(rooms.getHealth().backlogPausedRooms, 0)
      await delay(60)
      assert.equal(calls, 1, 'SQL failure must stop without automatic retries')
      assert.ok(rooms.getHealth().pendingUpdates > 0)
      assert.ok(rooms.getHealth().pendingBytes > 0)
    } else {
      assert.equal(rooms.getHealth().pendingUpdates, 0, 'Backpressure drains previously accepted increments')
      assert.equal(rooms.getHealth().pendingBytes, 0)
      assert.equal(durable.getText('text').toString(), document.getText('text').toString())
      assert.equal(rooms.getStatus(document.name), 'paused', 'Successful drain does not silently resume editing')
    }
    await rooms.recover(document.name, document)
    assert.equal(rooms.getStatus(document.name), 'healthy')
    assert.equal(durable.getText('text').toString(), document.getText('text').toString())
    assert.equal(rooms.getHealth().pendingUpdates, 0)
    assert.equal(rooms.getHealth().pendingBytes, 0)
    assert.deepEqual(statuses, ['paused', 'recovering', 'healthy'])
  } finally { gate.resolve(); await rooms.close(); document.destroy(); durable.destroy() }
}

async function verifyDiscardAndLateCommit(): Promise<void> {
  const document = new WSSharedDoc('sheet:backlog-discard')
  const gate = deferred()
  let calls = 0
  const persistence: CollaborationPersistence = {
    async load() { return null }, async save() { calls++; await gate.promise },
    async compact() { throw new Error('Discarded room must not compact') }, async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0, limits: { batchMaxUpdates: 1, pendingMaxUpdates: 2 } })
  try {
    await rooms.prepare(document.name, document)
    document.getText('text').insert(0, 'A'); await until(() => calls === 1)
    document.getText('text').insert(1, 'B')
    assert.equal(rooms.getStatus(document.name), 'paused')
    const released = rooms.release(document.name, document)
    gate.resolve()
    assert.equal(await released, true)
    assert.equal(calls, 1, 'Empty paused room discards later unsaved updates, while awaiting already issued SQL')
    assert.equal(rooms.getHealth().pendingBytes, 0)
    assert.equal(rooms.getHealth().pendingUpdates, 0)
  } finally { gate.resolve(); await rooms.close(); document.destroy() }
}

async function verifyNetworkBackpressure(): Promise<void> {
  const gate = deferred(), durable = new Y.Doc()
  let calls = 0
  const persistence: CollaborationPersistence = {
    async load() { return null }, async save(_id, update) { if (++calls === 1) await gate.promise; Y.applyUpdate(durable, update) },
    async compact() {}, async replace() { return 1 }, async close() {},
  }
  const server = createCollaborationServer({ host: '127.0.0.1', port: 0, persistence, compactAfterUpdates: 0,
    persistenceLimits: { batchMaxUpdates: 1, pendingMaxUpdates: 2 } })
  const clients: Array<{ doc: Y.Doc; provider: WebsocketProvider; controller: ReturnType<typeof createCollaborationPersistenceController> }> = []
  try {
    const address = await server.listen()
    for (let index = 0; index < 2; index++) {
      const doc = new Y.Doc()
      const provider = new WebsocketProvider(`ws://127.0.0.1:${address.port}/collaboration`, 'sheet:network-backpressure', doc, {
        disableBc: true, WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      })
      const controller = createCollaborationPersistenceController(provider)
      clients.push({ doc, provider, controller })
      await until(() => provider.synced)
    }
    const [a, b] = clients
    a!.doc.getMap('data').set('first', 'A'); await until(() => calls === 1)
    a!.doc.getMap('data').set('second', 'B')
    await until(() => clients.every(client => client.controller.getStatus() === 'paused'))
    assert.ok(clients.every(client => client.provider.wsconnected), 'Backpressure must retain all existing sockets')
    b!.doc.getMap('data').set('rejected', 'must-not-save')
    await delay(25)
    gate.resolve()
    await until(() => durable.getMap('data').has('second'))
    assert.equal(durable.getMap('data').has('rejected'), false, 'Suspended room rejects new wire writes')
    await assert.rejects(a!.controller.prepareExport(), /保存异常/)
    a!.controller.recover()
    await until(() => clients.every(client => client.controller.getStatus() === 'healthy'))
    assert.equal(calls, 2)
  } finally {
    gate.resolve()
    for (const client of clients) { client.controller.dispose(); client.provider.destroy(); client.doc.destroy() }
    await server.close(); durable.destroy()
  }
}

assert.deepEqual(readCollaborationPersistenceLimits({}), DEFAULT_COLLABORATION_PERSISTENCE_LIMITS)
assert.equal(readCollaborationSnapshotRequestTimeout({}), 30000)
for (const value of ['', '0', '-1', '1.5', 'NaN', '2147483648']) {
  assert.throws(() => readCollaborationSnapshotRequestTimeout({ COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS: value }))
}
assert.throws(() => readCollaborationPersistenceLimits({ COLLABORATION_PERSISTENCE_PENDING_MAX_UPDATES: '1' }), /batch limits/)
assert.throws(() => readCollaborationPersistenceLimits({ COLLABORATION_PERSISTENCE_PENDING_MAX_AGE_MS: '2147483648' }), /timer range/)
await verifyBatchAndConfirmation()
await verifyByteBudgetAndDeletes()
for (const kind of ['count', 'bytes', 'age'] as const) await verifyBacklog(kind, false)
await verifyBacklog('count', true)
await verifyDiscardAndLateCommit()
await verifyNetworkBackpressure()
console.log('Persistence budgets passed: immediate first save, ordered merged batches, byte cap and oversized update, original-update compaction threshold, frozen export confirmation, count/byte/age suspension, no SQL auto-retry, manual recovery and empty-room release.')
