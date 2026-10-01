import assert from 'node:assert/strict'

import type { IDocumentData } from '@univerjs/core'
import * as Y from 'yjs'

import { createLocalCollaborativeDocument } from '../src/features/collaborative-document/collaboration/local-collaborative-document'

const initialDocument = {
  id: 'document-model-test',
  title: '模型测试',
  locale: 'zhCN',
  body: {
    dataStream: '\r\n',
    paragraphs: [{ startIndex: 0, paragraphId: 'paragraph-initial' }],
    sectionBreaks: [{ startIndex: 1, sectionId: 'section-initial' }],
  },
} as IDocumentData
const source = createLocalCollaborativeDocument()
source.initialize(initialDocument)
source.applyDocumentData(
  {
    ...initialDocument,
    body: {
      dataStream: 'hello\r\n',
      textRuns: [
        {
          st: 0,
          ed: 5,
          ts: { bl: 1 },
        },
      ],
      paragraphs: [
        {
          startIndex: 5,
          paragraphId: 'paragraph-main',
          paragraphStyle: {
            horizontalAlign: 2,
            namedStyleType: 4,
          },
          bullet: {
            listType: 'BULLET_LIST',
            listId: 'list-test',
            nestingLevel: 0,
          },
        },
      ],
      sectionBreaks: [{ startIndex: 6, sectionId: 'section-main' }],
    },
  },
  'document-model-test-origin',
)

const targetYDocument = new Y.Doc()
Y.applyUpdate(targetYDocument, Y.encodeStateAsUpdate(source.document))
const target = createLocalCollaborativeDocument(targetYDocument)
const snapshot = target.toDocumentData(initialDocument)

assert.equal(snapshot.documentStyle.documentFlavor, 1)
assert.equal(snapshot.body?.dataStream, 'hello\r\n')
assert.deepEqual(snapshot.body?.textRuns, [
  { st: 0, ed: 5, ts: { bl: 1 } },
])
assert.deepEqual(snapshot.body?.paragraphs, [
  {
    startIndex: 5,
    paragraphId: 'paragraph-main',
    paragraphStyle: {
      horizontalAlign: 2,
      namedStyleType: 4,
    },
    bullet: {
      listId: 'list-test',
      listType: 'BULLET_LIST',
      nestingLevel: 0,
    },
  },
])

const tableDataStream = '\x1A\x1B\x1C\r\n\x1D\x0E\x0F\r\n'
const tableDocument = {
  ...initialDocument,
  body: {
    dataStream: tableDataStream,
    paragraphs: [
      { startIndex: 3, paragraphId: 'paragraph-table-cell' },
      { startIndex: 9, paragraphId: 'paragraph-table-trailing' },
    ],
    sectionBreaks: [
      { startIndex: 4, sectionId: 'section-table-cell' },
      { startIndex: 10, sectionId: 'section-table-document' },
    ],
    tables: [{ startIndex: 0, endIndex: 8, tableId: 'table-test' }],
  },
  tableSource: {
    'table-test': {
      tableId: 'table-test',
      tableRows: [
        {
          tableCells: [{ margin: {
            start: { v: 10 },
            end: { v: 10 },
            top: { v: 5 },
            bottom: { v: 5 },
          } }],
          trHeight: { val: { v: 30 }, hRule: 0 },
        },
      ],
      tableColumns: [
        { size: { type: 1, width: { v: 451 } } },
      ],
      align: 0,
      indent: { v: 0 },
      textWrap: 0,
      position: {
        positionH: { relativeFrom: 5, posOffset: 0 },
        positionV: { relativeFrom: 4, posOffset: 0 },
      },
      dist: { distT: 0, distB: 0, distL: 0, distR: 0 },
      size: { type: 0, width: { v: 451 } },
    },
  },
} as IDocumentData
source.applyDocumentData(tableDocument, 'document-table-test-origin')

