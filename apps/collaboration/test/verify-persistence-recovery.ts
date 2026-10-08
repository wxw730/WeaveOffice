import assert from 'node:assert/strict'
import { WSSharedDoc, docs } from '@y/websocket-server/utils'
import { WebsocketProvider } from 'y-websocket'
import WebSocket from 'ws'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as Y from 'yjs'
import { createCollaborationRoomPersistence, type CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { COLLABORATION_PERSISTENCE_MESSAGE_TYPE, createCollaborationRoomName, type CollaborationPersistenceStatus } from '@weaveoffice/shared'
import { createCollaborationServer } from '../src/main.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!condition()) {
    assert.ok(Date.now() < deadline, label)
    await delay(10)
  }
}

async function verifyOrderedQueue(): Promise<void> {
  const durable = new Y.Doc()
  const room = 'sheet:ordered-recovery'
  const document = new WSSharedDoc(room)
  let failing = true
  let attempts = 0
  const attempted: Uint8Array[] = []
  const statuses: string[] = []
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save(_id, update) {
      attempts++
      attempted.push(update)
      await delay(5)
      if (failing) throw new Error('Injected SQL failure')
      Y.applyUpdate(durable, update)
    },
    async compact() {}, async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, {
    compactAfterUpdates: 0, onStatusChange(_room, _document, status) { statuses.push(status) },
  })
  try {
    await rooms.prepare(room, document)
    const text = document.getText('text')
    text.insert(0, 'A'); text.insert(1, 'B'); text.insert(2, 'C')
    await until(() => rooms.getStatus(room) === 'paused', 'Room did not pause')
    await delay(60)
    assert.equal(attempts, 1, 'No implicit retries or later-increment bypass')
    await rooms.recover(room, document)
    assert.equal(attempts, 2, 'Exactly one retry attempt while still failing')
    assert.deepEqual(attempted[0], attempted[1], 'Failed increment must be retained')
    failing = false
    const firstRecovery = rooms.recover(room, document)
    const secondRecovery = rooms.recover(room, document)
    assert.equal(firstRecovery, secondRecovery, 'Concurrent recovery must be coalesced')
    await firstRecovery
    assert.equal(attempts, 3, 'Retained queued increments are saved together on successful recovery')
    assert.equal(durable.getText('text').toString(), 'ABC')
    assert.equal(rooms.getStatus(room), 'healthy')
    assert.equal(rooms.getHealth().status, 'healthy', 'History must not keep health degraded')
    assert.equal(rooms.getHealth().failureCount, 2)
    assert.deepEqual(statuses, ['paused', 'recovering', 'paused', 'recovering', 'healthy'])
  } finally {
    await rooms.close()
    document.destroy(); durable.destroy()
  }
}

