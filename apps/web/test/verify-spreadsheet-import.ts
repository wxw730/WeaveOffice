import assert from 'node:assert/strict'

import type { IStyleData } from '@univerjs/core'
import ExcelJS from 'exceljs'
import * as Y from 'yjs'

import {
  encodeInitialWorkbookUpdate,
  importXlsxWorkbook,
  SpreadsheetImportError,
} from '@weaveoffice/spreadsheet-import'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook'

async function createWorkbookFile(): Promise<Uint8Array> {
  const source = new ExcelJS.Workbook()
  const budget = source.addWorksheet('预算', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }],
  })

  budget.getCell('A1').value = '项目'
  budget.getCell('B1').value = '单价'
  budget.getCell('C1').value = '数量'
  budget.getCell('D1').value = '金额'
  budget.getCell('A2').value = '设计'
  budget.getCell('B2').value = 25
  budget.getCell('C2').value = 4
  budget.getCell('D2').value = { formula: 'B2*C2', result: 100 }
  budget.getCell('D2').numFmt = '¥#,##0.00'
  budget.getCell('A1').font = {
    bold: true,
    color: { argb: 'FFFFFFFF' },
  }
  budget.getCell('A1').fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF17735B' },
  }
  budget.getCell('A1').alignment = {
    horizontal: 'center',
    wrapText: true,
  }
  budget.getCell('A1').border = {
    bottom: { style: 'thin', color: { argb: 'FF000000' } },
  }
  budget.mergeCells('A3:B3')
  budget.getCell('A3').value = '合计'
  budget.getRow(1).height = 30
  budget.getColumn(1).width = 20
  budget.getRow(20).height = 24
  budget.getColumn(10).width = 12

  const notes = source.addWorksheet('说明')
  notes.getCell('A1').value = '从 Excel 导入'

  const buffer = await source.xlsx.writeBuffer()
  return new Uint8Array(buffer as unknown as ArrayBuffer)
}

async function verify(): Promise<void> {
  const data = await createWorkbookFile()
  const imported = await importXlsxWorkbook(data, {
    fileName: '年度预算.xlsx',
    workbookId: 'import-verification',
  })

  assert.equal(imported.workbook.name, '年度预算')
  assert.equal(imported.stats.sheetCount, 2)
  assert.equal(imported.stats.populatedCellCount, 10)
  assert.equal(imported.stats.warningCount, 0)

  const budgetId = imported.workbook.sheetOrder[0]
  assert(budgetId)
  const budget = imported.workbook.sheets[budgetId]
  assert(budget)
  assert.equal(budget.name, '预算')
  assert.equal(budget.cellData?.[1]?.[1]?.v, 25)
  assert.equal(budget.cellData?.[1]?.[3]?.f, '=B2*C2')
  assert.equal(budget.cellData?.[1]?.[3]?.v, undefined)
  assert.equal(budget.cellData?.[1]?.[3]?.t, undefined)
  assert.equal(budget.rowData?.[0]?.h, 40)
  assert.equal(budget.rowData?.[0]?.ia, 0)
  assert.equal(budget.columnData?.[0]?.w, 145)
  assert.equal(budget.rowData?.[19]?.h, 32)
  assert.equal(budget.columnData?.[9]?.w, 89)
  assert.deepEqual(budget.mergeData, [
    { startRow: 2, endRow: 2, startColumn: 0, endColumn: 1 },
  ])
  assert.deepEqual(budget.freeze, {
    xSplit: 1,
    ySplit: 1,
    startColumn: 1,
    startRow: 1,
  })

  const headerStyle = budget.cellData?.[0]?.[0]?.s as IStyleData
  assert.equal(headerStyle.bl, 1)
  assert.equal(headerStyle.cl?.rgb, '#FFFFFF')
  assert.equal(headerStyle.bg?.rgb, '#17735B')
  assert.equal(headerStyle.tb, 3)

  const normalizationRow = (budget.cellData[10] ??= {})
  normalizationRow[5] = { v: null, s: null, t: 2 }
  normalizationRow[6] = { v: '', t: 1 }

  const yDocument = new Y.Doc()
  Y.applyUpdate(yDocument, encodeInitialWorkbookUpdate(imported.workbook))
  const collaborative = createLocalCollaborativeWorkbook(undefined, yDocument)
  const collaborativeBudget = collaborative.getSheet(budgetId)
  assert(collaborativeBudget)
  const storedStyledCells = [...collaborativeBudget.cells.values()].filter(
    (cell) => cell.s !== undefined && cell.s !== null,
  )
  assert.ok(storedStyledCells.length > 0)
  assert.equal(
    storedStyledCells.every((cell) => typeof cell.s === 'string'),
    true,
  )
  assert.ok(collaborative.styleCatalog.size <= storedStyledCells.length)
  assert.equal(collaborativeBudget.getCell(1, 1)?.v, 25)
  assert.equal(collaborativeBudget.getCell(1, 3)?.f, '=B2*C2')
  assert.equal(collaborativeBudget.getRow(0)?.h, 40)
  assert.equal(collaborativeBudget.getRow(19)?.h, 32)
  assert.equal(collaborativeBudget.getColumn(0)?.w, 145)
  assert.equal(collaborativeBudget.getColumn(9)?.w, 89)
  assert.deepEqual(collaborativeBudget.getFreeze(), budget.freeze)
  assert.deepEqual(collaborativeBudget.getMergeRanges(), budget.mergeData)
  assert.equal(collaborativeBudget.getCell(10, 5), undefined)
  assert.equal(collaborativeBudget.getCell(10, 6)?.v, '')
  collaborative.destroy()

  await assert.rejects(
    importXlsxWorkbook(new Uint8Array([1, 2, 3]), {
      fileName: '损坏.xlsx',
    }),
    (error: unknown) =>
      error instanceof SpreadsheetImportError &&
      error.code === 'XLSX_FILE_INVALID',
  )

  console.log(
    'Spreadsheet import verification passed: XLSX values, formulas, styles, merges, dimensions, freeze panes, validation, and Yjs schema compatibility.',
  )
}

await verify()
