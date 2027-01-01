// Repository-only integration harness. Not part of the offline tool or its dependencies.
// Run: node --env-file=.env --import tsx scripts/verify-standalone-collaboration-load.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as Y from 'yjs'
import { createMySqlAuthenticationService, createMySqlHostLoginService } from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createS3ObjectStorage, readOptionalObjectStorageConfig } from '@weaveoffice/object-storage'
import { createMySqlCollaborationPersistence, createObjectStorageCollaborationSnapshotStore } from '@weaveoffice/collaboration-core'
import { createSpreadsheetImporter, encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures } from '@weaveoffice/spreadsheet-export'
import { createApiServer } from '../apps/api/src/routes/index.ts'
import { createCollaborationServer } from '../apps/collaboration/src/main.ts'
import { createSessionDocumentAuthorizer } from '../apps/collaboration/src/session-document-authorizer.ts'
import { cleanupDatabaseTestUsers } from './test-database-fixtures.ts'

const directory = await mkdtemp(path.join(os.tmpdir(), 'weaveoffice-load-real-'))
const toolDirectory = fileURLToPath(new URL('../tools/collaboration-load-test/', import.meta.url))
const database = createMySqlDatabase(readDatabaseConfig())
const fullFlow = process.env.LOAD_TEST_FULL_FLOW === '1'
const storageConfig = readOptionalObjectStorageConfig()
assert.ok(storageConfig, 'Object storage must be configured for this local integration test')
const storage = createS3ObjectStorage(storageConfig)
const realStore = createObjectStorageCollaborationSnapshotStore(storage)
const keys = new Set(), users = [], peers = new Set()
const store = { ...realStore, async close() {}, async save(input, options) { const result = await realStore.save(input, options); keys.add(result.objectKey); return result } }
const authentication = createMySqlAuthenticationService(database)
const documents = createMySqlDocumentService(database, store)
let collaboration, api, proxy
try {
  const suffix = randomUUID().slice(0, 8)
  for (let index = 0; index < 4; index++) {
    const userId = `load_${suffix}_${index}`
    const grant = await authentication.register({ userId, userName: 'Load integration fixture', password: 'local-fixture-only-password' })
    users.push(userId)
    await authentication.logout(grant.token)
  }
  const initial = encodeInitialWorkbookUpdate({ id: randomUUID(), name: 'Load integration', sheetOrder: ['sheet-1'], styles: {},
    sheets: { 'sheet-1': { id: 'sheet-1', name: '工作表1', rowCount: 600, columnCount: 26, cellData: {} } } })
  const document = await documents.create(users[0], { title: `load-test-${suffix}`, type: 'spreadsheet' }, initial)
  for (const userId of users.slice(1)) await documents.addMember(users[0], document.id, userId, 'editor')
  const persistence = createMySqlCollaborationPersistence(database, { closeDatabaseOnClose: false, snapshots: store })
  collaboration = createCollaborationServer({ host: '127.0.0.1', port: 0, persistence,
    authorize: createSessionDocumentAuthorizer(authentication), compactAfterUpdates: 5, idleRoomTimeoutMs: 50 })
  const wsAddress = await collaboration.listen()
  api = createApiServer({ authentication, hostLogin: createMySqlHostLoginService(database), authenticationMode: 'host', documents, secureCookies: false,
    spreadsheetImporter: createSpreadsheetImporter() })
  // Reserve an ephemeral local port for the real API. The offline CLI sees
  // only the same-origin proxy, not these independent internal service ports.
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening')
  const apiPort = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  await api.listen({ host: '127.0.0.1', port: apiPort })
  proxy = http.createServer((request, response) => {
    const upstream = http.request({ hostname: '127.0.0.1', port: apiPort, method: request.method, path: request.url, headers: request.headers }, incoming => {
      response.writeHead(incoming.statusCode, incoming.headers); incoming.pipe(response)
    })
    upstream.on('error', () => { response.statusCode = 502; response.end() })
    request.pipe(upstream)
  })
  proxy.on('connection', socket => { peers.add(socket); socket.on('close', () => peers.delete(socket)) })
  proxy.on('upgrade', (request, socket, head) => {
    const upstream = net.connect(wsAddress.port, '127.0.0.1', () => {
      upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${Object.entries(request.headers).map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n`)
      if (head.length) upstream.write(head)
      socket.pipe(upstream); upstream.pipe(socket)
    })
    upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy())
    socket.on('close', () => upstream.destroy())
  })
  proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening')
  const configFile = path.join(directory, 'config.json')
  await writeFile(path.join(directory, 'users.txt'), users.join('\n'))
  const publicOrigin = `http://127.0.0.1:${proxy.address().port}`
  await writeFile(configFile, JSON.stringify(fullFlow ? { baseUrl: publicOrigin, documents: 6, clients: 4,
    sheetName: '工作表1', range: 'A2:Z501', usersFile: 'users.txt', durationSeconds: 2, warmupSeconds: 0,
    intervalMs: 1000, editHoldMs: 100, setupConcurrency: 2, connectionSpacingMs: 10, resultsDirectory: 'results' }
    : { documentUrl: `${publicOrigin}/collaborative-sheet/${document.collaborationKey}`,
    sheetName: '工作表1', range: 'A2:Z501', usersFile: 'users.txt', stages: [2, 4], durationSeconds: 2, warmupSeconds: 1,
    intervalMs: 500, ackTimeoutMs: 10000, setupConcurrency: 2, connectionSpacingMs: 10,
    healthUrls: [`http://127.0.0.1:${wsAddress.port}/health`], resultsDirectory: 'results' }))
  const runCli = async run => {
    const child = spawn(process.env.LOAD_TEST_NODE || process.execPath, [fullFlow ? 'full-flow.mjs' : 'cli.mjs', `--config=${configFile}`,
      ...(run ? ['--run', fullFlow ? `--confirm-origin=${publicOrigin}` : `--confirm-document=${document.collaborationKey}`] : ['--check'])], { cwd: toolDirectory, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', data => { output += data.toString() })
    child.stderr.on('data', data => { output += data.toString() })
    const timer = setTimeout(() => child.kill('SIGTERM'), 60000)
    const [code] = await once(child, 'exit'); clearTimeout(timer)
    if (!fullFlow) assert.equal(code, 0, output)
    const match = fullFlow ? /全流程报告：([^\r\n]+report\.json)/u.exec(output) : /结果：([^\r\n]+report\.json)/u.exec(output)
    assert.ok(match, output)
    return JSON.parse(await readFile(match[1], 'utf8'))
  }
  if (!fullFlow) {
    const checked = await runCli(false)
    assert.equal(checked.mode, 'check-only')
    assert.equal(checked.preflight.probeWrites, 0)
    assert.equal(checked.logoutFailures, 0)
  }
  const before = await persistence.load(document.collaborationKey)
  const beforeDoc = new Y.Doc(); Y.applyUpdate(beforeDoc, before)
  assert.equal(beforeDoc.getMap('sheets').get('sheet-1').get('cells').size, 0)
  beforeDoc.destroy()
  const report = await runCli(true)
  const targets = fullFlow ? report.jobs : [document]
  if (fullFlow) {
    assert.equal(report.allDocumentsCompleted, true, JSON.stringify(report))
    assert.equal(report.allFinalStatesConsistent, true)
    assert.equal(report.allSentUpdatesObservedWithinTimeout, true)
    assert.equal(report.allSaveCheckpointsOk, true)
    assert.equal(report.setupLogoutFailures, 0)
    assert.equal(targets.length, 6)
    assert.equal(new Set(targets.map(target => target.pid)).size, 6)
    assert.ok(targets.every(target => target.documentId !== document.id))
    for (const target of targets) {
      const members = await documents.listMembers(users[0], target.documentId)
      assert.equal(members.length, users.length)
      assert.ok(members.every(member => member.role === (member.userId === users[0] ? 'owner' : 'editor')))
      const detail = JSON.parse(await readFile(target.reportFile, 'utf8'))
      assert.equal(detail.logoutFailures, 0)
    }
  } else {
    assert.equal(report.logoutFailures, 0)
    assert.equal(report.stages.length, 2)
  }
  for (const stage of fullFlow ? report.jobs.map(job => job.result) : report.stages) {
    if (fullFlow) { assert.equal(stage.finalStateConsistent, true); assert.equal(stage.counts.sent, stage.counts.observed); continue }
    assert.equal(stage.allClientsConsistent, true)
    assert.equal(stage.freshClientConsistent, true)
    assert.equal(stage.saveCheckpoint.ok, true)
    assert.equal(stage.measurement.counts.sent, stage.measurement.counts.observed)
    assert.ok(stage.serverHealth.samples > 0)
  }
  const sessions = await database.queryRows(`select count(*) as count from sessions where user_id in (${users.map(() => '?').join(',')})`, users)
  assert.equal(Number(sessions[0].count), 0)
  const expectedCells = new Map()
  for (const target of targets) {
    const current = decodeCollaborativeWorkbookUpdateWithFeatures(await persistence.load(target.collaborationKey)).workbook
    expectedCells.set(target.collaborationKey, Object.values(current.sheets)[0].cellData)
  }
  // Stop the real room process and recover through a brand-new persistence
  // adapter, proving this harness also exercises MySQL/S3 rather than memory.
  await collaboration.close(); collaboration = null
  const cold = createMySqlCollaborationPersistence(database, { closeDatabaseOnClose: false, snapshots: store })
  for (const target of targets) {
    const restored = await cold.load(target.collaborationKey)
    assert.ok(restored)
    const workbook = decodeCollaborativeWorkbookUpdateWithFeatures(restored).workbook
    const rows = Object.values(workbook.sheets)[0].cellData
    assert.deepEqual(rows, expectedCells.get(target.collaborationKey))
    assert.ok(Object.values(rows).flatMap(Object.values).length > 0)
    assert.ok(Object.values(rows).flatMap(Object.values).every(cell => typeof cell.v === 'number'))
  }
  if (fullFlow) {
    const untouched = new Y.Doc(); Y.applyUpdate(untouched, await cold.load(document.collaborationKey))
    assert.equal(untouched.getMap('sheets').get('sheet-1').get('cells').size, 0)
    untouched.destroy()
  }
  await cold.close()
  console.log(JSON.stringify({ success: true, fullFlow, runtime: process.env.LOAD_TEST_NODE || process.execPath,
    checks: ['standalone CLI process', 'real host-login/Cookie/access', 'same-origin HTTP+WS proxy', 'production schema 13 encoder',
      ...(fullFlow ? ['six fresh XLSX imports', 'batch authorization with database ID', 'six independent Node workers', 'existing document unchanged'] : ['check-only zero cell edits', '2/4-user edits and awareness']),
      'real MySQL/S3 save/compaction', 'save confirmation', 'fresh-client consistency', 'cold persistence reload', 'test-session cleanup'],
    note: 'Small local integration, not an internal-network capacity benchmark; no production service source changed.' }))
} finally {
  if (proxy) { for (const peer of peers) peer.destroy(); await new Promise(resolve => proxy.close(resolve)) }
  await api?.close()
  await collaboration?.close()
  for (const key of keys) await storage.deleteObject(key)
  await cleanupDatabaseTestUsers(database, users)
  await storage.close()
  await database.close()
  await rm(directory, { recursive: true, force: true })
}
