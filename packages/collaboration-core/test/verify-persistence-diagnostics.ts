import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { WSSharedDoc } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import type { AppDatabase, DatabaseConnection } from '@weaveoffice/database'
import { createCollaborationRoomPersistence, createMySqlCollaborationPersistence,
  type CollaborationPersistence, type CollaborationSnapshotDescriptor, type CollaborationSnapshotStore } from '../src/index.js'
import { createPersistenceOperationDiagnostic, persistenceErrorClassification } from '../src/persistence/persistence-diagnostics.js'
import { createPersistenceRuntimeDiagnostic, createPersistenceThroughputCounter } from '../src/persistence/persistence-throughput-diagnostics.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!check()) { assert.ok(Date.now() < deadline, 'Condition timed out'); await delay(2) }
}
type Log = Record<string, unknown>
async function capture(run: (logs: Log[]) => Promise<void>): Promise<void> {
  const logs: Log[] = [], warn = console.warn
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] !== 'string') return
    if (args[0].startsWith('{')) logs.push(JSON.parse(args[0]) as Log)
    else if (args[0] === 'Collaboration snapshot compaction slow or failed.') logs.push(args[1] as Log)
  }
  try { await run(logs) } finally { console.warn = warn }
}
const source = new Y.Doc()
source.getText('text').insert(0, 'private-document-body-must-not-be-logged')
const update = Y.encodeStateAsUpdate(source)
source.destroy()
const descriptor: CollaborationSnapshotDescriptor = {
  objectKey: 'private-bucket/private-key.yjs', byteSize: update.length, etag: null,
  sha256: createHash('sha256').update(update).digest('hex'),
}
const driverError = Object.assign(new Error('SQL and credentials must-not-be-logged'), {
  code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205, sqlState: 'HY000',
  sql: 'secret SQL', sqlMessage: 'secret message', info: 'secret info',
})

function fixture(options: { gates?: Map<string, ReturnType<typeof deferred>>; fail?: string } = {}) {
  const events: string[] = []
  const step = async (name: string) => {
    events.push(name)
    await options.gates?.get(name)?.promise
    if (options.fail === name) throw driverError
  }
  const connection: DatabaseConnection = {
    async beginTransaction() { await step('beginTransaction') },
    async commit() { await step('commit') },
    async rollback() { await step('rollback') },
    release() { events.push('release') },
    async queryRows<Row extends object>(sql: string): Promise<Row[]> {
      if (sql.includes('from documents')) { await step('lockDocument'); return [{ id: 'database-id', generation: 1, sequence: 2 }] as unknown as Row[] }
      if (sql.includes('from yjs_document_snapshots')) {
        await step('readSnapshotMetadata')
        return [{ revision_no: 1, object_key: descriptor.objectKey, byte_size: descriptor.byteSize,
          sha256: descriptor.sha256, etag: null }] as unknown as Row[]
      }
      if (sql.includes('from yjs_document_updates')) { await step('readUpdates'); return [{ revision_no: 2, update: Buffer.from(update) }] as unknown as Row[] }
      throw new Error('Unexpected fixture SQL')
    },
    async execute(sql) {
      const stage = sql.includes('update documents') ? 'updateDocument'
        : sql.includes('insert into yjs_document_updates') ? 'insertUpdate'
          : sql.includes('insert into yjs_document_snapshots') ? 'publishSnapshot'
            : sql.includes('delete from yjs_document_updates') ? 'deleteUpdates' : 'deleteSnapshotMetadata'
      await step(stage)
      return { affectedRows: 1, insertId: 0 }
    },
  }
  const database: AppDatabase = { ...connection, async check() {}, async close() {}, async getConnection() { await step('connection'); return connection } }
  const snapshots: CollaborationSnapshotStore = {
    async load() { await step('download'); return update },
    async save() { await step('upload'); return { ...descriptor, objectKey: 'new-private-key.yjs' } },
    async delete() { events.push('deleteObject') },
  }
  return { database, snapshots, events }
}

