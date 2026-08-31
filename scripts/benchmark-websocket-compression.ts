import assert from 'node:assert/strict'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { createCollaborationRoomName } from '@weaveoffice/shared'
import {
  createCollaborationServer,
  type CollaborationServerMetrics,
} from '../apps/collaboration/src/main.js'

const NodeWebSocket = WebSocket as unknown as typeof globalThis.WebSocket
const DEFAULT_CELL_COUNT = 20_000
const DEFAULT_CLIENT_COUNT = 5
const SYNC_TIMEOUT_MS = 30_000

interface CompressionBenchmarkResult {
  clientCount: number
  compressionEnabled: boolean
  documentBytes: number
  heapUsedDeltaBytes: number
  initialSyncMilliseconds: number[]
  meanInitialSyncMilliseconds: number
  negotiatedCompression: boolean
  peakResidentSetBytes: number
  residentSetDeltaBytes: number
  serverCpuSystemMicros: number
  serverCpuUserMicros: number
  transportReceivedBytes: number
  transportSentBytes: number
}

function readPositiveIntegerArgument(
  name: string,
  fallback: number,
): number {
  const argument = process.argv.find((value) => value.startsWith(`--${name}=`))
  if (!argument) return fallback

  const value = Number(argument.slice(name.length + 3))
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`--${name} must be a positive integer.`)
  }
  return value
}

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) return Promise.resolve()

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for benchmark initial sync.'))
    }, SYNC_TIMEOUT_MS)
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

async function waitForClosedConnections(
  getMetrics: () => CollaborationServerMetrics,
  minimumClosedConnections: number,
): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (
      getMetrics().transport.closedConnections >= minimumClosedConnections
    ) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Benchmark WebSocket connection did not close in time.')
}

