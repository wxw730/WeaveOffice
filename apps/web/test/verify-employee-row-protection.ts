import assert from 'node:assert/strict'
import * as Y from 'yjs'
import ExcelJS from 'exceljs'
import { importXlsxWorkbook, encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsx } from '@weaveoffice/spreadsheet-export'
import { createBlankWorkbook } from '../src/features/collaborative-sheet/data/blank-workbook.js'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'
import {
  columnName, disableEmployeeProtection, employeeProtectionColumn, enableEmployeeProtection,
  inspectEmployeeProtection, isEmployeeProtectionRule,
} from '../src/features/collaborative-sheet/services/employee-row-protection.js'
import { resolveSpreadsheetProtectedRangeReadAccess } from '@weaveoffice/shared'

let passed = 0
function scenario(name: string, run: () => void) { run(); passed++; console.log(`PASS ${name}`) }
function fixture(rows: Array<Array<string | number | boolean | null>> = [['工号', '工号', '内容'], ['A001', 'B002', '甲'], ['B002', 'A001', '乙'], ['A001', null, '丙']]) {
  const data = createBlankWorkbook('employee-test')
  data.sheets['sheet-1']!.rowCount = 12
  data.sheets['sheet-1']!.columnCount = 6
  const model = createLocalCollaborativeWorkbook(data), sheet = model.getSheet('sheet-1')!
  for (const [row, values] of rows.entries()) for (const [column, v] of values.entries()) {
    if (v !== null) sheet.setCell(row, column, { v })
  }
  return { model, sheet }
}

scenario('duplicate headers use position labels and ignore unused style-only columns', () => {
  const { model, sheet } = fixture()
  try {
    sheet.setCell(9, 5, { s: { bg: { rgb: '#ff0000' } } })
    const inspection = inspectEmployeeProtection('sheet-1', sheet)
    assert.deepEqual(inspection.columns, [{ index: 0, label: '工号（第1列）' }, { index: 1, label: '工号（第2列）' }, { index: 2, label: '内容' }])
    assert.equal(inspection.dataRowCount, 3)
    assert.equal(columnName(0), 'A'); assert.equal(columnName(25), 'Z'); assert.equal(columnName(26), 'AA')
  } finally { model.destroy() }
})

for (const value of ['', '   ', '#REF!', '#NAME?']) scenario(`invalid header ${JSON.stringify(value)} makes no partial changes`, () => {
  const { model, sheet } = fixture()
  try {
    sheet.setCell(0, 1, { v: value })
    const before = Y.encodeStateAsUpdate(model.document)
    assert.throws(() => enableEmployeeProtection(model, 'sheet-1', 0, 'owner'), /表头为空|正常值/u)
    assert.deepEqual(Y.encodeStateAsUpdate(model.document), before)
  } finally { model.destroy() }
})

scenario('formula headers and employee IDs are rejected instead of granting cached identities', () => {
  const { model, sheet } = fixture()
  try {
    sheet.setCell(0, 0, { f: '="工号"', v: '工号' })
    assert.throws(() => inspectEmployeeProtection('sheet-1', sheet), /不能使用公式/u)
    sheet.setCell(0, 0, { v: '工号' }); sheet.setCell(1, 0, { f: '="A001"' })
    assert.throws(() => enableEmployeeProtection(model, 'sheet-1', 0, 'owner'), /不能使用公式/u)
    assert.equal(sheet.getPermissionRules().length, 0)
  } finally { model.destroy() }
})

scenario('all used columns require a header, including gaps before the last populated column', () => {
  const { model, sheet } = fixture([['工号', null, '内容'], ['A001', null, '值']])
  try { assert.throws(() => inspectEmployeeProtection('sheet-1', sheet), /第2列/u) } finally { model.destroy() }
})

scenario('header must have data; numeric zero and boolean header values are not blank', () => {
  const { model, sheet } = fixture([[0, false, '内容']])
  try {
    assert.throws(() => inspectEmployeeProtection('sheet-1', sheet), /一行数据/u)
    sheet.setCell(1, 0, { v: 'A001' })
    assert.deepEqual(inspectEmployeeProtection('sheet-1', sheet).columns.map(item => item.label), ['0', 'false', '内容'])
  } finally { model.destroy() }
})

