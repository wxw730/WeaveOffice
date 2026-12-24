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
import { parseCollaborationRoomName } from '@weaveoffice/shared'
import { BroadcastScheduler, BroadcastWriter, emptyBroadcastWindow, type FrameKind } from './broadcast-writer.js'
import type { SocketDiagnostics } from './socket-diagnostics.js'

const AWARENESS_WINDOW_MS = 20
const MAX_CLIENTS = 64
// Keep merged small updates below the default 1024-byte compression threshold.
const MAX_BODY_BYTES = 1000
type Changes = { added: number[]; updated: number[]; removed: number[] }

export function createBroadcastRooms(instanceId = hostname()) {
  const scheduler = new BroadcastScheduler()
  return (name: string): WSSharedDoc => {
    const existing = docs.get(name)
    if (existing) return existing
    // Preserve legacy library persistence/callback integrations if configured.
    if (getPersistence() || process.env.CALLBACK_URL || process.env.COLLABORATION_BROADCAST_BATCHING === 'false') {
      return getYDoc(name, true)
    }
    const room = new BroadcastRoom(name, scheduler, instanceId)
    docs.set(name, room)
    return room
  }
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
  private bodyBytes = 0
  private pendingSince = 0
  private timer?: NodeJS.Timeout
  private reportTimer?: NodeJS.Timeout
  private windowStart = performance.now()
  private window = emptyBroadcastWindow()

  constructor(readonly name: string, private readonly scheduler: BroadcastScheduler, private readonly instanceId: string) {
    super({ gc: true })
    this.awareness.setLocalState(null)
    this.awareness.on('update', this.onPresence)
    this.on('update', (update: Uint8Array) => {
      if (!this.writers.size) return
      // Content is an ordering barrier, even for an edit shorter than the window.
      this.flushPresence()
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      writeUpdate(encoder, update)
      this.window.contentBroadcasts++
      this.window.contentDeliveries += this.writers.size
      this.broadcast(encoding.toUint8Array(encoder), 'content')
    })
  }

  join(ws: WebSocket, socket: Socket, diagnostics?: SocketDiagnostics): void {
    this.flushPresence()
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
    if (!this.writers.size) {
      this.clearPresence()
      clearInterval(this.reportTimer)
      this.reportTimer = undefined
      this.report()
    }
  }

  receivedPresence(): void { this.window.awarenessIncoming++ }

  sendOrdered(ws: WebSocket, frame: Uint8Array): void {
    this.flushPresence()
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
    const encoded = encodeAwarenessUpdate(this.awareness, changed)
    const decoder = decoding.createDecoder(encoded)
    decoding.readVarUint(decoder)
    const body = encoded.subarray(decoder.pos)
    if (this.bodyBytes + body.length > MAX_BODY_BYTES || this.ids.size + changed.length > MAX_CLIENTS ||
        changed.some(id => this.ids.has(id))) this.flushPresence()
    if (!this.timer) {
      this.pendingSince = performance.now()
      this.timer = setTimeout(() => this.flushPresence(), AWARENESS_WINDOW_MS)
    }
    for (const id of changed) this.ids.add(id)
    this.bodies.push(body)
    this.bodyBytes += body.length
    if (removed.length || this.bodyBytes >= MAX_BODY_BYTES || this.ids.size >= MAX_CLIENTS) this.flushPresence()
  }

  private flushPresence(): void {
    if (!this.bodies.length) return
    const payload = encoding.createEncoder()
    encoding.writeVarUint(payload, this.ids.size)
    for (const body of this.bodies) encoding.writeUint8Array(payload, body)
    const frame = encoding.createEncoder()
    encoding.writeVarUint(frame, 1)
    encoding.writeVarUint8Array(frame, encoding.toUint8Array(payload))
    this.window.awarenessWaitMsMax = Math.max(this.window.awarenessWaitMsMax, performance.now() - this.pendingSince)
    this.clearPresence()
    this.window.awarenessBroadcasts++
    this.window.awarenessDeliveries += this.writers.size
    this.broadcast(encoding.toUint8Array(frame), 'awareness')
  }

  private clearPresence(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.ids.clear()
    this.bodies.length = this.bodyBytes = 0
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
    this.report()
    super.destroy()
  }
}
