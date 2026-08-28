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

type ArrayDelta = Y.YArrayEvent<string>['changes']['delta']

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

/** Synchronizes row/column insertion and removal through stable Y.Array IDs. */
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
    if (this.disposed || this.applyingYjsChanges > 0) {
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
    }, this.localOrigin)
  }

  private refreshSheetObservers(sheetId: string): void {
    this.detachSheetObservers(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)

    if (!sheet) {
      return
    }

    const rowHandler = (
      event: Y.YArrayEvent<string>,
      transaction: Y.Transaction,
    ): void => {
      if (this.shouldIgnoreYjsChange(transaction)) {
        return
      }

      this.applyYjsStructureChanges(sheetId, sheet, event.changes.delta, true)
    }
    const columnHandler = (
      event: Y.YArrayEvent<string>,
      transaction: Y.Transaction,
    ): void => {
      if (this.shouldIgnoreYjsChange(transaction)) {
        return
      }

      this.applyYjsStructureChanges(sheetId, sheet, event.changes.delta, false)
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
    this.sheetObservers.delete(sheetId)
    this.formulaCorrections.delete(sheetId)
  }

  private shouldIgnoreYjsChange(transaction: Y.Transaction): boolean {
    return this.disposed || transaction.origin === this.localOrigin
  }

  private applyYjsStructureChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    delta: ArrayDelta,
    isRow: boolean,
  ): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet || delta.length === 0) {
      return
    }

    let index = 0
    const transformedFormulas = new Map<string, ICellData>()
    this.applyingYjsChanges += 1

    try {
      this.options.remoteApplyGuard.run(() => {
        for (const change of delta) {
          if (change.retain) {
            index += change.retain
          }

          if (change.delete) {
            this.transformFormulaExpressions(
              worksheet,
              sheet,
              index,
              change.delete,
              isRow,
              false,
              transformedFormulas,
            )
            this.executeRemoteRemoval(worksheet, index, change.delete, isRow)
          }

          if (change.insert) {
            if (
              !Array.isArray(change.insert) ||
              !change.insert.every((value): value is string =>
                typeof value === 'string',
              )
            ) {
              throw new TypeError('Collaborative row/column IDs must be strings.')
            }

            this.transformFormulaExpressions(
              worksheet,
              sheet,
              index,
              change.insert.length,
              isRow,
              true,
              transformedFormulas,
            )
            this.executeRemoteInsertion(
              worksheet,
              sheet,
              index,
              change.insert,
              isRow,
            )
            index += change.insert.length
          }
        }
      })
      this.applyFormulaTransformations(
        worksheet.getSheetId(),
        sheet,
        transformedFormulas,
      )
    } finally {
      this.applyingYjsChanges -= 1
    }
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
          typeof transformedData.f !== 'string' ||
          currentData.f === transformedData.f
        ) {
          continue
        }

        const currentCorrection = corrections.get(key)
        const staleFormulas = new Set(currentCorrection?.staleFormulas)
        staleFormulas.add(currentData.f)
        if (currentCorrection) {
          staleFormulas.add(currentCorrection.correctedFormula)
        }
        corrections.set(key, {
          correctedFormula: transformedData.f,
          staleFormulas,
        })
        sheet.cells.set(key, transformedData)
      }
    }, this.remoteFormulaOrigin)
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
      if (index < start) {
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
