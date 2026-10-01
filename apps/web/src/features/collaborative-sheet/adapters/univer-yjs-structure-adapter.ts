import {
  ICommandService,
  RANGE_TYPE,
  type IColumnData,
  type ICellData,
  type IDisposable,
  type IObjectArrayPrimitiveType,
  type IRange,
  type IRowData,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  deserializeRangeWithSheetWithCache,
  ErrorType,
  generateStringWithSequence,
  LexerTreeBuilder,
  sequenceNodeType,
  serializeRange,
  serializeRangeWithSheet,
  serializeRangeWithSpreadsheet,
} from '@univerjs/engine-formula'
import {
  InsertColMutation,
  InsertRowMutation,
  RemoveColMutation,
  RemoveRowMutation,
  MoveRowsMutation,
  MoveColsMutation,
  SetRangeValuesMutation,
} from '@univerjs/sheets'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import type {
  CollaborativeColumnData,
  CollaborativeRowData,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

interface StructureMutationParams {
  unitId: string
  subUnitId: string
  range: IRange
  rowInfo?: unknown
  colInfo?: unknown
}

interface SheetStructureObservers {
  disposeMoves: () => void
  rowOrder: Y.Array<string>
  rowHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  columnOrder: Y.Array<string>
  columnHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  cells: Y.Map<ICellData>
  cellsHandler: (
    event: Y.YMapEvent<ICellData>,
    transaction: Y.Transaction,
  ) => void
}

interface FormulaCorrection {
  correctedFormula: string
  staleFormulas: Set<string>
}

interface MovedFormulaChanges {
  worksheet: FWorksheet
  sheet: LocalCollaborativeSheet
  changes: Map<string, ICellData>
  nativeFormulas: Map<string, string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDimensionIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function isRange(value: unknown): value is IRange {
  return (
    isRecord(value) &&
    isDimensionIndex(value.startRow) &&
    isDimensionIndex(value.endRow) &&
    isDimensionIndex(value.startColumn) &&
    isDimensionIndex(value.endColumn) &&
    value.startRow <= value.endRow &&
    value.startColumn <= value.endColumn
  )
}

function toStructureMutationParams(
  value: unknown,
): StructureMutationParams | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.subUnitId !== 'string' ||
    !isRange(value.range)
  ) {
    return undefined
  }

  return {
    unitId: value.unitId,
    subUnitId: value.subUnitId,
    range: value.range,
    rowInfo: value.rowInfo,
    colInfo: value.colInfo,
  }
}

function readInsertedData<T extends object>(
  value: unknown,
  count: number,
): Array<T | undefined> {
  if (!Array.isArray(value) && !isRecord(value)) {
    return Array.from({ length: count })
  }

  return Array.from({ length: count }, (_, index) => {
    const candidate = Array.isArray(value)
      ? value[index]
      : value[String(index)]
    return isRecord(candidate) ? (structuredClone(candidate) as T) : undefined
  })
}

function createRange(
  worksheet: FWorksheet,
  index: number,
  count: number,
  isRow: boolean,
): IRange {
  return isRow
    ? {
        startRow: index,
        endRow: index + count - 1,
        startColumn: 0,
        endColumn: Math.max(worksheet.getSheet().getColumnCount() - 1, 0),
        rangeType: RANGE_TYPE.ROW,
      }
    : {
        startRow: 0,
        endRow: Math.max(worksheet.getSheet().getRowCount() - 1, 0),
        startColumn: index,
        endColumn: index + count - 1,
        rangeType: RANGE_TYPE.COLUMN,
      }
}

export interface UniverYjsStructureAdapterOptions {
  cellTransactionOrigin: unknown
  collaborativeWorkbook: LocalCollaborativeWorkbook
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  workbookId: string
}

