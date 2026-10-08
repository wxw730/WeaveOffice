import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import type { CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { createCollaborationRoomName } from '@weaveoffice/shared'

import {
  createCollaborationServer,
  type CollaborationServerMetrics,
} from '../src/main.js'
import {
  parseCollaborationCompactionThreshold,
  parseCollaborationDataDirectory,
  parseCollaborationPersistenceMode,
  parseWebSocketCompressionEnabled,
  parseWebSocketCompressionThreshold,
  prepareCollaborationDataDirectory,
} from '../src/config.js'

const VERIFY_TIMEOUT_MS = 5_000
const NodeWebSocket = WebSocket as unknown as typeof globalThis.WebSocket

interface PersistenceHealth {
  compactionCount: number
  compactionThreshold: number
  enabled: boolean
  failureCount: number
  lastFailedOperation: string | null
  status: string
}

interface EndpointResult {
  body: {
    persistence: PersistenceHealth
    runtime: CollaborationServerMetrics['runtime']
    status: string
    transport: CollaborationServerMetrics['transport']
    websocketCompression: {
      enabled: boolean
      thresholdBytes: number
    }
  }
  statusCode: number
}

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for persistence failure test sync.'))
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

async function readEndpoint(port: number, path: string): Promise<EndpointResult> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`)

  return {
    body: (await response.json()) as EndpointResult['body'],
    statusCode: response.status,
  }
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

async function verifyDirectoryConfiguration(): Promise<void> {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'weave-office-config-'))

  try {
    assert.equal(parseCollaborationPersistenceMode(undefined, false), 'memory')
    assert.equal(parseCollaborationPersistenceMode(undefined, true), 'leveldb')
    assert.equal(
      parseCollaborationPersistenceMode(' MYSQL ', false),
      'mysql',
    )
    assert.throws(
      () => parseCollaborationPersistenceMode('unknown', false),
      /memory, leveldb, or mysql/,
    )
    assert.equal(parseCollaborationCompactionThreshold(undefined), 500)
    assert.equal(parseCollaborationCompactionThreshold(' 25 '), 25)
    assert.equal(parseCollaborationCompactionThreshold('0'), 0)
    assert.throws(
      () => parseCollaborationCompactionThreshold(''),
      /must not be empty/,
    )
    assert.throws(
      () => parseCollaborationCompactionThreshold('-1'),
      /non-negative integer/,
    )
    assert.throws(
      () => parseCollaborationCompactionThreshold('1.5'),
      /non-negative integer/,
    )
    assert.throws(
      () => createCollaborationServer({ compactAfterUpdates: -1 }),
      /non-negative integer/,
    )
    assert.equal(parseWebSocketCompressionEnabled(undefined), true)
    assert.equal(parseWebSocketCompressionEnabled(' TRUE '), true)
    assert.equal(parseWebSocketCompressionEnabled('false'), false)
    assert.throws(
      () => parseWebSocketCompressionEnabled('yes'),
      /must be true or false/,
    )
    assert.equal(parseWebSocketCompressionThreshold(undefined), 1024)
    assert.equal(parseWebSocketCompressionThreshold(' 4096 '), 4096)
    assert.equal(parseWebSocketCompressionThreshold('0'), 0)
    assert.throws(
      () => parseWebSocketCompressionThreshold(''),
      /must not be empty/,
    )
    assert.throws(
      () => parseWebSocketCompressionThreshold('-1'),
      /non-negative integer/,
    )
    assert.throws(
      () => parseWebSocketCompressionThreshold('1.5'),
      /non-negative integer/,
    )
    assert.throws(
      () =>
        createCollaborationServer({
          websocketCompressionThresholdBytes: -1,
        }),
      /non-negative integer/,
    )
    assert.equal(parseCollaborationDataDirectory(undefined, rootDirectory), undefined)
    assert.equal(
      parseCollaborationDataDirectory(' database ', rootDirectory),
      join(rootDirectory, 'database'),
    )
    assert.throws(
      () => parseCollaborationDataDirectory('   ', rootDirectory),
      /must not be empty/,
    )
    assert.throws(
      () => parseCollaborationDataDirectory(parse(rootDirectory).root),
      /filesystem root/,
    )

    const preparedDirectory = await prepareCollaborationDataDirectory(
      'nested/database',
      rootDirectory,
    )
    assert.equal(preparedDirectory, join(rootDirectory, 'nested/database'))

    const filePath = join(rootDirectory, 'not-a-directory')
    await writeFile(filePath, 'file')
    await assert.rejects(
      prepareCollaborationDataDirectory(filePath),
      /Unable to prepare|must point to a directory/,
    )
  } finally {
    await rm(rootDirectory, { force: true, recursive: true })
  }
}

async function verifyActiveRoomCompactionThreshold(): Promise<void> {
  let activeSaveCalls = 0
  let compactCalls = 0
  let maximumConcurrentSaveCalls = 0
  let saveCalls = 0
  const durable = new Y.Doc()
  const persistence: CollaborationPersistence = {
    async replace() {
      return 1
    },
    async load() {
      return null
    },
    async save(_id, update) {
      activeSaveCalls += 1
      maximumConcurrentSaveCalls = Math.max(
        maximumConcurrentSaveCalls,
        activeSaveCalls,
      )

      try {
        await new Promise((resolve) => setTimeout(resolve, 5))
        Y.applyUpdate(durable, update)
        saveCalls += 1
      } finally {
        activeSaveCalls -= 1
      }
    },
    async compact() {
      compactCalls += 1
    },
    async close() {},
  }
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    compactAfterUpdates: 3,
    persistence,
  })
  let document: Y.Doc | null = null
  let provider: WebsocketProvider | null = null

  try {
    const address = await server.listen()
    document = new Y.Doc()
    provider = new WebsocketProvider(
      `ws://127.0.0.1:${address.port}/collaboration`,
      createCollaborationRoomName('compaction-threshold-document'),
      document,
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    )
    await waitForSync(provider)

    const values = document.getMap<number>('threshold')
    values.set('first', 1)
    values.set('second', 2)
    await waitForCondition(
      () => durable.getMap('threshold').size === 2,
      'Incremental updates were not persisted before the threshold.',
    )
    assert.equal(compactCalls, 0)
    const savesBeforeThreshold = saveCalls

    values.set('third', 3)
    await waitForCondition(
      () => compactCalls === 1,
      'The active room was not compacted at its configured threshold.',
    )
    assert.equal(saveCalls, savesBeforeThreshold + 1)
    assert.equal(durable.getMap('threshold').size, 3)
    assert.equal(maximumConcurrentSaveCalls, 1)

    const health = await readEndpoint(address.port, '/health')
    assert.equal(health.body.persistence.status, 'healthy')
    assert.equal(health.body.persistence.compactionThreshold, 3)
    assert.equal(health.body.persistence.compactionCount, 1)
    assert.equal(health.body.websocketCompression.enabled, true)
    assert.equal(health.body.websocketCompression.thresholdBytes, 1024)
    assert.ok(health.body.runtime.residentSetBytes > 0)
    assert.ok(health.body.runtime.heapUsedBytes > 0)
    assert.equal(health.body.transport.acceptedConnections, 1)
    assert.equal(health.body.transport.activeConnections, 1)
    assert.equal(health.body.transport.compressedConnections, 1)
    assert.equal(health.body.transport.uncompressedConnections, 0)
  } finally {
    provider?.destroy()
    document?.destroy()
    await server.close()
    durable.destroy()
  }

  assert.equal(compactCalls, 2)
}