async function verifyNetworkSuspension(): Promise<void> {
  const stored = new Map<string, Y.Doc>()
  let failing = false
  let allowAuth = true
  let attempts = 0
  let compactions = 0
  const clients: Array<{ doc: Y.Doc; provider: WebsocketProvider; status: CollaborationPersistenceStatus }> = []
  const persistence: CollaborationPersistence = {
    async load(id) { return stored.has(id) ? Y.encodeStateAsUpdate(stored.get(id)!) : null },
    async save(id, update) {
      attempts++
      await delay(10)
      if (failing && id === 'network-recovery') throw new Error('Injected SQL failure')
      const document = stored.get(id) ?? new Y.Doc()
      stored.set(id, document); Y.applyUpdate(document, update)
    },
    async compact() { compactions++ }, async replace() { return 2 }, async close() {},
  }
  const server = createCollaborationServer({
    host: '127.0.0.1', port: 0, compactAfterUpdates: 0, idleRoomTimeoutMs: 60_000,
    persistence, internalToken: 'test-only-token', authorize: () => allowAuth,
  })
  try {
    const address = await server.listen()
    const join = async (id = 'network-recovery') => {
      const doc = new Y.Doc()
      const provider = new WebsocketProvider(`ws://127.0.0.1:${address.port}/collaboration`, createCollaborationRoomName(id), doc, {
        WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket, disableBc: true,
      })
      const client = { doc, provider, status: 'healthy' as CollaborationPersistenceStatus }
      provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE] = (_encoder, decoder) => {
        client.status = decoding.readVarString(decoder) as CollaborationPersistenceStatus
      }
      clients.push(client)
      await until(() => provider.synced, 'New client failed to sync')
      return client
    }
    const recover = (client: typeof clients[number]) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, COLLABORATION_PERSISTENCE_MESSAGE_TYPE)
      encoding.writeVarString(encoder, 'recover')
      client.provider.ws!.send(encoding.toUint8Array(encoder))
    }
    const a = await join(), b = await join()
    a.doc.getMap('data').set('safe', 'durable')
    await until(() => stored.get('network-recovery')?.getMap('data').get('safe') === 'durable', 'Initial update not durable')
    failing = true
    a.doc.getMap('data').set('unsafe', 'retained')
    await until(() => a.status === 'paused' && b.status === 'paused', 'Failure not broadcast to all clients')
    assert.ok(a.provider.wsconnected && b.provider.wsconnected, 'Save failure must keep sockets connected')
    const callsAtFailure = attempts
    b.doc.getMap('data').set('blocked', 'must not reach server')
    await delay(100)
    assert.equal(attempts, callsAtFailure, 'Suspended room must block new wire updates and automatic retries')
    assert.equal(docs.get('sheet:network-recovery')!.getMap('data').has('blocked'), false)
    const newcomer = await join()
    await until(() => newcomer.status === 'paused', 'Newcomer missing suspension notice')
    assert.equal(newcomer.doc.getMap('data').get('unsafe'), 'retained')
    const isolated = await join('healthy-isolated')
    isolated.doc.getMap('data').set('isolated', 'works')
    await until(() => stored.get('healthy-isolated')?.getMap('data').has('isolated') === true, 'Healthy room was affected')
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/ready`)).status, 200)
    const response = await fetch(`http://127.0.0.1:${address.port}/internal/documents/network-recovery/restore`, {
      method: 'POST', headers: { authorization: 'Bearer test-only-token', 'content-type': 'application/vnd.weaveoffice.yjs-update' },
      body: new Uint8Array([0, 0]),
    })
    assert.equal(response.status, 409, 'Restore must not disconnect a suspended room')
    assert.ok(a.provider.wsconnected && b.provider.wsconnected)
    allowAuth = false
    const callsBeforeDenied = attempts
    recover(newcomer)
    await delay(80)
    assert.equal(attempts, callsBeforeDenied, 'Manual recovery must reauthorize')
    allowAuth = true; failing = false
    recover(a); recover(b)
    await until(() => a.status === 'healthy' && newcomer.status === 'healthy', 'Manual recovery failed')
    assert.equal(stored.get('network-recovery')!.getMap('data').get('unsafe'), 'retained')
    assert.equal(stored.get('network-recovery')!.getMap('data').has('blocked'), false)
    assert.equal(attempts, callsBeforeDenied + 1, 'Concurrent requests must not duplicate the drain')
    // Frontends recreate their Y.Doc on success, so a rejected local clock
    // cannot poison subsequent edits. Verify the fresh-client round trip.
    const recovered = await join()
    recovered.doc.getMap('data').set('after-recovery', 'works')
    await until(() => b.doc.getMap('data').has('after-recovery'), 'Edits failed after recovery')
    await until(() => stored.get('network-recovery')!.getMap('data').has('after-recovery'), 'Recovered edit not durable')
    failing = true
    recovered.doc.getMap('data').set('discarded-on-exit', 'unsaved')
    await until(() => recovered.status === 'paused', 'Second failure did not pause')
    const callsAtExit = attempts, compactionsAtExit = compactions
    for (const client of clients.filter(c => c.provider.roomname === 'sheet:network-recovery')) {
      client.provider.destroy(); client.doc.destroy()
    }
    await until(() => !docs.has('sheet:network-recovery'), 'Empty failed room was not promptly released')
    assert.equal(attempts, callsAtExit)
    assert.equal(compactions, compactionsAtExit, 'Discarding a failed room must not compact unsaved content')
    failing = false
    const reopened = await join()
    assert.equal(reopened.doc.getMap('data').has('discarded-on-exit'), false)
    assert.equal(reopened.doc.getMap('data').get('safe'), 'durable')
    assert.equal(reopened.doc.getMap('data').get('unsafe'), 'retained')
  } finally {
    for (const client of clients) { client.provider.destroy(); client.doc.destroy() }
    await server.close()
    for (const document of stored.values()) document.destroy()
  }
}