async function waitForMapSize(
  map: Y.Map<unknown>,
  expectedSize: number,
): Promise<void> {
  if (map.size === expectedSize) return

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(
        new Error(
          `Timed out waiting for benchmark map size ${expectedSize}; received ${map.size}.`,
        ),
      )
    }, SYNC_TIMEOUT_MS)
    const handleChange = (): void => {
      if (map.size === expectedSize) {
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

function transportDelta(
  after: CollaborationServerMetrics,
  before: CollaborationServerMetrics,
): { receivedBytes: number; sentBytes: number } {
  return {
    receivedBytes:
      after.transport.receivedBytes - before.transport.receivedBytes,
    sentBytes: after.transport.sentBytes - before.transport.sentBytes,
  }
}

function createBenchmarkCells(document: Y.Doc, cellCount: number): void {
  const cells = document.getMap<string>('benchmark-cells')
  document.transact(() => {
    for (let index = 0; index < cellCount; index += 1) {
      const row = Math.floor(index / 100)
      const column = index % 100
      cells.set(
        `${row}:${column}`,
        `共享样式内容-${column % 10}-${'可压缩数据'.repeat(8)}`,
      )
    }
  }, 'compression-benchmark-seed')
}

async function benchmarkMode(
  compressionEnabled: boolean,
  cellCount: number,
  clientCount: number,
): Promise<CompressionBenchmarkResult> {
  const server = createCollaborationServer({
    host: '127.0.0.1',
    port: 0,
    idleRoomTimeoutMs: 60_000,
    websocketCompression: compressionEnabled,
  })
  const { port } = await server.listen()
  const serverUrl = `ws://127.0.0.1:${port}/collaboration`
  const roomName = createCollaborationRoomName(
    `compression-benchmark-${compressionEnabled ? 'on' : 'off'}`,
  )
  const sourceDocument = new Y.Doc()
  const sourceProvider = new WebsocketProvider(
    serverUrl,
    roomName,
    sourceDocument,
    { WebSocketPolyfill: NodeWebSocket, disableBc: true },
  )

  try {
    await waitForSync(sourceProvider)
    const verificationDocument = new Y.Doc()
    const verificationProvider = new WebsocketProvider(
      serverUrl,
      roomName,
      verificationDocument,
      { WebSocketPolyfill: NodeWebSocket, disableBc: true },
    )
    await waitForSync(verificationProvider)
    const verificationCells =
      verificationDocument.getMap('benchmark-cells')
    createBenchmarkCells(sourceDocument, cellCount)
    await waitForMapSize(
      verificationCells,
      cellCount,
    )
    verificationProvider.destroy()
    verificationDocument.destroy()
    await waitForClosedConnections(server.getMetrics, 1)

    const documentBytes = Y.encodeStateAsUpdate(sourceDocument).byteLength
    const before = server.getMetrics()
    const cpuBefore = process.cpuUsage()
    const memoryBefore = process.memoryUsage()
    let peakResidentSetBytes = memoryBefore.rss
    const memorySampler = setInterval(() => {
      peakResidentSetBytes = Math.max(
        peakResidentSetBytes,
        process.memoryUsage().rss,
      )
    }, 5)
    const initialSyncMilliseconds: number[] = []
    let negotiatedCompression = true

    try {
      for (let index = 0; index < clientCount; index += 1) {
        const document = new Y.Doc()
        const provider = new WebsocketProvider(serverUrl, roomName, document, {
          WebSocketPolyfill: NodeWebSocket,
          disableBc: true,
        })
        const startedAt = performance.now()
        await waitForSync(provider)
        initialSyncMilliseconds.push(performance.now() - startedAt)
        assert.equal(document.getMap('benchmark-cells').size, cellCount)
        negotiatedCompression &&=
          provider.ws?.extensions.includes('permessage-deflate') ?? false
        provider.destroy()
        document.destroy()
        await waitForClosedConnections(server.getMetrics, index + 2)
      }
    } finally {
      clearInterval(memorySampler)
    }

    const cpu = process.cpuUsage(cpuBefore)
    const memoryAfter = process.memoryUsage()
    const after = server.getMetrics()
    const transport = transportDelta(after, before)

    return {
      clientCount,
      compressionEnabled,
      documentBytes,
      heapUsedDeltaBytes: memoryAfter.heapUsed - memoryBefore.heapUsed,
      initialSyncMilliseconds: initialSyncMilliseconds.map(
        (duration) => Math.round(duration * 100) / 100,
      ),
      meanInitialSyncMilliseconds:
        Math.round(
          (initialSyncMilliseconds.reduce((sum, value) => sum + value, 0) /
            initialSyncMilliseconds.length) *
            100,
        ) / 100,
      negotiatedCompression,
      peakResidentSetBytes,
      residentSetDeltaBytes: memoryAfter.rss - memoryBefore.rss,
      serverCpuSystemMicros: cpu.system,
      serverCpuUserMicros: cpu.user,
      transportReceivedBytes: transport.receivedBytes,
      transportSentBytes: transport.sentBytes,
    }
  } finally {
    sourceProvider.destroy()
    sourceDocument.destroy()
    await server.close()
  }
}

const cellCount = readPositiveIntegerArgument('cells', DEFAULT_CELL_COUNT)
const clientCount = readPositiveIntegerArgument(
  'clients',
  DEFAULT_CLIENT_COUNT,
)
const uncompressed = await benchmarkMode(false, cellCount, clientCount)
const compressed = await benchmarkMode(true, cellCount, clientCount)
const sentBytesReductionPercent =
  Math.round(
    (1 - compressed.transportSentBytes / uncompressed.transportSentBytes) *
      10_000,
  ) / 100

console.log(
  JSON.stringify(
    {
      cellCount,
      clientCount,
      compressed,
      comparison: {
        sentBytesReductionPercent,
        systemCpuRatio:
          Math.round(
            (compressed.serverCpuSystemMicros /
              Math.max(1, uncompressed.serverCpuSystemMicros)) *
              100,
          ) / 100,
        userCpuRatio:
          Math.round(
            (compressed.serverCpuUserMicros /
              Math.max(1, uncompressed.serverCpuUserMicros)) *
              100,
          ) / 100,
      },
      generatedAt: new Date().toISOString(),
      uncompressed,
    },
    null,
    2,
  ),
)
