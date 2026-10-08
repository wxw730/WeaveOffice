import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { IDocumentData, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core'
import JSZip from 'jszip'
import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { decodeCollaborativeDocumentUpdate, exportDocumentToDocx } from '@weaveoffice/document-export'
import { importXlsxWorkbook, encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '@weaveoffice/spreadsheet-export'
import { parseDocumentFileSource } from '@weaveoffice/shared'

// Offline file/model checks. No API, MySQL or real object-storage writes.
const wordPath = 'word-demo/AUD-06-长文图文页眉页脚测试.docx'
const excelPath = 'excel-demo/AUD-08-两万格批量编辑与空白样式测试.xlsx'
const importer = createDocxImporter()
function wordContent(document: IDocumentData): unknown {
  return {
    body: document.body,
    tables: document.tableSource,
    drawings: document.drawings,
    headers: document.headers,
    footers: document.footers,
  }
}
function verifyWordFormatting(document: IDocumentData): void {
  for (const [text, size, colour, bold] of [
    ['红色粗体 16 号', 16, '#C00000', 1], ['蓝色下划线 12 号', 12, '#4472C4', undefined],
  ] as const) {
    const start = document.body?.dataStream.indexOf(text) ?? -1
    assert.ok(start >= 0)
    const run = document.body?.textRuns?.find(run => run.st <= start && run.ed >= start + text.length)
    assert.equal(run?.ts?.fs, size)
    assert.equal(run?.ts?.cl?.rgb, colour)
    if (bold) assert.equal(run?.ts?.bl, bold)
    else assert.equal(run?.ts?.ul?.s, 1)
  }
  for (const table of Object.values(document.tableSource ?? {})) {
    assert.equal(table.tableRows.length, 3)
    assert.equal(table.tableColumns.length, 2)
    assert.equal(table.tableRows[1]?.tableCells[1]?.backgroundColor?.rgb, '#FFF2CC')
  }
}
function sheetNamed(workbook: IWorkbookData, name: string): Partial<IWorksheetData> {
  const sheet = Object.values(workbook.sheets).find(sheet => sheet.name === name)
  assert.ok(sheet, `Missing worksheet ${name}`)
  return sheet
}
function style(workbook: IWorkbookData, sheet: Partial<IWorksheetData>, row: number, column: number): IStyleData {
  const cellStyle = sheet.cellData?.[row]?.[column]?.s
  const result = typeof cellStyle === 'string' ? workbook.styles[cellStyle] : cellStyle
  assert.ok(result, `Missing style ${sheet.name} ${row + 1}:${column + 1}`)
  return result
}
function verifyBulkSheet(workbook: IWorkbookData, name: string, withValues: boolean): void {
  const sheet = sheetNamed(workbook, name)
  let checked = 0
  for (let row = 1; row <= 2000; row++) for (let column = 0; column < 10; column++) {
    const cell = sheet.cellData?.[row]?.[column]
    assert.ok(cell, `Missing styled cell ${name} ${row + 1}:${column + 1}`)
    if (withValues) assert.equal(cell.v, (row - 1) * 10 + column + 1)
    else assert.ok(cell.v == null && !cell.f && !cell.p, 'Styled blanks must not acquire a value')
    const cellStyle = style(workbook, sheet, row, column)
    assert.equal(cellStyle.fs, 11)
    assert.equal(cellStyle.bg?.rgb, (row + 1) % 2 ? '#DDEBF7' : '#FFF2CC')
    assert.equal(cellStyle.n?.pattern, '0.00')
    assert.ok(cellStyle.bd?.t && cellStyle.bd.b && cellStyle.bd.l && cellStyle.bd.r)
    checked++
  }
  assert.equal(checked, 20000)
  assert.equal(sheet.cellData?.[1]?.[11]?.v, '选区外哨兵：不得变化')
}

const wordBytes = await readFile(wordPath)
await JSZip.loadAsync(wordBytes, { checkCRC32: true })
const importedWord = await importer.importDocx(wordBytes, { fileName: wordPath })
assert.deepEqual(importedWord.warnings, [])
assert.ok(importedWord.stats.characterCount > 50000)
assert.equal(importedWord.stats.tableCount, 3)
assert.equal(importedWord.stats.imageCount, 5)
verifyWordFormatting(importedWord.document)
for (const label of ['开头', '中间', '结尾']) assert.ok(importedWord.document.body?.dataStream.includes(`${label}-正文编辑区`))
assert.ok(importedWord.document.body?.dataStream.includes('AUD-06-END'))
const decodedWord = decodeCollaborativeDocumentUpdate(encodeInitialDocumentUpdate(importedWord.document))
assert.deepEqual(wordContent(decodedWord), wordContent(importedWord.document), 'DOCX → Yjs → model must preserve body and all segments')
const wordImages = new Map(importedWord.imageFiles.map(image => [image.fileId, image]))
const exportedWord = await exportDocumentToDocx(decodedWord, {
  async resolveImage(source) {
    const ref = parseDocumentFileSource(source)
    const image = ref ? wordImages.get(ref.fileId) : undefined
    return image ? { bytes: image.body, contentType: image.contentType } : undefined
  },
})
const reopenedWord = await importer.importDocx(exportedWord, { fileName: 'AUD-06-roundtrip.docx' })
assert.deepEqual(reopenedWord.warnings, [])
// Existing DOCX export appends an additional paragraph after each table. Keep all
// other hard breaks exact, and report this layout boundary rather than hiding it.
const sourceStream = decodedWord.body?.dataStream ?? ''
const reopenedStream = reopenedWord.document.body?.dataStream ?? ''
const withTableParagraphs = sourceStream.replaceAll('\x0f\r', '\x0f\r\r')
assert.ok(reopenedStream === sourceStream || reopenedStream === withTableParagraphs,
  'DOCX round trip changed text or line breaks outside the existing post-table paragraph boundary')
if (reopenedStream !== sourceStream) console.log('AUD-06 layout note: DOCX export adds one empty paragraph after each of the three tables; existing conversion boundary, not changed in this test task.')
assert.equal(reopenedWord.stats.tableCount, 3)
assert.equal(reopenedWord.stats.imageCount, 5)
verifyWordFormatting(reopenedWord.document)
for (const kind of ['headers', 'footers'] as const) {
  assert.deepEqual(Object.values(reopenedWord.document[kind] ?? {}).map(segment => segment.body.dataStream),
    Object.values(decodedWord[kind] ?? {}).map(segment => segment.body.dataStream))
}
console.log(`AUD-06 sample passed: ${importedWord.stats.characterCount} characters; ${importedWord.stats.paragraphCount} paragraphs; 3 tables; 5 image placements; body/header/footer Yjs and DOCX round trip.`)

const excelBytes = await readFile(excelPath)
await JSZip.loadAsync(excelBytes, { checkCRC32: true })
const importedExcel = await importXlsxWorkbook(excelBytes, { fileName: excelPath })
assert.deepEqual(importedExcel.warnings, [])
assert.equal(importedExcel.stats.sheetCount, 4)
assert.equal(importedExcel.imageFiles.length, 1)
verifyBulkSheet(importedExcel.workbook, '批量数值', true)
verifyBulkSheet(importedExcel.workbook, '空白样式', false)
const decodedExcel = decodeCollaborativeWorkbookUpdateWithFeatures(encodeInitialWorkbookUpdate(importedExcel.workbook, importedExcel.features))
verifyBulkSheet(decodedExcel.workbook, '批量数值', true)
verifyBulkSheet(decodedExcel.workbook, '空白样式', false)
const controls = sheetNamed(decodedExcel.workbook, '类型与图片')
assert.equal(controls.cellData?.[1]?.[1]?.v, 0)
assert.equal(controls.cellData?.[2]?.[1]?.v, false)
assert.ok(controls.cellData?.[3]?.[1]?.s)
assert.equal(controls.cellData?.[4]?.[1]?.p?.body?.dataStream, '第一行\r第二行\r第三行\r\n')
assert.equal(controls.cellData?.[5]?.[1]?.p?.body?.textRuns?.[0]?.ts?.bl, 1)
assert.equal(controls.cellData?.[7]?.[1]?.f, '=SUM(1,2)')
const excelImages = new Map(importedExcel.imageFiles.map(image => [image.fileId, image]))
const exportedExcel = await exportWorkbookToXlsxWithFeatures(decodedExcel.workbook, decodedExcel.features, {
  async resolveImage(source) {
    const ref = parseDocumentFileSource(source)
    const image = ref ? excelImages.get(ref.fileId) : undefined
    return image ? { bytes: image.body, contentType: image.contentType } : undefined
  },
})
assert.deepEqual(exportedExcel.warnings, [])
const reopenedExcel = await importXlsxWorkbook(exportedExcel.data, { fileName: 'AUD-08-roundtrip.xlsx' })
assert.deepEqual(reopenedExcel.warnings, [])
verifyBulkSheet(reopenedExcel.workbook, '批量数值', true)
verifyBulkSheet(reopenedExcel.workbook, '空白样式', false)
assert.equal(reopenedExcel.imageFiles.length, 1)
assert.equal(sheetNamed(reopenedExcel.workbook, '类型与图片').cellData?.[7]?.[1]?.f, '=SUM(1,2)')
console.log('AUD-08 sample passed: all 20,000 values and 20,000 styled blank cells checked after import, Yjs decoding and XLSX round trip; 0/false/hard breaks/rich text/formula/image preserved.')