async function verifyCompactionWarningAndCooldown(): Promise<void> {
  const durable = new Y.Doc()
  const document = new WSSharedDoc('sheet:compaction-warning')
  let uploads = 0
  let failing = true
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save(_id, update) { Y.applyUpdate(durable, update) },
    async compact() { uploads++; if (failing) throw new Error('Injected S3 failure') },
    async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 1 })
  try {
    await rooms.prepare(document.name, document)
    document.getText('text').insert(0, 'A')
    await until(() => rooms.getHealth().status === 'warning', 'Compaction failure not reported as warning')
    assert.equal(rooms.getStatus(document.name), 'healthy')
    document.getText('text').insert(1, 'B')
    await until(() => durable.getText('text').toString() === 'AB', 'S3 failure blocked SQL increments')
    assert.equal(uploads, 1, 'Do not retry compaction on every keystroke')
    const actualNow = Date.now
    try {
      Date.now = () => actualNow() + 60_001
      failing = false
      document.getText('text').insert(2, 'C')
      await until(() => rooms.getHealth().compactionCount === 1, 'Normal trigger after cooldown did not compact')
    } finally { Date.now = actualNow }
    assert.equal(rooms.getHealth().status, 'healthy')
    failing = true
    document.getText('text').insert(3, 'D')
    await until(() => rooms.getHealth().status === 'warning', 'Second compaction should warn')
    assert.equal(await rooms.release(document.name, document), true, 'Durable empty room must release despite S3 failure')
    assert.equal(durable.getText('text').toString(), 'ABCD')
    assert.equal(rooms.getHealth().status, 'healthy')
    assert.equal(uploads, 3, 'Release within cooldown must not immediately retry upload')
  } finally { await rooms.close(); document.destroy(); durable.destroy() }
}

async function verifyReleaseWaitsForIssuedSave(): Promise<void> {
  const room = 'sheet:release-in-flight'
  const document = new WSSharedDoc(room)
  let failing = true
  let attempts = 0
  let finishSave: (() => void) | undefined
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save() {
      attempts++
      if (failing) throw new Error('Injected SQL failure')
      await new Promise<void>(resolve => { finishSave = resolve })
    },
    async compact() { throw new Error('Must not compact a discarded room') },
    async replace() { return 1 }, async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0 })
  try {
    await rooms.prepare(room, document)
    document.getText('text').insert(0, 'A')
    document.getText('text').insert(1, 'B')
    await until(() => rooms.getStatus(room) === 'paused', 'Room did not pause')
    failing = false
    const recovery = rooms.recover(room, document)
    await until(() => !!finishSave, 'Recovery did not issue the retained save')
    let released = false
    const release = rooms.release(room, document).then(value => { released = value })
    await delay(30)
    assert.equal(released, false, 'Recreation must wait for an already-issued DB operation')
    finishSave!()
    await Promise.all([recovery, release])
    assert.equal(released, true)
    assert.equal(attempts, 2, 'Later retained increments must be discarded once everyone leaves')
    assert.equal(rooms.getHealth().pausedRooms, 0)
    await assert.rejects(rooms.recover(room, document), /no longer active/)
  } finally { await rooms.close(); document.destroy() }
}

await verifyOrderedQueue()
await verifyNetworkSuspension()
await verifyCompactionWarningAndCooldown()
await verifyReleaseWaitsForIssuedSave()
console.log('Persistence recovery passed: FIFO retention, no automatic retry, coalesced authenticated recovery, room write gates, retained sockets, new joins, isolated rooms, safe empty-room release and cold reload.')
