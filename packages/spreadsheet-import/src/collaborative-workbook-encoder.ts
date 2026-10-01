import type {
  ICellData,
  IColumnData,
  IFreeze,
  IRange,
  IRowData,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import * as Y from 'yjs'

import {
  CURRENT_COLLABORATION_SCHEMA_VERSION,
  createCollaborativeStyleId,
  initializeCurrentSpreadsheetSheetAdditiveStructures,
  isCollaborativeCellDataLogicallyEmpty,
  isCollaborativeStyleEqual,
  parseDocumentFileSource,
  type CollaborativeSpreadsheetFilterColumn,
  type CollaborativeSpreadsheetFilterRange,
  type CollaborativeSpreadsheetDataValidationRule,
  type CollaborativeSpreadsheetNote,
  type SpreadsheetInterchangeFeatures,
  type SpreadsheetInterchangeSheetFeatures,
} from '@weaveoffice/shared'

const COLLABORATION_META_KEY = 'collaborationMeta'
const WORKBOOK_META_KEY = 'workbookMeta'
const SHEETS_KEY = 'sheets'
const SHEET_ORDER_KEY = 'sheetOrder'
const STYLE_CATALOG_KEY = 'styleCatalog'

const SHEET_META_KEY = 'meta'
const CELLS_KEY = 'cells'
const ROWS_KEY = 'rows'
const COLUMNS_KEY = 'columns'
const ROW_ORDER_KEY = 'rowOrder'
const COLUMN_ORDER_KEY = 'columnOrder'
const MERGES_KEY = 'merges'
const SHEET_CONFIG_KEY = 'config'
const SHEET_FREEZE_KEY = 'freeze'
const SHARED_FILTER_RANGE_KEY = 'range'

interface CollaborativeMergeData {
  startRowId: string
  endRowId: string
  startColumnId: string
  endColumnId: string
}

interface ImportedSheetImageData {
  unitId: string
  subUnitId: string
  drawingId: string
  drawingType: 0
  imageSourceType: 'BASE64' | 'URL' | 'UUID'
  source: string
  transform: {
    left: number
    top: number
    width: number
    height: number
    angle: number
  }
  sheetTransform: {
    from: { row: number; column: number; rowOffset: number; columnOffset: number }
    to: { row: number; column: number; rowOffset: number; columnOffset: number }
  }
  axisAlignSheetTransform: ImportedSheetImageData['sheetTransform']
}

function cloneValue<T>(value: T): T {
  return structuredClone(value)
}

function setObjectMap<T extends object>(map: Y.Map<unknown>, value: T): void {
  for (const key of Object.keys(value) as Array<keyof T>) {
    const entry = value[key]

    if (entry !== undefined) {
      map.set(String(key), cloneValue(entry))
    }
  }
}

function toNonNegativeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0
    ? Number(value)
    : undefined
}

function getWorksheetDimensions(
  worksheet: Partial<IWorksheetData>,
): { rowCount: number; columnCount: number } {
  let lastRow = -1
  let lastColumn = -1

  for (const [rowKey, cells] of Object.entries(worksheet.cellData ?? {})) {
    const row = toNonNegativeInteger(Number(rowKey))

    if (row === undefined || !cells) {
      continue
    }

    lastRow = Math.max(lastRow, row)
    for (const columnKey of Object.keys(cells)) {
      const column = toNonNegativeInteger(Number(columnKey))
      if (column !== undefined) {
        lastColumn = Math.max(lastColumn, column)
      }
    }
  }

  for (const rowKey of Object.keys(worksheet.rowData ?? {})) {
    const row = toNonNegativeInteger(Number(rowKey))
    if (row !== undefined) {
      lastRow = Math.max(lastRow, row)
    }
  }

  for (const columnKey of Object.keys(worksheet.columnData ?? {})) {
    const column = toNonNegativeInteger(Number(columnKey))
    if (column !== undefined) {
      lastColumn = Math.max(lastColumn, column)
    }
  }

  for (const range of worksheet.mergeData ?? []) {
    lastRow = Math.max(lastRow, range.endRow)
    lastColumn = Math.max(lastColumn, range.endColumn)
  }

  return {
    rowCount: Math.max(
      toNonNegativeInteger(worksheet.rowCount) ?? 0,
      lastRow + 1,
    ),
    columnCount: Math.max(
      toNonNegativeInteger(worksheet.columnCount) ?? 0,
      lastColumn + 1,
    ),
  }
}

function createDimensionIds(kind: 'row' | 'column', count: number): string[] {
  return Array.from(
    { length: count },
    () => `${kind}-${globalThis.crypto.randomUUID()}`,
  )
}

