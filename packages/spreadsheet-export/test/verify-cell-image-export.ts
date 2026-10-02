import assert from 'node:assert/strict'

import type { IWorkbookData, LocaleType } from '@univerjs/core'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'

import {
  createSpreadsheetExporter,
  decodeCollaborativeWorkbookUpdateWithFeatures,
  exportWorkbookToXlsxWithFeatures,
  SpreadsheetExportError,
} from '../src/index.js'
import {
  encodeInitialWorkbookUpdate,
  importXlsxWorkbook,
} from '@weaveoffice/spreadsheet-import'
import {
  createNativeCellImageDocument,
  nativeWorksheetDefaults,
} from './cell-image-fixture.js'

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==',
  'base64',
)
const embeddedSource = `data:image/png;base64,${onePixelPng.toString('base64')}`
const objectSource = 'weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png'
const EMUS_PER_PIXEL = 9525

async function readXlsx(data: Uint8Array): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook()
  const buffer = new ArrayBuffer(data.byteLength)
  new Uint8Array(buffer).set(data)
  await workbook.xlsx.load(buffer)
  return workbook
}

function assertAnchor(
  xml: string,
  column: number,
  row: number,
  columnOffset: number,
  rowOffset: number,
): void {
  const anchor = `<xdr:col>${column}</xdr:col>` +
    `<xdr:colOff>${columnOffset * EMUS_PER_PIXEL}</xdr:colOff>` +
    `<xdr:row>${row}</xdr:row>` +
    `<xdr:rowOff>${rowOffset * EMUS_PER_PIXEL}</xdr:rowOff>`
  assert(xml.includes(anchor), `Missing DrawingML anchor: ${anchor}`)
}

