import assert from 'node:assert/strict'
import type { IDocumentBody } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import { trackUncommittedCellEdit } from '../src/features/collaborative-sheet/services/uncommitted-cell-edit'

const names = ['BeforeSheetEditStart', 'SheetEditStarted', 'SheetEditChanging', 'BeforeSheetEditEnd', 'SheetEditEnded', 'BeforeCommandExecute', 'CommandExecuted'] as const
type EventName = typeof names[number]
const listeners = new Map<EventName, (payload: unknown) => void>()
const transitions: boolean[] = []
let body: IDocumentBody = { dataStream: 'base\r\n', textRuns: [] }
let editing = false
let replacing = false
const api = {
  Event: Object.fromEntries(names.map(name => [name, name])),
  addEvent(name: EventName, listener: (payload: unknown) => void) {
    listeners.set(name, listener)
    return { dispose() { listeners.delete(name) } }
  },
} as unknown as FUniver
const tracker = trackUncommittedCellEdit({ api, readBody: () => body, isReplacingEditStart: () => replacing,
  formulaHighlight: { commandId: 'highlight', unitId: 'editor' }, onChange: dirty => transitions.push(dirty) })
const fire = (name: EventName, payload: unknown = {}) => listeners.get(name)?.(payload)
const start = () => {
  fire('BeforeSheetEditStart', { workbook: { isCellEditing: () => editing } })
  editing = true
  fire('SheetEditStarted')
}

assert.equal(tracker.hasChanges(), false)
start()
assert.equal(tracker.hasChanges(), false, 'opening an unchanged editor is clean')
body = { ...body, dataStream: 'base123\r\n' }
fire('SheetEditChanging')
assert.equal(tracker.hasChanges(), true)
fire('SheetEditStarted')
assert.equal(tracker.hasChanges(), true, 'a repeated visibility event cannot reset the baseline')
body = { dataStream: 'base\r\n', tables: [] }
fire('SheetEditChanging')
assert.equal(tracker.hasChanges(), false, 'native undo may introduce optional empty collections')
body = { dataStream: 'base\r\n', textRuns: [{ st: 0, ed: 4, ts: { bl: 1 } }] }
fire('SheetEditChanging')
assert.equal(tracker.hasChanges(), true, 'rich text formatting is also a draft')
tracker.setPromptVisible(true)
for (const isConfirm of [false, true]) {
  const event = { isConfirm, cancel: false }
  fire('BeforeSheetEditEnd', event)
  assert.equal(event.cancel, true, 'modal focus/shortcuts must not submit or discard')
}
tracker.setPromptVisible(false)
const discard = { isConfirm: false, cancel: false }
fire('BeforeSheetEditEnd', discard)
assert.equal(discard.cancel, false)
fire('SheetEditEnded')
editing = false
assert.equal(tracker.hasChanges(), false)

// Formula / number-format normalization on entry is not local user input.
body = { dataStream: '=SUM(1,2)\r\n' }
fire('BeforeSheetEditStart', { workbook: { isCellEditing: () => false } })
body = { ...body, textRuns: [{ st: 0, ed: 9, ts: { cl: { rgb: '#008000' } } }] }
fire('SheetEditStarted')
assert.equal(tracker.hasChanges(), false)
const highlight = { id: 'highlight', params: { unitId: 'editor' } }
fire('BeforeCommandExecute', highlight)
body = { ...body, textRuns: [{ st: 0, ed: 9, ts: { cl: { rgb: '#0000FF' } } }] }
fire('SheetEditChanging')
fire('CommandExecuted', highlight)
assert.equal(tracker.hasChanges(), false, 'asynchronous formula coloring is not input')
fire('BeforeCommandExecute', highlight)
body = { ...body, dataStream: '=SUM(A1)\r\n' }
fire('SheetEditChanging')
fire('CommandExecuted', highlight)
assert.equal(tracker.hasChanges(), true, 'a reference click that changes formula text is input')
fire('SheetEditEnded')

// Typing-to-replace clears the editor during the visibility operation itself.
body = { dataStream: 'old\r\n' }
replacing = true
fire('BeforeSheetEditStart', { workbook: { isCellEditing: () => false } })
body = { dataStream: '\r\n' }
fire('SheetEditStarted')
assert.equal(tracker.hasChanges(), true)
tracker.reset()
body = { dataStream: 'remote update, not an active local draft\r\n' }
fire('SheetEditChanging')
assert.equal(tracker.hasChanges(), false)
tracker.dispose()
assert.equal(listeners.size, 0)
assert.deepEqual(transitions, [true, false, true, false, true, false, true, false, true, false])
console.log('Uncommitted cell edit verification passed: native baseline, undo, rich text, prompt gate, replacement, reset and disposal.')