async function verifyCompactionFailureVisibility(): Promise<void> {
  const persistence: CollaborationPersistence = {
    async replace() {
      return 1
    },
    async load() {
      return null
    },
    async save() {},
    async compact() {
      throw new Error('Injected compaction failure.')
    },
    async close() {},
  }
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    compactAfterUpdates: 1,
    idleRoomTimeoutMs: 60_000,
    persistence,
  })
  let document: Y.Doc | null = null
  let provider: WebsocketProvider | null = null
  let closeAttempted = false

  try {
    const address = await server.listen()
    document = new Y.Doc()
    provider = new WebsocketProvider(
      `ws://127.0.0.1:${address.port}/collaboration`,
      createCollaborationRoomName('compaction-failure-document'),
      document,
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    )
    await waitForSync(provider)
    document.getMap<string>('persistence').set('value', 'persisted update')

    await waitForCondition(async () => {
      const health = await readEndpoint(address.port, '/health')
      return health.body.persistence.lastFailedOperation === 'compact'
    }, 'A compaction failure did not degrade server health.')

    const health = await readEndpoint(address.port, '/health')
    assert.equal(health.body.persistence.status, 'warning')
    assert.equal(health.body.persistence.failureCount, 1)
    assert.equal(health.body.persistence.compactionCount, 0)
    const readiness = await readEndpoint(address.port, '/ready')
    assert.equal(readiness.statusCode, 200)

    provider.destroy()
    document.destroy()
    provider = null
    document = null
    closeAttempted = true
    await server.close()
  } finally {
    provider?.destroy()
    document?.destroy()

    if (!closeAttempted) {
      await server.close().catch(() => undefined)
    }
  }
}

