import assert from 'node:assert/strict'

import type { IWorkbookData, LocaleType } from '@univerjs/core'
import ExcelJS from 'exceljs'
import * as Y from 'yjs'

import {
  createSpreadsheetExporter,
  decodeCollaborativeWorkbookUpdate,
  SpreadsheetExportError,
} from '@weaveoffice/spreadsheet-export'
import { encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'

const workbook: IWorkbookData = {
  id: 'export-verification',
  name: '导出验证',
  appVersion: '0.1.0',
  locale: 'zhCN' as LocaleType,
  styles: {},
  sheetOrder: ['sheet-1', 'sheet-2'],
  sheets: {
    'sheet-1': {
      id: 'sheet-1',
      name: '超过三十一字符并且包含/非法:字符的工作表名称验证',
      rowCount: 20,
      columnCount: 10,
      freeze: { startRow: 1, ySplit: 1, startColumn: 1, xSplit: 1 },
      mergeData: [
        { startRow: 2, endRow: 2, startColumn: 0, endColumn: 1 },
      ],
      rowData: { 0: { h: 40, ia: 0 }, 19: { h: 32, ia: 0 } },
      columnData: { 0: { w: 145 }, 9: { w: 89 } },
      cellData: {
        0: {
          0: {
            v: '项目',
            t: 1,
            s: {
              bl: 1,
              cl: { rgb: '#FFFFFF' },
              bg: { rgb: '#17735B' },
              tb: 3,
              bd: { b: { s: 1, cl: { rgb: '#000000' } } },
            },
          },
        },
        1: {
          0: { v: '设计', t: 1 },
          1: { v: 25, t: 2 },
          2: { v: 4, t: 2 },
          3: { f: '=B2*C2', s: { n: { pattern: '¥#,##0.00' } } },
        },
        2: { 0: { v: '合计', t: 1 } },
      },
    },
    'sheet-2': {
      id: 'sheet-2',
      name: '说明',
      hidden: 1,
      rowCount: 5,
      columnCount: 5,
      cellData: { 0: { 0: { v: '隐藏工作表', t: 1 } } },
    },
  },
}

async function verify(): Promise<void> {
  const update = encodeInitialWorkbookUpdate(workbook)
  const decoded = decodeCollaborativeWorkbookUpdate(update)
  assert.equal(decoded.sheets['sheet-1']?.cellData?.[1]?.[1]?.v, 25)
  assert.equal(decoded.sheets['sheet-1']?.cellData?.[1]?.[3]?.f, '=B2*C2')
  assert.deepEqual(decoded.sheets['sheet-1']?.freeze, {
    startRow: 1,
    ySplit: 1,
    startColumn: 1,
    xSplit: 1,
  })

  const legacyDocument = new Y.Doc()
  Y.applyUpdate(legacyDocument, update)
  legacyDocument.getMap('collaborationMeta').set('schemaVersion', 5)
  const legacyDecoded = decodeCollaborativeWorkbookUpdate(
    Y.encodeStateAsUpdate(legacyDocument),
  )
  assert.equal(legacyDecoded.sheets['sheet-1']?.cellData?.[1]?.[1]?.v, 25)
  legacyDocument.destroy()

  const exporter = createSpreadsheetExporter({
    async load(collaborationKey) {
      return collaborationKey === 'available' ? update : null
    },
  })
  const data = await exporter.exportXlsx('available')
  const exported = new ExcelJS.Workbook()
  const arrayBuffer = new ArrayBuffer(data.byteLength)
  new Uint8Array(arrayBuffer).set(data)
  await exported.xlsx.load(arrayBuffer)

  assert.equal(exported.worksheets.length, 2)
  const budget = exported.worksheets[0]
  const notes = exported.worksheets[1]
  assert(budget)
  assert(notes)
  assert.ok(budget.name.length <= 31)
  assert.doesNotMatch(budget.name, /[\\/*?:[\]]/u)
  assert.equal(notes.state, 'hidden')
  assert.equal(budget.getCell('B2').value, 25)
  assert.equal(budget.getCell('D2').formula, 'B2*C2')
  assert.equal(budget.getCell('D2').numFmt, '¥#,##0.00')
  assert.equal(budget.getCell('A1').font.bold, true)
  assert.equal(budget.getCell('A1').fill.type, 'pattern')
  assert.equal(budget.getCell('A1').alignment.wrapText, true)
  assert.equal(budget.getRow(1).height, 30)
  assert.equal(budget.getRow(20).height, 24)
  assert.equal(budget.getColumn(1).width, 20)
  assert.equal(budget.getColumn(10).width, 12)
  assert.deepEqual(budget.model.merges, ['A3:B3'])
  assert.equal(budget.views[0]?.state, 'frozen')
  if (budget.views[0]?.state === 'frozen') {
    assert.equal(budget.views[0].xSplit, 1)
    assert.equal(budget.views[0].ySplit, 1)
  }

  await assert.rejects(
    exporter.exportXlsx('empty'),
    (error: unknown) =>
      error instanceof SpreadsheetExportError &&
      error.code === 'XLSX_EXPORT_CONTENT_EMPTY',
  )

  console.log(
    'Spreadsheet export verification passed: Yjs decoding, values, formulas, styles, merges, dimensions, freeze panes, hidden sheets, and XLSX generation.',
  )
}

await verify()
