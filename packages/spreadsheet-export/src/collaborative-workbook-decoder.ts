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

import { CURRENT_COLLABORATION_SCHEMA_VERSION } from '@weaveoffice/shared'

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

const DEFAULT_LOCALE = 'zhCN' as LocaleType
// Schema v6 only adds collaborative floating drawings. The current XLSX
// exporter intentionally ignores drawings, so v5 workbook data remains fully
// exportable without requiring a browser-side migration first.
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

export class CollaborativeWorkbookDecodeError extends Error {
  readonly code: CollaborativeWorkbookDecodeErrorCode

  constructor(code: CollaborativeWorkbookDecodeErrorCode, message: string) {
    super(message)
    this.name = 'CollaborativeWorkbookDecodeError'
    this.code = code
  }
}

function cloneValue<T>(value: T): T {
  return structuredClone(value)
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

function getArray<T>(root: Y.Map<unknown>, key: string): Y.Array<T> {
  const value = root.get(key)
  if (!(value instanceof Y.Array)) {
    throw new CollaborativeWorkbookDecodeError(
      'COLLABORATIVE_WORKBOOK_CORRUPT',
      `协作文档缺少 ${key} 数据。`,
    )
  }
  return value as Y.Array<T>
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
  const rowOrder = getArray<string>(root, ROW_ORDER_KEY).toArray()
  const columnOrder = getArray<string>(root, COLUMN_ORDER_KEY).toArray()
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

export function decodeCollaborativeWorkbookUpdate(
  update: Uint8Array,
): IWorkbookData {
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

    for (const sheetId of sheetOrder) {
      const root = sheetRoots.get(sheetId)
      if (root) sheets[sheetId] = decodeWorksheet(sheetId, root)
    }

    if (sheetOrder.length === 0) {
      throw new CollaborativeWorkbookDecodeError(
        'COLLABORATIVE_WORKBOOK_CORRUPT',
        '协作文档中没有可导出的工作表。',
      )
    }

    return {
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
