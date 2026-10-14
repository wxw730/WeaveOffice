import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { WSSharedDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import type { AppDatabase, DatabaseConnection } from '@weaveoffice/database'
import type { ObjectStorage } from '@weaveoffice/object-storage'
import { createCollaborationRoomPersistence, createMySqlCollaborationPersistence, createObjectStorageCollaborationSnapshotStore,
  type CollaborationPersistence, type CollaborationSnapshotStore, type CollaborationSnapshotDescriptor } from '../src/index.js'
import { createSnapshotCleanupQueue } from '../src/persistence/compaction-maintenance.js'
import { readCollaborationCompactionSettings } from '../../../apps/collaboration/src/config.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
async function until(check: () => boolean) {
  const end = Date.now() + 3000
  while (!check()) { assert.ok(Date.now() < end, 'condition timed out'); await delay(5) }
}
function waitForAbort(signal?: AbortSignal): Promise<never> {
  assert.ok(signal)
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}
const source = new Y.Doc()
source.getText('text').insert(0, 'durable')
const update = Y.encodeStateAsUpdate(source)
source.destroy()
const descriptor: CollaborationSnapshotDescriptor = { objectKey: 'old.yjs', byteSize: update.length, etag: null,
  sha256: createHash('sha256').update(update).digest('hex') }

function databaseFixture() {
  const events: string[] = []
  const connection: DatabaseConnection = {
    async beginTransaction() { events.push('begin') }, async commit() { events.push('commit') },
    async rollback() { events.push('rollback') }, release() { events.push('release') },
    async execute(sql) { events.push(sql); return { affectedRows: 1, insertId: 0 } },
    async queryRows<Row extends object>(sql: string): Promise<Row[]> {
      if (sql.includes('from documents')) return [{ id: 'test', sequence: 2, generation: 1 }] as unknown as Row[]
      if (sql.includes('from yjs_document_snapshots')) return [{ revision_no: 1, object_key: descriptor.objectKey, byte_size: descriptor.byteSize, sha256: descriptor.sha256, etag: null }] as unknown as Row[]
      if (sql.includes('from yjs_document_updates')) return [{ revision_no: 2, update: Buffer.from(update) }] as unknown as Row[]
      throw new Error('Unexpected SQL')
    },
  }
  const database: AppDatabase = { ...connection, async check() {}, async close() {}, async getConnection() { return connection } }
  return { database, connection, events }
}

async function verifySharedBudget() {
  const fixture = databaseFixture()
  let uploadStarted = false, uploadAborted = false
  const storage: ObjectStorage = {
    async check() {}, async close() {}, async headObject() { return null }, async deleteObject() {},
    async getObject() { await delay(70); return { body: update, contentType: 'application/octet-stream', etag: null, contentLength: update.length, lastModified: null, metadata: {} } },
    async putObject(_input, options) {
      uploadStarted = true
      try { return await waitForAbort(options?.signal) } finally { uploadAborted = true }
    },
  }
  const snapshots = createObjectStorageCollaborationSnapshotStore(storage, { requestTimeoutMs: 2000 })
  const persistence = createMySqlCollaborationPersistence(fixture.database, { snapshots, compactionTimeoutMs: 120 })
  try {
    const start = Date.now()
    await assert.rejects(persistence.compact('test'), { name: 'CompactionTimeoutError' })
    assert.ok(uploadStarted && uploadAborted)
    assert.ok(Date.now() - start < 800, 'Upload must use the remaining total budget, not its own 2 second timeout')
    assert.deepEqual(fixture.events, ['begin', 'rollback', 'release'], 'Timeout must not publish or delete increments')
    const report = persistence.getCompactionDiagnostics!().last!
    assert.equal(report.failedStage, 'upload')
    assert.ok(report.stageMs.download! >= 60)
    assert.equal(report.updateCount, 1)
    assert.equal(report.snapshotBytes, update.length)
  } finally { await persistence.close() }
}

async function verifyCleanupAndCommitBoundary() {
  const fixture = databaseFixture()
  let cleanupStarted = false, cleanupAborted = false
  const snapshots: CollaborationSnapshotStore = {
    async load() { return update }, async save() { return { ...descriptor, objectKey: 'new.yjs' } },
    async delete(value, options) {
      assert.equal(value.objectKey, 'old.yjs')
      assert.ok(fixture.events.includes('commit') && fixture.events.includes('release'))
      cleanupStarted = true
      try { await waitForAbort(options?.signal) } finally { cleanupAborted = true }
    },
  }
  const persistence = createMySqlCollaborationPersistence(fixture.database, { snapshots })
  await persistence.compact('test')
  assert.ok(cleanupStarted && !cleanupAborted, 'compact resolves without waiting for object deletion')
  await persistence.save('test', update)
  assert.equal(fixture.events.filter(event => event === 'commit').length, 2)
  await persistence.close()
  assert.ok(cleanupAborted, 'shutdown aborts the active cleanup before closing clients')

  const late = databaseFixture()
  late.connection.commit = async () => { await delay(60); late.events.push('commit') }
  const deleted: string[] = []
  const latePersistence = createMySqlCollaborationPersistence(late.database, { compactionTimeoutMs: 30,
    snapshots: { ...snapshots, async delete(value) { deleted.push(value.objectKey) } } })
  await latePersistence.compact('test')
  assert.equal(latePersistence.getCompactionDiagnostics!().last!.outcome, 'success')
  assert.ok(!late.events.includes('rollback'))
  assert.ok(!deleted.includes('new.yjs'), 'Expiration during a successful commit must not delete the published object')
  await latePersistence.close()

  const acquire = databaseFixture()
  acquire.database.getConnection = async () => { await delay(40); return acquire.connection }
  const acquired = createMySqlCollaborationPersistence(acquire.database, { snapshots, compactionTimeoutMs: 10 })
  await assert.rejects(acquired.compact('test'), { name: 'CompactionTimeoutError' })
  assert.ok(acquire.events.includes('release') && !acquire.events.includes('begin'), 'Late connection is released, never leaked')
  await acquired.close()
}

async function verifySavePriorityAndSlots() {
  const gate = deferred(), compactionGate = deferred()
  const documents = ['first', 'second', 'third'].map(id => new WSSharedDoc(`sheet:priority-${id}`))
  const saved = new Map<string, Y.Doc>()
  const compacted: string[] = []
  let saves = 0, active = 0, maxActive = 0
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save(id, value) {
      if (++saves === 1) await gate.promise
      const document = saved.get(id) ?? new Y.Doc()
      saved.set(id, document); Y.applyUpdate(document, value)
    },
    async compact(id) {
      active++; maxActive = Math.max(active, maxActive)
      compacted.push(id)
      if (id === 'priority-first' && compacted.length === 1) {
        assert.equal(saved.get(id)!.getText('text').toString(), 'ABC', 'Drain all queued batches before compaction')
        await compactionGate.promise
      }
      active--
    },
    async replace() { return 2 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 1, compactionMaxConcurrency: 1, limits: { batchMaxUpdates: 1 } })
  try {
    for (const document of documents) await rooms.prepare(document.name, document)
    const a = documents[0]!, b = documents[1]!, c = documents[2]!
    a.getText('text').insert(0, 'A'); await until(() => saves === 1)
    a.getText('text').insert(1, 'B'); a.getText('text').insert(2, 'C')
    gate.resolve()
    await until(() => compacted.length === 1)
    b.getText('text').insert(0, 'B'); c.getText('text').insert(0, 'C')
    await Promise.all([rooms.captureExport(b.name, b).saved, rooms.captureExport(c.name, c).saved])
    await until(() => rooms.getHealth().deferredCompactions === 2)
    b.getText('text').insert(1, '2')
    await rooms.captureExport(b.name, b).saved
    assert.equal(saved.get('priority-second')!.getText('text').toString(), 'B2', 'No available slot must not block saves/exports')
    assert.equal(rooms.getHealth().activeCompactions, 1)
    assert.ok(rooms.getHealth().trackedUncompactedUpdates >= 3)
    // Releasing a deferred room must not pin it waiting for another room's S3.
    await rooms.release(c.name, c)
    assert.equal(rooms.getHealth().deferredCompactions, 1)
    compactionGate.resolve()
    await until(() => compacted.includes('priority-second'))
    await until(() => rooms.getHealth().savingRooms === 0)
    assert.equal(maxActive, 1)
    assert.ok(!compacted.includes('priority-third'))
    assert.equal(rooms.getHealth().trackedUncompactedUpdates, 0)
    assert.equal(rooms.getHealth().status, 'healthy')
  } finally {
    gate.resolve(); compactionGate.resolve(); await rooms.close()
    documents.forEach(document => document.destroy()); saved.forEach(document => document.destroy())
  }
}

