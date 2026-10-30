import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import type { IStyleData } from '@univerjs/core'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'
import { parseDocumentFileSource } from '@weaveoffice/shared'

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
  budget.getCell('B1').font = {
    name: 'Arial',
    size: 16,
    color: { argb: 'FF1F4E78' },
  }
  budget.getCell('B1').fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { theme: 4 },
  }
  const styledBlankCell = budget.getCell('F8')
  styledBlankCell.font = {
    name: 'Arial',
    size: 14,
    color: { argb: 'FF7030A0' },
  }
  styledBlankCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFFFE699' },
  }
  styledBlankCell.border = {
    top: { style: 'thin', color: { argb: 'FF00B050' } },
    right: { style: 'medium', color: { argb: 'FF00B050' } },
    bottom: { style: 'double', color: { argb: 'FF00B050' } },
    left: { style: 'dashed', color: { argb: 'FF00B050' } },
  }
  budget.mergeCells('A3:B3')
  budget.getCell('A3').value = '合计'
  budget.getRow(1).height = 30
  budget.getColumn(1).width = 20
  budget.getRow(20).height = 24
  budget.getColumn(10).width = 12
  budget.autoFilter = 'A1:D2'
  budget.getCell('C5').note = '请确认项目名称'
  budget.getCell('A6').dataValidation = {
    type: 'whole',
    operator: 'between',
    formulae: [1, 10],
    allowBlank: true,
    showErrorMessage: true,
    errorTitle: '整数范围',
    error: '请输入 1 到 10 的整数',
  }
  budget.getCell('B6').dataValidation = {
    type: 'decimal',
    operator: 'greaterThan',
    formulae: [0],
  }
  budget.getCell('C6').dataValidation = {
    type: 'textLength',
    operator: 'lessThanOrEqual',
    formulae: [20],
  }
  budget.getCell('D6').dataValidation = {
    type: 'date',
    operator: 'between',
    formulae: [new Date('2026-01-01T00:00:00Z'), new Date('2026-12-31T00:00:00Z')],
  }
  budget.getCell('E6').dataValidation = {
    type: 'list',
    formulae: ['"待处理,进行中,已完成"'],
  }
  budget.getCell('A9').value = '第一行\n第二行'
  budget.getCell('A9').font = {
    name: '微软雅黑',
    size: 10,
    color: { argb: 'FF1F4E78' },
  }
  budget.getCell('A9').alignment = { wrapText: true }
  budget.getCell('A10').value = {
    richText: [
      {
        text: '普通',
        font: { name: '微软雅黑', size: 10, color: { argb: 'FF000000' } },
      },
      {
        text: '红色\n',
        font: {
          name: '微软雅黑',
          size: 16,
          bold: true,
          color: { argb: 'FFFF0000' },
        },
      },
      {
        text: '蓝色',
        font: {
          name: '宋体',
          size: 12,
          underline: 'double',
          color: { argb: 'FF4472C4' },
        },
      },
    ],
  }
  budget.getCell('A10').alignment = { wrapText: true }
  budget.getCell('A11').value = '=SUM(1,2)'
  budget.getCell('A12').value = '＝1＋1'

  const imageId = source.addImage({
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+4QZJXwAAAABJRU5ErkJggg==',
      'base64',
    ),
    extension: 'png',
  })
  budget.addImage(imageId, {
    tl: { col: 4.25, row: 1.5 },
    ext: { width: 120, height: 80 },
  })
  budget.addImage(imageId, 'E4:G7')

  const notes = source.addWorksheet('说明')
  notes.getCell('A1').value = '从 Excel 导入'

  const buffer = await source.xlsx.writeBuffer()
  const zip = await JSZip.loadAsync(buffer)
  const worksheet = zip.file('xl/worksheets/sheet1.xml')
  const xml = await worksheet?.async('string')
  assert(xml)
  zip.file(
    'xl/worksheets/sheet1.xml',
    xml.replace(
      /<autoFilter\b[^>]*?\/>/u,
      '<autoFilter ref="A1:D2"><filterColumn colId="0"><filters blank="1"><filter val="设计"/></filters></filterColumn><filterColumn colId="1"><customFilters><customFilter operator="greaterThan" val="10"/></customFilters></filterColumn><filterColumn colId="2"><top10 val="10"/></filterColumn></autoFilter>',
    ),
  )
  return zip.generateAsync({ type: 'uint8array' })
}

