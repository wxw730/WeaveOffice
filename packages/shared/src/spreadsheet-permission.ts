export type SpreadsheetPermissionSubjectType =
  | 'user'
  | 'department'
  | 'group'
  | 'organization'

export interface SpreadsheetPermissionSubject {
  id: string
  type: SpreadsheetPermissionSubjectType
}

export interface CollaborativeSpreadsheetPermissionRange {
  endColumnId: string
  endRowId: string
  rangeType?: number
  startColumnId: string
  startRowId: string
}

export type SpreadsheetPermissionEditState =
  | 'onlyMe'
  | 'designedUserCanEdit'

export type SpreadsheetPermissionViewMode =
  | 'allMembers'
  | 'specified'
  | 'ownerOnly'

/**
 * Durable counterpart of a Univer native protection rule.
 *
 * `permissionId` is the permission object used by Univer's authorization IO
 * service, while `nativeRuleId` is the ID used by Univer's protection model.
 * Range boundaries use stable row and column IDs so structural collaboration
 * can resolve the native ranges after concurrent insertions and deletions.
 */
export interface CollaborativeSpreadsheetPermissionRule {
  createdBy: string
  description: string
  editSubjects: SpreadsheetPermissionSubject[]
  editState: SpreadsheetPermissionEditState
  nativeRuleId: string
  permissionId: string
  ranges: CollaborativeSpreadsheetPermissionRange[]
  strategies: Array<{ action: number; role: number }>
  unitType: 'range' | 'worksheet'
  viewMode: SpreadsheetPermissionViewMode
  viewSubjects: SpreadsheetPermissionSubject[]
}

export const SPREADSHEET_PERMISSION_USER_SUBJECT = 'user' as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isCollaborativeSpreadsheetPermissionRule(
  value: unknown,
): value is CollaborativeSpreadsheetPermissionRule {
  return (
    isRecord(value) &&
    Array.isArray(value.editSubjects) &&
    value.editSubjects.every(
      (subject) =>
        isRecord(subject) &&
        typeof subject.id === 'string' &&
        Boolean(subject.id) &&
        ['user', 'department', 'group', 'organization'].includes(
          String(subject.type),
        ),
    ) &&
    typeof value.createdBy === 'string' &&
    typeof value.description === 'string' &&
    ['onlyMe', 'designedUserCanEdit'].includes(String(value.editState)) &&
    typeof value.nativeRuleId === 'string' &&
    Boolean(value.nativeRuleId) &&
    typeof value.permissionId === 'string' &&
    Boolean(value.permissionId) &&
    Array.isArray(value.ranges) &&
    value.ranges.every(
      (range) =>
        isRecord(range) &&
        typeof range.startRowId === 'string' &&
        typeof range.endRowId === 'string' &&
        typeof range.startColumnId === 'string' &&
        typeof range.endColumnId === 'string' &&
        (range.rangeType === undefined || typeof range.rangeType === 'number'),
    ) &&
    Array.isArray(value.strategies) &&
    value.strategies.every(
      (strategy) =>
        isRecord(strategy) &&
        typeof strategy.action === 'number' &&
        typeof strategy.role === 'number',
    ) &&
    ['range', 'worksheet'].includes(String(value.unitType)) &&
    ['allMembers', 'specified', 'ownerOnly'].includes(String(value.viewMode)) &&
    Array.isArray(value.viewSubjects) &&
    value.viewSubjects.every(
      (subject) =>
        isRecord(subject) &&
        typeof subject.id === 'string' &&
        Boolean(subject.id) &&
        ['user', 'department', 'group', 'organization'].includes(
          String(subject.type),
        ),
    ) &&
    (value.unitType === 'worksheet'
      ? value.ranges.length === 0
      : value.ranges.length > 0)
  )
}
