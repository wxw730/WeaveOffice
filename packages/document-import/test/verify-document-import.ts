import assert from 'node:assert/strict'

import * as Y from 'yjs'

import {
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
  DOCUMENT_CONTENT_KEY,
  DOCUMENT_META_KEY,
  DOCUMENT_SCHEMA_VERSION_KEY,
  parseDocumentFileSource,
} from '@weaveoffice/shared'
import {
  createDocxImporter,
  DocumentImportError,
  encodeInitialDocumentUpdate,
} from '../src/index.js'
import { createLocalCollaborativeDocument } from '../../../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document.js'
import {
  createDocxFixture,
  createVerticallyMergedDocxFixture,
} from './docx-fixture.js'

const data = await createDocxFixture()
const importer = createDocxImporter()
const imported = await importer.importDocx(data, {
  fileName: '项目说明.docx',
  documentId: 'docx-import-test',
})

assert.equal(imported.document.title, '项目说明')
assert.equal(imported.document.id, 'docx-import-test')
assert.equal(imported.document.documentStyle.documentFlavor, 1)
assert.match(imported.document.body?.dataStream ?? '', /导入标题/u)
assert.match(imported.document.body?.dataStream ?? '', /样式正文/u)
assert.match(imported.document.body?.dataStream ?? '', /列表项目 \t一/u)
assert.match(imported.document.body?.dataStream ?? '', /姓名/u)
assert.match(imported.document.body?.dataStream ?? '', /张三/u)
assert.match(imported.document.body?.dataStream ?? '', /"status": "success"/u)
assert.doesNotMatch(
  imported.document.body?.dataStream ?? '',
  /不应重复导入的旧版文本框/u,
)
assert.equal(imported.stats.tableCount, 1)
assert.equal(imported.stats.imageCount, 1)
assert.deepEqual(imported.warnings, [
  '文本框文字已按普通段落导入，浮动位置和外框暂未保留。',
])

const heading = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.paragraphStyle?.namedStyleType === 5,
)
assert.equal(heading?.paragraphStyle?.horizontalAlign, 2)
assert.equal(heading?.paragraphStyle?.keepNext, 1)
assert.equal(heading?.paragraphStyle?.outlineLevel, 1)
assert.equal(heading?.paragraphStyle?.headingId, heading?.paragraphId)
const customOutlineHeading = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.paragraphStyle?.namedStyleType === 6,
)
assert(customOutlineHeading)
assert.equal(customOutlineHeading.paragraphStyle?.outlineLevel, 2)
assert.equal(
  customOutlineHeading.paragraphStyle?.headingId,
  customOutlineHeading.paragraphId,
)
const boldRun = imported.document.body?.textRuns?.find((run) => run.ts?.bl === 1)
assert.equal(boldRun?.ts?.fs, 16)
assert.equal(boldRun?.ts?.ff, '微软雅黑')
assert.deepEqual(boldRun?.ts?.cl, { rgb: '#3366FF' })
const emphasizedRun = imported.document.body?.textRuns?.find(
  (run) => run.ts?.it === 1 && run.ts?.ul?.s === 1,
)
assert(emphasizedRun)
assert.equal(emphasizedRun.ts?.ff, '微软雅黑')
assert.equal(emphasizedRun.ts?.fs, 11)
assert.deepEqual(emphasizedRun.ts?.cl, { rgb: '#C0504D' })
assert.deepEqual(emphasizedRun.ts?.bg, { rgb: '#FFFF00' })
const textBoxStatusStart = imported.document.body?.dataStream.indexOf('"status"') ?? -1
const textBoxStatusRun = imported.document.body?.textRuns?.find(
  (run) => run.st === textBoxStatusStart,
)
assert(textBoxStatusRun)
assert.equal(textBoxStatusRun.ts?.fs, 9)
assert.equal(textBoxStatusRun.ts?.ff, 'Consolas')
assert.equal(textBoxStatusRun.ts?.bl, undefined)
assert.deepEqual(textBoxStatusRun.ts?.cl, { rgb: '#A31515' })
const textBoxSuccessStart = imported.document.body?.dataStream.indexOf('"success"') ?? -1
const textBoxSuccessRun = imported.document.body?.textRuns?.find(
  (run) => run.st === textBoxSuccessStart,
)
assert(textBoxSuccessRun)
assert.equal(textBoxSuccessRun.ts?.fs, 9)
assert.deepEqual(textBoxSuccessRun.ts?.cl, { rgb: '#0451A5' })
const bodyParagraph = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.startIndex > (heading?.startIndex ?? -1) &&
    paragraph.paragraphStyle?.indentFirstLine?.v === 21,
)
assert.equal(bodyParagraph?.paragraphStyle?.horizontalAlign, 4)
assert.equal(bodyParagraph?.paragraphStyle?.lineSpacing, 1.15)
assert.deepEqual(bodyParagraph?.paragraphStyle?.tabStops, [
  { offset: 72, alignment: 2 },
])
const listParagraph = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.bullet?.listId === 'docx-list:7',
)
assert.equal(listParagraph?.bullet?.listType, 'BULLET_LIST')
assert.equal(imported.document.lists?.['docx-list:7']?.listType, 'BULLET_LIST')

