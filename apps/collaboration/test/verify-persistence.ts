import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { createLeveldbCollaborationPersistence } from '@weaveoffice/collaboration-core'
import {
  DOCUMENT_VERSION_RESTORED_CLOSE_CODE,
  createCollaborationRoomName,
} from '@weaveoffice/shared'

import { createCollaborationServer } from '../src/main.js'

const VERIFY_TIMEOUT_MS = 5_000
const NodeWebSocket = WebSocket as unknown as typeof globalThis.WebSocket

interface TestClient {
  document: Y.Doc
  provider: WebsocketProvider
}

interface CollaborationHealth {
  activeRooms: number
  connectedClients: number
  status: string
}

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for persisted document sync.'))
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

async function waitForCondition(
  condition: () => boolean | Promise<boolean>,
  errorMessage: string,
): Promise<void> {
  const startedAt = Date.now()

  while (!(await condition())) {
    if (Date.now() - startedAt >= VERIFY_TIMEOUT_MS) {
      throw new Error(errorMessage)
    }

    await new Promise((resolve) => setTimeout(resolve, 20))
  }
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

function destroyClient(client: TestClient): void {
  client.provider.destroy()
  client.document.destroy()
}

async function readHealth(port: number): Promise<CollaborationHealth> {
  const response = await fetch(`http://127.0.0.1:${port}/health`)

  if (!response.ok) {
    throw new Error(`Health request failed with ${response.status}.`)
  }

  return response.json() as Promise<CollaborationHealth>
}

async function verify(): Promise<void> {
  const persistenceDirectory = await mkdtemp(
    join(tmpdir(), 'weave-office-persistence-'),
  )
  const primaryDocumentId = 'persistence-primary'
  const isolatedDocumentId = 'persistence-isolated'
  const emptyDocumentId = 'persistence-empty'
  let firstServer: ReturnType<typeof createCollaborationServer> | null = null
  let secondServer: ReturnType<typeof createCollaborationServer> | null = null
  const clients = new Set<TestClient>()

  try {
    firstServer = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      idleRoomTimeoutMs: 40,
      persistence: createLeveldbCollaborationPersistence(
        persistenceDirectory,
      ),
    })
    const firstAddress = await firstServer.listen()
    const firstServerUrl = `ws://127.0.0.1:${firstAddress.port}/collaboration`
    const primaryClient = createClient(firstServerUrl, primaryDocumentId)
    const isolatedClient = createClient(firstServerUrl, isolatedDocumentId)
    const emptyClient = createClient(firstServerUrl, emptyDocumentId)
    clients.add(primaryClient)
    clients.add(isolatedClient)
    clients.add(emptyClient)
    await Promise.all([
      waitForSync(primaryClient.provider),
      waitForSync(isolatedClient.provider),
      waitForSync(emptyClient.provider),
    ])

    const oldAwarenessClientId = primaryClient.provider.awareness.clientID
    primaryClient.provider.awareness.setLocalState({
      user: { id: 'ephemeral-user', name: 'Ephemeral User' },
    })
    primaryClient.document
      .getMap<string>('persistence')
      .set('primary', 'saved before idle cleanup')
    isolatedClient.document
      .getMap<string>('persistence')
      .set('isolated', 'separate persisted room')
    await new Promise((resolve) => setTimeout(resolve, 100))

    destroyClient(primaryClient)
    destroyClient(isolatedClient)
    destroyClient(emptyClient)
    clients.delete(primaryClient)
    clients.delete(isolatedClient)
    clients.delete(emptyClient)
    await waitForCondition(
      async () => {
        const health = await readHealth(firstAddress.port)
        return health.activeRooms === 0 && health.connectedClients === 0
      },
      'Idle persisted rooms were not flushed and released.',
    )

    const reopenedClient = createClient(firstServerUrl, primaryDocumentId)
    clients.add(reopenedClient)
    await waitForSync(reopenedClient.provider)
    assert.equal(
      reopenedClient.document
        .getMap<string>('persistence')
        .get('primary'),
      'saved before idle cleanup',
    )
    assert.equal(
      reopenedClient.provider.awareness.getStates().has(oldAwarenessClientId),
      false,
    )
    reopenedClient.document
      .getMap<string>('persistence')
      .set('after-idle', 'saved before process restart')
    await new Promise((resolve) => setTimeout(resolve, 100))
    destroyClient(reopenedClient)
    clients.delete(reopenedClient)

    await firstServer.close()
    firstServer = null

    secondServer = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      idleRoomTimeoutMs: 40,
      internalToken: 'persistence-verification-token',
      persistence: createLeveldbCollaborationPersistence(
        persistenceDirectory,
      ),
    })
    const secondAddress = await secondServer.listen()
    const secondServerUrl = `ws://127.0.0.1:${secondAddress.port}/collaboration`
    const restoredPrimaryClient = createClient(
      secondServerUrl,
      primaryDocumentId,
    )
    const restoredIsolatedClient = createClient(
      secondServerUrl,
      isolatedDocumentId,
    )
    const restoredEmptyClient = createClient(secondServerUrl, emptyDocumentId)
    clients.add(restoredPrimaryClient)
    clients.add(restoredIsolatedClient)
    clients.add(restoredEmptyClient)
    await Promise.all([
      waitForSync(restoredPrimaryClient.provider),
      waitForSync(restoredIsolatedClient.provider),
      waitForSync(restoredEmptyClient.provider),
    ])

    const restoredPrimaryMap =
      restoredPrimaryClient.document.getMap<string>('persistence')
    const restoredIsolatedMap =
      restoredIsolatedClient.document.getMap<string>('persistence')
    assert.equal(restoredPrimaryMap.get('primary'), 'saved before idle cleanup')
    assert.equal(
      restoredPrimaryMap.get('after-idle'),
      'saved before process restart',
    )
    assert.equal(restoredPrimaryMap.has('isolated'), false)
    assert.equal(restoredIsolatedMap.get('isolated'), 'separate persisted room')
    assert.equal(restoredIsolatedMap.has('primary'), false)
    assert.equal(restoredEmptyClient.document.getMap('persistence').size, 0)
    assert.equal(
      restoredPrimaryClient.provider.awareness
        .getStates()
        .has(oldAwarenessClientId),
      false,
    )

    const restoredConnectionClosed = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Version restore did not close the active room.')),
        VERIFY_TIMEOUT_MS,
      )
      restoredPrimaryClient.provider.on(
        'connection-close',
        (event: CloseEvent | null) => {
          if (event?.code !== DOCUMENT_VERSION_RESTORED_CLOSE_CODE) return
          clearTimeout(timeout)
          restoredPrimaryClient.provider.disconnect()
          resolve()
        },
      )
    })
    const versionDocument = new Y.Doc()
    versionDocument
      .getMap<string>('persistence')
      .set('primary', 'restored from an immutable version')
    const versionSnapshot = Y.encodeStateAsUpdate(versionDocument)
    versionDocument.destroy()
    const restoreRequestBody = new Uint8Array(versionSnapshot.byteLength)
    restoreRequestBody.set(versionSnapshot)
    const restoreResponse = await fetch(
      `http://127.0.0.1:${secondAddress.port}/internal/documents/${primaryDocumentId}/restore`,
      {
        body: restoreRequestBody,
        headers: {
          authorization: 'Bearer persistence-verification-token',
          'content-type': 'application/vnd.weaveoffice.yjs-update',
        },
        method: 'POST',
      },
    )
    assert.equal(restoreResponse.status, 200)
    assert.deepEqual(await restoreResponse.json(), {
      collaborationGeneration: 1,
    })
    await restoredConnectionClosed
    destroyClient(restoredPrimaryClient)
    clients.delete(restoredPrimaryClient)

    const versionClient = createClient(secondServerUrl, primaryDocumentId)
    clients.add(versionClient)
    await waitForSync(versionClient.provider)
    const versionMap = versionClient.document.getMap<string>('persistence')
    assert.equal(versionMap.get('primary'), 'restored from an immutable version')
    assert.equal(versionMap.has('after-idle'), false)

    console.log(
      'Persistence verification passed: empty documents, idle-room recovery, process-restart recovery, room isolation, version replacement, and ephemeral awareness.',
    )
  } finally {
    for (const client of clients) {
      destroyClient(client)
    }
    await secondServer?.close()
    await firstServer?.close()
    await rm(persistenceDirectory, { force: true, recursive: true })
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
