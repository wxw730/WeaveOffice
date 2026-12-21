import type { Socket } from 'node:net'
import { WebSocket } from 'ws'
import type { SocketDiagnostics } from './socket-diagnostics.js'

const WRITE_WINDOW_MS = 5
const SLICE_MS = 2
const MAX_FRAMES_PER_TURN = 32
const MAX_BYTES_PER_TURN = 256 * 1024
const MAX_PENDING_FRAMES = 2048
const MAX_PENDING_BYTES = 128 * 1024 * 1024
const PRESSURE_LEVELS = [128, 512, 1024, 1536, MAX_PENDING_FRAMES]

export function emptyBroadcastWindow() {
  return {
    awarenessIncoming: 0, awarenessEvents: 0, awarenessClients: 0, awarenessBroadcasts: 0,
    contentBroadcasts: 0, awarenessDeliveries: 0, contentDeliveries: 0,
    framesSubmitted: 0, bytesSubmitted: 0, writeBatches: 0, multiFrameBatches: 0,
    queueFramesMax: 0, queueBytesMax: 0, queueWaitMsMax: 0, schedulerYields: 0,
    queuePeakConnectionId: null as string | null, drainWaits: 0, pressureRecoveries: 0,
    awarenessWaitMsMax: 0, sendErrors: 0, slowDisconnects: 0,
  }
}
export type BroadcastWindow = ReturnType<typeof emptyBroadcastWindow>

// One ready list for the entire server. A busy socket rejoins at the tail.
export class BroadcastScheduler {
  private readonly ready = new Set<BroadcastWriter>()
  private timer?: NodeJS.Timeout
  private continuation?: NodeJS.Immediate
  private running = false

  schedule(writer: BroadcastWriter): void {
    this.ready.add(writer)
    if (!this.running && !this.timer && !this.continuation) {
      this.timer = setTimeout(this.run, WRITE_WINDOW_MS)
    }
  }

  remove(writer: BroadcastWriter): void {
    this.ready.delete(writer)
    if (this.ready.size) return
    clearTimeout(this.timer)
    clearImmediate(this.continuation)
    this.timer = this.continuation = undefined
  }

  private readonly run = (): void => {
    this.timer = this.continuation = undefined
    this.running = true
    const deadline = performance.now() + SLICE_MS
    try {
      for (const writer of this.ready) {
        this.ready.delete(writer)
        writer.drain()
        if (this.ready.size && performance.now() >= deadline) {
          writer.metrics().schedulerYields++
          break
        }
      }
    } finally {
      this.running = false
      if (this.ready.size) this.continuation = setImmediate(this.run)
    }
  }
}

export class BroadcastWriter {
  private queue: Uint8Array[] = []
  private queuedBytes = 0
  private queuedAt: number[] = []
  private inFlight = 0
  private disposed = false
  private writing = false
  private waitingDrain = false
  private pressureLevel = 0
  private pressureSince?: number

  constructor(
    private readonly scheduler: BroadcastScheduler,
    private readonly ws: WebSocket,
    private readonly socket: Socket,
    readonly metrics: () => BroadcastWindow,
    private readonly diagnostics?: SocketDiagnostics,
  ) {
    if (diagnostics) diagnostics.queueSnapshot = () => ({
      queuedFrames: this.queue.length, queuedBytes: this.queuedBytes,
      inFlightFrames: this.inFlight, waitingDrain: this.waitingDrain,
      oldestQueuedMs: this.queue.length ? Math.round(performance.now() - this.queuedAt[0]!) : 0,
    })
  }

