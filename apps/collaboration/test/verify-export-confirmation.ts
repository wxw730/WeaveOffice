import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import { WSSharedDoc } from '@y/websocket-server/utils'
import { createCollaborationRoomPersistence, type CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { createCollaborationRoomName } from '@weaveoffice/shared'
import { createCollaborationServer } from '../src/main.js'
import { createCollaborationPersistenceController } from '../../web/src/lib/collaboration-persistence-controller.js'
import { createCollaborationExportSnapshotLoader } from '../../api/src/collaboration-admin-client.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(predicate: () => boolean) {
  const end = Date.now() + 5000
  while (!predicate()) { assert.ok(Date.now() < end, 'Condition timed out'); await delay(5) }
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }

// Snapshot freezes at the requested queue position; later updates cannot extend it.
const document = new WSSharedDoc('sheet:export-barrier')
const gate = deferred(), secondGate = deferred()
let saves = 0
const persistence: CollaborationPersistence = {
  async load() { return null },
  async save() { if (++saves === 1) await gate.promise; else await secondGate.promise },
  async compact() { throw new Error('Injected snapshot failure') }, async replace() { return 2 }, async close() {},
}
const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 1 })
try {
  await rooms.prepare('sheet:export-barrier', document)
  const text = document.getText('text')
  text.insert(0, 'A')
  const captured = rooms.captureExport('sheet:export-barrier', document)
  let confirmed = false
  void captured.saved.then(() => { confirmed = true })
  await until(() => saves === 1)
  text.insert(1, 'B')
  await delay(25)
  assert.equal(confirmed, false)
  gate.resolve()
  await captured.saved
  const frozen = new Y.Doc()
  Y.applyUpdate(frozen, captured.snapshot)
  assert.equal(frozen.getText('text').toString(), 'A')
  assert.equal(confirmed, true, 'Do not wait for later typing or compaction')
  secondGate.resolve()
  await until(() => saves === 2)
  text.delete(0, 1)
  await rooms.captureExport('sheet:export-barrier', document).saved
  assert.equal(saves, 3, 'Delete-only updates must participate in the barrier')
  frozen.destroy()
} finally { gate.resolve(); secondGate.resolve(); await rooms.close(); document.destroy() }

let failing = false, permitted = true
const durable = new Y.Doc()
const networkPersistence: CollaborationPersistence = {
  async load() { return null },
  async save(_id, update) { await delay(30); if (failing) throw new Error('Injected SQL error'); Y.applyUpdate(durable, update) },
  async compact() {}, async replace() { return 2 }, async close() {},
}
const server = createCollaborationServer({ host: '127.0.0.1', port: 0, persistence: networkPersistence,
  compactAfterUpdates: 0, internalToken: 'export-test-token',
  authorize: () => permitted ? { canWrite: true, role: 'owner', userId: 'export-owner', collaborationGeneration: 1 } : false,
})
const address = await server.listen()
const clientDoc = new Y.Doc()
const provider = new WebsocketProvider(`ws://127.0.0.1:${address.port}/collaboration`, createCollaborationRoomName('export-network'), clientDoc, { disableBc: true, params: { generation: '1', role: 'owner' }, WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket })
const controller = createCollaborationPersistenceController(provider)
const load = createCollaborationExportSnapshotLoader({ baseUrl: `http://127.0.0.1:${address.port}`, token: 'export-test-token' })
try {
  await until(() => provider.synced)
  clientDoc.getText('content').insert(0, 'latest-before-export')
  const ticket = await controller.prepareExport()
  assert.equal(durable.getText('content').toString(), 'latest-before-export')
  await assert.rejects(load('export-network', ticket, 'another-user', 1), /失效/u)
  await assert.rejects(load('export-network', ticket, 'export-owner', 2), /失效/u)
  const exported = new Y.Doc()
  Y.applyUpdate(exported, await load('export-network', ticket, 'export-owner', 1))
  assert.equal(exported.getText('content').toString(), 'latest-before-export')
  await assert.rejects(load('export-network', ticket, 'export-owner', 1), /失效/u)
  exported.destroy()
  clientDoc.getText('content').delete(0, 6)
  const deleteTicket = await controller.prepareExport()
  const deleted = new Y.Doc()
  Y.applyUpdate(deleted, await load('export-network', deleteTicket, 'export-owner', 1))
  assert.equal(deleted.getText('content').toString(), '-before-export')
  deleted.destroy()
  permitted = false
  await assert.rejects(controller.prepareExport(), /权限|保存/u)
  permitted = true
  failing = true
  clientDoc.getText('content').insert(0, 'not-durable')
  await assert.rejects(controller.prepareExport(), /保存/u)
  provider.disconnect()
  await assert.rejects(controller.prepareExport(), /同步|连接/u)
  assert.ok(randomUUID())
  console.log('Export confirmation regression passed: ordered save, frozen snapshot, delete-only, failed save/compaction, identity, generation, one-use ticket, revoke, disconnect.')
} finally {
  controller.dispose(); provider.destroy(); clientDoc.destroy()
  await server.close(); durable.destroy()
}
