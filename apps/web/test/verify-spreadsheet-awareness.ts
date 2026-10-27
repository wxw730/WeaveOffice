import assert from 'node:assert/strict'
import type { IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { ISelectionWithStyle } from '@univerjs/sheets'
import { Subject } from 'rxjs'
import { createUniverAwarenessAdapter } from '../src/features/collaborative-sheet/adapters/univer-awareness-adapter.js'
import type {
  CollaborationAwareness,
  CollaborationAwarenessSnapshot,
  CollaborationSelection,
} from '../src/features/collaborative-sheet/collaboration/collaboration-awareness.js'

const selections = new Subject<ISelectionWithStyle[] | null>()
const hoveredCells = new Subject<null>()
const container = Object.assign(new EventTarget(), { ownerDocument: { defaultView: null } })
let activeWorkbookId = 'workbook'
let activeSheetId = 'sheet-1'
let unsubscribed = false
let highlightsDisposed = 0
let activeSheetEvent: (() => void) | undefined
let lifecycleEvent: (() => void) | undefined
let awarenessEvent: (() => void) | undefined
let listenersDisposed = 0
const published: { sheetId: string; ranges: CollaborationSelection[] }[] = []
const highlights: IRange[][] = []
const snapshot: CollaborationAwarenessSnapshot = {
  connectionStatus: 'connected', users: [], connections: [{
    clientId: 2, connectionCount: 1, isLocal: false,
    user: { id: 'peer', name: 'Peer', color: '#2563EB' },
    selectedSheetId: 'sheet-1',
    selections: [{ startRow: 3, startColumn: 2, endRow: 20, endColumn: 20 }],
  }],
}
const worksheet = {
  getSheetId: () => activeSheetId,
  getSelection: () => ({ getActiveRangeList: () => [] }),
  getSheet: () => ({ getRowCount: () => 10, getColumnCount: () => 10 }),
  getRange: (row: number, column: number, rows: number, columns: number) => ({
    startRow: row, startColumn: column, endRow: row + rows - 1, endColumn: column + columns - 1,
  }),
  highlightRanges(ranges: IRange[]) {
    highlights.push(ranges)
    return { dispose() { highlightsDisposed++ } }
  },
}
const workbook = { getId: () => activeWorkbookId, getActiveSheet: () => worksheet }
const adapter = createUniverAwarenessAdapter({
  workbookId: 'workbook', selectionsService: { selectionChanged$: selections },
  container: container as unknown as HTMLElement,
  markSelectionService: { getShapeMap: () => new Map() },
  hoverManager: { currentPosition$: hoveredCells },
  univerAPI: {
    Event: { ActiveSheetChanged: 'ActiveSheetChanged', LifeCycleChanged: 'LifeCycleChanged' },
    addEvent(event: string, callback: (event: { workbook: typeof workbook; activeSheet: typeof worksheet }) => void) {
      if (event === 'ActiveSheetChanged') {
        activeSheetEvent = () => callback({ workbook, activeSheet: worksheet })
      } else {
        assert.equal(event, 'LifeCycleChanged', 'Do not depend on the broken UI Facade selection event.')
        lifecycleEvent = () => callback({ workbook, activeSheet: worksheet })
      }
      return { dispose() { listenersDisposed++ } }
    },
    getWorkbook: () => workbook,
    getActiveWorkbook: () => workbook,
  } as unknown as FUniver,
  awareness: {
    subscribe(listener: () => void) {
      awarenessEvent = listener
      listener()
      return () => { unsubscribed = true }
    },
    getSnapshot: () => snapshot,
    updateLocation(sheetId: string, ranges: CollaborationSelection[]) { published.push({ sheetId, ranges }) },
  } as unknown as CollaborationAwareness,
})

// A peer already present before editor creation is drawn, and out-of-bounds
// selection ends are clamped rather than rejected or expanded into cells.
assert.deepEqual(highlights, [[{ startRow: 3, startColumn: 2, endRow: 9, endColumn: 9 }]])
const range = { startRow: 1, startColumn: 2, endRow: 3, endColumn: 4 }
selections.next([{ range, primary: null, style: null }])
assert.deepEqual(published.at(-1), { sheetId: 'sheet-1', ranges: [range] })
activeWorkbookId = 'preview'
const count = published.length
selections.next([{ range, primary: null, style: null }])
assert.equal(published.length, count, 'Ignore another workbook selection.')
activeWorkbookId = 'workbook'
selections.next(null)
assert.deepEqual(published.at(-1), { sheetId: 'sheet-1', ranges: [] })
activeSheetId = 'sheet-2'
activeSheetEvent!()
assert.deepEqual(published.at(-1), { sheetId: 'sheet-2', ranges: [] })
assert.equal(highlightsDisposed, 1)
activeSheetId = 'sheet-1'
awarenessEvent!()
assert.equal(highlights.length, 2)
// A queued native control refresh must not recreate labels after teardown.
lifecycleEvent!()
adapter.dispose()
adapter.dispose()
await Promise.resolve()
assert.equal(highlightsDisposed, 2)
assert.equal(listenersDisposed, 2)
assert.equal(unsubscribed, true)
const disposedCount = published.length
selections.next([{ range, primary: null, style: null }])
assert.equal(published.length, disposedCount, 'No selection broadcasts after teardown.')
assert.equal(selections.observed, false, 'Native model subscription is released.')
assert.equal(hoveredCells.observed, false, 'Native cell hover subscription is released.')
selections.complete()
console.log('Spreadsheet native selection publication, peer highlighting and teardown verification passed.')