async function verifyBoundedCleanup() {
  let deletes = 0
  const cleanup = createSnapshotCleanupQueue({ async load() { return update }, async save() { return descriptor },
    async delete(_value, options) { deletes++; await waitForAbort(options?.signal) } })
  cleanup.enqueue(['first'])
  cleanup.enqueue(Array.from({ length: 300 }, (_, i) => `old-${i}`))
  cleanup.enqueue(['first', 'old-0'])
  assert.deepEqual(cleanup.metrics(), { cleanupActive: 1, cleanupPending: 256, cleanupFailed: 0, cleanupDropped: 44 })
  await cleanup.close()
  assert.equal(deletes, 1)
  assert.equal(cleanup.metrics().cleanupPending, 0)
}

async function verifyRestoreAndCloseOrdering() {
  for (const action of ['restore', 'close'] as const) {
    const gate = deferred()
    const events: string[] = []
    const document = new WSSharedDoc(`sheet:compaction-${action}`)
    const persistence: CollaborationPersistence = {
      async load() { return null }, async save() { events.push('saved') },
      async compact() { events.push('compact-start'); await gate.promise; events.push('compact-end') },
      async replace() { events.push('replace'); return 2 }, async close() { events.push('closed') },
    }
    const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 1 })
    try {
      await rooms.prepare(document.name, document)
      document.getText('text').insert(0, 'saved first')
      await until(() => events.includes('compact-start'))
      const operation = action === 'restore' ? rooms.replace(document.name, document, update) : rooms.close()
      await delay(5)
      assert.ok(!events.includes('replace') && !events.includes('closed'))
      gate.resolve()
      await operation
      assert.ok(events.indexOf('compact-end') < events.indexOf(action === 'restore' ? 'replace' : 'closed'))
      assert.equal(rooms.getHealth().activeCompactions, 0)
      assert.equal(rooms.getHealth().deferredCompactions, 0)
    } finally { gate.resolve(); await rooms.close(); document.destroy() }
  }
}

assert.deepEqual(readCollaborationCompactionSettings({}), { timeoutMs: 30000, maxConcurrency: 2 })
for (const value of ['', '0', '-1', '1.5', 'NaN', '2147483648', '45000']) {
  assert.throws(() => readCollaborationCompactionSettings({ COLLABORATION_COMPACTION_TIMEOUT_MS: value }))
}
assert.throws(() => readCollaborationCompactionSettings({ COLLABORATION_PERSISTENCE_PENDING_MAX_AGE_MS: '30000' }), /must be less/)
assert.throws(() => readCollaborationCompactionSettings({ COLLABORATION_COMPACTION_MAX_CONCURRENCY: '0' }))
await verifySharedBudget()
await verifyCleanupAndCommitBoundary()
await verifySavePriorityAndSlots()
await verifyBoundedCleanup()
await verifyRestoreAndCloseOrdering()
console.log('Compaction plan A passed: shared cancellation budget, transaction boundaries, background bounded cleanup, increment priority, nonblocking concurrency slots, deferred room release and configuration validation.')
