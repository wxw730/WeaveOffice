/** Data-validation types supported by the WeaveOffice spreadsheet editor. */
export type SpreadsheetDataValidationType =
  | 'checkbox'
  | 'custom'
  | 'date'
  | 'decimal'
  | 'list'
  | 'listMultiple'
  | 'textLength'
  | 'whole'

export type SpreadsheetDataValidationOperator =
  | 'between'
  | 'equal'
  | 'greaterThan'
  | 'greaterThanOrEqual'
  | 'lessThan'
  | 'lessThanOrEqual'
  | 'notBetween'
  | 'notEqual'

export interface SpreadsheetDataValidationOptions {
  allowBlank?: boolean
  formula1?: string
  formula2?: string
  operator?: SpreadsheetDataValidationOperator
  showDropDown?: boolean
  showErrorMessage?: boolean
  error?: string
  /** Univer enum value: info=0, stop=1, warning=2. */
  errorStyle?: 0 | 1 | 2
  errorTitle?: string
  showInputMessage?: boolean
  prompt?: string
  promptTitle?: string
  /** Univer enum value: text=0, arrow=1, custom=2. */
  renderMode?: 0 | 1 | 2
  bizInfo?: { showTime?: boolean }
}

/** Stable row/column identities used inside the collaborative Yjs model. */
export interface CollaborativeSpreadsheetDataValidationRange {
  startRowId: string
  endRowId: string
  startColumnId: string
  endColumnId: string
  rangeType?: number
}

export interface CollaborativeSpreadsheetDataValidationRule
  extends SpreadsheetDataValidationOptions {
  uid: string
  type: SpreadsheetDataValidationType
  ranges: CollaborativeSpreadsheetDataValidationRange[]
}

export function isSpreadsheetDataValidationType(
  value: unknown,
): value is SpreadsheetDataValidationType {
  return [
    'checkbox',
    'custom',
    'date',
    'decimal',
    'list',
    'listMultiple',
    'textLength',
    'whole',
  ].includes(String(value))
}