const table = Object.values(imported.document.tableSource ?? {})[0]
assert(table)
assert.equal(table.tableRows.length, 1)
assert.equal(table.tableColumns.length, 2)
assert.equal(table.tableRows[0]?.trHeight.val.v, 30)
assert.equal(table.tableRows[0]?.trHeight.hRule, 2)
assert.equal(table.tableRows[0]?.repeatHeaderRow, 1)
assert.equal(table.tableRows[0]?.cantSplit, 1)
assert.deepEqual(table.tableRows[0]?.tableCells[0]?.backgroundColor, {
  rgb: '#FFF2CC',
})
assert.equal(table.tableRows[0]?.tableCells[0]?.vAlign, 3)
assert.deepEqual(table.tableRows[0]?.tableCells[0]?.borderTop?.color, {
  rgb: '#1F4E78',
})
assert.equal(table.tableRows[0]?.tableCells[0]?.borderTop?.width?.v, 1)
assert.equal(table.tableRows[0]?.tableCells[0]?.margin?.start.v, 6)
assert.equal(table.tableRows[0]?.tableCells[0]?.margin?.top.v, 5)

assert.equal(imported.document.documentStyle.pageOrient, 1)
assert.equal(imported.document.documentStyle.pageSize?.width, 841.9)
assert.equal(imported.document.documentStyle.pageSize?.height, 595.3)
assert.equal(imported.document.documentStyle.marginLeft, 54)
assert.equal(imported.document.documentStyle.marginHeader, 36)
assert.equal(imported.document.documentStyle.marginFooter, 30)
assert.equal(imported.document.documentStyle.defaultTabStop, 42)
assert.equal(imported.document.documentStyle.textStyle?.ff, '微软雅黑')
assert.equal(imported.document.documentStyle.textStyle?.fs, 11)
const horizontalLineParagraph = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.paragraphStyle?.borderBottom,
)
assert.equal(horizontalLineParagraph?.paragraphStyle?.borderBottom?.width, 2)
assert.equal(horizontalLineParagraph?.paragraphStyle?.borderBottom?.padding, 1.5)
assert.deepEqual(
  horizontalLineParagraph?.paragraphStyle?.borderBottom?.color,
  { rgb: '#3366FF' },
)
const importedHeaderId = imported.document.documentStyle.defaultHeaderId
const importedFooterId = imported.document.documentStyle.defaultFooterId
assert(importedHeaderId)
assert(importedFooterId)
assert.match(
  imported.document.headers?.[importedHeaderId]?.body.dataStream ?? '',
  /项目页眉/u,
)
assert.match(
  imported.document.footers?.[importedFooterId]?.body.dataStream ?? '',
  /项目页脚/u,
)

const drawing = Object.values(imported.document.drawings ?? {})[0]
assert(drawing)
assert.equal(drawing.docTransform.size.width, 120)
assert.equal(drawing.docTransform.size.height, 80)
assert.equal(imported.imageFiles.length, 1)
assert.equal(imported.imageFiles[0]?.contentType, 'image/png')
assert.equal(imported.imageFiles[0]?.originalName, 'image1.png')
assert(imported.imageFiles[0]?.body.byteLength)
assert.deepEqual(
  parseDocumentFileSource((drawing as unknown as { source: string }).source),
  {
    fileId: imported.imageFiles[0]?.fileId,
    extension: 'png',
  },
)
const update = encodeInitialDocumentUpdate(imported.document)
const yDocument = new Y.Doc()
Y.applyUpdate(yDocument, update)
assert.equal(
  yDocument.getMap(DOCUMENT_META_KEY).get(DOCUMENT_SCHEMA_VERSION_KEY),
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
)
assert.match(yDocument.getText(DOCUMENT_CONTENT_KEY).toString(), /导入标题/u)
assert.equal(yDocument.getMap('documentTables').size, 1)
assert.equal(yDocument.getMap('documentDrawings').size, 1)
assert.equal(yDocument.getMap('documentHeaders').size, 1)
assert.equal(yDocument.getMap('documentFooters').size, 1)
const collaborativeDocument = createLocalCollaborativeDocument(yDocument)
const decoded = collaborativeDocument.toDocumentData({
  id: imported.document.id,
  title: imported.document.title,
  documentStyle: imported.document.documentStyle,
})
assert.match(decoded.body?.dataStream ?? '', /导入标题/u)
assert.match(decoded.body?.dataStream ?? '', /"status": "success"/u)
assert.equal(decoded.body?.tables?.length, 1)
assert.equal(Object.keys(decoded.tableSource ?? {}).length, 1)
assert.equal(Object.keys(decoded.drawings ?? {}).length, 1)
assert.equal(decoded.drawingsOrder?.length, 1)
assert.match(
  decoded.headers?.[importedHeaderId]?.body.dataStream ?? '',
  /项目页眉/u,
)
assert.match(
  decoded.footers?.[importedFooterId]?.body.dataStream ?? '',
  /项目页脚/u,
)
assert.deepEqual(
  decoded.body?.paragraphs?.find(
    (paragraph) => paragraph.paragraphStyle?.borderBottom,
  )?.paragraphStyle?.borderBottom,
  horizontalLineParagraph?.paragraphStyle?.borderBottom,
)
assert.equal(
  decoded.body?.paragraphs?.find(
    (paragraph) => paragraph.paragraphStyle?.namedStyleType === 5,
  )?.paragraphStyle?.horizontalAlign,
  2,
)
const decodedHeading = decoded.body?.paragraphs?.find(
  (paragraph) => paragraph.paragraphStyle?.namedStyleType === 5,
)
assert.equal(decodedHeading?.paragraphStyle?.outlineLevel, 1)
assert.equal(decodedHeading?.paragraphStyle?.headingId, decodedHeading?.paragraphId)
const decodedCustomOutlineHeading = decoded.body?.paragraphs?.find(
  (paragraph) => paragraph.paragraphStyle?.namedStyleType === 6,
)
assert.equal(decodedCustomOutlineHeading?.paragraphStyle?.outlineLevel, 2)
assert.equal(
  decodedCustomOutlineHeading?.paragraphStyle?.headingId,
  decodedCustomOutlineHeading?.paragraphId,
)
assert.deepEqual(
  decoded.body?.textRuns?.find((run) => run.ts?.bl === 1)?.ts?.cl,
  { rgb: '#3366FF' },
)
assert.deepEqual(
  decoded.body?.textRuns?.find((run) => run.st === textBoxStatusStart)?.ts,
  textBoxStatusRun.ts,
)
assert.deepEqual(
  Object.values(decoded.tableSource ?? {})[0]?.tableRows[0]?.tableCells[0]
    ?.borderTop?.color,
  { rgb: '#1F4E78' },
)
assert.equal(
  parseDocumentFileSource(
    (
      Object.values(decoded.drawings ?? {})[0] as unknown as {
        source?: string
      }
    )?.source ?? '',
  )?.fileId,
  imported.imageFiles[0]?.fileId,
)
collaborativeDocument.destroy()