await test('fast saves keep the same SQL order, add no queries, emit no per-edit logs and release diagnostics', async () => {
  await capture(async logs => {
    const f = fixture(), persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    try {
      await persistence.save('fast-document', update, { operationId: 'fast-save', updateCount: 3 })
      assert.deepEqual(f.events, ['connection', 'beginTransaction', 'lockDocument', 'updateDocument', 'insertUpdate', 'commit', 'release'])
      assert.equal(logs.length, 0)
      assert.equal(persistence.getOperationDiagnostic!('fast-save'), null)
    } finally { await persistence.close() }
  })
})

for (const stage of ['connection', 'beginTransaction', 'lockDocument', 'updateDocument', 'insertUpdate', 'commit']) {
  await test(`an in-flight save exposes ${stage}; failure preserves error, rollback and release`, async () => {
    await capture(async logs => {
      const gate = deferred(), f = fixture({ gates: new Map([[stage, gate]]), fail: stage })
      const persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
      const save = persistence.save('failing-document', update, { operationId: 'failing-save', updateCount: 7 })
      const rejected = assert.rejects(save, error => error === driverError)
      try {
        await until(() => f.events.includes(stage))
        const active = persistence.getOperationDiagnostic!('failing-save')!
        assert.equal(active.stage, stage)
        assert.equal(active.documentId, 'failing-document')
        assert.equal(active.updateCount, 7)
        assert.equal(active.updateBytes, update.length)
        assert.equal(persistence.getOperationDiagnostic!('another-document'), null)
        gate.resolve(); await rejected
        const log = logs.find(row => row.outcome === 'failed')!
        assert.equal(log.failedStage, stage)
        assert.equal(log.operationId, 'failing-save')
        assert.equal(log.errorCode, 'ER_LOCK_WAIT_TIMEOUT')
        assert.equal(log.errorNumber, 1205)
        assert.equal(log.sqlState, 'HY000')
        assert.ok((log.stageMs as Record<string, number>)[stage]! >= 0)
        assert.equal(f.events.filter(value => value === 'rollback').length, stage === 'connection' ? 0 : 1)
        assert.equal(f.events.filter(value => value === 'release').length, stage === 'connection' ? 0 : 1)
        assert.equal(persistence.getOperationDiagnostic!('failing-save'), null)
        assert.doesNotMatch(JSON.stringify(logs), /must-not-be-logged|secret SQL|secret message|secret info|private-key|private-bucket/u)
      } finally { gate.resolve(); await rejected; await persistence.close() }
    })
  })
}

await test('slow completed saves report durations, not document data', async () => {
  await capture(async logs => {
    const gate = deferred(), f = fixture({ gates: new Map([['commit', gate]]) })
    const persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    const save = persistence.save('slow-document', update, { operationId: 'slow-save' })
    try {
      await until(() => f.events.includes('commit'))
      await delay(1050); gate.resolve(); await save
      const log = logs.find(row => row.outcome === 'success')!
      assert.equal(log.operationId, 'slow-save')
      assert.ok((log.stageMs as Record<string, number>).commit! >= 1000)
      assert.equal(logs.length, 1)
      assert.doesNotMatch(JSON.stringify(logs), /private-document-body/u)
    } finally { gate.resolve(); await save; await persistence.close() }
  })
})

await test('progress emits while still blocked, restores parent stages and cancels timers on completion', async () => {
  await capture(async logs => {
    const diagnostic = createPersistenceOperationDiagnostic({ operation: 'compact', documentId: 'progress-document',
      context: { operationId: 'progress-id' }, logCompletion: false, progressIntervalMs: 10 })
    const gate = deferred()
    const operation = diagnostic.measure('readDatabase', () => diagnostic.measure('lockDocument', () => gate.promise))
    try {
      await until(() => logs.length >= 2)
      assert.ok(logs.every(row => row.stage === 'lockDocument' && row.outcome === 'in_progress'))
      assert.ok(diagnostic.snapshot().stageElapsedMs > 0)
      gate.resolve(); await operation
      const report = diagnostic.finish('success')
      assert.equal(report.stage, null)
      assert.ok(report.stageMs.readDatabase! >= report.stageMs.lockDocument!)
      const count = logs.length
      await delay(35)
      assert.equal(logs.length, count, 'Completed diagnostics leave no running log timers')
    } finally { gate.resolve(); await operation; diagnostic.finish('success') }
  })
})

