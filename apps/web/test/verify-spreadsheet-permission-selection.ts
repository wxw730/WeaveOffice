import assert from 'node:assert/strict'

import type { ICollaborator, UnitRole } from '@univerjs/protocol'
import type { CollaborativeSpreadsheetPermissionRule } from '@weaveoffice/shared'
import {
  ApiError,
  getApiErrorPresentation,
  toErrorPresentation,
} from '../src/lib/api-client.js'

import { resolveSpreadsheetProtectedRangeReadAccess } from '../src/features/collaborative-sheet/adapters/spreadsheet-permission-access.js'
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

const permissionRule: CollaborativeSpreadsheetPermissionRule = {
  createdBy: 'owner',
  description: 'version-preview-permission',
  editState: 'designedUserCanEdit',
  editSubjects: [{ id: 'range-editor', type: 'user' }],
  nativeRuleId: 'native-rule',
  permissionId: 'permission-object',
  ranges: [
    {
      endColumnId: 'column-a',
      endRowId: 'row-1',
      startColumnId: 'column-a',
      startRowId: 'row-1',
    },
  ],
  strategies: [],
  unitType: 'range',
  viewMode: 'specified',
  viewSubjects: [{ id: 'range-viewer', type: 'user' }],
}

function permissionResults(
  userId: string,
  viewAllProtectedRanges = false,
): { canCopy: boolean; canView: boolean } {
  return resolveSpreadsheetProtectedRangeReadAccess({
    allowCopy: true,
    canManage: false,
    currentUserId: userId,
    editSubjects: permissionRule.editSubjects,
    viewAllProtectedRanges,
    viewMode: permissionRule.viewMode,
    viewSubjects: permissionRule.viewSubjects,
  })
}

const hiddenUserPermissions = permissionResults('excluded-user')
assert.deepEqual(hiddenUserPermissions, { canCopy: false, canView: false })

const viewOnlyPermissions = permissionResults('range-viewer')
assert.deepEqual(viewOnlyPermissions, { canCopy: true, canView: true })

const editorPermissions = permissionResults('range-editor')
assert.deepEqual(editorPermissions, { canCopy: true, canView: true })

const ownerPreviewPermissions = permissionResults('owner', true)
assert.deepEqual(ownerPreviewPermissions, { canCopy: true, canView: true })

assert.deepEqual(
  resolveSpreadsheetProtectedRangeReadAccess({
    allowCopy: false,
    canManage: false,
    currentUserId: 'range-viewer',
    editSubjects: permissionRule.editSubjects,
    viewMode: permissionRule.viewMode,
    viewSubjects: permissionRule.viewSubjects,
  }),
  { canCopy: false, canView: true },
)

const exportDeniedPresentation = {
  title: '无法导出表格',
  message: '当前表格包含你无权查看的工作表或单元格，无法导出。',
}
assert.deepEqual(
  getApiErrorPresentation('XLSX_EXPORT_VIEW_ACCESS_DENIED', 403),
  exportDeniedPresentation,
)
assert.deepEqual(
  toErrorPresentation(
    new ApiError(403, 'XLSX_EXPORT_VIEW_ACCESS_DENIED', 'internal details'),
    { title: '导出失败', message: '生成文件失败。' },
  ),
  exportDeniedPresentation,
)

console.log(
  'Spreadsheet permission verification passed: edit/view lists remain mutually exclusive, and version-preview view/copy access follows the saved rule without enabling edits.',
)
