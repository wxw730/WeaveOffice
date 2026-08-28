import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { createCollaborationRoomName } from '../shared/collaboration-room.js'
import { createCollaborationServer } from './collaboration-server.js'
import { readDatabaseConfig } from './config/database-config.js'
import { createPostgresDatabase } from './database/index.js'
import {
  CollaborationDocumentNotFoundError,
  createPostgresCollaborationPersistence,
} from './persistence/index.js'

const VERIFY_TIMEOUT_MS = 5_000
const NodeWebSocket = WebSocket as unknown as typeof globalThis.WebSocket

interface TestClient {
  document: Y.Doc
  provider: WebsocketProvider
}

function createUpdate(key: string, value: string): Uint8Array {
  const document = new Y.Doc()
  let capturedUpdate: Uint8Array | null = null

  document.once('update', (update: Uint8Array) => {
    capturedUpdate = Uint8Array.from(update)
  })
  document.getMap<string>('postgres').set(key, value)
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

  return { document, provider }
}

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for PostgreSQL document sync.'))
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

async function verify(): Promise<void> {
  const database = createPostgresDatabase(readDatabaseConfig())
  const suffix = randomUUID()
  const documentKey = `postgres-${suffix}`
  const email = `postgres-persistence-${suffix}@example.test`
  let userId: string | null = null
  let firstServer: ReturnType<typeof createCollaborationServer> | null = null
  let secondServer: ReturnType<typeof createCollaborationServer> | null = null
  const clients = new Set<TestClient>()

  try {
    const userResult = await database.pool.query<{ id: string }>(
      `insert into users (email, display_name, password_hash)
       values ($1, $2, $3)
       returning id`,
      [email, 'PostgreSQL Persistence Verification', 'not-a-real-password-hash'],
    )
    userId = userResult.rows[0]?.id ?? null
    assert.ok(userId)
    await database.pool.query(
      `insert into documents (owner_id, collaboration_key, title)
       values ($1, $2, $3)`,
      [userId, documentKey, 'PostgreSQL Persistence Verification'],
    )

    const firstPersistence = createPostgresCollaborationPersistence(database)
    const concurrentPersistence = createPostgresCollaborationPersistence(database)
    await Promise.all([
      firstPersistence.save(documentKey, createUpdate('first', 'one')),
      concurrentPersistence.save(documentKey, createUpdate('second', 'two')),
    ])

    const sequenceResult = await database.pool.query<{ sequence: string }>(
      `select sequence::text as sequence
       from yjs_document_updates u
       join documents d on d.id = u.document_id
       where d.collaboration_key = $1
       order by sequence`,
      [documentKey],
    )
    assert.deepEqual(
      sequenceResult.rows.map((row) => row.sequence),
      ['1', '2'],
    )

    await firstPersistence.compact(documentKey)
    const compactedUpdate = await concurrentPersistence.load(documentKey)
    assert.ok(compactedUpdate)
    const compactedDocument = new Y.Doc()
    Y.applyUpdate(compactedDocument, compactedUpdate)
    assert.equal(compactedDocument.getMap('postgres').get('first'), 'one')
    assert.equal(compactedDocument.getMap('postgres').get('second'), 'two')
    compactedDocument.destroy()
    await firstPersistence.close()
    await concurrentPersistence.close()

    const missingPersistence = createPostgresCollaborationPersistence(database)
    await assert.rejects(
      missingPersistence.load(`missing-${suffix}`),
      CollaborationDocumentNotFoundError,
    )
    await missingPersistence.close()

    firstServer = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      compactAfterUpdates: 2,
      persistence: createPostgresCollaborationPersistence(database),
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
    assert.equal(firstClient.document.getMap('postgres').get('first'), 'one')
    firstClient.document
      .getMap<string>('postgres')
      .set('websocket', 'saved before restart')
    await new Promise((resolve) => setTimeout(resolve, 100))
    destroyClient(firstClient)
    clients.delete(firstClient)
    await firstServer.close()
    firstServer = null

    secondServer = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      persistence: createPostgresCollaborationPersistence(database),
    })
    const secondAddress = await secondServer.listen()
    const restoredClient = createClient(
      `ws://127.0.0.1:${secondAddress.port}/collaboration`,
      documentKey,
    )
    clients.add(restoredClient)
    await waitForSync(restoredClient.provider)
    const restoredMap = restoredClient.document.getMap('postgres')
    assert.equal(restoredMap.get('first'), 'one')
    assert.equal(restoredMap.get('second'), 'two')
    assert.equal(restoredMap.get('websocket'), 'saved before restart')

    const storageResult = await database.pool.query<{
      snapshot_count: number
      update_count: number
    }>(
      `select
         (select count(*)::integer
          from yjs_document_snapshots s
          where s.document_id = d.id) as snapshot_count,
         (select count(*)::integer
          from yjs_document_updates u
          where u.document_id = d.id) as update_count
       from documents d
       where d.collaboration_key = $1`,
      [documentKey],
    )
    assert.equal(storageResult.rows[0]?.snapshot_count, 1)
    assert.equal(storageResult.rows[0]?.update_count, 0)

    console.log(
      'PostgreSQL persistence verification passed: concurrent sequencing, compaction, unknown-document rejection, WebSocket writes, and restart recovery.',
    )
  } finally {
    for (const client of clients) {
      destroyClient(client)
    }
    await secondServer?.close().catch(() => undefined)
    await firstServer?.close().catch(() => undefined)

    try {
      if (userId) {
        await database.pool.query('delete from documents where owner_id = $1', [
          userId,
        ])
        await database.pool.query('delete from users where id = $1', [userId])
      }
    } finally {
      await database.close()
    }
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
