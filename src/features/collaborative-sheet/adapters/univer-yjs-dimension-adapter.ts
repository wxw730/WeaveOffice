import { BooleanNumber, ICommandService, type IDisposable, type IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  SetWorksheetColWidthMutation,
  SetWorksheetRowHeightMutation,
  SetWorksheetRowIsAutoHeightMutation,
} from '@univerjs/sheets'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import type {
  CollaborativeColumnData,
  CollaborativeRowData,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'

interface DimensionMutationParams {
  unitId: string
  subUnitId: string
  ranges: IRange[]
}

interface DimensionRun {
  start: number
  count: number
  value: number
}

interface SheetDimensionObservers {
  rows: Y.Map<CollaborativeRowData>
  rowHandler: (
    event: Y.YMapEvent<CollaborativeRowData>,
    transaction: Y.Transaction,
  ) => void
  columns: Y.Map<CollaborativeColumnData>
  columnHandler: (
    event: Y.YMapEvent<CollaborativeColumnData>,
    transaction: Y.Transaction,
  ) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDimensionIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function isRange(value: unknown): value is IRange {
  if (!isRecord(value)) {
    return false
  }

  return (
    isDimensionIndex(value.startRow) &&
    isDimensionIndex(value.endRow) &&
    isDimensionIndex(value.startColumn) &&
    isDimensionIndex(value.endColumn) &&
    value.startRow <= value.endRow &&
    value.startColumn <= value.endColumn
  )
}

function toDimensionMutationParams(
  value: unknown,
): DimensionMutationParams | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.subUnitId !== 'string' ||
    !Array.isArray(value.ranges) ||
    !value.ranges.every(isRange)
  ) {
    return undefined
  }

  return {
    unitId: value.unitId,
    subUnitId: value.subUnitId,
    ranges: value.ranges,
  }
}

function readDimensionValue(value: unknown, index: number): number | undefined {
  const candidate =
    typeof value === 'number'
      ? value
      : isRecord(value)
        ? value[index]
        : undefined

  return typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0
    ? candidate
    : undefined
}

function createDimensionRuns(
  changes: ReadonlyMap<number, number>,
): DimensionRun[] {
  const runs: DimensionRun[] = []

  for (const [index, value] of [...changes.entries()].sort(
    ([left], [right]) => left - right,
  )) {
    const currentRun = runs.at(-1)

    if (
      currentRun &&
      currentRun.value === value &&
      currentRun.start + currentRun.count === index
    ) {
      currentRun.count += 1
    } else {
      runs.push({ start: index, count: 1, value })
    }
  }

  return runs
}

