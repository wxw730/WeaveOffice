import assert from 'node:assert/strict'

import * as Y from 'yjs'

import { createCollaborativeStyleId } from '@weaveoffice/shared'
import { analyzeCollaborationDocument } from '../src/index.js'

function createSheetRoot(): Y.Map<unknown> {
  const root = new Y.Map<unknown>()
  const meta = new Y.Map<unknown>()
  const cells = new Y.Map<unknown>()
  const rows = new Y.Map<unknown>()
  const columns = new Y.Map<unknown>()
  const rowOrder = new Y.Array<string>()
  const columnOrder = new Y.Array<string>()
  const merges = new Y.Map<unknown>()

  meta.set('name', '预算')
  cells.set('row-1:column-1', {
    v: 10,
    s: { bg: { rgb: '#ffffff' }, bl: 1 },
  })
  cells.set('row-1:column-2', {
    s: { bl: 1, bg: { rgb: '#ffffff' } },
  })
  cells.set('row-1:column-3', { v: null, s: null })
  cells.set('row-2:column-1', { f: '=A1*2', v: 20 })
  cells.set('row-2:column-2', { p: { body: { dataStream: '说明\r\n' } } })
  rows.set('row-1', { h: 30 })
  columns.set('column-1', { w: 120 })
  rowOrder.push(['row-1', 'row-2'])
  columnOrder.push(['column-1', 'column-2', 'column-3'])
  merges.set('row-1:column-1:row-1:column-2', {
    startRowId: 'row-1',
    startColumnId: 'column-1',
    endRowId: 'row-1',
    endColumnId: 'column-2',
  })

  root.set('meta', meta)
  root.set('cells', cells)
  root.set('rows', rows)
  root.set('columns', columns)
  root.set('rowOrder', rowOrder)
  root.set('columnOrder', columnOrder)
  root.set('merges', merges)

  return root
}

function verifyPopulatedDocument(): void {
  const source = new Y.Doc()
  const document = new Y.Doc()

  try {
    source.transact(() => {
      source.getMap<unknown>('collaborationMeta').set('schemaVersion', 5)
      source
        .getMap<Y.Map<unknown>>('sheets')
        .set('sheet-1', createSheetRoot())
    })

    Y.applyUpdate(document, Y.encodeStateAsUpdate(source))
    const before = Y.encodeStateAsUpdate(document)
    const metrics = analyzeCollaborationDocument(document, before.byteLength)
    const after = Y.encodeStateAsUpdate(document)

    assert.deepEqual(after, before, '只读分析不得改变 Y.Doc')
    assert.equal(metrics.schemaVersion, 5)
    assert.equal(metrics.encodedBytes, before.byteLength)
    assert.equal(metrics.totals.sheetCount, 1)
    assert.equal(metrics.totals.rows, 2)
    assert.equal(metrics.totals.columns, 3)
    assert.equal(metrics.totals.rowRecords, 1)
    assert.equal(metrics.totals.columnRecords, 1)
    assert.equal(metrics.totals.merges, 1)
    assert.equal(metrics.totals.cells.records, 5)
    assert.equal(metrics.totals.cells.valueCells, 2)
    assert.equal(metrics.totals.cells.formulaCells, 1)
    assert.equal(metrics.totals.cells.styledCells, 2)
    assert.equal(metrics.totals.cells.styleReferenceCells, 0)
    assert.equal(metrics.totals.cells.styleOnlyCells, 1)
    assert.equal(metrics.totals.cells.logicallyEmptyCells, 1)
    assert.equal(metrics.totals.cells.distinctStyles, 1)
    assert.equal(metrics.totals.cells.repeatedStyleCells, 1)
    assert.ok(metrics.totals.cells.potentialRepeatedStyleBytes > 0)
    assert.equal(metrics.styleCatalogEntries, 0)
    assert.equal(metrics.sheets[0]?.name, '预算')
  } finally {
    source.destroy()
    document.destroy()
  }
}

function verifyEmptyDocumentRemainsEmpty(): void {
  const document = new Y.Doc()

  try {
    assert.equal(document.share.size, 0)
    const metrics = analyzeCollaborationDocument(document)

    assert.equal(document.share.size, 0, '分析不得创建缺失的 Yjs 根类型')
    assert.equal(metrics.schemaVersion, undefined)
    assert.equal(metrics.totals.sheetCount, 0)
    assert.equal(metrics.totals.cells.records, 0)
  } finally {
    document.destroy()
  }
}

function verifySharedStyleCatalogMetrics(): void {
  const source = new Y.Doc()
  const document = new Y.Doc()

  try {
    const root = createSheetRoot()
    source.getMap<Y.Map<unknown>>('sheets').set('sheet-1', root)
    const cells = root.get('cells')
    assert(cells instanceof Y.Map)
    const style = { bg: { rgb: '#ffffff' }, bl: 1 }

    cells.set('row-1:column-1', { v: 10, s: 'ws-shared-style' })
    cells.set('row-1:column-2', { s: 'ws-shared-style' })
    source.getMap<unknown>('collaborationMeta').set('schemaVersion', 5)
    source.getMap<unknown>('styleCatalog').set('ws-shared-style', style)
    Y.applyUpdate(document, Y.encodeStateAsUpdate(source))

    const metrics = analyzeCollaborationDocument(document)
    assert.equal(metrics.styleCatalogEntries, 1)
    assert.ok(metrics.styleCatalogSerializedBytes > 0)
    assert.equal(metrics.totals.cells.styledCells, 2)
    assert.equal(metrics.totals.cells.styleReferenceCells, 2)
    assert.equal(metrics.totals.cells.distinctStyles, 1)
    assert.equal(metrics.totals.cells.repeatedStyleCells, 1)
  } finally {
    source.destroy()
    document.destroy()
  }
}

function verifyRepeatedStyleBinaryReduction(): void {
  const repeatedDocument = new Y.Doc()
  const catalogDocument = new Y.Doc()

  try {
    const style = {
      ff: 'Arial',
      fs: 12,
      bl: 1,
      bg: { rgb: '#FFF2CC' },
      cl: { rgb: '#C00000' },
      bd: {
        t: { s: 1, cl: { rgb: '#4472C4' } },
        r: { s: 1, cl: { rgb: '#4472C4' } },
        b: { s: 1, cl: { rgb: '#4472C4' } },
        l: { s: 1, cl: { rgb: '#4472C4' } },
      },
      n: { pattern: '¥#,##0.00' },
    }
    const styleId = createCollaborativeStyleId(style)
    const repeatedCells = repeatedDocument.getMap<unknown>('cells')
    const referencedCells = catalogDocument.getMap<unknown>('cells')
    catalogDocument.getMap<unknown>('styleCatalog').set(styleId, style)

    for (let index = 0; index < 500; index += 1) {
      repeatedCells.set(String(index), { v: index, s: style })
      referencedCells.set(String(index), { v: index, s: styleId })
    }

    const repeatedBytes = Y.encodeStateAsUpdate(repeatedDocument).byteLength
    const catalogBytes = Y.encodeStateAsUpdate(catalogDocument).byteLength

    assert.ok(
      catalogBytes < repeatedBytes * 0.5,
      `样式字典体积 ${catalogBytes} 未低于逐格样式体积 ${repeatedBytes} 的一半`,
    )
  } finally {
    repeatedDocument.destroy()
    catalogDocument.destroy()
  }
}

verifyPopulatedDocument()
verifyEmptyDocumentRemainsEmpty()
verifySharedStyleCatalogMetrics()
verifyRepeatedStyleBinaryReduction()
console.log('Collaboration document metrics verification passed.')
