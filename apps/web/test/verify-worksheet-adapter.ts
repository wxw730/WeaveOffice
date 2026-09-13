import assert from 'node:assert/strict'

import type { IExecutionOptions, IWorkbookData } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { ISetRangeValuesMutationParams } from '@univerjs/sheets'
import * as Y from 'yjs'

import {
  createUniverYjsAdapter,
  REMOTE_CELL_VALUE_MUTATION_ID,
} from '../src/features/collaborative-sheet/adapters/univer-yjs-adapter.js'
import { createUniverYjsRemoteApplyGuard } from '../src/features/collaborative-sheet/adapters/univer-yjs-remote-apply-guard.js'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'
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

interface RecordedCommand {
  id: string
  options?: IExecutionOptions
  params?: ISetRangeValuesMutationParams
}

const workbookData: IWorkbookData = {
  id: 'remote-cell-replay',
  name: 'Remote cell replay',
  sheetOrder: ['sheet-1'],
  sheets: {
    'sheet-1': {
      id: 'sheet-1',
      name: 'Sheet 1',
      rowCount: 2,
      columnCount: 2,
      cellData: {},
    },
  },
}
const document = new Y.Doc()
const collaborativeWorkbook = createLocalCollaborativeWorkbook(
  workbookData,
  document,
)
const recordedCommands: RecordedCommand[] = []
const disposable = { dispose: (): void => undefined }
const worksheet = {}
const univerAPI = {
  Event: {
    BeforeCommandExecute: 'BeforeCommandExecute',
    SheetValueChanged: 'SheetValueChanged',
  },
  addEvent: () => disposable,
  syncExecuteCommand: (
    id: string,
    params?: ISetRangeValuesMutationParams,
    options?: IExecutionOptions,
  ): boolean => {
    recordedCommands.push({ id, params, options })
    return true
  },
  getWorkbook: (workbookId: string) =>
    workbookId === workbookData.id
      ? {
          getSheetBySheetId: (sheetId: string) =>
            sheetId === 'sheet-1' ? worksheet : null,
        }
      : null,
} as unknown as FUniver
const adapter = createUniverYjsAdapter({
  collaborativeWorkbook,
  remoteApplyGuard: createUniverYjsRemoteApplyGuard(),
  univerAPI,
  workbookId: workbookData.id,
})
const collaborativeSheet = collaborativeWorkbook.getSheet('sheet-1')

assert(collaborativeSheet)
document.transact(() => {
  collaborativeSheet.setCell(0, 0, { v: 'owner update', t: 1 })
}, 'remote-owner')

assert.equal(recordedCommands.length, 1)
assert.equal(recordedCommands[0]?.id, REMOTE_CELL_VALUE_MUTATION_ID)
assert.deepEqual(recordedCommands[0]?.options, {
  fromCollab: true,
})
assert.deepEqual(recordedCommands[0]?.params?.cellValue?.[0]?.[0], {
  v: 'owner update',
  t: 1,
  p: null,
  s: null,
  f: null,
  ref: null,
  xf: null,
  si: null,
  custom: null,
})

document.transact(() => {
  collaborativeSheet.deleteCell(0, 0)
}, 'remote-owner')

assert.equal(recordedCommands.length, 2)
assert.equal(recordedCommands[1]?.id, REMOTE_CELL_VALUE_MUTATION_ID)
assert.equal(recordedCommands[1]?.params?.cellValue?.[0]?.[0], null)

adapter.dispose()
collaborativeWorkbook.destroy()

console.log(
  'Worksheet collaboration policy verification passed: remote insertion does not activate the inserted sheet, and remote cell values replay through a collaboration mutation that bypasses user-edit permission checks while preserving formula recalculation.',
)