export async function verifyCellImageExport(): Promise<void> {
  const mixedDocument = createNativeCellImageDocument(embeddedSource)
  assert(mixedDocument.body)
  mixedDocument.body.dataStream = '\b 标签\r下一行 \r\n'
  mixedDocument.body.textRuns = [{ st: 1, ed: 4, ts: { bl: 1, cl: { rgb: '#FF0000' } } }]
  mixedDocument.body.paragraphs = [
    { startIndex: 4, paragraphId: 'mixed-first' },
    { startIndex: 9, paragraphId: 'mixed-second' },
  ]
  mixedDocument.body.sectionBreaks = [{ startIndex: 10, sectionId: 'mixed-section' }]
  mixedDocument.body.customBlocks = mixedDocument.body.customBlocks?.map(
    (block) => ({ ...block, startIndex: 0 }),
  )

  const source: IWorkbookData = {
    id: 'cell-image-export',
    name: '单元格图片导出',
    appVersion: 'test',
    locale: 'zhCN' as LocaleType,
    styles: {
      centered: {
        ht: 2, vt: 2, bg: { rgb: '#FFF2CC' },
        bd: { b: { s: 1, cl: { rgb: '#000000' } } },
      },
    },
    sheetOrder: ['images', 'hidden'],
    sheets: {
      images: {
        id: 'images', name: '图片', rowCount: 8, columnCount: 8,
        defaultColumnWidth: 100, defaultRowHeight: 80,
        columnData: { 0: { w: 140 }, 2: { w: 110 } },
        rowData: {
          0: { h: 80 }, 1: { h: 20, ah: 120, ia: 1 },
          2: { h: 70, ah: 999, ia: 0 }, 3: { h: 50, ia: 0 },
        },
        mergeData: [{ startRow: 2, endRow: 3, startColumn: 0, endColumn: 1 }],
        cellData: {
          0: {
            0: { p: createNativeCellImageDocument(objectSource, 80, 40), t: 1 },
            2: {
              p: createNativeCellImageDocument(embeddedSource, 30, 30),
              t: 1, s: 'centered',
            },
            3: { f: '=SUM(1,2)' },
            4: { v: '  保留前后空格  ', t: 1 },
            5: {
              p: {
                id: 'ordinary-rich-text', documentStyle: {},
                body: { dataStream: ' 第一行\r第二行 \r\n' },
              },
              t: 1,
            },
            6: {
              f: '=SUM(1,2)',
              p: createNativeCellImageDocument('unused-formula-image'),
            },
          },
          1: {
            1: { p: createNativeCellImageDocument(objectSource, 80, 20), t: 1 },
            2: { p: mixedDocument, t: 1 },
          },
          2: {
            0: {
              p: createNativeCellImageDocument(objectSource, 80, 40),
              t: 1, s: 'centered',
            },
            1: { p: createNativeCellImageDocument('unused-covered-image'), t: 1 },
          },
        },
      },
      hidden: {
        id: 'hidden', name: '隐藏图片', hidden: 1, rowCount: 3, columnCount: 3,
        cellData: {
          0: { 0: { p: createNativeCellImageDocument(embeddedSource), t: 1 } },
        },
      },
    },
  }
  const features = {
    sheets: {
      images: { images: [{
        drawingId: 'existing-floating-image', source: embeddedSource, width: 120, height: 80,
        from: { row: 5, column: 4, rowOffset: 0, columnOffset: 0 },
      }] },
    },
  }
  const update = encodeInitialWorkbookUpdate(source, features)
  const initialUpdate = new Uint8Array(update)
  const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(update)
  assert.deepEqual(
    decoded.workbook.sheets.images?.cellData?.[0]?.[0]?.p,
    source.sheets.images?.cellData?.[0]?.[0]?.p,
  )
  const exporter = createSpreadsheetExporter({
    async load() { return update },
  })
  const resolvedSources: string[] = []
  const result = await exporter.exportXlsx('cell-image-export', {
    async resolveImage(imageSource) {
      resolvedSources.push(imageSource)
      assert.equal(imageSource, objectSource)
      return { bytes: onePixelPng, contentType: 'image/png' }
    },
  })
  assert.deepEqual(update, initialUpdate, 'Export must not mutate the Yjs snapshot.')
  const exported = await readXlsx(result.data)
  const images = exported.getWorksheet('图片')
  const hidden = exported.getWorksheet('隐藏图片')
  assert(images)
  assert(hidden)
  assert.equal(images.getImages().length, 6,
    'Existing floating and native in-cell images must both be embedded.')
  assert.equal(hidden.getImages().length, 1)
  assert.equal(hidden.state, 'hidden')
  assert.equal(hidden.properties.defaultRowHeight,
    nativeWorksheetDefaults.rowHeight * 0.75)
  assert.equal(hidden.properties.defaultColWidth,
    Math.round(((nativeWorksheetDefaults.columnWidth - 5) / 7) * 100) / 100)
  assert.equal(images.getCell('A1').value, null,
    'Image-only cells must not export whitespace or placeholders.')
  assert.equal(images.getCell('C1').value, null)
  assert.equal(images.getCell('B2').value, null)
  assert.equal(images.getCell('A3').value, null)
  assert.equal(images.getCell('D1').formula, 'SUM(1,2)')
  assert.equal(images.getCell('E1').value, '  保留前后空格  ')
  assert.equal(images.getCell('F1').value, ' 第一行\n第二行 ')
  assert.equal(images.getCell('C2').text, ' 标签\n下一行 ')
  assert.deepEqual(images.getCell('C1').fill, {
    type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' },
  })
  assert.equal(images.getCell('C1').border.bottom?.style, 'thin')
  assert.equal(images.getRow(2).height, 90, 'Automatic image row height must be retained.')
  assert.equal(images.getRow(3).height, 52.5,
    'Fixed row height must override stale automatic height.')
  assert.deepEqual(images.model.merges, ['A3:B4'])
  assert.equal(result.warnings.filter(warning => /单元格图片.*浮动图片/u.test(warning)).length, 1)
  assert.deepEqual(resolvedSources, [objectSource],
    'Copies of the same stored image must reuse one download.')

  const zip = await JSZip.loadAsync(result.data)
  const mediaFiles = zip.file(/^xl\/media\/[^/]+$/u)
  assert.equal(mediaFiles.length, 2,
    'Repeated sources must reuse embedded media across sheets.')
  for (const media of mediaFiles) {
    assert.deepEqual(await media.async('nodebuffer'), onePixelPng)
  }
  const sharedStrings = await zip.file('xl/sharedStrings.xml')?.async('string') ?? ''
  assert.doesNotMatch(sharedStrings, /\x08|weaveoffice-file:|data:image/u)
  assert.doesNotMatch(sharedStrings, /<t(?: [^>]*)?>\s*<\/t>/u)
  const drawingXml = await zip.file('xl/drawings/drawing1.xml')?.async('string')
  assert(drawingXml)
  assert.equal(drawingXml.match(/<xdr:oneCellAnchor\b/gu)?.length, 6)
  // Check real OOXML offsets, not ExcelJS's fractional-cell convenience values.
  assertAnchor(drawingXml, 0, 0, 2, 10)
  assert.match(drawingXml, new RegExp(
    `<xdr:ext cx="${136 * EMUS_PER_PIXEL}" cy="${68 * EMUS_PER_PIXEL}"`,
  ))
  assertAnchor(drawingXml, 2, 0, 17, 2)
  assertAnchor(drawingXml, 0, 2, 4, 2)
  assert.match(drawingXml, new RegExp(
    `<xdr:ext cx="${232 * EMUS_PER_PIXEL}" cy="${116 * EMUS_PER_PIXEL}"`,
  ))
  const relationships =
    await zip.file('xl/drawings/_rels/drawing1.xml.rels')?.async('string') ?? ''
  assert.doesNotMatch(relationships, /TargetMode="External"|weaveoffice-file:/u)
  const reimported = await importXlsxWorkbook(result.data, {
    fileName: '单元格图片往返.xlsx',
  })
  const reimportedSheetId = reimported.workbook.sheetOrder[0]
  assert(reimportedSheetId)
  assert.equal(reimported.features.sheets[reimportedSheetId]?.images?.length, 6)

  const isUnsupportedImageError = (error: unknown): boolean =>
    error instanceof SpreadsheetExportError &&
    error.code === 'XLSX_EXPORT_IMAGE_UNSUPPORTED'
  for (const resolved of [
    undefined,
    { bytes: new Uint8Array(), contentType: 'image/png' },
    { bytes: onePixelPng, contentType: 'text/plain' },
  ]) {
    await assert.rejects(
      exporter.exportXlsx('unreadable', {
        async resolveImage() { return resolved },
      }),
      isUnsupportedImageError,
    )
  }
  const rejectedSource = structuredClone(source)
  const invalidDrawing =
    rejectedSource.sheets.images?.cellData?.[0]?.[0]?.p?.drawings?.['native-cell-image']
  assert(invalidDrawing)
  Object.assign(invalidDrawing, { source: '' })
  await assert.rejects(
    exportWorkbookToXlsxWithFeatures(rejectedSource, { sheets: {} }, {
      async resolveImage() {
        return { bytes: onePixelPng, contentType: 'image/png' }
      },
    }),
    isUnsupportedImageError,
  )

  // Right/bottom alignment can put the anchor into a later constituent cell
  // of a merged area. The DrawingML anchor must normalize to that row/column.
  for (const [width, height, column, row, columnOffset, rowOffset] of [
    [1, 5, 2, 0, 40, 0],
    [9, 1, 0, 1, 0, 60],
  ] as const) {
    const mergedWorkbook: IWorkbookData = {
      id: 'merged-anchors', name: '合并锚点', appVersion: 'test', locale: 'zhCN' as LocaleType,
      styles: {}, sheetOrder: ['merged'], sheets: { merged: {
        id: 'merged', name: '合并锚点', rowCount: 2, columnCount: 3,
        columnData: { 0: { w: 40 }, 1: { w: 80 }, 2: { w: 60 } },
        rowData: { 0: { h: 20 }, 1: { h: 80 } },
        mergeData: [{ startRow: 0, endRow: 1, startColumn: 0, endColumn: 2 }],
        cellData: { 0: { 0: {
          p: createNativeCellImageDocument(embeddedSource, width, height), t: 1,
          s: { ht: 3, vt: 3, pd: { l: 0, r: 0, t: 0, b: 0 } },
        } } },
      } },
    }
    const mergedResult = await exportWorkbookToXlsxWithFeatures(mergedWorkbook)
    const mergedZip = await JSZip.loadAsync(mergedResult.data)
    const mergedDrawing = await mergedZip.file('xl/drawings/drawing1.xml')?.async('string')
    assert(mergedDrawing)
    assertAnchor(mergedDrawing, column, row, columnOffset, rowOffset)
  }
  const immutableInput = structuredClone(source)
  await exportWorkbookToXlsxWithFeatures(source, features, {
    async resolveImage() { return { bytes: onePixelPng, contentType: 'image/png' } },
  })
  assert.deepEqual(source, immutableInput,
    'Export must not modify native cell image documents or layout.')
  console.log(
    'Cell image export verification passed: native Univer snapshots, object storage and Base64, media reuse, real OOXML anchors, merged cells, alignment, automatic heights, clean cell text, read-back, and explicit unreadable-image errors.',
  )
}