for (const merge of [
  { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
  { startRow: 1, endRow: 2, startColumn: 2, endColumn: 2 },
  { startRow: 1, endRow: 1, startColumn: 0, endColumn: 1 },
]) scenario(`unsafe merge ${JSON.stringify(merge)} is rejected atomically`, () => {
  const { model, sheet } = fixture()
  try {
    sheet.addMerges([merge])
    assert.throws(() => enableEmployeeProtection(model, 'sheet-1', 0, 'owner'), /合并单元格/u)
    assert.equal(sheet.getPermissionRules().length, 0)
  } finally { model.destroy() }
})

scenario('safe horizontal merges not touching the employee column survive enable/disable', () => {
  const { model, sheet } = fixture()
  try {
    sheet.addMerges([{ startRow: 1, endRow: 1, startColumn: 1, endColumn: 2 }])
    enableEmployeeProtection(model, 'sheet-1', 0, 'owner')
    disableEmployeeProtection(model, 'sheet-1')
    assert.equal(sheet.getMergeRanges().length, 1)
  } finally { model.destroy() }
})

scenario('each physical row has exactly one native rule; repeated IDs, header and blank tail are correct', () => {
  const { model, sheet } = fixture()
  try {
    const cellData = model.toWorkbookData().sheets['sheet-1']!.cellData
    let updates = 0
    model.document.on('update', () => { updates++ })
    enableEmployeeProtection(model, 'sheet-1', 0, 'owner')
    assert.equal(updates, 1)
    assert.equal(employeeProtectionColumn(sheet), 0)
    for (let row = 0; row < 12; row++) for (let col = 0; col < 6; col++) {
      const containing = sheet.getPermissionRules().filter(rule => sheet.getPermissionRuleRanges(rule).some(range =>
        row >= range.startRow && row <= range.endRow && col >= range.startColumn && col <= range.endColumn))
      assert.equal(containing.length, 1)
      const rule = containing[0]!
      for (const userId of ['owner', 'A001', 'B002', 'stranger']) {
        const canView = resolveSpreadsheetProtectedRangeReadAccess({ ...rule, currentUserId: userId, canManage: userId === 'owner', allowCopy: true }).canView
        assert.equal(canView, userId === 'owner' || row === 0 || (row === 1 || row === 3 ? userId === 'A001' : row === 2 && userId === 'B002'))
      }
    }
    assert.deepEqual(model.toWorkbookData().sheets['sheet-1']!.cellData, cellData)
    assert.throws(() => enableEmployeeProtection(model, 'sheet-1', 0, 'owner'), /已开启/u)
    assert.equal(updates, 1)
    disableEmployeeProtection(model, 'sheet-1')
    assert.equal(updates, 2)
    assert.equal(sheet.getPermissionRules().length, 0)
    assert.deepEqual(model.toWorkbookData().sheets['sheet-1']!.cellData, cellData)
  } finally { model.destroy() }
})

scenario('letter IDs, leading zeros, rich text and safe integer IDs keep their actual identity', () => {
  const { model, sheet } = fixture([['工号', '值'], ['00123', '甲'], [123, '乙'], ['Abc_1', '丙']])
  try {
    sheet.setCell(4, 0, { p: { id: 'rich', body: { dataStream: 'ZZ99\r\n' } } })
    enableEmployeeProtection(model, 'sheet-1', 0, 'owner')
    assert.deepEqual(sheet.getPermissionRules().flatMap(rule => rule.editSubjects.map(subject => subject.id)).sort(), ['00123', '123', 'Abc_1', 'ZZ99'])
  } finally { model.destroy() }
})

scenario('invalid or empty employee columns do not produce partial permissions', () => {
  for (const value of ['has space', 'x'.repeat(37), 1.5, '']) {
    const { model, sheet } = fixture([['工号', '值'], [value, '数据']])
    try {
      assert.throws(() => enableEmployeeProtection(model, 'sheet-1', 0, 'owner'), /有效工号/u)
      assert.equal(sheet.getPermissionRules().length, 0)
    } finally { model.destroy() }
  }
})

scenario('snapshot/reconnect preserves managed rules; disabling never removes unrelated manual rules', () => {
  const { model, sheet } = fixture()
  let clone: ReturnType<typeof createLocalCollaborativeWorkbook> | undefined
  try {
    enableEmployeeProtection(model, 'sheet-1', 1, 'owner')
    const ydoc = new Y.Doc(); Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(model.document))
    clone = createLocalCollaborativeWorkbook(undefined, ydoc)
    const other = clone.getSheet('sheet-1')!
    assert.equal(employeeProtectionColumn(other), 1)
    const manual = { ...sheet.getPermissionRules()[0]!, nativeRuleId: 'manual', permissionId: 'manual', ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }] }
    other.setPermissionRule(manual)
    disableEmployeeProtection(clone, 'sheet-1')
    assert.equal(other.getPermissionRules().length, 1)
    assert.equal(isEmployeeProtectionRule(other.getPermissionRules()[0]!), false)
    assert.throws(() => inspectEmployeeProtection('sheet-1', other), /已有保护/u)
  } finally { model.destroy(); clone?.destroy() }
})

