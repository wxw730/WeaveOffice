import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import * as decoding from 'lib0/decoding'
import { WebSocket } from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { publishOnlyLocalAwareness } from '../../web/src/lib/local-awareness.js'
import { BroadcastRoom } from '../src/broadcast-room.js'
import { BroadcastScheduler, BroadcastWriter, emptyBroadcastWindow } from '../src/broadcast-writer.js'
import { createCollaborationServer } from '../src/main.js'
import { SocketDiagnostics } from '../src/socket-diagnostics.js'

async function until(predicate: () => boolean, description: string) {
  const deadline = performance.now() + 5000
  while (!predicate()) {
    assert.ok(performance.now() < deadline, description)
    await delay(5)
  }
}

function transport() {
  const batches: Uint8Array[][] = []
  let closed = 0, corked = false
  const socket = {
    cork() { assert.ok(!corked); batches.push([]); corked = true },
    uncork() { corked = false },
  } as unknown as Socket
  const ws = {
    readyState: WebSocket.OPEN, bufferedAmount: 0,
    send(data: Uint8Array, done: () => void) {
      assert.ok(corked)
      batches.at(-1)!.push(data)
      done()
    },
    close(code: number) { closed = code },
    terminate() { closed = -1 },
  } as unknown as WebSocket
  return { ws, socket, batches, closed: () => closed, corked: () => corked }
}

await test('distinct clients share a frame while repeated claims, heartbeats and same-clock departures survive', async () => {
  const room = new BroadcastRoom('sheet:presence', new BroadcastScheduler(), 'test')
  const peer = transport()
  const source = [new Y.Doc(), new Y.Doc()]
  const [a, b] = source.map(doc => new Awareness(doc))
  const receiverDoc = new Y.Doc(), receiver = new Awareness(receiverDoc)
  const send = (state: Awareness) => applyAwarenessUpdate(room.awareness,
    encodeAwarenessUpdate(state, [state.clientID]), peer.ws)
  try {
    room.join(peer.ws, peer.socket)
    room.conns.set(peer.ws, new Set())
    a.setLocalState({ editingCell: 'first' })
    b.setLocalState({ user: 'b' })
    send(a); send(b)
    a.setLocalStateField('editingCell', null); send(a)
    a.setLocalStateField('editingCell', 'second'); send(a)
    b.setLocalState(b.getLocalState()); send(b)
    removeAwarenessStates(room.awareness, [b.clientID], null)
    await until(() => peer.batches.flat().length >= 4, 'missing transitions')
    const frames = peer.batches.flat()
    assert.equal(frames.length, 4)
    const values = []
    for (const [index, frame] of frames.entries()) {
      const decoder = decoding.createDecoder(frame)
      assert.equal(decoding.readVarUint(decoder), 1)
      applyAwarenessUpdate(receiver, decoding.readVarUint8Array(decoder), null)
      if (!index) assert.equal(receiver.states.get(b.clientID)?.user, 'b')
      if (index === 2) assert.equal(receiver.meta.get(b.clientID)?.clock, b.meta.get(b.clientID)?.clock)
      values.push(receiver.states.get(a.clientID)?.editingCell)
    }
    assert.deepEqual(values, ['first', null, 'second', 'second'])
    assert.ok(!receiver.states.has(b.clientID))
    assert.ok(peer.batches.some(batch => batch.length > 1))
    assert.ok(!peer.corked())
    a.setLocalStateField('editingCell', 'cancelled'); send(a)
    room.leave(peer.ws)
    await delay(40)
    assert.equal(peer.batches.flat().length, 4)
  } finally {
    room.destroy()
    receiverDoc.destroy()
    source.forEach(doc => doc.destroy())
  }
})

await test('busy connections yield fairly, overload isolates one peer and disposal cancels pending frames', async () => {
  const scheduler = new BroadcastScheduler(), metrics = emptyBroadcastWindow()
  const [busy, other, slow, revoked] = Array.from({ length: 4 }, transport)
  const writers = [busy, other, slow, revoked].map(peer =>
    new BroadcastWriter(scheduler, peer.ws, peer.socket, () => metrics))
  try {
    const order: number[] = []
    for (const [index, peer] of [busy, other].entries()) {
      const cork = peer.socket.cork.bind(peer.socket)
      peer.socket.cork = () => { order.push(index); cork() }
    }
    for (let i = 0; i < 100; i++) writers[0].enqueue(Uint8Array.of(i))
    writers[1].enqueue(Uint8Array.of(1))
    for (let i = 0; i < 2050; i++) writers[2].enqueue(Uint8Array.of(2))
    writers[3].enqueue(Uint8Array.of(3))
    writers[3].dispose()
    await until(() => busy.batches.flat().length === 100, 'queued frames did not drain')
    assert.deepEqual(order.slice(0, 2), [0, 1])
    assert.deepEqual(busy.batches.flat().map(frame => frame[0]), Array.from({ length: 100 }, (_, i) => i))
    assert.equal(other.batches.flat().length, 1)
    assert.equal(slow.closed(), 1013)
    assert.equal(metrics.slowDisconnects, 1)
    assert.equal(revoked.batches.length, 0)
    assert.equal(metrics.framesSubmitted, 101)
  } finally { writers.forEach(writer => writer.dispose()) }
})

