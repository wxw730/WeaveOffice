import assert from 'node:assert/strict'
import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'
import { randomUUID } from 'node:crypto'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import * as decoding from 'lib0/decoding'
import { WSSharedDoc } from '@y/websocket-server/utils'

import {
  CollaborationDocumentNotFoundError,
  createCollaborationRoomPersistence,
  createMySqlCollaborationPersistence,
  createObjectStorageCollaborationSnapshotStore,
  type CollaborationSnapshotStore,
} from '@weaveoffice/collaboration-core'
import {
  createMySqlDatabase,
  readDatabaseConfig,
  type AppDatabase,
} from '@weaveoffice/database'
import { createCollaborationRoomName, COLLABORATION_PERSISTENCE_MESSAGE_TYPE } from '@weaveoffice/shared'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'

import { createCollaborationServer } from '../src/main.js'

const VERIFY_TIMEOUT_MS = 5_000
const NodeWebSocket = WebSocket as unknown as typeof globalThis.WebSocket

interface TestClient {
  document: Y.Doc
  provider: WebsocketProvider
  persistenceStatus: string
}

function createUpdate(key: string, value: string): Uint8Array {
  const document = new Y.Doc()
  let capturedUpdate: Uint8Array | null = null

  document.once('update', (update: Uint8Array) => {
    capturedUpdate = Uint8Array.from(update)
  })
  document.getMap<string>('mysql').set(key, value)
  document.destroy()

  if (!capturedUpdate) {
    throw new Error('Failed to capture a Yjs verification update.')
  }

  return capturedUpdate
}

function createClient(serverUrl: string, documentId: string): TestClient {
  const document = new Y.Doc()
  const provider = new WebsocketProvider(
    serverUrl,
    createCollaborationRoomName(documentId),
    document,
    { WebSocketPolyfill: NodeWebSocket, disableBc: true },
  )

  const client = { document, provider, persistenceStatus: 'healthy' }
  provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE] = (_encoder, decoder) => {
    client.persistenceStatus = decoding.readVarString(decoder)
  }
  return client
}

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for MySQL document sync.'))
    }, VERIFY_TIMEOUT_MS)
    const handleSync = (synced: boolean): void => {
      if (synced) {
        cleanup()
        resolve()
      }
    }
    const cleanup = (): void => {
      clearTimeout(timeout)
      provider.off('sync', handleSync)
    }

    provider.on('sync', handleSync)
  })
}

function expectRejectedUpgrade(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const websocket = new WebSocket(url)
    const timeout = setTimeout(() => {
      cleanup()
      websocket.terminate()
      reject(new Error('Timed out waiting for rejected WebSocket upgrade.'))
    }, VERIFY_TIMEOUT_MS)
    const cleanup = (): void => {
      clearTimeout(timeout)
      websocket.removeAllListeners()
    }

    websocket.once('unexpected-response', (_request, response) => {
      const statusCode = response.statusCode ?? 0
      response.resume()
      cleanup()
      resolve(statusCode)
    })
    websocket.once('open', () => {
      cleanup()
      websocket.terminate()
      reject(new Error('WebSocket upgrade unexpectedly succeeded.'))
    })
    websocket.once('error', (error) => {
      cleanup()
      reject(error)
    })
  })
}

function destroyClient(client: TestClient): void {
  client.provider.destroy()
  client.document.destroy()
}

