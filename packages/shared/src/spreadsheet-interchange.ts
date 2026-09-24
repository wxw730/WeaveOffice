import type { CollaborativeSpreadsheetFilterColumn } from './spreadsheet-filter.js'
import type { CollaborativeSpreadsheetNote } from './spreadsheet-note.js'
import type {
  SpreadsheetDataValidationOptions,
  SpreadsheetDataValidationType,
} from './spreadsheet-data-validation.js'

/** Coordinate-based data used only at spreadsheet file import/export boundaries. */
export interface SpreadsheetInterchangeRange {
  startRow: number
  endRow: number
  startColumn: number
  endColumn: number
}

export interface SpreadsheetInterchangeFilterColumn {
  column: number
  criteria: CollaborativeSpreadsheetFilterColumn
}

export interface SpreadsheetInterchangeSharedFilter {
  range: SpreadsheetInterchangeRange
  columns: SpreadsheetInterchangeFilterColumn[]
}

export interface SpreadsheetInterchangeNote {
  row: number
  column: number
  note: CollaborativeSpreadsheetNote
}

export interface SpreadsheetInterchangeDataValidationRule
  extends SpreadsheetDataValidationOptions {
  uid: string
  type: SpreadsheetDataValidationType
  ranges: SpreadsheetInterchangeRange[]
}

export interface SpreadsheetInterchangeImageAnchor {
  row: number
  column: number
  rowOffset: number
  columnOffset: number
}

export interface SpreadsheetInterchangeImage {
  drawingId: string
  source: string
  width: number
  height: number
  from: SpreadsheetInterchangeImageAnchor
  /** End anchor retained by XLSX import for native Univer sheet positioning. */
  to?: SpreadsheetInterchangeImageAnchor
  angle?: number
}

export interface SpreadsheetInterchangeSheetFeatures {
  dataValidations?: SpreadsheetInterchangeDataValidationRule[]
  sharedFilter?: SpreadsheetInterchangeSharedFilter
  notes?: SpreadsheetInterchangeNote[]
  images?: SpreadsheetInterchangeImage[]
}

export interface SpreadsheetInterchangeFeatures {
  sheets: Record<string, SpreadsheetInterchangeSheetFeatures>
}