function createCellKey(rowId: string, columnId: string): string {
  return `${rowId}:${columnId}`
}

function getImportedColumnWidth(
  worksheet: Partial<IWorksheetData>,
  column: number,
): number {
  return worksheet.columnData?.[column]?.w
    ?? worksheet.defaultColumnWidth
    ?? 88
}

function getImportedRowHeight(
  worksheet: Partial<IWorksheetData>,
  row: number,
): number {
  const rowData = worksheet.rowData?.[row]
  if (
    (rowData?.ia === undefined || rowData.ia === 1) &&
    typeof rowData?.ah === 'number'
  ) {
    return rowData.ah
  }

  return rowData?.h ?? worksheet.defaultRowHeight ?? 20
}

function getImportedAnchorPosition(
  worksheet: Partial<IWorksheetData>,
  anchor: { row: number; column: number; rowOffset: number; columnOffset: number },
): { left: number; top: number } {
  let left = anchor.columnOffset
  for (let column = 0; column < anchor.column; column += 1) {
    left += getImportedColumnWidth(worksheet, column)
  }
  let top = anchor.rowOffset
  for (let row = 0; row < anchor.row; row += 1) {
    top += getImportedRowHeight(worksheet, row)
  }
  return { left, top }
}

function advanceImportedAnchor(
  worksheet: Partial<IWorksheetData>,
  start: { row: number; column: number; rowOffset: number; columnOffset: number },
  width: number,
  height: number,
): { row: number; column: number; rowOffset: number; columnOffset: number } {
  let column = start.column
  let columnOffset = start.columnOffset + width
  while (columnOffset >= getImportedColumnWidth(worksheet, column)) {
    columnOffset -= getImportedColumnWidth(worksheet, column)
    column += 1
  }
  let row = start.row
  let rowOffset = start.rowOffset + height
  while (rowOffset >= getImportedRowHeight(worksheet, row)) {
    rowOffset -= getImportedRowHeight(worksheet, row)
    row += 1
  }
  return { row, column, rowOffset, columnOffset }
}

function internStyle(
  catalog: Y.Map<IStyleData>,
  style: IStyleData,
): string {
  const styleId = createCollaborativeStyleId(style)
  const existingStyle = catalog.get(styleId)

  if (existingStyle && !isCollaborativeStyleEqual(existingStyle, style)) {
    throw new Error(`Collaborative style hash collision: ${styleId}`)
  }

  if (!existingStyle) {
    catalog.set(styleId, cloneValue(style))
  }

  return styleId
}

function normalizeCell(
  data: ICellData,
  styleCatalog: Y.Map<IStyleData>,
): ICellData {
  const normalized = cloneValue(data)

  if (typeof normalized.s === 'object' && normalized.s !== null) {
    normalized.s = internStyle(styleCatalog, normalized.s)
  }

  if (typeof normalized.f === 'string' && normalized.f.length > 0) {
    delete normalized.v
    delete normalized.t
  }

  return normalized
}

function normalizeRow(data: Partial<IRowData>): Partial<IRowData> {
  const normalized = cloneValue(data)

  if (typeof normalized.h === 'number' && normalized.ia === undefined) {
    normalized.ia = 0
  }

  return normalized
}

function createMergeData(
  range: IRange,
  rowIds: readonly string[],
  columnIds: readonly string[],
): CollaborativeMergeData | undefined {
  const startRowId = rowIds[range.startRow]
  const endRowId = rowIds[range.endRow]
  const startColumnId = columnIds[range.startColumn]
  const endColumnId = columnIds[range.endColumn]

  return startRowId && endRowId && startColumnId && endColumnId
    ? { startRowId, endRowId, startColumnId, endColumnId }
    : undefined
}

function createMergeKey(data: CollaborativeMergeData): string {
  return [
    data.startRowId,
    data.endRowId,
    data.startColumnId,
    data.endColumnId,
  ].join(':')
}

function setFreeze(
  target: Y.Map<unknown>,
  freeze: IFreeze | undefined,
  rowIds: readonly string[],
  columnIds: readonly string[],
): void {
  if (freeze && freeze.ySplit > 0) {
    const startId = rowIds[freeze.startRow - freeze.ySplit]
    const endId = rowIds[freeze.startRow - 1]
    if (startId && endId) {
      target.set('rowStartId', startId)
      target.set('rowEndId', endId)
    }
  }

  if (freeze && freeze.xSplit > 0) {
    const startId = columnIds[freeze.startColumn - freeze.xSplit]
    const endId = columnIds[freeze.startColumn - 1]
    if (startId && endId) {
      target.set('columnStartId', startId)
      target.set('columnEndId', endId)
    }
  }
}

