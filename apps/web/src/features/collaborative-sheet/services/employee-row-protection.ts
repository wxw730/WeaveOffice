import type { ICellData, IRange } from '@univerjs/core'
import type { CollaborativeSpreadsheetPermissionRule } from '@weaveoffice/shared'
import { isCollaborativeSpreadsheetPermissionRule } from '@weaveoffice/shared'
import * as Y from 'yjs'
import type { LocalCollaborativeSheet, LocalCollaborativeWorkbook } from '../collaboration'
import { parseCellIdentityKey } from '../collaboration/cell-key'
import { createUuidV4 } from '../collaboration/random-uuid'
import { isValidUserId } from '../../../lib/form-validation'

// An ID namespace marks ownership without hiding machine state in editable descriptions
// or introducing a different permission protocol. Existing native/Yjs rules do the work.
export const EMPLOYEE_PROTECTION_PREFIX = 'weaveoffice.employee-row.v1:'
const protectionOrigin = Symbol('employee-row-protection')
const errorValues = new Set(['#N/A', '#VALUE!', '#REF!', '#DIV/0!', '#NUM!', '#NAME?', '#NULL!', '#SPILL!', '#CALC!'])

export interface EmployeeProtectionColumn { index: number; label: string }
export interface EmployeeProtectionInspection {
  sheetId: string
  sheetName: string
  enabled: boolean
  column?: number
  columns: EmployeeProtectionColumn[]
  dataRowCount: number
}

export function columnName(index: number): string {
  let name = '', value = index + 1
  while (value > 0) { value--; name = String.fromCharCode(65 + value % 26) + name; value = Math.floor(value / 26) }
  return name
}

function plainValue(cell: ICellData | undefined): string {
  if (!cell) return ''
  if (cell.p?.body?.dataStream !== undefined) return cell.p.body.dataStream.replace(/\r\n$/u, '').trim()
  return typeof cell.v === 'string' || typeof cell.v === 'number' || typeof cell.v === 'boolean' ? String(cell.v).trim() : ''
}

function hasValue(cell: ICellData): boolean {
  return Boolean(cell.f || cell.si || plainValue(cell) || cell.p?.body?.customBlocks?.length)
}

function requireFixedValue(cell: ICellData | undefined, address: string): string {
  const value = plainValue(cell)
  if (cell?.f || cell?.si || errorValues.has(value) || (typeof cell?.v === 'number' && !Number.isFinite(cell.v))) {
    throw new Error(`${address} 必须填写固定的正常值，不能使用公式或错误值。`)
  }
  return value
}

export function isEmployeeProtectionRule(rule: Pick<CollaborativeSpreadsheetPermissionRule, 'nativeRuleId'>): boolean {
  return rule.nativeRuleId.startsWith(EMPLOYEE_PROTECTION_PREFIX)
}

export function employeeProtectionColumn(sheet: LocalCollaborativeSheet): number | undefined {
  const rules = sheet.getPermissionRules().filter(isEmployeeProtectionRule)
  if (rules.length === 0) return undefined
  const columns = new Set<string>()
  for (const rule of rules) {
    const encoded = rule.nativeRuleId.slice(EMPLOYEE_PROTECTION_PREFIX.length).split(':')[0]!
    try { columns.add(decodeURIComponent(encoded)) } catch { return -1 }
  }
  // Concurrent owner windows may configure different columns. Do not silently
  // pick a winner or grant against the wrong identity; require explicit reset.
  if (columns.size !== 1) return -1
  return sheet.getColumnIndex([...columns][0]!) ?? -1
}

/** Scan only physically populated cells, not the allocated row × column rectangle. */
function readData(sheet: LocalCollaborativeSheet) {
  const rowIndexes = new Map(sheet.getRowIds().map((id, index) => [id, index]))
  const columnIndexes = new Map(sheet.getColumnIds().map((id, index) => [id, index]))
  const cells = new Map<number, Map<number, ICellData>>()
  let lastRow = -1, lastColumn = -1
  for (const [key, cell] of sheet.cells) {
    if (!hasValue(cell)) continue
    const identity = parseCellIdentityKey(key)
    const row = rowIndexes.get(identity.rowId), column = columnIndexes.get(identity.columnId)
    if (row === undefined || column === undefined) continue
    let columns = cells.get(row)
    if (!columns) { columns = new Map(); cells.set(row, columns) }
    columns.set(column, cell)
    lastRow = Math.max(lastRow, row); lastColumn = Math.max(lastColumn, column)
  }
  for (const merge of sheet.getMergeRanges()) {
    if (cells.get(merge.startRow)?.has(merge.startColumn)) lastColumn = Math.max(lastColumn, merge.endColumn)
  }
  return { cells, lastRow, lastColumn }
}

