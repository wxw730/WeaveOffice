// Downlink only. The normal Awareness envelope (client id, clock and state)
// is unchanged. Tag 6 is only sent to peers advertising this exact version.
export const COMPACT_AWARENESS_VERSION = 'compact-v1'
export const COMPACT_AWARENESS_MESSAGE = 6

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

// Full, self-contained spreadsheet state. Never strip extensions, document
// cursors or unfamiliar ranges. Undefined asks the sender for a normal frame.
export function compactAwareness(state: unknown): unknown[] | undefined {
  const withEdit = exact(state, ['user', 'selectedSheetId', 'selections', 'editingCell'])
  if (!withEdit && !exact(state, ['user', 'selectedSheetId', 'selections'])) return
  const { user, selectedSheetId, selections, editingCell } = state
  if (!exact(user, ['id', 'name', 'color']) || typeof user.id !== 'string' ||
    typeof user.name !== 'string' || typeof user.color !== 'string' ||
    !(selectedSheetId === null || typeof selectedSheetId === 'string') ||
    !Array.isArray(selections) || selections.length !== 0) return

  const fields = [user.id, user.name, user.color, selectedSheetId]
  if (!withEdit) return fields
  if (editingCell === null) return [...fields, null]
  if (!exact(editingCell, ['claimId', 'sheetId', 'range']) ||
    typeof editingCell.claimId !== 'string' || typeof editingCell.sheetId !== 'string' ||
    !exact(editingCell.range, ['startRow', 'startColumn', 'endRow', 'endColumn'])) return
  const { startRow, startColumn, endRow, endColumn } = editingCell.range
  const coords = [startRow, startColumn, endRow, endColumn]
  if (!coords.every(Number.isSafeInteger)) return
  return [...fields, editingCell.claimId, editingCell.sheetId === selectedSheetId ? null : editingCell.sheetId, ...coords]
}

export function expandAwareness(fields: unknown) {
  if (!Array.isArray(fields) || ![4, 5, 10].includes(fields.length)) throw new Error('Invalid compact presence')
  const [id, name, color, selectedSheetId, claimId, sheet, startRow, startColumn, endRow, endColumn] = fields
  const state = { user: { id, name, color }, selectedSheetId, selections: [] }
  if (fields.length === 4) return state
  return { ...state, editingCell: fields.length === 5 ? null : {
    claimId, sheetId: sheet ?? selectedSheetId, range: { startRow, startColumn, endRow, endColumn },
  } }
}
