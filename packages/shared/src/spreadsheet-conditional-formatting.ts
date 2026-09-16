/** JSON-safe values used by Univer conditional-formatting rule configs. */
export type SpreadsheetConditionalFormattingValue =
  | boolean
  | number
  | string
  | null
  | SpreadsheetConditionalFormattingValue[]
  | { [key: string]: SpreadsheetConditionalFormattingValue }

export type SpreadsheetConditionalFormattingRuleType =
  | 'colorScale'
  | 'dataBar'
  | 'highlightCell'
  | 'iconSet'

/** Stable row/column identities used inside the collaborative Yjs model. */
export interface CollaborativeSpreadsheetConditionalFormattingRange {
  startRowId: string
  endRowId: string
  startColumnId: string
  endColumnId: string
  rangeType?: number
}

/**
 * A Univer-native conditional-formatting rule with stable collaborative ranges.
 *
 * The nested config intentionally remains JSON-shaped. Its discriminated schema
 * belongs to Univer and can grow without forcing a collaboration schema change.
 */
export interface CollaborativeSpreadsheetConditionalFormattingRule {
  cfId: string
  priority: number
  ranges: CollaborativeSpreadsheetConditionalFormattingRange[]
  rule: {
    type: SpreadsheetConditionalFormattingRuleType
    [key: string]: SpreadsheetConditionalFormattingValue
  }
  stopIfTrue: boolean
}

export function isSpreadsheetConditionalFormattingRuleType(
  value: unknown,
): value is SpreadsheetConditionalFormattingRuleType {
  return ['colorScale', 'dataBar', 'highlightCell', 'iconSet'].includes(
    String(value),
  )
}
