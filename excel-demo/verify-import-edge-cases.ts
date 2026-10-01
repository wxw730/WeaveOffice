import assert from 'node:assert/strict'
import path from 'node:path'
import { readFile } from 'node:fs/promises'

import type { ICellData, IWorksheetData } from '@univerjs/core'
import * as Y from 'yjs'

import {
  encodeInitialWorkbookUpdate,
  importXlsxWorkbook,
} from '@weaveoffice/spreadsheet-import'
import { createLocalCollaborativeWorkbook } from '../apps/web/src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'

const fixtureDirectory = path.resolve(process.cwd(), 'excel-demo')

const fixtureNames = [
  '01-多种硬换行.xlsx',
  '02-换行与不同字号.xlsx',
  '03-单元格混合富文本.xlsx',
  '04-公式外观文本.xlsx',
  '05-特殊文本类型.xlsx',
  '06-公式结果换行.xlsx',
  '07-合并单元格换行与行高.xlsx',
  '08-合并单元格边框.xlsx',
] as const

interface LoadedFixture {
  sheet: IWorksheetData
  yjsSheet: IWorksheetData
  stats: {
    populatedCellCount: number
    warningCount: number
  }
  warnings: string[]
}

function cell(sheet: IWorksheetData, row: number, column: number): ICellData {
  const value = sheet.cellData?.[row]?.[column]
  assert(value, `Expected cell at row ${row + 1}, column ${column + 1}`)
  return value
}

function dataStream(value: ICellData): string {
  const stream = value.p?.body?.dataStream
  assert.equal(typeof stream, 'string')
  return stream
}

function textRunCount(value: ICellData): number {
  return value.p?.body?.textRuns?.length ?? 0
}

function normalizedMerges(sheet: IWorksheetData): string[] {
  return sheet.mergeData
    .map(
      (range) =>
        `${range.startRow}:${range.startColumn}:${range.endRow}:${range.endColumn}`,
    )
    .sort()
}

async function loadFixture(fileName: string): Promise<LoadedFixture> {
  const bytes = await readFile(path.join(fixtureDirectory, fileName))
  const imported = await importXlsxWorkbook(bytes, {
    fileName,
    title: fileName.replace(/\.xlsx$/i, ''),
  })
  assert.equal(imported.stats.sheetCount, 1)
  const sheetId = imported.workbook.sheetOrder[0]
  assert(sheetId)
  const sheet = imported.workbook.sheets[sheetId]
  assert(sheet)

  const yDocument = new Y.Doc()
  Y.applyUpdate(
    yDocument,
    encodeInitialWorkbookUpdate(imported.workbook, imported.features),
  )
  const collaborative = createLocalCollaborativeWorkbook(undefined, yDocument)
  const yjsSheet = collaborative.toWorksheetData(sheetId, true)
  assert(yjsSheet)
  collaborative.destroy()
  yDocument.destroy()

  return {
    sheet,
    yjsSheet,
    stats: imported.stats,
    warnings: imported.warnings,
  }
}

const fixtures = new Map<string, LoadedFixture>()
for (const fixtureName of fixtureNames) {
  const loaded = await loadFixture(fixtureName)
  assert.equal(loaded.stats.warningCount, 0)
  assert.deepEqual(loaded.warnings, [])
  fixtures.set(fixtureName, loaded)
}

function fixture(fileName: (typeof fixtureNames)[number]): LoadedFixture {
  const loaded = fixtures.get(fileName)
  assert(loaded)
  return loaded
}

{
  const { sheet, yjsSheet } = fixture('01-多种硬换行.xlsx')
  const expectedStreams = [
    '第一行\r第二行\r\n',
    '第一行\r\r第三行\r\n',
    '\r第一行\r第二行\r\n',
    '第一行\r第二行\r\r\n',
    '第一行\r第二行\r\n',
    '第一行\r第二行\r\n',
  ]
  expectedStreams.forEach((expected, index) => {
    assert.equal(dataStream(cell(sheet, index + 2, 1)), expected)
    assert.equal(dataStream(cell(yjsSheet, index + 2, 1)), expected)
  })
  assert.equal(sheet.rowData?.[2]?.h, 83)
  assert.equal(sheet.rowData?.[3]?.h, 104)
}