const merged = await importer.importDocx(
  await createVerticallyMergedDocxFixture(),
  {
    fileName: '纵向合并.docx',
    documentId: 'docx-merged-table-test',
  },
)
assert.deepEqual(merged.warnings, [])
assert.match(merged.document.body?.dataStream ?? '', /纵向合并三行/u)
assert.match(merged.document.body?.dataStream ?? '', /横纵合并区域/u)
const mergedTable = Object.values(merged.document.tableSource ?? {})[0]
assert(mergedTable)
assert.equal(mergedTable.tableRows.length, 3)
assert.equal(mergedTable.tableColumns.length, 3)
assert.deepEqual(
  mergedTable.tableRows.map((row) => row.tableCells.length),
  [3, 3, 3],
)
assert.equal(mergedTable.tableRows[0]?.tableCells[0]?.rowSpan, 3)
assert.equal(mergedTable.tableRows[0]?.tableCells[1]?.rowSpan, 2)
assert.equal(mergedTable.tableRows[0]?.tableCells[1]?.columnSpan, 2)
assert.deepEqual(mergedTable.tableRows[0]?.tableCells[2], {
  rowSpan: 0,
  columnSpan: 0,
})
assert.deepEqual(mergedTable.tableRows[1]?.tableCells, [
  { rowSpan: 0, columnSpan: 0 },
  { rowSpan: 0, columnSpan: 0 },
  { rowSpan: 0, columnSpan: 0 },
])
assert.equal(mergedTable.tableRows[2]?.tableCells[0]?.rowSpan, 0)
assert.notEqual(mergedTable.tableRows[2]?.tableCells[1]?.rowSpan, 0)

const mergedYDocument = new Y.Doc()
Y.applyUpdate(mergedYDocument, encodeInitialDocumentUpdate(merged.document))
const mergedCollaborativeDocument = createLocalCollaborativeDocument(
  mergedYDocument,
)
const decodedMergedTable = Object.values(
  mergedCollaborativeDocument.toDocumentData({
    id: merged.document.id,
    title: merged.document.title,
    documentStyle: merged.document.documentStyle,
  }).tableSource ?? {},
)[0]
assert.equal(decodedMergedTable?.tableRows[0]?.tableCells[0]?.rowSpan, 3)
assert.equal(decodedMergedTable?.tableRows[0]?.tableCells[1]?.rowSpan, 2)
assert.deepEqual(decodedMergedTable?.tableRows[1]?.tableCells[2], {
  rowSpan: 0,
  columnSpan: 0,
})
mergedCollaborativeDocument.destroy()

await assert.rejects(
  importer.importDocx(new Uint8Array([1, 2, 3]), { fileName: 'bad.docx' }),
  (error: unknown) =>
    error instanceof DocumentImportError && error.code === 'DOCX_FILE_INVALID',
)

console.log(
  'DOCX import verification passed: text, rich styles, outline navigation, text boxes, lists, tables, images, headers, footers, horizontal lines, validation, and collaborative Yjs encoding.',
)