function validateMerges(sheet: LocalCollaborativeSheet, column?: number): void {
  for (const merge of sheet.getMergeRanges()) {
    if (merge.startRow === 0 || merge.startRow !== merge.endRow ||
      (column !== undefined && column >= merge.startColumn && column <= merge.endColumn)) {
      const address = `${columnName(merge.startColumn)}${merge.startRow + 1}:${columnName(merge.endColumn)}${merge.endRow + 1}`
      throw new Error(`合并单元格 ${address} 影响按行防护，请先取消该合并后再配置。`)
    }
  }
}

export function inspectEmployeeProtection(sheetId: string, sheet: LocalCollaborativeSheet): EmployeeProtectionInspection {
  const column = employeeProtectionColumn(sheet)
  if (column !== undefined) {
    return { sheetId, sheetName: String(sheet.getMeta().name ?? sheetId), enabled: true, column,
      columns: column < 0 ? [] : [{ index: column, label: `${plainValue(sheet.getCell(0, column))}（第${column + 1}列）` }], dataRowCount: 0 }
  }
  if (sheet.getPermissionRules().length > 0) throw new Error('当前工作表已有保护规则，请先处理已有保护，再配置一键防护。')
  validateMerges(sheet)
  const data = readData(sheet)
  if (data.lastRow < 1) throw new Error('至少需要第一行表头和一行数据，才能配置一键防护。')
  const names: string[] = []
  for (let index = 0; index <= data.lastColumn; index++) {
    const value = requireFixedValue(data.cells.get(0)?.get(index), `${columnName(index)}1`)
    if (!value) throw new Error(`第一行第${index + 1}列（${columnName(index)}1）表头为空，请填写后再配置。`)
    names.push(value)
  }
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return {
    sheetId, sheetName: String(sheet.getMeta().name ?? sheetId), enabled: false, dataRowCount: data.lastRow,
    columns: names.map((name, index) => ({ index, label: counts.get(name)! > 1 ? `${name}（第${index + 1}列）` : name })),
  }
}

function appendRow(ranges: IRange[], row: number, lastColumn: number): void {
  const last = ranges.at(-1)
  if (last && last.endRow + 1 === row) last.endRow = row
  else ranges.push({ startRow: row, endRow: row, startColumn: 0, endColumn: lastColumn })
}