/** Stable dimension membership and positions synchronize insert/remove/move. */
export class UniverYjsStructureAdapter {
  private readonly localOrigin = Symbol('univer-local-structure')
  private readonly remoteFormulaOrigin = Symbol('univer-remote-structure-formula')
  private readonly sheetObservers = new Map<string, SheetStructureObservers>()
  private readonly formulaCorrections = new Map<
    string,
    Map<string, FormulaCorrection>
  >()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private readonly nativeOrders = new Map<string, { rows: string[]; columns: string[] }>()
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsStructureAdapterOptions) {
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) {
        this.refreshSheetObservers(sheetId)
      }
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObservers(sheetId)
    }

    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    this.commandExecutedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.CommandExecuted,
      (event) => this.handleUniverCommand(event.id, event.params as unknown),
    )
  }

  getTransactionOrigin(): unknown {
    return this.localOrigin
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.commandExecutedListener.dispose()
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)

    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObservers(sheetId)
    }
  }

  private handleUniverCommand(commandId: string, rawParams: unknown): void {
    if (this.disposed || this.applyingYjsChanges > 0 || this.options.remoteApplyGuard.isApplying) {
      return
    }

    if ((commandId === MoveRowsMutation.id || commandId === MoveColsMutation.id) &&
      isRecord(rawParams) && rawParams.unitId === this.options.workbookId &&
      typeof rawParams.subUnitId === 'string' && isRange(rawParams.sourceRange) && isRange(rawParams.targetRange)) {
      const sheet = this.options.collaborativeWorkbook.getSheet(rawParams.subUnitId)
      if (!sheet) return
      const isRow = commandId === MoveRowsMutation.id
      const start = isRow ? rawParams.sourceRange.startRow : rawParams.sourceRange.startColumn
      const end = isRow ? rawParams.sourceRange.endRow : rawParams.sourceRange.endColumn
      const target = isRow ? rawParams.targetRange.startRow : rawParams.targetRange.startColumn
      this.options.collaborativeWorkbook.document.transact(() => {
        if (isRow) sheet.moveRows(start, end - start + 1, target)
        else sheet.moveColumns(start, end - start + 1, target)
        this.rememberNativeOrder(rawParams.subUnitId as string, sheet, isRow)
      }, this.localOrigin)
      return
    }

    const isInsertRow = commandId === InsertRowMutation.id
    const isInsertColumn = commandId === InsertColMutation.id
    const isRemoveRow = commandId === RemoveRowMutation.id
    const isRemoveColumn = commandId === RemoveColMutation.id

    if (!isInsertRow && !isInsertColumn && !isRemoveRow && !isRemoveColumn) {
      return
    }

    const params = toStructureMutationParams(rawParams)

    if (!params || params.unitId !== this.options.workbookId) {
      return
    }

    const sheet = this.options.collaborativeWorkbook.getSheet(params.subUnitId)

    if (!sheet) {
      return
    }
    this.options.collaborativeWorkbook.document.transact(() => {
      if (isInsertRow) {
        const count = params.range.endRow - params.range.startRow + 1
        sheet.insertRows(
          params.range.startRow,
          count,
          readInsertedData<CollaborativeRowData>(params.rowInfo, count),
        )
      } else if (isInsertColumn) {
        const count = params.range.endColumn - params.range.startColumn + 1
        sheet.insertColumns(
          params.range.startColumn,
          count,
          readInsertedData<CollaborativeColumnData>(params.colInfo, count),
        )
      } else if (isRemoveRow) {
        sheet.removeRows(
          params.range.startRow,
          params.range.endRow - params.range.startRow + 1,
        )
      } else {
        sheet.removeColumns(
          params.range.startColumn,
          params.range.endColumn - params.range.startColumn + 1,
        )
      }
      // Native mutation has already run. Update the shadow order before Yjs
      // cell observers can request structural replay in this same transaction.
      this.rememberNativeOrder(params.subUnitId, sheet, isInsertRow || isRemoveRow)
    }, this.localOrigin)
  }

  private refreshSheetObservers(sheetId: string): void {
    this.detachSheetObservers(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)

    if (!sheet) {
      return
    }

    this.nativeOrders.set(sheetId, { rows: [...sheet.getRowIds()], columns: [...sheet.getColumnIds()] })

    const rowHandler = (
      _event: Y.YArrayEvent<string>,
      transaction: Y.Transaction,
    ): void => {
      if (transaction.origin === this.localOrigin) this.rememberNativeOrder(sheetId, sheet, true)
      else if (!this.disposed) this.reconcileDimensionOrder(sheetId, sheet, true)
    }
    const columnHandler = (
      _event: Y.YArrayEvent<string>,
      transaction: Y.Transaction,
    ): void => {
      if (transaction.origin === this.localOrigin) this.rememberNativeOrder(sheetId, sheet, false)
      else if (!this.disposed) this.reconcileDimensionOrder(sheetId, sheet, false)
    }
    const cellsHandler = (
      event: Y.YMapEvent<ICellData>,
      transaction: Y.Transaction,
    ): void => {
      this.handleFormulaCellChanges(sheetId, sheet, event, transaction)
    }

    sheet.rowOrder.observe(rowHandler)
    sheet.columnOrder.observe(columnHandler)
    sheet.cells.observe(cellsHandler)
    this.sheetObservers.set(sheetId, {
      disposeMoves: sheet.observeDimensionMoves(transaction => {
        if (transaction.origin === this.localOrigin) {
          this.rememberNativeOrder(sheetId, sheet, true)
          this.rememberNativeOrder(sheetId, sheet, false)
        } else if (!this.disposed) this.reconcileSheetStructure(sheetId)
      }),
      rowOrder: sheet.rowOrder,
      rowHandler,
      columnOrder: sheet.columnOrder,
      columnHandler,
      cells: sheet.cells,
      cellsHandler,
    })
  }

  private detachSheetObservers(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)

    if (!observers) {
      return
    }

    observers.rowOrder.unobserve(observers.rowHandler)
    observers.columnOrder.unobserve(observers.columnHandler)
    observers.cells.unobserve(observers.cellsHandler)
    observers.disposeMoves()
    this.nativeOrders.delete(sheetId)
    this.sheetObservers.delete(sheetId)
    this.formulaCorrections.delete(sheetId)
  }

  private rememberNativeOrder(sheetId: string, sheet: LocalCollaborativeSheet, isRow: boolean): void {
    const orders = this.nativeOrders.get(sheetId)
    if (orders) orders[isRow ? 'rows' : 'columns'] = [...(isRow ? sheet.getRowIds() : sheet.getColumnIds())]
  }

  reconcileSheetStructure(sheetId: string): void {
    if (this.disposed || this.applyingYjsChanges > 0) return
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) return
    this.reconcileDimensionOrder(sheetId, sheet, true)
    this.reconcileDimensionOrder(sheetId, sheet, false)
  }

  reconcileWorkbookStructure(): void {
    if (this.disposed || this.applyingYjsChanges > 0) return
    for (const sheetId of this.nativeOrders.keys()) this.reconcileSheetStructure(sheetId)
  }

  private reconcileDimensionOrder(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    isRow: boolean,
  ): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    const current = this.nativeOrders.get(sheetId)?.[isRow ? 'rows' : 'columns']
    const desired = isRow ? sheet.getRowIds() : sheet.getColumnIds()
    if (!worksheet || !current || this.applyingYjsChanges > 0 ||
      (current.length === desired.length && current.every((id, index) => id === desired[index]))) {
      return
    }

    const transformedFormulas = new Map<string, ICellData>()
    const movedFormulaChanges: MovedFormulaChanges[] = []
    const desiredIds = new Set(desired)
    const isMove = current.length === desired.length && current.every(id => desiredIds.has(id))
    if (isMove) {
      // A move can also change references in other worksheets. Read each native
      // projection before replay, not the possibly concurrent shared formula.
      for (const formulaWorksheet of workbook!.getSheets()) {
        const formulaSheet = this.options.collaborativeWorkbook.getSheet(formulaWorksheet.getSheetId())
        if (!formulaSheet) continue
        const changes = new Map<string, ICellData>()
        const nativeFormulas = new Map<string, string>()
        this.transformMovedFormulaExpressions(
          formulaWorksheet, formulaSheet, sheetId, current, desired, isRow,
          changes, nativeFormulas,
        )
        if (changes.size) movedFormulaChanges.push({ worksheet: formulaWorksheet, sheet: formulaSheet, changes, nativeFormulas })
      }
    }
    this.applyingYjsChanges += 1

    try {
      this.options.remoteApplyGuard.run(() => {
        for (let index = current.length - 1; index >= 0; index -= 1) {
          if (desiredIds.has(current[index]!)) continue
          this.transformFormulaExpressions(worksheet, sheet, index, 1, isRow, false, transformedFormulas)
          this.executeRemoteRemoval(worksheet, index, 1, isRow)
          current.splice(index, 1)
        }
        const currentIds = new Set(current)
        for (let index = 0; index < desired.length; index += 1) {
          if (current[index] === desired[index]) continue
          if (!currentIds.has(desired[index]!)) {
            const inserted: string[] = []
            for (let offset = index; offset < desired.length && !currentIds.has(desired[offset]!); offset += 1) inserted.push(desired[offset]!)
            this.transformFormulaExpressions(worksheet, sheet, index, inserted.length, isRow, true, transformedFormulas)
            this.executeRemoteInsertion(worksheet, sheet, index, inserted, isRow)
            current.splice(index, 0, ...inserted)
            inserted.forEach(id => currentIds.add(id))
            continue
          }
          const from = current.indexOf(desired[index]!, index)
          let count = 1
          while (from + count < current.length && current[from + count] === desired[index + count]) count += 1
          worksheet.getInject().get(ICommandService).syncExecuteCommand(
            isRow ? MoveRowsMutation.id : MoveColsMutation.id,
            { unitId: this.options.workbookId, subUnitId: sheetId,
              sourceRange: createRange(worksheet, from, count, isRow),
              targetRange: createRange(worksheet, index, count, isRow) },
            { fromCollab: true, onlyLocal: true },
          )
          current.splice(index, 0, ...current.splice(from, count))
        }
      })
      this.applyFormulaTransformations(
        worksheet.getSheetId(),
        sheet,
        transformedFormulas,
      )
      for (const change of movedFormulaChanges) {
        this.applyFormulaTransformations(change.worksheet.getSheetId(), change.sheet, change.changes, change.nativeFormulas)
        this.applyNativeMovedFormulas(change)
      }
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private applyNativeMovedFormulas({ worksheet, sheet, changes }: MovedFormulaChanges): void {
    const cellValue: Record<number, Record<number, ICellData>> = {}
    for (const [key, data] of changes) {
      const [rowId, columnId] = key.split(':')
      const row = rowId ? sheet.getRowIndex(rowId) : undefined
      const column = columnId ? sheet.getColumnIndex(columnId) : undefined
      if (row === undefined || column === undefined) continue
      ;(cellValue[row] ??= {})[column] = { f: data.f }
    }
    this.options.remoteApplyGuard.run(() => worksheet.getInject().get(ICommandService).syncExecuteCommand(
      SetRangeValuesMutation.id,
      { unitId: this.options.workbookId, subUnitId: worksheet.getSheetId(), cellValue },
      { fromCollab: true, onlyLocal: true },
    ))
  }

  private executeRemoteInsertion(
    worksheet: FWorksheet,
    sheet: LocalCollaborativeSheet,
    index: number,
    insertedIds: readonly string[],
    isRow: boolean,
  ): void {
    if (insertedIds.length === 0) {
      return
    }

    const commandService = worksheet.getInject().get(ICommandService)
    const params = {
      unitId: this.options.workbookId,
      subUnitId: worksheet.getSheetId(),
      range: createRange(worksheet, index, insertedIds.length, isRow),
    }

    if (isRow) {
      const rowInfo: IObjectArrayPrimitiveType<IRowData> = {}
      insertedIds.forEach((rowId, offset) => {
        const data = sheet.rows.get(rowId)
        if (data) {
          rowInfo[offset] = structuredClone(data) as IRowData
        }
      })
      commandService.syncExecuteCommand(
        InsertRowMutation.id,
        { ...params, rowInfo },
        { fromCollab: true, onlyLocal: true },
      )
    } else {
      const colInfo: IObjectArrayPrimitiveType<IColumnData> = {}
      insertedIds.forEach((columnId, offset) => {
        const data = sheet.columns.get(columnId)
        if (data) {
          colInfo[offset] = structuredClone(data) as IColumnData
        }
      })
      commandService.syncExecuteCommand(
        InsertColMutation.id,
        { ...params, colInfo },
        { fromCollab: true, onlyLocal: true },
      )
    }
  }

  private executeRemoteRemoval(
    worksheet: FWorksheet,
    index: number,
    count: number,
    isRow: boolean,
  ): void {
    const commandService = worksheet.getInject().get(ICommandService)
    commandService.syncExecuteCommand(
      isRow ? RemoveRowMutation.id : RemoveColMutation.id,
      {
        unitId: this.options.workbookId,
        subUnitId: worksheet.getSheetId(),
        range: createRange(worksheet, index, count, isRow),
      },
      { fromCollab: true, onlyLocal: true },
    )
  }

  private applyFormulaTransformations(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    changes: ReadonlyMap<string, ICellData>,
    nativeFormulas?: ReadonlyMap<string, string>,
  ): void {
    if (changes.size === 0) {
      return
    }

    const corrections = this.getFormulaCorrections(sheetId)

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const [key, transformedData] of changes) {
        const currentData = sheet.cells.get(key)

        if (
          !currentData ||
          typeof currentData.f !== 'string' ||
          typeof transformedData.f !== 'string'
        ) {
          continue
        }

        const currentCorrection = corrections.get(key)
        const staleFormulas = new Set(currentCorrection?.staleFormulas)
        staleFormulas.add(currentData.f)
        const nativeFormula = nativeFormulas?.get(key)
        if (nativeFormula) staleFormulas.add(nativeFormula)
        if (currentCorrection) {
          staleFormulas.add(currentCorrection.correctedFormula)
        }
        corrections.set(key, {
          correctedFormula: transformedData.f,
          staleFormulas,
        })
        if (currentData.f !== transformedData.f) sheet.cells.set(key, transformedData)
      }
    }, this.remoteFormulaOrigin)
  }

  /** Rebase native references through stable IDs after concurrent whole-dimension moves. */
  private transformMovedFormulaExpressions(
    worksheet: FWorksheet, sheet: LocalCollaborativeSheet,
    movedSheetId: string,
    previous: readonly string[], desired: readonly string[], isRow: boolean,
    transformations: Map<string, ICellData>, nativeFormulas: Map<string, string>,
  ): void {
    const orders = this.nativeOrders.get(worksheet.getSheetId())
    if (!orders) return
    const indexes = new Map(desired.map((id, index) => [id, index]))
    const lexer = worksheet.getInject().get(LexerTreeBuilder)
    worksheet.getSheet().getCellMatrix().forValue((row, column, nativeCell) => {
      if (typeof nativeCell?.f !== 'string') return
      const rowId = orders.rows[row]
      const columnId = orders.columns[column]
      if (!rowId || !columnId) return
      const key = `${rowId}:${columnId}`
      const shared = sheet.cells.get(key)
      if (!shared?.f) return
      const sequence = lexer.sequenceNodesBuilder(nativeCell.f)
      if (!sequence) return
      let changed = false
      const transformed = sequence.map(node => {
        if (typeof node === 'string' || node.nodeType !== sequenceNodeType.REFERENCE) return node
        const { range, sheetName, unitId } = deserializeRangeWithSheetWithCache(node.token)
        const referencedSheetId = sheetName
          ? worksheet.getWorkbook().getSheetBySheetName(sheetName)?.getSheetId()
          : worksheet.getSheetId()
        if ((unitId && unitId !== this.options.workbookId) ||
          referencedSheetId !== movedSheetId ||
          (isRow && range.rangeType === RANGE_TYPE.COLUMN) || (!isRow && range.rangeType === RANGE_TYPE.ROW)) return node
        const startKey = isRow ? 'startRow' : 'startColumn'
        const endKey = isRow ? 'endRow' : 'endColumn'
        const startId = previous[range[startKey]]
        const endId = previous[range[endKey]]
        if (!startId || !endId) return node
        const start = indexes.get(startId)!
        const end = indexes.get(endId)!
        if (start === range[startKey] && end === range[endKey]) return node
        changed = true
        const nextRange = { ...range, [startKey]: Math.min(start, end), [endKey]: Math.max(start, end) }
        const token = unitId && sheetName ? serializeRangeWithSpreadsheet(unitId, sheetName, nextRange)
          : sheetName ? serializeRangeWithSheet(sheetName, nextRange) : serializeRange(nextRange)
        return { ...node, token }
      })
      if (changed) {
        nativeFormulas.set(key, nativeCell.f)
        transformations.set(key, { ...shared, f: `=${generateStringWithSequence(transformed)}` })
      }
    })
  }

  private transformFormulaExpressions(
    worksheet: FWorksheet,
    sheet: LocalCollaborativeSheet,
    index: number,
    count: number,
    isRow: boolean,
    isInsertion: boolean,
    transformations: Map<string, ICellData>,
  ): void {
    const lexerTreeBuilder = worksheet.getInject().get(LexerTreeBuilder)

    for (const [key, sharedData] of sheet.cells.entries()) {
      const data = transformations.get(key) ?? sharedData

      if (typeof data.f !== 'string') {
        continue
      }

      const formula = this.transformFormulaReferences(
        worksheet,
        lexerTreeBuilder,
        data.f,
        index,
        count,
        isRow,
        isInsertion,
      )

      if (formula && formula !== data.f) {
        transformations.set(key, { ...data, f: formula })
      }
    }
  }

  private transformFormulaReferences(
    worksheet: FWorksheet,
    lexerTreeBuilder: LexerTreeBuilder,
    formula: string,
    index: number,
    count: number,
    isRow: boolean,
    isInsertion: boolean,
  ): string {
    const sequence = lexerTreeBuilder.sequenceNodesBuilder(formula)

    if (!sequence) {
      return formula
    }

    const transformed = sequence.map((node) => {
      if (
        typeof node === 'string' ||
        node.nodeType !== sequenceNodeType.REFERENCE
      ) {
        return node
      }

      const { range, sheetName, unitId } =
        deserializeRangeWithSheetWithCache(node.token)

      if (unitId && unitId !== this.options.workbookId) {
        return node
      }

      if (
        sheetName &&
        worksheet.getWorkbook().getSheetBySheetName(sheetName)?.getSheetId() !==
          worksheet.getSheetId()
      ) {
        return node
      }

      const nextRange = this.transformReferenceRange(
        range,
        index,
        count,
        isRow,
        isInsertion,
      )

      if (!nextRange) {
        return { ...node, token: ErrorType.REF }
      }

      const token =
        unitId && sheetName
          ? serializeRangeWithSpreadsheet(unitId, sheetName, nextRange)
          : sheetName
            ? serializeRangeWithSheet(sheetName, nextRange)
            : serializeRange(nextRange)
      return { ...node, token }
    })

    return `=${generateStringWithSequence(transformed)}`
  }

  private transformReferenceRange(
    range: IRange,
    index: number,
    count: number,
    isRow: boolean,
    isInsertion: boolean,
  ): IRange | undefined {
    const startKey = isRow ? 'startRow' : 'startColumn'
    const endKey = isRow ? 'endRow' : 'endColumn'
    const start = range[startKey]
    const end = range[endKey]

    if (isInsertion) {
      if (index <= start) {
        return {
          ...range,
          [startKey]: start + count,
          [endKey]: end + count,
        }
      }

      return index <= end
        ? { ...range, [endKey]: end + count }
        : range
    }

    const removalEnd = index + count - 1

    if (removalEnd < start) {
      return {
        ...range,
        [startKey]: start - count,
        [endKey]: end - count,
      }
    }

    if (index > end) {
      return range
    }

    if (index <= start && removalEnd >= end) {
      return undefined
    }

    return {
      ...range,
      [startKey]: index <= start ? index : start,
      [endKey]: removalEnd < end ? end - count : index - 1,
    }
  }

  private handleFormulaCellChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    event: Y.YMapEvent<ICellData>,
    transaction: Y.Transaction,
  ): void {
    const corrections = this.formulaCorrections.get(sheetId)

    if (!corrections || transaction.origin === this.remoteFormulaOrigin) {
      return
    }

    if (transaction.origin === this.options.cellTransactionOrigin) {
      for (const key of event.keysChanged) {
        corrections.delete(key)
      }
      return
    }

    const formulasToRestore: Array<{
      key: string
      data: ICellData
      formula: string
    }> = []

    for (const key of event.keysChanged) {
      const correction = corrections.get(key)

      if (!correction) {
        continue
      }

      const data = sheet.cells.get(key)
      const formula = data?.f

      if (
        data &&
        typeof formula === 'string' &&
        formula !== correction.correctedFormula &&
        correction.staleFormulas.has(formula)
      ) {
        formulasToRestore.push({
          key,
          data,
          formula: correction.correctedFormula,
        })
      } else if (formula !== correction.correctedFormula) {
        corrections.delete(key)
      }
    }

    if (formulasToRestore.length === 0) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const correction of formulasToRestore) {
        sheet.cells.set(correction.key, {
          ...correction.data,
          f: correction.formula,
        })
      }
    }, this.remoteFormulaOrigin)
  }

  private getFormulaCorrections(
    sheetId: string,
  ): Map<string, FormulaCorrection> {
    const current = this.formulaCorrections.get(sheetId)

    if (current) {
      return current
    }

    const created = new Map<string, FormulaCorrection>()
    this.formulaCorrections.set(sheetId, created)
    return created
  }
}

export function createUniverYjsStructureAdapter(
  options: UniverYjsStructureAdapterOptions,
): UniverYjsStructureAdapter {
  return new UniverYjsStructureAdapter(options)
}