async function verifyLoadFailureProtection(): Promise<void> {
  let saveCalls = 0
  const persistence: CollaborationPersistence = {
    async replace() {
      return 1
    },
    async load() {
      throw new Error('Injected unreadable persisted data.')
    },
    async save() {
      saveCalls += 1
    },
    async compact() {},
    async close() {},
  }
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    persistence,
  })

  try {
    const address = await server.listen()
    const readyBeforeFailure = await readEndpoint(address.port, '/ready')
    assert.equal(readyBeforeFailure.statusCode, 200)
    assert.equal(readyBeforeFailure.body.persistence.status, 'healthy')

    const roomName = createCollaborationRoomName('unreadable-document')
    const upgradeStatus = await expectRejectedUpgrade(
      `ws://127.0.0.1:${address.port}/collaboration/${roomName}`,
    )
    assert.equal(upgradeStatus, 500)

    const health = await readEndpoint(address.port, '/health')
    assert.equal(health.statusCode, 200)
    assert.equal(health.body.persistence.status, 'healthy')
    assert.equal(health.body.persistence.failureCount, 1)
    assert.equal(health.body.persistence.lastFailedOperation, 'load')
    assert.equal(saveCalls, 0)

    const readyAfterFailure = await readEndpoint(address.port, '/ready')
    assert.equal(readyAfterFailure.statusCode, 200)
    assert.equal(readyAfterFailure.body.status, 'ready')
  } finally {
    await server.close()
  }
}

async function verifyWriteFailureVisibility(): Promise<void> {
  const persistence: CollaborationPersistence = {
    async replace() {
      return 1
    },
    async load() {
      return null
    },
    async save() {
      throw new Error('Injected storage write failure.')
    },
    async compact() {},
    async close() {},
  }
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    idleRoomTimeoutMs: 60_000,
    persistence,
  })
  let client: { document: Y.Doc; provider: WebsocketProvider } | null = null
  let closeAttempted = false

  try {
    const address = await server.listen()
    const document = new Y.Doc()
    const provider = new WebsocketProvider(
      `ws://127.0.0.1:${address.port}/collaboration`,
      createCollaborationRoomName('write-failure-document'),
      document,
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    )
    client = { document, provider }
    await waitForSync(provider)

    document.getMap<string>('persistence').set('unsafe', 'not persisted')
    await waitForCondition(async () => {
      const health = await readEndpoint(address.port, '/health')
      return health.body.persistence.status === 'degraded'
    }, 'A persistence write failure did not degrade server health.')

    const health = await readEndpoint(address.port, '/health')
    assert.equal(health.body.persistence.failureCount, 1)
    assert.equal(health.body.persistence.lastFailedOperation, 'save')
    const readiness = await readEndpoint(address.port, '/ready')
    assert.equal(readiness.statusCode, 200)

    provider.destroy()
    document.destroy()
    client = null
    closeAttempted = true
    await server.close()
  } finally {
    if (client) {
      client.provider.destroy()
      client.document.destroy()
    }

    if (!closeAttempted) {
      await server.close().catch(() => undefined)
    }
  }
}

async function verify(): Promise<void> {
  await verifyDirectoryConfiguration()
  await verifyActiveRoomCompactionThreshold()
  await verifyCompactionFailureVisibility()
  await verifyLoadFailureProtection()
  await verifyWriteFailureVisibility()
  console.log(
    'Persistence resilience verification passed: configuration validation, active-room compaction thresholds, unreadable-data protection, health/readiness reporting, and visible storage failures.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
