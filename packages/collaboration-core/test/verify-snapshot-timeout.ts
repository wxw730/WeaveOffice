import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import * as Y from 'yjs'
import type { AppDatabase, DatabaseConnection } from '@weaveoffice/database'
import { createS3ObjectStorage, type ObjectStorage, type ObjectStorageRequestOptions } from '@weaveoffice/object-storage'
import { createObjectStorageCollaborationSnapshotStore, createMySqlCollaborationPersistence, type CollaborationSnapshotDescriptor, type CollaborationSnapshotStore } from '../src/index.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 2000
  while (!condition()) { assert.ok(Date.now() < end, 'Condition timed out'); await delay(5) }
}
const source = new Y.Doc()
source.getText('text').insert(0, 'durable')
const update = Y.encodeStateAsUpdate(source)
source.destroy()
const descriptor: CollaborationSnapshotDescriptor = { objectKey: 'documents/test/normal.yjs', byteSize: update.length,
  etag: 'etag', sha256: createHash('sha256').update(update).digest('hex') }

function cancellableWait(options?: ObjectStorageRequestOptions): Promise<never> {
  assert.ok(options?.signal, 'Snapshot I/O must receive a cancellation signal')
  const signal = options.signal
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}
const blocked: ObjectStorage = {
  async check() {}, async close() {}, async headObject() { return null },
  deleteObject: (_key, options) => cancellableWait(options),
  getObject: (_key, options) => cancellableWait(options),
  putObject: (_input, options) => cancellableWait(options),
}

async function verifyStoreTimeouts(): Promise<void> {
  const store = createObjectStorageCollaborationSnapshotStore(blocked, { requestTimeoutMs: 20 })
  for (const operation of [() => store.load(descriptor), () => store.save({ documentId: 'test', sequence: 1, snapshot: update }), () => store.delete(descriptor)]) {
    await assert.rejects(operation(), { name: 'SnapshotRequestTimeoutError' })
  }
  assert.throws(() => createObjectStorageCollaborationSnapshotStore(blocked, { requestTimeoutMs: 0 }), /between/)
  assert.throws(() => createObjectStorageCollaborationSnapshotStore(blocked, { requestTimeoutMs: 2_147_483_648 }), /between/)
}

function fakeDatabase(failure: 'none' | 'metadata' | 'commit', existing: boolean) {
  const sql: string[] = []
  let released = 0, rollback = 0, committed = 0
  const connection: DatabaseConnection = {
    async beginTransaction() {},
    async commit() { if (failure === 'commit') throw new Error('Uncertain commit'); committed++ },
    async rollback() { rollback++ }, release() { released++ },
    async execute(statement) { sql.push(statement); if (failure === 'metadata' && statement.includes('insert into yjs_document_snapshots')) throw new Error('Metadata failure'); return { affectedRows: 1, insertId: 0 } },
    async queryRows<Row extends object>(statement: string): Promise<Row[]> {
      if (statement.includes('from documents')) return [{ id: 'test', sequence: 3, generation: 1 }] as unknown as Row[]
      if (statement.includes('from yjs_document_snapshots')) return (existing ? [{ revision_no: 1, object_key: descriptor.objectKey, byte_size: descriptor.byteSize, sha256: descriptor.sha256, etag: descriptor.etag }] : []) as unknown as Row[]
      if (statement.includes('from yjs_document_updates')) return [{ revision_no: 3, update: Buffer.from(update) }] as unknown as Row[]
      throw new Error(`Unexpected query: ${statement}`)
    },
  }
  const database: AppDatabase = { ...connection, async check() {}, async close() {}, async getConnection() { return connection } }
  return { database, sql, releases: () => released, rollbacks: () => rollback, commits: () => committed }
}

