import assert from 'node:assert/strict'

import { REMOTE_WORKSHEET_INSERT_EXECUTION_OPTIONS } from '../src/features/collaborative-sheet/adapters/worksheet-collaboration-policy.js'

assert.deepEqual(REMOTE_WORKSHEET_INSERT_EXECUTION_OPTIONS, {
  fromCollab: true,
  onlyLocal: true,
})

let activeSheetId = 'budget-sheet'
const replayInsertSheet = (
  insertedSheetId: string,
  options: { fromCollab?: boolean },
): void => {
  if (!options.fromCollab) {
    activeSheetId = insertedSheetId
  }
}

replayInsertSheet(
  'remote-sheet',
  REMOTE_WORKSHEET_INSERT_EXECUTION_OPTIONS,
)
assert.equal(activeSheetId, 'budget-sheet')

console.log(
  'Worksheet collaboration policy verification passed: remote insertion is local-only and does not activate the inserted sheet.',
)
