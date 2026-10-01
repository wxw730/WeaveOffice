import assert from 'node:assert/strict'
import type { IWorkbookData } from '@univerjs/core'
import ExcelJS from 'exceljs'
import * as Y from 'yjs'

import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'
import { createSpreadsheetExporter, decodeCollaborativeWorkbookUpdate } from '../../../packages/spreadsheet-export/src/index.js'

const initial: IWorkbookData = {
  id: 'dimension-move-tests', name: 'Moves', sheetOrder: ['sheet'],
  sheets: { sheet: { id: 'sheet', name: 'Sheet', rowCount: 8, columnCount: 4,
    cellData: Object.fromEntries(Array.from({ length: 8 }, (_, row) => [row,
      Object.fromEntries(Array.from({ length: 4 }, (_, column) => [column, { v: `${row}:${column}`, t: 1 }]))])),
    rowData: { 1: { h: 64 } }, columnData: { 1: { w: 180 } } } },
}
const left = createLocalCollaborativeWorkbook(initial)
const rightDoc = new Y.Doc()
Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(left.document))
const right = createLocalCollaborativeWorkbook(undefined, rightDoc)
const a = left.getSheet('sheet')!
const b = right.getSheet('sheet')!
const ids = [...a.getRowIds()]
const origin = Symbol('local-move')
const undo = new Y.UndoManager(left.document, { trackedOrigins: new Set([origin]) })
left.document.transact(() => a.moveRows(1, 2, 6), origin)
assert.deepEqual(a.getRowIds(), [ids[0], ids[3], ids[4], ids[5], ids[1], ids[2], ids[6], ids[7]])
assert.equal(a.getCell(4, 0)?.v, '1:0')
assert.equal(a.rows.get(a.getRowId(4)!)?.h, 64)
Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(left.document))
assert.deepEqual(a.getRowIds(), b.getRowIds())
const exported = decodeCollaborativeWorkbookUpdate(Y.encodeStateAsUpdate(left.document))
assert.equal(exported.sheets.sheet?.cellData?.[4]?.[0]?.v, '1:0')
rightDoc.transact(() => b.setCell(7, 3, { v: 'remote-kept', t: 1 }), 'remote')
Y.applyUpdate(left.document, Y.encodeStateAsUpdate(rightDoc))
undo.undo()
assert.deepEqual(a.getRowIds(), ids)
assert.equal(a.getCell(7, 3)?.v, 'remote-kept')
undo.redo()
assert.equal(a.getCell(4, 0)?.v, '1:0')
Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(left.document))

// Concurrent moves of the same ID use Y.Map conflict resolution, not duplicate Y.Array members.
left.document.transact(() => a.moveRows(4, 1, 0), origin)
rightDoc.transact(() => b.moveRows(4, 1, 8), 'right-move')
const leftUpdate = Y.encodeStateAsUpdate(left.document)
const rightUpdate = Y.encodeStateAsUpdate(rightDoc)
Y.applyUpdate(left.document, rightUpdate)
Y.applyUpdate(rightDoc, leftUpdate)
assert.deepEqual(a.getRowIds(), b.getRowIds())
assert.equal(new Set(a.getRowIds()).size, ids.length)
assert.equal(a.rowOrder.length, ids.length)
assert.deepEqual(left.toWorkbookData(), right.toWorkbookData())

// Offline insert/delete combined with movement preserves membership and stable cell edits.
const originalMovedId = a.getRowId(2)!
left.document.transact(() => a.moveRows(2, 1, 7), origin)
rightDoc.transact(() => { b.insertRows(3, 1); b.setCell(3, 0, { v: 'inserted', t: 1 }) }, 'right-insert')
Y.applyUpdate(left.document, Y.encodeStateAsUpdate(rightDoc))
Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(left.document))
assert.deepEqual(a.getRowIds(), b.getRowIds())
assert(a.getRowIds().includes(originalMovedId))
assert.equal(a.rowOrder.length, 9)
assert.deepEqual(left.toWorkbookData(), right.toWorkbookData())
const concurrentMovedId = b.getRowId(4)!
const deleteIndex = a.getRowIds().findIndex(id => id !== ids[1] && id !== concurrentMovedId)
const deletedId = a.getRowId(deleteIndex)!
left.document.transact(() => a.removeRows(deleteIndex, 1), origin)
rightDoc.transact(() => b.moveRows(4, 1, 0), 'right-move-with-delete')
Y.applyUpdate(left.document, Y.encodeStateAsUpdate(rightDoc))
Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(left.document))
assert.deepEqual(a.getRowIds(), b.getRowIds())
assert(!a.getRowIds().includes(deletedId))
assert(a.getRowIds().includes(concurrentMovedId))
assert.equal(a.getRowIds().length, 8)
assert.deepEqual(left.toWorkbookData(), right.toWorkbookData())
left.document.transact(() => a.moveColumns(1, 1, 4), origin)
assert.equal(a.getCell(a.getRowIndex(ids[1]!)!, 3)?.v, '1:1')
assert.equal(a.columns.get(a.getColumnId(3)!)?.w, 180)
const snapshot = Y.encodeStateAsUpdate(left.document)
const restoredDoc = new Y.Doc()
Y.applyUpdate(restoredDoc, snapshot)
const restored = createLocalCollaborativeWorkbook(undefined, restoredDoc)
assert.deepEqual(restored.toWorkbookData(), left.toWorkbookData())
// Large insertion batches must not create progressively enormous position strings.
const bulk = createLocalCollaborativeWorkbook(initial)
bulk.document.transact(() => bulk.getSheet('sheet')!.insertRows(2, 1_000), 'bulk')
assert.equal(bulk.getSheet('sheet')!.getRowIds().length, 1_008)
assert(Math.max(...Array.from(bulk.getSheet('sheet')!.rowPositions.values(), value => value.length)) < 200)
// Concurrently hiding every sheet still exports one visible sheet without repair writes.
bulk.document.transact(() => {
  bulk.createSheet('another', { id: 'another', name: 'Another', rowCount: 2, columnCount: 2 })
  bulk.getSheet('another')!.config.set('hidden', 1)
  bulk.getSheet('sheet')!.config.set('hidden', 1)
}, 'hides')
const visibleBefore = Y.encodeStateVector(bulk.document)
assert.equal(bulk.toWorkbookData().sheets.another?.hidden, 0)
assert.equal(decodeCollaborativeWorkbookUpdate(Y.encodeStateAsUpdate(bulk.document)).sheets.another?.hidden, 0)
assert.deepEqual(Y.encodeStateVector(bulk.document), visibleBefore)
bulk.document.transact(() => bulk.getSheet('sheet')!.config.set('tabColor', '#15803D'), 'tab-color')
const xlsxResult = await createSpreadsheetExporter({ async load() {
  return Y.encodeStateAsUpdate(bulk.document)
} }).exportXlsx('visibility-export')
const xlsx = new ExcelJS.Workbook()
const xlsxBuffer = new ArrayBuffer(xlsxResult.data.byteLength)
new Uint8Array(xlsxBuffer).set(xlsxResult.data)
await xlsx.xlsx.load(xlsxBuffer)
assert.equal(xlsx.getWorksheet('Sheet')?.state, 'hidden')
assert.equal(xlsx.getWorksheet('Sheet')?.properties.tabColor?.argb, 'FF15803D')
assert.equal(xlsx.getWorksheet('Another')?.state, 'visible')
bulk.destroy()
undo.destroy()
left.destroy(); right.destroy(); restored.destroy()
console.log('Dimension move verification passed: stable identities, export, refresh, isolated undo/redo, concurrent same-ID moves and offline insertion convergence.')