async function verifyTransactionBoundaries(): Promise<void> {
  const timeouts = createObjectStorageCollaborationSnapshotStore(blocked, { requestTimeoutMs: 20 })
  const upload = fakeDatabase('none', false)
  await assert.rejects(createMySqlCollaborationPersistence(upload.database, { snapshots: timeouts }).compact('test'), { name: 'SnapshotRequestTimeoutError' })
  assert.equal(upload.rollbacks(), 1); assert.equal(upload.releases(), 1)
  assert.ok(!upload.sql.some(sql => sql.includes('delete from') || sql.includes('insert into yjs_document_snapshots')), 'Upload timeout cannot publish metadata or delete durable increments')
  const load = fakeDatabase('none', true)
  await assert.rejects(createMySqlCollaborationPersistence(load.database, { snapshots: timeouts }).load('test'), { name: 'SnapshotRequestTimeoutError' })
  assert.equal(load.rollbacks(), 1); assert.equal(load.releases(), 1)
  const cleanup = fakeDatabase('metadata', false)
  let deleted = 0
  const snapshots: CollaborationSnapshotStore = { async load() { return update }, async save() { return { ...descriptor, objectKey: 'documents/test/new.yjs' } },
    async delete() { deleted++; assert.equal(cleanup.rollbacks(), 1); assert.equal(cleanup.releases(), 1, 'Cleanup I/O cannot occupy a MySQL pool connection') } }
  await assert.rejects(createMySqlCollaborationPersistence(cleanup.database, { snapshots }).compact('test'), /Metadata failure/)
  assert.equal(deleted, 1); assert.equal(cleanup.releases(), 1)
  const uncertain = fakeDatabase('commit', false)
  let uncertainDeleted = false
  await assert.rejects(createMySqlCollaborationPersistence(uncertain.database, { snapshots: { ...snapshots, async delete() { uncertainDeleted = true } } }).compact('test'), /Uncertain commit/)
  assert.equal(uncertainDeleted, false, 'Uncertain commit must not delete possibly published snapshot')
  assert.equal(uncertain.releases(), 1)
  const replaced = fakeDatabase('none', true)
  let obsoleteDeleted = false
  await createMySqlCollaborationPersistence(replaced.database, { snapshots: { ...snapshots, async delete(value) {
    assert.equal(value.objectKey, descriptor.objectKey); assert.equal(replaced.commits(), 1); assert.equal(replaced.releases(), 1); obsoleteDeleted = true
  } } }).replace('test', update)
  assert.equal(obsoleteDeleted, true)
}

async function verifyActualS3Cancellation(): Promise<void> {
  const closedRequests = new Set<string>()
  let bodyStarted = false
  const server = createServer((request, response) => {
    const id = `${request.method}:${request.url}`
    response.on('close', () => closedRequests.add(id))
    if (request.method === 'GET' && request.url?.includes('normal.yjs')) {
      response.writeHead(200, { 'content-length': update.length, etag: '"etag"' }); response.end(update); return
    }
    if (request.method === 'GET') {
      bodyStarted = true
      response.writeHead(200, { 'content-length': 1024 }); response.write(new Uint8Array([1])); return // Headers arrive, body never completes.
    }
    request.resume() // PUT and DELETE intentionally never receive a response.
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const storage = createS3ObjectStorage({ endpoint: `http://127.0.0.1:${address.port}`, bucket: 'test-bucket', region: 'us-east-1', forcePathStyle: true,
    accessKeyId: 'test-only', secretAccessKey: 'test-only' })
  const store = createObjectStorageCollaborationSnapshotStore(storage, { requestTimeoutMs: 250 })
  try {
    assert.deepEqual(await store.load(descriptor), update)
    await assert.rejects(store.load({ ...descriptor, objectKey: 'documents/test/stuck.yjs' }), { name: 'SnapshotRequestTimeoutError' })
    assert.equal(bodyStarted, true, 'Exercise cancellation after headers, not only before the response')
    await until(() => [...closedRequests].some(value => value.startsWith('GET:') && value.includes('stuck.yjs')))
    await assert.rejects(store.save({ documentId: 'test', sequence: 2, snapshot: update }), { name: 'SnapshotRequestTimeoutError' })
    await until(() => [...closedRequests].some(value => value.startsWith('PUT:')))
    await assert.rejects(store.delete(descriptor), { name: 'SnapshotRequestTimeoutError' })
    await until(() => [...closedRequests].some(value => value.startsWith('DELETE:')))
  } finally {
    await store.close?.(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

await verifyStoreTimeouts()
await verifyTransactionBoundaries()
await verifyActualS3Cancellation()
console.log('Snapshot timeouts passed: load/upload/delete abort real S3 requests, including stalled response bodies; rollback precedes pool release; no premature metadata publication/update deletion; cleanup after pool release; uncertain commit does not remove the new snapshot.')
