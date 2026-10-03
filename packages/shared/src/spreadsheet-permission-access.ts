import type {
  SpreadsheetPermissionSubject,
  SpreadsheetPermissionViewMode,
} from './spreadsheet-permission.js'

export interface SpreadsheetProtectedRangeReadAccessOptions {
  allowCopy: boolean
  canManage: boolean
  currentUserId?: string
  editSubjects: readonly SpreadsheetPermissionSubject[]
  viewAllProtectedRanges?: boolean
  viewMode: SpreadsheetPermissionViewMode
  viewSubjects: readonly SpreadsheetPermissionSubject[]
}

export interface SpreadsheetProtectedRangeReadAccess {
  canCopy: boolean
  canView: boolean
}

/**
 * Shared read policy for native protection rendering and server-side export.
 * Version preview lets the owner view protected ranges without enabling writes.
 */
export function resolveSpreadsheetProtectedRangeReadAccess(
  options: SpreadsheetProtectedRangeReadAccessOptions,
): SpreadsheetProtectedRangeReadAccess {
  const canView =
    options.canManage ||
    options.viewAllProtectedRanges === true ||
    options.viewMode === 'allMembers' ||
    Boolean(
      options.currentUserId &&
        [...options.editSubjects, ...options.viewSubjects].some(
          (subject) =>
            subject.type === 'user' && subject.id === options.currentUserId,
        ),
    )

  return {
    canCopy: options.allowCopy && canView,
    canView,
  }
}
