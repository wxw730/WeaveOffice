import type { Socket } from 'node:net'
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { docs, getPersistence, getYDoc, type WSSharedDoc } from '@y/websocket-server/utils'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { writeUpdate } from 'y-protocols/sync'
import type { WebSocket } from 'ws'
import * as Y from 'yjs'
import { readAwarenessSettings } from './config.js'
import { compactAwareness, COMPACT_AWARENESS_MESSAGE, parseCollaborationRoomName } from '@weaveoffice/shared'
import { BroadcastScheduler, BroadcastWriter, emptyBroadcastWindow, type BroadcastWindow, type FrameKind } from './broadcast-writer.js'
import type { SocketDiagnostics } from './socket-diagnostics.js'

type FlushReason = keyof BroadcastWindow['awarenessFlushes']
const MAX_CLIENTS = 64
// Keep merged small updates below the default 1024-byte compression threshold.
const MAX_BODY_BYTES = 1000
type Changes = { added: number[]; updated: number[]; removed: number[] }

export function createBroadcastRooms(instanceId = hostname()) {
  const settings = readAwarenessSettings()
  const scheduler = new BroadcastScheduler()
  return (name: string): WSSharedDoc => {
    const existing = docs.get(name)
    if (existing) return existing
    // Preserve legacy library persistence/callback integrations if configured.
    if (getPersistence() || process.env.CALLBACK_URL || process.env.COLLABORATION_BROADCAST_BATCHING === 'false') {
      return getYDoc(name, true)
    }
    const room = new BroadcastRoom(name, scheduler, instanceId, settings)
    docs.set(name, room)
    return room
  }
}

function presenceBody(awareness: Awareness, changed: number[], states?: Map<number, unknown[]>) {
  const encoded = encodeAwarenessUpdate(awareness, changed, states)
  const decoder = decoding.createDecoder(encoded)
  decoding.readVarUint(decoder)
  return encoded.subarray(decoder.pos)
}

function compactBody(awareness: Awareness, changed: number[]) {
  const states = new Map<number, unknown[]>()
  for (const id of changed) {
    const fields = compactAwareness(awareness.states.get(id))
    if (!fields) return
    states.set(id, fields)
  }
  return presenceBody(awareness, changed, states)
}

function presenceFrame(tag: number, count: number, bodies: Uint8Array[]) {
  const payload = encoding.createEncoder()
  encoding.writeVarUint(payload, count)
  for (const body of bodies) encoding.writeUint8Array(payload, body)
  const frame = encoding.createEncoder()
  encoding.writeVarUint(frame, tag)
  encoding.writeVarUint8Array(frame, encoding.toUint8Array(payload))
  return encoding.toUint8Array(frame)
}

// Own both update listeners rather than adding a second broadcast on top of
// WSSharedDoc. Keep its public shape for persistence and the shared registry.
export class BroadcastRoom extends Y.Doc implements WSSharedDoc {
  readonly conns = new Map<WebSocket, Set<number>>()
  readonly awareness = new Awareness(this)
  readonly whenInitialized = Promise.resolve()
  readonly broadcastRoomId = randomUUID()
  private readonly writers = new Map<WebSocket, BroadcastWriter>()
  private readonly ids = new Set<number>()
  private readonly bodies: Uint8Array[] = []
  private readonly compactPeers = new Set<WebSocket>()
  private readonly compactBodies: Uint8Array[] = []
  private bodyBytes = 0
  private pendingSince = 0
  private timer?: NodeJS.Timeout
  private reportTimer?: NodeJS.Timeout
  private windowStart = performance.now()
  private window = emptyBroadcastWindow()

  constructor(readonly name: string, private readonly scheduler: BroadcastScheduler, private readonly instanceId: string,
    private readonly settings = readAwarenessSettings()) {
    super({ gc: true })
    this.awareness.setLocalState(null)
    this.awareness.on('update', this.onPresence)
    this.on('update', (update: Uint8Array) => {
      if (!this.writers.size) return
      // Content is an ordering barrier, even for an edit shorter than the window.
      this.flushPresence('content')
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      writeUpdate(encoder, update)
      this.window.contentBroadcasts++
      this.window.contentDeliveries += this.writers.size
      this.broadcast(encoding.toUint8Array(encoder), 'content')
    })
  }

  join(ws: WebSocket, socket: Socket, diagnostics?: SocketDiagnostics, compact = false): void {
    this.flushPresence('join')
    if (compact && this.settings.compact) this.compactPeers.add(ws)
    this.writers.set(ws, new BroadcastWriter(this.scheduler, ws, socket, () => this.window, diagnostics))
    if (!this.reportTimer) {
      this.windowStart = performance.now()
      this.reportTimer = setInterval(() => this.report(), 5000)
      this.reportTimer.unref()
    }
  }

  leave(ws: WebSocket): void {
    this.writers.get(ws)?.dispose()
    this.writers.delete(ws)
    this.compactPeers.delete(ws)
    if (!this.writers.size) {
      this.clearPresence()
      clearInterval(this.reportTimer)
      this.reportTimer = undefined
      this.report()
    }
  }

  receivedPresence(): void { this.window.awarenessIncoming++ }

  sendOrdered(ws: WebSocket, frame: Uint8Array): void {
    this.flushPresence('ordered')
    // The protocol uses one-byte tags for sync, awareness and application controls.
    this.writers.get(ws)?.enqueue(frame, frame[0] === 0 ? 'sync' : frame[0] === 1 ? 'awareness' : 'control')
  }