{
  const { sheet, yjsSheet } = fixture('02-换行与不同字号.xlsx')
  const mixed = cell(sheet, 2, 1)
  const uniform = cell(sheet, 3, 1)
  assert.equal(dataStream(mixed), '第一行：10号黑色\r第二行：16号红色粗体\r第三行：12号绿色斜体\r\n')
  assert.equal(textRunCount(mixed), 5)
  assert.equal(mixed.p?.body?.textRuns?.[0]?.ts?.fs, 10)
  assert.equal(mixed.p?.body?.textRuns?.[2]?.ts?.fs, 16)
  assert.equal(mixed.p?.body?.textRuns?.[2]?.ts?.bl, 1)
  assert.equal(mixed.p?.body?.textRuns?.[2]?.ts?.cl?.rgb, '#FF0000')
  assert.equal(mixed.p?.body?.textRuns?.[4]?.ts?.fs, 12)
  assert.equal(mixed.p?.body?.textRuns?.[4]?.ts?.it, 1)
  assert.equal(mixed.p?.body?.textRuns?.[4]?.ts?.cl?.rgb, '#70AD47')
  assert.equal(dataStream(uniform), '第一行：统一14号\r第二行：统一14号\r\n')
  assert.equal(uniform.p?.body?.textRuns?.[0]?.ts?.ff, '宋体')
  assert.equal(uniform.p?.body?.textRuns?.[0]?.ts?.fs, 14)
  assert.equal(uniform.p?.body?.textRuns?.[0]?.ts?.cl?.rgb, '#4472C4')
  assert.equal(dataStream(cell(yjsSheet, 3, 1)), dataStream(uniform))
}

{
  const { sheet, yjsSheet } = fixture('03-单元格混合富文本.xlsx')
  const inline = cell(sheet, 2, 1)
  const multiline = cell(sheet, 3, 1)
  assert.equal(dataStream(inline), '普通文字｜红色粗体｜蓝色下划线｜绿色斜体\r\n')
  assert.equal(textRunCount(inline), 4)
  assert.equal(inline.p?.body?.textRuns?.[1]?.ts?.bl, 1)
  assert.equal(inline.p?.body?.textRuns?.[1]?.ts?.cl?.rgb, '#FF0000')
  assert.equal(inline.p?.body?.textRuns?.[2]?.ts?.ul?.s, 1)
  assert.equal(inline.p?.body?.textRuns?.[2]?.ts?.cl?.rgb, '#4472C4')
  assert.equal(inline.p?.body?.textRuns?.[3]?.ts?.it, 1)
  assert.equal(inline.p?.body?.textRuns?.[3]?.ts?.cl?.rgb, '#70AD47')
  assert.equal(dataStream(multiline), '第一行红色粗体\r第二行蓝色双下划线\r\n')
  assert.equal(textRunCount(multiline), 2)
  assert.equal(multiline.p?.body?.textRuns?.[0]?.ts?.bl, 1)
  assert.equal(multiline.p?.body?.textRuns?.[0]?.ts?.cl?.rgb, '#FF0000')
  assert.equal(multiline.p?.body?.textRuns?.[1]?.ts?.fs, 15)
  assert.equal(multiline.p?.body?.textRuns?.[1]?.ts?.ul?.t, 10)
  assert.equal(multiline.p?.body?.textRuns?.[1]?.ts?.cl?.rgb, '#4472C4')
  assert.equal(dataStream(cell(yjsSheet, 2, 1)), dataStream(inline))
  assert.equal(dataStream(cell(yjsSheet, 3, 1)), dataStream(multiline))
}

{
  const { sheet, yjsSheet } = fixture('04-公式外观文本.xlsx')
  const expected = ['=SUM(1,2)', '=SUM(1,2)', '=1+1', '+1+2', '-1+2', '＝1＋1']
  expected.forEach((value, index) => {
    const imported = cell(sheet, index + 2, 1)
    assert.equal(imported.v, value)
    assert.equal(imported.f, undefined)
    assert.equal(cell(yjsSheet, index + 2, 1).v, value)
  })
  assert.equal(cell(sheet, 3, 1).s && typeof cell(sheet, 3, 1).s === 'object'
    ? cell(sheet, 3, 1).s.n?.pattern
    : undefined, '@')
  for (const row of [2, 4, 7]) {
    const imported = cell(sheet, row, 1)
    assert.notEqual(
      typeof imported.s === 'object' ? imported.s.n?.pattern : undefined,
      '@',
    )
  }
}