function populateWorksheetRoot(
  workbookId: string,
  sheetId: string,
  worksheet: Partial<IWorksheetData>,
  styleCatalog: Y.Map<IStyleData>,
  features: SpreadsheetInterchangeSheetFeatures | undefined,
): Y.Map<unknown> {
  const root = new Y.Map<unknown>()
  const meta = new Y.Map<unknown>()
  const cells = new Y.Map<ICellData>()
  const rows = new Y.Map<Partial<IRowData>>()
  const columns = new Y.Map<Partial<IColumnData>>()
  const rowOrder = new Y.Array<string>()
  const columnOrder = new Y.Array<string>()
  const merges = new Y.Map<CollaborativeMergeData>()
  const config = new Y.Map<unknown>()
  const freezeMap = new Y.Map<unknown>()
  const { rowCount, columnCount } = getWorksheetDimensions(worksheet)
  const rowIds = createDimensionIds('row', rowCount)
  const columnIds = createDimensionIds('column', columnCount)

  rowOrder.push(rowIds)
  columnOrder.push(columnIds)
  root.set(SHEET_META_KEY, meta)
  root.set(CELLS_KEY, cells)
  root.set(ROWS_KEY, rows)
  root.set(COLUMNS_KEY, columns)
  root.set(ROW_ORDER_KEY, rowOrder)
  root.set(COLUMN_ORDER_KEY, columnOrder)
  root.set(MERGES_KEY, merges)
  root.set(SHEET_CONFIG_KEY, config)
  root.set(SHEET_FREEZE_KEY, freezeMap)
  const additiveStructures =
    initializeCurrentSpreadsheetSheetAdditiveStructures(root)
  root.set('rowPositions', new Y.Map(rowIds.map((id, index) => [id, `${index}/1`])))
  root.set('columnPositions', new Y.Map(columnIds.map((id, index) => [id, `${index}/1`])))
  const drawings = additiveStructures.drawings as Y.Map<ImportedSheetImageData>

  const {
    id = sheetId,
    name,
    cellData,
    rowData,
    columnData,
    mergeData,
    freeze,
    ...worksheetConfig
  } = worksheet

  setObjectMap(meta, { id, name, rowCount, columnCount })
  setObjectMap(config, worksheetConfig)
  setFreeze(freezeMap, freeze, rowIds, columnIds)

  for (const [rowKey, rowCells] of Object.entries(cellData ?? {})) {
    const row = Number(rowKey)
    const rowId = rowIds[row]

    if (!rowId || !rowCells) {
      continue
    }

    for (const [columnKey, cell] of Object.entries(rowCells)) {
      const columnId = columnIds[Number(columnKey)]
      if (columnId && cell) {
        const normalizedCell = normalizeCell(cell, styleCatalog)

        if (!isCollaborativeCellDataLogicallyEmpty(normalizedCell)) {
          cells.set(createCellKey(rowId, columnId), normalizedCell)
        }
      }
    }
  }

  for (const [rowKey, row] of Object.entries(rowData ?? {})) {
    const rowId = rowIds[Number(rowKey)]
    if (rowId && row) {
      rows.set(rowId, normalizeRow(row))
    }
  }

  for (const [columnKey, column] of Object.entries(columnData ?? {})) {
    const columnId = columnIds[Number(columnKey)]
    if (columnId && column) {
      columns.set(columnId, cloneValue(column))
    }
  }

  for (const range of mergeData ?? []) {
    const merge = createMergeData(range, rowIds, columnIds)
    if (merge) {
      merges.set(createMergeKey(merge), merge)
    }
  }

  for (const image of features?.images ?? []) {
    const to = image.to ?? advanceImportedAnchor(
      worksheet,
      image.from,
      image.width,
      image.height,
    )
    if (
      !rowIds[image.from.row] ||
      !rowIds[to.row] ||
      !columnIds[image.from.column] ||
      !columnIds[to.column]
    ) {
      continue
    }
    const position = {
      from: cloneValue(image.from),
      to: cloneValue(to),
    }
    const origin = getImportedAnchorPosition(worksheet, image.from)
    drawings.set(image.drawingId, {
      unitId: workbookId,
      subUnitId: sheetId,
      drawingId: image.drawingId,
      drawingType: 0,
      imageSourceType: parseDocumentFileSource(image.source)
        ? 'UUID'
        : image.source.startsWith('data:')
          ? 'BASE64'
          : 'URL',
      source: image.source,
      transform: {
        left: origin.left,
        top: origin.top,
        width: image.width,
        height: image.height,
        angle: image.angle ?? 0,
      },
      sheetTransform: position,
      axisAlignSheetTransform: cloneValue(position),
    })
  }

  const sharedFilter = additiveStructures.sharedFilter
  const notes = additiveStructures.notes
  const dataValidations = additiveStructures.dataValidations
  if (features?.sharedFilter) {
    const range = features.sharedFilter.range
    const rangeData: CollaborativeSpreadsheetFilterRange | undefined =
      rowIds[range.startRow] &&
      rowIds[range.endRow] &&
      columnIds[range.startColumn] &&
      columnIds[range.endColumn]
        ? {
            startRowId: rowIds[range.startRow],
            endRowId: rowIds[range.endRow],
            startColumnId: columnIds[range.startColumn],
            endColumnId: columnIds[range.endColumn],
          }
        : undefined
    if (rangeData) {
      sharedFilter.set(SHARED_FILTER_RANGE_KEY, rangeData)
      const criteria = additiveStructures.sharedFilterCriteria as Y.Map<CollaborativeSpreadsheetFilterColumn>
      for (const entry of features.sharedFilter.columns) {
        const columnId = columnIds[entry.column]
        if (columnId) {
          criteria.set(columnId, cloneValue(entry.criteria))
        }
      }
    }
  }

  if (features?.notes) {
    for (const entry of features.notes) {
      const rowId = rowIds[entry.row]
      const columnId = columnIds[entry.column]
      if (rowId && columnId) {
        ;(notes as Y.Map<CollaborativeSpreadsheetNote>).set(
          createCellKey(rowId, columnId),
          cloneValue(entry.note),
        )
      }
    }
  }

  for (const rule of features?.dataValidations ?? []) {
    const ranges = rule.ranges.flatMap((range) => {
      const startRowId = rowIds[range.startRow]
      const endRowId = rowIds[range.endRow]
      const startColumnId = columnIds[range.startColumn]
      const endColumnId = columnIds[range.endColumn]
      return startRowId && endRowId && startColumnId && endColumnId
        ? [{ startRowId, endRowId, startColumnId, endColumnId }]
        : []
    })
    if (ranges.length > 0) {
      ;(dataValidations as Y.Map<CollaborativeSpreadsheetDataValidationRule>).set(
        rule.uid,
        cloneValue({ ...rule, ranges }),
      )
    }
  }

  return root
}

