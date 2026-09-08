export const SHARED_SPREADSHEET_FILTER_SCOPE = 'shared' as const

export type CollaborativeSpreadsheetFilterScope =
  typeof SHARED_SPREADSHEET_FILTER_SCOPE

export interface CollaborativeSpreadsheetFilterRange {
  startRowId: string
  endRowId: string
  startColumnId: string
  endColumnId: string
}

export interface CollaborativeSpreadsheetValueFilter {
  blank?: true
  filters?: string[]
}

export interface CollaborativeSpreadsheetColorFilter {
  cellFillColors?: Array<string | null>
  cellTextColors?: string[]
}

export interface CollaborativeSpreadsheetCustomFilterItem {
  val: string | number
  operator?: string
}

export interface CollaborativeSpreadsheetCustomFilter {
  and?: 1
  customFilters: CollaborativeSpreadsheetCustomFilterItem[]
}

/**
 * A column filter without Univer's coordinate-based `colId`.
 * The containing Y.Map key is the stable collaborative column ID.
 */
export interface CollaborativeSpreadsheetFilterColumn {
  filters?: CollaborativeSpreadsheetValueFilter
  colorFilters?: CollaborativeSpreadsheetColorFilter
  customFilters?: CollaborativeSpreadsheetCustomFilter
}
