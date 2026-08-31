import assert from 'node:assert/strict'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { createCollaborationRoomName } from '@weaveoffice/shared'
import {
  createCollaborationAwareness,
  type CollaborationAwareness,
} from '../../web/src/features/collaborative-sheet/collaboration/collaboration-awareness.js'

import { createCollaborationServer } from '../src/main.js'

const VERIFY_TIMEOUT_MS = 5_000
const NodeWebSocket = WebSocket as unknown as typeof globalThis.WebSocket

class UncompressedWebSocket extends WebSocket {
  constructor(address: string | URL) {
    super(address, { perMessageDeflate: false })
  }
}

const UncompressedNodeWebSocket =
  UncompressedWebSocket as unknown as typeof globalThis.WebSocket

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for initial WebSocket synchronization.'))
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

function waitForValue(
  map: Y.Map<string>,
  key: string,
  expectedValue: string,
): Promise<void> {
  if (map.get(key) === expectedValue) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for ${key}=${expectedValue}.`))
    }, VERIFY_TIMEOUT_MS)

    const handleChange = (): void => {
      if (map.get(key) === expectedValue) {
        cleanup()
        resolve()
      }
    }

    const cleanup = (): void => {
      clearTimeout(timeout)
      map.unobserve(handleChange)
    }

    map.observe(handleChange)
  })
}

function waitForCondition(
  condition: () => boolean,
  errorMessage: string,
): Promise<void> {
  if (condition()) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setInterval(() => {
      if (condition()) {
        cleanup()
        resolve()
      }
    }, 20)
    const failureTimeout = setTimeout(() => {
      cleanup()
      reject(new Error(errorMessage))
    }, VERIFY_TIMEOUT_MS)

    const cleanup = (): void => {
      clearInterval(timeout)
      clearTimeout(failureTimeout)
    }
  })
}

async function verify(): Promise<void> {
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    idleRoomTimeoutMs: 50,
  })
  const { port } = await server.listen()
  const serverUrl = `ws://127.0.0.1:${port}/collaboration`
  const documents = [new Y.Doc(), new Y.Doc(), new Y.Doc()]
  const providers = [
    new WebsocketProvider(
      serverUrl,
      createCollaborationRoomName('verification-room'),
      documents[0],
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    ),
    new WebsocketProvider(
      serverUrl,
      createCollaborationRoomName('verification-room'),
      documents[1],
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    ),
    new WebsocketProvider(
      serverUrl,
      createCollaborationRoomName('isolated-room'),
      documents[2],
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    ),
  ]
  let sourceCollaborationAwareness: CollaborationAwareness | null = null
  let peerCollaborationAwareness: CollaborationAwareness | null = null
  let refreshedDocument: Y.Doc | null = null
  let refreshedProvider: WebsocketProvider | null = null
  let refreshedCollaborationAwareness: CollaborationAwareness | null = null
  let uncompressedDocument: Y.Doc | null = null
  let uncompressedProvider: WebsocketProvider | null = null

  try {
    await Promise.all(providers.map(waitForSync))
    const initialTransportMetrics = server.getMetrics().transport
    assert.equal(initialTransportMetrics.acceptedConnections, 3)
    assert.equal(initialTransportMetrics.activeConnections, 3)
    assert.equal(initialTransportMetrics.compressedConnections, 3)
    assert.equal(initialTransportMetrics.uncompressedConnections, 0)
    assert.ok(initialTransportMetrics.receivedBytes > 0)
    assert.ok(initialTransportMetrics.sentBytes > 0)
    assert.equal(
      providers[0].ws?.extensions,
      'permessage-deflate',
      'The collaboration client did not negotiate WebSocket compression.',
    )
    const sharedUser = {
      id: 'shared-account-user',
      name: 'Shared Account User',
    }
    sourceCollaborationAwareness = createCollaborationAwareness(
      providers[0],
      sharedUser,
    )
    peerCollaborationAwareness = createCollaborationAwareness(
      providers[1],
      sharedUser,
    )
    await waitForCondition(
      () => {
        const snapshot = sourceCollaborationAwareness?.getSnapshot()
        return snapshot?.connections.length === 2 && snapshot.users.length === 1
      },
      'Awareness did not aggregate two connections from one user.',
    )
    assert.equal(
      sourceCollaborationAwareness.getSnapshot().users[0]?.connectionCount,
      2,
    )

    const sourceMap = documents[0].getMap<string>('verification')
    const peerMap = documents[1].getMap<string>('verification')
    const isolatedMap = documents[2].getMap<string>('verification')
    const isolatedChanges: string[] = []
    isolatedMap.observe(() => isolatedChanges.push('changed'))

    sourceMap.set('cell', 'same-room-value')
    await waitForValue(peerMap, 'cell', 'same-room-value')
    sourceMap.set('large-payload', 'compressible-content-'.repeat(8_192))
    await waitForValue(
      peerMap,
      'large-payload',
      'compressible-content-'.repeat(8_192),
    )

    uncompressedDocument = new Y.Doc()
    uncompressedProvider = new WebsocketProvider(
      serverUrl,
      createCollaborationRoomName('verification-room'),
      uncompressedDocument,
      {
        WebSocketPolyfill: UncompressedNodeWebSocket,
        disableBc: true,
      },
    )
    await waitForSync(uncompressedProvider)
    const mixedTransportMetrics = server.getMetrics().transport
    assert.equal(mixedTransportMetrics.acceptedConnections, 4)
    assert.equal(mixedTransportMetrics.activeConnections, 4)
    assert.equal(mixedTransportMetrics.compressedConnections, 3)
    assert.equal(mixedTransportMetrics.uncompressedConnections, 1)
    assert.equal(
      uncompressedProvider.ws?.extensions,
      '',
      'A client that disables compression unexpectedly negotiated it.',
    )
    assert.equal(
      uncompressedDocument
        .getMap<string>('verification')
        .get('large-payload'),
      'compressible-content-'.repeat(8_192),
      'A client without compression support did not complete initial sync.',
    )
    uncompressedProvider.destroy()
    uncompressedProvider = null
    uncompressedDocument.destroy()
    uncompressedDocument = null
    await new Promise((resolve) => setTimeout(resolve, 100))

    if (isolatedMap.has('cell') || isolatedChanges.length > 0) {
      throw new Error('A document update leaked into a different room.')
    }

    const sourceClientId = providers[0].awareness.clientID
    providers[0].awareness.setLocalState({
      user: {
        id: 'verification-user',
        name: 'Verification User',
        color: '#2563EB',
      },
      selectedSheetId: 'budget-sheet',
      selections: [
        { startRow: 1, startColumn: 2, endRow: 1, endColumn: 2 },
      ],
    })
    await waitForCondition(
      () => providers[1].awareness.getStates().has(sourceClientId),
      'Same-room awareness state did not synchronize.',
    )
    await new Promise((resolve) => setTimeout(resolve, 100))

    if (providers[2].awareness.getStates().has(sourceClientId)) {
      throw new Error('Awareness state leaked into a different room.')
    }

    providers[0].awareness.setLocalState(null)
    await waitForCondition(
      () => !providers[1].awareness.getStates().has(sourceClientId),
      'Removed awareness state remained visible to a peer.',
    )

    const sourceRows = documents[0].getArray<string>('row-order')
    const peerRows = documents[1].getArray<string>('row-order')
    sourceRows.push(['row-a', 'row-b'])
    await waitForCondition(
      () => peerRows.toArray().join(',') === 'row-a,row-b',
      'Initial structure did not synchronize before disconnect.',
    )

    providers[0].awareness.setLocalState({
      user: {
        id: 'offline-verification-user',
        name: 'Offline Verification User',
        color: '#7C3AED',
      },
      selectedSheetId: 'budget-sheet',
      selections: [],
    })
    await waitForCondition(
      () => providers[1].awareness.getStates().has(sourceClientId),
      'Awareness state was not restored before controlled disconnect.',
    )

    let sourceDocumentUpdates = 0
    let peerDocumentUpdates = 0
    const countSourceUpdate = (): void => {
      sourceDocumentUpdates += 1
    }
    const countPeerUpdate = (): void => {
      peerDocumentUpdates += 1
    }
    documents[0].on('update', countSourceUpdate)
    documents[1].on('update', countPeerUpdate)

    providers[0].disconnect()
    await waitForCondition(
      () => !providers[0].wsconnected && !providers[0].wsconnecting,
      'Controlled client did not disconnect.',
    )
    await waitForCondition(
      () => !providers[1].awareness.getStates().has(sourceClientId),
      'Disconnected client remained in peer awareness.',
    )

    sourceMap.set('offline-cell', 'edited while offline')
    sourceMap.set('concurrent-cell', 'offline candidate')
    sourceRows.insert(1, ['offline-row'])
    peerMap.set('online-cell', 'edited by connected peer')
    peerMap.set('concurrent-cell', 'online candidate')
    peerRows.insert(1, ['online-row'])

    assert.equal(peerMap.has('offline-cell'), false)
    assert.equal(sourceMap.has('online-cell'), false)
    providers[0].connect()
    await waitForSync(providers[0])
    await waitForCondition(
      () =>
        sourceMap.get('online-cell') === 'edited by connected peer' &&
        peerMap.get('offline-cell') === 'edited while offline' &&
        sourceMap.get('concurrent-cell') ===
          peerMap.get('concurrent-cell') &&
        sourceRows.toArray().join(',') === peerRows.toArray().join(','),
      'Offline and online changes did not converge after reconnect.',
    )
    await waitForCondition(
      () => providers[1].awareness.getStates().has(sourceClientId),
      'Reconnected client awareness state did not return.',
    )

    assert(sourceRows.toArray().includes('offline-row'))
    assert(sourceRows.toArray().includes('online-row'))
    await new Promise((resolve) => setTimeout(resolve, 150))
    const settledSourceUpdates = sourceDocumentUpdates
    const settledPeerUpdates = peerDocumentUpdates
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(sourceDocumentUpdates, settledSourceUpdates)
    assert.equal(peerDocumentUpdates, settledPeerUpdates)
    documents[0].off('update', countSourceUpdate)
    documents[1].off('update', countPeerUpdate)

    sourceMap.set('refresh-cell', 'persisted before page refresh')
    await waitForValue(
      peerMap,
      'refresh-cell',
      'persisted before page refresh',
    )
    sourceCollaborationAwareness.destroy()
    sourceCollaborationAwareness = null
    providers[0].destroy()
    documents[0].destroy()
    await waitForCondition(
      () => !providers[1].awareness.getStates().has(sourceClientId),
      'Disposed page remained in peer awareness.',
    )

    refreshedDocument = new Y.Doc()
    refreshedProvider = new WebsocketProvider(
      serverUrl,
      createCollaborationRoomName('verification-room'),
      refreshedDocument,
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    )
    await waitForSync(refreshedProvider)
    assert.equal(
      refreshedDocument
        .getMap<string>('verification')
        .get('refresh-cell'),
      'persisted before page refresh',
    )

    refreshedCollaborationAwareness =
      createCollaborationAwareness(refreshedProvider)
    const refreshedClientId = refreshedProvider.awareness.clientID
    await waitForCondition(
      () => providers[1].awareness.getStates().has(refreshedClientId),
      'Refreshed page did not publish its new awareness state.',
    )
    refreshedCollaborationAwareness.destroy()
    refreshedCollaborationAwareness = null
    refreshedProvider.destroy()
    refreshedProvider = null
    refreshedDocument.destroy()
    refreshedDocument = null
    await waitForCondition(
      () => !providers[1].awareness.getStates().has(refreshedClientId),
      'Exited refreshed page remained in peer awareness.',
    )

  } finally {
    uncompressedProvider?.destroy()
    uncompressedDocument?.destroy()
    refreshedCollaborationAwareness?.destroy()
    refreshedProvider?.destroy()
    refreshedDocument?.destroy()
    sourceCollaborationAwareness?.destroy()
    peerCollaborationAwareness?.destroy()
    for (const provider of providers) {
      provider.destroy()
    }
    for (const document of documents) {
      document.destroy()
    }
    await server.close()
  }
}

async function verifyCompressionDisabled(): Promise<void> {
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    websocketCompression: false,
  })
  const document = new Y.Doc()
  let provider: WebsocketProvider | null = null

  try {
    const { port } = await server.listen()
    provider = new WebsocketProvider(
      `ws://127.0.0.1:${port}/collaboration`,
      createCollaborationRoomName('compression-disabled-room'),
      document,
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    )
    await waitForSync(provider)
    assert.equal(
      provider.ws?.extensions,
      '',
      'A server with compression disabled unexpectedly negotiated it.',
    )
  } finally {
    provider?.destroy()
    document.destroy()
    await server.close()
  }
}

async function verifyAll(): Promise<void> {
  await verify()
  await verifyCompressionDisabled()
  console.log(
    'Collaboration verification passed: configurable compression, compressed and uncompressed initial sync, document sync, user-deduplicated awareness, controlled disconnect, offline merge convergence, refresh re-entry, exit cleanup, stable settling, and room isolation.',
  )
}

void verifyAll().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
