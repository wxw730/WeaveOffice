import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'
import { encodeInitialWorkbookUpdate, importXlsxWorkbook } from '@weaveoffice/spreadsheet-import'
import {
  decodeCollaborativeWorkbookUpdateWithFeatures,
  exportWorkbookToXlsxWithFeatures,
} from '@weaveoffice/spreadsheet-export'
import { createDateSystemFixture, fixtureDateSerial } from '../../../packages/spreadsheet-import/test/date-system-fixture'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook'

async function verifyDateSystem(date1904: boolean): Promise<void> {
  const data = await createDateSystemFixture(date1904)
  const imported = await importXlsxWorkbook(data, { fileName: 'date-system.xlsx' })
  const dateSystem = date1904 ? 'date1904' : 'date1900'
  const serial = fixtureDateSerial(date1904)
  assert.equal(imported.workbook.dateSystem, dateSystem)
  assert.deepEqual(imported.warnings, [])
  const sheetId = imported.workbook.sheetOrder[0]!
  const cells = imported.workbook.sheets[sheetId]!.cellData!
  assert.equal(cells[0]?.[0]?.v, serial)
  assert(Math.abs(Number(cells[0]?.[1]?.v) - serial - 12.5 / 24) < 1e-8)
  assert.equal(cells[1]?.[0]?.v, 44836)
  assert.equal(cells[2]?.[0]?.v, '2026-10-03')
  assert.equal(cells[3]?.[0]?.v, 0.5)
  assert.equal(cells[4]?.[0]?.v, 2.5)
  assert.equal(cells[1]?.[1]?.f, '=DATE(2026,10,3)')
  const thresholds = { formula1: String(serial - 2), formula2: String(serial + 28) }
  const rule = imported.features.sheets[sheetId]?.dataValidations?.[0]
  assert(rule)
  assert.equal(rule.formula1, thresholds.formula1)
  assert.equal(rule.formula2, thresholds.formula2)

  const update = encodeInitialWorkbookUpdate(imported.workbook, imported.features)
  const first = createLocalCollaborativeWorkbook()
  const second = createLocalCollaborativeWorkbook()
  try {
    for (const model of [first, second]) {
      Y.applyUpdate(model.document, update)
      assert.equal(model.toWorkbookData().dateSystem, dateSystem)
      assert.equal(model.getSheet(sheetId)?.getDataValidationRules()[0]?.formula1, thresholds.formula1)
    }
    // Only the cell update travels; workbook metadata stays constant.
    const before = Y.encodeStateVector(second.document)
    const sheet = first.getSheet(sheetId)!
    sheet.setCell(0, 0, { ...sheet.getCell(0, 0), v: serial + 1 })
    Y.applyUpdate(second.document, Y.encodeStateAsUpdate(first.document, before))
    assert.equal(second.getSheet(sheetId)?.getCell(0, 0)?.v, serial + 1)
    assert.equal(second.toWorkbookData().dateSystem, dateSystem)

    const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(Y.encodeStateAsUpdate(second.document))
    assert.equal(decoded.workbook.dateSystem, dateSystem)
    assert.equal(decoded.features.sheets[sheetId]?.dataValidations?.[0]?.formula1, thresholds.formula1)
    const result = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features)
    assert.deepEqual(result.warnings, [])
    const zip = await JSZip.loadAsync(result.data)
    const xml = await zip.file('xl/worksheets/sheet1.xml')?.async('string')
    assert(xml)
    assert(xml.includes(`<formula1>${thresholds.formula1}</formula1>`))
    assert(xml.includes(`<formula2>${thresholds.formula2}</formula2>`))
    const output = new ExcelJS.Workbook()
    const buffer = new ArrayBuffer(result.data.byteLength)
    new Uint8Array(buffer).set(result.data)
    await output.xlsx.load(buffer)
    assert.equal(output.properties.date1904 === true, date1904)
    const exportedSheet = output.worksheets[0]!
    assert.equal((exportedSheet.getCell('A1').value as Date).toISOString(), '2026-10-04T00:00:00.000Z')
    assert.equal((exportedSheet.getCell('B1').value as Date).toISOString(), '2026-10-03T12:30:00.000Z')
    assert.equal(exportedSheet.getCell('A2').value, 44836)
    assert.equal(exportedSheet.getCell('A3').value, '2026-10-03')
    assert.equal(exportedSheet.getCell('B2').formula, 'DATE(2026,10,3)')
    assert.equal(exportedSheet.getCell('B3').formula, 'YEAR(A1)')
    assert.equal((output.worksheets[1]!.getCell('A1').value as Date).toISOString(), '2026-10-03T00:00:00.000Z')

    // Reimport the exported file to catch double shifts (including time/duration).
    const reimported = await importXlsxWorkbook(result.data, { fileName: 'roundtrip.xlsx' })
    const reimportedId = reimported.workbook.sheetOrder[0]!
    assert.equal(reimported.workbook.dateSystem, dateSystem)
    assert.equal(reimported.workbook.sheets[reimportedId]?.cellData?.[0]?.[0]?.v, serial + 1)
    assert.equal(reimported.workbook.sheets[reimportedId]?.cellData?.[3]?.[0]?.v, 0.5)
    assert.equal(reimported.workbook.sheets[reimportedId]?.cellData?.[4]?.[0]?.v, 2.5)
    assert.equal(reimported.features.sheets[reimportedId]?.dataValidations?.[0]?.formula1, thresholds.formula1)
    assert.equal(reimported.features.sheets[reimportedId]?.dataValidations?.[0]?.formula2, thresholds.formula2)

    if (!date1904) {
      // Existing/new native workbooks without the optional field keep 1900.
      second.workbookMeta.delete('dateSystem')
      const legacy = decodeCollaborativeWorkbookUpdateWithFeatures(Y.encodeStateAsUpdate(second.document))
      assert.equal(legacy.workbook.dateSystem, undefined)
      const exported = await exportWorkbookToXlsxWithFeatures(legacy.workbook, legacy.features)
      const loaded = await importXlsxWorkbook(exported.data, { fileName: 'default.xlsx' })
      assert.equal(loaded.workbook.dateSystem, 'date1900')
      assert.equal(loaded.workbook.sheets[loaded.workbook.sheetOrder[0]!]!.cellData?.[0]?.[0]?.v, serial + 1)
    }
    second.workbookMeta.set('dateSystem', 'invalid-date-system')
    assert.throws(() => decodeCollaborativeWorkbookUpdateWithFeatures(Y.encodeStateAsUpdate(second.document)), /日期系统无效/u)
  } finally {
    first.destroy()
    second.destroy()
  }
}

await verifyDateSystem(false)
await verifyDateSystem(true)
console.log('Spreadsheet date-system verification passed: 1900/1904 import, Yjs metadata and incremental edits, export/reimport, date validation, formulas, datetime, numeric/text/time/duration controls and legacy defaults.')
