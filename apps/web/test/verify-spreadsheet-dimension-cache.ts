import assert from 'node:assert/strict'
import type { IWorkbookData } from '@univerjs/core'
import * as Y from 'yjs'
import { readSpreadsheetDimensionOrder } from '@weaveoffice/shared'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'

const initial: IWorkbookData = {
  id: 'cache-tests', name: 'Cache', sheetOrder: ['sheet'],
  appVersion: '1.0.3', locale: 'zhCN' as IWorkbookData['locale'], styles: {},
  sheets: { sheet: { id: 'sheet', name: 'Sheet', rowCount: 8, columnCount: 4 } },
}
const workbook = createLocalCollaborativeWorkbook(initial)
const sheet = workbook.getSheet('sheet')!
const rows = sheet.getRowIds()
const columns = sheet.getColumnIds()
sheet.setCell(0, 0, { v: 'ordinary edit', t: 1 })
sheet.rows.set(rows[0]!, { h: 80 })
sheet.meta.set('name', 'Renamed')
workbook.getSheet('sheet') // additive repair must not invalidate unchanged orders
assert.strictEqual(sheet.getRowIds(), rows, 'Value/height/meta/repair transactions retain row cache.')
assert.strictEqual(sheet.getColumnIds(), columns)

// Invalidate before observers, including raw Yjs changes (remote replay/undo do not
// call the local sheet's explicit invalidate helper).
let observedRows: string[] | undefined
sheet.cells.observe(() => { observedRows = sheet.getRowIds() })
workbook.document.transact(() => {
  sheet.rowPositions.set(rows[7]!, '-1/1')
  sheet.setCell(0, 0, { v: 'structure and content', t: 1 })
})
assert.equal(observedRows?.[0], rows[7])
assert.notStrictEqual(sheet.getRowIds(), rows)
assert.strictEqual(sheet.getColumnIds(), columns, 'A row move retains column cache.')
const moved = sheet.getRowIds()
sheet.columnPositions.set(columns[3]!, '-1/1')
assert.strictEqual(sheet.getRowIds(), moved)
assert.equal(sheet.getColumnIds()[0], columns[3])

const root = workbook.sheets.get('sheet')!
const undo = new Y.UndoManager(root, { trackedOrigins: new Set(['raw-structure']) })
workbook.document.transact(() => sheet.rowOrder.delete(2, 1), 'raw-structure')
assert.equal(sheet.getRowIds().length, 7)
undo.undo()
assert.equal(sheet.getRowIds().length, 8)
undo.redo()
assert.equal(sheet.getRowIds().length, 7)
const previousColumns = sheet.getColumnIds()
const replacement = new Y.Map<string>()
previousColumns.forEach((id, index) => replacement.set(id, `${-index}/1`))
root.set('columnPositions', replacement)
assert.deepEqual(readSpreadsheetDimensionOrder(root, 'column'), [...previousColumns].reverse())
const replacementOrder = new Y.Array<string>()
replacementOrder.push(previousColumns.slice(1))
root.set('columnOrder', replacementOrder)
assert.equal(readSpreadsheetDimensionOrder(root, 'column').length, 3)

// Count public on/off calls rather than depending on Yjs's private observer map.
const hooks = new Set<unknown>()
const originalOn = workbook.document.on.bind(workbook.document)
const originalOff = workbook.document.off.bind(workbook.document)
workbook.document.on = (name, handler) => {
  if (name === 'beforeObserverCalls') hooks.add(handler)
  originalOn(name, handler)
  return handler
}
workbook.document.off = (name, handler) => {
  if (name === 'beforeObserverCalls') hooks.delete(handler)
  originalOff(name, handler)
}
for (let index = 0; index < 50; index += 1) {
  const id = `temporary-${index}`
  const temporary = workbook.createSheet(id, { id, name: id, rowCount: 3, columnCount: 3 })
  temporary.getRowIds()
  assert.equal(hooks.size, 1)
  workbook.removeSheet(id)
  assert.equal(hooks.size, 0, 'Deleting a sheet unsubscribes its dimension cache.')
}
const temporary = workbook.createSheet('replaced', { id: 'replaced', name: 'Old', rowCount: 3, columnCount: 3 })
temporary.getRowIds()
workbook.sheets.set('replaced', workbook.sheets.get('replaced')!.clone())
assert.equal(hooks.size, 0, 'Replacing the sheet releases the old root cache.')
workbook.getSheet('replaced')!.getRowIds()
assert.equal(hooks.size, 1)
const remote = new Y.Doc()
Y.applyUpdate(remote, Y.encodeStateAsUpdate(workbook.document))
remote.getMap('sheets').delete('replaced')
Y.applyUpdate(workbook.document, Y.encodeStateAsUpdate(remote))
assert.equal(hooks.size, 0, 'Remote sheet deletion releases the old cache too.')
const restoredOrigin = Symbol('sheet-removal')
const sheetUndo = new Y.UndoManager(workbook.sheets, { trackedOrigins: new Set([restoredOrigin]) })
const restored = workbook.createSheet('restored', { id: 'restored', name: 'Restore', rowCount: 3, columnCount: 3 })
restored.getRowIds()
workbook.document.transact(() => workbook.removeSheet('restored'), restoredOrigin)
assert.equal(hooks.size, 0)
sheetUndo.undo()
assert.equal(workbook.getSheet('restored')!.getRowIds().length, 3)
assert.equal(hooks.size, 1, 'Undo recreates a working subscription.')
const undoRows = workbook.getSheet('restored')!.getRowIds()
workbook.getSheet('restored')!.rowPositions.set(undoRows[2]!, '-1/1')
assert.equal(workbook.getSheet('restored')!.getRowIds()[0], undoRows[2])
workbook.destroy()
assert.equal(hooks.size, 0, 'Destroy releases active subscriptions.')
remote.destroy()
undo.destroy()
sheetUndo.destroy()

const large = createLocalCollaborativeWorkbook({ ...initial,
  sheets: { sheet: { ...initial.sheets.sheet, rowCount: 10_000, columnCount: 100 } },
})
const largeSheet = large.getSheet('sheet')!
const largeRows = largeSheet.getRowIds(), largeColumns = largeSheet.getColumnIds()
let unnecessaryRebuilds = 0
for (let index = 0; index < 100; index += 1) {
  large.getSheet('sheet')!.setCell(index, 0, { v: `edit-${index}`, t: 1 })
  if (largeSheet.getRowIds() !== largeRows || largeSheet.getColumnIds() !== largeColumns) unnecessaryRebuilds += 1
}
assert.equal(unnecessaryRebuilds, 0, '10,000 rows / 100 ordinary edits must not repeat order sorting.')
large.destroy()
console.log('Dimension cache verification passed: precise invalidation, before-observer replay, undo, replacement, remote deletion and subscription cleanup.')
