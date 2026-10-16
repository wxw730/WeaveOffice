import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { WSSharedDoc } from '@y/websocket-server/utils'
import { createMySqlAuthenticationService, SESSION_COOKIE_NAME, hashSessionToken } from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createS3ObjectStorage, readOptionalObjectStorageConfig } from '@weaveoffice/object-storage'
import { createCollaborationShardRing, createCollaborationRoomPersistence, parseCollaborationShards, readCollaborationShards, type CollaborationPersistence, type CollaborationShard } from '@weaveoffice/collaboration-core'
import { createCollaborationRoomName, getCollaborationRoomKey } from '@weaveoffice/shared'
import { createCollaborationAccessRefresher, createCollaborationDocumentRestorer, createCollaborationExportSnapshotLoader } from '../../api/src/collaboration-admin-client.js'
import { createCollaborationPersistenceController } from '../../web/src/lib/collaboration-persistence-controller.js'
import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(condition: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const end = Date.now() + 20_000
  while (!await condition()) { assert.ok(Date.now() < end, label); await delay(20) }
}
async function port(): Promise<number> {
  const server = createServer()
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const value = server.address(); assert.ok(value && typeof value !== 'string')
  await new Promise<void>(resolve => server.close(() => resolve()))
  return value.port
}
async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
  try { await exited } finally { clearTimeout(timer) }
}

// Validate rejection paths as well as deterministic/case-normalized ownership.
const nodes: CollaborationShard[] = [0, 1].map(i => ({ id: `collaboration-${i}`, url: `http://collaboration-${i}:1234` }))
const fixtureRing = createCollaborationShardRing(nodes)
for (let index = 0; index < 100; index++) assert.equal(fixtureRing.owner(`Doc-${index}`).id, fixtureRing.owner(`doc-${index}`).id)
for (const invalid of [null, [], [nodes[0], nodes[0]], [{ id: 'wrong', url: 'http://localhost:1234' }],
  [{ id: 'collaboration-0', url: 'http://user:password@localhost:1234' }], [{ id: 'collaboration-0', url: 'http://localhost:1234/path' }]]) {
  assert.throws(() => parseCollaborationShards(invalid))
}
assert.deepEqual(readCollaborationShards({}), [])
assert.throws(() => readCollaborationShards({ COLLABORATION_SHARDS_FILE: 'not-read', COLLABORATION_SHARDS: '[]' }))
assert.throws(() => parseCollaborationShards([{ id: 'collaboration-1', url: 'http://localhost:1234' }]))
assert.throws(() => parseCollaborationShards([{ id: 'collaboration-0', url: 'http://invalid;host:1234' }]))
assert.equal(createCollaborationShardRing([...nodes].reverse()).configurationId, fixtureRing.configurationId)

// A maintenance stop must drain accepted SQL increments but not spend one
// additional S3 compaction per room. Single-instance final compaction is kept.
for (const compactOnClose of [true, false]) {
  const doc = new WSSharedDoc('sheet:shutdown-drain')
  const persisted = new Y.Doc()
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  let started = false, completed = false, compactions = 0
  const persistence: CollaborationPersistence = {
    async load() { return null },
    async save(_id, update) { started = true; await blocked; Y.applyUpdate(persisted, update) },
    async compact() { compactions++ },
    async replace() { return 2 },
    async close() {},
  }
  const rooms = createCollaborationRoomPersistence(persistence, { compactAfterUpdates: 0, compactOnClose })
  try {
    await rooms.prepare(doc.name, doc)
    doc.getText('text').insert(0, 'accepted-before-stop')
    await until(() => started, 'Shutdown fixture did not issue its SQL write')
    const closing = rooms.close().then(() => { completed = true })
    await delay(20)
    assert.equal(completed, false, 'Shutdown must not abandon an accepted in-flight SQL update')
    release(); await closing
    assert.equal(persisted.getText('text').toString(), 'accepted-before-stop')
    assert.equal(compactions, compactOnClose ? 1 : 0)
  } finally { release(); await rooms.close(); doc.destroy(); persisted.destroy() }
}
console.log('Fixed-shard configuration and shutdown SQL drain / optional final compaction passed.')

