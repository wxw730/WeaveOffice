import type {
  ICellData,
  IColumnData,
  IFreeze,
  IRange,
  IRowData,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
  LocaleType,
} from '@univerjs/core'
import * as Y from 'yjs'

import {
  CURRENT_COLLABORATION_SCHEMA_VERSION,
  isCollaborativeSpreadsheetPermissionRule,
  readSpreadsheetDimensionOrder,
  readSpreadsheetSheetHidden,
  resolveSpreadsheetProtectedRangeReadAccess,
  type CollaborativeSpreadsheetFilterColumn,
  type CollaborativeSpreadsheetFilterRange,
  type CollaborativeSpreadsheetDataValidationRule,
  type CollaborativeSpreadsheetNote,
  type SpreadsheetInterchangeFeatures,
  type SpreadsheetInterchangeImage,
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
const SHEET_SHARED_FILTER_KEY = 'sharedFilter'
const SHEET_NOTES_KEY = 'notes'
const SHEET_DRAWINGS_KEY = 'drawings'
const SHEET_DATA_VALIDATIONS_KEY = 'dataValidations'
const SHEET_PERMISSION_RULES_KEY = 'permissionRules'
const SHARED_FILTER_CRITERIA_KEY = 'criteria'
const SHARED_FILTER_RANGE_KEY = 'range'

const DEFAULT_LOCALE = 'zhCN' as LocaleType
// Schema v6 adds collaborative floating drawings. Drawings are optional while
// decoding so v5 workbook data remains exportable without a browser migration.
const MIN_EXPORTABLE_COLLABORATION_SCHEMA_VERSION = 5

interface CollaborativeMergeData {
  startRowId: string
  endRowId: string
  startColumnId: string
  endColumnId: string
}

interface CollaborativeFreezeData {
  rowStartId?: string
  rowEndId?: string
  columnStartId?: string
  columnEndId?: string
}

export type CollaborativeWorkbookDecodeErrorCode =
  | 'COLLABORATIVE_WORKBOOK_CORRUPT'
  | 'COLLABORATIVE_WORKBOOK_SCHEMA_UNSUPPORTED'
  | 'COLLABORATIVE_WORKBOOK_VIEW_ACCESS_DENIED'

export class CollaborativeWorkbookDecodeError extends Error {
  readonly code: CollaborativeWorkbookDecodeErrorCode

  constructor(code: CollaborativeWorkbookDecodeErrorCode, message: string) {
    super(message)
    this.name = 'CollaborativeWorkbookDecodeError'
    this.code = code
  }
}

export interface DecodedCollaborativeWorkbook {
  workbook: IWorkbookData
  features: SpreadsheetInterchangeFeatures
}

/** Must come from server-side document authorization, never client input. */
export interface CollaborativeWorkbookReadAccess {
  currentUserId: string
  isOwner: boolean
}

function cloneValue<T>(value: T): T {
  return structuredClone(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
}

function readObjectMap<T extends object>(map: Y.Map<unknown>): Partial<T> {
  return Object.fromEntries(
    Array.from(map.entries(), ([key, value]) => [key, cloneValue(value)]),
  ) as Partial<T>
}

function getMap<T>(root: Y.Map<unknown>, key: string): Y.Map<T> {
  const value = root.get(key)
  if (!(value instanceof Y.Map)) {
    throw new CollaborativeWorkbookDecodeError(
      'COLLABORATIVE_WORKBOOK_CORRUPT',
      `协作文档缺少 ${key} 数据。`,
    )
  }
  return value as Y.Map<T>
}

function parseCellIdentityKey(
  key: string,
): { rowId: string; columnId: string } | undefined {
  const parts = key.split(':')
  return parts.length === 2 && parts[0] && parts[1]
    ? { rowId: parts[0], columnId: parts[1] }
    : undefined
}

function toIndexRange(
  merge: CollaborativeMergeData,
  rowIndexes: ReadonlyMap<string, number>,
  columnIndexes: ReadonlyMap<string, number>,
): IRange | undefined {
  const startRow = rowIndexes.get(merge.startRowId)
  const endRow = rowIndexes.get(merge.endRowId)
  const startColumn = columnIndexes.get(merge.startColumnId)
  const endColumn = columnIndexes.get(merge.endColumnId)

  return startRow === undefined ||
    endRow === undefined ||
    startColumn === undefined ||
    endColumn === undefined ||
    startRow > endRow ||
    startColumn > endColumn
    ? undefined
    : { startRow, endRow, startColumn, endColumn }
}

function assertWorksheetReadAccess(
  root: Y.Map<unknown>,
  schemaVersion: number,
  access: CollaborativeWorkbookReadAccess,
): void {
  // Protection was introduced in v9; older sheets may legitimately lack a map.
  if (schemaVersion < 9 && root.get(SHEET_PERMISSION_RULES_KEY) === undefined) {
    return
  }
  const rules = getMap<unknown>(root, SHEET_PERMISSION_RULES_KEY)
  let rowIndexes: ReadonlyMap<string, number> | undefined
  let columnIndexes: ReadonlyMap<string, number> | undefined

  for (const storedRule of rules.values()) {
    const rule = storedRule instanceof Y.Map
      ? Object.fromEntries(storedRule.entries())
      : undefined
    if (!isCollaborativeSpreadsheetPermissionRule(rule)) {
      // Do not silently skip an unreadable protection rule and export its data.
      throw new CollaborativeWorkbookDecodeError(
        'COLLABORATIVE_WORKBOOK_CORRUPT',
        '工作表查看权限数据不完整，无法安全导出。',
      )
    }
    const { canView } = resolveSpreadsheetProtectedRangeReadAccess({
      allowCopy: false,
      canManage: access.isOwner,
      currentUserId: access.currentUserId,
      editSubjects: rule.editSubjects,
      viewMode: rule.viewMode,
      viewSubjects: rule.viewSubjects,
    })
    if (canView) continue

    if (rule.unitType === 'range') {
      rowIndexes ??= new Map(
        readSpreadsheetDimensionOrder(root, 'row').map((id, index) => [id, index]),
      )
      columnIndexes ??= new Map(
        readSpreadsheetDimensionOrder(root, 'column').map((id, index) => [id, index]),
      )
      // Match native rendering: ranges whose stable boundaries no longer exist
      // (for example, deleted rows) do not protect any exported cell.
      const currentRowIndexes = rowIndexes
      const currentColumnIndexes = columnIndexes
      if (!rule.ranges.some((range) =>
        toIndexRange(range, currentRowIndexes, currentColumnIndexes),
      )) {
        continue
      }
    }
    throw new CollaborativeWorkbookDecodeError(
      'COLLABORATIVE_WORKBOOK_VIEW_ACCESS_DENIED',
      '当前表格包含你无权查看的工作表或单元格，无法导出。',
    )
  }
}

function toFreeze(
  data: CollaborativeFreezeData,
  rowIndexes: ReadonlyMap<string, number>,
  columnIndexes: ReadonlyMap<string, number>,
): IFreeze | undefined {
  const rowStart = data.rowStartId
    ? rowIndexes.get(data.rowStartId)
    : undefined
  const rowEnd = data.rowEndId ? rowIndexes.get(data.rowEndId) : undefined
  const columnStart = data.columnStartId
    ? columnIndexes.get(data.columnStartId)
    : undefined
  const columnEnd = data.columnEndId
    ? columnIndexes.get(data.columnEndId)
    : undefined
  const hasRows =
    rowStart !== undefined && rowEnd !== undefined && rowStart <= rowEnd
  const hasColumns =
    columnStart !== undefined &&
    columnEnd !== undefined &&
    columnStart <= columnEnd

  return hasRows || hasColumns
    ? {
        startRow: hasRows ? rowEnd + 1 : -1,
        ySplit: hasRows ? rowEnd - rowStart + 1 : 0,
        startColumn: hasColumns ? columnEnd + 1 : -1,
        xSplit: hasColumns ? columnEnd - columnStart + 1 : 0,
      }
    : undefined
}

function decodeWorksheet(
  sheetId: string,
  root: Y.Map<unknown>,
): Partial<IWorksheetData> {
  const meta = getMap<unknown>(root, SHEET_META_KEY)
  const cells = getMap<ICellData>(root, CELLS_KEY)
  const rows = getMap<Partial<IRowData>>(root, ROWS_KEY)
  const columns = getMap<Partial<IColumnData>>(root, COLUMNS_KEY)
  const rowOrder = readSpreadsheetDimensionOrder(root, 'row')
  const columnOrder = readSpreadsheetDimensionOrder(root, 'column')
  const merges = getMap<CollaborativeMergeData>(root, MERGES_KEY)
  const config = getMap<unknown>(root, SHEET_CONFIG_KEY)
  const freezeMap = getMap<unknown>(root, SHEET_FREEZE_KEY)
  const rowIndexes = new Map(rowOrder.map((id, index) => [id, index]))
  const columnIndexes = new Map(columnOrder.map((id, index) => [id, index]))
  const cellData: NonNullable<IWorksheetData['cellData']> = {}
  const rowData: NonNullable<IWorksheetData['rowData']> = {}
  const columnData: NonNullable<IWorksheetData['columnData']> = {}

  for (const [key, data] of cells.entries()) {
    const identity = parseCellIdentityKey(key)
    const row = identity ? rowIndexes.get(identity.rowId) : undefined
    const column = identity ? columnIndexes.get(identity.columnId) : undefined
    if (row === undefined || column === undefined) {
      continue
    }

    const rowCells = cellData[row] ?? {}
    rowCells[column] = cloneValue(data)
    cellData[row] = rowCells
  }

  for (const [rowId, data] of rows.entries()) {
    const row = rowIndexes.get(rowId)
    if (row !== undefined) rowData[row] = cloneValue(data)
  }

  for (const [columnId, data] of columns.entries()) {
    const column = columnIndexes.get(columnId)
    if (column !== undefined) columnData[column] = cloneValue(data)
  }

  const mergeData = Array.from(merges.values(), (merge) =>
    toIndexRange(merge, rowIndexes, columnIndexes),
  )
    .filter((range): range is IRange => range !== undefined)
    .sort(
      (left, right) =>
        left.startRow - right.startRow ||
        left.startColumn - right.startColumn ||
        left.endRow - right.endRow ||
        left.endColumn - right.endColumn,
    )
  const freeze = toFreeze(
    readObjectMap<CollaborativeFreezeData>(freezeMap),
    rowIndexes,
    columnIndexes,
  )

  return {
    ...readObjectMap<Partial<IWorksheetData>>(config),
    ...readObjectMap<Partial<IWorksheetData>>(meta),
    id: sheetId,
    rowCount: rowOrder.length,
    columnCount: columnOrder.length,
    cellData,
    rowData,
    columnData,
    mergeData,
    ...(freeze ? { freeze } : {}),
  }
}

function isCollaborativeFilterRange(
  value: unknown,
): value is CollaborativeSpreadsheetFilterRange {
  if (typeof value !== 'object' || value === null) return false
  const range = value as Partial<CollaborativeSpreadsheetFilterRange>
  return (
    typeof range.startRowId === 'string' &&
    typeof range.endRowId === 'string' &&
    typeof range.startColumnId === 'string' &&
    typeof range.endColumnId === 'string'
  )
}

function decodeWorksheetFeatures(
  root: Y.Map<unknown>,
): SpreadsheetInterchangeSheetFeatures {
  const rowOrderValue = root.get(ROW_ORDER_KEY)
  const columnOrderValue = root.get(COLUMN_ORDER_KEY)
  if (!(rowOrderValue instanceof Y.Array) || !(columnOrderValue instanceof Y.Array)) {
    return {}
  }
  const rowOrder = readSpreadsheetDimensionOrder(root, 'row')
  const columnOrder = readSpreadsheetDimensionOrder(root, 'column')
  const rowIndexes = new Map(rowOrder.map((id, index) => [id, index]))
  const columnIndexes = new Map(columnOrder.map((id, index) => [id, index]))
  const features: SpreadsheetInterchangeSheetFeatures = {}
  const sharedFilter = root.get(SHEET_SHARED_FILTER_KEY)

  if (sharedFilter instanceof Y.Map) {
    const rangeValue = sharedFilter.get(SHARED_FILTER_RANGE_KEY)
    const criteriaValue = sharedFilter.get(SHARED_FILTER_CRITERIA_KEY)
    if (isCollaborativeFilterRange(rangeValue)) {
      const startRow = rowIndexes.get(rangeValue.startRowId)
      const endRow = rowIndexes.get(rangeValue.endRowId)
      const startColumn = columnIndexes.get(rangeValue.startColumnId)
      const endColumn = columnIndexes.get(rangeValue.endColumnId)
      if (
        startRow !== undefined &&
        endRow !== undefined &&
        startColumn !== undefined &&
        endColumn !== undefined &&
        startRow <= endRow &&
        startColumn <= endColumn
      ) {
        const columns: NonNullable<
          SpreadsheetInterchangeSheetFeatures['sharedFilter']
        >['columns'] = []
        if (criteriaValue instanceof Y.Map) {
          for (const [columnId, criteria] of (
            criteriaValue as Y.Map<CollaborativeSpreadsheetFilterColumn>
          ).entries()) {
            const column = columnIndexes.get(columnId)
            if (column !== undefined) {
              columns.push({ column, criteria: cloneValue(criteria) })
            }
          }
        }
        features.sharedFilter = {
          range: { startRow, endRow, startColumn, endColumn },
          columns: columns.sort((left, right) => left.column - right.column),
        }
      }
    }
  }

  const notesValue = root.get(SHEET_NOTES_KEY)
  if (notesValue instanceof Y.Map) {
    const notes: NonNullable<SpreadsheetInterchangeSheetFeatures['notes']> = []
    for (const [key, note] of (
      notesValue as Y.Map<CollaborativeSpreadsheetNote>
    ).entries()) {
      const identity = parseCellIdentityKey(key)
      const row = identity ? rowIndexes.get(identity.rowId) : undefined
      const column = identity ? columnIndexes.get(identity.columnId) : undefined
      if (row !== undefined && column !== undefined) {
        notes.push({ row, column, note: cloneValue(note) })
      }
    }
    if (notes.length > 0) {
      features.notes = notes.sort(
        (left, right) => left.row - right.row || left.column - right.column,
      )
    }
  }

  const drawingsValue = root.get(SHEET_DRAWINGS_KEY)
  if (drawingsValue instanceof Y.Map) {
    const images: SpreadsheetInterchangeImage[] = []
    for (const [drawingId, value] of drawingsValue.entries()) {
      if (!isRecord(value) || value.drawingType !== 0) continue
      const transform = isRecord(value.transform) ? value.transform : undefined
      const position = isRecord(value.axisAlignSheetTransform)
        ? value.axisAlignSheetTransform
        : isRecord(value.sheetTransform)
          ? value.sheetTransform
          : undefined
      const from = position && isRecord(position.from) ? position.from : undefined
      const source = value.source
      const width = finiteNumber(transform?.width)
      const height = finiteNumber(transform?.height)
      const row = finiteNumber(from?.row)
      const column = finiteNumber(from?.column)

      if (
        typeof source !== 'string' ||
        !source ||
        width === undefined ||
        width <= 0 ||
        height === undefined ||
        height <= 0 ||
        row === undefined ||
        !Number.isSafeInteger(row) ||
        row < 0 ||
        column === undefined ||
        !Number.isSafeInteger(column) ||
        column < 0
      ) {
        continue
      }

      images.push({
        drawingId,
        source,
        width,
        height,
        from: {
          row,
          column,
          rowOffset: finiteNumber(from?.rowOffset) ?? 0,
          columnOffset: finiteNumber(from?.columnOffset) ?? 0,
        },
        ...(finiteNumber(transform?.angle) !== undefined
          ? { angle: finiteNumber(transform?.angle) }
          : {}),
      })
    }
    if (images.length > 0) {
      features.images = images.sort((left, right) =>
        left.drawingId.localeCompare(right.drawingId),
      )
    }
  }

  const dataValidationsValue = root.get(SHEET_DATA_VALIDATIONS_KEY)
  if (dataValidationsValue instanceof Y.Map) {
    const rules: NonNullable<
      SpreadsheetInterchangeSheetFeatures['dataValidations']
    > = []
    for (const value of (
      dataValidationsValue as Y.Map<CollaborativeSpreadsheetDataValidationRule>
    ).values()) {
      if (!value || !Array.isArray(value.ranges)) continue
      const ranges = value.ranges.flatMap((range) => {
        const startRow = rowIndexes.get(range.startRowId)
        const endRow = rowIndexes.get(range.endRowId)
        const startColumn = columnIndexes.get(range.startColumnId)
        const endColumn = columnIndexes.get(range.endColumnId)
        return startRow === undefined ||
          endRow === undefined ||
          startColumn === undefined ||
          endColumn === undefined ||
          startRow > endRow ||
          startColumn > endColumn
          ? []
          : [{ startRow, endRow, startColumn, endColumn }]
      })
      if (ranges.length > 0) {
        const { ranges: _storedRanges, ...rule } = cloneValue(value)
        rules.push({ ...rule, ranges })
      }
    }
    if (rules.length > 0) {
      features.dataValidations = rules.sort((left, right) =>
        left.uid.localeCompare(right.uid),
      )
    }
  }
  return features
}

export function decodeCollaborativeWorkbookUpdateWithFeatures(
  update: Uint8Array,
  readAccess?: CollaborativeWorkbookReadAccess,
): DecodedCollaborativeWorkbook {
  const document = new Y.Doc()

  try {
    Y.applyUpdate(document, update)
    const schemaVersion = document
      .getMap<unknown>(COLLABORATION_META_KEY)
      .get('schemaVersion')
    if (
      typeof schemaVersion !== 'number' ||
      schemaVersion < MIN_EXPORTABLE_COLLABORATION_SCHEMA_VERSION ||
      schemaVersion > CURRENT_COLLABORATION_SCHEMA_VERSION
    ) {
      throw new CollaborativeWorkbookDecodeError(
        'COLLABORATIVE_WORKBOOK_SCHEMA_UNSUPPORTED',
        `当前无法导出协同数据版本 ${String(schemaVersion)}。`,
      )
    }

    const workbookMeta = readObjectMap<Partial<IWorkbookData>>(
      document.getMap<unknown>(WORKBOOK_META_KEY),
    )
    if (
      workbookMeta.dateSystem !== undefined &&
      workbookMeta.dateSystem !== 'date1900' &&
      workbookMeta.dateSystem !== 'date1904'
    ) {
      throw new CollaborativeWorkbookDecodeError(
        'COLLABORATIVE_WORKBOOK_CORRUPT',
        '协作文档的日期系统无效，无法生成 XLSX。',
      )
    }
    const styleCatalog = Object.fromEntries(
      Array.from(
        document.getMap<IStyleData>(STYLE_CATALOG_KEY).entries(),
        ([styleId, style]) => [styleId, cloneValue(style)],
      ),
    )
    const sheetRoots = document.getMap<Y.Map<unknown>>(SHEETS_KEY)
    const requestedOrder = document.getArray<string>(SHEET_ORDER_KEY).toArray()
    const sheetOrder = [
      ...requestedOrder.filter((sheetId) => sheetRoots.has(sheetId)),
      ...Array.from(sheetRoots.keys())
        .filter((sheetId) => !requestedOrder.includes(sheetId))
        .sort(),
    ]
    const sheets: IWorkbookData['sheets'] = {}
    const featureSheets: SpreadsheetInterchangeFeatures['sheets'] = {}

    // Check every sheet, including hidden and fallback-order sheets, before
    // decoding content or resolving images. Export uses this same Y.Doc/load.
    if (readAccess) {
      for (const sheetId of sheetOrder) {
        const root = sheetRoots.get(sheetId)
        if (root) assertWorksheetReadAccess(root, schemaVersion, readAccess)
      }
    }

    for (const sheetId of sheetOrder) {
      const root = sheetRoots.get(sheetId)
      if (root) {
        sheets[sheetId] = { ...decodeWorksheet(sheetId, root), hidden: readSpreadsheetSheetHidden(sheetRoots, sheetId) }
        const sheetFeatures = decodeWorksheetFeatures(root)
        if (
          sheetFeatures.sharedFilter ||
          sheetFeatures.notes?.length ||
          sheetFeatures.dataValidations?.length ||
          sheetFeatures.images?.length
        ) {
          featureSheets[sheetId] = sheetFeatures
        }
      }
    }

    if (sheetOrder.length === 0) {
      throw new CollaborativeWorkbookDecodeError(
        'COLLABORATIVE_WORKBOOK_CORRUPT',
        '协作文档中没有可导出的工作表。',
      )
    }

    return {
      workbook: {
        id:
          typeof workbookMeta.id === 'string'
            ? workbookMeta.id
            : 'exported-workbook',
        name:
          typeof workbookMeta.name === 'string'
            ? workbookMeta.name
            : '导出的表格',
        appVersion:
          typeof workbookMeta.appVersion === 'string'
            ? workbookMeta.appVersion
            : '0.1.0',
        locale: workbookMeta.locale ?? DEFAULT_LOCALE,
        ...(workbookMeta.dateSystem !== undefined
          ? { dateSystem: workbookMeta.dateSystem }
          : {}),
        styles: { ...(workbookMeta.styles ?? {}), ...styleCatalog },
        sheetOrder,
        sheets,
        ...(workbookMeta.defaultStyle !== undefined
          ? { defaultStyle: workbookMeta.defaultStyle }
          : {}),
        ...(workbookMeta.resources !== undefined
          ? { resources: workbookMeta.resources }
          : {}),
        ...(workbookMeta.custom !== undefined
          ? { custom: workbookMeta.custom }
          : {}),
      },
      features: { sheets: featureSheets },
    }
  } catch (error) {
    if (error instanceof CollaborativeWorkbookDecodeError) throw error
    throw new CollaborativeWorkbookDecodeError(
      'COLLABORATIVE_WORKBOOK_CORRUPT',
      '协作文档数据损坏，无法生成 XLSX。',
    )
  } finally {
    document.destroy()
  }
}

export function decodeCollaborativeWorkbookUpdate(
  update: Uint8Array,
): IWorkbookData {
  return decodeCollaborativeWorkbookUpdateWithFeatures(update).workbook
}