for (const stage of ['beginTransaction', 'lockDocument', 'readSnapshotMetadata', 'readUpdates', 'download', 'upload', 'publishSnapshot', 'deleteUpdates', 'deleteSnapshotMetadata', 'commit']) {
  await test(`compaction keeps aggregate reports and identifies ${stage} without leaking snapshot data`, async () => {
    await capture(async logs => {
      const gate = deferred(), f = fixture({ gates: new Map([[stage, gate]]), fail: stage })
      const persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
      const compact = persistence.compact('compaction-document', { operationId: 'compact-id' })
      const rejected = assert.rejects(compact, error => error === driverError)
      try {
        await until(() => f.events.includes(stage))
        assert.equal(persistence.getOperationDiagnostic!('compact-id')!.stage, stage)
        gate.resolve(); await rejected
        const log = logs.find(row => row.operationId === 'compact-id' && row.failedSubstage === stage)!
        assert.equal(log.failedSubstage, stage)
        assert.equal(log.errorCode, 'ER_LOCK_WAIT_TIMEOUT')
        assert.ok((log.detailStageMs as Record<string, number>)[stage]! >= 0)
        if (['beginTransaction', 'lockDocument', 'readSnapshotMetadata', 'readUpdates'].includes(stage)) {
          assert.equal(log.failedStage, 'readDatabase')
          assert.ok((log.stageMs as Record<string, number>).readDatabase! >= 0)
        }
        assert.ok(f.events.includes('rollback') && f.events.includes('release'))
        assert.equal(persistence.getOperationDiagnostic!('compact-id'), null)
        assert.doesNotMatch(JSON.stringify(logs), /must-not-be-logged|private-key|private-bucket|secret SQL/u)
        if (stage === 'commit') assert.ok(!f.events.includes('deleteObject'), 'Ambiguous commit must not delete possibly published snapshot')
      } finally { gate.resolve(); await rejected; await persistence.close() }
    })
  })
}

for (const kind of ['count', 'bytes', 'age'] as const) {
  await test(`backlog ${kind} reports exact limits, same-batch SQL stage, and preserves pause/drain/recovery`, async () => {
    await capture(async logs => {
      const gate = deferred(), f = fixture({ gates: new Map([['commit', gate]]) })
      const persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
      persistence.load = async () => null
      const document = new WSSharedDoc(`sheet:diagnostic-${kind}`)
      const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0,
        limits: { batchMaxUpdates: 1, pendingMaxUpdates: kind === 'count' ? 3 : 100,
          batchMaxBytes: 100, pendingMaxBytes: kind === 'bytes' ? 150 : 10000,
          pendingMaxAgeMs: kind === 'age' ? 30 : 3000 } })
      try {
        await rooms.prepare(document.name, document)
        document.getText('text').insert(0, 'a')
        await until(() => f.events.includes('commit'))
        if (kind !== 'age') document.getText('text').insert(1, kind === 'bytes' ? 'x'.repeat(500) : 'b')
        if (kind === 'count') document.getText('text').insert(2, 'c')
        await until(() => rooms.getStatus(document.name) === 'paused')
        const log = logs.find(row => row.event === 'collaboration_persistence_backlog')!
        assert.equal(log.trigger, kind === 'age' ? 'pendingMaxAgeMs' : kind === 'count' ? 'pendingMaxUpdates' : 'pendingMaxBytes')
        assert.equal(log.documentId, `diagnostic-${kind}`)
        assert.equal(log.savedUpdates, 0)
        assert.ok(Number(log.pendingUpdates) > 0 && Number(log.pendingBytes) > 0)
        assert.equal((log.storageOperation as Log).stage, 'commit')
        assert.equal((log.storageOperation as Log).operationId, (log.activeOperation as Log).operationId)
        gate.resolve()
        await until(() => rooms.getHealth().savingRooms === 0)
        assert.equal(rooms.getHealth().pendingUpdates, 0)
        assert.equal(rooms.getStatus(document.name), 'paused', 'No automatic resume')
        await rooms.recover(document.name, document)
        assert.equal(rooms.getStatus(document.name), 'healthy')
        assert.equal(logs.filter(row => row.event === 'collaboration_persistence_backlog').length, 1)
      } finally { gate.resolve(); await rooms.close(); document.destroy() }
    })
  })
}