const tableSnapshot = source.toDocumentData(initialDocument)
assert.deepEqual(tableSnapshot.body?.tables, [
  { startIndex: 0, endIndex: 8, tableId: 'table-test' },
])
assert.deepEqual(tableSnapshot.tableSource, tableDocument.tableSource)

const tableEntity = source.tables.get('table-test')
assert.ok(tableEntity)
const rowEntities = tableEntity.get('rows')
const columnEntities = tableEntity.get('columns')
assert.ok(rowEntities instanceof Y.Array)
assert.ok(columnEntities instanceof Y.Array)
assert.equal(typeof rowEntities.get(0)?.get('id'), 'string')
assert.equal(typeof columnEntities.get(0)?.get('id'), 'string')
const cellEntities = rowEntities.get(0)?.get('cells')
assert.ok(cellEntities instanceof Y.Array)
assert.equal(typeof cellEntities.get(0)?.get('id'), 'string')
const firstRowId = rowEntities.get(0)?.get('id')
const firstColumnId = columnEntities.get(0)?.get('id')
const firstCellId = cellEntities.get(0)?.get('id')

const expandedTableDocument = structuredClone(tableDocument)
const expandedTable = expandedTableDocument.tableSource?.['table-test']
assert.ok(expandedTable)
expandedTable.tableRows.push(structuredClone(expandedTable.tableRows[0]!))
expandedTable.tableColumns.push(
  structuredClone(expandedTable.tableColumns[0]!),
)
for (const row of expandedTable.tableRows) {
  row.tableCells.push(structuredClone(row.tableCells[0]!))
}
source.applyDocumentData(expandedTableDocument, 'expand-document-table-origin')

assert.equal(rowEntities.length, 2)
assert.equal(columnEntities.length, 2)
assert.equal(rowEntities.get(0)?.get('id'), firstRowId)
assert.equal(columnEntities.get(0)?.get('id'), firstColumnId)
const expandedFirstRowCells = rowEntities.get(0)?.get('cells')
assert.ok(expandedFirstRowCells instanceof Y.Array)
assert.equal(expandedFirstRowCells.get(0)?.get('id'), firstCellId)
assert.equal(expandedFirstRowCells.length, 2)

const imageSource =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAA' +
  'DUlEQVR42mNk+M/wHwAF/gL+Xh0QWQAAAABJRU5ErkJggg=='
const imageDocument = {
  ...initialDocument,
  body: {
    dataStream: '\b\r\n',
    customBlocks: [{ startIndex: 0, blockId: 'image-test', blockType: 0 }],
    paragraphs: [{ startIndex: 1, paragraphId: 'paragraph-image' }],
    sectionBreaks: [{ startIndex: 2, sectionId: 'section-image' }],
  },
  drawings: {
    'image-test': {
      drawingId: 'image-test',
      title: '测试图片',
      description: '',
      imageSourceType: 'BASE64',
      source: imageSource,
      drawingType: 0,
      unitId: initialDocument.id,
      subUnitId: initialDocument.id,
      transform: { width: 120, height: 80, angle: 0 },
      docTransform: {
        size: { width: 120, height: 80 },
        angle: 0,
        positionH: { relativeFrom: 2, posOffset: 0 },
        positionV: { relativeFrom: 2, posOffset: 0 },
      },
      layoutType: 0,
    },
  },
  drawingsOrder: ['image-test'],
} as IDocumentData
source.applyDocumentData(imageDocument, 'insert-document-image-origin')

const imageSnapshot = source.toDocumentData(initialDocument)
assert.deepEqual(imageSnapshot.body?.customBlocks, [
  { startIndex: 0, blockId: 'image-test', blockType: 0 },
])
assert.deepEqual(imageSnapshot.drawings, imageDocument.drawings)
assert.deepEqual(imageSnapshot.drawingsOrder, ['image-test'])

const imageEntity = source.drawings.get('image-test')
assert.ok(imageEntity)
const resizedImageDocument = structuredClone(imageDocument)
const resizedImage = resizedImageDocument.drawings?.['image-test']
assert.ok(resizedImage)
resizedImage.docTransform.size = { width: 240, height: 160 }
source.applyDocumentData(resizedImageDocument, 'resize-document-image-origin')

