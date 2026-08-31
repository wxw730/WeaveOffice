import * as Y from 'yjs'

import { isCollaborativeCellDataLogicallyEmpty } from '@weaveoffice/shared'

const COLLABORATION_META_KEY = 'collaborationMeta'
const SHEETS_KEY = 'sheets'
const STYLE_CATALOG_KEY = 'styleCatalog'

const SHEET_META_KEY = 'meta'
const CELLS_KEY = 'cells'
const ROWS_KEY = 'rows'
const COLUMNS_KEY = 'columns'
const ROW_ORDER_KEY = 'rowOrder'
const COLUMN_ORDER_KEY = 'columnOrder'
const MERGES_KEY = 'merges'

interface StyleMetricsAccumulator {
  occurrences: number
  serializedBytes: number
  signatures: Map<string, number>
}

export interface CollaborationCellMetrics {
  records: number
  valueCells: number
  formulaCells: number
  styledCells: number
  styleReferenceCells: number
  styleOnlyCells: number
  logicallyEmptyCells: number
  distinctStyles: number
  repeatedStyleCells: number
  serializedStyleBytes: number
  uniqueSerializedStyleBytes: number
  potentialRepeatedStyleBytes: number
}

export interface CollaborationSheetMetrics {
  id: string
  name?: string
  rows: number
  columns: number
  rowRecords: number
  columnRecords: number
  merges: number
  cells: CollaborationCellMetrics
}

export interface CollaborationDocumentMetrics {
  schemaVersion?: number
  encodedBytes: number
  stateVectorBytes: number
  styleCatalogEntries: number
  styleCatalogSerializedBytes: number
  sheets: CollaborationSheetMetrics[]
  totals: {
    sheetCount: number
    rows: number
    columns: number
    rowRecords: number
    columnRecords: number
    merges: number
    cells: CollaborationCellMetrics
  }
}

function createStyleMetricsAccumulator(): StyleMetricsAccumulator {
  return {
    occurrences: 0,
    serializedBytes: 0,
    signatures: new Map(),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasEffectiveValue(value: unknown): boolean {
  return value !== undefined && value !== null
}

function normalizeForStableSerialization(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeForStableSerialization)
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, normalizeForStableSerialization(value[key])]),
    )
  }

  return value
}

function serializeStyle(value: unknown): string {
  try {
    return JSON.stringify(normalizeForStableSerialization(value)) ?? 'undefined'
  } catch {
    return String(value)
  }
}

function addStyle(
  accumulator: StyleMetricsAccumulator,
  style: unknown,
): void {
  const signature = serializeStyle(style)
  const bytes = new TextEncoder().encode(signature).byteLength

  accumulator.occurrences += 1
  accumulator.serializedBytes += bytes
  accumulator.signatures.set(
    signature,
    (accumulator.signatures.get(signature) ?? 0) + 1,
  )
}

function toStyleMetrics(
  accumulator: StyleMetricsAccumulator,
): Pick<
  CollaborationCellMetrics,
  | 'distinctStyles'
  | 'repeatedStyleCells'
  | 'serializedStyleBytes'
  | 'uniqueSerializedStyleBytes'
  | 'potentialRepeatedStyleBytes'
> {
  let uniqueSerializedStyleBytes = 0

  for (const signature of accumulator.signatures.keys()) {
    uniqueSerializedStyleBytes += new TextEncoder().encode(signature).byteLength
  }

  return {
    distinctStyles: accumulator.signatures.size,
    repeatedStyleCells:
      accumulator.occurrences - accumulator.signatures.size,
    serializedStyleBytes: accumulator.serializedBytes,
    uniqueSerializedStyleBytes,
    potentialRepeatedStyleBytes:
      accumulator.serializedBytes - uniqueSerializedStyleBytes,
  }
}

function analyzeCells(
  cells: Y.Map<unknown> | undefined,
  styleCatalog: Y.Map<unknown> | undefined,
  documentStyles: StyleMetricsAccumulator,
): CollaborationCellMetrics {
  const sheetStyles = createStyleMetricsAccumulator()
  const metrics = {
    records: 0,
    valueCells: 0,
    formulaCells: 0,
    styledCells: 0,
    styleReferenceCells: 0,
    styleOnlyCells: 0,
    logicallyEmptyCells: 0,
  }

  for (const value of cells?.values() ?? []) {
    metrics.records += 1

    if (!isRecord(value)) {
      continue
    }

    const hasValue = hasEffectiveValue(value.v)
    const hasFormula =
      typeof value.f === 'string' && value.f.trim().length > 0
    const hasStyle = hasEffectiveValue(value.s)
    const hasOtherContent = Object.entries(value).some(
      ([key, entry]) =>
        key !== 's' && key !== 'v' && key !== 'f' && hasEffectiveValue(entry),
    )

    if (hasValue) metrics.valueCells += 1
    if (hasFormula) metrics.formulaCells += 1

    if (hasStyle) {
      metrics.styledCells += 1
      if (typeof value.s === 'string') metrics.styleReferenceCells += 1
      const resolvedStyle =
        typeof value.s === 'string'
          ? (styleCatalog?.get(value.s) ?? value.s)
          : value.s
      addStyle(sheetStyles, resolvedStyle)
      addStyle(documentStyles, resolvedStyle)
    }

    if (hasStyle && !hasValue && !hasFormula && !hasOtherContent) {
      metrics.styleOnlyCells += 1
    }

    if (isCollaborativeCellDataLogicallyEmpty(value)) {
      metrics.logicallyEmptyCells += 1
    }
  }

  return {
    ...metrics,
    ...toStyleMetrics(sheetStyles),
  }
}

