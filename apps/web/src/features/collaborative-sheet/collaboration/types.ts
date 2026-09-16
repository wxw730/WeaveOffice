import type {
  ICellData,
  IColumnData,
  IFreeze,
  IRowData,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import type { ISheetImage } from '@univerjs/sheets-drawing'

export type {
  CollaborativeSpreadsheetFilterColumn,
  CollaborativeSpreadsheetFilterRange,
  CollaborativeSpreadsheetDataValidationRange,
  CollaborativeSpreadsheetDataValidationRule,
  CollaborativeSpreadsheetConditionalFormattingRange,
  CollaborativeSpreadsheetConditionalFormattingRule,
  CollaborativeSpreadsheetFilterScope,
  CollaborativeSpreadsheetNote,
  CollaborativeSpreadsheetNoteAuthor,
  CollaborativeSpreadsheetPermissionRange,
  CollaborativeSpreadsheetPermissionRule,
  SpreadsheetPermissionSubject,
  SpreadsheetPermissionSubjectType,
  SpreadsheetPermissionViewMode,
} from '@weaveoffice/shared'

export type CollaborativeWorkbookMeta = Omit<
  IWorkbookData,
  'sheets' | 'sheetOrder'
>

export type CollaborativeWorksheetMeta = Pick<
  Partial<IWorksheetData>,
  'id' | 'name' | 'rowCount' | 'columnCount'
>

export type CollaborativeWorksheetConfig = Omit<
  Partial<IWorksheetData>,
  | 'id'
  | 'name'
  | 'rowCount'
  | 'columnCount'
  | 'cellData'
  | 'rowData'
  | 'columnData'
  | 'mergeData'
  | 'freeze'
>

export type CollaborativeCellData = ICellData
export type CollaborativeDrawingData = ISheetImage
export type CollaborativeRowData = Partial<IRowData>
export type CollaborativeColumnData = Partial<IColumnData>
export interface CollaborativeMergeData {
  startRowId: string
  endRowId: string
  startColumnId: string
  endColumnId: string
}

export interface CollaborativeFreezeData {
  rowStartId?: string
  rowEndId?: string
  columnStartId?: string
  columnEndId?: string
}

export type CollaborativeWorksheetFreeze = IFreeze

export interface CollaborativeCellUpdate {
  row: number
  column: number
  data: CollaborativeCellData | null
}
