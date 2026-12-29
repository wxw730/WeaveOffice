import type { Socket } from 'node:net'
import { WebSocket } from 'ws'
import type { SocketDiagnostics } from './socket-diagnostics.js'

const WRITE_WINDOW_MS = 5
const SLICE_MS = 2
const MAX_FRAMES_PER_TURN = 32
const MAX_BYTES_PER_TURN = 256 * 1024
const MAX_PENDING_FRAMES = 2048
const MAX_PENDING_BYTES = 128 * 1024 * 1024
const MAX_IN_FLIGHT_FRAMES = 64
const MAX_IN_FLIGHT_BYTES = 256 * 1024
const STALL_THRESHOLDS_MS = [3000, 5000, 10000]
const STALL_LIMITS = [MAX_IN_FLIGHT_FRAMES, 16, 4, 1]
const STALL_REPEAT_MS = 10000
const PRESSURE_LEVELS = [128, 512, 1024, 1536, MAX_PENDING_FRAMES]

export type FrameKind = 'awareness' | 'content' | 'sync' | 'control'
interface QueuedFrame { data: Uint8Array; kind: FrameKind; since: number }
interface Flight { kind: FrameKind; bytes: number; started: number }

function frameCounts() {
  return { awareness: 0, content: 0, sync: 0, control: 0 }
}

