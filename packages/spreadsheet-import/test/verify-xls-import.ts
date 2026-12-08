import assert from 'node:assert/strict'
import XLSX from '@e965/xlsx'
import { DEFAULT_OFFICE_CONVERSION_LIMITS, OfficeConversionError } from '@weaveoffice/shared'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '@weaveoffice/spreadsheet-export'
import { encodeInitialWorkbookUpdate, importXlsWorkbook, importXlsxWorkbook } from '../src/index.js'
import { createXlsFixture, rewriteXlsStream } from './xls-fixture.js'

const original = createXlsFixture()
let count = 0
for (const date1904 of [false, true]) {
  const result = await importXlsWorkbook(createXlsFixture(date1904), { fileName: '销售报价.XLS' })
  assert.equal(result.workbook.name, '销售报价')
  assert.equal(result.workbook.dateSystem, date1904 ? 'date1904' : 'date1900')
  assert.equal(result.stats.sheetCount, 2)
  assert.equal(result.stats.warningCount, result.warnings.length)
  assert.match(result.warnings[0]!, /旧版 XLS/)
  const first = result.workbook.sheets[result.workbook.sheetOrder[0]!]!
  assert.equal(first.name, '销售表')
  assert.equal(first.cellData?.[1]?.[0]?.v, '00123')
  assert.equal(first.cellData?.[1]?.[1]?.v, 9)
  assert.equal(first.cellData?.[1]?.[3]?.f, '=$B$2*$C$2')
  // Formula cached results are deliberately not persisted by the existing model.
  assert.equal(XLSX.read(createXlsFixture(date1904), { type: 'buffer' }).Sheets['销售表']!.D2!.v, 27)
  assert.equal(first.cellData?.[1]?.[4]?.v, 10)
  assert.equal(first.cellData?.[1]?.[6]?.v, true)
  assert.equal(first.cellData?.[1]?.[7]?.v, '#DIV/0!')
  assert.equal(first.cellData?.[2]?.[0]?.v, '=1+1')
  assert.equal(first.cellData?.[2]?.[0]?.f, undefined)
  assert.equal(first.cellData?.[2]?.[3]?.v, '中文与 Emoji 😀')
  assert.ok(first.cellData?.[1]?.[5]?.p?.body?.dataStream.includes('第一行\r第二行'))
  assert.equal((first.cellData?.[1]?.[4]?.s as { n?: { pattern?: string } })?.n?.pattern, 'yyyy-mm-dd')
  assert.deepEqual(first.mergeData, [{ startRow: 4, startColumn: 0, endRow: 4, endColumn: 2 }])
  assert.equal(first.rowData?.[0]?.h, 32)
  assert.equal(first.rowData?.[2]?.hd, 1)
  assert.equal(first.columnData?.[2]?.hd, 1)
  assert.ok(first.columnData?.[0]?.w! > 88)
  assert.equal(result.workbook.sheets[result.workbook.sheetOrder[1]!]!.hidden, 1)
  const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(encodeInitialWorkbookUpdate(result.workbook, result.features), { currentUserId: 'test-owner', isOwner: true })
  const exported = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features)
  const roundtrip = await importXlsxWorkbook(exported.data, { fileName: 'roundtrip.xlsx' })
  const sheet = roundtrip.workbook.sheets[roundtrip.workbook.sheetOrder[0]!]!
  assert.equal(sheet.cellData?.[1]?.[0]?.v, '00123')
  assert.equal(sheet.cellData?.[1]?.[3]?.f, '=$B$2*$C$2')
  assert.equal(roundtrip.workbook.dateSystem, result.workbook.dateSystem)
  count++
}
const old = await importXlsWorkbook(createXlsFixture(false, 'biff5'), { fileName: 'old.xls' })
assert.equal(old.stats.sheetCount, 2)
count++
const gbk = rewriteXlsStream(createXlsFixture(false, 'biff5'), stream => {
  let replaced = false
  for (let offset = 0; offset < stream.length; offset += 4 + stream.readUInt16LE(offset + 2)) {
    const id = stream.readUInt16LE(offset)
    if (id === 0x0042) stream.writeUInt16LE(936, offset + 4)
    if (id === 0x0204 && stream.readUInt16LE(offset + 4) === 1 && stream.readUInt16LE(offset + 6) === 0) {
      assert.equal(stream.readUInt16LE(offset + 10), 5)
      Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x41]).copy(stream, offset + 12) // 中文A in CP936
      replaced = true
    }
  }
  assert.ok(replaced)
  return stream
})
const legacyChinese = await importXlsWorkbook(gbk, { fileName: 'GBK.xls' })
assert.equal(legacyChinese.workbook.sheets[legacyChinese.workbook.sheetOrder[0]!]!.cellData?.[1]?.[0]?.v, '中文A')
count++

async function reject(data: Uint8Array, code = 'XLS_FILE_INVALID', limits = { ...DEFAULT_OFFICE_CONVERSION_LIMITS }, fileName = 'bad.xls') {
  await assert.rejects(importXlsWorkbook(data, { fileName, limits }), error => error instanceof OfficeConversionError && error.code === code)
  count++
}
await reject(Buffer.from('a,b\n1,2'))
await reject(Buffer.from('<html><table><tr><td>1</td></tr></table></html>'))
await reject(Buffer.from('<?xml version="1.0"?><Workbook/>'))
await reject(Buffer.from([0x50, 0x4b, 3, 4]))
await reject(original, 'XLS_FILE_INVALID', { ...DEFAULT_OFFICE_CONVERSION_LIMITS }, 'renamed.xlsx')
await reject(original.subarray(0, 300))
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxInputBytes: original.length - 1 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxWorksheets: 1 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxRows: 4 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxColumns: 7 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxContentCells: 3 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxStyledCells: 2 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxStyleDefinitions: 1 })
await reject(original, 'CONVERSION_RESOURCE_LIMIT', { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxXmlBytes: 100 })
// Reject encrypted BIFF before handing the payload to SheetJS.
await reject(rewriteXlsStream(original, stream => {
  for (let offset = 0; offset < stream.length; offset += 4 + stream.readUInt16LE(offset + 2)) {
    if (stream.readUInt16LE(offset) === 0x0042) { stream.writeUInt16LE(0x002f, offset); return stream }
  }
  throw new Error('Missing CODEPAGE record')
}))
// Reject CFB files without the root Workbook stream (eg DOC or encrypted OOXML).
const compound = XLSX.CFB as unknown as {
  utils: { cfb_new(): unknown; cfb_add(cfb: unknown, name: string, data: Buffer): void }
  write(cfb: unknown, options: { type: 'buffer' }): Buffer
}
const other = compound.utils.cfb_new()
compound.utils.cfb_add(other, 'WordDocument', Buffer.from('not an Excel workbook'))
await reject(compound.write(other, { type: 'buffer' }))
console.log(`XLS import passed: ${count} cases; BIFF8/5, formula tokens, leading zeros, dates, multiline, merges, hidden dimensions, Yjs/XLSX roundtrip, invalid/encrypted files and budgets.`)