const nginx = process.env.WEAVE_TEST_NGINX_BIN
if (!nginx) throw new Error('Set WEAVE_TEST_NGINX_BIN to an Nginx OSS executable; this test must verify the actual proxy, not a simulated router.')
const work = await mkdtemp(join(tmpdir(), 'ceb-fixed-shards-'))
const shardPorts = await Promise.all([port(), port(), port()])
const publicPort = await port(), internalPort = await port()
const apiPort = await port(), conversionPort = await port(), webPort = await port()
const token = `shards-test-${randomUUID()}`
const allShards = shardPorts.map((value, index) => ({ id: `collaboration-${index}`, url: `http://127.0.0.1:${value}` }))
const children = new Map<number, ChildProcess>()
const output: string[] = []
const browserServices: ChildProcess[] = []
let proxy: ChildProcess | undefined
let shards = allShards.slice(0, 2)
let ring = createCollaborationShardRing(shards)
const database = createMySqlDatabase(readDatabaseConfig())
const authentication = createMySqlAuthenticationService(database)
const documents = createMySqlDocumentService(database)
const storageConfig = readOptionalObjectStorageConfig(); assert.ok(storageConfig)
const storage = createS3ObjectStorage(storageConfig)
const userIds: string[] = []
interface TestClient {
  doc: Y.Doc
  provider: WebsocketProvider
  controller: ReturnType<typeof createCollaborationPersistenceController>
  closeCode: number
}
const clients: TestClient[] = []
const baseUrl = `http://127.0.0.1:${internalPort}`
const exportSnapshot = createCollaborationExportSnapshotLoader({ baseUrl, token })
const restorer = createCollaborationDocumentRestorer({ baseUrl, token })