export interface UniverYjsDimensionAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes explicit row heights and column widths without workbook snapshots. */
export class UniverYjsDimensionAdapter {
  private readonly localOrigin = Symbol('univer-local-dimensions')
  private readonly sheetObservers = new Map<string, SheetDimensionObservers>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsDimensionAdapterOptions) {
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

    const isRowHeight = commandId === SetWorksheetRowHeightMutation.id
    const isColumnWidth = commandId === SetWorksheetColWidthMutation.id

    if (!isRowHeight && !isColumnWidth) {
      return
    }

    const params = toDimensionMutationParams(rawParams)

    if (!params || params.unitId !== this.options.workbookId) {
      return
    }

    const collaborativeSheet =
      this.options.collaborativeWorkbook.getSheet(params.subUnitId)

    if (!collaborativeSheet) {
      return
    }

    const rawParamsRecord = isRecord(rawParams) ? rawParams : undefined
    const dimensionValue = isRowHeight
      ? rawParamsRecord?.rowHeight
      : rawParamsRecord?.colWidth

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const range of params.ranges) {
        const start = isRowHeight ? range.startRow : range.startColumn
        const end = isRowHeight ? range.endRow : range.endColumn

        for (let index = start; index <= end; index += 1) {
          const value = readDimensionValue(dimensionValue, index)

          if (value === undefined) {
            continue
          }

          if (isRowHeight) {
            collaborativeSheet.setRowHeight(index, value)
          } else {
            collaborativeSheet.setColumnWidth(index, value)
          }
        }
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
      event: Y.YMapEvent<CollaborativeRowData>,
      transaction: Y.Transaction,
    ): void => {
      if (
        this.disposed ||
        transaction.origin === this.localOrigin ||
        event.keysChanged.size === 0
      ) {
        return
      }

      this.applyYjsRowChanges(sheetId, sheet, event)
    }
    const columnHandler = (
      event: Y.YMapEvent<CollaborativeColumnData>,
      transaction: Y.Transaction,
    ): void => {
      if (
        this.disposed ||
        transaction.origin === this.localOrigin ||
        event.keysChanged.size === 0
      ) {
        return
      }

      this.applyYjsColumnChanges(sheetId, sheet, event)
    }

    sheet.rows.observe(rowHandler)
    sheet.columns.observe(columnHandler)
    this.sheetObservers.set(sheetId, {
      rows: sheet.rows,
      rowHandler,
      columns: sheet.columns,
      columnHandler,
    })
  }

  private detachSheetObservers(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)

    if (!observers) {
      return
    }

    observers.rows.unobserve(observers.rowHandler)
    observers.columns.unobserve(observers.columnHandler)
    this.sheetObservers.delete(sheetId)
  }

  private applyYjsRowChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    event: Y.YMapEvent<CollaborativeRowData>,
  ): void {
    const changes = new Map<number, number>()
    const rowIndexes = new Map(
      sheet.rowOrder.toArray().map((rowId, index) => [rowId, index]),
    )

    for (const key of event.keysChanged) {
      const row = rowIndexes.get(key)
      const previousHeight = event.changes.keys.get(key)?.oldValue?.h
      const currentHeight = sheet.rows.get(key)?.h

      if (previousHeight === currentHeight) {
        continue
      }

      const height = readDimensionValue(
        currentHeight,
        row ?? 0,
      )

      if (row !== undefined && height !== undefined) {
        changes.set(row, height)
      }
    }

    this.applyDimensionRuns(sheetId, createDimensionRuns(changes), true)
  }

  private applyYjsColumnChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    event: Y.YMapEvent<CollaborativeColumnData>,
  ): void {
    const changes = new Map<number, number>()
    const columnIndexes = new Map(
      sheet.columnOrder
        .toArray()
        .map((columnId, index) => [columnId, index]),
    )

    for (const key of event.keysChanged) {
      const column = columnIndexes.get(key)
      const previousWidth = event.changes.keys.get(key)?.oldValue?.w
      const currentWidth = sheet.columns.get(key)?.w

      if (previousWidth === currentWidth) {
        continue
      }

      const width = readDimensionValue(
        currentWidth,
        column ?? 0,
      )

      if (column !== undefined && width !== undefined) {
        changes.set(column, width)
      }
    }

    this.applyDimensionRuns(sheetId, createDimensionRuns(changes), false)
  }

  private applyDimensionRuns(
    sheetId: string,
    runs: readonly DimensionRun[],
    isRowHeight: boolean,
  ): void {
    if (runs.length === 0) {
      return
    }

    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    this.applyingYjsChanges += 1

    try {
      this.applyRunsToWorksheet(worksheet, runs, isRowHeight)
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private applyRunsToWorksheet(
    worksheet: FWorksheet,
    runs: readonly DimensionRun[],
    isRowHeight: boolean,
  ): void {
    const commandService = worksheet.getInject().get(ICommandService)
    const unitId = this.options.workbookId
    const subUnitId = worksheet.getSheetId()

    for (const run of runs) {
      if (isRowHeight) {
        const ranges: IRange[] = [{
          startRow: run.start,
          endRow: run.start + run.count - 1,
          startColumn: 0,
          endColumn: worksheet.getSheet().getColumnCount() - 1,
        }]
        commandService.syncExecuteCommand(
          SetWorksheetRowHeightMutation.id,
          { unitId, subUnitId, ranges, rowHeight: run.value },
          { onlyLocal: true },
        )
        commandService.syncExecuteCommand(
          SetWorksheetRowIsAutoHeightMutation.id,
          {
            unitId,
            subUnitId,
            ranges,
            autoHeightInfo: BooleanNumber.FALSE,
          },
          { onlyLocal: true },
        )
      } else {
        commandService.syncExecuteCommand(
          SetWorksheetColWidthMutation.id,
          {
            unitId,
            subUnitId,
            ranges: [{
              startRow: 0,
              endRow: worksheet.getSheet().getRowCount() - 1,
              startColumn: run.start,
              endColumn: run.start + run.count - 1,
            }],
            colWidth: run.value,
          },
          { onlyLocal: true },
        )
      }
    }
  }
}

export function createUniverYjsDimensionAdapter(
  options: UniverYjsDimensionAdapterOptions,
): UniverYjsDimensionAdapter {
  return new UniverYjsDimensionAdapter(options)
}