await test('backlog during compaction points to download, not another room or a save', async () => {
  await capture(async logs => {
    const gate = deferred(), f = fixture({ gates: new Map([['download', gate]]) })
    const persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    persistence.load = async () => null
    const document = new WSSharedDoc('sheet:compacting-backlog')
    const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 1, limits: { pendingMaxAgeMs: 30 } })
    try {
      await rooms.prepare(document.name, document)
      document.getText('text').insert(0, 'a')
      await until(() => f.events.includes('download'))
      document.getText('text').insert(1, 'b')
      await until(() => rooms.getStatus(document.name) === 'paused')
      const log = logs.find(row => row.event === 'collaboration_persistence_backlog')!
      assert.equal((log.activeOperation as Log).operation, 'compact')
      assert.equal((log.storageOperation as Log).stage, 'download')
      assert.equal((log.storageOperation as Log).documentId, 'compacting-backlog')
      assert.equal((log.storageOperation as Log).sqlUpdateRows, 1)
      gate.resolve(); await until(() => rooms.getHealth().savingRooms === 0)
      assert.equal(rooms.getHealth().pendingUpdates, 0)
    } finally { gate.resolve(); await rooms.close(); document.destroy() }
  })
})

await test('diagnostic failures cannot suppress backlog protection or fail a committed transaction', async () => {
  const warn = console.warn
  console.warn = () => { throw new Error('log sink failure') }
  const gate = deferred(), document = new WSSharedDoc('sheet:diagnostic-provider-failure')
  const persistence: CollaborationPersistence = {
    async load() { return null }, async save() { await gate.promise }, async compact() {},
    async replace() { return 1 }, async close() {}, getOperationDiagnostic() { throw new Error('diagnostic failure') },
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0, limits: { pendingMaxAgeMs: 20 } })
  try {
    await rooms.prepare(document.name, document)
    document.getText('text').insert(0, 'a')
    await until(() => rooms.getStatus(document.name) === 'paused')
    gate.resolve(); await until(() => rooms.getHealth().savingRooms === 0)
    assert.equal(rooms.getHealth().pendingUpdates, 0)
    const f = fixture({ fail: 'insertUpdate' })
    const mysql = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    try { await assert.rejects(mysql.save('log-failure', update), error => error === driverError) }
    finally { await mysql.close() }
    const diagnostic = createPersistenceOperationDiagnostic({ operation: 'save', documentId: 'committed', slowMs: 0 })
    assert.doesNotThrow(() => diagnostic.finish('success'))
  } finally { gate.resolve(); await rooms.close(); document.destroy(); console.warn = warn }
})

await test('error classification allows only bounded codes and ignores messages, info and malicious getters', () => {
  assert.deepEqual(persistenceErrorClassification(driverError), { errorType: 'Error', errorCode: 'ER_LOCK_WAIT_TIMEOUT', errorNumber: 1205, sqlState: 'HY000' })
  assert.deepEqual(persistenceErrorClassification({ code: 'credential/secret', sqlState: 'secret text', errno: 'secret' }), { errorType: 'UnknownError' })
  assert.doesNotThrow(() => persistenceErrorClassification({ get code() { throw new Error('getter') } }))
})