export function enableEmployeeProtection(
  workbook: LocalCollaborativeWorkbook, sheetId: string, column: number, ownerId: string,
  readNumericDisplay?: (row: number, column: number) => string,
): void {
  const sheet = workbook.getSheet(sheetId)
  if (!sheet) throw new Error('工作表已不存在，请重新打开配置。')
  const inspection = inspectEmployeeProtection(sheetId, sheet)
  if (inspection.enabled) throw new Error('当前工作表已开启一键防护，请先关闭再重新配置。')
  if (!inspection.columns.some(item => item.index === column)) throw new Error('请选择有效的工号列。')
  validateMerges(sheet, column)
  const data = readData(sheet)
  const lastColumn = sheet.columnOrder.length - 1
  const groups = new Map<string, IRange[]>()
  const unassigned: IRange[] = []
  for (let row = 1; row <= data.lastRow; row++) {
    const cell = data.cells.get(row)?.get(column)
    const rawValue = requireFixedValue(cell, `${columnName(column)}${row + 1}`)
    const employeeId = typeof cell?.v === 'number' && readNumericDisplay ? readNumericDisplay(row, column).trim() : rawValue
    if (!employeeId) { appendRow(unassigned, row, lastColumn); continue }
    if (!isValidUserId(employeeId) || (typeof cell?.v === 'number' && !Number.isSafeInteger(cell.v))) {
      throw new Error(`${columnName(column)}${row + 1} 不是有效工号，请填写不超过36位的字母、数字或 ._-，数字工号需为整数。`)
    }
    let ranges = groups.get(employeeId)
    if (!ranges) { ranges = []; groups.set(employeeId, ranges) }
    appendRow(ranges, row, lastColumn)
  }
  if (groups.size === 0) throw new Error('所选工号列没有有效工号，不能开启一键防护。')
  if (data.lastRow < sheet.rowOrder.length - 1) {
    unassigned.push({ startRow: data.lastRow + 1, endRow: sheet.rowOrder.length - 1, startColumn: 0, endColumn: lastColumn })
  }
  const columnId = sheet.getColumnId(column)!
  type RuleInput = Parameters<LocalCollaborativeSheet['setPermissionRule']>[0]
  const rules: RuleInput[] = []
  const add = (kind: string, description: string, ranges: IRange[], employeeId?: string, readOnly = false) => {
    if (ranges.length === 0) return
    rules.push({ createdBy: ownerId, description, editSubjects: employeeId && !readOnly ? [{ type: 'user', id: employeeId }] : [],
      editState: employeeId && !readOnly ? 'designedUserCanEdit' : 'onlyMe',
      nativeRuleId: `${EMPLOYEE_PROTECTION_PREFIX}${encodeURIComponent(columnId)}:${kind}:${createUuidV4()}`,
      permissionId: createUuidV4(), ranges, strategies: [], unitType: 'range',
      viewMode: kind === 'header' ? 'allMembers' : employeeId ? 'specified' : 'ownerOnly',
      viewSubjects: employeeId && readOnly ? [{ type: 'user', id: employeeId }] : [] })
  }
  add('header', '一键防护：表头（只读）', [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: lastColumn }])
  for (const [employeeId, ranges] of groups) {
    // Disjoint native ranges: the employee can read their ID but cannot rewrite
    // it, without relying on an overlapping column rule overriding a row rule.
    add('identity', `一键防护：工号 ${employeeId}（工号列只读）`, ranges.map(range => ({ ...range, startColumn: column, endColumn: column })), employeeId, true)
    add('employee', `一键防护：工号 ${employeeId}`, ranges.flatMap(range => [
      ...(column > 0 ? [{ ...range, endColumn: column - 1 }] : []),
      ...(column < lastColumn ? [{ ...range, startColumn: column + 1 }] : []),
    ]), employeeId)
  }
  if (unassigned.length) add('unassigned', '一键防护：空工号及未使用行（仅所有者）', unassigned)
  // This is a fresh, conflict-free batch. Resolve stable boundaries once and
  // validate the existing durable rule format before integrating any Y.Map.
  // Calling the single-rule setter N times would repeatedly scan N prior IDs.
  const rowIds = sheet.getRowIds(), columnIds = sheet.getColumnIds()
  const prepared = rules.map(rule => {
    const stored: CollaborativeSpreadsheetPermissionRule = { ...rule, editSubjects: [...rule.editSubjects], viewSubjects: [...rule.viewSubjects],
      ranges: rule.ranges.map(range => ({ startRowId: rowIds[range.startRow]!, endRowId: rowIds[range.endRow]!,
        startColumnId: columnIds[range.startColumn]!, endColumnId: columnIds[range.endColumn]! })) }
    if (!isCollaborativeSpreadsheetPermissionRule(stored)) throw new Error('防护规则校验失败，未应用任何改动。')
    return { id: rule.permissionId, map: new Y.Map<unknown>(Object.entries(stored)) }
  })
  workbook.document.transact(() => { for (const rule of prepared) sheet.permissionRules.set(rule.id, rule.map) }, protectionOrigin)
}

export function disableEmployeeProtection(workbook: LocalCollaborativeWorkbook, sheetId: string): void {
  const sheet = workbook.getSheet(sheetId)
  if (!sheet) throw new Error('工作表已不存在。')
  const rules = sheet.getPermissionRules().filter(isEmployeeProtectionRule)
  workbook.document.transact(() => { for (const rule of rules) sheet.deletePermissionRule(rule.permissionId) }, protectionOrigin)
}