function stalledPeer() {
  const callbacks: Array<(error?: Error) => void> = []
  const sent: number[] = []
  const socket = Object.assign(new EventEmitter(), {
    writableLength: 0, writableNeedDrain: false, cork() {}, uncork() {},
  })
  const ws = Object.assign(new EventEmitter(), {
    readyState: Number(WebSocket.OPEN), bufferedAmount: 0, requestedCode: 0,
    send(data: Uint8Array, done: (error?: Error) => void) {
      callbacks.push(done)
      sent.push(data[0])
      if (sent.length === 32) socket.writableNeedDrain = true
    },
    close(code: number) { this.requestedCode = code; this.readyState = WebSocket.CLOSING },
    terminate() { this.readyState = WebSocket.CLOSED },
  })
  const metrics = emptyBroadcastWindow()
  const createWriter = (scheduler: BroadcastScheduler) => {
    const connection = ws as unknown as WebSocket, transport = socket as unknown as Socket
    const diagnostics = new SocketDiagnostics(connection, transport, 'sheet:pressure', 'test', 'room')
    return new BroadcastWriter(scheduler, connection, transport, () => metrics, diagnostics)
  }
  return { callbacks, sent, ws, socket, metrics, createWriter }
}

await test('blocked sockets wait for callbacks and drain independently, then resume in FIFO order', async () => {
  for (const drainFirst of [false, true]) {
    const scheduler = new BroadcastScheduler()
    const slow = stalledPeer(), fast = transport()
    const writer = slow.createWriter(scheduler)
    const other = new BroadcastWriter(scheduler, fast.ws, fast.socket, () => emptyBroadcastWindow())
    try {
      for (let i = 0; i < 160; i++) writer.enqueue(Uint8Array.of(i))
      await until(() => slow.sent.length >= 32, 'first batch')
      assert.equal(slow.socket.listenerCount('drain'), 1)
      writer.enqueue(Uint8Array.of(160))
      other.enqueue(Uint8Array.of(42))
      await until(() => fast.batches.flat().length === 1, 'healthy writer starved')
      assert.equal(slow.sent.length, 32)
      const drain = () => {
        slow.socket.writableNeedDrain = false
        slow.socket.emit('drain')
      }
      const complete = () => slow.callbacks.splice(0).forEach(done => done())
      if (drainFirst) drain()
      else complete()
      await delay(15)
      assert.equal(slow.sent.length, 32)
      if (drainFirst) complete()
      else drain()
      await until(() => {
        assert.ok(slow.callbacks.length <= 32)
        complete()
        return slow.sent.length === 161
      }, 'writer did not resume')
      assert.deepEqual(slow.sent, Array.from({ length: 161 }, (_, i) => i))
      assert.equal(slow.metrics.pressureRecoveries, 1)
      assert.equal(slow.socket.listenerCount('drain'), 0)
      slow.socket.writableNeedDrain = true
      writer.enqueue(Uint8Array.of(162))
      assert.equal(slow.socket.listenerCount('drain'), 1)
      writer.dispose()
      assert.equal(slow.socket.listenerCount('drain'), 0)
      drain()
      await delay(15)
      assert.equal(slow.sent.length, 161)
    } finally { writer.dispose(); other.dispose() }
  }
})

await test('only matching probes can recover a delayed heartbeat, once per episode', t => {
  const records: Array<Record<string, unknown>> = []
  t.mock.method(console, 'info', (line: string) => records.push(JSON.parse(line)))
  const pings: Buffer[] = []
  const ws = Object.assign(new EventEmitter(), {
    bufferedAmount: 0,
    ping(data: Buffer, mask: boolean, done: () => void) {
      assert.equal(mask, false)
      assert.ok(data.length <= 125)
      pings.push(data)
      done()
    },
  })
  const diag = new SocketDiagnostics(ws as unknown as WebSocket, {} as Socket, 'sheet:heartbeat')
  const tick = () => diag.heartbeatTick(() => assert.fail('unexpected write failure'))
  assert.ok(tick())
  assert.ok(pings[0].toString().startsWith('wo1:' + diag.connectionId + ':1:'))
  diag.pong(pings[0])
  assert.ok(tick())
  assert.equal(records.length, 0)
  diag.pong(pings[0]) // expired
  diag.message() // one-way application traffic must not mask a missing Pong
  assert.ok(tick())
  assert.equal(records[0].consecutiveMisses, 1)
  diag.pong(pings[1]) // late original
  diag.pong(pings[1]) // duplicate
  diag.pong(pings[2])
  assert.equal(records[1].recoveredSequence, 2)
  assert.equal(records[1].consecutiveMisses, 0)
  assert.equal(records.length, 2)
  assert.ok(tick())
  assert.ok(tick())
  diag.pong(pings[4]) // retry alone
  assert.equal(records[3].recoveredSequence, 5)
  assert.ok(tick())
  diag.pong(Buffer.from('untrusted'))
  assert.ok(tick())
  assert.equal(tick(), false)
  assert.equal(pings.length, 7)
  diag.serverClosing('heartbeat_timeout', 4008)
  diag.pong(pings[5]) // after close intent, diagnostic only
  ws.emit('close', 4008)
  assert.deepEqual(records.map(item => item.event), ['heartbeat_delayed', 'heartbeat_recovered',
    'heartbeat_delayed', 'heartbeat_recovered', 'heartbeat_delayed', 'heartbeat_timeout', 'closed']
    .map(name => 'collaboration_socket_' + name))
  assert.equal(records[5].consecutiveMisses, 2)
  assert.equal(records[5].heartbeatRecoveries, 2)
  assert.equal(typeof records[5].pingWriteMs, 'number')
  assert.equal(records[6].lastPongSequence, 6)
  assert.equal(records[6].serverCloseCode, 4008)
  assert.ok(!JSON.stringify(records).includes('untrusted'))
})

