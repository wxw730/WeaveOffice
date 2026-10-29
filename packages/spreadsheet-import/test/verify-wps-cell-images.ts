import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import type { ICellData, IDocDrawingBase, IStyleData } from '@univerjs/core'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'
import { DEFAULT_OFFICE_CONVERSION_LIMITS, OfficeConversionError, parseDocumentFileSource } from '@weaveoffice/shared'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '@weaveoffice/spreadsheet-export'

import { encodeInitialWorkbookUpdate, importXlsxWorkbook } from '../src/index.js'
import { parseWpsImageFormula } from '../src/wps-cell-images.js'
import { createWpsCellImageFixture, WPS_TEST_IMAGE_ID } from './wps-cell-image-fixture.js'

let checks = 0
const options = { fileName: 'WPS-单元格图片.xlsx' }
const fixture = await createWpsCellImageFixture()
const owner = { currentUserId: 'test-owner', isOwner: true }
const drawing = (cell: ICellData | undefined) => {
  assert.ok(cell?.p)
  assert.equal(cell.f, undefined)
  assert.equal(cell.p.body?.customBlocks?.length, 1)
  assert.ok(cell.p.documentStyle?.pageSize, 'The native cell-image interceptor requires pageSize')
  const id = cell.p.drawingsOrder?.[0]
  assert.ok(id)
  const image = cell.p.drawings?.[id]
  assert.ok(image)
  const picture = image as IDocDrawingBase & {
    source: string; imageSourceType: string
    docTransform: IDocDrawingBase['docTransform'] & { size: { width: number; height: number } }
  }
  assert.equal(typeof picture.source, 'string')
  assert.ok(picture.docTransform.size.width > 0 && picture.docTransform.size.height > 0)
  return picture
}

const actual = await importXlsxWorkbook(new Uint8Array(await readFile(new URL('../../../excel-demo/内嵌图片.xlsx', import.meta.url))), {
  fileName: '内嵌图片.xlsx',
})
const actualSheet = actual.workbook.sheets[actual.workbook.sheetOrder[0]!]!
const actualImage = drawing(actualSheet.cellData?.[0]?.[0])
assert.equal(actual.imageFiles.length, 1)
assert.equal(actual.warnings.length, 0)
assert.equal(actualImage.imageSourceType, 'UUID')
assert.ok(parseDocumentFileSource(String(actualImage.source)))
assert.equal(actualSheet.rowData?.[0]?.h, 94)
assert.equal(actualSheet.columnData?.[0]?.w, 106)
checks++

const imported = await importXlsxWorkbook(fixture, options)
const sheet = imported.workbook.sheets[imported.workbook.sheetOrder[0]!]!
const second = imported.workbook.sheets[imported.workbook.sheetOrder[1]!]!
const first = drawing(sheet.cellData?.[0]?.[0])
const reused = [drawing(sheet.cellData?.[1]?.[1]), drawing(sheet.cellData?.[3]?.[3]), drawing(second.cellData?.[0]?.[0])]
assert.equal(imported.imageFiles.length, 1, 'Floating images and repeated cell references share the same media/fileId')
assert.ok(reused.every(image => image.source === first.source))
assert.equal(new Set([first, ...reused].map(image => image.drawingId)).size, 4)
assert.ok(first.docTransform.size.width <= sheet.columnData![0]!.w! - 4)
assert.ok(first.docTransform.size.height <= sheet.rowData![0]!.h! - 4)
assert.equal(first.docTransform.size.width / first.docTransform.size.height, 2)
const imageStyle = sheet.cellData?.[0]?.[0]?.s as IStyleData
assert.equal(imageStyle.bg?.rgb, '#FFE699')
assert.equal(imageStyle.bd?.b?.cl.rgb, '#000000')
assert.equal(imageStyle.ht, 2)
assert.equal(imageStyle.vt, 2)
assert.deepEqual(sheet.mergeData, [{ startRow: 3, endRow: 4, startColumn: 3, endColumn: 4 }])
assert.equal(sheet.rowData?.[0]?.h, 80)
assert.equal(sheet.columnData?.[0]?.w, 117)
assert.equal(sheet.rowData?.[3]?.ah, undefined, 'Cached DISPIMG formula text must not inflate automatic row heights')
assert.equal(sheet.cellData?.[1]?.[8]?.f, '=SUM(1,2)')
assert.equal(sheet.cellData?.[1]?.[9]?.v, `=DISPIMG("${WPS_TEST_IMAGE_ID}",1)`)
assert.match(sheet.cellData?.[1]?.[6]?.f ?? '', /DISPIMG/u)
assert.match(sheet.cellData?.[1]?.[7]?.f ?? '', /missing/u)
assert.match(sheet.cellData?.[1]?.[10]?.f ?? '', /^=IF/u)
assert.ok(imported.warnings.length > 0)
checks++

