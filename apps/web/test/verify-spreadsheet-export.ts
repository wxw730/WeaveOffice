import assert from 'node:assert/strict'

import type { IWorkbookData, LocaleType } from '@univerjs/core'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'

import {
  createSpreadsheetExporter,
  decodeCollaborativeWorkbookUpdate,
  decodeCollaborativeWorkbookUpdateWithFeatures,
  SpreadsheetExportError,
} from '@weaveoffice/spreadsheet-export'
import {
  encodeInitialWorkbookUpdate,
  importXlsxWorkbook,
} from '@weaveoffice/spreadsheet-import'
import { verifyCellImageExport } from '../../../packages/spreadsheet-export/test/verify-cell-image-export.js'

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
        3: {
          0: {
            p: {
              id: 'multiline-cell',
              body: {
                dataStream: '第一行\r第二行\r\n',
                textRuns: [
                  {
                    st: 0,
                    ed: 7,
                    ts: { ff: '微软雅黑', fs: 10 },
                  },
                ],
                paragraphs: [{ startIndex: 3 }, { startIndex: 7 }],
                sectionBreaks: [{ startIndex: 8 }],
              },
              documentStyle: {},
            },
            s: { ff: '微软雅黑', fs: 10, tb: 3 },
            t: 1,
          },
          1: {
            p: {
              id: 'rich-text-cell',
              body: {
                dataStream: '普通红色\r蓝色\r\n',
                textRuns: [
                  {
                    st: 0,
                    ed: 2,
                    ts: {
                      ff: '微软雅黑',
                      fs: 10,
                      cl: { rgb: '#000000' },
                    },
                  },
                  {
                    st: 2,
                    ed: 5,
                    ts: {
                      ff: '微软雅黑',
                      fs: 16,
                      bl: 1,
                      cl: { rgb: '#FF0000' },
                    },
                  },
                  {
                    st: 5,
                    ed: 7,
                    ts: {
                      ff: '宋体',
                      fs: 12,
                      ul: { s: 1, t: 10 },
                      cl: { rgb: '#4472C4' },
                    },
                  },
                ],
                paragraphs: [{ startIndex: 4 }, { startIndex: 7 }],
                sectionBreaks: [{ startIndex: 8 }],
              },
              documentStyle: {},
            },
            s: { ff: '微软雅黑', fs: 10, tb: 3 },
            t: 1,
          },
        },
        4: {
          0: { v: 5, t: 2 },
          1: { v: '进行中', t: 1 },
          2: { v: true, t: 3 },
          3: { v: '研发,测试', t: 1 },
        },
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

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==',
  'base64',
)
const embeddedImageSource = `data:image/png;base64,${onePixelPng.toString('base64')}`
const objectImageSource =
  'weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png'

function addFloatingImages(update: Uint8Array): Uint8Array {
  const document = new Y.Doc()
  try {
    Y.applyUpdate(document, update)
    const sheetRoot = document
      .getMap<Y.Map<unknown>>('sheets')
      .get('sheet-1')
    assert(sheetRoot)
    const drawings = sheetRoot.get('drawings')
    assert(drawings instanceof Y.Map)
    const position = {
      from: { row: 1, column: 1, rowOffset: 4, columnOffset: 6 },
      to: { row: 4, column: 3, rowOffset: 8, columnOffset: 10 },
    }
    drawings.set('embedded-image', {
      drawingId: 'embedded-image',
      drawingType: 0,
      imageSourceType: 'BASE64',
      source: embeddedImageSource,
      transform: { width: 120, height: 80, angle: 0 },
      sheetTransform: structuredClone(position),
      axisAlignSheetTransform: structuredClone(position),
    })
    drawings.set('object-image', {
      drawingId: 'object-image',
      drawingType: 0,
      imageSourceType: 'UUID',
      source: objectImageSource,
      transform: { width: 90, height: 60, angle: 15 },
      sheetTransform: structuredClone(position),
      axisAlignSheetTransform: structuredClone(position),
    })
    return Y.encodeStateAsUpdate(document)
  } finally {
    document.destroy()
  }
}

