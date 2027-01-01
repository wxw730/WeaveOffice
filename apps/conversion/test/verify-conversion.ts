import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'
import { OfficeConversionError, DEFAULT_OFFICE_CONVERSION_LIMITS, createDocumentFileSource } from '@weaveoffice/shared'
import { createOfficeConversionClient, readConversionConfig, checkOfficeArchiveBudget, packFrame, CONVERSION_CONTENT_TYPE } from '@weaveoffice/office-conversion'
import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { decodeCollaborativeDocumentUpdate } from '@weaveoffice/document-export'
import { importXlsxWorkbook, encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures } from '@weaveoffice/spreadsheet-export'
import { createConversionServer } from '../src/server.js'
import { createXlsFixture } from '../../../packages/spreadsheet-import/test/xls-fixture.js'

const canonical = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<uuid>')
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined)
    if (entries.length && entries.every(([key]) => /[0-9a-f]{8}-[0-9a-f-]{27}$/iu.test(key))) return entries.map(([, v]) => canonical(v)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    return Object.fromEntries(entries.map(([k, v]) => {
      const normalized = canonical(v)
      // Independent imports use fresh rule IDs; decoding orders validations by
      // those IDs, not by source Excel order. Compare rule sets semantically.
      if (k === 'dataValidations' && Array.isArray(normalized)) normalized.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      return [String(canonical(k)), normalized]
    }).sort(([a], [b]) => String(a).localeCompare(String(b))))
  }
  return value
}
const limits = { ...DEFAULT_OFFICE_CONVERSION_LIMITS }
function modelDifference(actual: unknown, expected: unknown, path = 'model'): string | undefined {
  if (isDeepStrictEqual(actual, expected)) return undefined
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object') return path
  const a = actual as Record<string, unknown>, b = expected as Record<string, unknown>
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(key in a) || !(key in b)) return `${path}.${key} (presence)`
    const difference = modelDifference(a[key], b[key], `${path}.${key}`)
    if (difference) return difference
  }
  return path
}
const config = readConversionConfig({ NODE_ENV: 'test', CONVERSION_HOST: '127.0.0.1', CONVERSION_PORT: '0' })
const service = createConversionServer(config)
const jobImages = new Map<string, Map<string, { body: Uint8Array; contentType: string }>>()
let callbackActive = 0, callbackPeak = 0, callbackDelay = 0
const callback = createServer((req, res) => {
  void (async () => {
    callbackPeak = Math.max(callbackPeak, ++callbackActive)
    try {
    if (callbackDelay) await new Promise(resolve => setTimeout(resolve, callbackDelay))
    const match = req.url?.match(/^\/internal\/conversion\/images\/([^/]+)\/([^/]+)$/u)
    const image = match ? await callbackReplica.resolveImage(req.headers.authorization, match[1]!, match[2]!) : undefined
    res.writeHead(image ? 200 : 403, { 'content-type': CONVERSION_CONTENT_TYPE })
    res.end(image ? packFrame({ contentType: image.contentType }, [image.bytes]) : '')
    } finally { callbackActive-- }
  })().catch(() => { res.writeHead(500); res.end() })
})
await new Promise<void>(resolve => callback.listen(0, '127.0.0.1', resolve))
config.apiInternalUrl = `http://127.0.0.1:${(callback.address() as import('node:net').AddressInfo).port}`
const port = await service.listen()
const baseUrl = `http://127.0.0.1:${port}`
const clientOptions = { baseUrl, token: config.token, imageSigningToken: 'api-only-test-signing-key', async resolveJobImage(documentId: string, fileId: string) {
  const image = jobImages.get(documentId)?.get(fileId)
  return image ? { bytes: image.body, contentType: image.contentType } : undefined
} }
const client = createOfficeConversionClient(clientOptions)
const callbackReplica = createOfficeConversionClient(clientOptions)
const readAccess = { currentUserId: 'conversion-owner', isOwner: true }
// Capture only this service's warning lines, leaving the regression output visible.
const warnings: string[] = []
const warn = console.warn
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === 'string' && args[0].startsWith('{"event":"conversion_failed"')) warnings.push(args[0])
  warn(...args)
}
let corpusCount = 0, roundtripCount = 0, utf16ImportCount = 0
try {
  const legacy = await client.importOffice('xls', createXlsFixture(true), '旧版导入.xls')
  const legacyModel = decodeCollaborativeWorkbookUpdateWithFeatures(legacy.initialUpdate, readAccess)
  const legacySheet = legacyModel.workbook.sheets[legacyModel.workbook.sheetOrder[0]!]!
  assert.equal(legacyModel.workbook.dateSystem, 'date1904')
  assert.equal(legacySheet.cellData?.[1]?.[0]?.v, '00123')
  assert.equal(legacySheet.cellData?.[1]?.[3]?.f, '=$B$2*$C$2')
  assert.match(legacy.warnings[0]!, /旧版 XLS/)
  const legacyExport = await client.exportOffice('xlsx', legacy.initialUpdate, { readAccess })
  const legacyRoundtrip = await client.importOffice('xlsx', legacyExport.data, '旧版导出.xlsx')
  assert.equal(decodeCollaborativeWorkbookUpdateWithFeatures(legacyRoundtrip.initialUpdate, readAccess).workbook.dateSystem, 'date1904')
  await assert.rejects(client.importOffice('xls', Buffer.from('invalid'), 'bad.xls'), (error: unknown) => error instanceof OfficeConversionError && error.code === 'XLS_FILE_INVALID' && error.statusCode === 400)
  const beforeLegacyLimit = config.limits.maxContentCells
  config.limits.maxContentCells = 1
  await assert.rejects(client.importOffice('xls', createXlsFixture(), 'too-big.xls'), (error: unknown) => error instanceof OfficeConversionError && error.statusCode === 413)
  config.limits.maxContentCells = beforeLegacyLimit
  await client.importOffice('xls', createXlsFixture(), 'recovered.xls')
  config.taskTimeoutMs = 100
  await assert.rejects(client.importOffice('xls', createXlsFixture(), 'timeout.xls'), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_TIMEOUT')
  config.taskTimeoutMs = 60_000
  await client.importOffice('xls', createXlsFixture(), 'after-timeout.xls')
  for (const kind of ['xlsx', 'docx'] as const) {
    const directory = new URL(`../../../${kind === 'xlsx' ? 'excel' : 'word'}-demo/`, import.meta.url)
    for (const name of (await readdir(directory)).filter(name => name.endsWith(`.${kind}`))) {
      if (process.env.CONVERSION_CORPUS_FILTER && !name.includes(process.env.CONVERSION_CORPUS_FILTER)) continue
      const bytes = await readFile(new URL(name, directory))
      const remote = await client.importOffice(kind, bytes, name)
      const local = kind === 'xlsx' ? await importXlsxWorkbook(bytes, { fileName: name, limits }) : await createDocxImporter(limits).importDocx(bytes, { fileName: name })
      assert.deepEqual(remote.stats, local.stats, `${name}: stats`)
      assert.deepEqual(remote.warnings, local.warnings, `${name}: warnings`)
      assert.equal(remote.imageFiles.length, local.imageFiles.length, `${name}: image count`)
      for (let i = 0; i < remote.imageFiles.length; i++) assert.deepEqual(Buffer.from(remote.imageFiles[i]!.body), Buffer.from(local.imageFiles[i]!.body), `${name}: raw image`)
      if ('workbook' in local) {
        const actual = decodeCollaborativeWorkbookUpdateWithFeatures(remote.initialUpdate, readAccess)
        const expected = decodeCollaborativeWorkbookUpdateWithFeatures(encodeInitialWorkbookUpdate(local.workbook, local.features), readAccess)
        // Includes style-only blanks, row/column defaults, merged borders, fonts,
        // hard breaks, formulas, image references, validations and 1904 dates.
        assert.equal(modelDifference(canonical(actual), canonical(expected)), undefined, `${name}: workbook semantics`)
        if (name === '测试excel.xlsx') {
          const counts = actual.workbook.sheetOrder.map(id => Object.values(actual.workbook.sheets[id]!.cellData ?? {}).reduce((sum, row) => sum + Object.keys(row ?? {}).length, 0))
          assert.deepEqual(counts, [500, 322], 'Blank styles must not be cropped')
        }
      } else {
        assert.deepEqual(canonical(decodeCollaborativeDocumentUpdate(remote.initialUpdate)), canonical(decodeCollaborativeDocumentUpdate(encodeInitialDocumentUpdate(local.document))), `${name}: document semantics`)
      }
      const images = new Map(remote.imageFiles.map(image => [image.fileId, image]))
      const documentId = randomUUID()
      jobImages.set(documentId, images)
      // Unlike production (separate API/converter processes), this fixture
      // performs CPU-heavy local decoding/comparison on the HTTP server's own
      // event loop. Drain pending I/O/close callbacks before reusing its idle
      // connection; do not disguise that fixture race with request retries.
      await new Promise<void>(resolve => setImmediate(resolve))
      await new Promise<void>(resolve => setImmediate(resolve))
      const exported = await client.exportOffice(kind, remote.initialUpdate, {
        documentId,
        readAccess,
        async resolveImage(source) {
          const image = [...images.entries()].find(([id]) => source.includes(id))?.[1]
          return image ? { bytes: image.body, contentType: image.contentType } : undefined
        },
      })
      assert.ok(exported.data.byteLength > 100)
      await client.importOffice(kind, exported.data, `roundtrip.${kind}`)
      roundtripCount++
      corpusCount++
      jobImages.delete(documentId)
    }
  }

  // Custom XML can use UTF-16 even when workbook/document XML uses UTF-8.
  // Exercise the real HTTP client and task subprocess, not only the ZIP guard.
  for (const kind of ['xlsx', 'docx'] as const) {
    const fixture = kind === 'xlsx'
      ? '../../../excel-demo/01-多种硬换行.xlsx'
      : '../../../word-demo/01-基础段落与换行.docx'
    const original = await readFile(new URL(fixture, import.meta.url))
    const fileName = `xml-encoding.${kind}`
    const baseline = await client.importOffice(kind, original, fileName)
    for (const encoding of ['utf-16le', 'utf-16be'] as const) {
      const zip = await JSZip.loadAsync(original)
      const xml = Buffer.from('\ufeff<?xml version="1.0" encoding="UTF-16"?><root>中文、Emoji😀</root>', 'utf16le')
      zip.file('customXml/item1.xml', encoding === 'utf-16be' ? xml.swap16() : xml)
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
      const imported = await client.importOffice(kind, bytes, fileName)
      assert.deepEqual(imported.stats, baseline.stats, `${kind}/${encoding}: stats`)
      assert.deepEqual(imported.warnings, baseline.warnings, `${kind}/${encoding}: warnings`)
      if (kind === 'xlsx') {
        assert.equal(modelDifference(canonical(decodeCollaborativeWorkbookUpdateWithFeatures(imported.initialUpdate, readAccess)), canonical(decodeCollaborativeWorkbookUpdateWithFeatures(baseline.initialUpdate, readAccess))), undefined, `${kind}/${encoding}: workbook semantics`)
      } else {
        assert.deepEqual(canonical(decodeCollaborativeDocumentUpdate(imported.initialUpdate)), canonical(decodeCollaborativeDocumentUpdate(baseline.initialUpdate)), `${kind}/${encoding}: document semantics`)
      }
      utf16ImportCount++
    }
  }

  // Exercise real workbook mapping across the two per-entry limits at a
  // reduced scale. Leave all other XML (including styles) under both limits.
  const dataWorkbook = new ExcelJS.Workbook()
  const dataSheet = dataWorkbook.addWorksheet('data')
  for (let index = 0; index < 1000; index++) dataSheet.addRow([`row-${index}-${'x'.repeat(50)}`])
  const dataBytes = new Uint8Array(await dataWorkbook.xlsx.writeBuffer() as ArrayBuffer)
  const dataZip = await JSZip.loadAsync(dataBytes)
  for (const path of ['xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml']) {
    assert.ok((await dataZip.file(path)!.async('nodebuffer')).length > 32 * 1024)
  }
  config.limits = { ...limits, maxEntryBytes: 32 * 1024, maxXmlBytes: 12 * 1024, maxSpreadsheetXmlBytes: 96 * 1024 }
  const dataImport = await client.importOffice('xlsx', dataBytes, 'large-data.xlsx')
  const { workbook: restored } = decodeCollaborativeWorkbookUpdateWithFeatures(dataImport.initialUpdate, readAccess)
  const restoredSheet = restored.sheets[restored.sheetOrder[0]!]!
  assert.equal(dataImport.stats.populatedCellCount, 1000)
  for (let index = 0; index < 1000; index++) {
    assert.equal(restoredSheet.cellData?.[index]?.[0]?.v, dataSheet.getCell(index + 1, 1).value)
  }
  config.limits.maxSpreadsheetXmlBytes = 32 * 1024
  await assert.rejects(client.importOffice('xlsx', dataBytes, 'PRIVATE.xlsx'), (error: unknown) =>
    error instanceof OfficeConversionError && error.statusCode === 413 && error.code === 'CONVERSION_RESOURCE_LIMIT' &&
    /Excel .*单项解压大小 .*上限 32768/.test(error.message))
  config.limits = { ...limits }

  // Admission rejects immediately; parent health stays responsive during work.
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('预算')
  sheet.getCell('A1').value = 'still usable'
  const xlsx = new Uint8Array(await workbook.xlsx.writeBuffer() as ArrayBuffer)
  const first = client.importOffice('xlsx', xlsx, 'busy.xlsx')
  for (;;) {
    const health = await (await fetch(`${baseUrl}/health`)).json() as { active: number }
    if (health.active === 1) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  await assert.rejects(client.importOffice('xlsx', xlsx, 'busy.xlsx'), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_BUSY')
  await first
  const denied = await fetch(`${baseUrl}/internal/convert/import-xlsx`, { method: 'POST' })
  assert.equal(denied.status, 401)
  const deniedLog = JSON.parse(warnings.at(-1)!)
  assert.equal(deniedLog.requestId, denied.headers.get('x-request-id'))
  assert.equal(deniedLog.failedStage, 'authorization')
  assert.equal(deniedLog.authorizationPresent, false)
  assert.deepEqual(deniedLog.responseBody, await denied.json())
  const invalidRoute = await fetch(`${baseUrl}/internal/convert/PRIVATE?token=PRIVATE`, {
    method: 'POST', headers: { authorization: `Bearer ${config.token}` },
  })
  assert.equal(invalidRoute.status, 404)
  assert.equal(JSON.parse(warnings.at(-1)!).failedStage, 'route')
  await assert.rejects(client.importOffice('xlsx', Buffer.from('PRIVATE'), 'PRIVATE.xlsx'), (error: unknown) => error instanceof OfficeConversionError && error.statusCode === 400)
  config.taskTimeoutMs = 100
  await assert.rejects(client.importOffice('xlsx', xlsx, 'timeout.xlsx'), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_TIMEOUT')
  config.taskTimeoutMs = 60_000
  await client.importOffice('xlsx', xlsx, 'after-timeout.xlsx')
  assert.equal((await client.resolveImage(`Bearer ${config.token}`, 'expired-job', 'not-an-id')), undefined)

  const waitForHealth = async (expected: { active: number; queued: number }) => {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const health = await (await fetch(`${baseUrl}/health`)).json() as typeof expected
      if (health.active === expected.active && health.queued === expected.queued) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail(`Health did not reach ${JSON.stringify(expected)}`)
  }
  config.maxQueuedTasks = 1
  const active = client.importOffice('xlsx', xlsx, 'active.xlsx')
  await waitForHealth({ active: 1, queued: 0 })
  const waiting = client.importOffice('xlsx', xlsx, 'queued.xlsx')
  await waitForHealth({ active: 1, queued: 1 })
  await assert.rejects(client.importOffice('xlsx', xlsx, 'over-queue.xlsx'), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_BUSY')
  await Promise.all([active, waiting])
  const abort = new AbortController()
  const cancelled = client.importOffice('xlsx', xlsx, 'cancelled.xlsx', abort.signal)
  const rejected = assert.rejects(cancelled, OfficeConversionError)
  await waitForHealth({ active: 1, queued: 0 })
  abort.abort()
  await rejected
  await waitForHealth({ active: 0, queued: 0 })
  config.maxQueuedTasks = 0
  await client.importOffice('xlsx', xlsx, 'after-cancel.xlsx')

  // AUD-01 still runs in the converter, before any image callback.
  const restricted = new Y.Doc()
  const imported = await importXlsxWorkbook(xlsx, { fileName: 'permissions.xlsx' })
  Y.applyUpdate(restricted, encodeInitialWorkbookUpdate(imported.workbook, imported.features))
  const sheetRoot = restricted.getMap<Y.Map<unknown>>('sheets').get(imported.workbook.sheetOrder[0]!)!
  const permissionId = 'conversion-view-test'
  const rules = new Y.Map<unknown>()
  sheetRoot.set('permissionRules', rules)
  rules.set(permissionId, new Y.Map<unknown>(Object.entries({
    permissionId, nativeRuleId: permissionId, createdBy: readAccess.currentUserId,
    description: 'test', editState: 'onlyMe', editSubjects: [], strategies: [],
    unitType: 'worksheet', ranges: [], viewMode: 'ownerOnly', viewSubjects: [],
  })))
  try {
    await assert.rejects(client.exportOffice('xlsx', Y.encodeStateAsUpdate(restricted), { readAccess: { currentUserId: 'viewer', isOwner: false } }), (error: unknown) => error instanceof OfficeConversionError && error.code === 'COLLABORATIVE_WORKBOOK_VIEW_ACCESS_DENIED')
  } finally { restricted.destroy() }

  // Native DOCX Promise.all must not create unbounded API/S3 image reads.
  const imageFixture = await createDocxImporter(limits).importDocx(await readFile(new URL('../../../word-demo/09-详情页回归-高亮表格页眉图片.docx', import.meta.url)), { fileName: 'images.docx' })
  const imageTemplate = Object.values(imageFixture.document.drawings ?? {})[0]!
  assert.ok(imageTemplate)
  const imageDocumentId = randomUUID()
  const images = new Map<string, { body: Uint8Array; contentType: string }>()
  for (let i = 0; i < 6; i++) {
    const fileId = randomUUID(), drawingId = randomUUID()
    images.set(fileId, imageFixture.imageFiles[0]!)
    imageFixture.document.drawings![drawingId] = { ...imageTemplate, drawingId, source: createDocumentFileSource(fileId, 'png') } as typeof imageTemplate
  }
  for (const image of imageFixture.imageFiles) images.set(image.fileId, image)
  jobImages.set(imageDocumentId, images)
  callbackDelay = 30
  callbackPeak = 0
  try {
    await client.exportOffice('docx', encodeInitialDocumentUpdate(imageFixture.document), { documentId: imageDocumentId })
    assert.equal(callbackPeak, config.maxImageFetches, 'Image callback concurrency must be bounded')
  } finally { callbackDelay = 0; jobImages.delete(imageDocumentId) }

  // A failing image callback should identify the HTTP status without disclosing the signed URL.
  await assert.rejects(client.exportOffice('docx', encodeInitialDocumentUpdate(imageFixture.document),
    { documentId: 'PRIVATE' }), OfficeConversionError)
  const imageLog = JSON.parse(warnings.at(-1)!)
  assert.equal(imageLog.failedStage, 'fetchImage')
  assert.equal(imageLog.imageHttpStatus, 403)
  assert.ok(imageLog.imageElapsedMs >= 0)

  // Actual byte guards, not trusted ZIP declarations; keep fixtures deliberately small.
  const archive = new JSZip().file('xl/worksheets/sheet1.xml', '<worksheet><c/><c/><c/></worksheet>')
  const archiveBytes = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  await assert.rejects(checkOfficeArchiveBudget(archiveBytes, { ...limits, maxStyledCells: 2 }), OfficeConversionError)
  await checkOfficeArchiveBudget(archiveBytes, { ...limits, maxStyledCells: 3 })
  const xmlBomb = await new JSZip().file('word/document.xml', '<document>' + 'x'.repeat(10_000) + '</document>').generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  // Misstate the central size to prove the streaming limit still rejects it.
  const central = xmlBomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  xmlBomb.writeUInt32LE(1, central + 24)
  await assert.rejects(checkOfficeArchiveBudget(xmlBomb, { ...limits, maxXmlBytes: 512 }), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_RESOURCE_LIMIT')
  const span = await new JSZip().file('word/document.xml', '<w:document xmlns:w="urn:test"><w:tbl><w:tr><w:tc><w:gridSpan w:val="99999"/></w:tc></w:tr></w:tbl></w:document>').generateAsync({ type: 'nodebuffer' })
  await assert.rejects(checkOfficeArchiveBudget(span, limits), OfficeConversionError)
  const deep = await new JSZip().file('word/document.xml', '<a>'.repeat(10) + '</a>'.repeat(10)).generateAsync({ type: 'nodebuffer' })
  await assert.rejects(checkOfficeArchiveBudget(deep, { ...limits, maxXmlDepth: 5 }), OfficeConversionError)
  const hugeMerge = await new JSZip().file('xl/worksheets/sheet1.xml', '<worksheet><mergeCells><mergeCell ref="A1:XFD100000"/></mergeCells></worksheet>').generateAsync({ type: 'nodebuffer' })
  await assert.rejects(checkOfficeArchiveBudget(hugeMerge, limits), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_RESOURCE_LIMIT')
  const sparse = await new JSZip().file('xl/worksheets/sheet1.xml', '<worksheet><dimension ref="A1:XFD1048576"/><cols><col min="1" max="16384" style="1"/></cols><sheetData><row r="1"><c r="A1" s="1"/></row></sheetData></worksheet>').generateAsync({ type: 'nodebuffer' })
  await checkOfficeArchiveBudget(sparse, { ...limits, maxRows: 10, maxColumns: 10, maxStyledCells: 1 })
  const farCell = await new JSZip().file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="11"><c r="A11"/></row></sheetData></worksheet>').generateAsync({ type: 'nodebuffer' })
  await assert.rejects(checkOfficeArchiveBudget(farCell, { ...limits, maxRows: 10 }), OfficeConversionError)
  const originalStyledLimit = config.limits.maxStyledCells
  config.limits.maxStyledCells = 1
  const twoCells = new ExcelJS.Workbook()
  twoCells.addWorksheet('two').getCell('A1').value = 'one'
  twoCells.worksheets[0]!.getCell('B1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00FF00' } }
  await assert.rejects(client.exportOffice('xlsx', encodeInitialWorkbookUpdate((await importXlsxWorkbook(new Uint8Array(await twoCells.xlsx.writeBuffer() as ArrayBuffer), { fileName: 'two.xlsx' })).workbook), { readAccess }), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_RESOURCE_LIMIT')
  config.limits.maxStyledCells = originalStyledLimit
  assert.throws(() => readConversionConfig({ CONVERSION_MAX_CONCURRENT_TASKS: '-1' }), TypeError)
  const records = warnings.map(line => {
    assert.ok(!line.includes('\n') && !line.includes('PRIVATE') && !line.includes(config.token))
    assert.ok(!line.includes('/internal/conversion/images/') && !line.includes('Bearer '))
    const record = JSON.parse(line)
    assert.equal(record.event, 'conversion_failed')
    assert.equal(typeof record.stageMs[record.failedStage], 'number')
    assert.ok(!record.childExitSignal, 'expected cleanup must not be logged as a crash')
    return record
  })
  assert.equal(new Set(records.map(record => record.requestId)).size, records.length)
  assert.ok(records.some(r => r.failedStage === 'archiveCheck' && r.requestBody.payloadBytes === 7 &&
    r.responseBody.error.code === 'XLSX_FILE_INVALID' && r.childPid > 0))
  assert.ok(records.some(r => r.failedStage === 'modelCheck' && r.limits.maxStyledCells === 1))
  assert.ok(records.some(r => r.failedStage === 'admission' && r.capacityAtArrival.queued === 1))
  assert.ok(records.some(r => r.cancelReason === 'deadline' && r.taskTimeoutMs === 100))
  assert.ok(records.some(r => r.cancelReason === 'client_disconnected' && !r.canRespond && r.responseBody === null))
  console.log('Independent conversion regression passed.', { corpusCount, roundtripCount, utf16ImportCount, blankStyles: [500, 322], auth: true, overload: true, timeoutRecovery: true, cancellationRecovery: true, boundedQueue: true, imageConcurrency: callbackPeak, viewPermissions: true, budgets: true })
} finally {
  console.warn = warn
  await service.close()
  callback.closeAllConnections()
  await new Promise<void>(resolve => callback.close(() => resolve()))
}
await assert.rejects(client.importOffice('xlsx', new Uint8Array(), 'offline.xlsx'), (error: unknown) => error instanceof OfficeConversionError && error.code === 'CONVERSION_UNAVAILABLE')