assert.equal(source.drawings.get('image-test'), imageEntity)
assert.deepEqual(
  source.toDocumentData(initialDocument).drawings?.['image-test']?.docTransform
    .size,
  { width: 240, height: 160 },
)

const headerFooterDocument = {
  ...imageDocument,
  documentStyle: {
    ...imageDocument.documentStyle,
    defaultHeaderId: 'header-default',
    defaultFooterId: 'footer-default',
  },
  body: {
    dataStream: '正文\r\n',
    paragraphs: [
      {
        startIndex: 2,
        paragraphId: 'paragraph-horizontal-line',
        paragraphStyle: {
          borderBottom: {
            color: { rgb: '#3366FF' },
            width: 1.5,
            dashStyle: 1,
            padding: 2,
          },
        },
      },
    ],
    sectionBreaks: [{ startIndex: 3, sectionId: 'section-header-footer' }],
  },
  headers: {
    'header-default': {
      headerId: 'header-default',
      body: {
        dataStream: '协同页眉\r\n',
        paragraphs: [{ startIndex: 4, paragraphId: 'paragraph-header' }],
        sectionBreaks: [{ startIndex: 5, sectionId: 'section-header' }],
      },
    },
  },
  footers: {
    'footer-default': {
      footerId: 'footer-default',
      body: {
        dataStream: '协同页脚\r\n',
        paragraphs: [{ startIndex: 4, paragraphId: 'paragraph-footer' }],
        sectionBreaks: [{ startIndex: 5, sectionId: 'section-footer' }],
      },
    },
  },
  headerFooterDrawingsOrder: [],
} as IDocumentData
source.applyDocumentData(headerFooterDocument, 'header-footer-test-origin')

const headerFooterSnapshot = source.toDocumentData(initialDocument)
assert.equal(headerFooterSnapshot.headers?.['header-default']?.body.dataStream, '协同页眉\r\n')
assert.equal(headerFooterSnapshot.footers?.['footer-default']?.body.dataStream, '协同页脚\r\n')
assert.equal(
  headerFooterSnapshot.body?.paragraphs?.[0]?.paragraphStyle?.borderBottom?.width,
  1.5,
)
const headerEntity = source.headers.get('header-default')
const footerEntity = source.footers.get('footer-default')
assert.ok(headerEntity?.get('content') instanceof Y.Text)
assert.ok(footerEntity?.get('content') instanceof Y.Text)

const remoteYDocument = new Y.Doc()
Y.applyUpdate(remoteYDocument, Y.encodeStateAsUpdate(source.document))
const remote = createLocalCollaborativeDocument(remoteYDocument)
const remoteSnapshot = remote.toDocumentData(initialDocument)
remoteSnapshot.headers!['header-default']!.body.dataStream = '远端更新页眉\r\n'
remote.applyDocumentData(remoteSnapshot, 'remote-header-update')
Y.applyUpdate(
  source.document,
  Y.encodeStateAsUpdate(remote.document, Y.encodeStateVector(source.document)),
)
assert.equal(
  source.toDocumentData(initialDocument).headers?.['header-default']?.body.dataStream,
  '远端更新页眉\r\n',
)
remote.destroy()

const legacyYDocument = new Y.Doc()
legacyYDocument.getMap('documentMeta').set('schemaVersion', 1)
legacyYDocument.getMap('documentMeta').set('kind', 'document')
legacyYDocument.getText('documentContent').insert(0, 'legacy\r\n')
const legacy = createLocalCollaborativeDocument(legacyYDocument)
legacy.initialize(initialDocument)

assert.equal(legacy.isInitialized(), true)
assert.equal(
  legacy.toDocumentData(initialDocument).body?.dataStream,
  'legacy\r\n',
  'v1 migration must preserve existing text',
)

source.destroy()
target.destroy()
legacy.destroy()

console.log('Collaborative document model verification passed, including headers, footers, and horizontal lines.')