const update = encodeInitialWorkbookUpdate(imported.workbook, imported.features)
const a = new Y.Doc(), b = new Y.Doc()
try {
  Y.applyUpdate(a, update)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(Y.encodeStateAsUpdate(b), owner)
  const restoredSheet = decoded.workbook.sheets[decoded.workbook.sheetOrder[0]!]!
  assert.deepEqual(restoredSheet.cellData?.[0]?.[0]?.p, sheet.cellData?.[0]?.[0]?.p)
  const exported = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features, {
    async resolveImage(source) {
      const reference = parseDocumentFileSource(source)
      const file = imported.imageFiles.find(file => file.fileId === reference?.fileId)
      return file ? { bytes: file.body, contentType: file.contentType } : undefined
    },
  })
  const workbook = new ExcelJS.Workbook()
  const exportedBuffer = new ArrayBuffer(exported.data.byteLength)
  new Uint8Array(exportedBuffer).set(exported.data)
  await workbook.xlsx.load(exportedBuffer)
  assert.equal(workbook.worksheets[0]!.getImages().length, 4, 'Three converted cells plus one original floating image')
  assert.equal(workbook.worksheets[1]!.getImages().length, 1)
  assert.ok(workbook.worksheets[0]!.getCell('A1').value === null)
  assert.equal(workbook.worksheets[0]!.getCell('I2').formula, 'SUM(1,2)')
  const reimported = await importXlsxWorkbook(exported.data, options)
  assert.equal(Object.values(reimported.features.sheets).flatMap(sheet => sheet.images ?? []).length, 5)
  checks++
} finally { a.destroy(); b.destroy() }

for (const formula of [
  `DISPIMG("${WPS_TEST_IMAGE_ID}",1)`, `=_xlfn.DISPIMG("${WPS_TEST_IMAGE_ID}",1)`,
  `  dispimg ( "${WPS_TEST_IMAGE_ID}" , 1 )  `,
]) { assert.equal(parseWpsImageFormula(formula), WPS_TEST_IMAGE_ID); checks++ }
for (const formula of [
  `DISPIMG("${WPS_TEST_IMAGE_ID}",2)`, 'DISPIMG(A1,1)', 'DISPIMG("id",1)+1',
  'IF(TRUE,DISPIMG("id",1),0)', 'DISPIMG("id",1,2)', 'SUM(1,2)',
]) { assert.equal(parseWpsImageFormula(formula), undefined); checks++ }

async function variant(change: (zip: JSZip) => void | Promise<void>, converted: boolean, withWarning = true): Promise<void> {
  const zip = await JSZip.loadAsync(fixture)
  await change(zip)
  const result = await importXlsxWorkbook(await zip.generateAsync({ type: 'uint8array' }), options)
  const cell = result.workbook.sheets[result.workbook.sheetOrder[0]!]!.cellData?.[0]?.[0]
  assert.equal(!!cell?.p?.drawingsOrder?.length, converted)
  if (!converted) assert.match(cell?.f ?? '', /DISPIMG/u)
  if (withWarning) assert.ok(result.warnings.some(value => /WPS|DISPIMG/u.test(value)))
  checks++
}
const relPath = 'xl/_rels/cellimages.xml.rels'
for (const target of ['https://example.invalid/image.png', '//example.invalid/image.png', '../../../outside.png', 'file:///image.png', '../styles.xml', 'media%5Cimage1.png']) {
  await variant(async zip => {
    zip.file(relPath, (await zip.file(relPath)!.async('string')).replace('media/image1.png', target))
  }, false)
}
await variant(async zip => {
  zip.file(relPath, (await zip.file(relPath)!.async('string')).replace('Target=', 'TargetMode="External" Target='))
}, false)
await variant(zip => { zip.remove('xl/cellimages.xml') }, false)
await variant(zip => { zip.remove(relPath) }, false)
await variant(zip => { zip.remove('xl/media/image1.png') }, false)
await variant(async zip => {
  const xml = await zip.file('xl/cellimages.xml')!.async('string')
  const picture = /<wps:cellImage>.*?<\/wps:cellImage>/su.exec(xml)![0]
  zip.file('xl/cellimages.xml', xml.replace('</wps:cellImages>', `${picture}</wps:cellImages>`))
}, false)
await variant(zip => { zip.file('xl/cellimages.xml', '<broken>') }, false)
await variant(async zip => {
  zip.file('xl/cellimages.xml', (await zip.file('xl/cellimages.xml')!.async('string')).replace('<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE cellImages [<!ENTITY test SYSTEM "https://example.invalid/external">]>'))
}, false)
await variant(async zip => {
  zip.file(relPath, (await zip.file(relPath)!.async('string')).replace('media/image1.png', '/xl/media/image1.png'))
}, true)
await variant(async zip => {
  zip.file(relPath, (await zip.file(relPath)!.async('string')).replace('media/image1.png', 'media/../media/image1.png'))
}, true)

for (const limits of [
  { maxImageBytes: 1 }, { maxImageTotalBytes: 1 }, { maxImages: 0 }, { maxXmlBytes: 100 }, { maxXmlDepth: 2 },
]) {
  await assert.rejects(() => importXlsxWorkbook(fixture, {
    ...options, limits: { ...DEFAULT_OFFICE_CONVERSION_LIMITS, ...limits },
  }), error => error instanceof OfficeConversionError && error.code === 'CONVERSION_RESOURCE_LIMIT')
  checks++
}
console.log(`WPS cell-image import verification passed: ${checks} scenarios; actual workbook, deduplicated media, shared formulas, styles/merges, native cells, Yjs recovery, floating-image export/reimport, unsupported formulas, XML/relationship safety and resource limits.`)