  enqueue(frame: Uint8Array): void {
    if (this.disposed || this.ws.readyState !== WebSocket.OPEN) return
    const bytes = this.queuedBytes + this.ws.bufferedAmount + frame.byteLength
    const counters = this.metrics()
    const pending = this.queue.length + this.inFlight
    if (pending >= MAX_PENDING_FRAMES || bytes > MAX_PENDING_BYTES) {
      // Never skip an increment on a live connection. A new connection must sync.
      counters.slowDisconnects++
      this.diagnostics?.serverClosing('queue_full', 1013)
      this.diagnostics?.log('backpressure', {
        stage: 'disconnect', trigger: pending >= MAX_PENDING_FRAMES ? 'frames' : 'bytes',
        rejectedFrameBytes: frame.byteLength, serverCloseCode: 1013,
      })
      this.dispose()
      try { this.ws.close(1013, 'Collaboration send queue full') }
      catch { this.ws.terminate() }
      return
    }
    this.queuedAt.push(performance.now())
    this.queue.push(frame)
    this.queuedBytes += frame.byteLength
    if (this.queue.length === 1) this.scheduleWhenWritable()
    if (pending + 1 > counters.queueFramesMax) {
      counters.queueFramesMax = pending + 1
      counters.queuePeakConnectionId = this.diagnostics?.connectionId ?? null
    }
    counters.queueBytesMax = Math.max(counters.queueBytesMax, bytes)
    const threshold = PRESSURE_LEVELS[this.pressureLevel]
    if (threshold !== undefined && pending + 1 >= threshold) {
      this.pressureLevel++
      this.pressureSince ??= performance.now()
      this.diagnostics?.log('backpressure', { stage: 'high', threshold })
    }
  }

  private readonly onDrain = (): void => {
    this.waitingDrain = false
    this.scheduleWhenWritable()
  }

  // A blocked writer stays off the shared ready list. Only the last send
  // callback and/or drain can wake it, in either order.
  private scheduleWhenWritable(): void {
    if (this.disposed || this.writing || this.waitingDrain || this.ws.readyState !== WebSocket.OPEN) return
    if (this.socket.writableNeedDrain) {
      this.waitingDrain = true
      this.metrics().drainWaits++
      this.socket.once('drain', this.onDrain)
    } else if (!this.inFlight) {
      if (this.queue.length) this.scheduler.schedule(this)
      else if (this.pressureSince !== undefined) {
        this.metrics().pressureRecoveries++
        this.diagnostics?.log('backpressure', {
          stage: 'recovered', durationMs: Math.round(performance.now() - this.pressureSince),
        })
        this.pressureSince = undefined
        this.pressureLevel = 0
      }
    }
  }

  private readonly onSend = (error?: Error): void => {
    this.inFlight--
    if (this.disposed) return
    if (!error) {
      this.diagnostics?.sent()
      if (!this.inFlight) this.scheduleWhenWritable()
      return
    }
    if (this.ws.readyState !== WebSocket.OPEN) return this.dispose()
    this.metrics().sendErrors++
    this.diagnostics?.serverClosing('send_error', null)
    this.dispose()
    this.ws.terminate()
  }

  drain(): void {
    if (this.disposed || this.ws.readyState !== WebSocket.OPEN) return this.dispose()
    if (this.inFlight || this.waitingDrain || !this.queue.length) return
    if (this.socket.writableNeedDrain) return this.scheduleWhenWritable()
    const counters = this.metrics()
    counters.queueWaitMsMax = Math.max(counters.queueWaitMsMax, performance.now() - this.queuedAt[0]!)
    let sent = 0, bytes = 0
    // ws still frames and compresses each message independently. Only cork
    // across synchronous sends, never while waiting for a subsequent tick.
    this.writing = true
    this.socket.cork()
    try {
      while (sent < this.queue.length && sent < MAX_FRAMES_PER_TURN) {
        const frame = this.queue[sent]!
        if (this.socket.writableNeedDrain || (sent && bytes + frame.byteLength > MAX_BYTES_PER_TURN)) break
        this.inFlight++
        this.ws.send(frame, this.onSend)
        sent++
        bytes += frame.byteLength
      }
    } catch (error) {
      this.onSend(error instanceof Error ? error : new Error('Send failed'))
    } finally {
      this.socket.uncork()
      this.writing = false
    }
    counters.framesSubmitted += sent
    counters.bytesSubmitted += bytes
    counters.writeBatches++
    if (sent > 1) counters.multiFrameBatches++
    if (this.disposed) return
    this.queue.splice(0, sent)
    this.queuedAt.splice(0, sent)
    this.queuedBytes -= bytes
    this.scheduleWhenWritable()
  }

  dispose(): void {
    this.disposed = true
    if (this.waitingDrain) {
      this.socket.off('drain', this.onDrain)
      this.waitingDrain = false
    }
    this.scheduler.remove(this)
    this.queue.length = this.queuedAt.length = 0
    this.queuedBytes = 0
  }
}
