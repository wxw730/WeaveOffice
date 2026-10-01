import type {
  BooleanNumber,
  IFreeze,
  IRange,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import * as Y from 'yjs'

import {
  CURRENT_COLLABORATION_SCHEMA_VERSION,
  SHARED_SPREADSHEET_FILTER_SCOPE,
  createCollaborativeStyleId,
  ensureCurrentSpreadsheetSheetAdditiveStructures,
  initializeCurrentSpreadsheetSheetAdditiveStructures,
  isCollaborativeCellDataLogicallyEmpty,
  isCollaborativeSpreadsheetPermissionRule,
  isSpreadsheetConditionalFormattingRuleType,
  isSpreadsheetDataValidationType,
  isCollaborativeStyleEqual,
  createDimensionPositionsBetween,
  readSpreadsheetSheetHidden,
  readSpreadsheetDimensionOrder,
  invalidateSpreadsheetDimensionOrder,
  initializeSpreadsheetDimensionPositions,
} from '@weaveoffice/shared'

import {
  createCellIdentityKey,
  parseCellIdentityKey,
  parseCellKey,
} from './cell-key'
import {
  isCollaborativeCellDataEqual,
  toCollaborativeCellData,
} from './collaborative-cell-data'
import { createUuidV4 } from './random-uuid.js'
import type {
  CollaborativeCellData,
  CollaborativeCellUpdate,
  CollaborativeColumnData,
  CollaborativeDrawingData,
  CollaborativeFreezeData,
  CollaborativeMergeData,
  CollaborativeRowData,
  CollaborativeSpreadsheetFilterColumn,
  CollaborativeSpreadsheetFilterRange,
  CollaborativeSpreadsheetDataValidationRule,
  CollaborativeSpreadsheetConditionalFormattingRule,
  CollaborativeSpreadsheetNote,
  CollaborativeSpreadsheetPermissionRule,
  SpreadsheetPermissionSubject,
  CollaborativeWorkbookMeta,
  CollaborativeWorksheetConfig,
  CollaborativeWorksheetMeta,
} from './types'

const WORKBOOK_META_KEY = 'workbookMeta'
const SHEETS_KEY = 'sheets'
const SHEET_ORDER_KEY = 'sheetOrder'
const COLLABORATION_META_KEY = 'collaborationMeta'
const SCHEMA_VERSION_KEY = 'schemaVersion'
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
const SHEET_DRAWINGS_KEY = 'drawings'
const SHEET_SHARED_FILTER_KEY = 'sharedFilter'
const SHEET_NOTES_KEY = 'notes'
const SHEET_PERMISSION_RULES_KEY = 'permissionRules'
const SHEET_DATA_VALIDATIONS_KEY = 'dataValidations'
const SHEET_CONDITIONAL_FORMATS_KEY = 'conditionalFormats'
const SHARED_FILTER_CRITERIA_KEY = 'criteria'
const SHARED_FILTER_RANGE_KEY = 'range'
const SHARED_FILTER_SCOPE_KEY = 'scope'

export { CURRENT_COLLABORATION_SCHEMA_VERSION } from '@weaveoffice/shared'
const BOOLEAN_FALSE: BooleanNumber = 0
const BOOLEAN_TRUE: BooleanNumber = 1

function cloneValue<T>(value: T): T {
  return structuredClone(value)
}

function replaceObjectMap<T extends object>(map: Y.Map<unknown>, value: T): void {
  map.clear()

  for (const key of Object.keys(value) as Array<keyof T>) {
    const entryValue = value[key]

    if (entryValue !== undefined) {
      map.set(String(key), cloneValue(entryValue))
    }
  }
}

function readObjectMap<T extends object>(map: Y.Map<unknown>): T {
  return Object.fromEntries(
    Array.from(map.entries(), ([key, value]) => [key, cloneValue(value)]),
  ) as T
}

function normalizeCollaborativeRowData(
  data: CollaborativeRowData,
): CollaborativeRowData {
  const normalized = cloneValue(data)

  if (typeof normalized.h === 'number' && normalized.ia === undefined) {
    normalized.ia = BOOLEAN_FALSE
  }

  return normalized
}

function getRequiredMap<T>(parent: Y.Map<unknown>, key: string): Y.Map<T> {
  const value = parent.get(key)

  if (!(value instanceof Y.Map)) {
    throw new TypeError(`Collaborative sheet is missing Y.Map "${key}".`)
  }

  return value as Y.Map<T>
}

function getRequiredArray<T>(parent: Y.Map<unknown>, key: string): Y.Array<T> {
  const value = parent.get(key)

  if (!(value instanceof Y.Array)) {
    throw new TypeError(`Collaborative sheet is missing Y.Array "${key}".`)
  }

  return value as Y.Array<T>
}

function toNonNegativeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0
    ? Number(value)
    : undefined
}

function isFreeze(value: unknown): value is IFreeze {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const freeze = value as Partial<IFreeze>
  return (
    Number.isSafeInteger(freeze.startRow) &&
    Number(freeze.startRow) >= -1 &&
    Number.isSafeInteger(freeze.startColumn) &&
    Number(freeze.startColumn) >= -1 &&
    Number.isSafeInteger(freeze.ySplit) &&
    Number(freeze.ySplit) >= 0 &&
    Number.isSafeInteger(freeze.xSplit) &&
    Number(freeze.xSplit) >= 0
  )
}

function tryParseLegacyCellKey(
  key: string,
): { row: number; column: number } | undefined {
  try {
    return parseCellKey(key)
  } catch {
    return undefined
  }
}

function getWorksheetDimensions(
  worksheetData: Partial<IWorksheetData>,
): { rowCount: number; columnCount: number } {
  let lastRow = -1
  let lastColumn = -1

  for (const [rowKey, rowCells] of Object.entries(worksheetData.cellData ?? {})) {
    const row = toNonNegativeInteger(Number(rowKey))

    if (row === undefined || !rowCells) {
      continue
    }

    lastRow = Math.max(lastRow, row)

    for (const columnKey of Object.keys(rowCells)) {
      const column = toNonNegativeInteger(Number(columnKey))

      if (column !== undefined) {
        lastColumn = Math.max(lastColumn, column)
      }
    }
  }

  for (const rowKey of Object.keys(worksheetData.rowData ?? {})) {
    const row = toNonNegativeInteger(Number(rowKey))
    if (row !== undefined) {
      lastRow = Math.max(lastRow, row)
    }
  }

  for (const columnKey of Object.keys(worksheetData.columnData ?? {})) {
    const column = toNonNegativeInteger(Number(columnKey))
    if (column !== undefined) {
      lastColumn = Math.max(lastColumn, column)
    }
  }

  for (const range of worksheetData.mergeData ?? []) {
    lastRow = Math.max(lastRow, range.endRow)
    lastColumn = Math.max(lastColumn, range.endColumn)
  }

  return {
    rowCount: Math.max(
      toNonNegativeInteger(worksheetData.rowCount) ?? 0,
      lastRow + 1,
    ),
    columnCount: Math.max(
      toNonNegativeInteger(worksheetData.columnCount) ?? 0,
      lastColumn + 1,
    ),
  }
}

function assertDimensionInsertion(
  index: number,
  count: number,
  currentLength: number,
  label: string,
): void {
  if (!Number.isSafeInteger(index) || index < 0 || index > currentLength) {
    throw new RangeError(`${label} insertion index is out of bounds: ${index}`)
  }

  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new RangeError(`${label} insertion count must be a positive integer.`)
  }
}

function assertDimensionRemoval(
  index: number,
  count: number,
  currentLength: number,
  label: string,
): void {
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index < 0 ||
    count <= 0 ||
    index + count > currentLength
  ) {
    throw new RangeError(
      `${label} removal range is out of bounds: ${index}..${index + count - 1}`,
    )
  }
}

function createDimensionIds(kind: 'row' | 'column', count: number): string[] {
  return Array.from(
    { length: count },
    () => `${kind}-${createUuidV4()}`,
  )
}

function createMergeKey(data: CollaborativeMergeData): string {
  return [
    data.startRowId,
    data.endRowId,
    data.startColumnId,
    data.endColumnId,
  ].join(':')
}

function rangesIntersect(left: IRange, right: IRange): boolean {
  return !(
    left.endRow < right.startRow ||
    left.startRow > right.endRow ||
    left.endColumn < right.startColumn ||
    left.startColumn > right.endColumn
  )
}

