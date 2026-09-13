import assert from 'node:assert/strict'

import type { ICollaborator, UnitRole } from '@univerjs/protocol'

import {
  reconcileSpreadsheetPermissionEditSelection,
  spreadsheetPermissionCollaboratorUserId,
} from '../src/features/collaborative-sheet/components/spreadsheet-permission-user-selection.js'

const readerRole = 0 as UnitRole
const editorRole = 1 as UnitRole

function collaborator(id: string, role: UnitRole): ICollaborator {
  return {
    id,
    role,
    subject: {
      avatar: '',
      name: id,
      userID: id,
    },
  }
}

const previousEditors = [
  collaborator('retained-editor', editorRole),
  collaborator('removed-editor', editorRole),
]
const nextEditors = [
  collaborator('retained-editor', editorRole),
  collaborator('upgraded-viewer', editorRole),
]
const currentViewers = [
  collaborator('existing-viewer', readerRole),
  collaborator('upgraded-viewer', readerRole),
]

const specified = reconcileSpreadsheetPermissionEditSelection(
  previousEditors,
  nextEditors,
  currentViewers,
  'specified',
  readerRole,
)

assert.deepEqual(
  specified.editSelection.map(spreadsheetPermissionCollaboratorUserId),
  ['retained-editor', 'upgraded-viewer'],
)
assert(specified.editSelection.every((item) => item.role === editorRole))
assert.deepEqual(
  specified.viewSelection.map(spreadsheetPermissionCollaboratorUserId),
  ['existing-viewer', 'removed-editor'],
)
assert(specified.viewSelection.every((item) => item.role === readerRole))

const allMembers = reconcileSpreadsheetPermissionEditSelection(
  previousEditors,
  [previousEditors[0]!],
  [],
  'allMembers',
  readerRole,
)
assert.deepEqual(
  allMembers.viewSelection.map(spreadsheetPermissionCollaboratorUserId),
  [],
)

console.log(
  'Spreadsheet permission selection verification passed: edit/view lists remain mutually exclusive and removed editors retain view access under specified-view mode.',
)
