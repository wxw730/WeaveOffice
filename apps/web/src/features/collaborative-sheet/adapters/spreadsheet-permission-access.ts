import type {
  SpreadsheetPermissionSubject,
  SpreadsheetPermissionViewMode,
} from '@weaveoffice/shared'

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
 * Resolves read access independently from edit access.
 *
 * Version preview uses `viewAllProtectedRanges` for the document owner while
 * keeping permission management and every write action disabled.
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