function collect(child: ChildProcess): ChildProcess {
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk: Buffer) => { output.push(String(chunk)); if (output.length > 100) output.shift() })
  return child
}
async function startShard(index: number): Promise<void> {
  const child = collect(spawn(process.execPath, ['--env-file=.env', '--import', 'tsx', 'apps/collaboration/src/main.ts'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(shardPorts[index]), COLLABORATION_SHARDS_FILE: '',
      COLLABORATION_SHARDS: JSON.stringify(shards), COLLABORATION_INSTANCE_ID: `collaboration-${index}`,
      COLLABORATION_INTERNAL_TOKEN: token, COLLABORATION_COMPACT_AFTER_UPDATES: '5' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }))
  children.set(index, child)
  await until(async () => {
    assert.equal(child.exitCode, null, 'Shard process exited during startup')
    try {
      const response = await fetch(`${allShards[index]!.url}/health`)
      const health = await response.json() as { routing: { configurationId: string; instanceId: string } }
      return health.routing.configurationId === ring.configurationId && health.routing.instanceId === `collaboration-${index}`
    } catch { return false }
  }, 'Shard startup failed')
}
async function startProxy(): Promise<void> {
  const main = await readFile('deploy/container/nginx.conf', 'utf8')
  const config = main.replace('include /etc/nginx/mime.types;', 'types { text/html html; }')
    .replace('include /etc/nginx/collaboration-upstreams.conf;', `include ${join(work, 'upstreams.conf')};`)
    .replaceAll('/tmp/', `${work}/`).replace('listen 8080;', `listen 127.0.0.1:${publicPort};`)
    .replace('listen 8081;', `listen 127.0.0.1:${internalPort};`).replace('server api:3000;', `server 127.0.0.1:${apiPort};`)
    .replace('root /usr/share/nginx/html;', `root ${work};`).replace('worker_processes auto;', 'worker_processes 2;')
  await writeFile(join(work, 'nginx.conf'), config)
  await writeFile(join(work, 'upstreams.conf'), `upstream weaveoffice_collaboration { hash $arg_roomKey consistent; ${shards.map(shard => `server ${new URL(shard.url).host} max_fails=0;`).join(' ')} }`)
  proxy = collect(spawn(nginx!, ['-e', join(work, 'startup-error.log'), '-p', `${work}/`, '-c', join(work, 'nginx.conf'), '-g', 'daemon off;'], { stdio: ['ignore', 'pipe', 'pipe'] }))
  await until(async () => { assert.equal(proxy!.exitCode, null, 'Nginx exited during startup'); try { return (await fetch(`http://127.0.0.1:${publicPort}/healthz`)).ok } catch { return false } }, 'Nginx startup failed')
}
function connect(documentId: string, session: string, generation = 1, role = 'owner'): TestClient {
  class CookieSocket extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) { super(address, protocols, { headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } }) }
  }
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(`ws://127.0.0.1:${publicPort}/collaboration`, createCollaborationRoomName(documentId), doc, {
    disableBc: true, WebSocketPolyfill: CookieSocket as unknown as typeof globalThis.WebSocket,
    params: { roomKey: getCollaborationRoomKey(documentId), generation: String(generation), role },
  })
  const controller = createCollaborationPersistenceController(provider)
  const client = { doc, provider, controller, closeCode: 0 }
  provider.on('connection-close', (event: { code: number } | null) => {
    if (!event) return // provider.disconnect() emits a second synthetic null close.
    client.closeCode = event.code
    if (event.code === 4403 || event.code === 4409) provider.disconnect()
  })
  clients.push(client)
  return client
}
function disconnectAll() {
  for (const client of clients.splice(0)) { client.controller.dispose(); client.provider.destroy(); client.doc.destroy() }
}
async function rejectedSocket(url: string, session: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } })
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('Rejected upgrade timed out')) }, 5000)
    socket.once('unexpected-response', (_request, response) => { clearTimeout(timer); response.resume(); socket.terminate(); resolve(response.statusCode!) })
    socket.once('open', () => { clearTimeout(timer); socket.terminate(); reject(new Error('Unexpectedly admitted invalid route')) })
    socket.on('error', () => {})
  })
}