function internCollaborativeStyle(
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

export class LocalCollaborativeSheet {
  readonly meta: Y.Map<unknown>
  readonly cells: Y.Map<CollaborativeCellData>
  readonly rows: Y.Map<CollaborativeRowData>
  readonly columns: Y.Map<CollaborativeColumnData>
  readonly rowOrder: Y.Array<string>
  readonly columnOrder: Y.Array<string>
  readonly rowPositions: Y.Map<string>
  readonly columnPositions: Y.Map<string>
  readonly merges: Y.Map<CollaborativeMergeData>
  readonly config: Y.Map<unknown>
  readonly freeze: Y.Map<unknown>
  readonly drawings: Y.Map<CollaborativeDrawingData>
  readonly sharedFilter: Y.Map<unknown>
  readonly sharedFilterCriteria: Y.Map<CollaborativeSpreadsheetFilterColumn>
  readonly notes: Y.Map<CollaborativeSpreadsheetNote>
  readonly permissionRules: Y.Map<Y.Map<unknown>>
  readonly dataValidations: Y.Map<CollaborativeSpreadsheetDataValidationRule>
  readonly conditionalFormats: Y.Map<CollaborativeSpreadsheetConditionalFormattingRule>

  constructor(
    private readonly document: Y.Doc,
    readonly root: Y.Map<unknown>,
    private readonly styleCatalog: Y.Map<IStyleData>,
  ) {
    this.meta = getRequiredMap(root, SHEET_META_KEY)
    this.cells = getRequiredMap(root, CELLS_KEY)
    this.rows = getRequiredMap(root, ROWS_KEY)
    this.columns = getRequiredMap(root, COLUMNS_KEY)
    this.rowOrder = getRequiredArray(root, ROW_ORDER_KEY)
    this.columnOrder = getRequiredArray(root, COLUMN_ORDER_KEY)
    initializeSpreadsheetDimensionPositions(root, 'row')
    initializeSpreadsheetDimensionPositions(root, 'column')
    this.rowPositions = getRequiredMap(root, 'rowPositions')
    this.columnPositions = getRequiredMap(root, 'columnPositions')
    this.merges = getRequiredMap(root, MERGES_KEY)
    this.config = getRequiredMap(root, SHEET_CONFIG_KEY)
    this.freeze = getRequiredMap(root, SHEET_FREEZE_KEY)
    this.drawings = getRequiredMap(root, SHEET_DRAWINGS_KEY)
    this.sharedFilter = getRequiredMap(root, SHEET_SHARED_FILTER_KEY)
    this.sharedFilterCriteria = getRequiredMap(
      this.sharedFilter,
      SHARED_FILTER_CRITERIA_KEY,
    )
    this.notes = getRequiredMap(root, SHEET_NOTES_KEY)
    this.permissionRules = getRequiredMap(root, SHEET_PERMISSION_RULES_KEY)
    this.dataValidations = getRequiredMap(root, SHEET_DATA_VALIDATIONS_KEY)
    this.conditionalFormats = getRequiredMap(
      root,
      SHEET_CONDITIONAL_FORMATS_KEY,
    )
  }

  getConditionalFormattingRules(): Array<
    Omit<CollaborativeSpreadsheetConditionalFormattingRule, 'ranges'> & {
      ranges: IRange[]
    }
  > {
    return Array.from(this.conditionalFormats.values())
      .flatMap((storedRule) => {
        if (
          !storedRule ||
          typeof storedRule.cfId !== 'string' ||
          !storedRule.cfId ||
          !Number.isSafeInteger(storedRule.priority) ||
          storedRule.priority < 0 ||
          typeof storedRule.stopIfTrue !== 'boolean' ||
          !storedRule.rule ||
          !isSpreadsheetConditionalFormattingRuleType(storedRule.rule.type) ||
          !Array.isArray(storedRule.ranges)
        ) {
          return []
        }

        const ranges = storedRule.ranges.flatMap((range) => {
          const startRow = this.getRowIndex(range.startRowId)
          const endRow = this.getRowIndex(range.endRowId)
          const startColumn = this.getColumnIndex(range.startColumnId)
          const endColumn = this.getColumnIndex(range.endColumnId)
          return startRow === undefined ||
            endRow === undefined ||
            startColumn === undefined ||
            endColumn === undefined ||
            startRow > endRow ||
            startColumn > endColumn
            ? []
            : [{
                startRow,
                endRow,
                startColumn,
                endColumn,
                ...(range.rangeType === undefined
                  ? {}
                  : { rangeType: range.rangeType }),
              }]
        })

        if (ranges.length === 0) return []
        const { ranges: _storedRanges, ...rule } = cloneValue(storedRule)
        return [{ ...rule, ranges }]
      })
      .sort(
        (left, right) =>
          left.priority - right.priority || left.cfId.localeCompare(right.cfId),
      )
  }

  setConditionalFormattingRule(
    rule: Omit<CollaborativeSpreadsheetConditionalFormattingRule, 'ranges'> & {
      ranges: readonly IRange[]
    },
  ): void {
    if (
      !rule.cfId ||
      !Number.isSafeInteger(rule.priority) ||
      rule.priority < 0 ||
      !isSpreadsheetConditionalFormattingRuleType(rule.rule.type)
    ) {
      throw new TypeError(
        'Unsupported collaborative conditional formatting rule.',
      )
    }

    const ranges = rule.ranges.map((range) => ({
      startRowId: this.getRequiredRowId(range.startRow),
      endRowId: this.getRequiredRowId(range.endRow),
      startColumnId: this.getRequiredColumnId(range.startColumn),
      endColumnId: this.getRequiredColumnId(range.endColumn),
      ...(range.rangeType === undefined ? {} : { rangeType: range.rangeType }),
    }))
    this.conditionalFormats.set(rule.cfId, cloneValue({ ...rule, ranges }))
  }

  deleteConditionalFormattingRule(ruleId: string): void {
    this.conditionalFormats.delete(ruleId)
  }

  getDataValidationRules(): Array<
    Omit<CollaborativeSpreadsheetDataValidationRule, 'ranges'> & {
      ranges: IRange[]
    }
  > {
    return Array.from(this.dataValidations.values()).flatMap((storedRule) => {
      if (
        !storedRule ||
        typeof storedRule.uid !== 'string' ||
        !isSpreadsheetDataValidationType(storedRule.type) ||
        !Array.isArray(storedRule.ranges)
      ) {
        return []
      }

      const ranges = storedRule.ranges.flatMap((range) => {
        const startRow = this.getRowIndex(range.startRowId)
        const endRow = this.getRowIndex(range.endRowId)
        const startColumn = this.getColumnIndex(range.startColumnId)
        const endColumn = this.getColumnIndex(range.endColumnId)
        return startRow === undefined ||
          endRow === undefined ||
          startColumn === undefined ||
          endColumn === undefined ||
          startRow > endRow ||
          startColumn > endColumn
          ? []
          : [{
              startRow,
              endRow,
              startColumn,
              endColumn,
              ...(range.rangeType === undefined
                ? {}
                : { rangeType: range.rangeType }),
            }]
      })

      if (ranges.length === 0) return []
      const { ranges: _storedRanges, ...rule } = cloneValue(storedRule)
      return [{ ...rule, ranges }]
    })
  }

  setDataValidationRule(
    rule: Omit<CollaborativeSpreadsheetDataValidationRule, 'ranges'> & {
      ranges: readonly IRange[]
    },
  ): void {
    if (!rule.uid || !isSpreadsheetDataValidationType(rule.type)) {
      throw new TypeError('Unsupported collaborative data validation rule.')
    }

    const ranges = rule.ranges.map((range) => ({
      startRowId: this.getRequiredRowId(range.startRow),
      endRowId: this.getRequiredRowId(range.endRow),
      startColumnId: this.getRequiredColumnId(range.startColumn),
      endColumnId: this.getRequiredColumnId(range.endColumn),
      ...(range.rangeType === undefined ? {} : { rangeType: range.rangeType }),
    }))
    this.dataValidations.set(rule.uid, cloneValue({ ...rule, ranges }))
  }

  deleteDataValidationRule(ruleId: string): void {
    this.dataValidations.delete(ruleId)
  }

  getPermissionRule(
    permissionId: string,
  ): CollaborativeSpreadsheetPermissionRule | undefined {
    const rule = this.permissionRules.get(permissionId)
    return rule ? this.readPermissionRule(rule) : undefined
  }

  getPermissionRules(): CollaborativeSpreadsheetPermissionRule[] {
    return Array.from(this.permissionRules.values())
      .map((rule) => this.readPermissionRule(rule))
      .filter(
        (rule): rule is CollaborativeSpreadsheetPermissionRule =>
          rule !== undefined,
      )
      .sort((left, right) => left.permissionId.localeCompare(right.permissionId))
  }

  getPermissionRuleRanges(
    rule: CollaborativeSpreadsheetPermissionRule,
  ): IRange[] {
    if (this.rowOrder.length === 0 || this.columnOrder.length === 0) {
      return []
    }

    return rule.ranges.flatMap((range) => {
      const startRow = this.getRowIndex(range.startRowId)
      const endRow = this.getRowIndex(range.endRowId)
      const startColumn = this.getColumnIndex(range.startColumnId)
      const endColumn = this.getColumnIndex(range.endColumnId)

      return startRow === undefined ||
        endRow === undefined ||
        startColumn === undefined ||
        endColumn === undefined ||
        startRow > endRow ||
        startColumn > endColumn
        ? []
        : [
            {
              startRow,
              endRow,
              startColumn,
              endColumn,
              ...(range.rangeType === undefined
                ? {}
                : { rangeType: range.rangeType }),
            },
          ]
    })
  }

  setPermissionRule(input: {
    createdBy: string
    description: string
    editSubjects: readonly SpreadsheetPermissionSubject[]
    editState: CollaborativeSpreadsheetPermissionRule['editState']
    nativeRuleId: string
    permissionId: string
    ranges: readonly IRange[]
    strategies: CollaborativeSpreadsheetPermissionRule['strategies']
    unitType: CollaborativeSpreadsheetPermissionRule['unitType']
    viewMode: CollaborativeSpreadsheetPermissionRule['viewMode']
    viewSubjects: readonly SpreadsheetPermissionSubject[]
  }): void {
    if (input.unitType === 'range' && input.ranges.length === 0) {
      throw new TypeError('A native protected range rule needs a range.')
    }

    const editSubjects = Array.from(
      new Map(
        (input.editState === 'designedUserCanEdit'
          ? input.editSubjects
          : []
        )
          .filter((subject) => subject.id)
          .map((subject) => [`${subject.type}:${subject.id}`, subject]),
      ).values(),
    ).sort((left, right) =>
      `${left.type}:${left.id}`.localeCompare(`${right.type}:${right.id}`),
    )
    const editSubjectKeys = new Set(
      editSubjects.map((subject) => `${subject.type}:${subject.id}`),
    )
    const viewMode =
      input.viewMode === 'ownerOnly' && editSubjects.length > 0
        ? 'specified'
        : input.viewMode
    const viewSubjects = Array.from(
      new Map(
        (viewMode === 'specified' ? input.viewSubjects : [])
          .filter(
            (subject) =>
              subject.id &&
              !editSubjectKeys.has(`${subject.type}:${subject.id}`),
          )
          .map((subject) => [`${subject.type}:${subject.id}`, subject]),
      ).values(),
    ).sort((left, right) =>
      `${left.type}:${left.id}`.localeCompare(`${right.type}:${right.id}`),
    )
    const ranges = input.ranges.map((range) => ({
      startRowId: this.getRequiredRowId(range.startRow),
      endRowId: this.getRequiredRowId(range.endRow),
      startColumnId: this.getRequiredColumnId(range.startColumn),
      endColumnId: this.getRequiredColumnId(range.endColumn),
      ...(range.rangeType === undefined ? {} : { rangeType: range.rangeType }),
    }))

    // One Univer native rule must map to exactly one collaborative permission
    // object. Univer may replace permissionId while editing collaborators.
    // Removing the superseded key in the same Yjs transaction prevents two
    // permission objects from competing for the same protected range.
    for (const [storedPermissionId, storedRule] of this.permissionRules) {
      if (
        storedPermissionId !== input.permissionId &&
        storedRule.get('nativeRuleId') === input.nativeRuleId &&
        storedRule.get('unitType') === input.unitType
      ) {
        this.permissionRules.delete(storedPermissionId)
      }
    }

    const rule =
      this.permissionRules.get(input.permissionId) ?? new Y.Map<unknown>()
    rule.set('createdBy', input.createdBy)
    rule.set('description', input.description)
    rule.set('editSubjects', editSubjects)
    rule.set('editState', input.editState)
    rule.set('nativeRuleId', input.nativeRuleId)
    rule.set('permissionId', input.permissionId)
    rule.set('ranges', ranges)
    rule.set('strategies', cloneValue(input.strategies))
    rule.set('unitType', input.unitType)
    rule.set('viewMode', viewMode)
    rule.set('viewSubjects', viewSubjects)

    if (!this.permissionRules.has(input.permissionId)) {
      this.permissionRules.set(input.permissionId, rule)
    }
  }

  deletePermissionRule(permissionId: string): void {
    this.permissionRules.delete(permissionId)
  }

  private readPermissionRule(
    storedRule: Y.Map<unknown>,
  ): CollaborativeSpreadsheetPermissionRule | undefined {
    const rule = {
      createdBy: storedRule.get('createdBy'),
      description: storedRule.get('description'),
      editSubjects: cloneValue(storedRule.get('editSubjects')),
      editState: storedRule.get('editState'),
      nativeRuleId: storedRule.get('nativeRuleId'),
      permissionId: storedRule.get('permissionId'),
      ranges: cloneValue(storedRule.get('ranges')),
      strategies: cloneValue(storedRule.get('strategies')),
      unitType: storedRule.get('unitType'),
      viewMode: storedRule.get('viewMode'),
      viewSubjects: cloneValue(storedRule.get('viewSubjects')),
    }
    return isCollaborativeSpreadsheetPermissionRule(rule)
      ? rule
      : undefined
  }

  getMeta(): CollaborativeWorksheetMeta {
    return readObjectMap(this.meta)
  }

  getConfig(): CollaborativeWorksheetConfig {
    return readObjectMap(this.config)
  }

  getFreezeData(): CollaborativeFreezeData {
    return readObjectMap(this.freeze)
  }

  getFreeze(): IFreeze | undefined {
    const data = this.getFreezeData()
    const rowRange = this.getFreezeAxisRange(
      data.rowStartId,
      data.rowEndId,
      true,
    )
    const columnRange = this.getFreezeAxisRange(
      data.columnStartId,
      data.columnEndId,
      false,
    )

    if (!rowRange && !columnRange) {
      return undefined
    }

    return {
      startRow: rowRange ? rowRange.end + 1 : -1,
      ySplit: rowRange ? rowRange.end - rowRange.start + 1 : 0,
      startColumn: columnRange ? columnRange.end + 1 : -1,
      xSplit: columnRange ? columnRange.end - columnRange.start + 1 : 0,
    }
  }

  getDrawing(drawingId: string): CollaborativeDrawingData | undefined {
    const drawing = this.drawings.get(drawingId)
    return drawing === undefined ? undefined : cloneValue(drawing)
  }

  setDrawing(drawing: CollaborativeDrawingData): void {
    this.drawings.set(drawing.drawingId, cloneValue(drawing))
  }

  deleteDrawing(drawingId: string): void {
    this.drawings.delete(drawingId)
  }

  getSharedFilterRangeData():
    | CollaborativeSpreadsheetFilterRange
    | undefined {
    const data = this.sharedFilter.get(SHARED_FILTER_RANGE_KEY)

    if (
      typeof data !== 'object' ||
      data === null ||
      typeof (data as CollaborativeSpreadsheetFilterRange).startRowId !==
        'string' ||
      typeof (data as CollaborativeSpreadsheetFilterRange).endRowId !==
        'string' ||
      typeof (data as CollaborativeSpreadsheetFilterRange).startColumnId !==
        'string' ||
      typeof (data as CollaborativeSpreadsheetFilterRange).endColumnId !==
        'string'
    ) {
      return undefined
    }

    return cloneValue(data as CollaborativeSpreadsheetFilterRange)
  }

  getSharedFilterRange(): IRange | undefined {
    const data = this.getSharedFilterRangeData()

    if (!data) {
      return undefined
    }

    const startRow = this.getRowIndex(data.startRowId)
    const endRow = this.getRowIndex(data.endRowId)
    const startColumn = this.getColumnIndex(data.startColumnId)
    const endColumn = this.getColumnIndex(data.endColumnId)

    return startRow === undefined ||
      endRow === undefined ||
      startColumn === undefined ||
      endColumn === undefined ||
      startRow > endRow ||
      startColumn > endColumn
      ? undefined
      : { startRow, endRow, startColumn, endColumn }
  }

  setSharedFilterRange(range: IRange): void {
    this.sharedFilter.set(
      SHARED_FILTER_SCOPE_KEY,
      SHARED_SPREADSHEET_FILTER_SCOPE,
    )
    this.sharedFilter.set(SHARED_FILTER_RANGE_KEY, {
      startRowId: this.getRequiredRowId(range.startRow),
      endRowId: this.getRequiredRowId(range.endRow),
      startColumnId: this.getRequiredColumnId(range.startColumn),
      endColumnId: this.getRequiredColumnId(range.endColumn),
    } satisfies CollaborativeSpreadsheetFilterRange)
  }

  setSharedFilterCriteria(
    column: number,
    criteria: CollaborativeSpreadsheetFilterColumn | null,
  ): void {
    const columnId = this.getRequiredColumnId(column)

    if (criteria === null) {
      this.sharedFilterCriteria.delete(columnId)
    } else {
      this.sharedFilterCriteria.set(columnId, cloneValue(criteria))
    }
  }

  clearSharedFilter(): void {
    this.sharedFilter.delete(SHARED_FILTER_RANGE_KEY)
    this.sharedFilterCriteria.clear()
  }

  getNote(
    row: number,
    column: number,
  ): CollaborativeSpreadsheetNote | undefined {
    const key = this.getCellKey(row, column)
    const note = key ? this.notes.get(key) : undefined
    return note === undefined ? undefined : cloneValue(note)
  }

  getNoteEntries(): Array<{
    row: number
    column: number
    note: CollaborativeSpreadsheetNote
  }> {
    const entries: Array<{
      row: number
      column: number
      note: CollaborativeSpreadsheetNote
    }> = []

    for (const [key, note] of this.notes) {
      const { rowId, columnId } = parseCellIdentityKey(key)
      const row = this.getRowIndex(rowId)
      const column = this.getColumnIndex(columnId)

      if (row !== undefined && column !== undefined) {
        entries.push({ row, column, note: cloneValue(note) })
      }
    }

    return entries
  }

  setNote(
    row: number,
    column: number,
    note: CollaborativeSpreadsheetNote,
  ): void {
    this.notes.set(this.getRequiredCellKey(row, column), cloneValue(note))
  }

  deleteNote(row: number, column: number): void {
    const key = this.getCellKey(row, column)
    if (key) {
      this.notes.delete(key)
    }
  }

  deleteNoteById(noteId: string): void {
    for (const [key, note] of this.notes) {
      if (note.id === noteId) {
        this.notes.delete(key)
      }
    }
  }

  setFreeze(freeze: IFreeze | undefined): void {
    const nextData: CollaborativeFreezeData = {}

    if (freeze && freeze.ySplit > 0) {
      const start = freeze.startRow - freeze.ySplit
      const end = freeze.startRow - 1
      nextData.rowStartId = this.getRequiredRowId(start)
      nextData.rowEndId = this.getRequiredRowId(end)
    }

    if (freeze && freeze.xSplit > 0) {
      const start = freeze.startColumn - freeze.xSplit
      const end = freeze.startColumn - 1
      nextData.columnStartId = this.getRequiredColumnId(start)
      nextData.columnEndId = this.getRequiredColumnId(end)
    }

    replaceObjectMap(this.freeze, nextData)
  }

  getMergeRanges(): IRange[] {
    const ranges: IRange[] = []

    for (const data of this.merges.values()) {
      const range = this.getMergeRange(data)
      if (range) {
        ranges.push(range)
      }
    }

    return ranges.sort(
      (left, right) =>
        left.startRow - right.startRow ||
        left.startColumn - right.startColumn ||
        left.endRow - right.endRow ||
        left.endColumn - right.endColumn,
    )
  }

  addMerges(ranges: readonly IRange[]): void {
    for (const range of ranges) {
      const data = this.toCollaborativeMergeData(range)
      const key = createMergeKey(data)

      if (!this.merges.has(key)) {
        this.merges.set(key, data)
      }
    }
  }

  removeMerges(ranges: readonly IRange[]): void {
    for (const [key, data] of [...this.merges.entries()]) {
      const currentRange = this.getMergeRange(data)

      if (
        !currentRange ||
        ranges.some((range) => rangesIntersect(currentRange, range))
      ) {
        this.merges.delete(key)
      }
    }
  }

  getMergeRange(data: CollaborativeMergeData): IRange | undefined {
    const startRow = this.getRowIndex(data.startRowId)
    const endRow = this.getRowIndex(data.endRowId)
    const startColumn = this.getColumnIndex(data.startColumnId)
    const endColumn = this.getColumnIndex(data.endColumnId)

    if (
      startRow === undefined ||
      endRow === undefined ||
      startColumn === undefined ||
      endColumn === undefined
    ) {
      return undefined
    }

    return { startRow, endRow, startColumn, endColumn }
  }

  getRowId(row: number): string | undefined {
    return this.getRowIds()[row]
  }

  getRowIds(): string[] {
    return readSpreadsheetDimensionOrder(this.root, 'row')
  }

  getColumnIds(): string[] {
    return readSpreadsheetDimensionOrder(this.root, 'column')
  }

  observeDimensionMoves(handler: (transaction: Y.Transaction) => void): () => void {
    const observer = (_event: Y.YMapEvent<string>, transaction: Y.Transaction) => handler(transaction)
    this.rowPositions.observe(observer)
    this.columnPositions.observe(observer)
    return () => { this.rowPositions.unobserve(observer); this.columnPositions.unobserve(observer) }
  }

  moveRows(index: number, count: number, targetIndex: number): void {
    this.moveDimensions(index, count, targetIndex, true)
  }

  moveColumns(index: number, count: number, targetIndex: number): void {
    this.moveDimensions(index, count, targetIndex, false)
  }

  private moveDimensions(index: number, count: number, targetIndex: number, isRow: boolean): void {
    const order = isRow ? this.getRowIds() : this.getColumnIds()
    assertDimensionRemoval(index, count, order.length, isRow ? 'Row' : 'Column')
    if (!Number.isSafeInteger(targetIndex) || targetIndex < 0 || targetIndex > order.length) {
      throw new RangeError('Dimension move target is out of bounds.')
    }
    if (targetIndex >= index && targetIndex <= index + count) return
    const moved = order.slice(index, index + count)
    const movedIds = new Set(moved)
    const remaining = order.filter(id => !movedIds.has(id))
    const destination = targetIndex > index ? targetIndex - count : targetIndex
    this.assignDimensionPositions(moved, remaining, destination, isRow)
  }

  private assignDimensionPositions(ids: readonly string[], order: readonly string[], index: number, isRow: boolean): void {
    const positions = isRow ? this.rowPositions : this.columnPositions
    const lower = index > 0 ? positions.get(order[index - 1]!) : undefined
    const upper = index < order.length ? positions.get(order[index]!) : undefined
    const assigned = createDimensionPositionsBetween(lower, upper, ids)
    ids.forEach((id, offset) => positions.set(id, assigned[offset]!))
    invalidateSpreadsheetDimensionOrder(this.root, isRow ? 'row' : 'column')
  }

  getColumnId(column: number): string | undefined {
    return this.getColumnIds()[column]
  }

  getRowIndex(rowId: string): number | undefined {
    const index = this.getRowIds().indexOf(rowId)
    return index < 0 ? undefined : index
  }

  getColumnIndex(columnId: string): number | undefined {
    const index = this.getColumnIds().indexOf(columnId)
    return index < 0 ? undefined : index
  }

  getCellPosition(key: string): { row: number; column: number } | undefined {
    const { rowId, columnId } = parseCellIdentityKey(key)
    const row = this.getRowIndex(rowId)
    const column = this.getColumnIndex(columnId)

    return row === undefined || column === undefined
      ? undefined
      : { row, column }
  }

  getCell(row: number, column: number): CollaborativeCellData | undefined {
    const key = this.getCellKey(row, column)

    if (!key) {
      return undefined
    }

    const data = this.cells.get(key)
    return data === undefined ? undefined : this.resolveCellData(data)
  }

  resolveCellData(data: CollaborativeCellData): CollaborativeCellData {
    const resolvedStyle =
      typeof data.s === 'string' ? this.styleCatalog.get(data.s) : undefined
    return toCollaborativeCellData(data, resolvedStyle)
  }

  setCell(row: number, column: number, data: CollaborativeCellData): void {
    const key = this.getRequiredCellKey(row, column)
    const normalizedData = toCollaborativeCellData(data)

    if (typeof normalizedData.s === 'object' && normalizedData.s !== null) {
      normalizedData.s = internCollaborativeStyle(
        this.styleCatalog,
        normalizedData.s,
      )
    }

    if (isCollaborativeCellDataLogicallyEmpty(normalizedData)) {
      this.cells.delete(key)
      return
    }

    if (isCollaborativeCellDataEqual(this.cells.get(key), normalizedData)) {
      return
    }

    this.cells.set(key, normalizedData)
  }

  deleteCell(row: number, column: number): void {
    const key = this.getCellKey(row, column)

    if (key) {
      this.cells.delete(key)
    }
  }

  setCells(updates: readonly CollaborativeCellUpdate[], origin?: unknown): void {
    this.document.transact(() => {
      for (const update of updates) {
        if (update.data === null) {
          this.deleteCell(update.row, update.column)
        } else {
          this.setCell(update.row, update.column, update.data)
        }
      }
    }, origin)
  }

  getRow(row: number): CollaborativeRowData | undefined {
    const rowId = this.getRowId(row)

    if (!rowId) {
      return undefined
    }

    const data = this.rows.get(rowId)
    return data === undefined ? undefined : cloneValue(data)
  }

  setRowHeight(row: number, height: number): void {
    const rowId = this.getRequiredRowId(row)
    const currentData = this.rows.get(rowId)

    if (currentData?.h === height && currentData.ia === 0) {
      return
    }

    this.rows.set(rowId, {
      ...cloneValue(currentData ?? {}),
      h: height,
      ia: 0,
    })
  }

  setRowAutoHeight(row: number, autoHeight: number): void {
    const rowId = this.getRequiredRowId(row)
    const currentData = this.rows.get(rowId)

    if (currentData?.ah === autoHeight) {
      return
    }

    this.rows.set(rowId, {
      ...cloneValue(currentData ?? {}),
      ah: autoHeight,
    })
  }

  setRowIsAutoHeight(
    row: number,
    isAutoHeight: BooleanNumber | undefined,
  ): void {
    const rowId = this.getRequiredRowId(row)
    const currentData = this.rows.get(rowId)

    if (currentData?.ia === isAutoHeight) {
      return
    }

    const nextData = cloneValue(currentData ?? {})

    if (isAutoHeight === undefined) {
      delete nextData.ia
    } else {
      nextData.ia = isAutoHeight
    }

    if (Object.keys(nextData).length === 0) {
      this.rows.delete(rowId)
    } else {
      this.rows.set(rowId, nextData)
    }
  }

  setRowHidden(row: number, hidden: boolean): void {
    const rowId = this.getRequiredRowId(row)
    const currentData = this.rows.get(rowId)
    const isCurrentlyHidden = currentData?.hd === BOOLEAN_TRUE

    if (isCurrentlyHidden === hidden) {
      return
    }

    const nextData = cloneValue(currentData ?? {})

    if (hidden) {
      nextData.hd = BOOLEAN_TRUE
    } else {
      delete nextData.hd
    }

    if (Object.keys(nextData).length === 0) {
      this.rows.delete(rowId)
    } else {
      this.rows.set(rowId, nextData)
    }
  }

  getColumn(column: number): CollaborativeColumnData | undefined {
    const columnId = this.getColumnId(column)

    if (!columnId) {
      return undefined
    }

    const data = this.columns.get(columnId)
    return data === undefined ? undefined : cloneValue(data)
  }

  setColumnWidth(column: number, width: number): void {
    const columnId = this.getRequiredColumnId(column)
    const currentData = this.columns.get(columnId)

    if (currentData?.w === width) {
      return
    }

    this.columns.set(columnId, {
      ...cloneValue(currentData ?? {}),
      w: width,
    })
  }

  setColumnHidden(column: number, hidden: boolean): void {
    const columnId = this.getRequiredColumnId(column)
    const currentData = this.columns.get(columnId)
    const isCurrentlyHidden = currentData?.hd === BOOLEAN_TRUE

    if (isCurrentlyHidden === hidden) {
      return
    }

    const nextData = cloneValue(currentData ?? {})

    if (hidden) {
      nextData.hd = BOOLEAN_TRUE
    } else {
      delete nextData.hd
    }

    if (Object.keys(nextData).length === 0) {
      this.columns.delete(columnId)
    } else {
      this.columns.set(columnId, nextData)
    }
  }

  insertRows(
    index: number,
    count: number,
    rowData: readonly (CollaborativeRowData | undefined)[] = [],
  ): string[] {
    assertDimensionInsertion(index, count, this.rowOrder.length, 'Row')
    const rowIds = createDimensionIds('row', count)

    const order = this.getRowIds()
    this.assignDimensionPositions(rowIds, order, index, true)
    const membershipIndex = index < order.length ? this.rowOrder.toArray().indexOf(order[index]!) : this.rowOrder.length
    this.rowOrder.insert(membershipIndex, rowIds)
    invalidateSpreadsheetDimensionOrder(this.root, 'row')

    for (let offset = 0; offset < count; offset += 1) {
      const data = rowData[offset]
      if (data) {
        this.rows.set(
          rowIds[offset] as string,
          normalizeCollaborativeRowData(data),
        )
      }
    }

    this.meta.set('rowCount', this.rowOrder.length)
    return rowIds
  }

  removeRows(index: number, count: number): string[] {
    assertDimensionRemoval(index, count, this.rowOrder.length, 'Row')
    const rowIds = this.getRowIds().slice(index, index + count)
    const removedRowIds = new Set(rowIds)
    const remainingFrozenRowIds = this.getFrozenDimensionIds(true).filter(
      (rowId) => !removedRowIds.has(rowId),
    )

    this.deleteCells((rowId) => removedRowIds.has(rowId))
    this.deleteNotes((rowId) => removedRowIds.has(rowId))
    this.reanchorConditionalFormatsAfterDimensionRemoval(true, removedRowIds)
    this.reanchorDataValidationsAfterDimensionRemoval(true, removedRowIds)
    this.reanchorPermissionRulesAfterDimensionRemoval(true, removedRowIds)
    for (const rowId of rowIds) {
      this.rows.delete(rowId)
      this.rowPositions.delete(rowId)
    }
    const membership = this.rowOrder.toArray()
    for (let offset = membership.length - 1; offset >= 0; offset -= 1) {
      if (removedRowIds.has(membership[offset]!)) this.rowOrder.delete(offset, 1)
    }
    invalidateSpreadsheetDimensionOrder(this.root, 'row')
    this.setFrozenDimensionIds(true, remainingFrozenRowIds)
    this.meta.set('rowCount', this.rowOrder.length)

    return rowIds
  }

  insertColumns(
    index: number,
    count: number,
    columnData: readonly (CollaborativeColumnData | undefined)[] = [],
  ): string[] {
    assertDimensionInsertion(index, count, this.columnOrder.length, 'Column')
    const columnIds = createDimensionIds('column', count)

    const order = this.getColumnIds()
    this.assignDimensionPositions(columnIds, order, index, false)
    const membershipIndex = index < order.length ? this.columnOrder.toArray().indexOf(order[index]!) : this.columnOrder.length
    this.columnOrder.insert(membershipIndex, columnIds)
    invalidateSpreadsheetDimensionOrder(this.root, 'column')

    for (let offset = 0; offset < count; offset += 1) {
      const data = columnData[offset]
      if (data) {
        this.columns.set(columnIds[offset] as string, cloneValue(data))
      }
    }

    this.meta.set('columnCount', this.columnOrder.length)
    return columnIds
  }

  removeColumns(index: number, count: number): string[] {
    assertDimensionRemoval(index, count, this.columnOrder.length, 'Column')
    const columnIds = this.getColumnIds().slice(index, index + count)
    const removedColumnIds = new Set(columnIds)
    const remainingFrozenColumnIds = this.getFrozenDimensionIds(false).filter(
      (columnId) => !removedColumnIds.has(columnId),
    )

    this.deleteCells((_, columnId) => removedColumnIds.has(columnId))
    this.deleteNotes((_, columnId) => removedColumnIds.has(columnId))
    this.reanchorConditionalFormatsAfterDimensionRemoval(
      false,
      removedColumnIds,
    )
    this.reanchorDataValidationsAfterDimensionRemoval(false, removedColumnIds)
    this.reanchorPermissionRulesAfterDimensionRemoval(
      false,
      removedColumnIds,
    )
    for (const columnId of columnIds) {
      this.columns.delete(columnId)
      this.columnPositions.delete(columnId)
    }
    const membership = this.columnOrder.toArray()
    for (let offset = membership.length - 1; offset >= 0; offset -= 1) {
      if (removedColumnIds.has(membership[offset]!)) this.columnOrder.delete(offset, 1)
    }
    invalidateSpreadsheetDimensionOrder(this.root, 'column')
    this.setFrozenDimensionIds(false, remainingFrozenColumnIds)
    this.meta.set('columnCount', this.columnOrder.length)

    return columnIds
  }

  private getCellKey(row: number, column: number): string | undefined {
    const rowId = this.getRowId(row)
    const columnId = this.getColumnId(column)

    return rowId && columnId
      ? createCellIdentityKey(rowId, columnId)
      : undefined
  }

  private getFreezeAxisRange(
    startId: string | undefined,
    endId: string | undefined,
    isRow: boolean,
  ): { start: number; end: number } | undefined {
    if (!startId || !endId) {
      return undefined
    }

    const start = isRow
      ? this.getRowIndex(startId)
      : this.getColumnIndex(startId)
    const end = isRow ? this.getRowIndex(endId) : this.getColumnIndex(endId)

    return start === undefined || end === undefined || start > end
      ? undefined
      : { start, end }
  }

  private getFrozenDimensionIds(isRow: boolean): string[] {
    const data = this.getFreezeData()
    const range = this.getFreezeAxisRange(
      isRow ? data.rowStartId : data.columnStartId,
      isRow ? data.rowEndId : data.columnEndId,
      isRow,
    )

    return range
      ? (isRow ? this.getRowIds() : this.getColumnIds()).slice(
          range.start,
          range.end + 1,
        )
      : []
  }

  private setFrozenDimensionIds(isRow: boolean, ids: readonly string[]): void {
    const startKey = isRow ? 'rowStartId' : 'columnStartId'
    const endKey = isRow ? 'rowEndId' : 'columnEndId'
    const startId = ids[0]
    const endId = ids.at(-1)

    if (!startId || !endId) {
      this.freeze.delete(startKey)
      this.freeze.delete(endKey)
      return
    }

    this.freeze.set(startKey, startId)
    this.freeze.set(endKey, endId)
  }

  private toCollaborativeMergeData(range: IRange): CollaborativeMergeData {
    return {
      startRowId: this.getRequiredRowId(range.startRow),
      endRowId: this.getRequiredRowId(range.endRow),
      startColumnId: this.getRequiredColumnId(range.startColumn),
      endColumnId: this.getRequiredColumnId(range.endColumn),
    }
  }

  private getRequiredCellKey(row: number, column: number): string {
    return createCellIdentityKey(
      this.getRequiredRowId(row),
      this.getRequiredColumnId(column),
    )
  }

  private getRequiredRowId(row: number): string {
    const rowId = this.getRowId(row)

    if (!rowId) {
      throw new RangeError(`Collaborative row index is out of bounds: ${row}`)
    }

    return rowId
  }

  private getRequiredColumnId(column: number): string {
    const columnId = this.getColumnId(column)

    if (!columnId) {
      throw new RangeError(
        `Collaborative column index is out of bounds: ${column}`,
      )
    }

    return columnId
  }

  private deleteCells(
    shouldDelete: (rowId: string, columnId: string) => boolean,
  ): void {
    for (const key of [...this.cells.keys()]) {
      const { rowId, columnId } = parseCellIdentityKey(key)
      if (shouldDelete(rowId, columnId)) {
        this.cells.delete(key)
      }
    }
  }

  private deleteNotes(
    shouldDelete: (rowId: string, columnId: string) => boolean,
  ): void {
    for (const key of [...this.notes.keys()]) {
      const { rowId, columnId } = parseCellIdentityKey(key)
      if (shouldDelete(rowId, columnId)) {
        this.notes.delete(key)
      }
    }
  }

  private reanchorPermissionRulesAfterDimensionRemoval(
    isRow: boolean,
    removedIds: ReadonlySet<string>,
  ): void {
    const order = isRow ? this.getRowIds() : this.getColumnIds()
    const startKey = isRow ? 'startRowId' : 'startColumnId'
    const endKey = isRow ? 'endRowId' : 'endColumnId'

    for (const [permissionId, storedRule] of [
      ...this.permissionRules.entries(),
    ]) {
      const rule = this.readPermissionRule(storedRule)
      if (!rule) {
        this.permissionRules.delete(permissionId)
        continue
      }
      if (rule.unitType === 'worksheet') continue

      const nextRanges = rule.ranges.flatMap((range) => {
        const startId = range[startKey]
        const endId = range[endKey]
        const start = order.indexOf(startId)
        const end = order.indexOf(endId)
        if (start < 0 || end < start) return []

        const remainingIds = order
          .slice(start, end + 1)
          .filter((id) => !removedIds.has(id))
        const nextStartId = remainingIds[0]
        const nextEndId = remainingIds.at(-1)
        if (!nextStartId || !nextEndId) return []

        return [
          {
            ...range,
            [startKey]: nextStartId,
            [endKey]: nextEndId,
          },
        ]
      })

      if (nextRanges.length === 0) {
        this.permissionRules.delete(permissionId)
      } else {
        storedRule.set('ranges', nextRanges)
      }
    }
  }

  private reanchorDataValidationsAfterDimensionRemoval(
    isRow: boolean,
    removedIds: ReadonlySet<string>,
  ): void {
    const order = isRow ? this.getRowIds() : this.getColumnIds()
    const startKey = isRow ? 'startRowId' : 'startColumnId'
    const endKey = isRow ? 'endRowId' : 'endColumnId'

    for (const [ruleId, rule] of [...this.dataValidations.entries()]) {
      if (!Array.isArray(rule.ranges)) {
        this.dataValidations.delete(ruleId)
        continue
      }
      const ranges = rule.ranges.flatMap((range) => {
        const start = order.indexOf(range[startKey])
        const end = order.indexOf(range[endKey])
        if (start < 0 || end < start) return []
        const remaining = order
          .slice(start, end + 1)
          .filter((id) => !removedIds.has(id))
        const nextStart = remaining[0]
        const nextEnd = remaining.at(-1)
        return nextStart && nextEnd
          ? [{ ...range, [startKey]: nextStart, [endKey]: nextEnd }]
          : []
      })
      if (ranges.length === 0) this.dataValidations.delete(ruleId)
      else this.dataValidations.set(ruleId, cloneValue({ ...rule, ranges }))
    }
  }

  private reanchorConditionalFormatsAfterDimensionRemoval(
    isRow: boolean,
    removedIds: ReadonlySet<string>,
  ): void {
    const order = isRow ? this.getRowIds() : this.getColumnIds()
    const startKey = isRow ? 'startRowId' : 'startColumnId'
    const endKey = isRow ? 'endRowId' : 'endColumnId'

    for (const [ruleId, rule] of [...this.conditionalFormats.entries()]) {
      if (!Array.isArray(rule.ranges)) {
        this.conditionalFormats.delete(ruleId)
        continue
      }
      const ranges = rule.ranges.flatMap((range) => {
        const start = order.indexOf(range[startKey])
        const end = order.indexOf(range[endKey])
        if (start < 0 || end < start) return []
        const remaining = order
          .slice(start, end + 1)
          .filter((id) => !removedIds.has(id))
        const nextStart = remaining[0]
        const nextEnd = remaining.at(-1)
        return nextStart && nextEnd
          ? [{ ...range, [startKey]: nextStart, [endKey]: nextEnd }]
          : []
      })
      if (ranges.length === 0) this.conditionalFormats.delete(ruleId)
      else this.conditionalFormats.set(ruleId, cloneValue({ ...rule, ranges }))
    }
  }
}

export class LocalCollaborativeWorkbook {
  readonly document: Y.Doc
  readonly collaborationMeta: Y.Map<unknown>
  readonly workbookMeta: Y.Map<unknown>
  readonly styleCatalog: Y.Map<IStyleData>
  readonly sheets: Y.Map<Y.Map<unknown>>
  readonly sheetOrder: Y.Array<string>

  private destroyed = false

  constructor(initialData?: IWorkbookData, document: Y.Doc = new Y.Doc()) {
    this.document = document
    this.collaborationMeta = this.document.getMap(COLLABORATION_META_KEY)
    this.workbookMeta = this.document.getMap(WORKBOOK_META_KEY)
    this.styleCatalog = this.document.getMap(STYLE_CATALOG_KEY)
    this.sheets = this.document.getMap(SHEETS_KEY)
    this.sheetOrder = this.document.getArray(SHEET_ORDER_KEY)

    if (initialData) {
      this.initialize(initialData)
    } else if (this.isInitialized()) {
      this.migrateToCurrentSchema()
    }
  }

  initialize(workbookData: IWorkbookData): void {
    if (this.isInitialized()) {
      throw new Error('Collaborative workbook has already been initialized.')
    }

    if (this.sheets.size > 0 || this.sheetOrder.length > 0) {
      throw new Error(
        'Collaborative workbook is incomplete and contains sheet data that cannot be repaired automatically.',
      )
    }

    this.document.transact(() => {
      // An HTTP page cannot use crypto.randomUUID(). Older deployments could
      // therefore persist only these metadata maps before initialization
      // failed. Clearing metadata-only state is safe because no sheet or cell
      // data exists yet, and lets the document initialize normally.
      this.collaborationMeta.clear()
      this.workbookMeta.clear()
      this.styleCatalog.clear()
      const { sheets, sheetOrder, styles, ...workbookMeta } = workbookData

      for (const [styleId, style] of Object.entries(styles ?? {})) {
        if (style) {
          this.styleCatalog.set(styleId, cloneValue(style))
        }
      }

      replaceObjectMap(this.workbookMeta, { ...workbookMeta, styles: {} })

      const initializedSheetIds = new Set<string>()

      for (const sheetId of sheetOrder) {
        this.createSheet(sheetId, sheets[sheetId] ?? {})
        initializedSheetIds.add(sheetId)
      }

      for (const [sheetId, sheetData] of Object.entries(sheets)) {
        if (!initializedSheetIds.has(sheetId)) {
          this.createSheet(sheetId, sheetData)
        }
      }

      // The version is the commit marker for the complete structure and must
      // only be published after every worksheet has been initialized.
      this.collaborationMeta.set(
        SCHEMA_VERSION_KEY,
        CURRENT_COLLABORATION_SCHEMA_VERSION,
      )
    }, 'initial-workbook-data')
  }

  getWorkbookMeta(): CollaborativeWorkbookMeta {
    return readObjectMap(this.workbookMeta)
  }

  getSchemaVersion(): number {
    return toNonNegativeInteger(
      this.collaborationMeta.get(SCHEMA_VERSION_KEY),
    ) ?? 1
  }

  normalizeFormulaCells(origin?: unknown): void {
    this.document.transact(() => {
      for (const sheetId of this.sheets.keys()) {
        const sheet = this.getSheet(sheetId)

        if (!sheet) {
          continue
        }

        for (const [key, data] of sheet.cells.entries()) {
          const normalizedData = toCollaborativeCellData(data)

          if (!isCollaborativeCellDataEqual(data, normalizedData)) {
            sheet.cells.set(key, normalizedData)
          }
        }
      }
    }, origin)
  }

  isInitialized(): boolean {
    return this.workbookMeta.size > 0 && this.sheets.size > 0
  }

  toWorkbookData(): IWorkbookData {
    if (!this.isInitialized()) {
      throw new Error('Collaborative workbook has not been initialized.')
    }

    const sheets: Record<string, Partial<IWorksheetData>> = {}
    const orderedSheetIds = this.sheetOrder.toArray()
    const allSheetIds = [
      ...orderedSheetIds,
      ...Array.from(this.sheets.keys()).filter(
        (sheetId) => !orderedSheetIds.includes(sheetId),
      ),
    ]

    for (const sheetId of allSheetIds) {
      const worksheetData = this.toWorksheetData(sheetId)

      if (worksheetData) {
        sheets[sheetId] = worksheetData
      }
    }

    return {
      ...this.getWorkbookMeta(),
      styles: Object.fromEntries(
        Array.from(this.styleCatalog.entries(), ([styleId, style]) => [
          styleId,
          cloneValue(style),
        ]),
      ),
      sheetOrder: orderedSheetIds,
      sheets,
    }
  }

  getSheet(sheetId: string): LocalCollaborativeSheet | undefined {
    const root = this.sheets.get(sheetId)
    if (!root) {
      return undefined
    }

    // A stale client or an interrupted rollout may add a worksheet after the
    // workbook version was already advanced. Repair safe additive structures
    // before constructing the strict sheet model.
    this.document.transact(() => {
      ensureCurrentSpreadsheetSheetAdditiveStructures(root)
    }, 'repair-collaboration-sheet-structure')

    return new LocalCollaborativeSheet(
      this.document,
      root,
      this.styleCatalog,
    )
  }

  /** Concurrent legal hides must still leave one deterministic visible sheet. */
  getEffectiveSheetHidden(sheetId: string): 0 | 1 | 2 {
    return readSpreadsheetSheetHidden(this.sheets, sheetId)
  }

  toWorksheetData(
    sheetId: string,
    resolveCellStyles = false,
  ): Partial<IWorksheetData> | undefined {
    const sheet = this.getSheet(sheetId)

    if (!sheet) {
      return undefined
    }

    const cellData: NonNullable<IWorksheetData['cellData']> = {}
    const rowData: NonNullable<IWorksheetData['rowData']> = {}
    const columnData: NonNullable<IWorksheetData['columnData']> = {}
    const rowIndexes = new Map(
      sheet.getRowIds().map((rowId, index) => [rowId, index]),
    )
    const columnIndexes = new Map(
      sheet.getColumnIds().map((columnId, index) => [columnId, index]),
    )

    for (const [key, data] of sheet.cells.entries()) {
      const { rowId, columnId } = parseCellIdentityKey(key)
      const row = rowIndexes.get(rowId)
      const column = columnIndexes.get(columnId)

      if (row === undefined || column === undefined) {
        continue
      }

      const rowCells = cellData[row] ?? {}
      rowCells[column] = resolveCellStyles
        ? sheet.resolveCellData(data)
        : cloneValue(data)
      cellData[row] = rowCells
    }

    for (const [key, data] of sheet.rows.entries()) {
      const row = rowIndexes.get(key)
      if (row !== undefined) {
        rowData[row] = cloneValue(data)
      }
    }

    for (const [key, data] of sheet.columns.entries()) {
      const column = columnIndexes.get(key)
      if (column !== undefined) {
        columnData[column] = cloneValue(data)
      }
    }

    const freeze = sheet.getFreeze()

    return {
      ...sheet.getConfig(),
      ...(freeze ? { freeze } : {}),
      ...sheet.getMeta(),
      id: sheetId,
      hidden: this.getEffectiveSheetHidden(sheetId),
      rowCount: sheet.rowOrder.length,
      columnCount: sheet.columnOrder.length,
      cellData,
      rowData,
      columnData,
      mergeData: sheet.getMergeRanges(),
    }
  }

  createSheet(
    sheetId: string,
    worksheetData: Partial<IWorksheetData>,
    index: number = this.sheetOrder.length,
  ): LocalCollaborativeSheet {
    if (this.sheets.has(sheetId)) {
      throw new Error(`Collaborative sheet already exists: ${sheetId}`)
    }

    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > this.sheetOrder.length
    ) {
      throw new RangeError(`Sheet insertion index is out of bounds: ${index}`)
    }

    const root = new Y.Map<unknown>()
    root.set(SHEET_META_KEY, new Y.Map<unknown>())
    root.set(CELLS_KEY, new Y.Map<CollaborativeCellData>())
    root.set(ROWS_KEY, new Y.Map<CollaborativeRowData>())
    root.set(COLUMNS_KEY, new Y.Map<CollaborativeColumnData>())
    const rowOrder = new Y.Array<string>()
    const columnOrder = new Y.Array<string>()
    const { rowCount, columnCount } = getWorksheetDimensions(worksheetData)
    rowOrder.push(createDimensionIds('row', rowCount))
    columnOrder.push(createDimensionIds('column', columnCount))
    root.set(ROW_ORDER_KEY, rowOrder)
    root.set(COLUMN_ORDER_KEY, columnOrder)
    root.set(MERGES_KEY, new Y.Map<CollaborativeMergeData>())
    root.set(SHEET_CONFIG_KEY, new Y.Map<unknown>())
    root.set(SHEET_FREEZE_KEY, new Y.Map<unknown>())
    initializeCurrentSpreadsheetSheetAdditiveStructures(root)
    this.sheets.set(sheetId, root)

    const sheet = new LocalCollaborativeSheet(
      this.document,
      root,
      this.styleCatalog,
    )
    this.populateSheet(sheetId, sheet, worksheetData)

    if (!this.sheetOrder.toArray().includes(sheetId)) {
      this.sheetOrder.insert(index, [sheetId])
    }

    return sheet
  }

  removeSheet(sheetId: string): boolean {
    if (!this.sheets.has(sheetId)) {
      return false
    }

    this.sheets.delete(sheetId)

    const order = this.sheetOrder.toArray()
    for (let index = order.length - 1; index >= 0; index -= 1) {
      if (order[index] === sheetId) {
        this.sheetOrder.delete(index, 1)
      }
    }

    return true
  }

  renameSheet(sheetId: string, name: string): boolean {
    const sheet = this.getSheet(sheetId)

    if (!sheet) {
      return false
    }

    sheet.meta.set('name', name)
    return true
  }

  moveSheet(sheetId: string, toIndex: number): boolean {
    const order = this.sheetOrder.toArray()
    const fromIndex = order.indexOf(sheetId)

    if (
      fromIndex < 0 ||
      !Number.isSafeInteger(toIndex) ||
      toIndex < 0 ||
      toIndex >= order.length
    ) {
      return false
    }

    if (fromIndex === toIndex) {
      return true
    }

    this.sheetOrder.delete(fromIndex, 1)
    this.sheetOrder.insert(toIndex, [sheetId])
    return true
  }

  normalizeSheetOrder(): boolean {
    const order = this.sheetOrder.toArray()
    const knownSheetIds = new Set(this.sheets.keys())
    const seenSheetIds = new Set<string>()
    const indexesToDelete: number[] = []

    for (let index = 0; index < order.length; index += 1) {
      const sheetId = order[index] as string

      if (!knownSheetIds.has(sheetId) || seenSheetIds.has(sheetId)) {
        indexesToDelete.push(index)
      } else {
        seenSheetIds.add(sheetId)
      }
    }

    for (let index = indexesToDelete.length - 1; index >= 0; index -= 1) {
      this.sheetOrder.delete(indexesToDelete[index] as number, 1)
    }

    const missingSheetIds = [...knownSheetIds]
      .filter((sheetId) => !seenSheetIds.has(sheetId))
      .sort()

    if (missingSheetIds.length > 0) {
      this.sheetOrder.push(missingSheetIds)
    }

    return indexesToDelete.length > 0 || missingSheetIds.length > 0
  }

  destroy(): void {
    if (this.destroyed) {
      return
    }

    this.destroyed = true
    this.document.destroy()
  }

  private populateSheet(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    worksheetData: Partial<IWorksheetData>,
  ): void {
    const {
      id = sheetId,
      name,
      cellData,
      rowData,
      columnData,
      mergeData,
      freeze,
      ...config
    } = worksheetData

    replaceObjectMap(sheet.meta, {
      id,
      name,
      rowCount: sheet.rowOrder.length,
      columnCount: sheet.columnOrder.length,
    } satisfies CollaborativeWorksheetMeta)
    replaceObjectMap(sheet.config, config satisfies CollaborativeWorksheetConfig)

    if (freeze) {
      sheet.setFreeze(freeze)
    }

    if (cellData) {
      for (const rowKey of Object.keys(cellData)) {
        const row = Number(rowKey)
        const rowCells = cellData[row]

        if (!rowCells) {
          continue
        }

        for (const columnKey of Object.keys(rowCells)) {
          const column = Number(columnKey)
          const data = rowCells[column]

          if (data) {
            sheet.setCell(row, column, data)
          }
        }
      }
    }

    if (rowData) {
      for (const rowKey of Object.keys(rowData)) {
        const row = Number(rowKey)
        const rowId = sheet.getRowId(row)
        const data = rowData[row]
        if (rowId && data) {
          sheet.rows.set(rowId, normalizeCollaborativeRowData(data))
        }
      }
    }

    if (columnData) {
      for (const columnKey of Object.keys(columnData)) {
        const column = Number(columnKey)
        const columnId = sheet.getColumnId(column)
        const data = columnData[column]
        if (columnId && data) {
          sheet.columns.set(columnId, cloneValue(data))
        }
      }
    }

    if (mergeData?.length) {
      sheet.addMerges(mergeData)
    }
  }

  private migrateToCurrentSchema(): void {
    const currentVersion = this.getSchemaVersion()

    if (currentVersion > CURRENT_COLLABORATION_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported collaboration schema version: ${currentVersion}`,
      )
    }

    this.document.transact(() => {
      // Never trust the version marker alone. These structures are additive
      // and safe to recreate as empty, making interrupted or partially rolled
      // out migrations self-healing and repeatable.
      for (const root of this.sheets.values()) {
        ensureCurrentSpreadsheetSheetAdditiveStructures(root)
        this.migrateSheetPermissionSubjects(root)
      }

      if (currentVersion < 2) {
        for (const root of this.sheets.values()) {
          this.migrateSheetToStableDimensionIds(root)
        }
      }

      if (currentVersion < 3) {
        for (const root of this.sheets.values()) {
          this.migrateSheetMergesToStableIds(root)
        }
      }

      if (currentVersion < 4) {
        for (const root of this.sheets.values()) {
          this.migrateSheetFreezeToStableIds(root)
        }
      }

      if (currentVersion < 5) {
        for (const root of this.sheets.values()) {
          this.migrateSheetExplicitRowHeights(root)
        }
      }

      if (currentVersion < CURRENT_COLLABORATION_SCHEMA_VERSION) {
        // Keep this as the final write in the migration transaction. A version
        // number is only valid after every preceding transformation succeeds.
        this.collaborationMeta.set(
          SCHEMA_VERSION_KEY,
          CURRENT_COLLABORATION_SCHEMA_VERSION,
        )
      }
    }, 'migrate-collaboration-schema')
  }

  private migrateSheetPermissionSubjects(root: Y.Map<unknown>): void {
    const permissionRules = getRequiredMap<Y.Map<unknown>>(
      root,
      SHEET_PERMISSION_RULES_KEY,
    )
    for (const storedRule of permissionRules.values()) {
      if (!(storedRule instanceof Y.Map)) continue

      const currentEditSubjects = storedRule.get('editSubjects')
      if (!Array.isArray(currentEditSubjects)) {
        const legacyAllowedSubjects = storedRule.get('allowedSubjects')
        storedRule.set(
          'editSubjects',
          Array.isArray(legacyAllowedSubjects)
            ? cloneValue(legacyAllowedSubjects)
            : [],
        )
      }
      if (!Array.isArray(storedRule.get('viewSubjects'))) {
        storedRule.set('viewSubjects', [])
      }
      if (
        !['allMembers', 'specified', 'ownerOnly'].includes(
          String(storedRule.get('viewMode')),
        )
      ) {
        const editSubjects = storedRule.get('editSubjects')
        storedRule.set(
          'viewMode',
          storedRule.get('viewState') === 'othersCanView'
            ? 'allMembers'
            : Array.isArray(editSubjects) && editSubjects.length > 0
              ? 'specified'
              : 'ownerOnly',
        )
      }
      const migratedEditSubjects = storedRule.get('editSubjects')
      if (
        storedRule.get('viewMode') === 'ownerOnly' &&
        Array.isArray(migratedEditSubjects) &&
        migratedEditSubjects.length > 0
      ) {
        storedRule.set('viewMode', 'specified')
      }
      if (storedRule.get('viewMode') !== 'specified') {
        storedRule.set('viewSubjects', [])
      } else {
        const editKeys = new Set(
          (Array.isArray(migratedEditSubjects) ? migratedEditSubjects : [])
            .filter(
              (subject): subject is SpreadsheetPermissionSubject =>
                typeof subject === 'object' &&
                subject !== null &&
                typeof (subject as SpreadsheetPermissionSubject).id ===
                  'string' &&
                typeof (subject as SpreadsheetPermissionSubject).type ===
                  'string',
            )
            .map((subject) => `${subject.type}:${subject.id}`),
        )
        const migratedViewSubjects = storedRule.get('viewSubjects')
        storedRule.set(
          'viewSubjects',
          (Array.isArray(migratedViewSubjects) ? migratedViewSubjects : []).filter(
            (subject) => {
              if (typeof subject !== 'object' || subject === null) return false
              const candidate = subject as SpreadsheetPermissionSubject
              return !editKeys.has(`${candidate.type}:${candidate.id}`)
            },
          ),
        )
      }
      storedRule.delete('allowedSubjects')
      storedRule.delete('viewState')
    }
  }

  private migrateSheetToStableDimensionIds(root: Y.Map<unknown>): void {
    const meta = getRequiredMap<unknown>(root, SHEET_META_KEY)
    const cells = getRequiredMap<CollaborativeCellData>(root, CELLS_KEY)
    const rows = getRequiredMap<CollaborativeRowData>(root, ROWS_KEY)
    const columns = getRequiredMap<CollaborativeColumnData>(root, COLUMNS_KEY)
    const merges = getRequiredArray<IRange>(root, MERGES_KEY)
    let lastRow = -1
    let lastColumn = -1

    for (const key of cells.keys()) {
      const position = tryParseLegacyCellKey(key)
      if (position) {
        lastRow = Math.max(lastRow, position.row)
        lastColumn = Math.max(lastColumn, position.column)
      }
    }

    for (const key of rows.keys()) {
      const row = toNonNegativeInteger(Number(key))
      if (row !== undefined) {
        lastRow = Math.max(lastRow, row)
      }
    }

    for (const key of columns.keys()) {
      const column = toNonNegativeInteger(Number(key))
      if (column !== undefined) {
        lastColumn = Math.max(lastColumn, column)
      }
    }

    for (const range of merges.toArray()) {
      lastRow = Math.max(lastRow, range.endRow)
      lastColumn = Math.max(lastColumn, range.endColumn)
    }

    const rowCount = Math.max(
      toNonNegativeInteger(meta.get('rowCount')) ?? 0,
      lastRow + 1,
    )
    const columnCount = Math.max(
      toNonNegativeInteger(meta.get('columnCount')) ?? 0,
      lastColumn + 1,
    )
    const rowOrder = new Y.Array<string>()
    const columnOrder = new Y.Array<string>()
    rowOrder.push(createDimensionIds('row', rowCount))
    columnOrder.push(createDimensionIds('column', columnCount))
    root.set(ROW_ORDER_KEY, rowOrder)
    root.set(COLUMN_ORDER_KEY, columnOrder)

    const rowIds = rowOrder.toArray()
    const columnIds = columnOrder.toArray()

    for (const [key, data] of [...cells.entries()]) {
      const position = tryParseLegacyCellKey(key)

      if (!position) {
        continue
      }

      const rowId = rowIds[position.row]
      const columnId = columnIds[position.column]

      if (rowId && columnId) {
        cells.set(createCellIdentityKey(rowId, columnId), cloneValue(data))
      }
      cells.delete(key)
    }

    for (const [key, data] of [...rows.entries()]) {
      const row = toNonNegativeInteger(Number(key))

      if (row !== undefined && rowIds[row]) {
        rows.set(rowIds[row], cloneValue(data))
      }
      rows.delete(key)
    }

    for (const [key, data] of [...columns.entries()]) {
      const column = toNonNegativeInteger(Number(key))

      if (column !== undefined && columnIds[column]) {
        columns.set(columnIds[column], cloneValue(data))
      }
      columns.delete(key)
    }

    meta.set('rowCount', rowOrder.length)
    meta.set('columnCount', columnOrder.length)
  }

  private migrateSheetMergesToStableIds(root: Y.Map<unknown>): void {
    const legacyMerges = getRequiredArray<IRange>(root, MERGES_KEY).toArray()
    const rowOrder = getRequiredArray<string>(root, ROW_ORDER_KEY).toArray()
    const columnOrder = getRequiredArray<string>(root, COLUMN_ORDER_KEY).toArray()
    const merges = new Y.Map<CollaborativeMergeData>()

    root.set(MERGES_KEY, merges)

    for (const range of legacyMerges) {
      const startRowId = rowOrder[range.startRow]
      const endRowId = rowOrder[range.endRow]
      const startColumnId = columnOrder[range.startColumn]
      const endColumnId = columnOrder[range.endColumn]

      if (!startRowId || !endRowId || !startColumnId || !endColumnId) {
        continue
      }

      const data: CollaborativeMergeData = {
        startRowId,
        endRowId,
        startColumnId,
        endColumnId,
      }
      merges.set(createMergeKey(data), data)
    }
  }

  private migrateSheetFreezeToStableIds(root: Y.Map<unknown>): void {
    const config = getRequiredMap<unknown>(root, SHEET_CONFIG_KEY)
    const legacyFreeze = config.get('freeze')
    const freeze = new Y.Map<unknown>()
    root.set(SHEET_FREEZE_KEY, freeze)
    config.delete('freeze')

    if (isFreeze(legacyFreeze)) {
      new LocalCollaborativeSheet(
        this.document,
        root,
        this.styleCatalog,
      ).setFreeze(legacyFreeze)
    }
  }

  private migrateSheetExplicitRowHeights(root: Y.Map<unknown>): void {
    const rows = getRequiredMap<CollaborativeRowData>(root, ROWS_KEY)

    for (const [rowId, data] of rows.entries()) {
      if (typeof data.h === 'number' && data.ia === undefined) {
        rows.set(rowId, normalizeCollaborativeRowData(data))
      }
    }
  }
}

export function createLocalCollaborativeWorkbook(
  initialData?: IWorkbookData,
  document?: Y.Doc,
): LocalCollaborativeWorkbook {
  return new LocalCollaborativeWorkbook(initialData, document)
}
