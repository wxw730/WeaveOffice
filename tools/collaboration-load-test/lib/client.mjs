import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'

export const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)))

export async function until(predicate, timeoutMs, signal, label) {
  const end = performance.now() + timeoutMs
  while (!predicate()) {
    if (signal?.aborted) throw new Error('用户已停止测试。')
    if (performance.now() >= end) throw new Error(`${label}超时。`)
    await sleep(Math.min(25, Math.max(1, end - performance.now())))
  }
}

function byteLength(value) {
  if (typeof value === 'string') return Buffer.byteLength(value)
  if (Array.isArray(value)) return value.reduce((sum, entry) => sum + byteLength(entry), 0)
  return value?.byteLength ?? 0
}

export function createClient(config, identity, { onFailure = () => {}, signal, observer = false } = {}) {
  const document = new Y.Doc()
  const traffic = { sentPayloadBytes: 0, receivedPayloadBytes: 0, sentMessages: 0, receivedMessages: 0 }
  const pendingCheckpoints = new Map()
  let destroyed = false, fault = null, persistenceStatus = null
  const fail = message => {
    if (destroyed) return
    fault ||= new Error(message)
    // Also stop reconnects initiated by the provider's local watchdog, whose
    // null close event does not consult shouldReconnect().
    provider.shouldConnect = false
    for (const pending of pendingCheckpoints.values()) pending.finish(false)
    pendingCheckpoints.clear()
    onFailure(fault)
  }
  class CookieWebSocket extends WebSocket {
    constructor(address, protocols) {
      super(address, protocols, { headers: { cookie: identity.cookie, origin: config.origin }, perMessageDeflate: true,
        maxPayload: 128 * 1024 * 1024, followRedirects: false, handshakeTimeout: config.connectTimeoutMs })
      this.on('message', data => { traffic.receivedPayloadBytes += byteLength(data); traffic.receivedMessages++ })
    }
    send(data, ...args) {
      traffic.sentPayloadBytes += byteLength(data)
      traffic.sentMessages++
      return super.send(data, ...args)
    }
  }
  const provider = new WebsocketProvider(config.websocketUrl, `sheet:${config.collaborationKey}`, document, {
    connect: false, disableBc: true, WebSocketPolyfill: CookieWebSocket, shouldReconnect: () => false,
    params: { roomKey: config.collaborationKey.toLowerCase(), generation: String(identity.generation), role: identity.role },
  })
  provider.messageHandlers[4] = (_encoder, decoder) => {
    persistenceStatus = decoding.readVarString(decoder)
    if (persistenceStatus !== 'healthy') fail('服务端报告持久化暂停，停止测试；不自动重试恢复。')
  }
  provider.messageHandlers[5] = (_encoder, decoder) => {
    const id = decoding.readVarString(decoder), ticket = decoding.readVarString(decoder), error = decoding.readVarString(decoder)
    const pending = pendingCheckpoints.get(id)
    if (pending) { pendingCheckpoints.delete(id); pending.finish(Boolean(ticket) && !error) }
  }
  provider.on('connection-error', () => fail('WebSocket 连接错误；检查代理、Cookie、权限和网络。'))
  provider.on('connection-close', event => {
    if (destroyed) return
    const code = Number.isInteger(event?.code) ? event.code : 0
    fail(`WebSocket 已断开（${code}）；不自动重连或补发离线编辑。`)
  })
  provider.awareness.setLocalState(observer ? null : {
    user: { id: identity.userId, name: identity.userName.slice(0, 40), color: '#2563EB' }, selectedSheetId: null, selections: [],
  })
  const abort = () => fail('用户已停止测试。')
  signal?.addEventListener('abort', abort, { once: true })
  const started = performance.now()
  provider.connect()
  return {
    document, provider, traffic,
    get fault() { return fault },
    get persistenceStatus() { return persistenceStatus },
    get connected() { return !destroyed && !fault && provider.wsconnected && provider.synced && provider.ws?.readyState === WebSocket.OPEN },
    get bufferedBytes() { return provider.ws?.bufferedAmount ?? 0 },
    async ready() {
      await until(() => { if (fault) throw fault; return provider.synced && persistenceStatus === 'healthy' }, config.connectTimeoutMs, signal, 'WebSocket 初始同步')
      return performance.now() - started
    },
    presence(sheetId, row, column) {
      provider.awareness.setLocalState({ ...provider.awareness.getLocalState(), selectedSheetId: sheetId,
        selections: [{ startRow: row, endRow: row, startColumn: column, endColumn: column }] })
    },
    async checkpoint() {
      if (!this.connected) throw new Error('连接已不可用，不能请求保存确认。')
      const id = randomUUID(), before = performance.now()
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 5)
      encoding.writeVarString(encoder, id)
      const ok = await new Promise(resolve => {
        const timer = setTimeout(() => { pendingCheckpoints.delete(id); resolve(false) }, 20000)
        pendingCheckpoints.set(id, { finish(value) { clearTimeout(timer); resolve(value) } })
        try { provider.ws.send(encoding.toUint8Array(encoder)) } catch { pendingCheckpoints.get(id)?.finish(false); pendingCheckpoints.delete(id) }
      })
      return { ok, milliseconds: performance.now() - before,
        meaning: '阶段结束后请求现有保存确认；只有服务端启用持久化时才代表此前增量已保存，不是逐笔 SQL 延迟。' }
    },
    close() {
      if (destroyed) return
      destroyed = true
      signal?.removeEventListener('abort', abort)
      for (const pending of pendingCheckpoints.values()) pending.finish(false)
      pendingCheckpoints.clear()
      provider.destroy()
      provider.awareness.destroy()
      document.destroy()
    },
  }
}