await test('throughput uses actual elapsed time, separates raw updates from batches and resets idle windows', () => {
  const counter = createPersistenceThroughputCounter(100)
  for (let i = 0; i < 200; i++) counter.received(10)
  counter.committed({ rawUpdates: 100, rawBytes: 1000, mergedBytes: 800, mergeMs: 2, saveMs: 20 })
  counter.committed({ rawUpdates: 50, rawBytes: 500, mergedBytes: 400, mergeMs: 1, saveMs: 40 })
  counter.failed()
  const sample = counter.sample(10100)!
  assert.equal(sample.windowMs, 10000)
  assert.equal(sample.receivedRawUpdatesPerSecond, 20)
  assert.equal(sample.committedRawUpdatesPerSecond, 15)
  assert.equal(sample.committedBatchesPerSecond, 0.2)
  assert.equal(sample.batchRawUpdatesMean, 75)
  assert.equal(sample.batchRawUpdatesMax, 100)
  assert.equal(sample.batchMergedBytesMean, 600)
  assert.equal(sample.saveMsMean, 30)
  assert.equal(sample.saveMsMax, 40)
  assert.equal(sample.failedBatches, 1)
  assert.deepEqual(sample.totals, { receivedRawUpdates: 200, committedRawUpdates: 150, committedBatches: 2 })
  assert.equal(counter.sample(15100), null, 'Idle windows emit nothing and reset their start time')
  counter.received(20)
  const next = counter.sample(20100)!
  assert.equal(next.receivedRawUpdatesPerSecond, 0.2)
  assert.equal(next.saveMsMean, null)
  assert.equal(next.committedBatches, 0)
  assert.equal(next.totals.committedBatches, 2)
  assert.equal(counter.sample(20100, true), null, 'Zero-length samples do not divide by zero')
  assert.equal(counter.sample(25100, true)!.committedBatchesPerSecond, 0, 'Pending work can emit zero-throughput windows')
})

await test('runtime monitor measures event-loop stalls in milliseconds and stops idempotently', async () => {
  const monitor = createPersistenceRuntimeDiagnostic('diagnostic-shard')
  try {
    await delay(40)
    const end = performance.now() + 85
    while (performance.now() < end) { /* Simulated synchronous Yjs/JS work. */ }
    await delay(40)
    const sample = monitor.sample('interval', 5)!
    assert.equal(sample.instanceId, 'diagnostic-shard')
    assert.ok(sample.windowMs >= 120)
    assert.ok(sample.eventLoopDelaySamples > 0)
    assert.ok(sample.eventLoopDelayMaxMs! >= 60)
    assert.ok(sample.eventLoopDelayP99Ms! > 0)
    assert.ok(sample.eventLoopUtilization > 0 && sample.eventLoopUtilization <= 1)
    assert.ok(sample.timerDelayMs! > 0)
    const next = monitor.sample('backlog', 5000)!
    assert.equal(next.processInstanceId, sample.processInstanceId)
    assert.equal(next.sampleId, sample.sampleId + 1)
    assert.equal(next.timerDelayMs, null)
    assert.equal(next.eventLoopDelaySamples, 0)
    assert.equal(next.eventLoopDelayP99Ms, null)
  } finally { monitor.close(); monitor.close() }
  assert.equal(monitor.sample('interval', 5000), null)
})

await test('fast MySQL compaction emits one start/end pair with explicit raw and SQL counts', async () => {
  await capture(async logs => {
    const f = fixture(), persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    try {
      await persistence.compact('fast-compact', { operationId: 'explicit-counts',
        compaction: { trigger: 'threshold', thresholdRawUpdates: 500, trackedRawUpdates: 501, trackedRawBytes: 10000, trackedSaveBatches: 6 } })
      const pair = logs.filter(row => row.event === 'collaboration_persistence_compaction')
      assert.equal(pair.length, 2)
      assert.equal(pair[0]!.phase, 'start'); assert.equal(pair[1]!.phase, 'end')
      assert.equal(pair[1]!.outcome, 'success')
      assert.equal(pair[1]!.trigger, 'threshold')
      assert.equal((pair[1]!.compaction as Log).trackedRawUpdates, 501)
      assert.equal((pair[1]!.compaction as Log).trackedSaveBatches, 6)
      assert.equal(pair[1]!.sqlUpdateRows, 1, 'Actual fixture SQL rows are measured separately, not inferred from raw counts')
      assert.equal(pair[1]!.sqlUpdateBytes, update.byteLength)
      assert.ok((pair[1]!.snapshotBytes as number) > 0)
      assert.deepEqual(f.events.filter(value => value !== 'deleteObject'), [
        'connection', 'beginTransaction', 'lockDocument', 'readSnapshotMetadata', 'readUpdates',
        'download', 'upload', 'publishSnapshot', 'deleteUpdates', 'deleteSnapshotMetadata', 'commit', 'release',
      ])
      assert.doesNotMatch(JSON.stringify(logs), /private-key|private-bucket|must-not-be-logged/u)
    } finally { await persistence.close() }
  })
})