{
  const { sheet, yjsSheet } = fixture('05-特殊文本类型.xlsx')
  const expected = [
    '001234',
    '000000000000001234',
    '6222021234567890123',
    'TRUE',
    'FALSE',
    '1E10',
    '2026-09-28',
    '01/02',
    '12.50%',
  ]
  expected.forEach((value, index) => {
    assert.equal(cell(sheet, index + 2, 1).v, value)
    assert.equal(cell(sheet, index + 2, 2).v, value)
    assert.equal(cell(yjsSheet, index + 2, 1).v, value)
    assert.equal(cell(yjsSheet, index + 2, 2).v, value)
  })
}

{
  const { sheet, yjsSheet } = fixture('06-公式结果换行.xlsx')
  const expected = [
    '="第一行"&CHAR(10)&"第二行"',
    '=IF(1=1,"成功"&CHAR(10)&"第二行","失败")',
    '=TEXTJOIN(CHAR(10),TRUE,"甲","乙","丙")',
  ]
  expected.forEach((formula, index) => {
    assert.equal(cell(sheet, index + 2, 1).f, formula)
    assert.equal(cell(yjsSheet, index + 2, 1).f, formula)
  })
}

{
  const { sheet, yjsSheet } = fixture('07-合并单元格换行与行高.xlsx')
  assert.equal(sheet.mergeData.length, 5)
  assert.deepEqual(normalizedMerges(yjsSheet), normalizedMerges(sheet))
  assert.equal(dataStream(cell(sheet, 2, 1)), '横向合并第一行\r横向合并第二行\r横向合并第三行\r\n')
  assert.equal(dataStream(cell(sheet, 4, 1)), '纵向合并第一行\r纵向合并第二行\r纵向合并第三行\r纵向合并第四行\r\n')
  assert.equal(sheet.rowData?.[2]?.h, 91)
  assert.equal(sheet.rowData?.[4]?.h, 32)
  assert.equal(sheet.rowData?.[5]?.h, 40)
  assert.equal(sheet.rowData?.[6]?.h, 48)
  assert.equal(sheet.rowData?.[8]?.ia, 1)
  assert.equal(yjsSheet.rowData?.[6]?.h, 48)
}

{
  const { sheet, yjsSheet } = fixture('08-合并单元格边框.xlsx')
  assert.equal(sheet.mergeData.length, 5)
  assert.deepEqual(normalizedMerges(yjsSheet), normalizedMerges(sheet))
  const black = cell(sheet, 2, 1)
  const mixed = cell(sheet, 6, 1)
  const orange = cell(sheet, 10, 1)
  const blue = cell(sheet, 10, 3)
  assert.equal(typeof black.s === 'object' ? black.s.bd?.t?.s : undefined, 13)
  assert.equal(typeof black.s === 'object' ? black.s.bd?.l?.s : undefined, 13)
  assert.equal(typeof mixed.s === 'object' ? mixed.s.bd?.t?.s : undefined, 7)
  assert.equal(typeof mixed.s === 'object' ? mixed.s.bd?.r?.s : undefined, 3)
  assert.equal(typeof mixed.s === 'object' ? mixed.s.bd?.b?.s : undefined, 13)
  assert.equal(typeof mixed.s === 'object' ? mixed.s.bd?.l?.s : undefined, 4)
  assert.equal(typeof orange.s === 'object' ? orange.s.bd?.t?.s : undefined, 8)
  assert.equal(typeof blue.s === 'object' ? blue.s.bd?.t?.s : undefined, 10)
}

for (const fixtureName of fixtureNames) {
  const loaded = fixture(fixtureName)
  console.log(
    `${fixtureName}: imported=${loaded.stats.populatedCellCount}, warnings=${loaded.stats.warningCount}, yjs-roundtrip=passed`,
  )
}

console.log('All eight XLSX import fixture checks completed.')