async function verifySlowCompactionWithThirtyClients(database: AppDatabase, snapshots: CollaborationSnapshotStore, documentKey: string): Promise<void> {
  const previousMaxListeners = process.getMaxListeners()
  process.setMaxListeners(previousMaxListeners + 30) // Each test provider legitimately adds one exit listener.
  let blocked = false
  let attemptedUploads = 0
  const persistence = createMySqlCollaborationPersistence(database, {
    compactionTimeoutMs: 1000,
    snapshots: { ...snapshots, async save(_input, options) {
      attemptedUploads++
      blocked = true
      const signal = options?.signal
      assert.ok(signal, 'Total compaction deadline must reach S3 upload')
      return new Promise((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    } },
  })
  const server = createCollaborationServer({ host: '127.0.0.1', port: 0, compactAfterUpdates: 1,
    persistence, persistenceLimits: { pendingMaxAgeMs: 3000 } })
  const clients: TestClient[] = []
  const reader = createMySqlCollaborationPersistence(database, { snapshots })
  const until = async (condition: () => boolean | Promise<boolean>) => {
    const end = Date.now() + 10_000
    while (!await condition()) { assert.ok(Date.now() < end, 'Slow compaction verification timed out'); await new Promise(resolve => setTimeout(resolve, 10)) }
  }
  try {
    const address = await server.listen()
    const url = `ws://127.0.0.1:${address.port}/collaboration`
    for (let index = 0; index < 30; index++) clients.push(createClient(url, documentKey))
    await Promise.all(clients.map(client => waitForSync(client.provider)))
    clients[0]!.document.getMap('plan-a').set('start', true)
    await until(() => blocked)
    for (let round = 0; round < 10; round++) {
      clients.forEach((client, index) => client.document.getMap('plan-a').set(`client-${index}-${round}`, round))
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    await until(() => clients.every(client => client.document.getMap('plan-a').size === 301))
    await until(async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/health`)
      const health = await response.json() as { persistence: { pendingUpdates: number; activeCompactions: number; pausedRooms: number; status: string } }
      assert.equal(health.persistence.pausedRooms, 0, 'Compaction cancellation must preserve healthy room editing')
      return health.persistence.pendingUpdates === 0 && health.persistence.activeCompactions === 0 && health.persistence.status === 'warning'
    })
    assert.equal(attemptedUploads, 1, 'Failed compaction must respect cooldown, not retry on each edit')
    const persisted = new Y.Doc()
    try {
      Y.applyUpdate(persisted, (await reader.load(documentKey))!)
      assert.equal(persisted.getMap('plan-a').size, 301, 'All thirty clients updates must survive reload from real MySQL')
    } finally { persisted.destroy() }
    assert.ok(clients.every(client => client.provider.wsconnected))
    assert.ok(clients.every(client => client.persistenceStatus === 'healthy'))
    clients[0]!.document.getMap('plan-a').set('continued', true)
    await until(() => clients.every(client => client.document.getMap('plan-a').has('continued')))
  } finally {
    clients.forEach(destroyClient)
    await server.close()
    await reader.close()
    process.setMaxListeners(previousMaxListeners)
  }
  // Fresh persistence instance: successful S3 publication still compacts all
  // retained SQL increments, including writes accepted after the timeout.
  const recovered = createMySqlCollaborationPersistence(database, { snapshots })
  try {
    await recovered.compact(documentKey)
    const reloaded = new Y.Doc()
    try {
      Y.applyUpdate(reloaded, (await recovered.load(documentKey))!)
      assert.equal(reloaded.getMap('plan-a').size, 302)
    } finally { reloaded.destroy() }
  } finally { await recovered.close() }
  console.log('Real MySQL/S3 slow compaction: 30 WebSocket clients, 300 concurrent updates, timeout rollback, no pause/disconnect, continued edits and fresh snapshot reload passed (not a capacity/latency benchmark).')
}

async function verifyRealLockBacklogDiagnostics(database: AppDatabase, snapshots: CollaborationSnapshotStore, documentKey: string): Promise<void> {
  const persistence = createMySqlCollaborationPersistence(database, { snapshots })
  const document = new WSSharedDoc(createCollaborationRoomName(documentKey))
  const rooms = createCollaborationRoomPersistence(persistence, {
    compactAfterUpdates: 0, compactOnClose: false, limits: { pendingMaxAgeMs: 150 },
  })
  const blocker = await database.getConnection()
  const warn = console.warn
  const logs: Array<Record<string, unknown>> = []
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('{')) logs.push(JSON.parse(args[0]) as Record<string, unknown>)
    warn(...args)
  }
  let unlocked = false
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!check()) { assert.ok(Date.now() < deadline, 'Real lock diagnostic timed out'); await new Promise(resolve => setTimeout(resolve, 5)) }
  }
  try {
    // Load first; only lock the temporary document created by this test suite.
    await rooms.prepare(document.name, document)
    await blocker.beginTransaction()
    await blocker.queryRows('select id from documents where collaboration_key = ? for update', [documentKey])
    document.getMap('lock-diagnostic').set('saved-after-lock-release', true)
    await until(() => rooms.getStatus(document.name) === 'paused')
    const backlog = logs.find(log => log.event === 'collaboration_persistence_backlog')!
    assert.ok(backlog)
    assert.equal(backlog.documentId, documentKey)
    assert.equal(backlog.trigger, 'pendingMaxAgeMs')
    assert.equal((backlog.limits as Record<string, unknown>).pendingMaxAgeMs, 150)
    const operation = backlog.storageOperation as Record<string, unknown>
    assert.equal(operation.stage, 'lockDocument', 'Must identify the real SELECT FOR UPDATE wait, not just readDatabase')
    assert.equal(operation.operationId, (backlog.activeOperation as Record<string, unknown>).operationId)
    await blocker.commit(); unlocked = true
    await until(() => rooms.getHealth().savingRooms === 0)
    assert.equal(rooms.getHealth().pendingUpdates, 0)
    assert.equal(rooms.getStatus(document.name), 'paused', 'Diagnostics must not auto-resume')
    await rooms.recover(document.name, document)
    assert.equal(rooms.getStatus(document.name), 'healthy')
    const reloaded = new Y.Doc()
    try {
      Y.applyUpdate(reloaded, (await persistence.load(documentKey))!)
      assert.equal(reloaded.getMap('lock-diagnostic').get('saved-after-lock-release'), true)
    } finally { reloaded.destroy() }
    console.log('Real MySQL diagnostic passed: temporary row lock, age backlog, matching operationId and lockDocument stage, drain, manual recovery and durable reload.')
  } finally {
    try { if (!unlocked) await blocker.rollback() }
    finally {
      blocker.release()
      try { await rooms.close() }
      finally { document.destroy(); console.warn = warn }
    }
  }
}

async function verify(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const storageConfig = readOptionalObjectStorageConfig()
  if (!storageConfig) {
    await database.close()
    throw new Error('Object storage is required for MySQL persistence verification.')
  }
  const objectStorage = createS3ObjectStorage(storageConfig)
  const snapshotStore = createObjectStorageCollaborationSnapshotStore(objectStorage)
  const createdSnapshotKeys = new Set<string>()
  const snapshots: CollaborationSnapshotStore = { ...snapshotStore, async save(input, options) {
    const result = await snapshotStore.save(input, options)
    createdSnapshotKeys.add(result.objectKey)
    return result
  } }
  const suffix = randomUUID()
  const documentKey = `mysql-${suffix}`
  let userId: string | null = null
  let firstServer: ReturnType<typeof createCollaborationServer> | null = null
  let secondServer: ReturnType<typeof createCollaborationServer> | null = null
  const clients = new Set<TestClient>()

  try {
    userId = randomUUID()
    await database.execute(
      `insert into sys_user (user_name, real_name, password_hash)
       values (?, ?, ?)`,
      [userId, 'MySQL Persistence Verification', 'not-a-real-password-hash'],
    )
    await database.execute(
      `insert into documents (id, owner_id, collaboration_key, title)
       values (?, ?, ?, ?)`,
      [randomUUID(), userId, documentKey, 'MySQL Persistence Verification'],
    )

    const firstPersistence = createMySqlCollaborationPersistence(database, {
      snapshots,
    })
    const concurrentPersistence = createMySqlCollaborationPersistence(database, {
      snapshots,
    })
    await Promise.all([
      firstPersistence.save(documentKey, createUpdate('first', 'one')),
      concurrentPersistence.save(documentKey, createUpdate('second', 'two')),
    ])

    const revisionRows = await database.queryRows<{ revision_no: string }>(
      `select revision_no
       from yjs_document_updates u
       join documents d on d.id = u.document_id
       where d.collaboration_key = ?
       order by revision_no`,
      [documentKey],
    )
    assert.deepEqual(
      revisionRows.map((row) => row.revision_no),
      ['1', '2'],
    )

    // No base snapshot yet: all database increments alone must be sufficient.
    const incrementsOnly = new Y.Doc()
    Y.applyUpdate(incrementsOnly, (await firstPersistence.load(documentKey))!)
    assert.equal(incrementsOnly.getMap('mysql').get('first'), 'one')
    assert.equal(incrementsOnly.getMap('mysql').get('second'), 'two')
    incrementsOnly.destroy()

    const assertIncrementsRetained = async (): Promise<void> => {
      const rows = await database.queryRows<{ updates: string; snapshots: string }>(
        `select (select count(*) from yjs_document_updates where document_id = d.id) as updates,
          (select count(*) from yjs_document_snapshots where document_id = d.id) as snapshots
         from documents d where collaboration_key = ?`, [documentKey],
      )
      assert.equal(Number(rows[0]?.updates), 2)
      assert.equal(Number(rows[0]?.snapshots), 0)
    }
    const uploadFailure = createMySqlCollaborationPersistence(database, {
      snapshots: { ...snapshots, async save() { throw new Error('Injected snapshot upload failure') } },
    })
    await assert.rejects(uploadFailure.compact(documentKey), /Injected snapshot upload/)
    await assertIncrementsRetained()
    await uploadFailure.close()

    // Even after successful S3 upload, a metadata transaction failure must not
    // delete durable increments or publish a broken snapshot reference.
    const metadataFailure = createMySqlCollaborationPersistence({
      ...database,
      async getConnection() {
        const connection = await database.getConnection()
        return {
          ...connection,
          async execute(sql, values) {
            if (sql.includes('insert into yjs_document_snapshots')) throw new Error('Injected snapshot metadata failure')
            return connection.execute(sql, values)
          },
        }
      },
    }, { snapshots })
    await assert.rejects(metadataFailure.compact(documentKey), /Injected snapshot metadata/)
    await assertIncrementsRetained()
    await metadataFailure.close()

    await firstPersistence.compact(documentKey)
    const compactedUpdate = await concurrentPersistence.load(documentKey)
    assert.ok(compactedUpdate)
    const compactedDocument = new Y.Doc()
    Y.applyUpdate(compactedDocument, compactedUpdate)
    assert.equal(compactedDocument.getMap('mysql').get('first'), 'one')
    assert.equal(compactedDocument.getMap('mysql').get('second'), 'two')
    compactedDocument.destroy()
    const unreadableBase = createMySqlCollaborationPersistence(database, {
      snapshots: { ...snapshots, async load() { throw new Error('Injected missing base snapshot') } },
    })
    await assert.rejects(unreadableBase.load(documentKey), /Injected missing base snapshot/)
    await unreadableBase.close()
    await verifySlowCompactionWithThirtyClients(database, snapshots, documentKey)
    await verifyRealLockBacklogDiagnostics(database, snapshots, documentKey)
    await firstPersistence.close()
    await concurrentPersistence.close()

    const missingPersistence = createMySqlCollaborationPersistence(database, {
      snapshots,
    })
    await assert.rejects(
      missingPersistence.load(`missing-${suffix}`),
      CollaborationDocumentNotFoundError,
    )
    await missingPersistence.close()

    firstServer = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      compactAfterUpdates: 2,
      persistence: createMySqlCollaborationPersistence(database, { snapshots }),
    })
    const firstAddress = await firstServer.listen()
    const missingUpgradeStatus = await expectRejectedUpgrade(
      `ws://127.0.0.1:${firstAddress.port}/collaboration/${createCollaborationRoomName(`missing-${suffix}`)}`,
    )
    assert.equal(missingUpgradeStatus, 404)
    const firstClient = createClient(
      `ws://127.0.0.1:${firstAddress.port}/collaboration`,
      documentKey,
    )
    clients.add(firstClient)
    await waitForSync(firstClient.provider)
    assert.equal(firstClient.document.getMap('mysql').get('first'), 'one')
    firstClient.document
      .getMap<string>('mysql')
      .set('websocket', 'saved before restart')
    await new Promise((resolve) => setTimeout(resolve, 100))
    destroyClient(firstClient)
    clients.delete(firstClient)
    await firstServer.close()
    firstServer = null

    secondServer = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      persistence: createMySqlCollaborationPersistence(database, { snapshots }),
    })
    const secondAddress = await secondServer.listen()
    const restoredClient = createClient(
      `ws://127.0.0.1:${secondAddress.port}/collaboration`,
      documentKey,
    )
    clients.add(restoredClient)
    await waitForSync(restoredClient.provider)
    const restoredMap = restoredClient.document.getMap('mysql')
    assert.equal(restoredMap.get('first'), 'one')
    assert.equal(restoredMap.get('second'), 'two')
    assert.equal(restoredMap.get('websocket'), 'saved before restart')

    const storageRows = await database.queryRows<{
      snapshot_count: number
      update_count: number
    }>(
      `select
         (select count(*)
          from yjs_document_snapshots s
          where s.document_id = d.id) as snapshot_count,
         (select count(*)
          from yjs_document_updates u
          where u.document_id = d.id) as update_count
       from documents d
       where d.collaboration_key = ?`,
      [documentKey],
    )
    assert.equal(Number(storageRows[0]?.snapshot_count), 1)
    assert.equal(Number(storageRows[0]?.update_count), 0)

    destroyClient(restoredClient)
    clients.delete(restoredClient)
    await secondServer.close()
    secondServer = null

    const replacementDocument = new Y.Doc()
    replacementDocument
      .getMap<string>('mysql')
      .set('restored-version', 'replacement content')
    const replacementSnapshot = Y.encodeStateAsUpdate(replacementDocument)
    replacementDocument.destroy()
    const replacementPersistence = createMySqlCollaborationPersistence(database, {
      snapshots,
    })
    const generation = await replacementPersistence.replace(
      documentKey,
      replacementSnapshot,
    )
    assert.equal(generation, 2)
    const replacementUpdate = await replacementPersistence.load(documentKey)
    assert.ok(replacementUpdate)
    const loadedReplacement = new Y.Doc()
    Y.applyUpdate(loadedReplacement, replacementUpdate)
    assert.equal(
      loadedReplacement.getMap('mysql').get('restored-version'),
      'replacement content',
    )
    assert.equal(loadedReplacement.getMap('mysql').has('first'), false)
    loadedReplacement.destroy()
    await replacementPersistence.close()

    const replacementRows = await database.queryRows<{
      generation: number | string
      snapshot_count: number | string
      update_count: number | string
    }>(
      `select d.collaboration_generation as generation,
         (select count(*) from yjs_document_snapshots s
          where s.document_id = d.id) as snapshot_count,
         (select count(*) from yjs_document_updates u
          where u.document_id = d.id) as update_count
       from documents d where d.collaboration_key = ?`,
      [documentKey],
    )
    assert.equal(Number(replacementRows[0]?.generation), 2)
    assert.equal(Number(replacementRows[0]?.snapshot_count), 1)
    assert.equal(Number(replacementRows[0]?.update_count), 0)

    console.log(
      'MySQL persistence verification passed: concurrent sequencing, compaction, unknown-document rejection, WebSocket writes, restart recovery, and atomic version replacement.',
    )
  } finally {
    for (const client of clients) {
      destroyClient(client)
    }
    await secondServer?.close().catch(() => undefined)
    await firstServer?.close().catch(() => undefined)

    try {
      if (userId) {
        const snapshotRows = await database.queryRows<{ object_key: string }>(
          `select s.object_key
           from yjs_document_snapshots s
           join documents d on d.id = s.document_id
           where d.owner_id = ?`,
          [userId],
        )
        await Promise.all(
          [...new Set([...createdSnapshotKeys, ...snapshotRows.map(row => row.object_key)])].map(key => objectStorage.deleteObject(key)),
        )
        await cleanupDatabaseTestUsers(database, [userId])
      }
    } finally {
      await objectStorage.close()
      await database.close()
    }
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
