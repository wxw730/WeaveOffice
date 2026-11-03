import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { encodeInitialWorkbookUpdate, importXlsxWorkbook } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '@weaveoffice/spreadsheet-export'
import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { createDocumentExporter } from '@weaveoffice/document-export'

import { createBlankDocument } from '../src/features/collaborative-document/data/blank-document.js'

const families = ['楷体', 'KaiTi', '仿宋', 'FangSong', '黑体', 'SimHei', '等线', 'DengXian',
  '微软雅黑', 'Microsoft YaHei', 'Calibri', 'Cambria', 'Consolas', 'Segoe UI']
const source = new ExcelJS.Workbook()
const sheet = source.addWorksheet('Windows 字体')
for (const [index, name] of families.entries()) {
  sheet.getCell(index + 1, 1).value = `字体 ${name}`
  sheet.getCell(index + 1, 1).font = { name, size: 12 }
  sheet.getCell(index + 1, 2).font = { name, size: 12 } // Styled blank cells too.
}
const imported = await importXlsxWorkbook(new Uint8Array(await source.xlsx.writeBuffer()), { fileName: 'Windows-fonts.xlsx' })
const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(encodeInitialWorkbookUpdate(imported.workbook, imported.features))
const exported = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features)
const output = new ExcelJS.Workbook()
const buffer = new ArrayBuffer(exported.data.byteLength)
new Uint8Array(buffer).set(exported.data)
await output.xlsx.load(buffer)
for (const [index, name] of families.entries()) {
  assert.equal(output.worksheets[0]!.getCell(index + 1, 1).font.name, name)
  assert.equal(output.worksheets[0]!.getCell(index + 1, 2).font.name, name)
  assert.equal(output.worksheets[0]!.getCell(index + 1, 1).value, `字体 ${name}`)
}

const document = createBlankDocument('windows-fonts')
const text = families.join(' / ')
document.body!.dataStream = `${text}\r\n`
document.body!.paragraphs![0]!.startIndex = text.length
document.body!.sectionBreaks![0]!.startIndex = text.length + 1
let offset = 0
document.body!.textRuns = families.map(ff => {
  const st = offset
  offset += ff.length + 3
  return { st, ed: st + ff.length, ts: { ff } }
})
const update = encodeInitialDocumentUpdate(document)
const exporter = createDocumentExporter({ async load() { return update } })
const docx = await exporter.exportDocx('windows-fonts')
const roundtrip = await createDocxImporter().importDocx(docx, { documentId: 'windows-fonts-roundtrip', fileName: 'Windows-fonts.docx' })
const actual = new Set(roundtrip.document.body?.textRuns?.map(run => run.ts?.ff))
for (const name of families) assert(actual.has(name), `DOCX lost font name: ${name}`)
console.log(`Windows font names verified through XLSX → Yjs → XLSX (including blank styles) and Word → Yjs → DOCX → Word: ${families.length} names each, without alias replacement.`)