try {
  const suffix = randomUUID().slice(0, 8)
  const owner = await authentication.register({ userId: `shard-owner-${suffix}`, userName: 'Shard owner', password: 'test-shards-only-password' })
  const peer = await authentication.register({ userId: `shard-peer-${suffix}`, userName: 'Shard peer', password: 'test-shards-only-password' })
  userIds.push(owner.user.userId, peer.user.userId)
  const selected = new Map<string, Awaited<ReturnType<typeof documents.create>>>()
  while (selected.size < 2) {
    const doc = await documents.create(owner.user.userId, { title: 'Fixed shard fixture', type: selected.size ? 'document' : 'spreadsheet' })
    selected.set(ring.owner(doc.collaborationKey).id, doc)
  }
  const a = selected.get('collaboration-0')!, b = selected.get('collaboration-1')!
  for (const doc of [a, b]) await documents.addMember(owner.user.userId, doc.id, peer.user.userId, 'editor')
  await Promise.all([startShard(0), startShard(1)])
  await startProxy()
  const ownerA = connect(a.collaborationKey, owner.token), peerA = connect(a.collaborationKey, peer.token, 1, 'editor')
  const ownerB = connect(b.collaborationKey, owner.token), peerB = connect(b.collaborationKey, peer.token, 1, 'editor')
  await until(() => clients.every(client => client.provider.synced), 'Room clients did not sync')
  ownerA.doc.getMap('data').set('a', 'room-a'); peerA.doc.getMap('data').set('peer-a', 'edit-a')
  ownerB.doc.getMap('data').set('b', 'room-b'); peerB.doc.getMap('data').set('peer-b', 'edit-b')
  await until(() => ownerA.doc.getMap('data').has('peer-a') && peerA.doc.getMap('data').has('a') && ownerB.doc.getMap('data').has('peer-b') && peerB.doc.getMap('data').has('b'), 'Live peers did not converge')
  assert.equal(ownerA.doc.getMap('data').has('b'), false)
  ownerA.provider.awareness.setLocalStateField('fixture', 'presence-a')
  ownerB.provider.awareness.setLocalStateField('fixture', 'presence-b')
  await until(() => [...peerA.provider.awareness.getStates().values()].some(state => state.fixture === 'presence-a') &&
    [...peerB.provider.awareness.getStates().values()].some(state => state.fixture === 'presence-b'), 'Awareness did not reach same-room peers')
  assert.equal([...peerB.provider.awareness.getStates().values()].some(state => state.fixture === 'presence-a'), false)
  for (let index = 0; index < 2; index++) {
    const health = await (await fetch(`${allShards[index]!.url}/health`)).json() as { activeRooms: number }
    assert.equal(health.activeRooms, 1, 'Actual Nginx hash must agree with backend ring admission')
  }
  const docAPath = `/collaboration/${encodeURIComponent(createCollaborationRoomName(a.collaborationKey))}`
  assert.equal(await rejectedSocket(`ws://127.0.0.1:${publicPort}${docAPath}`, owner.token), 400)
  assert.equal(await rejectedSocket(`ws://127.0.0.1:${publicPort}${docAPath}?roomKey=${b.collaborationKey}`, owner.token), 400)
  assert.equal(await rejectedSocket(`ws://127.0.0.1:${publicPort}${docAPath}?roomKey=${a.collaborationKey}&roomKey=${a.collaborationKey}`, owner.token), 400)
  assert.equal(await rejectedSocket(`ws://127.0.0.1:${publicPort}${docAPath}?roomKey=%${a.collaborationKey.charCodeAt(0).toString(16)}${a.collaborationKey.slice(1)}`, owner.token), 400)
  assert.equal(await rejectedSocket(`ws://127.0.0.1:${publicPort}${docAPath}?roomKey=${a.collaborationKey.toUpperCase()}`, owner.token), 400)
  assert.equal(await rejectedSocket(`ws://127.0.0.1:${shardPorts[1]}${docAPath}?roomKey=${a.collaborationKey}`, owner.token), 409)
  assert.equal((await fetch(`http://127.0.0.1:${publicPort}/internal/exports/${randomUUID()}?roomKey=${a.collaborationKey}`)).status, 404)
  for (const [doc, client] of [[a, ownerA], [b, ownerB]] as const) {
    const ticket = await client.controller.prepareExport()
    const query = new URLSearchParams({ roomKey: doc.collaborationKey, documentId: doc.collaborationKey, userId: owner.user.userId, generation: '1' })
    const wrongShard = doc === a ? allShards[1]! : allShards[0]!
    assert.equal((await fetch(`${wrongShard.url}/internal/exports/${ticket}?${query}`, { headers: { authorization: `Bearer ${token}` } })).status, 409)
    const frozen = new Y.Doc()
    try { Y.applyUpdate(frozen, await exportSnapshot(doc.collaborationKey, ticket, owner.user.userId, 1)); assert.equal(frozen.getMap('data').size, 2) } finally { frozen.destroy() }
    await assert.rejects(exportSnapshot(doc.collaborationKey, ticket, owner.user.userId, 1), /失效/)
  }
  console.log('Two independent processes + actual Nginx: room routing, live peers, isolation, wrong/missing/duplicate keys, internal port isolation and one-use export tickets passed.')

  const refresher = createCollaborationAccessRefresher({ baseUrl, token, shards })
  // Dozens of independent keys verify the real Nginx ring against the server's
  // admission guard, without creating extra rooms or touching other documents.
  for (let index = 0; index < 64; index++) await refresher.refresh({ documentId: randomUUID() })
  await documents.updateMemberRole(owner.user.userId, a.id, peer.user.userId, 'viewer')
  await refresher.refresh({ documentId: a.collaborationKey, userIds: [peer.user.userId] })
  await until(() => peerA.closeCode === 4403, 'Target document role change did not invalidate old connection')
  assert.ok(peerB.provider.wsconnected && ownerA.provider.wsconnected && ownerB.provider.wsconnected)
  const viewerA = connect(a.collaborationKey, peer.token, 1, 'viewer')
  await until(() => viewerA.provider.synced, 'Viewer failed to rejoin')
  await authentication.logout(peer.token)
  await refresher.refresh({ sessionTokenHash: hashSessionToken(peer.token) })
  await until(() => viewerA.closeCode === 4403 && peerB.closeCode === 4403, 'Session invalidation must visit every shard')
  assert.ok(ownerA.provider.wsconnected && ownerB.provider.wsconnected)

  const staleTicket = await ownerA.controller.prepareExport()
  ownerA.provider.disconnect()
  await stop(children.get(0)); children.delete(0)
  const unavailable = await rejectedSocket(`ws://127.0.0.1:${publicPort}${docAPath}?roomKey=${a.collaborationKey}`, owner.token)
  assert.equal(unavailable, 502, 'Unavailable shard must fail instead of creating another live room')
  await assert.rejects(refresher.refresh({ sessionTokenHash: hashSessionToken(peer.token) }), /one or more shards/)
  ownerB.doc.getMap('data').set('while-a-down', true)
  await ownerB.controller.prepareExport()
  await startShard(0)
  const rejoinedA = connect(a.collaborationKey, owner.token)
  await until(() => rejoinedA.provider.synced, 'Restarted shard failed to recover')
  assert.equal(rejoinedA.doc.getMap('data').get('peer-a'), 'edit-a')
  await assert.rejects(exportSnapshot(a.collaborationKey, staleTicket, owner.user.userId, 1), /失效/)
  await exportSnapshot(a.collaborationKey, await rejoinedA.controller.prepareExport(), owner.user.userId, 1)
  const replacement = new Y.Doc()
  replacement.getMap('data').set('restored', true)
  assert.equal(await restorer.restore(a.collaborationKey, Y.encodeStateAsUpdate(replacement)), 2)
  replacement.destroy()
  await until(() => rejoinedA.closeCode === 4409, 'Restore did not close the live owner shard')
  assert.ok(ownerB.provider.wsconnected)
  const restoredA = connect(a.collaborationKey, owner.token, 2)
  await until(() => restoredA.provider.synced, 'Restored generation failed to sync')
  assert.deepEqual(restoredA.doc.getMap('data').toJSON(), { restored: true })
  await restoredA.controller.prepareExport()
  console.log('Role refresh, session fanout/partial failure, dead-shard isolation, same-shard restart, stale ticket rejection and live version restore passed.')

  // Controlled expansion: create a document whose owner changes to the new
  // shard, save it, stop all old connections/processes, then change the ring.
  const expanded = createCollaborationShardRing(allShards)
  let moving = await documents.create(owner.user.userId, { title: 'Expansion fixture', type: 'spreadsheet' })
  while (expanded.owner(moving.collaborationKey).id !== 'collaboration-2') moving = await documents.create(owner.user.userId, { title: 'Expansion fixture', type: 'spreadsheet' })
  const before = connect(moving.collaborationKey, owner.token)
  await until(() => before.provider.synced, 'Expansion fixture did not sync')
  before.doc.getMap('data').set('maintenance', 'saved-before-expand')
  await before.controller.prepareExport()
  disconnectAll(); await stop(proxy); proxy = undefined
  await Promise.all([...children.values()].map(stop)); children.clear()
  shards = allShards; ring = expanded
  await Promise.all([startShard(0), startShard(1), startShard(2)])
  await startProxy()
  const after = connect(moving.collaborationKey, owner.token)
  await until(() => after.provider.synced, 'Expansion fixture failed to reload on new shard')
  assert.equal(after.doc.getMap('data').get('maintenance'), 'saved-before-expand')
  await exportSnapshot(moving.collaborationKey, await after.controller.prepareExport(), owner.user.userId, 1)
  console.log('Maintenance-window expansion 2 -> 3 passed: migrated ownership, saved SQL/snapshot recovery and export through the new ring.')

  if (process.env.WEAVE_TEST_SHARDS_BROWSER === 'true') {
    const env = { ...process.env, WEAVE_AUTH_E2E: 'true', COLLABORATION_INTERNAL_TOKEN: token,
      COLLABORATION_SHARDS_FILE: '', COLLABORATION_SHARDS: JSON.stringify(shards),
      API_HOST: '127.0.0.1', API_PORT: String(apiPort), COLLABORATION_INTERNAL_URL: baseUrl,
      CONVERSION_HOST: '127.0.0.1', CONVERSION_PORT: String(conversionPort),
      CONVERSION_INTERNAL_URL: `http://127.0.0.1:${conversionPort}`, CONVERSION_API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
      CONVERSION_INTERNAL_TOKEN: token, VITE_API_PROXY_TARGET: `http://127.0.0.1:${publicPort}`,
      VITE_COLLABORATION_PROXY_TARGET: `ws://127.0.0.1:${publicPort}`, VITE_ENABLE_E2E_DRIVER: 'true' }
    for (const args of [
      ['--env-file=.env', '--import', 'tsx', 'apps/conversion/src/main.ts'],
      ['--env-file=.env', '--import', 'tsx', 'apps/api/src/main.ts'],
      ['node_modules/vite/bin/vite.js', '--config', 'apps/web/vite.config.ts', '--host', '127.0.0.1', '--port', String(webPort), '--mode', 'auth-e2e'],
    ]) browserServices.push(collect(spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })))
    for (const url of [`http://127.0.0.1:${apiPort}/ready`, `http://127.0.0.1:${conversionPort}/ready`, `http://127.0.0.1:${webPort}`]) {
      await until(async () => { try { return (await fetch(url)).ok } catch { return false } }, 'Real browser stack did not start')
    }
    // Reuse all existing detail cases, with the real three-shard Nginx stack
    // instead of the usual single-instance Playwright webServer configuration.
    const root = process.cwd()
    const config = join(work, 'playwright.shards.config.ts')
    await writeFile(config, `import config from ${JSON.stringify(join(root, 'playwright.detail-regression.config.ts'))}\nexport default { ...config, testDir: ${JSON.stringify(join(root, 'e2e'))}, webServer: [], outputDir: ${JSON.stringify(join(root, 'test-results/fixed-shards'))}, use: { ...config.use, baseURL: 'http://127.0.0.1:${webPort}' } }\n`)
    const browser = collect(spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', config], { env, stdio: ['ignore', 'pipe', 'pipe'] }))
    browserServices.push(browser)
    const [code] = await once(browser, 'exit')
    assert.equal(code, 0, `Multi-shard browser regression failed:\n${output.slice(-20).join('')}`)
    console.log('All five real detail browser cases passed through the expanded three-shard Nginx ring: spreadsheet/Word editing, images, peers, S3 import/export, viewer protections and version save/restore.')
  }
} catch (error) {
  console.error(output.slice(-12).join('').slice(-6000))
  throw error
} finally {
  disconnectAll()
  await Promise.all(browserServices.map(stop))
  await stop(proxy)
  await Promise.all([...children.values()].map(stop))
  try {
    const keys = userIds.length ? await database.queryRows<{ object_key: string }>(
      `select s.object_key from yjs_document_snapshots s join documents d on d.id = s.document_id where d.owner_id = ?`, [userIds[0]!]) : []
    await Promise.all(keys.map(key => storage.deleteObject(key.object_key)))
    await cleanupDatabaseTestUsers(database, userIds)
  } finally { await storage.close(); await database.close() }
}
