import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeFullFlowConfig } from '../lib/full-flow-config.mjs'
import { executeFullFlow, summarizeDocument } from '../lib/full-flow.mjs'
import { createBlankXlsx } from '../lib/blank-xlsx.mjs'
import { fullFlowFixture } from './full-flow-helpers.mjs'

const silent = { log() {} }, base = { baseUrl: 'http://127.0.0.1:8080' }

test('full-flow validates exact origin, targets, population and total budgets before mutations', () => {
  for (const extra of [{ baseUrl: 'http://a:b@localhost' }, { baseUrl: `${base.baseUrl}/api` }, { baseUrl: `${base.baseUrl}?token=x` },
    { documents: 0 }, { documents: 13 }, { clients: 0 }, { documents: 6, clients: 500 }, { ownerUserId: '../wrong' },
    { documentUrl: 'cannot-reuse-existing-document' }, { sheetName: 'invalid/name' }, { titlePrefix: '../bad' },
    { range: 'A10000:Z10500' }, { range: 'A2:IW501' }, { documents: 12, clients: 100, durationSeconds: 3600 }]) {
    assert.throws(() => normalizeFullFlowConfig({ ...base, ...extra }, '/tmp'), JSON.stringify(extra))
  }
  const config = normalizeFullFlowConfig(base, '/tmp')
  assert.equal(config.origin, base.baseUrl)
  assert.equal(config.clients, 100)
  assert.equal(config.load.usersFile, '/tmp/users.txt')
  assert.ok(config.workbook.byteLength < 10000)
})

test('blank XLSX is bounded OOXML with CRC32 and null corner, no populated cells or external relationships', () => {
  const bytes = createBlankXlsx('研发&测试', 501, 26)
  assert.equal(bytes.readUInt32LE(), 0x04034B50)
  const entries = []
  let offset = 0
  while (bytes.readUInt32LE(offset) === 0x04034B50) {
    const size = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26)
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString()
    const body = bytes.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size)
    let crc = 0xFFFFFFFF
    for (const byte of body) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xEDB88320 ^ crc >>> 1 : crc >>> 1 }
    assert.equal((crc ^ 0xFFFFFFFF) >>> 0, bytes.readUInt32LE(offset + 14))
    entries.push([name, body.toString()]); offset += 30 + nameLength + size
  }
  assert.equal(entries.length, 5)
  assert.ok(entries.find(([name]) => name === 'xl/workbook.xml')[1].includes('研发&amp;测试'))
  assert.ok(entries.find(([name]) => name === 'xl/worksheets/sheet1.xml')[1].includes('<c r="Z501"/>'))
  assert.ok(entries.every(([, text]) => !/<v>|<f>|TargetMode="External"/u.test(text)))
  for (const name of ['a/b', "'bad", 'bad\u0001', 'x'.repeat(32)]) assert.throws(() => createBlankXlsx(name, 501, 26))
})

test('default/check-only does not log in, create files/documents, authorize or edit; origin confirmation is required', async () => {
  const fixture = await fullFlowFixture()
  try {
    await assert.rejects(executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: 'http://wrong' }), /confirm-origin/u)
    const report = await executeFullFlow(fixture.config, silent)
    assert.equal(report.mode, 'local-check-only')
    assert.equal(fixture.requests.length, 0)
    assert.deepEqual(await readdir(fixture.directory), ['users.txt'])
  } finally { await fixture.close() }
})

test('same users in two documents: import, JSON documentId batch authorization and concurrent independent real worker processes', async () => {
  const fixture = await fullFlowFixture()
  fixture.sessions.set('weaveoffice_session=existing-browser-session', fixture.userIds[0])
  try {
    const report = await executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: fixture.origin })
    assert.ok(['completed', 'criteria-not-met'].includes(report.status), JSON.stringify(report))
    assert.equal(report.allDocumentsCompleted, true)
    assert.equal(report.allFinalStatesConsistent, true)
    assert.equal(report.allSentUpdatesObservedWithinTimeout, true)
    assert.equal(report.allSaveCheckpointsOk, true)
    assert.equal(new Set(report.jobs.map(job => job.pid)).size, 2)
    assert.ok(report.jobs.every(job => job.pid !== process.pid))
    assert.equal(fixture.metrics.imports, 2)
    assert.equal(fixture.metrics.batches, 2)
    assert.equal(fixture.metrics.checkpointRequests, 2)
    assert.equal(fixture.metrics.activeRoomsDuringEdits.size, 2)
    for (const request of fixture.members) {
      assert.ok([...fixture.rooms.values()].some(room => room.documentId === request.documentId))
      assert.deepEqual(request.members.map(member => member.userId), fixture.userIds.slice(1))
    }
    const persisted = JSON.parse(await readFile(path.join(report.resultsDirectory, 'report.json'), 'utf8'))
    assert.equal(persisted.documentsRetained, true)
    assert.equal(fixture.rooms.size, 2)
    assert.equal(fixture.sessions.size, 1)
    assert.ok(!JSON.stringify(persisted).includes('secret'))
    assert.ok(!JSON.stringify(persisted).includes(fixture.userIds[0]))
    for (const job of report.jobs) {
      const config = JSON.parse(await readFile(job.configFile, 'utf8'))
      assert.equal(config.documentUrl, job.documentUrl)
      assert.ok(!JSON.stringify(config).includes('weaveoffice_session'))
    }
  } finally { await fixture.close() }
})

