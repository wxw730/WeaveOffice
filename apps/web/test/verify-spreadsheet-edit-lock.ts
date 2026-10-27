import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import type { WebsocketProvider } from 'y-websocket'
import { CollaborationAwareness } from '../src/features/collaborative-sheet/collaboration/collaboration-awareness.js'
import { getEditLockTargets, matrixTouchesRange, rangesOverlap } from '../src/features/collaborative-sheet/adapters/spreadsheet-edit-lock-targets.js'

class Provider extends EventEmitter {
  readonly document = new Y.Doc()
  readonly awareness = new Awareness(this.document)
  wsconnected = true
  wsconnecting = false
  synced = true
  destroy() { this.awareness.destroy(); this.document.destroy() }
}
const first = new Provider(), second = new Provider()
const awareness = new CollaborationAwareness(first as unknown as WebsocketProvider, { id: 'alice', name: 'Alice' })
try {
  const vector = Y.encodeStateVector(first.document)
  const range = { startRow: 1, endRow: 2, startColumn: 3, endColumn: 4 }
  const claim = { claimId: 'claim-1', sheetId: 'sheet-1', range }
  awareness.updateEditingCell(claim)
  awareness.updateLocation('sheet-2', [range])
  assert.deepEqual(awareness.getSnapshot().connections.find(p => p.isLocal)!.editingCell, claim)
  awareness.updateDocumentSelections([])
  assert.deepEqual(awareness.getSnapshot().connections.find(p => p.isLocal)!.editingCell, claim)
  assert.deepEqual(Y.encodeStateVector(first.document), vector)
  first.emit('status', { status: 'disconnected' })
  assert.equal(awareness.getSnapshot().connections.find(p => p.isLocal)!.editingCell, null)
  second.awareness.setLocalState({ user: { id: 'bob', name: 'Bob', color: '#2563EB' },
    selectedSheetId: 'sheet-1', selections: [], editingCell: claim })
  const send = () => applyAwarenessUpdate(first.awareness,
    encodeAwarenessUpdate(second.awareness, [second.awareness.clientID]), 'test')
  send()
  assert.deepEqual(awareness.getSnapshot().connections.find(p => !p.isLocal)!.editingCell, claim)
  for (const editingCell of [{ ...claim, range: { ...range, startRow: -1 } },
    { ...claim, sheetId: '' }, { ...claim, claimId: 'x'.repeat(65) }, { ...claim, range: null }]) {
    second.awareness.setLocalStateField('editingCell', editingCell)
    send()
    assert.equal(awareness.getSnapshot().connections.find(p => !p.isLocal)!.editingCell, null)
  }
  let notifications = 0
  const unsubscribe = awareness.subscribe(() => notifications++)
  const before = notifications
  first.synced = false
  first.emit('status', { status: 'connected' })
  assert.equal(awareness.getSnapshot().synced, false)
  first.synced = true
  first.emit('sync', true)
  assert.equal(awareness.getSnapshot().synced, true)
  assert.ok(notifications >= before + 2)
  unsubscribe()

  assert.ok(rangesOverlap(range, { ...range, startRow: 2, endRow: 4 }))
  assert.equal(rangesOverlap(range, { ...range, startColumn: 5, endColumn: 6 }), false)
  assert.ok(matrixTouchesRange({ 2: { 3: null } }, range))
  assert.equal(matrixTouchesRange({ 3: { 3: { v: 1 } } }, range), false)
  assert.ok(matrixTouchesRange(null, range))
  const selection = () => [range]
  for (const id of ['sheet.command.clear-selection-content', 'sheet.command.set-style',
    'sheet.command.set-range-bold', 'sheet.command.numfmt.set.percent', 'sheet.mutation.reorder-range']) {
    assert.deepEqual(getEditLockTargets(id, {}, 'book', 'sheet-1', selection)!.targets[0]!.range, range)
  }
  for (const id of ['sheet.command.insert-row-before', 'sheet.mutation.remove-rows',
    'sheet.command.move-columns', 'sheet.command.delete-range-move-up', 'sheet.command.remove-sheet']) {
    assert.equal(getEditLockTargets(id, {}, 'book', 'sheet-1', selection)!.structural, true, id)
  }
  assert.equal(getEditLockTargets('sheet.operation.set-selections', {}, 'book', 'sheet-1', selection), null)
  assert.equal(getEditLockTargets('doc.command.insert-text', {}, 'book', 'sheet-1', selection), null)
  assert.equal(getEditLockTargets('sheet.command.set-col-width', {}, 'book', 'sheet-1', selection), null)
  assert.deepEqual(getEditLockTargets('sheet.command.move-range', {
    fromRange: range, toRange: range, fromSubUnitId: 'source', toSubUnitId: 'target',
  }, 'book', 'sheet-1', selection)!.targets.map(t => t.sheetId), ['source', 'target'])
  assert.deepEqual(getEditLockTargets('sheet.mutation.set.numfmt', {
    values: { format1: { ranges: [range] } },
  }, 'book', 'sheet-1', () => [])!.targets[0]!.range, range)
  console.log('Spreadsheet edit-lock awareness, parsing, lifecycle and command-target checks passed.')
} finally { awareness.destroy(); first.destroy(); second.destroy() }