await test('compaction failure before reading SQL reports unknown counts instead of false zeros', async () => {
  await capture(async logs => {
    const f = fixture({ fail: 'readUpdates' }), persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    try {
      await assert.rejects(persistence.compact('unread-counts'), error => error === driverError)
      const end = logs.find(row => row.event === 'collaboration_persistence_compaction' && row.phase === 'end')!
      assert.equal(end.sqlUpdateRows, null); assert.equal(end.sqlUpdateBytes, null)
      assert.equal(end.snapshotBytes, null); assert.equal(end.failedStage, 'readUpdates')
    } finally { await persistence.close() }
  })
})

await test('room summaries count 501 raw updates as six saves; lifecycle ids and compaction triggers are explicit', async () => {
  await capture(async logs => {
    const contexts: Array<NonNullable<Parameters<CollaborationPersistence['compact']>[1]>> = []
    const saveSizes: number[] = []
    const persistence: CollaborationPersistence = {
      async load() { return null }, async save(_id, _update, context) { saveSizes.push(context!.updateCount!) },
      async compact(_id, context) { contexts.push(context!) }, async replace() { return 1 }, async close() {},
    }
    const rooms = createCollaborationRoomPersistence(persistence, { diagnosticInstanceId: 'test-shard' })
    const document = new WSSharedDoc('sheet:throughput-batches')
    const replacement = new WSSharedDoc(document.name)
    try {
      await rooms.prepare(document.name, document)
      for (let i = 0; i < 501; i++) document.getMap('values').set(String(i), i)
      await until(() => rooms.getHealth().savingRooms === 0)
      assert.deepEqual(saveSizes, [100, 100, 100, 100, 100, 1])
      assert.equal(contexts.length, 1)
      assert.deepEqual(contexts[0]!.compaction, { trigger: 'threshold', thresholdRawUpdates: 500,
        trackedRawUpdates: 501, trackedRawBytes: contexts[0]!.compaction!.trackedRawBytes, trackedSaveBatches: 6 })
      assert.ok(contexts[0]!.compaction!.trackedRawBytes > 0)
      assert.equal(logs.filter(row => row.event === 'collaboration_persistence_throughput').length, 0, 'No per-edit log output')
      await rooms.release(document.name, document)
      const summary = logs.find(row => row.event === 'collaboration_persistence_throughput')!
      assert.equal(summary.instanceId, 'test-shard')
      assert.equal(summary.committedBatches, 6)
      assert.equal(summary.committedRawUpdates, 501)
      assert.equal(summary.receivedRawUpdates, 501)
      assert.equal(summary.acknowledgedRawUpdates, 501)
      assert.equal(summary.pendingUpdates, 0)
      assert.equal(contexts[1]!.compaction!.trigger, 'room_release')
      await rooms.prepare(replacement.name, replacement)
      replacement.getMap('values').set('next', 'private-document-body-must-not-be-logged')
      await until(() => rooms.getHealth().savingRooms === 0)
      await rooms.close()
      assert.equal(contexts[2]!.compaction!.trigger, 'shutdown')
      const summaries = logs.filter(row => row.event === 'collaboration_persistence_throughput')
      assert.equal(summaries.length, 2)
      assert.notEqual(summaries[1]!.roomInstanceId, summary.roomInstanceId)
      assert.equal(summaries[1]!.processInstanceId, summary.processInstanceId)
      assert.equal((summaries[1]!.totals as Log).receivedRawUpdates, 1)
      assert.doesNotMatch(JSON.stringify(logs), /must-not-be-logged/u)
    } finally { await rooms.close(); document.destroy(); replacement.destroy() }
  })
})

