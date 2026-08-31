import type { ICellData, IStyleData } from '@univerjs/core'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEquivalent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => isEquivalent(value, right[index]))
    )
  }

  if (!isRecord(left) || !isRecord(right)) {
    return false
  }

  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined)
  const rightKeys = Object.keys(right).filter(
    (key) => right[key] !== undefined,
  )

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) && isEquivalent(left[key], right[key]),
    )
  )
}

function isFormulaCell(data: ICellData): boolean {
  return typeof data.f === 'string' && data.f.length > 0
}

/**
 * Formula results are derived locally from the formula and its dependencies.
 * Keeping calculated `v` or result type `t` in the CRDT lets clients race stale
 * intermediate results (including formula errors) against each other, so
 * collaborative formula cells only store the formula source and non-derived
 * metadata.
 */
export function toCollaborativeCellData(
  data: ICellData,
  resolvedStyle?: IStyleData | null,
): ICellData {
  const normalized = structuredClone(data)

  // Univer style IDs are local to one workbook's style registry. Resolve them
  // before they enter the collaboration model; the workbook layer then interns
  // the style object into its shared content-addressed style catalog.
  if (typeof normalized.s === 'string' && resolvedStyle) {
    normalized.s = structuredClone(resolvedStyle)
  }

  if (isFormulaCell(normalized)) {
    delete normalized.v
    delete normalized.t
  }

  return normalized
}

export function isCollaborativeCellDataEqual(
  left: ICellData | undefined,
  right: ICellData,
): boolean {
  return left !== undefined && isEquivalent(left, right)
}
