import assert from 'node:assert/strict'

import {
  createSpreadsheetInitializationPerformanceRecorder,
  type SpreadsheetEditorResourceTiming,
} from '../src/features/collaborative-sheet/services/spreadsheet-initialization-performance.js'

const editorResource: SpreadsheetEditorResourceTiming = {
  decodedBodyBytes: 800,
  durationMs: 12.5,
  encodedBodyBytes: 500,
  name: 'StandaloneSpreadsheet-test.js',
  transferBytes: 620,
}

let currentTime = 100
let completionCount = 0
const recorder = createSpreadsheetInitializationPerformanceRecorder({
  documentId: 'performance-document',
  getEditorResourceTiming: () => editorResource,
  now: () => currentTime,
  onComplete() {
    completionCount += 1
  },
  toISOString: () => '2026-08-31T00:00:00.000Z',
})

currentTime = 115
recorder.mark('document-access-ready')
currentTime = 135
recorder.mark('collaboration-connected')
currentTime = 195
recorder.mark('collaboration-synced')
currentTime = 207.345
recorder.mark('workbook-materialized')
currentTime = 277.349
recorder.mark('editor-ready')
currentTime = 293.999

const snapshot = recorder.complete()

assert.deepEqual(snapshot, {
  documentId: 'performance-document',
  editorResource,
  finishedAt: '2026-08-31T00:00:00.000Z',
  phases: {
    collaborationConnectionMs: 20,
    documentAccessMs: 15,
    editorInitializationMs: 70,
    firstRenderMs: 16.65,
    initialSyncMs: 60,
    totalMs: 194,
    workbookMaterializationMs: 12.35,
  },
  version: 1,
})
assert.equal(recorder.complete(), snapshot)
assert.equal(completionCount, 1)

let immediateSyncTime = 0
const immediateSyncRecorder =
  createSpreadsheetInitializationPerformanceRecorder({
    documentId: 'already-synced-document',
    now: () => immediateSyncTime,
    toISOString: () => '2026-08-31T00:00:00.000Z',
  })

immediateSyncTime = 5
immediateSyncRecorder.mark('document-access-ready')
immediateSyncTime = 8
immediateSyncRecorder.mark('collaboration-synced')
immediateSyncTime = 9
immediateSyncRecorder.mark('workbook-materialized')
immediateSyncTime = 12
immediateSyncRecorder.mark('editor-ready')
immediateSyncTime = 14

assert.deepEqual(immediateSyncRecorder.complete().phases, {
  collaborationConnectionMs: 3,
  documentAccessMs: 5,
  editorInitializationMs: 3,
  firstRenderMs: 2,
  initialSyncMs: 0,
  totalMs: 14,
  workbookMaterializationMs: 1,
})

console.log(
  'Spreadsheet initialization performance verification passed: deterministic phases, resource timing, immediate sync, and idempotent completion.',
)