async function verify(): Promise<void> {
  const features = {
    sheets: {
      'sheet-1': {
        sharedFilter: {
          range: { startRow: 0, endRow: 19, startColumn: 0, endColumn: 3 },
          columns: [
            {
              column: 0,
              criteria: { filters: { blank: true as const, filters: ['设计'] } },
            },
            {
              column: 1,
              criteria: {
                customFilters: {
                  customFilters: [{ operator: 'greaterThan', val: 10 }],
                },
              },
            },
            {
              column: 2,
              criteria: { colorFilters: { cellTextColors: ['#FF0000'] } },
            },
          ],
        },
        notes: [
          {
            row: 1,
            column: 0,
            note: {
              id: 'note-1',
              content: '导出批注',
              width: 160,
              height: 72,
              createdAt: 1,
              createdBy: { userId: 'user-1', userName: '测试用户' },
              updatedAt: 1,
              updatedBy: { userId: 'user-1', userName: '测试用户' },
            },
          },
        ],
        dataValidations: [
          {
            uid: 'whole-rule',
            type: 'whole' as const,
            operator: 'between' as const,
            formula1: '1',
            formula2: '10',
            ranges: [{ startRow: 4, endRow: 4, startColumn: 0, endColumn: 0 }],
          },
          {
            uid: 'list-rule',
            type: 'list' as const,
            formula1: '["待处理","进行中","已完成"]',
            ranges: [{ startRow: 4, endRow: 4, startColumn: 1, endColumn: 1 }],
          },
          {
            uid: 'checkbox-rule',
            type: 'checkbox' as const,
            formula1: 'TRUE',
            formula2: 'FALSE',
            ranges: [{ startRow: 4, endRow: 4, startColumn: 2, endColumn: 2 }],
          },
          {
            uid: 'multi-list-rule',
            type: 'listMultiple' as const,
            formula1: '["研发","测试","发布"]',
            ranges: [{ startRow: 4, endRow: 4, startColumn: 3, endColumn: 3 }],
          },
        ],
      },
    },
  }
  const update = encodeInitialWorkbookUpdate(workbook, features)
  const decoded = decodeCollaborativeWorkbookUpdate(update)
  assert.equal(decoded.sheets['sheet-1']?.cellData?.[1]?.[1]?.v, 25)
  assert.equal(decoded.sheets['sheet-1']?.cellData?.[1]?.[3]?.f, '=B2*C2')
  assert.deepEqual(decoded.sheets['sheet-1']?.freeze, {
    startRow: 1,
    ySplit: 1,
    startColumn: 1,
    xSplit: 1,
  })
  const decodedWithFeatures = decodeCollaborativeWorkbookUpdateWithFeatures(update)
  assert.deepEqual(
    decodedWithFeatures.features.sheets['sheet-1']?.sharedFilter,
    features.sheets['sheet-1'].sharedFilter,
  )
  assert.deepEqual(
    decodedWithFeatures.features.sheets['sheet-1']?.notes,
    features.sheets['sheet-1'].notes,
  )
  assert.deepEqual(
    decodedWithFeatures.features.sheets['sheet-1']?.dataValidations,
    [...features.sheets['sheet-1'].dataValidations].sort((left, right) =>
      left.uid.localeCompare(right.uid),
    ),
  )

  const legacyDocument = new Y.Doc()
  Y.applyUpdate(legacyDocument, update)
  legacyDocument.getMap('collaborationMeta').set('schemaVersion', 5)
  const legacyDecoded = decodeCollaborativeWorkbookUpdate(
    Y.encodeStateAsUpdate(legacyDocument),
  )
  assert.equal(legacyDecoded.sheets['sheet-1']?.cellData?.[1]?.[1]?.v, 25)
  legacyDocument.destroy()

  const updateWithImages = addFloatingImages(update)
  const imageFeatures = decodeCollaborativeWorkbookUpdateWithFeatures(
    updateWithImages,
  ).features.sheets['sheet-1']?.images
  assert.equal(imageFeatures?.length, 2)
  assert.equal(imageFeatures?.[0]?.source, embeddedImageSource)
  assert.equal(imageFeatures?.[1]?.source, objectImageSource)

  const exporter = createSpreadsheetExporter({
    async load(collaborationKey) {
      return collaborationKey === 'available' ? updateWithImages : null
    },
  })
  await assert.rejects(
    exporter.exportXlsx('available'),
    (error: unknown) =>
      error instanceof SpreadsheetExportError &&
      error.code === 'XLSX_EXPORT_IMAGE_UNSUPPORTED',
  )
  let resolvedImageSource = ''
  const result = await exporter.exportXlsx('available', {
    async resolveImage(source) {
      resolvedImageSource = source
      return { bytes: onePixelPng, contentType: 'image/png' }
    },
  })
  const data = result.data
  assert.equal(resolvedImageSource, objectImageSource)
  assert.equal(result.warnings.length, 5)
  assert.equal(result.warnings.some((warning) => /批注正文/u.test(warning)), true)
  assert.equal(result.warnings.some((warning) => /颜色筛选/u.test(warning)), true)
  assert.equal(result.warnings.some((warning) => /旋转角度/u.test(warning)), true)
  assert.equal(result.warnings.some((warning) => /复选框/u.test(warning)), true)
  assert.equal(result.warnings.some((warning) => /多选下拉/u.test(warning)), true)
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
  assert.equal(budget.getCell('A4').value, '第一行\n第二行')
  assert.equal(budget.getCell('A4').font.name, '微软雅黑')
  assert.equal(budget.getCell('A4').font.size, 10)
  assert.equal(budget.getCell('A4').alignment.wrapText, true)
  const exportedRichText = budget.getCell('B4').value
  assert(
    exportedRichText &&
      typeof exportedRichText === 'object' &&
      'richText' in exportedRichText,
  )
  assert.equal(
    exportedRichText.richText.map((run) => run.text).join(''),
    '普通红色\n蓝色',
  )
  assert.equal(exportedRichText.richText.length, 3)
  assert.equal(exportedRichText.richText[0]?.font?.size, 10)
  assert.equal(exportedRichText.richText[1]?.font?.size, 16)
  assert.equal(exportedRichText.richText[1]?.font?.bold, true)
  assert.equal(exportedRichText.richText[1]?.font?.color?.argb, 'FFFF0000')
  assert.equal(exportedRichText.richText[2]?.font?.name, '宋体')
  assert.equal(exportedRichText.richText[2]?.font?.underline, 'double')
  assert.equal(exportedRichText.richText[2]?.font?.color?.argb, 'FF4472C4')
  assert.equal(budget.getCell('A2').note, '导出批注')
  assert.equal(budget.getCell('A5').dataValidation.type, 'whole')
  assert.deepEqual(budget.getCell('A5').dataValidation.formulae, [1, 10])
  assert.equal(budget.getCell('B5').dataValidation.type, 'list')
  assert.deepEqual(budget.getCell('B5').dataValidation.formulae, [
    '"待处理,进行中,已完成"',
  ])
  assert.equal(budget.getCell('C5').dataValidation?.type, undefined)
  assert.equal(budget.getCell('D5').dataValidation.type, 'list')
  assert.equal(budget.getCell('D5').value, '研发,测试')
  assert.equal(budget.autoFilter, 'A1:D20')
  assert.equal(budget.getCell('A1').font.bold, true)
  assert.equal(budget.getCell('A1').fill.type, 'pattern')
  assert.equal(budget.getCell('A1').alignment.wrapText, true)
  assert.equal(budget.getRow(1).height, 30)
  assert.equal(budget.getRow(20).height, 24)
  assert.equal(budget.getColumn(1).width, 20)
  assert.equal(budget.getColumn(10).width, 12)
  assert.deepEqual(budget.model.merges, ['A3:B3'])
  assert.equal(budget.getImages().length, 2)
  assert.equal(budget.views[0]?.state, 'frozen')
  if (budget.views[0]?.state === 'frozen') {
    assert.equal(budget.views[0].xSplit, 1)
    assert.equal(budget.views[0].ySplit, 1)
  }

  const zip = await JSZip.loadAsync(data)
  const mediaFiles = zip.file(/^xl\/media\//u)
  assert.equal(mediaFiles.length, 2)
  for (const media of mediaFiles) {
    assert.deepEqual(
      await media.async('nodebuffer'),
      onePixelPng,
    )
  }
  const worksheetXml = await zip.file('xl/worksheets/sheet1.xml')?.async('string')
  assert(worksheetXml)
  assert.match(worksheetXml, /<autoFilter ref="A1:D20">/u)
  assert.match(worksheetXml, /<filters blank="1"><filter val="设计"\/><\/filters>/u)
  assert.match(
    worksheetXml,
    /<customFilter operator="greaterThan" val="10"\/>/u,
  )

  const reimported = await importXlsxWorkbook(data, {
    fileName: '富文本往返.xlsx',
  })
  const reimportedSheetId = reimported.workbook.sheetOrder[0]
  assert(reimportedSheetId)
  const reimportedRichText =
    reimported.workbook.sheets[reimportedSheetId]?.cellData?.[3]?.[1]
  assert.equal(reimportedRichText?.p?.body?.dataStream, '普通红色\r蓝色\r\n')
  assert.equal(reimportedRichText?.p?.body?.textRuns?.length, 3)
  assert.equal(reimportedRichText?.p?.body?.textRuns?.[1]?.ts?.fs, 16)
  assert.equal(reimportedRichText?.p?.body?.textRuns?.[1]?.ts?.bl, 1)
  assert.equal(reimportedRichText?.p?.body?.textRuns?.[2]?.ts?.ul?.t, 10)

  await assert.rejects(
    exporter.exportXlsx('empty'),
    (error: unknown) =>
      error instanceof SpreadsheetExportError &&
      error.code === 'XLSX_EXPORT_CONTENT_EMPTY',
  )

  console.log(
    'Spreadsheet export verification passed: Yjs decoding, values, formulas, editable hard line breaks, rich text round-trips, styles, merges, dimensions, freeze panes, hidden sheets, embedded and object-stored images, and XLSX generation.',
  )
}

await verify()
await verifyCellImageExport()