  private broadcast(frame: Uint8Array, kind: FrameKind): void {
    for (const writer of this.writers.values()) writer.enqueue(frame, kind)
  }

  private readonly onPresence = ({ added, updated, removed }: Changes, origin: WebSocket | null): void => {
    const controlled = origin && this.conns.get(origin)
    if (controlled) {
      for (const id of [...added, ...updated]) controlled.add(id)
      for (const id of removed) controlled.delete(id)
    }
    if (!this.writers.size) return
    const changed = [...new Set([...added, ...updated, ...removed])]
    if (!changed.length) return
    this.window.awarenessEvents++
    this.window.awarenessClients += changed.length
    // Freeze each event's clock, JSON and null removals before another edit can
    // overwrite the state. The wire format is a count followed by client records.
    const body = presenceBody(this.awareness, changed)
    const packed = this.compactPeers.size && !removed.length ? compactBody(this.awareness, changed) : undefined
    // Joining always flushes first. In a mixed room the legacy frame sets the
    // byte budget. Both versions share exactly the same ids, clocks and FIFO.
    const size = packed && this.compactPeers.size === this.writers.size ? packed.length : body.length
    if (changed.some(id => this.ids.has(id))) this.flushPresence('duplicate')
    else if (this.ids.size + changed.length > MAX_CLIENTS) this.flushPresence('clients')
    else if (this.bodyBytes + size > MAX_BODY_BYTES) this.flushPresence('bytes')
    else if (this.bodies.length && Boolean(packed) !== Boolean(this.compactBodies.length)) this.flushPresence('format')
    if (!this.timer) {
      this.pendingSince = performance.now()
      this.timer = setTimeout(() => this.flushPresence('timer'), this.settings.windowMs)
    }
    for (const id of changed) this.ids.add(id)
    this.bodies.push(body)
    if (packed) this.compactBodies.push(packed)
    this.bodyBytes += size
    if (removed.length) this.flushPresence('removal')
    else if (this.bodyBytes >= MAX_BODY_BYTES) this.flushPresence('bytes')
    else if (this.ids.size >= MAX_CLIENTS) this.flushPresence('clients')
  }

  private flushPresence(reason: FlushReason): void {
    if (!this.bodies.length) return
    const count = this.ids.size
    const standard = presenceFrame(1, count, this.bodies)
    const compact = this.compactBodies.length && this.compactPeers.size
      ? presenceFrame(COMPACT_AWARENESS_MESSAGE, count, this.compactBodies) : undefined
    const wait = performance.now() - this.pendingSince
    this.window.awarenessFlushes[reason]++
    this.window.awarenessWaitMsTotal += wait
    this.window.awarenessWaitMsMax = Math.max(this.window.awarenessWaitMsMax, wait)
    this.window.awarenessFlushedClients += count
    this.window.awarenessBatchClientsMax = Math.max(this.window.awarenessBatchClientsMax, count)
    this.clearPresence()
    this.window.awarenessBroadcasts++
    this.window.awarenessDeliveries += this.writers.size
    if (!compact) return this.broadcast(standard, 'awareness')
    this.window.awarenessCompactDeliveries += this.compactPeers.size
    this.window.awarenessBytesSaved += (standard.length - compact.length) * this.compactPeers.size
    for (const [ws, writer] of this.writers) {
      writer.enqueue(this.compactPeers.has(ws) ? compact : standard, 'awareness')
    }
  }

  private clearPresence(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.ids.clear()
    this.bodies.length = this.compactBodies.length = this.bodyBytes = 0
  }

  private report(): void {
    const now = performance.now(), windowMs = now - this.windowStart
    this.windowStart = now
    const counters = this.window
    this.window = emptyBroadcastWindow()
    if (windowMs <= 0 || (!Object.values(counters).some(value => typeof value === 'number' && value > 0)
      && !Object.values(counters.completedByType).some(Boolean))) return
    try {
      console.info(JSON.stringify({
        event: 'collaboration_broadcast_throughput', timestamp: new Date().toISOString(),
        instanceId: this.instanceId, pid: process.pid, broadcastRoomId: this.broadcastRoomId,
        documentId: parseCollaborationRoomName(this.name), connections: this.writers.size,
        awarenessWindowMs: this.settings.windowMs, awarenessCompact: this.settings.compact,
        awarenessCompactPeers: this.compactPeers.size,
        awarenessBatchClientsMean: counters.awarenessBroadcasts ? counters.awarenessFlushedClients / counters.awarenessBroadcasts : null,
        awarenessWaitMsMean: counters.awarenessBroadcasts ? counters.awarenessWaitMsTotal / counters.awarenessBroadcasts : null,
        socketPipeline: process.env.COLLABORATION_SOCKET_PIPELINE !== 'false',
        windowMs, ...counters, framesPerSecond: counters.framesSubmitted * 1000 / windowMs,
        bytesPerSecond: counters.bytesSubmitted * 1000 / windowMs,
      }))
    } catch { /* Diagnostics must not interrupt delivery. */ }
  }

  override destroy(): void {
    this.awareness.off('update', this.onPresence)
    this.clearPresence()
    clearInterval(this.reportTimer)
    for (const writer of this.writers.values()) writer.dispose()
    this.writers.clear()
    this.compactPeers.clear()
    this.report()
    super.destroy()
  }
}