export function emptyBroadcastWindow() {
  return {
    awarenessIncoming: 0, awarenessEvents: 0, awarenessClients: 0, awarenessBroadcasts: 0,
    contentBroadcasts: 0, awarenessDeliveries: 0, contentDeliveries: 0,
    submittedByType: frameCounts(), submittedBytesByType: frameCounts(), completedByType: frameCounts(),
    inFlightFramesMax: 0, inFlightBytesMax: 0, writeCallbackMsMax: 0, slowEpisodes: 0, slowRecoveries: 0,
    framesSubmitted: 0, bytesSubmitted: 0, writeBatches: 0, multiFrameBatches: 0,
    queueFramesMax: 0, queueBytesMax: 0, queueWaitMsMax: 0, schedulerYields: 0,
    queuePeakConnectionId: null as string | null, drainWaits: 0, pressureRecoveries: 0,
    awarenessFlushes: { timer: 0, content: 0, ordered: 0, join: 0, duplicate: 0, removal: 0, bytes: 0, clients: 0, format: 0 },
    awarenessWaitMsTotal: 0, awarenessBatchClientsMax: 0, awarenessFlushedClients: 0,
    awarenessCompactDeliveries: 0, awarenessBytesSaved: 0,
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

  private readonly active = new Set<BroadcastWriter>()
  private monitor?: NodeJS.Timeout

  watch(writer: BroadcastWriter): void {
    this.active.add(writer)
    this.monitor ??= setInterval(() => {
      const now = performance.now()
      for (const active of this.active) active.checkProgress(now)
      if (!this.active.size) {
        clearInterval(this.monitor)
        this.monitor = undefined
      }
    }, 500).unref()
  }

  unwatch(writer: BroadcastWriter): void { this.active.delete(writer) }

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
  private readonly queue: QueuedFrame[] = []
  private readonly queued = frameCounts()
  private submittedThisTurn = 0
  private readonly flights = new Set<Flight>()
  private readonly inFlight = frameCounts()
  private inFlightBytes = 0
  private queuedBytes = 0
  private disposed = false
  private writing = false
  private waitingDrain = false
  private pressureLevel = 0
  private pressureSince?: number
  private progressAt = 0
  private lastWriteStarted?: number
  private slowLevel = 0
  private nextWarning = STALL_THRESHOLDS_MS[0]
  private flightLimit = MAX_IN_FLIGHT_FRAMES

  constructor(
    private readonly scheduler: BroadcastScheduler,
    private readonly ws: WebSocket,
    private readonly socket: Socket,
    readonly metrics: () => BroadcastWindow,
    private readonly diagnostics?: SocketDiagnostics,
    private readonly pipeline = process.env.COLLABORATION_SOCKET_PIPELINE !== 'false',
  ) {
    if (diagnostics) diagnostics.queueSnapshot = () => {
      const now = performance.now()
      const first = this.flights.values().next().value
      return {
        queuedFrames: this.queue.length - this.submittedThisTurn, queuedBytes: this.queuedBytes,
        queuedByType: { ...this.queued }, inFlightByType: { ...this.inFlight },
        inFlightFrames: this.flights.size, inFlightBytes: this.inFlightBytes, waitingDrain: this.waitingDrain,
        oldestQueuedMs: this.queue[this.submittedThisTurn] ? Math.round(now - this.queue[this.submittedThisTurn].since) : 0,
        oldestInFlightMs: first ? Math.round(now - first.started) : 0,
        lastWriteStartedAgoMs: this.lastWriteStarted === undefined ? null : Math.round(now - this.lastWriteStarted),
        pipeline: this.pipeline, slowLevel: this.slowLevel, flightLimit: this.pipeline ? this.flightLimit : null,
      }
    }
  }

  enqueue(frame: Uint8Array, kind: FrameKind = 'control'): void {
    if (this.disposed || this.ws.readyState !== WebSocket.OPEN) return
    // ws.bufferedAmount can already include all or part of the in-flight data.
    const bytes = this.queuedBytes + Math.max(this.inFlightBytes, this.ws.bufferedAmount) + frame.byteLength
    const counters = this.metrics()
    const pending = this.queue.length + this.flights.size
    if (pending >= MAX_PENDING_FRAMES || bytes > MAX_PENDING_BYTES) {
      counters.slowDisconnects++
      this.diagnostics?.serverClosing('queue_full', 1013)
      this.diagnostics?.log('backpressure', {
        stage: 'disconnect', trigger: pending >= MAX_PENDING_FRAMES ? 'frames' : 'bytes',
        rejectedFrameBytes: frame.byteLength, rejectedKind: kind, serverCloseCode: 1013,
      })
      this.dispose()
      try { this.ws.close(1013, 'Collaboration send queue full') }
      catch { this.ws.terminate() }
      return
    }
    const now = performance.now()
    if (!pending) {
      this.progressAt = now
      this.scheduler.watch(this)
    }
    this.queue.push({ data: frame, kind, since: now })
    this.queued[kind]++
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
      this.pressureSince ??= now
      this.diagnostics?.log('backpressure', { stage: 'high', threshold })
    }
  }

  // A single scheduler timer also covers a stalled final write with no new frames.
  checkProgress(now: number): void {
    if (this.disposed || this.ws.readyState !== WebSocket.OPEN) return
    if (!this.queue.length && !this.flights.size) return
    const elapsed = now - this.progressAt
    if (elapsed < this.nextWarning) return
    if (!this.slowLevel) this.metrics().slowEpisodes++
    while (this.slowLevel < STALL_THRESHOLDS_MS.length && elapsed >= STALL_THRESHOLDS_MS[this.slowLevel]) {
      this.slowLevel++
    }
    this.nextWarning = STALL_THRESHOLDS_MS[this.slowLevel] ?? elapsed + STALL_REPEAT_MS
    if (this.pipeline) this.flightLimit = Math.min(this.flightLimit, STALL_LIMITS[this.slowLevel])
    this.diagnostics?.log('slow', { stage: 'stalled', noProgressMs: Math.round(elapsed) })
  }

  private readonly onDrain = (): void => {
    this.waitingDrain = false
    this.scheduleWhenWritable()
  }

  private fits(bytes: number): boolean {
    // A large sync frame must make progress alone, even above the soft budget.
    return !this.flights.size || (this.flights.size < this.flightLimit &&
      this.inFlightBytes + bytes <= MAX_IN_FLIGHT_BYTES && this.ws.bufferedAmount < MAX_IN_FLIGHT_BYTES)
  }

  private scheduleWhenWritable(): void {
    if (this.disposed || this.writing || this.waitingDrain || this.ws.readyState !== WebSocket.OPEN) return
    if (!this.queue.length && !this.flights.size) {
      this.scheduler.unwatch(this)
      this.flightLimit = MAX_IN_FLIGHT_FRAMES
      if (this.pressureSince !== undefined) {
        this.metrics().pressureRecoveries++
        this.diagnostics?.log('backpressure', {
          stage: 'recovered', durationMs: Math.round(performance.now() - this.pressureSince),
        })
        this.pressureSince = undefined
        this.pressureLevel = 0
      }
    } else if (this.socket.writableNeedDrain) {
      // Real stream backpressure takes precedence over pipelining.
      if (this.pipeline) this.flightLimit = Math.min(this.flightLimit, 8)
      this.waitingDrain = true
      this.metrics().drainWaits++
      this.socket.once('drain', this.onDrain)
    } else if (this.queue.length && (!this.flights.size || (this.pipeline && this.fits(this.queue[0].data.byteLength)))) {
      this.scheduler.schedule(this)
    }
  }

  private onSend(ticket: Flight, error?: Error): void {
    if (!this.flights.delete(ticket)) return
    this.inFlightBytes -= ticket.bytes
    this.inFlight[ticket.kind]--
    if (this.disposed) return
    const counters = this.metrics()
    if (error) {
      if (this.ws.readyState === WebSocket.OPEN) {
        counters.sendErrors++
        this.diagnostics?.serverClosing('send_error', null)
        this.dispose()
        this.ws.terminate()
      } else this.dispose()
      return
    }
    const now = performance.now()
    counters.completedByType[ticket.kind]++
    counters.writeCallbackMsMax = Math.max(counters.writeCallbackMsMax, now - ticket.started)
    this.diagnostics?.sent()
    if (this.slowLevel) {
      counters.slowRecoveries++
      this.diagnostics?.log('slow', { stage: 'recovered', noProgressMs: Math.round(now - this.progressAt) })
      this.slowLevel = 0
      this.nextWarning = STALL_THRESHOLDS_MS[0]
    }
    this.progressAt = now
    if (!this.waitingDrain && this.flightLimit < MAX_IN_FLIGHT_FRAMES) this.flightLimit++
    this.scheduleWhenWritable()
  }

  drain(): void {
    if (this.disposed || this.ws.readyState !== WebSocket.OPEN) return this.dispose()
    if (this.waitingDrain || !this.queue.length || (!this.pipeline && this.flights.size)) return
    if (this.socket.writableNeedDrain) return this.scheduleWhenWritable()
    if (!this.fits(this.queue[0].data.byteLength)) return
    const counters = this.metrics()
    counters.queueWaitMsMax = Math.max(counters.queueWaitMsMax, performance.now() - this.queue[0].since)
    let sent = 0, bytes = 0
    this.writing = true
    this.socket.cork()
    try {
      while (sent < this.queue.length && sent < MAX_FRAMES_PER_TURN && !this.disposed) {
        const { data, kind } = this.queue[sent]
        const size = data.byteLength
        if (this.socket.writableNeedDrain || !this.fits(size) || (sent && bytes + size > MAX_BYTES_PER_TURN)) break
        const ticket = { kind, bytes: size, started: performance.now() }
        this.lastWriteStarted = ticket.started
        this.flights.add(ticket)
        this.inFlightBytes += size
        this.inFlight[kind]++
        this.submittedThisTurn++
        this.queued[kind]--
        this.queuedBytes -= size
        counters.inFlightFramesMax = Math.max(counters.inFlightFramesMax, this.flights.size)
        counters.inFlightBytesMax = Math.max(counters.inFlightBytesMax, this.inFlightBytes)
        try {
          this.ws.send(data, error => this.onSend(ticket, error))
        } catch (error) {
          this.onSend(ticket, error instanceof Error ? error : new Error('Send failed'))
          break
        }
        counters.submittedByType[kind]++
        counters.submittedBytesByType[kind] += size
        sent++
        bytes += size
      }
    } finally {
      this.socket.uncork()
      this.writing = false
      this.submittedThisTurn = 0
    }
    counters.framesSubmitted += sent
    counters.bytesSubmitted += bytes
    counters.writeBatches++
    if (sent > 1) counters.multiFrameBatches++
    if (this.disposed) return
    this.queue.splice(0, sent)
    this.scheduleWhenWritable()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.waitingDrain) {
      this.socket.off('drain', this.onDrain)
      this.waitingDrain = false
    }
    this.scheduler.remove(this)
    this.scheduler.unwatch(this)
    this.submittedThisTurn = 0
    this.queue.length = 0
    this.queuedBytes = 0
    Object.assign(this.queued, frameCounts())
  }
}
