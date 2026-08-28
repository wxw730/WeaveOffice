const CELL_KEY_SEPARATOR = ':'

function assertCellIndex(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer.`)
  }
}

export function createCellKey(row: number, column: number): string {
  assertCellIndex(row, 'row')
  assertCellIndex(column, 'column')

  return `${row}${CELL_KEY_SEPARATOR}${column}`
}

export function parseCellKey(key: string): { row: number; column: number } {
  const parts = key.split(CELL_KEY_SEPARATOR)

  if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
    throw new TypeError(`Invalid collaborative cell key: ${key}`)
  }

  const row = Number(parts[0])
  const column = Number(parts[1])

  assertCellIndex(row, 'row')
  assertCellIndex(column, 'column')

  return { row, column }
}

function assertDimensionId(value: string, label: string): void {
  if (value.length === 0 || value.includes(CELL_KEY_SEPARATOR)) {
    throw new TypeError(
      `${label} must be non-empty and cannot contain "${CELL_KEY_SEPARATOR}".`,
    )
  }
}

export function createCellIdentityKey(
  rowId: string,
  columnId: string,
): string {
  assertDimensionId(rowId, 'rowId')
  assertDimensionId(columnId, 'columnId')

  return `${rowId}${CELL_KEY_SEPARATOR}${columnId}`
}

export function parseCellIdentityKey(key: string): {
  rowId: string
  columnId: string
} {
  const parts = key.split(CELL_KEY_SEPARATOR)

  if (parts.length !== 2) {
    throw new TypeError(`Invalid collaborative cell identity key: ${key}`)
  }

  const [rowId = '', columnId = ''] = parts
  assertDimensionId(rowId, 'rowId')
  assertDimensionId(columnId, 'columnId')

  return { rowId, columnId }
}