await test('continuous sampling is idle-silent and exposes a blocked SQL commit before backlog expires', async () => {
  await capture(async logs => {
    const gate = deferred(), f = fixture({ gates: new Map([['commit', gate]]) })
    const persistence = createMySqlCollaborationPersistence(f.database, { snapshots: f.snapshots })
    persistence.load = async () => null
    const document = new WSSharedDoc('sheet:periodic-throughput')
    const idle = new WSSharedDoc('sheet:idle-throughput')
    const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0, compactOnClose: false })
    try {
      await rooms.prepare(document.name, document); await rooms.prepare(idle.name, idle)
      document.getMap('values').set('one', 1)
      await until(() => f.events.includes('commit'))
      await delay(5100)
      const summary = logs.find(row => row.event === 'collaboration_persistence_throughput')!
      const runtime = logs.find(row => row.event === 'collaboration_persistence_runtime')!
      assert.equal(summary.documentId, 'periodic-throughput')
      assert.equal(summary.committedBatches, 0); assert.equal(summary.pendingUpdates, 1)
      assert.equal((summary.storageOperation as Log).stage, 'commit')
      assert.equal(summary.sampleId, runtime.sampleId)
      assert.equal(summary.processInstanceId, runtime.processInstanceId)
      assert.ok((summary.windowMs as number) >= 4900)
      assert.equal(runtime.reportingRooms, 1)
      assert.equal(runtime.activeRooms, 2)
      assert.equal(f.events.filter(value => value === 'connection').length, 1, 'Sampling adds no database requests')
      gate.resolve(); await until(() => rooms.getHealth().savingRooms === 0)
      await rooms.close()
      const final = logs.filter(row => row.event === 'collaboration_persistence_throughput').at(-1)!
      assert.equal(final.committedBatches, 1)
      assert.equal(final.pendingUpdates, 0)
      assert.ok(!logs.some(row => row.documentId === 'idle-throughput'))
    } finally { gate.resolve(); await rooms.close(); document.destroy(); idle.destroy() }
  })
})

await test('failed saves are not counted as commits and retain the original pause/discard behavior', async () => {
  await capture(async logs => {
    const document = new WSSharedDoc('sheet:failed-throughput')
    const persistence: CollaborationPersistence = {
      async load() { return null }, async save() { throw driverError }, async compact() {},
      async replace() { return 1 }, async close() {},
    }
    const rooms = createCollaborationRoomPersistence(persistence)
    try {
      await rooms.prepare(document.name, document)
      document.getMap('values').set('one', 1)
      await until(() => rooms.getStatus(document.name) === 'paused')
      await rooms.close()
      const summary = logs.find(row => row.event === 'collaboration_persistence_throughput')!
      assert.equal(summary.failedBatches, 1); assert.equal(summary.committedBatches, 0)
      assert.equal(summary.committedRawUpdates, 0); assert.equal(summary.acknowledgedRawUpdates, 0)
      assert.equal(summary.pendingUpdates, 1)
    } finally { await rooms.close(); document.destroy() }
  })
})

await test('a late successful commit during paused-room release is distinguished from room acknowledgement', async () => {
  await capture(async logs => {
    const document = new WSSharedDoc('sheet:late-throughput'), gate = deferred()
    const persistence: CollaborationPersistence = {
      async load() { return null }, async save() { await gate.promise }, async compact() {},
      async replace() { return 1 }, async close() {},
    }
    const rooms = createCollaborationRoomPersistence(persistence, { limits: { pendingMaxAgeMs: 20 } })
    try {
      await rooms.prepare(document.name, document)
      document.getMap('values').set('one', 1)
      await until(() => rooms.getStatus(document.name) === 'paused')
      const released = rooms.release(document.name, document)
      await delay(2)
      gate.resolve(); await released
      const summary = logs.filter(row => row.event === 'collaboration_persistence_throughput').at(-1)!
      assert.equal(summary.committedBatches, 1)
      assert.equal((summary.totals as Log).committedRawUpdates, 1)
      assert.equal(summary.acknowledgedRawUpdates, 0, 'Instrumentation must not change disposal acknowledgements')
    } finally { gate.resolve(); await rooms.close(); document.destroy() }
  })
})