/** Encodes an imported workbook directly into the current sparse Yjs schema. */
export function encodeInitialWorkbookUpdate(
  workbook: IWorkbookData,
  features?: SpreadsheetInterchangeFeatures,
): Uint8Array {
  const document = new Y.Doc()

  try {
    const collaborationMeta = document.getMap<unknown>(COLLABORATION_META_KEY)
    const workbookMeta = document.getMap<unknown>(WORKBOOK_META_KEY)
    const styleCatalog = document.getMap<IStyleData>(STYLE_CATALOG_KEY)
    const sheets = document.getMap<Y.Map<unknown>>(SHEETS_KEY)
    const sheetOrder = document.getArray<string>(SHEET_ORDER_KEY)

    document.transact(() => {
      const {
        sheets: worksheetData,
        sheetOrder: requestedOrder,
        styles,
        ...meta
      } = workbook

      for (const [styleId, style] of Object.entries(styles ?? {})) {
        if (style) {
          styleCatalog.set(styleId, cloneValue(style))
        }
      }

      setObjectMap(workbookMeta, { ...meta, styles: {} })

      const orderedSheetIds = [
        ...requestedOrder,
        ...Object.keys(worksheetData).filter(
          (sheetId) => !requestedOrder.includes(sheetId),
        ),
      ]

      for (const sheetId of orderedSheetIds) {
        const worksheet = worksheetData[sheetId]
        if (worksheet) {
          sheets.set(
            sheetId,
            populateWorksheetRoot(
              workbook.id,
              sheetId,
              worksheet,
              styleCatalog,
              features?.sheets[sheetId],
            ),
          )
          sheetOrder.push([sheetId])
        }
      }

      // Publish the schema version only after the complete workbook structure
      // has been written into the same atomic Yjs transaction.
      collaborationMeta.set(
        'schemaVersion',
        CURRENT_COLLABORATION_SCHEMA_VERSION,
      )
    }, 'xlsx-import')

    return Y.encodeStateAsUpdate(document)
  } finally {
    document.destroy()
  }
}