async function createWorkbookWideBlankStyleFile(): Promise<Uint8Array> {
  const source = new ExcelJS.Workbook()
  const worksheet = source.addWorksheet('大面积空白样式')
  worksheet.properties.defaultColWidth = 10
  worksheet.getCell('A1').value = '内容'
  worksheet.getColumn(1).width = 10
  worksheet.getColumn(1).font = { name: '宋体', size: 11 }
  worksheet.getColumn(1).border = {
    bottom: { style: 'thin', color: { argb: 'FF4472C4' } },
  }
  worksheet.getRow(2).height = 18
  worksheet.getRow(2).font = { bold: true }
  worksheet.getRow(2).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFFFE699' },
  }

  const buffer = await source.xlsx.writeBuffer()
  const zip = await JSZip.loadAsync(buffer)
  const sheet = zip.file('xl/worksheets/sheet1.xml')
  const xml = await sheet?.async('string')
  assert(xml)
  zip.file(
    'xl/worksheets/sheet1.xml',
    xml.replace(
      /(<col\b[^>]*\bmin="1"\s+max=")1("[^>]*\bstyle="\d+"[^>]*\/>)/u,
      '$116384$2',
    ),
  )
  return zip.generateAsync({ type: 'uint8array' })
}

async function verify(): Promise<void> {
  const emptyWorksheetFixture = await importXlsxWorkbook(
    new Uint8Array(
      await readFile(
        new URL('../../../excel-demo/王兴闻-.xlsx', import.meta.url),
      ),
    ),
    { fileName: '王兴闻-.xlsx' },
  )
  assert.equal(emptyWorksheetFixture.workbook.sheetOrder.length, 3)
  assert.equal(emptyWorksheetFixture.stats.populatedCellCount, 163)
  const emptyWorksheetNames = emptyWorksheetFixture.workbook.sheetOrder.map(
    (sheetId) => emptyWorksheetFixture.workbook.sheets[sheetId]?.name,
  )
  assert.deepEqual(emptyWorksheetNames, ['Sheet1', 'Sheet2', 'Sheet3'])
  for (const sheetId of emptyWorksheetFixture.workbook.sheetOrder.slice(1)) {
    const worksheet = emptyWorksheetFixture.workbook.sheets[sheetId]
    assert(worksheet)
    assert.deepEqual(worksheet.cellData, {})
    assert.deepEqual(worksheet.columnData, {})
  }

  // Keep this exact style-only/merged-edge regression independent of the
  // manually edited demo file, which now also contains embedded WPS images.
  const blankBorders = new ExcelJS.Workbook()
  for (const [name, rows, columns] of [['边框一', 50, 10], ['边框二', 23, 14]] as const) {
    const sheet = blankBorders.addWorksheet(name)
    for (let row = 1; row <= rows; row++) {
      for (let column = 1; column <= columns; column++) {
        const edge = { style: 'thin', color: { argb: 'FF000000' } } as const
        sheet.getCell(row, column).border = { top: edge, right: edge, bottom: edge, left: edge }
      }
    }
    sheet.mergeCells(1, 1, 2, columns)
    sheet.getCell('A1').value = '合并边框与空白样式'
  }
  const blankBorderFixture = await importXlsxWorkbook(
    new Uint8Array(await blankBorders.xlsx.writeBuffer()),
    { fileName: 'style-only-merged-borders.xlsx' },
  )
  assert.equal(blankBorderFixture.workbook.sheetOrder.length, 2)
  const blankBorderSheet1 = blankBorderFixture.workbook.sheets[
    blankBorderFixture.workbook.sheetOrder[0] ?? ''
  ]
  const blankBorderSheet2 = blankBorderFixture.workbook.sheets[
    blankBorderFixture.workbook.sheetOrder[1] ?? ''
  ]
  assert(blankBorderSheet1)
  assert(blankBorderSheet2)
  assert.equal(blankBorderFixture.imageFiles.length, 0)
  assert.equal(
    blankBorderFixture.workbook.sheetOrder.every(
      (sheetId) =>
        (blankBorderFixture.features.sheets[sheetId]?.images?.length ?? 0) === 0,
    ),
    true,
  )
  assert.equal(
    Object.values(blankBorderSheet1.cellData ?? {}).reduce(
      (count, row) => count + Object.keys(row ?? {}).length,
      0,
    ),
    500,
  )
  assert.equal(
    Object.values(blankBorderSheet2.cellData ?? {}).reduce(
      (count, row) => count + Object.keys(row ?? {}).length,
      0,
    ),
    322,
  )
  const sheet1MergedRightEdge = blankBorderSheet1.cellData?.[0]?.[9]
    ?.s as IStyleData | undefined
  const sheet1MergedBottomEdge = blankBorderSheet1.cellData?.[1]?.[1]
    ?.s as IStyleData | undefined
  const sheet2MergedRightEdge = blankBorderSheet2.cellData?.[0]?.[13]
    ?.s as IStyleData | undefined
  assert.equal(sheet1MergedRightEdge?.bd?.r?.s, 1)
  assert.equal(sheet1MergedBottomEdge?.bd?.b?.s, 1)
  assert.equal(sheet2MergedRightEdge?.bd?.r?.s, 1)
  assert.equal(blankBorderSheet2.cellData?.[0]?.[13]?.v, undefined)

  const blankBorderDocument = new Y.Doc()
  Y.applyUpdate(
    blankBorderDocument,
    encodeInitialWorkbookUpdate(
      blankBorderFixture.workbook,
      blankBorderFixture.features,
    ),
  )
  const blankBorderCollaborative = createLocalCollaborativeWorkbook(
    undefined,
    blankBorderDocument,
  )
  const collaborativeBlankBorderSheet1 = blankBorderCollaborative.getSheet(
    blankBorderSheet1.id ?? '',
  )
  const collaborativeBlankBorderSheet2 = blankBorderCollaborative.getSheet(
    blankBorderSheet2.id ?? '',
  )
  assert.equal(collaborativeBlankBorderSheet1?.cells.size, 500)
  assert.equal(collaborativeBlankBorderSheet2?.cells.size, 322)
  assert.equal(
    (collaborativeBlankBorderSheet1?.getCell(0, 9)?.s as IStyleData | undefined)
      ?.bd?.r?.s,
    1,
  )
  assert.equal(
    (collaborativeBlankBorderSheet2?.getCell(0, 13)?.s as IStyleData | undefined)
      ?.bd?.r?.s,
    1,
  )
  blankBorderCollaborative.destroy()

  const singleLineAutoHeightFixture = await importXlsxWorkbook(
    new Uint8Array(
      await readFile(
        new URL('../../../excel-demo/Odeon平台研发部.xlsx', import.meta.url),
      ),
    ),
    { fileName: 'Odeon平台研发部.xlsx' },
  )
  const singleLineAutoHeightSheet = singleLineAutoHeightFixture.workbook.sheets[
    singleLineAutoHeightFixture.workbook.sheetOrder[0] ?? ''
  ]
  assert(singleLineAutoHeightSheet)
  assert.equal(singleLineAutoHeightSheet.defaultRowHeight, 19)
  const contentRows = Array.from({ length: 43 }, (_, row) => row)
    .filter((row) => row !== 21)
  for (const row of contentRows) {
    assert.equal(singleLineAutoHeightSheet.rowData?.[row]?.ia, 1)
    assert.ok(
      (singleLineAutoHeightSheet.rowData?.[row]?.ah ?? 0) >
        (singleLineAutoHeightSheet.defaultRowHeight ?? 0),
    )
  }
  assert.equal(singleLineAutoHeightSheet.rowData?.[21]?.ah, undefined)

  const mergedRowHeightFixture = await importXlsxWorkbook(
    new Uint8Array(
      await readFile(
        new URL('../../../excel-demo/单元格高度问题.xlsx', import.meta.url),
      ),
    ),
    { fileName: '单元格高度问题.xlsx' },
  )
  const mergedRowHeightSheet = mergedRowHeightFixture.workbook.sheets[
    mergedRowHeightFixture.workbook.sheetOrder[0] ?? ''
  ]
  assert(mergedRowHeightSheet)
  assert.equal(
    mergedRowHeightSheet.mergeData?.some(
      (range) =>
        range.startRow === 2 &&
        range.endRow === 3 &&
        range.startColumn === 0 &&
        range.endColumn === 0,
    ),
    true,
  )
  for (let row = 2; row <= 21; row += 1) {
    assert.equal(mergedRowHeightSheet.rowData?.[row]?.ia, 1)
    assert.ok(
      (mergedRowHeightSheet.rowData?.[row]?.ah ?? 0) >
        (mergedRowHeightSheet.defaultRowHeight ?? 0),
    )
  }
  assert.ok(
    (mergedRowHeightSheet.rowData?.[3]?.ah ?? 0) >
      (mergedRowHeightSheet.rowData?.[2]?.ah ?? 0),
  )

  const mergedRowHeightDocument = new Y.Doc()
  Y.applyUpdate(
    mergedRowHeightDocument,
    encodeInitialWorkbookUpdate(
      mergedRowHeightFixture.workbook,
      mergedRowHeightFixture.features,
    ),
  )
  const mergedRowHeightCollaborative = createLocalCollaborativeWorkbook(
    undefined,
    mergedRowHeightDocument,
  )
  const collaborativeMergedRowHeightSheet =
    mergedRowHeightCollaborative.getSheet(mergedRowHeightSheet.id ?? '')
  assert(collaborativeMergedRowHeightSheet)
  assert.equal(collaborativeMergedRowHeightSheet.getRow(2)?.ia, 1)
  assert.equal(
    collaborativeMergedRowHeightSheet.getRow(2)?.ah,
    mergedRowHeightSheet.rowData?.[2]?.ah,
  )
  assert.deepEqual(
    collaborativeMergedRowHeightSheet.getMergeRanges(),
    mergedRowHeightSheet.mergeData,
  )
  mergedRowHeightCollaborative.destroy()

  const workbookWideBlankStyles = await importXlsxWorkbook(
    await createWorkbookWideBlankStyleFile(),
    { fileName: '大面积空白样式.xlsx' },
  )
  const workbookWideStyleSheet = workbookWideBlankStyles.workbook.sheets[
    workbookWideBlankStyles.workbook.sheetOrder[0] ?? ''
  ]
  assert(workbookWideStyleSheet)
  assert.equal(workbookWideStyleSheet.columnCount, 26)
  assert.equal(
    (workbookWideStyleSheet.defaultStyle as IStyleData | undefined)?.ff,
    '宋体',
  )
  assert.equal(
    (workbookWideStyleSheet.defaultStyle as IStyleData | undefined)?.bd?.b?.cl
      .rgb,
    '#4472C4',
  )
  assert.equal(
    (workbookWideStyleSheet.rowData?.[1]?.s as IStyleData | undefined)?.bl,
    1,
  )
  assert.equal(
    (workbookWideStyleSheet.rowData?.[1]?.s as IStyleData | undefined)?.bg
      ?.rgb,
    '#FFE699',
  )
  const workbookWideStyleDocument = new Y.Doc()
  Y.applyUpdate(
    workbookWideStyleDocument,
    encodeInitialWorkbookUpdate(
      workbookWideBlankStyles.workbook,
      workbookWideBlankStyles.features,
    ),
  )
  const workbookWideStyleCollaborative = createLocalCollaborativeWorkbook(
    undefined,
    workbookWideStyleDocument,
  )
  const workbookWideCollaborativeSheet =
    workbookWideStyleCollaborative.getSheet(workbookWideStyleSheet.id ?? '')
  assert(workbookWideCollaborativeSheet)
  assert.equal(
    (
      workbookWideCollaborativeSheet.getConfig().defaultStyle as
        | IStyleData
        | undefined
    )?.ff,
    '宋体',
  )
  assert.equal(
    (workbookWideCollaborativeSheet.getRow(1)?.s as IStyleData | undefined)?.bg
      ?.rgb,
    '#FFE699',
  )
  workbookWideStyleCollaborative.destroy()

  const data = await createWorkbookFile()
  const imported = await importXlsxWorkbook(data, {
    fileName: '年度预算.xlsx',
    workbookId: 'import-verification',
  })

  assert.equal(imported.workbook.name, '年度预算')
  assert.equal(imported.stats.sheetCount, 2)
  assert.equal(imported.stats.populatedCellCount, 15)
  assert.equal(imported.stats.warningCount, 2)
  assert.equal(imported.warnings.some((warning) => /前十项/u.test(warning)), true)
  assert.equal(imported.warnings.some((warning) => /批注正文/u.test(warning)), true)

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
  assert.deepEqual(imported.features.sheets[budgetId]?.sharedFilter, {
    range: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 3 },
    columns: [
      {
        column: 0,
        criteria: { filters: { blank: true, filters: ['设计'] } },
      },
      {
        column: 1,
        criteria: {
          customFilters: {
            customFilters: [{ operator: 'greaterThan', val: '10' }],
          },
        },
      },
    ],
  })
  assert.equal(imported.features.sheets[budgetId]?.notes?.[0]?.row, 4)
  assert.equal(imported.features.sheets[budgetId]?.notes?.[0]?.column, 2)
  assert.equal(
    imported.features.sheets[budgetId]?.notes?.[0]?.note.content,
    '请确认项目名称',
  )
  const importedValidations = imported.features.sheets[budgetId]?.dataValidations
  assert.equal(importedValidations?.length, 5)
  assert.deepEqual(
    importedValidations?.map((rule) => rule.type).sort(),
    ['date', 'decimal', 'list', 'textLength', 'whole'],
  )
  const importedList = importedValidations?.find((rule) => rule.type === 'list')
  assert.equal(importedList?.formula1, '["待处理","进行中","已完成"]')
  assert.deepEqual(importedList?.ranges, [
    { startRow: 5, endRow: 5, startColumn: 4, endColumn: 4 },
  ])

  const headerStyle = budget.cellData?.[0]?.[0]?.s as IStyleData
  assert.equal(headerStyle.bl, 1)
  assert.equal(headerStyle.cl?.rgb, '#FFFFFF')
  assert.equal(headerStyle.bg?.rgb, '#17735B')
  assert.equal(headerStyle.tb, 3)
  const themedStyle = budget.cellData?.[0]?.[1]?.s as IStyleData
  assert.equal(themedStyle.ff, 'Arial')
  assert.equal(themedStyle.fs, 16)
  assert.equal(themedStyle.cl?.rgb, '#1F4E78')
  assert.equal(themedStyle.bg?.rgb, '#4F81BD')

  const blankStyle = budget.cellData?.[7]?.[5]?.s as IStyleData
  assert(blankStyle)
  assert.equal(budget.cellData?.[7]?.[5]?.v, undefined)
  assert.equal(blankStyle.ff, 'Arial')
  assert.equal(blankStyle.fs, 14)
  assert.equal(blankStyle.cl?.rgb, '#7030A0')
  assert.equal(blankStyle.bg?.rgb, '#FFE699')
  assert.equal(blankStyle.bd?.t?.s, 1)
  assert.equal(blankStyle.bd?.r?.s, 8)
  assert.equal(blankStyle.bd?.b?.s, 7)
  assert.equal(blankStyle.bd?.l?.s, 4)
  assert.equal(blankStyle.bd?.t?.cl.rgb, '#00B050')

  const multilineCell = budget.cellData?.[8]?.[0]
  assert(multilineCell?.p?.body)
  assert.equal(multilineCell.v, undefined)
  assert.equal(multilineCell.t, 1)
  assert.equal(multilineCell.p.body.dataStream, '第一行\r第二行\r\n')
  assert.deepEqual(
    multilineCell.p.body.paragraphs?.map((paragraph) => paragraph.startIndex),
    [3, 7],
  )
  assert(
    multilineCell.p.body.paragraphs?.every(
      (paragraph) => typeof paragraph.paragraphId === 'string',
    ),
  )
  assert.deepEqual(
    multilineCell.p.body.sectionBreaks?.map(
      (sectionBreak) => sectionBreak.startIndex,
    ),
    [8],
  )
  assert(
    multilineCell.p.body.sectionBreaks?.every(
      (sectionBreak) => typeof sectionBreak.sectionId === 'string',
    ),
  )
  assert.equal(multilineCell.p.body.textRuns?.[0]?.ts?.ff, '微软雅黑')
  assert.equal(multilineCell.p.body.textRuns?.[0]?.ts?.fs, 10)
  assert.equal(multilineCell.p.body.textRuns?.[0]?.ts?.cl?.rgb, '#1F4E78')

  const richTextCell = budget.cellData?.[9]?.[0]
  assert(richTextCell?.p?.body)
  assert.equal(richTextCell.v, undefined)
  assert.equal(richTextCell.p.body.dataStream, '普通红色\r蓝色\r\n')
  assert.deepEqual(
    richTextCell.p.body.paragraphs?.map((paragraph) => paragraph.startIndex),
    [4, 7],
  )
  assert(
    richTextCell.p.body.paragraphs?.every(
      (paragraph) => typeof paragraph.paragraphId === 'string',
    ),
  )
  assert.equal(richTextCell.p.body.textRuns?.length, 3)
  assert.deepEqual(richTextCell.p.body.textRuns?.map((run) => [run.st, run.ed]), [
    [0, 2],
    [2, 5],
    [5, 7],
  ])
  assert.equal(richTextCell.p.body.textRuns?.[0]?.ts?.fs, 10)
  assert.equal(richTextCell.p.body.textRuns?.[1]?.ts?.fs, 16)
  assert.equal(richTextCell.p.body.textRuns?.[1]?.ts?.bl, 1)
  assert.equal(richTextCell.p.body.textRuns?.[1]?.ts?.cl?.rgb, '#FF0000')
  assert.equal(richTextCell.p.body.textRuns?.[2]?.ts?.ff, '宋体')
  assert.equal(richTextCell.p.body.textRuns?.[2]?.ts?.ul?.t, 10)
  assert.equal(richTextCell.p.body.textRuns?.[2]?.ts?.cl?.rgb, '#4472C4')

  for (const row of [10, 11]) {
    const formulaLikeText = budget.cellData?.[row]?.[0]
    assert.equal(formulaLikeText?.f, undefined)
    assert.equal(typeof formulaLikeText?.v, 'string')
    assert.notEqual(
      typeof formulaLikeText?.s === 'object'
        ? formulaLikeText.s.n?.pattern
        : undefined,
      '@',
    )
  }

  const importedImages = imported.features.sheets[budgetId]?.images
  assert.equal(importedImages?.length, 2)
  assert.equal(imported.imageFiles.length, 1)
  assert.equal(imported.imageFiles[0]?.contentType, 'image/png')
  assert.ok((imported.imageFiles[0]?.body.byteLength ?? 0) > 0)
  const importedImage = importedImages?.[0]
  assert(importedImage)
  const importedImageReference = parseDocumentFileSource(importedImage.source)
  assert(importedImageReference)
  assert.equal(importedImageReference.fileId, imported.imageFiles[0]?.fileId)
  assert.equal(importedImage.width, 120)
  assert.equal(importedImage.height, 80)
  assert.equal(importedImage.from.row, 1)
  assert.equal(importedImage.from.column, 4)
  assert(importedImage.to)
  const rangeAnchoredImage = importedImages?.[1]
  assert(rangeAnchoredImage)
  assert.equal(rangeAnchoredImage.from.row, 3)
  assert.equal(rangeAnchoredImage.from.column, 4)
  assert.equal(rangeAnchoredImage.to?.row, 7)
  assert.equal(rangeAnchoredImage.to?.column, 7)
  assert.ok(rangeAnchoredImage.width > 0)
  assert.ok(rangeAnchoredImage.height > 0)

  const normalizationRow = (budget.cellData[10] ??= {})
  normalizationRow[5] = { v: null, s: null, t: 2 }
  normalizationRow[6] = { v: '', t: 1 }

  const yDocument = new Y.Doc()
  Y.applyUpdate(
    yDocument,
    encodeInitialWorkbookUpdate(imported.workbook, imported.features),
  )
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
  assert.equal(
    collaborativeBudget.getCell(8, 0)?.p?.body?.dataStream,
    '第一行\r第二行\r\n',
  )
  assert.equal(
    collaborativeBudget.getCell(8, 0)?.p?.body?.textRuns?.[0]?.ts?.fs,
    10,
  )
  assert.equal(
    collaborativeBudget.getCell(9, 0)?.p?.body?.textRuns?.length,
    3,
  )
  assert.equal(collaborativeBudget.getCell(10, 0)?.v, '=SUM(1,2)')
  assert.equal(collaborativeBudget.getCell(11, 0)?.v, '＝1＋1')
  assert.equal(collaborativeBudget.getRow(0)?.h, 40)
  assert.equal(collaborativeBudget.getRow(19)?.h, 32)
  assert.equal(collaborativeBudget.getColumn(0)?.w, 145)
  assert.equal(collaborativeBudget.getColumn(9)?.w, 89)
  assert.deepEqual(collaborativeBudget.getFreeze(), budget.freeze)
  assert.deepEqual(collaborativeBudget.getMergeRanges(), budget.mergeData)
  assert.deepEqual(collaborativeBudget.getSharedFilterRange(), {
    startRow: 0,
    endRow: 1,
    startColumn: 0,
    endColumn: 3,
  })
  assert.deepEqual(collaborativeBudget.getNote(4, 2)?.content, '请确认项目名称')
  assert.equal(collaborativeBudget.getDataValidationRules().length, 5)
  assert.equal(
    (collaborativeBudget.getCell(7, 5)?.s as IStyleData | undefined)?.bg?.rgb,
    '#FFE699',
  )
  const collaborativeImage = collaborativeBudget.getDrawing(
    importedImage.drawingId,
  )
  assert(collaborativeImage)
  assert.equal(collaborativeImage.imageSourceType, 'UUID')
  assert.deepEqual(
    parseDocumentFileSource(collaborativeImage.source),
    importedImageReference,
  )
  assert.equal(collaborativeImage.transform?.width, 120)
  assert.equal(collaborativeImage.transform?.height, 80)
  assert.equal(collaborativeImage.sheetTransform.from.row, 1)
  assert.equal(collaborativeImage.sheetTransform.from.column, 4)
  assert(collaborativeBudget.getDrawing(rangeAnchoredImage.drawingId))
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
    'Spreadsheet import verification passed: XLSX values, formulas, formula-like text on initial import, editable hard line breaks, rich text runs, populated and blank-cell styles, colors, borders, fixed and automatic row dimensions, floating images, freeze panes, validation, and Yjs schema compatibility.',
  )
}

await verify()