scenario('formatted integer employee IDs preserve displayed leading zeros without changing cell values', () => {
  const { model, sheet } = fixture([['工号', '内容'], [123, '甲']])
  try {
    enableEmployeeProtection(model, 'sheet-1', 0, 'owner', () => '000123')
    assert.deepEqual(sheet.getPermissionRules().flatMap(rule => rule.editSubjects.map(subject => subject.id)), ['000123'])
    assert.equal(sheet.getCell(1, 0)!.v, 123)
  } finally { model.destroy() }
})

scenario('conflicting concurrent owner configurations fail closed until an explicit disable', () => {
  const first = fixture(), otherDoc = new Y.Doc()
  Y.applyUpdate(otherDoc, Y.encodeStateAsUpdate(first.model.document))
  const second = createLocalCollaborativeWorkbook(undefined, otherDoc)
  try {
    enableEmployeeProtection(first.model, 'sheet-1', 0, 'owner')
    enableEmployeeProtection(second, 'sheet-1', 1, 'owner')
    Y.applyUpdate(first.model.document, Y.encodeStateAsUpdate(second.document))
    assert.equal(employeeProtectionColumn(first.sheet), -1)
    assert.equal(inspectEmployeeProtection('sheet-1', first.sheet).enabled, true)
    disableEmployeeProtection(first.model, 'sheet-1')
    assert.equal(employeeProtectionColumn(first.sheet), undefined)
  } finally { first.model.destroy(); second.destroy() }
})

{
  const source = new ExcelJS.Workbook(), worksheet = source.addWorksheet('重复表头与多行工号')
  worksheet.addRows([['工号', '工号', '内容'], ['ignored', 'A001', '甲'], ['ignored', 'B002', '乙'], ['ignored', 'A001', '丙']])
  worksheet.getCell('D20').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } }
  const imported = await importXlsxWorkbook(new Uint8Array(await source.xlsx.writeBuffer()), { fileName: '工号防护.xlsx' })
  const ydoc = new Y.Doc(); Y.applyUpdate(ydoc, encodeInitialWorkbookUpdate(imported.workbook, imported.features))
  const model = createLocalCollaborativeWorkbook(undefined, ydoc), sheetId = model.sheetOrder.get(0)!
  try {
    const sheet = model.getSheet(sheetId)!
    assert.equal(inspectEmployeeProtection(sheetId, sheet).columns[1]!.label, '工号（第2列）')
    enableEmployeeProtection(model, sheetId, 1, 'owner')
    const update = Y.encodeStateAsUpdate(model.document)
    assert.throws(() => decodeCollaborativeWorkbookUpdateWithFeatures(update, { currentUserId: 'A001', isOwner: false }), /无权查看/u)
    const owner = decodeCollaborativeWorkbookUpdateWithFeatures(update, { currentUserId: 'owner', isOwner: true })
    const exported = await exportWorkbookToXlsx(owner.workbook)
    const reimported = await importXlsxWorkbook(exported, { fileName: '工号防护导出.xlsx' })
    const result = reimported.workbook.sheets[reimported.workbook.sheetOrder[0]!]!
    assert.equal(result.cellData?.[1]?.[1]?.v, 'A001')
    assert.equal(result.cellData?.[3]?.[1]?.v, 'A001')
    assert.equal((result.cellData?.[19]?.[3]?.s as { bg?: { rgb: string } })?.bg?.rgb, '#FF0000')
    passed++; console.log('PASS real XLSX import → protection → existing export-view check → XLSX export/reimport preserves data and blank styles')
  } finally { model.destroy() }
}

scenario('thousands of unique employees produce one atomic batch without overlap or an update per row', () => {
  const data = createBlankWorkbook('employee-scale'), nativeSheet = data.sheets['sheet-1']!
  nativeSheet.rowCount = 3005
  nativeSheet.cellData = { 0: { 0: { v: '工号' }, 1: { v: '内容' } } }
  for (let index = 1; index <= 3000; index++) nativeSheet.cellData[index] = { 0: { v: `U${index}` }, 1: { v: index } }
  const model = createLocalCollaborativeWorkbook(data)
  try {
    let updates = 0
    model.document.on('update', () => { updates++ })
    const start = performance.now()
    enableEmployeeProtection(model, 'sheet-1', 0, 'owner')
    const duration = Math.round(performance.now() - start)
    assert.equal(model.getSheet('sheet-1')!.getPermissionRules().length, 6002)
    assert.equal(updates, 1)
    disableEmployeeProtection(model, 'sheet-1')
    assert.equal(updates, 2)
    console.log(`3000 employees: model enable ${duration} ms (not a browser capacity guarantee).`)
  } finally { model.destroy() }
})

console.log(`Employee row protection passed: ${passed} scenarios.`)
