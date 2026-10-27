import type { IRange } from '@univerjs/core'

export interface EditLockTarget {
  unitId: string
  sheetId: string
  range?: IRange
  matrix?: unknown
}

export function rangesOverlap(left: IRange, right: IRange): boolean {
  return left.startRow <= right.endRow && right.startRow <= left.endRow &&
    left.startColumn <= right.endColumn && right.startColumn <= left.endColumn
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function range(value: unknown): value is IRange {
  const item = record(value)
  return ['startRow', 'endRow', 'startColumn', 'endColumn']
    .every(key => typeof item[key] === 'number' && !Number.isNaN(item[key]))
}

function ranges(value: unknown): IRange[] {
  return range(value) ? [value] : Array.isArray(value) ? value.filter(range) : []
}

/** Checks sparse keys, never expands a rectangle or a merged cell into cells. */
export function matrixTouchesRange(matrix: unknown, target: IRange): boolean {
  if (matrix == null) return true // Native set-range-values uses null to clear a sheet.
  for (const [rowKey, row] of Object.entries(record(matrix))) {
    const rowIndex = Number(rowKey)
    if (!Number.isInteger(rowIndex) || rowIndex < target.startRow || rowIndex > target.endRow) continue
    if (Object.keys(record(row)).some(key => {
      const column = Number(key)
      return Number.isInteger(column) && column >= target.startColumn && column <= target.endColumn
    })) return true
  }
  return false
}

/** Stable native command IDs; unknown/read-only/view/drawing commands are untouched. */
export function getEditLockTargets(
  id: string, params: unknown, unitId: string, activeSheetId: string,
  selectedRanges: () => IRange[],
): { targets: EditLockTarget[]; structural: boolean; global: boolean } | null {
  if (!id.startsWith('sheet.')) return null
  const data = record(params)
  const target = { unitId: typeof data.unitId === 'string' ? data.unitId : unitId,
    sheetId: typeof data.subUnitId === 'string' ? data.subUnitId : activeSheetId }
  if (id === 'sheet.command.replace') return { targets: [], structural: false, global: true }
  if (/^sheet\.(?:command|mutation)\.(?:(?:insert|remove|move)-(?:rows?|cols?|columns?)(?:-|$)|(?:insert|delete)-range(?:-|$)|remove-sheet$)/u.test(id)) {
    return { targets: [target], structural: true, global: false }
  }
  if (id === 'sheet.command.move-range' || id === 'sheet.mutation.move-range') {
    return { targets: [
      { unitId: typeof data.fromUnitId === 'string' ? data.fromUnitId : target.unitId,
        sheetId: String(data.fromSubUnitId ?? record(data.from).subUnitId ?? activeSheetId),
        range: range(data.fromRange) ? data.fromRange : undefined },
      { unitId: typeof data.toUnitId === 'string' ? data.toUnitId : target.unitId,
        sheetId: String(data.toSubUnitId ?? record(data.to).subUnitId ?? activeSheetId),
        range: range(data.toRange) ? data.toRange : undefined },
    ], structural: false, global: false }
  }
  if (id === 'sheet.mutation.set-range-values') {
    return { targets: [{ ...target, matrix: data.cellValue }], structural: false, global: false }
  }
  const isRangeWrite = /^sheet\.(?:command|mutation)\.(?:set-range-values$|clear-selection-|set-style$|set-border|set-range-(?!protection)|(?:add|remove)-worksheet-merge|auto-fill$|(?:reorder|sort)-range|(?:set|remove)\.numfmt$|numfmt\.|text-to-number$)/u.test(id)
  if (!isRangeWrite) return null
  const explicit = [...ranges(data.range), ...ranges(data.ranges), ...ranges(data.targetRange)]
  if (id.includes('numfmt')) {
    for (const format of Object.values(record(data.values))) explicit.push(...ranges(record(format).ranges))
  }
  if (id === 'sheet.command.set-range-values' && explicit.length === 0 &&
    !Array.isArray(data.value) && Object.keys(record(data.value)).some(key => /^\d+$/u.test(key))) {
    return { targets: [{ ...target, matrix: data.value }], structural: false, global: false }
  }
  return { targets: (explicit.length ? explicit : selectedRanges()).map(range => ({ ...target, range })),
    structural: false, global: false }
}