function getExistingMap(
  parent: Y.Map<unknown>,
  key: string,
): Y.Map<unknown> | undefined {
  const value = parent.get(key)
  return value instanceof Y.Map ? value : undefined
}

function getExistingArrayLength(parent: Y.Map<unknown>, key: string): number {
  const value = parent.get(key)
  return value instanceof Y.Array ? value.length : 0
}

function readSheetName(root: Y.Map<unknown>): string | undefined {
  const value = getExistingMap(root, SHEET_META_KEY)?.get('name')
  return typeof value === 'string' ? value : undefined
}

function getExistingRootMap(
  document: Y.Doc,
  key: string,
): Y.Map<unknown> | undefined {
  if (!document.share.has(key)) {
    return undefined
  }

  // Root types restored from a binary update remain generic AbstractType
  // placeholders until the application supplies their known constructor.
  // The existence check prevents this read path from creating a missing root.
  return document.getMap<unknown>(key)
}

function readSchemaVersion(document: Y.Doc): number | undefined {
  const schemaVersion = getExistingRootMap(
    document,
    COLLABORATION_META_KEY,
  )?.get('schemaVersion')
  return Number.isSafeInteger(schemaVersion) && Number(schemaVersion) >= 0
    ? Number(schemaVersion)
    : undefined
}

function emptyCellMetrics(): CollaborationCellMetrics {
  return {
    records: 0,
    valueCells: 0,
    formulaCells: 0,
    styledCells: 0,
    styleReferenceCells: 0,
    styleOnlyCells: 0,
    logicallyEmptyCells: 0,
    distinctStyles: 0,
    repeatedStyleCells: 0,
    serializedStyleBytes: 0,
    uniqueSerializedStyleBytes: 0,
    potentialRepeatedStyleBytes: 0,
  }
}

/**
 * Reads collaboration metrics without creating Yjs root types or mutating the
 * document. Style byte savings are a JSON payload estimate, not an encoded
 * Yjs update size prediction.
 */
export function analyzeCollaborationDocument(
  document: Y.Doc,
  encodedBytes = Y.encodeStateAsUpdate(document).byteLength,
): CollaborationDocumentMetrics {
  const documentStyles = createStyleMetricsAccumulator()
  const sheetRoots = getExistingRootMap(document, SHEETS_KEY)
  const styleCatalog = getExistingRootMap(document, STYLE_CATALOG_KEY)
  const sheets: CollaborationSheetMetrics[] = []

  if (sheetRoots) {
    for (const [sheetId, value] of sheetRoots.entries()) {
      if (!(value instanceof Y.Map)) {
        continue
      }

      const cells = analyzeCells(
        getExistingMap(value, CELLS_KEY),
        styleCatalog,
        documentStyles,
      )
      const name = readSheetName(value)

      sheets.push({
        id: sheetId,
        ...(name ? { name } : {}),
        rows: getExistingArrayLength(value, ROW_ORDER_KEY),
        columns: getExistingArrayLength(value, COLUMN_ORDER_KEY),
        rowRecords: getExistingMap(value, ROWS_KEY)?.size ?? 0,
        columnRecords: getExistingMap(value, COLUMNS_KEY)?.size ?? 0,
        merges: getExistingMap(value, MERGES_KEY)?.size ?? 0,
        cells,
      })
    }
  }

  const totalCells = emptyCellMetrics()
  let rows = 0
  let columns = 0
  let rowRecords = 0
  let columnRecords = 0
  let merges = 0

  for (const sheet of sheets) {
    rows += sheet.rows
    columns += sheet.columns
    rowRecords += sheet.rowRecords
    columnRecords += sheet.columnRecords
    merges += sheet.merges
    totalCells.records += sheet.cells.records
    totalCells.valueCells += sheet.cells.valueCells
    totalCells.formulaCells += sheet.cells.formulaCells
    totalCells.styledCells += sheet.cells.styledCells
    totalCells.styleReferenceCells += sheet.cells.styleReferenceCells
    totalCells.styleOnlyCells += sheet.cells.styleOnlyCells
    totalCells.logicallyEmptyCells += sheet.cells.logicallyEmptyCells
  }

  Object.assign(totalCells, toStyleMetrics(documentStyles))
  let styleCatalogSerializedBytes = 0

  for (const style of styleCatalog?.values() ?? []) {
    styleCatalogSerializedBytes += new TextEncoder().encode(
      serializeStyle(style),
    ).byteLength
  }

  return {
    schemaVersion: readSchemaVersion(document),
    encodedBytes,
    stateVectorBytes: Y.encodeStateVector(document).byteLength,
    styleCatalogEntries: styleCatalog?.size ?? 0,
    styleCatalogSerializedBytes,
    sheets,
    totals: {
      sheetCount: sheets.length,
      rows,
      columns,
      rowRecords,
      columnRecords,
      merges,
      cells: totalCells,
    },
  }
}
