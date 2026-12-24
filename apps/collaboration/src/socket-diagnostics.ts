import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import { hostname } from 'node:os'
import type { WebSocket } from 'ws'
import { parseCollaborationRoomName } from '@weaveoffice/shared'
import { tcpSampler } from './tcp-diagnostics.js'

type ServerReason = 'queue_full' | 'send_error' | 'heartbeat_timeout' | 'ping_error'
  | 'access_changed' | 'version_restored' | 'shutdown'

const diagnostics = new WeakMap<WebSocket, SocketDiagnostics>()

interface Probe {
  sequence: number
  payload: Buffer
  sent: number
  writeMs: number | null
  rttMs: number | null
}

export function recordServerClose(ws: WebSocket, reason: ServerReason, code: number | null): void {
  diagnostics.get(ws)?.serverClosing(reason, code)
}

// Store only server-defined labels. Client close text, headers and document data are untrusted.
export class SocketDiagnostics {
  readonly connectionId = randomUUID()
  private readonly started = performance.now()
  private lastMessage?: number
  private lastSend?: number
  private lastPong?: number
  private lastPongSequence?: number
  private probes: Probe[] = []
  private missed = 0
  private recoveries = 0
  private pingSent = 0
  private pongReceived = 0
  private socketError = false
  private lastTcpSample?: object
  private sampling = false
  private intent?: { reason: ServerReason; code: number | null; at: number; snapshot: object }
  private readonly documentId: string | null
  queueSnapshot?: () => object

  constructor(
    private readonly ws: WebSocket,
    private readonly socket: Socket,
    roomName: string,
    private readonly instanceId = hostname(),
    private readonly broadcastRoomId: string | null = null,
  ) {
    this.documentId = parseCollaborationRoomName(roomName)
    diagnostics.set(ws, this)
    ws.on('error', () => { this.socketError = true })
    ws.once('close', (code) => {
      const intent = this.intent
      this.log('closed', {
        initiatedBy: intent ? 'server' : code === 1006 || this.socketError ? 'unknown' : 'peer',
        closeReason: intent?.reason ?? (this.socketError ? 'socket_error' : code === 1006 ? 'abnormal' : 'peer_close'),
        serverCloseCode: intent?.code ?? null,
        closeCode: code,
        closeDelayMs: intent ? Math.round(performance.now() - intent.at) : null,
        atServerClose: intent?.snapshot ?? null,
      })
      diagnostics.delete(ws)
      this.queueSnapshot = undefined
    })
  }

  message(): void { this.lastMessage = performance.now() }
  sent(): void { this.lastSend = performance.now() }

  // One normal probe and at most one retry. Both may still be in transit.
  heartbeatTick(onError: () => void): boolean {
    if (this.probes.some(probe => probe.rttMs !== null)) this.probes = []
    if (this.probes.length) {
      this.missed++
      if (this.missed >= 2) return false
      this.log('heartbeat_delayed')
    }
    const sequence = ++this.pingSent
    const payload = Buffer.from(`wo1:${this.connectionId}:${sequence}:${Date.now()}`)
    const probe: Probe = { sequence, payload, sent: performance.now(), writeMs: null, rttMs: null }
    this.probes.push(probe)
    this.ws.ping(payload, false, error => {
      if (!this.probes.includes(probe)) return
      if (error) onError()
      else probe.writeMs = Math.round(performance.now() - probe.sent)
    })
    return true
  }

  pong(data: Buffer): void {
    const probe = this.probes.find(item => item.payload.equals(data))
    if (!probe || probe.rttMs !== null) return
    this.lastPong = performance.now()
    this.lastPongSequence = probe.sequence
    this.pongReceived++
    probe.rttMs = Math.round(this.lastPong - probe.sent)
    if (this.missed && !this.intent) {
      this.missed = 0
      this.recoveries++
      this.log('heartbeat_recovered', {
        recoveredSequence: probe.sequence, recoveredRttMs: probe.rttMs,
        recoveryElapsedMs: Math.round(this.lastPong - this.probes[0].sent),
      })
    }
  }

  serverClosing(reason: ServerReason, code: number | null): void {
    if (this.intent) return
    this.intent = { reason, code, at: performance.now(), snapshot: this.snapshot() }
    if (reason === 'heartbeat_timeout') this.log('heartbeat_timeout', { serverCloseCode: code })
  }

  private snapshot() {
    const now = performance.now()
    const latest = this.probes.at(-1)
    const age = (t?: number) => t === undefined ? null : Math.round(now - t)
    return {
      connectionDurationMs: age(this.started),
      ...this.queueSnapshot?.(),
      wsBufferedAmount: this.ws.bufferedAmount,
      // ws 8.x includes socket.writableLength in bufferedAmount.
      wsSenderBufferedBytes: Math.max(0, this.ws.bufferedAmount - this.socket.writableLength),
      socketWritableCorked: this.socket.writableCorked,
      socketBytesWritten: this.socket.bytesWritten,
      socketBytesRead: this.socket.bytesRead,
      lastTcpSample: this.lastTcpSample,
      socketWritableLength: this.socket.writableLength,
      socketWritableNeedDrain: this.socket.writableNeedDrain,
      lastSendCompletedAgoMs: age(this.lastSend),
      lastMessageReceivedAgoMs: age(this.lastMessage),
      lastPingAgoMs: age(latest?.sent), lastPongAgoMs: age(this.lastPong),
      pingSent: this.pingSent, pongReceived: this.pongReceived,
      pingWritten: latest ? latest.writeMs !== null : null, pingWriteMs: latest?.writeMs ?? null,
      pingRttMs: latest?.rttMs ?? null, lastPongSequence: this.lastPongSequence ?? null,
      consecutiveMisses: this.missed, heartbeatRecoveries: this.recoveries,
      probes: this.probes.map(({ sequence, sent, writeMs, rttMs }) => ({
        sequence, ageMs: age(sent), writeMs, rttMs,
      })),
      socketError: this.socketError,
    }
  }

  private emit(kind: string, detail: object): void {
    try {
      console.info(JSON.stringify({
        event: 'collaboration_socket_' + kind, timestamp: new Date().toISOString(),
        instanceId: this.instanceId, pid: process.pid, documentId: this.documentId,
        broadcastRoomId: this.broadcastRoomId, connectionId: this.connectionId,
        ...detail,
      }))
    } catch { /* Diagnostic output must not interrupt socket cleanup. */ }
  }

  log(kind: 'backpressure' | 'slow' | 'heartbeat_delayed' | 'heartbeat_recovered' | 'heartbeat_timeout' | 'closed',
    detail: { stage?: string; [key: string]: unknown } = {}): void {
    try {
      this.emit(kind, { ...this.snapshot(), ...detail })
      const sample = (kind === 'slow' && detail.stage !== 'recovered') ||
        kind === 'heartbeat_delayed' || detail.stage === 'disconnect'
      if (!sample || this.sampling || !this.socket.localPort) return
      this.sampling = true
      const requestedAt = new Date().toISOString()
      tcpSampler.request(this.socket, sample => {
        this.sampling = false
        const result = { requestedAt, sampledAt: new Date().toISOString(), trigger: detail.stage ?? kind, ...sample }
        this.lastTcpSample = result
        this.emit('tcp', result)
      })
    } catch { this.sampling = false }
  }
}