test('one-person owner case does not call batch authorization with an empty list', async () => {
  const fixture = await fullFlowFixture({ users: 1, documents: 1 })
  try {
    const report = await executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: fixture.origin })
    assert.equal(report.allFinalStatesConsistent, true, JSON.stringify(report))
    assert.equal(fixture.metrics.batches, 0)
    assert.equal(report.jobs[0].authorizedEditors, 0)
    assert.equal(fixture.sessions.size, 0)
  } finally { await fixture.close() }
})

test('invalid test account stops before creating any document and cleans all grants', async () => {
  const fixture = await fullFlowFixture({ invalidUser: true })
  try {
    const report = await executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: fixture.origin })
    assert.equal(report.status, 'failed')
    assert.equal(fixture.metrics.imports, 0)
    assert.equal(fixture.sessions.size, 0)
    assert.equal(report.jobs.length, 0)
  } finally { await fixture.close() }
})

test('explicit owner outside the selected clients grants every participant and is not an extra editing client', async () => {
  const fixture = await fullFlowFixture({ users: 3, documents: 1 })
  try {
    const config = normalizeFullFlowConfig({ ...fixture.input, clients: 2, ownerUserId: fixture.userIds[2] }, fixture.directory)
    const report = await executeFullFlow(config, { ...silent, run: true, confirmOrigin: fixture.origin })
    assert.equal(report.allFinalStatesConsistent, true, JSON.stringify(report))
    assert.equal(report.jobs[0].ownerIncludedInClients, false)
    assert.equal(report.jobs[0].authorizedEditors, 2)
    assert.deepEqual(fixture.members[0].members.map(member => member.userId), fixture.userIds.slice(0, 2))
    assert.equal(fixture.sessions.size, 0)
  } finally { await fixture.close() }
})

test('post-commit authorization failure retains exact new target, does not retry or start any writer', async () => {
  const fixture = await fullFlowFixture({ memberFailure: true })
  try {
    const report = await executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: fixture.origin })
    assert.equal(report.status, 'failed')
    assert.equal(fixture.metrics.imports, 1)
    assert.equal(fixture.metrics.batches, 1)
    assert.equal(fixture.metrics.updates, 0)
    assert.equal(fixture.rooms.size, 1)
    assert.equal(report.jobs[0].creationOutcome, 'created')
    assert.ok(report.jobs[0].documentUrl)
    assert.equal(fixture.sessions.size, 0)
    assert.ok(!fixture.requests.some(request => request.method === 'DELETE'))
  } finally { await fixture.close() }
})

test('invalid import response cannot be used to grant an unrelated document', async () => {
  const fixture = await fullFlowFixture({ badImport: true })
  try {
    const report = await executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: fixture.origin })
    assert.equal(report.status, 'failed')
    assert.equal(fixture.metrics.imports, 1)
    assert.equal(fixture.metrics.batches, 0)
    assert.equal(report.jobs[0].creationOutcome, 'unknown')
    assert.ok(report.jobs[0].title)
    assert.equal(fixture.sessions.size, 0)
  } finally { await fixture.close() }
})

test('timeouts remain failures in the full-flow summary even when final-value checks passed', () => {
  const result = summarizeDocument({ status: 'completed', stages: [{ status: 'completed', clientCriteriaPassed: true,
    allClientsConsistent: true, freshClientConsistent: true, saveCheckpoint: { ok: true },
    measurement: { counts: { planned: 6000, sent: 6000, observed: 5974, timedOut: 26 } } }] })
  assert.equal(result.finalStateConsistent, true)
  assert.equal(result.allSentUpdatesObservedWithinTimeout, false)
  assert.equal(result.performancePassed, false)
})

test('cancellation stops all worker processes and releases their sessions and editing claims; retains documents', async () => {
  const fixture = await fullFlowFixture()
  const controller = new AbortController()
  try {
    fixture.config.loadInput.durationSeconds = 20
    fixture.config.load.durationSeconds = 20
    const running = executeFullFlow(fixture.config, { ...silent, run: true, confirmOrigin: fixture.origin, signal: controller.signal })
    const deadline = Date.now() + 10000
    while (fixture.metrics.editStarts === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
    assert.ok(fixture.metrics.editStarts > 0)
    controller.abort()
    const report = await running
    assert.equal(report.status, 'stopped')
    assert.ok(report.jobs.every(job => job.phase === 'finished'))
    assert.equal(fixture.sessions.size, 0)
    assert.equal(fixture.metrics.editStarts, fixture.metrics.editReleases)
    assert.equal(fixture.rooms.size, 2)
  } finally { controller.abort(); await fixture.close() }
})

test('actual CLI supports arbitrary config filename and local dry run, and rejects missing mutation confirmation', async () => {
  const fixture = await fullFlowFixture()
  try {
    const configFile = path.join(fixture.directory, 'config-a.json')
    await writeFile(configFile, JSON.stringify(fixture.input))
    const entry = fileURLToPath(new URL('../full-flow.mjs', import.meta.url))
    for (const run of [false, true]) {
      const child = spawn(process.execPath, [entry, `--config=${configFile}`, run ? '--run' : '--check'], { stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      child.stdout.on('data', chunk => { output += chunk.toString() }); child.stderr.on('data', chunk => { output += chunk.toString() })
      const [code] = await once(child, 'close')
      assert.equal(code, run ? 1 : 0, output)
      if (run) assert.match(output, /confirm-origin/u)
    }
    assert.equal(fixture.requests.length, 0)
  } finally { await fixture.close() }
})