await test('queue thresholds and requested vs observed close codes share one anonymous connection ID', async t => {
  const records: Array<Record<string, unknown>> = []
  t.mock.method(console, 'info', (line: string) => records.push(JSON.parse(line)))
  const peer = stalledPeer(), writer = peer.createWriter(new BroadcastScheduler())
  try {
    for (let i = 0; i < 64; i++) writer.enqueue(Uint8Array.of(1))
    await until(() => peer.sent.length === 32, 'initial send')
    for (let i = 64; i < 2050; i++) writer.enqueue(Uint8Array.of(1))
    assert.equal(peer.ws.requestedCode, 1013)
    peer.ws.emit('close', 1006, Buffer.from('untrusted reason'))
    assert.deepEqual(records.filter(r => r.stage === 'high').map(r => r.threshold), [128, 512, 1024, 1536, 2048])
    assert.ok(records.every(r => r.connectionId && r.connectionId === peer.metrics.queuePeakConnectionId))
    const close = records.at(-1)!
    assert.equal(close.event, 'collaboration_socket_closed')
    assert.equal(close.serverCloseCode, 1013)
    assert.equal(close.closeCode, 1006)
    assert.equal(close.closeReason, 'queue_full')
    assert.equal(close.initiatedBy, 'server')
    assert.equal((close.atServerClose as { queuedFrames: number }).queuedFrames, 2016)
    assert.equal((close.atServerClose as { inFlightFrames: number }).inFlightFrames, 32)
    assert.ok(!JSON.stringify(records).includes('untrusted reason'))
    peer.callbacks.splice(0).forEach(done => done())
    await delay(15)
    assert.equal(peer.sent.length, 32)
  } finally { writer.dispose() }
})

await test('real clients observe claim, value, release and re-claim in order without echoes; abrupt exit clears presence', async () => {
  const server = createCollaborationServer({ host: '127.0.0.1', port: 0 })
  const { port } = await server.listen()
  const providers: WebsocketProvider[] = []
  const create = () => {
    const provider = new WebsocketProvider('ws://127.0.0.1:' + port + '/collaboration', 'sheet:batch', new Y.Doc(), {
      disableBc: true, connect: false, WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    })
    publishOnlyLocalAwareness(provider)
    provider.messageHandlers[4] = () => {}
    providers.push(provider)
    provider.awareness.setLocalState({ user: 'same-account' })
    provider.connect()
    return provider
  }
  try {
    const a = create(), b = create()
    const id = a.awareness.clientID
    await until(() => providers.every(p => p.synced && p.awareness.states.size === 2), 'initial sync')
    const events: string[] = []
    const values = b.doc.getMap('data')
    values.observe(() => events.push('value'))
    b.awareness.on('change', () => events.push(b.awareness.states.get(id)?.editingCell ?? 'free'))
    let echoes = 0
    const ws = b.ws!, send = ws.send.bind(ws)
    ws.send = data => { if (data instanceof Uint8Array && data[0] === 1) echoes++; send(data) }
    a.awareness.setLocalStateField('editingCell', 'one')
    a.doc.getMap('data').set('key', 42)
    a.awareness.setLocalStateField('editingCell', null)
    a.awareness.setLocalStateField('editingCell', 'two')
    await until(() => events.length >= 4, 'claim and release ordering')
    assert.deepEqual(events, ['one', 'value', 'free', 'two'])
    assert.equal(values.get('key'), 42)
    assert.equal(echoes, 0)
    const fresh = create()
    await until(() => fresh.synced && fresh.awareness.states.get(id)?.editingCell === 'two', 'new join')
    assert.equal(fresh.doc.getMap('data').get('key'), 42)
    a.shouldConnect = false
    ;(a.ws as unknown as WebSocket).terminate()
    await until(() => !b.awareness.states.has(id) && !fresh.awareness.states.has(id), 'stale lock after exit')
    assert.equal(echoes, 0)
  } finally {
    for (const p of providers) { p.destroy(); p.doc.destroy() }
    await server.close()
  }
})
